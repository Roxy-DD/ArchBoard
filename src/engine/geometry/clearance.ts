import type {
  CanvasEdge,
  CanvasNode,
  CanvasPoint,
  ExportPresentationMode,
  NodeEvaluation,
} from "../../types/canvas";
import {
  computeAllNodeFootprints,
  computeNodeVisualFootprint,
  getNodeAttachmentZoneRect,
  type NodeVisualFootprint,
  type WorldRect,
} from "../visualFootprint";
import type {
  AutoSideSensingOptions,
  ExportEdgeClearanceOptions,
  SampledEdgeGeometry,
} from "./types";
import {
  clamp,
  polylineHasSelfIntersection,
  polylineIntersectsRect,
  rectsOverlap,
  segmentIntersectsRect,
  segmentsCrossProperly,
} from "./primitives";
import {
  buildEdgeRoutingContext,
  isDirectRightReturnFeedback,
  sampleEdgeGeometry,
} from "./routing";

/**
 * Evaluates collision penalties for left vs. right attachment placement (`barSide`)
 * against routed edge polylines and peer edge directions, picking the collision-free side.
 */
export function autoChooseNodeBarSides(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  evaluations: Record<string, NodeEvaluation>,
  displayMode: ExportPresentationMode = 'bars',
  options?: AutoSideSensingOptions
): Map<string, 'left' | 'right'> {
  const chosen = new Map<string, 'left' | 'right'>();
  if (nodes.length === 0 || nodes.length > 1500) {
    for (const n of nodes) chosen.set(n.id, n.barSide);
    return chosen;
  }

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const isFeedbackFn = options?.isFeedbackFn ?? ((e: CanvasEdge) => Boolean(e.isFeedback));
  const bgWeight = options?.backgroundWeight ?? 0.65;
  const flipThreshold = options?.flipMarginThreshold ?? 0.1;

  const baseFootprints = computeAllNodeFootprints(
    nodes,
    edges,
    evaluations,
    displayMode,
    options?.footprintOptions
  );
  const routingCtx = buildEdgeRoutingContext(nodes, edges, baseFootprints, {
    isFeedbackFn,
    forceAutoRouting: options?.forceAutoRouting,
  });

  // Pre-sample edges once for fast geometric intersection scoring
  let fbCounter = 0;
  const sampledEdges: Array<{
    sampled: SampledEdgeGeometry;
    weight: number;
    src: CanvasNode;
    dst: CanvasNode;
  }> = [];

  for (const e of edges) {
    const src = nodeMap.get(e.sourceId);
    const dst = nodeMap.get(e.targetId);
    if (!src || !dst) continue;
    const fb = isFeedbackFn(e);
    const fbIdx = fb ? fbCounter++ : 0;
    const sampled = sampleEdgeGeometry(
      src,
      dst,
      e,
      fb,
      fbIdx,
      'bezier',
      Boolean(options?.forceAutoRouting),
      routingCtx
    );
    const isPriority = !options?.priorityEdgeIds || options.priorityEdgeIds.has(e.id);
    sampledEdges.push({
      sampled,
      weight: isPriority ? 1.0 : bgWeight,
      src,
      dst,
    });
  }

  // Build upstream compute lookup for sink nodes so candidate footprints reflect real encapsulation widths
  const upstreamComputeBySinkId = new Map<string, CanvasNode>();
  for (const e of edges) {
    if (isFeedbackFn(e)) continue;
    const src = nodeMap.get(e.sourceId);
    const dst = nodeMap.get(e.targetId);
    if (src?.role === 'compute' && dst?.role === 'sink' && !upstreamComputeBySinkId.has(dst.id)) {
      upstreamComputeBySinkId.set(dst.id, src);
    }
  }

  for (const n of nodes) {
    if (options?.candidateNodeIds && !options.candidateNodeIds.has(n.id)) {
      chosen.set(n.id, n.barSide);
      continue;
    }

    const evalData = evaluations[n.id];
    const upComp = n.role === 'sink' ? upstreamComputeBySinkId.get(n.id) : undefined;
    const upEval = upComp ? evaluations[upComp.id] : undefined;

    const leftNode: CanvasNode = {
      ...n,
      barSide: 'left',
      labelSide: n.labelSide === 'top' || n.labelSide === 'bottom' ? n.labelSide : 'left',
    };
    const rightNode: CanvasNode = {
      ...n,
      barSide: 'right',
      labelSide: n.labelSide === 'top' || n.labelSide === 'bottom' ? n.labelSide : 'right',
    };

    const leftFp = computeNodeVisualFootprint(
      leftNode,
      evalData,
      displayMode,
      upEval,
      options?.footprintOptions,
      upComp
    );
    const rightFp = computeNodeVisualFootprint(
      rightNode,
      evalData,
      displayMode,
      upEval,
      options?.footprintOptions,
      upComp
    );
    const rawLeftZone = getNodeAttachmentZoneRect(leftNode, leftFp, 'left');
    const rawRightZone = getNodeAttachmentZoneRect(rightNode, rightFp, 'right');

    const padZone = (z: WorldRect | null): WorldRect | null =>
      z
        ? {
            minX: z.minX - 6,
            maxX: z.maxX + 6,
            minY: z.minY - 6,
            maxY: z.maxY + 6,
          }
        : null;

    const leftZone = padZone(rawLeftZone);
    const rightZone = padZone(rawRightZone);

    let leftScore = 0;
    let rightScore = 0;

    // Penalize facing directly into a neighboring node core or close same-row neighbor
    for (const other of nodes) {
      if (other.id === n.id) continue;
      const otherCore: WorldRect = {
        minX: other.x - other.width / 2 - 14,
        maxX: other.x + other.width / 2 + 14,
        minY: other.y - other.height / 2 - 14,
        maxY: other.y + other.height / 2 + 14,
      };
      if (leftZone && rectsOverlap(leftZone, otherCore)) {
        leftScore += 8.0;
      }
      if (rightZone && rectsOverlap(rightZone, otherCore)) {
        rightScore += 8.0;
      }
      if (Math.abs(other.y - n.y) <= Math.max(other.height, n.height) * 0.85) {
        const dx = other.x - n.x;
        const otherFp = baseFootprints.get(other.id);
        if (dx < -16) {
          leftScore += 1.2;
          if (leftFp.leftExtent + (otherFp?.rightExtent ?? other.width / 2) + 32 > -dx) {
            leftScore += 4.2;
          }
        }
        if (dx > 16) {
          rightScore += 1.2;
          if (rightFp.rightExtent + (otherFp?.leftExtent ?? other.width / 2) + 32 > dx) {
            rightScore += 4.2;
          }
        }
      }
    }

    for (const item of sampledEdges) {
      const {sampled, weight, src, dst} = item;
      const isEndpoint = src.id === n.id || dst.id === n.id;

      if (leftZone) {
        const hitPad = isEndpoint ? 2 : 0;
        if (polylineIntersectsRect(sampled.points, leftZone, hitPad)) {
          leftScore += weight * (isEndpoint ? 3.2 : 4.5);
        }
      }
      if (rightZone) {
        const hitPad = isEndpoint ? 2 : 0;
        if (polylineIntersectsRect(sampled.points, rightZone, hitPad)) {
          rightScore += weight * (isEndpoint ? 3.2 : 4.5);
        }
      }

      if (isEndpoint) {
        const peer = src.id === n.id ? dst : src;
        if (sampled.isFeedback) {
          if (isDirectRightReturnFeedback(src, dst)) {
            rightScore += weight * 0.45;
          } else {
            // Left-corridor feedback curves loop on the left; slight bias toward right attachment when clear
            leftScore += weight * 0.45;
          }
        } else if (peer.id !== n.id) {
          if (peer.x > n.x + 28) rightScore += weight * 0.75;
          else if (peer.x < n.x - 28) leftScore += weight * 0.75;
        }
      }
    }

    if (leftScore < rightScore - flipThreshold) {
      chosen.set(n.id, 'left');
    } else if (rightScore < leftScore - flipThreshold) {
      chosen.set(n.id, 'right');
    } else {
      chosen.set(n.id, n.barSide);
    }
  }

  return chosen;
}

/**
 * Translates an ordered array of edge control points proportionally to source/target endpoint deltas.
 * When both endpoints move equally, every control point translates 1:1; when one endpoint moves,
 * waypoints interpolate smoothly so the curve preserves its relative shape instead of staying stranded.
 */
export function translatePointArrayWithEndpointDeltas(
  points: CanvasPoint[],
  srcDelta: {dx: number; dy: number},
  dstDelta: {dx: number; dy: number}
): CanvasPoint[] {
  const n = points.length;
  if (n === 0) return [];
  if (srcDelta.dx === 0 && srcDelta.dy === 0 && dstDelta.dx === 0 && dstDelta.dy === 0) {
    return points;
  }
  return points.map((cp, idx) => {
    const w = (idx + 1) / (n + 1);
    const inv = 1 - w;
    return {
      x: Math.round(cp.x + srcDelta.dx * inv + dstDelta.dx * w),
      y: Math.round(cp.y + srcDelta.dy * inv + dstDelta.dy * w),
    };
  });
}

export function translateEdgeControlPoints(
  edges: CanvasEdge[],
  deltaById: Map<string, {dx: number; dy: number}>
): CanvasEdge[] {
  if (deltaById.size === 0) return edges;
  const zero = {dx: 0, dy: 0};
  let changed = false;
  const next = edges.map((e) => {
    if (!e.controlPoints || e.controlPoints.length === 0) return e;
    const ds = deltaById.get(e.sourceId) ?? zero;
    const dt = deltaById.get(e.targetId) ?? zero;
    if (ds.dx === 0 && ds.dy === 0 && dt.dx === 0 && dt.dy === 0) return e;
    changed = true;
    return {
      ...e,
      controlPoints: translatePointArrayWithEndpointDeltas(e.controlPoints, ds, dt),
    };
  });
  return changed ? next : edges;
}


/**
 * Prepares edges for visual export:
 * 1. Proportionally translates user-tuned `controlPoints` with local node shifts and keeps custom
 *    endpoint perimeter angles (`sourceAnchorAngle`, `targetAnchorAngle`).
 * 2. Leaves non-intersecting edges completely untouched so carefully untangled wires never
 *    re-acquire unwanted detour loops or crossings.
 * 3. Only when an edge directly pierces an expanded attachment table/bar (or foreign node core),
 *    applies minimal, strictly monotonic local clearance through the nearest open corridor.
 */
export function prepareExportEdgesWithMinimalClearance(
  originalNodes: CanvasNode[],
  exportNodes: CanvasNode[],
  edges: CanvasEdge[],
  options: ExportEdgeClearanceOptions
): CanvasEdge[] {
  const origById = new Map(originalNodes.map((n) => [n.id, n]));
  const deltaById = new Map<string, {dx: number; dy: number}>();
  for (const en of exportNodes) {
    const orig = origById.get(en.id);
    if (!orig) continue;
    const dx = en.x - orig.x;
    const dy = en.y - orig.y;
    if (dx !== 0 || dy !== 0) {
      deltaById.set(en.id, {dx, dy});
    }
  }

  const translated = translateEdgeControlPoints(edges, deltaById);
  if (options.preserveUserRoutes === false || exportNodes.length > 1500) {
    return translated;
  }

  const exportNodeMap = new Map(exportNodes.map((n) => [n.id, n]));
  const isFeedback =
    options.isFeedbackFn ??
    ((e: CanvasEdge) =>
      Boolean(
        e.isFeedback ||
          exportNodeMap.get(e.sourceId)?.role === 'sink' ||
          exportNodeMap.get(e.targetId)?.role === 'source'
      ));

  const footprints = computeAllNodeFootprints(
    exportNodes,
    translated,
    options.evaluations,
    options.displayMode,
    {unclipped: options.unclipped ?? true}
  );

  const foreignAttachmentRects = new Map<string, WorldRect>();
  const ownAttachmentCoreRects = new Map<string, WorldRect>();
  const coreRects = new Map<string, WorldRect>();
  for (const n of exportNodes) {
    coreRects.set(n.id, {
      minX: n.x - n.width / 2 - 4,
      maxX: n.x + n.width / 2 + 4,
      minY: n.y - n.height / 2 - 4,
      maxY: n.y + n.height / 2 + 4,
    });
    const fp = footprints.get(n.id);
    if (!fp) continue;
    const attRect = getNodeAttachmentZoneRect(n, fp);
    if (attRect) {
      foreignAttachmentRects.set(n.id, {
        minX: attRect.minX - 4,
        maxX: attRect.maxX + 4,
        minY: attRect.minY - 3,
        maxY: attRect.maxY + 3,
      });
      // Inset own table slightly so grazing the outer 6px margin right beside the node symbol does not trigger curls
      const insetX = Math.min(8, Math.max(0, (attRect.maxX - attRect.minX) * 0.08));
      const insetY = Math.min(8, Math.max(0, (attRect.maxY - attRect.minY) * 0.08));
      ownAttachmentCoreRects.set(n.id, {
        minX: attRect.minX + insetX,
        maxX: attRect.maxX - insetX,
        minY: attRect.minY + insetY,
        maxY: attRect.maxY - insetY,
      });
    }
  }

  const routingCtx = buildEdgeRoutingContext(exportNodeMap, translated, footprints, {
    isFeedbackFn: isFeedback,
    forceAutoRouting: false,
    preserveUserRoutes: true,
  });

  const countHits = (
    pts: CanvasPoint[],
    srcId: string,
    dstId: string
  ): {hitRects: WorldRect[]; foreignHits: number; ownHits: number} => {
    const hitRects: WorldRect[] = [];
    let foreignHits = 0;
    let ownHits = 0;
    for (const [nid, rect] of foreignAttachmentRects) {
      const isEndpoint = nid === srcId || nid === dstId;
      if (isEndpoint) {
        const ownCore = ownAttachmentCoreRects.get(nid);
        if (ownCore && polylineIntersectsRect(pts, ownCore, 34)) {
          hitRects.push(rect);
          ownHits++;
        }
      } else if (polylineIntersectsRect(pts, rect, 0)) {
        hitRects.push(rect);
        foreignHits++;
      }
    }
    for (const [nid, core] of coreRects) {
      if (nid === srcId || nid === dstId) continue;
      if (polylineIntersectsRect(pts, core, 0)) {
        hitRects.push(core);
        foreignHits++;
      }
    }
    return {hitRects, foreignHits, ownHits};
  };

  interface PlacedEdgeEntry {
    edgeId: string;
    srcId: string;
    dstId: string;
    startPt: CanvasPoint;
    endPt: CanvasPoint;
    points: CanvasPoint[];
    waypoints: CanvasPoint[];
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
  }

  const makePlacedEntry = (
    edgeId: string,
    srcId: string,
    dstId: string,
    startPt: CanvasPoint,
    endPt: CanvasPoint,
    points: CanvasPoint[],
    waypoints: CanvasPoint[]
  ): PlacedEdgeEntry => {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of points) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    return {edgeId, srcId, dstId, startPt, endPt, points, waypoints, minX, maxX, minY, maxY};
  };

  const placedPolylines: PlacedEdgeEntry[] = [];
  const collidingJobs: Array<{
    index: number;
    edge: CanvasEdge;
    src: CanvasNode;
    dst: CanvasNode;
    fb: boolean;
    fbIdx: number;
    sampled: SampledEdgeGeometry;
    initialHits: {hitRects: WorldRect[]; foreignHits: number; ownHits: number};
    directChord: number;
  }> = [];

  const userLockedEdgeIds = new Set(
    (options.preserveUserRoutes ?? true)
      ? edges.filter((e) => e.controlPoints && e.controlPoints.length > 0).map((e) => e.id)
      : []
  );

  let fbCounter = 0;
  const result = [...translated];

  for (let i = 0; i < translated.length; i++) {
    const edge = translated[i];
    if (edge.isAbstractDomainFlow || edge.sourceId === edge.targetId) {
      continue;
    }
    const src = exportNodeMap.get(edge.sourceId);
    const dst = exportNodeMap.get(edge.targetId);
    if (!src || !dst) continue;

    const fb = isFeedback(edge);
    const fbIdx = fb ? fbCounter++ : 0;
    const sampled = sampleEdgeGeometry(
      src,
      dst,
      edge,
      fb,
      fbIdx,
      options.routingMode,
      false,
      routingCtx
    );

    const initialHits = countHits(sampled.points, src.id, dst.id);
    if (initialHits.hitRects.length === 0) {
      placedPolylines.push(
        makePlacedEntry(
          edge.id,
          src.id,
          dst.id,
          sampled.anchors.start,
          sampled.anchors.end,
          sampled.points,
          edge.controlPoints ? [...edge.controlPoints] : []
        )
      );
    } else {
      const directChord = Math.max(
        1,
        Math.hypot(sampled.anchors.end.x - sampled.anchors.start.x, sampled.anchors.end.y - sampled.anchors.start.y)
      );
      collidingJobs.push({
        index: i,
        edge,
        src,
        dst,
        fb,
        fbIdx,
        sampled,
        initialHits,
        directChord,
      });
    }
  }

  // Solve shorter local collisions first so tight corridors get assigned cleanly before cross-canvas spans
  collidingJobs.sort((a, b) => a.directChord - b.directChord || a.edge.id.localeCompare(b.edge.id));

  const countPlacedCrossings = (
    pts: CanvasPoint[],
    edgeId: string,
    srcId: string,
    dstId: string,
    startPt: CanvasPoint,
    endPt: CanvasPoint,
    candWaypoints: CanvasPoint[],
    pool: PlacedEdgeEntry[] = placedPolylines,
    maxSamples = 16
  ): {
    crossings: number;
    extraCrossings: number;
    sharedCrossings: number;
    bundleHits: number;
    proximityPenalty: number;
    minMidDist: number;
    maxMergeSpan: number;
  } => {
    if (pts.length < 2 || pool.length === 0) {
      return {
        crossings: 0,
        extraCrossings: 0,
        sharedCrossings: 0,
        bundleHits: 0,
        proximityPenalty: 0,
        minMidDist: Infinity,
        maxMergeSpan: 0,
      };
    }
    const candMinX = Math.min(...pts.map((p) => p.x));
    const candMaxX = Math.max(...pts.map((p) => p.x));
    const candMinY = Math.min(...pts.map((p) => p.y));
    const candMaxY = Math.max(...pts.map((p) => p.y));

    let crossings = 0;
    let extraCrossings = 0;
    let sharedCrossings = 0;
    let bundleHits = 0;
    let proximityPenalty = 0;
    let globalMinMidDist = Infinity;
    let maxMergeSpan = 0;
    const strideA = Math.max(1, Math.floor(pts.length / maxSamples));

    for (const placed of pool) {
      if (placed.edgeId === edgeId) continue;

      for (const wp of candWaypoints) {
        for (const pwp of placed.waypoints) {
          if (Math.hypot(wp.x - pwp.x, wp.y - pwp.y) < 24) {
            bundleHits++;
            break;
          }
        }
      }

      const pPts = placed.points;
      if (pPts.length < 2) continue;
      if (
        candMaxX + 18 < placed.minX ||
        placed.maxX + 18 < candMinX ||
        candMaxY + 18 < placed.minY ||
        placed.maxY + 18 < candMinY
      ) {
        continue;
      }

      const sharesSrc = srcId === placed.srcId || srcId === placed.dstId;
      const sharesDst = dstId === placed.srcId || dstId === placed.dstId;
      const isShared = sharesSrc || sharesDst;
      const strideB = Math.max(1, Math.floor(pPts.length / maxSamples));

      let pairIntersections = 0;
      let pairMinMidDistSq = Infinity;
      let closeMidCount = 0;
      let cMinX = Infinity, cMaxX = -Infinity, cMinY = Infinity, cMaxY = -Infinity;
      const pStartX = placed.startPt.x;
      const pStartY = placed.startPt.y;
      const pEndX = placed.endPt.x;
      const pEndY = placed.endPt.y;
      for (let i = 0; i < pts.length - 1; i += strideA) {
        const a1 = pts[i];
        const a2 = pts[Math.min(i + strideA, pts.length - 1)];
        const midAx = (a1.x + a2.x) * 0.5;
        const midAy = (a1.y + a2.y) * 0.5;
        const sdx = midAx - startPt.x;
        const sdy = midAy - startPt.y;
        const sDistSq = sdx * sdx + sdy * sdy;
        const edx = midAx - endPt.x;
        const edy = midAy - endPt.y;
        const eDistSq = edx * edx + edy * edy;
        const nearEndA = sDistSq < 676 || eDistSq < 676;
        if (isShared && ((sharesSrc && sDistSq < 484) || (sharesDst && eDistSq < 484))) {
          continue;
        }
        let segMinDistSq = Infinity;
        for (let j = 0; j < pPts.length - 1; j += strideB) {
          const b1 = pPts[j];
          const b2 = pPts[Math.min(j + strideB, pPts.length - 1)];
          if (segmentsCrossProperly(a1, a2, b1, b2)) {
            pairIntersections++;
          }
          if (!nearEndA) {
            const midBx = (b1.x + b2.x) * 0.5;
            const midBy = (b1.y + b2.y) * 0.5;
            const bsx = midBx - pStartX;
            const bsy = midBy - pStartY;
            const bex = midBx - pEndX;
            const bey = midBy - pEndY;
            if (bsx * bsx + bsy * bsy >= 676 && bex * bex + bey * bey >= 676) {
              const abx = b2.x - b1.x;
              const aby = b2.y - b1.y;
              const abLenSq = abx * abx + aby * aby;
              let dSq: number;
              if (abLenSq <= 1e-6) {
                const dx = midAx - b1.x;
                const dy = midAy - b1.y;
                dSq = dx * dx + dy * dy;
              } else {
                const proj = ((midAx - b1.x) * abx + (midAy - b1.y) * aby) / abLenSq;
                const t = proj <= 0 ? 0 : proj >= 1 ? 1 : proj;
                const dx = midAx - (b1.x + abx * t);
                const dy = midAy - (b1.y + aby * t);
                dSq = dx * dx + dy * dy;
              }
              if (dSq < segMinDistSq) segMinDistSq = dSq;
            }
          }
        }
        if (segMinDistSq < pairMinMidDistSq) pairMinMidDistSq = segMinDistSq;
        if (segMinDistSq < 169) {
          closeMidCount++;
          if (midAx < cMinX) cMinX = midAx;
          if (midAx > cMaxX) cMaxX = midAx;
          if (midAy < cMinY) cMinY = midAy;
          if (midAy > cMaxY) cMaxY = midAy;
        }
      }
      const pairMinMidDist = pairMinMidDistSq < Infinity ? Math.sqrt(pairMinMidDistSq) : Infinity;
      const pairMergeSpan = closeMidCount > 0 ? Math.hypot(cMaxX - cMinX, cMaxY - cMinY) : 0;
      if (pairMergeSpan > maxMergeSpan) maxMergeSpan = pairMergeSpan;
      if (pairIntersections > 0) {
        crossings++;
        if (pairIntersections > 1) {
          extraCrossings += pairIntersections - 1;
        }
        if (isShared) sharedCrossings++;
        if (pairMergeSpan > 28 || closeMidCount >= 3) {
          proximityPenalty += Math.max(0, pairMergeSpan - 24) * 140 + Math.max(0, closeMidCount - 2) * 380;
        }
      } else if (pairMinMidDist < 13) {
        proximityPenalty += (14 - pairMinMidDist) * 850 + pairMergeSpan * 28 + closeMidCount * 220;
      }
      if (pairMinMidDist < globalMinMidDist) {
        globalMinMidDist = pairMinMidDist;
      }
    }
    return {
      crossings,
      extraCrossings,
      sharedCrossings,
      bundleHits,
      proximityPenalty,
      minMidDist: globalMinMidDist,
      maxMergeSpan,
    };
  };

  let anyAdjusted = false;
  for (const job of collidingJobs) {
    const {index, edge, src, dst, fb, fbIdx, sampled, initialHits, directChord} = job;
    const startPt = sampled.anchors.start;
    const endPt = sampled.anchors.end;
    const goingDown = endPt.y >= startPt.y;
    const minEndY = Math.min(startPt.y, endPt.y);
    const maxEndY = Math.max(startPt.y, endPt.y);
    const spanY = maxEndY - minEndY;

    const buildCandidatesForHits = (
      activeHits: WorldRect[],
      foreignHitCount: number,
      ownHitCount: number
    ): CanvasPoint[][] => {
      const hMinX = Math.min(...activeHits.map((r) => r.minX));
      const hMaxX = Math.max(...activeHits.map((r) => r.maxX));
      const hMinY = Math.min(...activeHits.map((r) => r.minY));
      const hMaxY = Math.max(...activeHits.map((r) => r.maxY));

      const minYBand = Math.min(minEndY, hMinY) - 24;
      const maxYBand = Math.max(maxEndY, hMaxY) + 24;
      const bandObstacles: WorldRect[] = [];
      for (const [nid, rect] of foreignAttachmentRects) {
        if (rect.maxY < minYBand || rect.minY > maxYBand) continue;
        if (nid === src.id || nid === dst.id) continue;
        bandObstacles.push(rect);
      }
      for (const [nid, core] of coreRects) {
        if (core.maxY < minYBand || core.minY > maxYBand) continue;
        if (nid === src.id || nid === dst.id) continue;
        bandObstacles.push(core);
      }

      const obstaclesAtY = (yLow: number, yHigh: number): WorldRect[] =>
        bandObstacles.filter((o) => o.maxY >= yLow - 12 && o.minY <= yHigh + 12);

      const pushXClearInBand = (x0: number, dir: -1 | 1, band: WorldRect[]): number => {
        let cx = x0;
        for (let pass = 0; pass < 4; pass++) {
          let changed = false;
          for (const obs of band) {
            if (cx >= obs.minX - 16 && cx <= obs.maxX + 16) {
              cx = dir < 0 ? obs.minX - 24 : obs.maxX + 24;
              changed = true;
            }
          }
          if (!changed) break;
        }
        return cx;
      };

      const findOpenGapsInBand = (band: WorldRect[], xLow: number, xHigh: number): number[] => {
        if (band.length === 0) return [Math.round((startPt.x + endPt.x) / 2)];
        const sorted = [...band]
          .filter((o) => o.maxX >= xLow && o.minX <= xHigh)
          .sort((a, b) => a.minX - b.minX);
        if (sorted.length === 0) return [Math.round((startPt.x + endPt.x) / 2)];
        const merged: Array<{minX: number; maxX: number}> = [];
        for (const r of sorted) {
          const last = merged[merged.length - 1];
          if (!last || r.minX > last.maxX + 28) {
            merged.push({minX: r.minX, maxX: r.maxX});
          } else {
            last.maxX = Math.max(last.maxX, r.maxX);
          }
        }
        const xs: number[] = [];
        for (let i = 0; i < merged.length - 1; i++) {
          const gapLeft = merged[i].maxX;
          const gapRight = merged[i + 1].minX;
          if (gapRight - gapLeft >= 28) {
            xs.push(Math.round((gapLeft + gapRight) / 2));
          }
        }
        return xs;
      };

      // Build strictly monotonic waypoints along travel direction (startPt.y -> endPt.y)
      const buildMonotonicXGateWaypoints = (
        cx: number,
        rMinY: number,
        rMaxY: number
      ): CanvasPoint[] => {
        const rx = Math.round(cx);
        const rMidY = (rMinY + rMaxY) / 2;
        if (spanY <= 64) {
          return [{x: rx, y: Math.round(clamp(rMidY, minEndY - 60, maxEndY + 60))}];
        }
        const lead = clamp(spanY * 0.14, 24, 52);
        const lowY = minEndY + lead;
        const highY = maxEndY - lead;
        const clampedSingle = Math.round(clamp(rMidY, lowY, highY));
        if (rMaxY - rMinY <= 56 || highY - lowY <= 36) {
          return [{x: rx, y: clampedSingle}];
        }
        const yTop = Math.round(clamp(rMinY - 14, lowY, highY - 24));
        const yBot = Math.round(clamp(rMaxY + 14, yTop + 24, highY));
        return goingDown
          ? [
              {x: rx, y: yTop},
              {x: rx, y: yBot},
            ]
          : [
              {x: rx, y: yBot},
              {x: rx, y: yTop},
            ];
      };

      const candidateSets: CanvasPoint[][] = [];
      const seenKeys = new Set<string>();
      const addCandidate = (wps: CanvasPoint[]) => {
        if (wps.length === 0) return;
        const key = wps.map((p) => `${p.x},${p.y}`).join('|');
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          candidateSets.push(wps);
        }
      };

      // 0. Same-row horizontal arch candidates (single-point AND 2-point table-spanning arches)
      if (spanY <= 72) {
        const midX = Math.round((startPt.x + endPt.x) / 2);
        const yTop = Math.round(hMinY - 26);
        const yBot = Math.round(hMaxY + 26);
        addCandidate([{x: midX, y: yTop}]);
        addCandidate([{x: midX, y: yBot}]);

        const dxHoriz = endPt.x - startPt.x;
        if (Math.abs(dxHoriz) > 90) {
          const sx = Math.sign(dxHoriz);
          const minHorizX = Math.min(startPt.x, endPt.x) + 28;
          const maxHorizX = Math.max(startPt.x, endPt.x) - 28;
          const xLeft = Math.round(clamp(hMinX - 8, minHorizX, maxHorizX - 24));
          const xRight = Math.round(clamp(hMaxX + 8, xLeft + 24, maxHorizX));
          const orderedPair = sx > 0 ? [xLeft, xRight] : [xRight, xLeft];
          addCandidate([
            {x: orderedPair[0], y: yTop},
            {x: orderedPair[1], y: yTop},
          ]);
          addCandidate([
            {x: orderedPair[0], y: yBot},
            {x: orderedPair[1], y: yBot},
          ]);
          const xTightLeft = Math.round(minHorizX);
          const xTightRight = Math.round(maxHorizX);
          if (xTightRight > xTightLeft + 24) {
            const tightPair = sx > 0 ? [xTightLeft, xTightRight] : [xTightRight, xTightLeft];
            addCandidate([
              {x: tightPair[0], y: yTop},
              {x: tightPair[1], y: yTop},
            ]);
            addCandidate([
              {x: tightPair[0], y: yBot},
              {x: tightPair[1], y: yBot},
            ]);
          }
        }
      }

      // 1. If edge only clips its own SRC or DST table, try gentle local escapes (1-point and opposing 2-point S-escapes)
      if (foreignHitCount === 0 && ownHitCount > 0 && spanY > 64) {
        const lead = clamp(spanY * 0.16, 26, 54);
        const lowY = minEndY + lead;
        const highY = maxEndY - lead;
        const r = activeHits[0];
        const ownSrc = foreignAttachmentRects.get(src.id);
        const ownDst = foreignAttachmentRects.get(dst.id);
        const srcEscY = ownSrc ? Math.round(clamp(goingDown ? ownSrc.maxY + 18 : ownSrc.minY - 18, lowY, highY)) : null;
        const dstEscY = ownDst ? Math.round(clamp(goingDown ? ownDst.minY - 18 : ownDst.maxY + 18, lowY, highY)) : null;
        if (ownSrc && activeHits.includes(ownSrc) && srcEscY !== null) {
          addCandidate([{x: Math.round(startPt.x), y: srcEscY}]);
          addCandidate([{x: Math.round(src.x - src.width * 0.25), y: srcEscY}]);
          addCandidate([{x: Math.round(src.x + src.width * 0.25), y: srcEscY}]);
          addCandidate([{x: Math.round(ownSrc.minX - 22), y: srcEscY}]);
          addCandidate([{x: Math.round(ownSrc.maxX + 22), y: srcEscY}]);
        }
        if (ownDst && activeHits.includes(ownDst) && dstEscY !== null) {
          addCandidate([{x: Math.round(endPt.x), y: dstEscY}]);
          addCandidate([{x: Math.round(endPt.x - 28), y: dstEscY}]);
          addCandidate([{x: Math.round(endPt.x + 28), y: dstEscY}]);
          addCandidate([{x: Math.round(ownDst.minX - 22), y: dstEscY}]);
          addCandidate([{x: Math.round(ownDst.maxX + 22), y: dstEscY}]);
        }
        if (ownSrc && ownDst && srcEscY !== null && dstEscY !== null) {
          const y1 = srcEscY;
          const y2 =
            Math.abs(dstEscY - y1) < 8
              ? Math.round(clamp(y1 + (goingDown ? 10 : -10), lowY, highY))
              : dstEscY;
          const validPairOrder = goingDown ? y2 > y1 + 4 : y2 < y1 - 4;
          if (validPairOrder) {
            const sxOpts = [
              Math.round(startPt.x),
              Math.round(ownSrc.minX - 22),
              Math.round(ownSrc.maxX + 22),
            ];
            const dxOpts = [
              Math.round(endPt.x),
              Math.round(ownDst.minX - 22),
              Math.round(ownDst.maxX + 22),
            ];
            for (const sx of sxOpts) {
              for (const dxOpt of dxOpts) {
                addCandidate([
                  {x: sx, y: y1},
                  {x: dxOpt, y: y2},
                ]);
              }
            }
          }
        }
      }

      // 2. Per-hit local lanes, open inter-table gap lanes, staggered side-by-side lanes, and outer fallback lanes
      const candidateXs = new Set<number>();
      const corridorMinX = Math.min(startPt.x, endPt.x, hMinX) - 240;
      const corridorMaxX = Math.max(startPt.x, endPt.x, hMaxX) + 240;
      const addWithStagger = (xVal: number, stagger = activeHits.length <= 3) => {
        const rx = Math.round(xVal);
        candidateXs.add(rx);
        if (stagger) {
          candidateXs.add(rx - 30);
          candidateXs.add(rx + 30);
        }
      };

      for (const r of activeHits) {
        const localBand = obstaclesAtY(r.minY, r.maxY);
        addWithStagger(r.minX - 24, activeHits.length <= 2);
        addWithStagger(r.maxX + 24, activeHits.length <= 2);
        candidateXs.add(Math.round(pushXClearInBand(r.minX - 24, -1, localBand)));
        candidateXs.add(Math.round(pushXClearInBand(r.maxX + 24, 1, localBand)));
        for (const gx of findOpenGapsInBand(localBand, corridorMinX, corridorMaxX)) {
          addWithStagger(gx, activeHits.length <= 2);
        }
      }

      const leftClearX = pushXClearInBand(hMinX - 24, -1, bandObstacles);
      const rightClearX = pushXClearInBand(hMaxX + 24, 1, bandObstacles);
      addWithStagger(leftClearX, true);
      addWithStagger(rightClearX, true);
      for (const gx of findOpenGapsInBand(bandObstacles, corridorMinX, corridorMaxX)) {
        addWithStagger(gx, activeHits.length <= 2);
      }

      const ownSrcRect = foreignAttachmentRects.get(src.id);
      const ownDstRect = foreignAttachmentRects.get(dst.id);
      const srcCornerY =
        ownSrcRect && !activeHits.includes(ownSrcRect) && spanY > 140
          ? Math.round(clamp(goingDown ? ownSrcRect.maxY + 20 : ownSrcRect.minY - 20, minEndY + 24, maxEndY - 24))
          : null;
      const dstCornerY =
        ownDstRect && !activeHits.includes(ownDstRect) && spanY > 140
          ? Math.round(clamp(goingDown ? ownDstRect.minY - 20 : ownDstRect.maxY + 20, minEndY + 24, maxEndY - 24))
          : null;

      for (const cx of candidateXs) {
        const baseGate = buildMonotonicXGateWaypoints(cx, hMinY, hMaxY);
        addCandidate(baseGate);
        if (
          ownSrcRect &&
          srcCornerY !== null &&
          (goingDown ? srcCornerY < baseGate[0].y - 4 : srcCornerY > baseGate[0].y + 4) &&
          ((startPt.x <= ownSrcRect.minX + 12 && cx > ownSrcRect.minX) ||
            (startPt.x >= ownSrcRect.maxX - 12 && cx < ownSrcRect.maxX))
        ) {
          addCandidate([{x: Math.round(startPt.x), y: srcCornerY}, ...baseGate]);
        }
        if (
          ownDstRect &&
          dstCornerY !== null &&
          (goingDown ? dstCornerY > baseGate[baseGate.length - 1].y + 4 : dstCornerY < baseGate[baseGate.length - 1].y - 4) &&
          ((endPt.x <= ownDstRect.minX + 12 && cx > ownDstRect.minX) ||
            (endPt.x >= ownDstRect.maxX - 12 && cx < ownDstRect.maxX))
        ) {
          addCandidate([...baseGate, {x: Math.round(endPt.x), y: dstCornerY}]);
        }
        if (spanY > 90) {
          const midY = Math.round(clamp((hMinY + hMaxY) / 2, minEndY + 28, maxEndY - 28));
          addCandidate([{x: cx, y: midY}]);
          if (activeHits.length <= 2 && goingDown && endPt.y - midY > 180 && Math.abs(cx - endPt.x) > 70) {
            const postY = Math.round(clamp((midY + endPt.y) * 0.5, midY + 48, endPt.y - 42));
            const postX = Math.round((cx + endPt.x) * 0.5);
            addCandidate([
              {x: cx, y: midY},
              {x: postX, y: postY},
            ]);
          }
        }
      }

      // 3. Multi-tier diagonal corridor pairings (2-tier and up to 3-tier chains)
      if (activeHits.length >= 2 && spanY > 180) {
        const orderedHits = [...activeHits].sort((a, b) =>
          goingDown ? a.minY - b.minY : b.maxY - a.maxY
        );
        // Cluster into distinct vertical tiers (> 75px apart)
        const tiers: WorldRect[][] = [];
        for (const hr of orderedHits) {
          const lastTier = tiers[tiers.length - 1];
          const hrCy = (hr.minY + hr.maxY) / 2;
          if (!lastTier) {
            tiers.push([hr]);
          } else {
            const lastCy =
              lastTier.reduce((s, r) => s + (r.minY + r.maxY) / 2, 0) / lastTier.length;
            if (Math.abs(hrCy - lastCy) > 75) {
              tiers.push([hr]);
            } else {
              lastTier.push(hr);
            }
          }
        }

        const lead = clamp(spanY * 0.14, 24, 52);
        const lowY = minEndY + lead;
        const highY = maxEndY - lead;

        const tierLanes = (tier: WorldRect[]) => {
          const tMinY = Math.min(...tier.map((r) => r.minY));
          const tMaxY = Math.max(...tier.map((r) => r.maxY));
          const tMinX = Math.min(...tier.map((r) => r.minX));
          const tMaxX = Math.max(...tier.map((r) => r.maxX));
          const hasOwnDst = Boolean(ownDstRect && tier.includes(ownDstRect));
          const hasOwnSrc = Boolean(ownSrcRect && tier.includes(ownSrcRect));
          let rawY = (tMinY + tMaxY) / 2;
          if (hasOwnDst) {
            rawY = goingDown ? tMinY - 20 : tMaxY + 20;
          } else if (hasOwnSrc) {
            rawY = goingDown ? tMaxY + 20 : tMinY - 20;
          }
          const yMid = Math.round(clamp(rawY, lowY, highY));
          const yTight =
            hasOwnDst
              ? Math.round(clamp(goingDown ? tMinY - 14 : tMaxY + 14, lowY, highY))
              : hasOwnSrc
                ? Math.round(clamp(goingDown ? tMaxY + 14 : tMinY - 14, lowY, highY))
                : yMid;
          const tNorm = Math.abs(endPt.y - startPt.y) > 1 ? (yMid - startPt.y) / (endPt.y - startPt.y) : 0.5;
          const interpX = startPt.x + (endPt.x - startPt.x) * tNorm;
          const isOwnTier = hasOwnSrc || hasOwnDst;
          const band = isOwnTier
            ? obstaclesAtY(
                Math.min(yMid, yTight) - 8,
                Math.max(yMid, yTight) + 8
              )
            : obstaclesAtY(
                Math.min(tMinY, yMid - 8),
                Math.max(tMaxY, yMid + 8)
              );
          const xsSet = new Set<number>([
            ...findOpenGapsInBand(band, corridorMinX, corridorMaxX),
            Math.round(tMinX - 24),
            Math.round(tMaxX + 24),
            Math.round(pushXClearInBand(tMinX - 24, -1, band)),
            Math.round(pushXClearInBand(tMaxX + 24, 1, band)),
            Math.round(interpX),
          ]);
          if (hasOwnSrc) xsSet.add(Math.round(startPt.x));
          if (hasOwnDst) xsSet.add(Math.round(endPt.x));
          const validXs = [...xsSet]
            .filter((x) => !band.some((obs) => x >= obs.minX - 10 && x <= obs.maxX + 10))
            .sort((a, b) => Math.abs(a - interpX) - Math.abs(b - interpX));
          const xsWithStagger: number[] = [...validXs];
          const seenXs = new Set<number>(validXs);
          for (const vx of validXs.slice(0, 3)) {
            for (const offset of [-24, 24]) {
              const cx = vx + offset;
              if (
                !seenXs.has(cx) &&
                !band.some((obs) => cx >= obs.minX - 6 && cx <= obs.maxX + 6)
              ) {
                seenXs.add(cx);
                xsWithStagger.push(cx);
              }
            }
          }
          const isTallMid = !hasOwnSrc && !hasOwnDst && tMaxY - tMinY > 70 && highY - lowY > 60;
          const yTop = Math.round(clamp(tMinY - 14, lowY, highY - 24));
          const yBot = Math.round(clamp(tMaxY + 14, yTop + 24, highY));
          return {
            y: yMid,
            yTight,
            yFirst: isTallMid ? (goingDown ? yTop : yBot) : yMid,
            ySecond: isTallMid ? (goingDown ? yBot : yTop) : yMid,
            isTallMid,
            interpX,
            xs: xsWithStagger.length > 0 ? xsWithStagger : validXs,
          };
        };

        const tierResults = tiers.map(tierLanes);
        // Greedy trajectory-hugging multi-tier corridor walk across all non-overlapping hit tiers
        const greedyChain: CanvasPoint[] = [];
        for (const tr of tierResults) {
          if (tr.xs.length === 0) continue;
          const prev = greedyChain[greedyChain.length - 1];
          const firstY = tr.yFirst;
          if (tr.isTallMid && Math.abs(tr.ySecond - tr.yFirst) >= 24) {
            const adjFirstY = prev
              ? goingDown
                ? Math.max(firstY, prev.y + 6)
                : Math.min(firstY, prev.y - 6)
              : firstY;
            const spanOk = goingDown ? tr.ySecond > adjFirstY + 20 : tr.ySecond < adjFirstY - 20;
            if (spanOk) {
              greedyChain.push({x: tr.xs[0], y: adjFirstY});
              greedyChain.push({x: tr.xs[0], y: tr.ySecond});
              continue;
            }
          }
          if (prev && (goingDown ? firstY <= prev.y + 20 : firstY >= prev.y - 20)) continue;
          greedyChain.push({x: tr.xs[0], y: tr.y});
        }
        if (greedyChain.length >= 2) {
          addCandidate(greedyChain);
          const g0 = greedyChain[0];
          const g1 = greedyChain[1];
          if (
            ownSrcRect &&
            tierResults[0]?.isTallMid &&
            (goingDown ? ownSrcRect.maxY < g0.y + 24 : ownSrcRect.minY > g0.y - 24)
          ) {
            const srcGateY = Math.round(
              clamp(goingDown ? ownSrcRect.maxY + 16 : ownSrcRect.minY - 16, lowY, highY)
            );
            const adjEntryY = goingDown
              ? Math.max(g0.y, srcGateY + 6)
              : Math.min(g0.y, srcGateY - 6);
            if (goingDown ? g1.y > adjEntryY + 16 : g1.y < adjEntryY - 16) {
              for (const laneX of tierResults[0].xs.slice(0, 3)) {
                const crossesRight = startPt.x < ownSrcRect.minX && laneX > ownSrcRect.minX;
                const crossesLeft = startPt.x > ownSrcRect.maxX && laneX < ownSrcRect.maxX;
                if (!crossesRight && !crossesLeft) continue;
                const clearSrcX = Math.round(
                  crossesRight ? ownSrcRect.minX - 24 : ownSrcRect.maxX + 24
                );
                addCandidate([
                  {x: clearSrcX, y: srcGateY},
                  {x: laneX, y: adjEntryY},
                  {x: laneX, y: g1.y},
                  ...greedyChain.slice(2),
                ]);
              }
            }
          }
        }
        if (tierResults.length >= 2 && tierResults[1].isTallMid && tierResults[0].xs.length > 0 && tierResults[1].xs.length > 0) {
          const t0 = tierResults[0];
          const t1 = tierResults[1];
          const y0List = Math.abs(t0.y - t0.yTight) >= 4 ? [t0.yTight, t0.y] : [t0.yTight];
          for (const y0 of y0List) {
            const yGate = goingDown ? Math.max(t1.yFirst, y0 + 6) : Math.min(t1.yFirst, y0 - 6);
            const gateOk = goingDown ? t1.ySecond > yGate + 20 : t1.ySecond < yGate - 20;
            if (gateOk) {
              for (const x0 of t0.xs.slice(0, 3)) {
                for (const x1 of t1.xs.slice(0, 3)) {
                  addCandidate([
                    {x: x0, y: y0},
                    {x: x1, y: yGate},
                    {x: x1, y: t1.ySecond},
                  ]);
                }
              }
            }
          }
        }

        if (tierResults.length >= 2) {
          const tFirst = tierResults[0];
          const tLast = tierResults[tierResults.length - 1];
          const validOrder2 = goingDown ? tLast.y > tFirst.y + 8 : tFirst.y > tLast.y + 8;
          if (validOrder2) {
            for (const x1 of tFirst.xs.slice(0, 4)) {
              for (const x2 of tLast.xs.slice(0, 4)) {
                addCandidate([
                  {x: x1, y: tFirst.y},
                  {x: x2, y: tLast.y},
                ]);
              }
            }
          }
          const validTight2 = goingDown
            ? tLast.yTight > tFirst.yTight + 8
            : tFirst.yTight > tLast.yTight + 8;
          if (
            validTight2 &&
            (Math.abs(tFirst.yTight - tFirst.y) >= 10 || Math.abs(tLast.yTight - tLast.y) >= 10)
          ) {
            for (const x1 of tFirst.xs.slice(0, 3)) {
              for (const x2 of tLast.xs.slice(0, 3)) {
                addCandidate([
                  {x: x1, y: tFirst.yTight},
                  {x: x2, y: tLast.yTight},
                ]);
              }
            }
          }
          if (tierResults.length >= 3) {
            const lim3 = tierResults.length >= 4 ? 2 : 3;
            for (let mIdx = 1; mIdx < tierResults.length - 1; mIdx++) {
              const tMid = tierResults[mIdx];
              const validOrder3 = goingDown
                ? tMid.y > tFirst.y + 28 && tLast.y > tMid.y + 28
                : tFirst.y > tMid.y + 28 && tMid.y > tLast.y + 28;
              if (validOrder3) {
                for (const x1 of tFirst.xs.slice(0, lim3)) {
                  for (const x2 of tMid.xs.slice(0, lim3)) {
                    for (const x3 of tLast.xs.slice(0, lim3)) {
                      addCandidate([
                        {x: x1, y: tFirst.y},
                        {x: x2, y: tMid.y},
                        {x: x3, y: tLast.y},
                      ]);
                    }
                  }
                }
              }
            }
          }
        }
      }

      return candidateSets;
    };

    const refMidX =
      edge.controlPoints && edge.controlPoints.length > 0
        ? edge.controlPoints.reduce((s, p) => s + p.x, 0) / edge.controlPoints.length
        : (startPt.x + endPt.x) / 2;
    const refMidY =
      edge.controlPoints && edge.controlPoints.length > 0
        ? edge.controlPoints.reduce((s, p) => s + p.y, 0) / edge.controlPoints.length
        : (startPt.y + endPt.y) / 2;

    const evaluateCandidates = (
      candidateSets: CanvasPoint[][],
      hCenter: CanvasPoint
    ): {
      bestWaypoints: CanvasPoint[];
      bestScore: number;
      bestHits: {hitRects: WorldRect[]; foreignHits: number; ownHits: number};
      bestSampled: SampledEdgeGeometry;
    } => {
      let bestWaypoints = candidateSets[0] ?? [{x: Math.round(refMidX), y: Math.round(refMidY)}];
      let bestScore = Infinity;
      let bestHits = {hitRects: [] as WorldRect[], foreignHits: 0, ownHits: 0};
      let bestSampled = sampled;

      for (const candWps of candidateSets) {
        const repPt = candWps[Math.floor(candWps.length / 2)];
        const distCost = Math.hypot(repPt.x - refMidX, repPt.y - refMidY);

        let candidateControlPoints: CanvasPoint[];
        if (edge.controlPoints && edge.controlPoints.length > 0) {
          let nearestIdx = 0;
          let nearestDist = Infinity;
          edge.controlPoints.forEach((cp, idx) => {
            const d = Math.hypot(cp.x - hCenter.x, cp.y - hCenter.y);
            if (d < nearestDist) {
              nearestDist = d;
              nearestIdx = idx;
            }
          });
          candidateControlPoints = [
            ...edge.controlPoints.slice(0, nearestIdx),
            ...candWps,
            ...edge.controlPoints.slice(nearestIdx + 1),
          ];
        } else {
          candidateControlPoints = candWps;
        }

        const testEdge: CanvasEdge = {
          ...edge,
          controlPoints: candidateControlPoints,
        };
        const testSampled = sampleEdgeGeometry(
          src,
          dst,
          testEdge,
          fb,
          fbIdx,
          options.routingMode,
          false,
          routingCtx
        );

        const testHits = countHits(testSampled.points, src.id, dst.id);
        const stillHits = testHits.foreignHits * 2 + testHits.ownHits;
        if (stillHits * 100000 >= bestScore) {
          continue;
        }

        // Penalize Y reversals and self-intersections heavily so figure-8 spirals can never win
        let reversalPenalty = 0;
        if (spanY > 72) {
          const pts = testSampled.points;
          let minYSeen = Infinity;
          let maxYSeen = -Infinity;
          let maxBackward = 0;
          for (let i = 1; i < pts.length; i++) {
            const dyStep = pts[i].y - pts[i - 1].y;
            if (goingDown && dyStep < -6) maxBackward += -dyStep;
            if (!goingDown && dyStep > 6) maxBackward += dyStep;
          }
          for (const pt of pts) {
            if (pt.y < minYSeen) minYSeen = pt.y;
            if (pt.y > maxYSeen) maxYSeen = pt.y;
          }
          const overshoot = goingDown
            ? Math.max(0, startPt.y - minYSeen - 14) + Math.max(0, maxYSeen - endPt.y - 14)
            : Math.max(0, maxYSeen - startPt.y - 14) + Math.max(0, endPt.y - minYSeen - 14);
          if (maxBackward > 14 || overshoot > 14) {
            reversalPenalty += 50000 + (maxBackward + overshoot) * 20;
          }
        }
        if (polylineHasSelfIntersection(testSampled.points)) {
          reversalPenalty += 80000;
        }

        const crossMetrics = countPlacedCrossings(
          testSampled.points,
          edge.id,
          src.id,
          dst.id,
          testSampled.anchors.start,
          testSampled.anchors.end,
          candidateControlPoints
        );
        const edgeCrossPenalty =
          crossMetrics.crossings * 15000 +
          crossMetrics.extraCrossings * 28000 +
          crossMetrics.sharedCrossings * 10000 +
          crossMetrics.bundleHits * 3500 +
          crossMetrics.proximityPenalty;

        const excessLen = Math.max(0, testSampled.totalLength - directChord);
        const ratioCap = options.routingMode === 'bezier' ? 1.88 : 2.75;
        const curRatio = directChord > 60 ? testSampled.totalLength / directChord : 1;
        const detourPenalty = curRatio > ratioCap ? 35000 + (curRatio - ratioCap) * 20000 : 0;
        const score =
          stillHits * 100000 +
          reversalPenalty +
          detourPenalty +
          edgeCrossPenalty +
          excessLen * 2.5 +
          distCost * 0.35 +
          candWps.length * 14;

        if (score < bestScore) {
          bestScore = score;
          bestWaypoints = candidateControlPoints;
          bestHits = testHits;
          bestSampled = testSampled;
        }
      }

      return {bestWaypoints, bestScore, bestHits, bestSampled};
    };

    const hitCenter = {
      x: (Math.min(...initialHits.hitRects.map((r) => r.minX)) + Math.max(...initialHits.hitRects.map((r) => r.maxX))) / 2,
      y: (Math.min(...initialHits.hitRects.map((r) => r.minY)) + Math.max(...initialHits.hitRects.map((r) => r.maxY))) / 2,
    };

    const pass1Candidates = buildCandidatesForHits(
      initialHits.hitRects,
      initialHits.foreignHits,
      initialHits.ownHits
    );
    let chosen = evaluateCandidates(pass1Candidates, hitCenter);

    // Pass 2: if the chosen curve grazed/hit a newly encountered obstacle (or own src/dst table pair), solve jointly
    if (chosen.bestHits.hitRects.length > 0 && (!edge.controlPoints || edge.controlPoints.length === 0)) {
      const mergedHits = [...initialHits.hitRects];
      for (const r of chosen.bestHits.hitRects) {
        if (!mergedHits.includes(r)) mergedHits.push(r);
      }
      if (mergedHits.length === initialHits.hitRects.length && chosen.bestHits.ownHits > 0) {
        const ownSrc = foreignAttachmentRects.get(src.id);
        const ownDst = foreignAttachmentRects.get(dst.id);
        if (ownSrc && !mergedHits.includes(ownSrc) && ownSrc.maxY >= minEndY - 24 && ownSrc.minY <= maxEndY + 24) {
          mergedHits.push(ownSrc);
        }
        if (ownDst && !mergedHits.includes(ownDst) && ownDst.maxY >= minEndY - 24 && ownDst.minY <= maxEndY + 24) {
          mergedHits.push(ownDst);
        }
      }
      if (mergedHits.length > initialHits.hitRects.length) {
        const pass2Candidates = buildCandidatesForHits(
          mergedHits,
          initialHits.foreignHits + chosen.bestHits.foreignHits,
          initialHits.ownHits + chosen.bestHits.ownHits
        );
        const pass2 = evaluateCandidates(pass2Candidates, hitCenter);
        if (pass2.bestScore < chosen.bestScore) {
          chosen = pass2;
        }
      }
    }

    anyAdjusted = true;
    result[index] = {
      ...edge,
      controlPoints: chosen.bestWaypoints,
    };
    placedPolylines.push(
      makePlacedEntry(
        edge.id,
        src.id,
        dst.id,
        chosen.bestSampled.anchors.start,
        chosen.bestSampled.anchors.end,
        chosen.bestSampled.points,
        chosen.bestWaypoints
      )
    );
  }

  const runSyncedCleanup = () => {
    const syncedCtx = buildEdgeRoutingContext(exportNodeMap, result, footprints, {
      isFeedbackFn: isFeedback,
      forceAutoRouting: false,
      preserveUserRoutes: true,
    });
    let syncFb = 0;
    for (let i = 0; i < result.length; i++) {
      const edge = result[i];
      if (edge.isAbstractDomainFlow || edge.sourceId === edge.targetId) continue;
      const src = exportNodeMap.get(edge.sourceId);
      const dst = exportNodeMap.get(edge.targetId);
      if (!src || !dst) continue;
      const fb = isFeedback(edge);
      const fbIdx = fb ? syncFb++ : 0;
      const reSampled = sampleEdgeGeometry(src, dst, edge, fb, fbIdx, options.routingMode, false, syncedCtx);
      const hits = countHits(reSampled.points, src.id, dst.id);
      if (hits.hitRects.length === 0 || !edge.controlPoints || edge.controlPoints.length === 0) continue;

      const goingDownSync = reSampled.anchors.end.y >= reSampled.anchors.start.y;
      const syncTrySet: CanvasPoint[][] = [];
      for (const hr of hits.hitRects) {
        let bestIdx = 0;
        let bestDist = Infinity;
        const hCx = (hr.minX + hr.maxX) / 2;
        const hCy = (hr.minY + hr.maxY) / 2;
        edge.controlPoints.forEach((cp, idx) => {
          const d = Math.hypot(cp.x - hCx, cp.y - hCy);
          if (d < bestDist) {
            bestDist = d;
            bestIdx = idx;
          }
        });
        const base = edge.controlPoints[bestIdx];
        const leftX = Math.min(base.x, hr.minX - 36);
        const rightX = Math.max(base.x, hr.maxX + 36);
        const variants: CanvasPoint[] = [
          {x: leftX, y: base.y},
          {x: rightX, y: base.y},
          {x: Math.round(hr.minX - 32), y: Math.round(hCy)},
          {x: Math.round(hr.maxX + 32), y: Math.round(hCy)},
          {x: leftX, y: Math.round(hr.minY - 26)},
          {x: leftX, y: Math.round(hr.maxY + 26)},
          {x: rightX, y: Math.round(hr.minY - 26)},
          {x: rightX, y: Math.round(hr.maxY + 26)},
        ];
        for (const v of variants) {
          if (
            Math.abs(reSampled.anchors.end.y - reSampled.anchors.start.y) > 80 &&
            (v.y < Math.min(reSampled.anchors.start.y, reSampled.anchors.end.y) - 8 ||
              v.y > Math.max(reSampled.anchors.start.y, reSampled.anchors.end.y) + 8)
          ) {
            continue;
          }
          const cand = edge.controlPoints.map((cp, idx) => (idx === bestIdx ? v : cp));
          const monoOk = cand.every((cp, idx) =>
            idx === 0 || (goingDownSync ? cp.y >= cand[idx - 1].y + 12 : cp.y <= cand[idx - 1].y - 12)
          );
          if (monoOk || edge.controlPoints.length === 1) syncTrySet.push(cand);
        }
        if (Math.abs(base.y - hCy) > 80) {
          const minYBound = Math.min(reSampled.anchors.start.y, reSampled.anchors.end.y) + 8;
          const maxYBound = Math.max(reSampled.anchors.start.y, reSampled.anchors.end.y) - 8;
          const insYs = new Set<number>([
            Math.round(hCy),
            Math.round(hr.minY - 26),
            Math.round(hr.maxY + 26),
          ]);
          for (const [, attR] of foreignAttachmentRects) {
            if (attR.maxY >= hr.minY - 40 && attR.minY <= hr.maxY + 120) {
              insYs.add(Math.round(attR.minY - 22));
              insYs.add(Math.round(attR.maxY + 22));
            }
          }
          for (const insX of [Math.round(hr.minX - 30), Math.round(hr.maxX + 30)]) {
            for (const insY of insYs) {
              if (Math.abs(reSampled.anchors.end.y - reSampled.anchors.start.y) > 80 && (insY < minYBound || insY > maxYBound)) {
                continue;
              }
              const insPt = {x: insX, y: insY};
              const cand = [...edge.controlPoints, insPt].sort((a, b) =>
                goingDownSync ? a.y - b.y : b.y - a.y
              );
              const monoOk = cand.every((cp, idx) =>
                idx === 0 || (goingDownSync ? cp.y >= cand[idx - 1].y + 12 : cp.y <= cand[idx - 1].y - 12)
              );
              if (monoOk) syncTrySet.push(cand);
            }
          }
        }
      }
      let bestCheckEdge: CanvasEdge | null = null;
      let bestCheckScore = hits.foreignHits * 2 + hits.ownHits;
      const dySpanSync = Math.abs(reSampled.anchors.end.y - reSampled.anchors.start.y);
      for (const candCps of syncTrySet) {
        const checkEdge: CanvasEdge = {...edge, controlPoints: candCps};
        const checkSampled = sampleEdgeGeometry(src, dst, checkEdge, fb, fbIdx, options.routingMode, false, syncedCtx);
        if (dySpanSync > 80) {
          let maxRev = 0;
          for (let k = 1; k < checkSampled.points.length; k++) {
            const sdy = checkSampled.points[k].y - checkSampled.points[k - 1].y;
            if (goingDownSync && sdy < -4) maxRev += -sdy;
            if (!goingDownSync && sdy > 4) maxRev += sdy;
          }
          if (maxRev >= 18) continue;
        }
        const checkHits = countHits(checkSampled.points, src.id, dst.id);
        const pen = checkHits.foreignHits * 2 + checkHits.ownHits;
        if (pen < bestCheckScore) {
          bestCheckScore = pen;
          bestCheckEdge = checkEdge;
        }
      }
      if (bestCheckEdge) {
        result[i] = bestCheckEdge;
        anyAdjusted = true;
      }
    }
  };

  if (anyAdjusted) {
    runSyncedCleanup();
  }

  // Pass 3: De-tangling & anti-merging polish for double-crossings and near-parallel curve bundling
  const prePolishResult = [...result];
  {
    const polishCtx = buildEdgeRoutingContext(exportNodeMap, result, footprints, {
      isFeedbackFn: isFeedback,
      forceAutoRouting: false,
      preserveUserRoutes: true,
    });
    const entryByIndex = new Map<number, PlacedEdgeEntry>();
    let polishFb = 0;
    for (let i = 0; i < result.length; i++) {
      const edge = result[i];
      if (edge.isAbstractDomainFlow || edge.sourceId === edge.targetId) continue;
      const src = exportNodeMap.get(edge.sourceId);
      const dst = exportNodeMap.get(edge.targetId);
      if (!src || !dst) continue;
      const fb = isFeedback(edge);
      const fbIdx = fb ? polishFb++ : 0;
      const s = sampleEdgeGeometry(src, dst, edge, fb, fbIdx, options.routingMode, false, polishCtx);
      entryByIndex.set(
        i,
        makePlacedEntry(
          edge.id,
          src.id,
          dst.id,
          s.anchors.start,
          s.anchors.end,
          s.points,
          edge.controlPoints ? [...edge.controlPoints] : []
        )
      );
    }

    const needsPolish = (m: ReturnType<typeof countPlacedCrossings>): boolean =>
      m.extraCrossings > 0 ||
      m.sharedCrossings > 0 ||
      (m.crossings === 0 && m.minMidDist < 11.5) ||
      m.maxMergeSpan > 34;

    const poolAll = [...entryByIndex.values()];
    const flaggedIndices: number[] = [];
    for (const [idx, entry] of entryByIndex) {
      if (userLockedEdgeIds.has(entry.edgeId)) continue;
      const metrics = countPlacedCrossings(
        entry.points,
        entry.edgeId,
        entry.srcId,
        entry.dstId,
        entry.startPt,
        entry.endPt,
        entry.waypoints,
        poolAll,
        40
      );
      if (needsPolish(metrics)) {
        flaggedIndices.push(idx);
      }
    }

    if (flaggedIndices.length > 0) {
      let fbRun = 0;
      const fbIndexByPos = new Map<number, number>();
      for (let i = 0; i < result.length; i++) {
        const edge = result[i];
        if (edge.isAbstractDomainFlow || edge.sourceId === edge.targetId) continue;
        if (isFeedback(edge)) fbIndexByPos.set(i, fbRun++);
      }

      // Polish feedback & shorter spans first so inner tight corridors/elbows open before multi-point bypasses adapt
      flaggedIndices.sort((a, b) => {
        const ea = result[a];
        const eb = result[b];
        const fbScore = (isFeedback(eb) ? 1 : 0) - (isFeedback(ea) ? 1 : 0);
        if (fbScore !== 0) return fbScore;
        const cpScore = (ea.controlPoints?.length ? 0 : 1) - (eb.controlPoints?.length ? 0 : 1);
        if (cpScore !== 0) return cpScore;
        const pa = entryByIndex.get(a)!;
        const pb = entryByIndex.get(b)!;
        const la = Math.hypot(pa.endPt.x - pa.startPt.x, pa.endPt.y - pa.startPt.y);
        const lb = Math.hypot(pb.endPt.x - pb.startPt.x, pb.endPt.y - pb.startPt.y);
        return la - lb;
      });

      const scoreCurve = (
        pts: CanvasPoint[],
        edgeId: string,
        srcId: string,
        dstId: string,
        startPt: CanvasPoint,
        endPt: CanvasPoint,
        wps: CanvasPoint[],
        totalLen: number,
        chord: number,
        pool: PlacedEdgeEntry[]
      ) => {
        const m = countPlacedCrossings(pts, edgeId, srcId, dstId, startPt, endPt, wps, pool, 40);
        return {
          metrics: m,
          score:
            m.extraCrossings * 34000 +
            m.crossings * 18000 +
            m.sharedCrossings * 10000 +
            m.proximityPenalty +
            Math.max(0, totalLen - chord) * 1.4,
        };
      };

      for (let sweep = 0; sweep < 2; sweep++) {
        let sweepChanged = false;
        for (const idx of flaggedIndices) {
          const edge = result[idx];
          const entry = entryByIndex.get(idx);
          if (!edge || !entry) continue;
          const src = exportNodeMap.get(edge.sourceId);
          const dst = exportNodeMap.get(edge.targetId);
          if (!src || !dst) continue;
          const fb = isFeedback(edge);
          const fbIdx = fb ? (fbIndexByPos.get(idx) ?? 0) : 0;

          const chord = Math.max(
            1,
            Math.hypot(entry.endPt.x - entry.startPt.x, entry.endPt.y - entry.startPt.y)
          );
          const currentPool = [...entryByIndex.values()];
          const baseSampled = sampleEdgeGeometry(
            src,
            dst,
            edge,
            fb,
            fbIdx,
            options.routingMode,
            false,
            polishCtx
          );
          const baseHits = countHits(baseSampled.points, src.id, dst.id);
          const baseEvalBase = scoreCurve(
            baseSampled.points,
            edge.id,
            src.id,
            dst.id,
            baseSampled.anchors.start,
            baseSampled.anchors.end,
            edge.controlPoints ?? [],
            baseSampled.totalLength,
            chord,
            currentPool
          );
          const baseEval = {
            ...baseEvalBase,
            score: baseEvalBase.score + (baseHits.foreignHits * 2 + baseHits.ownHits) * 80000,
          };
          if (!needsPolish(baseEval.metrics)) {
            continue;
          }

          const dx = entry.endPt.x - entry.startPt.x;
          const dy = entry.endPt.y - entry.startPt.y;
          const nx = -dy / chord;
          const ny = dx / chord;
          const goingDown = entry.endPt.y >= entry.startPt.y;
          const spanY = Math.abs(dy);
          let baseMaxBackward = 0;
          for (let k = 1; k < baseSampled.points.length; k++) {
            const sdy = baseSampled.points[k].y - baseSampled.points[k - 1].y;
            if (goingDown && sdy < -6) baseMaxBackward += -sdy;
            if (!goingDown && sdy > 6) baseMaxBackward += sdy;
          }
          const baseMonoOk = spanY <= 72 || baseMaxBackward <= 12;

          const nudgeCpsList: CanvasPoint[][] = [];
          const offsets = [-84, -60, -42, -28, -18, 18, 28, 42, 60, 84];
          if (edge.controlPoints && edge.controlPoints.length > 0) {
            // Shift entire waypoint chain or individual waypoint laterally / horizontally / vertically
            for (const d of offsets) {
              nudgeCpsList.push(
                edge.controlPoints.map((cp) => ({
                  x: Math.round(cp.x + nx * d),
                  y: Math.round(cp.y + ny * d),
                }))
              );
              nudgeCpsList.push(
                edge.controlPoints.map((cp) => ({
                  x: Math.round(cp.x + d),
                  y: cp.y,
                }))
              );
              if (edge.controlPoints.length === 1) {
                nudgeCpsList.push(
                  edge.controlPoints.map((cp) => ({
                    x: cp.x,
                    y: Math.round(cp.y + d),
                  }))
                );
              }
            }
            const cpStepOffsets =
              baseEval.metrics.maxMergeSpan > 34
                ? [-120, -84, -56, -32, -16, 16, 32, 56, 84, 120]
                : [-60, -36, -18, 18, 36, 60];
            if (edge.controlPoints.length > 1) {
              for (let cpIdx = 0; cpIdx < edge.controlPoints.length; cpIdx++) {
                for (const d of cpStepOffsets) {
                  nudgeCpsList.push(
                    edge.controlPoints.map((cp, k) =>
                      k === cpIdx ? {x: Math.round(cp.x + nx * d), y: Math.round(cp.y + ny * d)} : cp
                    )
                  );
                  nudgeCpsList.push(
                    edge.controlPoints.map((cp, k) =>
                      k === cpIdx ? {x: Math.round(cp.x + d), y: cp.y} : cp
                    )
                  );
                  if (Math.abs(d) <= 64) {
                    nudgeCpsList.push(
                      edge.controlPoints.map((cp, k) =>
                        k === cpIdx ? {x: cp.x, y: Math.round(cp.y + d)} : cp
                      )
                    );
                  }
                }
              }
            }
            // Simplify redundant zig-zag waypoints when double-crossing occurs
            if (baseEval.metrics.extraCrossings > 0 && edge.controlPoints.length >= 2) {
              for (let dropIdx = 0; dropIdx < edge.controlPoints.length; dropIdx++) {
                const dropped = edge.controlPoints.filter((_, k) => k !== dropIdx);
                nudgeCpsList.push(dropped);
                for (let adj = 0; adj < dropped.length; adj++) {
                  for (const hShift of [-32, -16, 16, 32]) {
                    nudgeCpsList.push(
                      dropped.map((cp, k) => (k === adj ? {x: cp.x + hShift, y: cp.y} : cp))
                    );
                  }
                }
              }
            }
            // Insert gentle midpoint along straight-ish segments (>280px, or >150px on double-crossing legs)
            const minSegLen = baseEval.metrics.extraCrossings > 0 ? 150 : 280;
            const chain = [baseSampled.anchors.start, ...edge.controlPoints, baseSampled.anchors.end];
            for (let segIdx = 0; segIdx < chain.length - 1; segIdx++) {
              const a = chain[segIdx];
              const b = chain[segIdx + 1];
              const segLen = Math.hypot(b.x - a.x, b.y - a.y);
              if (segLen <= minSegLen) continue;
              const snx = -(b.y - a.y) / segLen;
              const sny = (b.x - a.x) / segLen;
              const mx = (a.x + b.x) * 0.5;
              const my = (a.y + b.y) * 0.5;
              for (const d of [-52, -32, -18, 0, 18, 32, 52]) {
                const insPt = {x: Math.round(mx + snx * d), y: Math.round(my + sny * d)};
                const inserted = [
                  ...edge.controlPoints.slice(0, segIdx),
                  insPt,
                  ...edge.controlPoints.slice(segIdx),
                ];
                nudgeCpsList.push(inserted);
                if (baseEval.metrics.extraCrossings > 0 && edge.controlPoints.length <= 2) {
                  for (const hShift of [-24, 24]) {
                    nudgeCpsList.push(
                      inserted.map((cp, k) =>
                        k === segIdx ? cp : {x: cp.x + hShift, y: cp.y}
                      )
                    );
                  }
                }
              }
            }
          } else if (baseSampled.points.length >= 5) {
            const pts = baseSampled.points;
            const midPt = pts[Math.floor(pts.length * 0.5)];
            const q1Pt = pts[Math.floor(pts.length * 0.25)];
            const q3Pt = pts[Math.floor(pts.length * 0.75)];
            for (const d of offsets) {
              nudgeCpsList.push([{x: Math.round(midPt.x + nx * d), y: Math.round(midPt.y + ny * d)}]);
              if (chord > 260) {
                nudgeCpsList.push([
                  {x: Math.round(q1Pt.x + nx * d * 0.85), y: Math.round(q1Pt.y + ny * d * 0.85)},
                  {x: Math.round(q3Pt.x + nx * d * 0.85), y: Math.round(q3Pt.y + ny * d * 0.85)},
                ]);
              }
            }
            // Asymmetric single-elbow shifts (pulls curved L-arches clear without overshooting top/bottom asymptote)
            if (chord > 240) {
              for (const d of [-64, -42, -24, 24, 42, 64]) {
                nudgeCpsList.push([{x: Math.round(q1Pt.x + nx * d), y: Math.round(q1Pt.y + ny * d)}]);
                nudgeCpsList.push([{x: Math.round(q3Pt.x + nx * d), y: Math.round(q3Pt.y + ny * d)}]);
                nudgeCpsList.push([{x: Math.round(q1Pt.x + d), y: Math.round(q1Pt.y)}]);
                nudgeCpsList.push([{x: Math.round(q1Pt.x), y: Math.round(q1Pt.y + d)}]);
              }
            }
          }

          let bestCps: CanvasPoint[] | null = null;
          let bestScore = baseEval.score;
          let bestSampled: SampledEdgeGeometry | null = null;

          for (const candCps of nudgeCpsList) {
            const candEdge: CanvasEdge = {...edge, controlPoints: candCps};
            const candSampled = sampleEdgeGeometry(
              src,
              dst,
              candEdge,
              fb,
              fbIdx,
              options.routingMode,
              false,
              polishCtx
            );
            const candChord = Math.max(
              1,
              Math.hypot(
                candSampled.anchors.end.x - candSampled.anchors.start.x,
                candSampled.anchors.end.y - candSampled.anchors.start.y
              )
            );
            if (
              candChord > 60 &&
              candSampled.totalLength / candChord > (options.routingMode === 'bezier' ? 1.82 : 2.65)
            ) {
              continue;
            }
            const candHits = countHits(candSampled.points, src.id, dst.id);
            if (candHits.foreignHits > baseHits.foreignHits || candHits.ownHits > baseHits.ownHits) {
              continue;
            }
            if (polylineHasSelfIntersection(candSampled.points)) continue;
            if (edge.controlPoints && edge.controlPoints.length > 0 && candCps.length > 0) {
              const oldFirst = edge.controlPoints[0];
              const newFirst = candCps[0];
              const oldLast = edge.controlPoints[edge.controlPoints.length - 1];
              const newLast = candCps[candCps.length - 1];
              const oldFirstDx = oldFirst.x - src.x;
              const newFirstDx = newFirst.x - src.x;
              const oldLastDx = oldLast.x - dst.x;
              const newLastDx = newLast.x - dst.x;
              if (
                (Math.abs(oldFirst.y - src.y) <= 90 && oldFirstDx * newFirstDx < 0 && Math.abs(oldFirstDx) > 12) ||
                (Math.abs(oldLast.y - dst.y) <= 90 && oldLastDx * newLastDx < 0 && Math.abs(oldLastDx) > 12)
              ) {
                continue;
              }
            }

            if (spanY > 72) {
              let maxBackward = 0;
              let minYSeen = Infinity;
              let maxYSeen = -Infinity;
              for (let k = 1; k < candSampled.points.length; k++) {
                const sdy = candSampled.points[k].y - candSampled.points[k - 1].y;
                if (goingDown && sdy < -6) maxBackward += -sdy;
                if (!goingDown && sdy > 6) maxBackward += sdy;
              }
              for (const p of candSampled.points) {
                if (p.y < minYSeen) minYSeen = p.y;
                if (p.y > maxYSeen) maxYSeen = p.y;
              }
              const overshoot = goingDown
                ? Math.max(0, candSampled.anchors.start.y - minYSeen - 14) +
                  Math.max(0, maxYSeen - candSampled.anchors.end.y - 14)
                : Math.max(0, maxYSeen - candSampled.anchors.start.y - 14) +
                  Math.max(0, candSampled.anchors.end.y - minYSeen - 14);
              const maxAllowedRev = baseMonoOk ? 14 : Math.max(14, baseMaxBackward + 2);
              if (maxBackward > maxAllowedRev || (baseMonoOk && overshoot > 14)) continue;
            }

            const candEvalBase = scoreCurve(
              candSampled.points,
              edge.id,
              src.id,
              dst.id,
              candSampled.anchors.start,
              candSampled.anchors.end,
              candCps,
              candSampled.totalLength,
              chord,
              currentPool
            );
            const candEval = {
              metrics: candEvalBase.metrics,
              score: candEvalBase.score + (candHits.foreignHits * 2 + candHits.ownHits) * 80000,
            };
            const strictlyFewerExtra = candEval.metrics.extraCrossings < baseEval.metrics.extraCrossings;
            const strictlyBetterCross =
              candEval.metrics.extraCrossings <= baseEval.metrics.extraCrossings &&
              candEval.metrics.crossings <= baseEval.metrics.crossings &&
              candEval.metrics.sharedCrossings <= baseEval.metrics.sharedCrossings;
            const zeroCrossSeparation =
              baseEval.metrics.crossings === 0 &&
              candEval.metrics.crossings === 0 &&
              baseEval.metrics.minMidDist < 6.0;
            const minGain = zeroCrossSeparation ? 150 : 350;
            if (
              strictlyBetterCross &&
              (strictlyFewerExtra ? candEval.score < bestScore : candEval.score < bestScore - minGain)
            ) {
              bestScore = candEval.score;
              bestCps = candCps;
              bestSampled = candSampled;
            }
          }

          if (bestCps && bestSampled) {
            anyAdjusted = true;
            sweepChanged = true;
            result[idx] = {...edge, controlPoints: bestCps};
            entryByIndex.set(
              idx,
              makePlacedEntry(
                edge.id,
                src.id,
                dst.id,
                bestSampled.anchors.start,
                bestSampled.anchors.end,
                bestSampled.points,
                bestCps
              )
            );
          }
        }
        if (!sweepChanged) break;
      }
    }
  }

  // Verify Pass 3 changes didn't shift any shared port into an obstacle; revert only the colliding Polish edge
  if (anyAdjusted) {
    const finalCtx = buildEdgeRoutingContext(exportNodeMap, result, footprints, {
      isFeedbackFn: isFeedback,
      forceAutoRouting: false,
      preserveUserRoutes: true,
    });
    let finalFb = 0;
    for (let i = 0; i < result.length; i++) {
      const edge = result[i];
      if (edge.isAbstractDomainFlow || edge.sourceId === edge.targetId) continue;
      const src = exportNodeMap.get(edge.sourceId);
      const dst = exportNodeMap.get(edge.targetId);
      if (!src || !dst) continue;
      const fb = isFeedback(edge);
      const fbIdx = fb ? finalFb++ : 0;
      const finalSampled = sampleEdgeGeometry(src, dst, edge, fb, fbIdx, options.routingMode, false, finalCtx);
      const hits = countHits(finalSampled.points, src.id, dst.id);
      if (hits.hitRects.length > 0 && prePolishResult[i]?.controlPoints !== edge.controlPoints) {
        result[i] = prePolishResult[i];
      }
    }
  }

  return anyAdjusted ? result : translated;
}

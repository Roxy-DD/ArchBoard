import type {
  CanvasEdge,
  CanvasNode,
  DisplayMode,
  InfoSegment,
  NodeLayoutOverride,
} from '../types/canvas';
import {autoChooseNodeBarSides} from './edgeGeometry';
import {evaluateGraphAlgebra, isEdgeFeedback} from './infoFlowAlgebra';
import {computeAllNodeFootprints} from './visualFootprint';

interface TracePlacedBox {
  id: string;
  role: CanvasNode['role'];
  cx: number;
  cy: number;
  leftExtent: number;
  rightExtent: number;
  topExtent: number;
  bottomExtent: number;
  side: 'left' | 'right';
  origX: number;
  origY: number;
}

/**
 * Computes a non-destructive temporary coordinate + attachment-side projection when tracing
 * a field lifecycle or composite provenance chain:
 * 1. Straightens the forward solid mainline spine top-to-bottom along `anchorX`.
 * 2. Auto-senses collision-free `barSide` / `labelSide` for every traced node so bars/tables
 *    stay strictly opposite branch wires and skip-layer corridors.
 * 3. Reserves a clean spine-to-branch wire gutter and places branch nodes strictly right of
 *    the resolved spine visual footprint so zero horizontal or vertical occlusion occurs.
 * 4. Clears background uninvolved nodes cleanly outside the active trace corridor.
 */
export function computeTraceFocusedLayout(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  visitedNodeIds: string[],
  traversedEdgeIds: string[],
  originNodeId: string,
  segments: InfoSegment[] = [],
  displayMode: DisplayMode = 'bars'
): Record<string, NodeLayoutOverride> {
  if (visitedNodeIds.length <= 1) return {};

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const visitedSet = new Set(visitedNodeIds.filter((id) => nodeMap.has(id)));
  const traversedSet = new Set(traversedEdgeIds);

  if (visitedSet.size <= 1) return {};

  const concreteEdges = edges.filter(
    (e) => !e.isAbstractDomainFlow && nodeMap.has(e.sourceId) && nodeMap.has(e.targetId)
  );
  const evaluations = evaluateGraphAlgebra(nodes, concreteEdges, segments);

  // Anchor around original trace centroid
  let sumX = 0;
  let sumY = 0;
  for (const id of visitedSet) {
    const n = nodeMap.get(id)!;
    sumX += n.x;
    sumY += n.y;
  }
  const anchorX = Math.round(sumX / visitedSet.size);
  const anchorY = Math.round(sumY / visitedSet.size);

  // Build forward solid DAG among visited nodes
  const fwdOut = new Map<string, string[]>();
  const inDeg = new Map<string, number>();
  for (const id of visitedSet) {
    fwdOut.set(id, []);
    inDeg.set(id, 0);
  }

  for (const e of edges) {
    if (!traversedSet.has(e.id)) continue;
    if (isEdgeFeedback(e, nodeMap) || e.sourceId === e.targetId) continue;
    if (!visitedSet.has(e.sourceId) || !visitedSet.has(e.targetId)) continue;
    const list = fwdOut.get(e.sourceId)!;
    if (!list.includes(e.targetId)) {
      list.push(e.targetId);
      inDeg.set(e.targetId, (inDeg.get(e.targetId) ?? 0) + 1);
    }
  }

  // Topological longest path distances
  const dist = new Map<string, number>();
  const parentOf = new Map<string, string | null>();
  for (const id of visitedSet) {
    dist.set(id, 0);
    parentOf.set(id, null);
  }

  const queue: string[] = [];
  if (visitedSet.has(originNodeId) && (inDeg.get(originNodeId) ?? 0) === 0) {
    queue.push(originNodeId);
  }
  for (const id of visitedSet) {
    if ((inDeg.get(id) ?? 0) === 0 && id !== originNodeId) {
      queue.push(id);
    }
  }

  const topo: string[] = [];
  let head = 0;
  while (head < queue.length) {
    const u = queue[head++];
    topo.push(u);
    const uDist = dist.get(u) ?? 0;
    for (const v of fwdOut.get(u) ?? []) {
      if (uDist + 1 > (dist.get(v) ?? 0)) {
        dist.set(v, uDist + 1);
        parentOf.set(v, u);
      }
      const d = (inDeg.get(v) ?? 0) - 1;
      inDeg.set(v, d);
      if (d === 0) queue.push(v);
    }
  }

  for (const id of visitedSet) {
    if (!topo.includes(id)) topo.push(id);
  }

  // Extract deepest terminal spine node
  let spineEnd = originNodeId;
  let maxD = -1;
  for (const id of topo) {
    const d = dist.get(id) ?? 0;
    const roleBonus = nodeMap.get(id)?.role === 'sink' ? 0.5 : 0;
    if (d + roleBonus > maxD) {
      maxD = d + roleBonus;
      spineEnd = id;
    }
  }

  const spineSet = new Set<string>();
  let curr: string | null = spineEnd;
  let guard = 0;
  while (curr && guard++ <= visitedSet.size) {
    spineSet.add(curr);
    curr = parentOf.get(curr) ?? null;
  }
  if (visitedSet.has(originNodeId)) spineSet.add(originNodeId);

  // Bucket nodes by rank
  const rankMap = new Map<number, string[]>();
  let maxRank = 0;
  for (const id of topo) {
    const r = dist.get(id) ?? 0;
    maxRank = Math.max(maxRank, r);
    const arr = rankMap.get(r) ?? [];
    arr.push(id);
    rankMap.set(r, arr);
  }

  const TRACE_GAP_Y = 76;
  const TRACE_GUTTER_X = 96;

  // Helper placing all traced nodes given the current working node array (with candidate barSide/labelSide)
  const placeTracedRows = (workingNodes: CanvasNode[]) => {
    const fpMap = computeAllNodeFootprints(workingNodes, concreteEdges, evaluations, displayMode);
    let spineMaxRightExtent = 68;
    for (const sid of spineSet) {
      const sfp = fpMap.get(sid);
      if (sfp) {
        spineMaxRightExtent = Math.max(spineMaxRightExtent, sfp.rightExtent);
      }
    }

    const rowMaxTop: number[] = [];
    const rowMaxBot: number[] = [];
    for (let r = 0; r <= maxRank; r++) {
      const rowIds = rankMap.get(r) ?? [];
      let mt = 64;
      let mb = 64;
      for (const id of rowIds) {
        const fp = fpMap.get(id);
        if (fp) {
          mt = Math.max(mt, fp.topExtent);
          mb = Math.max(mb, fp.bottomExtent);
        }
      }
      rowMaxTop.push(mt);
      rowMaxBot.push(mb);
    }

    const rawRowY: number[] = [0];
    for (let r = 1; r <= maxRank; r++) {
      rawRowY.push(rawRowY[r - 1] + rowMaxBot[r - 1] + TRACE_GAP_Y + rowMaxTop[r]);
    }
    const midRawY = (rawRowY[0] + rawRowY[rawRowY.length - 1]) / 2;
    const rowY = rawRowY.map((y) => Math.round(anchorY + y - midRawY));

    const posMap = new Map<string, {x: number; y: number}>();
    let cMinX = Infinity;
    let cMaxX = -Infinity;
    let cMinY = Infinity;
    let cMaxY = -Infinity;

    for (let r = 0; r <= maxRank; r++) {
      const rowIds = rankMap.get(r) ?? [];
      if (rowIds.length === 0) continue;

      rowIds.sort((a, b) => {
        const sa = spineSet.has(a) ? 0 : 1;
        const sb = spineSet.has(b) ? 0 : 1;
        if (sa !== sb) return sa - sb;
        return (nodeMap.get(a)?.x ?? 0) - (nodeMap.get(b)?.x ?? 0);
      });

      const spineIdx = rowIds.findIndex((id) => spineSet.has(id));
      let cursorRightX = anchorX + spineMaxRightExtent;
      const py = rowY[r];

      rowIds.forEach((id, idx) => {
        const fp = fpMap.get(id);
        const le = fp?.leftExtent ?? 60;
        const re = fp?.rightExtent ?? 220;
        const te = fp?.topExtent ?? 60;
        const be = fp?.bottomExtent ?? 60;

        let px: number;
        if (idx === spineIdx) {
          px = anchorX;
          cursorRightX = Math.max(anchorX + spineMaxRightExtent, px + re);
        } else {
          px = Math.round(cursorRightX + TRACE_GUTTER_X + le);
          cursorRightX = px + re;
        }

        posMap.set(id, {x: px, y: py});
        cMinX = Math.min(cMinX, px - le);
        cMaxX = Math.max(cMaxX, px + re);
        cMinY = Math.min(cMinY, py - te);
        cMaxY = Math.max(cMaxY, py + be);
      });
    }

    return {
      fpMap,
      posMap,
      corrMinX: cMinX,
      corrMaxX: cMaxX,
      corrMinY: cMinY,
      corrMaxY: cMaxY,
    };
  };

  // Pass 1: Seed bilateral swimlanes when branches exist, then auto-sense collision-free barSide/labelSide
  const tracedEdges = concreteEdges.filter(
    (e) => traversedSet.has(e.id) && visitedSet.has(e.sourceId) && visitedSet.has(e.targetId)
  );
  const hasBranches = visitedSet.size > spineSet.size;
  let workingNodes = nodes.map((n) => {
    if (!hasBranches || !visitedSet.has(n.id)) return {...n};
    const seedSide: 'left' | 'right' = spineSet.has(n.id) ? 'left' : 'right';
    const seedLabelSide =
      n.labelSide === 'top' || n.labelSide === 'bottom' ? n.labelSide : seedSide;
    return {...n, barSide: seedSide, labelSide: seedLabelSide};
  });
  let placement = placeTracedRows(workingNodes);

  for (let senseRound = 0; senseRound < 2; senseRound++) {
    const sensedNodes: CanvasNode[] = [];
    for (const n of workingNodes) {
      if (!visitedSet.has(n.id)) continue;
      const p = placement.posMap.get(n.id);
      sensedNodes.push(p ? {...n, x: p.x, y: p.y} : n);
    }

    const sensedSides = autoChooseNodeBarSides(
      sensedNodes,
      tracedEdges,
      evaluations,
      displayMode,
      {
        forceAutoRouting: true,
        isFeedbackFn: (e) => isEdgeFeedback(e, nodeMap),
      }
    );

    let changed = false;
    workingNodes = workingNodes.map((n) => {
      if (!visitedSet.has(n.id)) return n;
      const nextSide = sensedSides.get(n.id);
      if (!nextSide) return n;
      const nextLabelSide =
        n.labelSide === 'top' || n.labelSide === 'bottom' ? n.labelSide : nextSide;
      if (nextSide !== n.barSide || nextLabelSide !== n.labelSide) {
        changed = true;
      }
      return {...n, barSide: nextSide, labelSide: nextLabelSide};
    });

    if (!changed && senseRound > 0) break;
    placement = placeTracedRows(workingNodes);
  }

  const {fpMap: footprints, posMap, corrMinX, corrMaxX, corrMinY, corrMaxY} = placement;
  const overrides: Record<string, NodeLayoutOverride> = {};

  for (const wn of workingNodes) {
    if (!visitedSet.has(wn.id)) continue;
    const pos = posMap.get(wn.id);
    if (!pos) continue;
    overrides[wn.id] = {
      x: pos.x,
      y: pos.y,
      barSide: wn.barSide,
      labelSide: wn.labelSide,
    };
  }

  // Push non-traced background nodes clear of the true asymmetric trace corridor AND each other
  const corrCenterX = (corrMinX + corrMaxX) / 2;
  const CORR_PAD = 88;
  const bgBoxes: TracePlacedBox[] = [];

  for (const n of nodes) {
    if (visitedSet.has(n.id)) continue;
    const fp = footprints.get(n.id);
    const le = fp?.leftExtent ?? n.width / 2 + 16;
    const re = fp?.rightExtent ?? n.width / 2 + 16;
    const te = fp?.topExtent ?? n.height / 2 + 16;
    const be = fp?.bottomExtent ?? n.height / 2 + 16;
    const side: 'left' | 'right' = n.x <= corrCenterX ? 'left' : 'right';

    let cx = n.x;
    const overlapsCorrY = n.y + be > corrMinY - 56 && n.y - te < corrMaxY + 56;
    if (overlapsCorrY) {
      if (side === 'left' && cx + re > corrMinX - CORR_PAD) {
        cx = Math.round(corrMinX - CORR_PAD - re);
      } else if (side === 'right' && cx - le < corrMaxX + CORR_PAD) {
        cx = Math.round(corrMaxX + CORR_PAD + le);
      }
    }

    bgBoxes.push({
      id: n.id,
      role: n.role,
      cx,
      cy: n.y,
      leftExtent: le,
      rightExtent: re,
      topExtent: te,
      bottomExtent: be,
      side,
      origX: n.x,
      origY: n.y,
    });
  }

  // Iteratively separate all background nodes pairwise while clamping against the active trace corridor
  for (let iter = 0; iter < 36; iter++) {
    let anyMoved = false;
    for (let i = 0; i < bgBoxes.length; i++) {
      for (let j = i + 1; j < bgBoxes.length; j++) {
        const a = bgBoxes[i];
        const b = bgBoxes[j];
        const aMinX = a.cx - a.leftExtent;
        const aMaxX = a.cx + a.rightExtent;
        const bMinX = b.cx - b.leftExtent;
        const bMaxX = b.cx + b.rightExtent;
        const aMinY = a.cy - a.topExtent;
        const aMaxY = a.cy + a.bottomExtent;
        const bMinY = b.cy - b.topExtent;
        const bMaxY = b.cy + b.bottomExtent;

        const overlapX = Math.min(aMaxX, bMaxX) - Math.max(aMinX, bMinX) + 52;
        const overlapY = Math.min(aMaxY, bMaxY) - Math.max(aMinY, bMinY) + 48;

        if (overlapX > 0 && overlapY > 0) {
          anyMoved = true;
          if (Math.abs(a.cy - b.cy) < 52 || overlapX <= overlapY * 1.45) {
            const aMid = (aMinX + aMaxX) / 2;
            const bMid = (bMinX + bMaxX) / 2;
            const dir = bMid === aMid ? (i % 2 === 0 ? 1 : -1) : Math.sign(bMid - aMid);
            if (a.side === 'left' && b.side === 'left') {
              if (dir > 0) a.cx -= overlapX + 2;
              else b.cx -= overlapX + 2;
            } else if (a.side === 'right' && b.side === 'right') {
              if (dir > 0) b.cx += overlapX + 2;
              else a.cx += overlapX + 2;
            } else {
              const shift = Math.ceil(overlapX / 2) + 2;
              a.cx -= dir * shift;
              b.cx += dir * shift;
            }
          } else {
            const dir = b.cy === a.cy ? 1 : Math.sign(b.cy - a.cy);
            const shift = Math.ceil(overlapY / 2) + 2;
            a.cy -= dir * shift;
            b.cy += dir * shift;
          }
        }
      }
    }

    // Re-enforce corridor clearance after each separation pass
    for (const b of bgBoxes) {
      const overlapsCorrY =
        b.cy + b.bottomExtent > corrMinY - 56 && b.cy - b.topExtent < corrMaxY + 56;
      if (overlapsCorrY) {
        if (b.side === 'left' && b.cx + b.rightExtent > corrMinX - CORR_PAD) {
          b.cx = Math.round(corrMinX - CORR_PAD - b.rightExtent);
          anyMoved = true;
        } else if (b.side === 'right' && b.cx - b.leftExtent < corrMaxX + CORR_PAD) {
          b.cx = Math.round(corrMaxX + CORR_PAD + b.leftExtent);
          anyMoved = true;
        }
      }
    }

    if (!anyMoved) break;
  }

  for (const b of bgBoxes) {
    if (Math.abs(b.cx - b.origX) > 2 || Math.abs(b.cy - b.origY) > 2) {
      overrides[b.id] = {x: Math.round(b.cx), y: Math.round(b.cy)};
    }
  }

  return overrides;
}

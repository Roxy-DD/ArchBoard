import type {
  CanvasEdge,
  CanvasPoint,
  EdgeRoutingMode,
} from "../../types/canvas";
import type {NodeVisualFootprint, WorldRect} from "../visualFootprint";
import type {
  BuildEdgeRoutingOptions,
  EdgeBypassRoute,
  EdgeGeomEndpoint,
  EdgeHandleAnchor,
  EdgePointPair,
  EdgePortSlot,
  EdgeRoutingContext,
  SampledEdgeGeometry,
} from "./types";
import {
  buildOrthogonalViaWaypoints,
  catmullRomToPolyline,
  clamp,
  evalPointOnPolylineRaw,
  normalizeAngleRad,
  polylineIntersectsRect,
  polylineToSvgD,
  projectAngleToNodeBoundary,
  sampleAdaptiveCubicBezier,
  sampleCubicBezier,
  slotNorm,
} from "./primitives";

interface ObstacleBox extends WorldRect {
  id: string;
  cx: number;
  cy: number;
  coreMinX: number;
  coreMaxX: number;
  coreMinY: number;
  coreMaxY: number;
}

/**
 * Builds shared multi-port slotting, skip-layer / obstacle-avoiding bypass lanes,
 * and footprint-safe feedback corridors across all visible edges.
 */
export function buildEdgeRoutingContext(
  endpointsInput: Map<string, EdgeGeomEndpoint> | EdgeGeomEndpoint[],
  edges: CanvasEdge[],
  footprints?: Map<string, NodeVisualFootprint>,
  options?: BuildEdgeRoutingOptions
): EdgeRoutingContext {
  const endpointMap =
    endpointsInput instanceof Map
      ? endpointsInput
      : new Map(endpointsInput.map((ep) => [ep.id, ep]));
  const isFeedbackFn = options?.isFeedbackFn ?? ((e: CanvasEdge) => Boolean(e.isFeedback));

  const portSlotsByEdgeId = new Map<string, EdgePortSlot>();
  const bypassByEdgeId = new Map<string, EdgeBypassRoute>();
  const feedbackOuterXByEdgeId = new Map<string, number>();
  const feedbackClearYByEdgeId = new Map<string, {exitOffsetY?: number; enterOffsetY?: number}>();
  const upwardOuterXByEdgeId = new Map<string, {x: number; side: 'left' | 'right' | 'inner'}>();
  const midYOffsetByEdgeId = new Map<string, number>();
  const anchorOverridesByEdgeId = new Map<string, {startAngle?: number; endAngle?: number}>();

  const ensureSlot = (edgeId: string): EdgePortSlot => {
    let slot = portSlotsByEdgeId.get(edgeId);
    if (!slot) {
      slot = {
        srcIndex: 0,
        srcCount: 1,
        dstIndex: 0,
        dstCount: 1,
        fbSrcIndex: 0,
        fbSrcCount: 1,
        fbDstIndex: 0,
        fbDstCount: 1,
      };
      portSlotsByEdgeId.set(edgeId, slot);
    }
    return slot;
  };

  // Build obstacle boxes for concrete nodes (when edges.length <= 1200)
  const obstacleBoxes: ObstacleBox[] = [];
  const enableObstacleRouting = edges.length <= 1200;
  if (enableObstacleRouting) {
    for (const ep of endpointMap.values()) {
      const coreMinX = ep.x - ep.width / 2 - 12;
      const coreMaxX = ep.x + ep.width / 2 + 12;
      const coreMinY = ep.y - ep.height / 2 - 10;
      const coreMaxY = ep.y + ep.height / 2 + 10;
      if (footprints) {
        const fp = footprints.get(ep.id);
        if (!fp) continue; // Ignore outer expanded domain boxes
        obstacleBoxes.push({
          id: ep.id,
          cx: ep.x,
          cy: ep.y,
          minX: ep.x - fp.leftExtent,
          maxX: ep.x + fp.rightExtent,
          minY: ep.y - fp.topExtent,
          maxY: ep.y + fp.bottomExtent,
          coreMinX,
          coreMaxX,
          coreMinY,
          coreMaxY,
        });
      } else {
        obstacleBoxes.push({
          id: ep.id,
          cx: ep.x,
          cy: ep.y,
          minX: coreMinX,
          maxX: coreMaxX,
          minY: coreMinY,
          maxY: coreMaxY,
          coreMinX,
          coreMaxX,
          coreMinY,
          coreMaxY,
        });
      }
    }
    obstacleBoxes.sort((a, b) => a.minY - b.minY);
  }

  // 1. Detect intermediate node/attachment collisions & skip-layer co-aligned forward edges
  const rawBypasses: Array<{
    edge: CanvasEdge;
    startY: number;
    endY: number;
    bypassX: number;
    side: 'left' | 'right';
    obsMinY: number;
    obsMaxY: number;
  }> = [];

  if (enableObstacleRouting) {
    for (const e of edges) {
      if (e.sourceId === e.targetId) continue;
      if (!options?.forceAutoRouting && e.controlPoints && e.controlPoints.length > 0) continue;
      const src = endpointMap.get(e.sourceId);
      const dst = endpointMap.get(e.targetId);
      if (!src || !dst) continue;
      const fb = isFeedbackFn(e);
      if (fb || src.y > dst.y + 20) continue;

      const isSameRowForward = dst.y - src.y <= 36 && Math.abs(dst.x - src.x) > 40;
      const startPt: CanvasPoint = isSameRowForward
        ? {
            x: dst.x > src.x ? src.x + src.width / 2 : src.x - src.width / 2,
            y: src.y,
          }
        : {x: src.x, y: src.y + src.height / 2};
      const endPt: CanvasPoint = isSameRowForward
        ? {
            x: dst.x > src.x ? dst.x - dst.width / 2 : dst.x + dst.width / 2,
            y: dst.y,
          }
        : {x: dst.x, y: dst.y - dst.height / 2};

      if (!isSameRowForward && endPt.y <= startPt.y + 2) continue;

      const directSample = sampleAdaptiveCubicBezier(startPt, endPt, 20, {
        portAxis: isSameRowForward ? 'horizontal' : 'vertical',
        srcCenter: {x: src.x, y: src.y},
        dstCenter: {x: dst.x, y: dst.y},
      });
      const directPts = directSample.points;
      const coAligned = !isSameRowForward && Math.abs(src.x - dst.x) < 28;

      const bandMinY = Math.min(startPt.y, endPt.y) - (isSameRowForward ? 60 : 0);
      const bandMaxY = Math.max(startPt.y, endPt.y) + (isSameRowForward ? 60 : 0);

      const bandObstacles: ObstacleBox[] = [];
      const coreColliding: ObstacleBox[] = [];
      const barColliding: ObstacleBox[] = [];

      for (const obs of obstacleBoxes) {
        if (obs.minY >= bandMaxY - 8) break;
        if (obs.maxY <= bandMinY + 8) continue;
        if (obs.id === src.id || obs.id === dst.id) continue;
        bandObstacles.push(obs);

        const hitsCoAligned =
          coAligned &&
          src.y + 20 < obs.cy &&
          obs.cy < dst.y - 20 &&
          obs.coreMinX <= Math.max(src.x, dst.x) + 18 &&
          obs.coreMaxX >= Math.min(src.x, dst.x) - 18;

        const coreRect: WorldRect = {
          minX: obs.coreMinX,
          maxX: obs.coreMaxX,
          minY: obs.coreMinY,
          maxY: obs.coreMaxY,
        };
        if (hitsCoAligned || polylineIntersectsRect(directPts, coreRect, 0)) {
          coreColliding.push(obs);
          continue;
        }

        const fpRect: WorldRect = {
          minX: obs.minX - 6,
          maxX: obs.maxX + 6,
          minY: obs.minY - 4,
          maxY: obs.maxY + 4,
        };
        if (polylineIntersectsRect(directPts, fpRect, 8)) {
          barColliding.push(obs);
        }
      }

      const activeColliding =
        options?.preserveUserRoutes && !options?.forceAutoRouting
          ? coreColliding
          : coreColliding.length > 0
            ? [...coreColliding, ...barColliding]
            : barColliding;
      if (activeColliding.length === 0) continue;

      const computeBypassCandidate = (list: ObstacleBox[]) => {
        let leftBypassX = Math.min(...list.map((o) => o.minX)) - 26;
        for (let pass = 0; pass < 5; pass++) {
          let pushed = false;
          for (const obs of bandObstacles) {
            if (leftBypassX >= obs.minX - 18 && leftBypassX <= obs.maxX + 18) {
              leftBypassX = obs.minX - 26;
              pushed = true;
            }
          }
          if (!pushed) break;
        }

        let rightBypassX = Math.max(...list.map((o) => o.maxX)) + 26;
        for (let pass = 0; pass < 5; pass++) {
          let pushed = false;
          for (const obs of bandObstacles) {
            if (rightBypassX >= obs.minX - 18 && rightBypassX <= obs.maxX + 18) {
              rightBypassX = obs.maxX + 26;
              pushed = true;
            }
          }
          if (!pushed) break;
        }

        const leftCost = Math.abs(leftBypassX - src.x) + Math.abs(leftBypassX - dst.x);
        const rightCost = Math.abs(rightBypassX - src.x) + Math.abs(rightBypassX - dst.x);
        const side: 'left' | 'right' = rightCost <= leftCost ? 'right' : 'left';
        const bypassX = side === 'right' ? rightBypassX : leftBypassX;
        return {side, bypassX};
      };

      let chosen = computeBypassCandidate(activeColliding);
      const directMidX = (src.x + dst.x) / 2;

      // Avoid huge lateral 300-450px detours around wide attachment bars when core itself is clear;
      // Halo Casing cleanly separates minor bar crossings without turning nearly-vertical edges into loops.
      if (coreColliding.length === 0 && Math.abs(chosen.bypassX - directMidX) > 220) {
        continue;
      }
      if (coreColliding.length > 0 && Math.abs(chosen.bypassX - directMidX) > 300) {
        chosen = computeBypassCandidate(coreColliding);
      }

      // Narrow vertical wall height to obstacles actually near the chosen bypassX corridor
      // so a wide upper attachment bar doesn't force a rigid 700px vertical wall over narrower rows below.
      const wallObstacles = activeColliding.filter((o) =>
        chosen.side === 'right'
          ? o.maxX >= chosen.bypassX - 180
          : o.minX <= chosen.bypassX + 180
      );
      const wallSource = wallObstacles.length > 0 ? wallObstacles : activeColliding;
      const obsMinY = Math.min(...wallSource.map((o) => Math.min(o.minY, o.coreMinY)));
      const obsMaxY = Math.max(...wallSource.map((o) => Math.max(o.maxY, o.coreMaxY)));

      rawBypasses.push({
        edge: e,
        startY: startPt.y,
        endY: endPt.y,
        bypassX: chosen.bypassX,
        side: chosen.side,
        obsMinY,
        obsMaxY,
      });
    }
  }

  // Assign staggered corridor lanes for bypass edges sharing overlapping Y intervals on the same side
  for (const side of ['left', 'right'] as const) {
    const sideList = rawBypasses
      .filter((b) => b.side === side)
      .sort((a, b) => a.startY - b.startY || a.endY - b.endY || a.edge.id.localeCompare(b.edge.id));
    const lanes: Array<{endY: number; x: number}> = [];
    for (const item of sideList) {
      let assigned = -1;
      for (let i = 0; i < lanes.length; i++) {
        if (lanes[i].endY <= item.startY + 8 || Math.abs(lanes[i].x - item.bypassX) > 48) {
          assigned = i;
          lanes[i] = {endY: Math.max(lanes[i].endY, item.endY), x: item.bypassX};
          break;
        }
      }
      if (assigned === -1) {
        assigned = lanes.length;
        lanes.push({endY: item.endY, x: item.bypassX});
      }
      const adjustedX =
        side === 'right' ? item.bypassX + assigned * 18 : item.bypassX - assigned * 18;
      bypassByEdgeId.set(item.edge.id, {
        bypassX: Math.round(adjustedX),
        side,
        laneIndex: assigned,
        obsMinY: item.obsMinY,
        obsMaxY: item.obsMaxY,
      });
    }
  }

  // 2. Slope-ordered multi-port fan-out & fan-in slotting for forward edges (separating horizontal vs vertical ports and honoring waypoints)
  const fwdOutGroups = new Map<string, Array<{edge: CanvasEdge; slope: number; dstY: number}>>();
  const fwdInGroups = new Map<string, Array<{edge: CanvasEdge; slope: number; srcY: number}>>();
  const horizOutGroups = new Map<string, Array<{edge: CanvasEdge; slope: number; dstX: number}>>();
  const horizInGroups = new Map<string, Array<{edge: CanvasEdge; slope: number; srcX: number}>>();
  const fbOutGroups = new Map<string, Array<{edge: CanvasEdge; dstY: number}>>();
  const fbInGroups = new Map<string, Array<{edge: CanvasEdge; srcY: number}>>();
  const feedbackEdges: Array<{
    edge: CanvasEdge;
    src: EdgeGeomEndpoint;
    dst: EdgeGeomEndpoint;
    minY: number;
    maxY: number;
  }> = [];
  const upwardEdges: Array<{
    edge: CanvasEdge;
    src: EdgeGeomEndpoint;
    dst: EdgeGeomEndpoint;
    minY: number;
    maxY: number;
  }> = [];

  for (const e of edges) {
    if (e.sourceId === e.targetId) continue;
    const src = endpointMap.get(e.sourceId);
    const dst = endpointMap.get(e.targetId);
    if (!src || !dst) continue;
    const fb = isFeedbackFn(e);

    if (fb) {
      if (
        isDirectRightReturnFeedback(src, dst) ||
        isLeftToRightUpwardFeedback(src, dst) ||
        isRightBarUpwardReturnFeedback(src, dst)
      ) {
        feedbackOuterXByEdgeId.set(e.id, Math.round(Math.min(src.x, dst.x)));
      } else {
        feedbackEdges.push({
          edge: e,
          src,
          dst,
          minY: Math.min(src.y, dst.y),
          maxY: Math.max(src.y, dst.y),
        });
        const outList = fbOutGroups.get(src.id) ?? [];
        outList.push({edge: e, dstY: dst.y});
        fbOutGroups.set(src.id, outList);

        const inList = fbInGroups.get(dst.id) ?? [];
        inList.push({edge: e, srcY: src.y});
        fbInGroups.set(dst.id, inList);
      }
      continue;
    }

    if (src.y > dst.y + 20) {
      upwardEdges.push({
        edge: e,
        src,
        dst,
        minY: Math.min(src.y, dst.y),
        maxY: Math.max(src.y, dst.y),
      });
      continue;
    }

    const skipManual = Boolean(options?.forceAutoRouting);
    const hasCustomSrcAngle =
      !skipManual && typeof e.sourceAnchorAngle === 'number' && Number.isFinite(e.sourceAnchorAngle);
    const hasCustomDstAngle =
      !skipManual && typeof e.targetAnchorAngle === 'number' && Number.isFinite(e.targetAnchorAngle);
    const manualCps = !skipManual && e.controlPoints && e.controlPoints.length > 0 ? e.controlPoints : null;
    const firstCp = manualCps ? manualCps[0] : undefined;
    const lastCp = manualCps ? manualCps[manualCps.length - 1] : undefined;
    const bypass = bypassByEdgeId.get(e.id);

    if (isSameRowHorizontalForward(src, dst)) {
      const goesRight = dst.x > src.x;
      const steerOutY = firstCp ? firstCp.y : dst.y;
      const steerOutX = firstCp ? firstCp.x : dst.x;
      const outHorizSlope = ((goesRight ? 1 : -1) * (steerOutY - src.y)) / Math.max(28, Math.abs(steerOutX - src.x));
      if (!hasCustomSrcAngle) {
        const list = horizOutGroups.get(src.id) ?? [];
        list.push({edge: e, slope: outHorizSlope, dstX: dst.x});
        horizOutGroups.set(src.id, list);
      }

      const steerInY = lastCp ? lastCp.y : src.y;
      const steerInX = lastCp ? lastCp.x : src.x;
      const inHorizSlope = ((goesRight ? 1 : -1) * (steerInY - dst.y)) / Math.max(28, Math.abs(dst.x - steerInX));
      if (!hasCustomDstAngle) {
        const list = horizInGroups.get(dst.id) ?? [];
        list.push({edge: e, slope: inHorizSlope, srcX: src.x});
        horizInGroups.set(dst.id, list);
      }
      continue;
    }

    const steerOutX = firstCp ? firstCp.x : bypass ? bypass.bypassX : dst.x;
    const steerOutY = firstCp
      ? Math.max(src.y + 28, firstCp.y)
      : bypass
        ? src.y + src.height / 2 + Math.max(40, (dst.y - src.y) * 0.25)
        : dst.y;
    const outSlope = (steerOutX - src.x) / Math.max(28, steerOutY - src.y);

    const steerInX = lastCp ? lastCp.x : bypass ? bypass.bypassX : src.x;
    const steerInY = lastCp
      ? Math.min(dst.y - 28, lastCp.y)
      : bypass
        ? dst.y - dst.height / 2 - Math.max(40, (dst.y - src.y) * 0.25)
        : src.y;
    const inSlope = (steerInX - dst.x) / Math.max(28, dst.y - steerInY);

    if (!hasCustomSrcAngle) {
      const outList = fwdOutGroups.get(src.id) ?? [];
      outList.push({edge: e, slope: outSlope, dstY: dst.y});
      fwdOutGroups.set(src.id, outList);
    }

    if (!hasCustomDstAngle) {
      const inList = fwdInGroups.get(dst.id) ?? [];
      inList.push({edge: e, slope: inSlope, srcY: src.y});
      fwdInGroups.set(dst.id, inList);
    }
  }

  // Track which nodes have left-side feedback entries/exits so same-side forward fan ports
  // shift cleanly toward the opposite quadrant instead of forcing feedback edges across them.
  const hasLeftFbInByNode = new Set<string>();
  const hasLeftFbOutByNode = new Set<string>();
  for (const e of edges) {
    if (e.sourceId === e.targetId || !isFeedbackFn(e)) continue;
    const src = endpointMap.get(e.sourceId);
    const dst = endpointMap.get(e.targetId);
    if (!src || !dst) continue;
    if (src.x < dst.x - 40 || (!isDirectRightReturnFeedback(src, dst) && !isLeftToRightUpwardFeedback(src, dst))) {
      hasLeftFbInByNode.add(dst.id);
    }
    if (!isDirectRightReturnFeedback(src, dst) && !isLeftToRightUpwardFeedback(src, dst)) {
      hasLeftFbOutByNode.add(src.id);
    }
  }

  for (const [srcId, list] of fwdOutGroups) {
    list.sort(
      (a, b) =>
        a.slope - b.slope || a.dstY - b.dstY || a.edge.id.localeCompare(b.edge.id)
    );
    const count = list.length;
    const allGoRight = list.length > 0 && list[0].slope > 0.15;
    const srcBias = allGoRight && hasLeftFbOutByNode.has(srcId) ? 0.38 : 0;
    list.forEach((item, idx) => {
      const slot = ensureSlot(item.edge.id);
      slot.srcIndex = idx;
      slot.srcCount = count;
      if (srcBias !== 0) slot.srcBias = srcBias;
      if (count > 1) {
        // Symmetric waterfall stagger: outermost fan-out branches bend slightly earlier than inner ones
        const u = slotNorm(idx, count);
        midYOffsetByEdgeId.set(
          item.edge.id,
          Math.round((0.5 - Math.abs(u)) * Math.min(24, count * 6))
        );
      }
    });
  }

  for (const [dstId, list] of fwdInGroups) {
    list.sort(
      (a, b) =>
        a.slope - b.slope || b.srcY - a.srcY || a.edge.id.localeCompare(b.edge.id)
    );
    const count = list.length;
    const dstBias =
      hasLeftFbInByNode.has(dstId) && list.length > 0
        ? list[0].slope > 0.12
          ? 0.38
          : list[0].slope > -0.45
            ? 0.24
            : 0
        : 0;
    list.forEach((item, idx) => {
      const slot = ensureSlot(item.edge.id);
      slot.dstIndex = idx;
      slot.dstCount = count;
      if (dstBias !== 0) slot.dstBias = dstBias;
    });
  }

  for (const [, list] of horizOutGroups) {
    list.sort((a, b) => a.slope - b.slope || a.dstX - b.dstX || a.edge.id.localeCompare(b.edge.id));
    const count = list.length;
    list.forEach((item, idx) => {
      const slot = ensureSlot(item.edge.id);
      slot.srcIndex = idx;
      slot.srcCount = count;
    });
  }

  for (const [, list] of horizInGroups) {
    list.sort((a, b) => a.slope - b.slope || b.srcX - a.srcX || a.edge.id.localeCompare(b.edge.id));
    const count = list.length;
    list.forEach((item, idx) => {
      const slot = ensureSlot(item.edge.id);
      slot.dstIndex = idx;
      slot.dstCount = count;
    });
  }

  for (const [, list] of fbOutGroups) {
    list.sort((a, b) => a.dstY - b.dstY || a.edge.id.localeCompare(b.edge.id));
    const count = list.length;
    list.forEach((item, idx) => {
      const slot = ensureSlot(item.edge.id);
      slot.fbSrcIndex = idx;
      slot.fbSrcCount = count;
    });
  }

  for (const [, list] of fbInGroups) {
    list.sort((a, b) => a.srcY - b.srcY || a.edge.id.localeCompare(b.edge.id));
    const count = list.length;
    list.forEach((item, idx) => {
      const slot = ensureSlot(item.edge.id);
      slot.fbDstIndex = idx;
      slot.fbDstCount = count;
    });
  }

  // 3. Footprint-aware feedback outerX & safe clearance offsets
  if (enableObstacleRouting && feedbackEdges.length > 0) {
    feedbackEdges.sort(
      (a, b) => a.minY - b.minY || a.maxY - b.maxY || a.edge.id.localeCompare(b.edge.id)
    );
    const fbLanes: number[] = [];
    for (const item of feedbackEdges) {
      let lane = -1;
      for (let i = 0; i < fbLanes.length; i++) {
        if (fbLanes[i] <= item.minY + 12) {
          lane = i;
          fbLanes[i] = item.maxY;
          break;
        }
      }
      if (lane === -1) {
        lane = fbLanes.length;
        fbLanes.push(item.maxY);
      }

      const minAnchorX = Math.min(item.src.x, item.dst.x);
      const maxAnchorX = Math.max(item.src.x, item.dst.x);
      const minAnchorCoreLeft = Math.min(
        item.src.x - item.src.width / 2,
        item.dst.x - item.dst.width / 2
      );
      let outerX = Math.min(minAnchorX - 108, minAnchorCoreLeft - 36);
      for (let pass = 0; pass < 5; pass++) {
        let pushed = false;
        for (const obs of obstacleBoxes) {
          if (obs.minY >= item.maxY + 28) break;
          if (obs.maxY <= item.minY - 28) continue;
          const isEndpoint = obs.id === item.src.id || obs.id === item.dst.id;
          // If an unrelated peer sits strictly to the left of our outer corridor, never jump across its wide table
          if (!isEndpoint && obs.cx < minAnchorX - 80) {
            if (obs.maxX <= minAnchorCoreLeft - 42 && outerX < obs.maxX + 20) {
              outerX = Math.min(minAnchorCoreLeft - 28, Math.max(outerX, obs.maxX + 20));
              continue;
            }
            if (obs.maxX < outerX - 18) continue;
          }
          // Scope strictly to obstacles intersecting the feedback sweep corridor [outerX - 20, maxAnchorX + 24]
          if (
            (isEndpoint || (obs.coreMaxX >= minAnchorX - 150 && obs.coreMinX <= maxAnchorX + 60)) &&
            outerX >= obs.minX - 20 &&
            outerX <= obs.maxX + 20
          ) {
            outerX = Math.min(outerX, obs.minX - 36);
            pushed = true;
          }
        }
        if (!pushed) break;
      }
      outerX -= lane * 26;
      // Avoid slicing straight through domain header title strips near the left border
      if (options?.domainHeaderRects && options.domainHeaderRects.length > 0) {
        for (let pass = 0; pass < 3; pass++) {
          let moved = false;
          for (const hdr of options.domainHeaderRects) {
            if (item.minY < hdr.minY - 16 && item.maxY > hdr.maxY + 16) {
              if (outerX >= hdr.minX - 18 && outerX <= hdr.maxX + 12 && outerX - (hdr.minX - 28) <= 180) {
                outerX = hdr.minX - 28 - lane * 20;
                moved = true;
              }
            }
          }
          if (!moved) break;
        }
      }
      feedbackOuterXByEdgeId.set(item.edge.id, Math.round(outerX));

      const srcFp = footprints?.get(item.src.id);
      const dstFp = footprints?.get(item.dst.id);
      const clearY: {exitOffsetY?: number; enterOffsetY?: number} = {};
      if (
        (item.src.barSide ?? srcFp?.attachSide) === 'left' &&
        srcFp &&
        !(item.src.x < item.dst.x - 80 && item.src.y > item.dst.y + 40)
      ) {
        // Exit beneath side-mounted left bars/table only when routing around the left side
        clearY.exitOffsetY =
          srcFp.bottomExtent > item.src.height / 2 + 12
            ? Math.min(srcFp.bottomExtent + 12, 48)
            : Math.round(item.src.height * 0.34);
      }
      // Also clear same-row foreign cores sitting directly between src.x and outerX
      if (item.src.y > item.dst.y + 20 && outerX < item.src.x - item.src.width / 2) {
        for (const obs of obstacleBoxes) {
          if (obs.id === item.src.id || obs.id === item.dst.id) continue;
          if (
            obs.coreMaxY >= item.src.y - item.src.height / 2 - 8 &&
            obs.coreMinY <= item.src.y + item.src.height / 2 + 8 &&
            obs.coreMaxX < item.src.x - item.src.width / 2 + 4 &&
            obs.coreMinX > outerX - 10
          ) {
            const neededBelow = obs.coreMaxY - item.src.y + 24;
            clearY.exitOffsetY = Math.max(clearY.exitOffsetY ?? 0, Math.min(neededBelow, 120));
          }
        }
      }
      if ((item.dst.barSide ?? dstFp?.attachSide) === 'left' && dstFp) {
        clearY.enterOffsetY =
          dstFp.bottomExtent > item.dst.height / 2 + 12
            ? Math.min(dstFp.bottomExtent + 12, 48)
            : Math.round(item.dst.height * 0.34);
      }
      if (clearY.exitOffsetY !== undefined || clearY.enterOffsetY !== undefined) {
        feedbackClearYByEdgeId.set(item.edge.id, clearY);
      }
    }
  }

  // 4. Footprint-aware upward non-feedback edge routing (prefer clean inner arch over self-bar piercing)
  if (enableObstacleRouting && upwardEdges.length > 0) {
    upwardEdges.sort(
      (a, b) => a.minY - b.minY || a.maxY - b.maxY || a.edge.id.localeCompare(b.edge.id)
    );
    const leftUpLanes: number[] = [];
    const rightUpLanes: number[] = [];
    for (const item of upwardEdges) {
      const srcSide = item.src.barSide ?? footprints?.get(item.src.id)?.attachSide;
      const dstSide = item.dst.barSide ?? footprints?.get(item.dst.id)?.attachSide;
      const canUseInnerArch =
        item.src.x > item.dst.x + 60 &&
        srcSide === 'right' &&
        dstSide === 'right' &&
        !obstacleBoxes.some(
          (obs) =>
            obs.id !== item.src.id &&
            obs.id !== item.dst.id &&
            obs.coreMaxX >= item.dst.x - 40 &&
            obs.coreMinX <= item.src.x + 40 &&
            obs.coreMaxY >= item.dst.y - 20 &&
            obs.coreMinY <= item.src.y + 20
        );
      if (canUseInnerArch) {
        upwardOuterXByEdgeId.set(item.edge.id, {
          x: Math.round(item.dst.x + 12),
          side: 'inner',
        });
        continue;
      }

      const minAnchorX = Math.min(item.src.x, item.dst.x);
      const maxAnchorX = Math.max(item.src.x, item.dst.x);
      let minLeftObs = Math.min(item.src.x - item.src.width / 2, item.dst.x - item.dst.width / 2);
      let maxRightObs = Math.max(item.src.x + item.src.width / 2, item.dst.x + item.dst.width / 2);
      for (const obs of obstacleBoxes) {
        if (obs.minY >= item.maxY + 24) break;
        if (obs.maxY <= item.minY - 24) continue;
        if (obs.coreMaxX >= minAnchorX - 150 && obs.coreMinX <= maxAnchorX + 60) {
          minLeftObs = Math.min(minLeftObs, obs.minX);
        }
        if (obs.coreMaxX >= minAnchorX - 60 && obs.coreMinX <= maxAnchorX + 150) {
          maxRightObs = Math.max(maxRightObs, obs.maxX);
        }
      }
      const leftCorrX = Math.min(minAnchorX - 92, minLeftObs - 34);
      const rightCorrX = Math.max(maxAnchorX + 92, maxRightObs + 34);
      const hasCoreBlock = (corrSide: 'left' | 'right', corrX: number): boolean =>
        obstacleBoxes.some((obs) => {
          if (obs.id === item.src.id || obs.id === item.dst.id) return false;
          const hitsSrcRow =
            obs.coreMaxY >= item.src.y - item.src.height / 2 - 8 &&
            obs.coreMinY <= item.src.y + item.src.height / 2 + 8 &&
            (corrSide === 'left'
              ? obs.coreMaxX < item.src.x && obs.coreMinX > corrX - 10
              : obs.coreMinX > item.src.x && obs.coreMaxX < corrX + 10);
          const hitsDstRow =
            obs.coreMaxY >= item.dst.y - item.dst.height / 2 - 8 &&
            obs.coreMinY <= item.dst.y + item.dst.height / 2 + 8 &&
            (corrSide === 'left'
              ? obs.coreMaxX < item.dst.x && obs.coreMinX > corrX - 10
              : obs.coreMinX > item.dst.x && obs.coreMaxX < corrX + 10);
          return hitsSrcRow || hitsDstRow;
        });
      const leftBlocked = hasCoreBlock('left', leftCorrX);
      const rightBlocked = hasCoreBlock('right', rightCorrX);
      const side: 'left' | 'right' =
        leftBlocked !== rightBlocked
          ? leftBlocked
            ? 'right'
            : 'left'
          : item.src.x < item.dst.x - 20
            ? 'left'
            : 'right';

      const lanes = side === 'left' ? leftUpLanes : rightUpLanes;
      let lane = -1;
      for (let i = 0; i < lanes.length; i++) {
        if (lanes[i] <= item.minY - 12) {
          lane = i;
          lanes[i] = item.maxY;
          break;
        }
      }
      if (lane === -1) {
        lane = lanes.length;
        lanes.push(item.maxY);
      }

      if (side === 'left') {
        upwardOuterXByEdgeId.set(item.edge.id, {
          x: Math.round(leftCorrX - lane * 22),
          side: 'left',
        });
      } else {
        upwardOuterXByEdgeId.set(item.edge.id, {
          x: Math.round(rightCorrX + lane * 22),
          side: 'right',
        });
      }
    }
  }

  // 5. Per-node minimum anchor separation guard (prevents feedback/upward ports colliding with forward fan ports)
  if (edges.length <= 1200) {
    const partialCtx: EdgeRoutingContext = {
      portSlotsByEdgeId,
      bypassByEdgeId,
      feedbackOuterXByEdgeId,
      feedbackClearYByEdgeId,
      upwardOuterXByEdgeId,
      midYOffsetByEdgeId,
      forceAutoRouting: options?.forceAutoRouting,
    };
    const occupiedByNode = new Map<string, CanvasPoint[]>();
    const fwdOutMinXByNode = new Map<string, number>();
    const fwdInMinXByNode = new Map<string, number>();
    const pendingAdjust: Array<{
      edge: CanvasEdge;
      role: 'start' | 'end';
      ep: EdgeGeomEndpoint;
      initialAngle: number;
      preferLeftSide: boolean;
    }> = [];

    const recordOccupied = (nodeId: string, pt: CanvasPoint) => {
      const list = occupiedByNode.get(nodeId) ?? [];
      list.push(pt);
      occupiedByNode.set(nodeId, list);
    };

    const skipManual = Boolean(options?.forceAutoRouting);
    for (const e of edges) {
      if (e.sourceId === e.targetId) continue;
      const src = endpointMap.get(e.sourceId);
      const dst = endpointMap.get(e.targetId);
      if (!src || !dst) continue;
      const fb = isFeedbackFn(e);
      const base = resolveBaseEndpoints(src, dst, e, fb, partialCtx, skipManual);
      const hasCustomSrc = !skipManual && typeof e.sourceAnchorAngle === 'number' && Number.isFinite(e.sourceAnchorAngle);
      const hasCustomDst = !skipManual && typeof e.targetAnchorAngle === 'number' && Number.isFinite(e.targetAnchorAngle);
      const isSpecial = fb || src.y > dst.y + 20;

      const fbOuter = feedbackOuterXByEdgeId.get(e.id);
      const goesLeftStart = fb ? (fbOuter !== undefined ? fbOuter < src.x : dst.x < src.x - 40) : src.x > dst.x + 20;
      const comesFromLeftEnd = fb ? (fbOuter !== undefined ? fbOuter < dst.x : src.x < dst.x - 40) : src.x < dst.x - 20;

      if (!isSpecial || hasCustomSrc) {
        recordOccupied(src.id, base.start);
        if (!fb && src.y < dst.y) {
          const prev = fwdOutMinXByNode.get(src.id);
          if (prev === undefined || base.start.x < prev) fwdOutMinXByNode.set(src.id, base.start.x);
        }
      } else {
        pendingAdjust.push({
          edge: e,
          role: 'start',
          ep: src,
          initialAngle: Math.atan2(base.start.y - src.y, base.start.x - src.x),
          preferLeftSide: goesLeftStart,
        });
      }
      if (!isSpecial || hasCustomDst) {
        recordOccupied(dst.id, base.end);
        if (!fb && src.y < dst.y) {
          const prev = fwdInMinXByNode.get(dst.id);
          if (prev === undefined || base.end.x < prev) fwdInMinXByNode.set(dst.id, base.end.x);
        }
      } else {
        pendingAdjust.push({
          edge: e,
          role: 'end',
          ep: dst,
          initialAngle: Math.atan2(base.end.y - dst.y, base.end.x - dst.x),
          preferLeftSide: comesFromLeftEnd,
        });
      }
    }

    const minDist = (pt: CanvasPoint, list: CanvasPoint[]): number => {
      let best = Infinity;
      for (const other of list) {
        const d = Math.hypot(pt.x - other.x, pt.y - other.y);
        if (d < best) best = d;
      }
      return best;
    };

    const defaultOffsets = [0, 0.14, -0.14, 0.26, -0.26, 0.38, -0.38, 0.52, -0.52];
    const leftEndOffsets = [0, -0.1, 0.1, -0.2, 0.2, -0.32, 0.32, -0.46, 0.46];
    for (const item of pendingAdjust) {
      const list = occupiedByNode.get(item.ep.id) ?? [];
      const curPt = projectAngleToNodeBoundary(item.ep, item.initialAngle);
      const minFwdX =
        item.role === 'start'
          ? fwdOutMinXByNode.get(item.ep.id)
          : fwdInMinXByNode.get(item.ep.id);
      const curCrossesFwd = item.preferLeftSide && minFwdX !== undefined && curPt.x > minFwdX - 4;
      if (minDist(curPt, list) >= 15 && !curCrossesFwd) {
        recordOccupied(item.ep.id, curPt);
        continue;
      }
      const fp = footprints?.get(item.ep.id);
      const attSide = item.ep.barSide ?? fp?.attachSide;
      let bestAngle = item.initialAngle;
      let bestPt = curPt;
      let bestScore = -Infinity;
      const candOffsets = item.role === 'end' && item.preferLeftSide ? leftEndOffsets : defaultOffsets;
      for (const delta of candOffsets) {
        const candAngle = normalizeAngleRad(item.initialAngle + delta * Math.PI);
        // Avoid placing port directly into the horizontal bar/label centerline on attSide,
        // while permitting upper/lower diagonal diamond shoulders (+-0.78..+-0.88 pi).
        if (fp && attSide === 'right' && Math.cos(candAngle) > 0.85 && Math.abs(Math.sin(candAngle)) < 0.22) {
          continue;
        }
        if (fp && attSide === 'left' && Math.cos(candAngle) < -0.85 && Math.abs(Math.sin(candAngle)) < 0.22) {
          continue;
        }
        const candPt = projectAngleToNodeBoundary(item.ep, candAngle);
        const d = minDist(candPt, list);
        const clearance = Math.min(d, 26);
        const crossPenalty =
          item.preferLeftSide && minFwdX !== undefined && candPt.x > minFwdX - 4 ? 220 : 0;
        const score = clearance - Math.abs(delta) * 4 - crossPenalty;
        if (score > bestScore) {
          bestScore = score;
          bestAngle = candAngle;
          bestPt = candPt;
        }
      }
      if (Math.abs(normalizeAngleRad(bestAngle - item.initialAngle)) > 0.01) {
        const curOv = anchorOverridesByEdgeId.get(item.edge.id) ?? {};
        if (item.role === 'start') curOv.startAngle = bestAngle;
        else curOv.endAngle = bestAngle;
        anchorOverridesByEdgeId.set(item.edge.id, curOv);
      }
      recordOccupied(item.ep.id, bestPt);
    }
  }

  return {
    portSlotsByEdgeId,
    bypassByEdgeId,
    feedbackOuterXByEdgeId,
    feedbackClearYByEdgeId,
    upwardOuterXByEdgeId,
    midYOffsetByEdgeId,
    anchorOverridesByEdgeId,
    forceAutoRouting: options?.forceAutoRouting,
  };
}

function resolveBoundaryStart(
  src: EdgeGeomEndpoint,
  u: number
): CanvasPoint {
  if (Math.abs(u) < 0.001) {
    return {x: src.x, y: src.y + src.height / 2};
  }
  const hw = src.width / 2;
  const hh = src.height / 2;
  if (src.shape === 'circle') {
    const r = Math.min(hw, hh);
    const dx = u * Math.min(26, r * 0.64);
    const dy = Math.sqrt(Math.max(0, r * r - dx * dx));
    return {x: src.x + dx, y: src.y + dy};
  }
  if (src.shape === 'diamond') {
    const dx = u * Math.min(28, hw * 0.56);
    const dy = hh * (1 - Math.abs(dx) / Math.max(1, hw));
    return {x: src.x + dx, y: src.y + dy};
  }
  const dx = u * Math.min(30, hw * 0.72);
  return {x: src.x + dx, y: src.y + hh};
}

function resolveBoundaryEnd(
  dst: EdgeGeomEndpoint,
  u: number
): CanvasPoint {
  if (Math.abs(u) < 0.001) {
    return {x: dst.x, y: dst.y - dst.height / 2};
  }
  const hw = dst.width / 2;
  const hh = dst.height / 2;
  if (dst.shape === 'circle') {
    const r = Math.min(hw, hh);
    const dx = u * Math.min(26, r * 0.64);
    const dy = Math.sqrt(Math.max(0, r * r - dx * dx));
    return {x: dst.x + dx, y: dst.y - dy};
  }
  if (dst.shape === 'diamond') {
    const dx = u * Math.min(30, hw * 0.58);
    const dy = hh * (1 - Math.abs(dx) / Math.max(1, hw));
    return {x: dst.x + dx, y: dst.y - dy};
  }
  const dx = u * Math.min(30, hw * 0.72);
  return {x: dst.x + dx, y: dst.y - hh};
}


export function isDirectRightReturnFeedback(
  src: EdgeGeomEndpoint,
  dst: EdgeGeomEndpoint
): boolean {
  return (
    src.x > dst.x + 140 &&
    src.y >= dst.y - 36 &&
    src.barSide !== 'left' &&
    dst.barSide === 'left'
  );
}

function isLeftToRightUpwardFeedback(
  src: EdgeGeomEndpoint,
  dst: EdgeGeomEndpoint
): boolean {
  return (
    src.x < dst.x - 80 &&
    src.y > dst.y + 40 &&
    src.barSide === 'left'
  );
}

function isRightBarUpwardReturnFeedback(
  src: EdgeGeomEndpoint,
  dst: EdgeGeomEndpoint
): boolean {
  return (
    src.x < dst.x - 80 &&
    src.y > dst.y + 40 &&
    src.barSide === 'right'
  );
}

function isSameRowHorizontalForward(
  src: EdgeGeomEndpoint,
  dst: EdgeGeomEndpoint
): boolean {
  return dst.y >= src.y - 20 && dst.y - src.y <= 36 && Math.abs(dst.x - src.x) > 40;
}

function resolveBaseEndpoints(
  src: EdgeGeomEndpoint,
  dst: EdgeGeomEndpoint,
  edge: CanvasEdge,
  isFeedback: boolean,
  routingContext?: EdgeRoutingContext,
  ignoreManualAnchors = false
): EdgePointPair {
  const applyOverrides = (pair: EdgePointPair): EdgePointPair => {
    const autoOv = routingContext?.anchorOverridesByEdgeId?.get(edge.id);
    const allowManual = !(ignoreManualAnchors || routingContext?.forceAutoRouting);
    const hasCustomSrc = allowManual && typeof edge.sourceAnchorAngle === 'number' && Number.isFinite(edge.sourceAnchorAngle);
    const hasCustomDst = allowManual && typeof edge.targetAnchorAngle === 'number' && Number.isFinite(edge.targetAnchorAngle);
    const srcAngle = hasCustomSrc ? edge.sourceAnchorAngle : autoOv?.startAngle;
    const dstAngle = hasCustomDst ? edge.targetAnchorAngle : autoOv?.endAngle;
    if (srcAngle === undefined && dstAngle === undefined) return pair;
    return {
      start: srcAngle !== undefined ? projectAngleToNodeBoundary(src, srcAngle) : pair.start,
      end: dstAngle !== undefined ? projectAngleToNodeBoundary(dst, dstAngle) : pair.end,
    };
  };

  if (src.id === dst.id) {
    if (src.barSide === 'left') {
      return applyOverrides({
        start: projectAngleToNodeBoundary(src, -0.34),
        end: projectAngleToNodeBoundary(src, 0.34),
      });
    }
    return applyOverrides({
      start: projectAngleToNodeBoundary(src, -Math.PI + 0.34),
      end: projectAngleToNodeBoundary(src, Math.PI - 0.34),
    });
  }
  const slot = routingContext?.portSlotsByEdgeId.get(edge.id);

  if (isFeedback) {
    const clearY = routingContext?.feedbackClearYByEdgeId.get(edge.id);
    const fbSrcShift = slot ? slotNorm(slot.fbSrcIndex, slot.fbSrcCount) : 0;
    const fbDstShift = slot ? slotNorm(slot.fbDstIndex, slot.fbDstCount) : 0;

    if (isDirectRightReturnFeedback(src, dst)) {
      return applyOverrides({
        start: projectAngleToNodeBoundary(src, -Math.PI * 0.8 + fbSrcShift * 0.14),
        end: projectAngleToNodeBoundary(dst, Math.PI * 0.22 + fbDstShift * 0.14),
      });
    }

    if (isLeftToRightUpwardFeedback(src, dst)) {
      return applyOverrides({
        start: projectAngleToNodeBoundary(src, Math.PI * 0.04 + fbSrcShift * 0.1),
        end: projectAngleToNodeBoundary(dst, Math.PI * 0.64 - fbDstShift * 0.1),
      });
    }

    if (isRightBarUpwardReturnFeedback(src, dst)) {
      return applyOverrides({
        start: projectAngleToNodeBoundary(src, -Math.PI * 0.38 + fbSrcShift * 0.08),
        end: projectAngleToNodeBoundary(
          dst,
          (dst.barSide === 'right' ? Math.PI * 0.96 : -Math.PI * 0.82) - fbDstShift * 0.08
        ),
      });
    }

    const srcAngle =
      src.barSide === 'left'
        ? Math.PI * 0.84 + fbSrcShift * 0.08
        : clearY?.exitOffsetY !== undefined
          ? Math.PI * 0.72 + fbSrcShift * 0.08
          : Math.PI + fbSrcShift * 0.18;
    const dstAngle =
      dst.barSide === 'left'
        ? Math.PI * 0.78 - fbDstShift * 0.12
        : Math.PI * 0.96 - fbDstShift * 0.12;

    // If explicit clearance below tall table is needed, keep point flush on node perimeter
    void clearY;
    return applyOverrides({
      start: projectAngleToNodeBoundary(src, srcAngle),
      end: projectAngleToNodeBoundary(dst, dstAngle),
    });
  }

  if (src.y > dst.y + 20) {
    const upInfo = routingContext?.upwardOuterXByEdgeId.get(edge.id);
    const upSide = upInfo?.side ?? (src.x < dst.x - 20 ? 'left' : 'right');
    if (upSide === 'inner') {
      return applyOverrides({
        start: projectAngleToNodeBoundary(src, -Math.PI * 0.74),
        end: projectAngleToNodeBoundary(dst, Math.PI * 0.35),
      });
    }
    if (upSide === 'left') {
      return applyOverrides({
        start: {x: src.x - src.width / 2, y: src.y},
        end: {x: dst.x - dst.width / 2, y: dst.y},
      });
    }
    return applyOverrides({
      start: {x: src.x + src.width / 2, y: src.y},
      end: {x: dst.x + dst.width / 2, y: dst.y},
    });
  }

  if (isSameRowHorizontalForward(src, dst)) {
    const goesRight = dst.x > src.x;
    const srcSpread = slot && slot.srcCount > 1 ? slotNorm(slot.srcIndex, slot.srcCount) * 0.22 : 0;
    const dstSpread = slot && slot.dstCount > 1 ? slotNorm(slot.dstIndex, slot.dstCount) * 0.22 : 0;
    const srcAngle = goesRight ? srcSpread : Math.PI - srcSpread;
    const dstAngle = goesRight ? Math.PI - dstSpread : dstSpread;
    return applyOverrides({
      start: projectAngleToNodeBoundary(src, srcAngle),
      end: projectAngleToNodeBoundary(dst, dstAngle),
    });
  }

  if (slot && (slot.srcCount > 1 || slot.dstCount > 1 || slot.srcBias || slot.dstBias)) {
    const rawSrcU = slotNorm(slot.srcIndex, slot.srcCount);
    const rawDstU = slotNorm(slot.dstIndex, slot.dstCount);
    const srcU = slot.srcBias ? clamp(rawSrcU * 0.66 + slot.srcBias, -0.96, 0.98) : rawSrcU;
    const dstU = slot.dstBias
      ? clamp(rawDstU * (slot.dstBias >= 0.3 ? 0.66 : 0.72) + slot.dstBias, -0.82, 0.98)
      : rawDstU;
    return applyOverrides({
      start: resolveBoundaryStart(src, srcU),
      end: resolveBoundaryEnd(dst, dstU),
    });
  }

  const startX = src.x;
  const startY = src.y + src.height / 2;
  let endX = dst.x;
  let endY = dst.y - dst.height / 2;
  if (dst.shape === 'diamond' && src.y < dst.y) {
    const dx = src.x - dst.x;
    const shoulderOffset = Math.abs(dx) < 2 ? 0 : Math.sign(dx) * 8;
    endX = dst.x + shoulderOffset;
    endY = dst.y - dst.height / 2 + Math.abs(shoulderOffset);
  }
  return applyOverrides({
    start: {x: startX, y: startY},
    end: {x: endX, y: endY},
  });
}

/**
 * Shared edge geometry sampler across WebGL2 canvas, hit-testing, draw.io bend handles,
 * static SVG, animated <animateMotion> SVG, and ultra-high-resolution PNG export.
 */
export function sampleEdgeGeometry(
  src: EdgeGeomEndpoint,
  dst: EdgeGeomEndpoint,
  edge: CanvasEdge,
  isFeedback: boolean,
  feedbackIndex: number,
  routingMode: EdgeRoutingMode,
  ignoreManualControlPoints = false,
  routingContext?: EdgeRoutingContext
): SampledEdgeGeometry {
  const skipManual = ignoreManualControlPoints || Boolean(routingContext?.forceAutoRouting);
  const anchors = resolveBaseEndpoints(src, dst, edge, isFeedback, routingContext, skipManual);
  const hasCustomSrcAngle =
    !skipManual && typeof edge.sourceAnchorAngle === 'number' && Number.isFinite(edge.sourceAnchorAngle);
  const hasCustomDstAngle =
    !skipManual && typeof edge.targetAnchorAngle === 'number' && Number.isFinite(edge.targetAnchorAngle);
  const srcOutAngle = hasCustomSrcAngle ? edge.sourceAnchorAngle! : undefined;
  const dstOutAngle = hasCustomDstAngle ? edge.targetAnchorAngle! : undefined;

  const customCps =
    !skipManual && edge.controlPoints && edge.controlPoints.length > 0
      ? edge.controlPoints
      : null;

  let points: CanvasPoint[] = [];
  let svgPathD = '';
  let labelX = (anchors.start.x + anchors.end.x) / 2;
  let labelY = (anchors.start.y + anchors.end.y) / 2;

  let customMidpoints: CanvasPoint[] | null = null;

  if (customCps) {
    if (routingMode === 'orthogonal') {
      points = buildOrthogonalViaWaypoints(anchors.start, customCps, anchors.end);
      svgPathD = polylineToSvgD(points);
    } else {
      const spline = catmullRomToPolyline(
        [anchors.start, ...customCps, anchors.end],
        20,
        srcOutAngle !== undefined || dstOutAngle !== undefined
          ? {
              startGhost:
                srcOutAngle !== undefined
                  ? {
                      x: anchors.start.x - Math.cos(srcOutAngle) * 72,
                      y: anchors.start.y - Math.sin(srcOutAngle) * 72,
                    }
                  : undefined,
              endGhost:
                dstOutAngle !== undefined
                  ? {
                      x: anchors.end.x - Math.cos(dstOutAngle) * 72,
                      y: anchors.end.y - Math.sin(dstOutAngle) * 72,
                    }
                  : undefined,
            }
          : undefined
      );
      points = spline.points;
      svgPathD = spline.svgPathD;
      customMidpoints = spline.segMidpoints;
    }
    const midCp = customCps[Math.floor(customCps.length / 2)];
    labelX = midCp.x;
    labelY = midCp.y - 12;
  } else if (src.id === dst.id) {
    const {start, end} = anchors;
    const outerX =
      src.barSide === 'left'
        ? src.x + src.width / 2 + 78 + feedbackIndex * 24
        : src.x - src.width / 2 - 78 - feedbackIndex * 24;
    if ((hasCustomSrcAngle || hasCustomDstAngle) && routingMode !== 'orthogonal') {
      const res = sampleAdaptiveCubicBezier(start, end, 32, {
        portAxis: 'auto',
        srcOutAngle: srcOutAngle ?? (src.barSide === 'left' ? -0.35 : -Math.PI + 0.35),
        dstOutAngle: dstOutAngle ?? (src.barSide === 'left' ? 0.35 : Math.PI - 0.35),
      });
      points = res.points;
      svgPathD = res.svgPathD;
      labelX = (res.cp1.x + res.cp2.x) / 2;
      labelY = (res.cp1.y + res.cp2.y) / 2;
    } else {
      const cx1 = outerX;
      const cy1 = start.y - 36;
      const cx2 = outerX;
      const cy2 = end.y + 36;
      points = sampleCubicBezier(start.x, start.y, cx1, cy1, cx2, cy2, end.x, end.y, 28);
      svgPathD = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} C ${cx1.toFixed(1)} ${cy1.toFixed(1)}, ${cx2.toFixed(1)} ${cy2.toFixed(1)}, ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
      labelX = src.barSide === 'left' ? outerX - 12 : outerX + 12;
      labelY = src.y;
    }
  } else if (isFeedback) {
    const {start, end} = anchors;
    const customPointsRight =
      (srcOutAngle !== undefined && Math.cos(srcOutAngle) > 0.2) ||
      (dstOutAngle !== undefined && Math.cos(dstOutAngle) > 0.2);

    if ((hasCustomSrcAngle || hasCustomDstAngle) && customPointsRight && routingMode !== 'orthogonal') {
      const res = sampleAdaptiveCubicBezier(start, end, 40, {
        portAxis: 'auto',
        srcOutAngle: srcOutAngle ?? Math.atan2(end.y - start.y, end.x - start.x),
        dstOutAngle: dstOutAngle ?? Math.atan2(start.y - end.y, start.x - end.x),
        srcCenter: {x: src.x, y: src.y},
        dstCenter: {x: dst.x, y: dst.y},
      });
      points = res.points;
      svgPathD = res.svgPathD;
      labelX = (res.cp1.x + res.cp2.x) / 2;
      labelY = (res.cp1.y + res.cp2.y) / 2;
    } else if (isDirectRightReturnFeedback(src, dst) && !hasCustomSrcAngle && !hasCustomDstAngle) {
      const midX = Math.round((start.x + end.x) / 2);
      if (routingMode === 'orthogonal') {
        points = [
          start,
          {x: midX, y: start.y},
          {x: midX, y: end.y + 24},
          {x: end.x + 18, y: end.y + 24},
          {x: end.x + 18, y: end.y},
          end,
        ];
        svgPathD = polylineToSvgD(points);
      } else {
        const spanX = Math.max(80, start.x - end.x);
        const cx1 = start.x - Math.min(180, spanX * 0.36);
        const cy1 = start.y - 26;
        const cx2 = end.x + Math.min(180, spanX * 0.36);
        const cy2 = end.y + 42;
        const steps = clamp(Math.ceil(Math.hypot(end.x - start.x, end.y - start.y) / 14), 28, 72);
        points = sampleCubicBezier(start.x, start.y, cx1, cy1, cx2, cy2, end.x, end.y, steps);
        svgPathD = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} C ${cx1.toFixed(1)} ${cy1.toFixed(1)}, ${cx2.toFixed(1)} ${cy2.toFixed(1)}, ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
      }
      labelX = midX;
      labelY = (start.y + end.y) / 2 - 12;
    } else if (isLeftToRightUpwardFeedback(src, dst) && !hasCustomSrcAngle && !hasCustomDstAngle) {
      const midX = Math.round((start.x + end.x) / 2);
      if (routingMode === 'orthogonal') {
        const midY = Math.round((start.y + end.y) / 2);
        points = [
          start,
          {x: start.x, y: midY},
          {x: end.x, y: midY},
          end,
        ];
        svgPathD = polylineToSvgD(points);
      } else {
        const dxSpan = Math.max(40, end.x - start.x);
        const dySpan = Math.max(48, start.y - end.y);
        const cx1 = start.x + dxSpan * 0.22;
        const cy1 = start.y - dySpan * 0.24;
        const cx2 = end.x - dxSpan * 0.12;
        const cy2 = end.y + dySpan * 0.42;
        const steps = clamp(Math.ceil(Math.hypot(dxSpan, dySpan) / 14), 28, 72);
        points = sampleCubicBezier(start.x, start.y, cx1, cy1, cx2, cy2, end.x, end.y, steps);
        svgPathD = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} C ${cx1.toFixed(1)} ${cy1.toFixed(1)}, ${cx2.toFixed(1)} ${cy2.toFixed(1)}, ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
      }
      labelX = midX + 36;
      labelY = (start.y + end.y) / 2;
    } else if (isRightBarUpwardReturnFeedback(src, dst) && !hasCustomSrcAngle && !hasCustomDstAngle) {
      const midX = Math.round((start.x + end.x) / 2);
      if (routingMode === 'orthogonal') {
        const midY = Math.round(Math.min(end.y, start.y - src.height / 2 - 48));
        points = [
          start,
          {x: start.x, y: midY},
          {x: end.x, y: midY},
          end,
        ];
        svgPathD = polylineToSvgD(points);
        labelX = midX;
        labelY = midY - 12;
      } else {
        const spanX = Math.max(80, end.x - start.x);
        const dySpan = Math.max(48, start.y - end.y);
        const cx1 = start.x - Math.max(60, src.width * 0.62);
        const cy1 = Math.min(end.y - 36, start.y - dySpan * 0.92);
        const cx2 = end.x - Math.max(80, Math.min(220, spanX * 0.26));
        const cy2 = end.y - 44;
        const steps = clamp(Math.ceil(Math.hypot(spanX, dySpan) / 14), 32, 72);
        points = sampleCubicBezier(start.x, start.y, cx1, cy1, cx2, cy2, end.x, end.y, steps);
        svgPathD = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} C ${cx1.toFixed(1)} ${cy1.toFixed(1)}, ${cx2.toFixed(1)} ${cy2.toFixed(1)}, ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
        const midPt = points[Math.floor(points.length / 2)];
        labelX = midPt?.x ?? midX;
        labelY = (midPt?.y ?? (start.y + end.y) / 2) - 12;
      }
    } else {
      const outerX =
        routingContext?.feedbackOuterXByEdgeId.get(edge.id) ??
        Math.min(src.x, dst.x) - 180 - feedbackIndex * 34;
      const clearY = routingContext?.feedbackClearYByEdgeId.get(edge.id);

      if (
        clearY &&
        (clearY.exitOffsetY !== undefined || clearY.enterOffsetY !== undefined) &&
        ((clearY.exitOffsetY ?? 0) > src.height / 2 + 12 ||
          (clearY.enterOffsetY ?? 0) > dst.height / 2 + 12)
      ) {
        const exitY = clearY.exitOffsetY ? src.y + clearY.exitOffsetY : start.y;
        const enterY = clearY.enterOffsetY ? dst.y + clearY.enterOffsetY : end.y;
        if (routingMode === 'orthogonal') {
          points = [
            start,
            {x: start.x, y: exitY},
            {x: outerX, y: exitY},
            {x: outerX, y: enterY},
            {x: end.x, y: enterY},
            end,
          ];
          svgPathD = polylineToSvgD(points);
        } else {
          const dySpan = Math.max(0, start.y - end.y);
          const spanX = Math.max(48, Math.max(start.x, end.x) - outerX);
          const solvedCx = (outerX - 0.125 * (start.x + end.x)) / 0.75;
          const cy1 =
            clearY.exitOffsetY !== undefined
              ? exitY + clamp(spanX * 0.04, 12, 32)
              : start.y + clamp(spanX * 0.03, 4, 22);
          const cy2 =
            clearY.enterOffsetY !== undefined
              ? enterY + clamp(spanX * 0.04, 12, 32)
              : end.y + clamp(dySpan * 0.06, 6, 26);
          points = sampleCubicBezier(start.x, start.y, solvedCx, cy1, solvedCx, cy2, end.x, end.y, 44);
          svgPathD = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} C ${solvedCx.toFixed(1)} ${cy1.toFixed(1)}, ${solvedCx.toFixed(1)} ${cy2.toFixed(1)}, ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
        }
        labelX = outerX + 34;
        labelY = (exitY + enterY) / 2;
      } else if (routingMode === 'orthogonal') {
        points = [
          start,
          {x: outerX, y: start.y},
          {x: outerX, y: end.y},
          end,
        ];
        svgPathD = polylineToSvgD(points);
        labelX = outerX + 32;
        labelY = (start.y + end.y) / 2;
      } else {
        const dySpan = start.y - end.y;
        const spanX = Math.max(48, Math.max(start.x, end.x) - outerX);
        if (dySpan >= 36) {
          // Single C-infinity cubic Bezier passing through outerX at t=0.5 (smooth global curvature, zero join kinks)
          const midY = (start.y + end.y) / 2;
          const solvedCx = (outerX - 0.125 * (start.x + end.x)) / 0.75;
          const flare = clamp((spanX - dySpan * 0.5) * 0.06, 0, 32);
          const cy1 = start.y + flare;
          const cy2 = end.y - flare * 0.7;
          const fbSteps = spanX > dySpan * 1.4 ? 56 : 40;
          points = sampleCubicBezier(start.x, start.y, solvedCx, cy1, solvedCx, cy2, end.x, end.y, fbSteps);
          svgPathD = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} C ${solvedCx.toFixed(1)} ${cy1.toFixed(1)}, ${solvedCx.toFixed(1)} ${cy2.toFixed(1)}, ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
          const apexPt = points[Math.floor(points.length / 2)];
          labelX = (apexPt?.x ?? outerX) + 34;
          labelY = midY;
        } else {
          // Shallow-Y / same-row feedback: clean downward parabolic sweep free of hairpins
          const archDip = clamp(spanX * 0.26, 44, 104);
          const cx1 = start.x - (start.x - outerX) * 0.45;
          const cx2 = end.x - (end.x - outerX) * 0.45;
          const cy1 = start.y + archDip;
          const cy2 = end.y + archDip;
          points = sampleCubicBezier(start.x, start.y, cx1, cy1, cx2, cy2, end.x, end.y, 32);
          svgPathD = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} C ${cx1.toFixed(1)} ${cy1.toFixed(1)}, ${cx2.toFixed(1)} ${cy2.toFixed(1)}, ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
          labelX = (cx1 + cx2) / 2;
          labelY = Math.max(start.y, end.y) + archDip * 0.72;
        }
      }
    }
  } else {
    const {start, end} = anchors;
    const bypass = routingContext?.bypassByEdgeId.get(edge.id);

    if (src.y > dst.y + 20) {
      const upInfo = routingContext?.upwardOuterXByEdgeId.get(edge.id);
      const upSide = upInfo?.side ?? (src.x < dst.x - 20 ? 'left' : 'right');
      if (upSide === 'inner') {
        if (routingMode === 'orthogonal') {
          const midY = Math.round((start.y + end.y) / 2);
          points = [start, {x: start.x, y: midY}, {x: end.x, y: midY}, end];
          svgPathD = polylineToSvgD(points);
        } else {
          const dySpan = Math.max(40, start.y - end.y);
          const spanX = Math.max(40, start.x - end.x);
          const cx1 = end.x + spanX * 0.24;
          const cy1 = start.y - dySpan * 0.08;
          const cx2 = end.x - 16;
          const cy2 = end.y + dySpan * 0.44;
          const steps = clamp(Math.ceil(Math.hypot(spanX, dySpan) / 14), 28, 64);
          points = sampleCubicBezier(start.x, start.y, cx1, cy1, cx2, cy2, end.x, end.y, steps);
          svgPathD = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} C ${cx1.toFixed(1)} ${cy1.toFixed(1)}, ${cx2.toFixed(1)} ${cy2.toFixed(1)}, ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
        }
        const midPt = points[Math.floor(points.length / 2)];
        labelX = (midPt?.x ?? (start.x + end.x) / 2) - 18;
        labelY = midPt?.y ?? (start.y + end.y) / 2;
      } else {
        const ctrlX =
          upInfo?.x ??
          (upSide === 'left' ? Math.min(start.x, end.x) - 92 : Math.max(start.x, end.x) + 92);
        if (routingMode === 'orthogonal') {
          points = [
            start,
            {x: ctrlX, y: start.y},
            {x: ctrlX, y: end.y},
            end,
          ];
          svgPathD = polylineToSvgD(points);
        } else {
          const solvedCx = (ctrlX - 0.125 * (start.x + end.x)) / 0.75;
          points = sampleCubicBezier(start.x, start.y, solvedCx, start.y, solvedCx, end.y, end.x, end.y, 44);
          svgPathD = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} C ${solvedCx.toFixed(1)} ${start.y.toFixed(1)}, ${solvedCx.toFixed(1)} ${end.y.toFixed(1)}, ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
        }
        labelX = upSide === 'left' ? ctrlX + 24 : ctrlX - 24;
        labelY = (start.y + end.y) / 2;
      }
    } else if (bypass) {
      const sameRow = isSameRowHorizontalForward(src, dst);
      const bx = bypass.bypassX;
      const obsMidY = sameRow
        ? (bypass.obsMinY + bypass.obsMaxY) / 2
        : clamp((bypass.obsMinY + bypass.obsMaxY) / 2, start.y + 24, end.y - 24);

      if (routingMode === 'orthogonal') {
        const entryY = clamp(bypass.obsMinY - 14, start.y + 18, obsMidY);
        const exitY = clamp(bypass.obsMaxY + 14, obsMidY, end.y - 18);
        points = [
          start,
          {x: start.x, y: entryY},
          {x: bx, y: entryY},
          {x: bx, y: exitY},
          {x: end.x, y: exitY},
          end,
        ];
        svgPathD = polylineToSvgD(points);
        labelX = bx;
        labelY = (entryY + exitY) / 2;
      } else if (sameRow) {
        // Horizontal same-row bypass: smooth vertical arch clearing intermediate node centers
        const goAbove =
          Math.abs(bypass.obsMinY - 26 - (start.y + end.y) / 2) <=
          Math.abs(bypass.obsMaxY + 26 - (start.y + end.y) / 2);
        const archY = goAbove ? bypass.obsMinY - 26 : bypass.obsMaxY + 26;
        const midX = (start.x + end.x) / 2;
        const solvedCy = (archY - 0.125 * (start.y + end.y)) / 0.75;
        const cp1x = start.x + (midX - start.x) * 0.48;
        const cp2x = end.x - (end.x - midX) * 0.48;
        const steps = clamp(Math.ceil(Math.hypot(end.x - start.x, end.y - start.y) / 14), 28, 72);
        points = sampleCubicBezier(start.x, start.y, cp1x, solvedCy, cp2x, solvedCy, end.x, end.y, steps);
        svgPathD = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} C ${cp1x.toFixed(1)} ${solvedCy.toFixed(1)}, ${cp2x.toFixed(1)} ${solvedCy.toFixed(1)}, ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
        labelX = midX;
        labelY = archY + (goAbove ? -10 : 12);
      } else {
        const dy = Math.max(24, end.y - start.y);
        const minLead = Math.min(14, dy * 0.16);
        const yEntry = clamp(bypass.obsMinY - 6, start.y + minLead, Math.max(start.y + minLead, obsMidY - 8));
        const yExit = clamp(bypass.obsMaxY + 6, Math.min(end.y - minLead, Math.max(yEntry + 16, obsMidY + 8)), end.y - minLead);
        const spanY = Math.max(16, yExit - yEntry);
        const archSign = bypass.side === 'right' ? 1 : -1;
        const wideLateral = Math.abs(bx - start.x) > 160;

        // For narrow/single-tier obstacle walls (spanY <= 155) or wide lateral detours without tall multi-row walls,
        // a single smooth peak anchor produces continuous graceful curvature with zero flat horizontal shelves or 90-deg elbows.
        const anchorsList: CanvasPoint[] =
          spanY <= 155 || (wideLateral && spanY <= 200)
            ? [
                start,
                {x: bx + archSign * 8, y: Math.round(clamp((yEntry + yExit) / 2, start.y + 42, end.y - 42))},
                end,
              ]
            : [
                start,
                {x: bx + archSign * 6, y: yEntry},
                {x: bx + archSign * 6, y: yExit},
                end,
              ];

        const firstAnchor = anchorsList[1];
        const lastAnchor = anchorsList[anchorsList.length - 2];
        const leadScale = clamp(dy * 0.18, 40, 80);
        const spline = catmullRomToPolyline(anchorsList, 24, {
          startGhost:
            srcOutAngle !== undefined
              ? {
                  x: start.x - Math.cos(srcOutAngle) * leadScale,
                  y: start.y - Math.sin(srcOutAngle) * leadScale,
                }
              : {
                  x: start.x - (firstAnchor.x - start.x) * (wideLateral ? 0.24 : 0.14),
                  y: start.y - Math.max(leadScale, Math.abs(firstAnchor.y - start.y) * 0.25),
                },
          endGhost:
            dstOutAngle !== undefined
              ? {
                  x: end.x - Math.cos(dstOutAngle) * leadScale,
                  y: end.y - Math.sin(dstOutAngle) * leadScale,
                }
              : {
                  x: end.x - (lastAnchor.x - end.x) * (wideLateral ? 0.24 : 0.14),
                  y: end.y + Math.max(leadScale, Math.abs(end.y - lastAnchor.y) * 0.25),
                },
        });
        points = spline.points;
        svgPathD = spline.svgPathD;
        const midPt = points[Math.floor(points.length / 2)];
        labelX = midPt?.x ?? bx;
        labelY = midPt?.y ?? (yEntry + yExit) / 2;
      }
    } else if (isSameRowHorizontalForward(src, dst)) {
      if (routingMode === 'orthogonal') {
        const midX = (start.x + end.x) / 2;
        points = [
          start,
          {x: midX, y: start.y},
          {x: midX, y: end.y},
          end,
        ];
        svgPathD = polylineToSvgD(points);
        labelX = midX;
        labelY = (start.y + end.y) / 2;
      } else {
        const res = sampleAdaptiveCubicBezier(start, end, 24, {
          portAxis: 'horizontal',
          midOffset: routingContext?.midYOffsetByEdgeId.get(edge.id) ?? 0,
          srcCenter: {x: src.x, y: src.y},
          dstCenter: {x: dst.x, y: dst.y},
          srcOutAngle,
          dstOutAngle,
        });
        points = res.points;
        svgPathD = res.svgPathD;
        labelX = (start.x + end.x) / 2;
        labelY = (start.y + end.y) / 2;
      }
    } else if (
      Math.abs(start.x - end.x) < 1 &&
      end.y >= start.y &&
      srcOutAngle === undefined &&
      dstOutAngle === undefined
    ) {
      points = [start, end];
      svgPathD = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} L ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
      labelX = start.x;
      labelY = (start.y + end.y) / 2;
    } else {
      const midOffset = routingContext?.midYOffsetByEdgeId.get(edge.id) ?? 0;
      const rawMidY = (start.y + end.y) / 2;
      const maxShift = Math.max(0, (end.y - start.y) * 0.25);
      const midY = rawMidY + clamp(midOffset, -maxShift, maxShift);
      if (routingMode === 'orthogonal') {
        points = [
          start,
          {x: start.x, y: midY},
          {x: end.x, y: midY},
          end,
        ];
        svgPathD = polylineToSvgD(points);
        labelX = (start.x + end.x) / 2;
        labelY = midY;
      } else {
        const res = sampleAdaptiveCubicBezier(start, end, 24, {
          portAxis: 'vertical',
          midOffset,
          srcCenter: {x: src.x, y: src.y},
          dstCenter: {x: dst.x, y: dst.y},
          srcOutAngle,
          dstOutAngle,
        });
        points = res.points;
        svgPathD = res.svgPathD;
        labelX = (start.x + end.x) / 2;
        labelY = (res.cp1.y + res.cp2.y) / 2;
      }
    }
  }

  const cumLengths: number[] = [0];
  let totalLength = 0;
  for (let i = 1; i < points.length; i++) {
    const dx = points[i].x - points[i - 1].x;
    const dy = points[i].y - points[i - 1].y;
    totalLength += Math.hypot(dx, dy);
    cumLengths.push(totalLength);
  }

  const handleAnchors: EdgeHandleAnchor[] = [];
  if (customCps) {
    const chain = [anchors.start, ...customCps, anchors.end];
    for (let i = 0; i < customCps.length; i++) {
      handleAnchors.push({
        x: customCps[i].x,
        y: customCps[i].y,
        kind: 'waypoint',
        index: i,
      });
    }
    for (let i = 0; i < chain.length - 1; i++) {
      const onCurveMid = customMidpoints?.[i];
      handleAnchors.push({
        x: Math.round(onCurveMid?.x ?? (chain[i].x + chain[i + 1].x) / 2),
        y: Math.round(onCurveMid?.y ?? (chain[i].y + chain[i + 1].y) / 2),
        kind: 'midpoint',
        index: i,
      });
    }
  } else {
    const midPt = evalPointOnPolylineRaw(points, cumLengths, totalLength, 0.5);
    handleAnchors.push({
      x: Math.round(midPt.x),
      y: Math.round(midPt.y),
      kind: 'midpoint',
      index: 0,
    });
  }

  return {
    edge,
    isFeedback,
    points,
    svgPathD,
    totalLength,
    cumLengths,
    labelX,
    labelY,
    anchors,
    handleAnchors,
  };
}

/**
 * Samples a single live preview or dragged edge with obstacle-center avoidance
 * against the active canvas node map.
 */
export function samplePreviewEdgeGeometry(
  src: EdgeGeomEndpoint,
  dst: EdgeGeomEndpoint,
  edge: CanvasEdge,
  isFeedback: boolean,
  feedbackIndex: number,
  routingMode: EdgeRoutingMode,
  endpointsMap: Map<string, EdgeGeomEndpoint>,
  footprints?: Map<string, NodeVisualFootprint>,
  ignoreManualControlPoints = false
): SampledEdgeGeometry {
  if (endpointsMap.size <= 400) {
    const previewCtx = buildEdgeRoutingContext(endpointsMap, [edge], footprints, {
      isFeedbackFn: () => isFeedback,
      forceAutoRouting: ignoreManualControlPoints,
    });
    return sampleEdgeGeometry(
      src,
      dst,
      edge,
      isFeedback,
      feedbackIndex,
      routingMode,
      ignoreManualControlPoints,
      previewCtx
    );
  }
  return sampleEdgeGeometry(
    src,
    dst,
    edge,
    isFeedback,
    feedbackIndex,
    routingMode,
    ignoreManualControlPoints
  );
}

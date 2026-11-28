import type {
  CanvasEdge,
  CanvasNode,
  CanvasPoint,
  EdgeRoutingMode,
  ExportPresentationMode,
  NodeEvaluation,
} from '../types/canvas';
import {
  computeAllNodeFootprints,
  computeNodeVisualFootprint,
  getNodeAttachmentZoneRect,
  type FootprintComputeOptions,
  type NodeVisualFootprint,
  type WorldRect,
} from './visualFootprint';

export interface EdgeGeomEndpoint {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  shape: string;
  role: string;
  barSide?: 'left' | 'right';
}

export interface EdgeHandleAnchor {
  x: number;
  y: number;
  kind: 'waypoint' | 'midpoint';
  index: number;
}

export interface SampledEdgeGeometry {
  edge: CanvasEdge;
  isFeedback: boolean;
  points: CanvasPoint[];
  svgPathD: string;
  totalLength: number;
  cumLengths: number[];
  labelX: number;
  labelY: number;
  anchors: EdgePointPair;
  handleAnchors: EdgeHandleAnchor[];
}

export interface EdgePointPair {
  start: CanvasPoint;
  end: CanvasPoint;
}

export interface EdgePortSlot {
  srcIndex: number;
  srcCount: number;
  dstIndex: number;
  dstCount: number;
  fbSrcIndex: number;
  fbSrcCount: number;
  fbDstIndex: number;
  fbDstCount: number;
  srcBias?: number;
  dstBias?: number;
}

export interface EdgeBypassRoute {
  bypassX: number;
  side: 'left' | 'right';
  laneIndex: number;
  obsMinY: number;
  obsMaxY: number;
}

export interface EdgeRoutingContext {
  portSlotsByEdgeId: Map<string, EdgePortSlot>;
  bypassByEdgeId: Map<string, EdgeBypassRoute>;
  feedbackOuterXByEdgeId: Map<string, number>;
  feedbackClearYByEdgeId: Map<string, {exitOffsetY?: number; enterOffsetY?: number}>;
  upwardOuterXByEdgeId: Map<string, {x: number; side: 'left' | 'right' | 'inner'}>;
  midYOffsetByEdgeId: Map<string, number>;
  anchorOverridesByEdgeId?: Map<string, {startAngle?: number; endAngle?: number}>;
  forceAutoRouting?: boolean;
}

export interface BuildEdgeRoutingOptions {
  isFeedbackFn?: (edge: CanvasEdge) => boolean;
  forceAutoRouting?: boolean;
  preserveUserRoutes?: boolean;
  domainHeaderRects?: WorldRect[];
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function slotNorm(index: number, count: number): number {
  if (count <= 1) return 0;
  return (index / (count - 1)) * 2 - 1;
}

export function segmentIntersectsRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  rect: WorldRect
): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = x2 - x1;
  const dy = y2 - y1;

  const checks: Array<[number, number]> = [
    [-dx, x1 - rect.minX],
    [dx, rect.maxX - x1],
    [-dy, y1 - rect.minY],
    [dy, rect.maxY - y1],
  ];

  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-6) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 <= t1;
}

function polylineIntersectsRect(pts: CanvasPoint[], rect: WorldRect, ignoreEndpointPad = 0): boolean {
  if (pts.length < 2) return false;
  const startPt = pts[0];
  const endPt = pts[pts.length - 1];
  const padSq = ignoreEndpointPad * ignoreEndpointPad;

  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (padSq > 0) {
      const midX = (a.x + b.x) / 2;
      const midY = (a.y + b.y) / 2;
      if (
        (midX - startPt.x) ** 2 + (midY - startPt.y) ** 2 < padSq ||
        (midX - endPt.x) ** 2 + (midY - endPt.y) ** 2 < padSq
      ) {
        continue;
      }
    }
    if (segmentIntersectsRect(a.x, a.y, b.x, b.y, rect)) {
      return true;
    }
  }
  return false;
}

export function sampleCubicBezier(
  x0: number,
  y0: number,
  cx1: number,
  cy1: number,
  cx2: number,
  cy2: number,
  x3: number,
  y3: number,
  steps = 20
): CanvasPoint[] {
  const pts: CanvasPoint[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    const mt2 = mt * mt;
    const t2 = t * t;
    pts.push({
      x: mt2 * mt * x0 + 3 * mt2 * t * cx1 + 3 * mt * t2 * cx2 + t2 * t * x3,
      y: mt2 * mt * y0 + 3 * mt2 * t * cy1 + 3 * mt * t2 * cy2 + t2 * t * y3,
    });
  }
  return pts;
}

export interface AdaptiveBezierOptions {
  midOffset?: number;
  portAxis?: 'vertical' | 'horizontal' | 'auto';
  srcCenter?: CanvasPoint;
  dstCenter?: CanvasPoint;
  srcOutAngle?: number;
  dstOutAngle?: number;
}

export interface CubicBezierHandles {
  cp1: CanvasPoint;
  cp2: CanvasPoint;
}

/**
 * Computes distance- and node-offset-adaptive cubic Bezier control points.
 * Smoothly modulates tangent tension under orthogonal trends (|dx| >> |dy| or |dy| >> |dx|)
 * to avoid stiff straight-line bends while keeping progression monotonic.
 */
export function computeAdaptiveBezierControlPoints(
  start: CanvasPoint,
  end: CanvasPoint,
  options?: AdaptiveBezierOptions
): CubicBezierHandles {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const absDx = Math.abs(dx);
  const absDy = Math.abs(dy);
  const dist = Math.hypot(dx, dy);

  if (dist < 1) {
    return {cp1: {...start}, cp2: {...end}};
  }

  const nodeDx =
    options?.srcCenter && options?.dstCenter
      ? Math.abs(options.dstCenter.x - options.srcCenter.x)
      : absDx;
  const nodeDy =
    options?.srcCenter && options?.dstCenter
      ? Math.abs(options.dstCenter.y - options.srcCenter.y)
      : absDy;

  // Orthogonal trend strength: 0 when purely along primary port axis, -> 1 as cross-axis offset dominates
  const axis = options?.portAxis ?? 'vertical';
  const midOffset = options?.midOffset ?? 0;

  let cp1: CanvasPoint;
  let cp2: CanvasPoint;

  if (axis === 'horizontal') {
    const orthoTrend = clamp((Math.max(absDy, nodeDy * 0.7) / Math.max(8, absDx) - 0.5) / 2.2, 0, 1);
    const txRatio = 0.46 - 0.06 * orthoTrend;
    const tx = clamp(
      Math.max(absDx * txRatio, Math.min(absDx * 0.48, dist * 0.32)),
      0,
      absDx * 0.49
    );
    const hy = dy * (0.18 * orthoTrend);
    const sx = Math.sign(dx) || 1;
    const maxShift = Math.max(0, absDx * 0.22);
    const shift = clamp(midOffset, -maxShift, maxShift);
    const tx1 = clamp(tx + shift, absDx * 0.16, absDx * 0.82);
    const tx2 = clamp(tx - shift, absDx * 0.16, absDx * 0.82);
    cp1 = {x: start.x + sx * tx1, y: start.y + hy};
    cp2 = {x: end.x - sx * tx2, y: end.y - hy};
  } else if (axis === 'auto') {
    const horizRatio = absDx / Math.max(1, absDx + absDy);
    const horizWeight = clamp((horizRatio - 0.36) / 0.32, 0, 1);
    const vertWeight = 1 - horizWeight;

    const vertOrtho = clamp((absDx / Math.max(8, absDy) - 0.5) / 2.2, 0, 1);
    const horizOrtho = clamp((absDy / Math.max(8, absDx) - 0.5) / 2.2, 0, 1);

    const ty = dy * (vertWeight * (0.46 - 0.05 * vertOrtho) + horizWeight * (0.18 * horizOrtho));
    const tx = dx * (horizWeight * (0.45 - 0.05 * horizOrtho) + vertWeight * (0.20 * vertOrtho));
    cp1 = {x: start.x + tx, y: start.y + ty};
    cp2 = {x: end.x - tx, y: end.y - ty};
  } else if (dy <= 1) {
    // Fallback for zero/negative delta-Y in vertical mode: gentle lateral S-curve without upward spikes
    const span = Math.max(24, dist * 0.32);
    cp1 = {x: start.x + dx * 0.32, y: start.y + Math.min(36, span * 0.35)};
    cp2 = {x: end.x - dx * 0.32, y: end.y - Math.min(36, span * 0.35)};
  } else {
    const effectiveDx = Math.max(absDx, nodeDx * 0.85);
    const orthoTrend = clamp((effectiveDx / Math.max(8, absDy) - 0.55) / 2.35, 0, 1);
    // Distance-weighted vertical tension kept within [0.18*dy, 0.82*dy] with ty1 + ty2 <= dy for strict Y monotonicity
    const tyRatio = 0.48 - 0.06 * orthoTrend;
    const maxShift = Math.max(0, dy * 0.24);
    const shift = clamp(midOffset, -maxShift, maxShift);
    const baseTy = clamp(
      Math.max(dy * tyRatio, Math.min(dy * 0.49, dist * 0.28)),
      dy * 0.18,
      dy * 0.49
    );
    const ty1 = clamp(baseTy + shift, dy * 0.18, dy * 0.82);
    const ty2 = clamp(baseTy - shift, dy * 0.18, dy * 0.82);
    const hx = dx * (0.20 * orthoTrend);

    cp1 = {x: start.x + hx, y: start.y + ty1};
    cp2 = {x: end.x - hx, y: end.y - ty2};
  }

  // Override tangent directions smoothly when user pinned custom perimeter port angles
  const customHandleLen = clamp(dist * 0.36, 36, Math.min(220, Math.max(42, dist * 0.48)));
  if (typeof options?.srcOutAngle === 'number' && Number.isFinite(options.srcOutAngle)) {
    cp1 = {
      x: start.x + Math.cos(options.srcOutAngle) * customHandleLen,
      y: start.y + Math.sin(options.srcOutAngle) * customHandleLen,
    };
  }
  if (typeof options?.dstOutAngle === 'number' && Number.isFinite(options.dstOutAngle)) {
    cp2 = {
      x: end.x + Math.cos(options.dstOutAngle) * customHandleLen,
      y: end.y + Math.sin(options.dstOutAngle) * customHandleLen,
    };
  }

  return {cp1, cp2};
}

export function sampleAdaptiveCubicBezier(
  start: CanvasPoint,
  end: CanvasPoint,
  steps = 20,
  options?: AdaptiveBezierOptions
): {points: CanvasPoint[]; cp1: CanvasPoint; cp2: CanvasPoint; svgPathD: string} {
  const {cp1, cp2} = computeAdaptiveBezierControlPoints(start, end, options);
  const chord = Math.hypot(end.x - start.x, end.y - start.y);
  const resolvedSteps = Math.max(steps, clamp(Math.ceil(chord / 10), 28, 112));
  const points = sampleCubicBezier(
    start.x,
    start.y,
    cp1.x,
    cp1.y,
    cp2.x,
    cp2.y,
    end.x,
    end.y,
    resolvedSteps
  );
  const svgPathD = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} C ${cp1.x.toFixed(1)} ${cp1.y.toFixed(1)}, ${cp2.x.toFixed(1)} ${cp2.y.toFixed(1)}, ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
  return {points, cp1, cp2, svgPathD};
}

function catmullRomToPolyline(
  anchors: CanvasPoint[],
  stepsPerSeg = 18,
  phantomEnds?: {startGhost?: CanvasPoint; endGhost?: CanvasPoint}
): {
  points: CanvasPoint[];
  svgPathD: string;
  segMidpoints: CanvasPoint[];
} {
  if (anchors.length < 2) {
    return {points: anchors, svgPathD: '', segMidpoints: []};
  }
  if (anchors.length === 2) {
    const res = sampleAdaptiveCubicBezier(anchors[0], anchors[1], stepsPerSeg, {portAxis: 'auto'});
    const midPt = res.points[Math.floor(res.points.length / 2)] ?? {
      x: (anchors[0].x + anchors[1].x) / 2,
      y: (anchors[0].y + anchors[1].y) / 2,
    };
    return {
      points: res.points,
      svgPathD: res.svgPathD,
      segMidpoints: [midPt],
    };
  }

  const pts: CanvasPoint[] = [];
  const segMidpoints: CanvasPoint[] = [];
  const cmds: string[] = [`M ${anchors[0].x.toFixed(1)} ${anchors[0].y.toFixed(1)}`];

  for (let i = 0; i < anchors.length - 1; i++) {
    const p1 = anchors[i];
    const p2 = anchors[i + 1];
    const p0 =
      i > 0
        ? anchors[i - 1]
        : phantomEnds?.startGhost ?? {x: 2 * p1.x - p2.x, y: 2 * p1.y - p2.y};
    const p3 =
      i + 2 < anchors.length
        ? anchors[i + 2]
        : phantomEnds?.endGhost ?? {x: 2 * p2.x - p1.x, y: 2 * p2.y - p1.y};

    // Centripetal Catmull-Rom (alpha = 0.5) prevents cusps and straight-line kinks on uneven segment lengths
    const d1 = Math.max(1e-2, Math.sqrt(Math.hypot(p1.x - p0.x, p1.y - p0.y)));
    const d2 = Math.max(1e-2, Math.sqrt(Math.hypot(p2.x - p1.x, p2.y - p1.y)));
    const d3 = Math.max(1e-2, Math.sqrt(Math.hypot(p3.x - p2.x, p3.y - p2.y)));

    const d1Sq = d1 * d1;
    const d2Sq = d2 * d2;
    const d3Sq = d3 * d3;

    const denom1 = 3 * d1 * (d1 + d2);
    const denom2 = 3 * d3 * (d3 + d2);

    const cp1x =
      (d1Sq * p2.x - d2Sq * p0.x + (2 * d1Sq + 3 * d1 * d2 + d2Sq) * p1.x) / denom1;
    const cp1y =
      (d1Sq * p2.y - d2Sq * p0.y + (2 * d1Sq + 3 * d1 * d2 + d2Sq) * p1.y) / denom1;

    const cp2x =
      (d3Sq * p1.x - d2Sq * p3.x + (2 * d3Sq + 3 * d3 * d2 + d2Sq) * p2.x) / denom2;
    const cp2y =
      (d3Sq * p1.y - d2Sq * p3.y + (2 * d3Sq + 3 * d3 * d2 + d2Sq) * p2.y) / denom2;

    cmds.push(
      `C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`
    );

    const segLen = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const segSteps = Math.max(stepsPerSeg, clamp(Math.ceil(segLen / 12), 18, 64));
    const segPts = sampleCubicBezier(p1.x, p1.y, cp1x, cp1y, cp2x, cp2y, p2.x, p2.y, segSteps);
    segMidpoints.push(segPts[Math.floor(segPts.length / 2)]);
    for (let k = i === 0 ? 0 : 1; k < segPts.length; k++) {
      pts.push(segPts[k]);
    }
  }

  return {points: pts, svgPathD: cmds.join(' '), segMidpoints};
}

function polylineToSvgD(pts: CanvasPoint[]): string {
  if (pts.length === 0) return '';
  return (
    `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)} ` +
    pts
      .slice(1)
      .map((p) => `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(' ')
  );
}

function buildOrthogonalViaWaypoints(
  start: CanvasPoint,
  waypoints: CanvasPoint[],
  end: CanvasPoint
): CanvasPoint[] {
  const all = [start, ...waypoints, end];
  const pts: CanvasPoint[] = [start];
  for (let i = 0; i < all.length - 1; i++) {
    const a = all[i];
    const b = all[i + 1];
    if (Math.abs(a.x - b.x) < 1 || Math.abs(a.y - b.y) < 1) {
      pts.push(b);
    } else if (i % 2 === 0) {
      pts.push({x: b.x, y: a.y}, b);
    } else {
      pts.push({x: a.x, y: b.y}, b);
    }
  }
  return pts;
}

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

function isDirectRightReturnFeedback(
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

export const STANDARD_NODE_PORT_ANGLES = [
  0,
  Math.PI / 4,
  Math.PI / 2,
  (3 * Math.PI) / 4,
  Math.PI,
  -(3 * Math.PI) / 4,
  -Math.PI / 2,
  -Math.PI / 4,
] as const;

export function normalizeAngleRad(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function snapAngleToNodePorts(rawAngle: number, snapThresholdRad = 0.2): number {
  const norm = normalizeAngleRad(rawAngle);
  let best = norm;
  let bestDist = Infinity;
  for (const portAngle of STANDARD_NODE_PORT_ANGLES) {
    const diff = Math.abs(normalizeAngleRad(norm - portAngle));
    if (diff < bestDist) {
      bestDist = diff;
      best = portAngle;
    }
  }
  if (bestDist <= snapThresholdRad) {
    return best;
  }
  return Math.round(norm * 1000) / 1000;
}

export function projectAngleToNodeBoundary(ep: EdgeGeomEndpoint, angleRad: number): CanvasPoint {
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const hw = Math.max(6, ep.width / 2);
  const hh = Math.max(6, ep.height / 2);

  if (ep.shape === 'circle') {
    const r = Math.min(hw, hh);
    return {x: ep.x + cos * r, y: ep.y + sin * r};
  }
  if (ep.shape === 'diamond') {
    const denom = Math.abs(cos) / hw + Math.abs(sin) / hh;
    const t = 1 / Math.max(1e-6, denom);
    return {x: ep.x + cos * t, y: ep.y + sin * t};
  }
  const denom = Math.max(Math.abs(cos) / hw, Math.abs(sin) / hh);
  const t = 1 / Math.max(1e-6, denom);
  return {x: ep.x + cos * t, y: ep.y + sin * t};
}

export function resolvePointToNodeBoundaryPort(
  ep: EdgeGeomEndpoint,
  cursor: CanvasPoint,
  enableMagneticPortSnap = true
): {angle: number; point: CanvasPoint} {
  const dx = cursor.x - ep.x;
  const dy = cursor.y - ep.y;
  const rawAngle = Math.hypot(dx, dy) < 1.5 ? Math.PI / 2 : Math.atan2(dy, dx);
  const angle = enableMagneticPortSnap
    ? snapAngleToNodePorts(rawAngle)
    : Math.round(normalizeAngleRad(rawAngle) * 1000) / 1000;
  return {
    angle,
    point: projectAngleToNodeBoundary(ep, angle),
  };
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

export function evalPointOnPolylineRaw(
  points: CanvasPoint[],
  cumLengths: number[],
  totalLength: number,
  tNorm: number
): CanvasPoint {
  if (points.length === 0) return {x: 0, y: 0};
  if (points.length === 1 || totalLength <= 0.001) return points[0];
  const targetDist = Math.max(0, Math.min(1, tNorm)) * totalLength;
  for (let i = 1; i < cumLengths.length; i++) {
    if (targetDist <= cumLengths[i]) {
      const segLen = cumLengths[i] - cumLengths[i - 1];
      const localT = segLen > 0.0001 ? (targetDist - cumLengths[i - 1]) / segLen : 0;
      const p0 = points[i - 1];
      const p1 = points[i];
      return {
        x: p0.x + (p1.x - p0.x) * localT,
        y: p0.y + (p1.y - p0.y) * localT,
      };
    }
  }
  return points[points.length - 1];
}

export interface AutoSideSensingOptions {
  candidateNodeIds?: Set<string>;
  priorityEdgeIds?: Set<string>;
  backgroundWeight?: number;
  forceAutoRouting?: boolean;
  isFeedbackFn?: (edge: CanvasEdge) => boolean;
  footprintOptions?: FootprintComputeOptions;
  flipMarginThreshold?: number;
}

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

export interface ExportEdgeClearanceOptions {
  displayMode: ExportPresentationMode;
  routingMode: EdgeRoutingMode;
  evaluations: Record<string, NodeEvaluation>;
  unclipped?: boolean;
  preserveUserRoutes?: boolean;
  isFeedbackFn?: (edge: CanvasEdge) => boolean;
}

function segmentsCrossProperly(
  a1: CanvasPoint,
  a2: CanvasPoint,
  b1: CanvasPoint,
  b2: CanvasPoint
): boolean {
  if (
    Math.max(a1.x, a2.x) < Math.min(b1.x, b2.x) ||
    Math.max(b1.x, b2.x) < Math.min(a1.x, a2.x) ||
    Math.max(a1.y, a2.y) < Math.min(b1.y, b2.y) ||
    Math.max(b1.y, b2.y) < Math.min(a1.y, a2.y)
  ) {
    return false;
  }
  const ccw = (p1: CanvasPoint, p2: CanvasPoint, p3: CanvasPoint) =>
    (p2.x - p1.x) * (p3.y - p1.y) - (p2.y - p1.y) * (p3.x - p1.x);
  const d1 = ccw(a1, a2, b1);
  const d2 = ccw(a1, a2, b2);
  const d3 = ccw(b1, b2, a1);
  const d4 = ccw(b1, b2, a2);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function polylineHasSelfIntersection(pts: CanvasPoint[]): boolean {
  if (pts.length < 4) return false;
  const stride = pts.length > 48 ? 2 : 1;
  const sampled: CanvasPoint[] = [];
  for (let i = 0; i < pts.length; i += stride) sampled.push(pts[i]);
  if (sampled[sampled.length - 1] !== pts[pts.length - 1]) {
    sampled.push(pts[pts.length - 1]);
  }
  for (let i = 0; i < sampled.length - 3; i++) {
    for (let j = i + 2; j < sampled.length - 1; j++) {
      if (segmentsCrossProperly(sampled[i], sampled[i + 1], sampled[j], sampled[j + 1])) {
        return true;
      }
    }
  }
  return false;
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

function estimateMixedLabelWidth(text: string, fontSize = 11): number {
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    units += code > 255 ? 1.02 : 0.62;
  }
  return Math.max(24, Math.ceil(units * fontSize));
}

function rectsOverlap(a: WorldRect, b: WorldRect): boolean {
  return a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
}

/**
 * Computes world-space bounding rectangles for expanded domain header title strips
 * so edge labels and feedback corridors avoid overlapping group titles.
 */
export function buildDomainHeaderRects(
  groups: Array<{id: string; title: string; collapsed?: boolean}>,
  groupBounds: Map<string, {minX: number; minY: number; width: number; depth?: number}>
): WorldRect[] {
  const rects: WorldRect[] = [];
  for (const g of groups) {
    if (g.collapsed) continue;
    const b = groupBounds.get(g.id);
    if (!b) continue;
    const fontSize = (b.depth ?? 0) > 0 ? 11 : 12;
    const titlePrefix = (b.depth ?? 0) > 0 ? `↳ ${g.title}` : g.title;
    const estW = estimateMixedLabelWidth(titlePrefix, fontSize);
    const maxW = Math.max(40, Math.min(b.width - 12, estW + 28));
    rects.push({
      minX: b.minX + 4,
      maxX: b.minX + 4 + maxW,
      minY: b.minY,
      maxY: b.minY + 30,
    });
  }
  return rects;
}

export interface EdgeLabelCandidateInput {
  id: string;
  text: string;
  sampled: SampledEdgeGeometry;
  priority?: number;
  fontSize?: number;
}

/**
 * Places edge labels along their curves without overlapping domain headers, node symbols,
 * attachment bars/tables, other edge curves, or previously placed edge labels.
 */
export function resolveNonOverlappingEdgeLabels(
  items: EdgeLabelCandidateInput[],
  obstacleRects: WorldRect[],
  allSampledCurves?: SampledEdgeGeometry[]
): Map<string, CanvasPoint> {
  const result = new Map<string, CanvasPoint>();
  if (items.length === 0) return result;

  const curvePolys: Array<{id: string; pts: CanvasPoint[]; minX: number; maxX: number; minY: number; maxY: number}> = [];
  const sourceCurves = allSampledCurves ?? items.map((it) => it.sampled);
  for (const s of sourceCurves) {
    if (s.points.length < 2) continue;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const stride = s.points.length > 36 ? 2 : 1;
    const pts: CanvasPoint[] = [];
    for (let i = 0; i < s.points.length; i += stride) {
      const p = s.points[i];
      pts.push(p);
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const last = s.points[s.points.length - 1];
    if (pts[pts.length - 1] !== last) {
      pts.push(last);
      if (last.x < minX) minX = last.x;
      if (last.x > maxX) maxX = last.x;
      if (last.y < minY) minY = last.y;
      if (last.y > maxY) maxY = last.y;
    }
    curvePolys.push({id: s.edge.id, pts, minX, maxX, minY, maxY});
  }

  const ordered = [...items]
    .filter((it) => it.text.trim().length > 0)
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || a.sampled.totalLength - b.sampled.totalLength);

  const placedRects: WorldRect[] = [];
  const tCandidates = [0.5, 0.42, 0.58, 0.34, 0.66, 0.24, 0.76, 0.16, 0.84];
  const normalOffsets = [0, -14, 14, -24, 24];

  for (const item of ordered) {
    const fontSize = item.fontSize ?? 11;
    const lblW = estimateMixedLabelWidth(item.text, fontSize) + 12;
    const lblH = fontSize + 10;
    const hw = lblW / 2;
    const hh = lblH / 2;
    const {sampled} = item;

    const candidates: Array<{x: number; y: number; distBias: number}> = [
      {x: sampled.labelX, y: sampled.labelY - 8, distBias: 0},
      {x: sampled.labelX, y: sampled.labelY + 12, distBias: 16},
    ];

    if (sampled.totalLength > 10 && sampled.points.length >= 2) {
      for (const t of tCandidates) {
        const pt = evalPointOnPolylineRaw(sampled.points, sampled.cumLengths, sampled.totalLength, t);
        const ptPrev = evalPointOnPolylineRaw(
          sampled.points,
          sampled.cumLengths,
          sampled.totalLength,
          Math.max(0, t - 0.04)
        );
        const ptNext = evalPointOnPolylineRaw(
          sampled.points,
          sampled.cumLengths,
          sampled.totalLength,
          Math.min(1, t + 0.04)
        );
        const tx = ptNext.x - ptPrev.x;
        const ty = ptNext.y - ptPrev.y;
        const tLen = Math.hypot(tx, ty) || 1;
        const nx = -ty / tLen;
        const ny = tx / tLen;
        const tDistCost = Math.abs(t - 0.5) * 260;

        for (const nOff of normalOffsets) {
          candidates.push({
            x: Math.round((pt.x + nx * nOff) * 10) / 10,
            y: Math.round((pt.y + ny * nOff) * 10) / 10,
            distBias: tDistCost + Math.abs(nOff) * 3.5,
          });
        }
      }
    }

    let bestPos = {x: sampled.labelX, y: sampled.labelY - 8};
    let bestScore = Infinity;

    for (const cand of candidates) {
      const rect: WorldRect = {
        minX: cand.x - hw,
        maxX: cand.x + hw,
        minY: cand.y - hh,
        maxY: cand.y + hh,
      };
      let score = cand.distBias;

      for (const obs of obstacleRects) {
        if (rectsOverlap(rect, obs)) {
          score += 50000;
        }
      }
      for (const prevR of placedRects) {
        if (rectsOverlap(rect, prevR)) {
          score += 32000;
        }
      }
      for (const cp of curvePolys) {
        if (
          rect.maxX < cp.minX ||
          rect.minX > cp.maxX ||
          rect.maxY < cp.minY ||
          rect.minY > cp.maxY
        ) {
          continue;
        }
        if (polylineIntersectsRect(cp.pts, rect, 0)) {
          score += cp.id === item.id ? 650 : 4200;
        }
      }

      if (score < bestScore) {
        bestScore = score;
        bestPos = {x: cand.x, y: cand.y};
        if (score < 80) break;
      }
    }

    result.set(item.id, bestPos);
    placedRects.push({
      minX: bestPos.x - hw,
      maxX: bestPos.x + hw,
      minY: bestPos.y - hh,
      maxY: bestPos.y + hh,
    });
  }

  return result;
}




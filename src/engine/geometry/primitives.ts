import type {CanvasPoint} from '../../types/canvas';
import type {WorldRect} from '../visualFootprint';
import {
  STANDARD_NODE_PORT_ANGLES,
  type AdaptiveBezierOptions,
  type CubicBezierHandles,
  type EdgeGeomEndpoint,
} from './types';

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function slotNorm(index: number, count: number): number {
  if (count <= 1) return 0;
  return (index / (count - 1)) * 2 - 1;
}

export function rectsOverlap(a: WorldRect, b: WorldRect): boolean {
  return a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
}

export function estimateMixedLabelWidth(text: string, fontSize = 11): number {
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    units += code > 255 ? 1.02 : 0.62;
  }
  return Math.max(24, Math.ceil(units * fontSize));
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

export function polylineIntersectsRect(
  pts: CanvasPoint[],
  rect: WorldRect,
  ignoreEndpointPad = 0
): boolean {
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

export function segmentsCrossProperly(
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

export function polylineHasSelfIntersection(pts: CanvasPoint[]): boolean {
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
    const span = Math.max(24, dist * 0.32);
    cp1 = {x: start.x + dx * 0.32, y: start.y + Math.min(36, span * 0.35)};
    cp2 = {x: end.x - dx * 0.32, y: end.y - Math.min(36, span * 0.35)};
  } else {
    const effectiveDx = Math.max(absDx, nodeDx * 0.85);
    const orthoTrend = clamp((effectiveDx / Math.max(8, absDy) - 0.55) / 2.35, 0, 1);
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

export function catmullRomToPolyline(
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

export function polylineToSvgD(pts: CanvasPoint[]): string {
  if (pts.length === 0) return '';
  return (
    `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)} ` +
    pts
      .slice(1)
      .map((p) => `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(' ')
  );
}

export function buildOrthogonalViaWaypoints(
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

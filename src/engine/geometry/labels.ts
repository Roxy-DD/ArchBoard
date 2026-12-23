import type {CanvasPoint} from "../../types/canvas";
import type {WorldRect} from "../visualFootprint";
import type {EdgeLabelCandidateInput, SampledEdgeGeometry} from "./types";
import {
  estimateMixedLabelWidth,
  evalPointOnPolylineRaw,
  polylineIntersectsRect,
  rectsOverlap,
} from "./primitives";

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


import ELK from 'elkjs/lib/elk.bundled.js';
import type {
  CanvasEdge,
  CanvasGroup,
  CanvasNode,
  ExportPresentationMode,
  InfoSegment,
  NodeLayoutOverride,
} from '../types/canvas';
import {autoChooseNodeBarSides} from './edgeGeometry';
import {
  collectGroupSubtreeIds,
  evaluateGraphAlgebra,
  isEdgeFeedback,
} from './infoFlowAlgebra';
import {
  computeAllNodeFootprints,
  computeNodeVisualFootprint,
  type FootprintComputeOptions,
  type NodeVisualFootprint,
} from './visualFootprint';

const elk = new ELK();

/**
 * Fast linear O(V + E) topological layered layout for massive 1,500–10,000+ node graphs
 * where running full Sugiyama crossing minimization on flat nodes would stall.
 */
function computeFastTopologicalLayout(
  nodes: CanvasNode[],
  edges: CanvasEdge[]
): Record<string, NodeLayoutOverride> {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const forwardOut = new Map<string, string[]>();
  const inDeg = new Map<string, number>();

  for (const n of nodes) {
    forwardOut.set(n.id, []);
    inDeg.set(n.id, 0);
  }

  for (const e of edges) {
    if (isEdgeFeedback(e, nodeMap) || e.sourceId === e.targetId) continue;
    if (!inDeg.has(e.sourceId) || !inDeg.has(e.targetId)) continue;
    forwardOut.get(e.sourceId)!.push(e.targetId);
    inDeg.set(e.targetId, (inDeg.get(e.targetId) ?? 0) + 1);
  }

  const layer = new Map<string, number>();
  const queue: string[] = [];
  for (const n of nodes) {
    if ((inDeg.get(n.id) ?? 0) === 0) {
      layer.set(n.id, 0);
      queue.push(n.id);
    }
  }

  let head = 0;
  while (head < queue.length) {
    const u = queue[head++];
    const uLayer = layer.get(u) ?? 0;
    for (const v of forwardOut.get(u) ?? []) {
      layer.set(v, Math.max(layer.get(v) ?? 0, uLayer + 1));
      const d = (inDeg.get(v) ?? 0) - 1;
      inDeg.set(v, d);
      if (d === 0) queue.push(v);
    }
  }

  const byLayer = new Map<number, string[]>();
  for (const n of nodes) {
    const l = layer.get(n.id) ?? 0;
    const arr = byLayer.get(l);
    if (arr) arr.push(n.id);
    else byLayer.set(l, [n.id]);
  }

  const maxPerRow = 64;
  const positions: Record<string, NodeLayoutOverride> = {};
  let currentY = 0;

  const sortedLayers = [...byLayer.keys()].sort((a, b) => a - b);
  for (const l of sortedLayers) {
    const ids = byLayer.get(l) ?? [];
    const rows = Math.ceil(ids.length / maxPerRow);
    for (let i = 0; i < ids.length; i++) {
      const col = i % maxPerRow;
      const row = Math.floor(i / maxPerRow);
      const rowCount = Math.min(maxPerRow, ids.length - row * maxPerRow);
      const x = (col - (rowCount - 1) / 2) * 260;
      const y = currentY + row * 185;
      positions[ids[i]] = {x: Math.round(x), y: Math.round(y)};
    }
    currentY += rows * 185 + 120;
  }

  const yValues = Object.values(positions).map((p) => p.y);
  const midY = yValues.length > 0 ? (Math.min(...yValues) + Math.max(...yValues)) / 2 : 0;
  for (const id of Object.keys(positions)) {
    positions[id].y = Math.round(positions[id].y - midY);
  }

  return positions;
}

interface PlacedBox {
  id: string;
  kind: 'node' | 'group';
  role?: CanvasNode['role'];
  topoRank: number;
  origOrder: number;
  globalX?: number;
  cx: number;
  cy: number;
  leftExtent: number;
  rightExtent: number;
  topExtent: number;
  bottomExtent: number;
}

/**
 * Deterministic asymmetric AABB non-overlap safety pass separating sibling visual envelopes
 * while preserving row alignment and strict role-tier vertical ordering.
 */
function separateSiblingBoxes(
  boxes: PlacedBox[],
  minGapX = 64,
  minGapY = 58,
  preserveRoleTiers = true
): void {
  if (boxes.length <= 1) return;
  for (let iter = 0; iter < 28; iter++) {
    let anyMoved = false;
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];
        const aMinX = a.cx - a.leftExtent;
        const aMaxX = a.cx + a.rightExtent;
        const bMinX = b.cx - b.leftExtent;
        const bMaxX = b.cx + b.rightExtent;
        const aMinY = a.cy - a.topExtent;
        const aMaxY = a.cy + a.bottomExtent;
        const bMinY = b.cy - b.topExtent;
        const bMaxY = b.cy + b.bottomExtent;

        const overlapX = Math.min(aMaxX, bMaxX) - Math.max(aMinX, bMinX) + minGapX;
        const overlapY = Math.min(aMaxY, bMaxY) - Math.max(aMinY, bMinY) + minGapY;

        if (overlapX > 0 && overlapY > 0) {
          anyMoved = true;
          const sameHorizontalBand = Math.abs(a.cy - b.cy) < 52;
          const diffRoleTier =
            preserveRoleTiers &&
            a.kind === 'node' &&
            b.kind === 'node' &&
            a.role &&
            b.role &&
            a.role !== b.role;

          if (sameHorizontalBand || diffRoleTier || overlapX <= overlapY * 1.45) {
            const aMidX = (aMinX + aMaxX) / 2;
            const bMidX = (bMinX + bMaxX) / 2;
            const dir = bMidX === aMidX ? (i % 2 === 0 ? 1 : -1) : Math.sign(bMidX - aMidX);
            const shift = Math.ceil(overlapX / 2) + 2;
            a.cx -= dir * shift;
            b.cx += dir * shift;
          } else {
            const dir = b.cy === a.cy ? 1 : Math.sign(b.cy - a.cy);
            const shift = Math.ceil(overlapY / 2) + 2;
            a.cy -= dir * shift;
            b.cy += dir * shift;
          }
        }
      }
    }
    if (!anyMoved) break;
  }
}

/**
 * Computes cycle-broken forward topological rank for a subset of items in a scope:
 * 1. Breaks directed cycles (including faulty forward cycles like A -> B -> A) via DFS ordered by
 *    role tier and global Sugiyama Y hint so upstream nodes never collapse to rank 0.
 * 2. Computes longest-path DAG rank (`rank(v) >= rank(u) + 1` for every non-back DAG edge).
 * 3. Elevates ○ source (top) -> ◇ compute (middle) -> □ sink (bottom) in topological order
 *    while preserving relative intra-role dependencies (e.g., compute->compute or sink->sink).
 */
function computeScopeTopoRanks(
  directNodes: CanvasNode[],
  childGroups: CanvasGroup[],
  edges: CanvasEdge[],
  groups: CanvasGroup[],
  nodeMap: Map<string, CanvasNode>,
  globalYHint?: Map<string, number>,
  itemOrderHint?: Map<string, number>
): Map<string, number> {
  const rank = new Map<string, number>();
  const itemIds = [...directNodes.map((n) => n.id), ...childGroups.map((g) => g.id)];
  if (itemIds.length === 0) return rank;

  const scopeSet = new Set(itemIds);
  const directNodeById = new Map(directNodes.map((n) => [n.id, n]));

  const memberToScopeItem = new Map<string, string>();
  for (const n of directNodes) memberToScopeItem.set(n.id, n.id);
  for (const cg of childGroups) {
    memberToScopeItem.set(cg.id, cg.id);
    const sub = collectGroupSubtreeIds(cg.id, groups);
    for (const nid of sub.nodeIds) memberToScopeItem.set(nid, cg.id);
    for (const gid of sub.groupIds) memberToScopeItem.set(gid, cg.id);
  }

  const rawOut = new Map<string, string[]>();
  const rawInDeg = new Map<string, number>();
  const extInCount = new Map<string, number>();
  for (const id of itemIds) {
    rawOut.set(id, []);
    rawInDeg.set(id, 0);
    extInCount.set(id, 0);
  }

  const rawEdgeSeen = new Set<string>();
  for (const e of edges) {
    if (isEdgeFeedback(e, nodeMap) || e.sourceId === e.targetId) continue;
    const s = memberToScopeItem.get(e.sourceId);
    const t = memberToScopeItem.get(e.targetId);
    if (!s && t && scopeSet.has(t)) {
      extInCount.set(t, (extInCount.get(t) ?? 0) + 1);
      continue;
    }
    if (!s || !t || s === t || !scopeSet.has(s) || !scopeSet.has(t)) continue;
    const key = `${s}->${t}`;
    if (!rawEdgeSeen.has(key)) {
      rawEdgeSeen.add(key);
      rawOut.get(s)!.push(t);
      rawInDeg.set(t, (rawInDeg.get(t) ?? 0) + 1);
    }
  }

  const rolePriority = (id: string): number => {
    const n = directNodeById.get(id);
    if (!n) return 1;
    if (n.role === 'source') return 0;
    if (n.role === 'sink') return 2;
    return 1;
  };

  // Seed order for cycle-breaking DFS: upstream role -> global Y -> external feeders -> local inDeg -> original order
  const dfsOrder = [...itemIds].sort((a, b) => {
    const rp = rolePriority(a) - rolePriority(b);
    if (rp !== 0) return rp;
    const ga = globalYHint?.get(a);
    const gb = globalYHint?.get(b);
    if (ga !== undefined && gb !== undefined && Math.abs(ga - gb) > 8) {
      return ga - gb;
    }
    const la = rawInDeg.get(a) ?? 0;
    const lb = rawInDeg.get(b) ?? 0;
    if ((la === 0) !== (lb === 0)) return la === 0 ? -1 : 1;
    const ea = extInCount.get(a) ?? 0;
    const eb = extInCount.get(b) ?? 0;
    if (ea !== eb) return eb - ea;
    if (la !== lb) return la - lb;
    return (itemOrderHint?.get(a) ?? 0) - (itemOrderHint?.get(b) ?? 0);
  });

  // Sort adjacency deterministically using the same upstream priority
  const orderIdx = new Map(dfsOrder.map((id, i) => [id, i]));
  for (const id of itemIds) {
    rawOut.get(id)!.sort((a, b) => (orderIdx.get(a) ?? 0) - (orderIdx.get(b) ?? 0));
  }

  // 3-color DFS cycle breaking: omit only recursion-stack back-edges so remaining edges form a strict DAG
  const color = new Map<string, 0 | 1 | 2>();
  for (const id of itemIds) color.set(id, 0);
  const dagOut = new Map<string, string[]>();
  const dagPreds = new Map<string, string[]>();
  const dagInDeg = new Map<string, number>();
  for (const id of itemIds) {
    dagOut.set(id, []);
    dagPreds.set(id, []);
    dagInDeg.set(id, 0);
  }

  const visit = (u: string) => {
    color.set(u, 1);
    for (const v of rawOut.get(u) ?? []) {
      const c = color.get(v) ?? 0;
      if (c === 1) {
        // Back-edge closing a directed cycle -> skip in DAG layering
        continue;
      }
      dagOut.get(u)!.push(v);
      dagPreds.get(v)!.push(u);
      dagInDeg.set(v, (dagInDeg.get(v) ?? 0) + 1);
      if (c === 0) {
        visit(v);
      }
    }
    color.set(u, 2);
  };

  for (const id of dfsOrder) {
    if (color.get(id) === 0) visit(id);
  }

  // Kahn longest-path ranking on the guaranteed-acyclic DAG
  const queue: string[] = [];
  for (const id of dfsOrder) {
    if ((dagInDeg.get(id) ?? 0) === 0) {
      rank.set(id, 0);
      queue.push(id);
    }
  }
  const topoOrder: string[] = [];
  let head = 0;
  while (head < queue.length) {
    const u = queue[head++];
    topoOrder.push(u);
    const r = rank.get(u) ?? 0;
    for (const v of dagOut.get(u) ?? []) {
      rank.set(v, Math.max(rank.get(v) ?? 0, r + 1));
      const d = (dagInDeg.get(v) ?? 0) - 1;
      dagInDeg.set(v, d);
      if (d === 0) queue.push(v);
    }
  }
  for (const id of dfsOrder) {
    if (!rank.has(id)) {
      rank.set(id, 0);
      topoOrder.push(id);
    }
  }

  // Enforce strict intra-scope role-tier ordering (○ top -> ◇ mid -> □ bottom) in topological order
  // so intra-role dependencies (compute->compute or faulty sink->sink) keep their relative rank gap.
  if (directNodes.length > 0 && childGroups.length === 0) {
    let maxSrcRank = -1;
    for (const id of topoOrder) {
      const n = directNodeById.get(id);
      if (n?.role !== 'source') continue;
      let r = 0;
      for (const p of dagPreds.get(id) ?? []) {
        if (directNodeById.get(p)?.role === 'source') {
          r = Math.max(r, (rank.get(p) ?? 0) + 1);
        }
      }
      rank.set(id, r);
      maxSrcRank = Math.max(maxSrcRank, r);
    }

    let maxUpperRank = maxSrcRank;
    for (const id of topoOrder) {
      const n = directNodeById.get(id);
      if (n?.role !== 'compute') continue;
      let r = maxSrcRank + 1;
      for (const p of dagPreds.get(id) ?? []) {
        const pr = directNodeById.get(p)?.role;
        if (pr === 'source' || pr === 'compute') {
          r = Math.max(r, (rank.get(p) ?? 0) + 1);
        }
      }
      rank.set(id, r);
      maxUpperRank = Math.max(maxUpperRank, r);
    }

    for (const id of topoOrder) {
      const n = directNodeById.get(id);
      if (n?.role !== 'sink') continue;
      let r = maxUpperRank + 1;
      for (const p of dagPreds.get(id) ?? []) {
        r = Math.max(r, (rank.get(p) ?? 0) + 1);
      }
      rank.set(id, r);
    }
  }

  return rank;
}

/**
 * Hierarchical + Asymmetric Visual-Footprint Layout:
 * 1. Computes asymmetric node footprints (symbol + wrapped label + bars OR tables).
 * 2. Lays out nested domains recursively bottom-up:
 *    - Independent sibling domains / nodes sharing the same topological rank pack horizontally side-by-side.
 *    - Dependent tiers stack top-to-bottom (`○ Source -> ◇ Compute -> □ Sink` & `Upstream -> Downstream`).
 * 3. Auto-senses collision-free left/right `barSide` placement against routed edges and re-packs cleanly.
 */
export async function computeElkLayout(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  groups: CanvasGroup[] = [],
  segments: InfoSegment[] = [],
  displayMode: ExportPresentationMode = 'bars',
  options?: FootprintComputeOptions
): Promise<Record<string, NodeLayoutOverride>> {
  if (nodes.length === 0) return {};

  if (nodes.length > 1500) {
    return computeFastTopologicalLayout(nodes, edges);
  }

  const groupMap = new Map(groups.map((g) => [g.id, g]));
  const nodeIndexById = new Map(nodes.map((n, i) => [n.id, i]));
  const groupIndexById = new Map(groups.map((g, i) => [g.id, i]));

  const groupDepth = (gid: string): number => {
    let d = 0;
    let curr = groupMap.get(gid);
    const seen = new Set<string>([gid]);
    while (curr?.parentGroupId && groupMap.has(curr.parentGroupId) && !seen.has(curr.parentGroupId)) {
      seen.add(curr.parentGroupId);
      d++;
      curr = groupMap.get(curr.parentGroupId);
    }
    return d;
  };

  const primaryGroupOfNode = new Map<string, string>();
  for (const g of groups) {
    for (const nid of g.nodeIds) {
      const existing = primaryGroupOfNode.get(nid);
      if (!existing || groupDepth(g.id) >= groupDepth(existing)) {
        primaryGroupOfNode.set(nid, g.id);
      }
    }
  }

  const childGroupsByParent = new Map<string, CanvasGroup[]>();
  const topLevelGroups: CanvasGroup[] = [];
  for (const g of groups) {
    if (g.parentGroupId && groupMap.has(g.parentGroupId) && g.parentGroupId !== g.id) {
      const arr = childGroupsByParent.get(g.parentGroupId) ?? [];
      arr.push(g);
      childGroupsByParent.set(g.parentGroupId, arr);
    } else {
      topLevelGroups.push(g);
    }
  }

  interface ScopeResult {
    width: number;
    height: number;
    localPositions: Map<string, {x: number; y: number}>;
  }

  const runHierarchicalPass = async (
    workingNodes: CanvasNode[],
    footprints: Map<string, NodeVisualFootprint>
  ): Promise<Record<string, {x: number; y: number}>> => {
    const nodeMap = new Map(workingNodes.map((n) => [n.id, n]));
    const directNodesByGroup = new Map<string, CanvasNode[]>();
    for (const g of groups) directNodesByGroup.set(g.id, []);
    const rootDirectNodes: CanvasNode[] = [];

    for (const n of workingNodes) {
      const owner = primaryGroupOfNode.get(n.id);
      if (owner && directNodesByGroup.has(owner)) {
        directNodesByGroup.get(owner)!.push(n);
      } else {
        rootDirectNodes.push(n);
      }
    }

    // Compute shortest BFS distance from global sources / zero-indegree roots so cycle breaking
    // always places upstream hubs (fed by external sources) above downstream cycle targets.
    const globalMinDist = new Map<string, number>();
    {
      const gOut = new Map<string, string[]>();
      const gIn = new Map<string, number>();
      for (const n of workingNodes) {
        gOut.set(n.id, []);
        gIn.set(n.id, 0);
      }
      for (const e of edges) {
        if (e.sourceId === e.targetId || isEdgeFeedback(e, nodeMap)) continue;
        if (!nodeMap.has(e.sourceId) || !nodeMap.has(e.targetId)) continue;
        gOut.get(e.sourceId)!.push(e.targetId);
        gIn.set(e.targetId, (gIn.get(e.targetId) ?? 0) + 1);
      }
      const bfsQ: string[] = [];
      for (const n of workingNodes) {
        if (n.role === 'source' || (gIn.get(n.id) ?? 0) === 0) {
          globalMinDist.set(n.id, n.role === 'source' ? 0 : 1);
          bfsQ.push(n.id);
        }
      }
      let qh = 0;
      while (qh < bfsQ.length) {
        const u = bfsQ[qh++];
        const du = globalMinDist.get(u) ?? 0;
        for (const v of gOut.get(u) ?? []) {
          if (!globalMinDist.has(v)) {
            globalMinDist.set(v, du + 1);
            bfsQ.push(v);
          }
        }
      }
    }

    // Global flat Sugiyama crossing-minimization reference pass (across all domains)
    // so sibling domains and downstream sinks preserve globally aligned left-to-right ordering
    // and cycle-broken global Y depth hints.
    const globalRefX = new Map<string, number>();
    const globalRefY = new Map<string, number>();
    const globalFwdNeighbors = new Map<string, string[]>();
    try {
      const flatChildren = workingNodes.map((n) => {
        const fp = footprints.get(n.id);
        return {
          id: n.id,
          width: Math.max(160, fp ? fp.totalWidth : n.width + 120),
          height: Math.max(96, fp ? fp.totalHeight : n.height + 20),
        };
      });
      const flatSeen = new Set<string>();
      const flatEdges: Array<{id: string; sources: string[]; targets: string[]}> = [];
      for (const e of edges) {
        if (e.sourceId === e.targetId) continue;
        if (!nodeMap.has(e.sourceId) || !nodeMap.has(e.targetId)) continue;
        const fb = isEdgeFeedback(e, nodeMap);
        const src = fb ? e.targetId : e.sourceId;
        const dst = fb ? e.sourceId : e.targetId;
        const key = `${src}->${dst}`;
        if (!flatSeen.has(key)) {
          flatSeen.add(key);
          flatEdges.push({id: `g-${flatEdges.length}`, sources: [src], targets: [dst]});
        }
        if (!fb) {
          const sNbrs = globalFwdNeighbors.get(e.sourceId) ?? [];
          sNbrs.push(e.targetId);
          globalFwdNeighbors.set(e.sourceId, sNbrs);
          const tNbrs = globalFwdNeighbors.get(e.targetId) ?? [];
          tNbrs.push(e.sourceId);
          globalFwdNeighbors.set(e.targetId, tNbrs);
        }
      }
      const flatLaid = await elk.layout({
        id: '__global_ref__',
        layoutOptions: {
          'elk.algorithm': 'layered',
          'elk.direction': 'DOWN',
          'elk.layered.feedbackEdges': 'true',
          'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
          'elk.layered.thoroughness': '24',
          'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
          'elk.spacing.nodeNode': '72',
          'elk.layered.spacing.nodeNodeBetweenLayers': '96',
        },
        children: flatChildren,
        edges: flatEdges,
      });
      let sumX = 0;
      let cntX = 0;
      for (const ch of flatLaid.children ?? []) {
        const cx = (ch.x ?? 0) + (ch.width ?? 160) / 2;
        const cy = (ch.y ?? 0) + (ch.height ?? 96) / 2;
        globalRefX.set(ch.id, cx);
        const bfsD = globalMinDist.get(ch.id);
        globalRefY.set(ch.id, bfsD !== undefined ? bfsD * 1000 + cy * 0.01 : cy);
        sumX += cx;
        cntX++;
      }
      if (cntX > 0) {
        const meanX = sumX / cntX;
        for (const [id, x] of globalRefX) {
          globalRefX.set(id, x - meanX);
        }
      }
    } catch {
      for (const [id, d] of globalMinDist) {
        globalRefY.set(id, d * 1000);
      }
    }

    const computeGroupGlobalX = (gid: string): number | undefined => {
      const sub = collectGroupSubtreeIds(gid, groups);
      let sum = 0;
      let cnt = 0;
      for (const nid of sub.nodeIds) {
        const gx = globalRefX.get(nid);
        if (gx !== undefined) {
          sum += gx;
          cnt++;
        }
      }
      return cnt > 0 ? sum / cnt : undefined;
    };

    const computeGroupGlobalY = (gid: string): number | undefined => {
      const sub = collectGroupSubtreeIds(gid, groups);
      let sum = 0;
      let cnt = 0;
      for (const nid of sub.nodeIds) {
        const gy = globalRefY.get(nid);
        if (gy !== undefined) {
          sum += gy;
          cnt++;
        }
      }
      return cnt > 0 ? sum / cnt : undefined;
    };

    const scopeVisited = new Set<string>();

    const segmentsCross2D = (
      ax: number,
      ay: number,
      bx: number,
      by: number,
      cx: number,
      cy: number,
      dx: number,
      dy: number
    ): boolean => {
      if (
        Math.max(ax, bx) <= Math.min(cx, dx) + 1e-3 ||
        Math.max(cx, dx) <= Math.min(ax, bx) + 1e-3 ||
        Math.max(ay, by) <= Math.min(cy, dy) + 1e-3 ||
        Math.max(cy, dy) <= Math.min(ay, by) + 1e-3
      ) {
        return false;
      }
      const ccw = (p1x: number, p1y: number, p2x: number, p2y: number, p3x: number, p3y: number) =>
        (p2x - p1x) * (p3y - p1y) - (p2y - p1y) * (p3x - p1x);
      const d1 = ccw(ax, ay, bx, by, cx, cy);
      const d2 = ccw(ax, ay, bx, by, dx, dy);
      const d3 = ccw(cx, cy, dx, dy, ax, ay);
      const d4 = ccw(cx, cy, dx, dy, bx, by);
      return (
        ((d1 > 1e-4 && d2 < -1e-4) || (d1 < -1e-4 && d2 > 1e-4)) &&
        ((d3 > 1e-4 && d4 < -1e-4) || (d3 < -1e-4 && d4 > 1e-4))
      );
    };

    const countWorldEdgeCrossings = (posById: Map<string, {x: number; y: number}>): {crossings: number; span: number} => {
      const segs: Array<{s: string; t: string; sx: number; sy: number; tx: number; ty: number; w: number}> = [];
      let span = 0;
      for (const e of edges) {
        if (e.sourceId === e.targetId || e.isAbstractDomainFlow) continue;
        const sp = posById.get(e.sourceId);
        const tp = posById.get(e.targetId);
        if (!sp || !tp) continue;
        const fb = isEdgeFeedback(e, nodeMap);
        segs.push({
          s: e.sourceId,
          t: e.targetId,
          sx: sp.x,
          sy: sp.y,
          tx: tp.x,
          ty: tp.y,
          w: fb ? 0.35 : 1.0,
        });
        span += Math.abs(tp.x - sp.x) * (fb ? 0.25 : 1.0);
      }
      let crossings = 0;
      for (let i = 0; i < segs.length; i++) {
        const a = segs[i];
        for (let j = i + 1; j < segs.length; j++) {
          const b = segs[j];
          if (a.s === b.s || a.s === b.t || a.t === b.s || a.t === b.t) continue;
          if (segmentsCross2D(a.sx, a.sy, a.tx, a.ty, b.sx, b.sy, b.tx, b.ty)) {
            crossings += a.w * b.w;
          }
        }
      }
      return {crossings, span};
    };

    const layoutScope = async (
      scopeId: string,
      directNodes: CanvasNode[],
      childGroups: CanvasGroup[],
      padding: number,
      headerHeight: number,
      worldPosHint?: Map<string, {x: number; y: number}>
    ): Promise<ScopeResult> => {
      const childResults = new Map<string, ScopeResult>();
      for (const cg of childGroups) {
        if (scopeVisited.has(cg.id)) continue;
        scopeVisited.add(cg.id);
        const subRes = await layoutScope(
          cg.id,
          directNodesByGroup.get(cg.id) ?? [],
          childGroupsByParent.get(cg.id) ?? [],
          cg.padding ?? 28,
          30,
          worldPosHint
        );
        childResults.set(cg.id, subRes);
      }

      if (directNodes.length === 0 && childGroups.length === 0) {
        const g = groupMap.get(scopeId);
        return {
          width: g?.width ?? 280,
          height: g?.height ?? 180,
          localPositions: new Map(),
        };
      }

      const scopeGlobalYHint = new Map<string, number>();
      const scopeOrderHint = new Map<string, number>();
      for (const n of directNodes) {
        const gy = globalRefY.get(n.id);
        if (gy !== undefined) scopeGlobalYHint.set(n.id, gy);
        scopeOrderHint.set(n.id, nodeIndexById.get(n.id) ?? 0);
      }
      for (const cg of childGroups) {
        const gy = computeGroupGlobalY(cg.id);
        if (gy !== undefined) scopeGlobalYHint.set(cg.id, gy);
        scopeOrderHint.set(cg.id, 10000 + (groupIndexById.get(cg.id) ?? 0));
      }

      const ranks = computeScopeTopoRanks(
        directNodes,
        childGroups,
        edges,
        groups,
        nodeMap,
        scopeGlobalYHint,
        scopeOrderHint
      );

      const memberToLocal = new Map<string, string>();
      for (const n of directNodes) memberToLocal.set(n.id, n.id);
      for (const cg of childGroups) {
        memberToLocal.set(cg.id, cg.id);
        const sub = collectGroupSubtreeIds(cg.id, groups);
        for (const nid of sub.nodeIds) memberToLocal.set(nid, cg.id);
        for (const gid of sub.groupIds) memberToLocal.set(gid, cg.id);
      }

      const elkChildren: Array<{id: string; width: number; height: number}> = [];
      for (const n of directNodes) {
        const fp = footprints.get(n.id);
        elkChildren.push({
          id: n.id,
          width: Math.max(220, fp ? fp.totalWidth : n.width + 150),
          height: Math.max(118, fp ? fp.totalHeight : n.height + 24),
        });
      }
      for (const cg of childGroups) {
        const res = childResults.get(cg.id);
        elkChildren.push({
          id: cg.id,
          width: res ? res.width : cg.width ?? 280,
          height: res ? res.height : cg.height ?? 180,
        });
      }

      const localEdgeSeen = new Set<string>();
      const elkEdges: Array<{id: string; sources: string[]; targets: string[]}> = [];
      const localParentsByChild = new Map<string, string[]>();
      for (const e of edges) {
        if (e.sourceId === e.targetId) continue;
        const s = memberToLocal.get(e.sourceId);
        const t = memberToLocal.get(e.targetId);
        if (!s || !t || s === t) continue;
        const fb = isEdgeFeedback(e, nodeMap);
        const src = fb ? t : s;
        const dst = fb ? s : t;
        const key = `${src}->${dst}`;
        if (localEdgeSeen.has(key)) continue;
        localEdgeSeen.add(key);
        elkEdges.push({id: `elk-${scopeId}-${elkEdges.length}`, sources: [src], targets: [dst]});
        const parents = localParentsByChild.get(dst) ?? [];
        parents.push(src);
        localParentsByChild.set(dst, parents);
      }

      const baseNodeGap = scopeId === '__root__' ? 92 : 70;
      const baseLayerGap =
        (scopeId === '__root__' ? 104 : 84) + Math.min(68, elkEdges.length * 6);

      const laid = await elk.layout({
        id: `scope-${scopeId}`,
        layoutOptions: {
          'elk.algorithm': 'layered',
          'elk.direction': 'DOWN',
          'elk.aspectRatio': '2.0',
          'elk.layered.feedbackEdges': 'true',
          'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
          'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
          'elk.spacing.nodeNode': String(baseNodeGap),
          'elk.layered.spacing.nodeNodeBetweenLayers': String(baseLayerGap),
          'elk.padding': '[top=12,left=12,bottom=12,right=12]',
        },
        children: elkChildren,
        edges: elkEdges,
      });

      const placedBoxes: PlacedBox[] = [];
      for (const ch of laid.children ?? []) {
        const dn = directNodes.find((n) => n.id === ch.id);
        const fp = dn ? footprints.get(dn.id) : undefined;
        if (dn && fp) {
          const cx = (ch.x ?? 0) + fp.leftExtent;
          const cy = (ch.y ?? 0) + fp.topExtent;
          placedBoxes.push({
            id: ch.id,
            kind: 'node',
            role: dn.role,
            topoRank: ranks.get(ch.id) ?? 0,
            origOrder: nodeIndexById.get(ch.id) ?? 0,
            globalX: worldPosHint?.get(ch.id)?.x ?? globalRefX.get(ch.id),
            cx,
            cy,
            leftExtent: fp.leftExtent,
            rightExtent: fp.rightExtent,
            topExtent: fp.topExtent,
            bottomExtent: fp.bottomExtent,
          });
        } else {
          const w = ch.width ?? 280;
          const h = ch.height ?? 180;
          let gHintX = computeGroupGlobalX(ch.id);
          if (worldPosHint) {
            const sub = collectGroupSubtreeIds(ch.id, groups);
            let sum = 0;
            let cnt = 0;
            for (const nid of sub.nodeIds) {
              const wp = worldPosHint.get(nid);
              if (wp) {
                sum += wp.x;
                cnt++;
              }
            }
            if (cnt > 0) gHintX = sum / cnt;
          }
          placedBoxes.push({
            id: ch.id,
            kind: 'group',
            topoRank: ranks.get(ch.id) ?? 0,
            origOrder: 10000 + (groupIndexById.get(ch.id) ?? 0),
            globalX: gHintX,
            cx: (ch.x ?? 0) + w / 2,
            cy: (ch.y ?? 0) + h / 2,
            leftExtent: w / 2,
            rightExtent: w / 2,
            topExtent: h / 2,
            bottomExtent: h / 2,
          });
        }
      }

      // Group items by topological rank: independent sibling items in the same rank pack HORIZONTALLY side-by-side,
      // while dependent downstream ranks stack top-to-bottom.
      const rankBuckets = new Map<number, PlacedBox[]>();
      for (const b of placedBoxes) {
        const arr = rankBuckets.get(b.topoRank) ?? [];
        arr.push(b);
        rankBuckets.set(b.topoRank, arr);
      }

      const sortedRankKeys = [...rankBuckets.keys()].sort((a, b) => a - b);
      const boxById = new Map(placedBoxes.map((b) => [b.id, b]));
      const gapX = scopeId === '__root__' ? 96 : 64;
      const gapY = scopeId === '__root__' ? 96 : 74;

      // Cross-scope neighbor X lookup for each local item (used for connected barycenter & crossing minimization)
      const localMembersByItem = new Map<string, string[]>();
      for (const n of directNodes) localMembersByItem.set(n.id, [n.id]);
      for (const cg of childGroups) {
        const sub = collectGroupSubtreeIds(cg.id, groups);
        localMembersByItem.set(cg.id, [...sub.nodeIds]);
      }

      const scopeGlobalX =
        scopeId === '__root__' ? 0 : computeGroupGlobalX(scopeId) ?? 0;

      // In worldPosHint mode (Pass 2), map scope-local coordinates smoothly to world coordinates
      let scopeWorldAnchorX = 0;
      let scopeWorldAnchorY = 0;
      if (worldPosHint && scopeId !== '__root__') {
        const sub = collectGroupSubtreeIds(scopeId, groups);
        let sx = 0;
        let sy = 0;
        let cnt = 0;
        for (const nid of sub.nodeIds) {
          const wp = worldPosHint.get(nid);
          if (wp) {
            sx += wp.x;
            sy += wp.y;
            cnt++;
          }
        }
        if (cnt > 0) {
          scopeWorldAnchorX = sx / cnt;
          scopeWorldAnchorY = sy / cnt;
        }
      }

      const getExternalRefPos = (nid: string): {x: number; y: number} | undefined => {
        if (worldPosHint) {
          const wp = worldPosHint.get(nid);
          if (wp) {
            return {x: wp.x - scopeWorldAnchorX, y: wp.y - scopeWorldAnchorY};
          }
        }
        const gx = globalRefX.get(nid);
        const gy = globalRefY.get(nid);
        if (gx !== undefined) {
          return {x: gx - scopeGlobalX, y: gy ?? 0};
        }
        return undefined;
      };

      const computeItemBarycenterX = (item: PlacedBox): number | undefined => {
        let sum = 0;
        let cnt = 0;
        const memberIds = localMembersByItem.get(item.id) ?? [];
        for (const mid of memberIds) {
          for (const nbrId of globalFwdNeighbors.get(mid) ?? []) {
            const localNbrId = memberToLocal.get(nbrId);
            if (localNbrId && localNbrId !== item.id) {
              const localBox = boxById.get(localNbrId);
              if (localBox) {
                const subOffsetX = childResults.get(localNbrId)?.localPositions.get(nbrId)?.x ?? 0;
                sum += localBox.cx + subOffsetX;
                cnt++;
                continue;
              }
            }
            if (!localNbrId) {
              const refP = getExternalRefPos(nbrId);
              if (refP) {
                sum += refP.x;
                cnt++;
              }
            }
          }
        }
        if (cnt > 0) return sum / cnt;
        return item.globalX !== undefined
          ? item.globalX - (worldPosHint ? scopeWorldAnchorX : scopeGlobalX)
          : undefined;
      };

      const isItemConnected = (itemId: string): boolean => {
        const memberIds = localMembersByItem.get(itemId) ?? [itemId];
        return memberIds.some((mid) => (globalFwdNeighbors.get(mid)?.length ?? 0) > 0);
      };

      // Optimizes left-to-right order of connected sibling items within a single horizontal sub-row
      // by minimizing exact 2D edge crossings (both among edges incident to the row and against external edges).
      const optimizeSubRowOrder = (subRow: PlacedBox[], rowY: number): PlacedBox[] => {
        const connected = subRow.filter((b) => isItemConnected(b.id));
        const isolated = subRow.filter((b) => !isItemConnected(b.id));
        if (connected.length <= 1) return [...connected, ...isolated];

        const subRowW =
          subRow.reduce((acc, b) => acc + b.leftExtent + b.rightExtent, 0) +
          Math.max(0, subRow.length - 1) * gapX;
        const rowItemIds = new Set(connected.map((b) => b.id));
        const rowMemberSet = new Set<string>();
        for (const b of connected) {
          for (const mid of localMembersByItem.get(b.id) ?? [b.id]) rowMemberSet.add(mid);
        }

        // External edges (if worldPosHint is available) for cross-domain background crossing checks
        const bgWorldSegs: Array<{sx: number; sy: number; tx: number; ty: number; s: string; t: string; w: number}> = [];
        if (worldPosHint && edges.length <= 400) {
          for (const e of edges) {
            if (e.sourceId === e.targetId || e.isAbstractDomainFlow) continue;
            if (rowMemberSet.has(e.sourceId) || rowMemberSet.has(e.targetId)) continue;
            const sp = worldPosHint.get(e.sourceId);
            const tp = worldPosHint.get(e.targetId);
            if (!sp || !tp) continue;
            const fb = isEdgeFeedback(e, nodeMap);
            bgWorldSegs.push({
              s: e.sourceId,
              t: e.targetId,
              sx: sp.x - scopeWorldAnchorX,
              sy: sp.y - scopeWorldAnchorY,
              tx: tp.x - scopeWorldAnchorX,
              ty: tp.y - scopeWorldAnchorY,
              w: fb ? 0.35 : 0.85,
            });
          }
        }

        const evalOrderCost = (perm: PlacedBox[]): number => {
          const fullOrder = [...perm, ...isolated];
          let cursorX = -subRowW / 2;
          const candPos = new Map<string, {x: number; y: number}>();
          for (const b of fullOrder) {
            const cx = Math.round(cursorX + b.leftExtent);
            cursorX += b.leftExtent + b.rightExtent + gapX;
            if (rowItemIds.has(b.id)) {
              if (b.kind === 'node') {
                candPos.set(b.id, {x: cx, y: rowY});
              } else {
                const subRes = childResults.get(b.id);
                for (const mid of localMembersByItem.get(b.id) ?? []) {
                  const lpos = subRes?.localPositions.get(mid) ?? {x: 0, y: 0};
                  candPos.set(mid, {x: cx + lpos.x, y: rowY + lpos.y});
                }
              }
            }
          }

          const resolveEnd = (nid: string): {x: number; y: number} | undefined => {
            const inRow = candPos.get(nid);
            if (inRow) return inRow;
            const localNbrId = memberToLocal.get(nid);
            if (localNbrId) {
              const localBox = boxById.get(localNbrId);
              if (localBox) {
                const lpos = childResults.get(localNbrId)?.localPositions.get(nid) ?? {x: 0, y: 0};
                return {x: localBox.cx + lpos.x, y: localBox.cy + lpos.y};
              }
            }
            return getExternalRefPos(nid);
          };

          const rowSegs: Array<{s: string; t: string; sx: number; sy: number; tx: number; ty: number; w: number}> = [];
          let span = 0;
          for (const e of edges) {
            if (e.sourceId === e.targetId || e.isAbstractDomainFlow) continue;
            const sIn = rowMemberSet.has(e.sourceId);
            const tIn = rowMemberSet.has(e.targetId);
            if (!sIn && !tIn) continue;
            const sp = resolveEnd(e.sourceId);
            const tp = resolveEnd(e.targetId);
            if (!sp || !tp) continue;
            const fb = isEdgeFeedback(e, nodeMap);
            const w = fb ? 0.35 : 1.0;
            rowSegs.push({s: e.sourceId, t: e.targetId, sx: sp.x, sy: sp.y, tx: tp.x, ty: tp.y, w});
            span += Math.abs(tp.x - sp.x) * (fb ? 0.25 : 1.0);
          }

          let cross = 0;
          for (let i = 0; i < rowSegs.length; i++) {
            const a = rowSegs[i];
            for (let j = i + 1; j < rowSegs.length; j++) {
              const b = rowSegs[j];
              if (a.s === b.s || a.s === b.t || a.t === b.s || a.t === b.t) continue;
              if (segmentsCross2D(a.sx, a.sy, a.tx, a.ty, b.sx, b.sy, b.tx, b.ty)) {
                cross += a.w * b.w;
              }
            }
            for (const bg of bgWorldSegs) {
              if (a.s === bg.s || a.s === bg.t || a.t === bg.s || a.t === bg.t) continue;
              if (segmentsCross2D(a.sx, a.sy, a.tx, a.ty, bg.sx, bg.sy, bg.tx, bg.ty)) {
                cross += a.w * bg.w * 0.7;
              }
            }
          }

          let inversions = 0;
          for (let i = 0; i < perm.length; i++) {
            for (let j = i + 1; j < perm.length; j++) {
              if (perm[i].origOrder > perm[j].origOrder) inversions++;
            }
          }
          return cross * 1000 + span * 0.01 + inversions * 0.05;
        };

        let bestOrder = [...connected];
        let bestCost = evalOrderCost(bestOrder);

        if (connected.length <= 5) {
          const used = new Array<boolean>(connected.length).fill(false);
          const cur: PlacedBox[] = [];
          const searchPerm = () => {
            if (cur.length === connected.length) {
              const cost = evalOrderCost(cur);
              if (cost < bestCost - 1e-6) {
                bestCost = cost;
                bestOrder = [...cur];
              }
              return;
            }
            for (let i = 0; i < connected.length; i++) {
              if (used[i]) continue;
              used[i] = true;
              cur.push(connected[i]);
              searchPerm();
              cur.pop();
              used[i] = false;
            }
          };
          searchPerm();
        } else {
          let improved = true;
          for (let pass = 0; pass < 6 && improved; pass++) {
            improved = false;
            for (let i = 0; i < bestOrder.length - 1; i++) {
              const swapped = [...bestOrder];
              [swapped[i], swapped[i + 1]] = [swapped[i + 1], swapped[i]];
              const cost = evalOrderCost(swapped);
              if (cost < bestCost - 1e-6) {
                bestCost = cost;
                bestOrder = swapped;
                improved = true;
              }
            }
          }
        }

        return [...bestOrder, ...isolated];
      };

      const packRanks = (useBarycenter: boolean, refineCrossings = false) => {
        let cursorY = 0;
        for (const rk of sortedRankKeys) {
          const rowItems = rankBuckets.get(rk)!;
          rowItems.sort((a, b) => {
            // Keep isolated/orphan items on the right so they never sit inside the left feedback corridor
            const connA = isItemConnected(a.id);
            const connB = isItemConnected(b.id);
            if (connA !== connB) return connA ? -1 : 1;

            if (useBarycenter) {
              const ba = computeItemBarycenterX(a);
              const bb = computeItemBarycenterX(b);
              if (ba !== undefined && bb !== undefined && Math.abs(ba - bb) > 16) {
                return ba - bb;
              }
            }
            if (
              a.globalX !== undefined &&
              b.globalX !== undefined &&
              Math.abs(a.globalX - b.globalX) > 12
            ) {
              return a.globalX - b.globalX;
            }
            if (Math.abs(a.cx - b.cx) > 12) return a.cx - b.cx;
            return a.origOrder - b.origOrder;
          });

          const rawTotalW =
            rowItems.reduce((acc, b) => acc + b.leftExtent + b.rightExtent, 0) +
            Math.max(0, rowItems.length - 1) * gapX;
          const maxCols =
            rowItems.length > 4 && rawTotalW > 2200
              ? Math.max(3, Math.ceil(Math.sqrt(rowItems.length * 1.6)))
              : rowItems.length;

          for (let start = 0; start < rowItems.length; start += maxCols) {
            let subRow = rowItems.slice(start, start + maxCols);

            let rowMaxTop = 0;
            let rowMaxBot = 0;
            for (const b of subRow) {
              rowMaxTop = Math.max(rowMaxTop, b.topExtent);
              rowMaxBot = Math.max(rowMaxBot, b.bottomExtent);
            }
            const rowY = Math.round(cursorY + rowMaxTop);

            if (refineCrossings && subRow.length > 1) {
              subRow = optimizeSubRowOrder(subRow, rowY);
            }

            const subRowW =
              subRow.reduce((acc, b) => acc + b.leftExtent + b.rightExtent, 0) +
              Math.max(0, subRow.length - 1) * gapX;

            // For single-item rows, align the node symbol center directly beneath its upstream parents / connected neighbors
            // instead of centering by its asymmetric attachment bounding box (which shifts wide-bar nodes far sideways).
            if (subRow.length === 1) {
              const sole = subRow[0];
              let targetSymbolX: number | undefined;
              const pIds = localParentsByChild.get(sole.id) ?? [];
              const parentBoxes = pIds
                .map((pid) => boxById.get(pid))
                .filter((pb): pb is PlacedBox => Boolean(pb && pb.topoRank < rk));
              if (parentBoxes.length > 0 && !useBarycenter) {
                targetSymbolX =
                  parentBoxes.reduce((acc, pb) => acc + pb.cx, 0) / parentBoxes.length;
              } else if (useBarycenter) {
                targetSymbolX = computeItemBarycenterX(sole);
              }

              if (targetSymbolX !== undefined) {
                sole.cx = Math.round(targetSymbolX);
                sole.cy = rowY;
                cursorY += rowMaxTop + rowMaxBot + gapY;
                continue;
              }
            }

            let cursorX = -subRowW / 2;
            for (const b of subRow) {
              b.cx = Math.round(cursorX + b.leftExtent);
              b.cy = rowY;
              cursorX += b.leftExtent + b.rightExtent + gapX;
            }

            cursorY += rowMaxTop + rowMaxBot + gapY;
          }
        }
      };

      // Pass 1: Global crossing-minimized ELK X order; Pass 2 & 3: Connected barycenter + crossing sweep
      packRanks(false, false);
      packRanks(true, Boolean(worldPosHint));
      packRanks(true, true);

      // Safety AABB non-overlap pass
      separateSiblingBoxes(
        placedBoxes,
        scopeId === '__root__' ? 80 : 58,
        scopeId === '__root__' ? 70 : 54,
        true
      );

      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const b of placedBoxes) {
        minX = Math.min(minX, b.cx - b.leftExtent);
        maxX = Math.max(maxX, b.cx + b.rightExtent);
        minY = Math.min(minY, b.cy - b.topExtent);
        maxY = Math.max(maxY, b.cy + b.bottomExtent);
      }

      const boxCenterX = (minX + maxX) / 2;
      const boxCenterY = (minY - headerHeight + (maxY + 8)) / 2;
      const localPositions = new Map<string, {x: number; y: number}>();

      for (const b of placedBoxes) {
        const rx = Math.round(b.cx - boxCenterX);
        const ry = Math.round(b.cy - boxCenterY);
        if (b.kind === 'node') {
          localPositions.set(b.id, {x: rx, y: ry});
        } else {
          const childRes = childResults.get(b.id);
          if (childRes) {
            for (const [nid, lpos] of childRes.localPositions) {
              localPositions.set(nid, {
                x: Math.round(rx + lpos.x),
                y: Math.round(ry + lpos.y),
              });
            }
          }
        }
      }

      const innerW = Math.max(116, maxX - minX);
      const innerH = Math.max(40, maxY - minY);
      return {
        width: Math.max(180, Math.round(innerW + padding * 2 + 32)),
        height: Math.max(110, Math.round(innerH + padding * 2 + headerHeight + 8)),
        localPositions,
      };
    };

    const rootResult = await layoutScope('__root__', rootDirectNodes, topLevelGroups, 40, 20);
    let bestPositions = rootResult.localPositions;

    // World-anchored Pass 2: refine intra-domain sibling permutations using real Pass 1 world coordinates
    if (workingNodes.length <= 400 && edges.length <= 800) {
      scopeVisited.clear();
      const refinedResult = await layoutScope(
        '__root__',
        rootDirectNodes,
        topLevelGroups,
        40,
        20,
        rootResult.localPositions
      );
      const baseMetrics = countWorldEdgeCrossings(rootResult.localPositions);
      const refinedMetrics = countWorldEdgeCrossings(refinedResult.localPositions);
      if (
        refinedMetrics.crossings < baseMetrics.crossings - 0.05 ||
        (Math.abs(refinedMetrics.crossings - baseMetrics.crossings) <= 0.05 &&
          refinedMetrics.span < baseMetrics.span - 8)
      ) {
        bestPositions = refinedResult.localPositions;
      }
    }

    const outPositions: Record<string, {x: number; y: number}> = {};
    for (const [nid, pos] of bestPositions) {
      if (nodeMap.has(nid)) {
        outPositions[nid] = pos;
      }
    }
    return outPositions;
  };

  const baseNodeMap = new Map(nodes.map((n) => [n.id, n]));
  const concreteEdges = edges.filter(
    (e) => !e.isAbstractDomainFlow && baseNodeMap.has(e.sourceId) && baseNodeMap.has(e.targetId)
  );
  const evaluations = evaluateGraphAlgebra(nodes, concreteEdges, segments);
  const initialFootprints = computeAllNodeFootprints(
    nodes,
    concreteEdges,
    evaluations,
    displayMode,
    options
  );

  // Pass 1: Layout using existing node attachment orientations
  let workingNodes = nodes.map((n) => ({...n}));
  let positions = await runHierarchicalPass(workingNodes, initialFootprints);

  // Pass 2: Auto-sense collision-free left/right barSide on the laid-out topology,
  // then re-pack if any attachment flipped sides so domain bounds stay tight and zero-overlap.
  const placedForSensing = workingNodes.map((n) =>
    positions[n.id] ? {...n, x: positions[n.id].x, y: positions[n.id].y} : n
  );
  const sensedSides = autoChooseNodeBarSides(
    placedForSensing,
    concreteEdges,
    evaluations,
    displayMode,
    {
      forceAutoRouting: true,
      isFeedbackFn: (e) => isEdgeFeedback(e, baseNodeMap),
    }
  );

  let anySideChanged = false;
  workingNodes = workingNodes.map((n) => {
    const nextSide = sensedSides.get(n.id);
    if (!nextSide) return n;
    const nextLabelSide =
      n.labelSide === 'top' || n.labelSide === 'bottom' ? n.labelSide : nextSide;
    if (nextSide !== n.barSide || nextLabelSide !== n.labelSide) {
      anySideChanged = true;
    }
    return {...n, barSide: nextSide, labelSide: nextLabelSide};
  });

  if (anySideChanged) {
    const updatedFootprints = computeAllNodeFootprints(
      workingNodes,
      concreteEdges,
      evaluations,
      displayMode,
      options
    );
    positions = await runHierarchicalPass(workingNodes, updatedFootprints);

    // Stabilization check: Pass 2 re-packing can shift nodes into cleaner positions where an earlier
    // side flip (e.g. ent-partner moved far right) should settle back onto its optimal barSide
    // without re-scrambling the crossing-minimized Pass 2 topology.
    const placedAfterPass2 = workingNodes.map((n) =>
      positions[n.id] ? {...n, x: positions[n.id].x, y: positions[n.id].y} : n
    );
    const stabilizedSides = autoChooseNodeBarSides(
      placedAfterPass2,
      concreteEdges,
      evaluations,
      displayMode,
      {
        forceAutoRouting: true,
        flipMarginThreshold: 0.35,
        isFeedbackFn: (e) => isEdgeFeedback(e, baseNodeMap),
      }
    );
    const curFootprints = new Map(updatedFootprints);
    const upstreamComputeBySink = new Map<string, CanvasNode>();
    for (const e of concreteEdges) {
      if (isEdgeFeedback(e, baseNodeMap)) continue;
      const s = baseNodeMap.get(e.sourceId);
      const t = baseNodeMap.get(e.targetId);
      if (s?.role === 'compute' && t?.role === 'sink' && !upstreamComputeBySink.has(t.id)) {
        upstreamComputeBySink.set(t.id, s);
      }
    }
    for (let i = 0; i < workingNodes.length; i++) {
      const wn = workingNodes[i];
      if (wn.role !== 'source') continue;
      const nextSide = stabilizedSides.get(wn.id);
      if (!nextSide || nextSide === wn.barSide) continue;
      const pos = positions[wn.id];
      if (!pos) continue;
      const nextLabelSide =
        wn.labelSide === 'top' || wn.labelSide === 'bottom' ? wn.labelSide : nextSide;
      const candNode: CanvasNode = {...wn, x: pos.x, y: pos.y, barSide: nextSide, labelSide: nextLabelSide};
      const upComp = candNode.role === 'sink' ? upstreamComputeBySink.get(candNode.id) : undefined;
      const candFp = computeNodeVisualFootprint(
        candNode,
        evaluations[candNode.id],
        displayMode,
        upComp ? evaluations[upComp.id] : undefined,
        options,
        upComp
      );
      let collides = false;
      for (const other of workingNodes) {
        if (other.id === wn.id) continue;
        const opos = positions[other.id];
        const ofp = curFootprints.get(other.id);
        if (!opos || !ofp) continue;
        const ox = pos.x - candFp.leftExtent - 24 < opos.x + ofp.rightExtent &&
          pos.x + candFp.rightExtent + 24 > opos.x - ofp.leftExtent;
        const oy = pos.y - candFp.topExtent - 18 < opos.y + ofp.bottomExtent &&
          pos.y + candFp.bottomExtent + 18 > opos.y - ofp.topExtent;
        if (ox && oy) {
          collides = true;
          break;
        }
      }
      if (!collides) {
        workingNodes[i] = {...wn, barSide: nextSide, labelSide: nextLabelSide};
        curFootprints.set(wn.id, candFp);
      }
    }
  }

  const finalOverrides: Record<string, NodeLayoutOverride> = {};
  for (const wn of workingNodes) {
    const p = positions[wn.id];
    if (p) {
      finalOverrides[wn.id] = {
        x: p.x,
        y: p.y,
        barSide: wn.barSide,
        labelSide: wn.labelSide,
      };
    }
  }
  return finalOverrides;
}

interface PreserveOrderBox {
  id: string;
  kind: 'node' | 'group';
  origOrder: number;
  origCx: number;
  origCy: number;
  cx: number;
  cy: number;
  leftExtent: number;
  rightExtent: number;
  topExtent: number;
  bottomExtent: number;
}

/**
 * Resolves envelope overlaps purely locally without reordering sibling nodes/domains:
 * - Preserves horizontal row alignment (`|dyOrig| <= 44`) by separating strictly along X.
 * - Preserves vertical column alignment (`|dxOrig| <= 44`) by separating strictly along Y.
 * - Never flips the user's relative left-to-right or top-to-bottom ordering.
 */
function separateBoxesPreservingOrder(
  boxes: PreserveOrderBox[],
  minGapX = 48,
  minGapY = 42
): void {
  if (boxes.length <= 1) return;

  for (let iter = 0; iter < 64; iter++) {
    let anyMoved = false;
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];

        const aMinX = a.cx - a.leftExtent;
        const aMaxX = a.cx + a.rightExtent;
        const bMinX = b.cx - b.leftExtent;
        const bMaxX = b.cx + b.rightExtent;
        const aMinY = a.cy - a.topExtent;
        const aMaxY = a.cy + a.bottomExtent;
        const bMinY = b.cy - b.topExtent;
        const bMaxY = b.cy + b.bottomExtent;

        const overlapX = Math.min(aMaxX, bMaxX) - Math.max(aMinX, bMinX) + minGapX;
        const overlapY = Math.min(aMaxY, bMaxY) - Math.max(aMinY, bMinY) + minGapY;

        if (overlapX > 0 && overlapY > 0) {
          anyMoved = true;
          const dxOrig = b.origCx - a.origCx;
          const dyOrig = b.origCy - a.origCy;
          const sameRowBand = Math.abs(dyOrig) <= 68;
          const sameColBand = Math.abs(dxOrig) <= 56;

          const xDir =
            Math.abs(dxOrig) > 1
              ? Math.sign(dxOrig)
              : a.origOrder <= b.origOrder
                ? 1
                : -1;
          const yDir =
            Math.abs(dyOrig) > 1
              ? Math.sign(dyOrig)
              : a.origOrder <= b.origOrder
                ? 1
                : -1;

          // Keep distinct vertical tiers aligned along X by expanding Y spacing rather than shoving columns sideways
          const useHorizontal =
            (sameRowBand && !sameColBand) ||
            (!sameColBand &&
              Math.abs(dyOrig) <= 116 &&
              overlapX <= overlapY * 0.6 &&
              Math.abs(dxOrig) > 140);

          if (useHorizontal) {
            const shift = Math.ceil(overlapX / 2) + 1;
            a.cx -= xDir * shift;
            b.cx += xDir * shift;
          } else {
            const shift = Math.ceil(overlapY / 2) + 1;
            a.cy -= yDir * shift;
            b.cy += yDir * shift;
          }
        }
      }
    }
    if (!anyMoved) break;
  }
}

/**
 * Order-preserving local overlap-expansion layout for print / image export:
 * 1. Keeps the user's canvas node ordering, relative positions, and group hierarchy intact.
 * 2. Expands nested domain bounds bottom-up and pushes apart ONLY actually overlapping envelopes.
 * 3. Selectively flips `barSide` (and horizontal `labelSide`) ONLY where expanded table/bar
 *    envelopes clearly collide with routed edges, then re-packs locally if any side changed.
 */
export async function computeOrderPreservingExportLayout(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  groups: CanvasGroup[] = [],
  segments: InfoSegment[] = [],
  displayMode: ExportPresentationMode = 'bars',
  options?: FootprintComputeOptions
): Promise<Record<string, NodeLayoutOverride>> {
  if (nodes.length === 0) return {};

  const effectiveOpts: FootprintComputeOptions = {
    unclipped: options?.unclipped ?? true,
  };

  const baseNodeMap = new Map(nodes.map((n) => [n.id, n]));
  const concreteEdges = edges.filter(
    (e) => !e.isAbstractDomainFlow && baseNodeMap.has(e.sourceId) && baseNodeMap.has(e.targetId)
  );
  const evaluations = evaluateGraphAlgebra(nodes, concreteEdges, segments);

  let workingNodes: CanvasNode[] = nodes.map((n) => ({...n}));
  let footprints = computeAllNodeFootprints(
    workingNodes,
    concreteEdges,
    evaluations,
    displayMode,
    effectiveOpts
  );

  const groupMap = new Map(groups.map((g) => [g.id, g]));
  const nodeIndexById = new Map(workingNodes.map((n, i) => [n.id, i]));
  const groupIndexById = new Map(groups.map((g, i) => [g.id, i]));

  const groupDepth = (gid: string): number => {
    let d = 0;
    let curr = groupMap.get(gid);
    const seen = new Set<string>([gid]);
    while (curr?.parentGroupId && groupMap.has(curr.parentGroupId) && !seen.has(curr.parentGroupId)) {
      seen.add(curr.parentGroupId);
      d++;
      curr = groupMap.get(curr.parentGroupId);
    }
    return d;
  };

  const primaryGroupOfNode = new Map<string, string>();
  for (const g of groups) {
    for (const nid of g.nodeIds) {
      const existing = primaryGroupOfNode.get(nid);
      if (!existing || groupDepth(g.id) >= groupDepth(existing)) {
        primaryGroupOfNode.set(nid, g.id);
      }
    }
  }

  const childGroupsByParent = new Map<string, CanvasGroup[]>();
  const topLevelGroups: CanvasGroup[] = [];
  for (const g of groups) {
    if (g.parentGroupId && groupMap.has(g.parentGroupId) && g.parentGroupId !== g.id) {
      const arr = childGroupsByParent.get(g.parentGroupId) ?? [];
      arr.push(g);
      childGroupsByParent.set(g.parentGroupId, arr);
    } else {
      topLevelGroups.push(g);
    }
  }

  interface PreservedScopeResult {
    anchorX: number;
    anchorY: number;
    leftExtent: number;
    rightExtent: number;
    topExtent: number;
    bottomExtent: number;
    positions: Map<string, {x: number; y: number}>;
  }

  const runExpandPass = (
    activeNodes: CanvasNode[],
    activeFootprints: Map<string, NodeVisualFootprint>
  ): PreservedScopeResult => {
    const activeDirectByGroup = new Map<string, CanvasNode[]>();
    for (const g of groups) activeDirectByGroup.set(g.id, []);
    const activeRootDirect: CanvasNode[] = [];
    for (const n of activeNodes) {
      const owner = primaryGroupOfNode.get(n.id);
      if (owner && activeDirectByGroup.has(owner)) {
        activeDirectByGroup.get(owner)!.push(n);
      } else {
        activeRootDirect.push(n);
      }
    }

    const scopeVisited = new Set<string>();

    const expandScope = (
      scopeId: string,
      directNodes: CanvasNode[],
      childGroups: CanvasGroup[],
      pad: number,
      headerHeight: number
    ): PreservedScopeResult => {
      const grp = scopeId !== '__root__' ? groupMap.get(scopeId) : undefined;

      if (grp?.collapsed) {
        const sub = collectGroupSubtreeIds(grp.id, groups);
        const members = [...sub.nodeIds]
          .map((id) => activeNodes.find((n) => n.id === id))
          .filter((n): n is CanvasNode => Boolean(n));
        const cx =
          grp.x ??
          (members.length > 0
            ? members.reduce((acc, m) => acc + m.x, 0) / members.length
            : 0);
        const cy =
          grp.y ??
          (members.length > 0
            ? members.reduce((acc, m) => acc + m.y, 0) / members.length
            : 0);
        const positions = new Map<string, {x: number; y: number}>();
        for (const m of members) positions.set(m.id, {x: m.x, y: m.y});
        return {
          anchorX: cx,
          anchorY: cy,
          leftExtent: 118,
          rightExtent: 118,
          topExtent: 38,
          bottomExtent: 38,
          positions,
        };
      }

      const childResults = new Map<string, PreservedScopeResult>();
      for (const cg of childGroups) {
        if (scopeVisited.has(cg.id)) continue;
        scopeVisited.add(cg.id);
        childResults.set(
          cg.id,
          expandScope(
            cg.id,
            activeDirectByGroup.get(cg.id) ?? [],
            childGroupsByParent.get(cg.id) ?? [],
            cg.padding ?? 28,
            30
          )
        );
      }

      if (directNodes.length === 0 && childGroups.length === 0) {
        const w = grp?.width ?? 280;
        const h = grp?.height ?? 180;
        const cx = grp?.x ?? 0;
        const cy = grp?.y ?? 0;
        return {
          anchorX: cx,
          anchorY: cy,
          leftExtent: w / 2,
          rightExtent: w / 2,
          topExtent: h / 2,
          bottomExtent: h / 2,
          positions: new Map(),
        };
      }

      const boxes: PreserveOrderBox[] = [];
      for (const n of directNodes) {
        const fp = activeFootprints.get(n.id);
        boxes.push({
          id: n.id,
          kind: 'node',
          origOrder: nodeIndexById.get(n.id) ?? 0,
          origCx: n.x,
          origCy: n.y,
          cx: n.x,
          cy: n.y,
          leftExtent: fp ? fp.leftExtent : n.width / 2 + 16,
          rightExtent: fp ? fp.rightExtent : n.width / 2 + 16,
          topExtent: fp ? fp.topExtent : n.height / 2 + 16,
          bottomExtent: fp ? fp.bottomExtent : n.height / 2 + 16,
        });
      }

      for (const cg of childGroups) {
        const res = childResults.get(cg.id);
        if (!res) continue;
        boxes.push({
          id: cg.id,
          kind: 'group',
          origOrder: 10000 + (groupIndexById.get(cg.id) ?? 0),
          origCx: res.anchorX,
          origCy: res.anchorY,
          cx: res.anchorX,
          cy: res.anchorY,
          leftExtent: res.leftExtent,
          rightExtent: res.rightExtent,
          topExtent: res.topExtent,
          bottomExtent: res.bottomExtent,
        });
      }

      const origMeanX = boxes.reduce((acc, b) => acc + b.origCx, 0) / boxes.length;
      const origMeanY = boxes.reduce((acc, b) => acc + b.origCy, 0) / boxes.length;

      separateBoxesPreservingOrder(
        boxes,
        scopeId === '__root__' ? 52 : 38,
        scopeId === '__root__' ? 46 : 36
      );

      const nextMeanX = boxes.reduce((acc, b) => acc + b.cx, 0) / boxes.length;
      const nextMeanY = boxes.reduce((acc, b) => acc + b.cy, 0) / boxes.length;
      const recenterX = origMeanX - nextMeanX;
      const recenterY = origMeanY - nextMeanY;

      const positions = new Map<string, {x: number; y: number}>();
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;

      for (const b of boxes) {
        const fx = Math.round(b.cx + recenterX);
        const fy = Math.round(b.cy + recenterY);
        minX = Math.min(minX, fx - b.leftExtent);
        maxX = Math.max(maxX, fx + b.rightExtent);
        minY = Math.min(minY, fy - b.topExtent);
        maxY = Math.max(maxY, fy + b.bottomExtent);

        if (b.kind === 'node') {
          positions.set(b.id, {x: fx, y: fy});
        } else {
          const res = childResults.get(b.id);
          if (res) {
            const dx = fx - res.anchorX;
            const dy = fy - res.anchorY;
            for (const [nid, pos] of res.positions) {
              positions.set(nid, {x: Math.round(pos.x + dx), y: Math.round(pos.y + dy)});
            }
          }
        }
      }

      const boxMinX = minX - pad - 16;
      const boxMaxX = maxX + pad + 16;
      const boxMinY = minY - pad - headerHeight;
      const boxMaxY = maxY + pad + 8;
      const anchorX = Math.round((boxMinX + boxMaxX) / 2);
      const anchorY = Math.round((boxMinY + boxMaxY) / 2);

      return {
        anchorX,
        anchorY,
        leftExtent: Math.max(90, anchorX - boxMinX),
        rightExtent: Math.max(90, boxMaxX - anchorX),
        topExtent: Math.max(55, anchorY - boxMinY),
        bottomExtent: Math.max(55, boxMaxY - anchorY),
        positions,
      };
    };

    return expandScope('__root__', activeRootDirect, topLevelGroups, 28, 20);
  };

  // Pass 1: Expand overlapping unclipped footprints while preserving user barSide
  let rootRes = runExpandPass(workingNodes, footprints);

  // Sense barSide flips on the tier-separated Pass 1 positions so stacked tiers never cause bogus flips
  const pass1Nodes = workingNodes.map((wn) => {
    const p = rootRes.positions.get(wn.id);
    return p ? {...wn, x: p.x, y: p.y} : wn;
  });
  const sensedSides = autoChooseNodeBarSides(
    pass1Nodes,
    concreteEdges,
    evaluations,
    displayMode,
    {
      forceAutoRouting: false,
      isFeedbackFn: (e) => isEdgeFeedback(e, baseNodeMap),
      footprintOptions: effectiveOpts,
      flipMarginThreshold: 2.0,
    }
  );

  let anySideFlipped = false;
  workingNodes = workingNodes.map((n) => {
    const nextSide = sensedSides.get(n.id) ?? n.barSide;
    const nextLabelSide =
      n.labelSide === 'top' || n.labelSide === 'bottom' ? n.labelSide : nextSide;
    if (nextSide !== n.barSide || nextLabelSide !== n.labelSide) {
      anySideFlipped = true;
    }
    return {
      ...n,
      barSide: nextSide,
      labelSide: nextLabelSide,
    };
  });

  if (anySideFlipped) {
    footprints = computeAllNodeFootprints(
      workingNodes,
      concreteEdges,
      evaluations,
      displayMode,
      effectiveOpts
    );
    rootRes = runExpandPass(workingNodes, footprints);
  }

  const overrides: Record<string, NodeLayoutOverride> = {};
  for (const wn of workingNodes) {
    const p = rootRes.positions.get(wn.id);
    overrides[wn.id] = {
      x: p ? p.x : wn.x,
      y: p ? p.y : wn.y,
      barSide: wn.barSide,
      labelSide: wn.labelSide,
    };
  }
  return overrides;
}

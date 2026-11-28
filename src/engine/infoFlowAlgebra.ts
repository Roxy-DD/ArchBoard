import type {
  CanvasEdge,
  CanvasGroup,
  CanvasNode,
  CompositeProvenanceTrace,
  DiagnosticFixKind,
  DisplayMode,
  EdgeTraceRole,
  GraphDiagnostic,
  InfoSegment,
  InvariantCheck,
  LifecycleStep,
  LifecycleTrace,
  NodeEvaluation,
  ThemeMode,
  VerificationReport,
  VisualEdgeProjection,
} from '../types/canvas';
import {computeAllNodeFootprints, type NodeVisualFootprint} from './visualFootprint';

/**
 * Checks whether an edge is semantically a feedback / cycle edge.
 * Strictly binds to semantic edge attributes (`isFeedback` or self-loop) so mislabeled
 * forward edges from sink boundaries or forward cycles surface cleanly as errors.
 */
export function isEdgeFeedback(edge: CanvasEdge, _nodeMap?: Map<string, CanvasNode>): boolean {
  return Boolean(edge.isFeedback || edge.sourceId === edge.targetId);
}

export interface ComputedGroupBounds {
  groupId: string;
  x: number;
  y: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
  depth: number;
  headerHeight: number;
}

/**
 * First-wins lookup maps matching Lean 4 `findFirstNode` / `List.find?` semantics.
 */
function buildFirstMap<T extends {id: string}>(items: T[]): Map<string, T> {
  const map = new Map<string, T>();
  for (const item of items) {
    if (!map.has(item.id)) map.set(item.id, item);
  }
  return map;
}

/**
 * Safely collects a domain group's entire descendant tree (child group IDs + member node IDs),
 * guarded against accidental cyclic `parentGroupId` references.
 */
export function collectGroupSubtreeIds(
  rootGroupId: string,
  groups: CanvasGroup[]
): {groupIds: Set<string>; nodeIds: Set<string>} {
  const childrenByParent = new Map<string, CanvasGroup[]>();
  const groupById = buildFirstMap(groups);
  for (const g of groups) {
    if (g.parentGroupId) {
      const list = childrenByParent.get(g.parentGroupId) ?? [];
      list.push(g);
      childrenByParent.set(g.parentGroupId, list);
    }
  }

  const groupIds = new Set<string>();
  const nodeIds = new Set<string>();
  const queue = [rootGroupId];
  while (queue.length > 0) {
    const gid = queue.shift()!;
    if (groupIds.has(gid)) continue;
    const g = groupById.get(gid);
    if (!g) continue;
    groupIds.add(gid);
    for (const nid of g.nodeIds) nodeIds.add(nid);
    for (const child of childrenByParent.get(gid) ?? []) {
      if (!groupIds.has(child.id)) queue.push(child.id);
    }
  }

  return {groupIds, nodeIds};
}

/**
 * Bottom-up hierarchical domain bounding boxes (大域套小域).
 * Shared across canvas rendering, hit-testing, formal non-overlap verification, and vector/PNG export.
 */
export function computeGroupBoundsMap(
  nodes: CanvasNode[],
  groups: CanvasGroup[],
  posOverrides?: Record<string, {x: number; y: number}> | Map<string, {x: number; y: number}>,
  footprints?: Map<string, NodeVisualFootprint>,
  groupPosOverrides?: Record<string, {x: number; y: number}> | Map<string, {x: number; y: number}>
): Map<string, ComputedGroupBounds> {
  const result = new Map<string, ComputedGroupBounds>();
  if (groups.length === 0) return result;

  const nodeMap = buildFirstMap(nodes);
  const groupMap = buildFirstMap(groups);
  const childrenByParent = new Map<string, CanvasGroup[]>();
  for (const g of groups) {
    if (g.parentGroupId && groupMap.has(g.parentGroupId) && g.parentGroupId !== g.id) {
      const arr = childrenByParent.get(g.parentGroupId) ?? [];
      arr.push(g);
      childrenByParent.set(g.parentGroupId, arr);
    }
  }

  const getNodePos = (n: CanvasNode) => {
    if (posOverrides instanceof Map) {
      return posOverrides.get(n.id) ?? {x: n.x, y: n.y};
    }
    if (posOverrides && posOverrides[n.id]) {
      return posOverrides[n.id];
    }
    return {x: n.x, y: n.y};
  };

  const getGroupOverride = (gid: string): {x: number; y: number} | undefined => {
    if (groupPosOverrides instanceof Map) return groupPosOverrides.get(gid);
    if (groupPosOverrides && groupPosOverrides[gid]) return groupPosOverrides[gid];
    return undefined;
  };

  const getDepth = (g: CanvasGroup): number => {
    let depth = 0;
    let curr: CanvasGroup | undefined = g;
    const seen = new Set<string>([g.id]);
    while (curr?.parentGroupId) {
      if (seen.has(curr.parentGroupId)) break;
      seen.add(curr.parentGroupId);
      const p = groupMap.get(curr.parentGroupId);
      if (!p) break;
      depth++;
      curr = p;
    }
    return depth;
  };

  const visiting = new Set<string>();
  const computeOne = (g: CanvasGroup): ComputedGroupBounds => {
    const cached = result.get(g.id);
    if (cached) return cached;

    const depth = getDepth(g);
    const headerHeight = 30;
    const gOv = getGroupOverride(g.id);
    if (visiting.has(g.id)) {
      const w = g.width ?? 280;
      const h = g.height ?? 180;
      const cx = gOv?.x ?? g.x ?? 0;
      const cy = gOv?.y ?? g.y ?? 0;
      const fb: ComputedGroupBounds = {
        groupId: g.id,
        x: cx,
        y: cy,
        minX: cx - w / 2,
        minY: cy - h / 2,
        maxX: cx + w / 2,
        maxY: cy + h / 2,
        width: w,
        height: h,
        depth,
        headerHeight,
      };
      result.set(g.id, fb);
      return fb;
    }
    visiting.add(g.id);

    const pad = g.padding ?? 28;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let hasContent = false;

    for (const nid of g.nodeIds) {
      const n = nodeMap.get(nid);
      if (!n) continue;
      const pos = getNodePos(n);
      const fp = footprints?.get(nid);
      const le = fp ? fp.leftExtent : n.width / 2;
      const re = fp ? fp.rightExtent : n.width / 2;
      const te = fp ? fp.topExtent : n.height / 2;
      const be = fp ? fp.bottomExtent : n.height / 2;
      hasContent = true;
      minX = Math.min(minX, pos.x - le);
      minY = Math.min(minY, pos.y - te);
      maxX = Math.max(maxX, pos.x + re);
      maxY = Math.max(maxY, pos.y + be);
    }

    for (const child of childrenByParent.get(g.id) ?? []) {
      const cb = computeOne(child);
      hasContent = true;
      if (child.collapsed) {
        const cw = 236;
        const ch = 76;
        const cOv = getGroupOverride(child.id);
        const cx = cOv?.x ?? child.x ?? cb.x;
        const cy = cOv?.y ?? child.y ?? cb.y;
        minX = Math.min(minX, cx - cw / 2);
        minY = Math.min(minY, cy - ch / 2);
        maxX = Math.max(maxX, cx + cw / 2);
        maxY = Math.max(maxY, cy + ch / 2);
      } else {
        minX = Math.min(minX, cb.minX);
        minY = Math.min(minY, cb.minY);
        maxX = Math.max(maxX, cb.maxX);
        maxY = Math.max(maxY, cb.maxY);
      }
    }

    visiting.delete(g.id);

    if (!hasContent) {
      const w = g.width ?? 280;
      const h = g.height ?? 180;
      const cx = gOv?.x ?? g.x ?? 0;
      const cy = gOv?.y ?? g.y ?? 0;
      const emptyBounds: ComputedGroupBounds = {
        groupId: g.id,
        x: cx,
        y: cy,
        minX: cx - w / 2,
        minY: cy - h / 2,
        maxX: cx + w / 2,
        maxY: cy + h / 2,
        width: w,
        height: h,
        depth,
        headerHeight,
      };
      result.set(g.id, emptyBounds);
      return emptyBounds;
    }

    const boxMinX = minX - pad - 16;
    const boxMinY = minY - pad - headerHeight;
    const boxMaxX = maxX + pad + 16;
    const boxMaxY = maxY + pad + 8;
    const bounds: ComputedGroupBounds = {
      groupId: g.id,
      x: Math.round((boxMinX + boxMaxX) / 2),
      y: Math.round((boxMinY + boxMaxY) / 2),
      minX: boxMinX,
      minY: boxMinY,
      maxX: boxMaxX,
      maxY: boxMaxY,
      width: Math.max(180, boxMaxX - boxMinX),
      height: Math.max(110, boxMaxY - boxMinY),
      depth,
      headerHeight,
    };
    result.set(g.id, bounds);
    return bounds;
  };

  for (const g of groups) {
    computeOne(g);
  }

  return result;
}

/**
 * Checks whether an information segment is permitted to traverse a given edge
 * under optional per-edge interception (`blockedSegmentIds`) or legacy allowlist (`allowedSegmentIds`).
 * Default with neither filter set: allow all segments through.
 */
export function edgeAllowsSegment(edge: CanvasEdge, segmentId: string): boolean {
  if (edge.blockedSegmentIds && edge.blockedSegmentIds.length > 0) {
    if (edge.blockedSegmentIds.includes(segmentId)) return false;
  }
  if (edge.allowedSegmentIds && edge.allowedSegmentIds.length > 0) {
    return edge.allowedSegmentIds.includes(segmentId);
  }
  return true;
}

/**
 * Homomorphic visual edge projection matching Lean 4 `projectVisualEdge`.
 * Guarantees 1-to-1 bijection across (EdgeKind × TraceActive) -> (StrokePattern × ParticleKind).
 */
export function projectVisualEdge(
  edge: CanvasEdge,
  highlightedEdgeIds: Set<string>,
  hasActiveHighlight: boolean,
  isFlowTracing: boolean,
  accentColor: string,
  edgeColorOverrides?: Record<string, string>,
  nodeMap?: Map<string, CanvasNode>,
  themeMode: ThemeMode = 'light'
): VisualEdgeProjection {
  const feedback = isEdgeFeedback(edge, nodeMap);
  const isHighlighted = highlightedEdgeIds.has(edge.id);
  const isDimmed = hasActiveHighlight && !isHighlighted;
  const resolvedAccent = edgeColorOverrides?.[edge.id] ?? accentColor;

  let role: EdgeTraceRole;
  if (isDimmed) {
    role = 'dimmed';
  } else if (isHighlighted && isFlowTracing) {
    role = feedback ? 'active_feedback' : 'active_forward';
  } else {
    role = feedback ? 'idle_feedback' : 'idle_forward';
  }

  const idleForwardColor = themeMode === 'dark' ? '#cbd5e1' : '#0f172a';
  const idleFeedbackColor = themeMode === 'dark' ? '#f59e0b' : '#b45309';

  return {
    role,
    isFeedback: feedback,
    isHighlighted,
    isDimmed,
    strokePattern: feedback ? 'dashed' : 'solid',
    particleShape:
      isHighlighted && isFlowTracing
        ? feedback
          ? 'hollow_ring'
          : 'solid_bead'
        : 'none',
    accentColor: resolvedAccent,
    strokeColor: isHighlighted ? resolvedAccent : feedback ? idleFeedbackColor : idleForwardColor,
  };
}

/**
 * Fast O(V + E) iterative cycle detection using Graphology adjacency structure.
 * Caps collected sample cycle paths so 10,000-node dense graphs never allocate excessively.
 */
export function detectGraphCycles(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  maxSampleCycles = 48
): {cycles: string[][]; cycleEdgePaths: string[][]; cycleNodeIds: Set<string>} {
  const outAdj = new Map<string, Array<{targetId: string; edgeId: string}>>();
  for (const n of nodes) {
    if (!outAdj.has(n.id)) outAdj.set(n.id, []);
  }
  for (const e of edges) {
    if (outAdj.has(e.sourceId) && outAdj.has(e.targetId)) {
      outAdj.get(e.sourceId)!.push({targetId: e.targetId, edgeId: e.id});
    }
  }

  const cycles: string[][] = [];
  const cycleEdgePaths: string[][] = [];
  const cycleNodeIds = new Set<string>();
  const state = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done

  // Iterative DFS avoids call-stack overflow on 10,000-node chains
  for (const startId of outAdj.keys()) {
    if ((state.get(startId) ?? 0) !== 0) continue;

    const stack: Array<{
      id: string;
      neighbors: Array<{targetId: string; edgeId: string}>;
      idx: number;
      viaEdgeId?: string;
    }> = [{id: startId, neighbors: outAdj.get(startId) ?? [], idx: 0}];
    state.set(startId, 1);

    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      if (top.idx >= top.neighbors.length) {
        state.set(top.id, 2);
        stack.pop();
        continue;
      }

      const {targetId: nextId, edgeId} = top.neighbors[top.idx++];
      const nextState = state.get(nextId) ?? 0;

      if (nextState === 1) {
        cycleNodeIds.add(nextId);
        cycleNodeIds.add(top.id);
        if (cycles.length < maxSampleCycles) {
          const pos = stack.findIndex((f) => f.id === nextId);
          if (pos !== -1) {
            const cyclePath = [...stack.slice(pos).map((f) => f.id), nextId];
            const edgePath: string[] = [];
            for (let i = pos + 1; i < stack.length; i++) {
              if (stack[i].viaEdgeId) edgePath.push(stack[i].viaEdgeId!);
            }
            edgePath.push(edgeId);
            for (const cid of cyclePath) cycleNodeIds.add(cid);
            cycles.push(cyclePath);
            cycleEdgePaths.push(edgePath);
          }
        }
      } else if (nextState === 0) {
        state.set(nextId, 1);
        stack.push({
          id: nextId,
          neighbors: outAdj.get(nextId) ?? [],
          idx: 0,
          viaEdgeId: edgeId,
        });
      }
    }
  }

  return {cycles, cycleEdgePaths, cycleNodeIds};
}

/**
 * Determines whether adding a new forward edge sourceId -> targetId would introduce a cycle
 * among non-feedback forward edges (`fwdEdges`), covering both concrete nodes and abstract domains.
 * Used to auto-classify new edges as feedback dashed when needed.
 */
export function wouldCreateForwardCycle(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  sourceId: string,
  targetId: string,
  groups: CanvasGroup[] = []
): boolean {
  if (sourceId === targetId) return true;
  const adj = new Map<string, string[]>();
  for (const n of nodes) {
    if (!adj.has(n.id)) adj.set(n.id, []);
  }
  for (const g of groups) {
    if (!adj.has(g.id)) adj.set(g.id, []);
  }
  for (const e of edges) {
    if (!e.isFeedback && e.sourceId !== e.targetId && adj.has(e.sourceId) && adj.has(e.targetId)) {
      adj.get(e.sourceId)!.push(e.targetId);
    }
  }
  const visited = new Set<string>();
  const stack = [targetId];
  while (stack.length > 0) {
    const curr = stack.pop()!;
    if (curr === sourceId) return true;
    if (visited.has(curr)) continue;
    visited.add(curr);
    for (const next of adj.get(curr) ?? []) {
      if (!visited.has(next)) stack.push(next);
    }
  }
  return false;
}

/**
 * Iterative topological DAG ordering of forward edges (O(V + E)), avoiding recursion stack limits
 * on 10,000+ node industrial graphs.
 */
function computeForwardTopoOrder(
  nodes: CanvasNode[],
  edges: CanvasEdge[]
): {topoOrder: string[]; forwardInAdj: Map<string, CanvasEdge[]>} {
  const forwardInAdj = new Map<string, CanvasEdge[]>();
  const outAdj = new Map<string, CanvasEdge[]>();
  const inDegree = new Map<string, number>();

  for (const n of nodes) {
    forwardInAdj.set(n.id, []);
    outAdj.set(n.id, []);
    inDegree.set(n.id, 0);
  }

  for (const e of edges) {
    if (e.isFeedback || e.sourceId === e.targetId) continue;
    if (!inDegree.has(e.sourceId) || !inDegree.has(e.targetId)) continue;
    outAdj.get(e.sourceId)!.push(e);
    forwardInAdj.get(e.targetId)!.push(e);
    inDegree.set(e.targetId, (inDegree.get(e.targetId) ?? 0) + 1);
  }

  // Kahn's algorithm with deterministic order (unique node IDs)
  const queue: string[] = [];
  for (const [nid, deg] of inDegree) {
    if (deg === 0) {
      queue.push(nid);
    }
  }

  const topoOrder: string[] = [];
  let head = 0;
  while (head < queue.length) {
    const u = queue[head++];
    topoOrder.push(u);
    for (const e of outAdj.get(u) ?? []) {
      const deg = (inDegree.get(e.targetId) ?? 0) - 1;
      inDegree.set(e.targetId, deg);
      if (deg === 0) {
        queue.push(e.targetId);
      }
    }
  }

  // If any mis-marked forward cycle exists, break safely without infinite recursion
  if (topoOrder.length < inDegree.size) {
    const seen = new Set(topoOrder);
    for (const nid of inDegree.keys()) {
      if (!seen.has(nid)) topoOrder.push(nid);
    }
  }

  return {topoOrder, forwardInAdj};
}

/**
 * Evaluates algebraic information composition at every node over the forward DAG
 * in linear O(V + E) topological passes—scales effortlessly to 10,000+ nodes.
 */
export function evaluateGraphAlgebra(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  segments: InfoSegment[],
  precomputedCycleNodeIds?: Set<string>
): Record<string, NodeEvaluation> {
  const nodeMap = buildFirstMap(nodes);
  const cycleNodeIds =
    precomputedCycleNodeIds ?? detectGraphCycles(nodes, edges).cycleNodeIds;

  const {topoOrder, forwardInAdj} = computeForwardTopoOrder(nodes, edges);

  const ownByNode = new Map<string, InfoSegment[]>();
  for (const nid of nodeMap.keys()) ownByNode.set(nid, []);
  for (const seg of segments) {
    ownByNode.get(seg.originNodeId)?.push(seg);
  }

  const memo = new Map<
    string,
    {incoming: InfoSegment[]; outputLength: number; formula: string}
  >();

  for (const nodeId of topoOrder) {
    const node = nodeMap.get(nodeId);
    if (!node) continue;

    const own = ownByNode.get(nodeId) ?? [];
    const inEdges = forwardInAdj.get(nodeId) ?? [];

    const incoming: InfoSegment[] = [];
    const incomingSeen = new Set<string>();
    const childFormulas: string[] = [];
    let incomingLen = 0;

    for (const edge of inEdges) {
      const srcNode = nodeMap.get(edge.sourceId);
      const srcRes = memo.get(edge.sourceId);
      if (!srcNode || !srcRes) continue;

      const srcOwn = ownByNode.get(edge.sourceId) ?? [];
      const hasBlockFilter = Boolean(edge.blockedSegmentIds && edge.blockedSegmentIds.length > 0);
      const hasAllowFilter = Boolean(edge.allowedSegmentIds && edge.allowedSegmentIds.length > 0);
      const hasFilter = hasBlockFilter || hasAllowFilter;
      const blockedSet = hasBlockFilter ? new Set(edge.blockedSegmentIds!) : null;
      const allowedSet = hasAllowFilter ? new Set(edge.allowedSegmentIds!) : null;
      const permitsSeg = (id: string) =>
        (!blockedSet || !blockedSet.has(id)) && (!allowedSet || allowedSet.has(id));

      // Collect incoming from upstream without allocating huge temporary merged arrays unless needed
      const routedLabels: string[] = [];
      for (const s of srcRes.incoming) {
        if (permitsSeg(s.id)) {
          if (hasFilter && routedLabels.length < 4) routedLabels.push(s.shortLabel);
          if (!incomingSeen.has(s.id)) {
            incomingSeen.add(s.id);
            incoming.push(s);
            incomingLen += s.length;
          }
        }
      }
      for (const s of srcOwn) {
        if (permitsSeg(s.id)) {
          if (hasFilter && routedLabels.length < 4) routedLabels.push(s.shortLabel);
          if (!incomingSeen.has(s.id)) {
            incomingSeen.add(s.id);
            incoming.push(s);
            incomingLen += s.length;
          }
        }
      }

      if (hasFilter) {
        const filteredLabel = routedLabels.length > 0 ? routedLabels.join(' + ') : '∅';
        childFormulas.push(`${srcNode.name}[${filteredLabel}]`);
      } else {
        childFormulas.push(srcNode.role === 'source' ? srcNode.name : srcRes.formula);
      }
    }

    const ownLen = own.reduce((acc, s) => acc + s.length, 0);
    const ownExpr = own.length > 0 ? own.map((s) => s.shortLabel).join(' + ') : '';

    // Compact formula representation for very deep pipelines
    const rawChildExpr =
      childFormulas.length <= 4
        ? childFormulas.join(' ⊕ ')
        : `${childFormulas.slice(0, 3).join(' ⊕ ')} ⊕ …(+${childFormulas.length - 3})`;

    let formula = '';
    if (node.role === 'source') {
      if (childFormulas.length > 0) {
        formula = ownExpr ? `${ownExpr} ⊕ (${rawChildExpr})` : rawChildExpr;
      } else {
        formula = ownExpr || `${node.name}(∅)`;
      }
    } else if (node.role === 'compute') {
      const inExpr = childFormulas.length > 0 ? rawChildExpr : '∅';
      formula = ownExpr ? `${ownExpr} ⊕ (${inExpr})` : inExpr;
    } else {
      formula = childFormulas.length > 0 ? `End(${rawChildExpr})` : `End(∅)`;
    }

    const totalOutputLength = node.role === 'sink' ? incomingLen : ownLen + incomingLen;
    memo.set(nodeId, {incoming, outputLength: totalOutputLength, formula});
  }

  const evaluations: Record<string, NodeEvaluation> = {};
  for (const node of nodes) {
    const res = memo.get(node.id) ?? {incoming: [], outputLength: 0, formula: '∅'};
    evaluations[node.id] = {
      nodeId: node.id,
      ownSegments: ownByNode.get(node.id) ?? [],
      incomingSegments: res.incoming,
      totalOutputLength: res.outputLength,
      formula: res.formula,
      isCycleParticipant: cycleNodeIds.has(node.id),
    };
  }

  return evaluations;
}

/**
 * Traces the complete end-to-end lifecycle of a single Information Segment / Field.
 * Uses bounded DAG+cycle visitation so even 10k-node graphs trace in < 2ms.
 */
export function traceSegmentLifecycle(
  segmentId: string,
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  segments: InfoSegment[],
  themeMode: ThemeMode = 'light'
): LifecycleTrace | null {
  const segment = segments.find((s) => s.id === segmentId);
  if (!segment) return null;

  const nodeMap = buildFirstMap(nodes);
  const origin = nodeMap.get(segment.originNodeId);
  if (!origin) return null;

  const outEdges = new Map<string, CanvasEdge[]>();
  for (const n of nodes) outEdges.set(n.id, []);
  for (const e of edges) {
    outEdges.get(e.sourceId)?.push(e);
  }

  const steps: LifecycleStep[] = [];
  const visitedNodeIds: string[] = [origin.id];
  const traversedEdgeIds: string[] = [];
  const stepOrderByNodeId: Record<string, number> = {[origin.id]: 1};
  const cycleTargets: string[] = [];
  let reachesSink = origin.role === 'sink';

  steps.push({
    stepIndex: 0,
    nodeId: origin.id,
    nodeName: origin.name,
    nodeRole: origin.role,
    action: 'birth',
    detail: `在节点 ${origin.name} 诞生信息「${segment.name}」(${segment.fieldKey}: ${segment.fieldType})`,
  });

  // Track globally expanded nodes for bounded DAG+cycle reachability so diamond merges don't explode exponentially
  const expandedNodes = new Set<string>();

  const walk = (currentId: string, pathVisited: Set<string>) => {
    const outgoing = outEdges.get(currentId) ?? [];
    for (const edge of outgoing) {
      if (!edgeAllowsSegment(edge, segment.id)) {
        continue;
      }

      const target = nodeMap.get(edge.targetId);
      if (!target) continue;

      if (!traversedEdgeIds.includes(edge.id)) {
        traversedEdgeIds.push(edge.id);
      }

      if (pathVisited.has(target.id)) {
        if (!cycleTargets.includes(target.id)) cycleTargets.push(target.id);
        steps.push({
          stepIndex: steps.length,
          nodeId: target.id,
          nodeName: target.name,
          nodeRole: target.role,
          action: 'cycle_reentry',
          edgeId: edge.id,
          detail: `沿虚线反馈边回到节点 ${target.name}（触发下一轮状态，停止重复展开以防无穷递归）`,
        });
        continue;
      }

      if (!visitedNodeIds.includes(target.id)) {
        visitedNodeIds.push(target.id);
        stepOrderByNodeId[target.id] = visitedNodeIds.length;
      }

      if (target.role === 'sink') {
        reachesSink = true;
        steps.push({
          stepIndex: steps.length,
          nodeId: target.id,
          nodeName: target.name,
          nodeRole: target.role,
          action: 'terminate',
          edgeId: edge.id,
          detail: `到达结束节点 ${target.name}，完成单周期封装结束`,
        });
      } else {
        steps.push({
          stepIndex: steps.length,
          nodeId: target.id,
          nodeName: target.name,
          nodeRole: target.role,
          action: 'process',
          edgeId: edge.id,
          detail: `沿实线前向流进入计算节点 ${target.name}，整合进复合结构`,
        });
      }

      if (!expandedNodes.has(target.id)) {
        expandedNodes.add(target.id);
        const nextVisited = new Set(pathVisited);
        nextVisited.add(target.id);
        walk(target.id, nextVisited);
      }
    }
  };

  expandedNodes.add(origin.id);
  walk(origin.id, new Set([origin.id]));

  const highlightedSet = new Set(traversedEdgeIds);
  const edgeProjectionByEdgeId: Record<string, VisualEdgeProjection> = {};
  for (const e of edges) {
    if (highlightedSet.has(e.id) || edges.length <= 400) {
      edgeProjectionByEdgeId[e.id] = projectVisualEdge(
        e,
        highlightedSet,
        true,
        true,
        segment.fillColor,
        undefined,
        nodeMap,
        themeMode
      );
    }
  }

  return {
    segmentId: segment.id,
    segment,
    steps,
    visitedNodeIds,
    traversedEdgeIds,
    stepOrderByNodeId,
    edgeProjectionByEdgeId,
    hasCycle: cycleTargets.length > 0,
    cycleTargets,
    reachesSink,
  };
}

/**
 * Traces the full upstream provenance + downstream sink delivery of a composite block
 * (e.g., clicking the unified `C` block inside sink `D`).
 */
export function traceCompositeProvenance(
  computeNodeId: string,
  sinkNodeId: string,
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  segments: InfoSegment[],
  evaluations: Record<string, NodeEvaluation>
): CompositeProvenanceTrace | null {
  const nodeMap = buildFirstMap(nodes);
  const computeNode = nodeMap.get(computeNodeId);
  const sinkNode = nodeMap.get(sinkNodeId);
  const evalCompute = evaluations[computeNodeId];
  if (!computeNode || !sinkNode || !evalCompute) return null;

  const visitedNodeIds = new Set<string>([computeNode.id, sinkNode.id]);
  const traversedEdgeIds = new Set<string>();
  const edgeColors: Record<string, string> = {};
  const stepOrderByNodeId: Record<string, number> = {};

  const forwardIn = new Map<string, CanvasEdge[]>();
  for (const n of nodes) forwardIn.set(n.id, []);
  for (const e of edges) {
    if (!e.isFeedback && e.sourceId !== e.targetId) {
      forwardIn.get(e.targetId)?.push(e);
    }
  }

  const segsByOrigin = new Map<string, InfoSegment[]>();
  for (const s of segments) {
    const list = segsByOrigin.get(s.originNodeId);
    if (list) list.push(s);
    else segsByOrigin.set(s.originNodeId, [s]);
  }

  const upstreamVisited = new Set<string>([computeNode.id]);
  const stack = [computeNode.id];
  while (stack.length > 0) {
    const currId = stack.pop()!;
    for (const edge of forwardIn.get(currId) ?? []) {
      traversedEdgeIds.add(edge.id);
      const srcSegs = (segsByOrigin.get(edge.sourceId) ?? []).filter((s) =>
        edgeAllowsSegment(edge, s.id)
      );
      edgeColors[edge.id] = srcSegs[0]?.fillColor ?? '#9e3b2b';
      visitedNodeIds.add(edge.sourceId);
      stepOrderByNodeId[edge.sourceId] = 1;
      if (!upstreamVisited.has(edge.sourceId)) {
        upstreamVisited.add(edge.sourceId);
        stack.push(edge.sourceId);
      }
    }
  }

  for (const edge of edges) {
    if (edge.sourceId === computeNode.id && edge.targetId === sinkNode.id) {
      traversedEdgeIds.add(edge.id);
      edgeColors[edge.id] = '#9e3b2b';
    }
  }

  let hasCycle = false;
  for (const edge of edges) {
    if (
      (edge.isFeedback || edge.sourceId === edge.targetId) &&
      (edge.sourceId === sinkNode.id || edge.sourceId === computeNode.id)
    ) {
      traversedEdgeIds.add(edge.id);
      edgeColors[edge.id] = '#b45309';
      visitedNodeIds.add(edge.targetId);
      hasCycle = true;
    }
  }

  stepOrderByNodeId[computeNode.id] = 2;
  stepOrderByNodeId[sinkNode.id] = 3;

  return {
    computeNode,
    sinkNode,
    ownSegments: evalCompute.ownSegments,
    incomingSegments: evalCompute.incomingSegments,
    totalLength: evalCompute.totalOutputLength,
    formula: evalCompute.formula,
    visitedNodeIds: [...visitedNodeIds],
    traversedEdgeIds: [...traversedEdgeIds],
    edgeColors,
    stepOrderByNodeId,
    hasCycle,
  };
}

/**
 * Runs O(V + E + S) formal algebraic, color-injectivity, forward-DAG,
 * hierarchical domain isolation, abstract-concrete homomorphism, and state-machine checks.
 */
export function verifyFrameworkInvariants(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  segments: InfoSegment[],
  groups: CanvasGroup[] = [],
  displayMode: DisplayMode = 'bars'
): VerificationReport {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const nodeMap = buildFirstMap(nodes);
  const groupMap = buildFirstMap(groups);
  const segmentMap = buildFirstMap(segments);

  // 0. Unique ID checks matching Lean 4 `nodeIdsUnique`, `segIdsUnique`, `groupIdsUnique`
  const nodeCountById = new Map<string, CanvasNode[]>();
  for (const n of nodes) {
    const list = nodeCountById.get(n.id);
    if (list) list.push(n);
    else nodeCountById.set(n.id, [n]);
  }
  const duplicateNodeEntries = [...nodeCountById.entries()].filter(([, list]) => list.length > 1);

  const segCountById = new Map<string, InfoSegment[]>();
  for (const s of segments) {
    const list = segCountById.get(s.id);
    if (list) list.push(s);
    else segCountById.set(s.id, [s]);
  }
  const duplicateSegEntries = [...segCountById.entries()].filter(([, list]) => list.length > 1);

  const groupCountById = new Map<string, CanvasGroup[]>();
  for (const g of groups) {
    const list = groupCountById.get(g.id);
    if (list) list.push(g);
    else groupCountById.set(g.id, [g]);
  }
  const duplicateGroupEntries = [...groupCountById.entries()].filter(([, list]) => list.length > 1);

  // Partition concrete node-to-node edges vs abstract domain edges (top-down domain wiring)
  const concreteEdges = edges.filter(
    (e) => !e.isAbstractDomainFlow && nodeMap.has(e.sourceId) && nodeMap.has(e.targetId)
  );
  const abstractDomainEdges = edges.filter(
    (e) =>
      e.isAbstractDomainFlow ||
      (groupMap.has(e.sourceId) && (groupMap.has(e.targetId) || nodeMap.has(e.targetId))) ||
      (groupMap.has(e.targetId) && nodeMap.has(e.sourceId))
  );

  const {cycles: detectedCycles, cycleNodeIds} = detectGraphCycles(nodes, concreteEdges);
  const forwardOnlyEdges = concreteEdges.filter((e) => !e.isFeedback && e.sourceId !== e.targetId);
  const {cycles: forwardCycles, cycleEdgePaths: forwardCycleEdgePaths} = detectGraphCycles(
    nodes,
    forwardOnlyEdges,
    24
  );

  const nodeEvaluations = evaluateGraphAlgebra(nodes, concreteEdges, segments, cycleNodeIds);
  const diagnostics: GraphDiagnostic[] = [];

  for (const [dupId, dupList] of duplicateNodeEntries.slice(0, 20)) {
    diagnostics.push({
      id: `diag-dup-node-${dupId}`,
      severity: 'error',
      code: 'ERR_DUPLICATE_NODE_ID',
      title: `重复节点标识「${dupId}」`,
      detail: `发现 ${dupList.length} 个节点共用同一 ID「${dupId}」（${dupList.map((n) => n.name).join('、')}），违反 NodeIdsUnique 公理。`,
      nodeIds: [dupId],
      edgeIds: [],
      segmentIds: [],
    });
  }

  for (const [dupId, dupList] of duplicateSegEntries.slice(0, 20)) {
    diagnostics.push({
      id: `diag-dup-seg-${dupId}`,
      severity: 'error',
      code: 'ERR_DUPLICATE_SEGMENT_ID',
      title: `重复信息段标识「${dupId}」`,
      detail: `发现 ${dupList.length} 条字段共用同一 ID「${dupId}」（${dupList.map((s) => s.fieldKey).join('、')}），破坏体量守恒与 SegIdsUnique 公理。`,
      nodeIds: [...new Set(dupList.map((s) => s.originNodeId))],
      edgeIds: [],
      segmentIds: [dupId],
    });
  }

  for (const [dupId, dupList] of duplicateGroupEntries.slice(0, 20)) {
    diagnostics.push({
      id: `diag-dup-grp-${dupId}`,
      severity: 'error',
      code: 'ERR_DUPLICATE_GROUP_ID',
      title: `重复域标识「${dupId}」`,
      detail: `发现 ${dupList.length} 个子系统域共用同一 ID「${dupId}」（${dupList.map((g) => g.title).join('、')}），违反 GroupIdsUnique 公理。`,
      nodeIds: [],
      edgeIds: [],
      segmentIds: [],
      groupIds: [dupId],
    });
  }

  // 1. Dangling concrete/domain edges (`checkConcreteEdgesValid`) & duplicate parallel edges
  const danglingEdges = edges.filter((e) => {
    if (!e.isAbstractDomainFlow) {
      return !nodeMap.has(e.sourceId) || !nodeMap.has(e.targetId);
    }
    return (
      (!nodeMap.has(e.sourceId) && !groupMap.has(e.sourceId)) ||
      (!nodeMap.has(e.targetId) && !groupMap.has(e.targetId))
    );
  });
  for (const de of danglingEdges.slice(0, 20)) {
    diagnostics.push({
      id: `diag-dangling-${de.id}`,
      severity: 'error',
      code: 'ERR_DANGLING_EDGE',
      title: de.isAbstractDomainFlow ? '悬空域连线（端点图元不存在）' : '悬空连线（具象边端点节点不存在）',
      detail: de.isAbstractDomainFlow
        ? `连线 ${de.id} 引用了不存在的节点或域（${de.sourceId} → ${de.targetId}）。`
        : `具象信息流边 ${de.id} 的端点（${de.sourceId} → ${de.targetId}）未指向有效节点 ID。`,
      nodeIds: [de.sourceId, de.targetId].filter((id) => nodeMap.has(id)),
      edgeIds: [de.id],
      segmentIds: [],
      fixAction: {
        label: '删除悬空连线',
        kind: 'delete_edge',
        edgeId: de.id,
      },
    });
  }

  const edgeSignatureSeen = new Map<string, CanvasEdge>();
  for (const e of edges) {
    const sig = `${e.sourceId}->${e.targetId}:${Boolean(e.isFeedback || e.sourceId === e.targetId)}`;
    const first = edgeSignatureSeen.get(sig);
    if (first) {
      const sName = nodeMap.get(e.sourceId)?.name ?? e.sourceId;
      const tName = nodeMap.get(e.targetId)?.name ?? e.targetId;
      diagnostics.push({
        id: `diag-dup-${e.id}`,
        severity: 'warning',
        code: 'WARN_DUPLICATE_EDGE',
        title: `重复的平行连线「${sName} → ${tName}」`,
        detail: `节点「${sName}」与「${tName}」之间存在多条同向同语义连线，建议合并或保留单条路由过滤边。`,
        nodeIds: [e.sourceId, e.targetId],
        edgeIds: [e.id],
        segmentIds: [],
        fixAction: {
          label: '删除重复连线',
          kind: 'delete_edge',
          edgeId: e.id,
        },
      });
    } else {
      edgeSignatureSeen.set(sig, e);
    }
  }

  // 2. Illegal forward cycles (forward edges forming a cycle without `isFeedback: true`)
  forwardCycles.forEach((cycle, idx) => {
    const cycleEdgeIds = forwardCycleEdgePaths[idx] ?? [];
    const closingEdgeId = cycleEdgeIds[cycleEdgeIds.length - 1];
    const pathNames = cycle.map((nid) => nodeMap.get(nid)?.name ?? nid).join(' → ');
    const closingEdge = closingEdgeId ? edges.find((e) => e.id === closingEdgeId) : undefined;
    const closingLabel = closingEdge
      ? `${nodeMap.get(closingEdge.sourceId)?.name ?? closingEdge.sourceId} → ${
          nodeMap.get(closingEdge.targetId)?.name ?? closingEdge.targetId
        }`
      : '闭环回边';
    diagnostics.push({
      id: `diag-fwd-cycle-${idx}`,
      severity: 'error',
      code: 'ERR_FORWARD_CYCLE',
      title: '前向实线子图存在循环依赖',
      detail: `拓扑扫描检测到实线闭环 (${pathNames})，其中「${closingLabel}」未标记为虚线反馈边，导致有向无环图（DAG）求值无法确定拓扑序。`,
      nodeIds: [...new Set(cycle)],
      edgeIds: cycleEdgeIds,
      segmentIds: [],
      fixAction: closingEdgeId
        ? {
            label: `将「${closingLabel}」转为虚线反馈`,
            kind: 'convert_edge_to_feedback',
            edgeId: closingEdgeId,
          }
        : undefined,
    });
  });

  // 3. Segment origin/length validity & role boundary violations
  // (`checkSegOriginsValid`, `checkSegLensPos`, `checkSinkNoOwn`, `checkSinkNoFwdOut`, `checkSourceNoFwdIn`)
  const danglingOriginSegments = segments.filter((s) => !nodeMap.has(s.originNodeId));
  for (const dseg of danglingOriginSegments.slice(0, 20)) {
    diagnostics.push({
      id: `diag-dangling-seg-${dseg.id}`,
      severity: 'error',
      code: 'ERR_DANGLING_SEGMENT_ORIGIN',
      title: `字段「${dseg.fieldKey}」起源节点不存在`,
      detail: `信息段「${dseg.name}」(${dseg.fieldKey}) 引用的起源节点 ${dseg.originNodeId} 不在当前节点列表中，违反 SegOriginsValid 公理。`,
      nodeIds: [],
      edgeIds: [],
      segmentIds: [dseg.id],
    });
  }

  const invalidLengthSegments = segments.filter(
    (s) => !(Number.isFinite(s.length) && s.length > 0)
  );
  for (const lseg of invalidLengthSegments.slice(0, 20)) {
    diagnostics.push({
      id: `diag-invalid-len-${lseg.id}`,
      severity: 'error',
      code: 'ERR_INVALID_SEGMENT_LENGTH',
      title: `字段「${lseg.fieldKey}」体量非正 (${lseg.length})`,
      detail: `信息段「${lseg.name}」(${lseg.fieldKey}) 的信息量必须为严格正数 (> 0)，违反 SegLensPos 公理。`,
      nodeIds: nodeMap.has(lseg.originNodeId) ? [lseg.originNodeId] : [],
      edgeIds: [],
      segmentIds: [lseg.id],
    });
  }

  const sinkOwnedSegments = segments.filter(
    (s) => nodeMap.get(s.originNodeId)?.role === 'sink'
  );
  for (const badSeg of sinkOwnedSegments.slice(0, 20)) {
    const owner = nodeMap.get(badSeg.originNodeId)!;
    diagnostics.push({
      id: `diag-sink-seg-${badSeg.id}`,
      severity: 'error',
      code: 'ERR_SINK_OWNS_SEGMENT',
      title: '结束节点违规产生独立信息段',
      detail: `结束节点「${owner.name}」(□) 违规定义了自身字段 ${badSeg.fieldKey}，违反结束边界零衍生公理。`,
      nodeIds: [owner.id],
      edgeIds: [],
      segmentIds: [badSeg.id],
    });
  }

  const sinkNodes = nodes.filter((n) => n.role === 'sink');
  const violatingSinks = sinkNodes.filter(
    (s) => (nodeEvaluations[s.id]?.ownSegments.length ?? 0) > 0
  );

  const sinkForwardEdges = forwardOnlyEdges.filter(
    (e) => nodeMap.get(e.sourceId)?.role === 'sink'
  );
  for (const sfe of sinkForwardEdges.slice(0, 20)) {
    const srcName = nodeMap.get(sfe.sourceId)?.name ?? sfe.sourceId;
    const dstName = nodeMap.get(sfe.targetId)?.name ?? sfe.targetId;
    diagnostics.push({
      id: `diag-sink-fwd-${sfe.id}`,
      severity: 'error',
      code: 'ERR_SINK_EMITS_FORWARD',
      title: '结束节点 (□) 向外发射实线前向流',
      detail: `「${srcName} → ${dstName}」从结束边界直接向后继节点发射前向实线，破坏封装终结语义（应经由上游计算节点分发，或转为跨周期虚线反馈）。`,
      nodeIds: [sfe.sourceId, sfe.targetId],
      edgeIds: [sfe.id],
      segmentIds: [],
      fixAction: {
        label: '转为跨周期虚线反馈',
        kind: 'convert_edge_to_feedback',
        edgeId: sfe.id,
      },
    });
  }

  const sourceIncomingForwardEdges = forwardOnlyEdges.filter(
    (e) => nodeMap.get(e.targetId)?.role === 'source'
  );
  for (const sie of sourceIncomingForwardEdges.slice(0, 20)) {
    const srcName = nodeMap.get(sie.sourceId)?.name ?? sie.sourceId;
    const dstName = nodeMap.get(sie.targetId)?.name ?? sie.targetId;
    diagnostics.push({
      id: `diag-src-in-${sie.id}`,
      severity: 'error',
      code: 'ERR_SOURCE_RECEIVES_FORWARD',
      title: `产生节点「${dstName}」(○) 违规接收前向实线输入`,
      detail: `实线流「${srcName} → ${dstName}」指向了产生节点 (○)，违反 SourceNoFwdIn 公理；若该节点承担中继聚合职责请改为计算节点 (◇)，或将此边转为跨周期虚线反馈。`,
      nodeIds: [sie.sourceId, sie.targetId],
      edgeIds: [sie.id],
      segmentIds: [],
      fixAction: {
        label: '转为跨周期虚线反馈',
        kind: 'convert_edge_to_feedback',
        edgeId: sie.id,
      },
    });
  }

  // 4. Edge interception / route filter validation (dead refs & empty transmitted payload)
  let filterDeadRefCount = 0;
  let filterEmptyPayloadCount = 0;
  for (const edge of edges) {
    const blockedIds = edge.blockedSegmentIds ?? [];
    const allowedIds = edge.allowedSegmentIds ?? [];
    if (blockedIds.length === 0 && allowedIds.length === 0) continue;

    const missingRefs = [...blockedIds, ...allowedIds].filter((sid) => !segmentMap.has(sid));
    const srcName = nodeMap.get(edge.sourceId)?.name ?? edge.sourceId;
    const dstName = nodeMap.get(edge.targetId)?.name ?? edge.targetId;

    if (missingRefs.length > 0) {
      filterDeadRefCount++;
      diagnostics.push({
        id: `diag-filter-dead-${edge.id}`,
        severity: 'error',
        code: 'ERR_FILTER_DEAD_REF',
        title: '边字段拦截规则引用已失效字段',
        detail: `连线「${srcName} → ${dstName}」的过滤配置引用了不存在的字段 ID（${missingRefs.join(', ')}）。`,
        nodeIds: [edge.sourceId, edge.targetId],
        edgeIds: [edge.id],
        segmentIds: [],
        fixAction: {
          label: '重置边过滤规则',
          kind: 'clear_edge_filter',
          edgeId: edge.id,
        },
      });
      continue;
    }

    const srcEval = nodeEvaluations[edge.sourceId];
    if (srcEval) {
      const availableSegs = [...srcEval.ownSegments, ...srcEval.incomingSegments];
      const availableIds = new Set(availableSegs.map((s) => s.id));
      const passingCount = availableSegs.filter((s) => edgeAllowsSegment(edge, s.id)).length;
      if (availableIds.size > 0 && passingCount === 0) {
        filterEmptyPayloadCount++;
        const availNames = availableSegs.slice(0, 4).map((s) => s.fieldKey);
        const isBlacklistEmpty = blockedIds.length > 0;
        const allowedNames = allowedIds
          .slice(0, 3)
          .map((sid) => segmentMap.get(sid)?.fieldKey ?? sid);
        diagnostics.push({
          id: `diag-filter-empty-${edge.id}`,
          severity: 'error',
          code: 'ERR_FILTER_EMPTY_PAYLOAD',
          title: isBlacklistEmpty
            ? '边字段拦截了全部上游输出 (∅)'
            : '边路由规则与上游输出交集为空 (∅)',
          detail: isBlacklistEmpty
            ? `连线「${srcName} → ${dstName}」拦截了上游「${srcName}」的全部可达字段 [${availNames.join(', ')}]，导致零载荷传输。`
            : `连线「${srcName} → ${dstName}」仅放行 [${allowedNames.join(', ')}]，而上游「${srcName}」实际可达输出为 [${availNames.join(', ')}]，集合交集为空导致零载荷传输。`,
          nodeIds: [edge.sourceId, edge.targetId],
          edgeIds: [edge.id],
          segmentIds: isBlacklistEmpty ? blockedIds : allowedIds,
          fixAction: {
            label: '清空拦截规则（恢复全部放行）',
            kind: 'clear_edge_filter',
            edgeId: edge.id,
          },
        });
      }
    }
  }

  // 5. Color uniqueness check
  const colorSegmentsMap = new Map<string, InfoSegment[]>();
  for (const s of segments) {
    const c = s.fillColor.toLowerCase();
    const list = colorSegmentsMap.get(c);
    if (list) list.push(s);
    else colorSegmentsMap.set(c, [s]);
  }
  const duplicateColors = [...colorSegmentsMap.entries()].filter(([, list]) => list.length > 1);
  for (const [hex, segList] of duplicateColors.slice(0, 10)) {
    diagnostics.push({
      id: `diag-color-${hex}`,
      severity: 'error',
      code: 'ERR_COLOR_COLLISION',
      title: `字段视觉色码冲突 (${hex})`,
      detail: `${segList.map((s) => s.fieldKey).join('、')} 共用了相同色码 ${hex}，破坏颜色单射追踪约束。`,
      nodeIds: [...new Set(segList.map((s) => s.originNodeId))],
      edgeIds: [],
      segmentIds: segList.map((s) => s.id),
    });
  }

  // 6. Structural warnings: orphan nodes, dead-end nodes, empty boundaries, unconsumed fields, feedback loops
  const inCount = new Map<string, number>();
  const outCount = new Map<string, number>();
  const forwardRevAdj = new Map<string, string[]>();
  for (const nid of nodeMap.keys()) {
    inCount.set(nid, 0);
    outCount.set(nid, 0);
    forwardRevAdj.set(nid, []);
  }
  for (const e of edges) {
    if (!nodeMap.has(e.sourceId) || !nodeMap.has(e.targetId)) continue;
    outCount.set(e.sourceId, (outCount.get(e.sourceId) ?? 0) + 1);
    inCount.set(e.targetId, (inCount.get(e.targetId) ?? 0) + 1);
    if (!e.isFeedback && e.sourceId !== e.targetId) {
      forwardRevAdj.get(e.targetId)!.push(e.sourceId);
    }
  }

  const orphanIds = new Set<string>();
  for (const n of nodes) {
    if ((inCount.get(n.id) ?? 0) === 0 && (outCount.get(n.id) ?? 0) === 0) {
      orphanIds.add(n.id);
      if (orphanIds.size <= 20) {
        diagnostics.push({
          id: `diag-orphan-${n.id}`,
          severity: 'warning',
          code: 'WARN_ORPHAN_NODE',
          title: `孤立节点「${n.name}」`,
          detail: `图拓扑扫描发现节点「${n.name}」入度与出度均为 0，尚未与任何上下游连通。`,
          nodeIds: [n.id],
          edgeIds: [],
          segmentIds: [],
        });
      }
    }
  }

  // Reverse BFS from all sinks over forward edges to detect non-sink nodes that never land in any sink boundary
  const canReachSink = new Set<string>();
  const revQueue: string[] = [];
  for (const s of sinkNodes) {
    canReachSink.add(s.id);
    revQueue.push(s.id);
  }
  let qHead = 0;
  while (qHead < revQueue.length) {
    const curr = revQueue[qHead++];
    for (const prev of forwardRevAdj.get(curr) ?? []) {
      if (!canReachSink.has(prev)) {
        canReachSink.add(prev);
        revQueue.push(prev);
      }
    }
  }

  const deadEndIds = new Set<string>();
  for (const n of nodes) {
    if (n.role === 'sink' || orphanIds.has(n.id)) continue;
    if (!canReachSink.has(n.id)) {
      deadEndIds.add(n.id);
      if (deadEndIds.size <= 20) {
        diagnostics.push({
          id: `diag-deadend-${n.id}`,
          severity: 'warning',
          code: 'WARN_DEAD_END_NODE',
          title: `前向链路未到达结束边界「${n.name}」`,
          detail: `反向可达性分析显示节点「${n.name}」的前向输出路径均未通向任何结束节点 (□)。`,
          nodeIds: [n.id],
          edgeIds: [],
          segmentIds: [],
        });
      }
    }
  }

  // Empty source or connected empty sink checks
  if (nodes.length <= 400) {
    for (const n of nodes) {
      if (n.role === 'source') {
        const ownCount = nodeEvaluations[n.id]?.ownSegments.length ?? 0;
        if (ownCount === 0) {
          diagnostics.push({
            id: `diag-empty-src-${n.id}`,
            severity: 'warning',
            code: 'WARN_EMPTY_SOURCE',
            title: `产生节点「${n.name}」尚未定义字段`,
            detail: `产生节点「${n.name}」(○) 当前未定义任何信息段，下游将无法追踪其出生字段。`,
            nodeIds: [n.id],
            edgeIds: [],
            segmentIds: [],
          });
        }
      } else if (n.role === 'sink' && !orphanIds.has(n.id)) {
        const inSegCount = nodeEvaluations[n.id]?.incomingSegments.length ?? 0;
        if (inSegCount === 0) {
          diagnostics.push({
            id: `diag-empty-sink-${n.id}`,
            severity: 'warning',
            code: 'WARN_EMPTY_SINK',
            title: `结束节点「${n.name}」接收载荷为空`,
            detail: `结束节点「${n.name}」(□) 虽然存在拓扑连线，但前向代数求值显示流入其边界的字段集为空 (∅)。`,
            nodeIds: [n.id],
            edgeIds: [],
            segmentIds: [],
          });
        }
      }
    }
  }

  let nonTerminatingCount = 0;
  if (segments.length <= 400 && nodes.length <= 400) {
    for (const s of segments) {
      const tr = traceSegmentLifecycle(s.id, nodes, edges, segments);
      if (tr) {
        if (tr.steps.length > edges.length + 1) {
          nonTerminatingCount += 1;
        }
        if (
          !tr.reachesSink &&
          !orphanIds.has(s.originNodeId) &&
          !deadEndIds.has(s.originNodeId)
        ) {
          const originName = nodeMap.get(s.originNodeId)?.name ?? s.originNodeId;
          diagnostics.push({
            id: `diag-unconsumed-${s.id}`,
            severity: 'warning',
            code: 'WARN_UNCONSUMED_SEGMENT',
            title: `字段「${s.fieldKey}」在流转途中被阻断`,
            detail: `字段「${s.name}」(${s.fieldKey}) 从「${originName}」出发后未能到达任意结束节点 (□)，通常由上游连线字段拦截规则阻断导致。`,
            nodeIds: [s.originNodeId],
            edgeIds: [],
            segmentIds: [s.id],
          });
        }
      }
    }
  } else if (forwardCycles.length > 0) {
    nonTerminatingCount = forwardCycles.length;
  }

  // Legal dashed feedback loops (`isFeedback: true`) are already verified by `inv-termination`
  // and therefore do not emit spurious warnings on clean architectures.

  // 7. Hierarchical Domain Nesting Acyclicity, Sibling Non-Overlap & Foreign Node Exclusion
  let groupCycleCount = 0;
  for (const g of groups) {
    const seen = new Set<string>([g.id]);
    let curr: CanvasGroup | undefined = g;
    while (curr?.parentGroupId) {
      if (seen.has(curr.parentGroupId)) {
        groupCycleCount++;
        diagnostics.push({
          id: `diag-grp-cycle-${g.id}`,
          severity: 'error',
          code: 'ERR_GROUP_CYCLE',
          title: `子域「${g.title}」存在循环嵌套`,
          detail: `域的 parentGroupId 形成了父子环路，破坏层次化树结构。`,
          nodeIds: g.nodeIds,
          edgeIds: [],
          segmentIds: [],
          groupIds: [g.id],
        });
        break;
      }
      seen.add(curr.parentGroupId);
      curr = groupMap.get(curr.parentGroupId);
    }
  }

  let siblingOverlapCount = 0;
  let foreignIntrusionCount = 0;
  if (groups.length > 0 && groups.length <= 200) {
    const footprints =
      nodes.length <= 400
        ? computeAllNodeFootprints(nodes, concreteEdges, nodeEvaluations, displayMode)
        : undefined;
    const groupBounds = computeGroupBoundsMap(nodes, groups, undefined, footprints);
    const topOrByParent = new Map<string, CanvasGroup[]>();
    for (const g of groups) {
      if (g.collapsed) continue;
      const pKey = g.parentGroupId && groupMap.has(g.parentGroupId) ? g.parentGroupId : '__root__';
      const arr = topOrByParent.get(pKey) ?? [];
      arr.push(g);
      topOrByParent.set(pKey, arr);
    }

    for (const [, siblings] of topOrByParent) {
      for (let i = 0; i < siblings.length; i++) {
        const a = siblings[i];
        const ba = groupBounds.get(a.id);
        if (!ba) continue;
        for (let j = i + 1; j < siblings.length; j++) {
          const b = siblings[j];
          const bb = groupBounds.get(b.id);
          if (!bb) continue;
          const overlapX = ba.minX < bb.maxX && ba.maxX > bb.minX;
          const overlapY = ba.minY < bb.maxY && ba.maxY > bb.minY;
          if (overlapX && overlapY) {
            siblingOverlapCount++;
            if (siblingOverlapCount <= 12) {
              diagnostics.push({
                id: `diag-grp-overlap-${a.id}-${b.id}`,
                severity: 'warning',
                code: 'WARN_GROUP_SIBLING_OVERLAP',
                title: `同级域边框重叠建议「${a.title}」×「${b.title}」`,
                detail: `同级子域包围盒（含内部色块/数据表外延）存在相交，建议点击「一键自动布局」整理边界，不影响语义校验。`,
                nodeIds: [...a.nodeIds, ...b.nodeIds].slice(0, 12),
                edgeIds: [],
                segmentIds: [],
                groupIds: [a.id, b.id],
                fixAction: {
                  label: '一键自动布局',
                  kind: 'relayout_hierarchical',
                },
              });
            }
          }
        }
      }
    }

    // Check foreign node intrusion (non-member nodes overlapping an expanded domain box)
    if (nodes.length <= 400) {
      const subtreeCache = new Map<string, Set<string>>();
      for (const g of groups) {
        if (g.collapsed) continue;
        subtreeCache.set(g.id, collectGroupSubtreeIds(g.id, groups).nodeIds);
      }
      for (const g of groups) {
        if (g.collapsed) continue;
        const bg = groupBounds.get(g.id);
        const members = subtreeCache.get(g.id);
        if (!bg || !members) continue;
        for (const n of nodes) {
          if (members.has(n.id)) continue;
          const fp = footprints?.get(n.id);
          const nx0 = n.x - (fp ? fp.leftExtent : n.width / 2);
          const nx1 = n.x + (fp ? fp.rightExtent : n.width / 2);
          const ny0 = n.y - (fp ? fp.topExtent : n.height / 2);
          const ny1 = n.y + (fp ? fp.bottomExtent : n.height / 2);
          if (nx0 < bg.maxX && nx1 > bg.minX && ny0 < bg.maxY && ny1 > bg.minY) {
            foreignIntrusionCount++;
            if (foreignIntrusionCount <= 12) {
              diagnostics.push({
                id: `diag-grp-intrusion-${g.id}-${n.id}`,
                severity: 'warning',
                code: 'WARN_GROUP_FOREIGN_INTRUSION',
                title: `非成员节点「${n.name}」与域「${g.title}」边界交叉`,
                detail: `节点「${n.name}」及其外延包络并非「${g.title}」成员，建议点击「一键自动布局」分离视觉边界，不影响信息流语义。`,
                nodeIds: [n.id],
                edgeIds: [],
                segmentIds: [],
                groupIds: [g.id],
                fixAction: {
                  label: '一键自动布局',
                  kind: 'relayout_hierarchical',
                },
              });
            }
          }
        }
      }
    }
  }

  // 8. Abstract Domain-to-Domain & Mixed Domain-Node Flow Homomorphism & Cycle Checks
  let domainForwardCycleCount = 0;
  if (abstractDomainEdges.length > 0) {
    const domOut = new Map<string, Array<{targetId: string; edgeId: string; isAbstract: boolean}>>();
    for (const gid of groupMap.keys()) domOut.set(gid, []);
    for (const nid of nodeMap.keys()) {
      if (!domOut.has(nid)) domOut.set(nid, []);
    }
    for (const e of edges) {
      if (!e.isFeedback && e.sourceId !== e.targetId && domOut.has(e.sourceId) && domOut.has(e.targetId)) {
        const isAbstract = Boolean(
          e.isAbstractDomainFlow || groupMap.has(e.sourceId) || groupMap.has(e.targetId)
        );
        domOut.get(e.sourceId)!.push({targetId: e.targetId, edgeId: e.id, isAbstract});
      }
    }
    const endpointTitle = (id: string) =>
      groupMap.get(id)?.title ?? nodeMap.get(id)?.name ?? id;
    const dState = new Map<string, 0 | 1 | 2>();
    const reportedDomCycleEdgeIds = new Set<string>();
    for (const gid of groupMap.keys()) {
      if ((dState.get(gid) ?? 0) !== 0) continue;
      const stack: Array<{
        id: string;
        neighbors: Array<{targetId: string; edgeId: string; isAbstract: boolean}>;
        idx: number;
        viaAbstract: boolean;
      }> = [{id: gid, neighbors: domOut.get(gid) ?? [], idx: 0, viaAbstract: false}];
      dState.set(gid, 1);
      while (stack.length > 0) {
        const top = stack[stack.length - 1];
        if (top.idx >= top.neighbors.length) {
          dState.set(top.id, 2);
          stack.pop();
          continue;
        }
        const nextEdge = top.neighbors[top.idx++];
        const nextState = dState.get(nextEdge.targetId) ?? 0;
        if (nextState === 1) {
          const cycleStartIdx = stack.findIndex((f) => f.id === nextEdge.targetId);
          const touchesAbstract =
            nextEdge.isAbstract ||
            (cycleStartIdx >= 0 &&
              stack.slice(cycleStartIdx + 1).some((f) => f.viaAbstract));
          if (touchesAbstract && !reportedDomCycleEdgeIds.has(nextEdge.edgeId)) {
            reportedDomCycleEdgeIds.add(nextEdge.edgeId);
            domainForwardCycleCount++;
            diagnostics.push({
              id: `diag-dom-cycle-${nextEdge.edgeId}`,
              severity: 'error',
              code: 'ERR_DOMAIN_EDGE_CYCLE',
              title: '抽象域间前向实线流存在循环依赖',
              detail: `抽象域连线「${endpointTitle(top.id)} → ${endpointTitle(nextEdge.targetId)}」形成前向环路，应转为虚线反馈流。`,
              nodeIds: [],
              edgeIds: [nextEdge.edgeId],
              segmentIds: [],
              groupIds: [top.id, nextEdge.targetId].filter((id) => groupMap.has(id)),
              fixAction: {
                label: '转为域间虚线反馈',
                kind: 'convert_edge_to_feedback',
                edgeId: nextEdge.edgeId,
              },
            });
          }
        } else if (nextState === 0) {
          dState.set(nextEdge.targetId, 1);
          stack.push({
            id: nextEdge.targetId,
            neighbors: domOut.get(nextEdge.targetId) ?? [],
            idx: 0,
            viaAbstract: nextEdge.isAbstract,
          });
        }
      }
    }
  }

  const computeNodes = nodes.filter((n) => n.role === 'compute');
  const conservationViolations = computeNodes.filter((c) => {
    const evalC = nodeEvaluations[c.id];
    if (!evalC) return true;
    const ownSum = evalC.ownSegments.reduce((acc, s) => acc + s.length, 0);
    const inSum = evalC.incomingSegments.reduce((acc, s) => acc + s.length, 0);
    return evalC.totalOutputLength !== ownSum + inSum;
  });

  const sinkEncapsulationOk = sinkNodes.every((sink) => {
    const evalSink = nodeEvaluations[sink.id];
    if (!evalSink) return false;
    const inSum = evalSink.incomingSegments.reduce((acc, s) => acc + s.length, 0);
    return evalSink.totalOutputLength === inSum;
  });

  const homomorphismOk = concreteEdges.every((e) => {
    const idleProj = projectVisualEdge(e, new Set(), false, false, '#2563eb', undefined, nodeMap);
    const activeProj = projectVisualEdge(e, new Set([e.id]), true, true, '#2563eb', undefined, nodeMap);
    const patternMatchesKind = idleProj.isFeedback
      ? idleProj.strokePattern === 'dashed' && activeProj.strokePattern === 'dashed'
      : idleProj.strokePattern === 'solid' && activeProj.strokePattern === 'solid';
    const particleMatchesKind = idleProj.isFeedback
      ? idleProj.particleShape === 'none' && activeProj.particleShape === 'hollow_ring'
      : idleProj.particleShape === 'none' && activeProj.particleShape === 'solid_bead';
    return patternMatchesKind && particleMatchesKind;
  });

  const structuralIdsOk =
    duplicateNodeEntries.length === 0 &&
    duplicateSegEntries.length === 0 &&
    duplicateGroupEntries.length === 0 &&
    danglingOriginSegments.length === 0 &&
    invalidLengthSegments.length === 0 &&
    danglingEdges.length === 0;

  const roleBoundaryOk =
    violatingSinks.length === 0 &&
    sinkForwardEdges.length === 0 &&
    sourceIncomingForwardEdges.length === 0;

  const filterRoutingOk = filterDeadRefCount === 0 && filterEmptyPayloadCount === 0;

  const domainHierarchyOk = groupCycleCount === 0 && duplicateGroupEntries.length === 0;
  const traceScanSkipped = segments.length > 400 || nodes.length > 400;
  const overlapScanSkipped = groups.length > 200;
  const intrusionScanSkipped = groups.length > 0 && nodes.length > 400;

  const checks: InvariantCheck[] = [
    {
      id: 'inv-structural-ids',
      title: '图元标识唯一性与基础结构合法性（ID 无重复 · 端点与字段正长度有效）',
      leanTheorem: 'theorem verifySpec_iff_valid (nodeIdsUnique / segIdsUnique / segOriginsValid / segLensPos / concreteEdgesValid)',
      passed: structuralIdsOk,
      detail: structuralIdsOk
        ? `全部 ${nodes.length} 个节点、${segments.length} 个字段与 ${groups.length} 个域 ID 唯一且引用合法。`
        : `检测到 ${duplicateNodeEntries.length} 处重复节点ID、${duplicateSegEntries.length} 处重复字段ID、${duplicateGroupEntries.length} 处重复域ID、${danglingOriginSegments.length + invalidLengthSegments.length} 处无效字段与 ${danglingEdges.length} 条悬空连线。`,
    },
    {
      id: 'inv-color-unique',
      title: '字段/信息段颜色单射唯一性（无颜色冲突）',
      leanTheorem: 'def checkColorUnique (g : Graph)',
      passed: duplicateColors.length === 0,
      detail:
        duplicateColors.length === 0
          ? `全部 ${segments.length} 个信息字段均拥有独一无二的颜色编码，可一眼锁定追踪。`
          : `存在 ${duplicateColors.length} 组重复颜色编码（如 ${duplicateColors
              .slice(0, 3)
              .map(([c]) => c)
              .join(', ')}），请重新分配以保证单射性。`,
    },
    {
      id: 'inv-forward-dag',
      title: '前向实线子图无环性（实线流转与虚线反馈严格分离）',
      leanTheorem: 'theorem verifySpec_acyclic (g : Graph) (hv : verifySpec g = true)',
      passed: forwardCycles.length === 0,
      detail:
        forwardCycles.length === 0
          ? `全部 ${forwardOnlyEdges.length} 条实线前向边构成严格有向无环图（DAG），体量计算可归纳终止。`
          : `检测到 ${forwardCycles.length} 处前向实线循环依赖（未标记为虚线反馈边），需转为反馈回环。`,
    },
    {
      id: 'inv-sink-zero',
      title: '拓扑角色边界约束（□ 零衍生且不发射前向流 · ○ 不接收前向流）',
      leanTheorem: 'checkSinkNoOwn ∧ checkSinkNoFwdOut ∧ checkSourceNoFwdIn',
      passed: roleBoundaryOk,
      detail: roleBoundaryOk
        ? `${sinkNodes.length} 个结束节点无衍生且无前向输出，所有产生节点均未违规接收前向实线输入。`
        : `检测到 ${violatingSinks.length} 处结束节点衍生、${sinkForwardEdges.length} 条结束节点前向输出及 ${sourceIncomingForwardEdges.length} 条产生节点前向输入违规。`,
    },
    {
      id: 'inv-filter-routing',
      title: '边字段拦截与路由过滤合法性（引用有效且非零载荷传输）',
      leanTheorem: 'checkFilterRefsValid ∧ checkFilterNonEmpty',
      passed: filterRoutingOk,
      detail: filterRoutingOk
        ? `全部连线字段拦截/放行规则引用有效且上游有输出时均不导致零载荷阻断。`
        : `检测到 ${filterDeadRefCount} 处失效字段引用及 ${filterEmptyPayloadCount} 处零载荷全拦截死锁边。`,
    },
    {
      id: 'inv-conservation',
      title: '复合体量守恒律与封装等价性（|C| = |C_own| + Σ|输入|）',
      leanTheorem: 'theorem conservation / weightAtExec_eq_weightAt',
      passed: conservationViolations.length === 0 && sinkEncapsulationOk,
      detail:
        conservationViolations.length === 0 && sinkEncapsulationOk
          ? `计算节点与结束节点封装体量严格守恒（含边路由过滤验证）。`
          : `计算或封装体量存在偏差（请先消除前向实线环路）。`,
    },
    {
      id: 'inv-termination',
      title: '状态机追踪必然终止（含回环/自环有界展开）',
      leanTheorem: 'theorem trace_always_terminates',
      passed: nonTerminatingCount === 0,
      detail:
        forwardCycles.length > 0
          ? `存在 ${forwardCycles.length} 处未标记反馈的前向环，可能引起状态流转语义歧义。`
          : traceScanSkipped
            ? `前向 DAG 无环，结构上满足有限步终止（超大规模图 ${segments.length} 字段已跳过逐条状态机展开）。`
            : detectedCycles.length > 0
              ? `检测到 ${detectedCycles.length} 组状态反馈回环，全部 ${segments.length} 条追踪路径在有限步内安全收敛。`
              : `无环前向流，全部 ${segments.length} 条追踪路径在有限步内完整到达终点。`,
    },
    {
      id: 'inv-visual-homomorphism',
      title: '视觉投影同态无冲突（线型绑定语义 · 粒子绑定追踪）',
      leanTheorem: 'theorem visual_projection_never_collides',
      passed: homomorphismOk,
      detail: homomorphismOk
        ? `实线+实心光珠（前向）与虚线+空心环珠（反馈）严格正交，零视觉混淆。`
        : `检测到视觉投影存在状态重叠。`,
    },
    {
      id: 'inv-domain-hierarchy',
      title: '层次化域嵌套无环性与标识唯一性',
      leanTheorem: 'theorem checkGroupHierarchyAcyclic_iff',
      passed: domainHierarchyOk,
      detail: !domainHierarchyOk
        ? `检测到 ${groupCycleCount} 处父子嵌套循环与 ${duplicateGroupEntries.length} 处重复域 ID，破坏层次化域树结构。`
        : siblingOverlapCount > 0 || foreignIntrusionCount > 0
          ? `${groups.length} 个域层次无环；存在 ${siblingOverlapCount} 处同级域重叠与 ${foreignIntrusionCount} 处边界交叉建议（可一键自动布局）。`
          : overlapScanSkipped || intrusionScanSkipped
            ? `${groups.length} 个域层次无环；超大规模图（${nodes.length} 节点 / ${groups.length} 域）已跳过全量边界视觉碰撞扫描。`
            : `${groups.length} 个域边界满足层次树无环、同级互斥无重叠且非成员节点完全隔离。`,
    },
    {
      id: 'inv-abstract-homomorphism',
      title: '抽象域流前向无环一致性',
      leanTheorem: 'theorem checkDomainEdgesAcyclic_iff',
      passed: domainForwardCycleCount === 0,
      detail:
        domainForwardCycleCount === 0
          ? abstractDomainEdges.length > 0
            ? `全部 ${abstractDomainEdges.length} 条由上至下抽象域间连线满足无环同态约束。`
            : `当前架构由底层具象信息流直接驱动并满足跨周期无环约束。`
          : `检测到 ${domainForwardCycleCount} 条抽象域间前向环路，需转为虚线反馈流。`,
    },
  ];

  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const hasBlockingErrors = diagnostics.some((d) => d.severity === 'error');

  return {
    allPassed: checks.every((c) => c.passed) && !hasBlockingErrors,
    nodeCount: nodes.length,
    edgeCount: edges.length,
    segmentCount: segments.length,
    detectedCycles,
    checks,
    diagnostics,
    nodeEvaluations,
    computeMs: Math.round((t1 - t0) * 100) / 100,
  };
}

/**
 * Computes collapsed subsystem boundary proxies so users can black-box huge groups
 * into single composite blocks on the infinite blueprint canvas.
 */
export interface CollapsedSubsystemView {
  visibleNodes: CanvasNode[];
  visibleEdges: CanvasEdge[];
  collapsedGroups: Array<{
    group: CanvasGroup;
    proxyNodeId: string;
    x: number;
    y: number;
    width: number;
    height: number;
    memberCount: number;
    segmentCount: number;
  }>;
  hiddenNodeToGroupId: Map<string, string>;
}

export function buildCollapsedView(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  segments: InfoSegment[],
  groups: CanvasGroup[]
): CollapsedSubsystemView {
  const groupMap = buildFirstMap(groups);
  // Only top-most collapsed ancestor produces a visible capsule; nested collapsed groups stay inside it
  const hasCollapsedAncestor = (g: CanvasGroup): boolean => {
    let curr = g.parentGroupId ? groupMap.get(g.parentGroupId) : undefined;
    const seen = new Set<string>([g.id]);
    while (curr) {
      if (curr.collapsed) return true;
      if (seen.has(curr.id)) break;
      seen.add(curr.id);
      curr = curr.parentGroupId ? groupMap.get(curr.parentGroupId) : undefined;
    }
    return false;
  };

  const topCollapsedList = groups.filter((g) => g.collapsed && !hasCollapsedAncestor(g));
  if (topCollapsedList.length === 0) {
    return {
      visibleNodes: nodes,
      visibleEdges: edges,
      collapsedGroups: [],
      hiddenNodeToGroupId: new Map(),
    };
  }

  const nodeMap = buildFirstMap(nodes);
  const hiddenNodeToGroupId = new Map<string, string>();
  const hiddenChildGroupToTopGroupId = new Map<string, string>();
  const collapsedGroups: CollapsedSubsystemView['collapsedGroups'] = [];
  const segCountByNode = new Map<string, number>();
  for (const s of segments) {
    segCountByNode.set(s.originNodeId, (segCountByNode.get(s.originNodeId) ?? 0) + 1);
  }

  for (const g of topCollapsedList) {
    const sub = collectGroupSubtreeIds(g.id, groups);
    for (const childGid of sub.groupIds) {
      if (childGid !== g.id) hiddenChildGroupToTopGroupId.set(childGid, g.id);
    }

    const members = [...sub.nodeIds]
      .map((id) => nodeMap.get(id))
      .filter((n): n is CanvasNode => Boolean(n));

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let segCount = 0;

    for (const m of members) {
      hiddenNodeToGroupId.set(m.id, g.id);
      minX = Math.min(minX, m.x);
      minY = Math.min(minY, m.y);
      maxX = Math.max(maxX, m.x);
      maxY = Math.max(maxY, m.y);
      segCount += segCountByNode.get(m.id) ?? 0;
    }

    const cx =
      g.x !== undefined
        ? g.x
        : members.length > 0
          ? Math.round((minX + maxX) / 2)
          : 0;
    const cy =
      g.y !== undefined
        ? g.y
        : members.length > 0
          ? Math.round((minY + maxY) / 2)
          : 0;

    collapsedGroups.push({
      group: g,
      proxyNodeId: `group-proxy-${g.id}`,
      x: cx,
      y: cy,
      width: 236,
      height: 76,
      memberCount: members.length,
      segmentCount: segCount,
    });
  }

  const visibleNodes = nodes.filter((n) => !hiddenNodeToGroupId.has(n.id));
  const proxyMap = new Map(collapsedGroups.map((cg) => [cg.group.id, cg.proxyNodeId]));

  // Deduplicate boundary edges between visible nodes, expanded groups, and collapsed subsystem proxies
  const groupedEdgeByKey = new Map<string, CanvasEdge>();
  const visibleEdges: CanvasEdge[] = [];

  for (const e of edges) {
    const srcGrp =
      hiddenNodeToGroupId.get(e.sourceId) ??
      (proxyMap.has(e.sourceId)
        ? e.sourceId
        : hiddenChildGroupToTopGroupId.get(e.sourceId));
    const dstGrp =
      hiddenNodeToGroupId.get(e.targetId) ??
      (proxyMap.has(e.targetId)
        ? e.targetId
        : hiddenChildGroupToTopGroupId.get(e.targetId));

    // Internal edges inside the same collapsed domain are hidden inside the black box
    if (srcGrp && srcGrp === dstGrp) continue;

    const mappedSrc = srcGrp ? proxyMap.get(srcGrp)! : e.sourceId;
    const mappedDst = dstGrp ? proxyMap.get(dstGrp)! : e.targetId;
    const dedupeKey = `${mappedSrc}->${mappedDst}:${e.isFeedback ? 'fb' : 'fw'}`;

    if (srcGrp || dstGrp) {
      const existing = groupedEdgeByKey.get(dedupeKey);
      if (existing) {
        if (!existing.collapsedSourceEdgeIds) {
          existing.collapsedSourceEdgeIds = [e.id];
        } else {
          existing.collapsedSourceEdgeIds.push(e.id);
        }
        continue;
      }
      const proxyEdge: CanvasEdge = {
        ...e,
        id:
          e.isAbstractDomainFlow || groupMap.has(e.sourceId) || groupMap.has(e.targetId)
            ? e.id
            : `proxy-${dedupeKey}`,
        sourceId: mappedSrc,
        targetId: mappedDst,
        collapsedSourceEdgeIds: [e.id],
      };
      groupedEdgeByKey.set(dedupeKey, proxyEdge);
      visibleEdges.push(proxyEdge);
    } else {
      visibleEdges.push(e);
    }
  }

  return {
    visibleNodes,
    visibleEdges,
    collapsedGroups,
    hiddenNodeToGroupId,
  };
}

/**
 * Pure stateless diagnostic edge fix transformer shared between browser store actions
 * and headless MCP / API mutation pipelines.
 */
export function applyDiagnosticEdgeFix(
  edges: CanvasEdge[],
  kind: DiagnosticFixKind,
  edgeId: string
): CanvasEdge[] {
  if (kind === 'convert_edge_to_feedback') {
    return edges.map((e) =>
      e.id === edgeId
        ? {
            ...e,
            isFeedback: true,
            label: e.label?.replace(/\[.*?\]/g, '').trim() || '状态反馈',
          }
        : e
    );
  }
  if (kind === 'delete_edge') {
    return edges.filter((e) => e.id !== edgeId);
  }
  if (kind === 'clear_edge_filter') {
    return edges.map((e) =>
      e.id === edgeId
        ? {
            ...e,
            blockedSegmentIds: undefined,
            allowedSegmentIds: undefined,
            label: e.label?.replace(/\[.*?\]/g, '').trim() || undefined,
          }
        : e
    );
  }
  return edges;
}


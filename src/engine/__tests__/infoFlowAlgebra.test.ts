import {describe, expect, it} from 'vitest';
import {GRAPH_PRESETS, generateIndustrial10kPreset} from '../../data/presets';
import type {CanvasEdge, CanvasGroup, CanvasNode, InfoSegment} from '../../types/canvas';
import {
  buildCollapsedView,
  collectGroupSubtreeIds,
  edgeAllowsSegment,
  evaluateGraphAlgebra,
  traceSegmentLifecycle,
  verifyFrameworkInvariants,
  wouldCreateForwardCycle,
} from '../infoFlowAlgebra';
import {
  computeAllNodeFootprints,
  computeExportNodeAttachmentLayout,
} from '../visualFootprint';
import {LEAN4_FORMAL_SPEC} from '../../formal/lean4Spec';
import {
  LEAN_SYMBOL_LINE_RANGES,
  findLeanSymbolLineRangeInSpec,
} from '../../formal/leanTheoremRefs';

function makeNode(
  id: string,
  role: CanvasNode['role'],
  x = 0,
  y = 0,
  name = id
): CanvasNode {
  return {
    id,
    name,
    shape: role === 'source' ? 'circle' : role === 'compute' ? 'diamond' : 'square',
    role,
    x,
    y,
    width: 80,
    height: 80,
    labelSide: 'right',
    barSide: 'right',
  };
}

function makeSegment(
  id: string,
  originNodeId: string,
  length: number,
  fillColor: string,
  fieldKey = id
): InfoSegment {
  return {
    id,
    originNodeId,
    name: `字段 ${fieldKey}`,
    shortLabel: fieldKey.toUpperCase(),
    fieldKey,
    fieldType: 'Payload',
    length,
    fillColor,
    borderColor: '#1e293b',
  };
}

describe('infoFlowAlgebra formal verification engine', () => {
  it('verifies base preset passes all 10 invariants and preserves exact conservation', () => {
    const base = GRAPH_PRESETS[0];
    const report = verifyFrameworkInvariants(base.nodes, base.edges, base.segments, base.groups);

    expect(report.allPassed).toBe(true);
    expect(report.checks).toHaveLength(10);
    expect(report.checks.every((c) => c.passed)).toBe(true);
    expect(report.diagnostics.filter((d) => d.severity === 'error')).toHaveLength(0);

    // Base model: A (168) + B (108) -> C (own 44) -> D (encapsulates 320, own 0)
    expect(report.nodeEvaluations['node-c'].totalOutputLength).toBe(168 + 108 + 44);
    expect(report.nodeEvaluations['node-d'].ownSegments).toHaveLength(0);
    expect(report.nodeEvaluations['node-d'].totalOutputLength).toBe(320);
  });

  it('rejects forward cycles while converging deterministically on dashed feedback loops', () => {
    const nodes = [
      makeNode('s', 'source', 0, 0, 'S'),
      makeNode('c1', 'compute', 120, 0, 'C1'),
      makeNode('c2', 'compute', 240, 0, 'C2'),
      makeNode('d', 'sink', 360, 0, 'D'),
    ];
    const segments = [makeSegment('seg-1', 's', 80, '#2563eb', 'k1')];

    // Illegal forward cycle C2 -> C1
    const illegalEdges: CanvasEdge[] = [
      {id: 'e1', sourceId: 's', targetId: 'c1', isFeedback: false},
      {id: 'e2', sourceId: 'c1', targetId: 'c2', isFeedback: false},
      {id: 'e3', sourceId: 'c2', targetId: 'c1', isFeedback: false},
      {id: 'e4', sourceId: 'c2', targetId: 'd', isFeedback: false},
    ];
    const illegalReport = verifyFrameworkInvariants(nodes, illegalEdges, segments);
    expect(illegalReport.allPassed).toBe(false);
    expect(illegalReport.diagnostics.some((d) => d.code === 'ERR_FORWARD_CYCLE')).toBe(true);
    expect(illegalReport.checks.find((c) => c.id === 'inv-forward-dag')?.passed).toBe(false);

    // Convert closing edge to legal dashed feedback
    const legalEdges: CanvasEdge[] = illegalEdges.map((e) =>
      e.id === 'e3' ? {...e, isFeedback: true} : e
    );
    const legalReport = verifyFrameworkInvariants(nodes, legalEdges, segments);
    expect(legalReport.allPassed).toBe(true);

    const trace = traceSegmentLifecycle('seg-1', nodes, legalEdges, segments);
    expect(trace).not.toBeNull();
    expect(trace!.hasCycle).toBe(true);
    expect(trace!.reachesSink).toBe(true);
    expect(trace!.cycleTargets).toContain('c1');
    expect(trace!.steps.some((s) => s.action === 'cycle_reentry')).toBe(true);
  });

  it('enforces role boundaries: Sink zero-own / no-forward-out and Source no-forward-in', () => {
    const nodes = [
      makeNode('s', 'source', 0, 0, 'Src'),
      makeNode('c', 'compute', 120, 0, 'Comp'),
      makeNode('d', 'sink', 240, 0, 'Sink'),
    ];
    const edges: CanvasEdge[] = [
      {id: 'e1', sourceId: 's', targetId: 'c', isFeedback: false},
      {id: 'e2', sourceId: 'c', targetId: 'd', isFeedback: false},
      {id: 'e3', sourceId: 'd', targetId: 'c', isFeedback: false}, // Sink emits forward
      {id: 'e4', sourceId: 'c', targetId: 's', isFeedback: false}, // Source receives forward
    ];
    const segments = [
      makeSegment('seg-s', 's', 60, '#10b981', 'ok'),
      makeSegment('seg-d', 'd', 40, '#ef4444', 'bad_sink_own'), // Sink owns segment
    ];

    const report = verifyFrameworkInvariants(nodes, edges, segments);
    const codes = new Set(report.diagnostics.map((d) => d.code));
    expect(codes.has('ERR_SINK_OWNS_SEGMENT')).toBe(true);
    expect(codes.has('ERR_SINK_EMITS_FORWARD')).toBe(true);
    expect(codes.has('ERR_SOURCE_RECEIVES_FORWARD')).toBe(true);
    expect(report.checks.find((c) => c.id === 'inv-sink-zero')?.passed).toBe(false);
  });

  it('detects forward cycles across nodes, domains, and mixed domain-node paths', () => {
    const nodes = [
      makeNode('n1', 'source', 0, 0, 'N1'),
      makeNode('n2', 'compute', 160, 0, 'N2'),
      makeNode('n3', 'sink', 320, 0, 'N3'),
    ];
    const groups: CanvasGroup[] = [
      {id: 'g1', title: 'Domain 1', nodeIds: ['n1']},
      {id: 'g2', title: 'Domain 2', nodeIds: ['n2']},
    ];
    const mixedEdges: CanvasEdge[] = [
      // Mixed forward path: g1 -> n2 -> g2
      {id: 'e-g1-n2', sourceId: 'g1', targetId: 'n2', isFeedback: false, isAbstractDomainFlow: true},
      {id: 'e-n2-g2', sourceId: 'n2', targetId: 'g2', isFeedback: false, isAbstractDomainFlow: true},
    ];

    // Closing g2 -> g1 would create a mixed domain-node cycle
    expect(wouldCreateForwardCycle(nodes, mixedEdges, 'g2', 'g1', groups)).toBe(true);
    // Reverse closing n2 -> g1 would also close g1 -> n2 -> g1
    expect(wouldCreateForwardCycle(nodes, mixedEdges, 'n2', 'g1', groups)).toBe(true);
    // Forward extension g2 -> n3 stays acyclic
    expect(wouldCreateForwardCycle(nodes, mixedEdges, 'g2', 'n3', groups)).toBe(false);

    // Verify full invariant report catches mixed domain-node cycle when added
    const cyclicEdges: CanvasEdge[] = [
      ...mixedEdges,
      {id: 'e-g2-g1', sourceId: 'g2', targetId: 'g1', isFeedback: false, isAbstractDomainFlow: true},
    ];
    const report = verifyFrameworkInvariants(nodes, cyclicEdges, [], groups);
    expect(report.diagnostics.some((d) => d.code === 'ERR_DOMAIN_EDGE_CYCLE')).toBe(true);
    expect(report.checks.find((c) => c.id === 'inv-abstract-homomorphism')?.passed).toBe(false);
  });

  it('applies blockedSegmentIds and legacy allowedSegmentIds filters and flags empty payload / dead refs', () => {
    const nodes = [
      makeNode('s1', 'source', 0, 0, 'S1'),
      makeNode('c1', 'compute', 120, 0, 'C1'),
      makeNode('d1', 'sink', 240, 0, 'D1'),
      makeNode('d2', 'sink', 240, 120, 'D2'),
    ];
    const segments = [
      makeSegment('seg-a', 's1', 50, '#3b82f6', 'alpha'),
      makeSegment('seg-b', 's1', 70, '#f59e0b', 'beta'),
    ];
    const edges: CanvasEdge[] = [
      {id: 'e-s1-c1', sourceId: 's1', targetId: 'c1', isFeedback: false},
      {
        id: 'e-c1-d1',
        sourceId: 'c1',
        targetId: 'd1',
        isFeedback: false,
        blockedSegmentIds: ['seg-b'], // only seg-a passes
      },
      {
        id: 'e-c1-d2',
        sourceId: 'c1',
        targetId: 'd2',
        isFeedback: false,
        allowedSegmentIds: ['seg-b'], // legacy allowlist: only seg-b passes
      },
    ];

    expect(edgeAllowsSegment(edges[1], 'seg-a')).toBe(true);
    expect(edgeAllowsSegment(edges[1], 'seg-b')).toBe(false);
    expect(edgeAllowsSegment(edges[2], 'seg-a')).toBe(false);
    expect(edgeAllowsSegment(edges[2], 'seg-b')).toBe(true);

    const evals = evaluateGraphAlgebra(nodes, edges, segments);
    expect(evals['d1'].incomingSegments.map((s) => s.id)).toEqual(['seg-a']);
    expect(evals['d1'].totalOutputLength).toBe(50);
    expect(evals['d2'].incomingSegments.map((s) => s.id)).toEqual(['seg-b']);
    expect(evals['d2'].totalOutputLength).toBe(70);

    // Block all segments -> ERR_FILTER_EMPTY_PAYLOAD
    const emptyFilterEdges: CanvasEdge[] = [
      edges[0],
      {...edges[1], blockedSegmentIds: ['seg-a', 'seg-b']},
    ];
    const emptyReport = verifyFrameworkInvariants(nodes, emptyFilterEdges, segments);
    expect(emptyReport.diagnostics.some((d) => d.code === 'ERR_FILTER_EMPTY_PAYLOAD')).toBe(true);
    expect(emptyReport.checks.find((c) => c.id === 'inv-filter-routing')?.passed).toBe(false);

    // Dead segment ID -> ERR_FILTER_DEAD_REF
    const deadRefEdges: CanvasEdge[] = [
      edges[0],
      {...edges[1], blockedSegmentIds: ['nonexistent-seg']},
    ];
    const deadReport = verifyFrameworkInvariants(nodes, deadRefEdges, segments);
    expect(deadReport.diagnostics.some((d) => d.code === 'ERR_FILTER_DEAD_REF')).toBe(true);
  });

  it('bundles collapsed boundary edges and preserves collapsedSourceEdgeIds', () => {
    const nodes = [
      makeNode('s1', 'source', 0, 0, 'S1'),
      makeNode('s2', 'source', 0, 100, 'S2'),
      makeNode('c1', 'compute', 200, 0, 'C1'),
      makeNode('d1', 'sink', 320, 0, 'D1'),
    ];
    const groups: CanvasGroup[] = [
      {
        id: 'grp-in',
        title: 'Input Domain',
        nodeIds: ['s1', 's2'],
        collapsed: true,
        x: 0,
        y: 50,
      },
      {
        id: 'grp-out',
        title: 'Process Domain',
        nodeIds: ['c1'],
        collapsed: true,
        x: 200,
        y: 0,
      },
    ];
    const edges: CanvasEdge[] = [
      {id: 'e1', sourceId: 's1', targetId: 'c1', isFeedback: false},
      {id: 'e2', sourceId: 's2', targetId: 'c1', isFeedback: false},
      {id: 'e3', sourceId: 'c1', targetId: 'd1', isFeedback: false},
    ];

    const collapsed = buildCollapsedView(nodes, edges, [], groups);
    expect(collapsed.collapsedGroups).toHaveLength(2);
    expect(collapsed.visibleNodes.map((n) => n.id)).toEqual(['d1']);

    const bundledEdge = collapsed.visibleEdges.find(
      (e) =>
        e.sourceId === 'group-proxy-grp-in' &&
        e.targetId === 'group-proxy-grp-out'
    );
    expect(bundledEdge).toBeDefined();
    expect(bundledEdge!.id).toBe('proxy-group-proxy-grp-in->group-proxy-grp-out:fw');
    expect(bundledEdge!.collapsedSourceEdgeIds).toEqual(['e1', 'e2']);
  });

  it('explicitly discloses skipped deep scans on large graphs (>400 nodes) while remaining fast', () => {
    const nodes: CanvasNode[] = [];
    const groups: CanvasGroup[] = [];
    for (let i = 0; i < 420; i++) {
      const id = `n-${i}`;
      nodes.push(makeNode(id, i === 419 ? 'sink' : 'compute', i * 20, 0));
      if (i < 205) {
        groups.push({id: `g-${i}`, title: `G${i}`, nodeIds: [id]});
      }
    }
    const report = verifyFrameworkInvariants(nodes, [], [], groups);
    const termCheck = report.checks.find((c) => c.id === 'inv-termination');
    const domCheck = report.checks.find((c) => c.id === 'inv-domain-hierarchy');

    expect(termCheck?.passed).toBe(true);
    expect(termCheck?.detail).toContain('跳过');
    expect(domCheck?.passed).toBe(true);
    expect(domCheck?.detail).toContain('跳过');
  });

  it('collects group subtrees safely even if parentGroupId contains a cycle', () => {
    const groups: CanvasGroup[] = [
      {id: 'ga', title: 'A', nodeIds: ['n1'], parentGroupId: 'gb'},
      {id: 'gb', title: 'B', nodeIds: ['n2'], parentGroupId: 'ga'},
    ];
    const sub = collectGroupSubtreeIds('ga', groups);
    expect(sub.groupIds).toEqual(new Set(['ga', 'gb']));
    expect(sub.nodeIds).toEqual(new Set(['n1', 'n2']));
  });

  it('renders standalone Sinks cleanly without falling back to an unrelated compute node', () => {
    const nodes = [
      makeNode('s1', 'source', 0, 0, 'SourceA'),
      makeNode('c1', 'compute', 150, 0, 'UnrelatedCompute'),
      makeNode('d1', 'sink', 300, 120, 'DirectSink'),
    ];
    const edges: CanvasEdge[] = [
      {id: 'e-s1-c1', sourceId: 's1', targetId: 'c1', isFeedback: false},
      {id: 'e-s1-d1', sourceId: 's1', targetId: 'd1', isFeedback: false},
    ];
    const segments = [makeSegment('seg-1', 's1', 96, '#8b5cf6', 'payload')];
    const evals = evaluateGraphAlgebra(nodes, edges, segments);

    const footprints = computeAllNodeFootprints(nodes, edges, evals, 'table');
    expect(footprints.get('d1')?.totalWidth).toBeGreaterThan(200);

    const sinkExport = computeExportNodeAttachmentLayout(nodes[2], evals['d1'], 'table');
    expect(sinkExport.tableMetrics?.headerTitle).toBe('DirectSink（独立输出边界）');
    expect(sinkExport.tableMetrics?.headerTitle).not.toContain('UnrelatedCompute');
    expect(sinkExport.tableMetrics?.sinkHeaderSubtext).toContain('直接承接 1 字段');
  });

  it('validates the generated industrial 10k preset without invariant failures', () => {
    const preset10k = generateIndustrial10kPreset();
    expect(preset10k.nodes).toHaveLength(10000);
    expect(preset10k.segments).toHaveLength(6000);
    expect(preset10k.groups).toHaveLength(50);

    const report = verifyFrameworkInvariants(
      preset10k.nodes,
      preset10k.edges,
      preset10k.segments,
      preset10k.groups
    );
    expect(report.allPassed).toBe(true);
    expect(report.diagnostics.filter((d) => d.severity === 'error')).toHaveLength(0);
  });

  it('keeps precomputed LEAN_SYMBOL_LINE_RANGES strictly aligned with LEAN4_FORMAL_SPEC', () => {
    for (const [symbol, expectedRange] of Object.entries(LEAN_SYMBOL_LINE_RANGES)) {
      const actual = findLeanSymbolLineRangeInSpec(symbol, LEAN4_FORMAL_SPEC);
      expect(actual).toEqual(expectedRange);
    }
  });
});

import {describe, expect, it} from 'vitest';
import {
  createC4EcommerceFaultyProject,
  createC4EnterpriseCleanProject,
} from '../../data/c4SampleProject';
import {useArchStore} from '../../store/useArchStore';
import type {CanvasEdge, CanvasNode, InfoSegment} from '../../types/canvas';
import {
  buildDomainHeaderRects,
  buildEdgeRoutingContext,
  computeAdaptiveBezierControlPoints,
  prepareExportEdgesWithMinimalClearance,
  projectAngleToNodeBoundary,
  resolveNonOverlappingEdgeLabels,
  resolvePointToNodeBoundaryPort,
  sampleEdgeGeometry,
  samplePreviewEdgeGeometry,
  segmentIntersectsRect,
} from '../edgeGeometry';
import {
  computeElkLayout,
  computeOrderPreservingExportLayout,
} from '../elkLayout';
import {
  computeGroupBoundsMap,
  evaluateGraphAlgebra,
  isEdgeFeedback,
  traceSegmentLifecycle,
  verifyFrameworkInvariants,
} from '../infoFlowAlgebra';
import {computeTraceFocusedLayout} from '../traceLayout';
import {
  computeAllNodeFootprints,
  computeExportNodeAttachmentLayout,
  computeNodeVisualFootprint,
  getNodeAttachmentZoneRect,
} from '../visualFootprint';

function makeNode(
  id: string,
  role: CanvasNode['role'],
  x: number,
  y: number,
  barSide: 'left' | 'right' = 'right'
): CanvasNode {
  return {
    id,
    name: `Node-${id}`,
    shape: role === 'source' ? 'circle' : role === 'compute' ? 'diamond' : 'square',
    role,
    x,
    y,
    width: role === 'compute' ? 102 : 84,
    height: role === 'compute' ? 102 : 84,
    labelSide: barSide,
    barSide,
  };
}

function makeSegment(id: string, originNodeId: string, length = 80): InfoSegment {
  return {
    id,
    originNodeId,
    name: `Seg-${id}`,
    shortLabel: id.toUpperCase(),
    fieldKey: `k_${id}`,
    fieldType: 'Payload',
    length,
    fillColor: '#2563eb',
    borderColor: '#1e40af',
  };
}

describe('layout and edge routing engine', () => {
  it('supports left and right attachment footprints on compute and sink nodes', () => {
    const computeLeft = makeNode('c1', 'compute', 0, 0, 'left');
    const computeRight = makeNode('c2', 'compute', 0, 0, 'right');
    const sinkLeft = makeNode('d1', 'sink', 0, 200, 'left');
    const segments = [
      makeSegment('s1', 'c1', 90),
      makeSegment('s2', 'c2', 90),
    ];
    const nodes = [computeLeft, computeRight, sinkLeft];
    const edges: CanvasEdge[] = [{id: 'e1', sourceId: 'c1', targetId: 'd1', isFeedback: false}];
    const evals = evaluateGraphAlgebra(nodes, edges, segments);

    const fpLeft = computeNodeVisualFootprint(computeLeft, evals.c1, 'both');
    const fpRight = computeNodeVisualFootprint(computeRight, evals.c2, 'both');
    const fpSinkLeft = computeNodeVisualFootprint(sinkLeft, evals.d1, 'both', evals.c1, undefined, computeLeft);

    expect(fpLeft.attachSide).toBe('left');
    expect(fpLeft.leftExtent).toBeGreaterThan(fpLeft.rightExtent);
    expect(fpRight.attachSide).toBe('right');
    expect(fpRight.rightExtent).toBeGreaterThan(fpRight.leftExtent);
    expect(fpSinkLeft.attachSide).toBe('left');
    expect(fpSinkLeft.leftExtent).toBeGreaterThan(fpSinkLeft.rightExtent);

    const exportLeft = computeExportNodeAttachmentLayout(sinkLeft, evals.d1, 'bars', computeLeft, evals.c1);
    expect(exportLeft.attachSide).toBe('left');

    const zone = getNodeAttachmentZoneRect(computeLeft, fpLeft, 'left');
    expect(zone).not.toBeNull();
    expect(zone!.maxX).toBeLessThan(computeLeft.x);
  });

  it('distributes multi-port anchors, bypasses co-aligned obstacles, and clears left attachments on feedback loops', () => {
    const src = makeNode('src', 'source', 0, 0, 'right');
    const mid = makeNode('mid', 'compute', 0, 220, 'left');
    const dstLeft = makeNode('dstL', 'compute', -220, 220, 'right');
    const dstRight = makeNode('dstR', 'compute', 220, 220, 'right');
    const bot = makeNode('bot', 'sink', 0, 460, 'right');

    const nodes = [src, mid, dstLeft, dstRight, bot];
    const edges: CanvasEdge[] = [
      {id: 'e-src-l', sourceId: 'src', targetId: 'dstL', isFeedback: false},
      {id: 'e-src-m', sourceId: 'src', targetId: 'mid', isFeedback: false},
      {id: 'e-src-r', sourceId: 'src', targetId: 'dstR', isFeedback: false},
      {id: 'e-skip', sourceId: 'src', targetId: 'bot', isFeedback: false}, // Co-aligned over mid
      {id: 'e-m-bot', sourceId: 'mid', targetId: 'bot', isFeedback: false},
      {id: 'e-fb', sourceId: 'mid', targetId: 'src', isFeedback: true},
    ];
    const segments = [makeSegment('s1', 'src', 110), makeSegment('s2', 'mid', 70)];
    const evals = evaluateGraphAlgebra(nodes, edges, segments);
    const footprints = computeAllNodeFootprints(nodes, edges, evals, 'both');
    const endpointMap = new Map(nodes.map((n) => [n.id, n]));

    const routing = buildEdgeRoutingContext(endpointMap, edges, footprints, {
      isFeedbackFn: isEdgeFeedback,
      forceAutoRouting: true,
    });

    // Multi-port spread on src's 4 outgoing forward edges
    const leftSample = sampleEdgeGeometry(src, dstLeft, edges[0], false, 0, 'bezier', true, routing);
    const rightSample = sampleEdgeGeometry(src, dstRight, edges[2], false, 0, 'bezier', true, routing);
    expect(leftSample.anchors.start.x).toBeLessThan(rightSample.anchors.start.x);

    // Co-aligned skip-layer edge src -> bot should route into an outer bypass corridor clear of mid
    const skipBypass = routing.bypassByEdgeId.get('e-skip');
    expect(skipBypass).toBeDefined();
    const skipSample = sampleEdgeGeometry(src, bot, edges[3], false, 0, 'bezier', true, routing);
    const midBox = {
      minX: mid.x - mid.width / 2 + 8,
      maxX: mid.x + mid.width / 2 - 8,
      minY: mid.y - mid.height / 2 + 8,
      maxY: mid.y + mid.height / 2 - 8,
    };
    let hitsMidCore = false;
    for (let i = 1; i < skipSample.points.length; i++) {
      if (
        segmentIntersectsRect(
          skipSample.points[i - 1].x,
          skipSample.points[i - 1].y,
          skipSample.points[i].x,
          skipSample.points[i].y,
          midBox
        )
      ) {
        hitsMidCore = true;
      }
    }
    expect(hitsMidCore).toBe(false);

    // Feedback edge from mid (barSide='left') must detour strictly left of mid's left attachment box
    const midLeftFootprint = footprints.get('mid')!;
    const fbOuterX = routing.feedbackOuterXByEdgeId.get('e-fb')!;
    expect(fbOuterX).toBeLessThan(mid.x - midLeftFootprint.leftExtent);
  });

  it('auto-senses collision-free attachment side in trace view without AABB footprint overlaps', () => {
    const project = createC4EnterpriseCleanProject();
    const trace = traceSegmentLifecycle('ent-seg-jwt', project.nodes, project.edges, project.segments);
    expect(trace).not.toBeNull();

    const overrides = computeTraceFocusedLayout(
      project.nodes,
      project.edges,
      trace!.visitedNodeIds,
      trace!.traversedEdgeIds,
      trace!.segment.originNodeId,
      project.segments,
      'bars'
    );

    const laidOutNodes = project.nodes.map((n) =>
      overrides[n.id] ? {...n, ...overrides[n.id]} : n
    );
    const evals = evaluateGraphAlgebra(laidOutNodes, project.edges, project.segments);
    const footprints = computeAllNodeFootprints(laidOutNodes, project.edges, evals, 'bars');

    // Every visited node must receive an override with explicit barSide
    for (const vid of trace!.visitedNodeIds) {
      expect(overrides[vid]).toBeDefined();
      expect(overrides[vid].barSide === 'left' || overrides[vid].barSide === 'right').toBe(true);
    }

    // Spine nodes that fan out right-side branches should auto-orient left when left avoids branch overlap
    // (ent-envoy -> ent-fraud right branch, ent-order -> ent-pay right branch)
    expect(overrides['ent-envoy']?.barSide).toBe('left');
    expect(overrides['ent-order']?.barSide).toBe('left');

    // Visited nodes must have zero visual footprint AABB collisions
    const visitedNodes = laidOutNodes.filter((n) => trace!.visitedNodeIds.includes(n.id));
    for (let i = 0; i < visitedNodes.length; i++) {
      for (let j = i + 1; j < visitedNodes.length; j++) {
        const a = visitedNodes[i];
        const b = visitedNodes[j];
        const fa = footprints.get(a.id)!;
        const fb = footprints.get(b.id)!;
        const overlapX = a.x - fa.leftExtent < b.x + fb.rightExtent && a.x + fa.rightExtent > b.x - fb.leftExtent;
        const overlapY = a.y - fa.topExtent < b.y + fb.bottomExtent && a.y + fa.bottomExtent > b.y - fb.topExtent;
        expect(overlapX && overlapY).toBe(false);
      }
    }
  });

  it('packs independent sibling domains and same-rank sinks horizontally while preserving top-to-bottom dependency tiers', async () => {
    const project = createC4EnterpriseCleanProject();
    const positions = await computeElkLayout(
      project.nodes,
      project.edges,
      project.groups,
      project.segments,
      'bars'
    );

    const laidOut = project.nodes.map((n) =>
      positions[n.id] ? {...n, ...positions[n.id]} : n
    );
    const byId = new Map(laidOut.map((n) => [n.id, n]));

    // Top-to-bottom dependency invariants along primary pipelines:
    expect(byId.get('ent-web')!.y).toBeLessThan(byId.get('ent-envoy')!.y);
    expect(byId.get('ent-envoy')!.y).toBeLessThan(byId.get('ent-order')!.y);
    expect(byId.get('ent-order')!.y).toBeLessThan(byId.get('ent-kafka')!.y);
    expect(byId.get('ent-kafka')!.y).toBeLessThan(byId.get('ent-pg')!.y);

    // Same-rank sibling subdomains dom-core-order (ent-order/inv/pay) and dom-core-risk (ent-rule/fraud/audit)
    // must be laid out side-by-side horizontally rather than stacked as one vertical column:
    const orderCx = (byId.get('ent-order')!.x + byId.get('ent-inv')!.x + byId.get('ent-pay')!.x) / 3;
    const riskCx = (byId.get('ent-rule')!.x + byId.get('ent-fraud')!.x + byId.get('ent-audit')!.x) / 3;
    expect(Math.abs(orderCx - riskCx)).toBeGreaterThan(280);

    const orderMinY = Math.min(byId.get('ent-order')!.y, byId.get('ent-inv')!.y, byId.get('ent-pay')!.y);
    const riskMinY = Math.min(byId.get('ent-rule')!.y, byId.get('ent-fraud')!.y, byId.get('ent-audit')!.y);
    expect(Math.abs(orderMinY - riskMinY)).toBeLessThan(260);

    // Independent sinks (ent-pg, ent-ck, ent-notify) at bottom tier must be arranged side-by-side horizontally
    const pg = byId.get('ent-pg')!;
    const ck = byId.get('ent-ck')!;
    const notify = byId.get('ent-notify')!;
    expect(Math.abs(pg.y - ck.y)).toBeLessThan(20);
    expect(Math.abs(ck.y - notify.y)).toBeLessThan(20);
    expect(new Set([Math.round(pg.x), Math.round(ck.x), Math.round(notify.x)]).size).toBe(3);

    // Zero footprint collisions across all laid-out nodes
    const evals = evaluateGraphAlgebra(laidOut, project.edges, project.segments);
    const footprints = computeAllNodeFootprints(laidOut, project.edges, evals, 'bars');
    for (let i = 0; i < laidOut.length; i++) {
      for (let j = i + 1; j < laidOut.length; j++) {
        const a = laidOut[i];
        const b = laidOut[j];
        const fa = footprints.get(a.id)!;
        const fb = footprints.get(b.id)!;
        const overlapX = a.x - fa.leftExtent < b.x + fb.rightExtent && a.x + fa.rightExtent > b.x - fb.leftExtent;
        const overlapY = a.y - fa.topExtent < b.y + fb.bottomExtent && a.y + fa.bottomExtent > b.y - fb.topExtent;
        expect(overlapX && overlapY).toBe(false);
      }
    }

    // Global cross-domain alignment: dom-core-order & its sink ent-pg stay on the same side relative to dom-core-risk & ent-notify
    const pgCx = byId.get('ent-pg')!.x;
    const notifyCx = byId.get('ent-notify')!.x;
    expect(Math.sign(orderCx - riskCx)).toBe(Math.sign(pgCx - notifyCx));

    // Monotonic Y progression on every forward edge in laid-out c4-enterprise-clean (no backward U-turn Bezier loops)
    const endpointMap = new Map(laidOut.map((n) => [n.id, n]));
    const routing = buildEdgeRoutingContext(endpointMap, project.edges, footprints, {
      isFeedbackFn: (e) => isEdgeFeedback(e, endpointMap),
      forceAutoRouting: true,
    });
    for (const e of project.edges) {
      const s = endpointMap.get(e.sourceId)!;
      const t = endpointMap.get(e.targetId)!;
      const fb = isEdgeFeedback(e, endpointMap);
      if (fb || s.y > t.y + 20) continue;
      const sampled = sampleEdgeGeometry(s, t, e, false, 0, 'bezier', true, routing);
      for (let i = 1; i < sampled.points.length; i++) {
        expect(sampled.points[i].y).toBeGreaterThanOrEqual(sampled.points[i - 1].y - 0.5);
      }
    }

    // Feedback edge inside dom-core-order (ent-pay -> ent-order) should stay local to its horizontal corridor
    // instead of swinging past the unrelated sibling domain when risk is on the left
    const payNode = byId.get('ent-pay')!;
    const orderNode = byId.get('ent-order')!;
    const payLeftBound = payNode.x - footprints.get('ent-pay')!.leftExtent;
    const orderLeftBound = orderNode.x - footprints.get('ent-order')!.leftExtent;
    const payToOrderFbX = routing.feedbackOuterXByEdgeId.get('ent-fb-pay-order')!;
    expect(Math.abs(payToOrderFbX - Math.min(payLeftBound, orderLeftBound))).toBeLessThan(360);
    expect(payToOrderFbX).toBeGreaterThan(
      Math.max(byId.get('ent-rule')!.x, byId.get('ent-fraud')!.x, byId.get('ent-audit')!.x)
    );
  });

  it('orders same-node incoming ports by approach slope so steep vs flat edges never cross near the target', () => {
    const farTop = makeNode('top', 'source', -60, 0, 'right');
    const nearLeft = makeNode('left', 'compute', -180, 180, 'right');
    const target = makeNode('dst', 'compute', 0, 300, 'right');

    const nodes = [farTop, nearLeft, target];
    const edges: CanvasEdge[] = [
      {id: 'e-top', sourceId: 'top', targetId: 'dst', isFeedback: false},
      {id: 'e-left', sourceId: 'left', targetId: 'dst', isFeedback: false},
    ];
    const endpointMap = new Map(nodes.map((n) => [n.id, n]));
    const routing = buildEdgeRoutingContext(endpointMap, edges, undefined, {
      isFeedbackFn: isEdgeFeedback,
      forceAutoRouting: true,
    });

    const topSample = sampleEdgeGeometry(farTop, target, edges[0], false, 0, 'bezier', true, routing);
    const leftSample = sampleEdgeGeometry(nearLeft, target, edges[1], false, 0, 'bezier', true, routing);

    // nearLeft has flatter negative approach slope (-180/120 = -1.5) vs farTop (-60/300 = -0.2),
    // so nearLeft MUST receive the leftmost port on dst to avoid crossing farTop.
    expect(leftSample.anchors.end.x).toBeLessThan(topSample.anchors.end.x);
  });

  it('reconnectEdge updates endpoints, rejects duplicates, clears bends, and auto-detects feedback cycles', () => {
    useArchStore.getState().openBuiltInTemplate('c4-enterprise-clean');
    const store = useArchStore.getState();

    // Forward edge ent-web -> ent-envoy reconnected to downstream sink ent-pg (no cycle -> forward)
    const okRes = store.reconnectEdge('ent-e-web-envoy', 'target', 'ent-pg');
    expect(okRes).toBe('ok');
    const updated1 = useArchStore.getState().edges.find((e) => e.id === 'ent-e-web-envoy')!;
    expect(updated1.targetId).toBe('ent-pg');
    expect(updated1.isFeedback).toBe(false);

    // Duplicate check: reconnecting ent-e-web-envoy back to existing ent-envoy? Wait: we moved it away, so try ent-e-envoy-order -> ent-fraud (already exists as ent-e-envoy-fraud)
    const dupRes = useArchStore.getState().reconnectEdge('ent-e-envoy-order', 'target', 'ent-fraud');
    expect(dupRes).toBe('duplicate');

    // Cycle check: reconnecting ent-e-envoy-order's source to ent-pg (sink -> compute) auto-marks as feedback!
    const fbRes = useArchStore.getState().reconnectEdge('ent-e-envoy-order', 'source', 'ent-pg');
    expect(fbRes).toBe('ok');
    const updated2 = useArchStore.getState().edges.find((e) => e.id === 'ent-e-envoy-order')!;
    expect(updated2.sourceId).toBe('ent-pg');
    expect(updated2.isFeedback).toBe(true);
  });

  it('breaks faulty forward cycles and preserves intra-role rank hierarchy on c4-ecommerce-faulty', async () => {
    useArchStore.getState().openBuiltInTemplate('c4-ecommerce-faulty');
    const st = useArchStore.getState();

    const positions = await computeElkLayout(
      st.nodes,
      st.edges,
      st.groups,
      st.segments,
      'bars'
    );
    const laidOut = st.nodes.map((n) => (positions[n.id] ? {...n, ...positions[n.id]} : n));
    const byId = new Map(laidOut.map((n) => [n.id, n]));

    // Upstream/downstream pairs must NEVER collapse onto the same horizontal row
    expect(byId.get('c4-gw')!.y).toBeLessThan(byId.get('c4-auth')!.y - 80);
    expect(byId.get('c4-order')!.y).toBeLessThan(byId.get('c4-inv')!.y - 80);
    expect(byId.get('c4-order')!.y).toBeLessThan(byId.get('c4-pay')!.y - 80);
    expect(byId.get('c4-pg')!.y).toBeLessThan(byId.get('c4-ck')!.y - 80);
    expect(byId.get('c4-mq')!.y).toBeLessThan(byId.get('c4-recon')!.y - 80);

    // Orphan node stays to the right of Edge & Auth group so it stays clear of left feedback loop
    expect(byId.get('c4-orphan')!.x).toBeGreaterThan(byId.get('c4-gw')!.x);
  });

  it('computes distance- and offset-adaptive Bezier tension under orthogonal trends without sharp bends', () => {
    const src = makeNode('s', 'compute', 0, 0, 'right');
    const dst = makeNode('t', 'compute', 440, 170, 'right');
    // Forward edge with wide horizontal offset (dx = 440, anchor dy = 68): orthogonal trend dominates
    const {cp1, cp2} = computeAdaptiveBezierControlPoints(
      {x: src.x, y: src.y + src.height / 2},
      {x: dst.x, y: dst.y - dst.height / 2},
      {
        portAxis: 'vertical',
        srcCenter: {x: src.x, y: src.y},
        dstCenter: {x: dst.x, y: dst.y},
      }
    );

    // Control points must lean smoothly along X toward target instead of dropping straight vertically and snapping 90 deg
    expect(cp1.x).toBeGreaterThan(src.x + 40);
    expect(cp2.x).toBeLessThan(dst.x - 40);
    expect(cp1.y).toBeGreaterThan(src.y + src.height / 2);
    expect(cp2.y).toBeLessThan(dst.y - dst.height / 2);

    const edge: CanvasEdge = {id: 'e-ortho', sourceId: 's', targetId: 't', isFeedback: false};
    const sampled = sampleEdgeGeometry(src, dst, edge, false, 0, 'bezier', true);
    // Strict monotonic progression in both X and Y with bounded turning angle per segment (no sharp elbows)
    for (let i = 1; i < sampled.points.length; i++) {
      expect(sampled.points[i].y).toBeGreaterThanOrEqual(sampled.points[i - 1].y - 0.5);
      expect(sampled.points[i].x).toBeGreaterThanOrEqual(sampled.points[i - 1].x - 0.5);
    }
    for (let i = 2; i < sampled.points.length; i++) {
      const a1 = Math.atan2(
        sampled.points[i - 1].y - sampled.points[i - 2].y,
        sampled.points[i - 1].x - sampled.points[i - 2].x
      );
      const a2 = Math.atan2(
        sampled.points[i].y - sampled.points[i - 1].y,
        sampled.points[i].x - sampled.points[i - 1].x
      );
      expect(Math.abs(a2 - a1)).toBeLessThan(0.35);
    }
  });

  it('avoids intermediate node center zones on tight vertical skips, same-row edges, and live previews', () => {
    const src = makeNode('s', 'source', 0, 0, 'right');
    const tightMid = makeNode('midTight', 'compute', 0, 128, 'right');
    const dst = makeNode('t', 'sink', 0, 290, 'right');

    // Same-row horizontal forward edge spanning over an obstacle node in between
    const rowLeft = makeNode('rl', 'compute', -260, 500, 'right');
    const rowObstacle = makeNode('rm', 'compute', 0, 500, 'right');
    const rowRight = makeNode('rr', 'sink', 260, 500, 'right');

    const nodes = [src, tightMid, dst, rowLeft, rowObstacle, rowRight];
    const edges: CanvasEdge[] = [
      {id: 'e-tight-skip', sourceId: 's', targetId: 't', isFeedback: false},
      {id: 'e-same-row', sourceId: 'rl', targetId: 'rr', isFeedback: false},
    ];
    const endpointMap = new Map(nodes.map((n) => [n.id, n]));
    const routing = buildEdgeRoutingContext(endpointMap, edges, undefined, {
      isFeedbackFn: isEdgeFeedback,
      forceAutoRouting: true,
    });

    const tightSample = sampleEdgeGeometry(src, dst, edges[0], false, 0, 'bezier', true, routing);
    const tightCoreBox = {
      minX: tightMid.x - tightMid.width / 2 + 4,
      maxX: tightMid.x + tightMid.width / 2 - 4,
      minY: tightMid.y - tightMid.height / 2 + 4,
      maxY: tightMid.y + tightMid.height / 2 - 4,
    };
    for (let i = 1; i < tightSample.points.length; i++) {
      expect(
        segmentIntersectsRect(
          tightSample.points[i - 1].x,
          tightSample.points[i - 1].y,
          tightSample.points[i].x,
          tightSample.points[i].y,
          tightCoreBox
        )
      ).toBe(false);
    }

    const rowSample = sampleEdgeGeometry(rowLeft, rowRight, edges[1], false, 0, 'bezier', true, routing);
    const rowCoreBox = {
      minX: rowObstacle.x - rowObstacle.width / 2 + 4,
      maxX: rowObstacle.x + rowObstacle.width / 2 - 4,
      minY: rowObstacle.y - rowObstacle.height / 2 + 4,
      maxY: rowObstacle.y + rowObstacle.height / 2 - 4,
    };
    for (let i = 1; i < rowSample.points.length; i++) {
      expect(
        segmentIntersectsRect(
          rowSample.points[i - 1].x,
          rowSample.points[i - 1].y,
          rowSample.points[i].x,
          rowSample.points[i].y,
          rowCoreBox
        )
      ).toBe(false);
    }

    // Live connect/reconnect preview must also clear tightMid's center zone
    const previewSample = samplePreviewEdgeGeometry(
      src,
      dst,
      {id: '__preview__', sourceId: 's', targetId: 't', isFeedback: false},
      false,
      0,
      'bezier',
      endpointMap
    );
    for (let i = 1; i < previewSample.points.length; i++) {
      expect(
        segmentIntersectsRect(
          previewSample.points[i - 1].x,
          previewSample.points[i - 1].y,
          previewSample.points[i].x,
          previewSample.points[i].y,
          tightCoreBox
        )
      ).toBe(false);
    }
  });

  it('keeps globally smooth turning angles and zero core hits across laid-out clean and faulty C4 projects', async () => {
    const measureCurveSmoothness = async (
      project: ReturnType<typeof createC4EnterpriseCleanProject>
    ) => {
      const positions = await computeElkLayout(
        project.nodes,
        project.edges,
        project.groups,
        project.segments,
        'bars'
      );
      const laidOut = project.nodes.map((n) =>
        positions[n.id] ? {...n, ...positions[n.id]} : n
      );
      const evals = evaluateGraphAlgebra(laidOut, project.edges, project.segments);
      const footprints = computeAllNodeFootprints(laidOut, project.edges, evals, 'bars');
      const endpointMap = new Map(laidOut.map((n) => [n.id, n]));
      const routing = buildEdgeRoutingContext(endpointMap, project.edges, footprints, {
        isFeedbackFn: (e) => isEdgeFeedback(e, endpointMap),
        forceAutoRouting: true,
      });

      let maxTurnDeg = 0;
      let coreHits = 0;
      let fbIdx = 0;
      for (const e of project.edges) {
        const s = endpointMap.get(e.sourceId);
        const t = endpointMap.get(e.targetId);
        if (!s || !t) continue;
        const fb = isEdgeFeedback(e, endpointMap);
        const sampled = sampleEdgeGeometry(
          s,
          t,
          e,
          fb,
          fb ? fbIdx++ : 0,
          'bezier',
          true,
          routing
        );
        const pts = sampled.points;
        for (let i = 1; i + 1 < pts.length; i++) {
          const dx1 = pts[i].x - pts[i - 1].x;
          const dy1 = pts[i].y - pts[i - 1].y;
          const dx2 = pts[i + 1].x - pts[i].x;
          const dy2 = pts[i + 1].y - pts[i].y;
          if (Math.hypot(dx1, dy1) < 0.5 || Math.hypot(dx2, dy2) < 0.5) continue;
          let diff = Math.atan2(dy2, dx2) - Math.atan2(dy1, dx1);
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          maxTurnDeg = Math.max(maxTurnDeg, (Math.abs(diff) * 180) / Math.PI);
        }

        for (const n of laidOut) {
          if (n.id === s.id || n.id === t.id) continue;
          const coreBox = {
            minX: n.x - n.width / 2 + 6,
            maxX: n.x + n.width / 2 - 6,
            minY: n.y - n.height / 2 + 6,
            maxY: n.y + n.height / 2 - 6,
          };
          for (let i = 1; i < pts.length; i++) {
            if (segmentIntersectsRect(pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y, coreBox)) {
              coreHits++;
              break;
            }
          }
        }
      }
      return {maxTurnDeg, coreHits};
    };

    const cleanMetrics = await measureCurveSmoothness(createC4EnterpriseCleanProject());
    expect(cleanMetrics.coreHits).toBe(0);
    expect(cleanMetrics.maxTurnDeg).toBeLessThanOrEqual(16);

    const faultyMetrics = await measureCurveSmoothness(createC4EcommerceFaultyProject());
    expect(faultyMetrics.coreHits).toBe(0);
    expect(faultyMetrics.maxTurnDeg).toBeLessThanOrEqual(18);
  });

  it('translates edge controlPoints when moving single nodes, paired nodes, or group subtrees', () => {
    useArchStore.getState().openBuiltInTemplate('c4-enterprise-clean');
    const st0 = useArchStore.getState();
    const edge = st0.edges.find((e) => e.id === 'ent-e-web-envoy')!;
    const src0 = st0.nodes.find((n) => n.id === edge.sourceId)!;
    const dst0 = st0.nodes.find((n) => n.id === edge.targetId)!;

    // Assign a manual waypoint midway with an offset
    const cp0 = {x: Math.round((src0.x + dst0.x) / 2 + 80), y: Math.round((src0.y + dst0.y) / 2)};
    st0.updateEdge(edge.id, {controlPoints: [cp0]});

    // 1. Both endpoints translate together -> waypoint translates 1:1
    useArchStore.getState().moveNodes({
      [src0.id]: {x: src0.x + 120, y: src0.y - 40},
      [dst0.id]: {x: dst0.x + 120, y: dst0.y - 40},
    });
    const afterPair = useArchStore.getState().edges.find((e) => e.id === edge.id)!;
    expect(afterPair.controlPoints).toEqual([{x: cp0.x + 120, y: cp0.y - 40}]);

    // 2. Single endpoint (target) moves by (+100, +60) -> single waypoint translates by half (+50, +30)
    const dst1 = useArchStore.getState().nodes.find((n) => n.id === dst0.id)!;
    useArchStore.getState().moveNodes({
      [dst1.id]: {x: dst1.x + 100, y: dst1.y + 60},
    });
    const afterSingle = useArchStore.getState().edges.find((e) => e.id === edge.id)!;
    expect(afterSingle.controlPoints).toEqual([{x: cp0.x + 120 + 50, y: cp0.y - 40 + 30}]);

    // 3. Group subtree move translates intra-group edge controlPoints 1:1 and cross-boundary half
    const orderGroup = useArchStore.getState().groups.find((g) => g.nodeIds.includes('ent-order') && g.nodeIds.includes('ent-pay'))!;
    const intraEdge = useArchStore.getState().edges.find(
      (e) => orderGroup.nodeIds.includes(e.sourceId) && orderGroup.nodeIds.includes(e.targetId)
    )!;
    const intraSrc = useArchStore.getState().nodes.find((n) => n.id === intraEdge.sourceId)!;
    const intraDst = useArchStore.getState().nodes.find((n) => n.id === intraEdge.targetId)!;
    const intraCp = {
      x: Math.round((intraSrc.x + intraDst.x) / 2 - 70),
      y: Math.round((intraSrc.y + intraDst.y) / 2),
    };
    useArchStore.getState().updateEdge(intraEdge.id, {controlPoints: [intraCp]});
    useArchStore.getState().moveGroupSubtree(orderGroup.id, 90, -50);
    const afterGroup = useArchStore.getState().edges.find((e) => e.id === intraEdge.id)!;
    expect(afterGroup.controlPoints).toEqual([{x: intraCp.x + 90, y: intraCp.y - 50}]);
  });

  it('places midpoint handleAnchors directly on the sampled spline curve rather than straight chord midpoints', () => {
    const src = makeNode('s', 'source', 0, 0, 'right');
    const dst = makeNode('t', 'sink', 0, 320, 'right');
    const edge: CanvasEdge = {
      id: 'e-manual',
      sourceId: 's',
      targetId: 't',
      isFeedback: false,
      controlPoints: [{x: 200, y: 160}],
    };
    const sampled = sampleEdgeGeometry(src, dst, edge, false, 0, 'bezier', false);
    const midHandles = sampled.handleAnchors.filter((h) => h.kind === 'midpoint');
    expect(midHandles.length).toBe(2);

    for (const h of midHandles) {
      let minDist = Infinity;
      for (const p of sampled.points) {
        minDist = Math.min(minDist, Math.hypot(p.x - h.x, p.y - h.y));
      }
      // On-curve midpoint handle must sit right on the sampled polyline (within rounding <= 2px),
      // whereas the straight chord midpoint between (0, 42) and (200, 160) is ~20px off-curve.
      expect(minDist).toBeLessThanOrEqual(2);
    }
  });

  it('allows dragging endpoint attachments around the same node boundary (left/right/corners) and curves smoothly into the chosen port', () => {
    useArchStore.getState().openBuiltInTemplate('c4-enterprise-clean');
    const st0 = useArchStore.getState();
    const edge = st0.edges.find((e) => e.id === 'ent-e-envoy-order')!;
    const orderNode = st0.nodes.find((n) => n.id === 'ent-order')!;
    const envoyNode = st0.nodes.find((n) => n.id === 'ent-envoy')!;

    // User drags target arrowhead on the SAME node (`ent-order`) to its LEFT vertex (angle = Math.PI)
    const leftPort = resolvePointToNodeBoundaryPort(
      orderNode,
      {x: orderNode.x - orderNode.width * 0.55, y: orderNode.y + 3},
      true
    );
    expect(Math.abs(leftPort.angle - Math.PI)).toBeLessThan(0.01);
    expect(leftPort.point.x).toBeCloseTo(orderNode.x - orderNode.width / 2, 1);
    expect(leftPort.point.y).toBeCloseTo(orderNode.y, 1);

    const statusSame = st0.reconnectEdge(edge.id, 'target', orderNode.id, leftPort.angle);
    expect(statusSame).toBe('ok');

    // User also moves source tail on `ent-envoy` to its RIGHT vertex (angle = 0)
    const rightPort = projectAngleToNodeBoundary(envoyNode, 0);
    expect(rightPort.x).toBeCloseTo(envoyNode.x + envoyNode.width / 2, 1);
    const statusSrc = useArchStore.getState().reconnectEdge(edge.id, 'source', envoyNode.id, 0);
    expect(statusSrc).toBe('ok');

    const updated = useArchStore.getState().edges.find((e) => e.id === edge.id)!;
    expect(updated.sourceId).toBe(envoyNode.id);
    expect(updated.targetId).toBe(orderNode.id);
    expect(updated.isFeedback).toBe(false);
    expect(updated.targetAnchorAngle).toBeCloseTo(Math.PI, 4);
    expect(updated.sourceAnchorAngle).toBeCloseTo(0, 4);

    // Sampled geometry must land at those exact custom ports and approach target from its left side
    const sampled = sampleEdgeGeometry(envoyNode, orderNode, updated, false, 0, 'bezier', false);
    expect(sampled.anchors.start.x).toBeCloseTo(rightPort.x, 1);
    expect(sampled.anchors.end.x).toBeCloseTo(leftPort.point.x, 1);
    expect(sampled.anchors.end.y).toBeCloseTo(leftPort.point.y, 1);
    // Final approaching points should arrive from left of leftPort.point.x (not cutting through diamond interior)
    const prevPt = sampled.points[sampled.points.length - 3];
    expect(prevPt.x).toBeLessThan(leftPort.point.x);

    // Long-span curve tessellation stays dense (~<=18px per segment) so zoomed views show zero faceted corners
    for (let i = 1; i < sampled.points.length; i++) {
      const segLen = Math.hypot(
        sampled.points[i].x - sampled.points[i - 1].x,
        sampled.points[i].y - sampled.points[i - 1].y
      );
      expect(segLen).toBeLessThan(20);
    }
  });

  it('snaps all feedback and self-loop edge anchors flush onto node shapes (0px boundary gap) after auto-layout', async () => {
    const boundaryDist = (n: CanvasNode, p: {x: number; y: number}): number => {
      const dx = Math.abs(p.x - n.x);
      const dy = Math.abs(p.y - n.y);
      const hw = n.width / 2;
      const hh = n.height / 2;
      if (n.shape === 'circle') {
        return Math.abs(Math.hypot(dx, dy) - Math.min(hw, hh));
      }
      if (n.shape === 'diamond') {
        const s = dx / hw + dy / hh;
        return Math.abs(1 - s) * Math.min(hw, hh) * 0.707;
      }
      return Math.min(Math.abs(hw - dx), Math.abs(hh - dy));
    };

    for (const project of [
      createC4EnterpriseCleanProject(),
      createC4EcommerceFaultyProject(),
    ]) {
      const positions = await computeElkLayout(
        project.nodes,
        project.edges,
        project.groups,
        project.segments,
        'bars'
      );
      const laidOut = project.nodes.map((n) =>
        positions[n.id] ? {...n, ...positions[n.id]} : n
      );
      const evals = evaluateGraphAlgebra(laidOut, project.edges, project.segments);
      const footprints = computeAllNodeFootprints(laidOut, project.edges, evals, 'bars');
      const endpointMap = new Map(laidOut.map((n) => [n.id, n]));
      const routing = buildEdgeRoutingContext(endpointMap, project.edges, footprints, {
        isFeedbackFn: (e) => isEdgeFeedback(e, endpointMap),
        forceAutoRouting: true,
      });

      let fbIdx = 0;
      for (const e of project.edges) {
        const s = endpointMap.get(e.sourceId);
        const t = endpointMap.get(e.targetId);
        if (!s || !t) continue;
        const fb = isEdgeFeedback(e, endpointMap);
        if (!fb && s.id !== t.id) continue;
        const sampled = sampleEdgeGeometry(
          s,
          t,
          e,
          fb,
          fb ? fbIdx++ : 0,
          'bezier',
          true,
          routing
        );
        expect(boundaryDist(s, sampled.anchors.start)).toBeLessThan(0.5);
        expect(boundaryDist(t, sampled.anchors.end)).toBeLessThan(0.5);
      }
    }
  });

  it('preserves user node ordering and expands only overlapping unclipped envelopes & domain bounds for print export', async () => {
    const project = createC4EnterpriseCleanProject();
    // Deliberately swap two top-level sibling sources horizontally so user order differs from default ELK order
    const userNodes = project.nodes.map((n) => {
      if (n.id === 'ent-web') return {...n, x: -240, y: -880};
      if (n.id === 'ent-app') return {...n, x: -620, y: -880};
      return n;
    });

    const exportOverrides = await computeOrderPreservingExportLayout(
      userNodes,
      project.edges,
      project.groups,
      project.segments,
      'both',
      {unclipped: true}
    );

    const exportNodes = userNodes.map((n) =>
      exportOverrides[n.id] ? {...n, ...exportOverrides[n.id]} : n
    );
    const expMap = new Map(exportNodes.map((n) => [n.id, n]));

    // User's swapped horizontal order must remain strictly intact (ent-app stays left of ent-web)
    expect(expMap.get('ent-app')!.x).toBeLessThan(expMap.get('ent-web')!.x);

    // Relative vertical upstream->downstream tier order stays intact
    expect(expMap.get('ent-envoy')!.y).toBeLessThan(expMap.get('ent-order')!.y);
    expect(expMap.get('ent-order')!.y).toBeLessThan(expMap.get('ent-pay')!.y);

    // Expanded unclipped node footprints within the same hierarchy scope must not overlap
    const evals = evaluateGraphAlgebra(exportNodes, project.edges, project.segments);
    const footprints = computeAllNodeFootprints(exportNodes, project.edges, evals, 'both', {
      unclipped: true,
    });
    const groupBounds = computeGroupBoundsMap(exportNodes, project.groups, undefined, footprints);

    for (let i = 0; i < exportNodes.length; i++) {
      for (let j = i + 1; j < exportNodes.length; j++) {
        const a = exportNodes[i];
        const b = exportNodes[j];
        const fa = footprints.get(a.id)!;
        const fb = footprints.get(b.id)!;
        const ovX =
          Math.min(a.x + fa.rightExtent, b.x + fb.rightExtent) -
          Math.max(a.x - fa.leftExtent, b.x - fb.leftExtent);
        const ovY =
          Math.min(a.y + fa.bottomExtent, b.y + fb.bottomExtent) -
          Math.max(a.y - fa.topExtent, b.y - fb.topExtent);
        expect(ovX > 0 && ovY > 0).toBe(false);
      }
    }

    // Sibling groups at the same nesting level remain disjoint
    const topGroups = project.groups.filter((g) => !g.parentGroupId);
    for (let i = 0; i < topGroups.length; i++) {
      for (let j = i + 1; j < topGroups.length; j++) {
        const ba = groupBounds.get(topGroups[i].id)!;
        const bb = groupBounds.get(topGroups[j].id)!;
        const ovX = Math.min(ba.maxX, bb.maxX) - Math.max(ba.minX, bb.minX);
        const ovY = Math.min(ba.maxY, bb.maxY) - Math.max(ba.minY, bb.minY);
        expect(ovX > 0 && ovY > 0).toBe(false);
      }
    }
  });

  it('preserves non-colliding user edge routes and minimally clears only wires that pierce expanded tables', () => {
    const src = makeNode('s', 'source', 0, 0, 'right');
    const mid = makeNode('m', 'compute', -120, 210, 'right');
    const dst = makeNode('t', 'sink', 420, 420, 'right');
    const cleanDst = makeNode('c', 'sink', -420, 420, 'left');

    const segs: InfoSegment[] = [
      {
        id: 'seg-1',
        originNodeId: 's',
        name: 'Order Payload',
        shortLabel: 'ORD',
        fieldKey: 'order_payload',
        fieldType: 'json',
        length: 84,
        fillColor: '#2563eb',
        borderColor: '#1d4ed8',
      },
      {
        id: 'seg-2',
        originNodeId: 'm',
        name: 'Risk Verdict',
        shortLabel: 'RSK',
        fieldKey: 'risk_verdict',
        fieldType: 'enum',
        length: 72,
        fillColor: '#16a34a',
        borderColor: '#15803d',
      },
    ];

    // Edge 1 passes cleanly on the far left without touching any expanded table; has custom port & waypoint
    const cleanEdge: CanvasEdge = {
      id: 'e-clean',
      sourceId: 's',
      targetId: 'c',
      isFeedback: false,
      sourceAnchorAngle: Math.PI,
      targetAnchorAngle: -Math.PI / 2,
      controlPoints: [{x: -360, y: 180}],
    };
    // Edge 2 passes straight down-right from s(0,0) to t(420,420), slicing through mid's right-mounted expanded table
    const piercingEdge: CanvasEdge = {
      id: 'e-pierce',
      sourceId: 's',
      targetId: 't',
      isFeedback: false,
      sourceAnchorAngle: Math.PI / 2,
      targetAnchorAngle: -Math.PI / 2,
    };
    const feedEdge: CanvasEdge = {
      id: 'e-feed',
      sourceId: 's',
      targetId: 'm',
      isFeedback: false,
    };

    const origNodes = [src, mid, dst, cleanDst];
    // Simulate cleanDst nudged slightly left (-40px) during local expansion
    const exportNodes = origNodes.map((n) => (n.id === 'c' ? {...n, x: n.x - 40} : n));
    const edges = [cleanEdge, piercingEdge, feedEdge];
    const evals = evaluateGraphAlgebra(exportNodes, edges, segs);

    const prepared = prepareExportEdgesWithMinimalClearance(origNodes, exportNodes, edges, {
      displayMode: 'both',
      routingMode: 'bezier',
      evaluations: evals,
      unclipped: true,
      preserveUserRoutes: true,
    });

    const outClean = prepared.find((e) => e.id === 'e-clean')!;
    const outPierce = prepared.find((e) => e.id === 'e-pierce')!;

    // Clean wire preserves its exact endpoint angles and proportionally translated waypoint (-20px) with zero extra loops
    expect(outClean.sourceAnchorAngle).toBe(Math.PI);
    expect(outClean.targetAnchorAngle).toBe(-Math.PI / 2);
    expect(outClean.controlPoints).toEqual([{x: -380, y: 180}]);

    // Piercing wire keeps its pinned endpoint angles and gains minimal local clearance outside mid's expanded table
    expect(outPierce.sourceAnchorAngle).toBe(Math.PI / 2);
    expect(outPierce.targetAnchorAngle).toBe(-Math.PI / 2);
    const fps = computeAllNodeFootprints(exportNodes, prepared, evals, 'both', {unclipped: true});
    const midAttRect = getNodeAttachmentZoneRect(mid, fps.get(mid.id)!)!;
    const ctx = buildEdgeRoutingContext(exportNodes, prepared, fps, {
      forceAutoRouting: false,
      preserveUserRoutes: true,
    });
    const sampledPierce = sampleEdgeGeometry(src, dst, outPierce, false, 0, 'bezier', false, ctx);
    for (let i = 1; i < sampledPierce.points.length; i++) {
      expect(
        segmentIntersectsRect(
          sampledPierce.points[i - 1].x,
          sampledPierce.points[i - 1].y,
          sampledPierce.points[i].x,
          sampledPierce.points[i].y,
          midAttRect
        )
      ).toBe(false);
    }
  });

  it('routes complex multi-domain export diagrams without spiral loops, off-sheet detours, or foreign table hits', async () => {
    for (const project of [createC4EnterpriseCleanProject(), createC4EcommerceFaultyProject()]) {
      for (const routingMode of ['bezier', 'orthogonal'] as const) {
        const pos = await computeOrderPreservingExportLayout(
          project.nodes,
          project.edges,
          project.groups,
          project.segments,
          'both',
          {unclipped: true}
        );
        const exportNodes = project.nodes.map((n) => (pos[n.id] ? {...n, ...pos[n.id]} : n));
        const exportMap = new Map(exportNodes.map((n) => [n.id, n]));
        const evals = evaluateGraphAlgebra(exportNodes, project.edges, project.segments);

        const prepared = prepareExportEdgesWithMinimalClearance(
          project.nodes,
          exportNodes,
          project.edges,
          {
            displayMode: 'both',
            routingMode,
            evaluations: evals,
            unclipped: true,
            preserveUserRoutes: true,
            isFeedbackFn: (e) => isEdgeFeedback(e, exportMap),
          }
        );

        const fps = computeAllNodeFootprints(exportNodes, prepared, evals, 'both', {
          unclipped: true,
        });
        const ctx = buildEdgeRoutingContext(exportMap, prepared, fps, {
          isFeedbackFn: (e) => isEdgeFeedback(e, exportMap),
          preserveUserRoutes: true,
        });

        let fbIdx = 0;
        for (const edge of prepared) {
          const src = exportMap.get(edge.sourceId);
          const dst = exportMap.get(edge.targetId);
          if (!src || !dst) continue;
          const fb = isEdgeFeedback(edge, exportMap);
          const sampled = sampleEdgeGeometry(
            src,
            dst,
            edge,
            fb,
            fb ? fbIdx++ : 0,
            routingMode,
            false,
            ctx
          );

          // 1. Bounded arc-to-chord ratio (no 2.2x off-sheet detours or figure-8 spirals)
          const chord = Math.hypot(
            sampled.anchors.end.x - sampled.anchors.start.x,
            sampled.anchors.end.y - sampled.anchors.start.y
          );
          if (chord > 60) {
            expect(sampled.totalLength / chord).toBeLessThan(routingMode === 'bezier' ? 2.0 : 3.0);
          }

          // 2. Vertical travel monotonicity when |end.y - start.y| > 80 (no Z-folds / spiral hooks)
          const dyTotal = sampled.anchors.end.y - sampled.anchors.start.y;
          if (Math.abs(dyTotal) > 80) {
            const goingDown = dyTotal > 0;
            let maxReverse = 0;
            for (let i = 1; i < sampled.points.length; i++) {
              const stepDy = sampled.points[i].y - sampled.points[i - 1].y;
              if (goingDown && stepDy < -4) maxReverse += -stepDy;
              if (!goingDown && stepDy > 4) maxReverse += stepDy;
            }
            expect(maxReverse).toBeLessThan(24);
          }

          // 3. Zero intersections with foreign node cores or foreign expanded tables in bezier mode
          if (routingMode === 'bezier') {
            for (const other of exportNodes) {
              if (other.id === src.id || other.id === dst.id) continue;
              const core = {
                minX: other.x - other.width / 2 - 2,
                maxX: other.x + other.width / 2 + 2,
                minY: other.y - other.height / 2 - 2,
                maxY: other.y + other.height / 2 + 2,
              };
              const att = getNodeAttachmentZoneRect(other, fps.get(other.id)!);
              for (let i = 1; i < sampled.points.length; i++) {
                const a = sampled.points[i - 1];
                const b = sampled.points[i];
                expect(segmentIntersectsRect(a.x, a.y, b.x, b.y, core)).toBe(false);
                if (att) {
                  expect(segmentIntersectsRect(a.x, a.y, b.x, b.y, att)).toBe(false);
                }
              }
            }
          }
        }
      }
    }
  });

  it('prevents endpoint crowding, opposed table-column drift, and excessive crossings on post-auto-layout both-mode export', async () => {
    const boundaryGap = (node: CanvasNode, pt: {x: number; y: number}): number => {
      const dx = pt.x - node.x;
      const dy = pt.y - node.y;
      const hw = node.width / 2;
      const hh = node.height / 2;
      if (node.shape === 'circle') {
        return Math.abs(Math.hypot(dx, dy) - Math.min(hw, hh));
      }
      if (node.shape === 'diamond') {
        const k = Math.abs(dx) / hw + Math.abs(dy) / hh;
        return Math.abs(1 - 1 / Math.max(1e-6, k)) * Math.hypot(dx, dy);
      }
      return Math.min(Math.abs(Math.abs(dx) - hw), Math.abs(Math.abs(dy) - hh));
    };

    const segsCross = (
      a1: {x: number; y: number},
      a2: {x: number; y: number},
      b1: {x: number; y: number},
      b2: {x: number; y: number}
    ): boolean => {
      if (
        Math.max(a1.x, a2.x) < Math.min(b1.x, b2.x) ||
        Math.max(b1.x, b2.x) < Math.min(a1.x, a2.x) ||
        Math.max(a1.y, a2.y) < Math.min(b1.y, b2.y) ||
        Math.max(b1.y, b2.y) < Math.min(a1.y, a2.y)
      ) {
        return false;
      }
      const ccw = (p1: {x: number; y: number}, p2: {x: number; y: number}, p3: {x: number; y: number}) =>
        (p2.x - p1.x) * (p3.y - p1.y) - (p2.y - p1.y) * (p3.x - p1.x);
      const d1 = ccw(a1, a2, b1);
      const d2 = ccw(a1, a2, b2);
      const d3 = ccw(b1, b2, a1);
      const d4 = ccw(b1, b2, a2);
      return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
    };

    for (const [name, project] of [
      ['faulty', createC4EcommerceFaultyProject()],
      ['clean', createC4EnterpriseCleanProject()],
    ] as const) {
      const autoPos = await computeElkLayout(
        project.nodes,
        project.edges,
        project.groups,
        project.segments,
        'bars'
      );
      const autoNodes = project.nodes.map((n) => (autoPos[n.id] ? {...n, ...autoPos[n.id]} : n));
      const expPos = await computeOrderPreservingExportLayout(
        autoNodes,
        project.edges,
        project.groups,
        project.segments,
        'both',
        {unclipped: true}
      );
      const expNodes = autoNodes.map((n) => (expPos[n.id] ? {...n, ...expPos[n.id]} : n));
      const expMap = new Map(expNodes.map((n) => [n.id, n]));
      const evals = evaluateGraphAlgebra(expNodes, project.edges, project.segments);

      const prepared = prepareExportEdgesWithMinimalClearance(
        autoNodes,
        expNodes,
        project.edges,
        {
          displayMode: 'both',
          routingMode: 'bezier',
          evaluations: evals,
          unclipped: true,
          preserveUserRoutes: true,
          isFeedbackFn: (e) => isEdgeFeedback(e, expMap),
        }
      );

      const fps = computeAllNodeFootprints(expNodes, prepared, evals, 'both', {
        unclipped: true,
      });
      const ctx = buildEdgeRoutingContext(expMap, prepared, fps, {
        isFeedbackFn: (e) => isEdgeFeedback(e, expMap),
        preserveUserRoutes: true,
      });

      const anchorsByNode = new Map<string, Array<{edgeId: string; x: number; y: number}>>();
      const sampledEdges: Array<{
        id: string;
        points: Array<{x: number; y: number}>;
      }> = [];

      let fbIdx = 0;
      for (const edge of prepared) {
        const src = expMap.get(edge.sourceId);
        const dst = expMap.get(edge.targetId);
        if (!src || !dst) continue;
        const fb = isEdgeFeedback(edge, expMap);
        const s = sampleEdgeGeometry(src, dst, edge, fb, fb ? fbIdx++ : 0, 'bezier', false, ctx);
        sampledEdges.push({id: edge.id, points: s.points});

        expect(boundaryGap(src, s.anchors.start)).toBeLessThan(0.5);
        expect(boundaryGap(dst, s.anchors.end)).toBeLessThan(0.5);

        const sList = anchorsByNode.get(src.id) ?? [];
        sList.push({edgeId: edge.id, x: s.anchors.start.x, y: s.anchors.start.y});
        anchorsByNode.set(src.id, sList);

        if (dst.id !== src.id) {
          const dList = anchorsByNode.get(dst.id) ?? [];
          dList.push({edgeId: edge.id, x: s.anchors.end.x, y: s.anchors.end.y});
          anchorsByNode.set(dst.id, dList);
        }
      }

      for (const [, pts] of anchorsByNode) {
        for (let i = 0; i < pts.length; i++) {
          for (let j = i + 1; j < pts.length; j++) {
            expect(Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y)).toBeGreaterThanOrEqual(12);
          }
        }
      }

      let crossingPairs = 0;
      let doubleCrossingPairs = 0;
      for (let i = 0; i < sampledEdges.length; i++) {
        for (let j = i + 1; j < sampledEdges.length; j++) {
          const A = sampledEdges[i].points;
          const B = sampledEdges[j].points;
          let pairCrossCount = 0;
          let minMid = Infinity;
          let cMinX = Infinity, cMaxX = -Infinity, cMinY = Infinity, cMaxY = -Infinity;
          let closeMidCount = 0;
          const aStart = A[0];
          const aEnd = A[A.length - 1];
          const bStart = B[0];
          const bEnd = B[B.length - 1];
          for (let ai = 1; ai < A.length - 1; ai++) {
            const ma = {x: (A[ai].x + A[ai + 1].x) / 2, y: (A[ai].y + A[ai + 1].y) / 2};
            const nearA =
              Math.hypot(ma.x - aStart.x, ma.y - aStart.y) < 26 ||
              Math.hypot(ma.x - aEnd.x, ma.y - aEnd.y) < 26;
            let segMin = Infinity;
            for (let bi = 1; bi < B.length - 1; bi++) {
              if (segsCross(A[ai], A[ai + 1], B[bi], B[bi + 1])) {
                pairCrossCount++;
              }
              if (!nearA) {
                const mb = {x: (B[bi].x + B[bi + 1].x) / 2, y: (B[bi].y + B[bi + 1].y) / 2};
                const nearB =
                  Math.hypot(mb.x - bStart.x, mb.y - bStart.y) < 26 ||
                  Math.hypot(mb.x - bEnd.x, mb.y - bEnd.y) < 26;
                if (!nearB) {
                  segMin = Math.min(segMin, Math.hypot(ma.x - mb.x, ma.y - mb.y));
                }
              }
            }
            if (segMin < minMid) minMid = segMin;
            if (segMin < 13) {
              closeMidCount++;
              if (ma.x < cMinX) cMinX = ma.x;
              if (ma.x > cMaxX) cMaxX = ma.x;
              if (ma.y < cMinY) cMinY = ma.y;
              if (ma.y > cMaxY) cMaxY = ma.y;
            }
          }
          if (pairCrossCount > 0) crossingPairs++;
          if (pairCrossCount >= 2) doubleCrossingPairs++;
          if (pairCrossCount === 0) {
            expect(minMid).toBeGreaterThanOrEqual(4.0);
          } else {
            const mergeSpan = closeMidCount > 0 ? Math.hypot(cMaxX - cMinX, cMaxY - cMinY) : 0;
            expect(mergeSpan).toBeLessThan(145);
          }
        }
      }
      expect(doubleCrossingPairs).toBe(0);
      expect(crossingPairs).toBeLessThanOrEqual(name === 'faulty' ? 4 : 6);

      if (name === 'faulty') {
        const mq = expMap.get('c4-mq')!;
        const recon = expMap.get('c4-recon')!;
        expect(Math.abs(mq.x - recon.x)).toBeLessThanOrEqual(240);
      }
    }
  }, 15000);

  it('minimizes top-row crossings by placing ent-partner rightmost with right barSide and separates Envoy/Flink feedback ports', async () => {
    const project = createC4EnterpriseCleanProject();
    const positions = await computeElkLayout(
      project.nodes,
      project.edges,
      project.groups,
      project.segments,
      'bars'
    );
    const laidOut = project.nodes.map((n) => (positions[n.id] ? {...n, ...positions[n.id]} : n));
    const byId = new Map(laidOut.map((n) => [n.id, n]));

    const web = byId.get('ent-web')!;
    const app = byId.get('ent-app')!;
    const partner = byId.get('ent-partner')!;
    expect(partner.x).toBeGreaterThan(web.x);
    expect(partner.x).toBeGreaterThan(app.x);
    expect(partner.barSide).toBe('right');

    const evals = evaluateGraphAlgebra(laidOut, project.edges, project.segments);
    const footprints = computeAllNodeFootprints(laidOut, project.edges, evals, 'bars');
    const routing = buildEdgeRoutingContext(byId, project.edges, footprints, {
      isFeedbackFn: (e) => isEdgeFeedback(e, byId),
      forceAutoRouting: true,
    });

    const sampleById = (edgeId: string, fbIdx = 0) => {
      const edge = project.edges.find((e) => e.id === edgeId)!;
      const src = byId.get(edge.sourceId)!;
      const dst = byId.get(edge.targetId)!;
      const fb = isEdgeFeedback(edge, byId);
      return sampleEdgeGeometry(src, dst, edge, fb, fb ? fbIdx : 0, 'bezier', true, routing);
    };

    const fbFraudEnvoy = sampleById('ent-fb-fraud-envoy', 0);
    const webToEnvoy = sampleById('ent-e-web-envoy');
    expect(fbFraudEnvoy.anchors.end.x).toBeLessThan(webToEnvoy.anchors.end.x);

    const fbFlinkFraud = sampleById('ent-fb-flink-fraud', 1);
    const flinkToNotify = sampleById('ent-e-flink-notify');
    expect(fbFlinkFraud.anchors.start.x).toBeLessThan(flinkToNotify.anchors.start.x);
  });

  it('places edge labels without colliding against expanded domain headers or peer edge labels', async () => {
    const project = createC4EnterpriseCleanProject();
    const positions = await computeElkLayout(
      project.nodes,
      project.edges,
      project.groups,
      project.segments,
      'bars'
    );
    const laidOut = project.nodes.map((n) => (positions[n.id] ? {...n, ...positions[n.id]} : n));
    const byId = new Map(laidOut.map((n) => [n.id, n]));
    const evals = evaluateGraphAlgebra(laidOut, project.edges, project.segments);
    const footprints = computeAllNodeFootprints(laidOut, project.edges, evals, 'bars');
    const groupBounds = computeGroupBoundsMap(laidOut, project.groups, undefined, footprints);
    const domainHeaderRects = buildDomainHeaderRects(project.groups, groupBounds);

    const routing = buildEdgeRoutingContext(byId, project.edges, footprints, {
      isFeedbackFn: (e) => isEdgeFeedback(e, byId),
      forceAutoRouting: true,
      domainHeaderRects,
    });

    const allSampled = project.edges.map((edge, idx) => {
      const src = byId.get(edge.sourceId)!;
      const dst = byId.get(edge.targetId)!;
      const fb = isEdgeFeedback(edge, byId);
      return sampleEdgeGeometry(src, dst, edge, fb, fb ? idx : 0, 'bezier', true, routing);
    });

    const labelInputs = allSampled
      .filter((s) => Boolean(s.edge.label?.trim()))
      .map((s) => ({
        id: s.edge.id,
        text: s.edge.label!,
        sampled: s,
      }));

    const obstacleRects = [
      ...domainHeaderRects,
      ...laidOut.map((n) => {
        const fp = footprints.get(n.id)!;
        return {
          minX: n.x - fp.leftExtent - 4,
          maxX: n.x + fp.rightExtent + 4,
          minY: n.y - fp.topExtent - 4,
          maxY: n.y + fp.bottomExtent + 4,
        };
      }),
    ];

    const resolved = resolveNonOverlappingEdgeLabels(labelInputs, obstacleRects, allSampled);
    const estimateWidth = (text: string) => {
      let u = 0;
      for (let i = 0; i < text.length; i++) u += text.charCodeAt(i) > 255 ? 1.02 : 0.62;
      return Math.max(24, Math.ceil(u * 11)) + 8;
    };

    const placedBoxes = labelInputs.map((item) => {
      const pos = resolved.get(item.id)!;
      expect(pos).toBeDefined();
      const hw = estimateWidth(item.text) / 2;
      const hh = 9;
      return {
        id: item.id,
        minX: pos.x - hw,
        maxX: pos.x + hw,
        minY: pos.y - hh,
        maxY: pos.y + hh,
      };
    });

    for (const box of placedBoxes) {
      for (const hdr of domainHeaderRects) {
        const overlap =
          box.minX < hdr.maxX && box.maxX > hdr.minX && box.minY < hdr.maxY && box.maxY > hdr.minY;
        expect(overlap).toBe(false);
      }
    }

    for (let i = 0; i < placedBoxes.length; i++) {
      for (let j = i + 1; j < placedBoxes.length; j++) {
        const a = placedBoxes[i];
        const b = placedBoxes[j];
        const overlap =
          a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
        expect(overlap).toBe(false);
      }
    }
  });

  it('loads rust-ownership-memory dual-diagram template with zero invariant violations, separated Stack/Heap vs Ownership flows, and Move blocking', () => {
    useArchStore.getState().openBuiltInTemplate('rust-ownership-memory');
    const st = useArchStore.getState();
    const report = verifyFrameworkInvariants(st.nodes, st.edges, st.segments, st.groups, 'bars');
    expect(report.allPassed).toBe(true);
    expect(report.diagnostics).toHaveLength(0);

    // Diagram 1 (Left): Stack pop sink vs Heap persistent sink
    const stackPopIds =
      report.nodeEvaluations['sh-stack-pop-sink']?.incomingSegments.map((s) => s.id) ?? [];
    expect(stackPopIds).toEqual(
      expect.arrayContaining(['seg-sh-fixed', 'seg-sh-lifo', 'seg-sh-ptr', 'seg-sh-fastread', 'seg-sh-hopread'])
    );
    expect(stackPopIds).not.toContain('seg-sh-heapdata');

    const heapPersistIds =
      report.nodeEvaluations['sh-heap-persist-sink']?.incomingSegments.map((s) => s.id) ?? [];
    expect(heapPersistIds).toEqual(expect.arrayContaining(['seg-sh-heapdata', 'seg-sh-allocmeta']));
    expect(heapPersistIds).not.toContain('seg-sh-fixed');

    // Diagram 2 (Right): Ownership Move blocking & unique Heap Free
    const afterMoveIds =
      report.nodeEvaluations['own-after-move']?.incomingSegments.map((s) => s.id) ?? [];
    expect(afterMoveIds).toEqual(['seg-own-copy']);
    expect(afterMoveIds).not.toContain('seg-own-s1');
    expect(afterMoveIds).not.toContain('seg-own-heap');

    const ownPopSinkIds =
      report.nodeEvaluations['own-stack-pop-sink']?.incomingSegments.map((s) => s.id) ?? [];
    expect(ownPopSinkIds).toEqual(expect.arrayContaining(['seg-own-copy', 'seg-own-ref']));
    expect(ownPopSinkIds).not.toContain('seg-own-heap');

    const ownFreeSinkIds =
      report.nodeEvaluations['own-heap-free-sink']?.incomingSegments.map((s) => s.id) ?? [];
    expect(ownFreeSinkIds).toEqual(
      expect.arrayContaining(['seg-own-s1', 'seg-own-heap', 'seg-own-drop'])
    );
  });
});





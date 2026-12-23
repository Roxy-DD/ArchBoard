import type {
  BackgroundMode,
  CanvasEdge,
  CanvasGroup,
  CanvasNode,
  CanvasPoint,
  EdgeRoutingMode,
  ExportPresentationMode,
  InfoSegment,
  NodeEvaluation,
  NodeRole,
  NodeShape,
  ThemeMode,
  VerificationReport,
  VisualEdgeProjection,
} from '../types/canvas';
import {
  buildDomainHeaderRects,
  buildEdgeRoutingContext,
  rectsOverlap,
  resolveNonOverlappingEdgeLabels,
  sampleEdgeGeometry,
  segmentsCrossProperly,
  type EdgeGeomEndpoint,
  type EdgeLabelCandidateInput,
  type EdgeRoutingContext,
  type SampledEdgeGeometry,
} from './edgeGeometry';
import {
  buildCollapsedView,
  computeGroupBoundsMap,
  isEdgeFeedback,
  projectVisualEdge,
} from './infoFlowAlgebra';
import {
  computeAllNodeFootprints,
  computeExportNodeAttachmentLayout,
  type ExportNodeAttachmentLayout,
  type NodeVisualFootprint,
  type WorldRect,
} from './visualFootprint';

export interface BlueprintVisualExportOptions {
  projectName: string;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  segments: InfoSegment[];
  groups: CanvasGroup[];
  report: VerificationReport;
  themeMode: ThemeMode;
  backgroundMode?: BackgroundMode;
  edgeRoutingMode: EdgeRoutingMode;
  displayMode?: ExportPresentationMode;
  unclipped?: boolean;
  preserveUserRoutes?: boolean;
  showGroups?: boolean;
  animated?: boolean;
  highlightedEdgeIds?: Set<string>;
  highlightedNodeIds?: Set<string>;
  activeAccentColor?: string;
}

export interface ExportScene {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
  collapsed: ReturnType<typeof buildCollapsedView>;
  groupBounds: Map<
    string,
    ReturnType<typeof computeGroupBoundsMap> extends Map<string, infer V> ? V : never
  >;
  domainHeaderRects: WorldRect[];
  footprints: Map<string, NodeVisualFootprint>;
  endpointMap: Map<string, EdgeGeomEndpoint>;
  upstreamComputeBySinkId: Map<string, CanvasNode>;
  attachmentLayouts: Map<string, ExportNodeAttachmentLayout>;
  routingContext: EdgeRoutingContext;
}

export interface AttachmentAnchorCoords {
  attLeftX: number;
  attRightX: number;
  stackTopY: number;
}

export interface ResolvedNodeLabelCoords extends AttachmentAnchorCoords {
  tickX1: number;
  tickX2: number;
  labelX: number;
  labelY: number;
  labelAnchor: 'start' | 'end' | 'middle';
}

export interface SceneSampledEdge {
  e: CanvasEdge;
  src: EdgeGeomEndpoint;
  dst: EdgeGeomEndpoint;
  fb: boolean;
  fbIdx: number;
  proj: VisualEdgeProjection;
  zRank: number;
  sampled: SampledEdgeGeometry;
}

export interface SceneIrArrowhead {
  tip: CanvasPoint;
  leftWing: CanvasPoint;
  rightWing: CanvasPoint;
}

export interface SceneIrGroup {
  id: string;
  title: string;
  depth: number;
  minX: number;
  minY: number;
  width: number;
  height: number;
  dashedPattern: 'major' | 'minor';
  strokeWidth: number;
}

export interface SceneIrCollapsedCapsule {
  groupId: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  memberCount: number;
  segmentCount: number;
}

export interface SceneIrEdge {
  id: string;
  sourceId: string;
  targetId: string;
  isAbstractDomainFlow: boolean;
  projection: VisualEdgeProjection;
  points: CanvasPoint[];
  svgPathD: string;
  strokeWidth: number;
  opacity: number;
  casingOpacity: number;
  arrowhead: SceneIrArrowhead | null;
  label: {x: number; y: number; text: string} | null;
}

export interface SceneIrNode {
  id: string;
  name: string;
  role: NodeRole;
  shape: NodeShape;
  x: number;
  y: number;
  width: number;
  height: number;
  isHighlighted: boolean;
  isDimmed: boolean;
  evaluation?: NodeEvaluation;
  upstreamCompute?: CanvasNode;
  upstreamEvaluation?: NodeEvaluation;
  attachment?: ExportNodeAttachmentLayout;
  labelCoords?: ResolvedNodeLabelCoords;
}

export interface SceneRenderIR {
  bounds: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    width: number;
    height: number;
  };
  sheetHeader: {
    title: string;
    subtitle: string;
  };
  themeMode: ThemeMode;
  backgroundMode: BackgroundMode;
  displayMode: ExportPresentationMode;
  edgeRoutingMode: EdgeRoutingMode;
  animated: boolean;
  hasActiveHighlight: boolean;
  activeAccentColor: string;
  groups: SceneIrGroup[];
  collapsedCapsules: SceneIrCollapsedCapsule[];
  edges: SceneIrEdge[];
  nodes: SceneIrNode[];
  metrics: {
    nodeCount: number;
    edgeCount: number;
    segmentCount: number;
    crossingPairCount: number;
    labelOverlapCount: number;
    maxEdgePoints: number;
  };
  /** Internal scene object retained for legacy callers */
  _scene: ExportScene;
}

export function buildExportScene(opts: BlueprintVisualExportOptions): ExportScene {
  const {nodes, edges, segments, groups} = opts;
  const exportMode: ExportPresentationMode = opts.displayMode ?? 'bars';
  const unclipped = opts.unclipped ?? true;

  const collapsed = buildCollapsedView(nodes, edges, segments, groups);
  const footprints = computeAllNodeFootprints(
    nodes,
    edges,
    opts.report.nodeEvaluations,
    exportMode,
    {unclipped}
  );
  const groupBounds = computeGroupBoundsMap(nodes, groups, undefined, footprints);
  const endpointMap = new Map<string, EdgeGeomEndpoint>();

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const upstreamComputeBySinkId = new Map<string, CanvasNode>();
  for (const e of edges) {
    if (e.isFeedback || e.isAbstractDomainFlow) continue;
    const src = nodeMap.get(e.sourceId);
    const dst = nodeMap.get(e.targetId);
    if (src?.role === 'compute' && dst?.role === 'sink' && !upstreamComputeBySinkId.has(dst.id)) {
      upstreamComputeBySinkId.set(dst.id, src);
    }
  }

  const attachmentLayouts = new Map<string, ExportNodeAttachmentLayout>();

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const includeRect = (x0: number, y0: number, x1: number, y1: number) => {
    minX = Math.min(minX, x0);
    minY = Math.min(minY, y0);
    maxX = Math.max(maxX, x1);
    maxY = Math.max(maxY, y1);
  };

  for (const n of collapsed.visibleNodes) {
    endpointMap.set(n.id, n);
    const evalNode = opts.report.nodeEvaluations[n.id];
    const upComp = n.role === 'sink' ? upstreamComputeBySinkId.get(n.id) : undefined;
    const upEval = upComp ? opts.report.nodeEvaluations[upComp.id] : undefined;
    const att = computeExportNodeAttachmentLayout(n, evalNode, exportMode, upComp, upEval);
    attachmentLayouts.set(n.id, att);

    const fp = footprints.get(n.id);
    const le = fp?.leftExtent ?? n.width / 2 + 120;
    const re = fp?.rightExtent ?? n.width / 2 + 220;
    const te = fp?.topExtent ?? n.height / 2 + 48;
    const be = fp?.bottomExtent ?? n.height / 2 + 48;
    includeRect(n.x - le - 28, n.y - te - 28, n.x + re + 28, n.y + be + 28);
  }
  for (const cg of collapsed.collapsedGroups) {
    endpointMap.set(cg.proxyNodeId, {
      id: cg.proxyNodeId,
      x: cg.x,
      y: cg.y,
      width: cg.width,
      height: cg.height,
      shape: 'square',
      role: 'compute',
    });
    includeRect(
      cg.x - cg.width / 2 - 40,
      cg.y - cg.height / 2 - 40,
      cg.x + cg.width / 2 + 40,
      cg.y + cg.height / 2 + 40
    );
  }
  for (const g of groups) {
    if (g.collapsed) continue;
    const b = groupBounds.get(g.id);
    if (!b) continue;
    endpointMap.set(g.id, {
      id: g.id,
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      shape: 'square',
      role: 'compute',
    });
    includeRect(b.minX - 44, b.minY - 44, b.maxX + 44, b.maxY + 44);
  }

  const domainHeaderRects =
    opts.showGroups === false ? [] : buildDomainHeaderRects(groups, groupBounds);

  const routingContext = buildEdgeRoutingContext(
    endpointMap,
    collapsed.visibleEdges,
    footprints,
    {
      isFeedbackFn: isEdgeFeedback,
      forceAutoRouting: false,
      preserveUserRoutes: opts.preserveUserRoutes,
      domainHeaderRects,
    }
  );

  if (!Number.isFinite(minX)) {
    minX = -400;
    minY = -300;
    maxX = 400;
    maxY = 300;
  }

  for (const route of routingContext.bypassByEdgeId.values()) {
    minX = Math.min(minX, route.bypassX - 48);
    maxX = Math.max(maxX, route.bypassX + 48);
  }
  for (const outerX of routingContext.feedbackOuterXByEdgeId.values()) {
    minX = Math.min(minX, outerX - 52);
  }
  for (const upInfo of routingContext.upwardOuterXByEdgeId.values()) {
    minX = Math.min(minX, upInfo.x - 52);
    maxX = Math.max(maxX, upInfo.x + 52);
  }

  minX -= 120;
  minY -= 76;
  maxX += 120;
  maxY += 64;

  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(400, Math.round(maxX - minX)),
    height: Math.max(300, Math.round(maxY - minY)),
    collapsed,
    groupBounds,
    domainHeaderRects,
    footprints,
    endpointMap,
    upstreamComputeBySinkId,
    attachmentLayouts,
    routingContext,
  };
}

export function measureBlueprintExportSize(
  opts: BlueprintVisualExportOptions
): {width: number; height: number} {
  const s = buildExportScene(opts);
  return {width: s.width, height: s.height};
}

export function resolveNodeLabelAndStackCoords(
  dn: CanvasNode,
  att: ExportNodeAttachmentLayout
): ResolvedNodeLabelCoords {
  if (att.isVerticalLabel) {
    const labelX = dn.x;
    const labelY =
      dn.labelSide === 'top' ? dn.y - dn.height / 2 - 16 : dn.y + dn.height / 2 + 24;
    const tickX1 =
      att.attachSide === 'left' ? dn.x - dn.width / 2 - 8 : dn.x + dn.width / 2 + 8;
    const tickX2 = att.attachSide === 'left' ? tickX1 - 8 : tickX1 + 8;
    const attLeftX =
      att.attachSide === 'left'
        ? tickX2 - 8 - att.combinedWidth
        : tickX2 + 8;
    return {
      tickX1,
      tickX2,
      labelX,
      labelY,
      labelAnchor: 'middle',
      attLeftX,
      attRightX: attLeftX + att.combinedWidth,
      stackTopY: dn.y - att.combinedHeight / 2,
    };
  }

  if (att.attachSide === 'left') {
    const tickX2 = dn.x - dn.width / 2 - 10;
    const tickX1 = tickX2 - 10;
    const labelX = tickX1 - 8;
    const attRightX = labelX - att.labelWidth - 14;
    return {
      tickX1,
      tickX2,
      labelX,
      labelY: dn.y + 4.5,
      labelAnchor: 'end',
      attLeftX: attRightX - att.combinedWidth,
      attRightX,
      stackTopY: dn.y - att.combinedHeight / 2,
    };
  }

  const tickX1 = dn.x + dn.width / 2 + 10;
  const tickX2 = tickX1 + 10;
  const labelX = tickX2 + 8;
  const attLeftX = labelX + att.labelWidth + 14;
  return {
    tickX1,
    tickX2,
    labelX,
    labelY: dn.y + 4.5,
    labelAnchor: 'start',
    attLeftX,
    attRightX: attLeftX + att.combinedWidth,
    stackTopY: dn.y - att.combinedHeight / 2,
  };
}

export function getExportModeSummaryText(
  mode: ExportPresentationMode,
  routing: EdgeRoutingMode
): string {
  const modeLabel =
    mode === 'both'
      ? 'BARS + FULL TABLES'
      : mode === 'table'
        ? 'FULL UNROLLED TABLES'
        : 'DETAILED PROPORTIONAL BARS';
  const routeLabel = routing === 'orthogonal' ? 'ORTHOGONAL CAD' : 'SMOOTH BEZIER';
  return `${modeLabel} · ${routeLabel}`;
}

export function prepareSceneSampledEdges(
  scene: ExportScene,
  opts: {
    highlightedEdgeIds: Set<string>;
    highlightedNodeIds: Set<string>;
    activeAccentColor: string;
    edgeRoutingMode: EdgeRoutingMode;
    themeMode: ThemeMode;
    animated: boolean;
  }
): SceneSampledEdge[] {
  const hasActiveHighlight =
    opts.highlightedEdgeIds.size > 0 || opts.highlightedNodeIds.size > 0;
  let fbCounter = 0;

  return scene.collapsed.visibleEdges
    .map((e) => {
      const src = scene.endpointMap.get(e.sourceId);
      const dst = scene.endpointMap.get(e.targetId);
      if (!src || !dst) return null;
      const fb = isEdgeFeedback(e);
      const fbIdx = fb ? fbCounter++ : 0;
      const proj = projectVisualEdge(
        e,
        opts.highlightedEdgeIds,
        hasActiveHighlight,
        opts.animated,
        opts.activeAccentColor,
        undefined,
        undefined,
        opts.themeMode
      );
      const zRank = proj.isDimmed ? 0 : proj.isHighlighted ? 2 : 1;
      return {e, src, dst, fb, fbIdx, proj, zRank};
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x))
    .sort(
      (a, b) =>
        a.zRank - b.zRank ||
        (a.proj.isFeedback ? 0 : 1) - (b.proj.isFeedback ? 0 : 1)
    )
    .map((entry) => ({
      ...entry,
      sampled: sampleEdgeGeometry(
        entry.src,
        entry.dst,
        entry.e,
        entry.fb,
        entry.fbIdx,
        opts.edgeRoutingMode,
        false,
        scene.routingContext
      ),
    }));
}

export function formatExportEdgeLabel(edge: CanvasEdge): string {
  const blockedCount = edge.blockedSegmentIds?.length ?? 0;
  const legacyAllowedCount = edge.allowedSegmentIds?.length ?? 0;
  return [
    edge.label,
    blockedCount > 0
      ? `拦截:${blockedCount}`
      : legacyAllowedCount > 0
        ? `放行:${legacyAllowedCount}`
        : null,
  ]
    .filter(Boolean)
    .join(' ');
}

export function resolveSceneEdgeLabels(
  scene: ExportScene,
  sampledEdges: SceneSampledEdge[]
): Map<string, {x: number; y: number; text: string}> {
  const labelObstacles: WorldRect[] = [...scene.domainHeaderRects];
  for (const dn of scene.collapsed.visibleNodes) {
    const fp = scene.footprints.get(dn.id);
    if (fp) {
      labelObstacles.push({
        minX: dn.x - fp.leftExtent - 4,
        maxX: dn.x + fp.rightExtent + 4,
        minY: dn.y - fp.topExtent - 4,
        maxY: dn.y + fp.bottomExtent + 4,
      });
    } else {
      labelObstacles.push({
        minX: dn.x - dn.width / 2 - 8,
        maxX: dn.x + dn.width / 2 + 8,
        minY: dn.y - dn.height / 2 - 8,
        maxY: dn.y + dn.height / 2 + 8,
      });
    }
  }
  for (const cg of scene.collapsed.collapsedGroups) {
    labelObstacles.push({
      minX: cg.x - cg.width / 2 - 6,
      maxX: cg.x + cg.width / 2 + 6,
      minY: cg.y - cg.height / 2 - 6,
      maxY: cg.y + cg.height / 2 + 6,
    });
  }

  const labelCandidateList: EdgeLabelCandidateInput[] = [];
  const labelTextById = new Map<string, string>();
  const allSampledList: SampledEdgeGeometry[] = sampledEdges.map((x) => x.sampled);

  for (const entry of sampledEdges) {
    if (entry.proj.isDimmed) continue;
    const edgeLblText = formatExportEdgeLabel(entry.e);
    if (edgeLblText) {
      labelTextById.set(entry.e.id, edgeLblText);
      labelCandidateList.push({
        id: entry.e.id,
        text: edgeLblText,
        sampled: entry.sampled,
        priority: entry.zRank * 10 + (entry.proj.isFeedback ? 0 : 2),
        fontSize: 10.5,
      });
    }
  }

  const resolvedPos = resolveNonOverlappingEdgeLabels(
    labelCandidateList,
    labelObstacles,
    allSampledList
  );

  const out = new Map<string, {x: number; y: number; text: string}>();
  for (const entry of sampledEdges) {
    const text = labelTextById.get(entry.e.id);
    if (!text) continue;
    const pos = resolvedPos.get(entry.e.id) ?? {
      x: entry.sampled.labelX,
      y: entry.sampled.labelY - 6,
    };
    out.set(entry.e.id, {x: pos.x, y: pos.y, text});
  }
  return out;
}

export function computeArrowheadGeometry(
  points: CanvasPoint[],
  size: number
): SceneIrArrowhead | null {
  if (points.length < 2) return null;
  const end = points[points.length - 1];
  let prev = points[points.length - 2];
  for (let i = points.length - 2; i >= 0; i--) {
    if (Math.hypot(end.x - points[i].x, end.y - points[i].y) > 2) {
      prev = points[i];
      break;
    }
  }
  const ang = Math.atan2(end.y - prev.y, end.x - prev.x);
  const a1 = ang - Math.PI / 6;
  const a2 = ang + Math.PI / 6;
  return {
    tip: {x: end.x, y: end.y},
    leftWing: {x: end.x - size * Math.cos(a1), y: end.y - size * Math.sin(a1)},
    rightWing: {x: end.x - size * Math.cos(a2), y: end.y - size * Math.sin(a2)},
  };
}

function estimateIrLabelBox(lbl: {x: number; y: number; text: string}): WorldRect {
  let units = 0;
  for (let i = 0; i < lbl.text.length; i++) {
    units += lbl.text.charCodeAt(i) > 255 ? 1.02 : 0.62;
  }
  const hw = Math.max(12, (units * 10.5 + 8) / 2);
  const hh = 10;
  return {
    minX: lbl.x - hw,
    maxX: lbl.x + hw,
    minY: lbl.y - hh,
    maxY: lbl.y + hh,
  };
}

/**
 * Pure-data Scene Render Intermediate Representation (IR) consumed identically by
 * SVG blueprint export, Canvas2D PNG rasterizer, and automated visual regression tests.
 */
export function buildSceneRenderIR(opts: BlueprintVisualExportOptions): SceneRenderIR {
  const {
    projectName,
    groups,
    report,
    themeMode,
    backgroundMode = 'grid',
    edgeRoutingMode,
    displayMode = 'bars',
    showGroups = true,
    animated = false,
    highlightedEdgeIds = new Set<string>(),
    highlightedNodeIds = new Set<string>(),
    activeAccentColor = '#2563eb',
  } = opts;

  const scene = buildExportScene(opts);
  const hasActiveHighlight = highlightedEdgeIds.size > 0 || highlightedNodeIds.size > 0;

  const irGroups: SceneIrGroup[] =
    showGroups && groups.length > 0
      ? groups
          .filter((g) => !g.collapsed && scene.groupBounds.has(g.id))
          .sort(
            (a, b) =>
              (scene.groupBounds.get(a.id)?.depth ?? 0) -
              (scene.groupBounds.get(b.id)?.depth ?? 0)
          )
          .map((g) => {
            const b = scene.groupBounds.get(g.id)!;
            return {
              id: g.id,
              title: g.title,
              depth: b.depth,
              minX: b.minX,
              minY: b.minY,
              width: b.width,
              height: b.height,
              dashedPattern: b.depth === 0 ? 'major' : 'minor',
              strokeWidth: b.depth === 0 ? 1.8 : 1.3,
            };
          })
      : [];

  const sampledEdges = prepareSceneSampledEdges(scene, {
    highlightedEdgeIds,
    highlightedNodeIds,
    activeAccentColor,
    edgeRoutingMode,
    themeMode,
    animated,
  });
  const resolvedLabels = resolveSceneEdgeLabels(scene, sampledEdges);

  const irEdges: SceneIrEdge[] = sampledEdges.map(({e, proj, sampled}) => {
    const strokeWidth = proj.isHighlighted ? 2.6 : e.isAbstractDomainFlow ? 2.2 : 1.75;
    const sz = proj.isHighlighted ? 9 : 7;
    return {
      id: e.id,
      sourceId: e.sourceId,
      targetId: e.targetId,
      isAbstractDomainFlow: Boolean(e.isAbstractDomainFlow),
      projection: proj,
      points: sampled.points,
      svgPathD: sampled.svgPathD,
      strokeWidth,
      opacity: proj.isDimmed ? 0.16 : 0.96,
      casingOpacity: proj.isDimmed ? 0.55 : 0.96,
      arrowhead: computeArrowheadGeometry(sampled.points, sz),
      label: resolvedLabels.get(e.id) ?? null,
    };
  });

  const collapsedCapsules: SceneIrCollapsedCapsule[] = scene.collapsed.collapsedGroups.map(
    (cg) => ({
      groupId: cg.group.id,
      title: cg.group.title,
      x: cg.x,
      y: cg.y,
      width: cg.width,
      height: cg.height,
      memberCount: cg.memberCount,
      segmentCount: cg.segmentCount,
    })
  );

  const irNodes: SceneIrNode[] = scene.collapsed.visibleNodes.map((dn) => {
    const isHighlighted = highlightedNodeIds.has(dn.id);
    const isDimmed = hasActiveHighlight && !isHighlighted;
    const attachment = scene.attachmentLayouts.get(dn.id);
    const evaluation = report.nodeEvaluations[dn.id];
    const upstreamCompute = dn.role === 'sink' ? scene.upstreamComputeBySinkId.get(dn.id) : undefined;
    const upstreamEvaluation = upstreamCompute
      ? report.nodeEvaluations[upstreamCompute.id]
      : undefined;

    return {
      id: dn.id,
      name: dn.name,
      role: dn.role,
      shape: dn.shape,
      x: dn.x,
      y: dn.y,
      width: dn.width,
      height: dn.height,
      isHighlighted,
      isDimmed,
      evaluation,
      upstreamCompute,
      upstreamEvaluation,
      attachment,
      labelCoords: attachment ? resolveNodeLabelAndStackCoords(dn, attachment) : undefined,
    };
  });

  let crossingPairCount = 0;
  let maxEdgePoints = 0;
  for (let i = 0; i < irEdges.length; i++) {
    const ptsA = irEdges[i].points;
    if (ptsA.length > maxEdgePoints) maxEdgePoints = ptsA.length;
    for (let j = i + 1; j < irEdges.length; j++) {
      const a = irEdges[i];
      const b = irEdges[j];
      if (
        a.sourceId === b.sourceId ||
        a.sourceId === b.targetId ||
        a.targetId === b.sourceId ||
        a.targetId === b.targetId
      ) {
        continue;
      }
      const ptsB = b.points;
      let hit = false;
      for (let k = 1; k < ptsA.length && !hit; k++) {
        for (let l = 1; l < ptsB.length; l++) {
          if (segmentsCrossProperly(ptsA[k - 1], ptsA[k], ptsB[l - 1], ptsB[l])) {
            hit = true;
            break;
          }
        }
      }
      if (hit) crossingPairCount++;
    }
  }

  let labelOverlapCount = 0;
  const labelBoxes = irEdges
    .map((e) => (e.label ? estimateIrLabelBox(e.label) : null))
    .filter((b): b is WorldRect => Boolean(b));
  for (let i = 0; i < labelBoxes.length; i++) {
    for (let j = i + 1; j < labelBoxes.length; j++) {
      if (rectsOverlap(labelBoxes[i], labelBoxes[j])) {
        labelOverlapCount++;
      }
    }
    for (const hdr of scene.domainHeaderRects) {
      if (rectsOverlap(labelBoxes[i], hdr)) {
        labelOverlapCount++;
      }
    }
  }

  return {
    bounds: {
      minX: scene.minX,
      minY: scene.minY,
      maxX: scene.maxX,
      maxY: scene.maxY,
      width: scene.width,
      height: scene.height,
    },
    sheetHeader: {
      title: projectName,
      subtitle: `${report.nodeCount} NODES · ${report.edgeCount} EDGES · ${report.segmentCount} FIELDS · ${getExportModeSummaryText(displayMode, edgeRoutingMode)} · ${report.allPassed ? 'FORMALLY VERIFIED' : 'DIAGNOSTICS FLAGGED'}`,
    },
    themeMode,
    backgroundMode,
    displayMode,
    edgeRoutingMode,
    animated,
    hasActiveHighlight,
    activeAccentColor,
    groups: irGroups,
    collapsedCapsules,
    edges: irEdges,
    nodes: irNodes,
    metrics: {
      nodeCount: irNodes.length,
      edgeCount: irEdges.length,
      segmentCount: report.segmentCount,
      crossingPairCount,
      labelOverlapCount,
      maxEdgePoints,
    },
    _scene: scene,
  };
}

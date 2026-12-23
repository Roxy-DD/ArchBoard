import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import * as PIXI from 'pixi.js';
import RBush from 'rbush';
import {
  AlignHorizontalJustifyCenter,
  AlignVerticalJustifyCenter,
  AlertTriangle,
  ArrowLeftRight,
  Box,
  Circle,
  Columns3,
  Diamond,
  Download,
  Expand,
  GitCommitHorizontal,
  Maximize2,
  Minus,
  Plus,
  RotateCcw,
  Spline,
  Square,
  Trash2,
} from 'lucide-react';
import {toast} from 'sonner';
import {
  buildDomainHeaderRects,
  buildEdgeRoutingContext,
  evalPointOnPolylineRaw,
  projectAngleToNodeBoundary,
  resolveNonOverlappingEdgeLabels,
  resolvePointToNodeBoundaryPort,
  sampleAdaptiveCubicBezier,
  sampleEdgeGeometry,
  samplePreviewEdgeGeometry,
  STANDARD_NODE_PORT_ANGLES,
  translatePointArrayWithEndpointDeltas,
  type EdgeGeomEndpoint,
  type EdgeLabelCandidateInput,
  type EdgeRoutingContext,
  type SampledEdgeGeometry,
} from '../../engine/edgeGeometry';
import {
  buildCollapsedView,
  collectGroupSubtreeIds,
  computeGroupBoundsMap,
  isEdgeFeedback,
  projectVisualEdge,
  wouldCreateForwardCycle,
  type ComputedGroupBounds,
} from '../../engine/infoFlowAlgebra';
import {
  computeAllNodeFootprints,
  type NodeVisualFootprint,
  type WorldRect,
} from '../../engine/visualFootprint';
import {useArchStore} from '../../store/useArchStore';
import type {
  CanvasEdge,
  CanvasNode,
  CanvasPoint,
  NodeLayoutOverride,
  ThemeMode,
} from '../../types/canvas';
import {useFlowRuntime} from '../flow/FlowRuntimeContext';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '../ui/ContextMenu';
import {BlueprintNodeAttachment, type ConnectPreviewKind} from './BlueprintNodeAttachment';

type LodTier = 'macro' | 'meso' | 'micro';

interface SpatialItem {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  id: string;
  kind: 'node' | 'collapsedGroup';
}

interface SpatialEdgeItem {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  id: string;
  edge: CanvasEdge;
  feedbackIndex: number;
}

function hexToNum(hex: string, fallback = 0x0f172a): number {
  const clean = hex.trim();
  if (clean.startsWith('#') && (clean.length === 7 || clean.length === 4)) {
    const full =
      clean.length === 4
        ? `#${clean[1]}${clean[1]}${clean[2]}${clean[2]}${clean[3]}${clean[3]}`
        : clean;
    const n = Number.parseInt(full.slice(1), 16);
    return Number.isNaN(n) ? fallback : n;
  }
  return fallback;
}

function getLodTier(zoom: number): LodTier {
  if (zoom < 0.38) return 'macro';
  if (zoom < 0.72) return 'meso';
  return 'micro';
}

function drawSolidPolyline(
  gfx: PIXI.Graphics,
  pts: Array<{x: number; y: number}>,
  width: number,
  color: number,
  alpha: number
) {
  if (pts.length < 2) return;
  gfx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) {
    gfx.lineTo(pts[i].x, pts[i].y);
  }
  gfx.stroke({width, color, alpha, cap: 'round', join: 'round'});
}

function drawDashedPolyline(
  gfx: PIXI.Graphics,
  pts: Array<{x: number; y: number}>,
  width: number,
  color: number,
  alpha: number,
  dashLen = 6,
  gapLen = 5
) {
  if (pts.length < 2) return;
  let drawing = true;
  let remain = dashLen;

  for (let i = 1; i < pts.length; i++) {
    let x0 = pts[i - 1].x;
    let y0 = pts[i - 1].y;
    const x1 = pts[i].x;
    const y1 = pts[i].y;
    let segLen = Math.hypot(x1 - x0, y1 - y0);
    if (segLen < 0.001) continue;
    const ux = (x1 - x0) / segLen;
    const uy = (y1 - y0) / segLen;

    while (segLen > 0.001) {
      const step = Math.min(segLen, remain);
      const nx = x0 + ux * step;
      const ny = y0 + uy * step;
      if (drawing) {
        gfx.moveTo(x0, y0);
        gfx.lineTo(nx, ny);
      }
      x0 = nx;
      y0 = ny;
      segLen -= step;
      remain -= step;
      if (remain <= 0.001) {
        drawing = !drawing;
        remain = drawing ? dashLen : gapLen;
      }
    }
  }
  gfx.stroke({width, color, alpha, cap: 'round'});
}

function drawArrowHead(
  gfx: PIXI.Graphics,
  pts: Array<{x: number; y: number}>,
  color: number,
  alpha: number,
  size = 7
) {
  if (pts.length < 2) return;
  const end = pts[pts.length - 1];
  let prev = pts[pts.length - 2];
  for (let i = pts.length - 2; i >= 0; i--) {
    if (Math.hypot(end.x - pts[i].x, end.y - pts[i].y) > 2) {
      prev = pts[i];
      break;
    }
  }
  const angle = Math.atan2(end.y - prev.y, end.x - prev.x);
  const a1 = angle - Math.PI / 6;
  const a2 = angle + Math.PI / 6;
  gfx.poly([
    end.x,
    end.y,
    end.x - size * Math.cos(a1),
    end.y - size * Math.sin(a1),
    end.x - size * Math.cos(a2),
    end.y - size * Math.sin(a2),
  ]);
  gfx.fill({color, alpha});
}

function distToSegmentSq(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 0.0001) return (px - x1) ** 2 + (py - y1) ** 2;
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return (px - projX) ** 2 + (py - projY) ** 2;
}

function getBlueprintThemeColors(theme: ThemeMode) {
  if (theme === 'dark') {
    return {
      canvasBg: 0x0b111a,
      minorGrid: 0x131e2e,
      majorGrid: 0x1d2e45,
      dotMinor: 0x263850,
      dotMajor: 0x385275,
      nodeFill: 0x111a27,
      nodeSelectedFill: 0x0c243d,
      nodeStroke: 0xcbd5e1,
      nodeSelectedStroke: 0x38bdf8,
      groupStroke: 0x334155,
      groupFill: 0x1e293b,
      groupLabel: '#94a3b8',
      proxyFill: 0x132033,
      proxyBorder: 0x38bdf8,
      textPrimary: '#e2e8f0',
      textFeedback: '#fbbf24',
      hollowCenter: 0x0b111a,
      beadBorder: 0x0b111a,
    };
  }
  return {
    canvasBg: 0xf7f8fa,
    minorGrid: 0xe5e9f0,
    majorGrid: 0xd0d9e6,
    dotMinor: 0xcbd5e1,
    dotMajor: 0x94a3b8,
    nodeFill: 0xffffff,
    nodeSelectedFill: 0xeff6ff,
    nodeStroke: 0x0f172a,
    nodeSelectedStroke: 0x2563eb,
    groupStroke: 0xcbd5e1,
    groupFill: 0xe2e8f0,
    groupLabel: '#64748b',
    proxyFill: 0xffffff,
    proxyBorder: 0x2563eb,
    textPrimary: '#0f172a',
    textFeedback: '#b45309',
    hollowCenter: 0xf7f8fa,
    beadBorder: 0xffffff,
  };
}

export function BlueprintHybridCanvas() {
  const hostRef = useRef<HTMLDivElement>(null);
  const overlayWrapperRef = useRef<HTMLDivElement>(null);
  const nodeOverlayElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const lastMicroIdsKeyRef = useRef<string>('');
  const hudCoordRef = useRef<HTMLSpanElement>(null);
  const hudZoomRef = useRef<HTMLSpanElement>(null);

  const nodes = useArchStore((s) => s.nodes);
  const edges = useArchStore((s) => s.edges);
  const segments = useArchStore((s) => s.segments);
  const groups = useArchStore((s) => s.groups);
  const themeMode = useArchStore((s) => s.themeMode);
  const backgroundMode = useArchStore((s) => s.backgroundMode);
  const displayMode = useArchStore((s) => s.displayMode);
  const edgeRoutingMode = useArchStore((s) => s.edgeRoutingMode);
  const showGroups = useArchStore((s) => s.showGroups);
  const traceIsolation = useArchStore((s) => s.traceIsolation);
  const activeTool = useArchStore((s) => s.activeTool);
  const connectingFromNodeId = useArchStore((s) => s.connectingFromNodeId);
  const selectedNodeId = useArchStore((s) => s.selectedNodeId);
  const selectedNodeIds = useArchStore((s) => s.selectedNodeIds);
  const selectedGroupId = useArchStore((s) => s.selectedGroupId);
  const selectedEdgeId = useArchStore((s) => s.selectedEdgeId);
  const fitViewCounter = useArchStore((s) => s.fitViewCounter);
  const focusNodesRequest = useArchStore((s) => s.focusNodesRequest);

  const selectNode = useArchStore((s) => s.selectNode);
  const setSelectedNodeIds = useArchStore((s) => s.setSelectedNodeIds);
  const selectGroup = useArchStore((s) => s.selectGroup);
  const selectEdge = useArchStore((s) => s.selectEdge);
  const clearSelection = useArchStore((s) => s.clearSelection);
  const addNode = useArchStore((s) => s.addNode);
  const updateNode = useArchStore((s) => s.updateNode);
  const deleteNode = useArchStore((s) => s.deleteNode);
  const deleteNodes = useArchStore((s) => s.deleteNodes);
  const setNodePosition = useArchStore((s) => s.setNodePosition);
  const moveNodes = useArchStore((s) => s.moveNodes);
  const alignSelectedNodes = useArchStore((s) => s.alignSelectedNodes);
  const distributeSelectedNodes = useArchStore((s) => s.distributeSelectedNodes);
  const updateEdge = useArchStore((s) => s.updateEdge);
  const deleteEdge = useArchStore((s) => s.deleteEdge);
  const connectEdge = useArchStore((s) => s.connectEdge);
  const reconnectEdge = useArchStore((s) => s.reconnectEdge);
  const setConnectingFromNodeId = useArchStore((s) => s.setConnectingFromNodeId);
  const setActiveTool = useArchStore((s) => s.setActiveTool);
  const addGroup = useArchStore((s) => s.addGroup);
  const updateGroup = useArchStore((s) => s.updateGroup);
  const moveGroupSubtree = useArchStore((s) => s.moveGroupSubtree);
  const toggleGroupCollapsed = useArchStore((s) => s.toggleGroupCollapsed);
  const deleteGroup = useArchStore((s) => s.deleteGroup);
  const convertNodeRole = useArchStore((s) => s.convertNodeRole);
  const setInspectorCollapsed = useArchStore((s) => s.setInspectorCollapsed);
  const setPendingSinkConvertNodeId = useArchStore((s) => s.setPendingSinkConvertNodeId);

  const {
    report,
    highlightedNodeIds,
    highlightedEdgeIds,
    hasActiveHighlight,
    isFlowTracing,
    activeAccentColor,
    edgeColorOverrides,
    errorNodeIds,
    warningNodeIds,
    errorEdgeIds,
    warningEdgeIds,
    errorGroupIds,
    warningGroupIds,
    tracePositionOverrides,
  } = useFlowRuntime();

  const [microVisibleIds, setMicroVisibleIds] = useState<string[]>([]);
  const wasTracingRef = useRef(false);
  const prevTraceOverridesRef = useRef<Record<string, NodeLayoutOverride> | null>(null);
  const [lodLabel, setLodLabel] = useState<LodTier>('micro');
  const [overlayZoom, setOverlayZoom] = useState(1);
  const [isChordPanning, setIsChordPanning] = useState(false);
  const [webglError, setWebglError] = useState<string | null>(null);
  const [webglContextLost, setWebglContextLost] = useState(false);
  const [canvasRetryKey, setCanvasRetryKey] = useState(0);
  const [edgeHandleDragRevision, setEdgeHandleDragRevision] = useState(0);
  const handleSyncRafRef = useRef<number | null>(null);
  const scheduleEdgeHandleSync = useCallback(() => {
    if (handleSyncRafRef.current !== null) return;
    handleSyncRafRef.current = window.requestAnimationFrame(() => {
      handleSyncRafRef.current = null;
      setEdgeHandleDragRevision((r) => r + 1);
    });
  }, []);
  const [connectPreview, setConnectPreview] = useState<{
    sourceId: string;
    targetId: string;
    sourceName: string;
    targetName: string;
    kind: ConnectPreviewKind;
    isReanchor?: boolean;
  } | null>(null);
  const [contextMenuTarget, setContextMenuTarget] = useState<{
    worldX: number;
    worldY: number;
    nodeId: string | null;
    edgeId: string | null;
    groupId: string | null;
  }>({worldX: 0, worldY: 0, nodeId: null, edgeId: null, groupId: null});

  // Apply non-destructive trace position overrides when a field or composite trace is active
  const displayNodes = useMemo(() => {
    if (!tracePositionOverrides) return nodes;
    return nodes.map((n) =>
      tracePositionOverrides[n.id] ? {...n, ...tracePositionOverrides[n.id]} : n
    );
  }, [nodes, tracePositionOverrides]);

  // Compute effective collapsed + trace-isolated view
  const effectiveView = useMemo(() => {
    const collapsed = buildCollapsedView(displayNodes, edges, segments, groups);
    if (traceIsolation && isFlowTracing && highlightedNodeIds.size > 0) {
      return {
        visibleNodes: collapsed.visibleNodes.filter((n) => highlightedNodeIds.has(n.id)),
        visibleEdges: collapsed.visibleEdges.filter((e) => highlightedEdgeIds.has(e.id)),
        collapsedGroups: [],
        hiddenNodeToGroupId: collapsed.hiddenNodeToGroupId,
      };
    }
    return collapsed;
  }, [
    displayNodes,
    edges,
    segments,
    groups,
    traceIsolation,
    isFlowTracing,
    highlightedNodeIds,
    highlightedEdgeIds,
  ]);

  const footprints = useMemo(
    () =>
      computeAllNodeFootprints(
        displayNodes,
        edges,
        report.nodeEvaluations,
        displayMode
      ),
    [displayNodes, edges, report.nodeEvaluations, displayMode]
  );

  const isTraceActive = Boolean(tracePositionOverrides);

  // Build O(log N) R-Tree spatial indexes for nodes, collapsed proxies, expanded domain endpoints, and edges
  const spatialData = useMemo(() => {
    const nodeTree = new RBush<SpatialItem>();
    const edgeTree = new RBush<SpatialEdgeItem>();
    const nodeItems: SpatialItem[] = [];
    const nodeGeomMap = new Map<string, EdgeGeomEndpoint>();

    for (const n of effectiveView.visibleNodes) {
      nodeGeomMap.set(n.id, {...n});
      nodeItems.push({
        minX: n.x - n.width / 2 - 14,
        minY: n.y - n.height / 2 - 14,
        maxX: n.x + n.width / 2 + 14,
        maxY: n.y + n.height / 2 + 14,
        id: n.id,
        kind: 'node',
      });
    }

    for (const cg of effectiveView.collapsedGroups) {
      const geom: EdgeGeomEndpoint = {
        id: cg.proxyNodeId,
        x: cg.x,
        y: cg.y,
        width: cg.width,
        height: cg.height,
        shape: 'square',
        role: 'compute',
      };
      nodeGeomMap.set(cg.proxyNodeId, geom);
      nodeGeomMap.set(cg.group.id, {...geom, id: cg.group.id});
      nodeItems.push({
        minX: cg.x - cg.width / 2,
        minY: cg.y - cg.height / 2,
        maxX: cg.x + cg.width / 2,
        maxY: cg.y + cg.height / 2,
        id: cg.proxyNodeId,
        kind: 'collapsedGroup',
      });
    }

    // Register expanded domain bounding endpoints for abstract domain-to-domain edges
    const domainBounds = computeGroupBoundsMap(displayNodes, groups, undefined, footprints);
    for (const g of groups) {
      if (g.collapsed) continue;
      const b = domainBounds.get(g.id);
      if (!b) continue;
      nodeGeomMap.set(g.id, {
        id: g.id,
        x: b.x,
        y: b.y,
        width: b.width,
        height: b.height,
        shape: 'square',
        role: 'compute',
      });
    }
    nodeTree.load(nodeItems);

    const domainHeaderRects = buildDomainHeaderRects(groups, domainBounds);

    const routingContext: EdgeRoutingContext = buildEdgeRoutingContext(
      nodeGeomMap,
      effectiveView.visibleEdges,
      footprints,
      {
        isFeedbackFn: isEdgeFeedback,
        forceAutoRouting: isTraceActive,
        domainHeaderRects,
      }
    );

    const edgeItems: SpatialEdgeItem[] = [];
    const feedbackIndexByEdgeId = new Map<string, number>();
    let fbCounter = 0;
    for (const e of effectiveView.visibleEdges) {
      const s = nodeGeomMap.get(e.sourceId);
      const t = nodeGeomMap.get(e.targetId);
      if (!s || !t) continue;
      const fb = isEdgeFeedback(e);
      const fbIdx = fb ? fbCounter++ : 0;
      if (fb) feedbackIndexByEdgeId.set(e.id, fbIdx);
      const pad = fb ? 260 + fbIdx * 34 : 90;
      let minX = Math.min(s.x, t.x) - pad;
      let minY = Math.min(s.y, t.y) - 90;
      let maxX = Math.max(s.x, t.x) + pad;
      let maxY = Math.max(s.y, t.y) + 90;
      const bypassRoute = routingContext.bypassByEdgeId.get(e.id);
      if (bypassRoute) {
        minX = Math.min(minX, bypassRoute.bypassX - 48);
        maxX = Math.max(maxX, bypassRoute.bypassX + 48);
      }
      const fbOuterX = routingContext.feedbackOuterXByEdgeId.get(e.id);
      if (fbOuterX !== undefined) {
        minX = Math.min(minX, fbOuterX - 48);
      }
      const upInfo = routingContext.upwardOuterXByEdgeId.get(e.id);
      if (upInfo !== undefined) {
        minX = Math.min(minX, upInfo.x - 48);
        maxX = Math.max(maxX, upInfo.x + 48);
      }
      if (e.controlPoints) {
        for (const cp of e.controlPoints) {
          minX = Math.min(minX, cp.x - 40);
          minY = Math.min(minY, cp.y - 40);
          maxX = Math.max(maxX, cp.x + 40);
          maxY = Math.max(maxY, cp.y + 40);
        }
      }
      edgeItems.push({
        minX,
        minY,
        maxX,
        maxY,
        id: e.id,
        edge: e,
        feedbackIndex: fbIdx,
      });
    }
    edgeTree.load(edgeItems);

    const domainNodeMap = new Map(effectiveView.visibleNodes.map((n) => [n.id, {...n}]));
    const collapsedMap = new Map(
      effectiveView.collapsedGroups.map((cg) => [cg.proxyNodeId, cg])
    );

    return {
      nodeTree,
      edgeTree,
      nodeGeomMap,
      domainNodeMap,
      collapsedMap,
      feedbackIndexByEdgeId,
      routingContext,
      footprints,
    };
  }, [effectiveView, displayNodes, groups, footprints, isTraceActive]);

  // Mutable Pixi refs so pan/zoom/drag/animation stay 60fps outside React reconciliation
  const pixiRefs = useRef<{
    app: PIXI.Application | null;
    gridGfx: PIXI.Graphics | null;
    worldContainer: PIXI.Container | null;
    groupGfx: PIXI.Graphics | null;
    dragGroupGfx: PIXI.Graphics | null;
    edgeGfx: PIXI.Graphics | null;
    dragEdgeGfx: PIXI.Graphics | null;
    particleGfx: PIXI.Graphics | null;
    nodeGfx: PIXI.Graphics | null;
    dragNodeGfx: PIXI.Graphics | null;
    rubberBandGfx: PIXI.Graphics | null;
    labelLayer: PIXI.Container | null;
    textPool: PIXI.Text[];
    activeSampledEdges: SampledEdgeGeometry[];
    activeGroupBounds: Map<string, ComputedGroupBounds>;
    cam: {x: number; y: number; zoom: number};
    lastCullBounds: {minX: number; minY: number; maxX: number; maxY: number; lod: LodTier} | null;
    dragNodeId: string | null;
    dragStartWorld: {x: number; y: number} | null;
    dragNodeOrig: {x: number; y: number} | null;
    dragMultiOrig: Map<string, {x: number; y: number}> | null;
    dragGroupId: string | null;
    dragGroupMemberIds: Set<string>;
    dragGroupIds: Set<string>;
    dragGroupOrigAnchors: Map<string, {x: number; y: number}> | null;
    liveGroupAnchorPos: Map<string, {x: number; y: number}>;
    dragCollapsedProxyId: string | null;
    dragCollapsedOrig: {x: number; y: number} | null;
    dragMoved: boolean;
    dragBaseBuilt: boolean;
    dragActiveNodeIds: Set<string>;
    dragActiveGroupIds: Set<string>;
    dragIncidentEdges: SpatialEdgeItem[];
    dragMemberSpatialNodes: SpatialItem[];
    marqueeStartWorld: {x: number; y: number} | null;
    marqueeCurrentWorld: {x: number; y: number} | null;
    marqueeAdditive: boolean;
    liveEdgeControlPoints: {edgeId: string; controlPoints: CanvasPoint[]} | null;
    dragOrigEdgeCps: Map<string, CanvasPoint[]>;
    liveDragEdgeCpsMap: Map<string, CanvasPoint[]>;
    panning: boolean;
    chordPanning: boolean;
    suppressNextContextMenu: boolean;
    contextMenuTimer: number | null;
    panLast: {x: number; y: number};
    panMoved: boolean;
    rubberStartNodeId: string | null;
    rubberWorldCursor: {x: number; y: number} | null;
    rubberLeftStartNode: boolean;
    hoverConnectTarget: {nodeId: string; kind: ConnectPreviewKind} | null;
    liveEdgeReconnect: {
      edgeId: string;
      endpoint: 'source' | 'target';
      fixedNodeId: string;
      origNodeId: string;
      cursor: {x: number; y: number};
      hoverTargetId: string | null;
      hoverAnchorPt: CanvasPoint | null;
      hoverAnchorAngle: number | null;
      kind: ConnectPreviewKind;
    } | null;
    animActive: boolean;
    animProgress: number;
    animDurationMs: number;
    animStartPos: Map<string, {x: number; y: number}>;
    animTargetPos: Map<string, {x: number; y: number}>;
    animCurrentPos: Map<string, {x: number; y: number}>;
    reducedMotion: boolean;
  }>({
    app: null,
    gridGfx: null,
    worldContainer: null,
    groupGfx: null,
    dragGroupGfx: null,
    edgeGfx: null,
    dragEdgeGfx: null,
    particleGfx: null,
    nodeGfx: null,
    dragNodeGfx: null,
    rubberBandGfx: null,
    labelLayer: null,
    textPool: [],
    activeSampledEdges: [],
    activeGroupBounds: new Map(),
    cam: {x: 520, y: 340, zoom: 1},
    lastCullBounds: null,
    dragNodeId: null,
    dragStartWorld: null,
    dragNodeOrig: null,
    dragMultiOrig: null,
    dragGroupId: null,
    dragGroupMemberIds: new Set(),
    dragGroupIds: new Set(),
    dragGroupOrigAnchors: null,
    liveGroupAnchorPos: new Map(),
    dragCollapsedProxyId: null,
    dragCollapsedOrig: null,
    dragMoved: false,
    dragBaseBuilt: false,
    dragActiveNodeIds: new Set(),
    dragActiveGroupIds: new Set(),
    dragIncidentEdges: [],
    dragMemberSpatialNodes: [],
    marqueeStartWorld: null,
    marqueeCurrentWorld: null,
    marqueeAdditive: false,
    liveEdgeControlPoints: null,
    dragOrigEdgeCps: new Map(),
    liveDragEdgeCpsMap: new Map(),
    panning: false,
    chordPanning: false,
    suppressNextContextMenu: false,
    contextMenuTimer: null,
    panLast: {x: 0, y: 0},
    panMoved: false,
    rubberStartNodeId: null,
    rubberWorldCursor: null,
    rubberLeftStartNode: false,
    hoverConnectTarget: null,
    liveEdgeReconnect: null,
    animActive: false,
    animProgress: 1,
    animDurationMs: 220,
    animStartPos: new Map(),
    animTargetPos: new Map(),
    animCurrentPos: new Map(),
    reducedMotion: false,
  });

  // Latest reactive refs for Pixi render closures
  const latestRef = useRef({
    nodes,
    displayNodes,
    edges,
    effectiveView,
    spatialData,
    footprints,
    themeMode,
    backgroundMode,
    displayMode,
    edgeRoutingMode,
    showGroups,
    selectedNodeId,
    selectedNodeIds,
    selectedGroupId,
    selectedEdgeId,
    connectingFromNodeId,
    highlightedNodeIds,
    highlightedEdgeIds,
    hasActiveHighlight,
    isFlowTracing,
    activeAccentColor,
    edgeColorOverrides,
    errorNodeIds,
    warningNodeIds,
    errorEdgeIds,
    warningEdgeIds,
    errorGroupIds,
    warningGroupIds,
    tracePositionOverrides,
    report,
    segments,
    groups,
    activeTool,
  });

  latestRef.current = {
    nodes,
    displayNodes,
    edges,
    effectiveView,
    spatialData,
    footprints,
    themeMode,
    backgroundMode,
    displayMode,
    edgeRoutingMode,
    showGroups,
    selectedNodeId,
    selectedNodeIds,
    selectedGroupId,
    selectedEdgeId,
    connectingFromNodeId,
    highlightedNodeIds,
    highlightedEdgeIds,
    hasActiveHighlight,
    isFlowTracing,
    activeAccentColor,
    edgeColorOverrides,
    errorNodeIds,
    warningNodeIds,
    errorEdgeIds,
    warningEdgeIds,
    errorGroupIds,
    warningGroupIds,
    tracePositionOverrides,
    report,
    segments,
    groups,
    activeTool,
  };

  const registerOverlayEl = useCallback((nodeId: string, el: HTMLDivElement | null) => {
    if (el) nodeOverlayElsRef.current.set(nodeId, el);
    else nodeOverlayElsRef.current.delete(nodeId);
  }, []);

  const syncDomTransform = useCallback(() => {
    const {cam} = pixiRefs.current;
    if (overlayWrapperRef.current) {
      overlayWrapperRef.current.style.transform = `translate3d(${cam.x}px, ${cam.y}px, 0) scale(${cam.zoom})`;
    }
    if (hudZoomRef.current) {
      hudZoomRef.current.textContent = `${Math.round(cam.zoom * 100)}%`;
    }
    const qz = Math.round(cam.zoom * 50) / 50;
    setOverlayZoom((prev) => (prev === qz ? prev : qz));
  }, []);

  const drawGrid = useCallback(() => {
    const refs = pixiRefs.current;
    const host = hostRef.current;
    if (!refs.gridGfx || !host) return;
    const gfx = refs.gridGfx;
    const w = host.clientWidth || 1200;
    const h = host.clientHeight || 800;
    const {cam} = refs;
    const {themeMode: curTheme, backgroundMode: bgMode} = latestRef.current;
    const colors = getBlueprintThemeColors(curTheme);

    gfx.clear();

    if (bgMode === 'blank') {
      return;
    }

    // Adaptive blueprint grid/dot step when zoomed far out
    const minorStepWorld = cam.zoom < 0.22 ? 240 : cam.zoom < 0.45 ? 120 : 24;
    const majorStepWorld = minorStepWorld * 5;

    const minWX = -cam.x / cam.zoom;
    const maxWX = (w - cam.x) / cam.zoom;
    const minWY = -cam.y / cam.zoom;
    const maxWY = (h - cam.y) / cam.zoom;

    if (bgMode === 'dots') {
      if (minorStepWorld * cam.zoom >= 10) {
        const startX = Math.floor(minWX / minorStepWorld) * minorStepWorld;
        const startY = Math.floor(minWY / minorStepWorld) * minorStepWorld;
        const minorR = Math.max(1.0, Math.min(1.6, 1.25 * Math.sqrt(cam.zoom)));
        for (let wy = startY; wy <= maxWY; wy += minorStepWorld) {
          const sy = cam.y + wy * cam.zoom;
          for (let wx = startX; wx <= maxWX; wx += minorStepWorld) {
            const sx = cam.x + wx * cam.zoom;
            gfx.circle(sx, sy, minorR);
          }
        }
        gfx.fill({color: colors.dotMinor, alpha: 0.85});
      }

      const startMX = Math.floor(minWX / majorStepWorld) * majorStepWorld;
      const startMY = Math.floor(minWY / majorStepWorld) * majorStepWorld;
      const majorR = Math.max(1.35, Math.min(2.2, 1.7 * Math.sqrt(cam.zoom)));
      for (let wy = startMY; wy <= maxWY; wy += majorStepWorld) {
        const sy = cam.y + wy * cam.zoom;
        for (let wx = startMX; wx <= maxWX; wx += majorStepWorld) {
          const sx = cam.x + wx * cam.zoom;
          gfx.circle(sx, sy, majorR);
        }
      }
      gfx.fill({color: colors.dotMajor, alpha: 0.92});
      return;
    }

    // Minor grid lines (skip if lines would be tighter than 9px on screen)
    if (minorStepWorld * cam.zoom >= 9) {
      const startX = Math.floor(minWX / minorStepWorld) * minorStepWorld;
      const startY = Math.floor(minWY / minorStepWorld) * minorStepWorld;
      for (let wx = startX; wx <= maxWX; wx += minorStepWorld) {
        const sx = cam.x + wx * cam.zoom;
        gfx.moveTo(sx, 0);
        gfx.lineTo(sx, h);
      }
      for (let wy = startY; wy <= maxWY; wy += minorStepWorld) {
        const sy = cam.y + wy * cam.zoom;
        gfx.moveTo(0, sy);
        gfx.lineTo(w, sy);
      }
      gfx.stroke({width: 1, color: colors.minorGrid, alpha: 0.72});
    }

    // Major engineering blueprint grid lines
    const startMX = Math.floor(minWX / majorStepWorld) * majorStepWorld;
    const startMY = Math.floor(minWY / majorStepWorld) * majorStepWorld;
    for (let wx = startMX; wx <= maxWX; wx += majorStepWorld) {
      const sx = cam.x + wx * cam.zoom;
      gfx.moveTo(sx, 0);
      gfx.lineTo(sx, h);
    }
    for (let wy = startMY; wy <= maxWY; wy += majorStepWorld) {
      const sy = cam.y + wy * cam.zoom;
      gfx.moveTo(0, sy);
      gfx.lineTo(w, sy);
    }
    gfx.stroke({width: 1, color: colors.majorGrid, alpha: 0.9});
  }, []);

  const syncTickerState = useCallback(() => {
    const refs = pixiRefs.current;
    const app = refs.app;
    if (!app) return;
    const lState = latestRef.current;
    const needsTicker =
      refs.animActive ||
      (!refs.reducedMotion && refs.activeSampledEdges.length > 0) ||
      Boolean(refs.marqueeStartWorld) ||
      Boolean(refs.rubberStartNodeId) ||
      Boolean(refs.liveEdgeReconnect) ||
      Boolean(lState.connectingFromNodeId);
    if (needsTicker) {
      if (!app.ticker.started) app.ticker.start();
    } else {
      refs.particleGfx?.clear();
      refs.rubberBandGfx?.clear();
      app.render();
      if (app.ticker.started) app.ticker.stop();
    }
  }, []);

  const rebuildScene = useCallback((forceFull = false) => {
    const refs = pixiRefs.current;
    const host = hostRef.current;
    if (!refs.app || !refs.nodeGfx || !refs.edgeGfx || !refs.groupGfx || !refs.labelLayer || !host) {
      return;
    }

    const state = latestRef.current;
    const colors = getBlueprintThemeColors(state.themeMode);
    refs.app.renderer.background.color = colors.canvasBg;

    const w = host.clientWidth || 1200;
    const h = host.clientHeight || 800;
    const {cam} = refs;
    const lod = getLodTier(cam.zoom);
    setLodLabel((prev) => (prev === lod ? prev : lod));

    const viewMinX = -cam.x / cam.zoom;
    const viewMinY = -cam.y / cam.zoom;
    const viewMaxX = (w - cam.x) / cam.zoom;
    const viewMaxY = (h - cam.y) / cam.zoom;

    // 1.35x overscan cull window so small pans don't rebuild WebGL buffers
    const padW = (viewMaxX - viewMinX) * 0.35 + 180;
    const padH = (viewMaxY - viewMinY) * 0.35 + 180;
    const cullBounds = {
      minX: viewMinX - padW,
      minY: viewMinY - padH,
      maxX: viewMaxX + padW,
      maxY: viewMaxY + padH,
      lod,
    };

    if (!forceFull && refs.lastCullBounds && refs.lastCullBounds.lod === lod) {
      const prev = refs.lastCullBounds;
      if (
        viewMinX >= prev.minX &&
        viewMinY >= prev.minY &&
        viewMaxX <= prev.maxX &&
        viewMaxY <= prev.maxY
      ) {
        if (!refs.app.ticker.started) {
          refs.app.render();
        }
        return;
      }
    }
    refs.lastCullBounds = cullBounds;

    // Spatial R-Tree queries
    const visibleSpatialNodes = state.spatialData.nodeTree.search(cullBounds);
    const visibleSpatialEdges = state.spatialData.edgeTree.search(cullBounds);
    const isDragSplit = refs.dragBaseBuilt;
    if (!isDragSplit) {
      refs.dragGroupGfx?.clear();
      refs.dragEdgeGfx?.clear();
      refs.dragNodeGfx?.clear();
    } else {
      refs.dragIncidentEdges = [];
      refs.dragMemberSpatialNodes = [];
    }

    // 1. Draw nested hierarchical expanded subsystem domains (outer depth=0 -> inner depth=1+)
    const groupGfx = refs.groupGfx;
    groupGfx.clear();
    let labelPoolIdx = 0;
    const getPooledText = (): PIXI.Text => {
      if (labelPoolIdx < refs.textPool.length) {
        const t = refs.textPool[labelPoolIdx++];
        t.visible = true;
        return t;
      }
      const t = new PIXI.Text({
        text: '',
        style: {
          fontFamily: 'JetBrains Mono, Plus Jakarta Sans, sans-serif',
          fontSize: 12,
          fontWeight: '600',
          fill: colors.textPrimary,
        },
      });
      t.resolution = 2;
      refs.textPool.push(t);
      refs.labelLayer!.addChild(t);
      labelPoolIdx++;
      return t;
    };

    const livePosMap = new Map<string, {x: number; y: number}>();
    for (const [nid, dn] of state.spatialData.domainNodeMap) {
      livePosMap.set(nid, {x: dn.x, y: dn.y});
    }
    const groupBoundsMap = computeGroupBoundsMap(
      state.displayNodes,
      state.groups,
      livePosMap,
      state.footprints,
      refs.liveGroupAnchorPos.size > 0 ? refs.liveGroupAnchorPos : undefined
    );
    refs.activeGroupBounds = groupBoundsMap;

    // Keep expanded domain endpoint geoms synchronized during live drag / trace animation
    for (const grp of state.groups) {
      if (grp.collapsed) continue;
      const b = groupBoundsMap.get(grp.id);
      const existing = state.spatialData.nodeGeomMap.get(grp.id);
      if (b && existing) {
        existing.x = b.x;
        existing.y = b.y;
        existing.width = b.width;
        existing.height = b.height;
      }
    }

    if (state.showGroups && state.groups.length > 0) {
      const sortedExpanded = state.groups
        .filter((g) => !g.collapsed && groupBoundsMap.has(g.id))
        .sort(
          (a, b) =>
            (groupBoundsMap.get(a.id)?.depth ?? 0) - (groupBoundsMap.get(b.id)?.depth ?? 0)
        );

      for (const grp of sortedExpanded) {
        if (isDragSplit && refs.dragActiveGroupIds.has(grp.id)) {
          continue;
        }
        const b = groupBoundsMap.get(grp.id)!;
        const gx = b.minX;
        const gy = b.minY;
        const gw = b.width;
        const gh = b.height;

        if (
          gx + gw < cullBounds.minX ||
          gx > cullBounds.maxX ||
          gy + gh < cullBounds.minY ||
          gy > cullBounds.maxY
        ) {
          continue;
        }

        const isSelGrp = state.selectedGroupId === grp.id;
        const isErrGrp = state.errorGroupIds.has(grp.id);
        const isWarnGrp = !isErrGrp && state.warningGroupIds.has(grp.id);
        const isNested = b.depth > 0;
        const gAlpha = state.hasActiveHighlight && !isSelGrp ? 0.25 : 0.94;
        const fillAlpha =
          state.themeMode === 'dark'
            ? isNested
              ? 0.2
              : 0.11
            : isNested
              ? 0.22
              : 0.11;
        const strokeColor = isErrGrp
          ? 0xe11d48
          : isWarnGrp
            ? 0xd97706
            : isSelGrp
              ? colors.nodeSelectedStroke
              : colors.groupStroke;
        const strokeWidth = isSelGrp || isErrGrp ? 2.1 : isNested ? 1.3 : 1.7;

        groupGfx.roundRect(gx, gy, gw, gh, 10);
        groupGfx.fill({color: colors.groupFill, alpha: fillAlpha});

        // Subtle draggable header strip inside top of domain
        groupGfx.roundRect(gx + 1, gy + 1, Math.max(40, gw - 2), 26, 9);
        groupGfx.fill({
          color: isSelGrp ? colors.nodeSelectedFill : colors.groupFill,
          alpha: state.hasActiveHighlight && !isSelGrp ? 0.16 : isNested ? 0.36 : 0.28,
        });

        const borderPts = [
          {x: gx, y: gy},
          {x: gx + gw, y: gy},
          {x: gx + gw, y: gy + gh},
          {x: gx, y: gy + gh},
          {x: gx, y: gy},
        ];
        drawDashedPolyline(
          groupGfx,
          borderPts,
          strokeWidth,
          strokeColor,
          gAlpha,
          isNested ? 4 : 8,
          isNested ? 4 : 5
        );

        if (labelPoolIdx < 95 && lod !== 'macro') {
          const lbl = getPooledText();
          lbl.text = isNested ? `↳ ${grp.title}` : grp.title;
          lbl.style.fontSize = isNested ? 10.5 : 11.5;
          lbl.style.fill = isErrGrp
            ? '#e11d48'
            : isSelGrp
              ? state.themeMode === 'dark'
                ? '#38bdf8'
                : '#2563eb'
              : colors.groupLabel;
          lbl.alpha = gAlpha;
          lbl.anchor.set(0, 0.5);
          lbl.position.set(gx + 12, gy + 14);
        }
      }
    }

    // 2. Draw visible edges & collect actively animated particle edges
    const edgeGfx = refs.edgeGfx;
    edgeGfx.clear();
    const activeParticleEdges: SampledEdgeGeometry[] = [];
    const effectiveHighlights = state.selectedEdgeId
      ? new Set([...state.highlightedEdgeIds, state.selectedEdgeId])
      : state.highlightedEdgeIds;
    const effectiveHasHighlight = state.hasActiveHighlight || state.selectedEdgeId !== null;
    const edgeAccent = state.selectedEdgeId
      ? state.themeMode === 'dark'
        ? '#38bdf8'
        : '#2563eb'
      : state.activeAccentColor;

    // At extreme macro zoom with thousands of edges, render edges cleanly with lighter alpha
    const isDenseMacro = lod === 'macro' && visibleSpatialEdges.length > 2200;

    const edgesToDraw: Array<{
      item: SpatialEdgeItem;
      src: EdgeGeomEndpoint;
      dst: EdgeGeomEndpoint;
      edgeWithLiveCps: CanvasEdge;
      proj: ReturnType<typeof projectVisualEdge>;
      isErrEdge: boolean;
      isWarnEdge: boolean;
      zRank: number;
    }> = [];

    for (const item of visibleSpatialEdges) {
      if (
        isDragSplit &&
        (refs.dragActiveNodeIds.has(item.edge.sourceId) ||
          refs.dragActiveNodeIds.has(item.edge.targetId) ||
          refs.dragActiveGroupIds.has(item.edge.sourceId) ||
          refs.dragActiveGroupIds.has(item.edge.targetId))
      ) {
        refs.dragIncidentEdges.push(item);
        continue;
      }
      const src = state.spatialData.nodeGeomMap.get(item.edge.sourceId);
      const dst = state.spatialData.nodeGeomMap.get(item.edge.targetId);
      if (!src || !dst) continue;

      const edgeWithLiveCps =
        refs.liveEdgeControlPoints && refs.liveEdgeControlPoints.edgeId === item.edge.id
          ? {...item.edge, controlPoints: refs.liveEdgeControlPoints.controlPoints}
          : item.edge;

      const proj = projectVisualEdge(
        edgeWithLiveCps,
        effectiveHighlights,
        effectiveHasHighlight,
        state.isFlowTracing,
        edgeAccent,
        state.edgeColorOverrides,
        undefined,
        state.themeMode
      );

      if (isDenseMacro && !proj.isHighlighted && proj.isDimmed) {
        continue;
      }

      const isErrEdge = state.errorEdgeIds.has(item.edge.id);
      const isWarnEdge = !isErrEdge && state.warningEdgeIds.has(item.edge.id);
      const zRank = proj.isDimmed
        ? 0
        : proj.isHighlighted || state.selectedEdgeId === item.edge.id
          ? 4
          : isErrEdge
            ? 3
            : isWarnEdge
              ? 2
              : 1;

      edgesToDraw.push({
        item,
        src,
        dst,
        edgeWithLiveCps,
        proj,
        isErrEdge,
        isWarnEdge,
        zRank,
      });
    }

    edgesToDraw.sort(
      (a, b) =>
        a.zRank - b.zRank ||
        (a.proj.isFeedback ? 0 : 1) - (b.proj.isFeedback ? 0 : 1)
    );

    const drawHaloCasing = !isDenseMacro && edgesToDraw.length <= 900;
    const labelCandidates: Array<{
      id: string;
      text: string;
      sampled: SampledEdgeGeometry;
      priority: number;
      isErrEdge: boolean;
      isFeedback: boolean;
    }> = [];
    const allSampledCurves: SampledEdgeGeometry[] = [];

    for (const entry of edgesToDraw) {
      const {item, src, dst, edgeWithLiveCps, proj, isErrEdge, isWarnEdge} = entry;

      const sampled = sampleEdgeGeometry(
        src,
        dst,
        edgeWithLiveCps,
        proj.isFeedback,
        item.feedbackIndex,
        state.edgeRoutingMode,
        Boolean(state.tracePositionOverrides && proj.isHighlighted),
        state.spatialData.routingContext
      );

      const isReconnectingThisEdge = refs.liveEdgeReconnect?.edgeId === item.edge.id;
      const baseStrokeNum = hexToNum(proj.strokeColor, colors.nodeStroke);
      const strokeNum =
        isErrEdge && !proj.isDimmed && !proj.isHighlighted ? 0xe11d48 : baseStrokeNum;
      const alpha = isReconnectingThisEdge
        ? 0.16
        : proj.isDimmed
          ? 0.14
          : isDenseMacro && !proj.isHighlighted
            ? 0.55
            : 0.96;
      const strokeW = proj.isHighlighted
        ? 2.6
        : isErrEdge
          ? 2.4
          : item.edge.isAbstractDomainFlow
            ? 2.1
            : lod === 'macro'
              ? 1.25
              : 1.7;

      // Halo Casing ("moat") around crossing wires so foreground & traced routes stay legible
      if (drawHaloCasing && !isReconnectingThisEdge) {
        drawSolidPolyline(edgeGfx, sampled.points, strokeW + 3.6, colors.canvasBg, 0.92);
      }

      // Soft halo for selected, traced, or diagnostic error edges
      if (!isReconnectingThisEdge) {
        if (isErrEdge && !proj.isDimmed) {
          drawSolidPolyline(edgeGfx, sampled.points, 9, 0xe11d48, 0.22);
        } else if (
          (proj.isHighlighted && state.isFlowTracing) ||
          state.selectedEdgeId === item.edge.id
        ) {
          drawSolidPolyline(edgeGfx, sampled.points, 8.5, hexToNum(proj.accentColor), 0.18);
        } else if (isWarnEdge && !proj.isDimmed && !proj.isFeedback) {
          drawSolidPolyline(edgeGfx, sampled.points, 6.5, 0xd97706, 0.14);
        }
      }

      if (proj.strokePattern === 'dashed' || isReconnectingThisEdge) {
        drawDashedPolyline(edgeGfx, sampled.points, strokeW, strokeNum, alpha, 6, 5);
      } else {
        drawSolidPolyline(edgeGfx, sampled.points, strokeW, strokeNum, alpha);
      }

      if (!isReconnectingThisEdge && (lod !== 'macro' || proj.isHighlighted || isErrEdge)) {
        drawArrowHead(
          edgeGfx,
          sampled.points,
          strokeNum,
          alpha,
          proj.isHighlighted || isErrEdge ? 8.5 : 6.5
        );
      }

      if (!isReconnectingThisEdge && proj.particleShape !== 'none') {
        activeParticleEdges.push(sampled);
      }
      if (!isReconnectingThisEdge) {
        allSampledCurves.push(sampled);
      }

      // Collect edge label candidates for collision-free placement against domain headers, nodes, and peers
      if (lod !== 'macro' && !proj.isDimmed && !isReconnectingThisEdge) {
        const blockedCount = item.edge.blockedSegmentIds?.length ?? 0;
        const legacyAllowedCount = item.edge.allowedSegmentIds?.length ?? 0;
        const lblText = [
          isErrEdge ? '⚠' : null,
          item.edge.label,
          blockedCount > 0
            ? `拦截:${blockedCount}`
            : legacyAllowedCount > 0
              ? `放行:${legacyAllowedCount}`
              : null,
        ]
          .filter(Boolean)
          .join(' ');
        if (lblText) {
          labelCandidates.push({
            id: item.edge.id,
            text: lblText,
            sampled,
            priority: entry.zRank * 10 + (proj.isFeedback ? 0 : 2),
            isErrEdge,
            isFeedback: proj.isFeedback,
          });
        }
      }
    }

    if (labelCandidates.length > 0 && labelPoolIdx < 90) {
      const labelObstacles: WorldRect[] = state.showGroups
        ? buildDomainHeaderRects(state.groups, groupBoundsMap)
        : [];
      for (const item of visibleSpatialNodes) {
        if (item.kind === 'collapsedGroup') {
          const cg = state.spatialData.collapsedMap.get(item.id);
          if (cg) {
            labelObstacles.push({
              minX: cg.x - cg.width / 2 - 6,
              maxX: cg.x + cg.width / 2 + 6,
              minY: cg.y - cg.height / 2 - 6,
              maxY: cg.y + cg.height / 2 + 6,
            });
          }
          continue;
        }
        const dn = state.spatialData.domainNodeMap.get(item.id);
        if (!dn) continue;
        const fp = state.footprints.get(dn.id);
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
      const resolvedLabelMap = resolveNonOverlappingEdgeLabels(
        labelCandidates as EdgeLabelCandidateInput[],
        labelObstacles,
        allSampledCurves
      );
      for (const cand of labelCandidates) {
        if (labelPoolIdx >= 90) break;
        const pos = resolvedLabelMap.get(cand.id) ?? {
          x: cand.sampled.labelX,
          y: cand.sampled.labelY - 8,
        };
        const t = getPooledText();
        t.text = cand.text;
        t.style.fontSize = 11;
        t.style.fill = cand.isErrEdge
          ? '#e11d48'
          : cand.isFeedback
            ? colors.textFeedback
            : colors.groupLabel;
        t.alpha = 0.96;
        t.anchor.set(0.5, 0.5);
        t.position.set(pos.x, pos.y);
      }
    }
    refs.activeSampledEdges = activeParticleEdges;

    // 3. Draw visible nodes + collapsed subsystem proxies
    const nodeGfx = refs.nodeGfx;
    nodeGfx.clear();

    const exactScreenNodes: CanvasNode[] = [];
    const maxExactDomNodes = 42;

    for (const item of visibleSpatialNodes) {
      if (isDragSplit && refs.dragActiveNodeIds.has(item.id)) {
        refs.dragMemberSpatialNodes.push(item);
        continue;
      }
      if (item.kind === 'collapsedGroup') {
        const cg = state.spatialData.collapsedMap.get(item.id);
        if (!cg) continue;
        const isSelProxy =
          state.selectedGroupId === cg.group.id ||
          state.connectingFromNodeId === cg.proxyNodeId ||
          state.connectingFromNodeId === cg.group.id;
        const x = cg.x - cg.width / 2;
        const y = cg.y - cg.height / 2;
        nodeGfx.roundRect(x, y, cg.width, cg.height, 8);
        nodeGfx.fill({color: isSelProxy ? colors.nodeSelectedFill : colors.proxyFill, alpha: 0.96});
        nodeGfx.stroke({
          width: isSelProxy ? 2.6 : 2,
          color: colors.proxyBorder,
          alpha: 0.94,
        });
        nodeGfx.roundRect(x + 4, y + 4, cg.width - 8, cg.height - 8, 5);
        nodeGfx.stroke({width: 1, color: colors.groupStroke, alpha: 0.7});

        if (labelPoolIdx < 95) {
          const t1 = getPooledText();
          t1.text = `⊞ ${cg.group.title}`;
          t1.style.fontSize = 12;
          t1.style.fill = colors.textPrimary;
          t1.alpha = 1;
          t1.anchor.set(0.5, 0.5);
          t1.position.set(cg.x, cg.y - 11);

          if (labelPoolIdx < 95) {
            const t2 = getPooledText();
            t2.text = `${cg.memberCount} 节点 · ${cg.segmentCount} 字段 (拖拽移动 · 双击展开)`;
            t2.style.fontSize = 10;
            t2.style.fill = colors.groupLabel;
            t2.alpha = 0.95;
            t2.anchor.set(0.5, 0.5);
            t2.position.set(cg.x, cg.y + 13);
          }
        }
        continue;
      }

      const dn = state.spatialData.domainNodeMap.get(item.id);
      if (!dn) continue;

      const isSel =
        state.selectedNodeId === dn.id || state.selectedNodeIds.includes(dn.id);
      const isConnectSrc = state.connectingFromNodeId === dn.id;
      const isHi = state.highlightedNodeIds.has(dn.id);
      const isDim = state.hasActiveHighlight && !isHi && !isSel;
      const alpha = isDim ? 0.2 : 1;

      const strokeCol =
        isSel || isConnectSrc
          ? colors.nodeSelectedStroke
          : isHi
            ? hexToNum(state.activeAccentColor, colors.nodeSelectedStroke)
            : colors.nodeStroke;
      const fillCol = isSel || isConnectSrc ? colors.nodeSelectedFill : colors.nodeFill;
      const strokeW = isSel || isHi || isConnectSrc ? 2.4 : lod === 'macro' ? 1.4 : 1.75;

      const pad = 2.5;
      if (dn.shape === 'circle') {
        const r = Math.min(dn.width, dn.height) / 2 - pad;
        nodeGfx.circle(dn.x, dn.y, r);
        nodeGfx.fill({color: fillCol, alpha});
        nodeGfx.stroke({width: strokeW, color: strokeCol, alpha});
      } else if (dn.shape === 'diamond') {
        const hw = dn.width / 2 - pad;
        const hh = dn.height / 2 - pad;
        nodeGfx.poly([
          dn.x,
          dn.y - hh,
          dn.x + hw,
          dn.y,
          dn.x,
          dn.y + hh,
          dn.x - hw,
          dn.y,
        ]);
        nodeGfx.fill({color: fillCol, alpha});
        nodeGfx.stroke({width: strokeW, color: strokeCol, alpha});
      } else {
        const hw = dn.width / 2 - pad;
        const hh = dn.height / 2 - pad;
        nodeGfx.roundRect(dn.x - hw, dn.y - hh, hw * 2, hh * 2, 3);
        nodeGfx.fill({color: fillCol, alpha});
        nodeGfx.stroke({width: strokeW, color: strokeCol, alpha});
      }

      const isErrNode = state.errorNodeIds.has(dn.id);
      const isWarnNode = !isErrNode && state.warningNodeIds.has(dn.id);

      // Focus or diagnostic outer halo
      if (isSel || isConnectSrc || (isErrNode && !isDim) || (isWarnNode && !isDim)) {
        const ringColor =
          isSel || isConnectSrc
            ? colors.nodeSelectedStroke
            : isErrNode
              ? 0xe11d48
              : 0xd97706;
        const ringAlpha = isSel || isConnectSrc ? 0.35 : isErrNode ? 0.72 : 0.6;
        if (dn.shape === 'circle') {
          nodeGfx.circle(dn.x, dn.y, dn.width / 2 + 4.5);
        } else if (dn.shape === 'diamond') {
          const hw = dn.width / 2 + 4.5;
          const hh = dn.height / 2 + 4.5;
          nodeGfx.poly([dn.x, dn.y - hh, dn.x + hw, dn.y, dn.x, dn.y + hh, dn.x - hw, dn.y]);
        } else {
          nodeGfx.roundRect(
            dn.x - dn.width / 2 - 4.5,
            dn.y - dn.height / 2 - 4.5,
            dn.width + 9,
            dn.height + 9,
            6
          );
        }
        nodeGfx.stroke({width: 2.2, color: ringColor, alpha: ringAlpha});
      }

      // Check if node is strictly inside current screen viewport for Micro DOM overlay eligibility
      const inScreen =
        dn.x + dn.width >= viewMinX &&
        dn.x - dn.width <= viewMaxX &&
        dn.y + dn.height >= viewMinY &&
        dn.y - dn.height <= viewMaxY;

      const allowSmallGraphMicro =
        state.spatialData.domainNodeMap.size <= 36 && cam.zoom >= 0.45;

      if (inScreen && (lod === 'micro' || allowSmallGraphMicro || isSel || isHi)) {
        exactScreenNodes.push(dn);
      } else if (lod === 'meso' && inScreen && !isDim) {
        // Meso WebGL compact label + GPU proportional bar preview for 10k-node fluid inspection
        const evalNode = state.report.nodeEvaluations[dn.id];
        const side = dn.barSide;

        if (evalNode) {
          const previewSegs =
            dn.role === 'source'
              ? evalNode.ownSegments.slice(0, 3)
              : [...evalNode.ownSegments, ...evalNode.incomingSegments].slice(0, 4);
          if (previewSegs.length > 0) {
            let cursorX = side === 'left' ? dn.x - dn.width / 2 - 12 : dn.x + dn.width / 2 + 12;
            const barH = 10;
            const barY = dn.y + 8;
            for (const seg of previewSegs) {
              const bw = Math.max(10, Math.min(36, Math.round(seg.length * 0.25)));
              const bx = side === 'left' ? cursorX - bw : cursorX;
              nodeGfx.roundRect(bx, barY, bw, barH, 2);
              nodeGfx.fill({color: hexToNum(seg.fillColor, 0x2563eb), alpha: 0.9});
              cursorX = side === 'left' ? bx - 3 : bx + bw + 3;
            }
          }
        }

        if (labelPoolIdx < 90) {
          const t = getPooledText();
          t.text = dn.name.length > 16 ? `${dn.name.slice(0, 15)}…` : dn.name;
          t.style.fontSize = 12;
          t.style.fill = isHi ? state.activeAccentColor : colors.textPrimary;
          t.alpha = 0.95;
          t.anchor.set(side === 'left' ? 1 : 0, 0.5);
          t.position.set(
            side === 'left' ? dn.x - dn.width / 2 - 10 : dn.x + dn.width / 2 + 10,
            dn.y - 4
          );
        }
      }
    }

    // Hide unused pooled text objects
    for (let i = labelPoolIdx; i < refs.textPool.length; i++) {
      refs.textPool[i].visible = false;
    }

    // Skip React overlay list reconciliation while actively dragging or tweening
    if (!refs.dragNodeId && !refs.dragGroupId && !refs.dragCollapsedProxyId) {
      const allowSmallGraphMicro =
        state.spatialData.domainNodeMap.size <= 36 && cam.zoom >= 0.45;
      let nextMicro: CanvasNode[] = [];
      if ((lod === 'micro' || allowSmallGraphMicro) && exactScreenNodes.length <= maxExactDomNodes) {
        nextMicro = exactScreenNodes;
      } else if (
        exactScreenNodes.length > 0 &&
        exactScreenNodes.length <= 18 &&
        (state.selectedNodeId || state.selectedNodeIds.length > 0 || state.isFlowTracing)
      ) {
        nextMicro = exactScreenNodes.filter(
          (n) =>
            n.id === state.selectedNodeId ||
            state.selectedNodeIds.includes(n.id) ||
            state.highlightedNodeIds.has(n.id)
        );
      }

      const nextIds = nextMicro.map((n) => n.id);
      const nextKey = nextIds.join('|');
      if (nextKey !== lastMicroIdsKeyRef.current) {
        lastMicroIdsKeyRef.current = nextKey;
        setMicroVisibleIds(nextIds);
      }
    }

    syncTickerState();
  }, [syncTickerState]);

  const redrawDragOverlay = useCallback(() => {
    const refs = pixiRefs.current;
    const dGroupGfx = refs.dragGroupGfx;
    const dEdgeGfx = refs.dragEdgeGfx;
    const dNodeGfx = refs.dragNodeGfx;
    if (!refs.app || !dGroupGfx || !dEdgeGfx || !dNodeGfx) return;

    const state = latestRef.current;
    const colors = getBlueprintThemeColors(state.themeMode);
    const lod = getLodTier(refs.cam.zoom);

    dGroupGfx.clear();
    dEdgeGfx.clear();
    dNodeGfx.clear();

    const livePosMap = new Map<string, {x: number; y: number}>();
    for (const [nid, dn] of state.spatialData.domainNodeMap) {
      livePosMap.set(nid, {x: dn.x, y: dn.y});
    }
    const groupBoundsMap = computeGroupBoundsMap(
      state.displayNodes,
      state.groups,
      livePosMap,
      state.footprints,
      refs.liveGroupAnchorPos.size > 0 ? refs.liveGroupAnchorPos : undefined
    );
    refs.activeGroupBounds = groupBoundsMap;

    for (const grp of state.groups) {
      if (grp.collapsed) continue;
      const b = groupBoundsMap.get(grp.id);
      const existing = state.spatialData.nodeGeomMap.get(grp.id);
      if (b && existing) {
        existing.x = b.x;
        existing.y = b.y;
        existing.width = b.width;
        existing.height = b.height;
      }
    }

    if (state.showGroups && refs.dragActiveGroupIds.size > 0) {
      const sortedDragGroups = state.groups
        .filter((g) => !g.collapsed && refs.dragActiveGroupIds.has(g.id) && groupBoundsMap.has(g.id))
        .sort(
          (a, b) =>
            (groupBoundsMap.get(a.id)?.depth ?? 0) - (groupBoundsMap.get(b.id)?.depth ?? 0)
        );
      for (const grp of sortedDragGroups) {
        const b = groupBoundsMap.get(grp.id)!;
        const isSelGrp = state.selectedGroupId === grp.id;
        const isErrGrp = state.errorGroupIds.has(grp.id);
        const isWarnGrp = !isErrGrp && state.warningGroupIds.has(grp.id);
        const isNested = b.depth > 0;
        const gAlpha = state.hasActiveHighlight && !isSelGrp ? 0.25 : 0.94;
        const fillAlpha = isNested ? 0.2 : 0.11;
        const strokeColor = isErrGrp
          ? 0xe11d48
          : isWarnGrp
            ? 0xd97706
            : isSelGrp
              ? colors.nodeSelectedStroke
              : colors.groupStroke;
        const strokeWidth = isSelGrp || isErrGrp ? 2.1 : isNested ? 1.3 : 1.7;

        dGroupGfx.roundRect(b.minX, b.minY, b.width, b.height, 10);
        dGroupGfx.fill({color: colors.groupFill, alpha: fillAlpha});
        dGroupGfx.roundRect(b.minX + 1, b.minY + 1, Math.max(40, b.width - 2), 26, 9);
        dGroupGfx.fill({
          color: isSelGrp ? colors.nodeSelectedFill : colors.groupFill,
          alpha: state.hasActiveHighlight && !isSelGrp ? 0.16 : isNested ? 0.36 : 0.28,
        });
        drawDashedPolyline(
          dGroupGfx,
          [
            {x: b.minX, y: b.minY},
            {x: b.maxX, y: b.minY},
            {x: b.maxX, y: b.maxY},
            {x: b.minX, y: b.maxY},
            {x: b.minX, y: b.minY},
          ],
          strokeWidth,
          strokeColor,
          gAlpha,
          isNested ? 4 : 8,
          isNested ? 4 : 5
        );
      }
    }

    const effectiveHighlights = state.selectedEdgeId
      ? new Set([...state.highlightedEdgeIds, state.selectedEdgeId])
      : state.highlightedEdgeIds;
    const effectiveHasHighlight = state.hasActiveHighlight || state.selectedEdgeId !== null;
    const edgeAccent = state.selectedEdgeId
      ? state.themeMode === 'dark'
        ? '#38bdf8'
        : '#2563eb'
      : state.activeAccentColor;

    const dragEdgesToDraw = refs.dragIncidentEdges
      .map((item) => {
        const src = state.spatialData.nodeGeomMap.get(item.edge.sourceId);
        const dst = state.spatialData.nodeGeomMap.get(item.edge.targetId);
        if (!src || !dst) return null;
        const liveCps = refs.liveDragEdgeCpsMap.get(item.edge.id);
        const effectiveEdge = liveCps ? {...item.edge, controlPoints: liveCps} : item.edge;
        const proj = projectVisualEdge(
          effectiveEdge,
          effectiveHighlights,
          effectiveHasHighlight,
          state.isFlowTracing,
          edgeAccent,
          state.edgeColorOverrides,
          undefined,
          state.themeMode
        );
        const isErrEdge = state.errorEdgeIds.has(item.edge.id);
        const zRank = proj.isDimmed
          ? 0
          : proj.isHighlighted || state.selectedEdgeId === item.edge.id
            ? 4
            : isErrEdge
              ? 3
              : 1;
        return {item, effectiveEdge, src, dst, proj, isErrEdge, zRank};
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x))
      .sort((a, b) => a.zRank - b.zRank);

    const dragRoutingContext =
      dragEdgesToDraw.length > 0 && state.spatialData.nodeGeomMap.size <= 400
        ? buildEdgeRoutingContext(
            state.spatialData.nodeGeomMap,
            dragEdgesToDraw.map((d) => d.effectiveEdge),
            state.spatialData.footprints,
            {
              isFeedbackFn: isEdgeFeedback,
              forceAutoRouting: Boolean(state.tracePositionOverrides),
            }
          )
        : state.spatialData.routingContext;

    for (const entry of dragEdgesToDraw) {
      const {item, effectiveEdge, src, dst, proj, isErrEdge} = entry;
      const sampled = sampleEdgeGeometry(
        src,
        dst,
        effectiveEdge,
        proj.isFeedback,
        item.feedbackIndex,
        state.edgeRoutingMode,
        Boolean(state.tracePositionOverrides && proj.isHighlighted),
        dragRoutingContext
      );
      const strokeNum =
        isErrEdge && !proj.isDimmed && !proj.isHighlighted
          ? 0xe11d48
          : hexToNum(proj.strokeColor, colors.nodeStroke);
      const alpha = proj.isDimmed ? 0.14 : 0.96;
      const strokeW = proj.isHighlighted ? 2.6 : isErrEdge ? 2.4 : lod === 'macro' ? 1.25 : 1.7;
      drawSolidPolyline(dEdgeGfx, sampled.points, strokeW + 3.6, colors.canvasBg, 0.92);
      if (proj.strokePattern === 'dashed') {
        drawDashedPolyline(dEdgeGfx, sampled.points, strokeW, strokeNum, alpha, 6, 5);
      } else {
        drawSolidPolyline(dEdgeGfx, sampled.points, strokeW, strokeNum, alpha);
      }
      if (lod !== 'macro' || proj.isHighlighted || isErrEdge) {
        drawArrowHead(
          dEdgeGfx,
          sampled.points,
          strokeNum,
          alpha,
          proj.isHighlighted || isErrEdge ? 8.5 : 6.5
        );
      }
    }

    for (const item of refs.dragMemberSpatialNodes) {
      if (item.kind === 'collapsedGroup') {
        const cg = state.spatialData.collapsedMap.get(item.id);
        if (!cg) continue;
        const isSelProxy = state.selectedGroupId === cg.group.id;
        const x = cg.x - cg.width / 2;
        const y = cg.y - cg.height / 2;
        dNodeGfx.roundRect(x, y, cg.width, cg.height, 8);
        dNodeGfx.fill({color: isSelProxy ? colors.nodeSelectedFill : colors.proxyFill, alpha: 0.96});
        dNodeGfx.stroke({width: isSelProxy ? 2.6 : 2, color: colors.proxyBorder, alpha: 0.94});
        continue;
      }
      const dn = state.spatialData.domainNodeMap.get(item.id);
      if (!dn) continue;
      const isSel =
        state.selectedNodeId === dn.id || state.selectedNodeIds.includes(dn.id);
      const isHi = state.highlightedNodeIds.has(dn.id);
      const isDim = state.hasActiveHighlight && !isHi && !isSel;
      const alpha = isDim ? 0.2 : 1;
      const strokeCol = isSel
        ? colors.nodeSelectedStroke
        : isHi
          ? hexToNum(state.activeAccentColor, colors.nodeSelectedStroke)
          : colors.nodeStroke;
      const fillCol = isSel ? colors.nodeSelectedFill : colors.nodeFill;
      const strokeW = isSel || isHi ? 2.4 : lod === 'macro' ? 1.4 : 1.75;
      const pad = 2.5;
      if (dn.shape === 'circle') {
        dNodeGfx.circle(dn.x, dn.y, Math.min(dn.width, dn.height) / 2 - pad);
      } else if (dn.shape === 'diamond') {
        const hw = dn.width / 2 - pad;
        const hh = dn.height / 2 - pad;
        dNodeGfx.poly([dn.x, dn.y - hh, dn.x + hw, dn.y, dn.x, dn.y + hh, dn.x - hw, dn.y]);
      } else {
        const hw = dn.width / 2 - pad;
        const hh = dn.height / 2 - pad;
        dNodeGfx.roundRect(dn.x - hw, dn.y - hh, hw * 2, hh * 2, 3);
      }
      dNodeGfx.fill({color: fillCol, alpha});
      dNodeGfx.stroke({width: strokeW, color: strokeCol, alpha});
    }

    if (!refs.app.ticker.started) {
      refs.app.render();
    }
  }, []);

  // Initialize PixiJS 8 WebGL2 Engine
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let cancelled = false;
    let mountedCanvas: HTMLCanvasElement | null = null;
    setWebglError(null);
    setWebglContextLost(false);
    const app = new PIXI.Application();

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      if (!cancelled) {
        setWebglContextLost(true);
      }
    };
    const handleContextRestored = () => {
      if (!cancelled) {
        setWebglContextLost(false);
        drawGrid();
        rebuildScene(true);
      }
    };

    if (typeof window !== 'undefined' && window.matchMedia) {
      pixiRefs.current.reducedMotion = window.matchMedia(
        '(prefers-reduced-motion: reduce)'
      ).matches;
    }

    const themeColors = getBlueprintThemeColors(latestRef.current.themeMode);

    app
      .init({
        resizeTo: host,
        antialias: true,
        resolution: Math.min(window.devicePixelRatio || 1, 2),
        autoDensity: true,
        autoStart: false,
        backgroundColor: themeColors.canvasBg,
        backgroundAlpha: 1,
      })
      .then(() => {
        if (cancelled) {
          app.destroy(true, {children: true});
          return;
        }

        mountedCanvas = app.canvas;
        mountedCanvas.addEventListener('webglcontextlost', handleContextLost, false);
        mountedCanvas.addEventListener('webglcontextrestored', handleContextRestored, false);

        host.prepend(app.canvas);
        app.canvas.style.position = 'absolute';
        app.canvas.style.inset = '0';
        app.canvas.style.width = '100%';
        app.canvas.style.height = '100%';
        app.canvas.style.display = 'block';

        const gridGfx = new PIXI.Graphics();
        const worldContainer = new PIXI.Container();
        const groupGfx = new PIXI.Graphics();
        const dragGroupGfx = new PIXI.Graphics();
        const edgeGfx = new PIXI.Graphics();
        const dragEdgeGfx = new PIXI.Graphics();
        const particleGfx = new PIXI.Graphics();
        const nodeGfx = new PIXI.Graphics();
        const dragNodeGfx = new PIXI.Graphics();
        const rubberBandGfx = new PIXI.Graphics();
        const labelLayer = new PIXI.Container();

        worldContainer.addChild(
          groupGfx,
          dragGroupGfx,
          edgeGfx,
          dragEdgeGfx,
          particleGfx,
          nodeGfx,
          dragNodeGfx,
          rubberBandGfx,
          labelLayer
        );
        app.stage.addChild(gridGfx, worldContainer);

        const refs = pixiRefs.current;
        refs.app = app;
        refs.gridGfx = gridGfx;
        refs.worldContainer = worldContainer;
        refs.groupGfx = groupGfx;
        refs.dragGroupGfx = dragGroupGfx;
        refs.edgeGfx = edgeGfx;
        refs.dragEdgeGfx = dragEdgeGfx;
        refs.particleGfx = particleGfx;
        refs.nodeGfx = nodeGfx;
        refs.dragNodeGfx = dragNodeGfx;
        refs.rubberBandGfx = rubberBandGfx;
        refs.labelLayer = labelLayer;

        // Center initial camera cleanly
        refs.cam = {
          x: Math.round(host.clientWidth / 2),
          y: Math.round(host.clientHeight / 2),
          zoom: 1,
        };
        worldContainer.position.set(refs.cam.x, refs.cam.y);
        worldContainer.scale.set(refs.cam.zoom);
        syncDomTransform();
        drawGrid();
        rebuildScene(true);

        // 60fps Tween, Particle & Rubberband/Marquee Loop
        let elapsedMs = 0;
        app.ticker.add((ticker) => {
          elapsedMs += ticker.deltaMS;

          // Smoothly animate non-destructive trace mainline straightening & restore transitions
          if (refs.animActive) {
            refs.animProgress = Math.min(
              1,
              refs.animProgress + (refs.reducedMotion ? 1 : ticker.deltaMS / refs.animDurationMs)
            );
            const t = refs.animProgress;
            const ease = 1 - Math.pow(1 - t, 3);
            const lState = latestRef.current;

            for (const [nid, targetPos] of refs.animTargetPos) {
              const startPos = refs.animStartPos.get(nid) ?? targetPos;
              const cx = startPos.x + (targetPos.x - startPos.x) * ease;
              const cy = startPos.y + (targetPos.y - startPos.y) * ease;
              refs.animCurrentPos.set(nid, {x: cx, y: cy});

              const geom = lState.spatialData.nodeGeomMap.get(nid);
              const dn = lState.spatialData.domainNodeMap.get(nid);
              if (geom) {
                geom.x = cx;
                geom.y = cy;
              }
              if (dn) {
                dn.x = cx;
                dn.y = cy;
              }
              const domEl = nodeOverlayElsRef.current.get(nid);
              if (domEl) {
                domEl.style.left = `${cx}px`;
                domEl.style.top = `${cy}px`;
              }
            }
            rebuildScene(true);
            if (t >= 1) {
              refs.animActive = false;
              syncTickerState();
            }
          }

          const pGfx = refs.particleGfx;
          if (pGfx) {
            pGfx.clear();
            const active = refs.activeSampledEdges;
            if (!refs.reducedMotion && active.length > 0) {
              const colors = getBlueprintThemeColors(latestRef.current.themeMode);
              const accHex = latestRef.current.activeAccentColor;
              const overrides = latestRef.current.edgeColorOverrides;
              for (const se of active) {
                const edgeColor = hexToNum(overrides?.[se.edge.id] ?? accHex, 0x2563eb);
                if (!se.isFeedback) {
                  const basePhase = (elapsedMs / 1400) % 1;
                  for (const offset of [0, 0.33, 0.66]) {
                    const pt = evalPointOnPolylineRaw(
                      se.points,
                      se.cumLengths,
                      se.totalLength,
                      (basePhase + offset) % 1
                    );
                    pGfx.circle(pt.x, pt.y, 4.3);
                    pGfx.fill({color: edgeColor});
                    pGfx.stroke({width: 1.5, color: colors.beadBorder});
                  }
                } else {
                  const basePhase = (elapsedMs / 2100) % 1;
                  for (const offset of [0, 0.5]) {
                    const pt = evalPointOnPolylineRaw(
                      se.points,
                      se.cumLengths,
                      se.totalLength,
                      (basePhase + offset) % 1
                    );
                    pGfx.circle(pt.x, pt.y, 4.4);
                    pGfx.fill({color: colors.hollowCenter});
                    pGfx.stroke({width: 2.3, color: edgeColor});
                  }
                }
              }
            }
          }

          // Live Rubberband, Magnetic Target Snap, Self-Loop/Feedback Preview & Marquee Box (60fps)
          const rbGfx = refs.rubberBandGfx;
          if (rbGfx) {
            rbGfx.clear();
            const lState = latestRef.current;

            if (refs.marqueeStartWorld && refs.marqueeCurrentWorld) {
              const mx = Math.min(refs.marqueeStartWorld.x, refs.marqueeCurrentWorld.x);
              const my = Math.min(refs.marqueeStartWorld.y, refs.marqueeCurrentWorld.y);
              const mw = Math.abs(refs.marqueeCurrentWorld.x - refs.marqueeStartWorld.x);
              const mh = Math.abs(refs.marqueeCurrentWorld.y - refs.marqueeStartWorld.y);
              const mCol = lState.themeMode === 'dark' ? 0x38bdf8 : 0x2563eb;
              rbGfx.rect(mx, my, mw, mh);
              rbGfx.fill({color: mCol, alpha: 0.1});
              rbGfx.stroke({width: 1.5, color: mCol, alpha: 0.9});
            }

            const startId = refs.rubberStartNodeId ?? lState.connectingFromNodeId;
            const cursor = refs.rubberWorldCursor;

            if (startId) {
              const normStartId = startId.startsWith('group-proxy-')
                ? startId.slice('group-proxy-'.length)
                : startId;
              const src =
                lState.spatialData.nodeGeomMap.get(startId) ??
                lState.spatialData.nodeGeomMap.get(normStartId);
              if (src) {
                const isDark = lState.themeMode === 'dark';
                const blueCol = isDark ? 0x38bdf8 : 0x2563eb;
                const amberCol = isDark ? 0xfbbf24 : 0xf59e0b;
                const roseCol = 0xe11d48;

                const srcAnchorCol = src.role === 'sink' ? amberCol : blueCol;
                if (src.shape === 'circle') {
                  rbGfx.circle(src.x, src.y, src.width / 2 + 5);
                } else if (src.shape === 'diamond') {
                  const hw = src.width / 2 + 5;
                  const hh = src.height / 2 + 5;
                  rbGfx.poly([
                    src.x,
                    src.y - hh,
                    src.x + hw,
                    src.y,
                    src.x,
                    src.y + hh,
                    src.x - hw,
                    src.y,
                  ]);
                } else {
                  rbGfx.roundRect(
                    src.x - src.width / 2 - 5,
                    src.y - src.height / 2 - 5,
                    src.width + 10,
                    src.height + 10,
                    6
                  );
                }
                rbGfx.stroke({width: 2, color: srcAnchorCol, alpha: 0.55});

                const hover = refs.hoverConnectTarget;
                const normHoverId = hover?.nodeId.startsWith('group-proxy-')
                  ? hover.nodeId.slice('group-proxy-'.length)
                  : hover?.nodeId;
                const dst = hover
                  ? lState.spatialData.nodeGeomMap.get(hover.nodeId) ??
                    (normHoverId ? lState.spatialData.nodeGeomMap.get(normHoverId) : undefined)
                  : null;

                if (dst && hover) {
                  const isFeedbackKind =
                    hover.kind === 'self_loop' ||
                    hover.kind === 'cycle_feedback' ||
                    hover.kind === 'sink_feedback';
                  const isDup = hover.kind === 'duplicate';
                  const previewCol = isDup ? roseCol : isFeedbackKind ? amberCol : blueCol;

                  const pulseExpand = refs.reducedMotion ? 0 : Math.sin(elapsedMs / 170) * 1.6;
                  const haloPad = 7 + pulseExpand;
                  if (dst.shape === 'circle') {
                    rbGfx.circle(dst.x, dst.y, dst.width / 2 + haloPad + 3);
                    rbGfx.stroke({width: 7, color: previewCol, alpha: 0.22});
                    rbGfx.circle(dst.x, dst.y, dst.width / 2 + haloPad);
                    rbGfx.stroke({width: 2.6, color: previewCol, alpha: 0.96});
                  } else if (dst.shape === 'diamond') {
                    const hwO = dst.width / 2 + haloPad + 3;
                    const hhO = dst.height / 2 + haloPad + 3;
                    rbGfx.poly([
                      dst.x,
                      dst.y - hhO,
                      dst.x + hwO,
                      dst.y,
                      dst.x,
                      dst.y + hhO,
                      dst.x - hwO,
                      dst.y,
                    ]);
                    rbGfx.stroke({width: 7, color: previewCol, alpha: 0.22});
                    const hw = dst.width / 2 + haloPad;
                    const hh = dst.height / 2 + haloPad;
                    rbGfx.poly([
                      dst.x,
                      dst.y - hh,
                      dst.x + hw,
                      dst.y,
                      dst.x,
                      dst.y + hh,
                      dst.x - hw,
                      dst.y,
                    ]);
                    rbGfx.stroke({width: 2.6, color: previewCol, alpha: 0.96});
                  } else {
                    const padO = haloPad + 3;
                    rbGfx.roundRect(
                      dst.x - dst.width / 2 - padO,
                      dst.y - dst.height / 2 - padO,
                      dst.width + padO * 2,
                      dst.height + padO * 2,
                      8
                    );
                    rbGfx.stroke({width: 7, color: previewCol, alpha: 0.22});
                    rbGfx.roundRect(
                      dst.x - dst.width / 2 - haloPad,
                      dst.y - dst.height / 2 - haloPad,
                      dst.width + haloPad * 2,
                      dst.height + haloPad * 2,
                      7
                    );
                    rbGfx.stroke({width: 2.6, color: previewCol, alpha: 0.96});
                  }

                  const previewSample = samplePreviewEdgeGeometry(
                    src,
                    dst,
                    {
                      id: '__connect_preview__',
                      sourceId: src.id,
                      targetId: dst.id,
                      isFeedback: isFeedbackKind,
                    },
                    isFeedbackKind,
                    0,
                    lState.edgeRoutingMode,
                    lState.spatialData.nodeGeomMap,
                    lState.spatialData.footprints
                  );
                  drawSolidPolyline(rbGfx, previewSample.points, 8.5, previewCol, 0.16);
                  if (isFeedbackKind || isDup) {
                    drawDashedPolyline(rbGfx, previewSample.points, 2.6, previewCol, 0.96, 7, 5);
                  } else {
                    drawSolidPolyline(rbGfx, previewSample.points, 2.6, previewCol, 0.96);
                  }
                  drawArrowHead(rbGfx, previewSample.points, previewCol, 0.98, 9.5);

                  if (!refs.reducedMotion && !isDup) {
                    const phase = (elapsedMs / (isFeedbackKind ? 1600 : 1100)) % 1;
                    const pPt = evalPointOnPolylineRaw(
                      previewSample.points,
                      previewSample.cumLengths,
                      previewSample.totalLength,
                      phase
                    );
                    rbGfx.circle(pPt.x, pPt.y, 4.6);
                    if (isFeedbackKind) {
                      rbGfx.fill({color: isDark ? 0x0b111a : 0xf7f8fa});
                      rbGfx.stroke({width: 2.4, color: previewCol});
                    } else {
                      rbGfx.fill({color: previewCol});
                      rbGfx.stroke({width: 1.5, color: isDark ? 0x0b111a : 0xffffff});
                    }
                  }
                } else if (cursor) {
                  const isSinkSrc = src.role === 'sink';
                  const col = isSinkSrc ? amberCol : blueCol;
                  const {points: guidePts} = sampleAdaptiveCubicBezier(
                    {x: src.x, y: src.y},
                    {x: cursor.x, y: cursor.y},
                    20,
                    {portAxis: 'auto'}
                  );
                  drawDashedPolyline(rbGfx, guidePts, 2, col, 0.88, 6, 4);
                  rbGfx.circle(cursor.x, cursor.y, 4);
                  rbGfx.fill({color: col, alpha: 0.95});
                }
              }
            }

            const rec = refs.liveEdgeReconnect;
            if (rec) {
              const normFixed = rec.fixedNodeId.startsWith('group-proxy-')
                ? rec.fixedNodeId.slice('group-proxy-'.length)
                : rec.fixedNodeId;
              const fixedGeom =
                lState.spatialData.nodeGeomMap.get(rec.fixedNodeId) ??
                lState.spatialData.nodeGeomMap.get(normFixed);
              if (fixedGeom) {
                const isDark = lState.themeMode === 'dark';
                const blueCol = isDark ? 0x38bdf8 : 0x2563eb;
                const amberCol = isDark ? 0xfbbf24 : 0xf59e0b;
                const roseCol = 0xe11d48;

                rbGfx.circle(fixedGeom.x, fixedGeom.y, Math.max(fixedGeom.width, fixedGeom.height) / 2 + 5);
                rbGfx.stroke({width: 2, color: blueCol, alpha: 0.55});

                const normHover = rec.hoverTargetId?.startsWith('group-proxy-')
                  ? rec.hoverTargetId.slice('group-proxy-'.length)
                  : rec.hoverTargetId;
                const targetGeom = rec.hoverTargetId
                  ? lState.spatialData.nodeGeomMap.get(rec.hoverTargetId) ??
                    (normHover ? lState.spatialData.nodeGeomMap.get(normHover) : undefined)
                  : null;

                if (targetGeom) {
                  const isFeedbackKind =
                    rec.kind === 'self_loop' ||
                    rec.kind === 'cycle_feedback' ||
                    rec.kind === 'sink_feedback';
                  const isDup = rec.kind === 'duplicate';
                  const previewCol = isDup ? roseCol : isFeedbackKind ? amberCol : blueCol;
                  const pulseExpand = refs.reducedMotion ? 0 : Math.sin(elapsedMs / 170) * 1.6;
                  const haloPad = 7 + pulseExpand;

                  if (targetGeom.shape === 'circle') {
                    rbGfx.circle(targetGeom.x, targetGeom.y, targetGeom.width / 2 + haloPad + 3);
                    rbGfx.stroke({width: 7, color: previewCol, alpha: 0.22});
                    rbGfx.circle(targetGeom.x, targetGeom.y, targetGeom.width / 2 + haloPad);
                    rbGfx.stroke({width: 2.6, color: previewCol, alpha: 0.96});
                  } else if (targetGeom.shape === 'diamond') {
                    const hwO = targetGeom.width / 2 + haloPad + 3;
                    const hhO = targetGeom.height / 2 + haloPad + 3;
                    rbGfx.poly([
                      targetGeom.x,
                      targetGeom.y - hhO,
                      targetGeom.x + hwO,
                      targetGeom.y,
                      targetGeom.x,
                      targetGeom.y + hhO,
                      targetGeom.x - hwO,
                      targetGeom.y,
                    ]);
                    rbGfx.stroke({width: 7, color: previewCol, alpha: 0.22});
                    const hw = targetGeom.width / 2 + haloPad;
                    const hh = targetGeom.height / 2 + haloPad;
                    rbGfx.poly([
                      targetGeom.x,
                      targetGeom.y - hh,
                      targetGeom.x + hw,
                      targetGeom.y,
                      targetGeom.x,
                      targetGeom.y + hh,
                      targetGeom.x - hw,
                      targetGeom.y,
                    ]);
                    rbGfx.stroke({width: 2.6, color: previewCol, alpha: 0.96});
                  } else {
                    const padO = haloPad + 3;
                    rbGfx.roundRect(
                      targetGeom.x - targetGeom.width / 2 - padO,
                      targetGeom.y - targetGeom.height / 2 - padO,
                      targetGeom.width + padO * 2,
                      targetGeom.height + padO * 2,
                      8
                    );
                    rbGfx.stroke({width: 7, color: previewCol, alpha: 0.22});
                    rbGfx.roundRect(
                      targetGeom.x - targetGeom.width / 2 - haloPad,
                      targetGeom.y - targetGeom.height / 2 - haloPad,
                      targetGeom.width + haloPad * 2,
                      targetGeom.height + haloPad * 2,
                      7
                    );
                    rbGfx.stroke({width: 2.6, color: previewCol, alpha: 0.96});
                  }

                  const origEdge = lState.edges.find((ed) => ed.id === rec.edgeId);
                  const previewSrc = rec.endpoint === 'target' ? fixedGeom : targetGeom;
                  const previewDst = rec.endpoint === 'target' ? targetGeom : fixedGeom;
                  const isReanchor =
                    normHover === rec.origNodeId || rec.hoverTargetId === rec.origNodeId;
                  const previewSample = samplePreviewEdgeGeometry(
                    previewSrc,
                    previewDst,
                    {
                      id: '__reconnect_preview__',
                      sourceId: previewSrc.id,
                      targetId: previewDst.id,
                      isFeedback: isFeedbackKind,
                      sourceAnchorAngle:
                        rec.endpoint === 'source'
                          ? rec.hoverAnchorAngle ?? undefined
                          : origEdge?.sourceAnchorAngle,
                      targetAnchorAngle:
                        rec.endpoint === 'target'
                          ? rec.hoverAnchorAngle ?? undefined
                          : origEdge?.targetAnchorAngle,
                      controlPoints: isReanchor ? origEdge?.controlPoints : undefined,
                    },
                    isFeedbackKind,
                    0,
                    lState.edgeRoutingMode,
                    lState.spatialData.nodeGeomMap,
                    lState.spatialData.footprints
                  );
                  drawSolidPolyline(rbGfx, previewSample.points, 8.5, previewCol, 0.16);
                  if (isFeedbackKind || isDup) {
                    drawDashedPolyline(rbGfx, previewSample.points, 2.6, previewCol, 0.96, 7, 5);
                  } else {
                    drawSolidPolyline(rbGfx, previewSample.points, 2.6, previewCol, 0.96);
                  }
                  drawArrowHead(rbGfx, previewSample.points, previewCol, 0.98, 9.5);

                  // Render 8 magnetic perimeter port targets on the hovered node so users see attachable sides
                  const ptScale = Math.max(0.75, Math.min(2.8, 1 / Math.max(0.3, refs.cam.zoom)));
                  for (const portAngle of STANDARD_NODE_PORT_ANGLES) {
                    const pt = projectAngleToNodeBoundary(targetGeom, portAngle);
                    const isSnappedHere =
                      rec.hoverAnchorAngle !== null &&
                      Math.abs(rec.hoverAnchorAngle - portAngle) < 0.05;
                    const rDot = (isSnappedHere ? 5.8 : 3.4) * ptScale;
                    rbGfx.circle(pt.x, pt.y, rDot);
                    rbGfx.fill({color: isSnappedHere ? previewCol : 0xffffff, alpha: 0.96});
                    rbGfx.stroke({
                      width: (isSnappedHere ? 2.2 : 1.5) * ptScale,
                      color: isSnappedHere ? 0xffffff : previewCol,
                      alpha: 0.96,
                    });
                  }
                  if (rec.hoverAnchorPt && rec.hoverAnchorAngle !== null) {
                    const snappedToStd = STANDARD_NODE_PORT_ANGLES.some(
                      (a) => Math.abs(rec.hoverAnchorAngle! - a) < 0.05
                    );
                    if (!snappedToStd) {
                      rbGfx.circle(rec.hoverAnchorPt.x, rec.hoverAnchorPt.y, 5.4 * ptScale);
                      rbGfx.fill({color: previewCol, alpha: 0.96});
                      rbGfx.stroke({width: 2.0 * ptScale, color: 0xffffff, alpha: 0.96});
                    }
                  }
                } else {
                  const fromPt = rec.endpoint === 'target' ? {x: fixedGeom.x, y: fixedGeom.y} : rec.cursor;
                  const toPt = rec.endpoint === 'target' ? rec.cursor : {x: fixedGeom.x, y: fixedGeom.y};
                  const {points: guidePts} = sampleAdaptiveCubicBezier(fromPt, toPt, 20, {
                    portAxis: 'auto',
                  });
                  drawDashedPolyline(rbGfx, guidePts, 2.2, blueCol, 0.9, 6, 4);
                  drawArrowHead(rbGfx, guidePts, blueCol, 0.95, 8.5);
                  rbGfx.circle(rec.cursor.x, rec.cursor.y, 4.5);
                  rbGfx.fill({color: blueCol, alpha: 0.95});
                }
              }
            }
          }
        });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg =
          err instanceof Error && err.message
            ? err.message
            : '当前浏览器环境未能初始化 WebGL2 渲染上下文。';
        setWebglError(msg);
      });

    const ro = new ResizeObserver(() => {
      drawGrid();
      rebuildScene(true);
    });
    ro.observe(host);

    return () => {
      cancelled = true;
      ro.disconnect();
      if (mountedCanvas) {
        mountedCanvas.removeEventListener('webglcontextlost', handleContextLost);
        mountedCanvas.removeEventListener('webglcontextrestored', handleContextRestored);
        mountedCanvas = null;
      }
      if (handleSyncRafRef.current !== null) {
        window.cancelAnimationFrame(handleSyncRafRef.current);
        handleSyncRafRef.current = null;
      }
      const refs = pixiRefs.current;
      refs.textPool = [];
      refs.activeSampledEdges = [];
      if (refs.app) {
        refs.app.destroy(true, {children: true});
        refs.app = null;
      }
    };
  }, [drawGrid, rebuildScene, syncDomTransform, canvasRetryKey]);

  // Smoothly animate ONLY when entering, switching, or exiting straightened trace mainline mode
  useEffect(() => {
    const refs = pixiRefs.current;
    const isTracingNow = Boolean(tracePositionOverrides);
    const traceTransition =
      isTracingNow !== wasTracingRef.current ||
      (isTracingNow && tracePositionOverrides !== prevTraceOverridesRef.current);
    wasTracingRef.current = isTracingNow;
    prevTraceOverridesRef.current = tracePositionOverrides ?? null;

    const nextTargets = new Map<string, {x: number; y: number}>();
    let changed = false;
    for (const dn of displayNodes) {
      const target = {x: dn.x, y: dn.y};
      nextTargets.set(dn.id, target);
      const prev = refs.animCurrentPos.get(dn.id);
      if (prev && (Math.abs(prev.x - target.x) > 1 || Math.abs(prev.y - target.y) > 1)) {
        changed = true;
      }
    }

    if (
      traceTransition &&
      changed &&
      !refs.dragNodeId &&
      !refs.dragGroupId &&
      !refs.dragCollapsedProxyId
    ) {
      const startMap = new Map<string, {x: number; y: number}>();
      for (const dn of displayNodes) {
        startMap.set(dn.id, refs.animCurrentPos.get(dn.id) ?? {x: dn.x, y: dn.y});
      }
      refs.animStartPos = startMap;
      refs.animTargetPos = nextTargets;
      refs.animProgress = 0;
      refs.animActive = true;
      syncTickerState();
    } else {
      refs.animCurrentPos = nextTargets;
      refs.animActive = false;
    }
  }, [displayNodes, tracePositionOverrides, syncTickerState]);

  // Trigger Pixi rebuild whenever domain graph, report, theme, routing, highlight, or selection changes
  useEffect(() => {
    drawGrid();
    rebuildScene(true);
  }, [
    spatialData,
    footprints,
    report,
    themeMode,
    backgroundMode,
    displayMode,
    edgeRoutingMode,
    showGroups,
    selectedNodeId,
    selectedNodeIds,
    selectedGroupId,
    selectedEdgeId,
    connectingFromNodeId,
    highlightedNodeIds,
    highlightedEdgeIds,
    hasActiveHighlight,
    isFlowTracing,
    activeAccentColor,
    edgeColorOverrides,
    errorNodeIds,
    warningNodeIds,
    errorEdgeIds,
    warningEdgeIds,
    errorGroupIds,
    warningGroupIds,
    drawGrid,
    rebuildScene,
  ]);

  // Fit entire graph camera helper (reads latestRef so node edits/drags NEVER reset the camera)
  const fitCameraToNodes = useCallback(
    (targetIds?: string[], maxZoomLimit = 1.25) => {
      const host = hostRef.current;
      const refs = pixiRefs.current;
      const sd = latestRef.current.spatialData;
      const fps = latestRef.current.footprints;
      if (!host || !refs.worldContainer) return;

      const list =
        targetIds && targetIds.length > 0
          ? targetIds
              .map((id) => sd.nodeGeomMap.get(id))
              .filter((n): n is NonNullable<typeof n> => Boolean(n))
          : [...sd.nodeGeomMap.values()];

      if (list.length === 0) {
        refs.cam = {
          x: Math.round(host.clientWidth / 2),
          y: Math.round(host.clientHeight / 2),
          zoom: 1,
        };
      } else {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const n of list) {
          const fp = fps.get(n.id);
          const le = fp ? fp.leftExtent + 48 : n.width / 2 + 140;
          const re = fp ? fp.rightExtent + 48 : n.width / 2 + 180;
          const te = fp ? fp.topExtent + 48 : n.height / 2 + 70;
          const be = fp ? fp.bottomExtent + 48 : n.height / 2 + 70;
          minX = Math.min(minX, n.x - le);
          minY = Math.min(minY, n.y - te);
          maxX = Math.max(maxX, n.x + re);
          maxY = Math.max(maxY, n.y + be);
        }
        const bw = Math.max(120, maxX - minX);
        const bh = Math.max(120, maxY - minY);
        const vw = host.clientWidth || 1200;
        const vh = host.clientHeight || 800;
        const zoom = Math.max(
          0.04,
          Math.min(maxZoomLimit, Math.min((vw * 0.78) / bw, (vh * 0.78) / bh))
        );
        const cx = (minX + maxX) / 2;
        const cy = (minY + maxY) / 2;
        refs.cam = {
          zoom,
          x: Math.round(vw / 2 - cx * zoom),
          y: Math.round(vh / 2 - cy * zoom),
        };
      }

      refs.worldContainer.position.set(refs.cam.x, refs.cam.y);
      refs.worldContainer.scale.set(refs.cam.zoom);
      syncDomTransform();
      drawGrid();
      rebuildScene(true);
    },
    [syncDomTransform, drawGrid, rebuildScene]
  );

  useEffect(() => {
    fitCameraToNodes(undefined, 1.15);
  }, [fitViewCounter, fitCameraToNodes]);

  useEffect(() => {
    if (!focusNodesRequest || focusNodesRequest.ids.length === 0) return;
    fitCameraToNodes(focusNodesRequest.ids, focusNodesRequest.maxZoom ?? 1.25);
  }, [focusNodesRequest, fitCameraToNodes]);

  // Esc key cancels creation, box selection, or connecting mode (unless a modal is open)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        const s = useArchStore.getState();
        if (s.isCommandOpen || s.isHelpOpen || s.isExportOpen) return;
        if (activeTool !== 'select') setActiveTool('select');
        if (connectingFromNodeId) setConnectingFromNodeId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeTool, connectingFromNodeId, setActiveTool, setConnectingFromNodeId]);

  // O(log N) Hit-testing helpers
  const screenToWorld = useCallback((clientX: number, clientY: number) => {
    const host = hostRef.current;
    const {cam} = pixiRefs.current;
    if (!host) return {x: 0, y: 0};
    const rect = host.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    return {
      x: (sx - cam.x) / cam.zoom,
      y: (sy - cam.y) / cam.zoom,
    };
  }, []);

  const hitTestWorld = useCallback((wx: number, wy: number) => {
    const {
      spatialData: sd,
      edgeRoutingMode: rMode,
      showGroups: sGroups,
      tracePositionOverrides: tOverrides,
      highlightedEdgeIds: hiEdges,
    } = latestRef.current;
    const nodeHits = sd.nodeTree.search({minX: wx - 8, minY: wy - 8, maxX: wx + 8, maxY: wy + 8});
    if (nodeHits.length > 0) {
      let best = nodeHits[0];
      let bestD = Infinity;
      for (const h of nodeHits) {
        const g = sd.nodeGeomMap.get(h.id);
        if (!g) continue;
        const d = (g.x - wx) ** 2 + (g.y - wy) ** 2;
        if (d < bestD) {
          bestD = d;
          best = h;
        }
      }
      return {type: best.kind, id: best.id} as const;
    }

    const hitTolWorld = 12 / Math.max(0.2, pixiRefs.current.cam.zoom);
    const edgeCandidates = sd.edgeTree.search({
      minX: wx - hitTolWorld,
      minY: wy - hitTolWorld,
      maxX: wx + hitTolWorld,
      maxY: wy + hitTolWorld,
    });

    let bestEdgeId: string | null = null;
    let bestEdgeDist = hitTolWorld * hitTolWorld;
    for (const ec of edgeCandidates) {
      const s = sd.nodeGeomMap.get(ec.edge.sourceId);
      const t = sd.nodeGeomMap.get(ec.edge.targetId);
      if (!s || !t) continue;
      const sampled = sampleEdgeGeometry(
        s,
        t,
        ec.edge,
        isEdgeFeedback(ec.edge),
        ec.feedbackIndex,
        rMode,
        Boolean(tOverrides && hiEdges.has(ec.id)),
        sd.routingContext
      );
      for (let i = 1; i < sampled.points.length; i++) {
        const dSq = distToSegmentSq(
          wx,
          wy,
          sampled.points[i - 1].x,
          sampled.points[i - 1].y,
          sampled.points[i].x,
          sampled.points[i].y
        );
        if (dSq < bestEdgeDist) {
          bestEdgeDist = dSq;
          bestEdgeId = ec.id;
        }
      }
    }
    if (bestEdgeId) return {type: 'edge', id: bestEdgeId} as const;

    // Hit-test expanded domain header bars, border perimeter, or empty leaf domain interiors (deepest nested domain wins)
    if (sGroups) {
      const curGroups = latestRef.current.groups;
      const boundsList = [...pixiRefs.current.activeGroupBounds.values()].sort(
        (a, b) => b.depth - a.depth
      );
      const borderTol = 10 / Math.max(0.25, pixiRefs.current.cam.zoom);
      for (const b of boundsList) {
        const inOuterX = wx >= b.minX - borderTol && wx <= b.maxX + borderTol;
        const inOuterY = wy >= b.minY - borderTol && wy <= b.maxY + borderTol;
        if (!inOuterX || !inOuterY) continue;
        const grp = curGroups.find((g) => g.id === b.groupId);
        const isEmptyLeaf =
          Boolean(grp) &&
          grp!.nodeIds.length === 0 &&
          !curGroups.some((c) => c.parentGroupId === grp!.id);
        const inHeader = wy <= b.minY + 34 && wx >= b.minX && wx <= b.maxX;
        const nearLeftRight =
          Math.abs(wx - b.minX) <= borderTol || Math.abs(wx - b.maxX) <= borderTol;
        const nearTopBottom =
          Math.abs(wy - b.minY) <= borderTol || Math.abs(wy - b.maxY) <= borderTol;
        if (inHeader || nearLeftRight || nearTopBottom || isEmptyLeaf) {
          return {type: 'group', id: b.groupId} as const;
        }
      }
    }

    return null;
  }, []);

  const hitTestConnectNode = useCallback(
    (wx: number, wy: number, tightOriginNodeId?: string): string | null => {
      const {spatialData: sd, showGroups: sGroups} = latestRef.current;
      const snapPad = 18 / Math.max(0.35, pixiRefs.current.cam.zoom);
      const hits = sd.nodeTree.search({
        minX: wx - snapPad,
        minY: wy - snapPad,
        maxX: wx + snapPad,
        maxY: wy + snapPad,
      });
      let bestId: string | null = null;
      let bestDist = Infinity;
      for (const h of hits) {
        const g = sd.nodeGeomMap.get(h.id);
        if (!g) continue;
        const normH = h.id.startsWith('group-proxy-') ? h.id.slice('group-proxy-'.length) : h.id;
        const isTightOrigin =
          Boolean(tightOriginNodeId) &&
          (h.id === tightOriginNodeId || normH === tightOriginNodeId);
        if (isTightOrigin) {
          // Match exact node shape + tight rim pad so dragging along any side re-anchors cleanly
          // while pulling away into empty space detaches immediately.
          const rimPad = 14 / Math.max(0.35, pixiRefs.current.cam.zoom);
          const dx = Math.abs(wx - g.x);
          const dy = Math.abs(wy - g.y);
          const hw = g.width / 2;
          const hh = g.height / 2;
          let insideRim = false;
          if (g.shape === 'circle') {
            insideRim = Math.hypot(dx, dy) <= Math.min(hw, hh) + rimPad;
          } else if (g.shape === 'diamond') {
            insideRim = dx / (hw + rimPad) + dy / (hh + rimPad) <= 1.02;
          } else {
            insideRim = dx <= hw + rimPad && dy <= hh + rimPad;
          }
          if (!insideRim) continue;
        } else {
          const halfW = g.width / 2 + snapPad;
          const halfH = g.height / 2 + snapPad;
          if (Math.abs(wx - g.x) > halfW || Math.abs(wy - g.y) > halfH) continue;
        }
        const d = (g.x - wx) ** 2 + (g.y - wy) ** 2;
        if (d < bestDist) {
          bestDist = d;
          bestId = h.id;
        }
      }
      if (bestId) return bestId;

      // Also allow snapping directly onto expanded domain header bars for abstract domain wiring
      if (sGroups) {
        const boundsList = [...pixiRefs.current.activeGroupBounds.values()].sort(
          (a, b) => b.depth - a.depth
        );
        for (const b of boundsList) {
          const proxyId = `group-proxy-${b.groupId}`;
          const isTightOrigin =
            Boolean(tightOriginNodeId) &&
            (b.groupId === tightOriginNodeId || proxyId === tightOriginNodeId);
          if (isTightOrigin) continue;
          if (wx >= b.minX && wx <= b.maxX && wy >= b.minY && wy <= b.minY + 32) {
            return proxyId;
          }
        }
      }
      return null;
    },
    []
  );

  const resolveEndpointDisplayName = useCallback((id: string): string => {
    const norm = id.startsWith('group-proxy-') ? id.slice('group-proxy-'.length) : id;
    const {spatialData: sd, groups: grps} = latestRef.current;
    const dn = sd.domainNodeMap.get(norm);
    if (dn) return dn.name;
    const grp = grps.find((g) => g.id === norm);
    return grp ? `[域] ${grp.title}` : norm;
  }, []);

  const classifyConnection = useCallback(
    (sourceId: string, targetId: string): ConnectPreviewKind => {
      const normSrc = sourceId.startsWith('group-proxy-')
        ? sourceId.slice('group-proxy-'.length)
        : sourceId;
      const normDst = targetId.startsWith('group-proxy-')
        ? targetId.slice('group-proxy-'.length)
        : targetId;
      const {
        nodes: curNodes,
        edges: curEdges,
        groups: curGroups,
        spatialData: sd,
      } = latestRef.current;
      const duplicate = curEdges.some(
        (e) => e.sourceId === normSrc && e.targetId === normDst
      );
      if (duplicate) return 'duplicate';
      if (normSrc === normDst) return 'self_loop';
      const src = sd.nodeGeomMap.get(normSrc);
      if (src?.role === 'sink') return 'sink_feedback';
      if (wouldCreateForwardCycle(curNodes, curEdges, normSrc, normDst, curGroups)) {
        return 'cycle_feedback';
      }
      return 'forward';
    },
    []
  );

  const commitConnectionWithToast = useCallback(
    (sourceId: string, targetId: string) => {
      const srcName = resolveEndpointDisplayName(sourceId);
      const dstName = resolveEndpointDisplayName(targetId);
      const kind = classifyConnection(sourceId, targetId);
      if (kind === 'duplicate') {
        toast.info(`「${srcName}」与「${dstName}」之间已存在连线`);
        return;
      }
      connectEdge(sourceId, targetId);
      if (kind === 'self_loop') {
        toast.success(`已建立虚线反馈自环：${srcName} ⤏ ${srcName}`);
      } else if (kind === 'cycle_feedback') {
        toast.success(`检测到拓扑闭环，已自动设为虚线反馈：${srcName} ⤏ ${dstName}`);
      } else if (kind === 'sink_feedback') {
        toast.info(`结束边界回流已设为虚线反馈：${srcName} ⤏ ${dstName}`);
      } else {
        toast.success(`已建立前向实线流：${srcName} → ${dstName}`);
      }
    },
    [classifyConnection, connectEdge, resolveEndpointDisplayName]
  );

  const updateConnectHover = useCallback(
    (clientX: number, clientY: number, startId: string | null, allowSelfLoop: boolean) => {
      const refs = pixiRefs.current;
      if (!startId) {
        if (refs.hoverConnectTarget) {
          refs.hoverConnectTarget = null;
          setConnectPreview(null);
        }
        return;
      }

      const wPos = screenToWorld(clientX, clientY);
      refs.rubberWorldCursor = wPos;

      const hitId = hitTestConnectNode(wPos.x, wPos.y);
      const validTargetId = hitId && (hitId !== startId || allowSelfLoop) ? hitId : null;

      if (!validTargetId) {
        if (refs.hoverConnectTarget) {
          refs.hoverConnectTarget = null;
          setConnectPreview(null);
        }
        return;
      }

      const kind = classifyConnection(startId, validTargetId);
      const prev = refs.hoverConnectTarget;
      if (!prev || prev.nodeId !== validTargetId || prev.kind !== kind) {
        refs.hoverConnectTarget = {nodeId: validTargetId, kind};
        setConnectPreview({
          sourceId: startId,
          targetId: validTargetId,
          sourceName: resolveEndpointDisplayName(startId),
          targetName: resolveEndpointDisplayName(validTargetId),
          kind,
        });
      }
    },
    [screenToWorld, hitTestConnectNode, classifyConnection, resolveEndpointDisplayName]
  );

  useEffect(() => {
    if (!connectingFromNodeId) {
      pixiRefs.current.hoverConnectTarget = null;
      setConnectPreview(null);
    }
  }, [connectingFromNodeId]);

  const handleStartPortConnect = useCallback(
    (nodeId: string, clientX: number, clientY: number) => {
      const refs = pixiRefs.current;
      const existingFrom = latestRef.current.connectingFromNodeId;
      if (existingFrom && !refs.rubberStartNodeId) {
        commitConnectionWithToast(existingFrom, nodeId);
        refs.rubberWorldCursor = null;
        refs.hoverConnectTarget = null;
        setConnectPreview(null);
        setConnectingFromNodeId(null);
        return;
      }

      refs.rubberStartNodeId = nodeId;
      refs.rubberWorldCursor = screenToWorld(clientX, clientY);
      refs.rubberLeftStartNode = false;
      refs.hoverConnectTarget = null;
      setConnectPreview(null);
      setConnectingFromNodeId(nodeId);
      syncTickerState();

      const onWinMove = (ev: PointerEvent) => {
        if (pixiRefs.current.chordPanning || (ev.buttons & 3) === 3) return;
        const wPos = screenToWorld(ev.clientX, ev.clientY);
        const movedScreen = Math.hypot(ev.clientX - clientX, ev.clientY - clientY);
        const src = latestRef.current.spatialData.nodeGeomMap.get(nodeId);
        const outOfCore = src
          ? Math.hypot(wPos.x - src.x, wPos.y - src.y) > Math.max(src.width, src.height) * 0.65
          : movedScreen > 24;
        if (movedScreen > 24 || outOfCore) {
          refs.rubberLeftStartNode = true;
        }
        updateConnectHover(ev.clientX, ev.clientY, nodeId, refs.rubberLeftStartNode);
      };

      const onWinUp = (ev: PointerEvent) => {
        window.removeEventListener('pointermove', onWinMove);
        window.removeEventListener('pointerup', onWinUp);
        if (pixiRefs.current.chordPanning) return;
        const startId = refs.rubberStartNodeId;
        if (!startId) return;
        const wPos = screenToWorld(ev.clientX, ev.clientY);
        const movedDist = Math.hypot(ev.clientX - clientX, ev.clientY - clientY);
        const allowSelf = refs.rubberLeftStartNode;
        const snappedTarget =
          refs.hoverConnectTarget?.nodeId ??
          (() => {
            const hit = hitTestConnectNode(wPos.x, wPos.y);
            return hit && (hit !== startId || allowSelf) ? hit : null;
          })();

        refs.rubberStartNodeId = null;
        refs.rubberWorldCursor = null;
        refs.rubberLeftStartNode = false;
        refs.hoverConnectTarget = null;
        setConnectPreview(null);

        if (snappedTarget) {
          commitConnectionWithToast(startId, snappedTarget);
          setConnectingFromNodeId(null);
        } else if (movedDist > 12) {
          setConnectingFromNodeId(null);
        }
        syncTickerState();
      };

      window.addEventListener('pointermove', onWinMove);
      window.addEventListener('pointerup', onWinUp);
    },
    [
      screenToWorld,
      hitTestConnectNode,
      updateConnectHover,
      commitConnectionWithToast,
      setConnectingFromNodeId,
      syncTickerState,
    ]
  );

  // Interactive draw.io edge control point handle drag with magnetic coordinate snapping
  const handleStartEdgeHandleDrag = useCallback(
    (edgeId: string, kind: 'waypoint' | 'midpoint', index: number, e: React.PointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const edge = latestRef.current.edges.find((ed) => ed.id === edgeId);
      if (!edge) return;

      const refs = pixiRefs.current;
      const startW = screenToWorld(e.clientX, e.clientY);
      const nextCps = (edge.controlPoints ?? []).map((p) => ({...p}));
      let wpIndex = index;
      if (kind === 'midpoint') {
        nextCps.splice(index, 0, {x: Math.round(startW.x), y: Math.round(startW.y)});
        wpIndex = index;
      }

      refs.liveEdgeControlPoints = {edgeId, controlPoints: nextCps};
      rebuildScene(true);
      setEdgeHandleDragRevision((r) => r + 1);

      const onWinMove = (ev: PointerEvent) => {
        if (pixiRefs.current.chordPanning || (ev.buttons & 3) === 3) return;
        const curW = screenToWorld(ev.clientX, ev.clientY);
        if (!refs.liveEdgeControlPoints) return;

        const snapTol = 10 / Math.max(0.35, refs.cam.zoom);
        const sd = latestRef.current.spatialData;
        const src = sd.nodeGeomMap.get(edge.sourceId);
        const dst = sd.nodeGeomMap.get(edge.targetId);
        const snapXs: number[] = [];
        const snapYs: number[] = [];
        if (src) {
          snapXs.push(src.x);
          snapYs.push(src.y);
        }
        if (dst) {
          snapXs.push(dst.x);
          snapYs.push(dst.y);
        }
        refs.liveEdgeControlPoints.controlPoints.forEach((pt, idx) => {
          if (idx !== wpIndex) {
            snapXs.push(pt.x);
            snapYs.push(pt.y);
          }
        });
        let sx = Math.round(curW.x);
        let sy = Math.round(curW.y);
        for (const cx of snapXs) {
          if (Math.abs(curW.x - cx) <= snapTol) {
            sx = Math.round(cx);
            break;
          }
        }
        for (const cy of snapYs) {
          if (Math.abs(curW.y - cy) <= snapTol) {
            sy = Math.round(cy);
            break;
          }
        }

        const updated = refs.liveEdgeControlPoints.controlPoints.map((p, idx) =>
          idx === wpIndex ? {x: sx, y: sy} : p
        );
        refs.liveEdgeControlPoints = {edgeId, controlPoints: updated};
        rebuildScene(true);
        setEdgeHandleDragRevision((r) => r + 1);
      };

      const finish = (cancelled: boolean) => {
        window.removeEventListener('pointermove', onWinMove);
        window.removeEventListener('pointerup', onWinUp);
        window.removeEventListener('pointercancel', onWinCancel);
        if (cancelled || pixiRefs.current.chordPanning) {
          refs.liveEdgeControlPoints = null;
          rebuildScene(true);
          setEdgeHandleDragRevision((r) => r + 1);
          return;
        }
        const committed = refs.liveEdgeControlPoints;
        refs.liveEdgeControlPoints = null;
        if (committed) {
          updateEdge(edgeId, {controlPoints: committed.controlPoints});
        }
        setEdgeHandleDragRevision((r) => r + 1);
      };

      const onWinUp = () => finish(false);
      const onWinCancel = () => finish(true);

      window.addEventListener('pointermove', onWinMove);
      window.addEventListener('pointerup', onWinUp);
      window.addEventListener('pointercancel', onWinCancel);
    },
    [screenToWorld, rebuildScene, updateEdge]
  );

  const classifyEdgeReconnect = useCallback(
    (edgeId: string, endpoint: 'source' | 'target', nextRawNodeId: string): ConnectPreviewKind => {
      const normNext = nextRawNodeId.startsWith('group-proxy-')
        ? nextRawNodeId.slice('group-proxy-'.length)
        : nextRawNodeId;
      const {nodes: curNodes, edges: curEdges, groups: curGroups, spatialData: sd} = latestRef.current;
      const existing = curEdges.find((ed) => ed.id === edgeId);
      if (!existing) return 'forward';
      const nextSrc = endpoint === 'source' ? normNext : existing.sourceId;
      const nextDst = endpoint === 'target' ? normNext : existing.targetId;
      const duplicate = curEdges.some(
        (ed) => ed.id !== edgeId && ed.sourceId === nextSrc && ed.targetId === nextDst
      );
      if (duplicate) return 'duplicate';
      if (nextSrc === nextDst) return 'self_loop';
      const src = sd.nodeGeomMap.get(nextSrc);
      if (src?.role === 'sink') return 'sink_feedback';
      const otherEdges = curEdges.filter((ed) => ed.id !== edgeId);
      if (wouldCreateForwardCycle(curNodes, otherEdges, nextSrc, nextDst, curGroups)) {
        return 'cycle_feedback';
      }
      return 'forward';
    },
    []
  );

  // Magnetic edge endpoint (source tail / target arrowhead) drag-to-reconnect or re-anchor handler
  const handleStartEdgeEndpointReconnect = useCallback(
    (edgeId: string, endpoint: 'source' | 'target', clientX: number, clientY: number) => {
      const edge = latestRef.current.edges.find((ed) => ed.id === edgeId);
      if (!edge) return;
      const refs = pixiRefs.current;
      const fixedNodeId = endpoint === 'target' ? edge.sourceId : edge.targetId;
      const origEndpointNodeId = endpoint === 'target' ? edge.targetId : edge.sourceId;
      const normOrigEndpointId = origEndpointNodeId.startsWith('group-proxy-')
        ? origEndpointNodeId.slice('group-proxy-'.length)
        : origEndpointNodeId;
      const initialW = screenToWorld(clientX, clientY);
      const initialHit = hitTestConnectNode(initialW.x, initialW.y, normOrigEndpointId);

      const classifyTarget = (hitId: string | null): {kind: ConnectPreviewKind; isReanchor: boolean} => {
        if (!hitId) return {kind: 'forward', isReanchor: false};
        const normHit = hitId.startsWith('group-proxy-')
          ? hitId.slice('group-proxy-'.length)
          : hitId;
        if (normHit === normOrigEndpointId) {
          const normFixed = fixedNodeId.startsWith('group-proxy-')
            ? fixedNodeId.slice('group-proxy-'.length)
            : fixedNodeId;
          const sameNodeFeedback = isEdgeFeedback(edge);
          const kind: ConnectPreviewKind =
            normFixed === normOrigEndpointId
              ? 'self_loop'
              : sameNodeFeedback
                ? 'cycle_feedback'
                : 'forward';
          return {kind, isReanchor: true};
        }
        return {kind: classifyEdgeReconnect(edgeId, endpoint, hitId), isReanchor: false};
      };

      const resolveSnapPort = (
        targetId: string | null,
        cursorW: CanvasPoint
      ): {point: CanvasPoint; angle: number} | null => {
        if (!targetId) return null;
        const lState = latestRef.current;
        const normTarget = targetId.startsWith('group-proxy-')
          ? targetId.slice('group-proxy-'.length)
          : targetId;
        const targetGeom =
          lState.spatialData.nodeGeomMap.get(targetId) ??
          lState.spatialData.nodeGeomMap.get(normTarget);
        if (!targetGeom) return null;
        return resolvePointToNodeBoundaryPort(targetGeom, cursorW, true);
      };

      const initialCls = classifyTarget(initialHit);
      const initialPort = resolveSnapPort(initialHit, initialW);

      refs.liveEdgeReconnect = {
        edgeId,
        endpoint,
        fixedNodeId,
        origNodeId: normOrigEndpointId,
        cursor: initialW,
        hoverTargetId: initialHit,
        hoverAnchorPt: initialPort?.point ?? null,
        hoverAnchorAngle: initialPort?.angle ?? null,
        kind: initialCls.kind,
      };
      rebuildScene(true);
      syncTickerState();
      setEdgeHandleDragRevision((r) => r + 1);

      const updatePreview = (targetId: string | null, kind: ConnectPreviewKind, isReanchor: boolean) => {
        if (!targetId) {
          setConnectPreview(null);
          return;
        }
        const previewSrcId = endpoint === 'target' ? fixedNodeId : targetId;
        const previewDstId = endpoint === 'target' ? targetId : fixedNodeId;
        setConnectPreview({
          sourceId: previewSrcId,
          targetId,
          sourceName: resolveEndpointDisplayName(previewSrcId),
          targetName: resolveEndpointDisplayName(previewDstId),
          kind,
          isReanchor,
        });
      };

      updatePreview(initialHit, initialCls.kind, initialCls.isReanchor);

      const onWinMove = (ev: PointerEvent) => {
        if (pixiRefs.current.chordPanning || (ev.buttons & 3) === 3) return;
        const wPos = screenToWorld(ev.clientX, ev.clientY);
        const hitId = hitTestConnectNode(wPos.x, wPos.y, normOrigEndpointId);
        const cls = classifyTarget(hitId);
        const snappedPort = resolveSnapPort(hitId, wPos);
        const prev = refs.liveEdgeReconnect;
        refs.liveEdgeReconnect = {
          edgeId,
          endpoint,
          fixedNodeId,
          origNodeId: normOrigEndpointId,
          cursor: wPos,
          hoverTargetId: hitId,
          hoverAnchorPt: snappedPort?.point ?? null,
          hoverAnchorAngle: snappedPort?.angle ?? null,
          kind: cls.kind,
        };
        if (!prev || prev.hoverTargetId !== hitId || prev.kind !== cls.kind) {
          updatePreview(hitId, cls.kind, cls.isReanchor);
        }
        setEdgeHandleDragRevision((r) => r + 1);
      };

      const finish = (ev: PointerEvent | null, cancelled: boolean) => {
        window.removeEventListener('pointermove', onWinMove);
        window.removeEventListener('pointerup', onWinUp);
        window.removeEventListener('pointercancel', onWinCancel);
        const wPos = ev ? screenToWorld(ev.clientX, ev.clientY) : refs.liveEdgeReconnect?.cursor ?? initialW;
        const movedScreen = ev ? Math.hypot(ev.clientX - clientX, ev.clientY - clientY) : 0;
        const snappedTarget =
          refs.liveEdgeReconnect?.hoverTargetId ?? hitTestConnectNode(wPos.x, wPos.y, normOrigEndpointId);
        const snappedAngle =
          refs.liveEdgeReconnect?.hoverAnchorAngle ??
          (snappedTarget ? resolveSnapPort(snappedTarget, wPos)?.angle : undefined);
        refs.liveEdgeReconnect = null;
        setConnectPreview(null);
        rebuildScene(true);
        syncTickerState();

        if (cancelled || pixiRefs.current.chordPanning) {
          setEdgeHandleDragRevision((r) => r + 1);
          return;
        }

        if (!snappedTarget) {
          if (movedScreen > 24) {
            toast.info('已取消重连：请将端点拖放到节点边缘端口或子域标题栏上');
          }
          setEdgeHandleDragRevision((r) => r + 1);
          return;
        }

        const cls = classifyTarget(snappedTarget);
        const status = reconnectEdge(edgeId, endpoint, snappedTarget, snappedAngle);
        if (status === 'duplicate') {
          toast.info('目标节点之间已存在相同连线');
        } else if (status === 'ok') {
          if (cls.isReanchor) {
            toast.success('已调整连线在节点上的附着位置');
          } else {
            const nextSrcName = resolveEndpointDisplayName(
              endpoint === 'target' ? fixedNodeId : snappedTarget
            );
            const nextDstName = resolveEndpointDisplayName(
              endpoint === 'target' ? snappedTarget : fixedNodeId
            );
            if (cls.kind === 'self_loop') {
              toast.success(`已重连为虚线反馈自环：${nextSrcName} ⤏ ${nextDstName}`);
            } else if (cls.kind === 'cycle_feedback' || cls.kind === 'sink_feedback') {
              toast.success(`已重连为虚线状态反馈：${nextSrcName} ⤏ ${nextDstName}`);
            } else {
              toast.success(`已重连前向实线流：${nextSrcName} → ${nextDstName}`);
            }
          }
        }
        setEdgeHandleDragRevision((r) => r + 1);
      };

      const onWinUp = (ev: PointerEvent) => finish(ev, false);
      const onWinCancel = () => finish(null, true);

      window.addEventListener('pointermove', onWinMove);
      window.addEventListener('pointerup', onWinUp);
      window.addEventListener('pointercancel', onWinCancel);
    },
    [
      screenToWorld,
      hitTestConnectNode,
      classifyEdgeReconnect,
      resolveEndpointDisplayName,
      reconnectEdge,
      rebuildScene,
      syncTickerState,
    ]
  );

  // Revert any accidental node/domain/marquee/connect drag when switching to L+R chord panning
  const revertActiveDragToOrigin = useCallback(() => {
    const refs = pixiRefs.current;
    const state = latestRef.current;
    let needsRebuild = false;

    const restoreNodePos = (nid: string, orig: {x: number; y: number}) => {
      const geom = state.spatialData.nodeGeomMap.get(nid);
      const dn = state.spatialData.domainNodeMap.get(nid);
      if (geom) {
        geom.x = orig.x;
        geom.y = orig.y;
      }
      if (dn) {
        dn.x = orig.x;
        dn.y = orig.y;
      }
      const domEl = nodeOverlayElsRef.current.get(nid);
      if (domEl) {
        domEl.style.left = `${orig.x}px`;
        domEl.style.top = `${orig.y}px`;
      }
    };

    if (refs.dragNodeId) {
      if (refs.dragMultiOrig && refs.dragMultiOrig.size > 0) {
        for (const [nid, orig] of refs.dragMultiOrig) {
          restoreNodePos(nid, orig);
        }
      } else if (refs.dragNodeOrig) {
        restoreNodePos(refs.dragNodeId, refs.dragNodeOrig);
      }
      refs.dragNodeId = null;
      refs.dragStartWorld = null;
      refs.dragNodeOrig = null;
      refs.dragMultiOrig = null;
      refs.dragMoved = false;
      useArchStore.temporal.getState().resume();
      needsRebuild = true;
    }

    if (refs.dragCollapsedProxyId) {
      if (refs.dragCollapsedOrig) {
        const cg = state.spatialData.collapsedMap.get(refs.dragCollapsedProxyId);
        const geom = state.spatialData.nodeGeomMap.get(refs.dragCollapsedProxyId);
        const gidGeom = refs.dragGroupId
          ? state.spatialData.nodeGeomMap.get(refs.dragGroupId)
          : undefined;
        if (cg) {
          cg.x = refs.dragCollapsedOrig.x;
          cg.y = refs.dragCollapsedOrig.y;
        }
        if (geom) {
          geom.x = refs.dragCollapsedOrig.x;
          geom.y = refs.dragCollapsedOrig.y;
        }
        if (gidGeom) {
          gidGeom.x = refs.dragCollapsedOrig.x;
          gidGeom.y = refs.dragCollapsedOrig.y;
        }
      }
      refs.dragCollapsedProxyId = null;
      refs.dragGroupId = null;
      refs.dragGroupMemberIds = new Set();
      refs.dragGroupIds = new Set();
      refs.dragGroupOrigAnchors = null;
      refs.liveGroupAnchorPos = new Map();
      refs.dragCollapsedOrig = null;
      refs.dragStartWorld = null;
      refs.dragMoved = false;
      useArchStore.temporal.getState().resume();
      needsRebuild = true;
    }

    if (refs.dragGroupId) {
      if (refs.dragMultiOrig) {
        for (const [nid, orig] of refs.dragMultiOrig) {
          restoreNodePos(nid, orig);
        }
      }
      if (refs.dragGroupOrigAnchors) {
        for (const [gid, orig] of refs.dragGroupOrigAnchors) {
          const proxyId = `group-proxy-${gid}`;
          const cg = state.spatialData.collapsedMap.get(proxyId);
          const pGeom = state.spatialData.nodeGeomMap.get(proxyId);
          const gGeom = state.spatialData.nodeGeomMap.get(gid);
          if (cg) {
            cg.x = orig.x;
            cg.y = orig.y;
          }
          if (pGeom) {
            pGeom.x = orig.x;
            pGeom.y = orig.y;
          }
          if (gGeom) {
            gGeom.x = orig.x;
            gGeom.y = orig.y;
          }
        }
      }
      refs.dragGroupId = null;
      refs.dragGroupMemberIds = new Set();
      refs.dragGroupIds = new Set();
      refs.dragMultiOrig = null;
      refs.dragGroupOrigAnchors = null;
      refs.liveGroupAnchorPos = new Map();
      refs.dragStartWorld = null;
      refs.dragMoved = false;
      useArchStore.temporal.getState().resume();
      needsRebuild = true;
    }

    if (refs.dragBaseBuilt || refs.dragActiveNodeIds.size > 0 || refs.dragActiveGroupIds.size > 0) {
      refs.dragBaseBuilt = false;
      refs.dragActiveNodeIds = new Set();
      refs.dragActiveGroupIds = new Set();
      refs.dragIncidentEdges = [];
      refs.dragMemberSpatialNodes = [];
      needsRebuild = true;
    }

    if (refs.marqueeStartWorld) {
      refs.marqueeStartWorld = null;
      refs.marqueeCurrentWorld = null;
      refs.marqueeAdditive = false;
    }

    if (refs.rubberStartNodeId) {
      refs.rubberStartNodeId = null;
      refs.rubberWorldCursor = null;
      refs.rubberLeftStartNode = false;
      refs.hoverConnectTarget = null;
      setConnectPreview(null);
      setConnectingFromNodeId(null);
    }

    if (refs.dragOrigEdgeCps.size > 0 || refs.liveDragEdgeCpsMap.size > 0) {
      refs.dragOrigEdgeCps.clear();
      refs.liveDragEdgeCpsMap.clear();
      needsRebuild = true;
    }

    if (refs.liveEdgeControlPoints) {
      refs.liveEdgeControlPoints = null;
      needsRebuild = true;
      setEdgeHandleDragRevision((r) => r + 1);
    }

    if (refs.liveEdgeReconnect) {
      refs.liveEdgeReconnect = null;
      setConnectPreview(null);
      needsRebuild = true;
      setEdgeHandleDragRevision((r) => r + 1);
    }

    if (needsRebuild) {
      rebuildScene(true);
    } else {
      syncTickerState();
    }
  }, [rebuildScene, setConnectingFromNodeId, syncTickerState]);

  const activateChordPan = useCallback(
    (clientX: number, clientY: number, pointerId?: number, captureTarget?: EventTarget | null) => {
      const refs = pixiRefs.current;
      revertActiveDragToOrigin();
      refs.chordPanning = true;
      refs.suppressNextContextMenu = true;
      if (refs.contextMenuTimer !== null) {
        window.clearTimeout(refs.contextMenuTimer);
        refs.contextMenuTimer = null;
      }
      refs.panning = true;
      refs.panLast = {x: clientX, y: clientY};
      refs.panMoved = true;
      setIsChordPanning(true);
      if (pointerId !== undefined && captureTarget instanceof HTMLElement) {
        try {
          captureTarget.setPointerCapture(pointerId);
        } catch {
          // Ignore pointer capture errors for synthetic/already-captured events
        }
      }
    },
    [revertActiveDragToOrigin]
  );

  // Pointer & Wheel Handlers
  const handlePointerDownCapture = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if ((e.buttons & 3) === 3) {
        e.stopPropagation();
        activateChordPan(e.clientX, e.clientY, e.pointerId, e.currentTarget);
      }
    },
    [activateChordPan]
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if ((e.buttons & 3) === 3 || pixiRefs.current.chordPanning) {
        activateChordPan(e.clientX, e.clientY, e.pointerId, e.currentTarget);
        return;
      }
      if (e.button === 2) return; // handled by ContextMenu when pressed alone
      const wPos = screenToWorld(e.clientX, e.clientY);
      const refs = pixiRefs.current;
      const state = latestRef.current;

      if (
        (state.activeTool === 'add_source' ||
          state.activeTool === 'add_compute' ||
          state.activeTool === 'add_sink') &&
        e.button === 0
      ) {
        const role =
          state.activeTool === 'add_source'
            ? 'source'
            : state.activeTool === 'add_compute'
              ? 'compute'
              : 'sink';
        addNode(role, wPos);
        return;
      }

      // Finish click-to-connect mode if active
      if (state.connectingFromNodeId) {
        const targetId = hitTestConnectNode(wPos.x, wPos.y);
        if (targetId) {
          commitConnectionWithToast(state.connectingFromNodeId, targetId);
          refs.rubberStartNodeId = null;
          refs.rubberWorldCursor = null;
          refs.hoverConnectTarget = null;
          setConnectPreview(null);
          return;
        }
      }

      // Priority 1: Selected edge endpoint / waypoint / midpoint handles take precedence over underlying node shapes
      if (e.button === 0 && !state.tracePositionOverrides && state.selectedEdgeId) {
        const selEdge = state.edges.find((ed) => ed.id === state.selectedEdgeId);
        if (selEdge) {
          const src = state.spatialData.nodeGeomMap.get(selEdge.sourceId);
          const dst = state.spatialData.nodeGeomMap.get(selEdge.targetId);
          if (src && dst) {
            const fbIdx = state.spatialData.feedbackIndexByEdgeId.get(selEdge.id) ?? 0;
            const sampled = sampleEdgeGeometry(
              src,
              dst,
              selEdge,
              isEdgeFeedback(selEdge),
              fbIdx,
              state.edgeRoutingMode,
              false,
              state.spatialData.routingContext
            );
            const handleTol = 18 / Math.max(0.25, refs.cam.zoom);
            if (Math.hypot(wPos.x - sampled.anchors.end.x, wPos.y - sampled.anchors.end.y) <= handleTol) {
              handleStartEdgeEndpointReconnect(selEdge.id, 'target', e.clientX, e.clientY);
              return;
            }
            if (
              Math.hypot(wPos.x - sampled.anchors.start.x, wPos.y - sampled.anchors.start.y) <= handleTol
            ) {
              handleStartEdgeEndpointReconnect(selEdge.id, 'source', e.clientX, e.clientY);
              return;
            }
            for (const h of sampled.handleAnchors) {
              if (Math.hypot(wPos.x - h.x, wPos.y - h.y) <= handleTol) {
                handleStartEdgeHandleDrag(
                  selEdge.id,
                  h.kind,
                  h.index,
                  e as unknown as React.PointerEvent
                );
                return;
              }
            }
          }
        }
      }

      const hit = hitTestWorld(wPos.x, wPos.y);

      const snapshotDragEdgeCps = (movingEndpointIds: Set<string>) => {
        refs.dragOrigEdgeCps.clear();
        refs.liveDragEdgeCpsMap.clear();
        for (const ed of state.edges) {
          if (!ed.controlPoints || ed.controlPoints.length === 0) continue;
          if (movingEndpointIds.has(ed.sourceId) || movingEndpointIds.has(ed.targetId)) {
            refs.dragOrigEdgeCps.set(
              ed.id,
              ed.controlPoints.map((pt) => ({...pt}))
            );
          }
        }
      };

      // Start marquee selection if box_select tool is active or Shift+Drag on empty space
      if (
        e.button === 0 &&
        (state.activeTool === 'box_select' || (e.shiftKey && hit?.type !== 'node'))
      ) {
        refs.marqueeStartWorld = wPos;
        refs.marqueeCurrentWorld = wPos;
        refs.marqueeAdditive = e.shiftKey;
        e.currentTarget.setPointerCapture(e.pointerId);
        syncTickerState();
        return;
      }

      if (hit?.type === 'node' && e.button === 0) {
        const dn = state.spatialData.domainNodeMap.get(hit.id);
        if (dn) {
          refs.dragNodeId = dn.id;
          refs.dragStartWorld = wPos;
          refs.dragNodeOrig = {x: dn.x, y: dn.y};
          refs.dragMoved = false;
          if (state.selectedNodeIds.includes(dn.id) && state.selectedNodeIds.length > 1) {
            const multiOrig = new Map<string, {x: number; y: number}>();
            for (const id of state.selectedNodeIds) {
              const mdn = state.spatialData.domainNodeMap.get(id);
              if (mdn) multiOrig.set(id, {x: mdn.x, y: mdn.y});
            }
            refs.dragMultiOrig = multiOrig;
            snapshotDragEdgeCps(new Set(multiOrig.keys()));
          } else {
            refs.dragMultiOrig = null;
            snapshotDragEdgeCps(new Set([dn.id]));
          }
          useArchStore.temporal.getState().pause();
          e.currentTarget.setPointerCapture(e.pointerId);
          return;
        }
      }

      if (hit?.type === 'collapsedGroup' && e.button === 0) {
        const cg = state.spatialData.collapsedMap.get(hit.id);
        if (cg) {
          const sub = collectGroupSubtreeIds(cg.group.id, state.groups);
          const anchorMap = new Map<string, {x: number; y: number}>();
          anchorMap.set(cg.group.id, {x: cg.x, y: cg.y});
          refs.dragCollapsedProxyId = cg.proxyNodeId;
          refs.dragGroupId = cg.group.id;
          refs.dragGroupMemberIds = sub.nodeIds;
          refs.dragGroupIds = sub.groupIds;
          refs.dragGroupOrigAnchors = anchorMap;
          refs.liveGroupAnchorPos = new Map(anchorMap);
          refs.dragStartWorld = wPos;
          refs.dragCollapsedOrig = {x: cg.x, y: cg.y};
          refs.dragMoved = false;
          const movingIds = new Set<string>(sub.nodeIds);
          for (const gid of sub.groupIds) {
            movingIds.add(gid);
            movingIds.add(`group-proxy-${gid}`);
          }
          snapshotDragEdgeCps(movingIds);
          useArchStore.temporal.getState().pause();
          e.currentTarget.setPointerCapture(e.pointerId);
          return;
        }
      }

      if (hit?.type === 'group' && e.button === 0) {
        const sub = collectGroupSubtreeIds(hit.id, state.groups);
        const origMap = new Map<string, {x: number; y: number}>();
        for (const nid of sub.nodeIds) {
          const dn = state.spatialData.domainNodeMap.get(nid);
          if (dn) origMap.set(nid, {x: dn.x, y: dn.y});
        }
        const anchorMap = new Map<string, {x: number; y: number}>();
        for (const gid of sub.groupIds) {
          const grp = state.groups.find((g) => g.id === gid);
          if (!grp) continue;
          if (grp.collapsed) {
            const cg = state.spatialData.collapsedMap.get(`group-proxy-${gid}`);
            anchorMap.set(gid, {x: cg?.x ?? grp.x ?? 0, y: cg?.y ?? grp.y ?? 0});
          } else {
            const b = refs.activeGroupBounds.get(gid);
            if (grp.x !== undefined || grp.y !== undefined || grp.nodeIds.length === 0) {
              anchorMap.set(gid, {x: grp.x ?? b?.x ?? 0, y: grp.y ?? b?.y ?? 0});
            }
          }
        }
        refs.dragGroupId = hit.id;
        refs.dragGroupMemberIds = sub.nodeIds;
        refs.dragGroupIds = sub.groupIds;
        refs.dragStartWorld = wPos;
        refs.dragMultiOrig = origMap;
        refs.dragGroupOrigAnchors = anchorMap;
        refs.liveGroupAnchorPos = new Map(anchorMap);
        refs.dragMoved = false;
        const movingIds = new Set<string>(sub.nodeIds);
        for (const gid of sub.groupIds) {
          movingIds.add(gid);
          movingIds.add(`group-proxy-${gid}`);
        }
        snapshotDragEdgeCps(movingIds);
        useArchStore.temporal.getState().pause();
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }

      if (hit?.type === 'edge' && e.button === 0 && !state.tracePositionOverrides) {
        const edge = state.edges.find((ed) => ed.id === hit.id);
        if (edge) {
          const src = state.spatialData.nodeGeomMap.get(edge.sourceId);
          const dst = state.spatialData.nodeGeomMap.get(edge.targetId);
          if (src && dst) {
            const fbIdx = state.spatialData.feedbackIndexByEdgeId.get(edge.id) ?? 0;
            const sampled = sampleEdgeGeometry(
              src,
              dst,
              edge,
              isEdgeFeedback(edge),
              fbIdx,
              state.edgeRoutingMode,
              false,
              state.spatialData.routingContext
            );
            const grabTol = 22 / Math.max(0.35, refs.cam.zoom);
            const distEnd = Math.hypot(wPos.x - sampled.anchors.end.x, wPos.y - sampled.anchors.end.y);
            const distStart = Math.hypot(
              wPos.x - sampled.anchors.start.x,
              wPos.y - sampled.anchors.start.y
            );
            if (distEnd <= grabTol) {
              selectEdge(edge.id);
              handleStartEdgeEndpointReconnect(edge.id, 'target', e.clientX, e.clientY);
              return;
            }
            if (distStart <= grabTol) {
              selectEdge(edge.id);
              handleStartEdgeEndpointReconnect(edge.id, 'source', e.clientX, e.clientY);
              return;
            }
          }
        }
      }

      // Pan canvas
      refs.panning = true;
      refs.panLast = {x: e.clientX, y: e.clientY};
      refs.panMoved = false;
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    [
      activateChordPan,
      screenToWorld,
      hitTestWorld,
      hitTestConnectNode,
      addNode,
      commitConnectionWithToast,
      selectEdge,
      handleStartEdgeHandleDrag,
      handleStartEdgeEndpointReconnect,
    ]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const refs = pixiRefs.current;
      const wPos = screenToWorld(e.clientX, e.clientY);

      if (hudCoordRef.current) {
        hudCoordRef.current.textContent = `X:${Math.round(wPos.x)} Y:${Math.round(wPos.y)}`;
      }

      if ((e.buttons & 3) === 3 && !refs.chordPanning) {
        activateChordPan(e.clientX, e.clientY, e.pointerId, e.currentTarget);
        return;
      }

      if (refs.chordPanning) {
        if ((e.buttons & 3) === 0) {
          refs.chordPanning = false;
          refs.panning = false;
          setIsChordPanning(false);
          return;
        }
        if ((e.buttons & 3) === 3 && refs.panning) {
          const dx = e.clientX - refs.panLast.x;
          const dy = e.clientY - refs.panLast.y;
          refs.panLast = {x: e.clientX, y: e.clientY};
          refs.cam.x += dx;
          refs.cam.y += dy;
          if (refs.worldContainer) {
            refs.worldContainer.position.set(refs.cam.x, refs.cam.y);
          }
          syncDomTransform();
          drawGrid();
          rebuildScene(false);
        }
        return;
      }

      if (refs.marqueeStartWorld) {
        refs.marqueeCurrentWorld = wPos;
        return;
      }

      if (refs.rubberStartNodeId) {
        updateConnectHover(
          e.clientX,
          e.clientY,
          refs.rubberStartNodeId,
          refs.rubberLeftStartNode
        );
        return;
      }

      if (latestRef.current.connectingFromNodeId) {
        updateConnectHover(
          e.clientX,
          e.clientY,
          latestRef.current.connectingFromNodeId,
          true
        );
        return;
      }

      const syncLiveDragEdgeCps = (dx: number, dy: number, movingIds: Set<string>) => {
        const lState = latestRef.current;
        const zero = {dx: 0, dy: 0};
        const delta = {dx: Math.round(dx), dy: Math.round(dy)};
        if (refs.dragOrigEdgeCps.size > 0) {
          for (const [eid, origCps] of refs.dragOrigEdgeCps) {
            const ed = lState.edges.find((item) => item.id === eid);
            if (!ed) continue;
            const ds = movingIds.has(ed.sourceId) ? delta : zero;
            const dt = movingIds.has(ed.targetId) ? delta : zero;
            const shifted = translatePointArrayWithEndpointDeltas(origCps, ds, dt);
            refs.liveDragEdgeCpsMap.set(eid, shifted);
            if (eid === lState.selectedEdgeId) {
              refs.liveEdgeControlPoints = {edgeId: eid, controlPoints: shifted};
            }
          }
        }
        if (lState.selectedEdgeId) {
          const selEd = lState.edges.find((item) => item.id === lState.selectedEdgeId);
          if (selEd && (movingIds.has(selEd.sourceId) || movingIds.has(selEd.targetId))) {
            scheduleEdgeHandleSync();
          }
        }
      };

      // Collapsed group capsule live drag (60fps)
      if (refs.dragCollapsedProxyId && refs.dragStartWorld && refs.dragCollapsedOrig) {
        const dx = wPos.x - refs.dragStartWorld.x;
        const dy = wPos.y - refs.dragStartWorld.y;
        if (Math.hypot(dx, dy) > 3) refs.dragMoved = true;

        const nx = refs.dragCollapsedOrig.x + dx;
        const ny = refs.dragCollapsedOrig.y + dy;
        const cg = latestRef.current.spatialData.collapsedMap.get(refs.dragCollapsedProxyId);
        const geom = latestRef.current.spatialData.nodeGeomMap.get(refs.dragCollapsedProxyId);
        const gidGeom = refs.dragGroupId
          ? latestRef.current.spatialData.nodeGeomMap.get(refs.dragGroupId)
          : undefined;
        if (cg) {
          cg.x = nx;
          cg.y = ny;
        }
        if (geom) {
          geom.x = nx;
          geom.y = ny;
        }
        if (gidGeom) {
          gidGeom.x = nx;
          gidGeom.y = ny;
        }
        if (refs.dragGroupId) {
          refs.liveGroupAnchorPos.set(refs.dragGroupId, {x: nx, y: ny});
        }
        if (!refs.dragBaseBuilt) {
          refs.dragActiveNodeIds = new Set([refs.dragCollapsedProxyId]);
          refs.dragActiveGroupIds = refs.dragGroupId ? new Set([refs.dragGroupId]) : new Set();
          refs.dragBaseBuilt = true;
          rebuildScene(true);
        }
        const movingIds = new Set<string>(refs.dragGroupMemberIds);
        for (const gid of refs.dragGroupIds) {
          movingIds.add(gid);
          movingIds.add(`group-proxy-${gid}`);
        }
        syncLiveDragEdgeCps(dx, dy, movingIds);
        redrawDragOverlay();
        return;
      }

      // Expanded domain header/border/empty-domain subtree drag (60fps)
      if (refs.dragGroupId && refs.dragStartWorld && !refs.dragNodeId) {
        const dx = wPos.x - refs.dragStartWorld.x;
        const dy = wPos.y - refs.dragStartWorld.y;
        if (Math.hypot(dx, dy) > 3) refs.dragMoved = true;

        if (refs.dragMultiOrig) {
          for (const [nid, orig] of refs.dragMultiOrig) {
            const nx = orig.x + dx;
            const ny = orig.y + dy;
            refs.animCurrentPos.set(nid, {x: nx, y: ny});
            const geom = latestRef.current.spatialData.nodeGeomMap.get(nid);
            const dn = latestRef.current.spatialData.domainNodeMap.get(nid);
            if (geom) {
              geom.x = nx;
              geom.y = ny;
            }
            if (dn) {
              dn.x = nx;
              dn.y = ny;
            }
            const domEl = nodeOverlayElsRef.current.get(nid);
            if (domEl) {
              domEl.style.left = `${nx}px`;
              domEl.style.top = `${ny}px`;
            }
          }
        }

        if (refs.dragGroupOrigAnchors) {
          for (const [gid, orig] of refs.dragGroupOrigAnchors) {
            const nx = orig.x + dx;
            const ny = orig.y + dy;
            refs.liveGroupAnchorPos.set(gid, {x: nx, y: ny});

            const proxyId = `group-proxy-${gid}`;
            const cg = latestRef.current.spatialData.collapsedMap.get(proxyId);
            const pGeom = latestRef.current.spatialData.nodeGeomMap.get(proxyId);
            const gGeom = latestRef.current.spatialData.nodeGeomMap.get(gid);
            if (cg) {
              cg.x = nx;
              cg.y = ny;
            }
            if (pGeom) {
              pGeom.x = nx;
              pGeom.y = ny;
            }
            if (gGeom) {
              gGeom.x = nx;
              gGeom.y = ny;
            }
          }
        }

        if (!refs.dragBaseBuilt) {
          const activeNodes = new Set<string>(refs.dragGroupMemberIds);
          for (const gid of refs.dragGroupIds) {
            activeNodes.add(`group-proxy-${gid}`);
          }
          const activeGroups = new Set<string>(refs.dragGroupIds);
          const groupById = new Map(latestRef.current.groups.map((g) => [g.id, g]));
          for (const gid of [...activeGroups]) {
            let p = groupById.get(gid)?.parentGroupId;
            while (p && !activeGroups.has(p)) {
              activeGroups.add(p);
              p = groupById.get(p)?.parentGroupId;
            }
          }
          refs.dragActiveNodeIds = activeNodes;
          refs.dragActiveGroupIds = activeGroups;
          refs.dragBaseBuilt = true;
          rebuildScene(true);
        }
        const movingIds = new Set<string>(refs.dragGroupMemberIds);
        for (const gid of refs.dragGroupIds) {
          movingIds.add(gid);
          movingIds.add(`group-proxy-${gid}`);
        }
        syncLiveDragEdgeCps(dx, dy, movingIds);
        redrawDragOverlay();
        return;
      }

      // Single or multi-node drag (60fps)
      if (refs.dragNodeId && refs.dragStartWorld && refs.dragNodeOrig) {
        const dx = Math.round(wPos.x - refs.dragStartWorld.x);
        const dy = Math.round(wPos.y - refs.dragStartWorld.y);
        if (Math.hypot(dx, dy) > 3) refs.dragMoved = true;

        if (refs.dragMultiOrig && refs.dragMultiOrig.size > 1) {
          for (const [nid, orig] of refs.dragMultiOrig) {
            const nx = orig.x + dx;
            const ny = orig.y + dy;
            refs.animCurrentPos.set(nid, {x: nx, y: ny});
            const geom = latestRef.current.spatialData.nodeGeomMap.get(nid);
            const dn = latestRef.current.spatialData.domainNodeMap.get(nid);
            if (geom) {
              geom.x = nx;
              geom.y = ny;
            }
            if (dn) {
              dn.x = nx;
              dn.y = ny;
            }
            const domEl = nodeOverlayElsRef.current.get(nid);
            if (domEl) {
              domEl.style.left = `${nx}px`;
              domEl.style.top = `${ny}px`;
            }
          }
        } else {
          const nx = refs.dragNodeOrig.x + dx;
          const ny = refs.dragNodeOrig.y + dy;
          refs.animCurrentPos.set(refs.dragNodeId, {x: nx, y: ny});
          const geom = latestRef.current.spatialData.nodeGeomMap.get(refs.dragNodeId);
          const dn = latestRef.current.spatialData.domainNodeMap.get(refs.dragNodeId);
          if (geom) {
            geom.x = nx;
            geom.y = ny;
          }
          if (dn) {
            dn.x = nx;
            dn.y = ny;
          }
          const domEl = nodeOverlayElsRef.current.get(refs.dragNodeId);
          if (domEl) {
            domEl.style.left = `${nx}px`;
            domEl.style.top = `${ny}px`;
          }
        }
        if (!refs.dragBaseBuilt) {
          const activeNodes =
            refs.dragMultiOrig && refs.dragMultiOrig.size > 1
              ? new Set(refs.dragMultiOrig.keys())
              : new Set([refs.dragNodeId]);
          const activeGroups = new Set<string>();
          const groupById = new Map(latestRef.current.groups.map((g) => [g.id, g]));
          for (const g of latestRef.current.groups) {
            if (g.nodeIds.some((nid) => activeNodes.has(nid))) {
              activeGroups.add(g.id);
              let p = g.parentGroupId;
              while (p && !activeGroups.has(p)) {
                activeGroups.add(p);
                p = groupById.get(p)?.parentGroupId;
              }
            }
          }
          refs.dragActiveNodeIds = activeNodes;
          refs.dragActiveGroupIds = activeGroups;
          refs.dragBaseBuilt = true;
          rebuildScene(true);
        }
        const movingIds =
          refs.dragMultiOrig && refs.dragMultiOrig.size > 1
            ? new Set(refs.dragMultiOrig.keys())
            : new Set([refs.dragNodeId]);
        syncLiveDragEdgeCps(dx, dy, movingIds);
        redrawDragOverlay();
        return;
      }

      if (refs.panning) {
        const dx = e.clientX - refs.panLast.x;
        const dy = e.clientY - refs.panLast.y;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) refs.panMoved = true;
        refs.panLast = {x: e.clientX, y: e.clientY};
        refs.cam.x += dx;
        refs.cam.y += dy;
        if (refs.worldContainer) {
          refs.worldContainer.position.set(refs.cam.x, refs.cam.y);
        }
        syncDomTransform();
        drawGrid();
        rebuildScene(false);
      }
    },
    [
      activateChordPan,
      screenToWorld,
      updateConnectHover,
      syncDomTransform,
      drawGrid,
      rebuildScene,
      redrawDragOverlay,
      scheduleEdgeHandleSync,
    ]
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const refs = pixiRefs.current;

      if (refs.chordPanning) {
        refs.panning = false;
        refs.suppressNextContextMenu = true;
        if ((e.buttons & 3) === 0) {
          refs.chordPanning = false;
          setIsChordPanning(false);
          if (refs.contextMenuTimer !== null) {
            window.clearTimeout(refs.contextMenuTimer);
          }
          refs.contextMenuTimer = window.setTimeout(() => {
            refs.suppressNextContextMenu = false;
            refs.contextMenuTimer = null;
          }, 280);
        }
        return;
      }

      if (e.button === 2) return;

      if (refs.marqueeStartWorld && refs.marqueeCurrentWorld) {
        const x0 = Math.min(refs.marqueeStartWorld.x, refs.marqueeCurrentWorld.x);
        const y0 = Math.min(refs.marqueeStartWorld.y, refs.marqueeCurrentWorld.y);
        const x1 = Math.max(refs.marqueeStartWorld.x, refs.marqueeCurrentWorld.x);
        const y1 = Math.max(refs.marqueeStartWorld.y, refs.marqueeCurrentWorld.y);
        const additive = refs.marqueeAdditive;
        refs.marqueeStartWorld = null;
        refs.marqueeCurrentWorld = null;
        refs.marqueeAdditive = false;

        if (x1 - x0 > 6 || y1 - y0 > 6) {
          const hits = latestRef.current.spatialData.nodeTree.search({
            minX: x0,
            minY: y0,
            maxX: x1,
            maxY: y1,
          });
          const boxIds = hits.filter((h) => h.kind === 'node').map((h) => h.id);
          const merged = additive
            ? Array.from(new Set([...latestRef.current.selectedNodeIds, ...boxIds]))
            : boxIds;
          setSelectedNodeIds(merged);
        } else if (!additive) {
          clearSelection();
        }
        syncTickerState();
        return;
      }

      if (refs.rubberStartNodeId) {
        const startId = refs.rubberStartNodeId;
        const wPos = screenToWorld(e.clientX, e.clientY);
        const allowSelf = refs.rubberLeftStartNode;
        const hitId = hitTestConnectNode(wPos.x, wPos.y);
        const snappedTarget = hitId && (hitId !== startId || allowSelf) ? hitId : null;

        refs.rubberStartNodeId = null;
        refs.rubberWorldCursor = null;
        refs.rubberLeftStartNode = false;
        refs.hoverConnectTarget = null;
        setConnectPreview(null);

        if (snappedTarget) {
          commitConnectionWithToast(startId, snappedTarget);
          setConnectingFromNodeId(null);
        } else {
          setConnectingFromNodeId(null);
        }
        syncTickerState();
        return;
      }

      if (refs.dragCollapsedProxyId) {
        const proxyId = refs.dragCollapsedProxyId;
        const gid = refs.dragGroupId;
        const moved = refs.dragMoved;
        const startW = refs.dragStartWorld;
        const wPos = screenToWorld(e.clientX, e.clientY);
        const hadSplit = refs.dragBaseBuilt;
        refs.dragCollapsedProxyId = null;
        refs.dragGroupId = null;
        refs.dragGroupMemberIds = new Set();
        refs.dragGroupIds = new Set();
        refs.dragGroupOrigAnchors = null;
        refs.liveGroupAnchorPos = new Map();
        refs.dragCollapsedOrig = null;
        refs.dragStartWorld = null;
        refs.dragBaseBuilt = false;
        refs.dragActiveNodeIds = new Set();
        refs.dragActiveGroupIds = new Set();
        refs.dragIncidentEdges = [];
        refs.dragMemberSpatialNodes = [];
        refs.dragOrigEdgeCps.clear();
        refs.liveDragEdgeCpsMap.clear();
        refs.liveEdgeControlPoints = null;
        useArchStore.temporal.getState().resume();
        if (hadSplit) rebuildScene(true);

        if (moved && gid && startW) {
          moveGroupSubtree(gid, Math.round(wPos.x - startW.x), Math.round(wPos.y - startW.y));
        } else if (gid) {
          selectGroup(gid);
        } else {
          const cg = latestRef.current.spatialData.collapsedMap.get(proxyId);
          if (cg) selectGroup(cg.group.id);
        }
        setEdgeHandleDragRevision((r) => r + 1);
        return;
      }

      if (refs.dragGroupId && !refs.dragNodeId) {
        const gid = refs.dragGroupId;
        const moved = refs.dragMoved;
        const startW = refs.dragStartWorld;
        const wPos = screenToWorld(e.clientX, e.clientY);
        const memberIds = refs.dragGroupMemberIds;
        const hadSplit = refs.dragBaseBuilt;
        if (moved && startW) {
          for (const nid of memberIds) {
            const g = latestRef.current.spatialData.nodeGeomMap.get(nid);
            if (g) refs.animCurrentPos.set(nid, {x: g.x, y: g.y});
          }
        }
        refs.dragGroupId = null;
        refs.dragGroupMemberIds = new Set();
        refs.dragGroupIds = new Set();
        refs.dragMultiOrig = null;
        refs.dragGroupOrigAnchors = null;
        refs.liveGroupAnchorPos = new Map();
        refs.dragStartWorld = null;
        refs.dragBaseBuilt = false;
        refs.dragActiveNodeIds = new Set();
        refs.dragActiveGroupIds = new Set();
        refs.dragIncidentEdges = [];
        refs.dragMemberSpatialNodes = [];
        refs.dragOrigEdgeCps.clear();
        refs.liveDragEdgeCpsMap.clear();
        refs.liveEdgeControlPoints = null;
        useArchStore.temporal.getState().resume();
        if (hadSplit) rebuildScene(true);

        if (moved && startW) {
          moveGroupSubtree(gid, Math.round(wPos.x - startW.x), Math.round(wPos.y - startW.y));
        } else {
          selectGroup(gid);
        }
        setEdgeHandleDragRevision((r) => r + 1);
        return;
      }

      if (refs.dragNodeId) {
        const draggedId = refs.dragNodeId;
        const moved = refs.dragMoved;
        const multiOrig = refs.dragMultiOrig;
        const hadSplit = refs.dragBaseBuilt;
        const geom = latestRef.current.spatialData.nodeGeomMap.get(draggedId);
        if (moved) {
          if (multiOrig && multiOrig.size > 1) {
            for (const id of multiOrig.keys()) {
              const g = latestRef.current.spatialData.nodeGeomMap.get(id);
              if (g) refs.animCurrentPos.set(id, {x: g.x, y: g.y});
            }
          } else if (geom) {
            refs.animCurrentPos.set(draggedId, {x: geom.x, y: geom.y});
          }
        }
        refs.dragNodeId = null;
        refs.dragStartWorld = null;
        refs.dragNodeOrig = null;
        refs.dragMultiOrig = null;
        refs.dragBaseBuilt = false;
        refs.dragActiveNodeIds = new Set();
        refs.dragActiveGroupIds = new Set();
        refs.dragIncidentEdges = [];
        refs.dragMemberSpatialNodes = [];
        refs.dragOrigEdgeCps.clear();
        refs.liveDragEdgeCpsMap.clear();
        refs.liveEdgeControlPoints = null;
        useArchStore.temporal.getState().resume();
        if (hadSplit) rebuildScene(true);
        if (moved) {
          if (multiOrig && multiOrig.size > 1) {
            const updates: Record<string, {x: number; y: number}> = {};
            for (const id of multiOrig.keys()) {
              const g = latestRef.current.spatialData.nodeGeomMap.get(id);
              if (g) updates[id] = {x: g.x, y: g.y};
            }
            moveNodes(updates);
          } else if (geom) {
            setNodePosition(draggedId, geom.x, geom.y);
          }
        } else {
          selectNode(draggedId, e.shiftKey);
        }
        setEdgeHandleDragRevision((r) => r + 1);
        return;
      }

      if (refs.panning) {
        const moved = refs.panMoved;
        refs.panning = false;
        if (!moved) {
          const wPos = screenToWorld(e.clientX, e.clientY);
          const hit = hitTestWorld(wPos.x, wPos.y);
          if (hit?.type === 'edge') {
            selectEdge(hit.id);
          } else if (hit?.type === 'group') {
            selectGroup(hit.id);
          } else if (hit?.type !== 'collapsedGroup') {
            clearSelection();
          }
        }
      }
    },
    [
      screenToWorld,
      hitTestWorld,
      hitTestConnectNode,
      commitConnectionWithToast,
      setConnectingFromNodeId,
      setNodePosition,
      moveNodes,
      moveGroupSubtree,
      setSelectedNodeIds,
      selectNode,
      selectGroup,
      selectEdge,
      clearSelection,
      rebuildScene,
      syncTickerState,
    ]
  );

  const handleDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const wPos = screenToWorld(e.clientX, e.clientY);
      const hit = hitTestWorld(wPos.x, wPos.y);
      if (hit?.type === 'collapsedGroup') {
        const cg = latestRef.current.spatialData.collapsedMap.get(hit.id);
        if (cg) toggleGroupCollapsed(cg.group.id);
      } else if (hit?.type === 'group') {
        toggleGroupCollapsed(hit.id);
      }
    },
    [screenToWorld, hitTestWorld, toggleGroupCollapsed]
  );

  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      const host = hostRef.current;
      const refs = pixiRefs.current;
      if (!host || !refs.worldContainer) return;

      const rect = host.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      const zoomFactor = e.deltaY < 0 ? 1.1 : 0.91;
      const nextZoom = Math.max(0.04, Math.min(2.6, refs.cam.zoom * zoomFactor));
      const worldX = (sx - refs.cam.x) / refs.cam.zoom;
      const worldY = (sy - refs.cam.y) / refs.cam.zoom;

      refs.cam = {
        zoom: nextZoom,
        x: sx - worldX * nextZoom,
        y: sy - worldY * nextZoom,
      };

      refs.worldContainer.position.set(refs.cam.x, refs.cam.y);
      refs.worldContainer.scale.set(refs.cam.zoom);
      syncDomTransform();
      drawGrid();
      rebuildScene(false);
    },
    [syncDomTransform, drawGrid, rebuildScene]
  );

  const stepZoom = useCallback(
    (factor: number) => {
      const host = hostRef.current;
      const refs = pixiRefs.current;
      if (!host || !refs.worldContainer) return;
      const sx = host.clientWidth / 2;
      const sy = host.clientHeight / 2;
      const nextZoom = Math.max(0.04, Math.min(2.6, refs.cam.zoom * factor));
      const wx = (sx - refs.cam.x) / refs.cam.zoom;
      const wy = (sy - refs.cam.y) / refs.cam.zoom;
      refs.cam = {
        zoom: nextZoom,
        x: sx - wx * nextZoom,
        y: sy - wy * nextZoom,
      };
      refs.worldContainer.position.set(refs.cam.x, refs.cam.y);
      refs.worldContainer.scale.set(refs.cam.zoom);
      syncDomTransform();
      drawGrid();
      rebuildScene(false);
    },
    [syncDomTransform, drawGrid, rebuildScene]
  );

  const handlePointerCancel = useCallback(() => {
    const refs = pixiRefs.current;
    revertActiveDragToOrigin();
    refs.panning = false;
    refs.chordPanning = false;
    setIsChordPanning(false);
  }, [revertActiveDragToOrigin]);

  const handleContextMenuCapture = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const refs = pixiRefs.current;
      if (
        refs.chordPanning ||
        refs.suppressNextContextMenu ||
        (e.buttons & 3) === 3 ||
        (e.buttons & 1) !== 0
      ) {
        e.preventDefault();
        e.stopPropagation();
        refs.suppressNextContextMenu = false;
        if (refs.contextMenuTimer !== null) {
          window.clearTimeout(refs.contextMenuTimer);
          refs.contextMenuTimer = null;
        }
        return;
      }
      const wPos = screenToWorld(e.clientX, e.clientY);
      const hit = hitTestWorld(wPos.x, wPos.y);
      const nodeId = hit?.type === 'node' ? hit.id : null;
      const edgeId = hit?.type === 'edge' ? hit.id : null;
      const cg =
        hit?.type === 'collapsedGroup'
          ? spatialData.collapsedMap.get(hit.id)?.group.id ?? null
          : null;
      const hitGroup = hit?.type === 'group' ? hit.id : null;
      const memberGroup =
        hitGroup ??
        cg ??
        (nodeId ? groups.find((g) => g.nodeIds.includes(nodeId))?.id ?? null : null);

      setContextMenuTarget({
        worldX: wPos.x,
        worldY: wPos.y,
        nodeId,
        edgeId,
        groupId: memberGroup,
      });
    },
    [screenToWorld, hitTestWorld, spatialData, groups]
  );

  const selectedEdgeSampled = useMemo(() => {
    if (!selectedEdgeId || tracePositionOverrides) return null;
    const edge = edges.find((ed) => ed.id === selectedEdgeId);
    if (!edge) return null;
    const src = spatialData.nodeGeomMap.get(edge.sourceId);
    const dst = spatialData.nodeGeomMap.get(edge.targetId);
    if (!src || !dst) return null;
    const live =
      pixiRefs.current.liveEdgeControlPoints?.edgeId === edge.id
        ? {...edge, controlPoints: pixiRefs.current.liveEdgeControlPoints.controlPoints}
        : edge;
    const feedbackIdx = spatialData.feedbackIndexByEdgeId.get(edge.id) ?? 0;
    return sampleEdgeGeometry(
      src,
      dst,
      live,
      isEdgeFeedback(live),
      feedbackIdx,
      edgeRoutingMode,
      false,
      spatialData.routingContext
    );
  }, [
    selectedEdgeId,
    tracePositionOverrides,
    edges,
    spatialData,
    edgeRoutingMode,
    edgeHandleDragRevision,
  ]);

  const lodDisplayText =
    lodLabel === 'macro'
      ? '宏观全览 LOD'
      : lodLabel === 'meso'
        ? '中观图纸 LOD'
        : '微观交互 LOD';

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          ref={hostRef}
          onPointerDownCapture={handlePointerDownCapture}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onDoubleClick={handleDoubleClick}
          onWheel={handleWheel}
          onContextMenuCapture={handleContextMenuCapture}
          className={`relative h-full w-full overflow-hidden select-none ${
            isChordPanning
              ? 'cursor-grabbing'
              : activeTool !== 'select' || connectingFromNodeId
                ? 'cursor-crosshair'
                : 'cursor-grab active:cursor-grabbing'
          }`}
        >
          {(webglError || webglContextLost) && (
            <div
              role="alert"
              className="pointer-events-auto absolute inset-0 z-40 flex items-center justify-center bg-slate-100/90 p-6 backdrop-blur-xs dark:bg-[#0b111a]/90"
            >
              <div className="w-full max-w-md rounded-2xl border border-amber-300 bg-white p-5 shadow-xl dark:border-amber-800/70 dark:bg-[#111a27]">
                <div className="flex items-start gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600 dark:bg-amber-950/60 dark:text-amber-400">
                    <AlertTriangle className="h-5 w-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h2 className="text-[14px] font-semibold text-slate-950 dark:text-white">
                      {webglContextLost
                        ? '画布 GPU 上下文已暂时中断'
                        : '无法初始化 WebGL2 画布引擎'}
                    </h2>
                    <p className="mt-1 text-[12px] leading-relaxed text-slate-600 dark:text-slate-300">
                      {webglContextLost
                        ? '系统正在等待显卡上下文恢复；你的工程数据仍安全保留在本地，也可以先导出备份或手动重试。'
                        : '请确认浏览器已开启硬件加速或关闭过多的 WebGL 标签页。你的数据不会丢失，可先导出 JSON 备份。'}
                    </p>
                    {webglError && (
                      <p className="mt-1.5 font-mono text-[11px] break-words text-rose-600 dark:text-rose-400">
                        {webglError}
                      </p>
                    )}
                  </div>
                </div>
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setCanvasRetryKey((k) => k + 1)}
                    className="inline-flex h-8.5 cursor-pointer items-center gap-1.5 rounded-lg bg-slate-900 px-3 text-[12px] font-medium text-white transition-colors hover:bg-slate-800 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    重试初始化画布
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const state = useArchStore.getState();
                      const json = state.exportJson();
                      const name = state.projectName.endsWith('.json')
                        ? state.projectName
                        : `${state.projectName}.arch.json`;
                      const blob = new Blob([json], {type: 'application/json'});
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = name;
                      a.click();
                      URL.revokeObjectURL(url);
                      toast.success(`已导出备份：${name}`);
                    }}
                    className="inline-flex h-8.5 cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-[12px] font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-[#0d1520] dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <Download className="h-3.5 w-3.5" />
                    导出工程备份
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Hybrid Micro-LOD DOM Attachment Layer locked 1:1 with WebGL World Matrix */}
          <div
            ref={overlayWrapperRef}
            className="pointer-events-none absolute top-0 left-0 origin-top-left will-change-transform"
          >
            {microVisibleIds.map((id) => {
              const dn = spatialData.domainNodeMap.get(id);
              if (!dn) return null;
              const curPos = pixiRefs.current.animActive
                ? pixiRefs.current.animCurrentPos.get(dn.id)
                : undefined;
              const normTarget = connectPreview?.targetId.startsWith('group-proxy-')
                ? null
                : connectPreview?.targetId;
              return (
                <BlueprintNodeAttachment
                  key={dn.id}
                  node={dn}
                  overrideX={curPos?.x}
                  overrideY={curPos?.y}
                  connectHoverKind={normTarget === dn.id ? connectPreview?.kind ?? null : null}
                  onStartPortConnect={handleStartPortConnect}
                  registerOverlayEl={registerOverlayEl}
                />
              );
            })}

            {/* Interactive draw.io-style edge bend, midpoint & endpoint reconnection handles */}
            {selectedEdgeSampled &&
              (() => {
                const handleInvScale = Math.max(0.85, Math.min(4.2, 1 / Math.max(0.18, overlayZoom)));
                const activeRec =
                  pixiRefs.current.liveEdgeReconnect?.edgeId === selectedEdgeSampled.edge.id
                    ? pixiRefs.current.liveEdgeReconnect
                    : null;
                const srcHandlePos =
                  activeRec?.endpoint === 'source'
                    ? activeRec.hoverAnchorPt ?? activeRec.cursor
                    : selectedEdgeSampled.anchors.start;
                const dstHandlePos =
                  activeRec?.endpoint === 'target'
                    ? activeRec.hoverAnchorPt ?? activeRec.cursor
                    : selectedEdgeSampled.anchors.end;

                return (
                  <>
                    <button
                      key="endpoint-source"
                      type="button"
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        e.preventDefault();
                        e.stopPropagation();
                        handleStartEdgeEndpointReconnect(
                          selectedEdgeSampled.edge.id,
                          'source',
                          e.clientX,
                          e.clientY
                        );
                      }}
                      style={{
                        left: srcHandlePos.x,
                        top: srcHandlePos.y,
                        transform: `translate(-50%, -50%) scale(${handleInvScale})`,
                      }}
                      title="拖拽调整起点附着位置（左/右/上/下），或拖到其他源节点重连"
                      aria-label="调整连线起点附着位置或重连"
                      className="pointer-events-auto group absolute z-30 flex h-7 w-7 cursor-crosshair items-center justify-center rounded-full"
                    >
                      <span className="h-3.5 w-3.5 rounded-full border-2 border-white bg-emerald-600 shadow-sm transition-transform group-hover:scale-125 dark:border-slate-900 dark:bg-emerald-400" />
                    </button>
                    <button
                      key="endpoint-target"
                      type="button"
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        e.preventDefault();
                        e.stopPropagation();
                        handleStartEdgeEndpointReconnect(
                          selectedEdgeSampled.edge.id,
                          'target',
                          e.clientX,
                          e.clientY
                        );
                      }}
                      style={{
                        left: dstHandlePos.x,
                        top: dstHandlePos.y,
                        transform: `translate(-50%, -50%) scale(${handleInvScale})`,
                      }}
                      title="拖拽调整箭头附着位置（左/右/上/下），或拖到其他目标节点 / 子域重连"
                      aria-label="调整连线终点附着位置或重连"
                      className="pointer-events-auto group absolute z-30 flex h-7 w-7 cursor-crosshair items-center justify-center rounded-full"
                    >
                      <span className="h-4 w-4 rounded-full border-2 border-white bg-amber-500 shadow-sm transition-transform group-hover:scale-125 dark:border-slate-900 dark:bg-amber-400" />
                    </button>
                    {!activeRec &&
                      selectedEdgeSampled.handleAnchors.map((h) => {
                        const isWaypoint = h.kind === 'waypoint';
                        return (
                          <button
                            key={`${h.kind}-${h.index}`}
                            type="button"
                            onPointerDown={(e) =>
                              handleStartEdgeHandleDrag(
                                selectedEdgeSampled.edge.id,
                                h.kind,
                                h.index,
                                e
                              )
                            }
                            onDoubleClick={(e) => {
                              e.stopPropagation();
                              if (isWaypoint) {
                                const next = (
                                  selectedEdgeSampled.edge.controlPoints ?? []
                                ).filter((_, idx) => idx !== h.index);
                                updateEdge(selectedEdgeSampled.edge.id, {
                                  controlPoints: next.length > 0 ? next : undefined,
                                });
                              }
                            }}
                            onContextMenu={(e) => {
                              if (isWaypoint) {
                                e.preventDefault();
                                e.stopPropagation();
                                const next = (
                                  selectedEdgeSampled.edge.controlPoints ?? []
                                ).filter((_, idx) => idx !== h.index);
                                updateEdge(selectedEdgeSampled.edge.id, {
                                  controlPoints: next.length > 0 ? next : undefined,
                                });
                              }
                            }}
                            style={{
                              left: h.x,
                              top: h.y,
                              transform: `translate(-50%, -50%) scale(${handleInvScale})`,
                            }}
                            title={
                              isWaypoint
                                ? '拖拽调整折点位置（自动对齐吸附） · 双击或右键移除'
                                : '拖拽向该边插入手动弯折点'
                            }
                            aria-label={isWaypoint ? '调整或移除连线折点' : '插入连线折点'}
                            className="pointer-events-auto group absolute z-30 flex h-7 w-7 cursor-move items-center justify-center rounded-full"
                          >
                            <span
                              className={`transition-transform group-hover:scale-125 ${
                                isWaypoint
                                  ? 'h-3.5 w-3.5 rotate-45 rounded-[2px] border-2 border-white bg-blue-600 shadow-sm dark:border-slate-900 dark:bg-sky-400'
                                  : 'h-3 w-3 rounded-full border-2 border-blue-600 bg-white/95 shadow-xs dark:border-sky-400 dark:bg-slate-900'
                              }`}
                            />
                          </button>
                        );
                      })}
                  </>
                );
              })()}
          </div>

          {/* Active placement or live connect / edge-reconnect snap prompt (safely below top toolbar) */}
          {(activeTool !== 'select' || connectingFromNodeId || connectPreview) && (
            <div
              role="status"
              aria-live="polite"
              className={`pointer-events-none absolute left-1/2 top-16 z-20 max-w-[min(560px,calc(100%-2rem))] -translate-x-1/2 rounded-md border px-3.5 py-1.5 text-center text-[12px] leading-snug font-medium shadow-xs backdrop-blur-sm transition-colors md:group-data-[inspector-expanded=true]/workspace:left-[calc(36px+(100%-412px)/2)] md:group-data-[inspector-expanded=true]/workspace:max-w-[min(520px,calc(100%-440px))] ${
                connectPreview?.kind === 'duplicate'
                  ? 'border-rose-300 bg-rose-50/95 text-rose-800 dark:border-rose-800 dark:bg-rose-950/95 dark:text-rose-200'
                  : connectPreview?.kind === 'self_loop' ||
                      connectPreview?.kind === 'cycle_feedback' ||
                      connectPreview?.kind === 'sink_feedback'
                    ? 'border-amber-300 bg-amber-50/95 text-amber-900 dark:border-amber-700 dark:bg-amber-950/95 dark:text-amber-200'
                    : connectPreview?.kind === 'forward'
                      ? 'border-blue-300 bg-blue-50/95 text-blue-900 dark:border-sky-700 dark:bg-sky-950/95 dark:text-sky-200'
                      : 'border-slate-300 bg-white/95 text-slate-800 dark:border-slate-700 dark:bg-[#111a27]/95 dark:text-slate-100'
              }`}
            >
              {connectPreview ? (
                connectPreview.isReanchor ? (
                  `◎ 调整节点附着位置：${connectPreview.sourceName} → ${connectPreview.targetName}（沿节点边缘拖动切换左/右/上/下端口，松开应用）`
                ) : connectPreview.kind === 'duplicate' ? (
                  `✕ 已存在相同连线：${connectPreview.sourceName} → ${connectPreview.targetName}`
                ) : connectPreview.kind === 'self_loop' ? (
                  `↻ 反馈自环吸附：${connectPreview.sourceName} ⤏ ${connectPreview.targetName}（松开建立虚线状态自环）`
                ) : connectPreview.kind === 'cycle_feedback' ? (
                  `⤏ 闭环回流吸附：${connectPreview.sourceName} ⤏ ${connectPreview.targetName}（将自动设为虚线反馈回路）`
                ) : connectPreview.kind === 'sink_feedback' ? (
                  `⤏ 结束边界回流：${connectPreview.sourceName} ⤏ ${connectPreview.targetName}（将建立虚线状态反馈）`
                ) : (
                  `→ 目标已锁定：${connectPreview.sourceName} → ${connectPreview.targetName}（松开建立前向实线流）`
                )
              ) : connectingFromNodeId ? (
                '拖拽或点击目标节点 / 子系统域标题栏建立连线（拖回自身形成虚线反馈自环） · Esc 取消'
              ) : activeTool === 'box_select' ? (
                '在画布上拖拽矩形框选多个节点 · 按 Esc 返回默认选择模式'
              ) : (
                `点击图纸任意位置放置「${
                  activeTool === 'add_source'
                    ? '○ 产生节点'
                    : activeTool === 'add_compute'
                      ? '◇ 计算节点'
                      : '□ 结束节点'
                }」 · Esc 取消`
              )}
            </div>
          )}

          {/* CAD Blueprint Zoom Controls & Coordinate Readout */}
          <div
            className="pointer-events-auto absolute bottom-3.5 right-4 z-20 flex items-center gap-2 transition-all duration-150 md:group-data-[inspector-expanded=true]/workspace:right-[384px] max-md:group-data-[inspector-expanded=true]/workspace:hidden"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="hidden items-center gap-2 rounded-md border border-slate-300 bg-white/95 px-2.5 py-1.5 font-mono text-[11px] text-slate-600 shadow-xs backdrop-blur-sm tabular-nums sm:flex dark:border-slate-700 dark:bg-[#111a27]/95 dark:text-slate-300">
              <span ref={hudCoordRef}>X:0 Y:0</span>
              <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                |
              </span>
              <span ref={hudZoomRef}>100%</span>
              <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                |
              </span>
              <span>{lodDisplayText}</span>
            </div>

            <div className="flex items-center rounded-md border border-slate-300 bg-white/95 shadow-xs backdrop-blur-sm dark:border-slate-700 dark:bg-[#111a27]/95">
              <button
                type="button"
                onClick={() => stepZoom(0.8)}
                aria-label="缩小视图"
                className="flex h-8 w-8 cursor-pointer items-center justify-center text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
                title="缩小视图"
              >
                <Minus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => fitCameraToNodes(undefined, 1.15)}
                aria-label="适配全局图纸视角"
                className="flex h-8 w-8 cursor-pointer items-center justify-center border-x border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
                title="适配全局图纸视角"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => stepZoom(1.25)}
                aria-label="放大视图"
                className="flex h-8 w-8 cursor-pointer items-center justify-center text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
                title="放大视图"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      </ContextMenuTrigger>

      <ContextMenuContent>
        {selectedNodeIds.length > 1 &&
        (!contextMenuTarget.nodeId || selectedNodeIds.includes(contextMenuTarget.nodeId)) &&
        !contextMenuTarget.edgeId ? (
          <>
            <ContextMenuLabel>已框选 {selectedNodeIds.length} 个节点</ContextMenuLabel>
            <ContextMenuItem
              onSelect={() => {
                const gid = addGroup('新建子系统域', selectedNodeIds);
                selectGroup(gid);
                toast.success(`已归并创建子系统域（${selectedNodeIds.length} 节点）`);
              }}
            >
              <Box className="h-3.5 w-3.5" />
              归并成新子系统域
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => alignSelectedNodes('y')}>
              <AlignHorizontalJustifyCenter className="h-3.5 w-3.5" />
              水平对齐选中节点
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => alignSelectedNodes('x')}>
              <AlignVerticalJustifyCenter className="h-3.5 w-3.5" />
              垂直对齐选中节点
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => distributeSelectedNodes('x')}>
              <Columns3 className="h-3.5 w-3.5" />
              水平等距整理
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem
              className="text-rose-600 dark:text-rose-400"
              onSelect={() => deleteNodes(selectedNodeIds)}
            >
              <Trash2 className="h-3.5 w-3.5" />
              批量删除选中节点
            </ContextMenuItem>
          </>
        ) : contextMenuTarget.nodeId ? (
          (() => {
            const ctxNode = nodes.find((n) => n.id === contextMenuTarget.nodeId);
            const hasOwnSegments = segments.some((s) => s.originNodeId === contextMenuTarget.nodeId);
            const handleRoleSwitch = (targetRole: 'source' | 'compute' | 'sink') => {
              if (!ctxNode || ctxNode.role === targetRole) return;
              if (targetRole === 'sink' && hasOwnSegments) {
                selectNode(ctxNode.id);
                setInspectorCollapsed(false);
                setPendingSinkConvertNodeId(ctxNode.id);
                return;
              }
              convertNodeRole(ctxNode.id, targetRole);
              const label =
                targetRole === 'source' ? '产生节点 ○' : targetRole === 'compute' ? '计算节点 ◇' : '结束节点 □';
              toast.success(`已将节点「${ctxNode.name}」转换为${label}`);
            };
            return (
              <>
                <ContextMenuLabel>节点操作</ContextMenuLabel>
                <ContextMenuItem
                  onSelect={() => setConnectingFromNodeId(contextMenuTarget.nodeId)}
                >
                  <GitCommitHorizontal className="h-3.5 w-3.5" />
                  从该节点拉出连线
                </ContextMenuItem>
                <ContextMenuItem
                  onSelect={() => {
                    if (contextMenuTarget.nodeId) {
                      fitCameraToNodes([contextMenuTarget.nodeId], 1.25);
                      selectNode(contextMenuTarget.nodeId);
                    }
                  }}
                >
                  <Expand className="h-3.5 w-3.5" />
                  聚焦并检查节点
                </ContextMenuItem>
                {ctxNode && (
                  <>
                    <ContextMenuSeparator />
                    <ContextMenuLabel>信息柱 / 字段表停靠侧</ContextMenuLabel>
                    <ContextMenuItem
                      onSelect={() => {
                        const targetSide = ctxNode.barSide === 'left' ? 'right' : 'left';
                        const nextLabelSide =
                          ctxNode.labelSide === 'top' || ctxNode.labelSide === 'bottom'
                            ? ctxNode.labelSide
                            : targetSide;
                        updateNode(ctxNode.id, {barSide: targetSide, labelSide: nextLabelSide});
                        toast.success(
                          `已将「${ctxNode.name}」信息柱停靠到${targetSide === 'left' ? '左侧' : '右侧'}`
                        );
                      }}
                    >
                      <ArrowLeftRight className="h-3.5 w-3.5" />
                      {ctxNode.barSide === 'left' ? '停靠到右侧' : '停靠到左侧'}
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuLabel>转换节点类型</ContextMenuLabel>
                    {ctxNode.role !== 'source' && (
                      <ContextMenuItem onSelect={() => handleRoleSwitch('source')}>
                        <Circle className="h-3.5 w-3.5" />
                        转为产生节点 ○
                      </ContextMenuItem>
                    )}
                    {ctxNode.role !== 'compute' && (
                      <ContextMenuItem onSelect={() => handleRoleSwitch('compute')}>
                        <Diamond className="h-3.5 w-3.5" />
                        转为计算节点 ◇
                      </ContextMenuItem>
                    )}
                    {ctxNode.role !== 'sink' && (
                      <ContextMenuItem onSelect={() => handleRoleSwitch('sink')}>
                        <Square className="h-3.5 w-3.5" />
                        转为结束节点 □
                      </ContextMenuItem>
                    )}
                  </>
                )}
                {contextMenuTarget.groupId && (
                  <ContextMenuItem
                    onSelect={() => toggleGroupCollapsed(contextMenuTarget.groupId!)}
                  >
                    <Box className="h-3.5 w-3.5" />
                    折叠 / 展开所属子系统域
                  </ContextMenuItem>
                )}
                <ContextMenuSeparator />
                <ContextMenuItem
                  className="text-rose-600 dark:text-rose-400"
                  onSelect={() => {
                    if (contextMenuTarget.nodeId) deleteNode(contextMenuTarget.nodeId);
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  删除节点
                </ContextMenuItem>
              </>
            );
          })()
        ) : contextMenuTarget.edgeId ? (
          <>
            <ContextMenuLabel>连线操作</ContextMenuLabel>
            <ContextMenuItem
              onSelect={() => {
                if (contextMenuTarget.edgeId) selectEdge(contextMenuTarget.edgeId);
              }}
            >
              <GitCommitHorizontal className="h-3.5 w-3.5" />
              检查连线与路由过滤
            </ContextMenuItem>
            {(() => {
              const ctxEdge = edges.find((ed) => ed.id === contextMenuTarget.edgeId);
              const hasManualCps = Boolean(ctxEdge?.controlPoints?.length);
              const hasManualAnchors =
                ctxEdge?.sourceAnchorAngle !== undefined || ctxEdge?.targetAnchorAngle !== undefined;
              if (!hasManualCps && !hasManualAnchors) return null;
              return (
                <ContextMenuItem
                  onSelect={() => {
                    if (contextMenuTarget.edgeId) {
                      updateEdge(contextMenuTarget.edgeId, {
                        controlPoints: undefined,
                        sourceAnchorAngle: undefined,
                        targetAnchorAngle: undefined,
                      });
                    }
                  }}
                >
                  <Spline className="h-3.5 w-3.5" />
                  重置端点附着与弯折路径
                </ContextMenuItem>
              );
            })()}
            <ContextMenuSeparator />
            <ContextMenuItem
              className="text-rose-600 dark:text-rose-400"
              onSelect={() => {
                if (contextMenuTarget.edgeId) deleteEdge(contextMenuTarget.edgeId);
              }}
            >
              <Trash2 className="h-3.5 w-3.5" />
              删除连线
            </ContextMenuItem>
          </>
        ) : contextMenuTarget.groupId ? (
          <>
            <ContextMenuLabel>子系统域操作</ContextMenuLabel>
            <ContextMenuItem
              onSelect={() => selectGroup(contextMenuTarget.groupId!)}
            >
              <Expand className="h-3.5 w-3.5" />
              检查与编辑该子系统域
            </ContextMenuItem>
            <ContextMenuItem
              onSelect={() =>
                setConnectingFromNodeId(`group-proxy-${contextMenuTarget.groupId!}`)
              }
            >
              <GitCommitHorizontal className="h-3.5 w-3.5" />
              从该域拉出抽象连线
            </ContextMenuItem>
            <ContextMenuItem
              onSelect={() => toggleGroupCollapsed(contextMenuTarget.groupId!)}
            >
              <Box className="h-3.5 w-3.5" />
              折叠 / 展开该子系统域
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem
              className="text-rose-600 dark:text-rose-400"
              onSelect={() => deleteGroup(contextMenuTarget.groupId!)}
            >
              <Trash2 className="h-3.5 w-3.5" />
              取消域边界（保留内部节点）
            </ContextMenuItem>
          </>
        ) : (
          <>
            <ContextMenuLabel>在此图纸坐标添加图元</ContextMenuLabel>
            <ContextMenuItem
              onSelect={() =>
                addNode('source', {
                  x: contextMenuTarget.worldX,
                  y: contextMenuTarget.worldY,
                })
              }
            >
              <Circle className="h-3.5 w-3.5" />
              添加产生节点 ○
            </ContextMenuItem>
            <ContextMenuItem
              onSelect={() =>
                addNode('compute', {
                  x: contextMenuTarget.worldX,
                  y: contextMenuTarget.worldY,
                })
              }
            >
              <Diamond className="h-3.5 w-3.5" />
              添加计算节点 ◇
            </ContextMenuItem>
            <ContextMenuItem
              onSelect={() =>
                addNode('sink', {
                  x: contextMenuTarget.worldX,
                  y: contextMenuTarget.worldY,
                })
              }
            >
              <Square className="h-3.5 w-3.5" />
              添加结束节点 □
            </ContextMenuItem>
            <ContextMenuItem
              onSelect={() => {
                const gid = addGroup('新建子系统域', [], null, {
                  x: Math.round(contextMenuTarget.worldX),
                  y: Math.round(contextMenuTarget.worldY),
                });
                selectGroup(gid);
              }}
            >
              <Box className="h-3.5 w-3.5" />
              在此新建空白子系统域
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={() => fitCameraToNodes(undefined, 1.15)}>
              <RotateCcw className="h-3.5 w-3.5" />
              适配并居中全部图元
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

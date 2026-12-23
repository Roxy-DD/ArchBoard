export type NodeShape = 'circle' | 'diamond' | 'square';

export type NodeRole = 'source' | 'compute' | 'sink';

export type LabelSide = 'left' | 'right' | 'top' | 'bottom';

export type DisplayMode = 'bars' | 'table';

export type ExportPresentationMode = 'bars' | 'table' | 'both';

export type ThemeMode = 'light' | 'dark';

export type BackgroundMode = 'grid' | 'dots' | 'blank';

export type EdgeRoutingMode = 'bezier' | 'orthogonal';

export type CanvasTool =
  | 'select'
  | 'box_select'
  | 'add_source'
  | 'add_compute'
  | 'add_sink';

export interface CanvasPoint {
  x: number;
  y: number;
}

export type EdgeTraceRole =
  | 'idle_forward'
  | 'idle_feedback'
  | 'active_forward'
  | 'active_feedback'
  | 'dimmed';

export interface VisualEdgeProjection {
  role: EdgeTraceRole;
  isFeedback: boolean;
  isHighlighted: boolean;
  isDimmed: boolean;
  strokePattern: 'solid' | 'dashed';
  particleShape: 'none' | 'solid_bead' | 'hollow_ring';
  accentColor: string;
  strokeColor: string;
}

export interface InfoSegment {
  id: string;
  originNodeId: string;
  name: string;
  shortLabel: string;
  fieldKey: string;
  fieldType: string;
  length: number;
  fillColor: string;
  borderColor: string;
}

export interface CanvasNode {
  id: string;
  name: string;
  subtitle?: string;
  shape: NodeShape;
  role: NodeRole;
  x: number;
  y: number;
  width: number;
  height: number;
  labelSide: LabelSide;
  barSide: 'left' | 'right';
}

export interface NodeLayoutOverride {
  x: number;
  y: number;
  barSide?: 'left' | 'right';
  labelSide?: LabelSide;
}

export interface CanvasEdge {
  id: string;
  sourceId: string;
  targetId: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  isFeedback?: boolean;
  label?: string;
  /** Optional field interception filter: when present & non-empty, listed segment IDs are BLOCKED from traversing this edge */
  blockedSegmentIds?: string[];
  /** Legacy allowlist filter kept for backwards compatibility with older saved projects */
  allowedSegmentIds?: string[];
  /** Optional manual draw.io-style waypoints / curve control points in world coordinates */
  controlPoints?: CanvasPoint[];
  /** Optional user-dragged perimeter anchor angle (radians from source node center) */
  sourceAnchorAngle?: number;
  /** Optional user-dragged perimeter anchor angle (radians from target node center) */
  targetAnchorAngle?: number;
  /** True when connecting abstract domains directly (top-down domain-to-domain or domain-to-node) */
  isAbstractDomainFlow?: boolean;
  /** Transient underlying edge IDs bundled into a collapsed proxy edge */
  collapsedSourceEdgeIds?: string[];
}

export interface CanvasGroup {
  id: string;
  title: string;
  nodeIds: string[];
  /** Optional parent domain ID for multi-level hierarchical nesting (大域套小域) */
  parentGroupId?: string | null;
  /** Persistent world anchor used when domain is empty or collapsed */
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  borderColor?: string;
  fillColor?: string;
  padding?: number;
  collapsed?: boolean;
}

export interface LifecycleStep {
  stepIndex: number;
  nodeId: string;
  nodeName: string;
  nodeRole: NodeRole;
  action: 'birth' | 'process' | 'terminate' | 'cycle_reentry';
  edgeId?: string;
  detail: string;
}

export interface LifecycleTrace {
  segmentId: string;
  segment: InfoSegment;
  steps: LifecycleStep[];
  visitedNodeIds: string[];
  traversedEdgeIds: string[];
  stepOrderByNodeId: Record<string, number>;
  edgeProjectionByEdgeId: Record<string, VisualEdgeProjection>;
  hasCycle: boolean;
  cycleTargets: string[];
  reachesSink: boolean;
}

export interface CompositeProvenanceTrace {
  computeNode: CanvasNode;
  sinkNode: CanvasNode;
  ownSegments: InfoSegment[];
  incomingSegments: InfoSegment[];
  totalLength: number;
  formula: string;
  visitedNodeIds: string[];
  traversedEdgeIds: string[];
  edgeColors: Record<string, string>;
  stepOrderByNodeId: Record<string, number>;
  hasCycle: boolean;
}

export interface NodeEvaluation {
  nodeId: string;
  ownSegments: InfoSegment[];
  incomingSegments: InfoSegment[];
  totalOutputLength: number;
  formula: string;
  isCycleParticipant: boolean;
}

export type DiagnosticSeverity = 'error' | 'warning';

export type DiagnosticFixKind =
  | 'convert_edge_to_feedback'
  | 'delete_edge'
  | 'clear_edge_filter'
  | 'relayout_hierarchical';

export interface GraphDiagnostic {
  id: string;
  severity: DiagnosticSeverity;
  code:
    | 'ERR_DUPLICATE_NODE_ID'
    | 'ERR_DUPLICATE_SEGMENT_ID'
    | 'ERR_DUPLICATE_GROUP_ID'
    | 'ERR_DANGLING_SEGMENT_ORIGIN'
    | 'ERR_INVALID_SEGMENT_LENGTH'
    | 'ERR_FORWARD_CYCLE'
    | 'ERR_SINK_EMITS_FORWARD'
    | 'ERR_SINK_OWNS_SEGMENT'
    | 'ERR_SOURCE_RECEIVES_FORWARD'
    | 'ERR_DANGLING_EDGE'
    | 'ERR_COLOR_COLLISION'
    | 'ERR_FILTER_DEAD_REF'
    | 'ERR_FILTER_EMPTY_PAYLOAD'
    | 'ERR_GROUP_CYCLE'
    | 'ERR_DOMAIN_EDGE_CYCLE'
    | 'WARN_GROUP_SIBLING_OVERLAP'
    | 'WARN_GROUP_FOREIGN_INTRUSION'
    | 'WARN_FILTER_BLOCKS_ALL'
    | 'WARN_UNCONSUMED_SEGMENT'
    | 'WARN_EMPTY_SOURCE'
    | 'WARN_EMPTY_SINK'
    | 'WARN_DUPLICATE_EDGE'
    | 'WARN_ORPHAN_NODE'
    | 'WARN_DEAD_END_NODE'
    | 'WARN_FEEDBACK_CYCLE'
    | 'WARN_ABSTRACT_DOMAIN_UNREFINED';
  title: string;
  detail: string;
  nodeIds: string[];
  edgeIds: string[];
  segmentIds: string[];
  groupIds?: string[];
  fixAction?: {
    label: string;
    kind: DiagnosticFixKind;
    edgeId?: string;
  };
}

export interface InvariantCheck {
  id: string;
  title: string;
  leanTheorem: string;
  passed: boolean;
  detail: string;
}

export interface VerificationReport {
  allPassed: boolean;
  nodeCount: number;
  edgeCount: number;
  segmentCount: number;
  detectedCycles: string[][];
  checks: InvariantCheck[];
  diagnostics: GraphDiagnostic[];
  nodeEvaluations: Record<string, NodeEvaluation>;
  computeMs?: number;
}

export type BuiltInTemplateId =
  | 'c4-enterprise-clean'
  | 'c4-ecommerce-faulty'
  | 'rust-ownership-memory'
  | 'base'
  | 'multi-cycle'
  | 'industrial-10k'
  | 'custom';

export interface StoryStep {
  id: string;
  title: string;
  narrative: string;
  focusNodeIds: string[];
  focusEdgeIds?: string[];
  highlightSegmentId?: string;
  accentColor?: string;
  cameraZoom?: number;
}

export interface ArchProjectDocument {
  schema?: 'archboard/v2';
  projectName: string;
  exportedAt?: string;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  segments: InfoSegment[];
  groups: CanvasGroup[];
  stories?: StoryStep[];
}



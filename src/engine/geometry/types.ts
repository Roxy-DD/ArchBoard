import type {
  CanvasEdge,
  CanvasPoint,
  EdgeRoutingMode,
  ExportPresentationMode,
  NodeEvaluation,
} from '../../types/canvas';
import type {FootprintComputeOptions, WorldRect} from '../visualFootprint';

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

export interface AutoSideSensingOptions {
  candidateNodeIds?: Set<string>;
  priorityEdgeIds?: Set<string>;
  backgroundWeight?: number;
  forceAutoRouting?: boolean;
  isFeedbackFn?: (edge: CanvasEdge) => boolean;
  footprintOptions?: FootprintComputeOptions;
  flipMarginThreshold?: number;
}

export interface ExportEdgeClearanceOptions {
  displayMode: ExportPresentationMode;
  routingMode: EdgeRoutingMode;
  evaluations: Record<string, NodeEvaluation>;
  unclipped?: boolean;
  preserveUserRoutes?: boolean;
  isFeedbackFn?: (edge: CanvasEdge) => boolean;
}

export interface EdgeLabelCandidateInput {
  id: string;
  text: string;
  sampled: SampledEdgeGeometry;
  priority?: number;
  fontSize?: number;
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

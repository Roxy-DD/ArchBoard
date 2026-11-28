import {createContext, useContext} from 'react';
import type {
  CanvasNode,
  GraphDiagnostic,
  NodeLayoutOverride,
  VerificationReport,
} from '../../types/canvas';

export interface FlowRuntimeContextValue {
  report: VerificationReport;
  linkedComputeBySinkId: Record<string, CanvasNode | undefined>;
  highlightedNodeIds: Set<string>;
  highlightedEdgeIds: Set<string>;
  hasActiveHighlight: boolean;
  isFlowTracing: boolean;
  activeAccentColor: string;
  activeStepOrderMap?: Record<string, number>;
  compositeSegmentIds: Set<string>;
  edgeColorOverrides?: Record<string, string>;
  errorNodeIds: Set<string>;
  warningNodeIds: Set<string>;
  errorEdgeIds: Set<string>;
  warningEdgeIds: Set<string>;
  errorGroupIds: Set<string>;
  warningGroupIds: Set<string>;
  diagnosticsByNodeId: Record<string, GraphDiagnostic[]>;
  diagnosticsByEdgeId: Record<string, GraphDiagnostic[]>;
  diagnosticsByGroupId: Record<string, GraphDiagnostic[]>;
  tracePositionOverrides: Record<string, NodeLayoutOverride> | null;
}

const FlowRuntimeContext = createContext<FlowRuntimeContextValue | null>(null);

export const FlowRuntimeProvider = FlowRuntimeContext.Provider;

export function useFlowRuntime(): FlowRuntimeContextValue {
  const ctx = useContext(FlowRuntimeContext);
  if (!ctx) {
    throw new Error('useFlowRuntime must be used inside FlowRuntimeProvider');
  }
  return ctx;
}

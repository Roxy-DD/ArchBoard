/// <reference lib="webworker" />
import {
  computeElkLayout,
  computeOrderPreservingExportLayout,
} from '../engine/elkLayout';
import {verifyFrameworkInvariants} from '../engine/infoFlowAlgebra';
import type {
  CanvasEdge,
  CanvasGroup,
  CanvasNode,
  DisplayMode,
  ExportPresentationMode,
  InfoSegment,
  NodeLayoutOverride,
  VerificationReport,
} from '../types/canvas';

export type WorkerRequest =
  | {
      id: number;
      type: 'verify';
      nodes: CanvasNode[];
      edges: CanvasEdge[];
      segments: InfoSegment[];
      groups?: CanvasGroup[];
      displayMode?: DisplayMode;
    }
  | {
      id: number;
      type: 'layout';
      nodes: CanvasNode[];
      edges: CanvasEdge[];
      groups?: CanvasGroup[];
      segments?: InfoSegment[];
      displayMode?: ExportPresentationMode;
      unclipped?: boolean;
      preserveOrder?: boolean;
    };

export type WorkerResponse =
  | {
      id: number;
      type: 'verify_result';
      report: VerificationReport;
    }
  | {
      id: number;
      type: 'layout_result';
      positions: Record<string, NodeLayoutOverride>;
    }
  | {
      id: number;
      type: 'error';
      message: string;
    };

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === 'verify') {
      const report = verifyFrameworkInvariants(
        msg.nodes,
        msg.edges,
        msg.segments,
        msg.groups ?? [],
        msg.displayMode ?? 'bars'
      );
      const response: WorkerResponse = {id: msg.id, type: 'verify_result', report};
      self.postMessage(response);
      return;
    }

    if (msg.type === 'layout') {
      const layoutFn = msg.preserveOrder
        ? computeOrderPreservingExportLayout
        : computeElkLayout;
      const positions = await layoutFn(
        msg.nodes,
        msg.edges,
        msg.groups ?? [],
        msg.segments ?? [],
        msg.displayMode ?? 'bars',
        msg.unclipped ? {unclipped: true} : undefined
      );
      const response: WorkerResponse = {id: msg.id, type: 'layout_result', positions};
      self.postMessage(response);
    }
  } catch (err) {
    const response: WorkerResponse = {
      id: msg.id,
      type: 'error',
      message: err instanceof Error ? err.message : 'Worker execution failed',
    };
    self.postMessage(response);
  }
};

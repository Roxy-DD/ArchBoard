import {verifyFrameworkInvariants} from './infoFlowAlgebra';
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
import type {FootprintComputeOptions} from './visualFootprint';
import type {WorkerRequest, WorkerResponse} from '../workers/graphCompute.worker';

let workerInstance: Worker | null = null;
let workerDisabled = false;
let requestSeq = 1;
const pending = new Map<
  number,
  {resolve: (val: unknown) => void; reject: (err: Error) => void}
>();

function getWorker(): Worker | null {
  if (workerDisabled || typeof window === 'undefined' || typeof Worker === 'undefined') {
    return null;
  }
  if (!workerInstance) {
    try {
      workerInstance = new Worker(
        new URL('../workers/graphCompute.worker.ts', import.meta.url),
        {type: 'module'}
      );
      workerInstance.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const data = event.data;
        const entry = pending.get(data.id);
        if (!entry) return;
        pending.delete(data.id);
        if (data.type === 'error') {
          entry.reject(new Error(data.message));
        } else if (data.type === 'verify_result') {
          entry.resolve(data.report);
        } else if (data.type === 'layout_result') {
          entry.resolve(data.positions);
        }
      };
      workerInstance.onerror = (err) => {
        for (const [, entry] of pending) {
          entry.reject(new Error(err.message || 'Worker error'));
        }
        pending.clear();
        workerInstance = null;
      };
    } catch {
      // CSP / sandboxed iframe blocked module Worker; transparently fall back to pure TS
      workerDisabled = true;
      workerInstance = null;
      return null;
    }
  }
  return workerInstance;
}

export async function verifyInvariantsAsync(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  segments: InfoSegment[],
  groups: CanvasGroup[] = [],
  displayMode: DisplayMode = 'bars'
): Promise<VerificationReport> {
  const worker = getWorker();
  if (!worker) {
    return verifyFrameworkInvariants(nodes, edges, segments, groups, displayMode);
  }
  const id = requestSeq++;
  try {
    return await new Promise<VerificationReport>((resolve, reject) => {
      pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      const req: WorkerRequest = {id, type: 'verify', nodes, edges, segments, groups, displayMode};
      worker.postMessage(req);
    });
  } catch {
    pending.delete(id);
    return verifyFrameworkInvariants(nodes, edges, segments, groups, displayMode);
  }
}

export interface LayoutComputeOptions extends FootprintComputeOptions {
  preserveOrder?: boolean;
}

async function runLayoutOnMainThread(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  groups: CanvasGroup[],
  segments: InfoSegment[],
  displayMode: ExportPresentationMode,
  options?: LayoutComputeOptions
): Promise<Record<string, NodeLayoutOverride>> {
  const mod = await import('./elkLayout');
  if (options?.preserveOrder) {
    return mod.computeOrderPreservingExportLayout(
      nodes,
      edges,
      groups,
      segments,
      displayMode,
      options
    );
  }
  return mod.computeElkLayout(nodes, edges, groups, segments, displayMode, options);
}

export async function computeLayoutAsync(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  groups: CanvasGroup[] = [],
  segments: InfoSegment[] = [],
  displayMode: ExportPresentationMode = 'bars',
  options?: LayoutComputeOptions
): Promise<Record<string, NodeLayoutOverride>> {
  const worker = getWorker();
  if (!worker) {
    return runLayoutOnMainThread(nodes, edges, groups, segments, displayMode, options);
  }
  const id = requestSeq++;
  try {
    return await new Promise<Record<string, NodeLayoutOverride>>((resolve, reject) => {
      pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      const req: WorkerRequest = {
        id,
        type: 'layout',
        nodes,
        edges,
        groups,
        segments,
        displayMode,
        unclipped: Boolean(options?.unclipped),
        preserveOrder: Boolean(options?.preserveOrder),
      };
      worker.postMessage(req);
    });
  } catch {
    pending.delete(id);
    return runLayoutOnMainThread(nodes, edges, groups, segments, displayMode, options);
  }
}

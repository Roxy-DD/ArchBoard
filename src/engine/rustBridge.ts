import type {
  CanvasEdge,
  CanvasGroup,
  CanvasNode,
  DisplayMode,
  InfoSegment,
  VerificationReport,
} from '../types/canvas';
import {verifyFrameworkInvariants} from './infoFlowAlgebra';

export type ComputeBackendKind = 'typescript' | 'rust-wasm';

export interface ArchWasmExports {
  verify_invariants_json: (inputJson: string) => string;
  count_edge_crossings_json?: (segmentsJson: string) => number;
}

let activeBackend: ComputeBackendKind = 'typescript';
let loadedWasmModule: ArchWasmExports | null = null;

/**
 * Registers an initialized `arch-wasm` wasm-bindgen module so hot verification
 * and geometry predicates can seamlessly run on the Rust/WASM backend.
 */
export function registerRustWasmBackend(mod: ArchWasmExports | null): void {
  loadedWasmModule = mod;
  activeBackend = mod ? 'rust-wasm' : 'typescript';
}

export function getActiveComputeBackend(): ComputeBackendKind {
  return activeBackend;
}

/**
 * Unified backend dispatch for formal invariant verification.
 * Uses the compiled Rust WASM core when registered, falling back deterministically
 * to the pure-TypeScript engine (`verifyFrameworkInvariants`) otherwise.
 */
export function verifyWithComputeBackend(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  segments: InfoSegment[],
  groups: CanvasGroup[] = [],
  displayMode: DisplayMode = 'bars'
): VerificationReport {
  if (loadedWasmModule) {
    try {
      const payload = JSON.stringify({nodes, edges, segments, groups, displayMode});
      const outJson = loadedWasmModule.verify_invariants_json(payload);
      return JSON.parse(outJson) as VerificationReport;
    } catch {
      // Fallback cleanly to canonical TS engine if WASM serialization fails
    }
  }
  return verifyFrameworkInvariants(nodes, edges, segments, groups, displayMode);
}

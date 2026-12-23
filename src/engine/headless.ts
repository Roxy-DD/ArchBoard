/**
 * ArchBoard Headless Engine Barrel & Stateless Pipeline
 *
 * Strictly pure TypeScript / Node-safe surface with ZERO browser DOM, Canvas2D,
 * PixiJS, React, Zustand, IndexedDB, or WebWorker dependencies.
 * Designed as the canonical entry point for:
 *   - MCP (Model Context Protocol) tool & resource servers
 *   - REST / RPC backend workers
 *   - Turborepo shared core package extraction
 *   - Rust parity test fixture generation
 */

export * from '../types/canvas';
export * from './infoFlowAlgebra';
export * from './visualFootprint';
export * from './edgeGeometry';
export * from './elkLayout';
export * from './traceLayout';
export * from './sceneIr';
export * from './codeExport';
export * from '../formal/leanTheoremRefs';
export {LEAN4_FORMAL_SPEC} from '../formal/lean4Spec';
export {
  createBlankProject,
  createC4EcommerceFaultyProject,
  createC4EnterpriseCleanProject,
  type ProjectTemplate,
} from '../data/c4SampleProject';
export {createRustOwnershipProject} from '../data/rustOwnershipProject';
export {
  GRAPH_PRESETS,
  generateIndustrial10kPreset,
  type GraphPreset,
} from '../data/presets';

import type {
  ArchProjectDocument,
  BackgroundMode,
  CanvasEdge,
  CanvasGroup,
  CanvasNode,
  EdgeRoutingMode,
  ExportPresentationMode,
  InfoSegment,
  NodeLayoutOverride,
  ThemeMode,
  VerificationReport,
} from '../types/canvas';
import {LEAN4_FORMAL_SPEC} from '../formal/lean4Spec';
import {
  generateAuditMarkdown,
  generateBlueprintSvg,
  generateMermaidC4Code,
  generateTypeScriptArchitectureCode,
  measureBlueprintExportSize,
} from './codeExport';
import {prepareExportEdgesWithMinimalClearance} from './edgeGeometry';
import {computeElkLayout, computeOrderPreservingExportLayout} from './elkLayout';
import {isEdgeFeedback, verifyFrameworkInvariants} from './infoFlowAlgebra';

export type ParseArchProjectResult =
  | {ok: true; doc: ArchProjectDocument}
  | {ok: false; error: string};

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

/**
 * Parses and structurally validates a raw `archboard/v2` (or legacy v1) JSON payload.
 */
export function parseArchProjectJson(raw: string): ParseArchProjectResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      ok: false,
      error: `JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!isRecord(parsed)) {
    return {ok: false, error: '项目 JSON 根节点必须为对象'};
  }

  if (!Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges) || !Array.isArray(parsed.segments)) {
    return {
      ok: false,
      error: '项目 JSON 缺少必需数组字段 (nodes, edges, segments)',
    };
  }

  const validRoles = new Set(['source', 'compute', 'sink']);
  const validShapes = new Set(['circle', 'diamond', 'square']);

  for (let i = 0; i < parsed.nodes.length; i++) {
    const n = parsed.nodes[i];
    if (!isRecord(n) || typeof n.id !== 'string' || n.id.length === 0) {
      return {ok: false, error: `nodes[${i}] 缺少有效字符串 id`};
    }
    if (typeof n.role !== 'string' || !validRoles.has(n.role)) {
      return {ok: false, error: `nodes[${i}] (${n.id}) 的 role 无效`};
    }
    if (typeof n.shape !== 'string' || !validShapes.has(n.shape)) {
      return {ok: false, error: `nodes[${i}] (${n.id}) 的 shape 无效`};
    }
    if (typeof n.x !== 'number' || !Number.isFinite(n.x) || typeof n.y !== 'number' || !Number.isFinite(n.y)) {
      return {ok: false, error: `nodes[${i}] (${n.id}) 坐标 (x, y) 必须为有限数字`};
    }
  }

  for (let i = 0; i < parsed.edges.length; i++) {
    const e = parsed.edges[i];
    if (
      !isRecord(e) ||
      typeof e.id !== 'string' ||
      typeof e.sourceId !== 'string' ||
      typeof e.targetId !== 'string'
    ) {
      return {ok: false, error: `edges[${i}] 缺少有效 id / sourceId / targetId`};
    }
  }

  for (let i = 0; i < parsed.segments.length; i++) {
    const s = parsed.segments[i];
    if (
      !isRecord(s) ||
      typeof s.id !== 'string' ||
      typeof s.originNodeId !== 'string' ||
      typeof s.length !== 'number' ||
      !Number.isFinite(s.length)
    ) {
      return {ok: false, error: `segments[${i}] 缺少有效 id / originNodeId / length`};
    }
  }

  const groups = Array.isArray(parsed.groups) ? (parsed.groups as CanvasGroup[]) : [];
  const stories = Array.isArray(parsed.stories)
    ? parsed.stories.filter(
        (st): st is NonNullable<ArchProjectDocument['stories']>[number] =>
          isRecord(st) &&
          typeof st.id === 'string' &&
          typeof st.title === 'string' &&
          typeof st.narrative === 'string' &&
          Array.isArray(st.focusNodeIds)
      )
    : undefined;
  const projectName =
    typeof parsed.projectName === 'string' && parsed.projectName.trim().length > 0
      ? parsed.projectName.trim()
      : 'untitled.arch.json';

  return {
    ok: true,
    doc: {
      schema: 'archboard/v2',
      projectName,
      exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : undefined,
      nodes: parsed.nodes as CanvasNode[],
      edges: parsed.edges as CanvasEdge[],
      segments: parsed.segments as InfoSegment[],
      groups,
      ...(stories && stories.length > 0 ? {stories} : {}),
    },
  };
}

/**
 * Serializes an `ArchProjectDocument` into canonical `archboard/v2` JSON.
 */
export function serializeArchProjectJson(doc: ArchProjectDocument, pretty = true): string {
  const canonical: ArchProjectDocument = {
    schema: 'archboard/v2',
    projectName: doc.projectName,
    exportedAt: doc.exportedAt ?? new Date().toISOString(),
    nodes: doc.nodes,
    edges: doc.edges,
    segments: doc.segments,
    groups: doc.groups,
    ...(doc.stories && doc.stories.length > 0 ? {stories: doc.stories} : {}),
  };
  return JSON.stringify(canonical, null, pretty ? 2 : 0);
}

/**
 * Applies computed layout coordinates and bar/label attachment sides immutably.
 */
export function applyLayoutOverridesToNodes(
  nodes: CanvasNode[],
  overrides: Record<string, NodeLayoutOverride>
): CanvasNode[] {
  return nodes.map((node) => {
    const ov = overrides[node.id];
    if (!ov) return node;
    return {
      ...node,
      x: ov.x,
      y: ov.y,
      barSide: ov.barSide ?? node.barSide,
      labelSide: ov.labelSide ?? node.labelSide,
    };
  });
}

export interface HeadlessExportOptions {
  layoutStrategy?: 'none' | 'preserve-order' | 'elk';
  displayMode?: ExportPresentationMode;
  edgeRoutingMode?: EdgeRoutingMode;
  themeMode?: ThemeMode;
  backgroundMode?: BackgroundMode;
  unclipped?: boolean;
  preserveUserRoutes?: boolean;
  applyEdgeClearance?: boolean;
  showGroups?: boolean;
  animated?: boolean;
  includeLeanSpecInAudit?: boolean;
}

export interface HeadlessExportResult {
  report: VerificationReport;
  laidOutNodes: CanvasNode[];
  clearedEdges: CanvasEdge[];
  svg: string;
  typescript: string;
  mermaid: string;
  auditMarkdown: string;
  size: {width: number; height: number};
}

/**
 * Runs the complete stateless verification -> layout -> edge clearance -> SVG/TS/Mermaid/Audit
 * pipeline in pure TypeScript without any browser DOM dependencies.
 */
export async function runHeadlessExportPipeline(
  doc: ArchProjectDocument,
  options: HeadlessExportOptions = {}
): Promise<HeadlessExportResult> {
  const layoutStrategy = options.layoutStrategy ?? 'preserve-order';
  const displayMode: ExportPresentationMode = options.displayMode ?? 'bars';
  const edgeRoutingMode: EdgeRoutingMode = options.edgeRoutingMode ?? 'bezier';
  const themeMode: ThemeMode = options.themeMode ?? 'light';
  const backgroundMode: BackgroundMode = options.backgroundMode ?? 'grid';
  const unclipped = options.unclipped ?? true;
  const preserveUserRoutes = options.preserveUserRoutes ?? true;
  const showGroups = options.showGroups ?? true;
  const animated = options.animated ?? false;

  let laidOutNodes = doc.nodes;
  if (layoutStrategy === 'elk') {
    const overrides = await computeElkLayout(
      doc.nodes,
      doc.edges,
      doc.groups,
      doc.segments,
      displayMode,
      {unclipped}
    );
    laidOutNodes = applyLayoutOverridesToNodes(doc.nodes, overrides);
  } else if (layoutStrategy === 'preserve-order') {
    const overrides = await computeOrderPreservingExportLayout(
      doc.nodes,
      doc.edges,
      doc.groups,
      doc.segments,
      displayMode,
      {unclipped}
    );
    laidOutNodes = applyLayoutOverridesToNodes(doc.nodes, overrides);
  }

  const report = verifyFrameworkInvariants(
    laidOutNodes,
    doc.edges,
    doc.segments,
    doc.groups,
    displayMode === 'table' ? 'table' : 'bars'
  );

  const laidOutNodeMap = new Map(laidOutNodes.map((n) => [n.id, n]));
  const shouldClearEdges = options.applyEdgeClearance !== false;
  const clearedEdges = shouldClearEdges
    ? prepareExportEdgesWithMinimalClearance(
        doc.nodes,
        laidOutNodes,
        doc.edges,
        {
          displayMode,
          routingMode: edgeRoutingMode,
          evaluations: report.nodeEvaluations,
          unclipped,
          preserveUserRoutes,
          isFeedbackFn: (e) => isEdgeFeedback(e, laidOutNodeMap),
        }
      )
    : doc.edges;

  const visualOpts = {
    projectName: doc.projectName,
    nodes: laidOutNodes,
    edges: clearedEdges,
    segments: doc.segments,
    groups: doc.groups,
    report,
    themeMode,
    backgroundMode,
    edgeRoutingMode,
    displayMode,
    unclipped,
    preserveUserRoutes,
    showGroups,
    animated,
  };

  const size = measureBlueprintExportSize(visualOpts);
  const svg = generateBlueprintSvg(visualOpts);
  const typescript = generateTypeScriptArchitectureCode(
    doc.projectName,
    laidOutNodes,
    clearedEdges,
    doc.segments,
    doc.groups,
    report
  );
  const mermaid = generateMermaidC4Code(
    doc.projectName,
    laidOutNodes,
    clearedEdges,
    doc.groups
  );
  const auditMarkdown = generateAuditMarkdown(
    doc.projectName,
    report,
    options.includeLeanSpecInAudit ? LEAN4_FORMAL_SPEC : undefined
  );

  return {
    report,
    laidOutNodes,
    clearedEdges,
    svg,
    typescript,
    mermaid,
    auditMarkdown,
    size,
  };
}

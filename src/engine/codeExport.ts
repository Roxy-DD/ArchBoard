import type {
  CanvasEdge,
  CanvasGroup,
  CanvasNode,
  InfoSegment,
  VerificationReport,
} from '../types/canvas';
import {
  buildSceneRenderIR,
  type BlueprintVisualExportOptions,
} from './sceneIr';
export {
  buildExportScene,
  buildSceneRenderIR,
  computeArrowheadGeometry,
  formatExportEdgeLabel,
  getExportModeSummaryText,
  measureBlueprintExportSize,
  prepareSceneSampledEdges,
  resolveNodeLabelAndStackCoords,
  resolveSceneEdgeLabels,
  type AttachmentAnchorCoords,
  type BlueprintVisualExportOptions,
  type ExportScene,
  type ResolvedNodeLabelCoords,
  type SceneIrArrowhead,
  type SceneIrCollapsedCapsule,
  type SceneIrEdge,
  type SceneIrGroup,
  type SceneIrNode,
  type SceneRenderIR,
  type SceneSampledEdge,
} from './sceneIr';
import {
  C_FRAME_COLOR,
  C_FRAME_THICKNESS,
  C_INNER_BORDER,
  C_INNER_GAP,
  C_PADDING_Y,
  D_FRAME_COLOR,
  D_FRAME_GAP,
  D_FRAME_THICKNESS,
  EXPORT_BOTH_STACK_GAP,
  EXPORT_TABLE_FOOTER_H,
  EXPORT_TABLE_HEADER_H,
  EXPORT_TABLE_ROW_H,
} from './visualFootprint';

function safeIdent(raw: string, fallback = 'item'): string {
  const cleaned = raw
    .replace(/[^a-zA-Z0-9_]/g, '_')
    .replace(/^[0-9]+/, (m) => `_${m}`)
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
  return cleaned || fallback;
}

function escapeXml(raw: string | undefined | null): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function truncateText(raw: string, maxChars: number): string {
  if (raw.length <= maxChars) return raw;
  return `${raw.slice(0, Math.max(1, maxChars - 1))}…`;
}

export function generateTypeScriptArchitectureCode(
  projectName: string,
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  segments: InfoSegment[],
  groups: CanvasGroup[],
  report: VerificationReport
): string {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const groupMap = new Map(groups.map((g) => [g.id, g]));
  const errorCount = report.diagnostics.filter((d) => d.severity === 'error').length;
  const warningCount = report.diagnostics.filter((d) => d.severity === 'warning').length;

  const lines: string[] = [
    '/**',
    ` * ArchBoard Structured Architecture Specification`,
    ` * Project: ${projectName}`,
    ` * GeneratedAt: ${new Date().toISOString()}`,
    ` * Scale: ${nodes.length} nodes | ${edges.length} edges | ${segments.length} segments | ${groups.length} domains`,
    ` * Verification: ${report.allPassed ? 'PASSED' : `FAILED (${errorCount} errors, ${warningCount} warnings)`}`,
    ' */',
    '',
    'export type NodeRole = "source" | "compute" | "sink";',
    'export type EdgeKind = "forward_solid" | "feedback_dashed";',
    '',
    'export interface SegmentSpec {',
    '  readonly id: string;',
    '  readonly fieldKey: string;',
    '  readonly fieldType: string;',
    '  readonly originNodeId: string;',
    '  readonly volume: number;',
    '  readonly colorHex: string;',
    '}',
    '',
    'export interface NodeSpec {',
    '  readonly id: string;',
    '  readonly name: string;',
    '  readonly role: NodeRole;',
    '  readonly subtitle?: string;',
    '  readonly formula: string;',
    '  readonly totalOutputVolume: number;',
    '}',
    '',
    'export interface EdgeSpec {',
    '  readonly id: string;',
    '  readonly sourceId: string;',
    '  readonly targetId: string;',
    '  readonly kind: EdgeKind;',
    '  readonly isAbstractDomainFlow?: boolean;',
    '  readonly label?: string;',
    '  readonly blockedSegmentIds?: readonly string[];',
    '  readonly allowedSegmentIds?: readonly string[];',
    '}',
    '',
    'export interface SubsystemDomain {',
    '  readonly id: string;',
    '  readonly title: string;',
    '  readonly parentGroupId?: string | null;',
    '  readonly nodeIds: readonly string[];',
    '}',
    '',
    '// 1. Information Segments (Injective Color Registry)',
    'export const INFO_SEGMENTS = {',
  ];

  const previewCap = 400;
  for (const seg of segments.slice(0, previewCap)) {
    const key = safeIdent(seg.fieldKey || seg.id, 'seg');
    lines.push(
      `  ${key}: { id: ${JSON.stringify(seg.id)}, fieldKey: ${JSON.stringify(seg.fieldKey)}, fieldType: ${JSON.stringify(seg.fieldType)}, originNodeId: ${JSON.stringify(seg.originNodeId)}, volume: ${seg.length}, colorHex: ${JSON.stringify(seg.fillColor)} },`
    );
  }
  if (segments.length > previewCap) {
    lines.push(`  // ... ${segments.length - previewCap} additional segments omitted in preview; full graph in JSON export`);
  }
  lines.push('} as const satisfies Record<string, SegmentSpec>;', '');

  lines.push('// 2. Hierarchical Subsystem Domains (C4 Nested Boundaries)');
  lines.push('export const SUBSYSTEM_DOMAINS: readonly SubsystemDomain[] = [');
  for (const grp of groups.slice(0, previewCap)) {
    lines.push(
      `  { id: ${JSON.stringify(grp.id)}, title: ${JSON.stringify(grp.title)}, parentGroupId: ${JSON.stringify(grp.parentGroupId ?? null)}, nodeIds: ${JSON.stringify(grp.nodeIds)} },`
    );
  }
  lines.push('];', '');

  lines.push('// 3. Node Algebraic Topology');
  lines.push('export const ARCH_NODES: readonly NodeSpec[] = [');
  for (const n of nodes.slice(0, previewCap)) {
    const ev = report.nodeEvaluations[n.id];
    lines.push(
      `  { id: ${JSON.stringify(n.id)}, name: ${JSON.stringify(n.name)}, role: ${JSON.stringify(n.role)}, subtitle: ${JSON.stringify(n.subtitle ?? '')}, formula: ${JSON.stringify(ev?.formula ?? '∅')}, totalOutputVolume: ${ev?.totalOutputLength ?? 0} },`
    );
  }
  if (nodes.length > previewCap) {
    lines.push(`  // ... ${nodes.length - previewCap} additional nodes omitted`);
  }
  lines.push('];', '');

  lines.push('// 4. Directed Dataflow & Feedback Pipelines');
  lines.push('export const ARCH_EDGES: readonly EdgeSpec[] = [');
  for (const e of edges.slice(0, previewCap)) {
    const kind = e.isFeedback || e.sourceId === e.targetId ? 'feedback_dashed' : 'forward_solid';
    const srcName = nodeMap.get(e.sourceId)?.name ?? groupMap.get(e.sourceId)?.title ?? e.sourceId;
    const dstName = nodeMap.get(e.targetId)?.name ?? groupMap.get(e.targetId)?.title ?? e.targetId;
    lines.push(
      `  // ${srcName} ${kind === 'feedback_dashed' ? '-.->' : '-->'} ${dstName}`
    );
    lines.push(
      `  { id: ${JSON.stringify(e.id)}, sourceId: ${JSON.stringify(e.sourceId)}, targetId: ${JSON.stringify(e.targetId)}, kind: ${JSON.stringify(kind)}${e.isAbstractDomainFlow ? ', isAbstractDomainFlow: true' : ''}${e.label ? `, label: ${JSON.stringify(e.label)}` : ''}${e.blockedSegmentIds?.length ? `, blockedSegmentIds: ${JSON.stringify(e.blockedSegmentIds)}` : ''}${e.allowedSegmentIds?.length ? `, allowedSegmentIds: ${JSON.stringify(e.allowedSegmentIds)}` : ''} },`
    );
  }
  if (edges.length > previewCap) {
    lines.push(`  // ... ${edges.length - previewCap} additional edges omitted`);
  }
  lines.push('];', '');

  if (report.diagnostics.length > 0) {
    lines.push('// 5. Static Analysis Diagnostics Snapshot');
    lines.push('export const ARCH_DIAGNOSTICS = [');
    for (const d of report.diagnostics) {
      lines.push(
        `  { severity: ${JSON.stringify(d.severity)}, code: ${JSON.stringify(d.code)}, title: ${JSON.stringify(d.title)}, detail: ${JSON.stringify(d.detail)} },`
      );
    }
    lines.push('] as const;');
  }

  return lines.join('\n');
}

export function generateMermaidC4Code(
  projectName: string,
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  groups: CanvasGroup[]
): string {
  const lines: string[] = [
    `%% ArchBoard C4 / Flow Topology Export: ${projectName}`,
    'flowchart TD',
  ];

  const groupedSet = new Set<string>();
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const childrenByParent = new Map<string, CanvasGroup[]>();
  const topGroups: CanvasGroup[] = [];
  const groupIds = new Set(groups.map((g) => g.id));

  for (const g of groups) {
    if (g.parentGroupId && groupIds.has(g.parentGroupId) && g.parentGroupId !== g.id) {
      const arr = childrenByParent.get(g.parentGroupId) ?? [];
      arr.push(g);
      childrenByParent.set(g.parentGroupId, arr);
    } else {
      topGroups.push(g);
    }
  }

  const renderNodeDecl = (n: CanvasNode, indent = '  ') => {
    const mid = safeIdent(n.id, 'node');
    const lbl = n.subtitle ? `${n.name}<br/>${n.subtitle}` : n.name;
    if (n.shape === 'circle') return `${indent}${mid}(("${lbl}"))`;
    if (n.shape === 'diamond') return `${indent}${mid}{"${lbl}"}`;
    return `${indent}${mid}["${lbl}"]`;
  };

  const visitedGrp = new Set<string>();
  const emitGroup = (grp: CanvasGroup, indent: string) => {
    if (visitedGrp.has(grp.id)) return;
    visitedGrp.add(grp.id);
    const gid = safeIdent(grp.id, 'grp');
    lines.push(`${indent}subgraph ${gid}["${grp.title.replace(/"/g, "'")}"]`);
    for (const child of childrenByParent.get(grp.id) ?? []) {
      emitGroup(child, `${indent}  `);
    }
    for (const nid of grp.nodeIds.slice(0, 120)) {
      const n = nodeMap.get(nid);
      if (!n) continue;
      groupedSet.add(nid);
      lines.push(renderNodeDecl(n, `${indent}  `));
    }
    lines.push(`${indent}end`);
  };

  for (const tg of topGroups.slice(0, 60)) {
    emitGroup(tg, '  ');
  }

  for (const n of nodes.slice(0, 300)) {
    if (!groupedSet.has(n.id)) {
      lines.push(renderNodeDecl(n, '  '));
    }
  }

  for (const e of edges.slice(0, 500)) {
    const s = safeIdent(e.sourceId, 's');
    const t = safeIdent(e.targetId, 't');
    const arrow = e.isFeedback || e.sourceId === e.targetId ? '-.->' : '-->';
    const lbl = e.label ? `|"${e.label.replace(/"/g, "'")}"|` : '';
    lines.push(`  ${s} ${arrow}${lbl} ${t}`);
  }

  return lines.join('\n');
}

export function generateAuditMarkdown(
  projectName: string,
  report: VerificationReport,
  leanSpecSource?: string
): string {
  const errors = report.diagnostics.filter((d) => d.severity === 'error');
  const warnings = report.diagnostics.filter((d) => d.severity === 'warning');

  const lines: string[] = [
    `# ArchBoard 形式化验证与拓扑审计报告`,
    ``,
    `- **工程文件**: \`${projectName}\``,
    `- **图规模**: ${report.nodeCount} 节点 · ${report.edgeCount} 有向边 · ${report.segmentCount} 信息段`,
    `- **Worker 演算耗时**: ${report.computeMs ?? 0} ms`,
    `- **整体验证结论**: ${report.allPassed ? '✅ 全部形式化公理通过' : `❌ 未通过（${errors.length} 错误 · ${warnings.length} 警告）`}`,
    ``,
    `## 1. 形式化不变式检验 (${report.checks.filter((c) => c.passed).length}/${report.checks.length})`,
    ``,
    ...report.checks.map(
      (c) =>
        `- **${c.passed ? '[PASS]' : '[FAIL]'} ${c.title}** (\`${c.leanTheorem}\`)\n  - ${c.detail}`
    ),
    ``,
    `## 2. 诊断明细 (${errors.length} 错误 / ${warnings.length} 警告)`,
    ``,
    ...(report.diagnostics.length === 0
      ? ['- 无异常告警，当前拓扑符合有向无环前向流、层次域隔离与边界封装规范。']
      : report.diagnostics.map(
          (d) =>
            `- **${d.severity === 'error' ? '[ERROR]' : '[WARN]'} \`${d.code}\` · ${d.title}**\n  - ${d.detail}`
        )),
    ``,
    `## 3. Lean 4 形式化定理参考`,
    '',
    ...(leanSpecSource
      ? ['```lean', leanSpecSource, '```']
      : ['- 请附带导出的 `InfoFlowCompleteSpec.lean` 查看完整 Lean 4 证明源码。']),
  ];

  return lines.join('\n');
}

/**
 * Generates a crisp standalone SVG blueprint from the unified pure-data SceneRenderIR.
 */
export function generateBlueprintSvg(opts: BlueprintVisualExportOptions): string {
  const ir = buildSceneRenderIR(opts);
  const {
    bounds: scene,
    themeMode,
    backgroundMode,
    animated,
    hasActiveHighlight,
    activeAccentColor,
  } = ir;
  const isDark = themeMode === 'dark';
  const palette = isDark
    ? {
        bg: '#0b111a',
        gridMinor: '#131e2e',
        gridMajor: '#1d2e45',
        dotMinor: '#263850',
        dotMajor: '#385275',
        nodeFill: '#111a27',
        nodeStroke: '#cbd5e1',
        cardBg: '#111a27',
        tableBorder: '#334155',
        tableHeaderBg: '#162233',
        tableHeaderText: '#e2e8f0',
        tableRowDivider: '#1e293b',
        textPrimary: '#e2e8f0',
        textMuted: '#94a3b8',
        tickLine: '#64748b',
        groupFill: 'rgba(30,41,59,0.22)',
        groupStroke: '#475569',
        feedbackText: '#fbbf24',
      }
    : {
        bg: '#f7f8fa',
        gridMinor: '#e5e9f0',
        gridMajor: '#cbd5e1',
        dotMinor: '#cbd5e1',
        dotMajor: '#94a3b8',
        nodeFill: '#ffffff',
        nodeStroke: '#0f172a',
        cardBg: '#ffffff',
        tableBorder: '#cbd5e1',
        tableHeaderBg: '#f1f5f9',
        tableHeaderText: '#1e293b',
        tableRowDivider: '#e2e8f0',
        textPrimary: '#0f172a',
        textMuted: '#64748b',
        tickLine: '#94a3b8',
        groupFill: 'rgba(226,232,240,0.24)',
        groupStroke: '#94a3b8',
        feedbackText: '#b45309',
      };

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${scene.width}" height="${scene.height}" viewBox="${scene.minX} ${scene.minY} ${scene.width} ${scene.height}">`
  );
  parts.push(`<title>${escapeXml(ir.sheetHeader.title)} · ArchBoard Blueprint</title>`);

  // Blueprint background patterns (grid / dots / blank) & SMIL animation styles
  parts.push('<defs>');
  if (backgroundMode === 'grid') {
    parts.push(
      `<pattern id="bp-grid-minor" width="24" height="24" patternUnits="userSpaceOnUse"><path d="M 24 0 L 0 0 0 24" fill="none" stroke="${palette.gridMinor}" stroke-width="0.8"/></pattern>`
    );
    parts.push(
      `<pattern id="bp-grid-major" width="120" height="120" patternUnits="userSpaceOnUse"><rect width="120" height="120" fill="url(#bp-grid-minor)"/><path d="M 120 0 L 0 0 0 120" fill="none" stroke="${palette.gridMajor}" stroke-width="1.1"/></pattern>`
    );
  } else if (backgroundMode === 'dots') {
    parts.push(
      `<pattern id="bp-dot-minor" width="24" height="24" patternUnits="userSpaceOnUse"><circle cx="12" cy="12" r="1.15" fill="${palette.dotMinor}"/></pattern>`
    );
    parts.push(
      `<pattern id="bp-dot-major" width="120" height="120" patternUnits="userSpaceOnUse"><rect width="120" height="120" fill="url(#bp-dot-minor)"/><circle cx="12" cy="12" r="1.65" fill="${palette.dotMajor}"/></pattern>`
    );
  }
  if (animated) {
    parts.push(
      '<style>.edge-dash-anim{animation:bp-dash 1.8s linear infinite;}@keyframes bp-dash{to{stroke-dashoffset:-22;}}</style>'
    );
  }
  parts.push('</defs>');

  // Solid base + optional Grid or Dot Matrix pattern
  parts.push(
    `<rect x="${scene.minX}" y="${scene.minY}" width="${scene.width}" height="${scene.height}" fill="${palette.bg}"/>`
  );
  if (backgroundMode === 'grid') {
    parts.push(
      `<rect x="${scene.minX}" y="${scene.minY}" width="${scene.width}" height="${scene.height}" fill="url(#bp-grid-major)"/>`
    );
  } else if (backgroundMode === 'dots') {
    parts.push(
      `<rect x="${scene.minX}" y="${scene.minY}" width="${scene.width}" height="${scene.height}" fill="url(#bp-dot-major)"/>`
    );
  }

  // Title block stamp in top-left corner of physical sheet
  parts.push(
    `<g transform="translate(${scene.minX + 24}, ${scene.minY + 28})">` +
      `<text font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="14" font-weight="700" fill="${palette.textPrimary}">${escapeXml(ir.sheetHeader.title)}</text>` +
      `<text y="18" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="11" fill="${palette.textMuted}">${escapeXml(ir.sheetHeader.subtitle)}</text>` +
      `</g>`
  );

  // 1. Nested Hierarchical Domains (outer to inner by depth)
  for (const g of ir.groups) {
    const strokeDash = g.dashedPattern === 'major' ? '8 5' : '4 4';
    parts.push(
      `<g>` +
        `<rect x="${g.minX.toFixed(1)}" y="${g.minY.toFixed(1)}" width="${g.width.toFixed(1)}" height="${g.height.toFixed(1)}" rx="10" fill="${palette.groupFill}" stroke="${palette.groupStroke}" stroke-width="${g.strokeWidth}" stroke-dasharray="${strokeDash}"/>` +
        `<text x="${(g.minX + 12).toFixed(1)}" y="${(g.minY + 19).toFixed(1)}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="11.5" font-weight="600" fill="${palette.textMuted}">${escapeXml(g.title)}</text>` +
        `</g>`
    );
  }

  // 2. Edges & optional SMIL animations from IR
  for (const edgeIr of ir.edges) {
    const proj = edgeIr.projection;
    const pathId = `svg-edge-${safeIdent(edgeIr.id, 'e')}`;
    const dashAttr = proj.strokePattern === 'dashed' ? ' stroke-dasharray="7 5"' : '';
    const dashAnimCls =
      animated && proj.strokePattern === 'dashed' && !proj.isDimmed ? ' class="edge-dash-anim"' : '';

    parts.push(
      `<path d="${edgeIr.svgPathD}" fill="none" stroke="${palette.bg}" stroke-width="${(edgeIr.strokeWidth + 3.8).toFixed(1)}" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="${edgeIr.casingOpacity}"/>`
    );
    parts.push(
      `<path id="${pathId}" d="${edgeIr.svgPathD}" fill="none" stroke="${proj.strokeColor}" stroke-width="${edgeIr.strokeWidth}" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="${edgeIr.opacity}"${dashAttr}${dashAnimCls}/>`
    );

    if (edgeIr.arrowhead) {
      const {tip, leftWing, rightWing} = edgeIr.arrowhead;
      parts.push(
        `<polygon points="${tip.x.toFixed(1)},${tip.y.toFixed(1)} ${leftWing.x.toFixed(1)},${leftWing.y.toFixed(1)} ${rightWing.x.toFixed(1)},${rightWing.y.toFixed(1)}" fill="${proj.strokeColor}" fill-opacity="${edgeIr.opacity}"/>`
      );
    }

    if (edgeIr.label && !proj.isDimmed) {
      parts.push(
        `<text x="${edgeIr.label.x.toFixed(1)}" y="${(edgeIr.label.y + 3.5).toFixed(1)}" text-anchor="middle" font-family="ui-monospace, Menlo, monospace" font-size="10.5" fill="${proj.isFeedback ? palette.feedbackText : palette.textMuted}" stroke="${palette.bg}" stroke-width="3.6" stroke-linejoin="round" paint-order="stroke">${escapeXml(edgeIr.label.text)}</text>`
      );
    }

    if (animated && !proj.isDimmed && (!hasActiveHighlight || proj.isHighlighted)) {
      const particleColor = proj.isHighlighted ? activeAccentColor : proj.strokeColor;
      if (proj.strokePattern === 'solid') {
        const dur = proj.isHighlighted ? '1.3s' : '2.2s';
        for (const begin of ['0s', '-0.73s']) {
          parts.push(
            `<circle r="4.2" fill="${particleColor}" stroke="${palette.bg}" stroke-width="1.3"><animateMotion dur="${dur}" begin="${begin}" repeatCount="indefinite"><mpath href="#${pathId}"/></animateMotion></circle>`
          );
        }
      } else {
        const dur = proj.isHighlighted ? '1.9s' : '2.8s';
        parts.push(
          `<circle r="4.4" fill="${palette.bg}" stroke="${particleColor}" stroke-width="2.2"><animateMotion dur="${dur}" repeatCount="indefinite"><mpath href="#${pathId}"/></animateMotion></circle>`
        );
      }
    }
  }

  // 3. Collapsed Domain Capsules
  for (const cg of ir.collapsedCapsules) {
    const x = cg.x - cg.width / 2;
    const y = cg.y - cg.height / 2;
    parts.push(
      `<g>` +
        `<rect x="${x}" y="${y}" width="${cg.width}" height="${cg.height}" rx="8" fill="${palette.nodeFill}" stroke="#2563eb" stroke-width="2"/>` +
        `<text x="${cg.x}" y="${cg.y - 8}" text-anchor="middle" font-family="ui-sans-serif, system-ui, sans-serif" font-size="12" font-weight="600" fill="${palette.textPrimary}">⊞ ${escapeXml(cg.title)}</text>` +
        `<text x="${cg.x}" y="${cg.y + 14}" text-anchor="middle" font-family="ui-monospace, monospace" font-size="10" fill="${palette.textMuted}">${cg.memberCount} 节点 · ${cg.segmentCount} 字段</text>` +
        `</g>`
    );
  }

  // 4. Visible Nodes + Full Labels + Detailed Unclipped Bars & Full Unrolled Data Tables
  for (const dn of ir.nodes) {
    const isHi = dn.isHighlighted;
    const alpha = dn.isDimmed ? 0.2 : 1;
    const strokeCol = isHi ? activeAccentColor : palette.nodeStroke;
    const strokeW = isHi ? 2.4 : 1.75;

    parts.push(`<g opacity="${alpha}">`);
    if (dn.shape === 'circle') {
      const r = Math.min(dn.width, dn.height) / 2 - 2.5;
      parts.push(
        `<circle cx="${dn.x}" cy="${dn.y}" r="${r}" fill="${palette.nodeFill}" stroke="${strokeCol}" stroke-width="${strokeW}"/>`
      );
    } else if (dn.shape === 'diamond') {
      const hw = dn.width / 2 - 2.5;
      const hh = dn.height / 2 - 2.5;
      parts.push(
        `<polygon points="${dn.x},${dn.y - hh} ${dn.x + hw},${dn.y} ${dn.x},${dn.y + hh} ${dn.x - hw},${dn.y}" fill="${palette.nodeFill}" stroke="${strokeCol}" stroke-width="${strokeW}"/>`
      );
    } else {
      const hw = dn.width / 2 - 2.5;
      const hh = dn.height / 2 - 2.5;
      parts.push(
        `<rect x="${dn.x - hw}" y="${dn.y - hh}" width="${hw * 2}" height="${hh * 2}" rx="3" fill="${palette.nodeFill}" stroke="${strokeCol}" stroke-width="${strokeW}"/>`
      );
    }

    const att = dn.attachment;
    const evalNode = dn.evaluation;
    const upComp = dn.upstreamCompute;
    const upEval = dn.upstreamEvaluation;
    const coords = dn.labelCoords;

    if (att && coords) {
      if (!att.isVerticalLabel) {
        parts.push(
          `<line x1="${coords.tickX1.toFixed(1)}" y1="${dn.y}" x2="${coords.tickX2.toFixed(1)}" y2="${dn.y}" stroke="${palette.tickLine}" stroke-width="1.2"/>`
        );
      }
      parts.push(
        `<text x="${coords.labelX.toFixed(1)}" y="${coords.labelY.toFixed(1)}" text-anchor="${coords.labelAnchor}" font-family="ui-monospace, Menlo, monospace" font-size="13.5" font-weight="600" fill="${isHi ? activeAccentColor : palette.textPrimary}">${escapeXml(dn.name)}</text>`
      );

      // 4A. Detailed Unclipped Proportional Bars (always top in 'both' mode)
      if (att.barsMetrics && evalNode) {
        const bm = att.barsMetrics;
        const bxOrigin =
          att.attachSide === 'left'
            ? coords.attLeftX + (att.combinedWidth - bm.width)
            : coords.attLeftX;
        const byOrigin = coords.stackTopY;

        if (dn.role === 'source') {
          bm.sourceRows.forEach((row, idx) => {
            const ry = byOrigin + idx * (bm.barRowHeight + 6);
            const barX =
              att.attachSide === 'left' ? bxOrigin + bm.width - row.barWidth : bxOrigin;
            parts.push(
              `<rect x="${barX.toFixed(1)}" y="${ry.toFixed(1)}" width="${row.barWidth}" height="${bm.barRowHeight}" rx="4" fill="${row.seg.fillColor}" stroke="${row.seg.borderColor}" stroke-width="1.5"/>` +
                `<text x="${(barX + row.barWidth / 2).toFixed(1)}" y="${(ry + bm.barRowHeight / 2 + 4).toFixed(1)}" text-anchor="middle" font-family="ui-monospace, Menlo, monospace" font-size="11" font-weight="700" fill="#ffffff">${escapeXml(row.seg.shortLabel)}</text>` +
                `<text x="${(att.attachSide === 'left' ? barX - 8 : barX + row.barWidth + 8).toFixed(1)}" y="${(ry + bm.barRowHeight / 2 + 3.5).toFixed(1)}" text-anchor="${att.attachSide === 'left' ? 'end' : 'start'}" font-family="ui-monospace, Menlo, monospace" font-size="10.5" fill="${palette.textMuted}">${escapeXml(row.captionText)}</text>`
            );
          });
        } else {
          const targetEval = dn.role === 'sink' && upEval ? upEval : evalNode;
          const targetName = dn.role === 'sink' && upComp ? upComp.name : dn.name;
          const outerPad = dn.role === 'sink' ? D_FRAME_THICKNESS + D_FRAME_GAP : 0;
          const frameLeft =
            att.attachSide === 'left' ? bxOrigin + bm.width - bm.boxWidth : bxOrigin;

          if (dn.role === 'sink') {
            parts.push(
              `<rect x="${frameLeft.toFixed(1)}" y="${byOrigin.toFixed(1)}" width="${bm.boxWidth}" height="${bm.boxHeight}" rx="8" fill="none" stroke="${D_FRAME_COLOR}" stroke-width="${D_FRAME_THICKNESS}"/>`
            );
          }

          const cX = frameLeft + outerPad;
          const cY = byOrigin + outerPad;
          const cW = bm.boxWidth - outerPad * 2;
          const cH = bm.boxHeight - outerPad * 2;

          parts.push(
            `<rect x="${cX.toFixed(1)}" y="${cY.toFixed(1)}" width="${cW}" height="${cH}" rx="5" fill="${palette.cardBg}" stroke="${C_FRAME_COLOR}" stroke-width="${C_FRAME_THICKNESS}"/>`
          );

          // Own segments / C core block
          const ownStartX = cX + C_FRAME_THICKNESS;
          const ownTopY = cY + C_FRAME_THICKNESS;
          const ownH = cH - C_FRAME_THICKNESS * 2;
          if (targetEval.ownSegments.length > 0) {
            let ox = ownStartX;
            targetEval.ownSegments.forEach((ownSeg, sIdx) => {
              const ow = bm.ownWidths[sIdx] ?? 46;
              const fillC = sIdx === 0 ? C_FRAME_COLOR : ownSeg.fillColor;
              parts.push(
                `<rect x="${ox.toFixed(1)}" y="${ownTopY.toFixed(1)}" width="${ow}" height="${ownH}" rx="${sIdx === 0 ? '2' : '0'}" fill="${fillC}" stroke="rgba(255,255,255,0.28)" stroke-width="0.8"/>` +
                  `<text x="${(ox + ow / 2).toFixed(1)}" y="${(ownTopY + ownH / 2 + 4).toFixed(1)}" text-anchor="middle" font-family="ui-monospace, Menlo, monospace" font-size="11.5" font-weight="700" fill="#ffffff">${escapeXml(ownSeg.shortLabel)}</text>`
              );
              ox += ow;
            });
          } else {
            parts.push(
              `<rect x="${ownStartX.toFixed(1)}" y="${ownTopY.toFixed(1)}" width="${bm.ownTotalWidth}" height="${ownH}" rx="2" fill="${C_FRAME_COLOR}"/>` +
                `<text x="${(ownStartX + bm.ownTotalWidth / 2).toFixed(1)}" y="${(ownTopY + ownH / 2 + 4).toFixed(1)}" text-anchor="middle" font-family="ui-monospace, Menlo, monospace" font-size="11" font-weight="700" fill="#ffffff">${escapeXml(truncateText(targetName, 14))}</text>`
            );
          }

          // Wrapped unclipped incoming segment rows
          const inStartX = ownStartX + bm.ownTotalWidth + C_INNER_GAP;
          bm.incomingRows.forEach((row, rIdx) => {
            const ry = ownTopY + C_PADDING_Y + rIdx * (bm.barRowHeight + 4);
            let sx = inStartX;
            row.segments.forEach((seg, sIdx) => {
              const sw = row.widths[sIdx] ?? 44;
              parts.push(
                `<rect x="${sx.toFixed(1)}" y="${ry.toFixed(1)}" width="${sw}" height="${bm.barRowHeight}" rx="2.5" fill="${seg.fillColor}" stroke="${seg.borderColor}" stroke-width="1"/>` +
                  `<text x="${(sx + sw / 2).toFixed(1)}" y="${(ry + bm.barRowHeight / 2 + 3.8).toFixed(1)}" text-anchor="middle" font-family="ui-monospace, Menlo, monospace" font-size="10.5" font-weight="700" fill="#ffffff">${escapeXml(seg.shortLabel)}</text>`
              );
              sx += sw;
            });
          });

          // Detailed annotation lines directly under the composite/sink bars frame
          if (bm.detailLines.length > 0) {
            const capY0 = byOrigin + bm.boxHeight + 14;
            const capX =
              att.attachSide === 'left' ? bxOrigin + bm.width : bxOrigin;
            const capAnchor = att.attachSide === 'left' ? 'end' : 'start';
            bm.detailLines.forEach((line, lIdx) => {
              parts.push(
                `<text x="${capX.toFixed(1)}" y="${(capY0 + lIdx * bm.detailLineHeight).toFixed(1)}" text-anchor="${capAnchor}" font-family="ui-monospace, Menlo, monospace" font-size="10" fill="${palette.textMuted}">${escapeXml(line)}</text>`
              );
            });
          }
        }
      }

      // 4B. Full Unrolled Field Data Tables (always directly below bars when 'both')
      if (att.tableMetrics) {
        const tm = att.tableMetrics;
        const tx =
          att.attachSide === 'left'
            ? coords.attLeftX + (att.combinedWidth - tm.width)
            : coords.attLeftX;
        const ty = att.barsMetrics
          ? coords.stackTopY + att.barsMetrics.height + EXPORT_BOTH_STACK_GAP
          : coords.stackTopY;

        if (dn.role === 'source') {
          parts.push(
            `<rect x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" width="${tm.width}" height="${tm.height}" rx="6" fill="${palette.cardBg}" stroke="${palette.tableBorder}" stroke-width="1.2"/>` +
              `<rect x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" width="${tm.width}" height="${EXPORT_TABLE_HEADER_H}" rx="6" fill="${palette.tableHeaderBg}"/>` +
              `<line x1="${tx.toFixed(1)}" y1="${(ty + EXPORT_TABLE_HEADER_H).toFixed(1)}" x2="${(tx + tm.width).toFixed(1)}" y2="${(ty + EXPORT_TABLE_HEADER_H).toFixed(1)}" stroke="${palette.tableBorder}" stroke-width="1"/>` +
              `<text x="${(tx + 10).toFixed(1)}" y="${(ty + 19).toFixed(1)}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="11" font-weight="600" fill="${palette.tableHeaderText}">${escapeXml(truncateText(tm.headerTitle, 28))}</text>` +
              `<text x="${(tx + tm.width - 10).toFixed(1)}" y="${(ty + 19).toFixed(1)}" text-anchor="end" font-family="ui-monospace, Menlo, monospace" font-size="10.5" fill="${palette.textMuted}">${escapeXml(tm.headerCountText)}</text>`
          );

          tm.rows.forEach((row, idx) => {
            const ry = ty + EXPORT_TABLE_HEADER_H + idx * EXPORT_TABLE_ROW_H;
            if (idx > 0) {
              parts.push(
                `<line x1="${tx.toFixed(1)}" y1="${ry.toFixed(1)}" x2="${(tx + tm.width).toFixed(1)}" y2="${ry.toFixed(1)}" stroke="${palette.tableRowDivider}" stroke-width="0.9"/>`
              );
            }
            parts.push(
              `<rect x="${(tx + 10).toFixed(1)}" y="${(ry + 6).toFixed(1)}" width="9" height="14" rx="2" fill="${row.seg.fillColor}" stroke="${row.seg.borderColor}" stroke-width="0.9"/>` +
                `<text x="${(tx + 25).toFixed(1)}" y="${(ry + 17).toFixed(1)}" font-family="ui-monospace, Menlo, monospace" font-size="11" font-weight="600" fill="${palette.textPrimary}">${escapeXml(truncateText(row.seg.fieldKey, 18))}</text>` +
                `<text x="${(tx + tm.width - 56).toFixed(1)}" y="${(ry + 17).toFixed(1)}" text-anchor="end" font-family="ui-monospace, Menlo, monospace" font-size="10" fill="${palette.textMuted}">${escapeXml(truncateText(row.seg.fieldType, 12))}</text>` +
                `<text x="${(tx + tm.width - 10).toFixed(1)}" y="${(ry + 17).toFixed(1)}" text-anchor="end" font-family="ui-monospace, Menlo, monospace" font-size="10.5" font-weight="600" fill="${palette.textPrimary}">${row.seg.length}</text>`
            );
          });
        } else if (dn.role === 'compute') {
          parts.push(
            `<rect x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" width="${tm.width}" height="${tm.height}" rx="6" fill="${palette.cardBg}" stroke="${C_FRAME_COLOR}" stroke-width="2.4"/>` +
              `<rect x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" width="${tm.width}" height="${EXPORT_TABLE_HEADER_H}" rx="4" fill="${C_FRAME_COLOR}"/>` +
              `<text x="${(tx + 10).toFixed(1)}" y="${(ty + 19).toFixed(1)}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="11" font-weight="600" fill="#ffffff">${escapeXml(truncateText(tm.headerTitle, 30))}</text>` +
              `<text x="${(tx + tm.width - 10).toFixed(1)}" y="${(ty + 19).toFixed(1)}" text-anchor="end" font-family="ui-monospace, Menlo, monospace" font-size="11" font-weight="600" fill="#ffffff">${escapeXml(tm.headerCountText)}</text>`
          );

          if (tm.rows.length > 0) {
            tm.rows.forEach((row, idx) => {
              const ry = ty + EXPORT_TABLE_HEADER_H + idx * EXPORT_TABLE_ROW_H;
              if (idx > 0) {
                parts.push(
                  `<line x1="${(tx + 1).toFixed(1)}" y1="${ry.toFixed(1)}" x2="${(tx + tm.width - 1).toFixed(1)}" y2="${ry.toFixed(1)}" stroke="${palette.tableRowDivider}" stroke-width="0.9"/>`
                );
              }
              parts.push(
                `<rect x="${(tx + 10).toFixed(1)}" y="${(ry + 6).toFixed(1)}" width="9" height="14" rx="2" fill="${row.seg.fillColor}" stroke="${row.seg.borderColor}" stroke-width="0.9"/>` +
                  `<text x="${(tx + 25).toFixed(1)}" y="${(ry + 17).toFixed(1)}" font-family="ui-monospace, Menlo, monospace" font-size="11" font-weight="600" fill="${palette.textPrimary}">${escapeXml(truncateText(row.seg.fieldKey, 18))}</text>` +
                  `<text x="${(tx + tm.width - 96).toFixed(1)}" y="${(ry + 17).toFixed(1)}" text-anchor="end" font-family="ui-monospace, Menlo, monospace" font-size="10" fill="${palette.textMuted}">${escapeXml(truncateText(row.seg.fieldType, 10))}</text>` +
                  `<text x="${(tx + tm.width - 44).toFixed(1)}" y="${(ry + 17).toFixed(1)}" text-anchor="end" font-family="ui-sans-serif, system-ui, sans-serif" font-size="10" fill="${palette.textMuted}">${escapeXml(row.sourceLabel ?? '')}</text>` +
                  `<text x="${(tx + tm.width - 10).toFixed(1)}" y="${(ry + 17).toFixed(1)}" text-anchor="end" font-family="ui-monospace, Menlo, monospace" font-size="10.5" font-weight="600" fill="${palette.textPrimary}">${row.seg.length}</text>`
              );
            });
          } else {
            parts.push(
              `<text x="${(tx + 12).toFixed(1)}" y="${(ty + EXPORT_TABLE_HEADER_H + 17).toFixed(1)}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="11" fill="${palette.textMuted}">暂无引入字段</text>`
            );
          }

          if (tm.footerText) {
            const fy = ty + tm.height - EXPORT_TABLE_FOOTER_H;
            parts.push(
              `<line x1="${(tx + 1).toFixed(1)}" y1="${fy.toFixed(1)}" x2="${(tx + tm.width - 1).toFixed(1)}" y2="${fy.toFixed(1)}" stroke="${palette.tableBorder}" stroke-width="1"/>` +
                `<text x="${(tx + tm.width - 10).toFixed(1)}" y="${(fy + 16).toFixed(1)}" text-anchor="end" font-family="ui-monospace, Menlo, monospace" font-size="10.5" font-weight="600" fill="${palette.textMuted}">${escapeXml(tm.footerText)}</text>`
            );
          }
        } else {
          // Sink unified encapsulation table with emerald double frame & unrolled delivered fields
          const outerPad = D_FRAME_THICKNESS + D_FRAME_GAP;
          parts.push(
            `<rect x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" width="${tm.width}" height="${tm.height}" rx="8" fill="${palette.cardBg}" stroke="${D_FRAME_COLOR}" stroke-width="${D_FRAME_THICKNESS}"/>` +
              `<rect x="${(tx + outerPad).toFixed(1)}" y="${(ty + outerPad).toFixed(1)}" width="${tm.width - outerPad * 2}" height="48" rx="4" fill="${C_FRAME_COLOR}" stroke="${C_INNER_BORDER}" stroke-width="1.2"/>` +
              `<text x="${(tx + outerPad + 10).toFixed(1)}" y="${(ty + outerPad + 19).toFixed(1)}" font-family="ui-monospace, Menlo, monospace" font-size="11.5" font-weight="600" fill="#ffffff">${escapeXml(truncateText(tm.headerTitle, 32))}</text>` +
              `<text x="${(tx + outerPad + 10).toFixed(1)}" y="${(ty + outerPad + 37).toFixed(1)}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="10.5" fill="rgba(255,255,255,0.88)">${escapeXml(tm.sinkHeaderSubtext ?? '')}</text>`
          );

          const rowsTopY = ty + outerPad + 50;
          tm.rows.forEach((row, idx) => {
            const ry = rowsTopY + idx * EXPORT_TABLE_ROW_H;
            if (idx > 0) {
              parts.push(
                `<line x1="${(tx + outerPad).toFixed(1)}" y1="${ry.toFixed(1)}" x2="${(tx + tm.width - outerPad).toFixed(1)}" y2="${ry.toFixed(1)}" stroke="${palette.tableRowDivider}" stroke-width="0.9"/>`
              );
            }
            parts.push(
              `<rect x="${(tx + outerPad + 8).toFixed(1)}" y="${(ry + 6).toFixed(1)}" width="9" height="14" rx="2" fill="${row.seg.fillColor}" stroke="${row.seg.borderColor}" stroke-width="0.9"/>` +
                `<text x="${(tx + outerPad + 23).toFixed(1)}" y="${(ry + 17).toFixed(1)}" font-family="ui-monospace, Menlo, monospace" font-size="11" font-weight="600" fill="${palette.textPrimary}">${escapeXml(truncateText(row.seg.fieldKey, 18))}</text>` +
                `<text x="${(tx + tm.width - outerPad - 58).toFixed(1)}" y="${(ry + 17).toFixed(1)}" text-anchor="end" font-family="ui-monospace, Menlo, monospace" font-size="10" fill="${palette.textMuted}">${escapeXml(truncateText(row.seg.fieldType, 12))}</text>` +
                `<text x="${(tx + tm.width - outerPad - 10).toFixed(1)}" y="${(ry + 17).toFixed(1)}" text-anchor="end" font-family="ui-monospace, Menlo, monospace" font-size="10.5" font-weight="600" fill="${palette.textPrimary}">${row.seg.length}</text>`
            );
          });
        }
      }
    }

    parts.push('</g>');
  }

  parts.push('</svg>');
  return parts.join('\n');
}

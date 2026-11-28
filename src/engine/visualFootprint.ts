import type {
  CanvasEdge,
  CanvasNode,
  ExportPresentationMode,
  InfoSegment,
  NodeEvaluation,
} from '../types/canvas';

export const SINGLE_BAR_HEIGHT = 36;
export const MULTI_BAR_HEIGHT = 26;
export const MULTI_BAR_GAP = 6;
export const MAX_VISIBLE_SOURCE_BARS = 5;
export const MAX_VISIBLE_COMPUTE_SEGMENTS = 10;

export const C_FRAME_COLOR = '#9e3b2b';
export const C_INNER_BORDER = '#6e2418';
export const C_FRAME_THICKNESS = 3;
export const C_INNER_GAP = 5;
export const C_PADDING_Y = 4;
export const C_PADDING_RIGHT = 5;
export const D_FRAME_COLOR = '#16a34a';
export const D_FRAME_THICKNESS = 4;
export const D_FRAME_GAP = 3;

export const TABLE_WIDTH = 236;
export const SOURCE_TABLE_WIDTH = 220;
export const SINK_TABLE_WIDTH = TABLE_WIDTH + 14;

export const EXPORT_SOURCE_TABLE_WIDTH = 296;
export const EXPORT_COMPUTE_TABLE_WIDTH = 340;
export const EXPORT_SINK_TABLE_WIDTH = EXPORT_COMPUTE_TABLE_WIDTH + 14;
export const EXPORT_TABLE_HEADER_H = 30;
export const EXPORT_TABLE_ROW_H = 26;
export const EXPORT_TABLE_FOOTER_H = 24;
export const EXPORT_BOTH_STACK_GAP = 12;

export interface FootprintComputeOptions {
  /**
   * When true (print / SVG / PNG export), removes interactive scroll height caps and visible
   * segment limits, renders detailed bar telemetry labels, and supports combined 'both' mode.
   */
  unclipped?: boolean;
}

export interface CompositeBoxMetrics {
  ownWidth: number;
  incomingWidth: number;
  segHeight: number;
  totalWidth: number;
  totalHeight: number;
  visibleIncoming: InfoSegment[];
  visualIncomingWidths: number[];
  overflowCount: number;
}

export interface ExportBarsLayoutMetrics {
  width: number;
  height: number;
  /** Compute/sink visual inner/outer dimensions before caption strip */
  boxWidth: number;
  boxHeight: number;
  /** Wrapped incoming segment rows for compute bars when unclipped */
  incomingRows: Array<{segments: InfoSegment[]; widths: number[]; rowWidth: number}>;
  ownTotalWidth: number;
  ownWidths: number[];
  barRowHeight: number;
  /** Source per-row metadata */
  sourceRows: Array<{seg: InfoSegment; barWidth: number; captionText: string; captionWidth: number}>;
  /** Detailed caption lines beneath compute/sink composite frame */
  detailLines: string[];
  detailLineHeight: number;
}

export interface ExportTableRow {
  seg: InfoSegment;
  sourceLabel?: string;
}

export interface ExportTableLayoutMetrics {
  width: number;
  height: number;
  headerTitle: string;
  headerCountText: string;
  rows: ExportTableRow[];
  footerText?: string;
  sinkComputeLabel?: string;
  sinkHeaderSubtext?: string;
}

export interface ExportNodeAttachmentLayout {
  attachSide: 'left' | 'right';
  isVerticalLabel: boolean;
  labelWidth: number;
  labelHeight: number;
  barsMetrics: ExportBarsLayoutMetrics | null;
  tableMetrics: ExportTableLayoutMetrics | null;
  combinedWidth: number;
  combinedHeight: number;
}

/**
 * Estimates horizontal pixel width of monospace text at ~11.5px–14px.
 */
export function estimateMonospaceWidth(text: string, fontSize = 11.5): number {
  let w = 0;
  const cjkScale = fontSize * 1.02;
  const asciiScale = fontSize * 0.63;
  for (let i = 0; i < text.length; i++) {
    w += text.charCodeAt(i) > 255 ? cjkScale : asciiScale;
  }
  return Math.ceil(w);
}

/**
 * Computes proportional colored bar box metrics for a compute (◇) node and
 * its encapsulated sink (□) outer frame.
 * Preserves true segment length ratios (pixel-faithful) without lossy squash.
 */
export function computeCompositeBoxMetrics(evalNode: NodeEvaluation): CompositeBoxMetrics {
  const ownWidth =
    evalNode.ownSegments.reduce((acc, s) => acc + Math.max(36, Math.round(s.length)), 0) || 44;
  const visibleIncoming = evalNode.incomingSegments.slice(0, MAX_VISIBLE_COMPUTE_SEGMENTS);
  const hasOverflow = evalNode.incomingSegments.length > MAX_VISIBLE_COMPUTE_SEGMENTS;
  const overflowChipWidth = hasOverflow ? 42 : 0;

  const visualIncomingWidths = visibleIncoming.map((s) => Math.max(32, Math.round(s.length)));
  const incomingWidth =
    visualIncomingWidths.reduce((acc, w) => acc + w, 0) + overflowChipWidth;

  const segHeight = visibleIncoming.length > 2 ? 32 : SINGLE_BAR_HEIGHT;
  const totalWidth =
    C_FRAME_THICKNESS * 2 +
    ownWidth +
    (incomingWidth > 0 ? C_INNER_GAP + incomingWidth + C_PADDING_RIGHT : C_PADDING_RIGHT);
  const totalHeight = segHeight + C_PADDING_Y * 2 + C_FRAME_THICKNESS * 2;

  return {
    ownWidth,
    incomingWidth,
    segHeight,
    totalWidth,
    totalHeight,
    visibleIncoming,
    visualIncomingWidths,
    overflowCount: Math.max(0, evalNode.incomingSegments.length - MAX_VISIBLE_COMPUTE_SEGMENTS),
  };
}

function estimateLabelBox(name: string, maxWidth = 168): {width: number; height: number} {
  let rawW = 0;
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i);
    // CJK / full-width glyphs vs ASCII monospace glyph estimate at 14px bold
    rawW += code > 255 ? 14.5 : 8.8;
  }
  const width = Math.min(maxWidth, Math.max(42, Math.ceil(rawW)));
  const lines = Math.max(1, Math.min(4, Math.ceil(Math.max(1, rawW) / maxWidth)));
  const height = lines * 20;
  return {width, height};
}

function wrapDetailEntries(entries: string[], maxLineWidth: number): string[] {
  if (entries.length === 0) return [];
  const lines: string[] = [];
  let current = '';
  for (const item of entries) {
    const candidate = current ? `${current}  |  ${item}` : item;
    if (current && estimateMonospaceWidth(candidate, 10) > maxLineWidth) {
      lines.push(current);
      current = item;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines;
}

/**
 * Computes full unclipped export metrics for Detailed Proportional Bars.
 */
function computeExportBarsMetrics(
  node: CanvasNode,
  evalData: NodeEvaluation,
  upstreamComputeEval?: NodeEvaluation
): ExportBarsLayoutMetrics | null {
  if (node.role === 'source') {
    const segs = evalData.ownSegments;
    if (segs.length === 0) return null;
    const barRowHeight = segs.length > 1 ? 26 : 34;
    const rowGap = 6;
    const sourceRows = segs.map((seg) => {
      const barWidth = Math.max(52, Math.round(seg.length));
      const captionText = `${seg.fieldKey} (${seg.fieldType}) · ${seg.length}`;
      const captionWidth = estimateMonospaceWidth(captionText, 10.5) + 8;
      return {seg, barWidth, captionText, captionWidth};
    });
    const maxRowWidth = Math.max(...sourceRows.map((r) => r.barWidth + 10 + r.captionWidth));
    const height = segs.length * barRowHeight + Math.max(0, segs.length - 1) * rowGap;
    return {
      width: maxRowWidth,
      height,
      boxWidth: maxRowWidth,
      boxHeight: height,
      incomingRows: [],
      ownTotalWidth: 0,
      ownWidths: [],
      barRowHeight,
      sourceRows,
      detailLines: [],
      detailLineHeight: 0,
    };
  }

  const targetEval =
    node.role === 'sink' && upstreamComputeEval ? upstreamComputeEval : evalData;
  const ownSegs = targetEval.ownSegments;
  const inSegs = targetEval.incomingSegments;

  const ownWidths = ownSegs.map((s) => Math.max(46, Math.round(s.length)));
  const ownTotalWidth =
    ownWidths.reduce((acc, w) => acc + w, 0) ||
    Math.max(54, estimateMonospaceWidth(node.name, 11.5) + 16);

  // Wrap incoming segments into clean horizontal rows if aggregate exceeds 520px
  const maxRowIncomingWidth = 520;
  const incomingRows: Array<{segments: InfoSegment[]; widths: number[]; rowWidth: number}> = [];
  let curSegs: InfoSegment[] = [];
  let curWidths: number[] = [];
  let curW = 0;

  for (const seg of inSegs) {
    const sw = Math.max(44, Math.round(seg.length));
    if (curSegs.length > 0 && curW + sw > maxRowIncomingWidth) {
      incomingRows.push({segments: curSegs, widths: curWidths, rowWidth: curW});
      curSegs = [seg];
      curWidths = [sw];
      curW = sw;
    } else {
      curSegs.push(seg);
      curWidths.push(sw);
      curW += sw;
    }
  }
  if (curSegs.length > 0) {
    incomingRows.push({segments: curSegs, widths: curWidths, rowWidth: curW});
  }

  const maxIncomingRowW =
    incomingRows.length > 0 ? Math.max(...incomingRows.map((r) => r.rowWidth)) : 0;
  const rowCount = Math.max(1, incomingRows.length);
  const segRowH = inSegs.length > 2 ? 30 : SINGLE_BAR_HEIGHT;
  const rowGap = 4;

  const innerFrameW =
    C_FRAME_THICKNESS * 2 +
    ownTotalWidth +
    (maxIncomingRowW > 0 ? C_INNER_GAP + maxIncomingRowW + C_PADDING_RIGHT : C_PADDING_RIGHT);
  const innerFrameH =
    C_FRAME_THICKNESS * 2 +
    C_PADDING_Y * 2 +
    rowCount * segRowH +
    Math.max(0, rowCount - 1) * rowGap;

  const outerPad = node.role === 'sink' ? D_FRAME_THICKNESS + D_FRAME_GAP : 0;
  const boxWidth = innerFrameW + outerPad * 2;
  const boxHeight = innerFrameH + outerPad * 2;

  const allSegs = [...ownSegs, ...inSegs];
  const entries = allSegs.map((s) => `${s.shortLabel}:${s.fieldKey}(${s.length})`);
  if (entries.length > 0) {
    entries.push(`Σ=${targetEval.totalOutputLength}`);
  }
  const detailLines = wrapDetailEntries(entries, Math.max(boxWidth + 32, 320));
  const detailLineHeight = 14;
  const captionH = detailLines.length > 0 ? 6 + detailLines.length * detailLineHeight : 0;
  const maxCaptionW =
    detailLines.length > 0
      ? Math.max(...detailLines.map((ln) => estimateMonospaceWidth(ln, 10) + 6))
      : 0;

  return {
    width: Math.max(boxWidth, maxCaptionW),
    height: boxHeight + captionH,
    boxWidth,
    boxHeight,
    incomingRows,
    ownTotalWidth,
    ownWidths,
    barRowHeight: segRowH,
    sourceRows: [],
    detailLines,
    detailLineHeight,
  };
}

/**
 * Computes full unrolled (scroll-free) export metrics for Field Data Tables.
 */
function computeExportTableMetrics(
  node: CanvasNode,
  evalData: NodeEvaluation,
  upstreamComputeNode?: CanvasNode
): ExportTableLayoutMetrics | null {
  if (node.role === 'source') {
    const segs = evalData.ownSegments;
    if (segs.length === 0) return null;
    const rows: ExportTableRow[] = segs.map((seg) => ({seg}));
    const height = EXPORT_TABLE_HEADER_H + rows.length * EXPORT_TABLE_ROW_H;
    return {
      width: EXPORT_SOURCE_TABLE_WIDTH,
      height,
      headerTitle: `${node.name} · 产生字段表`,
      headerCountText: `${segs.length} 项`,
      rows,
    };
  }

  if (node.role === 'compute') {
    const ownSegs = evalData.ownSegments;
    const inSegs = evalData.incomingSegments;
    const rows: ExportTableRow[] = [
      ...ownSegs.map((seg) => ({seg, sourceLabel: '自身衍生'})),
      ...inSegs.map((seg) => ({seg, sourceLabel: '上游引入'})),
    ];
    const rowSlots = Math.max(1, rows.length);
    const height =
      EXPORT_TABLE_HEADER_H + rowSlots * EXPORT_TABLE_ROW_H + EXPORT_TABLE_FOOTER_H;
    return {
      width: EXPORT_COMPUTE_TABLE_WIDTH,
      height,
      headerTitle: `${node.name} · 复合数据表`,
      headerCountText: `${ownSegs.length} + ${inSegs.length}`,
      rows,
      footerText: `复合体量 Σ = ${evalData.totalOutputLength}`,
    };
  }

  const computeLabel = upstreamComputeNode ? upstreamComputeNode.name : node.name;
  const rows: ExportTableRow[] = evalData.incomingSegments.map((seg) => ({
    seg,
    sourceLabel: '封装交付',
  }));
  const outerPad = D_FRAME_THICKNESS + D_FRAME_GAP;
  const summaryHeaderH = 48;
  const rowsH = rows.length > 0 ? rows.length * EXPORT_TABLE_ROW_H : 0;
  const height = outerPad * 2 + summaryHeaderH + rowsH + 4;
  return {
    width: EXPORT_SINK_TABLE_WIDTH,
    height,
    headerTitle: upstreamComputeNode
      ? `${node.name} ← ${computeLabel}（统一输出封装）`
      : `${node.name}（独立输出边界）`,
    headerCountText: `${rows.length} 字段`,
    rows,
    sinkComputeLabel: computeLabel,
    sinkHeaderSubtext: upstreamComputeNode
      ? `承接上游总体量 ${evalData.totalOutputLength} · 完整字段封装清单`
      : `直接承接 ${rows.length} 字段 · 总体量 ${evalData.totalOutputLength}`,
  };
}

/**
 * Computes exact unclipped attachment layout metrics for SVG/PNG export across 'bars' | 'table' | 'both'.
 * When 'both', proportional bars sit directly above the full unrolled field data table on the same side.
 */
export function computeExportNodeAttachmentLayout(
  node: CanvasNode,
  evalData: NodeEvaluation | undefined,
  mode: ExportPresentationMode,
  upstreamComputeNode?: CanvasNode,
  upstreamComputeEval?: NodeEvaluation
): ExportNodeAttachmentLayout {
  const attachSide: 'left' | 'right' = node.barSide;
  const isVerticalLabel = node.labelSide === 'top' || node.labelSide === 'bottom';
  const {width: labelWidth, height: labelHeight} = estimateLabelBox(
    node.name,
    isVerticalLabel ? 172 : 168
  );

  if (!evalData) {
    return {
      attachSide,
      isVerticalLabel,
      labelWidth,
      labelHeight,
      barsMetrics: null,
      tableMetrics: null,
      combinedWidth: 0,
      combinedHeight: 0,
    };
  }

  const barsMetrics =
    mode === 'bars' || mode === 'both'
      ? computeExportBarsMetrics(node, evalData, upstreamComputeEval)
      : null;
  const tableMetrics =
    mode === 'table' || mode === 'both'
      ? computeExportTableMetrics(node, evalData, upstreamComputeNode)
      : null;

  const combinedWidth = Math.max(barsMetrics?.width ?? 0, tableMetrics?.width ?? 0);
  let combinedHeight = 0;
  if (barsMetrics && tableMetrics) {
    combinedHeight = barsMetrics.height + EXPORT_BOTH_STACK_GAP + tableMetrics.height;
  } else if (barsMetrics) {
    combinedHeight = barsMetrics.height;
  } else if (tableMetrics) {
    combinedHeight = tableMetrics.height;
  }

  return {
    attachSide,
    isVerticalLabel,
    labelWidth,
    labelHeight,
    barsMetrics,
    tableMetrics,
    combinedWidth,
    combinedHeight,
  };
}

export interface NodeVisualFootprint {
  nodeId: string;
  attachSide: 'left' | 'right';
  leftExtent: number;
  rightExtent: number;
  topExtent: number;
  bottomExtent: number;
  totalWidth: number;
  totalHeight: number;
  centerShiftX: number;
  centerShiftY: number;
}

/**
 * Computes exact asymmetric visual bounding extents around `(node.x, node.y)` for either
 * the interactive canvas ('bars' | 'table') or full unclipped print export ('bars' | 'table' | 'both').
 */
export function computeNodeVisualFootprint(
  node: CanvasNode,
  evalData: NodeEvaluation | undefined,
  displayMode: ExportPresentationMode,
  upstreamComputeEval?: NodeEvaluation,
  options?: FootprintComputeOptions,
  upstreamComputeNode?: CanvasNode
): NodeVisualFootprint {
  const attachSide: 'left' | 'right' = node.barSide;
  const isVerticalLabel = node.labelSide === 'top' || node.labelSide === 'bottom';
  const {width: labelW, height: labelH} = estimateLabelBox(
    node.name,
    isVerticalLabel ? 172 : 168
  );

  let attW = 0;
  let attH = 0;

  if (options?.unclipped) {
    const exp = computeExportNodeAttachmentLayout(
      node,
      evalData,
      displayMode,
      upstreamComputeNode,
      upstreamComputeEval
    );
    attW = exp.combinedWidth;
    attH = exp.combinedHeight;
  } else if (evalData) {
    if (displayMode === 'table') {
      if (node.role === 'source') {
        if (evalData.ownSegments.length > 0) {
          attW = SOURCE_TABLE_WIDTH;
          attH = Math.min(216, evalData.ownSegments.length * 34) + 34;
        }
      } else if (node.role === 'compute') {
        const rowCount = Math.max(1, evalData.ownSegments.length + evalData.incomingSegments.length);
        attW = TABLE_WIDTH;
        attH = Math.min(216, rowCount * 34) + 34;
      } else {
        attW = SINK_TABLE_WIDTH;
        attH = 74;
      }
    } else {
      if (node.role === 'source') {
        const segs = evalData.ownSegments;
        if (segs.length > 0) {
          const barH = segs.length > 1 ? MULTI_BAR_HEIGHT : SINGLE_BAR_HEIGHT;
          const visibleCount = Math.min(segs.length, MAX_VISIBLE_SOURCE_BARS);
          const hasOverflowBtn = segs.length > MAX_VISIBLE_SOURCE_BARS;
          attW = Math.max(
            hasOverflowBtn ? 96 : 46,
            ...segs.map((s) => Math.max(46, Math.round(s.length)))
          );
          const rawStackH =
            visibleCount * barH +
            Math.max(0, visibleCount - 1) * MULTI_BAR_GAP +
            (hasOverflowBtn ? 30 : 0);
          attH = Math.min(188, rawStackH);
        }
      } else if (node.role === 'compute') {
        const m = computeCompositeBoxMetrics(evalData);
        attW = m.totalWidth;
        attH = m.totalHeight;
      } else {
        const upMetrics = upstreamComputeEval
          ? computeCompositeBoxMetrics(upstreamComputeEval)
          : null;
        const innerW = upMetrics
          ? upMetrics.totalWidth
          : Math.max(120, Math.round(evalData.totalOutputLength || 120) + 20);
        const innerH = upMetrics ? upMetrics.totalHeight : 50;
        const outerPad = D_FRAME_THICKNESS + D_FRAME_GAP;
        attW = innerW + outerPad * 2;
        attH = innerH + outerPad * 2;
      }
    }
  }

  const coreHalfW = node.width / 2 + 16;
  const coreHalfH = node.height / 2 + 16;

  // Horizontal chain starts at `width / 2 + 10` from node center:
  // dash+gap (~18px) + labelW (when horizontal) + gap-3.5 (14px if attW > 0) + attW + 14px margin
  const labelClusterW = isVerticalLabel ? 0 : labelW + 20;
  const attachmentGap = !isVerticalLabel && attW > 0 ? 14 : 0;
  const sideStickOut =
    node.width / 2 + 12 + labelClusterW + attachmentGap + attW + 16;

  const leftExtent = Math.max(
    coreHalfW,
    attachSide === 'left' ? sideStickOut : isVerticalLabel ? labelW / 2 + 10 : coreHalfW
  );
  const rightExtent = Math.max(
    coreHalfW,
    attachSide === 'right' ? sideStickOut : isVerticalLabel ? labelW / 2 + 10 : coreHalfW
  );

  const attHalfH = attH > 0 ? attH / 2 + 12 : 0;
  const horizLabelHalfH = !isVerticalLabel ? labelH / 2 + 8 : 0;
  const topLabelH = node.labelSide === 'top' ? node.height / 2 + 14 + labelH + 8 : 0;
  const botLabelH = node.labelSide === 'bottom' ? node.height / 2 + 14 + labelH + 8 : 0;

  const topExtent = Math.max(coreHalfH, attHalfH, horizLabelHalfH, topLabelH);
  const bottomExtent = Math.max(coreHalfH, attHalfH, horizLabelHalfH, botLabelH);

  const totalWidth = Math.round(leftExtent + rightExtent);
  const totalHeight = Math.round(topExtent + bottomExtent);

  return {
    nodeId: node.id,
    attachSide,
    leftExtent: Math.round(leftExtent),
    rightExtent: Math.round(rightExtent),
    topExtent: Math.round(topExtent),
    bottomExtent: Math.round(bottomExtent),
    totalWidth,
    totalHeight,
    centerShiftX: Math.round((rightExtent - leftExtent) / 2),
    centerShiftY: Math.round((bottomExtent - topExtent) / 2),
  };
}

/**
 * Batch helper computing exact visual footprints for every node in a graph.
 */
export function computeAllNodeFootprints(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  evaluations: Record<string, NodeEvaluation>,
  displayMode: ExportPresentationMode = 'bars',
  options?: FootprintComputeOptions
): Map<string, NodeVisualFootprint> {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const upstreamComputeBySinkId = new Map<string, CanvasNode>();
  for (const e of edges) {
    if (e.isFeedback) continue;
    const src = nodeMap.get(e.sourceId);
    const dst = nodeMap.get(e.targetId);
    if (src?.role === 'compute' && dst?.role === 'sink' && !upstreamComputeBySinkId.has(dst.id)) {
      upstreamComputeBySinkId.set(dst.id, src);
    }
  }

  const map = new Map<string, NodeVisualFootprint>();
  for (const n of nodes) {
    const upComp = n.role === 'sink' ? upstreamComputeBySinkId.get(n.id) : undefined;
    const upEval = upComp ? evaluations[upComp.id] : undefined;
    map.set(
      n.id,
      computeNodeVisualFootprint(n, evaluations[n.id], displayMode, upEval, options, upComp)
    );
  }
  return map;
}

export interface WorldRect {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/**
 * Returns the world-space bounding rectangle of just a node's side-mounted attachment
 * (label + proportional bars or field table) excluding the core geometric node symbol.
 */
export function getNodeAttachmentZoneRect(
  node: Pick<CanvasNode, 'x' | 'y' | 'width' | 'height' | 'barSide'>,
  footprint: Pick<
    NodeVisualFootprint,
    'attachSide' | 'leftExtent' | 'rightExtent' | 'topExtent' | 'bottomExtent'
  >,
  sideOverride?: 'left' | 'right'
): WorldRect | null {
  const side = sideOverride ?? footprint.attachSide ?? node.barSide;
  const sideExtent = side === 'left' ? footprint.leftExtent : footprint.rightExtent;
  const coreHalfW = node.width / 2 + 6;
  if (sideExtent <= coreHalfW + 8) {
    return null;
  }
  const minY = node.y - footprint.topExtent + 6;
  const maxY = node.y + footprint.bottomExtent - 6;
  if (side === 'left') {
    return {
      minX: node.x - footprint.leftExtent,
      maxX: node.x - coreHalfW,
      minY,
      maxY,
    };
  }
  return {
    minX: node.x + coreHalfW,
    maxX: node.x + footprint.rightExtent,
    minY,
    maxY,
  };
}

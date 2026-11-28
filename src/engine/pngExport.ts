import type {ExportPresentationMode} from '../types/canvas';
import {
  buildExportScene,
  getExportModeSummaryText,
  prepareSceneSampledEdges,
  resolveNodeLabelAndStackCoords,
  resolveSceneEdgeLabels,
  truncateText,
  type BlueprintVisualExportOptions,
} from './codeExport';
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

export interface PngExportResult {
  blob: Blob;
  width: number;
  height: number;
  effectiveScale: number;
}

/**
 * Browser-only offscreen Canvas2D PNG rasterizer (2x–8x).
 * Kept isolated from `codeExport.ts` so pure SVG/TS/Mermaid/Markdown generators
 * stay 100% DOM-free and safe to run inside Node / MCP / API workers.
 */
export async function renderBlueprintPngBlob(
  opts: BlueprintVisualExportOptions,
  requestedScale = 3
): Promise<PngExportResult> {
  if (typeof document === 'undefined') {
    throw new Error('renderBlueprintPngBlob 仅可在浏览器 Canvas2D 环境中执行');
  }

  const scene = buildExportScene(opts);
  const MAX_DIM = 14000;
  const maxSafeScale = Math.min(
    requestedScale,
    MAX_DIM / Math.max(1, scene.width),
    MAX_DIM / Math.max(1, scene.height)
  );
  const scale = Math.max(0.5, Math.round(maxSafeScale * 100) / 100);
  const pixelW = Math.max(200, Math.round(scene.width * scale));
  const pixelH = Math.max(200, Math.round(scene.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = pixelW;
  canvas.height = pixelH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('无法创建离屏 2D 画布上下文');
  }

  const isDark = opts.themeMode === 'dark';
  const displayMode: ExportPresentationMode = opts.displayMode ?? 'bars';
  const col = isDark
    ? {
        bg: '#0b111a',
        gridMinor: '#131e2e',
        gridMajor: '#1d2e45',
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
        groupFill: 'rgba(226,232,240,0.25)',
        groupStroke: '#94a3b8',
        feedbackText: '#b45309',
      };

  ctx.fillStyle = col.bg;
  ctx.fillRect(0, 0, pixelW, pixelH);

  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate(-scene.minX, -scene.minY);

  // Blueprint Grid
  ctx.lineWidth = 0.8;
  ctx.strokeStyle = col.gridMinor;
  const startMinorX = Math.floor(scene.minX / 24) * 24;
  const startMinorY = Math.floor(scene.minY / 24) * 24;
  ctx.beginPath();
  for (let x = startMinorX; x <= scene.maxX; x += 24) {
    ctx.moveTo(x, scene.minY);
    ctx.lineTo(x, scene.maxY);
  }
  for (let y = startMinorY; y <= scene.maxY; y += 24) {
    ctx.moveTo(scene.minX, y);
    ctx.lineTo(scene.maxX, y);
  }
  ctx.stroke();

  ctx.lineWidth = 1.1;
  ctx.strokeStyle = col.gridMajor;
  const startMajorX = Math.floor(scene.minX / 120) * 120;
  const startMajorY = Math.floor(scene.minY / 120) * 120;
  ctx.beginPath();
  for (let x = startMajorX; x <= scene.maxX; x += 120) {
    ctx.moveTo(x, scene.minY);
    ctx.lineTo(x, scene.maxY);
  }
  for (let y = startMajorY; y <= scene.maxY; y += 120) {
    ctx.moveTo(scene.minX, y);
    ctx.lineTo(scene.maxX, y);
  }
  ctx.stroke();

  // Sheet title block
  ctx.fillStyle = col.textPrimary;
  ctx.font = '700 14px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(opts.projectName, scene.minX + 24, scene.minY + 30);
  ctx.fillStyle = col.textMuted;
  ctx.font = '500 11px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(
    `${opts.report.nodeCount} NODES · ${opts.report.edgeCount} EDGES · ${opts.report.segmentCount} FIELDS · ${getExportModeSummaryText(displayMode, opts.edgeRoutingMode)} · ${scale}x (${pixelW}×${pixelH}px)`,
    scene.minX + 24,
    scene.minY + 48
  );

  // Groups (outer to inner)
  if (opts.showGroups !== false && opts.groups.length > 0) {
    const visibleExpanded = opts.groups
      .filter((g) => !g.collapsed && scene.groupBounds.has(g.id))
      .sort(
        (a, b) =>
          (scene.groupBounds.get(a.id)?.depth ?? 0) - (scene.groupBounds.get(b.id)?.depth ?? 0)
      );

    for (const g of visibleExpanded) {
      const b = scene.groupBounds.get(g.id)!;
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(b.minX, b.minY, b.width, b.height, 10);
      ctx.fillStyle = col.groupFill;
      ctx.fill();
      ctx.setLineDash(b.depth === 0 ? [8, 5] : [4, 4]);
      ctx.lineWidth = b.depth === 0 ? 1.8 : 1.3;
      ctx.strokeStyle = col.groupStroke;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = col.textMuted;
      ctx.font = '600 11.5px ui-sans-serif, system-ui, sans-serif';
      ctx.fillText(g.title, b.minX + 12, b.minY + 19);
      ctx.restore();
    }
  }

  // Edges + shared collision-free label resolution (1:1 parity with SVG)
  const highlightedEdges = opts.highlightedEdgeIds ?? new Set<string>();
  const highlightedNodes = opts.highlightedNodeIds ?? new Set<string>();
  const sampledPngEdges = prepareSceneSampledEdges(scene, {
    highlightedEdgeIds: highlightedEdges,
    highlightedNodeIds: highlightedNodes,
    activeAccentColor: opts.activeAccentColor ?? '#2563eb',
    edgeRoutingMode: opts.edgeRoutingMode,
    themeMode: opts.themeMode,
    animated: false,
  });
  const resolvedLabels = resolveSceneEdgeLabels(scene, sampledPngEdges);

  for (const entry of sampledPngEdges) {
    const {e, proj, sampled} = entry;
    const strokeW = proj.isHighlighted ? 2.6 : e.isAbstractDomainFlow ? 2.2 : 1.75;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Halo Casing moat beneath edge
    ctx.globalAlpha = proj.isDimmed ? 0.55 : 0.96;
    ctx.strokeStyle = col.bg;
    ctx.lineWidth = strokeW + 3.8;
    ctx.setLineDash([]);
    ctx.beginPath();
    sampled.points.forEach((p, idx) => {
      if (idx === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.stroke();

    ctx.globalAlpha = proj.isDimmed ? 0.16 : 0.96;
    ctx.strokeStyle = proj.strokeColor;
    ctx.lineWidth = strokeW;
    if (proj.strokePattern === 'dashed') ctx.setLineDash([7, 5]);
    ctx.beginPath();
    sampled.points.forEach((p, idx) => {
      if (idx === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    if (sampled.points.length >= 2) {
      const end = sampled.points[sampled.points.length - 1];
      let prev = sampled.points[sampled.points.length - 2];
      for (let i = sampled.points.length - 2; i >= 0; i--) {
        if (Math.hypot(end.x - sampled.points[i].x, end.y - sampled.points[i].y) > 2) {
          prev = sampled.points[i];
          break;
        }
      }
      const ang = Math.atan2(end.y - prev.y, end.x - prev.x);
      const sz = proj.isHighlighted ? 9 : 7;
      ctx.fillStyle = proj.strokeColor;
      ctx.beginPath();
      ctx.moveTo(end.x, end.y);
      ctx.lineTo(end.x - sz * Math.cos(ang - Math.PI / 6), end.y - sz * Math.sin(ang - Math.PI / 6));
      ctx.lineTo(end.x - sz * Math.cos(ang + Math.PI / 6), end.y - sz * Math.sin(ang + Math.PI / 6));
      ctx.closePath();
      ctx.fill();
    }

    const resolvedLbl = resolvedLabels.get(e.id);
    if (resolvedLbl && !proj.isDimmed) {
      ctx.font = '500 10.5px ui-monospace, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.lineWidth = 3.6;
      ctx.strokeStyle = col.bg;
      ctx.strokeText(resolvedLbl.text, resolvedLbl.x, resolvedLbl.y + 3.5);
      ctx.fillStyle = proj.isFeedback ? col.feedbackText : col.textMuted;
      ctx.fillText(resolvedLbl.text, resolvedLbl.x, resolvedLbl.y + 3.5);
    }
    ctx.restore();
  }

  // Collapsed Capsules
  for (const cg of scene.collapsed.collapsedGroups) {
    const x = cg.x - cg.width / 2;
    const y = cg.y - cg.height / 2;
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, y, cg.width, cg.height, 8);
    ctx.fillStyle = col.nodeFill;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#2563eb';
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.fillStyle = col.textPrimary;
    ctx.font = '600 12px ui-sans-serif, system-ui, sans-serif';
    ctx.fillText(`⊞ ${cg.group.title}`, cg.x, cg.y - 6);
    ctx.fillStyle = col.textMuted;
    ctx.font = '500 10px ui-monospace, monospace';
    ctx.fillText(`${cg.memberCount} 节点 · ${cg.segmentCount} 字段`, cg.x, cg.y + 14);
    ctx.restore();
  }

  // Nodes + Detailed Proportional Bars + Full Unrolled Tables
  for (const dn of scene.collapsed.visibleNodes) {
    const isHi = highlightedNodes.has(dn.id);
    const isDim = (highlightedEdges.size > 0 || highlightedNodes.size > 0) && !isHi;
    ctx.save();
    ctx.globalAlpha = isDim ? 0.2 : 1;
    ctx.fillStyle = col.nodeFill;
    ctx.strokeStyle = isHi ? opts.activeAccentColor ?? '#2563eb' : col.nodeStroke;
    ctx.lineWidth = isHi ? 2.4 : 1.75;
    ctx.beginPath();
    if (dn.shape === 'circle') {
      ctx.arc(dn.x, dn.y, Math.min(dn.width, dn.height) / 2 - 2.5, 0, Math.PI * 2);
    } else if (dn.shape === 'diamond') {
      const hw = dn.width / 2 - 2.5;
      const hh = dn.height / 2 - 2.5;
      ctx.moveTo(dn.x, dn.y - hh);
      ctx.lineTo(dn.x + hw, dn.y);
      ctx.lineTo(dn.x, dn.y + hh);
      ctx.lineTo(dn.x - hw, dn.y);
      ctx.closePath();
    } else {
      const hw = dn.width / 2 - 2.5;
      const hh = dn.height / 2 - 2.5;
      ctx.roundRect(dn.x - hw, dn.y - hh, hw * 2, hh * 2, 3);
    }
    ctx.fill();
    ctx.stroke();

    const att = scene.attachmentLayouts.get(dn.id);
    const evalNode = opts.report.nodeEvaluations[dn.id];
    const upComp = dn.role === 'sink' ? scene.upstreamComputeBySinkId.get(dn.id) : undefined;
    const upEval = upComp ? opts.report.nodeEvaluations[upComp.id] : undefined;

    if (att) {
      const coords = resolveNodeLabelAndStackCoords(dn, att);
      if (!att.isVerticalLabel) {
        ctx.strokeStyle = col.tickLine;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(coords.tickX1, dn.y);
        ctx.lineTo(coords.tickX2, dn.y);
        ctx.stroke();
      }
      ctx.textAlign =
        coords.labelAnchor === 'end' ? 'right' : coords.labelAnchor === 'middle' ? 'center' : 'left';
      ctx.fillStyle = isHi ? opts.activeAccentColor ?? '#2563eb' : col.textPrimary;
      ctx.font = '600 13.5px ui-monospace, Menlo, monospace';
      ctx.fillText(dn.name, coords.labelX, coords.labelY);

      // Detailed Proportional Bars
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
            ctx.fillStyle = row.seg.fillColor;
            ctx.strokeStyle = row.seg.borderColor;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.roundRect(barX, ry, row.barWidth, bm.barRowHeight, 4);
            ctx.fill();
            ctx.stroke();

            ctx.textAlign = 'center';
            ctx.fillStyle = '#ffffff';
            ctx.font = '700 11px ui-monospace, Menlo, monospace';
            ctx.fillText(row.seg.shortLabel, barX + row.barWidth / 2, ry + bm.barRowHeight / 2 + 4);

            ctx.textAlign = att.attachSide === 'left' ? 'right' : 'left';
            ctx.fillStyle = col.textMuted;
            ctx.font = '500 10.5px ui-monospace, Menlo, monospace';
            ctx.fillText(
              row.captionText,
              att.attachSide === 'left' ? barX - 8 : barX + row.barWidth + 8,
              ry + bm.barRowHeight / 2 + 3.5
            );
          });
        } else {
          const targetEval = dn.role === 'sink' && upEval ? upEval : evalNode;
          const targetName = dn.role === 'sink' && upComp ? upComp.name : dn.name;
          const outerPad = dn.role === 'sink' ? D_FRAME_THICKNESS + D_FRAME_GAP : 0;
          const frameLeft =
            att.attachSide === 'left' ? bxOrigin + bm.width - bm.boxWidth : bxOrigin;

          if (dn.role === 'sink') {
            ctx.strokeStyle = D_FRAME_COLOR;
            ctx.lineWidth = D_FRAME_THICKNESS;
            ctx.beginPath();
            ctx.roundRect(frameLeft, byOrigin, bm.boxWidth, bm.boxHeight, 8);
            ctx.stroke();
          }

          const cX = frameLeft + outerPad;
          const cY = byOrigin + outerPad;
          const cW = bm.boxWidth - outerPad * 2;
          const cH = bm.boxHeight - outerPad * 2;

          ctx.fillStyle = col.cardBg;
          ctx.strokeStyle = C_FRAME_COLOR;
          ctx.lineWidth = C_FRAME_THICKNESS;
          ctx.beginPath();
          ctx.roundRect(cX, cY, cW, cH, 5);
          ctx.fill();
          ctx.stroke();

          const ownStartX = cX + C_FRAME_THICKNESS;
          const ownTopY = cY + C_FRAME_THICKNESS;
          const ownH = cH - C_FRAME_THICKNESS * 2;
          if (targetEval.ownSegments.length > 0) {
            let ox = ownStartX;
            targetEval.ownSegments.forEach((ownSeg, sIdx) => {
              const ow = bm.ownWidths[sIdx] ?? 46;
              ctx.fillStyle = sIdx === 0 ? C_FRAME_COLOR : ownSeg.fillColor;
              ctx.fillRect(ox, ownTopY, ow, ownH);
              ctx.strokeStyle = 'rgba(255,255,255,0.28)';
              ctx.lineWidth = 0.8;
              ctx.strokeRect(ox, ownTopY, ow, ownH);
              ctx.textAlign = 'center';
              ctx.fillStyle = '#ffffff';
              ctx.font = '700 11.5px ui-monospace, Menlo, monospace';
              ctx.fillText(ownSeg.shortLabel, ox + ow / 2, ownTopY + ownH / 2 + 4);
              ox += ow;
            });
          } else {
            ctx.fillStyle = C_FRAME_COLOR;
            ctx.fillRect(ownStartX, ownTopY, bm.ownTotalWidth, ownH);
            ctx.textAlign = 'center';
            ctx.fillStyle = '#ffffff';
            ctx.font = '700 11px ui-monospace, Menlo, monospace';
            ctx.fillText(
              truncateText(targetName, 14),
              ownStartX + bm.ownTotalWidth / 2,
              ownTopY + ownH / 2 + 4
            );
          }

          const inStartX = ownStartX + bm.ownTotalWidth + C_INNER_GAP;
          bm.incomingRows.forEach((row, rIdx) => {
            const ry = ownTopY + C_PADDING_Y + rIdx * (bm.barRowHeight + 4);
            let sx = inStartX;
            row.segments.forEach((seg, sIdx) => {
              const sw = row.widths[sIdx] ?? 44;
              ctx.fillStyle = seg.fillColor;
              ctx.strokeStyle = seg.borderColor;
              ctx.lineWidth = 1;
              ctx.beginPath();
              ctx.roundRect(sx, ry, sw, bm.barRowHeight, 2.5);
              ctx.fill();
              ctx.stroke();
              ctx.textAlign = 'center';
              ctx.fillStyle = '#ffffff';
              ctx.font = '700 10.5px ui-monospace, Menlo, monospace';
              ctx.fillText(seg.shortLabel, sx + sw / 2, ry + bm.barRowHeight / 2 + 3.8);
              sx += sw;
            });
          });

          if (bm.detailLines.length > 0) {
            const capY0 = byOrigin + bm.boxHeight + 14;
            const capX = att.attachSide === 'left' ? bxOrigin + bm.width : bxOrigin;
            ctx.textAlign = att.attachSide === 'left' ? 'right' : 'left';
            ctx.fillStyle = col.textMuted;
            ctx.font = '500 10px ui-monospace, Menlo, monospace';
            bm.detailLines.forEach((line, lIdx) => {
              ctx.fillText(line, capX, capY0 + lIdx * bm.detailLineHeight);
            });
          }
        }
      }

      // Full Unrolled Field Data Tables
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
          ctx.fillStyle = col.cardBg;
          ctx.strokeStyle = col.tableBorder;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.roundRect(tx, ty, tm.width, tm.height, 6);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = col.tableHeaderBg;
          ctx.beginPath();
          ctx.roundRect(tx, ty, tm.width, EXPORT_TABLE_HEADER_H, [6, 6, 0, 0]);
          ctx.fill();

          ctx.strokeStyle = col.tableBorder;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(tx, ty + EXPORT_TABLE_HEADER_H);
          ctx.lineTo(tx + tm.width, ty + EXPORT_TABLE_HEADER_H);
          ctx.stroke();

          ctx.textAlign = 'left';
          ctx.fillStyle = col.tableHeaderText;
          ctx.font = '600 11px ui-sans-serif, system-ui, sans-serif';
          ctx.fillText(truncateText(tm.headerTitle, 28), tx + 10, ty + 19);

          ctx.textAlign = 'right';
          ctx.fillStyle = col.textMuted;
          ctx.font = '500 10.5px ui-monospace, Menlo, monospace';
          ctx.fillText(tm.headerCountText, tx + tm.width - 10, ty + 19);

          tm.rows.forEach((row, idx) => {
            const ry = ty + EXPORT_TABLE_HEADER_H + idx * EXPORT_TABLE_ROW_H;
            if (idx > 0) {
              ctx.strokeStyle = col.tableRowDivider;
              ctx.lineWidth = 0.9;
              ctx.beginPath();
              ctx.moveTo(tx, ry);
              ctx.lineTo(tx + tm.width, ry);
              ctx.stroke();
            }
            ctx.fillStyle = row.seg.fillColor;
            ctx.strokeStyle = row.seg.borderColor;
            ctx.lineWidth = 0.9;
            ctx.beginPath();
            ctx.roundRect(tx + 10, ry + 6, 9, 14, 2);
            ctx.fill();
            ctx.stroke();

            ctx.textAlign = 'left';
            ctx.fillStyle = col.textPrimary;
            ctx.font = '600 11px ui-monospace, Menlo, monospace';
            ctx.fillText(truncateText(row.seg.fieldKey, 18), tx + 25, ry + 17);

            ctx.textAlign = 'right';
            ctx.fillStyle = col.textMuted;
            ctx.font = '500 10px ui-monospace, Menlo, monospace';
            ctx.fillText(truncateText(row.seg.fieldType, 12), tx + tm.width - 56, ry + 17);

            ctx.fillStyle = col.textPrimary;
            ctx.font = '600 10.5px ui-monospace, Menlo, monospace';
            ctx.fillText(String(row.seg.length), tx + tm.width - 10, ry + 17);
          });
        } else if (dn.role === 'compute') {
          ctx.fillStyle = col.cardBg;
          ctx.strokeStyle = C_FRAME_COLOR;
          ctx.lineWidth = 2.4;
          ctx.beginPath();
          ctx.roundRect(tx, ty, tm.width, tm.height, 6);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = C_FRAME_COLOR;
          ctx.beginPath();
          ctx.roundRect(tx, ty, tm.width, EXPORT_TABLE_HEADER_H, [4, 4, 0, 0]);
          ctx.fill();

          ctx.textAlign = 'left';
          ctx.fillStyle = '#ffffff';
          ctx.font = '600 11px ui-sans-serif, system-ui, sans-serif';
          ctx.fillText(truncateText(tm.headerTitle, 30), tx + 10, ty + 19);

          ctx.textAlign = 'right';
          ctx.font = '600 11px ui-monospace, Menlo, monospace';
          ctx.fillText(tm.headerCountText, tx + tm.width - 10, ty + 19);

          if (tm.rows.length > 0) {
            tm.rows.forEach((row, idx) => {
              const ry = ty + EXPORT_TABLE_HEADER_H + idx * EXPORT_TABLE_ROW_H;
              if (idx > 0) {
                ctx.strokeStyle = col.tableRowDivider;
                ctx.lineWidth = 0.9;
                ctx.beginPath();
                ctx.moveTo(tx + 1, ry);
                ctx.lineTo(tx + tm.width - 1, ry);
                ctx.stroke();
              }
              ctx.fillStyle = row.seg.fillColor;
              ctx.strokeStyle = row.seg.borderColor;
              ctx.lineWidth = 0.9;
              ctx.beginPath();
              ctx.roundRect(tx + 10, ry + 6, 9, 14, 2);
              ctx.fill();
              ctx.stroke();

              ctx.textAlign = 'left';
              ctx.fillStyle = col.textPrimary;
              ctx.font = '600 11px ui-monospace, Menlo, monospace';
              ctx.fillText(truncateText(row.seg.fieldKey, 18), tx + 25, ry + 17);

              ctx.textAlign = 'right';
              ctx.fillStyle = col.textMuted;
              ctx.font = '500 10px ui-monospace, Menlo, monospace';
              ctx.fillText(truncateText(row.seg.fieldType, 10), tx + tm.width - 96, ry + 17);

              ctx.font = '500 10px ui-sans-serif, system-ui, sans-serif';
              ctx.fillText(row.sourceLabel ?? '', tx + tm.width - 44, ry + 17);

              ctx.fillStyle = col.textPrimary;
              ctx.font = '600 10.5px ui-monospace, Menlo, monospace';
              ctx.fillText(String(row.seg.length), tx + tm.width - 10, ry + 17);
            });
          } else {
            ctx.textAlign = 'left';
            ctx.fillStyle = col.textMuted;
            ctx.font = '500 11px ui-sans-serif, system-ui, sans-serif';
            ctx.fillText('暂无引入字段', tx + 12, ty + EXPORT_TABLE_HEADER_H + 17);
          }

          if (tm.footerText) {
            const fy = ty + tm.height - EXPORT_TABLE_FOOTER_H;
            ctx.strokeStyle = col.tableBorder;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(tx + 1, fy);
            ctx.lineTo(tx + tm.width - 1, fy);
            ctx.stroke();

            ctx.textAlign = 'right';
            ctx.fillStyle = col.textMuted;
            ctx.font = '600 10.5px ui-monospace, Menlo, monospace';
            ctx.fillText(tm.footerText, tx + tm.width - 10, fy + 16);
          }
        } else {
          const outerPad = D_FRAME_THICKNESS + D_FRAME_GAP;
          ctx.fillStyle = col.cardBg;
          ctx.strokeStyle = D_FRAME_COLOR;
          ctx.lineWidth = D_FRAME_THICKNESS;
          ctx.beginPath();
          ctx.roundRect(tx, ty, tm.width, tm.height, 8);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = C_FRAME_COLOR;
          ctx.strokeStyle = C_INNER_BORDER;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.roundRect(tx + outerPad, ty + outerPad, tm.width - outerPad * 2, 48, 4);
          ctx.fill();
          ctx.stroke();

          ctx.textAlign = 'left';
          ctx.fillStyle = '#ffffff';
          ctx.font = '600 11.5px ui-monospace, Menlo, monospace';
          ctx.fillText(truncateText(tm.headerTitle, 32), tx + outerPad + 10, ty + outerPad + 19);

          ctx.fillStyle = 'rgba(255,255,255,0.88)';
          ctx.font = '500 10.5px ui-sans-serif, system-ui, sans-serif';
          ctx.fillText(tm.sinkHeaderSubtext ?? '', tx + outerPad + 10, ty + outerPad + 37);

          const rowsTopY = ty + outerPad + 50;
          tm.rows.forEach((row, idx) => {
            const ry = rowsTopY + idx * EXPORT_TABLE_ROW_H;
            if (idx > 0) {
              ctx.strokeStyle = col.tableRowDivider;
              ctx.lineWidth = 0.9;
              ctx.beginPath();
              ctx.moveTo(tx + outerPad, ry);
              ctx.lineTo(tx + tm.width - outerPad, ry);
              ctx.stroke();
            }
            ctx.fillStyle = row.seg.fillColor;
            ctx.strokeStyle = row.seg.borderColor;
            ctx.lineWidth = 0.9;
            ctx.beginPath();
            ctx.roundRect(tx + outerPad + 8, ry + 6, 9, 14, 2);
            ctx.fill();
            ctx.stroke();

            ctx.textAlign = 'left';
            ctx.fillStyle = col.textPrimary;
            ctx.font = '600 11px ui-monospace, Menlo, monospace';
            ctx.fillText(truncateText(row.seg.fieldKey, 18), tx + outerPad + 23, ry + 17);

            ctx.textAlign = 'right';
            ctx.fillStyle = col.textMuted;
            ctx.font = '500 10px ui-monospace, Menlo, monospace';
            ctx.fillText(
              truncateText(row.seg.fieldType, 12),
              tx + tm.width - outerPad - 58,
              ry + 17
            );

            ctx.fillStyle = col.textPrimary;
            ctx.font = '600 10.5px ui-monospace, Menlo, monospace';
            ctx.fillText(String(row.seg.length), tx + tm.width - outerPad - 10, ry + 17);
          });
        }
      }
    }

    ctx.restore();
  }

  ctx.restore();

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error('PNG 位图编码失败'));
    }, 'image/png');
  });

  return {blob, width: pixelW, height: pixelH, effectiveScale: scale};
}

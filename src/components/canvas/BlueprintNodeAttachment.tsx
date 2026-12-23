import {memo, useState} from 'react';
import {
  C_FRAME_COLOR,
  C_FRAME_THICKNESS,
  C_INNER_BORDER,
  C_INNER_GAP,
  C_PADDING_RIGHT,
  C_PADDING_Y,
  computeCompositeBoxMetrics,
  D_FRAME_COLOR,
  D_FRAME_GAP,
  D_FRAME_THICKNESS,
  MAX_VISIBLE_SOURCE_BARS,
  MULTI_BAR_GAP,
  MULTI_BAR_HEIGHT,
  SINGLE_BAR_HEIGHT,
  SOURCE_TABLE_WIDTH,
  TABLE_WIDTH,
} from '../../engine/visualFootprint';
import {useArchStore} from '../../store/useArchStore';
import type {CanvasNode} from '../../types/canvas';
import {useFlowRuntime} from '../flow/FlowRuntimeContext';
import {Tooltip, TooltipContent, TooltipTrigger} from '../ui/Tooltip';

export {computeCompositeBoxMetrics};

export type ConnectPreviewKind =
  | 'forward'
  | 'cycle_feedback'
  | 'self_loop'
  | 'sink_feedback'
  | 'duplicate';

interface BlueprintNodeAttachmentProps {
  node: CanvasNode;
  overrideX?: number;
  overrideY?: number;
  connectHoverKind?: ConnectPreviewKind | null;
  onStartPortConnect: (nodeId: string, clientX: number, clientY: number) => void;
  registerOverlayEl: (nodeId: string, el: HTMLDivElement | null) => void;
}

export const BlueprintNodeAttachment = memo(function BlueprintNodeAttachment({
  node,
  overrideX,
  overrideY,
  connectHoverKind = null,
  onStartPortConnect,
  registerOverlayEl,
}: BlueprintNodeAttachmentProps) {
  const {width, height, name, labelSide, role} = node;
  const [expandAllBars, setExpandAllBars] = useState(false);

  const displayMode = useArchStore((s) => s.displayMode);
  const themeMode = useArchStore((s) => s.themeMode);
  const isSelected = useArchStore(
    (s) => s.selectedNodeId === node.id || s.selectedNodeIds.includes(node.id)
  );
  const selectedSegmentId = useArchStore((s) => s.selectedSegmentId);
  const selectedCompositeSinkId = useArchStore(
    (s) => s.selectedCompositeTarget?.sinkNodeId ?? null
  );
  const selectNode = useArchStore((s) => s.selectNode);
  const selectSegment = useArchStore((s) => s.selectSegment);
  const selectComposite = useArchStore((s) => s.selectComposite);

  const {
    report,
    linkedComputeBySinkId,
    highlightedNodeIds,
    hasActiveHighlight,
    activeAccentColor,
    activeStepOrderMap,
    compositeSegmentIds,
    diagnosticsByNodeId,
  } = useFlowRuntime();
  const nodeDiagnostics = diagnosticsByNodeId[node.id] ?? [];
  const hasNodeError = nodeDiagnostics.some((d) => d.severity === 'error');
  const hasNodeWarning = !hasNodeError && nodeDiagnostics.some((d) => d.severity === 'warning');

  const evalData = report.nodeEvaluations[node.id];
  const isHighlighted = highlightedNodeIds.has(node.id);
  const isDimmed = hasActiveHighlight && !isHighlighted && !isSelected;
  const stepOrder = activeStepOrderMap?.[node.id];

  const upstreamComputeNode = role === 'sink' ? linkedComputeBySinkId[node.id] : undefined;
  const upstreamComputeEval = upstreamComputeNode
    ? report.nodeEvaluations[upstreamComputeNode.id]
    : undefined;
  const upstreamComputeMetrics = upstreamComputeEval
    ? computeCompositeBoxMetrics(upstreamComputeEval)
    : null;

  const attachSide: 'left' | 'right' = node.barSide;
  const isVerticalLabelOnly = labelSide === 'top' || labelSide === 'bottom';
  const defaultInk = themeMode === 'dark' ? '#e2e8f0' : '#0f172a';
  const selectInk = themeMode === 'dark' ? '#38bdf8' : '#2563eb';
  const hoverTargetInk =
    connectHoverKind === 'duplicate'
      ? '#e11d48'
      : connectHoverKind === 'self_loop' ||
          connectHoverKind === 'cycle_feedback' ||
          connectHoverKind === 'sink_feedback'
        ? themeMode === 'dark'
          ? '#fbbf24'
          : '#d97706'
        : connectHoverKind === 'forward'
          ? selectInk
          : null;
  const labelColor = hoverTargetInk ?? (isSelected ? selectInk : isHighlighted ? activeAccentColor : defaultInk);

  const renderAttachmentContent = () => {
    if (!evalData) return null;

    if (displayMode === 'table') {

      if (role === 'source') {
        const segs = evalData.ownSegments;
        if (segs.length === 0) return null;

        return (
          <div
            className="pointer-events-auto overflow-hidden rounded-md border border-slate-300 bg-white/95 shadow-xs dark:border-slate-700 dark:bg-[#111a27]/95"
            style={{width: SOURCE_TABLE_WIDTH}}
            onPointerDown={(e) => e.stopPropagation()}
            onWheel={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 dark:border-slate-700/80 dark:bg-[#162233] dark:text-slate-200">
              <span className="min-w-0 truncate">{name} · 产生字段表</span>
              <span className="shrink-0 font-mono text-slate-400 tabular-nums">{segs.length}</span>
            </div>
            <div className="bp-scroll max-h-[216px] divide-y divide-slate-100 overflow-y-auto overscroll-contain dark:divide-slate-800/80">
              {segs.map((seg) => {
                const isSegSelected =
                  selectedSegmentId === seg.id || compositeSegmentIds.has(seg.id);
                const isSegDimmed = hasActiveHighlight && !isSegSelected;
                return (
                  <Tooltip key={seg.id}>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          selectSegment(seg.id);
                        }}
                        className={`flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/60 ${
                          isSegDimmed ? 'opacity-25' : 'opacity-100'
                        } ${selectedSegmentId === seg.id ? 'bg-blue-50/70 dark:bg-sky-950/50' : ''}`}
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <span
                            className="h-3.5 w-2.5 shrink-0 rounded-[2px]"
                            style={{
                              backgroundColor: seg.fillColor,
                              border: `1px solid ${seg.borderColor}`,
                            }}
                          />
                          <span className="min-w-0 truncate font-mono text-[12px] font-medium text-slate-900 dark:text-slate-100">
                            {seg.fieldKey}
                          </span>
                        </div>
                        <span className="max-w-[78px] shrink-0 truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          {seg.fieldType}
                        </span>
                      </button>
                    </TooltipTrigger>
                    <TooltipContent>
                      {seg.name} ({seg.fieldKey}: {seg.fieldType}) · 体量 {seg.length} · 点击追踪
                    </TooltipContent>
                  </Tooltip>
                );
              })}
            </div>
          </div>
        );
      }

      if (role === 'compute') {
        const ownSegs = evalData.ownSegments;
        const inSegs = evalData.incomingSegments;
        const allRows = [
          ...ownSegs.map((s) => ({seg: s, sourceLabel: '自身衍生'})),
          ...inSegs.map((s) => ({seg: s, sourceLabel: '上游引入'})),
        ];

        return (
          <div
            className="pointer-events-auto overflow-hidden rounded-md bg-white/95 shadow-xs dark:bg-[#111a27]/95"
            style={{
              width: TABLE_WIDTH,
              border: `2.5px solid ${C_FRAME_COLOR}`,
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onWheel={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px] font-semibold text-white"
              style={{backgroundColor: C_FRAME_COLOR}}
            >
              <span className="min-w-0 truncate">{name} · 复合数据表</span>
              <span className="shrink-0 font-mono tabular-nums">
                {ownSegs.length} + {inSegs.length}
              </span>
            </div>
            <div className="bp-scroll max-h-[216px] divide-y divide-slate-100 overflow-y-auto overscroll-contain dark:divide-slate-800/80">
              {allRows.length > 0 ? (
                allRows.map(({seg, sourceLabel}) => {
                  const isSegSelected =
                    selectedSegmentId === seg.id || compositeSegmentIds.has(seg.id);
                  const isSegDimmed = hasActiveHighlight && !isSegSelected;
                  return (
                    <Tooltip key={seg.id}>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            selectSegment(seg.id);
                          }}
                          className={`flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/60 ${
                            isSegDimmed ? 'opacity-25' : 'opacity-100'
                          } ${selectedSegmentId === seg.id ? 'bg-blue-50/70 dark:bg-sky-950/50' : ''}`}
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <span
                              className="h-3.5 w-2.5 shrink-0 rounded-[2px]"
                              style={{
                                backgroundColor: seg.fillColor,
                                border: `1px solid ${seg.borderColor}`,
                              }}
                            />
                            <span className="min-w-0 truncate font-mono text-[12px] font-medium text-slate-900 dark:text-slate-100">
                              {seg.fieldKey}
                            </span>
                          </div>
                          <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
                            {sourceLabel}
                          </span>
                        </button>
                      </TooltipTrigger>
                      <TooltipContent>
                        {seg.name} ({seg.fieldKey}: {seg.fieldType}) · 点击追踪
                      </TooltipContent>
                    </Tooltip>
                  );
                })
              ) : (
                <div className="px-2.5 py-2 text-[11px] text-slate-400">暂无引入字段</div>
              )}
            </div>
          </div>
        );
      }

      const isThisCompositeSelected = selectedCompositeSinkId === node.id;

      return (
        <div
          className="pointer-events-auto rounded-[8px] p-[3px]"
          style={{
            width: TABLE_WIDTH + 14,
            border: `${D_FRAME_THICKNESS}px solid ${D_FRAME_COLOR}`,
            backgroundColor: 'transparent',
          }}
          onPointerDown={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (upstreamComputeNode) {
                selectComposite(upstreamComputeNode.id, node.id);
              } else {
                selectNode(node.id);
              }
            }}
            className="flex w-full cursor-pointer items-center justify-between rounded-[4px] px-3 py-2.5 text-left text-white transition-all hover:brightness-110"
            style={{
              backgroundColor: C_FRAME_COLOR,
              border: `1.5px solid ${isThisCompositeSelected ? '#ffffff' : C_INNER_BORDER}`,
              boxShadow: isThisCompositeSelected
                ? '0 0 0 2px rgba(158, 59, 43, 0.35)'
                : undefined,
            }}
          >
            <div className="min-w-0 space-y-0.5">
              <div className="truncate font-mono text-[12px] font-semibold">
                {upstreamComputeNode
                  ? `${name} ← ${upstreamComputeNode.name}（统一输出封装）`
                  : `${name}（独立输出边界）`}
              </div>
              <div className="truncate text-[11px] text-white/85 tabular-nums">
                {upstreamComputeNode
                  ? `承接上游体量 ${evalData.totalOutputLength} · 点击查看汇入链路`
                  : `直接承接 ${evalData.incomingSegments.length} 字段 · 总体量 ${evalData.totalOutputLength}`}
              </div>
            </div>
          </button>
        </div>
      );
    }

    // Proportional colored bars mode ('bars')
    if (role === 'source') {
      const segs = evalData.ownSegments;
      if (segs.length === 0) return null;
      const barHeight = segs.length > 1 ? MULTI_BAR_HEIGHT : SINGLE_BAR_HEIGHT;
      const visibleSegs = expandAllBars ? segs : segs.slice(0, MAX_VISIBLE_SOURCE_BARS);
      const hiddenCount = Math.max(0, segs.length - MAX_VISIBLE_SOURCE_BARS);

      return (
        <div
          className={`bp-scroll pointer-events-auto flex max-h-[188px] flex-col overflow-y-auto overscroll-contain ${
            attachSide === 'left' ? 'items-end' : 'items-start'
          }`}
          style={{gap: MULTI_BAR_GAP}}
          onPointerDown={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          {visibleSegs.map((seg) => {
            const isSegSelected =
              selectedSegmentId === seg.id || compositeSegmentIds.has(seg.id);
            const isSegDimmed = hasActiveHighlight && !isSegSelected;
            const barWidth = Math.max(46, Math.round(seg.length));
            return (
              <Tooltip key={seg.id}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      selectSegment(seg.id);
                    }}
                    className={`flex shrink-0 cursor-pointer select-none items-center justify-center rounded-[4px] transition-opacity duration-150 ${
                      isSegDimmed ? 'opacity-20' : 'opacity-100 hover:brightness-105'
                    }`}
                    style={{
                      width: barWidth,
                      height: barHeight,
                      backgroundColor: seg.fillColor,
                      border: `1.5px solid ${
                        selectedSegmentId === seg.id
                          ? themeMode === 'dark'
                            ? '#ffffff'
                            : '#0f172a'
                          : seg.borderColor
                      }`,
                      boxShadow:
                        selectedSegmentId === seg.id
                          ? `0 0 0 3px ${seg.fillColor}44`
                          : '0 1px 2px rgba(15, 23, 42, 0.1)',
                    }}
                    aria-label={`信息段 ${seg.name}`}
                  >
                    <span className="max-w-full truncate px-1.5 font-mono text-[11px] font-semibold text-white/95">
                      {seg.shortLabel}
                    </span>
                  </button>
                </TooltipTrigger>
                <TooltipContent>
                  {seg.name} ({seg.fieldKey}: {seg.fieldType}) · 体量 {seg.length}
                </TooltipContent>
              </Tooltip>
            );
          })}
          {hiddenCount > 0 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setExpandAllBars((v) => !v);
              }}
              className="cursor-pointer rounded border border-slate-300 bg-white px-2 py-0.5 font-mono text-[11px] font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {expandAllBars ? '收起多余字段' : `+${hiddenCount} 更多字段`}
            </button>
          )}
        </div>
      );
    }

    if (role === 'compute') {
      const {
        ownWidth,
        segHeight,
        totalWidth,
        totalHeight,
        visibleIncoming,
        visualIncomingWidths,
        overflowCount,
      } = computeCompositeBoxMetrics(evalData);
      const ownSegs = evalData.ownSegments;
      const isCompositeMode = selectedCompositeSinkId !== null;

      return (
        <div
          className="pointer-events-auto flex select-none items-stretch justify-between overflow-hidden rounded-[5px] bg-white/95 dark:bg-[#111a27]/95"
          style={{
            width: totalWidth,
            height: totalHeight,
            border: `${C_FRAME_THICKNESS}px solid ${C_FRAME_COLOR}`,
            boxSizing: 'border-box',
          }}
          aria-label={`${name} 的复合信息柱`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          {ownSegs.length > 0 ? (
            <div className="flex shrink-0 items-stretch" style={{width: ownWidth}}>
              {ownSegs.map((ownSeg, sIdx) => (
                <Tooltip key={ownSeg.id}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        selectSegment(ownSeg.id);
                      }}
                      className={`flex shrink-0 cursor-pointer items-center justify-center transition-opacity ${
                        hasActiveHighlight && !isCompositeMode && selectedSegmentId !== ownSeg.id
                          ? 'opacity-35'
                          : 'opacity-100 hover:brightness-110'
                      }`}
                      style={{
                        width: Math.max(36, Math.round(ownSeg.length)),
                        backgroundColor: sIdx === 0 ? C_FRAME_COLOR : ownSeg.fillColor,
                        borderRight:
                          sIdx < ownSegs.length - 1 ? '1px solid rgba(255,255,255,0.28)' : undefined,
                        boxShadow:
                          selectedSegmentId === ownSeg.id ? 'inset 0 0 0 2px #ffffff' : undefined,
                      }}
                    >
                      <span className="max-w-full truncate px-1 font-mono text-[12px] font-semibold text-white/95">
                        {ownSeg.shortLabel}
                      </span>
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>
                    {ownSeg.name} ({ownSeg.fieldKey}) · 点击追踪
                  </TooltipContent>
                </Tooltip>
              ))}
            </div>
          ) : (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                selectNode(node.id);
              }}
              className="flex shrink-0 cursor-pointer items-center justify-center hover:brightness-110"
              style={{width: ownWidth, backgroundColor: C_FRAME_COLOR}}
            >
              <span className="max-w-full truncate px-1 font-mono text-[12px] font-semibold text-white/95">
                {name}
              </span>
            </button>
          )}

          <div
            className="flex flex-1 items-center justify-end"
            style={{
              paddingTop: C_PADDING_Y,
              paddingBottom: C_PADDING_Y,
              paddingRight: C_PADDING_RIGHT,
              paddingLeft: C_INNER_GAP,
            }}
          >
            {overflowCount > 0 && (
              <span
                className="mr-1 flex shrink-0 items-center justify-center rounded-[2px] border border-slate-300 bg-slate-100 px-1 font-mono text-[10px] font-semibold text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                style={{height: segHeight}}
              >
                +{overflowCount}
              </span>
            )}
            {visibleIncoming.map((seg, idx) => {
              const isSegSelected =
                selectedSegmentId === seg.id || compositeSegmentIds.has(seg.id);
              const isSegDimmed = hasActiveHighlight && !isSegSelected;
              return (
                <Tooltip key={seg.id}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        selectSegment(seg.id);
                      }}
                      className={`flex shrink-0 cursor-pointer items-center justify-center transition-opacity duration-150 ${
                        isSegDimmed ? 'opacity-20' : 'opacity-100 hover:brightness-110'
                      }`}
                      style={{
                        width: visualIncomingWidths[idx],
                        height: segHeight,
                        backgroundColor: seg.fillColor,
                        border: `1px solid ${
                          selectedSegmentId === seg.id
                            ? themeMode === 'dark'
                              ? '#ffffff'
                              : '#0f172a'
                            : seg.borderColor
                        }`,
                        borderRadius:
                          idx === 0 && visibleIncoming.length === 1
                            ? '2px'
                            : idx === 0
                              ? '2px 0 0 2px'
                              : idx === visibleIncoming.length - 1
                                ? '0 2px 2px 0'
                                : '0',
                        boxShadow:
                          selectedSegmentId === seg.id ? 'inset 0 0 0 1.5px #ffffff' : undefined,
                        boxSizing: 'border-box',
                      }}
                    >
                      <span className="max-w-full truncate px-1 font-mono text-[11px] font-semibold text-white/95">
                        {seg.shortLabel}
                      </span>
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>
                    {seg.name} · 体量 {seg.length}（点击追踪完整链路）
                  </TooltipContent>
                </Tooltip>
              );
            })}
          </div>
        </div>
      );
    }

    const outerPadding = D_FRAME_THICKNESS + D_FRAME_GAP;
    const innerWidth = upstreamComputeMetrics
      ? upstreamComputeMetrics.totalWidth
      : Math.max(120, Math.round(evalData.totalOutputLength || 120) + 20);
    const innerHeight = upstreamComputeMetrics ? upstreamComputeMetrics.totalHeight : 50;
    const totalWidth = innerWidth + outerPadding * 2;
    const totalHeight = innerHeight + outerPadding * 2;
    const computeLabel = upstreamComputeNode ? upstreamComputeNode.name : `${name} · 独立输出`;
    const isThisCompositeSelected = selectedCompositeSinkId === node.id;

    return (
      <div
        className="pointer-events-auto flex select-none items-center justify-center rounded-[8px]"
        style={{
          width: totalWidth,
          height: totalHeight,
          padding: D_FRAME_GAP,
          border: `${D_FRAME_THICKNESS}px solid ${D_FRAME_COLOR}`,
          backgroundColor: 'transparent',
          boxSizing: 'border-box',
        }}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (upstreamComputeNode) {
                  selectComposite(upstreamComputeNode.id, node.id);
                } else {
                  selectNode(node.id);
                }
              }}
              className="flex cursor-pointer items-center justify-center rounded-[4px] transition-all duration-150 hover:brightness-110"
              style={{
                width: innerWidth,
                height: innerHeight,
                backgroundColor: C_FRAME_COLOR,
                border: `1.5px solid ${isThisCompositeSelected ? '#ffffff' : C_INNER_BORDER}`,
                boxShadow: isThisCompositeSelected
                  ? '0 0 0 3px rgba(158, 59, 43, 0.38)'
                  : undefined,
                boxSizing: 'border-box',
              }}
            >
              <span className="max-w-full truncate px-2 font-mono text-[12px] font-semibold text-white/95">
                {computeLabel}
              </span>
            </button>
          </TooltipTrigger>
          <TooltipContent>
            {upstreamComputeNode
              ? `点击追踪完整复合输出 ${upstreamComputeNode.name} 的汇聚与封装链路`
              : `独立结束边界 ${name}（接收 ${evalData.incomingSegments.length} 字段 · 体量 ${evalData.totalOutputLength}）`}
          </TooltipContent>
        </Tooltip>
      </div>
    );
  };

  const attachmentNode = renderAttachmentContent();

  return (
    <div
      ref={(el) => registerOverlayEl(node.id, el)}
      className={`group pointer-events-none absolute select-none ${
        isDimmed ? 'opacity-20' : 'opacity-100'
      }`}
      style={{
        left: overrideX ?? node.x,
        top: overrideY ?? node.y,
        width,
        height,
        transform: 'translate(-50%, -50%)',
      }}
    >
      {/* 4-side interactive connection port handles with 24x24px ergonomic hit area */}
      {(
        [
          {pos: 'top', style: {top: 0, left: '50%', transform: 'translate(-50%, -50%)'}},
          {pos: 'right', style: {right: 0, top: '50%', transform: 'translate(50%, -50%)'}},
          {pos: 'bottom', style: {bottom: 0, left: '50%', transform: 'translate(-50%, 50%)'}},
          {pos: 'left', style: {left: 0, top: '50%', transform: 'translate(-50%, -50%)'}},
        ] as const
      ).map((port) => {
        const portActiveTone =
          connectHoverKind === 'duplicate'
            ? 'opacity-100 scale-125 bg-rose-600 ring-4 ring-rose-500/35 dark:bg-rose-500'
            : connectHoverKind === 'self_loop' ||
                connectHoverKind === 'cycle_feedback' ||
                connectHoverKind === 'sink_feedback'
              ? 'opacity-100 scale-125 bg-amber-500 ring-4 ring-amber-400/40 dark:bg-amber-400'
              : connectHoverKind === 'forward'
                ? 'opacity-100 scale-125 bg-blue-600 ring-4 ring-blue-500/35 dark:bg-sky-400 dark:ring-sky-400/40'
                : isSelected
                  ? 'opacity-90 bg-blue-600 dark:bg-sky-400'
                  : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 bg-blue-600 dark:bg-sky-400';

        return (
          <button
            key={port.pos}
            type="button"
            onPointerDown={(e) => {
              e.stopPropagation();
              onStartPortConnect(node.id, e.clientX, e.clientY);
            }}
            className="pointer-events-auto group/port absolute flex h-6 w-6 cursor-crosshair items-center justify-center rounded-full"
            style={port.style}
            title="拖拽或点击连线到目标节点"
            aria-label={`从 ${name}（${port.pos}）拉出连线`}
          >
            <span
              className={`h-2.5 w-2.5 rounded-full border border-white transition-all duration-100 group-hover/port:scale-125 dark:border-slate-900 ${portActiveTone}`}
            />
          </button>
        );
      })}

      {/* Diagnostic error/warning tag */}
      {nodeDiagnostics.length > 0 && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                selectNode(node.id);
              }}
              className={`pointer-events-auto absolute -top-2.5 -left-2.5 flex h-5 items-center justify-center rounded px-1.5 font-mono text-[10px] font-bold text-white shadow-xs ${
                hasNodeError ? 'bg-rose-600' : 'bg-amber-600'
              }`}
            >
              {hasNodeError ? 'ERR' : 'WARN'}
            </button>
          </TooltipTrigger>
          <TooltipContent>
            {nodeDiagnostics.map((d) => `${d.title}: ${d.detail}`).join(' | ')}
          </TooltipContent>
        </Tooltip>
      )}

      {/* Trace sequence step number */}
      {stepOrder !== undefined && (
        <span
          className="pointer-events-none absolute -top-2.5 -right-2.5 flex h-5 min-w-5 items-center justify-center rounded-full px-1 font-mono text-[11px] font-bold text-white shadow-xs"
          style={{backgroundColor: activeAccentColor}}
        >
          {stepOrder}
        </span>
      )}

      {/* Optional top/bottom label */}
      {isVerticalLabelOnly && (
        <div
          className="pointer-events-none absolute max-w-[172px] text-center font-mono text-[14px] font-semibold tracking-tight leading-snug break-words whitespace-normal"
          style={{
            ...(labelSide === 'top' ? {bottom: height + 12} : {top: height + 12}),
            left: '50%',
            transform: 'translateX(-50%)',
            color: labelColor,
          }}
        >
          {name}
        </div>
      )}

      {/* Collision-free horizontal Flexbox chain (w-max prevents flex squeeze against 84px node box) */}
      <div
        className={`pointer-events-none absolute top-1/2 flex w-max -translate-y-1/2 items-center gap-3.5 ${
          attachSide === 'left' ? 'flex-row' : 'flex-row-reverse'
        }`}
        style={attachSide === 'left' ? {right: width + 10} : {left: width + 10}}
      >
        {attachSide === 'left' ? (
          <>
            {attachmentNode}
            {!isVerticalLabelOnly && (
              <div className="pointer-events-auto flex shrink-0 items-center gap-2">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        selectNode(node.id);
                      }}
                      className="max-w-[168px] cursor-pointer text-right font-mono text-[14px] font-semibold tracking-tight leading-snug break-words whitespace-normal hover:underline"
                      style={{color: labelColor}}
                    >
                      {name}
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>{node.subtitle ? `${name} · ${node.subtitle}（点击检查节点）` : `${name}（点击检查节点）`}</TooltipContent>
                </Tooltip>
                <span
                  className="inline-block h-px w-2.5 shrink-0 bg-slate-400 dark:bg-slate-500"
                  aria-hidden="true"
                />
              </div>
            )}
          </>
        ) : (
          <>
            {attachmentNode}
            {!isVerticalLabelOnly && (
              <div className="pointer-events-auto flex shrink-0 items-center gap-2">
                <span
                  className="inline-block h-px w-2.5 shrink-0 bg-slate-400 dark:bg-slate-500"
                  aria-hidden="true"
                />
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        selectNode(node.id);
                      }}
                      className="max-w-[168px] cursor-pointer text-left font-mono text-[14px] font-semibold tracking-tight leading-snug break-words whitespace-normal hover:underline"
                      style={{color: labelColor}}
                    >
                      {name}
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>{node.subtitle ? `${name} · ${node.subtitle}（点击检查节点）` : `${name}（点击检查节点）`}</TooltipContent>
                </Tooltip>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
});

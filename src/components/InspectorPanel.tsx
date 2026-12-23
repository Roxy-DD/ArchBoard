import {useEffect, useMemo, useRef, useState} from 'react';
import {useVirtualizer} from '@tanstack/react-virtual';
import {
  AlertTriangle,
  AlignHorizontalJustifyCenter,
  AlignVerticalJustifyCenter,
  ArrowRight,
  Box,
  Circle,
  Columns3,
  Diamond,
  Eye,
  Filter,
  GitBranch,
  GitCommitHorizontal,
  LocateFixed,
  Maximize2,
  OctagonAlert,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  RotateCcw,
  Rows3,
  Spline,
  Square,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import {toast} from 'sonner';
import {collectGroupSubtreeIds} from '../engine/infoFlowAlgebra';
import {useArchStore} from '../store/useArchStore';
import type {
  CanvasEdge,
  CanvasGroup,
  CanvasNode,
  CompositeProvenanceTrace,
  GraphDiagnostic,
  InfoSegment,
  LifecycleTrace,
  NodeEvaluation,
  NodeRole,
} from '../types/canvas';

interface InspectorPanelProps {
  selectedNode: CanvasNode | null;
  selectedNodeIds?: string[];
  selectedGroup?: CanvasGroup | null;
  selectedEdge: CanvasEdge | null;
  nodeEvaluation: NodeEvaluation | null;
  nodeEvaluations?: Record<string, NodeEvaluation>;
  selectedTrace: LifecycleTrace | null;
  selectedCompositeTrace: CompositeProvenanceTrace | null;
  diagnostics?: GraphDiagnostic[];
  traceMainlineStraightened?: boolean;
}

const ROLE_LABELS: Record<CanvasNode['role'], {name: string; symbol: string; desc: string}> = {
  source: {
    name: '产生节点',
    symbol: '○ 圆形',
    desc: '信息的出生点，可独立产生多条不同类型或属性的信息段。',
  },
  compute: {
    name: '中继计算节点',
    symbol: '◇ 菱形',
    desc: '汇聚并加工上游信息段，可伴生新的衍生信息量并向下游传递。',
  },
  sink: {
    name: '结束节点',
    symbol: '□ 方形',
    desc: '信息的最终封装与终止边界，不产生新的衍生信息；可触发下一轮状态回环。',
  },
};

const ACTION_LABELS: Record<string, {label: string; tone: string}> = {
  birth: {label: '诞生', tone: 'text-purple-700 dark:text-purple-400'},
  process: {label: '中继处理', tone: 'text-amber-700 dark:text-amber-400'},
  terminate: {label: '封装结束', tone: 'text-emerald-700 dark:text-emerald-400'},
  cycle_reentry: {label: '状态回环重入', tone: 'text-rose-700 dark:text-rose-400'},
};

const SEGMENT_PALETTE = [
  {fill: '#0284c7', border: '#0369a1', name: '天蓝'},
  {fill: '#0d9488', border: '#115e59', name: '青绿'},
  {fill: '#d97706', border: '#b45309', name: '琥珀'},
  {fill: '#db2777', border: '#9d174d', name: '玫红'},
  {fill: '#4f46e5', border: '#3730a3', name: '靛蓝'},
  {fill: '#059669', border: '#047857', name: '翠绿'},
];

function VirtualSegmentList({
  segments,
  badgeText,
  allowDelete,
  onTrace,
  onDelete,
}: {
  segments: InfoSegment[];
  badgeText: string;
  allowDelete?: boolean;
  onTrace: (id: string) => void;
  onDelete?: (id: string) => void;
}) {
  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: segments.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 52,
    overscan: 5,
  });

  if (segments.length <= 12) {
    return (
      <div className="space-y-1.5">
        {segments.map((seg) => (
          <div
            key={seg.id}
            className="flex items-center gap-1.5 rounded-md border border-slate-200 transition-colors hover:bg-slate-50 dark:border-slate-700/80 dark:hover:bg-slate-800/50"
          >
            <button
              type="button"
              onClick={() => onTrace(seg.id)}
              className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-3 px-3 py-2 text-left"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  className="h-3.5 w-3.5 shrink-0 rounded-[3px]"
                  style={{backgroundColor: seg.fillColor, border: `1px solid ${seg.borderColor}`}}
                />
                <div className="min-w-0">
                  <div className="truncate text-[13px] font-medium text-slate-900 dark:text-slate-100">
                    {seg.name}
                  </div>
                  <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                    <span className="font-mono">{seg.fieldKey}</span> · {badgeText} · 体量{' '}
                    <span className="font-mono tabular-nums">{seg.length}</span>
                  </div>
                </div>
              </div>
              <span className="shrink-0 text-[11px] font-medium text-blue-600 dark:text-sky-400 whitespace-nowrap">
                追踪 →
              </span>
            </button>
            {allowDelete && onDelete && (
              <button
                type="button"
                onClick={() => onDelete(seg.id)}
                className="mr-1.5 flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/50 dark:hover:text-rose-400"
                title={`删除字段 ${seg.name}`}
                aria-label={`删除字段 ${seg.name}`}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div ref={parentRef} className="bp-scroll max-h-60 overflow-y-auto pr-1">
      <div
        style={{
          height: `${virtualizer.getTotalSize()}px`,
          position: 'relative',
          width: '100%',
        }}
      >
        {virtualizer.getVirtualItems().map((vRow) => {
          const seg = segments[vRow.index];
          return (
            <div
              key={seg.id}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                height: `${vRow.size - 4}px`,
                transform: `translateY(${vRow.start}px)`,
              }}
              className="flex items-center gap-1.5 rounded-md border border-slate-200 transition-colors hover:bg-slate-50 dark:border-slate-700/80 dark:hover:bg-slate-800/50"
            >
              <button
                type="button"
                onClick={() => onTrace(seg.id)}
                className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-3 px-3 py-1.5 text-left"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    className="h-3.5 w-3.5 shrink-0 rounded-[3px]"
                    style={{
                      backgroundColor: seg.fillColor,
                      border: `1px solid ${seg.borderColor}`,
                    }}
                  />
                  <div className="min-w-0">
                    <div className="truncate text-[12px] font-medium text-slate-900 dark:text-slate-100">
                      {seg.name}
                    </div>
                    <div className="truncate font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                      {seg.fieldKey} · {seg.length}
                    </div>
                  </div>
                </div>
                <span className="shrink-0 text-[11px] font-medium text-blue-600 dark:text-sky-400 whitespace-nowrap">
                  追踪 →
                </span>
              </button>
              {allowDelete && onDelete && (
                <button
                  type="button"
                  onClick={() => onDelete(seg.id)}
                  className="mr-1.5 flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/50 dark:hover:text-rose-400"
                  title={`删除字段 ${seg.name}`}
                  aria-label={`删除字段 ${seg.name}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function InspectorPanel({
  selectedNode,
  selectedNodeIds = [],
  selectedGroup = null,
  selectedEdge,
  nodeEvaluation,
  nodeEvaluations = {},
  selectedTrace,
  selectedCompositeTrace,
  diagnostics = [],
  traceMainlineStraightened = false,
}: InspectorPanelProps) {
  const nodes = useArchStore((s) => s.nodes);
  const edges = useArchStore((s) => s.edges);
  const segments = useArchStore((s) => s.segments);
  const groups = useArchStore((s) => s.groups);
  const traceIsolation = useArchStore((s) => s.traceIsolation);
  const isInspectorCollapsed = useArchStore((s) => s.isInspectorCollapsed);
  const pendingSinkConvertNodeId = useArchStore((s) => s.pendingSinkConvertNodeId);

  const clearSelection = useArchStore((s) => s.clearSelection);
  const selectSegment = useArchStore((s) => s.selectSegment);
  const selectNode = useArchStore((s) => s.selectNode);
  const selectGroup = useArchStore((s) => s.selectGroup);
  const updateNode = useArchStore((s) => s.updateNode);
  const convertNodeRole = useArchStore((s) => s.convertNodeRole);
  const deleteNode = useArchStore((s) => s.deleteNode);
  const deleteNodes = useArchStore((s) => s.deleteNodes);
  const alignSelectedNodes = useArchStore((s) => s.alignSelectedNodes);
  const distributeSelectedNodes = useArchStore((s) => s.distributeSelectedNodes);
  const updateEdge = useArchStore((s) => s.updateEdge);
  const deleteEdge = useArchStore((s) => s.deleteEdge);
  const selectEdge = useArchStore((s) => s.selectEdge);
  const addSegment = useArchStore((s) => s.addSegment);
  const deleteSegment = useArchStore((s) => s.deleteSegment);
  const toggleFeedbackLoop = useArchStore((s) => s.toggleFeedbackLoop);
  const addGroup = useArchStore((s) => s.addGroup);
  const updateGroup = useArchStore((s) => s.updateGroup);
  const toggleGroupCollapsed = useArchStore((s) => s.toggleGroupCollapsed);
  const collapseAllGroups = useArchStore((s) => s.collapseAllGroups);
  const deleteGroup = useArchStore((s) => s.deleteGroup);
  const setTraceIsolation = useArchStore((s) => s.setTraceIsolation);
  const setConnectingFromNodeId = useArchStore((s) => s.setConnectingFromNodeId);
  const requestFocusNodes = useArchStore((s) => s.requestFocusNodes);
  const applyDiagnosticFix = useArchStore((s) => s.applyDiagnosticFix);
  const setInspectorCollapsed = useArchStore((s) => s.setInspectorCollapsed);
  const setPendingSinkConvertNodeId = useArchStore((s) => s.setPendingSinkConvertNodeId);

  const [newSegName, setNewSegName] = useState('');
  const [newSegKey, setNewSegKey] = useState('');
  const [newSegLength, setNewSegLength] = useState(88);
  const [colorIdx, setColorIdx] = useState(0);
  const [edgeFilterQuery, setEdgeFilterQuery] = useState('');
  const [multiGroupTitle, setMultiGroupTitle] = useState('');

  const multiSelectionKey = selectedNodeIds.join(',');
  useEffect(() => {
    setNewSegName('');
    setNewSegKey('');
    setEdgeFilterQuery('');
    setMultiGroupTitle('');
  }, [selectedNode?.id, selectedEdge?.id, selectedGroup?.id, multiSelectionKey]);

  // Upstream reachable segments from the edge source node (pinned at top of interception list)
  const upstreamSegments = useMemo(() => {
    if (!selectedEdge) return [];
    const srcEval = nodeEvaluations[selectedEdge.sourceId];
    if (!srcEval) return [];
    const seen = new Set<string>();
    const list: InfoSegment[] = [];
    for (const seg of [...srcEval.ownSegments, ...srcEval.incomingSegments]) {
      if (!seen.has(seg.id)) {
        seen.add(seg.id);
        list.push(seg);
      }
    }
    return list;
  }, [selectedEdge, nodeEvaluations]);

  // Effective blocked segment IDs (supports new blacklist `blockedSegmentIds` & seamless migration of legacy `allowedSegmentIds`)
  const effectiveBlockedSet = useMemo(() => {
    if (!selectedEdge) return new Set<string>();
    if (selectedEdge.blockedSegmentIds && selectedEdge.blockedSegmentIds.length > 0) {
      return new Set(selectedEdge.blockedSegmentIds);
    }
    if (selectedEdge.allowedSegmentIds && selectedEdge.allowedSegmentIds.length > 0) {
      const allowed = new Set(selectedEdge.allowedSegmentIds);
      return new Set(upstreamSegments.filter((s) => !allowed.has(s.id)).map((s) => s.id));
    }
    return new Set<string>();
  }, [selectedEdge, upstreamSegments]);

  const edgeRouteGroups = useMemo(() => {
    const q = edgeFilterQuery.trim().toLowerCase();
    const upstreamIds = new Set(upstreamSegments.map((s) => s.id));
    const matchQuery = (seg: InfoSegment) =>
      !q || seg.name.toLowerCase().includes(q) || seg.fieldKey.toLowerCase().includes(q);

    const upstreamList = upstreamSegments.filter(matchQuery).slice(0, 80);
    const extraList: InfoSegment[] = [];
    for (const seg of segments) {
      if (upstreamIds.has(seg.id)) continue;
      if (effectiveBlockedSet.has(seg.id) || (q && matchQuery(seg))) {
        extraList.push(seg);
        if (extraList.length >= 40) break;
      }
    }
    return {upstreamList, extraList};
  }, [upstreamSegments, segments, effectiveBlockedSet, edgeFilterQuery]);

  const isMultiNodeSelection = selectedNodeIds.length > 1;
  const multiSelectedNodes = useMemo(
    () => (isMultiNodeSelection ? nodes.filter((n) => selectedNodeIds.includes(n.id)) : []),
    [isMultiNodeSelection, nodes, selectedNodeIds]
  );

  const invalidParentIds = useMemo(() => {
    if (!selectedGroup) return new Set<string>();
    return collectGroupSubtreeIds(selectedGroup.id, groups).groupIds;
  }, [selectedGroup, groups]);

  const isProxyEdge = Boolean(selectedEdge?.id.startsWith('proxy-'));
  const bundledSourceEdges = useMemo(() => {
    if (!isProxyEdge || !selectedEdge) return [];
    const ids = new Set(selectedEdge.collapsedSourceEdgeIds ?? []);
    return edges.filter((e) => ids.has(e.id));
  }, [isProxyEdge, selectedEdge, edges]);

  if (
    !selectedNode &&
    !isMultiNodeSelection &&
    !selectedGroup &&
    !selectedEdge &&
    !selectedTrace &&
    !selectedCompositeTrace
  ) {
    return null;
  }

  const sinkNode = nodes.length <= 20 ? nodes.find((n) => n.role === 'sink') : undefined;
  const firstSource = nodes.length <= 20 ? nodes.find((n) => n.role === 'source') : undefined;
  const computeNode = nodes.length <= 20 ? nodes.find((n) => n.role === 'compute') : undefined;

  const hasSinkToSourceLoop =
    sinkNode &&
    firstSource &&
    edges.some((e) => e.sourceId === sinkNode.id && e.targetId === firstSource.id);

  const hasComputeSelfLoop =
    computeNode &&
    edges.some((e) => e.sourceId === computeNode.id && e.targetId === computeNode.id);

  const normEdgeSourceId = selectedEdge?.sourceId.startsWith('group-proxy-')
    ? selectedEdge.sourceId.slice('group-proxy-'.length)
    : selectedEdge?.sourceId;
  const normEdgeTargetId = selectedEdge?.targetId.startsWith('group-proxy-')
    ? selectedEdge.targetId.slice('group-proxy-'.length)
    : selectedEdge?.targetId;

  const edgeSourceNode = selectedEdge
    ? nodes.find((n) => n.id === normEdgeSourceId) ??
      groups.find((g) => g.id === normEdgeSourceId)
    : undefined;
  const edgeTargetNode = selectedEdge
    ? nodes.find((n) => n.id === normEdgeTargetId) ??
      groups.find((g) => g.id === normEdgeTargetId)
    : undefined;

  const edgeSourceLabel =
    edgeSourceNode && 'name' in edgeSourceNode
      ? edgeSourceNode.name
      : edgeSourceNode && 'title' in edgeSourceNode
        ? `[域] ${edgeSourceNode.title}`
        : '?';
  const edgeTargetLabel =
    edgeTargetNode && 'name' in edgeTargetNode
      ? edgeTargetNode.name
      : edgeTargetNode && 'title' in edgeTargetNode
        ? `[域] ${edgeTargetNode.title}`
        : '?';

  const selectedEdgeDiags = selectedEdge
    ? diagnostics.filter((d) => d.edgeIds.includes(selectedEdge.id))
    : [];
  const selectedNodeDiags = selectedNode
    ? diagnostics.filter((d) => d.nodeIds.includes(selectedNode.id))
    : [];
  const selectedGroupDiags = selectedGroup
    ? diagnostics.filter((d) => d.groupIds?.includes(selectedGroup.id))
    : [];

  const collapsedSummary = selectedCompositeTrace
    ? {
        dot: '#9e3b2b',
        label: `复合溯源 · ${selectedCompositeTrace.computeNode.name}`,
      }
    : selectedTrace
      ? {
          dot: selectedTrace.segment.fillColor,
          label: `追踪中 · ${selectedTrace.segment.name}`,
        }
      : selectedEdge
        ? {
            dot: selectedEdge.isFeedback ? '#d97706' : '#2563eb',
            label: `连线 · ${edgeSourceLabel} → ${edgeTargetLabel}`,
          }
        : selectedGroup
          ? {
              dot: '#64748b',
              label: `域 · ${selectedGroup.title}`,
            }
          : isMultiNodeSelection
            ? {
                dot: '#2563eb',
                label: `已选 ${multiSelectedNodes.length} 个节点`,
              }
            : selectedNode
              ? {
                  dot: '#0f172a',
                  label: `节点 · ${selectedNode.name}`,
                }
              : null;

  if (isInspectorCollapsed && collapsedSummary) {
    return (
      <div
        className="pointer-events-auto absolute right-3 top-16 z-20 flex max-w-[280px] items-center gap-2 rounded-lg border border-slate-300 bg-white/95 px-2.5 py-2 shadow-sm backdrop-blur-sm md:right-4 dark:border-slate-700 dark:bg-[#111a27]/95"
        aria-label="已收起的检视面板入口"
      >
        <span
          className="h-2.5 w-2.5 shrink-0 rounded-[2px]"
          style={{backgroundColor: collapsedSummary.dot}}
        />
        <span className="min-w-0 flex-1 truncate text-[12px] font-semibold text-slate-900 dark:text-slate-100">
          {collapsedSummary.label}
        </span>
        <button
          type="button"
          onClick={() => setInspectorCollapsed(false)}
          className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 text-[11px] font-medium text-slate-800 transition-colors hover:bg-slate-100 whitespace-nowrap dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
          title="重新展开检视面板"
        >
          <PanelRightOpen className="h-3.5 w-3.5" />
          展开
        </button>
        <button
          type="button"
          onClick={clearSelection}
          className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-slate-800 dark:hover:text-white"
          title={selectedTrace || selectedCompositeTrace ? '结束追踪并关闭' : '取消选中'}
          aria-label="关闭检查器并退出当前高亮"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    );
  }

  return (
    <aside
      className="pointer-events-auto absolute inset-x-3 bottom-3 top-auto z-25 flex max-h-[52vh] flex-col overflow-hidden rounded-xl border border-slate-300 bg-white/95 shadow-lg backdrop-blur-sm md:inset-x-auto md:right-4 md:top-16 md:bottom-4 md:z-20 md:max-h-none md:w-[360px] md:rounded-lg md:shadow-sm dark:border-slate-700 dark:bg-[#111a27]/95"
      aria-label="架构属性与生命周期检查器"
    >
      {/* Mobile bottom-sheet visual drag indicator */}
      <div className="flex justify-center pt-2 md:hidden" aria-hidden="true">
        <span className="h-1 w-9 rounded-full bg-slate-300 dark:bg-slate-700" />
      </div>
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-700/80">
        <div className="min-w-0 flex-1">
          {selectedCompositeTrace ? (
            <>
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                结束封装溯源 · {selectedCompositeTrace.sinkNode.name} ←{' '}
                {selectedCompositeTrace.computeNode.name}
              </div>
              <div className="flex items-center gap-2 truncate text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                <span
                  className="inline-block h-3 w-3 shrink-0 rounded-[2px]"
                  style={{backgroundColor: '#9e3b2b'}}
                />
                <span className="truncate">
                  复合输出 {selectedCompositeTrace.computeNode.name}（完整封装）
                </span>
              </div>
            </>
          ) : selectedTrace ? (
            <>
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                信息段生命周期追踪
              </div>
              <div className="flex items-center gap-2 truncate text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                <span
                  className="inline-block h-3 w-3 shrink-0 rounded-[2px]"
                  style={{backgroundColor: selectedTrace.segment.fillColor}}
                />
                <span className="truncate">{selectedTrace.segment.name}</span>
              </div>
            </>
          ) : selectedEdge ? (
            <>
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                {isProxyEdge
                  ? '折叠域边界聚合连线'
                  : selectedEdge.isAbstractDomainFlow
                    ? '跨子域抽象数据流连线'
                    : selectedEdge.isFeedback
                      ? '虚线状态反馈边'
                      : '实线前向数据流边'}
              </div>
              <div className="truncate font-mono text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                {edgeSourceLabel} {selectedEdge.isFeedback ? '⤏' : '→'} {edgeTargetLabel}
              </div>
            </>
          ) : selectedGroup ? (
            <>
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                C4 嵌套子系统域
              </div>
              <div className="truncate text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                {selectedGroup.title}
              </div>
            </>
          ) : isMultiNodeSelection ? (
            <>
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                多选图元批量操作
              </div>
              <div className="truncate text-[15px] font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                已选中 {multiSelectedNodes.length} 个节点
              </div>
            </>
          ) : selectedNode ? (
            <>
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                {ROLE_LABELS[selectedNode.role].symbol} · {ROLE_LABELS[selectedNode.role].name}
              </div>
              <div className="truncate text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                节点 {selectedNode.name}
                {selectedNode.subtitle ? (
                  <span className="ml-2 text-[12px] font-normal text-slate-500 dark:text-slate-400">
                    {selectedNode.subtitle}
                  </span>
                ) : null}
              </div>
            </>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => setInspectorCollapsed(true)}
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
            aria-label="收起检视面板"
            title="收起面板（保留画布高亮与追踪视野）"
          >
            <PanelRightClose className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={clearSelection}
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
            aria-label="关闭检查器"
            title="关闭并取消当前选中/追踪"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Scrollable body */}
      <div className="bp-scroll flex-1 space-y-5 overflow-y-auto px-4 py-4">
        {traceMainlineStraightened && (selectedTrace || selectedCompositeTrace) && (
          <div className="rounded-md border border-blue-200 bg-blue-50/70 px-3 py-2 text-[11px] leading-relaxed text-blue-900 dark:border-sky-900/60 dark:bg-sky-950/40 dark:text-sky-200">
            已按路径优先级临时拉直前向主线，并将侧枝与反馈回环重新理顺排布；退出追踪后将自动平滑恢复原图纸坐标。
          </div>
        )}

        {/* Composite output trace view */}
        {selectedCompositeTrace && (
          <>
            <p className="text-[12px] leading-relaxed text-slate-600 dark:text-slate-400">
              你在结束节点 <strong>{selectedCompositeTrace.sinkNode.name}</strong>{' '}
              中点选了对外统一封装的 <strong>{selectedCompositeTrace.computeNode.name}</strong>
              。图纸已按各上游字段的专属颜色，高亮展示完整汇入链路：
            </p>

            <div className="space-y-1.5 rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-slate-700/80 dark:bg-[#0d1520]">
              <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                <span>封装总公式</span>
                <span>
                  总体量{' '}
                  <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {selectedCompositeTrace.totalLength}
                  </strong>
                </span>
              </div>
              <div className="break-words font-mono text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                {selectedCompositeTrace.sinkNode.name} = End({selectedCompositeTrace.formula})
              </div>
              {selectedCompositeTrace.hasCycle && (
                <div className="pt-1 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                  含跨周期反馈回环（虚线+空心环珠标示下一轮触发路径）
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => requestFocusNodes(selectedCompositeTrace.visitedNodeIds, 1.15)}
                className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <Maximize2 className="h-3.5 w-3.5" />
                全览整条链路
              </button>
              <button
                type="button"
                onClick={() => setTraceIsolation(!traceIsolation)}
                className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[12px] font-medium transition-colors whitespace-nowrap ${
                  traceIsolation
                    ? 'border-blue-600 bg-blue-50 text-blue-700 dark:border-sky-500 dark:bg-sky-950/60 dark:text-sky-300'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                <Eye className="h-3.5 w-3.5" />
                {traceIsolation ? '恢复全图背景' : '仅看此链路子图'}
              </button>
            </div>

            {selectedCompositeTrace.ownSegments.length > 0 && (
              <div className="space-y-2">
                <div className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                  {selectedCompositeTrace.computeNode.name} 自身独立衍生（
                  {selectedCompositeTrace.ownSegments.length}）
                </div>
                <VirtualSegmentList
                  segments={selectedCompositeTrace.ownSegments}
                  badgeText={`${selectedCompositeTrace.computeNode.name} 自身衍生`}
                  onTrace={selectSegment}
                />
              </div>
            )}

            <div className="space-y-2">
              <div className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                上游汇入并涵盖的字段（{selectedCompositeTrace.incomingSegments.length}）
              </div>
              <VirtualSegmentList
                segments={selectedCompositeTrace.incomingSegments}
                badgeText="上游汇入"
                onTrace={selectSegment}
              />
            </div>
          </>
        )}

        {/* Single segment trace view */}
        {!selectedCompositeTrace && selectedTrace && (
          <>
            <div className="space-y-1.5 border-b border-slate-100 pb-4 dark:border-slate-800">
              <div className="flex items-center justify-between text-[12px] text-slate-600 dark:text-slate-400">
                <span>信息体量</span>
                <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {selectedTrace.segment.length}
                </span>
              </div>
              <div className="flex items-center justify-between text-[12px] text-slate-600 dark:text-slate-400">
                <span>状态机收敛性</span>
                <span className="font-medium text-slate-900 dark:text-slate-100">
                  {selectedTrace.hasCycle
                    ? `检测到回环（${selectedTrace.steps.length} 步有界终止）`
                    : `无环前向收敛（${selectedTrace.steps.length} 步完成）`}
                </span>
              </div>
              <div className="flex items-center justify-between text-[12px] text-slate-600 dark:text-slate-400">
                <span>是否到达结束边界</span>
                <span className="font-medium text-slate-900 dark:text-slate-100">
                  {selectedTrace.reachesSink ? '是（已封装结束）' : '否（仅停留在上游）'}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => requestFocusNodes(selectedTrace.visitedNodeIds, 1.15)}
                className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <Maximize2 className="h-3.5 w-3.5" />
                全览整条链路
              </button>
              <button
                type="button"
                onClick={() => setTraceIsolation(!traceIsolation)}
                className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[12px] font-medium transition-colors whitespace-nowrap ${
                  traceIsolation
                    ? 'border-blue-600 bg-blue-50 text-blue-700 dark:border-sky-500 dark:bg-sky-950/60 dark:text-sky-300'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                <Eye className="h-3.5 w-3.5" />
                {traceIsolation ? '恢复全图背景' : '仅看此链路子图'}
              </button>
            </div>

            <div className="space-y-2.5">
              <div className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                完整生命周期状态序列
              </div>
              <ol className="space-y-2">
                {selectedTrace.steps.map((step) => {
                  const meta = ACTION_LABELS[step.action] ?? {
                    label: step.action,
                    tone: 'text-slate-700 dark:text-slate-300',
                  };
                  return (
                    <li
                      key={`${step.stepIndex}-${step.nodeId}`}
                      className="rounded-md border border-slate-200 bg-slate-50/60 px-3 py-2.5 dark:border-slate-700/80 dark:bg-[#0d1520]"
                    >
                      <div className="flex items-center justify-between gap-2 text-[12px]">
                        <button
                          type="button"
                          onClick={() => requestFocusNodes([step.nodeId], 1.25)}
                          className="inline-flex cursor-pointer items-center gap-1 font-mono font-semibold text-slate-900 hover:text-blue-600 dark:text-slate-100 dark:hover:text-sky-400"
                        >
                          <LocateFixed className="h-3 w-3 text-slate-400" />
                          <span>
                            步骤 {step.stepIndex + 1} · {step.nodeName}
                          </span>
                        </button>
                        <span className={`shrink-0 text-[11px] font-semibold ${meta.tone}`}>
                          {meta.label}
                        </span>
                      </div>
                      <p className="mt-1 text-[12px] leading-relaxed text-slate-600 dark:text-slate-400">
                        {step.detail}
                      </p>
                    </li>
                  );
                })}
              </ol>
            </div>
          </>
        )}

        {/* Collapsed Proxy Edge read-only summary */}
        {!selectedCompositeTrace && !selectedTrace && selectedEdge && isProxyEdge && (
          <div className="space-y-4">
            <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5 text-[12px] leading-relaxed text-slate-600 dark:border-slate-700/80 dark:bg-[#0d1520] dark:text-slate-300">
              此连线为子系统域折叠后自动聚合并显示的代理边界边，共合并{' '}
              <strong className="font-mono text-slate-900 dark:text-white">
                {bundledSourceEdges.length || selectedEdge.collapsedSourceEdgeIds?.length || 1}
              </strong>{' '}
              条底层连线。
            </div>

            <button
              type="button"
              onClick={() => collapseAllGroups(false)}
              className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-2 text-[12px] font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
            >
              <Box className="h-3.5 w-3.5" />
              展开全部子域以编辑底层连线
            </button>

            {bundledSourceEdges.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                  聚合的底层连线（{bundledSourceEdges.length}）
                </div>
                <div className="space-y-1.5">
                  {bundledSourceEdges.map((be) => {
                    const bSrc =
                      nodes.find((n) => n.id === be.sourceId)?.name ??
                      groups.find((g) => g.id === be.sourceId)?.title ??
                      be.sourceId;
                    const bDst =
                      nodes.find((n) => n.id === be.targetId)?.name ??
                      groups.find((g) => g.id === be.targetId)?.title ??
                      be.targetId;
                    return (
                      <button
                        key={be.id}
                        type="button"
                        onClick={() => {
                          collapseAllGroups(false);
                          selectEdge(be.id);
                        }}
                        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border border-slate-200 bg-white px-3 py-2 text-left text-[12px] hover:border-blue-500 hover:bg-slate-50 dark:border-slate-700/80 dark:bg-[#0d1520] dark:hover:bg-slate-800/60"
                      >
                        <span className="truncate font-mono font-medium text-slate-900 dark:text-slate-100">
                          {bSrc} {be.isFeedback ? '⤏' : '→'} {bDst}
                        </span>
                        <span className="shrink-0 text-[11px] text-blue-600 dark:text-sky-400">
                          展开定位 →
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Edge inspection & per-edge Field Routing Filter */}
        {!selectedCompositeTrace && !selectedTrace && selectedEdge && !isProxyEdge && (
          <>
            {selectedEdgeDiags.length > 0 && (
              <div className="space-y-2">
                {selectedEdgeDiags.map((d) => (
                  <div
                    key={d.id}
                    className={`space-y-1.5 rounded-md border px-3 py-2.5 text-[12px] ${
                      d.severity === 'error'
                        ? 'border-rose-200 bg-rose-50/80 text-rose-950 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200'
                        : 'border-amber-200 bg-amber-50/80 text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-semibold">
                      {d.severity === 'error' ? (
                        <OctagonAlert className="h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
                      ) : (
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                      )}
                      <span>{d.title}</span>
                    </div>
                    <p className="text-[11px] leading-relaxed opacity-90">{d.detail}</p>
                    {d.fixAction && (
                      <button
                        type="button"
                        onClick={() => {
                          applyDiagnosticFix(d.fixAction!.kind, d.fixAction!.edgeId);
                          toast.success(`已修复：${d.fixAction!.label}`);
                        }}
                        className="inline-flex cursor-pointer items-center gap-1 rounded bg-rose-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-rose-700"
                      >
                        <Wrench className="h-3 w-3" />
                        {d.fixAction.label}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-2">
              <div className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                边语义分类
              </div>
              <div className="grid grid-cols-2 gap-1.5 rounded-lg bg-slate-100 p-1 dark:bg-[#0d1520]">
                <button
                  type="button"
                  onClick={() => updateEdge(selectedEdge.id, {isFeedback: false})}
                  disabled={selectedEdge.sourceId === selectedEdge.targetId}
                  className={`cursor-pointer rounded-md px-2.5 py-1.5 text-[12px] font-medium transition-colors ${
                    !selectedEdge.isFeedback
                      ? 'bg-white text-slate-950 shadow-xs dark:bg-slate-800 dark:text-white'
                      : 'text-slate-600 hover:text-slate-950 disabled:cursor-not-allowed disabled:opacity-40 dark:text-slate-400 dark:hover:text-white'
                  }`}
                >
                  实线 · 前向数据流
                </button>
                <button
                  type="button"
                  onClick={() => updateEdge(selectedEdge.id, {isFeedback: true})}
                  className={`cursor-pointer rounded-md px-2.5 py-1.5 text-[12px] font-medium transition-colors ${
                    selectedEdge.isFeedback
                      ? 'bg-white text-amber-800 shadow-xs dark:bg-slate-800 dark:text-amber-400'
                      : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
                  }`}
                >
                  虚线 · 反馈回环
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                边标注说明
              </label>
              <input
                type="text"
                value={selectedEdge.label ?? ''}
                onChange={(e) => updateEdge(selectedEdge.id, {label: e.target.value})}
                placeholder="例如：跨周期反馈 / 主链路"
                className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[13px] text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-[#0d1520] dark:text-slate-100 dark:focus:border-sky-400"
              />
            </div>

            <div className="space-y-2.5 border-t border-slate-200 pt-4 dark:border-slate-800">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                  <Filter className="h-3.5 w-3.5 text-slate-500" />
                  字段拦截过滤（{effectiveBlockedSet.size > 0 ? `已拦截 ${effectiveBlockedSet.size}` : '全放行'}）
                </span>
                {effectiveBlockedSet.size > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      updateEdge(selectedEdge.id, {
                        blockedSegmentIds: undefined,
                        allowedSegmentIds: undefined,
                      })
                    }
                    className="cursor-pointer text-[11px] font-medium text-blue-600 hover:underline whitespace-nowrap shrink-0 dark:text-sky-400"
                  >
                    清空拦截（全部放行）
                  </button>
                )}
              </div>

              <div className="rounded-md border border-slate-200 bg-slate-50/80 px-2.5 py-2 text-[11px] leading-relaxed text-slate-600 dark:border-slate-700/80 dark:bg-[#0d1520] dark:text-slate-400">
                <strong className="font-semibold text-slate-800 dark:text-slate-200">
                  全不勾选 = 放行上游全部字段；
                </strong>
                勾选某字段 = <strong className="font-semibold text-rose-700 dark:text-rose-400">拦截该字段</strong>，禁止其沿此连线传入下游。
              </div>

              {segments.length > 8 && (
                <input
                  type="text"
                  value={edgeFilterQuery}
                  onChange={(e) => setEdgeFilterQuery(e.target.value)}
                  placeholder="搜索需要拦截的字段名或 fieldKey..."
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[12px] text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-[#0d1520] dark:text-slate-100"
                />
              )}

              <div className="bp-scroll max-h-60 space-y-2 overflow-y-auto pr-0.5">
                {edgeRouteGroups.upstreamList.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      上游节点可达字段（{edgeRouteGroups.upstreamList.length}）
                    </div>
                    {edgeRouteGroups.upstreamList.map((seg) => {
                      const isBlocked = effectiveBlockedSet.has(seg.id);
                      return (
                        <label
                          key={seg.id}
                          className={`flex cursor-pointer items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-[12px] transition-colors ${
                            isBlocked
                              ? 'border-rose-300 bg-rose-50/70 dark:border-rose-900/70 dark:bg-rose-950/35'
                              : 'border-slate-200 hover:bg-slate-50 dark:border-slate-700/80 dark:hover:bg-slate-800/50'
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <input
                              type="checkbox"
                              checked={isBlocked}
                              onChange={(e) => {
                                const nextSet = new Set(effectiveBlockedSet);
                                if (e.target.checked) nextSet.add(seg.id);
                                else nextSet.delete(seg.id);
                                const nextArr = [...nextSet];
                                updateEdge(selectedEdge.id, {
                                  blockedSegmentIds: nextArr.length > 0 ? nextArr : undefined,
                                  allowedSegmentIds: undefined,
                                });
                              }}
                              className="accent-rose-600 dark:accent-rose-400"
                            />
                            <span
                              className="h-3 w-3 shrink-0 rounded-[2px]"
                              style={{backgroundColor: seg.fillColor}}
                            />
                            <span className="truncate font-medium text-slate-900 dark:text-slate-100">
                              {seg.name}
                            </span>
                          </span>
                          <span className="flex shrink-0 items-center gap-2">
                            <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                              {seg.fieldKey}
                            </span>
                            <span
                              className={`text-[10.5px] font-semibold ${
                                isBlocked
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : 'text-emerald-700 dark:text-emerald-400'
                              }`}
                            >
                              {isBlocked ? '拦截' : '放行'}
                            </span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}

                {edgeRouteGroups.upstreamList.length === 0 && (
                  <div className="rounded-md border border-dashed border-slate-200 px-3 py-2 text-[11.5px] text-slate-500 dark:border-slate-700 dark:text-slate-400">
                    当前源节点暂无上游可达字段；可先为源节点添加字段或连通前序链路。
                  </div>
                )}

                {edgeRouteGroups.extraList.length > 0 && (
                  <div className="space-y-1 pt-1">
                    <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      其他非当前上游字段（{edgeRouteGroups.extraList.length}）
                    </div>
                    {edgeRouteGroups.extraList.map((seg) => {
                      const isBlocked = effectiveBlockedSet.has(seg.id);
                      return (
                        <label
                          key={seg.id}
                          className="flex cursor-pointer items-center justify-between gap-2 rounded-md border border-slate-200 px-2.5 py-1.5 text-[12px] opacity-85 hover:bg-slate-50 dark:border-slate-700/80 dark:hover:bg-slate-800/50"
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <input
                              type="checkbox"
                              checked={isBlocked}
                              onChange={(e) => {
                                const nextSet = new Set(effectiveBlockedSet);
                                if (e.target.checked) nextSet.add(seg.id);
                                else nextSet.delete(seg.id);
                                const nextArr = [...nextSet];
                                updateEdge(selectedEdge.id, {
                                  blockedSegmentIds: nextArr.length > 0 ? nextArr : undefined,
                                  allowedSegmentIds: undefined,
                                });
                              }}
                              className="accent-rose-600 dark:accent-rose-400"
                            />
                            <span
                              className="h-3 w-3 shrink-0 rounded-[2px]"
                              style={{backgroundColor: seg.fillColor}}
                            />
                            <span className="truncate font-medium text-slate-900 dark:text-slate-100">
                              {seg.name}
                            </span>
                          </span>
                          <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                            {seg.fieldKey}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {(selectedEdge.sourceAnchorAngle !== undefined ||
              selectedEdge.targetAnchorAngle !== undefined ||
              (selectedEdge.controlPoints && selectedEdge.controlPoints.length > 0)) && (
              <div className="flex items-center justify-between rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-[12px] dark:border-slate-700/80 dark:bg-[#0d1520]">
                <span className="flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                  <Spline className="h-3.5 w-3.5 text-blue-600 dark:text-sky-400" />
                  已自定义
                  {selectedEdge.sourceAnchorAngle !== undefined ||
                  selectedEdge.targetAnchorAngle !== undefined
                    ? '节点连接点'
                    : ''}
                  {(selectedEdge.sourceAnchorAngle !== undefined ||
                    selectedEdge.targetAnchorAngle !== undefined) &&
                  selectedEdge.controlPoints &&
                  selectedEdge.controlPoints.length > 0
                    ? '与'
                    : ''}
                  {selectedEdge.controlPoints && selectedEdge.controlPoints.length > 0
                    ? `${selectedEdge.controlPoints.length} 个弯折点`
                    : ''}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    updateEdge(selectedEdge.id, {
                      controlPoints: undefined,
                      sourceAnchorAngle: undefined,
                      targetAnchorAngle: undefined,
                    })
                  }
                  className="cursor-pointer text-[11px] font-medium text-blue-600 hover:underline dark:text-sky-400"
                >
                  恢复自动附着
                </button>
              </div>
            )}

            <div className="border-t border-slate-200 pt-4 dark:border-slate-800">
              <button
                type="button"
                onClick={() => deleteEdge(selectedEdge.id)}
                className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-rose-200 bg-rose-50/70 px-3 py-2 text-[12px] font-medium text-rose-700 transition-colors hover:bg-rose-100 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300 dark:hover:bg-rose-950/70"
              >
                <Trash2 className="h-3.5 w-3.5" />
                删除该连线
              </button>
            </div>
          </>
        )}

        {/* Group / Domain view */}
        {!selectedCompositeTrace && !selectedTrace && !selectedEdge && selectedGroup && (
          <>
            {selectedGroupDiags.length > 0 && (
              <div className="space-y-2">
                {selectedGroupDiags.map((d) => (
                  <div
                    key={d.id}
                    className={`space-y-1 rounded-md border px-3 py-2 text-[12px] ${
                      d.severity === 'error'
                        ? 'border-rose-200 bg-rose-50/80 text-rose-950 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200'
                        : 'border-amber-200 bg-amber-50/80 text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-semibold">
                      {d.severity === 'error' ? (
                        <OctagonAlert className="h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
                      ) : (
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                      )}
                      <span>{d.title}</span>
                    </div>
                    <p className="text-[11px] leading-relaxed opacity-90">{d.detail}</p>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                子系统域名称
              </label>
              <input
                type="text"
                value={selectedGroup.title}
                onChange={(e) => updateGroup(selectedGroup.id, {title: e.target.value})}
                className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[13px] font-semibold text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-[#0d1520] dark:text-slate-100 dark:focus:border-sky-400"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                嵌套父域（层级归属）
              </label>
              <select
                value={selectedGroup.parentGroupId ?? ''}
                onChange={(e) =>
                  updateGroup(selectedGroup.id, {
                    parentGroupId: e.target.value ? e.target.value : null,
                  })
                }
                className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[12px] text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-[#0d1520] dark:text-slate-100"
              >
                <option value="">顶级域（无父级域）</option>
                {groups
                  .filter((g) => !invalidParentIds.has(g.id))
                  .map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.title}
                    </option>
                  ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => toggleGroupCollapsed(selectedGroup.id)}
                className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <Box className="h-3.5 w-3.5" />
                {selectedGroup.collapsed ? '展开该域' : '折叠为黑盒'}
              </button>
              <button
                type="button"
                onClick={() => setConnectingFromNodeId(`group-proxy-${selectedGroup.id}`)}
                className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <GitCommitHorizontal className="h-3.5 w-3.5" />
                从域拉出连线
              </button>
            </div>

            <div className="space-y-2 border-t border-slate-200 pt-4 dark:border-slate-800">
              <div className="flex items-center justify-between text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                <span>直属节点成员 ({selectedGroup.nodeIds.length})</span>
                {selectedGroup.nodeIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => requestFocusNodes(selectedGroup.nodeIds, 1.05)}
                    className="cursor-pointer text-[11px] font-medium text-blue-600 hover:underline dark:text-sky-400"
                  >
                    聚焦域内图元
                  </button>
                )}
              </div>
              <div className="bp-scroll max-h-56 space-y-1 overflow-y-auto">
                {nodes.map((n) => {
                  const inGrp = selectedGroup.nodeIds.includes(n.id);
                  return (
                    <div
                      key={n.id}
                      className="flex items-center justify-between rounded border border-slate-200 px-2.5 py-1.5 text-[12px] dark:border-slate-700/80"
                    >
                      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                        <input
                          type="checkbox"
                          checked={inGrp}
                          onChange={(e) => {
                            const nextIds = e.target.checked
                              ? [...selectedGroup.nodeIds, n.id]
                              : selectedGroup.nodeIds.filter((id) => id !== n.id);
                            updateGroup(selectedGroup.id, {nodeIds: nextIds});
                          }}
                          className="accent-slate-900 dark:accent-sky-400"
                        />
                        <span className="truncate font-mono font-medium text-slate-900 dark:text-slate-100">
                          {n.name}
                        </span>
                      </label>
                      <button
                        type="button"
                        onClick={() => selectNode(n.id)}
                        className="shrink-0 cursor-pointer text-[11px] text-slate-500 hover:text-blue-600 dark:text-slate-400 dark:hover:text-sky-400"
                      >
                        检查
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="border-t border-slate-200 pt-4 dark:border-slate-800">
              <button
                type="button"
                onClick={() => deleteGroup(selectedGroup.id)}
                className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-rose-200 bg-rose-50/70 px-3 py-2 text-[12px] font-medium text-rose-700 transition-colors hover:bg-rose-100 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300 dark:hover:bg-rose-950/70"
              >
                <Trash2 className="h-3.5 w-3.5" />
                取消该子系统域边界（保留内部节点）
              </button>
            </div>
          </>
        )}

        {/* Multi-node selection view */}
        {!selectedCompositeTrace &&
          !selectedTrace &&
          !selectedEdge &&
          !selectedGroup &&
          isMultiNodeSelection && (
            <>
              <div className="space-y-2">
                <div className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                  空间对齐与等距排布
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => alignSelectedNodes('y')}
                    className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                  >
                    <AlignHorizontalJustifyCenter className="h-3.5 w-3.5" />
                    水平对齐
                  </button>
                  <button
                    type="button"
                    onClick={() => alignSelectedNodes('x')}
                    className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                  >
                    <AlignVerticalJustifyCenter className="h-3.5 w-3.5" />
                    垂直对齐
                  </button>
                  <button
                    type="button"
                    onClick={() => distributeSelectedNodes('x')}
                    className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                  >
                    <Columns3 className="h-3.5 w-3.5" />
                    水平等距
                  </button>
                  <button
                    type="button"
                    onClick={() => distributeSelectedNodes('y')}
                    className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                  >
                    <Rows3 className="h-3.5 w-3.5" />
                    垂直等距
                  </button>
                </div>
              </div>

              <div className="space-y-2 border-t border-slate-200 pt-4 dark:border-slate-800">
                <div className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                  将选中节点归并成子系统域
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={multiGroupTitle}
                    onChange={(e) => setMultiGroupTitle(e.target.value)}
                    placeholder="输入新子域名称..."
                    className="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[12px] text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-[#0d1520] dark:text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const gid = addGroup(
                        multiGroupTitle.trim() || '新建子系统域',
                        selectedNodeIds
                      );
                      setMultiGroupTitle('');
                      selectGroup(gid);
                      toast.success(`已成域：包含 ${selectedNodeIds.length} 个节点`);
                    }}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md bg-slate-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-slate-800 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                  >
                    <Box className="h-3.5 w-3.5" />
                    成域
                  </button>
                </div>
              </div>

              <div className="space-y-1.5 border-t border-slate-200 pt-4 dark:border-slate-800">
                <div className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                  已选节点列表
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {multiSelectedNodes.map((n) => (
                    <button
                      key={n.id}
                      type="button"
                      onClick={() => selectNode(n.id)}
                      className="cursor-pointer rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] font-medium text-slate-800 hover:border-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                    >
                      {n.name}
                    </button>
                  ))}
                </div>
              </div>

              <div className="border-t border-slate-200 pt-4 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => deleteNodes(selectedNodeIds)}
                  className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-rose-200 bg-rose-50/70 px-3 py-2 text-[12px] font-medium text-rose-700 transition-colors hover:bg-rose-100 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300 dark:hover:bg-rose-950/70"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  批量删除选中的 {multiSelectedNodes.length} 个节点
                </button>
              </div>
            </>
          )}

        {/* Node view */}
        {!selectedCompositeTrace &&
          !selectedTrace &&
          !selectedEdge &&
          !selectedGroup &&
          !isMultiNodeSelection &&
          selectedNode &&
          nodeEvaluation && (
            <>
              {selectedNodeDiags.length > 0 && (
                <div className="space-y-2">
                  {selectedNodeDiags.map((d) => (
                    <div
                      key={d.id}
                      className={`space-y-1 rounded-md border px-3 py-2 text-[12px] ${
                        d.severity === 'error'
                          ? 'border-rose-200 bg-rose-50/80 text-rose-950 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200'
                          : 'border-amber-200 bg-amber-50/80 text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 font-semibold">
                        {d.severity === 'error' ? (
                          <OctagonAlert className="h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
                        ) : (
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                        )}
                        <span>{d.title}</span>
                      </div>
                      <p className="text-[11px] leading-relaxed opacity-90">{d.detail}</p>
                    </div>
                  ))}
                </div>
              )}

              <p className="text-[12px] leading-relaxed text-slate-600 dark:text-slate-400">
                {ROLE_LABELS[selectedNode.role].desc}
              </p>

              {/* Three-Role Node Conversion */}
              <div className="space-y-2">
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  节点类型转换（切换后自动切换几何形状并重算信息流）
                </div>
                <div className="grid grid-cols-3 gap-1.5 rounded-lg bg-slate-100 p-1 dark:bg-[#0d1520]">
                  {(
                    [
                      {role: 'source' as NodeRole, label: '产生', Icon: Circle},
                      {role: 'compute' as NodeRole, label: '计算', Icon: Diamond},
                      {role: 'sink' as NodeRole, label: '结束', Icon: Square},
                    ] as const
                  ).map(({role, label, Icon}) => {
                    const active = selectedNode.role === role;
                    return (
                      <button
                        key={role}
                        type="button"
                        onClick={() => {
                          if (active) return;
                          if (role === 'sink' && nodeEvaluation.ownSegments.length > 0) {
                            setPendingSinkConvertNodeId(selectedNode.id);
                            return;
                          }
                          setPendingSinkConvertNodeId(null);
                          convertNodeRole(selectedNode.id, role);
                          toast.success(`已将节点「${selectedNode.name}」转换为${ROLE_LABELS[role].name}`);
                        }}
                        className={`inline-flex cursor-pointer items-center justify-center gap-1 rounded-md px-2 py-1.5 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                          active
                            ? 'bg-white text-slate-950 shadow-xs dark:bg-slate-800 dark:text-white'
                            : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
                        }`}
                      >
                        <Icon className="h-3 w-3 shrink-0" />
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>

                {pendingSinkConvertNodeId === selectedNode.id &&
                  selectedNode.role !== 'sink' &&
                  nodeEvaluation.ownSegments.length > 0 && (
                    <div className="space-y-2 rounded-md border border-rose-300 bg-rose-50/90 p-3 text-[12px] text-rose-950 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200">
                      <div className="font-semibold">
                        确认转为结束节点 (□)？
                      </div>
                      <p className="text-[11.5px] leading-relaxed opacity-90">
                        结束节点遵循零衍生边界公理，确认转换将清空当前节点自产的{' '}
                        <strong className="font-mono tabular-nums">
                          {nodeEvaluation.ownSegments.length}
                        </strong>{' '}
                        个字段，并自动清理相关连线过滤引用。
                      </p>
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setPendingSinkConvertNodeId(null)}
                          className="cursor-pointer rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            convertNodeRole(selectedNode.id, 'sink');
                            toast.success(`已清空自产字段并将「${selectedNode.name}」转为结束节点 □`);
                          }}
                          className="cursor-pointer rounded bg-rose-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-rose-700 whitespace-nowrap shrink-0"
                        >
                          确认清空并转换
                        </button>
                      </div>
                    </div>
                  )}
              </div>

              <div className="flex items-center justify-between gap-2 rounded-md border border-slate-200/80 bg-slate-50/70 px-3 py-2 text-[12px] dark:border-slate-800 dark:bg-[#0d1520]/80">
                <div className="min-w-0">
                  <div className="font-medium text-slate-700 dark:text-slate-200">
                    信息柱 / 字段表停靠侧
                  </div>
                  <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                    产生 ○ / 计算 ◇ / 结束 □ 节点均可手动切换
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1 rounded-md bg-slate-200/70 p-0.5 dark:bg-slate-800">
                  {(['left', 'right'] as const).map((side) => (
                    <button
                      key={side}
                      type="button"
                      onClick={() => {
                        const nextLabelSide =
                          selectedNode.labelSide === 'top' || selectedNode.labelSide === 'bottom'
                            ? selectedNode.labelSide
                            : side;
                        updateNode(selectedNode.id, {barSide: side, labelSide: nextLabelSide});
                      }}
                      className={`cursor-pointer rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        selectedNode.barSide === side
                          ? 'bg-white text-slate-950 shadow-xs dark:bg-slate-900 dark:text-white'
                          : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
                      }`}
                    >
                      {side === 'left' ? '左侧' : '右侧'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    节点标识
                  </label>
                  <input
                    type="text"
                    value={selectedNode.name}
                    onChange={(e) =>
                      updateNode(selectedNode.id, {name: e.target.value.slice(0, 48)})
                    }
                    className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-[13px] font-semibold text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-[#0d1520] dark:text-slate-100 dark:focus:border-sky-400"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    角色说明
                  </label>
                  <input
                    type="text"
                    value={selectedNode.subtitle ?? ''}
                    onChange={(e) => updateNode(selectedNode.id, {subtitle: e.target.value})}
                    className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[12px] text-slate-800 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-[#0d1520] dark:text-slate-100 dark:focus:border-sky-400"
                  />
                </div>
              </div>

              <div className="space-y-1.5 rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-slate-700/80 dark:bg-[#0d1520]">
                <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                  <span>节点代数表达式</span>
                  <span>
                    总输出体量{' '}
                    <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {nodeEvaluation.totalOutputLength}
                    </strong>
                  </span>
                </div>
                <div className="break-words font-mono text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                  {selectedNode.name} = {nodeEvaluation.formula}
                </div>
              </div>

              {selectedNode.role !== 'sink' && (
                <div className="space-y-2">
                  <div className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                    本节点产生的信息段（{nodeEvaluation.ownSegments.length}）
                  </div>
                  {nodeEvaluation.ownSegments.length > 0 ? (
                    <VirtualSegmentList
                      segments={nodeEvaluation.ownSegments}
                      badgeText="本节点诞生"
                      allowDelete
                      onTrace={selectSegment}
                      onDelete={deleteSegment}
                    />
                  ) : (
                    <div className="text-[12px] text-slate-500 dark:text-slate-400">
                      暂无独立产生的信息段。
                    </div>
                  )}
                </div>
              )}

              {selectedNode.role !== 'source' && (
                <div className="space-y-2">
                  <div className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                    {selectedNode.role === 'sink' ? '在此封装结束的信息段' : '上游流入并整合的信息段'}
                    （{nodeEvaluation.incomingSegments.length}）
                  </div>
                  {nodeEvaluation.incomingSegments.length > 0 ? (
                    <VirtualSegmentList
                      segments={nodeEvaluation.incomingSegments}
                      badgeText={selectedNode.role === 'sink' ? '终点封装' : '上游流经'}
                      onTrace={selectSegment}
                    />
                  ) : (
                    <div className="text-[12px] text-slate-500 dark:text-slate-400">
                      当前无上游流入信息段。
                    </div>
                  )}
                </div>
              )}

              {selectedNode.role !== 'sink' && (
                <div className="space-y-2.5 border-t border-slate-200 pt-4 dark:border-slate-800">
                  <div className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                    为节点 {selectedNode.name} 新增信息段
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={newSegName}
                      onChange={(e) => setNewSegName(e.target.value)}
                      placeholder="名称（如：英文流）"
                      className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[12px] text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-[#0d1520] dark:text-slate-100"
                    />
                    <input
                      type="text"
                      value={newSegKey}
                      onChange={(e) => setNewSegKey(e.target.value)}
                      placeholder="字段名 (如 en_text)"
                      className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-[12px] text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-[#0d1520] dark:text-slate-100"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-[12px] text-slate-600 dark:text-slate-400">
                      长度{' '}
                      <span className="font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
                        {newSegLength}
                      </span>
                    </label>
                    <input
                      type="range"
                      min={44}
                      max={180}
                      step={4}
                      value={newSegLength}
                      onChange={(e) => setNewSegLength(Number(e.target.value))}
                      className="w-40 accent-slate-900 dark:accent-sky-400"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      {SEGMENT_PALETTE.map((c, idx) => (
                        <button
                          key={c.fill}
                          type="button"
                          onClick={() => setColorIdx(idx)}
                          className={`h-5 w-5 cursor-pointer rounded-[4px] transition-transform ${
                            colorIdx === idx
                              ? 'scale-110 ring-2 ring-slate-900 ring-offset-1 dark:ring-white dark:ring-offset-slate-900'
                              : ''
                          }`}
                          style={{backgroundColor: c.fill}}
                          title={c.name}
                        />
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const trimmed =
                          newSegName.trim() || `分支${nodeEvaluation.ownSegments.length + 1}`;
                        addSegment(
                          selectedNode.id,
                          trimmed,
                          trimmed.slice(0, 4),
                          newSegLength,
                          colorIdx,
                          newSegKey
                        );
                        setNewSegName('');
                        setNewSegKey('');
                      }}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-slate-900 px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-slate-800 whitespace-nowrap dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      添加信息段
                    </button>
                  </div>
                </div>
              )}

              {groups.length > 0 && (
                <div className="space-y-2 border-t border-slate-200 pt-4 dark:border-slate-800">
                  <div className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                    所属子系统分组（支持黑盒折叠）
                  </div>
                  <div className="bp-scroll max-h-40 space-y-1.5 overflow-y-auto">
                    {groups
                      .filter((g) => g.nodeIds.includes(selectedNode.id) || groups.length <= 12)
                      .map((grp) => {
                        const isMember = grp.nodeIds.includes(selectedNode.id);
                        return (
                          <div
                            key={grp.id}
                            className="flex items-center justify-between gap-2 rounded-md border border-slate-200 px-2.5 py-1.5 text-[12px] dark:border-slate-700/80"
                          >
                            <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                              <input
                                type="checkbox"
                                checked={isMember}
                                onChange={(e) => {
                                  const nextIds = e.target.checked
                                    ? [...grp.nodeIds, selectedNode.id]
                                    : grp.nodeIds.filter((id) => id !== selectedNode.id);
                                  updateGroup(grp.id, {nodeIds: nextIds});
                                }}
                                className="accent-slate-900 dark:accent-sky-400"
                              />
                              <input
                                type="text"
                                value={grp.title}
                                onChange={(e) => updateGroup(grp.id, {title: e.target.value})}
                                className="min-w-0 flex-1 bg-transparent text-[12px] font-medium text-slate-800 focus:outline-none dark:text-slate-200"
                              />
                            </label>
                            <button
                              type="button"
                              onClick={() => toggleGroupCollapsed(grp.id)}
                              className="cursor-pointer rounded border border-slate-200 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap"
                              title="折叠或展开此子系统域"
                            >
                              <Box className="mr-0.5 inline h-2.5 w-2.5" />
                              {grp.collapsed ? '展开' : '折叠'}
                            </button>
                            <button
                              type="button"
                              onClick={() => deleteGroup(grp.id)}
                              className="cursor-pointer text-slate-400 hover:text-rose-600 dark:hover:text-rose-400"
                              title="删除该分组框"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        );
                      })}
                  </div>
                </div>
              )}

              {sinkNode && firstSource && computeNode && (
                <div className="space-y-2 border-t border-slate-200 pt-4 dark:border-slate-800">
                  <div className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                    状态机回环实验（验证有界追踪）
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        toggleFeedbackLoop(sinkNode.id, firstSource.id, '反馈回环')
                      }
                      className={`flex cursor-pointer items-center justify-between rounded-md border px-3 py-2 text-[12px] font-medium transition-colors ${
                        hasSinkToSourceLoop
                          ? 'border-amber-600 bg-amber-50 text-amber-900 dark:border-amber-500/70 dark:bg-amber-950/40 dark:text-amber-300'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'
                      }`}
                    >
                      <span className="flex items-center gap-1.5">
                        <RotateCcw className="h-3.5 w-3.5" />
                        结束 → 起点反馈 ({sinkNode.name} ⤏ {firstSource.name})
                      </span>
                      <span>{hasSinkToSourceLoop ? '已开启' : '开启'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        toggleFeedbackLoop(computeNode.id, computeNode.id, '计算自环')
                      }
                      className={`flex cursor-pointer items-center justify-between rounded-md border px-3 py-2 text-[12px] font-medium transition-colors ${
                        hasComputeSelfLoop
                          ? 'border-amber-600 bg-amber-50 text-amber-900 dark:border-amber-500/70 dark:bg-amber-950/40 dark:text-amber-300'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'
                      }`}
                    >
                      <span className="flex items-center gap-1.5">
                        <GitBranch className="h-3.5 w-3.5" />
                        计算节点自环 ({computeNode.name} ⤏ {computeNode.name})
                      </span>
                      <span>{hasComputeSelfLoop ? '已开启' : '开启'}</span>
                    </button>
                  </div>
                </div>
              )}

              <div className="border-t border-slate-200 pt-4 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => deleteNode(selectedNode.id)}
                  className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-rose-200 bg-rose-50/70 px-3 py-2 text-[12px] font-medium text-rose-700 transition-colors hover:bg-rose-100 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300 dark:hover:bg-rose-950/70"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  删除节点 {selectedNode.name}
                </button>
              </div>
            </>
          )}
      </div>

      {selectedTrace && (
        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-[#0d1520] dark:text-slate-400">
          <span>正在高亮完整生命周期链路</span>
          <button
            type="button"
            onClick={() => selectNode(selectedTrace.segment.originNodeId)}
            className="inline-flex cursor-pointer items-center gap-1 font-medium text-slate-900 hover:text-blue-600 dark:text-slate-200 dark:hover:text-sky-400"
          >
            查看起点节点 <ArrowRight className="h-3 w-3" />
          </button>
        </div>
      )}
      {selectedCompositeTrace && (
        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-[#0d1520] dark:text-slate-400">
          <span>正在高亮复合输出完整汇入链路</span>
          <button
            type="button"
            onClick={() => selectNode(selectedCompositeTrace.sinkNode.id)}
            className="inline-flex cursor-pointer items-center gap-1 font-medium text-slate-900 hover:text-blue-600 dark:text-slate-200 dark:hover:text-sky-400"
          >
            查看结束节点 <ArrowRight className="h-3 w-3" />
          </button>
        </div>
      )}
    </aside>
  );
}

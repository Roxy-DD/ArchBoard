import {useMemo, useState} from 'react';
import {
  AlertTriangle,
  BookOpenCheck,
  CheckCircle2,
  ExternalLink,
  LocateFixed,
  OctagonAlert,
  Wrench,
  X,
} from 'lucide-react';
import {toast} from 'sonner';
import {collectGroupSubtreeIds} from '../engine/infoFlowAlgebra';
import {computeLayoutAsync} from '../engine/workerClient';
import {buildProofTraceEntries} from '../formal/leanTheoremRefs';
import {useArchStore} from '../store/useArchStore';
import type {GraphDiagnostic, VerificationReport} from '../types/canvas';

interface DiagnosticsDrawerProps {
  report: VerificationReport;
}

export function DiagnosticsDrawer({report}: DiagnosticsDrawerProps) {
  const isDiagnosticsOpen = useArchStore((s) => s.isDiagnosticsOpen);
  const setDiagnosticsOpen = useArchStore((s) => s.setDiagnosticsOpen);
  const openFormalSpecAt = useArchStore((s) => s.openFormalSpecAt);
  const requestFocusNodes = useArchStore((s) => s.requestFocusNodes);
  const selectNode = useArchStore((s) => s.selectNode);
  const selectEdge = useArchStore((s) => s.selectEdge);
  const selectGroup = useArchStore((s) => s.selectGroup);
  const applyDiagnosticFix = useArchStore((s) => s.applyDiagnosticFix);
  const applyLayoutPositions = useArchStore((s) => s.applyLayoutPositions);
  const nodes = useArchStore((s) => s.nodes);
  const edges = useArchStore((s) => s.edges);
  const segments = useArchStore((s) => s.segments);
  const groups = useArchStore((s) => s.groups);
  const displayMode = useArchStore((s) => s.displayMode);

  const [filter, setFilter] = useState<'all' | 'error' | 'warning' | 'proof'>('all');

  const errors = useMemo(
    () => report.diagnostics.filter((d) => d.severity === 'error'),
    [report.diagnostics]
  );
  const warnings = useMemo(
    () => report.diagnostics.filter((d) => d.severity === 'warning'),
    [report.diagnostics]
  );

  const proofTrace = useMemo(() => buildProofTraceEntries(report), [report]);

  const visibleItems = useMemo(() => {
    if (filter === 'error') return errors;
    if (filter === 'warning') return warnings;
    return report.diagnostics;
  }, [filter, errors, warnings, report.diagnostics]);

  if (!isDiagnosticsOpen) return null;

  const handleLocateTarget = (
    nodeIds: string[],
    edgeIds: string[],
    groupIds?: string[]
  ) => {
    if (nodeIds.length > 0) {
      requestFocusNodes(nodeIds, 1.05);
    } else if (groupIds && groupIds.length > 0) {
      const subNodeIds: string[] = [];
      for (const gid of groupIds) {
        const sub = collectGroupSubtreeIds(gid, groups);
        subNodeIds.push(...sub.nodeIds);
      }
      if (subNodeIds.length > 0) {
        requestFocusNodes(subNodeIds, 0.95);
      }
    }
    if (edgeIds.length > 0) {
      selectEdge(edgeIds[0]);
    } else if (nodeIds.length > 0) {
      selectNode(nodeIds[0]);
    } else if (groupIds && groupIds.length > 0) {
      selectGroup(groupIds[0]);
    }
  };

  const handleLocate = (diag: GraphDiagnostic) => {
    handleLocateTarget(diag.nodeIds, diag.edgeIds, diag.groupIds);
  };

  const handleFix = async (diag: GraphDiagnostic) => {
    if (!diag.fixAction) return;
    if (diag.fixAction.kind === 'relayout_hierarchical') {
      try {
        const positions = await computeLayoutAsync(nodes, edges, groups, segments, displayMode);
        applyLayoutPositions(positions);
        toast.success(`已执行层级自动重排：${diag.fixAction.label}`);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '层级重排失败');
      }
      return;
    }
    applyDiagnosticFix(diag.fixAction.kind, diag.fixAction.edgeId);
    toast.success(`已执行自动修复：${diag.fixAction.label}`);
  };

  return (
    <section
      aria-label="架构诊断告警台"
      className="pointer-events-auto absolute bottom-11 left-16 z-20 flex max-h-[380px] w-[460px] max-w-[calc(100vw-5rem)] flex-col overflow-hidden rounded-lg border border-slate-300 bg-white/95 shadow-lg backdrop-blur-sm dark:border-slate-700 dark:bg-[#111a27]/95"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-3.5 py-2.5 dark:border-slate-700/80">
        <div className="flex items-center gap-2">
          {errors.length > 0 ? (
            <OctagonAlert className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
          ) : warnings.length > 0 ? (
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          ) : (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
          )}
          <span className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
            拓扑与语义诊断台
          </span>
          <span className="font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
            {errors.length} 错误 · {warnings.length} 警告
          </span>
        </div>

        <button
          type="button"
          onClick={() => setDiagnosticsOpen(false)}
          className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-white"
          aria-label="收起诊断台"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Filter Tabs */}
      <div className="flex items-center justify-between gap-1 border-b border-slate-200 bg-slate-50 px-3 py-1.5 dark:border-slate-800 dark:bg-[#0d1520]">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setFilter('all')}
            className={`cursor-pointer rounded px-2 py-0.5 text-[11px] font-medium whitespace-nowrap tabular-nums transition-colors ${
              filter === 'all'
                ? 'bg-white text-slate-950 shadow-xs dark:bg-slate-800 dark:text-white'
                : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
            }`}
          >
            全部 ({report.diagnostics.length})
          </button>
          <button
            type="button"
            onClick={() => setFilter('error')}
            className={`cursor-pointer rounded px-2 py-0.5 text-[11px] font-medium whitespace-nowrap tabular-nums transition-colors ${
              filter === 'error'
                ? 'bg-rose-600 text-white'
                : 'text-rose-700 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40'
            }`}
          >
            错误 ({errors.length})
          </button>
          <button
            type="button"
            onClick={() => setFilter('warning')}
            className={`cursor-pointer rounded px-2 py-0.5 text-[11px] font-medium whitespace-nowrap tabular-nums transition-colors ${
              filter === 'warning'
                ? 'bg-amber-600 text-white'
                : 'text-amber-700 hover:bg-amber-50 dark:text-amber-400 dark:hover:bg-amber-950/40'
            }`}
          >
            警告 ({warnings.length})
          </button>
        </div>

        <button
          type="button"
          onClick={() => setFilter('proof')}
          className={`inline-flex cursor-pointer items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium whitespace-nowrap tabular-nums transition-colors ${
            filter === 'proof'
              ? 'bg-slate-900 text-white shadow-xs dark:bg-sky-500 dark:text-slate-950'
              : proofTrace.violated.length > 0
                ? 'border border-rose-200 bg-rose-50/80 text-rose-700 hover:bg-rose-100 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300 dark:hover:bg-rose-950/70'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-950 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white'
          }`}
        >
          <BookOpenCheck className="h-3 w-3" />
          证明追踪 ({proofTrace.violated.length})
        </button>
      </div>

      {/* Content */}
      {filter === 'proof' ? (
        <div className="bp-scroll flex-1 divide-y divide-slate-200 overflow-y-auto dark:divide-slate-800/80">
          {/* Proof Trace Header Strip */}
          <div className="flex items-center justify-between gap-2 bg-slate-50/70 px-3.5 py-2 dark:bg-[#0d1520]/60">
            <div className="min-w-0">
              <div className="text-[11px] font-semibold text-slate-900 dark:text-slate-100">
                {proofTrace.violated.length > 0
                  ? `检测到违背 ${proofTrace.violated.length} 条 Lean 4 核心定理/公理`
                  : '全部 14 项 ValidGraph 公理与 16 条定理验证通过'}
              </div>
              <div className="truncate font-mono text-[10px] text-slate-500 dark:text-slate-400">
                InfoFlowCompleteSpec.lean · verifySpec g = true ↔ ValidGraph g
              </div>
            </div>
            <button
              type="button"
              onClick={() => openFormalSpecAt('verifySpec_iff_valid', 'lean4')}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              <ExternalLink className="h-3 w-3" />
              完整规格文档
            </button>
          </div>

          {proofTrace.violated.length > 0 ? (
            proofTrace.violated.map((item) => {
              const firstFixable = item.diagnostics.find((d) => Boolean(d.fixAction));
              return (
                <div key={item.key} className="space-y-1.5 px-3.5 py-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded bg-rose-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-rose-800 dark:bg-rose-950/70 dark:text-rose-300">
                          {item.theoremCode}
                        </span>
                        <span className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                          {item.title}
                        </span>
                        {item.diagnostics.length > 1 && (
                          <span className="font-mono text-[10px] text-rose-600 tabular-nums dark:text-rose-400">
                            ×{item.diagnostics.length} 处违例
                          </span>
                        )}
                      </div>
                      <div className="rounded border border-slate-200/80 bg-slate-50 px-2 py-1 font-mono text-[10px] text-slate-700 dark:border-slate-800 dark:bg-slate-900/70 dark:text-slate-300">
                        {item.axiomClause}
                      </div>
                    </div>
                  </div>

                  {item.diagnostics.length > 0 && (
                    <ul className="space-y-0.5 pl-1 text-[11px] leading-relaxed text-slate-600 dark:text-slate-400">
                      {item.diagnostics.slice(0, 2).map((d) => (
                        <li key={d.id} className="truncate">
                          <span className="font-mono text-[10px] text-slate-500 dark:text-slate-500">
                            [{d.code}]
                          </span>{' '}
                          {d.title}
                        </li>
                      ))}
                      {item.diagnostics.length > 2 && (
                        <li className="font-mono text-[10px] text-slate-500">
                          … 另有 {item.diagnostics.length - 2} 处同类违例
                        </li>
                      )}
                    </ul>
                  )}

                  <div className="flex flex-wrap items-center justify-end gap-1.5 pt-0.5">
                    {(item.nodeIds.length > 0 ||
                      item.edgeIds.length > 0 ||
                      item.groupIds.length > 0) && (
                      <button
                        type="button"
                        onClick={() =>
                          handleLocateTarget(item.nodeIds, item.edgeIds, item.groupIds)
                        }
                        className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                      >
                        <LocateFixed className="h-3 w-3" />
                        定位违例图元
                      </button>
                    )}
                    {firstFixable && item.diagnostics.length === 1 && (
                      <button
                        type="button"
                        onClick={() => void handleFix(firstFixable)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded bg-rose-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-rose-700 dark:bg-rose-500 dark:hover:bg-rose-400"
                      >
                        <Wrench className="h-3 w-3" />
                        {firstFixable.fixAction!.label}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => openFormalSpecAt(item.leanSymbol, 'lean4')}
                      className="inline-flex cursor-pointer items-center gap-1 rounded bg-slate-900 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-slate-800 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                    >
                      <ExternalLink className="h-3 w-3" />
                      跳转形式化定义 (L{item.lineNumber})
                    </button>
                  </div>
                </div>
              );
            })
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800/80">
              {proofTrace.coreSpecAnchors.map((anchor) => (
                <div
                  key={anchor.check?.id ?? anchor.theoremCode}
                  className="flex items-center justify-between gap-2 px-3.5 py-2"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                        {anchor.theoremCode}
                      </span>
                      <span className="truncate text-[11px] font-semibold text-slate-900 dark:text-slate-100">
                        {anchor.title}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[10px] text-slate-500 dark:text-slate-400">
                      {anchor.leanSymbol} · {anchor.axiomClause}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => openFormalSpecAt(anchor.leanSymbol, 'lean4')}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                  >
                    <ExternalLink className="h-3 w-3" />
                    L{anchor.lineNumber}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="bp-scroll flex-1 divide-y divide-slate-200 overflow-y-auto dark:divide-slate-800/80">
          {visibleItems.length === 0 ? (
            <div className="flex items-center justify-center gap-2 px-4 py-8 text-[12px] text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="h-4 w-4" />
              <span>当前过滤条件无告警，架构拓扑符合形式化公理。</span>
            </div>
          ) : (
            visibleItems.map((d) => {
              const isErr = d.severity === 'error';
              return (
                <div key={d.id} className="space-y-1.5 px-3.5 py-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-start gap-2">
                      {isErr ? (
                        <OctagonAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
                      ) : (
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                      )}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                              isErr
                                ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/70 dark:text-rose-300'
                                : 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300'
                            }`}
                          >
                            {d.code}
                          </span>
                          <span className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                            {d.title}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11px] leading-relaxed text-slate-600 dark:text-slate-400">
                          {d.detail}
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-1.5 pl-5">
                    {((d.nodeIds.length > 0 || d.edgeIds.length > 0) ||
                      (d.groupIds && d.groupIds.length > 0)) && (
                      <button
                        type="button"
                        onClick={() => handleLocate(d)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                      >
                        <LocateFixed className="h-3 w-3" />
                        定位问题图元
                      </button>
                    )}
                    {d.fixAction && (
                      <button
                        type="button"
                        onClick={() => void handleFix(d)}
                        className={`inline-flex cursor-pointer items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${
                          isErr
                            ? 'bg-rose-600 text-white hover:bg-rose-700 dark:bg-rose-500 dark:hover:bg-rose-400'
                            : 'bg-amber-600 text-white hover:bg-amber-700 dark:bg-amber-500 dark:text-slate-950 dark:hover:bg-amber-400'
                        }`}
                      >
                        <Wrench className="h-3 w-3" />
                        {d.fixAction.label}
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </section>
  );
}

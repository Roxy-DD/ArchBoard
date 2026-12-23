import {useEffect, useMemo, useRef, useState} from 'react';
import {useVirtualizer} from '@tanstack/react-virtual';
import {
  AlertTriangle,
  Check,
  Code2,
  Copy,
  Download,
  FileJson,
  Image as ImageIcon,
  Loader2,
  OctagonAlert,
  Play,
  ShieldCheck,
  X,
} from 'lucide-react';
import {toast} from 'sonner';
import {
  generateAuditMarkdown,
  generateBlueprintSvg,
  generateMermaidC4Code,
  generateTypeScriptArchitectureCode,
  measureBlueprintExportSize,
} from '../engine/codeExport';
import {renderBlueprintPngBlob} from '../engine/pngExport';
import {prepareExportEdgesWithMinimalClearance} from '../engine/edgeGeometry';
import {isEdgeFeedback} from '../engine/infoFlowAlgebra';
import {computeLayoutAsync} from '../engine/workerClient';
import {findLeanSymbolLineRange} from '../formal/leanTheoremRefs';
import {useDialogA11y} from '../hooks/useDialogA11y';
import {useArchStore} from '../store/useArchStore';
import type {
  EdgeRoutingMode,
  ExportPresentationMode,
  NodeLayoutOverride,
  VerificationReport,
} from '../types/canvas';

interface ExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  report: VerificationReport;
  highlightedEdgeIds?: Set<string>;
  highlightedNodeIds?: Set<string>;
  activeAccentColor?: string;
  tracePositionOverrides?: Record<string, NodeLayoutOverride> | null;
}

type ExportTab = 'visual' | 'typescript' | 'project' | 'formal';

function downloadTextFile(content: string, filename: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], {type: mime});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function downloadBlobFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function ExportModal({
  isOpen,
  onClose,
  report,
  highlightedEdgeIds,
  highlightedNodeIds,
  activeAccentColor,
  tracePositionOverrides,
}: ExportModalProps) {
  const [activeTab, setActiveTab] = useState<ExportTab>('visual');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [formalView, setFormalView] = useState<'invariants' | 'lean4'>('invariants');
  const [svgAnimatedPreview, setSvgAnimatedPreview] = useState(true);
  const [pngScale, setPngScale] = useState<2 | 4 | 6 | 8>(4);
  const [pngBusy, setPngBusy] = useState(false);

  const projectName = useArchStore((s) => s.projectName);
  const nodes = useArchStore((s) => s.nodes);
  const edges = useArchStore((s) => s.edges);
  const segments = useArchStore((s) => s.segments);
  const groups = useArchStore((s) => s.groups);
  const themeMode = useArchStore((s) => s.themeMode);
  const backgroundMode = useArchStore((s) => s.backgroundMode);
  const edgeRoutingMode = useArchStore((s) => s.edgeRoutingMode);
  const showGroups = useArchStore((s) => s.showGroups);
  const exportJson = useArchStore((s) => s.exportJson);
  const markSaved = useArchStore((s) => s.markSaved);

  const exportModalTarget = useArchStore((s) => s.exportModalTarget);
  const [targetLeanSymbol, setTargetLeanSymbol] = useState<string | null>(null);
  const leanScrollRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const handledTargetNonceRef = useRef<number>(0);

  useDialogA11y(isOpen, dialogRef, onClose);

  const [exportPresentation, setExportPresentation] = useState<ExportPresentationMode>('both');
  const [exportRouting, setExportRouting] = useState<EdgeRoutingMode>(edgeRoutingMode);
  const [autoLayoutPositions, setAutoLayoutPositions] = useState<Record<
    string,
    NodeLayoutOverride
  > | null>(null);
  const [isLayoutComputing, setIsLayoutComputing] = useState(false);
  const layoutReqSeqRef = useRef(0);

  const [leanSpecText, setLeanSpecText] = useState<string | null>(null);
  const ensureLeanSpec = async (): Promise<string> => {
    if (leanSpecText !== null) return leanSpecText;
    const mod = await import('../formal/lean4Spec');
    setLeanSpecText(mod.LEAN4_FORMAL_SPEC);
    return mod.LEAN4_FORMAL_SPEC;
  };

  const leanLines = useMemo(() => (leanSpecText ? leanSpecText.split('\n') : []), [leanSpecText]);
  const targetLineRange = useMemo(
    () => (targetLeanSymbol ? findLeanSymbolLineRange(targetLeanSymbol, leanSpecText ?? undefined) : null),
    [targetLeanSymbol, leanSpecText]
  );

  const leanVirtualizer = useVirtualizer({
    count: leanLines.length,
    getScrollElement: () => leanScrollRef.current,
    estimateSize: () => 22,
    overscan: 20,
  });

  useEffect(() => {
    if (isOpen && activeTab === 'formal' && formalView === 'lean4' && leanSpecText === null) {
      void import('../formal/lean4Spec').then((m) => setLeanSpecText(m.LEAN4_FORMAL_SPEC));
    }
  }, [isOpen, activeTab, formalView, leanSpecText]);

  useEffect(() => {
    if (isOpen) {
      setExportRouting(edgeRoutingMode);
    }
  }, [isOpen, edgeRoutingMode]);

  useEffect(() => {
    if (!isOpen || !exportModalTarget) return;
    if (exportModalTarget.nonce === handledTargetNonceRef.current) return;
    handledTargetNonceRef.current = exportModalTarget.nonce;
    setActiveTab(exportModalTarget.tab);
    if (exportModalTarget.formalView) {
      setFormalView(exportModalTarget.formalView);
    }
    setTargetLeanSymbol(exportModalTarget.leanSymbol ?? null);
  }, [isOpen, exportModalTarget]);

  useEffect(() => {
    if (!isOpen || activeTab !== 'formal' || formalView !== 'lean4' || !targetLineRange || leanLines.length === 0) {
      return;
    }
    const raf = requestAnimationFrame(() => {
      leanVirtualizer.scrollToIndex(Math.max(0, targetLineRange.startLine - 1), {
        align: 'center',
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [isOpen, activeTab, formalView, targetLineRange, leanLines.length, leanVirtualizer]);

  useEffect(() => {
    if (!isOpen || activeTab !== 'visual') return;
    if (nodes.length === 0) {
      setAutoLayoutPositions({});
      setIsLayoutComputing(false);
      return;
    }

    const reqId = ++layoutReqSeqRef.current;
    setIsLayoutComputing(true);

    computeLayoutAsync(nodes, edges, groups, segments, exportPresentation, {
      unclipped: true,
      preserveOrder: true,
    })
      .then((positions) => {
        if (layoutReqSeqRef.current !== reqId) return;
        setAutoLayoutPositions(positions);
        setIsLayoutComputing(false);
      })
      .catch(() => {
        if (layoutReqSeqRef.current !== reqId) return;
        setAutoLayoutPositions(null);
        setIsLayoutComputing(false);
      });
  }, [isOpen, activeTab, nodes, edges, groups, segments, exportPresentation]);

  const exportNodes = useMemo(() => {
    if (autoLayoutPositions) {
      return nodes.map((n) => (autoLayoutPositions[n.id] ? {...n, ...autoLayoutPositions[n.id]} : n));
    }
    return tracePositionOverrides
      ? nodes.map((n) => (tracePositionOverrides[n.id] ? {...n, ...tracePositionOverrides[n.id]} : n))
      : nodes;
  }, [nodes, autoLayoutPositions, tracePositionOverrides]);

  const exportEdges = useMemo(() => {
    if (!isOpen || activeTab !== 'visual' || isLayoutComputing) return edges;
    const exportNodeMap = new Map(exportNodes.map((n) => [n.id, n]));
    return prepareExportEdgesWithMinimalClearance(nodes, exportNodes, edges, {
      displayMode: exportPresentation,
      routingMode: exportRouting,
      evaluations: report.nodeEvaluations,
      unclipped: true,
      preserveUserRoutes: true,
      isFeedbackFn: (e) => isEdgeFeedback(e, exportNodeMap),
    });
  }, [
    isOpen,
    activeTab,
    isLayoutComputing,
    nodes,
    exportNodes,
    edges,
    exportPresentation,
    exportRouting,
    report.nodeEvaluations,
  ]);

  const baseFileStem = useMemo(
    () => projectName.replace(/\.arch\.json$/i, '').replace(/\.json$/i, '') || 'architecture',
    [projectName]
  );

  const sceneDimensions = useMemo(
    () =>
      isOpen && activeTab === 'visual' && !isLayoutComputing
        ? measureBlueprintExportSize({
            projectName,
            nodes: exportNodes,
            edges: exportEdges,
            segments,
            groups,
            report,
            themeMode,
            backgroundMode,
            displayMode: exportPresentation,
            edgeRoutingMode: exportRouting,
            unclipped: true,
            preserveUserRoutes: true,
            showGroups,
            highlightedEdgeIds,
            highlightedNodeIds,
            activeAccentColor,
          })
        : null,
    [
      isOpen,
      activeTab,
      isLayoutComputing,
      projectName,
      exportNodes,
      exportEdges,
      segments,
      groups,
      report,
      themeMode,
      backgroundMode,
      exportPresentation,
      exportRouting,
      showGroups,
      highlightedEdgeIds,
      highlightedNodeIds,
      activeAccentColor,
    ]
  );

  const staticSvg = useMemo(
    () =>
      isOpen && activeTab === 'visual' && !isLayoutComputing
        ? generateBlueprintSvg({
            projectName,
            nodes: exportNodes,
            edges: exportEdges,
            segments,
            groups,
            report,
            themeMode,
            backgroundMode,
            displayMode: exportPresentation,
            edgeRoutingMode: exportRouting,
            unclipped: true,
            preserveUserRoutes: true,
            showGroups,
            animated: false,
            highlightedEdgeIds,
            highlightedNodeIds,
            activeAccentColor,
          })
        : '',
    [
      isOpen,
      activeTab,
      isLayoutComputing,
      projectName,
      exportNodes,
      exportEdges,
      segments,
      groups,
      report,
      themeMode,
      backgroundMode,
      exportPresentation,
      exportRouting,
      showGroups,
      highlightedEdgeIds,
      highlightedNodeIds,
      activeAccentColor,
    ]
  );

  const animatedSvg = useMemo(
    () =>
      isOpen && activeTab === 'visual' && !isLayoutComputing
        ? generateBlueprintSvg({
            projectName,
            nodes: exportNodes,
            edges: exportEdges,
            segments,
            groups,
            report,
            themeMode,
            backgroundMode,
            displayMode: exportPresentation,
            edgeRoutingMode: exportRouting,
            unclipped: true,
            preserveUserRoutes: true,
            showGroups,
            animated: true,
            highlightedEdgeIds,
            highlightedNodeIds,
            activeAccentColor,
          })
        : '',
    [
      isOpen,
      activeTab,
      isLayoutComputing,
      projectName,
      exportNodes,
      exportEdges,
      segments,
      groups,
      report,
      themeMode,
      backgroundMode,
      exportPresentation,
      exportRouting,
      showGroups,
      highlightedEdgeIds,
      highlightedNodeIds,
      activeAccentColor,
    ]
  );

  const previewSvgContent = svgAnimatedPreview ? animatedSvg : staticSvg;
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen || activeTab !== 'visual' || !previewSvgContent) {
      setPreviewBlobUrl(null);
      return;
    }
    const blob = new Blob([previewSvgContent], {type: 'image/svg+xml;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    setPreviewBlobUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [isOpen, activeTab, previewSvgContent]);

  const tsCode = useMemo(
    () =>
      isOpen && activeTab === 'typescript'
        ? generateTypeScriptArchitectureCode(projectName, nodes, edges, segments, groups, report)
        : '',
    [isOpen, activeTab, projectName, nodes, edges, segments, groups, report]
  );

  const mermaidCode = useMemo(
    () => (isOpen && activeTab === 'typescript' ? generateMermaidC4Code(projectName, nodes, edges, groups) : ''),
    [isOpen, activeTab, projectName, nodes, edges, groups]
  );

  if (!isOpen) return null;

  const errorCount = report.diagnostics.filter((d) => d.severity === 'error').length;
  const warningCount = report.diagnostics.filter((d) => d.severity === 'warning').length;

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      toast.success('已复制到剪贴板');
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      toast.error('无法访问剪贴板');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="导出结构化代码与形式化验证报告"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-lg border border-slate-300 bg-white shadow-xl focus:outline-none dark:border-slate-700 dark:bg-[#111a27]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-4 border-b border-slate-200 px-5 py-4 dark:border-slate-700/80">
          <div className="flex items-center gap-2.5">
            <Code2 className="h-5 w-5 shrink-0 text-blue-600 dark:text-sky-400" />
            <div>
              <h2 className="text-[16px] font-semibold text-slate-900 dark:text-slate-100">
                导出结构化架构代码 · 工程模型与形式化验证
              </h2>
              <div className="font-mono text-[12px] text-slate-500 tabular-nums dark:text-slate-400">
                工程：{projectName} · {report.nodeCount} 节点 · {report.edgeCount} 边 ·{' '}
                {report.segmentCount} 字段
                {report.computeMs !== undefined ? ` · 校验耗时 ${report.computeMs}ms` : ''}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
            aria-label="关闭导出窗口"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tab Bar */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-5 py-2 dark:border-slate-700/80 dark:bg-[#0d1520]">
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => setActiveTab('visual')}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'visual'
                  ? 'bg-white text-slate-950 shadow-xs dark:bg-slate-800 dark:text-white'
                  : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <ImageIcon className="h-3.5 w-3.5" />
              图纸与动态导出 (SVG / PNG)
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('typescript')}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'typescript'
                  ? 'bg-white text-slate-950 shadow-xs dark:bg-slate-800 dark:text-white'
                  : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Code2 className="h-3.5 w-3.5" />
              结构化代码 (TypeScript)
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('project')}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'project'
                  ? 'bg-white text-slate-950 shadow-xs dark:bg-slate-800 dark:text-white'
                  : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <FileJson className="h-3.5 w-3.5" />
              工程文件与 Mermaid C4
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('formal')}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'formal'
                  ? 'bg-white text-slate-950 shadow-xs dark:bg-slate-800 dark:text-white'
                  : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <ShieldCheck
                className={`h-3.5 w-3.5 ${
                  errorCount > 0
                    ? 'text-rose-500'
                    : warningCount > 0
                      ? 'text-amber-500'
                      : 'text-emerald-500'
                }`}
              />
              形式化验证与审计 ({report.checks.filter((c) => c.passed).length}/{report.checks.length})
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="bp-scroll flex-1 overflow-y-auto p-5">
          {activeTab === 'visual' && (
            <div className="space-y-4">
              {/* Export Presentation & Routing Controls */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-200 bg-slate-50/70 px-4 py-3 dark:border-slate-700/80 dark:bg-[#0d1520]">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="text-[12px] font-semibold text-slate-700 whitespace-nowrap dark:text-slate-300">
                    图纸信息模式
                  </span>
                  <div className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-900">
                    {(
                      [
                        {id: 'bars', label: '详细比例色块'},
                        {id: 'table', label: '全展开字段数据表'},
                        {id: 'both', label: '色块 + 数据表双显'},
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setExportPresentation(opt.id)}
                        className={`cursor-pointer rounded px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                          exportPresentation === opt.id
                            ? 'bg-slate-900 text-white dark:bg-sky-500 dark:text-slate-950'
                            : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="text-[12px] font-semibold text-slate-700 whitespace-nowrap dark:text-slate-300">
                    连线走线风格
                  </span>
                  <div className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-900">
                    {(
                      [
                        {id: 'bezier', label: '平滑曲线'},
                        {id: 'orthogonal', label: '正交折线'},
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setExportRouting(opt.id)}
                        className={`cursor-pointer rounded px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                          exportRouting === opt.id
                            ? 'bg-slate-900 text-white dark:bg-sky-500 dark:text-slate-950'
                            : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {/* Vector SVG Card */}
                <div className="flex flex-col justify-between gap-3 rounded-md border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-700/80 dark:bg-[#0d1520]">
                  <div className="space-y-1">
                    <div className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                      无损矢量图纸 (.svg)
                    </div>
                    <p className="text-[12px] leading-relaxed text-slate-600 dark:text-slate-400">
                      保持当前排布顺序与手调连线形态，完整展开所有比例色块与字段明细并局部撑开重叠间距（不影响原画布）。可选静态印刷矢量或内嵌 SMIL{' '}
                      <code className="font-mono">&lt;animateMotion&gt;</code> 的动态流动矢量文件。
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={isLayoutComputing || !staticSvg}
                      onClick={() => {
                        downloadTextFile(
                          staticSvg,
                          `${baseFileStem}.${exportPresentation}.${exportRouting}.svg`,
                          'image/svg+xml;charset=utf-8'
                        );
                        toast.success(
                          `已导出静态矢量图纸 ${baseFileStem}.${exportPresentation}.${exportRouting}.svg`
                        );
                      }}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-[12px] font-medium text-slate-800 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
                    >
                      <Download className="h-3.5 w-3.5" />
                      静态 SVG
                    </button>
                    <button
                      type="button"
                      disabled={isLayoutComputing || !animatedSvg}
                      onClick={() => {
                        downloadTextFile(
                          animatedSvg,
                          `${baseFileStem}.${exportPresentation}.${exportRouting}.animated.svg`,
                          'image/svg+xml;charset=utf-8'
                        );
                        toast.success(
                          `已导出动态矢量图纸 ${baseFileStem}.${exportPresentation}.${exportRouting}.animated.svg`
                        );
                      }}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                    >
                      <Play className="h-3.5 w-3.5" />
                      动态流动 SVG
                    </button>
                  </div>
                </div>

                {/* Ultra-HD Raster PNG Card */}
                <div className="flex flex-col justify-between gap-3 rounded-md border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-700/80 dark:bg-[#0d1520]">
                  <div className="space-y-1">
                    <div className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                      大幅面高倍率光栅大图 (.png)
                    </div>
                    <p className="text-[12px] leading-relaxed text-slate-600 dark:text-slate-400">
                      基于当前排布顺序按完整展开尺寸进行局部防遮挡扩展与超采样（上限 14,000px），适合 A0 大幅面打印与离线图纸审阅。
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1 rounded-md border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-900">
                      {([2, 4, 6, 8] as const).map((s) => (
                        <button
                          key={s}
                          type="button"
                          onClick={() => setPngScale(s)}
                          className={`cursor-pointer rounded px-2 py-1 font-mono text-[11px] font-semibold tabular-nums transition-colors ${
                            pngScale === s
                              ? 'bg-slate-900 text-white dark:bg-sky-500 dark:text-slate-950'
                              : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
                          }`}
                        >
                          {s}x
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      disabled={pngBusy || isLayoutComputing}
                      onClick={async () => {
                        setPngBusy(true);
                        try {
                          const res = await renderBlueprintPngBlob(
                            {
                              projectName,
                              nodes: exportNodes,
                              edges: exportEdges,
                              segments,
                              groups,
                              report,
                              themeMode,
                              backgroundMode,
                              displayMode: exportPresentation,
                              edgeRoutingMode: exportRouting,
                              unclipped: true,
                              preserveUserRoutes: true,
                              showGroups,
                              highlightedEdgeIds,
                              highlightedNodeIds,
                              activeAccentColor,
                            },
                            pngScale
                          );
                          downloadBlobFile(
                            res.blob,
                            `${baseFileStem}.${exportPresentation}.${exportRouting}.${res.effectiveScale}x.png`
                          );
                          toast.success(`已导出超清大图 (${res.width}×${res.height}px, ${res.effectiveScale}x)`);
                        } catch (err) {
                          toast.error(err instanceof Error ? err.message : 'PNG 渲染导出失败');
                        } finally {
                          setPngBusy(false);
                        }
                      }}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-slate-800 disabled:cursor-wait disabled:opacity-60 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                    >
                      <Download className="h-3.5 w-3.5" />
                      {pngBusy ? '正在超采样渲染...' : `下载 ${pngScale}x 超清 PNG`}
                    </button>
                  </div>
                </div>
              </div>

              {/* Live SVG Preview */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                      导出图纸实时预览
                    </span>
                    <span className="font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                      {isLayoutComputing
                        ? '正在按当前排布顺序局部防遮挡展开...'
                        : sceneDimensions
                          ? `保序局部防遮挡布局 · ${sceneDimensions.width} × ${sceneDimensions.height}px`
                          : ''}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 rounded-md bg-slate-100 p-0.5 dark:bg-[#0d1520]">
                    <button
                      type="button"
                      onClick={() => setSvgAnimatedPreview(true)}
                      className={`cursor-pointer rounded px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                        svgAnimatedPreview
                          ? 'bg-white text-slate-950 shadow-xs dark:bg-slate-800 dark:text-white'
                          : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
                      }`}
                    >
                      动态流动预览
                    </button>
                    <button
                      type="button"
                      onClick={() => setSvgAnimatedPreview(false)}
                      className={`cursor-pointer rounded px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                        !svgAnimatedPreview
                          ? 'bg-white text-slate-950 shadow-xs dark:bg-slate-800 dark:text-white'
                          : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
                      }`}
                    >
                      静态印刷预览
                    </button>
                  </div>
                </div>
                <div className="relative flex max-h-[42vh] min-h-[240px] items-center justify-center overflow-auto rounded-md border border-slate-200 bg-slate-100 p-2 dark:border-slate-800 dark:bg-[#090e15]">
                  {isLayoutComputing ? (
                    <div className="flex items-center gap-2 py-12 text-[12px] font-medium text-slate-600 dark:text-slate-400">
                      <Loader2 className="h-4 w-4 animate-spin text-blue-600 dark:text-sky-400" />
                      正在基于当前排布顺序完整展开信息并局部消除遮挡...
                    </div>
                  ) : (
                    previewBlobUrl && (
                      <img
                        src={previewBlobUrl}
                        alt={`${projectName} 矢量图纸预览`}
                        className="max-h-[38vh] w-auto rounded object-contain shadow-xs"
                      />
                    )
                  )}
                </div>
              </div>
            </div>
          )}

          {activeTab === 'typescript' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[12px] text-slate-600 dark:text-slate-400">
                  根据当前蓝图拓扑自动编译生成类型安全的 TypeScript 信息流契约与节点代数公式代码（含静态诊断快照）：
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopy('ts', tsCode)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                  >
                    {copiedKey === 'ts' ? (
                      <Check className="h-3.5 w-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    复制代码
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      downloadTextFile(tsCode, `${baseFileStem}.arch.ts`, 'text/typescript;charset=utf-8');
                      toast.success(`已导出 ${baseFileStem}.arch.ts`);
                    }}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-slate-800 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                  >
                    <Download className="h-3.5 w-3.5" />
                    下载 .arch.ts
                  </button>
                </div>
              </div>
              <pre className="bp-scroll max-h-[54vh] overflow-auto rounded-md border border-slate-200 bg-slate-950 p-4 font-mono text-[12px] leading-relaxed text-slate-100 dark:border-slate-800">
                <code>{tsCode}</code>
              </pre>
            </div>
          )}

          {activeTab === 'project' && (
            <div className="space-y-5">
              {/* Native ArchBoard Project Snapshot */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-700/80 dark:bg-[#0d1520]">
                <div className="space-y-1">
                  <div className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                    ArchBoard 工程文件（.arch.json）
                  </div>
                  <div className="text-[12px] text-slate-600 dark:text-slate-400">
                    完整保存节点坐标、字段体量与颜色编码、连线路由过滤白名单及 C4 分组边界，支持随时重新打开编辑。
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const outName = projectName.endsWith('.json')
                      ? projectName
                      : `${baseFileStem}.arch.json`;
                    downloadTextFile(exportJson(), outName, 'application/json');
                    markSaved(outName);
                    toast.success(`已保存工程文件 ${outName}`);
                  }}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-slate-800 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                >
                  <Download className="h-3.5 w-3.5" />
                  导出 .arch.json
                </button>
              </div>

              {/* Mermaid Flowchart / C4 Export */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                      Mermaid 架构拓扑代码（.mmd）
                    </div>
                    <div className="text-[12px] text-slate-600 dark:text-slate-400">
                      保留 C4 子系统域分组、节点三态几何语义及实线（--&gt;）与虚线反馈（-.-&gt;）映射，可直接嵌入文档与 PR。
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCopy('mmd', mermaidCode)}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                    >
                      {copiedKey === 'mmd' ? (
                        <Check className="h-3.5 w-3.5 text-emerald-500" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      复制 Mermaid
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        downloadTextFile(mermaidCode, `${baseFileStem}.mmd`, 'text/plain;charset=utf-8');
                        toast.success(`已导出 ${baseFileStem}.mmd`);
                      }}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                    >
                      <Download className="h-3.5 w-3.5" />
                      下载 .mmd
                    </button>
                  </div>
                </div>
                <pre className="bp-scroll max-h-[38vh] overflow-auto rounded-md border border-slate-200 bg-slate-950 p-4 font-mono text-[12px] leading-relaxed text-slate-100 dark:border-slate-800">
                  <code>{mermaidCode}</code>
                </pre>
              </div>
            </div>
          )}

          {activeTab === 'formal' && (
            <div className="space-y-4">
              {/* Sub-switch & Export buttons */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1 rounded-md bg-slate-100 p-0.5 dark:bg-[#0d1520]">
                  <button
                    type="button"
                    onClick={() => setFormalView('invariants')}
                    className={`cursor-pointer rounded px-2.5 py-1 text-[12px] font-medium transition-colors ${
                      formalView === 'invariants'
                        ? 'bg-white text-slate-950 shadow-xs dark:bg-slate-800 dark:text-white'
                        : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
                    }`}
                  >
                    实时不变量与诊断明细
                  </button>
                  <button
                    type="button"
                    onClick={() => setFormalView('lean4')}
                    className={`cursor-pointer rounded px-2.5 py-1 text-[12px] font-medium transition-colors ${
                      formalView === 'lean4'
                        ? 'bg-white text-slate-950 shadow-xs dark:bg-slate-800 dark:text-white'
                        : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
                    }`}
                  >
                    Lean 4 形式化证明源码
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      void ensureLeanSpec().then((spec) => {
                        const md = generateAuditMarkdown(projectName, report, spec);
                        downloadTextFile(md, `${baseFileStem}.audit.md`, 'text/markdown;charset=utf-8');
                        toast.success(`已导出审计报告 ${baseFileStem}.audit.md`);
                      });
                    }}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                  >
                    <Download className="h-3.5 w-3.5" />
                    导出审计报告 (.md)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void ensureLeanSpec().then((spec) => {
                        downloadTextFile(spec, `${baseFileStem}.lean`, 'text/plain;charset=utf-8');
                        toast.success(`已导出 ${baseFileStem}.lean`);
                      });
                    }}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-slate-800 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                  >
                    <Download className="h-3.5 w-3.5" />
                    导出 .lean
                  </button>
                </div>
              </div>

              {formalView === 'invariants' ? (
                <div className="space-y-3">
                  {report.allPassed ? (
                    <div className="rounded-md border border-emerald-200 bg-emerald-50/70 px-4 py-3 text-[13px] text-emerald-950 dark:border-emerald-900/60 dark:bg-emerald-950/35 dark:text-emerald-200">
                      <strong>形式化校验完全通过。</strong>{' '}
                      所有 {report.checks.length} 项图代数不变式与边界公理均满足{warningCount > 0 ? `（另有 ${warningCount} 项非阻塞拓扑提示）` : ''}。
                    </div>
                  ) : (
                    <div className="rounded-md border border-rose-200 bg-rose-50/80 px-4 py-3 text-[13px] text-rose-950 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
                      <strong>检测到 {errorCount} 项阻塞性架构错误{warningCount > 0 ? ` · ${warningCount} 项警告` : ''}。</strong>{' '}
                      当前图拓扑违反形式化公理，请在工作台左侧「诊断告警」中定位或一键修复后再投入生产。
                    </div>
                  )}

                  <div className="divide-y divide-slate-200 rounded-md border border-slate-200 dark:divide-slate-800 dark:border-slate-700/80">
                    {report.checks.map((chk) => (
                      <div key={chk.id} className="flex items-start justify-between gap-4 px-4 py-3">
                        <div className="space-y-0.5">
                          <div className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                            {chk.title}
                          </div>
                          <div className="text-[12px] text-slate-600 dark:text-slate-400">
                            {chk.detail}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500 dark:text-slate-500">
                            {chk.leanTheorem}
                          </div>
                        </div>
                        <span
                          className={`shrink-0 text-[12px] font-semibold whitespace-nowrap ${
                            chk.passed
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-rose-700 dark:text-rose-400'
                          }`}
                        >
                          {chk.passed ? '通过' : '未通过'}
                        </span>
                      </div>
                    ))}
                  </div>

                  {report.diagnostics.length > 0 && (
                    <div className="space-y-2 pt-1">
                      <div className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                        静态诊断清单（{errorCount} 错误 · {warningCount} 警告）
                      </div>
                      <div className="divide-y divide-slate-200 rounded-md border border-slate-200 dark:divide-slate-800 dark:border-slate-700/80">
                        {report.diagnostics.map((d) => (
                          <div key={d.id} className="flex items-start gap-2.5 px-3.5 py-2.5">
                            {d.severity === 'error' ? (
                              <OctagonAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                            ) : (
                              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                            )}
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex items-center gap-2 text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                                <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                                  [{d.code}]
                                </span>
                                <span>{d.title}</span>
                              </div>
                              <div className="text-[12px] text-slate-600 dark:text-slate-400">
                                {d.detail}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[12px] text-slate-600 dark:text-slate-400">
                      与当前图代数引擎同构的 Lean 4 形式化证明定理集合（<span className="font-mono">InfoFlowCompleteSpec.lean</span>）：
                    </p>
                    <div className="flex items-center gap-2">
                      {targetLeanSymbol && targetLineRange && (
                        <span className="inline-flex items-center gap-1.5 rounded border border-sky-200 bg-sky-50 px-2 py-0.5 font-mono text-[11px] text-sky-800 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-300">
                          定位：{targetLeanSymbol} (L{targetLineRange.startLine}–L{targetLineRange.endLine})
                          <button
                            type="button"
                            onClick={() => setTargetLeanSymbol(null)}
                            className="cursor-pointer text-sky-600 hover:text-sky-900 dark:text-sky-400 dark:hover:text-white"
                            aria-label="清除高亮定位"
                          >
                            ×
                          </button>
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          void ensureLeanSpec().then((spec) => handleCopy('lean4', spec));
                        }}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[12px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                      >
                        {copiedKey === 'lean4' ? (
                          <Check className="h-3.5 w-3.5 text-emerald-500" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        复制 Lean 4
                      </button>
                    </div>
                  </div>
                  <div
                    ref={leanScrollRef}
                    className="bp-scroll max-h-[50vh] overflow-auto rounded-md border border-slate-200 bg-slate-950 py-3 font-mono text-[12px] leading-[22px] text-slate-100 dark:border-slate-800"
                  >
                    <div
                      style={{
                        height: `${leanVirtualizer.getTotalSize()}px`,
                        position: 'relative',
                        width: '100%',
                      }}
                    >
                      {leanVirtualizer.getVirtualItems().map((vRow) => {
                        const lineNo = vRow.index + 1;
                        const line = leanLines[vRow.index] ?? '';
                        const isHighlighted =
                          targetLineRange !== null &&
                          lineNo >= targetLineRange.startLine &&
                          lineNo <= targetLineRange.endLine;
                        return (
                          <div
                            key={lineNo}
                            style={{
                              position: 'absolute',
                              top: 0,
                              left: 0,
                              minWidth: '100%',
                              height: `${vRow.size}px`,
                              transform: `translateY(${vRow.start}px)`,
                            }}
                            className={`flex px-3 ${
                              isHighlighted
                                ? 'border-l-2 border-sky-400 bg-sky-500/15'
                                : 'border-l-2 border-transparent'
                            }`}
                          >
                            <span className="mr-4 w-10 shrink-0 select-none text-right text-slate-500 tabular-nums">
                              {lineNo}
                            </span>
                            <span className="whitespace-pre text-slate-100">{line || ' '}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default ExportModal;


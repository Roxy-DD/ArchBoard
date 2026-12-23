/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  AlertTriangle,
  Box,
  CheckCircle2,
  ChevronDown,
  Code2,
  FilePlus2,
  FolderOpen,
  GitFork,
  Grid3x3,
  Grip,
  HelpCircle,
  Layers,
  LayoutGrid,
  Moon,
  OctagonAlert,
  Play,
  RotateCcw,
  Save,
  Search,
  SlidersHorizontal,
  Spline,
  Square,
  Sun,
  Table2,
} from 'lucide-react';
import {Toaster, toast} from 'sonner';
import {BlueprintHybridCanvas} from './components/canvas/BlueprintHybridCanvas';
import {CanvasDock} from './components/CanvasDock';
import {DiagnosticsDrawer} from './components/DiagnosticsDrawer';
import {FlowRuntimeProvider} from './components/flow/FlowRuntimeContext';
import {InspectorPanel} from './components/InspectorPanel';
import {StoryPlayerDock} from './components/StoryPlayerDock';
import {ConfirmDiscardDialog} from './components/ui/ConfirmDiscardDialog';
import {Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from './components/ui/Tooltip';
import {computeTraceFocusedLayout} from './engine/traceLayout';
import {
  buildCollapsedView,
  collectGroupSubtreeIds,
  traceCompositeProvenance,
  traceSegmentLifecycle,
  verifyFrameworkInvariants,
} from './engine/infoFlowAlgebra';

const CommandPalette = lazy(() => import('./components/CommandPalette'));
const ExportModal = lazy(() => import('./components/ExportModal'));
const HelpModal = lazy(() => import('./components/HelpModal'));
import {computeLayoutAsync, verifyInvariantsAsync} from './engine/workerClient';
import {subscribePersistError} from './store/idbPersistence';
import {useArchStore} from './store/useArchStore';
import type {GraphDiagnostic, VerificationReport} from './types/canvas';

interface FileSystemWritable {
  write: (data: string) => Promise<void>;
  close: () => Promise<void>;
}

interface FileHandleLike {
  name: string;
  getFile: () => Promise<File>;
  createWritable: () => Promise<FileSystemWritable>;
}

export default function App() {
  const projectName = useArchStore((s) => s.projectName);
  const isDirty = useArchStore((s) => s.isDirty);
  const nodes = useArchStore((s) => s.nodes);
  const edges = useArchStore((s) => s.edges);
  const segments = useArchStore((s) => s.segments);
  const groups = useArchStore((s) => s.groups);
  const themeMode = useArchStore((s) => s.themeMode);
  const backgroundMode = useArchStore((s) => s.backgroundMode);
  const displayMode = useArchStore((s) => s.displayMode);
  const edgeRoutingMode = useArchStore((s) => s.edgeRoutingMode);
  const showGroups = useArchStore((s) => s.showGroups);
  const selectedNodeId = useArchStore((s) => s.selectedNodeId);
  const selectedNodeIds = useArchStore((s) => s.selectedNodeIds);
  const selectedGroupId = useArchStore((s) => s.selectedGroupId);
  const selectedEdgeId = useArchStore((s) => s.selectedEdgeId);
  const selectedSegmentId = useArchStore((s) => s.selectedSegmentId);
  const selectedCompositeTarget = useArchStore((s) => s.selectedCompositeTarget);
  const isHydrated = useArchStore((s) => s.isHydrated);
  const isCommandOpen = useArchStore((s) => s.isCommandOpen);
  const isExportOpen = useArchStore((s) => s.isExportOpen);
  const isDiagnosticsOpen = useArchStore((s) => s.isDiagnosticsOpen);
  const isHelpOpen = useArchStore((s) => s.isHelpOpen);
  const isInspectorCollapsed = useArchStore((s) => s.isInspectorCollapsed);
  const hydrationError = useArchStore((s) => s.hydrationError);
  const pendingReplacePrompt = useArchStore((s) => s.pendingReplacePrompt);
  const stories = useArchStore((s) => s.stories);
  const storyActive = useArchStore((s) => s.storyActive);
  const storyStepIndex = useArchStore((s) => s.storyStepIndex);

  const hydrateFromIdb = useArchStore((s) => s.hydrateFromIdb);
  const clearHydrationError = useArchStore((s) => s.clearHydrationError);
  const requestReplaceProject = useArchStore((s) => s.requestReplaceProject);
  const confirmReplaceProject = useArchStore((s) => s.confirmReplaceProject);
  const cancelReplaceProject = useArchStore((s) => s.cancelReplaceProject);
  const newProject = useArchStore((s) => s.newProject);
  const openBuiltInTemplate = useArchStore((s) => s.openBuiltInTemplate);
  const markSaved = useArchStore((s) => s.markSaved);
  const setThemeMode = useArchStore((s) => s.setThemeMode);
  const setBackgroundMode = useArchStore((s) => s.setBackgroundMode);
  const setDisplayMode = useArchStore((s) => s.setDisplayMode);
  const setEdgeRoutingMode = useArchStore((s) => s.setEdgeRoutingMode);
  const toggleShowGroups = useArchStore((s) => s.toggleShowGroups);
  const collapseAllGroups = useArchStore((s) => s.collapseAllGroups);
  const triggerFitView = useArchStore((s) => s.triggerFitView);
  const startStoryMode = useArchStore((s) => s.startStoryMode);
  const stopStoryMode = useArchStore((s) => s.stopStoryMode);
  const setCommandOpen = useArchStore((s) => s.setCommandOpen);
  const setExportOpen = useArchStore((s) => s.setExportOpen);
  const setDiagnosticsOpen = useArchStore((s) => s.setDiagnosticsOpen);
  const setHelpOpen = useArchStore((s) => s.setHelpOpen);
  const deleteNode = useArchStore((s) => s.deleteNode);
  const deleteNodes = useArchStore((s) => s.deleteNodes);
  const deleteEdge = useArchStore((s) => s.deleteEdge);
  const applyLayoutPositions = useArchStore((s) => s.applyLayoutPositions);
  const exportJson = useArchStore((s) => s.exportJson);
  const importJson = useArchStore((s) => s.importJson);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeFileHandleRef = useRef<FileHandleLike | null>(null);
  const verifyReqRef = useRef(0);
  const prevErrCountRef = useRef<number | null>(null);
  const prevLayoutWarnCountRef = useRef<number | null>(null);
  const isAutoLayoutingRef = useRef(false);
  const [templateMenuOpen, setTemplateMenuOpen] = useState(false);
  const [viewSettingsOpen, setViewSettingsOpen] = useState(false);

  // Hydrate persisted project from IndexedDB on initial mount
  useEffect(() => {
    void hydrateFromIdb();
  }, [hydrateFromIdb]);

  // Surface IndexedDB write failure alerts (quota exceeded / private mode)
  useEffect(() => {
    return subscribePersistError((evt) => {
      toast.warning(evt.message, {id: 'idb-persist-warning', duration: 9000});
    });
  }, []);

  // Warn once if persisted local snapshot failed Zod schema validation
  useEffect(() => {
    if (!hydrationError) return;
    toast.warning(hydrationError, {duration: 9000});
    clearHydrationError();
  }, [hydrationError, clearHydrationError]);

  // Warn user before closing or refreshing the tab with unsaved changes
  useEffect(() => {
    if (!isDirty) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty]);

  // Initial synchronous report for first render, then updated off-main-thread by Web Worker
  const [report, setReport] = useState<VerificationReport>(() =>
    verifyFrameworkInvariants(nodes, edges, segments, groups, displayMode)
  );

  useEffect(() => {
    const seq = ++verifyReqRef.current;
    if (nodes.length <= 250) {
      setReport(verifyFrameworkInvariants(nodes, edges, segments, groups, displayMode));
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      void verifyInvariantsAsync(nodes, edges, segments, groups, displayMode)
        .then((nextReport) => {
          if (active && seq === verifyReqRef.current) {
            setReport(nextReport);
          }
        })
        .catch(() => {
          if (active && seq === verifyReqRef.current) {
            setReport(verifyFrameworkInvariants(nodes, edges, segments, groups, displayMode));
          }
        });
    }, 60);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [nodes, edges, segments, groups, displayMode]);

  const errorCount = useMemo(
    () => report.diagnostics.filter((d) => d.severity === 'error').length,
    [report.diagnostics]
  );
  const warningCount = useMemo(
    () => report.diagnostics.filter((d) => d.severity === 'warning').length,
    [report.diagnostics]
  );
  const layoutWarnings = useMemo(
    () => report.diagnostics.filter((d) => d.fixAction?.kind === 'relayout_hierarchical'),
    [report.diagnostics]
  );

  const handleAutoLayout = useCallback(async () => {
    if (isAutoLayoutingRef.current || nodes.length === 0) return;
    isAutoLayoutingRef.current = true;
    try {
      const t0 = performance.now();
      const positions = await computeLayoutAsync(nodes, edges, groups, segments, displayMode);
      applyLayoutPositions(positions);
      toast.dismiss('layout-overlap-warning');
      const ms = Math.round(performance.now() - t0);
      toast.success(`已完成 ${nodes.length} 节点层级域自动布局 (${ms}ms)`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '一键自动布局失败');
    } finally {
      isAutoLayoutingRef.current = false;
    }
  }, [nodes, edges, groups, segments, displayMode, applyLayoutPositions]);

  const handleAutoLayoutRef = useRef(handleAutoLayout);
  handleAutoLayoutRef.current = handleAutoLayout;

  const latestDiagSnapshotRef = useRef({
    warningCount,
    diagnostics: report.diagnostics,
  });
  latestDiagSnapshotRef.current = {warningCount, diagnostics: report.diagnostics};

  // Alert immediately via toast once IDB hydration finishes or whenever new blocking errors appear
  useEffect(() => {
    if (!isHydrated) return;
    const snap = latestDiagSnapshotRef.current;
    if (prevErrCountRef.current === null) {
      prevErrCountRef.current = errorCount;
      if (errorCount > 0) {
        toast.error(
          `当前工程检测到 ${errorCount} 项语义错误、${snap.warningCount} 项布局/拓扑警告，已在图纸与诊断台标示`
        );
      }
      return;
    }
    if (errorCount > prevErrCountRef.current) {
      const firstErr = snap.diagnostics.find((d) => d.severity === 'error');
      toast.error(
        firstErr
          ? `${firstErr.title}：${firstErr.detail}`
          : `检测到 ${errorCount} 项拓扑或边界错误`
      );
    }
    prevErrCountRef.current = errorCount;
  }, [isHydrated, errorCount]);

  // Emit yellow advisory warning with embedded one-click auto-layout button for domain/node layout overlaps
  useEffect(() => {
    const count = layoutWarnings.length;
    if (count === 0) {
      if ((prevLayoutWarnCountRef.current ?? 0) > 0) {
        toast.dismiss('layout-overlap-warning');
      }
      prevLayoutWarnCountRef.current = 0;
      return;
    }

    if (prevLayoutWarnCountRef.current === null || count > prevLayoutWarnCountRef.current) {
      const firstWarn = layoutWarnings[0];
      toast.warning(
        count === 1
          ? `${firstWarn.title}（不影响拓扑语义）`
          : `检测到 ${count} 处域边框重叠或节点交叉建议`,
        {
          id: 'layout-overlap-warning',
          duration: 9000,
          description: firstWarn.detail,
          action: {
            label: '一键自动布局',
            onClick: () => {
              void handleAutoLayoutRef.current();
            },
          },
        }
      );
    }
    prevLayoutWarnCountRef.current = count;
  }, [layoutWarnings]);

  // Close header/workspace dropdowns on outside click
  useEffect(() => {
    if (!templateMenuOpen && !viewSettingsOpen) return;
    const close = () => {
      setTemplateMenuOpen(false);
      setViewSettingsOpen(false);
    };
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [templateMenuOpen, viewSettingsOpen]);

  const handleOpenFile = useCallback(async () => {
    const picker = (
      window as unknown as {
        showOpenFilePicker?: (opts?: unknown) => Promise<FileHandleLike[]>;
      }
    ).showOpenFilePicker;

    const openWithPicker = async () => {
      if (picker) {
        try {
          const [handle] = await picker({
            multiple: false,
            types: [
              {
                description: 'ArchBoard 架构工程文件',
                accept: {'application/json': ['.json', '.arch.json']},
              },
            ],
          });
          if (!handle) return;
          const file = await handle.getFile();
          const text = await file.text();
          const res = importJson(text, file.name);
          if (res.ok) {
            activeFileHandleRef.current = handle;
            toast.success(`已打开工程文件：${file.name}`);
          } else {
            toast.error(`打开失败：${res.error}`);
          }
          return;
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') return;
          // Fall through to standard <input type="file"> when iframe blocks File System Access API
        }
      }
      fileInputRef.current?.click();
    };

    requestReplaceProject('打开本地工程文件', () => {
      void openWithPicker();
    });
  }, [importJson, requestReplaceProject]);

  const handleFallbackFileInput = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const text = await file.text();
    const res = importJson(text, file.name);
    if (res.ok) {
      activeFileHandleRef.current = null;
      toast.success(`已打开工程文件：${file.name}`);
    } else {
      toast.error(`打开失败：${res.error}`);
    }
  };

  const handleSaveFile = useCallback(async () => {
    const json = exportJson();
    const targetName = projectName.endsWith('.json')
      ? projectName
      : `${projectName}.arch.json`;

    if (activeFileHandleRef.current) {
      try {
        const writable = await activeFileHandleRef.current.createWritable();
        await writable.write(json);
        await writable.close();
        markSaved(activeFileHandleRef.current.name);
        toast.success(`已保存更改到 ${activeFileHandleRef.current.name}`);
        return;
      } catch {
        activeFileHandleRef.current = null;
      }
    }

    const savePicker = (
      window as unknown as {
        showSaveFilePicker?: (opts?: unknown) => Promise<FileHandleLike>;
      }
    ).showSaveFilePicker;

    if (savePicker) {
      try {
        const handle = await savePicker({
          suggestedName: targetName,
          types: [
            {
              description: 'ArchBoard 架构工程文件',
              accept: {'application/json': ['.arch.json', '.json']},
            },
          ],
        });
        const writable = await handle.createWritable();
        await writable.write(json);
        await writable.close();
        activeFileHandleRef.current = handle;
        markSaved(handle.name);
        toast.success(`已保存工程文件：${handle.name}`);
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        // Fall back to standard download in restricted iframe contexts
      }
    }

    const blob = new Blob([json], {type: 'application/json'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = targetName;
    a.click();
    URL.revokeObjectURL(url);
    markSaved(targetName);
    toast.success(`已保存工程文件：${targetName}`);
  }, [exportJson, markSaved, projectName]);

  const handleNewProject = () => {
    requestReplaceProject('新建空白工程', () => {
      activeFileHandleRef.current = null;
      newProject();
      toast.info('已新建空白架构工程图纸');
    });
  };

  const handleOpenTemplate = (
    templateId:
      | 'c4-enterprise-clean'
      | 'c4-ecommerce-faulty'
      | 'rust-ownership-memory'
      | 'base'
      | 'multi-cycle'
      | 'industrial-10k',
    label: string,
    onDone: () => void
  ) => {
    setTemplateMenuOpen(false);
    requestReplaceProject(`切换至「${label}」`, () => {
      activeFileHandleRef.current = null;
      openBuiltInTemplate(templateId);
      onDone();
    });
  };

  const selectedTrace = useMemo(
    () =>
      selectedSegmentId
        ? traceSegmentLifecycle(selectedSegmentId, nodes, edges, segments, themeMode)
        : null,
    [selectedSegmentId, nodes, edges, segments, themeMode]
  );

  const selectedCompositeTrace = useMemo(
    () =>
      selectedCompositeTarget
        ? traceCompositeProvenance(
            selectedCompositeTarget.computeNodeId,
            selectedCompositeTarget.sinkNodeId,
            nodes,
            edges,
            segments,
            report.nodeEvaluations
          )
        : null,
    [selectedCompositeTarget, nodes, edges, segments, report.nodeEvaluations]
  );

  const selectedNode = useMemo(
    () => (selectedNodeId ? nodes.find((n) => n.id === selectedNodeId) ?? null : null),
    [selectedNodeId, nodes]
  );

  const selectedEdge = useMemo(() => {
    if (!selectedEdgeId) return null;
    const concrete = edges.find((e) => e.id === selectedEdgeId);
    if (concrete) return concrete;
    if (selectedEdgeId.startsWith('proxy-')) {
      const collapsed = buildCollapsedView(nodes, edges, segments, groups);
      return collapsed.visibleEdges.find((e) => e.id === selectedEdgeId) ?? null;
    }
    return null;
  }, [selectedEdgeId, edges, nodes, segments, groups]);

  const selectedGroup = useMemo(
    () => (selectedGroupId ? groups.find((g) => g.id === selectedGroupId) ?? null : null),
    [selectedGroupId, groups]
  );

  const tracePositionOverrides = useMemo(() => {
    if (selectedCompositeTrace) {
      return computeTraceFocusedLayout(
        nodes,
        edges,
        selectedCompositeTrace.visitedNodeIds,
        selectedCompositeTrace.traversedEdgeIds,
        selectedCompositeTrace.visitedNodeIds[0] ?? selectedCompositeTrace.computeNode.id,
        segments,
        displayMode
      );
    }
    if (selectedTrace) {
      return computeTraceFocusedLayout(
        nodes,
        edges,
        selectedTrace.visitedNodeIds,
        selectedTrace.traversedEdgeIds,
        selectedTrace.segment.originNodeId,
        segments,
        displayMode
      );
    }
    return null;
  }, [selectedCompositeTrace, selectedTrace, nodes, edges, segments, displayMode]);

  const activeStoryStep = useMemo(() => {
    if (!storyActive || stories.length === 0) return null;
    const clamped = Math.max(0, Math.min(stories.length - 1, storyStepIndex));
    return stories[clamped] ?? null;
  }, [storyActive, stories, storyStepIndex]);

  const highlightedNodeIds = useMemo(() => {
    if (selectedCompositeTrace) return new Set(selectedCompositeTrace.visitedNodeIds);
    if (selectedTrace) return new Set(selectedTrace.visitedNodeIds);
    if (selectedNodeIds.length > 0) return new Set(selectedNodeIds);
    if (selectedNodeId) return new Set([selectedNodeId]);
    if (selectedEdge) return new Set([selectedEdge.sourceId, selectedEdge.targetId]);
    if (selectedGroupId) return collectGroupSubtreeIds(selectedGroupId, groups).nodeIds;
    if (activeStoryStep) return new Set(activeStoryStep.focusNodeIds);
    return new Set<string>();
  }, [
    selectedCompositeTrace,
    selectedTrace,
    selectedNodeIds,
    selectedNodeId,
    selectedEdge,
    selectedGroupId,
    groups,
    activeStoryStep,
  ]);

  const highlightedEdgeIds = useMemo(() => {
    if (selectedCompositeTrace) return new Set(selectedCompositeTrace.traversedEdgeIds);
    if (selectedTrace) return new Set(selectedTrace.traversedEdgeIds);
    if (selectedEdgeId) return new Set([selectedEdgeId]);
    if (selectedNodeId && selectedNodeIds.length <= 1) {
      return new Set(
        edges
          .filter((e) => e.sourceId === selectedNodeId || e.targetId === selectedNodeId)
          .map((e) => e.id)
      );
    }
    if (activeStoryStep?.focusEdgeIds) return new Set(activeStoryStep.focusEdgeIds);
    return new Set<string>();
  }, [
    selectedCompositeTrace,
    selectedTrace,
    selectedEdgeId,
    selectedNodeId,
    selectedNodeIds.length,
    edges,
    activeStoryStep,
  ]);

  const compositeSegmentIds = useMemo(() => {
    if (!selectedCompositeTrace) return new Set<string>();
    return new Set([
      ...selectedCompositeTrace.ownSegments.map((s) => s.id),
      ...selectedCompositeTrace.incomingSegments.map((s) => s.id),
    ]);
  }, [selectedCompositeTrace]);

  // Build diagnostic lookup sets & maps for WebGL2 canvas + DOM badges
  const diagnosticLookups = useMemo(() => {
    const errorNodeIds = new Set<string>();
    const warningNodeIds = new Set<string>();
    const errorEdgeIds = new Set<string>();
    const warningEdgeIds = new Set<string>();
    const errorGroupIds = new Set<string>();
    const warningGroupIds = new Set<string>();
    const diagnosticsByNodeId: Record<string, GraphDiagnostic[]> = {};
    const diagnosticsByEdgeId: Record<string, GraphDiagnostic[]> = {};
    const diagnosticsByGroupId: Record<string, GraphDiagnostic[]> = {};

    for (const d of report.diagnostics) {
      for (const nid of d.nodeIds) {
        if (!diagnosticsByNodeId[nid]) diagnosticsByNodeId[nid] = [];
        diagnosticsByNodeId[nid].push(d);
        if (d.severity === 'error') errorNodeIds.add(nid);
        else warningNodeIds.add(nid);
      }
      for (const eid of d.edgeIds) {
        if (!diagnosticsByEdgeId[eid]) diagnosticsByEdgeId[eid] = [];
        diagnosticsByEdgeId[eid].push(d);
        if (d.severity === 'error') errorEdgeIds.add(eid);
        else warningEdgeIds.add(eid);
      }
      for (const gid of d.groupIds ?? []) {
        if (!diagnosticsByGroupId[gid]) diagnosticsByGroupId[gid] = [];
        diagnosticsByGroupId[gid].push(d);
        if (d.severity === 'error') errorGroupIds.add(gid);
        else warningGroupIds.add(gid);
      }
    }

    return {
      errorNodeIds,
      warningNodeIds,
      errorEdgeIds,
      warningEdgeIds,
      errorGroupIds,
      warningGroupIds,
      diagnosticsByNodeId,
      diagnosticsByEdgeId,
      diagnosticsByGroupId,
    };
  }, [report.diagnostics]);

  const isFlowTracing = selectedTrace !== null || selectedCompositeTrace !== null;
  const hasActiveHighlight =
    isFlowTracing ||
    (selectedNodeId !== null && selectedNodeIds.length <= 1) ||
    selectedEdgeId !== null ||
    activeStoryStep !== null;
  const activeAccentColor = selectedCompositeTrace
    ? '#9e3b2b'
    : selectedTrace?.segment.fillColor ??
      activeStoryStep?.accentColor ??
      (themeMode === 'dark' ? '#38bdf8' : '#2563eb');
  const activeStepOrderMap =
    selectedCompositeTrace?.stepOrderByNodeId ?? selectedTrace?.stepOrderByNodeId;

  // Global keyboard shortcuts: Help / Command / Save / Undo / Redo / Delete / Escape
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      const isMod = e.metaKey || e.ctrlKey;
      const store = useArchStore.getState();
      const hasBlockingModal = store.isCommandOpen || store.isHelpOpen || store.isExportOpen;

      if (isMod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (store.isHelpOpen) setHelpOpen(false);
        if (store.isExportOpen) setExportOpen(false);
        setCommandOpen(!store.isCommandOpen);
        return;
      }

      // Never trigger canvas/global actions while a modal dialog is open
      if (hasBlockingModal) return;

      if (e.key === 'Escape' && (templateMenuOpen || viewSettingsOpen)) {
        e.preventDefault();
        setTemplateMenuOpen(false);
        setViewSettingsOpen(false);
        return;
      }

      if (isTyping) return;

      if (!isMod && !e.altKey && (e.key === '?' || e.key === 'F1')) {
        e.preventDefault();
        setHelpOpen(true);
        return;
      }
      if (isMod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSaveFile();
        return;
      }
      if (isMod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          useArchStore.temporal.getState().redo();
        } else {
          useArchStore.temporal.getState().undo();
        }
        return;
      }
      if (isMod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        useArchStore.temporal.getState().redo();
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedEdgeId) {
          e.preventDefault();
          if (selectedEdgeId.startsWith('proxy-')) {
            toast.info('当前选中的是折叠域聚合边，请先展开子域或查看检视面板中的底层连线');
          } else {
            deleteEdge(selectedEdgeId);
          }
        } else if (selectedNodeIds.length > 1) {
          e.preventDefault();
          deleteNodes(selectedNodeIds);
        } else if (selectedNodeId) {
          e.preventDefault();
          deleteNode(selectedNodeId);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    templateMenuOpen,
    viewSettingsOpen,
    setHelpOpen,
    setExportOpen,
    setCommandOpen,
    selectedNodeId,
    selectedNodeIds,
    selectedEdgeId,
    deleteNode,
    deleteNodes,
    deleteEdge,
    handleSaveFile,
  ]);

  const linkedComputeBySinkId = useMemo(() => {
    const map: Record<string, (typeof nodes)[number] | undefined> = {};
    const nodeMap = new Map(nodes.map((n) => [n.id, n]));
    for (const n of nodes) {
      if (n.role !== 'sink') continue;
      const directEdge = edges.find((e) => {
        if (e.targetId !== n.id || e.isFeedback) return false;
        return nodeMap.get(e.sourceId)?.role === 'compute';
      });
      if (directEdge) {
        map[n.id] = nodeMap.get(directEdge.sourceId);
      }
    }
    return map;
  }, [nodes, edges]);

  const flowRuntimeValue = useMemo(
    () => ({
      report,
      linkedComputeBySinkId,
      highlightedNodeIds,
      highlightedEdgeIds,
      hasActiveHighlight,
      isFlowTracing,
      activeAccentColor,
      activeStepOrderMap,
      compositeSegmentIds,
      edgeColorOverrides: selectedCompositeTrace?.edgeColors,
      tracePositionOverrides,
      ...diagnosticLookups,
    }),
    [
      report,
      linkedComputeBySinkId,
      highlightedNodeIds,
      highlightedEdgeIds,
      hasActiveHighlight,
      isFlowTracing,
      activeAccentColor,
      activeStepOrderMap,
      compositeSegmentIds,
      selectedCompositeTrace?.edgeColors,
      tracePositionOverrides,
      diagnosticLookups,
    ]
  );

  const anyGroupCollapsed = groups.some((g) => g.collapsed);
  const hasInspectorExpanded =
    Boolean(
      selectedNode ||
        selectedNodeIds.length > 1 ||
        selectedGroup ||
        selectedEdge ||
        selectedTrace ||
        selectedCompositeTrace
    ) && !isInspectorCollapsed;

  return (
    <TooltipProvider delayDuration={220}>
      <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#f7f8fa] text-slate-900 dark:bg-[#0b111a] dark:text-slate-100">
        {/* Strict 3-zone Engineering Workbench Header */}
        <header className="z-30 flex h-12 shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white/95 px-3 backdrop-blur-sm sm:gap-5 sm:px-5 dark:border-slate-800 dark:bg-[#111a27]/95">
          {/* Left: Brand + Active Project Document */}
          <div className="flex min-w-0 items-center gap-2 sm:gap-2.5">
            <span className="text-[15px] font-semibold tracking-tight text-slate-900 whitespace-nowrap shrink-0 dark:text-slate-100">
              ArchBoard
            </span>
            <span className="hidden text-slate-300 sm:inline dark:text-slate-600" aria-hidden="true">
              /
            </span>
            <span className="hidden max-w-[110px] truncate font-mono text-[12px] font-medium text-slate-600 sm:inline md:max-w-[180px] lg:max-w-[240px] dark:text-slate-300">
              {projectName}
              {isDirty ? ' *' : ''}
            </span>
          </div>

          {/* Center: File Engineering Operations & Search */}
          <nav
            className="flex min-w-0 items-center gap-0.5 text-[12px] font-medium text-slate-700 sm:gap-1.5 dark:text-slate-300"
            aria-label="工程文件操作栏"
          >
            <button
              type="button"
              onClick={handleNewProject}
              aria-label="新建空白工程"
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2 transition-colors hover:bg-slate-100 hover:text-slate-950 whitespace-nowrap shrink-0 sm:px-2.5 dark:hover:bg-slate-800 dark:hover:text-white"
            >
              <FilePlus2 className="h-3.5 w-3.5" />
              <span className="hidden md:inline">新建</span>
            </button>

            <button
              type="button"
              onClick={() => void handleOpenFile()}
              aria-label="打开本地工程文件"
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2 transition-colors hover:bg-slate-100 hover:text-slate-950 whitespace-nowrap shrink-0 sm:px-2.5 dark:hover:bg-slate-800 dark:hover:text-white"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              <span className="hidden md:inline">打开</span>
            </button>

            <button
              type="button"
              onClick={() => void handleSaveFile()}
              aria-label="保存工程文件 (⌘S)"
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2 transition-colors hover:bg-slate-100 hover:text-slate-950 whitespace-nowrap shrink-0 sm:px-2.5 dark:hover:bg-slate-800 dark:hover:text-white"
            >
              <Save className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">
                保存<span className="hidden lg:inline"> ⌘S</span>
              </span>
            </button>

            {/* Built-in Reference Projects Dropdown */}
            <div
              className="relative"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                aria-expanded={templateMenuOpen}
                aria-haspopup="menu"
                onClick={() => {
                  setViewSettingsOpen(false);
                  setTemplateMenuOpen((v) => !v);
                }}
                className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-md px-2 transition-colors hover:bg-slate-100 hover:text-slate-950 whitespace-nowrap shrink-0 sm:px-2.5 dark:hover:bg-slate-800 dark:hover:text-white"
              >
                <span>示例工程</span>
                <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
              </button>

              {templateMenuOpen && (
                <div className="absolute left-0 top-full z-50 mt-1.5 w-80 overflow-hidden rounded-lg border border-slate-200 bg-white p-1 shadow-lg dark:border-slate-700 dark:bg-[#111a27]">
                  <button
                    type="button"
                    onClick={() =>
                      handleOpenTemplate('c4-enterprise-clean', 'C4 企业级架构', () =>
                        toast.success('已加载企业级全链路 C4 架构（嵌套子域旗舰版 · 0 报错）')
                      )
                    }
                    className="flex w-full cursor-pointer flex-col items-start rounded-md px-2.5 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <span className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                      C4 企业级架构（标准嵌套域 · 默认）
                    </span>
                    <span className="text-[11px] text-emerald-700 dark:text-emerald-400">
                      16 节点 · 9 嵌套子域 · 14 独立色段 · 0 错误 0 警告
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      handleOpenTemplate('rust-ownership-memory', 'Rust 所有权双图案例', () =>
                        toast.success('已加载「栈与堆存取机制 & Rust 所有权双图对比」（0 错误 0 警告）')
                      )
                    }
                    className="flex w-full cursor-pointer flex-col items-start rounded-md px-2.5 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <span className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                      栈堆存取流程 &amp; Rust 所有权（双图教学案例）
                    </span>
                    <span className="text-[11px] text-orange-700 dark:text-orange-400">
                      左图 3 阶段栈/堆存取对照 · 右图 Borrow/Move/唯一 Drop
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      handleOpenTemplate('c4-ecommerce-faulty', 'C4 电商交易架构（故障诊断）', () =>
                        toast.info('已加载 C4 电商核心交易与风控架构（含故意埋设的报错与回环）')
                      )
                    }
                    className="flex w-full cursor-pointer flex-col items-start rounded-md px-2.5 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <span className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                      C4 电商交易架构（故障诊断案例）
                    </span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      16 节点 · 4 C4 域 · 2 反馈回环 · 3 报错 + 2 警告
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      handleOpenTemplate('base', '极简验证流', () =>
                        toast.success('已加载极简基准拓扑')
                      )
                    }
                    className="flex w-full cursor-pointer flex-col items-start rounded-md px-2.5 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <span className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                      极简验证流 (A · B → C → D)
                    </span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      4 节点标准无环信息封装示例
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      handleOpenTemplate('multi-cycle', '多字段状态回环拓扑', () =>
                        toast.success('已加载多字段状态回环案例')
                      )
                    }
                    className="flex w-full cursor-pointer flex-col items-start rounded-md px-2.5 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <span className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                      多字段状态回环拓扑
                    </span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      演示虚线反馈与空心环珠状态机收敛
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      handleOpenTemplate('industrial-10k', '万级工业拓扑工程', () =>
                        toast.success('已生成 10,000 节点 · 50 子系统工业拓扑工程')
                      )
                    }
                    className="flex w-full cursor-pointer flex-col items-start rounded-md px-2.5 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <span className="text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                      万级工业拓扑工程 (10,000 节点)
                    </span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      50 子系统域 · 6,000 唯一字段 · WebGL2 压测
                    </span>
                  </button>
                </div>
              )}
            </div>

            <div className="mx-1 h-4 w-px bg-slate-200 dark:bg-slate-700" aria-hidden="true" />

            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              aria-label="全局检索图元与命令 (⌘K)"
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2 transition-colors hover:bg-slate-100 hover:text-slate-950 whitespace-nowrap shrink-0 sm:px-2.5 dark:hover:bg-slate-800 dark:hover:text-white"
            >
              <Search className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">
                检索<span className="hidden lg:inline"> ⌘K</span>
              </span>
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.arch.json,application/json"
              onChange={handleFallbackFileInput}
              className="hidden"
            />
          </nav>

          {/* Right: Live Diagnostics Toggle, Help & Export Modal Trigger */}
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => setDiagnosticsOpen(!isDiagnosticsOpen)}
              aria-pressed={isDiagnosticsOpen}
              aria-label={`打开拓扑诊断台 (${errorCount} 错误, ${warningCount} 警告)`}
              className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0 tabular-nums sm:px-2.5 ${
                errorCount > 0
                  ? 'border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-300 dark:hover:bg-rose-950'
                  : warningCount > 0
                    ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-300 dark:hover:bg-amber-950'
                    : 'border-slate-200 bg-white text-emerald-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-[#0d1520] dark:text-emerald-400 dark:hover:bg-slate-800'
              }`}
            >
              {errorCount > 0 ? (
                <OctagonAlert className="h-3.5 w-3.5 shrink-0" />
              ) : warningCount > 0 ? (
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="hidden md:inline">
                {errorCount > 0
                  ? `${errorCount} 错误 · ${warningCount} 警告`
                  : warningCount > 0
                    ? `0 错误 · ${warningCount} 警告`
                    : '拓扑校验正常'}
              </span>
              <span className="md:hidden">
                {errorCount + warningCount > 0 ? `${errorCount}/${warningCount}` : '正常'}
              </span>
            </button>

            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={() => setHelpOpen(true)}
                  aria-label="打开使用指南与设计原理"
                  className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2 text-[12px] font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-950 whitespace-nowrap shrink-0 sm:px-2.5 dark:border-slate-700 dark:bg-[#0d1520] dark:text-slate-200 dark:hover:bg-slate-800 dark:hover:text-white"
                >
                  <HelpCircle className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">
                    帮助<span className="hidden lg:inline"> ?</span>
                  </span>
                </button>
              </TooltipTrigger>
              <TooltipContent>使用指南、设计原理与实战演练 (?)</TooltipContent>
            </Tooltip>

            <button
              type="button"
              onClick={() => setExportOpen(true)}
              aria-label="打开导出中心"
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md bg-slate-900 px-2.5 text-[12px] font-medium text-white transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0 sm:px-3 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
            >
              <Code2 className="h-3.5 w-3.5" />
              <span>导出</span>
            </button>
          </div>
        </header>

        {/* Main Blueprint Whiteboard Viewport */}
        <main
          className="group/workspace relative flex-1 overflow-hidden"
          data-inspector-expanded={hasInspectorExpanded ? 'true' : 'false'}
        >
          {/* Compact Workspace Core Toolbar (4 high-frequency actions + View Settings Popover) */}
          <div className="pointer-events-auto absolute left-4 top-3.5 z-20 flex max-w-[calc(100%-2rem)] flex-wrap items-center gap-2 md:group-data-[inspector-expanded=true]/workspace:max-w-[calc(100%-25rem)]">
            {/* 1. Display mode */}
            <div
              className="flex items-center gap-0.5 rounded-lg border border-slate-300 bg-white/95 p-0.5 shadow-xs backdrop-blur-sm dark:border-slate-700 dark:bg-[#111a27]/95"
              role="group"
              aria-label="信息呈现形式"
            >
              <button
                type="button"
                onClick={() => setDisplayMode('bars')}
                aria-pressed={displayMode === 'bars'}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  displayMode === 'bars'
                    ? 'bg-slate-900 text-white dark:bg-sky-500 dark:text-slate-950'
                    : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                比例色块
              </button>
              <button
                type="button"
                onClick={() => setDisplayMode('table')}
                aria-pressed={displayMode === 'table'}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  displayMode === 'table'
                    ? 'bg-slate-900 text-white dark:bg-sky-500 dark:text-slate-950'
                    : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                <Table2 className="h-3.5 w-3.5" />
                字段数据表
              </button>
            </div>

            {/* 2. Edge Routing mode: Bezier vs Orthogonal CAD */}
            <div
              className="flex items-center gap-0.5 rounded-lg border border-slate-300 bg-white/95 p-0.5 shadow-xs backdrop-blur-sm dark:border-slate-700 dark:bg-[#111a27]/95"
              role="group"
              aria-label="连线走线风格"
            >
              <button
                type="button"
                onClick={() => setEdgeRoutingMode('bezier')}
                aria-pressed={edgeRoutingMode === 'bezier'}
                className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  edgeRoutingMode === 'bezier'
                    ? 'bg-slate-900 text-white dark:bg-sky-500 dark:text-slate-950'
                    : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                <Spline className="h-3.5 w-3.5" />
                平滑曲线
              </button>
              <button
                type="button"
                onClick={() => setEdgeRoutingMode('orthogonal')}
                aria-pressed={edgeRoutingMode === 'orthogonal'}
                className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  edgeRoutingMode === 'orthogonal'
                    ? 'bg-slate-900 text-white dark:bg-sky-500 dark:text-slate-950'
                    : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                <GitFork className="h-3.5 w-3.5" />
                正交折线
              </button>
            </div>

            {/* 3. Fit Viewport */}
            <button
              type="button"
              onClick={triggerFitView}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white/95 px-2.5 py-1.5 text-[12px] font-medium text-slate-700 shadow-xs backdrop-blur-sm transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-[#111a27]/95 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              适配视角
            </button>

            {/* 4. Story Mode */}
            {stories.length > 0 && (
              <button
                type="button"
                onClick={() => (storyActive ? stopStoryMode() : startStoryMode(0))}
                aria-pressed={storyActive}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium shadow-xs backdrop-blur-sm transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                  storyActive
                    ? 'border-sky-600 bg-sky-600 text-white hover:bg-sky-700 dark:border-sky-400 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400'
                    : 'border-slate-300 bg-white/95 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-[#111a27]/95 dark:text-slate-200 dark:hover:bg-slate-800'
                }`}
              >
                <Play className="h-3.5 w-3.5" />
                <span>{storyActive ? '退出演示' : `分步导览 (${stories.length})`}</span>
              </button>
            )}

            {/* 5. Consolidated View Settings Popover (Background, Theme, Group Boundaries) */}
            <div className="relative" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                aria-expanded={viewSettingsOpen}
                aria-haspopup="dialog"
                onClick={() => {
                  setTemplateMenuOpen(false);
                  setViewSettingsOpen((v) => !v);
                }}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium shadow-xs backdrop-blur-sm transition-colors whitespace-nowrap shrink-0 ${
                  viewSettingsOpen
                    ? 'border-slate-900 bg-slate-900 text-white dark:border-sky-400 dark:bg-sky-500 dark:text-slate-950'
                    : 'border-slate-300 bg-white/95 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-[#111a27]/95 dark:text-slate-200 dark:hover:bg-slate-800'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                <span>视图设置</span>
              </button>

              {viewSettingsOpen && (
                <div
                  role="dialog"
                  aria-label="视图与图纸外观设置"
                  className="absolute left-0 top-full z-30 mt-2 w-72 space-y-3.5 rounded-xl border border-slate-300 bg-white p-3.5 shadow-lg dark:border-slate-700 dark:bg-[#111a27]"
                >
                  {/* Background Pattern */}
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                      图纸背景样式（同步导出）
                    </div>
                    <div
                      className="grid grid-cols-3 gap-1 rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-800 dark:bg-[#0d1520]"
                      role="group"
                      aria-label="图纸背景样式"
                    >
                      {(
                        [
                          {id: 'grid', label: '网格', icon: Grid3x3},
                          {id: 'dots', label: '网点', icon: Grip},
                          {id: 'blank', label: '空白', icon: Square},
                        ] as const
                      ).map((opt) => {
                        const Icon = opt.icon;
                        const active = backgroundMode === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setBackgroundMode(opt.id)}
                            aria-pressed={active}
                            className={`inline-flex cursor-pointer items-center justify-center gap-1 rounded-md py-1.5 text-[12px] font-medium transition-colors whitespace-nowrap ${
                              active
                                ? 'bg-white text-slate-950 shadow-xs dark:bg-slate-800 dark:text-white'
                                : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
                            }`}
                          >
                            <Icon className="h-3.5 w-3.5" />
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Theme Mode */}
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                      工作台色彩主题
                    </div>
                    <div
                      className="grid grid-cols-2 gap-1 rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-800 dark:bg-[#0d1520]"
                      role="group"
                      aria-label="工作台色彩主题"
                    >
                      <button
                        type="button"
                        onClick={() => setThemeMode('light')}
                        aria-pressed={themeMode === 'light'}
                        className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md py-1.5 text-[12px] font-medium transition-colors whitespace-nowrap ${
                          themeMode === 'light'
                            ? 'bg-white text-slate-950 shadow-xs dark:bg-slate-800 dark:text-white'
                            : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
                        }`}
                      >
                        <Sun className="h-3.5 w-3.5 text-amber-500" />
                        浅色图纸
                      </button>
                      <button
                        type="button"
                        onClick={() => setThemeMode('dark')}
                        aria-pressed={themeMode === 'dark'}
                        className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md py-1.5 text-[12px] font-medium transition-colors whitespace-nowrap ${
                          themeMode === 'dark'
                            ? 'bg-white text-slate-950 shadow-xs dark:bg-slate-800 dark:text-white'
                            : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
                        }`}
                      >
                        <Moon className="h-3.5 w-3.5 text-sky-400" />
                        深色蓝图
                      </button>
                    </div>
                  </div>

                  {/* Group Boundaries & Collapse */}
                  {groups.length > 0 && (
                    <div className="space-y-1.5 border-t border-slate-200 pt-3 dark:border-slate-800">
                      <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                        子系统域控制 ({groups.length})
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={toggleShowGroups}
                          aria-pressed={showGroups}
                          className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[12px] font-medium transition-colors whitespace-nowrap ${
                            showGroups
                              ? 'border-slate-900 bg-slate-900 text-white dark:border-sky-500 dark:bg-sky-500 dark:text-slate-950'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800'
                          }`}
                        >
                          <Box className="h-3.5 w-3.5" />
                          分组边界
                        </button>
                        <button
                          type="button"
                          onClick={() => collapseAllGroups(!anyGroupCollapsed)}
                          className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                        >
                          <Layers className="h-3.5 w-3.5" />
                          {anyGroupCollapsed ? '展开全部' : '折叠全部'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* PixiJS 8 WebGL2 + rbush + Hybrid DOM Blueprint Whiteboard */}
          <FlowRuntimeProvider value={flowRuntimeValue}>
            <BlueprintHybridCanvas />
          </FlowRuntimeProvider>

          {/* Left Floating Editor Dock */}
          <CanvasDock />

          {/* Interactive Diagnostics Alert Drawer */}
          <DiagnosticsDrawer report={report} />

          {/* Interactive Guided Teaching Story Player */}
          <StoryPlayerDock />

          {/* Quiet bottom-left blueprint legend & real scale readout */}
          <div className="pointer-events-none absolute bottom-3.5 left-4 z-10 hidden flex-wrap items-center gap-2 font-mono text-[11px] text-slate-500 tabular-nums md:flex dark:text-slate-400">
            <span>○ 产生</span>
            <span aria-hidden="true">·</span>
            <span>◇ 计算</span>
            <span aria-hidden="true">·</span>
            <span>□ 结束</span>
            <span aria-hidden="true">|</span>
            <span>实线+实心珠 前向流</span>
            <span aria-hidden="true">·</span>
            <span>虚线+空心环 反馈回环</span>
            <span aria-hidden="true">|</span>
            <span>
              {nodes.length} 节点 · {edges.length} 边 · {segments.length} 字段
            </span>
          </div>

          <InspectorPanel
            selectedNode={selectedNode}
            selectedNodeIds={selectedNodeIds}
            selectedGroup={selectedGroup}
            selectedEdge={selectedEdge}
            nodeEvaluation={selectedNode ? report.nodeEvaluations[selectedNode.id] ?? null : null}
            nodeEvaluations={report.nodeEvaluations}
            selectedTrace={selectedTrace}
            selectedCompositeTrace={selectedCompositeTrace}
            diagnostics={report.diagnostics}
            traceMainlineStraightened={Boolean(tracePositionOverrides)}
          />
        </main>

        <Suspense fallback={null}>
          {isCommandOpen && <CommandPalette />}
          {isExportOpen && (
            <ExportModal
              isOpen={isExportOpen}
              onClose={() => setExportOpen(false)}
              report={report}
              highlightedEdgeIds={highlightedEdgeIds}
              highlightedNodeIds={highlightedNodeIds}
              activeAccentColor={activeAccentColor}
              tracePositionOverrides={tracePositionOverrides}
            />
          )}
          {isHelpOpen && <HelpModal />}
        </Suspense>

        <ConfirmDiscardDialog
          isOpen={pendingReplacePrompt !== null}
          actionLabel={pendingReplacePrompt?.label ?? ''}
          projectName={projectName}
          onSaveAndContinue={() => {
            void (async () => {
              await handleSaveFile();
              // Only proceed if user actually saved (not cancelled in Save dialog)
              if (!useArchStore.getState().isDirty) {
                confirmReplaceProject();
              }
            })();
          }}
          onDiscardAndContinue={confirmReplaceProject}
          onCancel={cancelReplaceProject}
        />

        <Toaster
          theme={themeMode}
          position="top-center"
          offset={58}
          richColors
          closeButton
        />
      </div>
    </TooltipProvider>
  );
}

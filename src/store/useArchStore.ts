import {create} from 'zustand';
import {temporal} from 'zundo';
import {
  createBlankProject,
  createC4EcommerceFaultyProject,
  createC4EnterpriseCleanProject,
  type ProjectTemplate,
} from '../data/c4SampleProject';
import {createRustOwnershipProject} from '../data/rustOwnershipProject';
import {GRAPH_PRESETS, generateIndustrial10kPreset, type GraphPreset} from '../data/presets';
import {translateEdgeControlPoints} from '../engine/edgeGeometry';
import {
  applyDiagnosticEdgeFix,
  collectGroupSubtreeIds,
  wouldCreateForwardCycle,
} from '../engine/infoFlowAlgebra';
import {parseProjectJson, validateProjectObject} from '../engine/projectSchema';
import {computeLayoutAsync} from '../engine/workerClient';
import {loadGraphFromIdb, saveGraphToIdbDebounced} from './idbPersistence';
import type {
  BackgroundMode,
  CanvasEdge,
  CanvasGroup,
  CanvasNode,
  CanvasTool,
  DiagnosticFixKind,
  DisplayMode,
  EdgeRoutingMode,
  InfoSegment,
  NodeLayoutOverride,
  NodeRole,
  StoryStep,
  ThemeMode,
} from '../types/canvas';

const THEME_STORAGE_KEY = 'archboard_theme_v2';
const BACKGROUND_STORAGE_KEY = 'archboard_bg_v1';

export const UNIQUE_SEGMENT_PALETTE = [
  {fill: '#9333ea', border: '#6b21a8', name: '紫罗兰'},
  {fill: '#f97316', border: '#c2410c', name: '琥珀橙'},
  {fill: '#9e3b2b', border: '#6e2418', name: '红棕'},
  {fill: '#0284c7', border: '#0369a1', name: '天蓝'},
  {fill: '#0d9488', border: '#115e59', name: '青绿'},
  {fill: '#db2777', border: '#9d174d', name: '玫红'},
  {fill: '#4f46e5', border: '#3730a3', name: '靛蓝'},
  {fill: '#d97706', border: '#b45309', name: '金琥珀'},
  {fill: '#059669', border: '#047857', name: '翠绿'},
  {fill: '#e11d48', border: '#9f1239', name: '绯红'},
  {fill: '#7c3aed', border: '#5b21b6', name: '深紫'},
  {fill: '#0891b2', border: '#155e75', name: '湖青'},
];

interface PersistedGraph {
  activePresetId: GraphPreset['id'] | ProjectTemplate['id'] | 'custom';
  projectName: string;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  segments: InfoSegment[];
  groups: CanvasGroup[];
  stories?: StoryStep[];
}

function cloneProjectTemplate(tpl: ProjectTemplate): PersistedGraph {
  return {
    activePresetId: tpl.id,
    projectName: tpl.fileName,
    nodes: tpl.nodes.map((n) => ({...n})),
    edges: tpl.edges.map((e) => ({
      ...e,
      blockedSegmentIds: e.blockedSegmentIds ? [...e.blockedSegmentIds] : undefined,
      allowedSegmentIds: e.allowedSegmentIds ? [...e.allowedSegmentIds] : undefined,
      controlPoints: e.controlPoints ? e.controlPoints.map((p) => ({...p})) : undefined,
    })),
    segments: tpl.segments.map((s) => ({...s})),
    groups: tpl.groups.map((g) => ({...g, nodeIds: [...g.nodeIds]})),
    stories: tpl.stories
      ? tpl.stories.map((st) => ({
          ...st,
          focusNodeIds: [...st.focusNodeIds],
          focusEdgeIds: st.focusEdgeIds ? [...st.focusEdgeIds] : undefined,
        }))
      : [],
  };
}

function clonePreset(preset: GraphPreset): PersistedGraph {
  const fileMap: Record<GraphPreset['id'], string> = {
    base: 'minimal-flow.arch.json',
    'multi-cycle': 'multi-cycle-flow.arch.json',
    'industrial-10k': 'industrial-10k-scale.arch.json',
  };
  return {
    activePresetId: preset.id,
    projectName: fileMap[preset.id] ?? `${preset.id}.arch.json`,
    nodes: preset.nodes.map((n) => ({...n})),
    edges: preset.edges.map((e) => ({
      ...e,
      blockedSegmentIds: e.blockedSegmentIds ? [...e.blockedSegmentIds] : undefined,
      allowedSegmentIds: e.allowedSegmentIds ? [...e.allowedSegmentIds] : undefined,
      controlPoints: e.controlPoints ? e.controlPoints.map((p) => ({...p})) : undefined,
    })),
    segments: preset.segments.map((s) => ({...s})),
    groups: preset.groups.map((g) => ({...g, nodeIds: [...g.nodeIds]})),
    stories: [],
  };
}

function loadInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // ignore
  }
  return 'light';
}

function applyDocumentTheme(mode: ThemeMode) {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('dark', mode === 'dark');
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    // ignore
  }
}

function loadInitialBackgroundMode(): BackgroundMode {
  if (typeof window === 'undefined') return 'grid';
  try {
    const saved = window.localStorage.getItem(BACKGROUND_STORAGE_KEY);
    if (saved === 'grid' || saved === 'dots' || saved === 'blank') return saved;
  } catch {
    // ignore
  }
  return 'grid';
}

function persistBackgroundMode(mode: BackgroundMode) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(BACKGROUND_STORAGE_KEY, mode);
  } catch {
    // ignore
  }
}

let localMutationSeq = 0;

function persistGraph(state: PersistedGraph) {
  localMutationSeq += 1;
  saveGraphToIdbDebounced({
    ...state,
    stories: state.stories ?? useArchStore.getState().stories,
  });
}

function allocateUniqueColor(segments: InfoSegment[], preferredIndex = 0) {
  const used = new Set(segments.map((s) => s.fillColor.toLowerCase()));
  const preferred = UNIQUE_SEGMENT_PALETTE[preferredIndex % UNIQUE_SEGMENT_PALETTE.length];
  if (!used.has(preferred.fill.toLowerCase())) {
    return preferred;
  }
  const unused = UNIQUE_SEGMENT_PALETTE.find((c) => !used.has(c.fill.toLowerCase()));
  if (unused) return unused;

  const hue = (segments.length * 137.508) % 360;
  const hslToHex = (h: number, s: number, l: number) => {
    const sNorm = s / 100;
    const lNorm = l / 100;
    const a = sNorm * Math.min(lNorm, 1 - lNorm);
    const f = (n: number) => {
      const k = (n + h / 30) % 12;
      const color = lNorm - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
      return Math.round(255 * color)
        .toString(16)
        .padStart(2, '0');
    };
    return `#${f(0)}${f(8)}${f(4)}`;
  };
  return {
    fill: hslToHex(hue, 72, 44),
    border: hslToHex(hue, 74, 30),
    name: '自定义色',
  };
}

function nextNodeName(nodes: CanvasNode[], role: NodeRole): string {
  const existing = new Set(nodes.map((n) => n.name));
  const candidates =
    role === 'source'
      ? ['A', 'B', 'U', 'K', 'S1', 'S2', 'S3', 'S4']
      : role === 'compute'
        ? ['C', 'P', 'C1', 'C2', 'C3', 'C4']
        : ['D', 'E', 'D1', 'D2', 'D3', 'D4'];

  for (const c of candidates) {
    if (!existing.has(c)) return c;
  }
  let idx = nodes.length + 1;
  while (existing.has(`N${idx}`)) idx += 1;
  return `N${idx}`;
}

export interface ArchStoreState {
  activePresetId: GraphPreset['id'] | ProjectTemplate['id'] | 'custom';
  projectName: string;
  isDirty: boolean;
  isHydrated: boolean;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  segments: InfoSegment[];
  groups: CanvasGroup[];
  stories: StoryStep[];

  storyActive: boolean;
  storyStepIndex: number;
  storyPlaying: boolean;

  themeMode: ThemeMode;
  backgroundMode: BackgroundMode;
  displayMode: DisplayMode;
  edgeRoutingMode: EdgeRoutingMode;
  showGroups: boolean;
  traceIsolation: boolean;
  activeTool: CanvasTool;
  connectingFromNodeId: string | null;

  selectedNodeId: string | null;
  selectedNodeIds: string[];
  selectedGroupId: string | null;
  selectedEdgeId: string | null;
  selectedSegmentId: string | null;
  selectedCompositeTarget: {computeNodeId: string; sinkNodeId: string} | null;

  isCommandOpen: boolean;
  isExportOpen: boolean;
  isDiagnosticsOpen: boolean;
  isHelpOpen: boolean;
  isInspectorCollapsed: boolean;
  pendingSinkConvertNodeId: string | null;
  hydrationError: string | null;
  pendingReplacePrompt: {label: string; run: () => void} | null;
  fitViewCounter: number;
  focusNodesRequest: {ids: string[]; maxZoom?: number; nonce: number} | null;
  exportModalTarget: {
    tab: 'visual' | 'typescript' | 'project' | 'formal';
    formalView?: 'invariants' | 'lean4';
    leanSymbol?: string;
    nonce: number;
  } | null;

  // Actions
  hydrateFromIdb: () => Promise<void>;
  clearHydrationError: () => void;
  requestReplaceProject: (label: string, run: () => void) => void;
  confirmReplaceProject: () => void;
  cancelReplaceProject: () => void;
  newProject: () => void;
  openBuiltInTemplate: (
    templateId:
      | 'c4-enterprise-clean'
      | 'c4-ecommerce-faulty'
      | 'rust-ownership-memory'
      | 'base'
      | 'multi-cycle'
      | 'industrial-10k'
  ) => void;
  switchPreset: (presetId: GraphPreset['id']) => void;
  setProjectName: (name: string) => void;
  markSaved: (fileName?: string) => void;
  setThemeMode: (mode: ThemeMode) => void;
  toggleThemeMode: () => void;
  setBackgroundMode: (mode: BackgroundMode) => void;
  setDisplayMode: (mode: DisplayMode) => void;
  setEdgeRoutingMode: (mode: EdgeRoutingMode) => void;
  toggleShowGroups: () => void;
  setTraceIsolation: (isolated: boolean) => void;
  setActiveTool: (tool: CanvasTool) => void;
  setConnectingFromNodeId: (nodeId: string | null) => void;
  setCommandOpen: (open: boolean) => void;
  setExportOpen: (open: boolean) => void;
  openFormalSpecAt: (leanSymbol?: string, formalView?: 'invariants' | 'lean4') => void;
  setDiagnosticsOpen: (open: boolean) => void;
  setHelpOpen: (open: boolean) => void;
  setInspectorCollapsed: (collapsed: boolean) => void;
  setPendingSinkConvertNodeId: (nodeId: string | null) => void;
  triggerFitView: () => void;
  requestFocusNodes: (ids: string[], maxZoom?: number) => void;
  applyDiagnosticFix: (kind: DiagnosticFixKind, edgeId?: string) => void;

  startStoryMode: (stepIndex?: number) => void;
  stopStoryMode: () => void;
  setStoryStepIndex: (stepIndex: number) => void;
  nextStoryStep: () => void;
  prevStoryStep: () => void;
  toggleStoryPlaying: () => void;

  selectNode: (nodeId: string | null, additive?: boolean) => void;
  setSelectedNodeIds: (nodeIds: string[]) => void;
  selectGroup: (groupId: string | null) => void;
  selectEdge: (edgeId: string | null) => void;
  selectSegment: (segmentId: string | null) => void;
  selectComposite: (computeNodeId: string, sinkNodeId: string) => void;
  clearSelection: () => void;

  addNode: (role: NodeRole, position: {x: number; y: number}) => string;
  updateNode: (
    nodeId: string,
    patch: Partial<Pick<CanvasNode, 'name' | 'subtitle' | 'labelSide' | 'barSide'>>
  ) => void;
  convertNodeRole: (nodeId: string, targetRole: NodeRole) => void;
  deleteNode: (nodeId: string) => void;
  deleteNodes: (nodeIds: string[]) => void;
  setNodePosition: (nodeId: string, x: number, y: number) => void;
  moveNodes: (updates: Record<string, {x: number; y: number}>) => void;
  alignSelectedNodes: (axis: 'x' | 'y') => void;
  distributeSelectedNodes: (axis: 'x' | 'y') => void;
  applyLayoutPositions: (positions: Record<string, NodeLayoutOverride>) => void;

  connectEdge: (
    sourceId: string,
    targetId: string,
    sourceHandle?: string | null,
    targetHandle?: string | null
  ) => void;
  reconnectEdge: (
    edgeId: string,
    endpoint: 'source' | 'target',
    nextRawNodeId: string,
    anchorAngle?: number
  ) => 'ok' | 'duplicate' | 'noop';
  updateEdge: (
    edgeId: string,
    patch: Partial<
      Pick<
        CanvasEdge,
        | 'isFeedback'
        | 'label'
        | 'blockedSegmentIds'
        | 'allowedSegmentIds'
        | 'controlPoints'
        | 'sourceAnchorAngle'
        | 'targetAnchorAngle'
      >
    >
  ) => void;
  deleteEdge: (edgeId: string) => void;
  toggleFeedbackLoop: (sourceId: string, targetId: string, label: string) => void;

  addSegment: (
    nodeId: string,
    name: string,
    shortLabel: string,
    length: number,
    colorIdx?: number,
    fieldKey?: string,
    fieldType?: string
  ) => void;
  updateSegment: (
    segmentId: string,
    patch: Partial<Pick<InfoSegment, 'name' | 'shortLabel' | 'fieldKey' | 'fieldType' | 'length'>>
  ) => void;
  deleteSegment: (segmentId: string) => void;

  addGroup: (
    title: string,
    nodeIds: string[],
    parentGroupId?: string | null,
    anchor?: {x: number; y: number}
  ) => string;
  updateGroup: (
    groupId: string,
    patch: Partial<
      Pick<CanvasGroup, 'title' | 'nodeIds' | 'collapsed' | 'parentGroupId' | 'x' | 'y' | 'width' | 'height'>
    >
  ) => void;
  moveGroupSubtree: (groupId: string, dx: number, dy: number) => void;
  toggleGroupCollapsed: (groupId: string) => void;
  collapseAllGroups: (collapsed: boolean) => void;
  deleteGroup: (groupId: string) => void;

  exportJson: () => string;
  importJson: (raw: string, fileName?: string) => {ok: true} | {ok: false; error: string};
}

const initialTheme = loadInitialTheme();
const initialBackgroundMode = loadInitialBackgroundMode();
applyDocumentTheme(initialTheme);
const initial = cloneProjectTemplate(createC4EnterpriseCleanProject());

export const useArchStore = create<ArchStoreState>()(
  temporal(
    (set, get) => ({
      activePresetId: initial.activePresetId,
      projectName: initial.projectName,
      isDirty: false,
      isHydrated: false,
      nodes: initial.nodes,
      edges: initial.edges,
      segments: initial.segments,
      groups: initial.groups,
      stories: initial.stories ?? [],

      storyActive: false,
      storyStepIndex: 0,
      storyPlaying: false,

      themeMode: initialTheme,
      backgroundMode: initialBackgroundMode,
      displayMode: 'bars',
      edgeRoutingMode: 'bezier',
      showGroups: true,
      traceIsolation: false,
      activeTool: 'select',
      connectingFromNodeId: null,

      selectedNodeId: null,
      selectedNodeIds: [],
      selectedGroupId: null,
      selectedEdgeId: null,
      selectedSegmentId: null,
      selectedCompositeTarget: null,

      isCommandOpen: false,
      isExportOpen: false,
      isDiagnosticsOpen: false,
      isHelpOpen: false,
      isInspectorCollapsed: false,
      pendingSinkConvertNodeId: null,
      hydrationError: null,
      pendingReplacePrompt: null,
      fitViewCounter: 0,
      focusNodesRequest: null,
      exportModalTarget: null,

      clearHydrationError: () => set({hydrationError: null}),

      requestReplaceProject: (label, run) => {
        if (!get().isDirty) {
          run();
          return;
        }
        set({pendingReplacePrompt: {label, run}});
      },

      confirmReplaceProject: () => {
        const prompt = get().pendingReplacePrompt;
        set({pendingReplacePrompt: null});
        if (prompt) {
          prompt.run();
        }
      },

      cancelReplaceProject: () => set({pendingReplacePrompt: null}),

      hydrateFromIdb: async () => {
        const startSeq = localMutationSeq;
        const saved = await loadGraphFromIdb<unknown>();
        if (localMutationSeq !== startSeq) {
          set({isHydrated: true});
          return;
        }
        if (saved === null) {
          set({isHydrated: true});
          return;
        }
        const validated = validateProjectObject(saved);
        if (validated.ok) {
          const data = validated.data;
          set((s) => ({
            activePresetId:
              (data.activePresetId as PersistedGraph['activePresetId']) ?? 'custom',
            projectName:
              typeof data.projectName === 'string' && data.projectName.trim()
                ? data.projectName
                : 'saved-project.arch.json',
            isDirty: false,
            isHydrated: true,
            hydrationError: null,
            nodes: data.nodes,
            edges: data.edges,
            segments: data.segments,
            groups: data.groups,
            stories: data.stories,
            storyActive: false,
            storyStepIndex: 0,
            storyPlaying: false,
            fitViewCounter: s.fitViewCounter + 1,
          }));
          useArchStore.temporal.getState().clear();
        } else {
          set({
            isHydrated: true,
            hydrationError: `本地缓存数据未通过校验，已回退至默认示例工程（${validated.error}）`,
          });
        }
      },

      newProject: () => {
        const blank = cloneProjectTemplate(createBlankProject());
        set((s) => ({
          ...blank,
          stories: blank.stories ?? [],
          storyActive: false,
          storyStepIndex: 0,
          storyPlaying: false,
          isDirty: false,
          selectedNodeId: null,
          selectedNodeIds: [],
          selectedGroupId: null,
          selectedEdgeId: null,
          selectedSegmentId: null,
          selectedCompositeTarget: null,
          connectingFromNodeId: null,
          isInspectorCollapsed: false,
          pendingSinkConvertNodeId: null,
          traceIsolation: false,
          activeTool: 'select',
          fitViewCounter: s.fitViewCounter + 1,
        }));
        persistGraph(blank);
        useArchStore.temporal.getState().clear();
      },

      openBuiltInTemplate: (templateId) => {
        const next =
          templateId === 'c4-enterprise-clean'
            ? cloneProjectTemplate(createC4EnterpriseCleanProject())
            : templateId === 'c4-ecommerce-faulty'
              ? cloneProjectTemplate(createC4EcommerceFaultyProject())
              : templateId === 'rust-ownership-memory'
                ? cloneProjectTemplate(createRustOwnershipProject())
                : templateId === 'industrial-10k'
                  ? clonePreset(generateIndustrial10kPreset())
                  : clonePreset(GRAPH_PRESETS.find((p) => p.id === templateId) ?? GRAPH_PRESETS[0]);
        set((s) => ({
          ...next,
          stories: next.stories ?? [],
          storyActive: false,
          storyStepIndex: 0,
          storyPlaying: false,
          isDirty: false,
          selectedNodeId: null,
          selectedNodeIds: [],
          selectedGroupId: null,
          selectedEdgeId: null,
          selectedSegmentId: null,
          selectedCompositeTarget: null,
          connectingFromNodeId: null,
          isInspectorCollapsed: false,
          pendingSinkConvertNodeId: null,
          traceIsolation: false,
          activeTool: 'select',
          isDiagnosticsOpen: templateId === 'c4-ecommerce-faulty',
          fitViewCounter: s.fitViewCounter + 1,
        }));
        persistGraph(next);
        useArchStore.temporal.getState().clear();
      },

      switchPreset: (presetId) => {
        get().openBuiltInTemplate(presetId);
      },

      setProjectName: (name) => {
        const s = get();
        const trimmed = name.trim() || 'untitled.arch.json';
        set({projectName: trimmed, isDirty: true});
        persistGraph({
          activePresetId: s.activePresetId,
          projectName: trimmed,
          nodes: s.nodes,
          edges: s.edges,
          segments: s.segments,
          groups: s.groups,
        });
      },

      markSaved: (fileName) => {
        const s = get();
        const nextName = fileName?.trim() || s.projectName;
        set({projectName: nextName, isDirty: false});
        persistGraph({
          activePresetId: s.activePresetId,
          projectName: nextName,
          nodes: s.nodes,
          edges: s.edges,
          segments: s.segments,
          groups: s.groups,
        });
      },

      setThemeMode: (mode) => {
        applyDocumentTheme(mode);
        set({themeMode: mode});
      },
      toggleThemeMode: () => {
        const next: ThemeMode = get().themeMode === 'light' ? 'dark' : 'light';
        applyDocumentTheme(next);
        set({themeMode: next});
      },
      setBackgroundMode: (mode) => {
        persistBackgroundMode(mode);
        set({backgroundMode: mode});
      },
      setDisplayMode: (mode) => set({displayMode: mode}),
      setEdgeRoutingMode: (mode) => set({edgeRoutingMode: mode}),
      toggleShowGroups: () => set((s) => ({showGroups: !s.showGroups})),
      setTraceIsolation: (isolated) => set({traceIsolation: isolated}),
      setActiveTool: (tool) => set({activeTool: tool, connectingFromNodeId: null}),
      setConnectingFromNodeId: (nodeId) => set({connectingFromNodeId: nodeId}),
      setCommandOpen: (open) => set({isCommandOpen: open}),
      setExportOpen: (open) => set({isExportOpen: open}),
      openFormalSpecAt: (leanSymbol, formalView = 'lean4') =>
        set((s) => ({
          isExportOpen: true,
          exportModalTarget: {
            tab: 'formal',
            formalView,
            leanSymbol,
            nonce: (s.exportModalTarget?.nonce ?? 0) + 1,
          },
        })),
      setDiagnosticsOpen: (open) =>
        set((s) => ({
          isDiagnosticsOpen: open,
          ...(open && s.storyActive ? {storyActive: false, storyPlaying: false} : {}),
        })),
      setHelpOpen: (open) => set({isHelpOpen: open}),
      setInspectorCollapsed: (collapsed) => set({isInspectorCollapsed: collapsed}),
      setPendingSinkConvertNodeId: (nodeId) => set({pendingSinkConvertNodeId: nodeId}),
      triggerFitView: () => set((s) => ({fitViewCounter: s.fitViewCounter + 1})),
      requestFocusNodes: (ids, maxZoom) =>
        set((s) => ({
          focusNodesRequest: {
            ids,
            maxZoom,
            nonce: (s.focusNodesRequest?.nonce ?? 0) + 1,
          },
        })),

      startStoryMode: (stepIndex = 0) => {
        const s = get();
        if (s.stories.length === 0) return;
        const clamped = Math.max(0, Math.min(s.stories.length - 1, stepIndex));
        const step = s.stories[clamped];
        set((prev) => ({
          storyActive: true,
          storyStepIndex: clamped,
          storyPlaying: false,
          isDiagnosticsOpen: false,
          selectedNodeId: null,
          selectedNodeIds: [],
          selectedEdgeId: null,
          selectedGroupId: null,
          selectedSegmentId: null,
          selectedCompositeTarget: null,
          focusNodesRequest:
            step.focusNodeIds.length > 0
              ? {
                  ids: step.focusNodeIds,
                  maxZoom: step.cameraZoom ?? 0.96,
                  nonce: (prev.focusNodesRequest?.nonce ?? 0) + 1,
                }
              : prev.focusNodesRequest,
        }));
      },

      stopStoryMode: () =>
        set((prev) => ({
          storyActive: false,
          storyPlaying: false,
          fitViewCounter: prev.fitViewCounter + 1,
        })),

      setStoryStepIndex: (stepIndex) => {
        const s = get();
        if (s.stories.length === 0) return;
        const clamped = Math.max(0, Math.min(s.stories.length - 1, stepIndex));
        const step = s.stories[clamped];
        set((prev) => ({
          storyActive: true,
          isDiagnosticsOpen: false,
          storyStepIndex: clamped,
          focusNodesRequest:
            step.focusNodeIds.length > 0
              ? {
                  ids: step.focusNodeIds,
                  maxZoom: step.cameraZoom ?? 0.96,
                  nonce: (prev.focusNodesRequest?.nonce ?? 0) + 1,
                }
              : prev.focusNodesRequest,
        }));
      },

      nextStoryStep: () => {
        const s = get();
        if (s.stories.length === 0) return;
        const nextIdx = s.storyStepIndex + 1;
        if (nextIdx >= s.stories.length) {
          set({storyPlaying: false});
          return;
        }
        get().setStoryStepIndex(nextIdx);
      },

      prevStoryStep: () => {
        const s = get();
        if (s.stories.length === 0) return;
        const prevIdx = Math.max(0, s.storyStepIndex - 1);
        get().setStoryStepIndex(prevIdx);
      },

      toggleStoryPlaying: () => {
        const s = get();
        if (s.stories.length === 0) return;
        if (!s.storyActive) {
          get().startStoryMode(0);
          set({storyPlaying: true});
          return;
        }
        if (s.storyStepIndex >= s.stories.length - 1 && !s.storyPlaying) {
          get().setStoryStepIndex(0);
        }
        set((prev) => ({storyPlaying: !prev.storyPlaying}));
      },

      applyDiagnosticFix: (kind, edgeId) => {
        const state = get();
        if (kind === 'relayout_hierarchical') {
          void computeLayoutAsync(
            state.nodes,
            state.edges,
            state.groups,
            state.segments,
            state.displayMode
          )
            .then((positions) => {
              get().applyLayoutPositions(positions);
            })
            .catch(() => {
              // Worker or layout failure handled gracefully without crashing store
            });
          return;
        }
        if (!edgeId) return;
        const nextEdges = applyDiagnosticEdgeFix(state.edges, kind, edgeId);
        set({
          edges: nextEdges,
          isDirty: true,
          selectedEdgeId: kind === 'delete_edge' ? null : edgeId,
        });
        persistGraph({
          activePresetId: state.activePresetId,
          projectName: state.projectName,
          nodes: state.nodes,
          edges: nextEdges,
          segments: state.segments,
          groups: state.groups,
        });
      },

      selectNode: (nodeId, additive = false) =>
        set((s) => {
          if (nodeId === null) {
            return {
              selectedNodeId: null,
              selectedNodeIds: [],
              selectedGroupId: null,
              selectedEdgeId: null,
              selectedSegmentId: null,
              selectedCompositeTarget: null,
              isInspectorCollapsed: false,
              pendingSinkConvertNodeId: null,
              traceIsolation: false,
            };
          }
          if (additive) {
            const exists = s.selectedNodeIds.includes(nodeId);
            const nextIds = exists
              ? s.selectedNodeIds.filter((id) => id !== nodeId)
              : [...s.selectedNodeIds, nodeId];
            return {
              selectedNodeIds: nextIds,
              selectedNodeId: nextIds.length === 1 ? nextIds[0] : nextIds[nextIds.length - 1] ?? null,
              selectedGroupId: null,
              selectedEdgeId: null,
              selectedSegmentId: null,
              selectedCompositeTarget: null,
              pendingSinkConvertNodeId: null,
              traceIsolation: false,
            };
          }
          const togglingOff = s.selectedNodeId === nodeId && s.selectedNodeIds.length <= 1;
          return {
            selectedNodeId: togglingOff ? null : nodeId,
            selectedNodeIds: togglingOff ? [] : [nodeId],
            selectedGroupId: null,
            selectedEdgeId: null,
            selectedSegmentId: null,
            selectedCompositeTarget: null,
            isInspectorCollapsed: togglingOff ? false : s.isInspectorCollapsed,
            pendingSinkConvertNodeId: null,
            traceIsolation: false,
          };
        }),

      setSelectedNodeIds: (nodeIds) =>
        set({
          selectedNodeIds: nodeIds,
          selectedNodeId: nodeIds.length === 1 ? nodeIds[0] : null,
          selectedGroupId: null,
          selectedEdgeId: null,
          selectedSegmentId: null,
          selectedCompositeTarget: null,
          traceIsolation: false,
        }),

      selectGroup: (groupId) =>
        set((s) => ({
          selectedGroupId: groupId === null ? null : s.selectedGroupId === groupId ? null : groupId,
          selectedNodeId: null,
          selectedNodeIds: [],
          selectedEdgeId: null,
          selectedSegmentId: null,
          selectedCompositeTarget: null,
          traceIsolation: false,
        })),

      selectEdge: (edgeId) =>
        set((s) => ({
          selectedEdgeId: edgeId === null ? null : s.selectedEdgeId === edgeId ? null : edgeId,
          selectedNodeId: null,
          selectedNodeIds: [],
          selectedGroupId: null,
          selectedSegmentId: null,
          selectedCompositeTarget: null,
          traceIsolation: false,
        })),

      selectSegment: (segmentId) =>
        set((s) => ({
          selectedSegmentId:
            segmentId === null ? null : s.selectedSegmentId === segmentId ? null : segmentId,
          selectedNodeId: null,
          selectedNodeIds: [],
          selectedGroupId: null,
          selectedEdgeId: null,
          selectedCompositeTarget: null,
          traceIsolation: segmentId === null ? false : s.traceIsolation,
        })),

      selectComposite: (computeNodeId, sinkNodeId) =>
        set((s) => {
          const same =
            s.selectedCompositeTarget &&
            s.selectedCompositeTarget.computeNodeId === computeNodeId &&
            s.selectedCompositeTarget.sinkNodeId === sinkNodeId;
          return {
            selectedCompositeTarget: same ? null : {computeNodeId, sinkNodeId},
            selectedNodeId: null,
            selectedNodeIds: [],
            selectedGroupId: null,
            selectedEdgeId: null,
            selectedSegmentId: null,
            traceIsolation: same ? false : s.traceIsolation,
          };
        }),

      clearSelection: () =>
        set({
          selectedNodeId: null,
          selectedNodeIds: [],
          selectedGroupId: null,
          selectedEdgeId: null,
          selectedSegmentId: null,
          selectedCompositeTarget: null,
          connectingFromNodeId: null,
          isInspectorCollapsed: false,
          pendingSinkConvertNodeId: null,
          traceIsolation: false,
        }),

      addNode: (role, position) => {
        const state = get();
        const id = `node-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const name = nextNodeName(state.nodes, role);
        const shape = role === 'source' ? 'circle' : role === 'compute' ? 'diamond' : 'square';
        const size = role === 'compute' ? 108 : role === 'source' ? 88 : 84;
        const barSide = role === 'source' && position.x < 0 ? 'left' : 'right';
        const labelSide = barSide;

        const newNode: CanvasNode = {
          id,
          name,
          subtitle: role === 'source' ? '产生节点' : role === 'compute' ? '计算节点' : '结束节点',
          shape,
          role,
          x: Math.round(position.x),
          y: Math.round(position.y),
          width: size,
          height: size,
          labelSide,
          barSide,
        };

        const nextSegments = [...state.segments];
        if (role === 'source' || role === 'compute') {
          const palette = allocateUniqueColor(
            nextSegments,
            role === 'compute' ? 2 : nextSegments.length
          );
          const idx = nextSegments.length + 1;
          nextSegments.push({
            id: `seg-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
            originNodeId: id,
            name: role === 'compute' ? `${name} 独立信息量` : `${name} 信息段`,
            shortLabel: name,
            fieldKey:
              role === 'compute'
                ? `meta_${name.toLowerCase()}`
                : `info_${name.toLowerCase()}_${idx}`,
            fieldType: role === 'compute' ? 'Derived' : 'SourceBlock',
            length: role === 'compute' ? 44 : 112,
            fillColor: palette.fill,
            borderColor: palette.border,
          });
        }

        const nextNodes = [...state.nodes, newNode];
        set({
          activePresetId: 'custom',
          isDirty: true,
          nodes: nextNodes,
          segments: nextSegments,
          activeTool: 'select',
          selectedNodeId: id,
          selectedNodeIds: [id],
          selectedGroupId: null,
          selectedEdgeId: null,
          selectedSegmentId: null,
          selectedCompositeTarget: null,
        });
        persistGraph({
          activePresetId: 'custom',
          projectName: state.projectName,
          nodes: nextNodes,
          edges: state.edges,
          segments: nextSegments,
          groups: state.groups,
        });
        return id;
      },

      updateNode: (nodeId, patch) => {
        const state = get();
        const nextNodes = state.nodes.map((n) => (n.id === nodeId ? {...n, ...patch} : n));
        set({activePresetId: 'custom', isDirty: true, nodes: nextNodes});
        persistGraph({
          activePresetId: 'custom',
          projectName: state.projectName,
          nodes: nextNodes,
          edges: state.edges,
          segments: state.segments,
          groups: state.groups,
        });
      },

      convertNodeRole: (nodeId, targetRole) => {
        const state = get();
        const targetNode = state.nodes.find((n) => n.id === nodeId);
        if (!targetNode || targetNode.role === targetRole) return;

        const targetShape: CanvasNode['shape'] =
          targetRole === 'source' ? 'circle' : targetRole === 'compute' ? 'diamond' : 'square';
        const targetSize = targetRole === 'compute' ? 108 : targetRole === 'source' ? 88 : 84;
        const defaultRoleSubtitles = new Set([
          '',
          '产生节点',
          '计算节点',
          '中继计算节点',
          '结束节点',
        ]);
        const nextSubtitle =
          targetNode.subtitle === undefined || defaultRoleSubtitles.has(targetNode.subtitle.trim())
            ? targetRole === 'source'
              ? '产生节点'
              : targetRole === 'compute'
                ? '计算节点'
                : '结束节点'
            : targetNode.subtitle;

        const nextNodes = state.nodes.map((n) =>
          n.id === nodeId
            ? {
                ...n,
                role: targetRole,
                shape: targetShape,
                width: targetSize,
                height: targetSize,
                subtitle: nextSubtitle,
              }
            : n
        );

        let nextSegments = state.segments;
        let nextEdges = state.edges;
        let nextSelectedSegmentId = state.selectedSegmentId;

        if (targetRole === 'sink') {
          const removedSegIds = new Set(
            state.segments.filter((s) => s.originNodeId === nodeId).map((s) => s.id)
          );
          if (removedSegIds.size > 0) {
            nextSegments = state.segments.filter((s) => s.originNodeId !== nodeId);
            nextEdges = state.edges.map((e) => {
              const hasBlocked = Boolean(e.blockedSegmentIds?.length);
              const hasAllowed = Boolean(e.allowedSegmentIds?.length);
              if (!hasBlocked && !hasAllowed) return e;
              const nextBlocked = e.blockedSegmentIds?.filter((id) => !removedSegIds.has(id));
              const nextAllowed = e.allowedSegmentIds?.filter((id) => !removedSegIds.has(id));
              return {
                ...e,
                blockedSegmentIds: nextBlocked && nextBlocked.length > 0 ? nextBlocked : undefined,
                allowedSegmentIds: nextAllowed && nextAllowed.length > 0 ? nextAllowed : undefined,
              };
            });
            if (nextSelectedSegmentId && removedSegIds.has(nextSelectedSegmentId)) {
              nextSelectedSegmentId = null;
            }
          }
        }

        set({
          activePresetId: 'custom',
          isDirty: true,
          nodes: nextNodes,
          segments: nextSegments,
          edges: nextEdges,
          selectedSegmentId: nextSelectedSegmentId,
          pendingSinkConvertNodeId: null,
        });
        persistGraph({
          activePresetId: 'custom',
          projectName: state.projectName,
          nodes: nextNodes,
          edges: nextEdges,
          segments: nextSegments,
          groups: state.groups,
        });
      },

      deleteNode: (nodeId) => {
        get().deleteNodes([nodeId]);
      },

      deleteNodes: (nodeIds) => {
        if (nodeIds.length === 0) return;
        const delSet = new Set(nodeIds);
        const state = get();
        const nextNodes = state.nodes.filter((n) => !delSet.has(n.id));
        const nextEdges = state.edges.filter(
          (e) => !delSet.has(e.sourceId) && !delSet.has(e.targetId)
        );
        const removedSegIds = new Set(
          state.segments.filter((s) => delSet.has(s.originNodeId)).map((s) => s.id)
        );
        const nextSegments = state.segments.filter((s) => !delSet.has(s.originNodeId));
        const cleanedEdges = nextEdges.map((e) => {
          const hasBlocked = Boolean(e.blockedSegmentIds?.length);
          const hasAllowed = Boolean(e.allowedSegmentIds?.length);
          if (!hasBlocked && !hasAllowed) return e;
          const nextBlocked = e.blockedSegmentIds?.filter((id) => !removedSegIds.has(id));
          const nextAllowed = e.allowedSegmentIds?.filter((id) => !removedSegIds.has(id));
          return {
            ...e,
            blockedSegmentIds: nextBlocked && nextBlocked.length > 0 ? nextBlocked : undefined,
            allowedSegmentIds: nextAllowed && nextAllowed.length > 0 ? nextAllowed : undefined,
          };
        });
        const nextGroups = state.groups.map((g) => ({
          ...g,
          nodeIds: g.nodeIds.filter((id) => !delSet.has(id)),
        }));
        const nextSelIds = state.selectedNodeIds.filter((id) => !delSet.has(id));

        set({
          activePresetId: 'custom',
          isDirty: true,
          nodes: nextNodes,
          edges: cleanedEdges,
          segments: nextSegments,
          groups: nextGroups,
          selectedNodeIds: nextSelIds,
          selectedNodeId:
            state.selectedNodeId && delSet.has(state.selectedNodeId) ? null : state.selectedNodeId,
          selectedEdgeId:
            state.selectedEdgeId && !cleanedEdges.some((e) => e.id === state.selectedEdgeId)
              ? null
              : state.selectedEdgeId,
          selectedSegmentId:
            state.selectedSegmentId && removedSegIds.has(state.selectedSegmentId)
              ? null
              : state.selectedSegmentId,
          selectedCompositeTarget: null,
          pendingSinkConvertNodeId: null,
        });
        persistGraph({
          activePresetId: 'custom',
          projectName: state.projectName,
          nodes: nextNodes,
          edges: cleanedEdges,
          segments: nextSegments,
          groups: nextGroups,
        });
      },

      setNodePosition: (nodeId, x, y) => {
        get().moveNodes({[nodeId]: {x, y}});
      },

      moveNodes: (updates) => {
        const state = get();
        const deltaById = new Map<string, {dx: number; dy: number}>();
        const nextNodes = state.nodes.map((n) => {
          const p = updates[n.id];
          if (!p) return n;
          const nx = Math.round(p.x);
          const ny = Math.round(p.y);
          const dx = nx - n.x;
          const dy = ny - n.y;
          if (dx !== 0 || dy !== 0) {
            deltaById.set(n.id, {dx, dy});
          }
          return {...n, x: nx, y: ny};
        });
        const nextEdges = translateEdgeControlPoints(state.edges, deltaById);
        set({isDirty: true, nodes: nextNodes, edges: nextEdges});
        persistGraph({
          activePresetId: state.activePresetId,
          projectName: state.projectName,
          nodes: nextNodes,
          edges: nextEdges,
          segments: state.segments,
          groups: state.groups,
        });
      },

      alignSelectedNodes: (axis) => {
        const state = get();
        const ids =
          state.selectedNodeIds.length >= 2
            ? state.selectedNodeIds
            : state.selectedNodeId
              ? [state.selectedNodeId]
              : [];
        if (ids.length < 2) return;
        const targets = state.nodes.filter((n) => ids.includes(n.id));
        if (targets.length < 2) return;

        const updates: Record<string, {x: number; y: number}> = {};
        if (axis === 'x') {
          // Horizontal alignment: snap all to mean Y
          const avgY = Math.round(targets.reduce((acc, n) => acc + n.y, 0) / targets.length);
          for (const n of targets) updates[n.id] = {x: n.x, y: avgY};
        } else {
          // Vertical alignment: snap all to mean X
          const avgX = Math.round(targets.reduce((acc, n) => acc + n.x, 0) / targets.length);
          for (const n of targets) updates[n.id] = {x: avgX, y: n.y};
        }
        get().moveNodes(updates);
      },

      distributeSelectedNodes: (axis) => {
        const state = get();
        if (state.selectedNodeIds.length < 3) return;
        const targets = state.nodes
          .filter((n) => state.selectedNodeIds.includes(n.id))
          .sort((a, b) => (axis === 'x' ? a.x - b.x : a.y - b.y));
        if (targets.length < 3) return;
        const first = axis === 'x' ? targets[0].x : targets[0].y;
        const last = axis === 'x' ? targets[targets.length - 1].x : targets[targets.length - 1].y;
        const step = (last - first) / (targets.length - 1);
        const updates: Record<string, {x: number; y: number}> = {};
        targets.forEach((n, idx) => {
          const val = Math.round(first + idx * step);
          updates[n.id] = axis === 'x' ? {x: val, y: n.y} : {x: n.x, y: val};
        });
        get().moveNodes(updates);
      },

      applyLayoutPositions: (positions) => {
        const state = get();
        const nextNodes = state.nodes.map((n) => {
          const p = positions[n.id];
          return p
            ? {
                ...n,
                x: p.x,
                y: p.y,
                ...(p.barSide ? {barSide: p.barSide} : null),
                ...(p.labelSide ? {labelSide: p.labelSide} : null),
              }
            : n;
        });
        // Clear persistent collapsed group centers so they recompute cleanly around newly laid-out nodes
        const nextGroups = state.groups.map((g) => ({
          ...g,
          x: undefined,
          y: undefined,
        }));
        const hasManualEdgeRouting = state.edges.some(
          (e) =>
            (e.controlPoints && e.controlPoints.length > 0) ||
            e.sourceAnchorAngle !== undefined ||
            e.targetAnchorAngle !== undefined
        );
        const nextEdges = hasManualEdgeRouting
          ? state.edges.map((e) => ({
              ...e,
              controlPoints: undefined,
              sourceAnchorAngle: undefined,
              targetAnchorAngle: undefined,
            }))
          : state.edges;
        set((s) => ({
          isDirty: true,
          nodes: nextNodes,
          edges: nextEdges,
          groups: nextGroups,
          fitViewCounter: s.fitViewCounter + 1,
        }));
        persistGraph({
          activePresetId: state.activePresetId,
          projectName: state.projectName,
          nodes: nextNodes,
          edges: nextEdges,
          segments: state.segments,
          groups: nextGroups,
        });
      },

      connectEdge: (rawSourceId, rawTargetId, sourceHandle, targetHandle) => {
        const state = get();
        const sourceId = rawSourceId.startsWith('group-proxy-')
          ? rawSourceId.slice('group-proxy-'.length)
          : rawSourceId;
        const targetId = rawTargetId.startsWith('group-proxy-')
          ? rawTargetId.slice('group-proxy-'.length)
          : rawTargetId;

        const duplicate = state.edges.some(
          (e) => e.sourceId === sourceId && e.targetId === targetId
        );
        if (duplicate) return;

        const srcIsGroup = state.groups.some((g) => g.id === sourceId);
        const dstIsGroup = state.groups.some((g) => g.id === targetId);
        const isAbstractDomainFlow = srcIsGroup || dstIsGroup;

        const isCycle = wouldCreateForwardCycle(
          state.nodes,
          state.edges,
          sourceId,
          targetId,
          state.groups
        );

        const srcNode = state.nodes.find((n) => n.id === sourceId);
        const isFeedback = isCycle || srcNode?.role === 'sink';

        const newEdge: CanvasEdge = {
          id: `edge-${sourceId}-${targetId}-${Date.now()}`,
          sourceId,
          targetId,
          sourceHandle,
          targetHandle,
          isFeedback,
          isAbstractDomainFlow: isAbstractDomainFlow || undefined,
          label: isFeedback
            ? sourceId === targetId
              ? isAbstractDomainFlow
                ? '域自环反馈'
                : '节点自环'
              : isAbstractDomainFlow
                ? '域间反馈流'
                : '状态反馈'
            : isAbstractDomainFlow
              ? '抽象域流'
              : undefined,
        };

        const nextEdges = [...state.edges, newEdge];
        set({
          activePresetId: 'custom',
          isDirty: true,
          edges: nextEdges,
          connectingFromNodeId: null,
          selectedEdgeId: newEdge.id,
          selectedNodeId: null,
          selectedNodeIds: [],
          selectedGroupId: null,
          selectedSegmentId: null,
          selectedCompositeTarget: null,
        });
        persistGraph({
          activePresetId: 'custom',
          projectName: state.projectName,
          nodes: state.nodes,
          edges: nextEdges,
          segments: state.segments,
          groups: state.groups,
        });
      },

      reconnectEdge: (edgeId, endpoint, nextRawNodeId, anchorAngle) => {
        const state = get();
        const existing = state.edges.find((e) => e.id === edgeId);
        if (!existing) return 'noop';

        const nextId = nextRawNodeId.startsWith('group-proxy-')
          ? nextRawNodeId.slice('group-proxy-'.length)
          : nextRawNodeId;

        const nextSourceId = endpoint === 'source' ? nextId : existing.sourceId;
        const nextTargetId = endpoint === 'target' ? nextId : existing.targetId;
        const isSameEndpoints =
          nextSourceId === existing.sourceId && nextTargetId === existing.targetId;

        if (isSameEndpoints) {
          if (anchorAngle === undefined || !Number.isFinite(anchorAngle)) {
            return 'noop';
          }
          const nextEdges = state.edges.map((e) =>
            e.id === edgeId
              ? {
                  ...e,
                  ...(endpoint === 'source'
                    ? {sourceAnchorAngle: anchorAngle}
                    : {targetAnchorAngle: anchorAngle}),
                }
              : e
          );
          set({
            activePresetId: 'custom',
            isDirty: true,
            edges: nextEdges,
            selectedEdgeId: edgeId,
          });
          persistGraph({
            activePresetId: 'custom',
            projectName: state.projectName,
            nodes: state.nodes,
            edges: nextEdges,
            segments: state.segments,
            groups: state.groups,
          });
          return 'ok';
        }

        const duplicate = state.edges.some(
          (e) => e.id !== edgeId && e.sourceId === nextSourceId && e.targetId === nextTargetId
        );
        if (duplicate) return 'duplicate';

        const otherEdges = state.edges.filter((e) => e.id !== edgeId);
        const srcIsGroup = state.groups.some((g) => g.id === nextSourceId);
        const dstIsGroup = state.groups.some((g) => g.id === nextTargetId);
        const isAbstractDomainFlow = srcIsGroup || dstIsGroup;

        const isCycle = wouldCreateForwardCycle(
          state.nodes,
          otherEdges,
          nextSourceId,
          nextTargetId,
          state.groups
        );
        const srcNode = state.nodes.find((n) => n.id === nextSourceId);
        const isFeedback = isCycle || srcNode?.role === 'sink' || nextSourceId === nextTargetId;

        const validAngle =
          anchorAngle !== undefined && Number.isFinite(anchorAngle) ? anchorAngle : undefined;

        const nextEdges = state.edges.map((e) =>
          e.id === edgeId
            ? {
                ...e,
                sourceId: nextSourceId,
                targetId: nextTargetId,
                isFeedback,
                isAbstractDomainFlow: isAbstractDomainFlow || undefined,
                controlPoints: undefined,
                ...(endpoint === 'source'
                  ? {sourceAnchorAngle: validAngle}
                  : {targetAnchorAngle: validAngle}),
              }
            : e
        );

        set({
          activePresetId: 'custom',
          isDirty: true,
          edges: nextEdges,
          selectedEdgeId: edgeId,
          selectedNodeId: null,
          selectedNodeIds: [],
          selectedGroupId: null,
          selectedSegmentId: null,
          selectedCompositeTarget: null,
        });
        persistGraph({
          activePresetId: 'custom',
          projectName: state.projectName,
          nodes: state.nodes,
          edges: nextEdges,
          segments: state.segments,
          groups: state.groups,
        });
        return 'ok';
      },

      updateEdge: (edgeId, patch) => {
        const state = get();
        const nextEdges = state.edges.map((e) => (e.id === edgeId ? {...e, ...patch} : e));
        set({activePresetId: 'custom', isDirty: true, edges: nextEdges});
        persistGraph({
          activePresetId: 'custom',
          projectName: state.projectName,
          nodes: state.nodes,
          edges: nextEdges,
          segments: state.segments,
          groups: state.groups,
        });
      },

      deleteEdge: (edgeId) => {
        const state = get();
        const nextEdges = state.edges.filter((e) => e.id !== edgeId);
        set({
          activePresetId: 'custom',
          isDirty: true,
          edges: nextEdges,
          selectedEdgeId: state.selectedEdgeId === edgeId ? null : state.selectedEdgeId,
        });
        persistGraph({
          activePresetId: 'custom',
          projectName: state.projectName,
          nodes: state.nodes,
          edges: nextEdges,
          segments: state.segments,
          groups: state.groups,
        });
      },

      toggleFeedbackLoop: (sourceId, targetId, label) => {
        const state = get();
        const exists = state.edges.some(
          (e) => e.sourceId === sourceId && e.targetId === targetId
        );
        const nextEdges = exists
          ? state.edges.filter((e) => !(e.sourceId === sourceId && e.targetId === targetId))
          : [
              ...state.edges,
              {
                id: `edge-loop-${sourceId}-${targetId}`,
                sourceId,
                targetId,
                isFeedback: true,
                label,
              },
            ];
        set({activePresetId: 'custom', isDirty: true, edges: nextEdges});
        persistGraph({
          activePresetId: 'custom',
          projectName: state.projectName,
          nodes: state.nodes,
          edges: nextEdges,
          segments: state.segments,
          groups: state.groups,
        });
      },

      addSegment: (nodeId, name, shortLabel, length, colorIdx = 0, fieldKey, fieldType) => {
        const state = get();
        const palette = allocateUniqueColor(state.segments, colorIdx);
        const fieldIndex = state.segments.length + 1;
        const newSeg: InfoSegment = {
          id: `seg-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          originNodeId: nodeId,
          name,
          shortLabel,
          fieldKey: fieldKey?.trim() || `field_${fieldIndex}`,
          fieldType: fieldType?.trim() || 'Field',
          length,
          fillColor: palette.fill,
          borderColor: palette.border,
        };
        const nextSegments = [...state.segments, newSeg];
        set({activePresetId: 'custom', isDirty: true, segments: nextSegments});
        persistGraph({
          activePresetId: 'custom',
          projectName: state.projectName,
          nodes: state.nodes,
          edges: state.edges,
          segments: nextSegments,
          groups: state.groups,
        });
      },

      updateSegment: (segmentId, patch) => {
        const state = get();
        const nextSegments = state.segments.map((s) =>
          s.id === segmentId ? {...s, ...patch} : s
        );
        set({activePresetId: 'custom', isDirty: true, segments: nextSegments});
        persistGraph({
          activePresetId: 'custom',
          projectName: state.projectName,
          nodes: state.nodes,
          edges: state.edges,
          segments: nextSegments,
          groups: state.groups,
        });
      },

      deleteSegment: (segmentId) => {
        const state = get();
        const nextSegments = state.segments.filter((s) => s.id !== segmentId);
        const nextEdges = state.edges.map((e) => {
          const hasBlocked = Boolean(e.blockedSegmentIds?.length);
          const hasAllowed = Boolean(e.allowedSegmentIds?.length);
          if (!hasBlocked && !hasAllowed) return e;
          const nextBlocked = e.blockedSegmentIds?.filter((id) => id !== segmentId);
          const nextAllowed = e.allowedSegmentIds?.filter((id) => id !== segmentId);
          return {
            ...e,
            blockedSegmentIds: nextBlocked && nextBlocked.length > 0 ? nextBlocked : undefined,
            allowedSegmentIds: nextAllowed && nextAllowed.length > 0 ? nextAllowed : undefined,
          };
        });
        set({
          activePresetId: 'custom',
          isDirty: true,
          segments: nextSegments,
          edges: nextEdges,
          selectedSegmentId: state.selectedSegmentId === segmentId ? null : state.selectedSegmentId,
        });
        persistGraph({
          activePresetId: 'custom',
          projectName: state.projectName,
          nodes: state.nodes,
          edges: nextEdges,
          segments: nextSegments,
          groups: state.groups,
        });
      },

      addGroup: (title, nodeIds, parentGroupId = null, anchor) => {
        const state = get();
        const gid = `grp-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
        const uniqueNodes = [...new Set(nodeIds)];
        let fallbackAnchor = anchor;
        if (!fallbackAnchor && uniqueNodes.length === 0) {
          const parentGrp = parentGroupId
            ? state.groups.find((g) => g.id === parentGroupId)
            : undefined;
          if (parentGrp && parentGrp.x !== undefined && parentGrp.y !== undefined) {
            fallbackAnchor = {x: parentGrp.x, y: parentGrp.y};
          } else if (parentGrp && parentGrp.nodeIds.length > 0) {
            const members = state.nodes.filter((n) => parentGrp.nodeIds.includes(n.id));
            if (members.length > 0) {
              const avgX = members.reduce((a, n) => a + n.x, 0) / members.length;
              const avgY = members.reduce((a, n) => a + n.y, 0) / members.length;
              fallbackAnchor = {x: Math.round(avgX), y: Math.round(avgY)};
            }
          }
          if (!fallbackAnchor) {
            fallbackAnchor = {x: 0, y: 0};
          }
        }
        const newGroup: CanvasGroup = {
          id: gid,
          title: title.trim() || `子系统域 ${state.groups.length + 1}`,
          nodeIds: uniqueNodes,
          parentGroupId: parentGroupId ?? null,
          x: fallbackAnchor ? Math.round(fallbackAnchor.x) : undefined,
          y: fallbackAnchor ? Math.round(fallbackAnchor.y) : undefined,
          width: fallbackAnchor ? 300 : undefined,
          height: fallbackAnchor ? 190 : undefined,
          padding: 28,
          collapsed: false,
        };
        const nextGroups = [...state.groups, newGroup];
        set({
          activePresetId: 'custom',
          isDirty: true,
          groups: nextGroups,
          showGroups: true,
          selectedGroupId: gid,
          selectedNodeId: null,
          selectedNodeIds: [],
          selectedEdgeId: null,
          selectedSegmentId: null,
          selectedCompositeTarget: null,
        });
        persistGraph({
          activePresetId: 'custom',
          projectName: state.projectName,
          nodes: state.nodes,
          edges: state.edges,
          segments: state.segments,
          groups: nextGroups,
        });
        return gid;
      },

      updateGroup: (groupId, patch) => {
        const state = get();
        const nextGroups = state.groups.map((g) => (g.id === groupId ? {...g, ...patch} : g));
        set({activePresetId: 'custom', isDirty: true, groups: nextGroups});
        persistGraph({
          activePresetId: 'custom',
          projectName: state.projectName,
          nodes: state.nodes,
          edges: state.edges,
          segments: state.segments,
          groups: nextGroups,
        });
      },

      moveGroupSubtree: (groupId, dx, dy) => {
        const rx = Math.round(dx);
        const ry = Math.round(dy);
        if (rx === 0 && ry === 0) return;
        const state = get();
        const sub = collectGroupSubtreeIds(groupId, state.groups);
        const nextNodes = state.nodes.map((n) =>
          sub.nodeIds.has(n.id) ? {...n, x: Math.round(n.x + rx), y: Math.round(n.y + ry)} : n
        );
        const nextGroups = state.groups.map((g) => {
          if (!sub.groupIds.has(g.id)) return g;
          if (g.x !== undefined && g.y !== undefined) {
            return {...g, x: Math.round(g.x + rx), y: Math.round(g.y + ry)};
          }
          if (g.nodeIds.length === 0) {
            return {...g, x: rx, y: ry};
          }
          return g;
        });
        const deltaById = new Map<string, {dx: number; dy: number}>();
        for (const nid of sub.nodeIds) deltaById.set(nid, {dx: rx, dy: ry});
        for (const gid of sub.groupIds) {
          deltaById.set(gid, {dx: rx, dy: ry});
          deltaById.set(`group-proxy-${gid}`, {dx: rx, dy: ry});
        }
        const nextEdges = translateEdgeControlPoints(state.edges, deltaById);
        set({isDirty: true, nodes: nextNodes, groups: nextGroups, edges: nextEdges});
        persistGraph({
          activePresetId: state.activePresetId,
          projectName: state.projectName,
          nodes: nextNodes,
          edges: nextEdges,
          segments: state.segments,
          groups: nextGroups,
        });
      },

      toggleGroupCollapsed: (groupId) => {
        const state = get();
        const nextGroups = state.groups.map((g) =>
          g.id === groupId ? {...g, collapsed: !g.collapsed} : g
        );
        set({activePresetId: 'custom', isDirty: true, groups: nextGroups});
        persistGraph({
          activePresetId: 'custom',
          projectName: state.projectName,
          nodes: state.nodes,
          edges: state.edges,
          segments: state.segments,
          groups: nextGroups,
        });
      },

      collapseAllGroups: (collapsed) => {
        const state = get();
        const nextGroups = state.groups.map((g) => ({...g, collapsed}));
        set({activePresetId: 'custom', isDirty: true, groups: nextGroups});
        persistGraph({
          activePresetId: 'custom',
          projectName: state.projectName,
          nodes: state.nodes,
          edges: state.edges,
          segments: state.segments,
          groups: nextGroups,
        });
      },

      deleteGroup: (groupId) => {
        const state = get();
        const nextGroups = state.groups
          .filter((g) => g.id !== groupId)
          .map((g) => (g.parentGroupId === groupId ? {...g, parentGroupId: null} : g));
        const nextEdges = state.edges.filter(
          (e) => e.sourceId !== groupId && e.targetId !== groupId
        );
        set({
          activePresetId: 'custom',
          isDirty: true,
          groups: nextGroups,
          edges: nextEdges,
          selectedGroupId: state.selectedGroupId === groupId ? null : state.selectedGroupId,
        });
        persistGraph({
          activePresetId: 'custom',
          projectName: state.projectName,
          nodes: state.nodes,
          edges: nextEdges,
          segments: state.segments,
          groups: nextGroups,
        });
      },

      exportJson: () => {
        const {projectName, nodes, edges, segments, groups, stories} = get();
        return JSON.stringify(
          {
            schema: 'archboard/v2',
            projectName,
            exportedAt: new Date().toISOString(),
            nodes,
            edges,
            segments,
            groups,
            ...(stories.length > 0 ? {stories} : {}),
          },
          null,
          2
        );
      },

      importJson: (raw, fileName) => {
        const validated = parseProjectJson(raw);
        if (!validated.ok) {
          return {ok: false, error: validated.error};
        }
        const parsed = validated.data;
        const resolvedName =
          fileName?.trim() ||
          (typeof parsed.projectName === 'string' && parsed.projectName.trim()
            ? parsed.projectName.trim()
            : 'imported-project.arch.json');
        const next: PersistedGraph = {
          activePresetId: 'custom',
          projectName: resolvedName,
          nodes: parsed.nodes,
          edges: parsed.edges,
          segments: parsed.segments,
          groups: parsed.groups,
          stories: parsed.stories,
        };
        set((s) => ({
          ...next,
          stories: next.stories ?? [],
          storyActive: false,
          storyStepIndex: 0,
          storyPlaying: false,
          isDirty: false,
          selectedNodeId: null,
          selectedNodeIds: [],
          selectedGroupId: null,
          selectedEdgeId: null,
          selectedSegmentId: null,
          selectedCompositeTarget: null,
          connectingFromNodeId: null,
          isInspectorCollapsed: false,
          pendingSinkConvertNodeId: null,
          traceIsolation: false,
          fitViewCounter: s.fitViewCounter + 1,
        }));
        persistGraph(next);
        useArchStore.temporal.getState().clear();
        return {ok: true};
      },
    }),
    {
      limit: 50,
      partialize: (state) => ({
        nodes: state.nodes,
        edges: state.edges,
        segments: state.segments,
        groups: state.groups,
      }),
      equality: (past, curr) =>
        past.nodes === curr.nodes &&
        past.edges === curr.edges &&
        past.segments === curr.segments &&
        past.groups === curr.groups,
    }
  )
);

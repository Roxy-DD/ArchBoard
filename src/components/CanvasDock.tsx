import {useState} from 'react';
import {
  Box,
  BoxSelect,
  Circle,
  Diamond,
  MousePointer2,
  Redo2,
  Square,
  Undo2,
  Workflow,
} from 'lucide-react';
import {toast} from 'sonner';
import {useStore} from 'zustand';
import {computeLayoutAsync} from '../engine/workerClient';
import {useArchStore} from '../store/useArchStore';
import type {CanvasTool} from '../types/canvas';
import {Tooltip, TooltipContent, TooltipTrigger} from './ui/Tooltip';

export function CanvasDock() {
  const activeTool = useArchStore((s) => s.activeTool);
  const setActiveTool = useArchStore((s) => s.setActiveTool);
  const nodes = useArchStore((s) => s.nodes);
  const edges = useArchStore((s) => s.edges);
  const segments = useArchStore((s) => s.segments);
  const groups = useArchStore((s) => s.groups);
  const displayMode = useArchStore((s) => s.displayMode);
  const selectedNodeId = useArchStore((s) => s.selectedNodeId);
  const selectedNodeIds = useArchStore((s) => s.selectedNodeIds);
  const addGroup = useArchStore((s) => s.addGroup);
  const applyLayoutPositions = useArchStore((s) => s.applyLayoutPositions);

  const pastCount = useStore(useArchStore.temporal, (s) => s.pastStates.length);
  const futureCount = useStore(useArchStore.temporal, (s) => s.futureStates.length);

  const [isLayouting, setIsLayouting] = useState(false);

  const handleAutoLayout = async () => {
    if (isLayouting || nodes.length === 0) return;
    setIsLayouting(true);
    try {
      const t0 = performance.now();
      const positions = await computeLayoutAsync(nodes, edges, groups, segments, displayMode);
      applyLayoutPositions(positions);
      const ms = Math.round(performance.now() - t0);
      toast.success(`已完成 ${nodes.length} 节点层级域自动排布 (${ms}ms)`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '自动排布失败');
    } finally {
      setIsLayouting(false);
    }
  };

  const handleQuickGroup = () => {
    const targetIds =
      selectedNodeIds.length > 0
        ? selectedNodeIds
        : selectedNodeId
          ? [selectedNodeId]
          : nodes.slice(0, Math.min(2, nodes.length)).map((n) => n.id);
    addGroup('新子系统域', targetIds);
    toast.success(`已创建子系统域（包含 ${targetIds.length} 个节点）`);
  };

  const tools: Array<{id: CanvasTool; label: string; icon: typeof MousePointer2}> = [
    {
      id: 'select',
      label: '选择与拖拽图元（Shift 框选 · 左右键同按纯拖动画布）',
      icon: MousePointer2,
    },
    {id: 'box_select', label: '框选多节点', icon: BoxSelect},
    {id: 'add_source', label: '放置产生节点 ○', icon: Circle},
    {id: 'add_compute', label: '放置计算节点 ◇', icon: Diamond},
    {id: 'add_sink', label: '放置结束节点 □', icon: Square},
  ];

  return (
    <nav
      aria-label="工程图纸工具栏"
      className="bp-scroll pointer-events-auto absolute left-3 top-1/2 z-20 flex max-h-[calc(100%-8.5rem)] -translate-y-1/2 flex-col gap-1 overflow-y-auto rounded-xl border border-slate-300 bg-white/95 p-1.5 shadow-xs backdrop-blur-sm sm:left-4 dark:border-slate-700 dark:bg-[#111a27]/95"
    >
      {tools.map((t) => {
        const Icon = t.icon;
        const active = activeTool === t.id;
        return (
          <Tooltip key={t.id}>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={() => setActiveTool(t.id)}
                aria-label={t.label}
                aria-pressed={active}
                className={`flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-lg transition-colors ${
                  active
                    ? 'bg-slate-900 text-white dark:bg-sky-500 dark:text-slate-950'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-950 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white'
                }`}
              >
                <Icon className="h-4 w-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">{t.label}</TooltipContent>
          </Tooltip>
        );
      })}

      <div className="my-1 h-px shrink-0 bg-slate-200 dark:bg-slate-700/80" aria-hidden="true" />

      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={handleQuickGroup}
            aria-label="新建分组边界框"
            className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-950 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
          >
            <Box className="h-4 w-4" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="right">新建子系统分组边界</TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={handleAutoLayout}
            disabled={isLayouting}
            aria-label="后台拓扑自动排布"
            className={`flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-lg transition-colors ${
              isLayouting
                ? 'cursor-wait text-slate-400'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-950 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white'
            }`}
          >
            <Workflow className="h-4 w-4" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="right">ELK / 拓扑自动分层排布 (Worker)</TooltipContent>
      </Tooltip>

      <div className="my-1 h-px shrink-0 bg-slate-200 dark:bg-slate-700/80" aria-hidden="true" />

      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            disabled={pastCount === 0}
            onClick={() => useArchStore.temporal.getState().undo()}
            aria-label="撤销"
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg transition-colors ${
              pastCount === 0
                ? 'cursor-not-allowed text-slate-300 dark:text-slate-700'
                : 'cursor-pointer text-slate-600 hover:bg-slate-100 hover:text-slate-950 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white'
            }`}
          >
            <Undo2 className="h-4 w-4" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="right">撤销 (⌘Z)</TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            disabled={futureCount === 0}
            onClick={() => useArchStore.temporal.getState().redo()}
            aria-label="重做"
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg transition-colors ${
              futureCount === 0
                ? 'cursor-not-allowed text-slate-300 dark:text-slate-700'
                : 'cursor-pointer text-slate-600 hover:bg-slate-100 hover:text-slate-950 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white'
            }`}
          >
            <Redo2 className="h-4 w-4" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="right">重做 (⌘⇧Z)</TooltipContent>
      </Tooltip>
    </nav>
  );
}

import {useEffect, useMemo, useRef, useState} from 'react';
import {useVirtualizer} from '@tanstack/react-virtual';
import {
  BookOpen,
  Circle,
  Diamond,
  LayoutGrid,
  Moon,
  Search,
  ShieldCheck,
  Square,
  Sun,
  Table2,
  Workflow,
} from 'lucide-react';
import {toast} from 'sonner';
import {GRAPH_PRESETS} from '../data/presets';
import {computeLayoutAsync} from '../engine/workerClient';
import {useDialogA11y} from '../hooks/useDialogA11y';
import {useArchStore} from '../store/useArchStore';
import type {CanvasNode, InfoSegment} from '../types/canvas';

type PaletteRow =
  | {
      kind: 'action';
      id: string;
      label: string;
      hint: string;
      icon: 'layout' | 'bars' | 'table' | 'verify' | 'theme' | 'preset' | 'help';
      presetId?:
        | 'c4-enterprise-clean'
        | 'c4-ecommerce-faulty'
        | 'rust-ownership-memory'
        | 'base'
        | 'multi-cycle'
        | 'industrial-10k';
    }
  | {kind: 'segment'; id: string; seg: InfoSegment}
  | {kind: 'node'; id: string; node: CanvasNode};

export function CommandPalette() {
  const isOpen = useArchStore((s) => s.isCommandOpen);
  const setOpen = useArchStore((s) => s.setCommandOpen);
  const nodes = useArchStore((s) => s.nodes);
  const edges = useArchStore((s) => s.edges);
  const segments = useArchStore((s) => s.segments);
  const groups = useArchStore((s) => s.groups);
  const displayMode = useArchStore((s) => s.displayMode);
  const themeMode = useArchStore((s) => s.themeMode);

  const selectNode = useArchStore((s) => s.selectNode);
  const selectSegment = useArchStore((s) => s.selectSegment);
  const openBuiltInTemplate = useArchStore((s) => s.openBuiltInTemplate);
  const requestReplaceProject = useArchStore((s) => s.requestReplaceProject);
  const setDisplayMode = useArchStore((s) => s.setDisplayMode);
  const setExportOpen = useArchStore((s) => s.setExportOpen);
  const setHelpOpen = useArchStore((s) => s.setHelpOpen);
  const toggleThemeMode = useArchStore((s) => s.toggleThemeMode);
  const applyLayoutPositions = useArchStore((s) => s.applyLayoutPositions);
  const requestFocusNodes = useArchStore((s) => s.requestFocusNodes);

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const scrollParentRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const isLayoutBusyRef = useRef(false);

  useDialogA11y(isOpen, dialogRef, () => setOpen(false));

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setActiveIndex(0);
    }
  }, [isOpen]);

  const rows = useMemo<PaletteRow[]>(() => {
    const q = query.trim().toLowerCase();
    const out: PaletteRow[] = [];

    const actions: PaletteRow[] = [
      {
        kind: 'action',
        id: 'act-layout',
        label: '运行后台自动分层排布 (Worker)',
        hint: 'ELK / 拓扑布局',
        icon: 'layout',
      },
      {
        kind: 'action',
        id: 'act-theme',
        label: themeMode === 'dark' ? '切换至浅色工程图纸' : '切换至深色蓝图工作台',
        hint: '外观主题',
        icon: 'theme',
      },
      {
        kind: 'action',
        id: 'act-bars',
        label: '切换为「比例色块」视图',
        hint: '视图模式',
        icon: 'bars',
      },
      {
        kind: 'action',
        id: 'act-table',
        label: '切换为「字段数据表」视图',
        hint: '视图模式',
        icon: 'table',
      },
      {
        kind: 'action',
        id: 'act-help',
        label: '打开使用指南 · 设计原理与实战手册 (?)',
        hint: '帮助文档',
        icon: 'help',
      },
      {
        kind: 'action',
        id: 'act-verify',
        label: '打开导出代码与形式化验证报告',
        hint: '导出 / 审计',
        icon: 'verify',
      },
      {
        kind: 'action',
        id: 'act-preset-c4-clean',
        label: '打开示例：企业级全链路 C4 架构（嵌套子域旗舰版）',
        hint: '默认标准案例',
        icon: 'preset',
        presetId: 'c4-enterprise-clean',
      },
      {
        kind: 'action',
        id: 'act-preset-rust',
        label: '打开示例：Rust 所有权与栈/堆存取机制（教学案例）',
        hint: '内存原理案例',
        icon: 'preset',
        presetId: 'rust-ownership-memory',
      },
      {
        kind: 'action',
        id: 'act-preset-c4',
        label: '打开示例：电商订单与支付 C4 架构（含故障注入）',
        hint: 'C4 故障案例',
        icon: 'preset',
        presetId: 'c4-ecommerce-faulty',
      },
      ...GRAPH_PRESETS.map(
        (p): PaletteRow => ({
          kind: 'action',
          id: `act-preset-${p.id}`,
          label: `打开示例：${p.name}`,
          hint: '示例工程',
          icon: 'preset',
          presetId: p.id,
        })
      ),
    ];

    for (const act of actions) {
      if (!q || act.kind !== 'action' || act.label.toLowerCase().includes(q) || act.hint.toLowerCase().includes(q)) {
        out.push(act);
      }
    }

    let segAdded = 0;
    for (const seg of segments) {
      if (
        !q ||
        seg.name.toLowerCase().includes(q) ||
        seg.fieldKey.toLowerCase().includes(q) ||
        seg.shortLabel.toLowerCase().includes(q)
      ) {
        out.push({kind: 'segment', id: `seg-${seg.id}`, seg});
        segAdded++;
        if (segAdded >= 500) break;
      }
    }

    let nodeAdded = 0;
    for (const node of nodes) {
      if (
        !q ||
        node.name.toLowerCase().includes(q) ||
        (node.subtitle && node.subtitle.toLowerCase().includes(q)) ||
        node.role.toLowerCase().includes(q)
      ) {
        out.push({kind: 'node', id: `node-${node.id}`, node});
        nodeAdded++;
        if (nodeAdded >= 500) break;
      }
    }

    return out;
  }, [query, nodes, segments, themeMode]);

  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => 40,
    overscan: 8,
  });

  const executeRow = async (row: PaletteRow) => {
    setOpen(false);
    if (row.kind === 'segment') {
      selectSegment(row.seg.id);
      requestFocusNodes([row.seg.originNodeId], 1.15);
      return;
    }
    if (row.kind === 'node') {
      selectNode(row.node.id);
      requestFocusNodes([row.node.id], 1.25);
      return;
    }
    if (row.icon === 'layout') {
      if (isLayoutBusyRef.current) return;
      isLayoutBusyRef.current = true;
      try {
        const pos = await computeLayoutAsync(nodes, edges, groups, segments, displayMode);
        applyLayoutPositions(pos);
        toast.success('已完成图纸层级域自动排布');
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '自动排布失败');
      } finally {
        isLayoutBusyRef.current = false;
      }
    } else if (row.icon === 'theme') {
      toggleThemeMode();
    } else if (row.icon === 'bars') {
      setDisplayMode('bars');
    } else if (row.icon === 'table') {
      setDisplayMode('table');
    } else if (row.icon === 'help') {
      setHelpOpen(true);
    } else if (row.icon === 'verify') {
      setExportOpen(true);
    } else if (row.icon === 'preset' && row.presetId) {
      const presetId = row.presetId;
      requestReplaceProject(`切换至「${row.label}」`, () => openBuiltInTemplate(presetId));
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/40 px-4 pt-[13vh] backdrop-blur-[1.5px]"
      onClick={() => setOpen(false)}
      role="dialog"
      aria-modal="true"
      aria-label="全局命令与图元检索"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="w-full max-w-xl overflow-hidden rounded-xl border border-slate-300 bg-white shadow-xl focus:outline-none dark:border-slate-700 dark:bg-[#111a27]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-slate-200 px-3.5 py-2.5 dark:border-slate-700/80">
          <Search className="h-4 w-4 shrink-0 text-slate-400" />
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                const next = Math.min(rows.length - 1, activeIndex + 1);
                setActiveIndex(next);
                rowVirtualizer.scrollToIndex(next);
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                const prev = Math.max(0, activeIndex - 1);
                setActiveIndex(prev);
                rowVirtualizer.scrollToIndex(prev);
              } else if (e.key === 'Enter' && rows[activeIndex]) {
                e.preventDefault();
                void executeRow(rows[activeIndex]);
              }
            }}
            placeholder={`全局检索 ${nodes.length} 节点 · ${segments.length} 字段或执行动作...`}
            className="w-full bg-transparent text-[13px] text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500"
          />
          <kbd className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400">
            ESC
          </kbd>
        </div>

        <div
          ref={scrollParentRef}
          className="bp-scroll max-h-80 overflow-y-auto p-1.5"
          role="listbox"
        >
          {rows.length === 0 ? (
            <div className="px-3 py-8 text-center text-[12px] text-slate-500 dark:text-slate-400">
              未找到匹配的节点、字段或架构操作。
            </div>
          ) : (
            <div
              style={{
                height: `${rowVirtualizer.getTotalSize()}px`,
                width: '100%',
                position: 'relative',
              }}
            >
              {rowVirtualizer.getVirtualItems().map((vRow) => {
                const row = rows[vRow.index];
                const isActive = vRow.index === activeIndex;
                return (
                  <button
                    key={row.id}
                    type="button"
                    onMouseEnter={() => setActiveIndex(vRow.index)}
                    onClick={() => void executeRow(row)}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      height: `${vRow.size}px`,
                      transform: `translateY(${vRow.start}px)`,
                    }}
                    className={`flex cursor-pointer items-center justify-between gap-3 rounded-md px-3 text-left text-[13px] transition-colors ${
                      isActive
                        ? 'bg-slate-100 text-slate-950 dark:bg-slate-800 dark:text-white'
                        : 'text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {row.kind === 'segment' && (
                      <>
                        <span className="flex min-w-0 items-center gap-2.5">
                          <span
                            className="h-3 w-3 shrink-0 rounded-[2px]"
                            style={{backgroundColor: row.seg.fillColor}}
                          />
                          <span className="truncate font-medium">{row.seg.name}</span>
                          <span className="truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">
                            {row.seg.fieldKey}
                          </span>
                        </span>
                        <span className="shrink-0 text-[11px] text-blue-600 dark:text-sky-400 whitespace-nowrap">
                          追踪生命周期 →
                        </span>
                      </>
                    )}

                    {row.kind === 'node' && (
                      <>
                        <span className="flex min-w-0 items-center gap-2.5">
                          {row.node.role === 'source' ? (
                            <Circle className="h-3.5 w-3.5 shrink-0 text-slate-500 dark:text-slate-400" />
                          ) : row.node.role === 'compute' ? (
                            <Diamond className="h-3.5 w-3.5 shrink-0 text-slate-500 dark:text-slate-400" />
                          ) : (
                            <Square className="h-3.5 w-3.5 shrink-0 text-slate-500 dark:text-slate-400" />
                          )}
                          <span className="truncate font-mono font-semibold">{row.node.name}</span>
                          {row.node.subtitle && (
                            <span className="truncate text-[12px] text-slate-500 dark:text-slate-400">
                              {row.node.subtitle}
                            </span>
                          )}
                        </span>
                        <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          定位并检查
                        </span>
                      </>
                    )}

                    {row.kind === 'action' && (
                      <>
                        <span className="flex min-w-0 items-center gap-2.5">
                          {row.icon === 'layout' && <Workflow className="h-3.5 w-3.5 shrink-0 text-slate-500 dark:text-slate-400" />}
                          {row.icon === 'bars' && <LayoutGrid className="h-3.5 w-3.5 shrink-0 text-slate-500 dark:text-slate-400" />}
                          {row.icon === 'table' && <Table2 className="h-3.5 w-3.5 shrink-0 text-slate-500 dark:text-slate-400" />}
                          {row.icon === 'help' && <BookOpen className="h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-sky-400" />}
                          {row.icon === 'verify' && <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />}
                          {row.icon === 'theme' &&
                            (themeMode === 'dark' ? (
                              <Sun className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                            ) : (
                              <Moon className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                            ))}
                          {row.icon === 'preset' && (
                            <span className="shrink-0 font-mono text-[11px] text-slate-400">MODEL</span>
                          )}
                          <span className="truncate font-medium">{row.label}</span>
                        </span>
                        <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {row.hint}
                        </span>
                      </>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default CommandPalette;


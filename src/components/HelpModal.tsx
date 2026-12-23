import {useEffect, useMemo, useRef, useState} from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Compass,
  Download,
  Keyboard,
  Layers,
  MousePointerClick,
  OctagonAlert,
  Play,
  Search,
  ShieldCheck,
  Sparkles,
  Workflow,
  X,
} from 'lucide-react';
import {toast} from 'sonner';
import {useDialogA11y} from '../hooks/useDialogA11y';
import {useArchStore} from '../store/useArchStore';
import type {DisplayMode, ThemeMode} from '../types/canvas';

type HelpChapterId = 'quickstart' | 'philosophy' | 'interactions' | 'workflows' | 'verification';

interface HelpChapterMeta {
  id: HelpChapterId;
  index: string;
  title: string;
  subtitle: string;
}

const HELP_CHAPTERS: HelpChapterMeta[] = [
  {
    id: 'quickstart',
    index: '01',
    title: '工具定位与落地方法论',
    subtitle: 'C4 自顶向下分域、三大工程追问与五步落地法',
  },
  {
    id: 'philosophy',
    index: '02',
    title: '设计原理与图代数',
    subtitle: '三态节点、比例色块与形式化信息守恒',
  },
  {
    id: 'interactions',
    index: '03',
    title: '画布交互与快捷键',
    subtitle: '双键平移、局部滚动、血缘追踪与键位',
  },
  {
    id: 'workflows',
    index: '04',
    title: '现实工作实战演练',
    subtitle: '日常研发场景与一键加载示例实操',
  },
  {
    id: 'verification',
    index: '05',
    title: '校验诊断与图纸导出',
    subtitle: '阻塞错误、黄色排版建议与双显导出',
  },
];

interface SearchableHelpEntry {
  id: string;
  chapterId: HelpChapterId;
  chapterTitle: string;
  title: string;
  summary: string;
  keywords: string;
}

const SEARCH_INDEX: SearchableHelpEntry[] = [
  {
    id: 'qs-what',
    chapterId: 'quickstart',
    chapterTitle: '01. 工具定位与落地方法论',
    title: '工具核心定位：把创意转化为严谨的工程结构',
    summary: '它不是帮助人产生创意的工具，而是当架构构想初步成形时，防止复杂度失控、理顺数据流与逻辑边界的工程落地工具。',
    keywords: '介绍 定位 为什么用 创意 落地 工程结构 严谨',
  },
  {
    id: 'qs-methodology',
    chapterId: 'quickstart',
    chapterTitle: '01. 工具定位与落地方法论',
    title: '五步工程落地法 & 三大核心追问（C4 域 → 生命周期 → 回环）',
    summary: '先用 C4 划域连出初始回环，再域内放端点与中间计算、按消息生命周期逐域串联；追问谁产生、谁处理、在哪结束，最后校验回传反馈。',
    keywords: '方法论 五步法 C4 域 生命周期 谁产生 谁处理 在哪里结束 回环 反馈 三个问题',
  },
  {
    id: 'ph-tristate',
    chapterId: 'philosophy',
    chapterTitle: '02. 设计原理与图代数',
    title: '三态几何语义：○ 产生 → ◇ 计算 → □ 结束',
    summary: '圆形产生原始字段，菱形汇聚并衍生新信息（红棕框），方形完成边界封装交付（翠绿双框）。',
    keywords: '圆形 菱形 方形 产生 计算 结束 原理 红棕 翠绿',
  },
  {
    id: 'ph-bars',
    chapterId: 'philosophy',
    chapterTitle: '02. 设计原理与图代数',
    title: '为什么采用「比例色块」与「字段数据表」双视图？',
    summary: '色块宽度直观映射字段长度权重以暴露载荷膨胀；数据表精确呈现键名、类型、字节数与血缘来源。',
    keywords: '比例色块 色条 数据表 宽度 权重 字节 长度',
  },
  {
    id: 'ph-edges',
    chapterId: 'philosophy',
    chapterTitle: '02. 设计原理与图代数',
    title: '前向实线流 vs 虚线反馈回环',
    summary: '禁止无约束前向成环以保持血缘可判定；状态回调与重试须显式标记为虚线空心环反馈边。',
    keywords: '实线 虚线 回环 循环依赖 反馈 DAG 珠子',
  },
  {
    id: 'ph-domains',
    chapterId: 'philosophy',
    chapterTitle: '02. 设计原理与图代数',
    title: 'C4 嵌套子系统域与黑盒折叠',
    summary: '多层父子域支持自由嵌套与折叠成独立胶囊节点，自动聚合跨边界流向与字段规模。',
    keywords: '子域 分组 C4 嵌套 折叠 黑盒 边界',
  },
  {
    id: 'in-mouse',
    chapterId: 'interactions',
    chapterTitle: '03. 画布交互与快捷键',
    title: '鼠标操作与「左右键同时按」防误触平移',
    summary: '左键选拖图元、右键上下文菜单、左右键同按随时切换纯画布平移，表内滚轮自动局部隔离。',
    keywords: '鼠标 左键 右键 同时按 拖动 平移 滚轮 局部滚动 菜单',
  },
  {
    id: 'in-keys',
    chapterId: 'interactions',
    chapterTitle: '03. 画布交互与快捷键',
    title: '全局快捷键速查（? / ⌘K / ⌘S / ⌘Z）',
    summary: '覆盖快速唤起帮助、命令面板检索定位、工程保存、撤销重做与连线/节点删除。',
    keywords: '快捷键 键盘 ⌘K ⌘S ⌘Z Delete Esc ?',
  },
  {
    id: 'in-trace',
    chapterId: 'interactions',
    chapterTitle: '03. 画布交互与快捷键',
    title: '字段血缘追踪（可收起悬浮标签）、三态节点转换与连线拦截过滤',
    summary: '追踪时可折叠右侧面板并保留画布高亮；支持在产生/计算/结束间自由切换；连线过滤采用全不选全放行、勾选即拦截逻辑。',
    keywords: '追踪 血缘 高亮 拉直 收起 折叠 悬浮 标签 节点转换 类型 拦截 过滤 全不选 全放行',
  },
  {
    id: 'wf-clean',
    chapterId: 'workflows',
    chapterTitle: '04. 现实工作实战演练',
    title: '实战场景：微服务评审与敏感字段合规追溯',
    summary: '一键加载企业级 C4 嵌套域工程，使用字段数据表审查 PII 与令牌跨服务流向。',
    keywords: '实战 微服务 接口评审 PII 合规 审计 血缘 企业',
  },
  {
    id: 'wf-faulty',
    chapterId: 'workflows',
    chapterTitle: '04. 现实工作实战演练',
    title: '实战场景：系统重构与循环依赖排雷',
    summary: '一键加载含故意故障的电商案例，体验诊断告警定位、转为反馈回环与域越界一键修复。',
    keywords: '重构 故障 排错 循环依赖 诊断 修复 电商',
  },
  {
    id: 'wf-scale',
    chapterId: 'workflows',
    chapterTitle: '04. 现实工作实战演练',
    title: '实战场景：异步反馈状态机与万级规模压测',
    summary: '演练多字段状态收敛回环，或体验万级节点与 6,000 字段的 WebGL2 混合渲染性能。',
    keywords: '状态机 回调 万级 压测 WebGL2 性能',
  },
  {
    id: 'vf-warn',
    chapterId: 'verification',
    chapterTitle: '05. 校验诊断与图纸导出',
    title: '阻塞错误（红色）vs 排版建议（黄色警告）',
    summary: '拓扑成环或数据丢失属阻塞性架构错误；域边框重叠属非阻塞黄色建议，可直接点弹窗内一键布局。',
    keywords: '警告 错误 黄色 红色 一键布局 校验 不变量',
  },
  {
    id: 'vf-export',
    chapterId: 'verification',
    chapterTitle: '05. 校验诊断与图纸导出',
    title: '无截断导出：色块 / 数据表 / 双显 SVG 与超清 PNG',
    summary: '导出时自动按完全展开尺寸重排无遮挡布局，支持双显模式、正交/曲线切换与 TypeScript/Mermaid/Lean 4。',
    keywords: '导出 SVG PNG 打印 双显 正交 曲线 TypeScript Mermaid Lean4',
  },
];

function TriStateAlgebraDiagram({themeMode}: {themeMode: ThemeMode}) {
  const isDark = themeMode === 'dark';
  const bg = isDark ? '#0b121c' : '#f8fafc';
  const border = isDark ? '#1e293b' : '#e2e8f0';
  const cardBg = isDark ? '#111a27' : '#ffffff';
  const nodeStroke = isDark ? '#e2e8f0' : '#0f172a';
  const textMain = isDark ? '#f1f5f9' : '#0f172a';
  const textMuted = isDark ? '#94a3b8' : '#64748b';
  const lineCol = isDark ? '#64748b' : '#475569';

  return (
    <div className="overflow-hidden rounded-lg border border-slate-200 bg-slate-50/70 dark:border-slate-800 dark:bg-[#0b121c]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-2.5 dark:border-slate-800">
        <span className="text-[12px] font-semibold text-slate-800 dark:text-slate-200">
          图解 01 · 三态节点封装与信息体量组合原理
        </span>
        <span className="font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
          Out(v) = Own(v) ∪ ⋃ Filter(In(u))
        </span>
      </div>
      <div className="p-3">
        <svg
          viewBox="0 0 760 220"
          className="h-auto w-full"
          role="img"
          aria-label="产生节点 A 与 B 流入计算节点 C 并最终封装交付至结束节点 D 的原理图"
        >
          <rect x="0" y="0" width="760" height="220" rx="6" fill={bg} stroke={border} strokeWidth="1" />

          {/* Source A */}
          <circle cx="70" cy="64" r="22" fill={cardBg} stroke={nodeStroke} strokeWidth="1.8" />
          <text x="70" y="69" textAnchor="middle" fontFamily="ui-monospace, monospace" fontSize="13" fontWeight="700" fill={textMain}>
            A
          </text>
          <text x="70" y="102" textAnchor="middle" fontFamily="ui-sans-serif, system-ui, sans-serif" fontSize="11" fill={textMuted}>
            产生节点 ○
          </text>
          {/* Proportional bars on A */}
          <rect x="104" y="45" width="44" height="17" rx="3" fill="#9333ea" stroke="#6b21a8" strokeWidth="1.2" />
          <text x="126" y="57" textAnchor="middle" fontFamily="ui-monospace, monospace" fontSize="9.5" fontWeight="700" fill="#fff">
            uid·32
          </text>
          <rect x="104" y="66" width="66" height="17" rx="3" fill="#0284c7" stroke="#0369a1" strokeWidth="1.2" />
          <text x="137" y="78" textAnchor="middle" fontFamily="ui-monospace, monospace" fontSize="9.5" fontWeight="700" fill="#fff">
            token·64
          </text>

          {/* Source B */}
          <circle cx="70" cy="162" r="22" fill={cardBg} stroke={nodeStroke} strokeWidth="1.8" />
          <text x="70" y="167" textAnchor="middle" fontFamily="ui-monospace, monospace" fontSize="13" fontWeight="700" fill={textMain}>
            B
          </text>
          <text x="70" y="199" textAnchor="middle" fontFamily="ui-sans-serif, system-ui, sans-serif" fontSize="11" fill={textMuted}>
            产生节点 ○
          </text>
          <rect x="104" y="153" width="56" height="18" rx="3" fill="#f97316" stroke="#c2410c" strokeWidth="1.2" />
          <text x="132" y="165" textAnchor="middle" fontFamily="ui-monospace, monospace" fontSize="9.5" fontWeight="700" fill="#fff">
            amt·48
          </text>

          {/* Forward Edges A->C, B->C */}
          <path d="M 176 64 C 228 64, 232 112, 282 112" fill="none" stroke={lineCol} strokeWidth="1.8" />
          <circle cx="228" cy="88" r="3.6" fill={lineCol} />
          <path d="M 166 162 C 225 162, 232 112, 282 112" fill="none" stroke={lineCol} strokeWidth="1.8" />
          <circle cx="226" cy="138" r="3.6" fill={lineCol} />

          {/* Compute C (Diamond) */}
          <polygon
            points="312,82 342,112 312,142 282,112"
            fill={cardBg}
            stroke="#9e3b2b"
            strokeWidth="2"
          />
          <text x="312" y="117" textAnchor="middle" fontFamily="ui-monospace, monospace" fontSize="13" fontWeight="700" fill={textMain}>
            C
          </text>
          <text x="312" y="160" textAnchor="middle" fontFamily="ui-sans-serif, system-ui, sans-serif" fontSize="11" fill={textMuted}>
            计算节点 ◇
          </text>

          {/* Terracotta Composite Frame next to C */}
          <rect x="352" y="88" width="166" height="48" rx="5" fill={cardBg} stroke="#9e3b2b" strokeWidth="2.5" />
          <rect x="355" y="91" width="44" height="42" rx="2.5" fill="#9e3b2b" />
          <text x="377" y="116" textAnchor="middle" fontFamily="ui-monospace, monospace" fontSize="10" fontWeight="700" fill="#fff">
            签名
          </text>
          <rect x="404" y="102" width="32" height="20" rx="2.5" fill="#9333ea" />
          <text x="420" y="115" textAnchor="middle" fontFamily="ui-monospace, monospace" fontSize="9" fontWeight="700" fill="#fff">
            uid
          </text>
          <rect x="438" y="102" width="40" height="20" rx="2.5" fill="#0284c7" />
          <text x="458" y="115" textAnchor="middle" fontFamily="ui-monospace, monospace" fontSize="9" fontWeight="700" fill="#fff">
            tok
          </text>
          <rect x="480" y="102" width="34" height="20" rx="2.5" fill="#f97316" />
          <text x="497" y="115" textAnchor="middle" fontFamily="ui-monospace, monospace" fontSize="9" fontWeight="700" fill="#fff">
            amt
          </text>
          <text x="435" y="79" textAnchor="middle" fontFamily="ui-sans-serif, system-ui, sans-serif" fontSize="10.5" fill="#9e3b2b" fontWeight="600">
            红棕框：自身衍生 + 引入集合
          </text>

          {/* Edge C -> D */}
          <path d="M 522 112 L 564 112" fill="none" stroke={lineCol} strokeWidth="1.8" />
          <circle cx="543" cy="112" r="3.6" fill={lineCol} />

          {/* Sink D (Square) */}
          <rect x="568" y="88" width="48" height="48" rx="4" fill={cardBg} stroke="#16a34a" strokeWidth="2" />
          <text x="592" y="117" textAnchor="middle" fontFamily="ui-monospace, monospace" fontSize="13" fontWeight="700" fill={textMain}>
            D
          </text>
          <text x="592" y="156" textAnchor="middle" fontFamily="ui-sans-serif, system-ui, sans-serif" fontSize="11" fill={textMuted}>
            结束节点 □
          </text>

          {/* Emerald Double-Frame Delivery Seal */}
          <rect x="626" y="83" width="114" height="58" rx="7" fill="none" stroke="#16a34a" strokeWidth="2.4" />
          <rect x="631" y="88" width="104" height="48" rx="4" fill={cardBg} stroke="#9e3b2b" strokeWidth="2.2" />
          <rect x="635" y="92" width="34" height="40" rx="2" fill="#9e3b2b" />
          <text x="652" y="115" textAnchor="middle" fontFamily="ui-monospace, monospace" fontSize="9.5" fontWeight="700" fill="#fff">
            签名
          </text>
          <rect x="673" y="102" width="18" height="20" rx="2" fill="#9333ea" />
          <rect x="693" y="102" width="20" height="20" rx="2" fill="#0284c7" />
          <rect x="715" y="102" width="16" height="20" rx="2" fill="#f97316" />
          <text x="683" y="75" textAnchor="middle" fontFamily="ui-sans-serif, system-ui, sans-serif" fontSize="10.5" fill="#16a34a" fontWeight="600">
            翠绿外框：接口封装交付
          </text>
        </svg>
      </div>
    </div>
  );
}

function EdgeSemanticsDiagram({themeMode}: {themeMode: ThemeMode}) {
  const isDark = themeMode === 'dark';
  const bg = isDark ? '#0b121c' : '#f8fafc';
  const border = isDark ? '#1e293b' : '#e2e8f0';
  const cardBg = isDark ? '#111a27' : '#ffffff';
  const textMain = isDark ? '#f1f5f9' : '#0f172a';
  const textMuted = isDark ? '#94a3b8' : '#64748b';

  return (
    <div className="overflow-hidden rounded-lg border border-slate-200 bg-slate-50/70 dark:border-slate-800 dark:bg-[#0b121c]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-2.5 dark:border-slate-800">
        <span className="text-[12px] font-semibold text-slate-800 dark:text-slate-200">
          图解 02 · 前向因果实线 vs 显式状态反馈虚线
        </span>
        <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
          保持前向拓扑无环 · 反馈流可收敛
        </span>
      </div>
      <div className="p-3">
        <svg
          viewBox="0 0 760 120"
          className="h-auto w-full"
          role="img"
          aria-label="前向实线实心珠连线与反馈虚线空心环珠连线的语义对比"
        >
          <rect x="0" y="0" width="760" height="120" rx="6" fill={bg} stroke={border} strokeWidth="1" />

          {/* Left side: Forward Flow */}
          <rect x="20" y="34" width="68" height="32" rx="5" fill={cardBg} stroke={isDark ? '#475569' : '#334155'} strokeWidth="1.5" />
          <text x="54" y="54" textAnchor="middle" fontFamily="ui-sans-serif, system-ui, sans-serif" fontSize="11" fontWeight="600" fill={textMain}>
            上游节点
          </text>
          <line x1="88" y1="50" x2="256" y2="50" stroke="#2563eb" strokeWidth="2.2" />
          <circle cx="172" cy="50" r="5" fill="#2563eb" />
          <rect x="256" y="34" width="68" height="32" rx="5" fill={cardBg} stroke={isDark ? '#475569' : '#334155'} strokeWidth="1.5" />
          <text x="290" y="54" textAnchor="middle" fontFamily="ui-sans-serif, system-ui, sans-serif" fontSize="11" fontWeight="600" fill={textMain}>
            下游节点
          </text>
          <text x="172" y="88" textAnchor="middle" fontFamily="ui-sans-serif, system-ui, sans-serif" fontSize="11" fill={textMuted}>
            实线 + 实心流向珠：携带数据字段前向传递（严格无环）
          </text>

          {/* Divider */}
          <line x1="380" y1="16" x2="380" y2="104" stroke={border} strokeWidth="1" />

          {/* Right side: Feedback Loop */}
          <rect x="424" y="34" width="76" height="32" rx="5" fill={cardBg} stroke="#d97706" strokeWidth="1.5" />
          <text x="462" y="54" textAnchor="middle" fontFamily="ui-sans-serif, system-ui, sans-serif" fontSize="11" fontWeight="600" fill={textMain}>
            风控 / 支付
          </text>
          <line
            x1="500"
            y1="50"
            x2="664"
            y2="50"
            stroke="#d97706"
            strokeWidth="2.2"
            strokeDasharray="6 4"
          />
          <circle cx="582" cy="50" r="5" fill={bg} stroke="#d97706" strokeWidth="2.4" />
          <rect x="664" y="34" width="76" height="32" rx="5" fill={cardBg} stroke={isDark ? '#475569' : '#334155'} strokeWidth="1.5" />
          <text x="702" y="54" textAnchor="middle" fontFamily="ui-sans-serif, system-ui, sans-serif" fontSize="11" fontWeight="600" fill={textMain}>
            订单回写
          </text>
          <text x="582" y="88" textAnchor="middle" fontFamily="ui-sans-serif, system-ui, sans-serif" fontSize="11" fill="#d97706">
            虚线 + 空心环珠：异步回调 / 状态重试等显式反馈
          </text>
        </svg>
      </div>
    </div>
  );
}

function KeyCap({children}: {children: string}) {
  return (
    <kbd className="inline-flex items-center justify-center rounded border border-slate-300 bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-medium text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
      {children}
    </kbd>
  );
}

export function HelpModal() {
  const isOpen = useArchStore((s) => s.isHelpOpen);
  const setHelpOpen = useArchStore((s) => s.setHelpOpen);
  const themeMode = useArchStore((s) => s.themeMode);
  const openBuiltInTemplate = useArchStore((s) => s.openBuiltInTemplate);
  const requestReplaceProject = useArchStore((s) => s.requestReplaceProject);
  const setDisplayMode = useArchStore((s) => s.setDisplayMode);
  const setDiagnosticsOpen = useArchStore((s) => s.setDiagnosticsOpen);
  const setExportOpen = useArchStore((s) => s.setExportOpen);

  const [activeChapter, setActiveChapter] = useState<HelpChapterId>('quickstart');
  const [searchQuery, setSearchQuery] = useState('');
  const contentScrollRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useDialogA11y(isOpen, dialogRef, () => setHelpOpen(false));

  useEffect(() => {
    if (contentScrollRef.current) {
      contentScrollRef.current.scrollTo({top: 0, behavior: 'smooth'});
    }
  }, [activeChapter]);

  useEffect(() => {
    if (!isOpen) return;
    setSearchQuery('');
  }, [isOpen]);

  const searchMatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return SEARCH_INDEX.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.summary.toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q) ||
        item.chapterTitle.toLowerCase().includes(q)
    );
  }, [searchQuery]);

  if (!isOpen) return null;

  const activeIndex = HELP_CHAPTERS.findIndex((c) => c.id === activeChapter);
  const prevChapter = activeIndex > 0 ? HELP_CHAPTERS[activeIndex - 1] : null;
  const nextChapter =
    activeIndex < HELP_CHAPTERS.length - 1 ? HELP_CHAPTERS[activeIndex + 1] : null;

  const launchScenario = (opts: {
    templateId:
      | 'base'
      | 'c4-enterprise-clean'
      | 'c4-ecommerce-faulty'
      | 'rust-ownership-memory'
      | 'multi-cycle'
      | 'industrial-10k';
    mode?: DisplayMode;
    openDiagnostics?: boolean;
    toastMsg: string;
  }) => {
    setHelpOpen(false);
    requestReplaceProject('打开演练示例工程', () => {
      openBuiltInTemplate(opts.templateId);
      if (opts.mode) {
        setDisplayMode(opts.mode);
      }
      if (opts.openDiagnostics !== undefined) {
        setDiagnosticsOpen(opts.openDiagnostics);
      }
      toast.success(opts.toastMsg);
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-[2px]"
      onClick={() => setHelpOpen(false)}
      role="dialog"
      aria-modal="true"
      aria-label="ArchBoard 使用指南与设计原理"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="flex max-h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-lg border border-slate-300 bg-white shadow-xl focus:outline-none dark:border-slate-700 dark:bg-[#111a27]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Modal Header + Search Bar */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <BookOpen className="h-5 w-5 shrink-0 text-blue-600 dark:text-sky-400" />
            <div>
              <h2 className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                ArchBoard 使用指南 · 设计原理与实战手册
              </h2>
              <div className="text-[12px] text-slate-500 dark:text-slate-400">
                随时按 <KeyCap>?</KeyCap> 呼出 · 涵盖信息代数设计思想、操作手势与团队工程落地
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <div className="relative w-64 sm:w-72">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="检索概念、快捷键、设计原理..."
                aria-label="检索帮助文档"
                className="w-full rounded-md border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-7 text-[12px] text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-[#0d1520] dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-sky-400"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="清空检索"
                  className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => setHelpOpen(false)}
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
              aria-label="关闭帮助中心"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Two-Column Body: Left Chapter Directory + Right Documentation Viewport */}
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {/* Left Navigation Sidebar */}
          <aside
            aria-label="帮助文档章节目录"
            className="flex shrink-0 flex-row gap-1 overflow-x-auto border-b border-slate-200 bg-slate-50/70 p-2.5 md:w-60 md:flex-col md:overflow-y-auto md:border-b-0 md:border-r md:p-3 dark:border-slate-800 dark:bg-[#0d1520]"
          >
            {HELP_CHAPTERS.map((chap) => {
              const active = !searchQuery.trim() && activeChapter === chap.id;
              return (
                <button
                  key={chap.id}
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setActiveChapter(chap.id);
                  }}
                  className={`flex cursor-pointer flex-col items-start rounded-md px-3 py-2 text-left transition-colors whitespace-nowrap shrink-0 md:whitespace-normal ${
                    active
                      ? 'bg-slate-900 text-white dark:bg-sky-500 dark:text-slate-950'
                      : 'text-slate-700 hover:bg-slate-200/60 hover:text-slate-950 dark:text-slate-300 dark:hover:bg-slate-800/80 dark:hover:text-white'
                  }`}
                >
                  <span className="font-mono text-[11px] font-semibold opacity-75 tabular-nums">
                    {chap.index}.
                  </span>
                  <span className="text-[13px] font-semibold">{chap.title}</span>
                  <span
                    className={`hidden text-[11px] leading-snug md:mt-0.5 md:block ${
                      active ? 'opacity-85' : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {chap.subtitle}
                  </span>
                </button>
              );
            })}
          </aside>

          {/* Right Documentation Viewport */}
          <div ref={contentScrollRef} className="bp-scroll min-h-0 flex-1 overflow-y-auto p-6">
            {searchQuery.trim() ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between border-b border-slate-200 pb-3 dark:border-slate-800">
                  <div>
                    <h3 className="text-[16px] font-semibold text-slate-900 dark:text-slate-100">
                      文档检索结果（{searchMatches.length} 项）
                    </h3>
                    <p className="text-[12px] text-slate-500 dark:text-slate-400">
                      关键词：「{searchQuery.trim()}」· 点击任意条目跳转阅读
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="cursor-pointer rounded-md border border-slate-200 px-2.5 py-1 text-[12px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    返回章节阅读
                  </button>
                </div>

                {searchMatches.length === 0 ? (
                  <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-5 py-10 text-center dark:border-slate-800 dark:bg-[#0d1520]">
                    <p className="text-[13px] font-medium text-slate-700 dark:text-slate-300">
                      未找到包含「{searchQuery.trim()}」的文档条目
                    </p>
                    <p className="mt-1 text-[12px] text-slate-500 dark:text-slate-400">
                      可尝试检索：比例色块、同时按、回环、血缘、导出、诊断、快捷键
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                    {searchMatches.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setActiveChapter(item.chapterId);
                          setSearchQuery('');
                        }}
                        className="flex w-full cursor-pointer items-center justify-between gap-4 px-4 py-3.5 text-left transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/60"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="text-[11px] font-medium text-blue-600 dark:text-sky-400">
                            {item.chapterTitle}
                          </div>
                          <div className="text-[14px] font-semibold text-slate-900 dark:text-slate-100">
                            {item.title}
                          </div>
                          <div className="text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-400">
                            {item.summary}
                          </div>
                        </div>
                        <ArrowRight className="h-4 w-4 shrink-0 text-slate-400" />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="mx-auto max-w-3xl space-y-6">
                {/* Chapter 01: Positioning & Engineering Methodology */}
                {activeChapter === 'quickstart' && (
                  <div className="space-y-6">
                    <header className="space-y-3 border-b border-slate-200 pb-4 dark:border-slate-800">
                      <div className="text-[12px] font-medium text-blue-600 dark:text-sky-400">
                        01 · 工具定位与工程落地方法论
                      </div>
                      <h3 className="text-[20px] font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                        把宏观架构构想转化为可计算、不失控的严谨工程结构
                      </h3>
                      <blockquote className="border-l-2 border-blue-600 bg-slate-50/80 px-4 py-2.5 text-[13.5px] font-medium leading-relaxed text-slate-900 dark:border-sky-400 dark:bg-[#0d1520] dark:text-slate-100">
                        「它不是帮助人产生创意的工具，而是帮助人把创意转化为严谨工程结构的工具。」
                      </blockquote>
                      <p className="text-[13px] leading-[1.7] text-slate-600 dark:text-slate-300">
                        做发散创意更适合白板或手绘；当你心中已经有了一个宏大的系统构想，准备真正把它落地成代码与接口契约时，ArchBoard 通过强约束的域边界、字段级生命周期和数学校验，强制把思路一步步理顺，防止复杂系统在半途中变得混乱无序。
                      </p>
                    </header>

                    {/* Three Core Engineering Questions */}
                    <section className="space-y-3">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <h4 className="text-[14px] font-semibold text-slate-900 dark:text-slate-100">
                          建模时始终紧盯「三大核心工程问题」
                        </h4>
                        <span className="text-[11.5px] text-slate-500 dark:text-slate-400">
                          对应工作台三种节点角色
                        </span>
                      </div>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3.5 dark:border-slate-800 dark:bg-[#0d1520]">
                          <div className="font-mono text-[11px] font-semibold text-blue-600 dark:text-sky-400">
                            Q1 · ○ 产生节点
                          </div>
                          <div className="mt-1 text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                            谁产生信息？
                          </div>
                          <p className="mt-1 text-[12px] leading-relaxed text-slate-600 dark:text-slate-400">
                            谁是信息的发起者、这条字段最原始是从哪里来的？（如客户端表单、外部事件源、设备上报）
                          </p>
                        </div>
                        <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3.5 dark:border-slate-800 dark:bg-[#0d1520]">
                          <div className="font-mono text-[11px] font-semibold text-[#9e3b2b] dark:text-rose-400">
                            Q2 · ◇ 计算节点
                          </div>
                          <div className="mt-1 text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                            谁处理、衍生什么？
                          </div>
                          <p className="mt-1 text-[12px] leading-relaxed text-slate-600 dark:text-slate-400">
                            哪个服务承接了加工、怎么处理的、处理之后衍生出了什么样的新信息并继续往后传？
                          </p>
                        </div>
                        <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3.5 dark:border-slate-800 dark:bg-[#0d1520]">
                          <div className="font-mono text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                            Q3 · □ 结束节点
                          </div>
                          <div className="mt-1 text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                            信息在哪里结束？
                          </div>
                          <p className="mt-1 text-[12px] leading-relaxed text-slate-600 dark:text-slate-400">
                            谁是这条信息的最终拥有者，到达谁之后就完成了交付归档、不再继续往下处理？
                          </p>
                        </div>
                      </div>
                    </section>

                    {/* 5-Step C4-to-Lifecycle Methodology */}
                    <section className="space-y-3">
                      <h4 className="text-[14px] font-semibold text-slate-900 dark:text-slate-100">
                        真实项目五步落地法：自顶向下逐域理顺全系统
                      </h4>
                      <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                        {[
                          {
                            step: '01',
                            title: '先按 C4 划出宏观「域」与初始全局回环',
                            desc: '不要一上来就陷进细节节点。先把核心子系统用「域（分组）」框出来，并用域间连线勾勒出系统最初始的宏观流向与状态回环轮廓。',
                          },
                          {
                            step: '02',
                            title: '深入单个「域」内：先放基础端点，再放中间计算',
                            desc: '依次点进每个域内部，先放置基础设施端点——信息从哪产生（○）和在哪结束（□），随后在中间放入负责加工转换的处理节点（◇）。',
                          },
                          {
                            step: '03',
                            title: '按一条消息的真实生命周期逐段连线',
                            desc: '沿着现实业务中一条消息「发送 → 处理 → 结束」的完整生命周期把节点连起来，并在对应位置挂载字段；走完这一条生命周期，一个域内的契约就稳了。',
                          },
                          {
                            step: '04',
                            title: '跨入下一个「域」，承接上游信息继续推进',
                            desc: '上一个域的信息通过跨界连线传过来之后，在下游域继续接着梳理它的衍生与消费，如此一域一域推进，直到把所有域全部理顺，整套架构的所有信息流就安排得明明白白。',
                          },
                          {
                            step: '05',
                            title: '前向流走通后，再设计回传反馈并用数学检验兜底',
                            desc: '先把前向因果主干与「三大问题」彻底走通，再来规划节点之间谁需要谁的状态回传（标记为反馈虚线）。回传错漏或拓扑矛盾无需靠肉眼硬查——图代数校验会第一时间直接标红报错并给出修复指引。',
                          },
                        ].map((item) => (
                          <div key={item.step} className="flex gap-3.5 px-4 py-3">
                            <span className="mt-0.5 font-mono text-[12px] font-semibold text-blue-600 tabular-nums shrink-0 dark:text-sky-400">
                              {item.step}.
                            </span>
                            <div className="min-w-0 space-y-0.5">
                              <div className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                                {item.title}
                              </div>
                              <p className="text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-400">
                                {item.desc}
                              </p>
                            </div>
                          </div>
                        ))}
                      </div>
                    </section>

                    {/* 4-Zone Workspace Map */}
                    <section className="space-y-3">
                      <h4 className="text-[14px] font-semibold text-slate-900 dark:text-slate-100">
                        工作台界面分区速览
                      </h4>
                      <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 text-[12.5px] dark:divide-slate-800 dark:border-slate-800">
                        {[
                          {
                            zone: '顶部工程栏',
                            detail: '新建 / 打开 / 保存 (.arch.json) · 示例工程模板切换 · 全局检索 (⌘K) · 拓扑校验徽标 · 导出与帮助入口。',
                          },
                          {
                            zone: '左上视口控制条',
                            detail: '切换「比例色块 / 字段数据表」、连线风格（平滑曲线 / 正交折线）、分组边界显隐、子域一键折叠、适配视角与深浅主题。',
                          },
                          {
                            zone: '左侧浮动工具坞',
                            detail: '选择与框选、放置三态节点、一键框选建域、后台 ELK/DAG 自动分层排布、撤销/重做（最多 50 步历史）。',
                          },
                          {
                            zone: '右侧属性检视台',
                            detail: '随选中对象动态切换：三态角色互转、编辑字段与附着侧、配置连线字段拦截过滤与反馈边、查看可收起折叠的单字段生命周期追踪。',
                          },
                        ].map((row) => (
                          <div key={row.zone} className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:gap-4">
                            <span className="w-36 shrink-0 font-semibold text-slate-900 dark:text-slate-100">
                              {row.zone}
                            </span>
                            <span className="text-slate-600 dark:text-slate-400">{row.detail}</span>
                          </div>
                        ))}
                      </div>
                    </section>

                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/70 px-4 py-3.5 dark:border-slate-800 dark:bg-[#0d1520]">
                      <div className="text-[12.5px] text-slate-700 dark:text-slate-300">
                        想立刻用真实案例上手？可以先看「设计原理」或直接前往「现实工作实战演练」一键切换示例工程。
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setActiveChapter('philosophy')}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-[12px] font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
                        >
                          先看设计原理
                        </button>
                        <button
                          type="button"
                          onClick={() => setActiveChapter('workflows')}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-slate-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                        >
                          <Play className="h-3.5 w-3.5" />
                          进入实战演练
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* Chapter 02: Design Philosophy */}
                {activeChapter === 'philosophy' && (
                  <div className="space-y-6">
                    <header className="space-y-2 border-b border-slate-200 pb-4 dark:border-slate-800">
                      <div className="text-[12px] font-medium text-blue-600 dark:text-sky-400">
                        02 · 设计原理与图代数哲学
                      </div>
                      <h3 className="text-[20px] font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                        为什么图形长这样？背后的「信息守恒与血缘可判定」原则
                      </h3>
                      <p className="text-[13.5px] leading-[1.7] text-slate-600 dark:text-slate-300">
                        ArchBoard 的每一种几何形状、边框颜色和色块长度都有严格的形式化语义（与 Lean 4 证明同构）。它确保架构图在多人评审与长期迭代中始终「信息可算、链路可追、边界不越」。
                      </p>
                    </header>

                    <TriStateAlgebraDiagram themeMode={themeMode} />

                    <section className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div className="rounded-lg border border-slate-200 p-4 dark:border-slate-800">
                        <div className="font-mono text-[12px] font-semibold text-slate-900 dark:text-slate-100">
                          ○ 产生节点 (Source)
                        </div>
                        <p className="mt-1.5 text-[12px] leading-relaxed text-slate-600 dark:text-slate-400">
                          系统的信息出生点（前端表单、外部网关、事件源）。每条字段色块具备独立配色与体量权重，标识该数据从何诞生。
                        </p>
                      </div>
                      <div className="rounded-lg border border-slate-200 p-4 dark:border-slate-800">
                        <div className="font-mono text-[12px] font-semibold text-[#9e3b2b] dark:text-rose-400">
                          ◇ 计算节点 (Compute)
                        </div>
                        <p className="mt-1.5 text-[12px] leading-relaxed text-slate-600 dark:text-slate-400">
                          核心加工与聚合环节。红棕边框把「自身衍生字段」与「上游引入字段」同框并置，一眼看穿下游到底依赖了哪些上游字段。
                        </p>
                      </div>
                      <div className="rounded-lg border border-slate-200 p-4 dark:border-slate-800">
                        <div className="font-mono text-[12px] font-semibold text-emerald-700 dark:text-emerald-400">
                          □ 结束节点 (Sink)
                        </div>
                        <p className="mt-1.5 text-[12px] leading-relaxed text-slate-600 dark:text-slate-400">
                          持久化库、外部回调或最终输出契约。外侧翠绿双框代表「黑盒边界封装交付」，自动校验上游输入是否完整落地不遗漏。
                        </p>
                      </div>
                    </section>

                    <EdgeSemanticsDiagram themeMode={themeMode} />

                    <section className="space-y-3">
                      <h4 className="text-[14px] font-semibold text-slate-900 dark:text-slate-100">
                        三大核心工程思想
                      </h4>
                      <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                        <div className="space-y-1 p-4">
                          <div className="text-[13.5px] font-semibold text-slate-900 dark:text-slate-100">
                            1. 同源双视图：宏观体量感知 vs 微观契约字段
                          </div>
                          <p className="text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-400">
                            「比例色块」模式把每个字段的 <code className="font-mono">length</code>{' '}
                            直接映射为像素宽度，让接口报文臃肿或大字段透传一眼暴露；切换「字段数据表」模式则立刻看清完整{' '}
                            <code className="font-mono">fieldKey</code>、数据类型与「自身衍生 / 上游引入」血缘来源，两者共用同一份数据模型实时同步。
                          </p>
                        </div>
                        <div className="space-y-1 p-4">
                          <div className="text-[13.5px] font-semibold text-slate-900 dark:text-slate-100">
                            2. 前向无环 + 显式反馈：既保严谨又贴近真实业务
                          </div>
                          <p className="text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-400">
                            如果主数据流允许任意循环依赖，血缘计算就会陷入死循环。因此 ArchBoard 将「主数据流」约束为有向无环图（DAG）；而业务上真实存在的支付回调、状态重试、风控复核等回路，则通过标记为「反馈虚线 + 空心环珠」显式剥离出来独立收敛分析。
                          </p>
                        </div>
                        <div className="space-y-1 p-4">
                          <div className="text-[13.5px] font-semibold text-slate-900 dark:text-slate-100">
                            3. 嵌套子系统域与抽象折叠：大系统降维阅读
                          </div>
                          <p className="text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-400">
                            遵循 C4 架构分层思想，支持将节点编入多级父子域中。评审全局架构时可一键折叠子域为黑盒胶囊，引擎自动合并跨子域聚合流量；需要深入模块细节时再展开子域查看内部每一条字段流转。
                          </p>
                        </div>
                      </div>
                    </section>
                  </div>
                )}

                {/* Chapter 03: Canvas Interactions & Shortcuts */}
                {activeChapter === 'interactions' && (
                  <div className="space-y-6">
                    <header className="space-y-2 border-b border-slate-200 pb-4 dark:border-slate-800">
                      <div className="text-[12px] font-medium text-blue-600 dark:text-sky-400">
                        03 · 画布交互与键位速查
                      </div>
                      <h3 className="text-[20px] font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                        丝滑操控百万级图纸：鼠标手势、局部滚动与快捷指令
                      </h3>
                      <p className="text-[13.5px] leading-[1.7] text-slate-600 dark:text-slate-300">
                        针对高频拖动画布与长字段表阅览场景，工作台做了专门的交互防误触与滚轮隔离优化。
                      </p>
                    </header>

                    {/* Mouse & Trackpad Operations */}
                    <section className="space-y-2.5">
                      <div className="flex items-center gap-2 text-[14px] font-semibold text-slate-900 dark:text-slate-100">
                        <MousePointerClick className="h-4 w-4 text-blue-600 dark:text-sky-400" />
                        鼠标交互与防误触机制
                      </div>
                      <div className="overflow-hidden rounded-lg border border-slate-200 dark:border-slate-800">
                        <table className="w-full border-collapse text-left text-[12.5px]">
                          <thead>
                            <tr className="border-b border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-[#0d1520]">
                              <th className="px-4 py-2.5 font-semibold text-slate-700 dark:text-slate-300">
                                操作手势
                              </th>
                              <th className="px-4 py-2.5 font-semibold text-slate-700 dark:text-slate-300">
                                生效行为与工程细节
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                            <tr>
                              <td className="px-4 py-2.5 font-medium text-slate-900 whitespace-nowrap dark:text-slate-100">
                                左键点击 / 拖拽
                              </td>
                              <td className="px-4 py-2.5 text-slate-600 dark:text-slate-400">
                                选中节点、子域、连线或字段色块；拖动节点本体或子域标题栏可移动图元位置；从节点边缘端口拖出即可创建前向流连线。
                              </td>
                            </tr>
                            <tr>
                              <td className="px-4 py-2.5 font-medium text-slate-900 whitespace-nowrap dark:text-slate-100">
                                左右键同时按住拖动
                              </td>
                              <td className="px-4 py-2.5 text-slate-600 dark:text-slate-400">
                                随时无缝切换为「纯画布平移」，即使起手左键刚误触到子域边框或节点，也会自动取消该图元拖拽并直接移动画布视野。
                              </td>
                            </tr>
                            <tr>
                              <td className="px-4 py-2.5 font-medium text-slate-900 whitespace-nowrap dark:text-slate-100">
                                右键点击图元 / 空白处
                              </td>
                              <td className="px-4 py-2.5 text-slate-600 dark:text-slate-400">
                                打开情境菜单：在空白处快速创建三态节点或子域；在节点/连线/分组上快速添加字段、折叠子域、切换反馈边或删除。
                              </td>
                            </tr>
                            <tr>
                              <td className="px-4 py-2.5 font-medium text-slate-900 whitespace-nowrap dark:text-slate-100">
                                Shift + 左键拖框
                              </td>
                              <td className="px-4 py-2.5 text-slate-600 dark:text-slate-400">
                                多选区域内的节点，右侧面板即时提供水平/垂直对齐、等距分布以及一键打包成新子域。
                              </td>
                            </tr>
                            <tr>
                              <td className="px-4 py-2.5 font-medium text-slate-900 whitespace-nowrap dark:text-slate-100">
                                滚轮 / 双指滚动
                              </td>
                              <td className="px-4 py-2.5 text-slate-600 dark:text-slate-400">
                                在画布空白处滚动用于缩放图纸；当鼠标悬停在「字段数据表」或「比例色块列表」内滚动时，仅局部上下滚动列表内容，不会误缩放整个画布。
                              </td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    </section>

                    {/* Keyboard Shortcuts */}
                    <section className="space-y-2.5">
                      <div className="flex items-center gap-2 text-[14px] font-semibold text-slate-900 dark:text-slate-100">
                        <Keyboard className="h-4 w-4 text-blue-600 dark:text-sky-400" />
                        高频键盘快捷键
                      </div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {[
                          {keys: ['?'], desc: '随时打开或关闭本帮助文档中心'},
                          {keys: ['⌘', 'K'], desc: '全局检索节点、字段或快速执行模板与布局指令'},
                          {keys: ['⌘', 'S'], desc: '保存当前工程快照到本地 .arch.json 文件'},
                          {keys: ['⌘', 'Z'], desc: '撤销上一步拓扑或属性改动'},
                          {keys: ['⌘', '⇧', 'Z'], desc: '重做已撤销的操作（Windows 支持 Ctrl+Y）'},
                          {keys: ['Delete'], desc: '删除当前选中的连线或单选/多选节点'},
                        ].map((sc) => (
                          <div
                            key={sc.desc}
                            className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3.5 py-2.5 dark:border-slate-800"
                          >
                            <span className="text-[12.5px] text-slate-700 dark:text-slate-300">
                              {sc.desc}
                            </span>
                            <span className="flex shrink-0 items-center gap-1">
                              {sc.keys.map((k) => (
                                <KeyCap key={k}>{k}</KeyCap>
                              ))}
                            </span>
                          </div>
                        ))}
                      </div>
                    </section>

                    {/* Lineage Tracing, Collapsible Panel, Role Conversion & Interception Filtering */}
                    <section className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-[#0d1520]">
                      <div className="text-[13.5px] font-semibold text-slate-900 dark:text-slate-100">
                        进阶技巧：字段生命周期追踪 · 面板折叠 · 三态互转 · 连线拦截过滤
                      </div>
                      <ul className="mt-2 space-y-2 text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-400">
                        <li>
                          · <strong className="text-slate-900 dark:text-slate-200">点选追踪与面板一键折叠</strong>
                          ：点击画布上任意色块或数据表行，非关联路径自动淡出，沿途边标注步序（<code className="font-mono">① ② ③</code>），右侧面板提供「拉直选中链路」。若面板遮挡画布，点击右上角收起图标即可折叠为右侧悬浮窄标签，既保留画布全链路高亮又能随时重开。
                        </li>
                        <li>
                          · <strong className="text-slate-900 dark:text-slate-200">节点三态自由转换（○ ↔ ◇ ↔ □）</strong>
                          ：当原本作为源头的节点后期接入了上游连线变成中继处理时，可通过右键菜单或右侧检视台直接切换为计算或结束节点并自动重算图代数；转为结束节点前若仍有自产字段会弹出确认，确认后自动清空原自产字段。
                        </li>
                        <li>
                          · <strong className="text-slate-900 dark:text-slate-200">连线字段拦截过滤（全不选全放行 · 勾选即拦截）</strong>
                          ：选中连线后，右侧面板会置顶列出上游节点实际可达的字段。默认全不勾选代表放行上游全部字段；勾选某字段即代表在这条连线上将其拦截、禁止传入下游，直观表达接口裁剪与敏感字段隔离。
                        </li>
                      </ul>
                    </section>
                  </div>
                )}

                {/* Chapter 04: Real-World Workflows & One-Click Practice */}
                {activeChapter === 'workflows' && (
                  <div className="space-y-5">
                    <header className="space-y-2 border-b border-slate-200 pb-4 dark:border-slate-800">
                      <div className="text-[12px] font-medium text-blue-600 dark:text-sky-400">
                        04 · 现实工作实战演练
                      </div>
                      <h3 className="text-[20px] font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                        把 ArchBoard 用进你的日常工作：5 类真实场景与一键演练
                      </h3>
                      <p className="text-[13.5px] leading-[1.7] text-slate-600 dark:text-slate-300">
                        下面每张实战卡片对应一种典型研发与架构评审任务。点击右下角按钮即可直接将画布切换为对应工程案例与推荐视图，亲手操作验证。
                      </p>
                    </header>

                    <div className="space-y-3">
                      {/* Scenario 1 */}
                      <div className="rounded-lg border border-slate-200 p-4 dark:border-slate-800">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="text-[11.5px] font-medium text-slate-500 dark:text-slate-400">
                              场景 01 · 团队新人对齐与建模心法入门
                            </div>
                            <h4 className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                              极简三态信息流实验（A · B → C → D）
                            </h4>
                            <p className="text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-400">
                              <strong className="text-slate-800 dark:text-slate-200">适用工作场景：</strong>
                              需求评审前 10 分钟快速梳理「哪几个源头输入字段，经过哪个核心服务合并衍生，最终交付给谁」，用最简洁拓扑向产品/测试讲清数据依赖。
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              launchScenario({
                                templateId: 'base',
                                mode: 'bars',
                                openDiagnostics: false,
                                toastMsg: '已加载「极简验证流 (A·B→C→D)」，试着点击任意色块查看链路流向',
                              })
                            }
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-[12px] font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
                          >
                            <Play className="h-3.5 w-3.5" />
                            加载极简模型演练
                          </button>
                        </div>
                      </div>

                      {/* Scenario 2 */}
                      <div className="rounded-lg border border-slate-200 p-4 dark:border-slate-800">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="text-[11.5px] font-medium text-blue-600 dark:text-sky-400">
                              场景 02 · 微服务接口评审 & 数据安全与 PII 合规血缘审计
                            </div>
                            <h4 className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                              C4 企业级全链路架构（16 节点 · 9 层嵌套子域 · 零告警）
                            </h4>
                            <p className="text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-400">
                              <strong className="text-slate-800 dark:text-slate-200">适用工作场景：</strong>
                              架构评审委员会、跨团队接口联调或隐私合规审计时，切换「字段数据表」视图，按 <KeyCap>⌘K</KeyCap>{' '}
                              搜出 <code className="font-mono">jwt</code>、<code className="font-mono">order_id</code> 等关键字段即可瞬间高亮全部途经节点与所属域边界。
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              launchScenario({
                                templateId: 'c4-enterprise-clean',
                                mode: 'table',
                                openDiagnostics: false,
                                toastMsg: '已加载「C4 企业级架构」并切至字段数据表视图，点击任意字段行即可追踪全链路',
                              })
                            }
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                          >
                            <Play className="h-3.5 w-3.5" />
                            加载并体验字段溯源
                          </button>
                        </div>
                      </div>

                      {/* Scenario 2b */}
                      <div className="rounded-lg border border-slate-200 p-4 dark:border-slate-800">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="text-[11.5px] font-medium text-orange-700 dark:text-orange-400">
                              语言原理案例 · Rust 所有权、Borrow 检查与堆/栈存取追踪
                            </div>
                            <h4 className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                              Rust 所有权与栈/堆存取过程（10 节点 · 9 字段 · 零告警）
                            </h4>
                            <p className="text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-400">
                              <strong className="text-slate-800 dark:text-slate-200">适用讲解场景：</strong>
                              直观对比栈标量 <code className="font-mono">Copy (4B)</code> 与 <code className="font-mono">String</code> 栈胖指针 <code className="font-mono">24B</code> vs 堆区 <code className="font-mono">128B</code> 缓冲区，点击色段即可演示 Move 拦截失效、Borrow 借用归还与唯一 Heap Drop 释放。
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              launchScenario({
                                templateId: 'rust-ownership-memory',
                                mode: 'table',
                                openDiagnostics: false,
                                toastMsg: '已加载「Rust 所有权与栈/堆存取过程」，点击任意字段行（如 heap_buf / s1.ptr / count）追踪生命周期',
                              })
                            }
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-[12px] font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
                          >
                            <Play className="h-3.5 w-3.5 text-orange-600 dark:text-orange-400" />
                            加载 Rust 所有权案例
                          </button>
                        </div>
                      </div>

                      {/* Scenario 3 */}
                      <div className="rounded-lg border border-slate-200 p-4 dark:border-slate-800">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="text-[11.5px] font-medium text-amber-700 dark:text-amber-400">
                              场景 03 · 遗留系统重构排雷 & 循环依赖一键诊断修复
                            </div>
                            <h4 className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                              C4 电商交易故障诊断案例（含故意埋设的架构违规）
                            </h4>
                            <p className="text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-400">
                              <strong className="text-slate-800 dark:text-slate-200">适用工作场景：</strong>
                              接手老项目或做技术债治理时，先按现状把模块连线还原出来，利用形式化引擎自动揪出「无声明前向死循环」「未消费孤立字段」和「子域越界重叠」，点击诊断台一键转换为反馈边或重排。
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              launchScenario({
                                templateId: 'c4-ecommerce-faulty',
                                mode: 'bars',
                                openDiagnostics: true,
                                toastMsg: '已加载电商故障诊断案例并展开诊断抽屉，可点击诊断条目一键修复架构错误',
                              })
                            }
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-[12px] font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
                          >
                            <Sparkles className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                            加载故障案例并打开诊断台
                          </button>
                        </div>
                      </div>

                      {/* Scenario 4 */}
                      <div className="rounded-lg border border-slate-200 p-4 dark:border-slate-800">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="text-[11.5px] font-medium text-slate-500 dark:text-slate-400">
                              场景 04 · 状态机收敛建模 & 大规模架构出图交付
                            </div>
                            <h4 className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                              多字段状态回环拓扑 / 万级节点压测与 A0 图纸导出
                            </h4>
                            <p className="text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-400">
                              <strong className="text-slate-800 dark:text-slate-200">适用工作场景：</strong>
                              需要明确区分「主干请求流」与「异步重试/人工复核回调流」时参考多回环模型；向高管汇报或撰写技术方案文档时，直接在导出中心生成「色块 + 数据表双显」全展开无遮挡图纸。
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                launchScenario({
                                  templateId: 'multi-cycle',
                                  mode: 'bars',
                                  openDiagnostics: false,
                                  toastMsg: '已加载「多字段状态回环拓扑」，观察虚线与空心环珠反馈边界',
                                })
                              }
                              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
                            >
                              体验状态回环
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                launchScenario({
                                  templateId: 'industrial-10k',
                                  mode: 'bars',
                                  openDiagnostics: false,
                                  toastMsg: '已生成 10,000 节点 · 50 子系统工业拓扑（支持流畅缩放平移）',
                                })
                              }
                              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
                            >
                              万级节点压测
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setHelpOpen(false);
                                setExportOpen(true);
                              }}
                              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-slate-900 px-2.5 py-1.5 text-[12px] font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                            >
                              <Download className="h-3.5 w-3.5" />
                              打开图纸导出
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Chapter 05: Verification & High-Fidelity Export */}
                {activeChapter === 'verification' && (
                  <div className="space-y-6">
                    <header className="space-y-2 border-b border-slate-200 pb-4 dark:border-slate-800">
                      <div className="text-[12px] font-medium text-blue-600 dark:text-sky-400">
                        05 · 形式化校验与高保真图纸导出
                      </div>
                      <h3 className="text-[20px] font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                        读懂诊断分级，交付不丢失任何字段的矢量与大幅面图纸
                      </h3>
                      <p className="text-[13.5px] leading-[1.7] text-slate-600 dark:text-slate-300">
                        Web Worker 在每次拓扑变更后自动运行 6 项图代数检验，并将「阻断性语义错误」与「可自动修正的排版提示」清晰分开；导出时则采用与交互视图不同的全展开无遮挡渲染引擎。
                      </p>
                    </header>

                    {/* Severity Distinction */}
                    <section className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div className="rounded-lg border border-rose-200 bg-rose-50/60 p-4 dark:border-rose-900/60 dark:bg-rose-950/30">
                        <div className="flex items-center gap-1.5 text-[13px] font-semibold text-rose-800 dark:text-rose-300">
                          <OctagonAlert className="h-4 w-4 shrink-0" />
                          红色阻塞错误
                        </div>
                        <p className="mt-1.5 text-[12px] leading-relaxed text-rose-900/80 dark:text-rose-200/80">
                          如「前向环路死锁」「跨节点数据契约缺失」或「自环边」。代表架构逻辑本身存在冲突，可在诊断抽屉点击建议按钮一键修复。
                        </p>
                      </div>
                      <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-4 dark:border-amber-900/60 dark:bg-amber-950/30">
                        <div className="flex items-center gap-1.5 text-[13px] font-semibold text-amber-800 dark:text-amber-300">
                          <AlertTriangle className="h-4 w-4 shrink-0" />
                          黄色布局建议
                        </div>
                        <p className="mt-1.5 text-[12px] leading-relaxed text-amber-900/80 dark:text-amber-200/80">
                          当子域边框重叠或节点跨越邻域边界时触发。不影响架构语义正确性，黄色提示窗与诊断条目均直接内嵌「一键自动布局」按钮。
                        </p>
                      </div>
                      <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-4 dark:border-emerald-900/60 dark:bg-emerald-950/30">
                        <div className="flex items-center gap-1.5 text-[13px] font-semibold text-emerald-800 dark:text-emerald-300">
                          <CheckCircle2 className="h-4 w-4 shrink-0" />
                          拓扑校验正常
                        </div>
                        <p className="mt-1.5 text-[12px] leading-relaxed text-emerald-900/80 dark:text-emerald-200/80">
                          全部 6 项图代数不变式通过且无域遮挡冲突，随时可导出为生产审阅图纸、TypeScript 代码契约或 Lean 4 审计报告。
                        </p>
                      </div>
                    </section>

                    {/* Export Pipeline Explanation */}
                    <section className="space-y-3">
                      <h4 className="text-[14px] font-semibold text-slate-900 dark:text-slate-100">
                        为什么「导出图纸」与「在线交互视图」渲染机制不同？
                      </h4>
                      <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 text-[12.5px] dark:divide-slate-800 dark:border-slate-800">
                        <div className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:gap-4">
                          <span className="w-40 shrink-0 font-semibold text-slate-900 dark:text-slate-100">
                            信息零截断全展开
                          </span>
                          <span className="text-slate-600 dark:text-slate-400">
                            工作台内长字段表会局部滚动、色块会做轻量折叠以留出呼吸空间；导出时则自动移除所有高度与数量截断，完整打印每一条色块（含 <code className="font-mono">fieldKey · 类型 · 体量</code>）和所有数据表行。
                          </span>
                        </div>
                        <div className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:gap-4">
                          <span className="w-40 shrink-0 font-semibold text-slate-900 dark:text-slate-100">
                            双显模式与走线可选
                          </span>
                          <span className="text-slate-600 dark:text-slate-400">
                            导出弹窗支持任选「详细比例色块」「全展开字段数据表」或「色块在上方 + 数据表在下方双显」，并支持「平滑曲线」与「正交折线」自由切换。
                          </span>
                        </div>
                        <div className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:gap-4">
                          <span className="w-40 shrink-0 font-semibold text-slate-900 dark:text-slate-100">
                            非破坏性自动重排
                          </span>
                          <span className="text-slate-600 dark:text-slate-400">
                            展开所有长表后图元体积变大，导出引擎会在后台按展开后的真实外包盒重新计算无遮挡坐标，只作用于导出预览与下载文件，绝不打乱你在工作台摆好的原图坐标。
                          </span>
                        </div>
                        <div className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:gap-4">
                          <span className="w-40 shrink-0 font-semibold text-slate-900 dark:text-slate-100">
                            多格式工程资产交付
                          </span>
                          <span className="text-slate-600 dark:text-slate-400">
                            除静态 SVG、SMIL 动态流动 SVG 与最高 8x 超清 PNG 外，同步导出 TypeScript 接口契约（<code className="font-mono">.arch.ts</code>）、Mermaid C4（<code className="font-mono">.mmd</code>）、审计 Markdown 及 Lean 4 定理源码。
                          </span>
                        </div>
                      </div>
                    </section>

                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/70 px-4 py-3 dark:border-slate-800 dark:bg-[#0d1520]">
                      <div className="flex items-center gap-2 text-[12.5px] text-slate-700 dark:text-slate-300">
                        <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                        想立即查看当前工程的校验报告或试导出双显图纸？
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setHelpOpen(false);
                            setDiagnosticsOpen(true);
                          }}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-[12px] font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
                        >
                          <Compass className="h-3.5 w-3.5" />
                          打开诊断告警台
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setHelpOpen(false);
                            setExportOpen(true);
                          }}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                        >
                          <Workflow className="h-3.5 w-3.5" />
                          进入导出中心
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Bottom Pagination Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50/70 px-5 py-3 dark:border-slate-800 dark:bg-[#0d1520]">
          <div className="flex items-center gap-2 text-[12px] text-slate-500 dark:text-slate-400">
            <Layers className="h-3.5 w-3.5 shrink-0" />
            <span>
              第 {activeIndex + 1} / {HELP_CHAPTERS.length} 章 · {HELP_CHAPTERS[activeIndex]?.title}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {prevChapter && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setActiveChapter(prevChapter.id);
                }}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                {prevChapter.title}
              </button>
            )}
            {nextChapter ? (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setActiveChapter(nextChapter.id);
                }}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-slate-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
              >
                下一章：{nextChapter.title}
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setHelpOpen(false)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-slate-900 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
              >
                完成阅读并返回画布
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default HelpModal;


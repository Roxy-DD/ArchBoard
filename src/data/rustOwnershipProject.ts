import type {CanvasEdge, CanvasGroup, CanvasNode, InfoSegment} from '../types/canvas';
import type {ProjectTemplate} from './c4SampleProject';

/**
 * Rust 所有权与栈/堆存取机制教学案例：
 * - 3 个 L1 内存与生命周期域嵌套 6 个 L2 子域
 * - 10 个节点（3 ○ 源 / 5 ◇ 计算 / 2 □ 终态回收）+ 9 个带真实字节长度的独立色段
 * - 清晰对比：
 *   1) 栈直取 (i32/bool Copy) vs 堆二次解引用 (ptr -> [u8] HeapBytes)
 *   2) Move 所有权移交（原栈帧通过 blockedSegmentIds 拦截失效）vs Borrow 只读借用与虚线归还
 *   3) 唯一所有者收敛至 Heap Free（杜绝 Double Free），栈帧自动弹栈不触碰堆内存
 */
export function createRustOwnershipProject(): ProjectTemplate {
  const nodes: CanvasNode[] = [
    // L1 栈帧与堆分配根目录 -> L2 main() 栈帧初始变量 (○ source)
    {
      id: 'rust-stack-copy',
      name: '栈标量变量 (Copy)',
      subtitle: 'Stack 5B · 直接按值拷贝',
      shape: 'circle',
      role: 'source',
      x: -207,
      y: -896,
      width: 84,
      height: 84,
      labelSide: 'right',
      barSide: 'right',
    },
    {
      id: 'rust-stack-fatptr',
      name: 'String 胖指针 s1',
      subtitle: 'Stack 24B · 所有权句柄',
      shape: 'circle',
      role: 'source',
      x: -387,
      y: -896,
      width: 84,
      height: 84,
      labelSide: 'left',
      barSide: 'left',
    },

    // L1 栈帧与堆分配根目录 -> L2 Heap 堆区分配与间接寻址
    {
      id: 'rust-heap-alloc',
      name: 'Heap 堆内存分配器',
      subtitle: 'Allocator · 动态字符缓冲区',
      shape: 'circle',
      role: 'source',
      x: -564,
      y: -612,
      width: 84,
      height: 84,
      labelSide: 'left',
      barSide: 'left',
    },
    {
      id: 'rust-heap-deref',
      name: '堆块解引用读写 (*ptr)',
      subtitle: '栈 ptr → 堆地址跳转存取',
      shape: 'diamond',
      role: 'compute',
      x: -443,
      y: -413,
      width: 102,
      height: 102,
      labelSide: 'right',
      barSide: 'right',
    },

    // L1 借用检查与所有权移交域 -> L2 main() 活跃栈帧 & borrow_read(&s1)
    {
      id: 'rust-main-frame',
      name: 'main() 活跃栈帧',
      subtitle: '同时持有 s1 与 Copy 标量',
      shape: 'diamond',
      role: 'compute',
      x: -99,
      y: 18,
      width: 104,
      height: 104,
      labelSide: 'right',
      barSide: 'right',
    },
    {
      id: 'rust-borrow-view',
      name: 'borrow_read(&s1)',
      subtitle: '只读借用视图 · 不转移释放权',
      shape: 'diamond',
      role: 'compute',
      x: -42,
      y: 227,
      width: 102,
      height: 102,
      labelSide: 'right',
      barSide: 'right',
    },

    // L1 借用检查与所有权移交域 -> L2 Move 检验与新所有者接收
    {
      id: 'rust-main-after-move',
      name: 'main() Move 后继读取',
      subtitle: '仅 Copy 放行 · s1 已被拦截',
      shape: 'diamond',
      role: 'compute',
      x: 417,
      y: 529,
      width: 102,
      height: 102,
      labelSide: 'left',
      barSide: 'left',
    },
    {
      id: 'rust-move-owner',
      name: 'take_ownership(s2)',
      subtitle: '新栈帧接收 24B 胖指针与 Drop 权',
      shape: 'diamond',
      role: 'compute',
      x: -115,
      y: 529,
      width: 102,
      height: 102,
      labelSide: 'left',
      barSide: 'left',
    },

    // L1 作用域退出与内存回收终态域 -> L2 栈弹栈 vs Heap Free 唯一释放
    {
      id: 'rust-sink-stack',
      name: '栈帧自动弹栈回收',
      subtitle: 'Stack Pop · 不触碰堆块',
      shape: 'square',
      role: 'sink',
      x: 337,
      y: 951,
      width: 86,
      height: 86,
      labelSide: 'right',
      barSide: 'right',
    },
    {
      id: 'rust-sink-heap',
      name: 'Heap Free 唯一释放点',
      subtitle: 'Dealloc · 绝无 Double Free',
      shape: 'square',
      role: 'sink',
      x: 67,
      y: 951,
      width: 86,
      height: 86,
      labelSide: 'left',
      barSide: 'left',
    },
  ];

  const segments: InfoSegment[] = [
    // 栈标量 (Copy)
    {
      id: 'rust-seg-count',
      originNodeId: 'rust-stack-copy',
      name: '栈整型变量 (Copy)',
      shortLabel: 'I32',
      fieldKey: 'count',
      fieldType: 'i32 (Copy)',
      length: 4,
      fillColor: '#0ea5e9',
      borderColor: '#0369a1',
    },
    {
      id: 'rust-seg-flag',
      originNodeId: 'rust-stack-copy',
      name: '栈布尔标记 (Copy)',
      shortLabel: 'BOOL',
      fieldKey: 'ready',
      fieldType: 'bool (Copy)',
      length: 1,
      fillColor: '#14b8a6',
      borderColor: '#0f766e',
    },
    // 栈上 String 胖指针三元组 (共 24B)
    {
      id: 'rust-seg-ptr',
      originNodeId: 'rust-stack-fatptr',
      name: '堆指针地址 (Stack)',
      shortLabel: 'PTR',
      fieldKey: 's1.ptr',
      fieldType: '*mut u8 (8B)',
      length: 8,
      fillColor: '#7c3aed',
      borderColor: '#5b21b6',
    },
    {
      id: 'rust-seg-len',
      originNodeId: 'rust-stack-fatptr',
      name: '字符串当前长度 (Stack)',
      shortLabel: 'LEN',
      fieldKey: 's1.len',
      fieldType: 'usize (8B)',
      length: 8,
      fillColor: '#2563eb',
      borderColor: '#1d4ed8',
    },
    {
      id: 'rust-seg-cap',
      originNodeId: 'rust-stack-fatptr',
      name: '堆分配容量上限 (Stack)',
      shortLabel: 'CAP',
      fieldKey: 's1.cap',
      fieldType: 'usize (8B)',
      length: 8,
      fillColor: '#4f46e5',
      borderColor: '#3730a3',
    },
    // 堆上实际字节缓冲区 (128B)
    {
      id: 'rust-seg-heapbuf',
      originNodeId: 'rust-heap-alloc',
      name: '堆上字符数据区 (Heap)',
      shortLabel: 'HEAP',
      fieldKey: 'heap_buf',
      fieldType: '[u8; 128] (Heap)',
      length: 128,
      fillColor: '#ea580c',
      borderColor: '#9a3412',
    },
    // 堆解引用写入记录
    {
      id: 'rust-seg-deref',
      originNodeId: 'rust-heap-deref',
      name: '解引用读写状态',
      shortLabel: 'DEREF',
      fieldKey: 'deref_rw',
      fieldType: 'HeapMut (16B)',
      length: 16,
      fillColor: '#d97706',
      borderColor: '#92400e',
    },
    // 只读借用视图
    {
      id: 'rust-seg-borrow',
      originNodeId: 'rust-borrow-view',
      name: '只读借用切片 (&str)',
      shortLabel: 'REF',
      fieldKey: 'borrow_ref',
      fieldType: '&str (16B)',
      length: 16,
      fillColor: '#16a34a',
      borderColor: '#166534',
    },
    // 唯一所有权释放令牌
    {
      id: 'rust-seg-drop',
      originNodeId: 'rust-move-owner',
      name: 'Drop 唯一释放令牌',
      shortLabel: 'DROP',
      fieldKey: 'drop_guard',
      fieldType: 'DropToken (8B)',
      length: 8,
      fillColor: '#dc2626',
      borderColor: '#991b1b',
    },
  ];

  const edges: CanvasEdge[] = [
    // 栈/堆存取路径对比
    {
      id: 'rust-e-copy-main',
      sourceId: 'rust-stack-copy',
      targetId: 'rust-main-frame',
      isFeedback: false,
      label: '栈偏移直接读取',
    },
    {
      id: 'rust-e-ptr-deref',
      sourceId: 'rust-stack-fatptr',
      targetId: 'rust-heap-deref',
      isFeedback: false,
      label: '栈 ptr 寻址定位',
    },
    {
      id: 'rust-e-heap-deref',
      sourceId: 'rust-heap-alloc',
      targetId: 'rust-heap-deref',
      isFeedback: false,
      label: '128B 堆块加载',
    },
    {
      id: 'rust-e-deref-main',
      sourceId: 'rust-heap-deref',
      targetId: 'rust-main-frame',
      isFeedback: false,
      label: '绑定 s1 所有权',
    },

    // 借用 (&s1) 与 Move 拦截分化
    {
      id: 'rust-e-main-borrow',
      sourceId: 'rust-main-frame',
      targetId: 'rust-borrow-view',
      isFeedback: false,
      blockedSegmentIds: ['rust-seg-heapbuf', 'rust-seg-deref', 'rust-seg-flag'],
      label: 'Borrow：只借视图 · 不带走堆释放权',
    },
    {
      id: 'rust-e-main-after',
      sourceId: 'rust-main-frame',
      targetId: 'rust-main-after-move',
      isFeedback: false,
      blockedSegmentIds: [
        'rust-seg-ptr',
        'rust-seg-len',
        'rust-seg-cap',
        'rust-seg-heapbuf',
        'rust-seg-deref',
      ],
      label: 'Move 拦截：s1 已失效 · 仅放行 Copy',
    },
    {
      id: 'rust-e-main-move',
      sourceId: 'rust-main-frame',
      targetId: 'rust-move-owner',
      isFeedback: false,
      blockedSegmentIds: ['rust-seg-count', 'rust-seg-flag'],
      label: 'Move：24B 胖指针与所有权移交 s2',
    },

    // 终态收敛：栈自动弹栈 vs 堆唯一释放
    {
      id: 'rust-e-after-stack',
      sourceId: 'rust-main-after-move',
      targetId: 'rust-sink-stack',
      isFeedback: false,
      label: 'Copy 标量退出弹栈',
    },
    {
      id: 'rust-e-borrow-stack',
      sourceId: 'rust-borrow-view',
      targetId: 'rust-sink-stack',
      isFeedback: false,
      blockedSegmentIds: ['rust-seg-count', 'rust-seg-ptr', 'rust-seg-len', 'rust-seg-cap'],
      label: '&str 引用栈帧回收',
    },
    {
      id: 'rust-e-move-heap',
      sourceId: 'rust-move-owner',
      targetId: 'rust-sink-heap',
      isFeedback: false,
      label: '唯一所有者触发 Heap Drop',
    },

    // 合法虚线反馈回路：生命周期结束归还 & 堆释放通知
    {
      id: 'rust-fb-borrow-main',
      sourceId: 'rust-borrow-view',
      targetId: 'rust-main-frame',
      isFeedback: true,
      label: "生命周期 'a 结束归还",
    },
    {
      id: 'rust-fb-drop-heap',
      sourceId: 'rust-move-owner',
      targetId: 'rust-heap-alloc',
      isFeedback: true,
      label: 'Drop::drop() 回收堆块',
    },
  ];

  const groups: CanvasGroup[] = [
    // Level 1 outer domains
    {
      id: 'rust-dom-alloc',
      title: 'L1 · 栈帧分配与堆内存创建域 (Stack Roots & Heap Arena)',
      nodeIds: [],
      parentGroupId: null,
      padding: 34,
      collapsed: false,
    },
    {
      id: 'rust-dom-borrow',
      title: 'L1 · 借用检查与所有权移交域 (Borrow Checker & Move)',
      nodeIds: [],
      parentGroupId: null,
      padding: 34,
      collapsed: false,
    },
    {
      id: 'rust-dom-exit',
      title: 'L1 · 作用域退出与内存回收终态域 (Scope Exit & Drop)',
      nodeIds: [],
      parentGroupId: null,
      padding: 34,
      collapsed: false,
    },

    // Level 2 nested child domains
    {
      id: 'rust-dom-stack-vars',
      title: 'L2 · main() 栈帧初始变量 (Copy 5B vs 胖指针 24B)',
      nodeIds: ['rust-stack-copy', 'rust-stack-fatptr'],
      parentGroupId: 'rust-dom-alloc',
      padding: 28,
      collapsed: false,
    },
    {
      id: 'rust-dom-heap-arena',
      title: 'L2 · Heap 堆分配与指针解引用 (*ptr → [u8])',
      nodeIds: ['rust-heap-alloc', 'rust-heap-deref'],
      parentGroupId: 'rust-dom-alloc',
      padding: 28,
      collapsed: false,
    },
    {
      id: 'rust-dom-main-scope',
      title: 'L2 · 作用域读取与只读借用 (&s1)',
      nodeIds: ['rust-main-frame', 'rust-borrow-view'],
      parentGroupId: 'rust-dom-borrow',
      padding: 28,
      collapsed: false,
    },
    {
      id: 'rust-dom-move-transfer',
      title: 'L2 · Move 拦截检验与所有权移交 (s1 → s2)',
      nodeIds: ['rust-main-after-move', 'rust-move-owner'],
      parentGroupId: 'rust-dom-borrow',
      padding: 28,
      collapsed: false,
    },
    {
      id: 'rust-dom-exit-stack',
      title: 'L2 · 栈帧自动弹栈 (Stack Pop)',
      nodeIds: ['rust-sink-stack'],
      parentGroupId: 'rust-dom-exit',
      padding: 28,
      collapsed: false,
    },
    {
      id: 'rust-dom-exit-heap',
      title: 'L2 · Heap Free 唯一释放收敛',
      nodeIds: ['rust-sink-heap'],
      parentGroupId: 'rust-dom-exit',
      padding: 28,
      collapsed: false,
    },
  ];

  return {
    id: 'rust-ownership-memory',
    fileName: 'rust-ownership-stack-heap.arch.json',
    name: 'Rust 所有权与栈/堆存取过程（内存原理案例）',
    description:
      '用信息流代数拆解 Rust 栈帧 Copy 标量、String 24B 胖指针、Heap 128B 缓冲区解引用、Borrow 借用归还与 Move 拦截校验，满足全部形式化公理。',
    nodes,
    edges,
    segments,
    groups,
  };
}

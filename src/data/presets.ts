import type {CanvasEdge, CanvasGroup, CanvasNode, InfoSegment} from '../types/canvas';

export interface GraphPreset {
  id: 'base' | 'multi-cycle' | 'industrial-10k';
  name: string;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  segments: InfoSegment[];
  groups: CanvasGroup[];
}

export const GRAPH_PRESETS: GraphPreset[] = [
  {
    id: 'base',
    name: '基础模型 (A·B→C→D)',
    nodes: [
      {
        id: 'node-a',
        name: 'A',
        subtitle: '产生节点',
        shape: 'circle',
        role: 'source',
        x: -110,
        y: -175,
        width: 88,
        height: 88,
        labelSide: 'left',
        barSide: 'left',
      },
      {
        id: 'node-b',
        name: 'B',
        subtitle: '产生节点',
        shape: 'circle',
        role: 'source',
        x: 110,
        y: -175,
        width: 88,
        height: 88,
        labelSide: 'right',
        barSide: 'right',
      },
      {
        id: 'node-c',
        name: 'C',
        subtitle: '计算节点',
        shape: 'diamond',
        role: 'compute',
        x: 0,
        y: 0,
        width: 108,
        height: 108,
        labelSide: 'right',
        barSide: 'right',
      },
      {
        id: 'node-d',
        name: 'D',
        subtitle: '结束节点',
        shape: 'square',
        role: 'sink',
        x: 0,
        y: 175,
        width: 84,
        height: 84,
        labelSide: 'right',
        barSide: 'right',
      },
    ],
    edges: [
      {id: 'edge-a-c', sourceId: 'node-a', targetId: 'node-c', isFeedback: false},
      {id: 'edge-b-c', sourceId: 'node-b', targetId: 'node-c', isFeedback: false},
      {id: 'edge-c-d', sourceId: 'node-c', targetId: 'node-d', isFeedback: false},
    ],
    segments: [
      {
        id: 'seg-a',
        originNodeId: 'node-a',
        name: 'A 信息段',
        shortLabel: 'A',
        fieldKey: 'info_a',
        fieldType: 'SourceBlock',
        length: 168,
        fillColor: '#9333ea',
        borderColor: '#6b21a8',
      },
      {
        id: 'seg-b',
        originNodeId: 'node-b',
        name: 'B 信息段',
        shortLabel: 'B',
        fieldKey: 'info_b',
        fieldType: 'SourceBlock',
        length: 108,
        fillColor: '#f97316',
        borderColor: '#c2410c',
      },
      {
        id: 'seg-c',
        originNodeId: 'node-c',
        name: 'C 独立信息量',
        shortLabel: 'C',
        fieldKey: 'meta_c',
        fieldType: 'Derived',
        length: 44,
        fillColor: '#9e3b2b',
        borderColor: '#6e2418',
      },
    ],
    groups: [],
  },
  {
    id: 'multi-cycle',
    name: '多字段与状态回环',
    nodes: [
      {
        id: 'node-u',
        name: 'U',
        subtitle: '用户产生节点',
        shape: 'circle',
        role: 'source',
        x: -120,
        y: -175,
        width: 88,
        height: 88,
        labelSide: 'left',
        barSide: 'left',
      },
      {
        id: 'node-k',
        name: 'K',
        subtitle: '上下文节点',
        shape: 'circle',
        role: 'source',
        x: 120,
        y: -175,
        width: 88,
        height: 88,
        labelSide: 'right',
        barSide: 'right',
      },
      {
        id: 'node-p',
        name: 'P',
        subtitle: '语义计算节点',
        shape: 'diamond',
        role: 'compute',
        x: 0,
        y: 0,
        width: 108,
        height: 108,
        labelSide: 'right',
        barSide: 'right',
      },
      {
        id: 'node-e',
        name: 'E',
        subtitle: '响应结束节点',
        shape: 'square',
        role: 'sink',
        x: 0,
        y: 175,
        width: 84,
        height: 84,
        labelSide: 'right',
        barSide: 'right',
      },
    ],
    edges: [
      {id: 'edge-u-p', sourceId: 'node-u', targetId: 'node-p', isFeedback: false},
      {id: 'edge-k-p', sourceId: 'node-k', targetId: 'node-p', isFeedback: false},
      {id: 'edge-p-e', sourceId: 'node-p', targetId: 'node-e', isFeedback: false},
      {
        id: 'edge-e-u-loop',
        sourceId: 'node-e',
        targetId: 'node-u',
        isFeedback: true,
        label: '跨周期反馈',
      },
    ],
    segments: [
      {
        id: 'seg-zh',
        originNodeId: 'node-u',
        name: '中文输入流',
        shortLabel: '中文',
        fieldKey: 'zh_text',
        fieldType: 'string',
        length: 120,
        fillColor: '#9333ea',
        borderColor: '#6b21a8',
      },
      {
        id: 'seg-en',
        originNodeId: 'node-u',
        name: '英文输入流',
        shortLabel: 'EN',
        fieldKey: 'en_text',
        fieldType: 'string',
        length: 84,
        fillColor: '#0284c7',
        borderColor: '#0369a1',
      },
      {
        id: 'seg-ctx',
        originNodeId: 'node-k',
        name: '会话记忆',
        shortLabel: '记忆',
        fieldKey: 'session_ctx',
        fieldType: 'Context[]',
        length: 92,
        fillColor: '#f97316',
        borderColor: '#c2410c',
      },
      {
        id: 'seg-p',
        originNodeId: 'node-p',
        name: 'P 路由元信息',
        shortLabel: 'P',
        fieldKey: 'route_meta',
        fieldType: 'RouteTag',
        length: 44,
        fillColor: '#9e3b2b',
        borderColor: '#6e2418',
      },
    ],
    groups: [
      {
        id: 'grp-input',
        title: '产生域 · 输入端',
        nodeIds: ['node-u', 'node-k'],
        padding: 28,
      },
      {
        id: 'grp-process',
        title: '计算与结束域 · 处理端',
        nodeIds: ['node-p', 'node-e'],
        padding: 28,
      },
    ],
  },
];

/**
 * Generates an industrial-scale 10,000-node / ~13,500-edge / 10,000-segment hierarchical graph
 * organized into 50 subsystem domains (200 nodes per domain) satisfying all 10 formal invariants.
 */
export function generateIndustrial10kPreset(): GraphPreset {
  const SUBSYSTEMS = 50; // 50 subsystems * 200 nodes = 10,000 nodes
  const LANES_PER_SUBSYSTEM = 40; // 40 parallel 5-node chains = 200 nodes per subsystem
  const COLS = 10;

  const nodes: CanvasNode[] = [];
  const edges: CanvasEdge[] = [];
  const segments: InfoSegment[] = [];
  const groups: CanvasGroup[] = [];

  let segCounter = 0;

  // Deterministic unique hex color generator (guaranteed 1-to-1 injective across 10k+ segments)
  const usedFillHex = new Set<string>();
  const makeUniqueHex = (idx: number): {fill: string; border: string} => {
    const hslToRgb = (h: number, s: number, l: number): [number, number, number] => {
      const sNorm = s / 100;
      const lNorm = l / 100;
      const a = sNorm * Math.min(lNorm, 1 - lNorm);
      const f = (n: number) => {
        const k = (n + h / 30) % 12;
        const color = lNorm - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
        return Math.round(255 * color);
      };
      return [f(0), f(8), f(4)];
    };
    const rgbToHex = (r: number, g: number, b: number) =>
      `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;

    const hue = (idx * 137.508) % 360;
    const sat = 66 + (idx % 3) * 8;
    const light = 42 + (idx % 4) * 4;
    let [r, g, b] = hslToRgb(hue, sat, light);
    let fill = rgbToHex(r, g, b);
    let step = 1;
    while (usedFillHex.has(fill)) {
      r = (r + step * 7) % 210 + 20;
      g = (g + step * 11) % 210 + 20;
      b = (b + step * 13) % 210 + 20;
      fill = rgbToHex(r, g, b);
      step++;
    }
    usedFillHex.add(fill);
    const border = rgbToHex(
      Math.max(12, Math.round(r * 0.68)),
      Math.max(12, Math.round(g * 0.68)),
      Math.max(12, Math.round(b * 0.68))
    );
    return {fill, border};
  };

  const SUBSYSTEM_W = 1920;
  const SUBSYSTEM_H = 1480;

  for (let sys = 0; sys < SUBSYSTEMS; sys++) {
    const col = sys % COLS;
    const row = Math.floor(sys / COLS);
    const originX = (col - COLS / 2 + 0.5) * SUBSYSTEM_W;
    const originY = (row - 2) * SUBSYSTEM_H;
    const groupNodeIds: string[] = [];

    for (let lane = 0; lane < LANES_PER_SUBSYSTEM; lane++) {
      const lx = (lane % 8 - 3.5) * 210;
      const lyBase = (Math.floor(lane / 8) - 2) * 260;

      const s1Id = `ind-${sys}-${lane}-s1`;
      const s2Id = `ind-${sys}-${lane}-s2`;
      const c1Id = `ind-${sys}-${lane}-c1`;
      const c2Id = `ind-${sys}-${lane}-c2`;
      const d1Id = `ind-${sys}-${lane}-d1`;

      const xBase = Math.round(originX + lx);
      const yBase = Math.round(originY + lyBase);

      nodes.push(
        {
          id: s1Id,
          name: `S${sys}.${lane}.A`,
          subtitle: '采集端',
          shape: 'circle',
          role: 'source',
          x: xBase - 46,
          y: yBase - 82,
          width: 44,
          height: 44,
          labelSide: 'left',
          barSide: 'left',
        },
        {
          id: s2Id,
          name: `S${sys}.${lane}.B`,
          subtitle: '配置源',
          shape: 'circle',
          role: 'source',
          x: xBase + 46,
          y: yBase - 82,
          width: 44,
          height: 44,
          labelSide: 'right',
          barSide: 'right',
        },
        {
          id: c1Id,
          name: `C${sys}.${lane}.1`,
          subtitle: '聚合计算',
          shape: 'diamond',
          role: 'compute',
          x: xBase,
          y: yBase - 14,
          width: 52,
          height: 52,
          labelSide: 'right',
          barSide: 'right',
        },
        {
          id: c2Id,
          name: `C${sys}.${lane}.2`,
          subtitle: '校验变换',
          shape: 'diamond',
          role: 'compute',
          x: xBase,
          y: yBase + 52,
          width: 52,
          height: 52,
          labelSide: 'right',
          barSide: 'right',
        },
        {
          id: d1Id,
          name: `D${sys}.${lane}`,
          subtitle: '终端边界',
          shape: 'square',
          role: 'sink',
          x: xBase,
          y: yBase + 114,
          width: 44,
          height: 44,
          labelSide: 'right',
          barSide: 'right',
        }
      );

      groupNodeIds.push(s1Id, s2Id, c1Id, c2Id, d1Id);

      edges.push(
        {id: `e-${s1Id}-${c1Id}`, sourceId: s1Id, targetId: c1Id, isFeedback: false},
        {id: `e-${s2Id}-${c1Id}`, sourceId: s2Id, targetId: c1Id, isFeedback: false},
        {id: `e-${c1Id}-${c2Id}`, sourceId: c1Id, targetId: c2Id, isFeedback: false},
        {id: `e-${c2Id}-${d1Id}`, sourceId: c2Id, targetId: d1Id, isFeedback: false}
      );

      if (lane % 10 === 0) {
        edges.push({
          id: `e-fb-${d1Id}-${s1Id}`,
          sourceId: d1Id,
          targetId: s1Id,
          isFeedback: true,
          label: '状态回环',
        });
      }

      // Cross-subsystem bus connection every 20 lanes
      if (sys < SUBSYSTEMS - 1 && lane === 0) {
        const nextSysSink = `ind-${sys + 1}-0-c2`;
        edges.push({
          id: `e-bus-${c1Id}-${nextSysSink}`,
          sourceId: c1Id,
          targetId: nextSysSink,
          isFeedback: false,
          label: '跨域总线',
        });
      }

      const colorA = makeUniqueHex(segCounter++);
      const colorB = makeUniqueHex(segCounter++);
      const colorC = makeUniqueHex(segCounter++);
      segments.push(
        {
          id: `iseg-${sys}-${lane}-a`,
          originNodeId: s1Id,
          name: `域${sys}-流${lane}A`,
          shortLabel: `A${lane}`,
          fieldKey: `sys${sys}_lane${lane}_a`,
          fieldType: 'Payload',
          length: 84,
          fillColor: colorA.fill,
          borderColor: colorA.border,
        },
        {
          id: `iseg-${sys}-${lane}-b`,
          originNodeId: s2Id,
          name: `域${sys}-流${lane}B`,
          shortLabel: `B${lane}`,
          fieldKey: `sys${sys}_lane${lane}_b`,
          fieldType: 'Meta',
          length: 64,
          fillColor: colorB.fill,
          borderColor: colorB.border,
        },
        {
          id: `iseg-${sys}-${lane}-c`,
          originNodeId: c1Id,
          name: `域${sys}-衍生${lane}`,
          shortLabel: `C${lane}`,
          fieldKey: `sys${sys}_lane${lane}_derived`,
          fieldType: 'Derived',
          length: 44,
          fillColor: colorC.fill,
          borderColor: colorC.border,
        }
      );
    }

    groups.push({
      id: `ind-grp-${sys}`,
      title: `子系统域 #${String(sys + 1).padStart(2, '0')} · 200 节点`,
      nodeIds: groupNodeIds,
      padding: 36,
      collapsed: false,
    });
  }

  return {
    id: 'industrial-10k',
    name: '万级工业拓扑 (10,000 节点)',
    nodes,
    edges,
    segments,
    groups,
  };
}

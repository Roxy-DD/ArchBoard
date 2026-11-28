import type {GraphDiagnostic, InvariantCheck, VerificationReport} from '../types/canvas';

export interface LeanTheoremRef {
  /** 形式化定理 / 公理编号 */
  theoremCode: string;
  /** 定理或定义中文标题 */
  title: string;
  /** InfoFlowCompleteSpec.lean 中的核心定义/定理符号 */
  leanSymbol: string;
  /** 辅助等价/主定理符号 */
  theoremSymbol: string;
  /** 所属 ValidGraph 字段说明 */
  axiomClause: string;
}

const DIAG_CODE_TO_THEOREM: Record<GraphDiagnostic['code'], LeanTheoremRef> = {
  ERR_DUPLICATE_NODE_ID: {
    theoremCode: 'AX-01 · T-15',
    title: '节点标识唯一性公理 (nodeIdsUnique)',
    leanSymbol: 'checkNodeIdsUnique',
    theoremSymbol: 'verifySpec_iff_valid',
    axiomClause: 'ValidGraph.nodeIdsUnique : g.ids.Nodup',
  },
  ERR_DUPLICATE_SEGMENT_ID: {
    theoremCode: 'AX-02 · T-15',
    title: '信息段标识唯一性公理 (segIdsUnique)',
    leanSymbol: 'checkSegIdsUnique',
    theoremSymbol: 'verifySpec_iff_valid',
    axiomClause: 'ValidGraph.segIdsUnique : (g.segs.map (·.id)).Nodup',
  },
  ERR_COLOR_COLLISION: {
    theoremCode: 'AX-03 · T-15',
    title: '字段色码单射唯一性公理 (colorUnique)',
    leanSymbol: 'checkColorUnique',
    theoremSymbol: 'verifySpec_iff_valid',
    axiomClause: 'ValidGraph.colorUnique : (g.segs.map (·.color)).Nodup',
  },
  ERR_DANGLING_SEGMENT_ORIGIN: {
    theoremCode: 'AX-04 · T-15',
    title: '字段起源节点有效性公理 (segOriginsValid)',
    leanSymbol: 'checkSegOriginsValid',
    theoremSymbol: 'verifySpec_iff_valid',
    axiomClause: 'ValidGraph.segOriginsValid : ∀ s ∈ g.segs, s.origin ∈ g.ids',
  },
  ERR_INVALID_SEGMENT_LENGTH: {
    theoremCode: 'AX-05 · T-15',
    title: '信息段正体量公理 (segLensPos)',
    leanSymbol: 'checkSegLensPos',
    theoremSymbol: 'verifySpec_iff_valid',
    axiomClause: 'ValidGraph.segLensPos : ∀ s ∈ g.segs, s.len > 0',
  },
  ERR_DANGLING_EDGE: {
    theoremCode: 'AX-06 · T-15',
    title: '具象信息流端点有效公理 (concreteEdgesValid)',
    leanSymbol: 'checkConcreteEdgesValid',
    theoremSymbol: 'verifySpec_iff_valid',
    axiomClause: 'ValidGraph.concreteEdgesValid : e.isAbstractDomainFlow = false → e.src ∈ g.ids ∧ e.dst ∈ g.ids',
  },
  ERR_SINK_OWNS_SEGMENT: {
    theoremCode: 'AX-07 · T-13',
    title: '结束节点零衍生边界公理 (sinkNoOwn)',
    leanSymbol: 'checkSinkNoOwn',
    theoremSymbol: 'conservation',
    axiomClause: 'ValidGraph.sinkNoOwn : ∀ s ∈ g.segs, nodeRole g s.origin ≠ some .sink',
  },
  ERR_SINK_EMITS_FORWARD: {
    theoremCode: 'AX-08 · T-05',
    title: '结束节点零前向输出公理 (sinkNoFwdOut)',
    leanSymbol: 'checkSinkNoFwdOut',
    theoremSymbol: 'connectEdgeExec_preserves_sinkNoFwdOut',
    axiomClause: 'ValidGraph.sinkNoFwdOut : ∀ e ∈ fwdEdges g, nodeRole g e.src ≠ some .sink',
  },
  ERR_SOURCE_RECEIVES_FORWARD: {
    theoremCode: 'AX-09 · T-15',
    title: '产生节点零前向输入公理 (sourceNoFwdIn)',
    leanSymbol: 'checkSourceNoFwdIn',
    theoremSymbol: 'verifySpec_iff_valid',
    axiomClause: 'ValidGraph.sourceNoFwdIn : ∀ e ∈ fwdEdges g, nodeRole g e.dst ≠ some .source',
  },
  ERR_FORWARD_CYCLE: {
    theoremCode: 'AX-10 · T-16',
    title: '前向实线子图严格无环定理 (fwdAcyclic)',
    leanSymbol: 'checkFwdAcyclic',
    theoremSymbol: 'verifySpec_acyclic',
    axiomClause: 'ValidGraph.fwdAcyclic : FwdAcyclic (fwdEdges g)',
  },
  ERR_FILTER_DEAD_REF: {
    theoremCode: 'AX-11 · T-15',
    title: '边过滤引用有效性公理 (filterRefsValid)',
    leanSymbol: 'checkFilterRefsValid',
    theoremSymbol: 'verifySpec_iff_valid',
    axiomClause: 'ValidGraph.filterRefsValid : blocked ∪ allowed ⊆ segIds',
  },
  ERR_FILTER_EMPTY_PAYLOAD: {
    theoremCode: 'AX-12 · T-07',
    title: '边路由非零载荷传输公理 (filterNonEmpty)',
    leanSymbol: 'checkFilterNonEmpty',
    theoremSymbol: 'reachFwdBool_iff_reachFwd',
    axiomClause: 'ValidGraph.filterNonEmpty : hasUpstream → ∃ s, ReachFwd ∧ edgeAllows e s.id',
  },
  ERR_DUPLICATE_GROUP_ID: {
    theoremCode: 'AX-13 · T-15',
    title: '子系统域标识唯一性公理 (groupIdsUnique)',
    leanSymbol: 'checkGroupHierarchyAcyclic',
    theoremSymbol: 'checkGroupHierarchyAcyclic_iff',
    axiomClause: 'ValidGraph.groupIdsUnique : g.groupIds.Nodup',
  },
  ERR_GROUP_CYCLE: {
    theoremCode: 'AX-14 · T-15',
    title: '层次化域嵌套树无环定理 (groupHierarchyAcyclic)',
    leanSymbol: 'checkGroupHierarchyAcyclic_iff',
    theoremSymbol: 'checkGroupHierarchyAcyclic_iff',
    axiomClause: 'ValidGraph.groupHierarchyAcyclic : FwdAcyclic (groupParentEdges g.groups)',
  },
  ERR_DOMAIN_EDGE_CYCLE: {
    theoremCode: 'AX-15 · T-15',
    title: '抽象域前向流无环定理 (domainEdgesAcyclic)',
    leanSymbol: 'checkDomainEdgesAcyclic_iff',
    theoremSymbol: 'checkDomainEdgesAcyclic_iff',
    axiomClause: 'ValidGraph.domainEdgesAcyclic : FwdAcyclic (domainFwdEdges g)',
  },
  WARN_FEEDBACK_CYCLE: {
    theoremCode: 'T-06',
    title: '虚线反馈零干扰前向语义定理 (feedback_keeps_phase1)',
    leanSymbol: 'feedback_keeps_phase1',
    theoremSymbol: 'feedback_keeps_phase1',
    axiomClause: 'isEdgeFeedback e = true → fwdEdges (e :: edges) = fwdEdges edges',
  },
  WARN_UNCONSUMED_SEGMENT: {
    theoremCode: 'T-14',
    title: '生命周期追踪状态机有界停机定理 (trace_always_terminates)',
    leanSymbol: 'traceSegmentLifecycle',
    theoremSymbol: 'trace_always_terminates',
    axiomClause: '∃ res, traceSegmentLifecycle g sid = res',
  },
  WARN_FILTER_BLOCKS_ALL: {
    theoremCode: 'AX-12 · T-07',
    title: '边过滤路由语义定义 (edgeAllows)',
    leanSymbol: 'edgeAllows',
    theoremSymbol: 'checkFilterNonEmpty',
    axiomClause: 'edgeAllows e sid = (notBlocked && inAllowed)',
  },
  WARN_DUPLICATE_EDGE: {
    theoremCode: 'T-03 · T-04',
    title: '连线幂等去重语义 (connectEdgeExec)',
    leanSymbol: 'connectEdgeExec',
    theoremSymbol: 'connectEdgeExec_preserves_acyclic',
    axiomClause: 'dup = true → connectEdgeExec g edgeId src dst = g',
  },
  WARN_EMPTY_SOURCE: {
    theoremCode: 'T-10 · T-12',
    title: '产生节点自身体量求值定义 (ownWeightExec)',
    leanSymbol: 'ownWeightExec',
    theoremSymbol: 'ownWeightExec_eq_ownWeight',
    axiomClause: 'ownWeightExec g nid = sumSegsBy (s.origin = nid) g.segs',
  },
  WARN_EMPTY_SINK: {
    theoremCode: 'T-11 · T-13',
    title: '结束节点封装体量守恒定理 (conservation)',
    leanSymbol: 'conservation',
    theoremSymbol: 'weightAtExec_eq_weightAt',
    axiomClause: 'nodeRole g nid = some .sink → ownWeight g nid = 0 ∧ weightAt = inWeight',
  },
  WARN_ORPHAN_NODE: {
    theoremCode: 'T-02 · T-07',
    title: '图路径可达性等价定理 (canReachIn_iff)',
    leanSymbol: 'canReachIn_iff',
    theoremSymbol: 'reachFwdBool_iff_reachFwd',
    axiomClause: 'canReachIn edges verts.length a c = true ↔ Conn edges a c',
  },
  WARN_DEAD_END_NODE: {
    theoremCode: 'T-14',
    title: '生命周期追踪可达性 (traceSegmentLifecycle)',
    leanSymbol: 'traceSegmentLifecycle',
    theoremSymbol: 'trace_always_terminates',
    axiomClause: 'traceStep bounded by g.ids.length',
  },
  WARN_ABSTRACT_DOMAIN_UNREFINED: {
    theoremCode: 'AX-15',
    title: '抽象域前向边提取定义 (domainFwdEdges)',
    leanSymbol: 'domainFwdEdges',
    theoremSymbol: 'checkDomainEdgesAcyclic_iff',
    axiomClause: 'domainFwdEdges_endpoints_in_groupIds',
  },
  WARN_GROUP_SIBLING_OVERLAP: {
    theoremCode: 'NOTE-LAYOUT',
    title: '几何排版建议（非核心拓扑公理）',
    leanSymbol: 'ValidGraph',
    theoremSymbol: 'verifySpec_iff_valid',
    axiomClause: '布局排布提示，不影响 InfoFlowSpec 核心语义判定',
  },
  WARN_GROUP_FOREIGN_INTRUSION: {
    theoremCode: 'NOTE-LAYOUT',
    title: '几何排版建议（非核心拓扑公理）',
    leanSymbol: 'ValidGraph',
    theoremSymbol: 'verifySpec_iff_valid',
    axiomClause: '布局排布提示，不影响 InfoFlowSpec 核心语义判定',
  },
};

const INVARIANT_CHECK_TO_THEOREM: Record<string, LeanTheoremRef> = {
  'inv-structural-ids': {
    theoremCode: 'AX-01..06 · T-15',
    title: '基础标识唯一性与结构合法性',
    leanSymbol: 'ValidGraph',
    theoremSymbol: 'verifySpec_iff_valid',
    axiomClause: 'verifySpec g = true ↔ ValidGraph g',
  },
  'inv-color-unique': {
    theoremCode: 'AX-03 · T-15',
    title: '字段色码单射唯一性',
    leanSymbol: 'checkColorUnique',
    theoremSymbol: 'verifySpec_iff_valid',
    axiomClause: 'ValidGraph.colorUnique : (g.segs.map (·.color)).Nodup',
  },
  'inv-forward-dag': {
    theoremCode: 'AX-10 · T-16',
    title: '前向实线子图无环定理',
    leanSymbol: 'verifySpec_acyclic',
    theoremSymbol: 'verifySpec_acyclic',
    axiomClause: 'verifySpec g = true → FwdAcyclic (fwdEdges g)',
  },
  'inv-sink-zero': {
    theoremCode: 'AX-07..09 · T-05',
    title: '拓扑角色边界约束（□ 零衍生/零前向出 · ○ 零前向入）',
    leanSymbol: 'checkSourceNoFwdIn',
    theoremSymbol: 'connectEdgeExec_preserves_sinkNoFwdOut',
    axiomClause: 'sinkNoOwn ∧ sinkNoFwdOut ∧ sourceNoFwdIn',
  },
  'inv-filter-routing': {
    theoremCode: 'AX-11..12 · T-07',
    title: '边字段拦截与非零载荷传输公理',
    leanSymbol: 'checkFilterNonEmpty',
    theoremSymbol: 'reachFwdBool_iff_reachFwd',
    axiomClause: 'filterRefsValid ∧ filterNonEmpty',
  },
  'inv-conservation': {
    theoremCode: 'T-10..T-13',
    title: '复合体量守恒律与可执行求值等价性',
    leanSymbol: 'conservation',
    theoremSymbol: 'weightAtExec_eq_weightAt',
    axiomClause: 'weightAtExec g nid = weightAt g nid',
  },
  'inv-termination': {
    theoremCode: 'T-14',
    title: '全周期有界追踪必然停机定理',
    leanSymbol: 'trace_always_terminates',
    theoremSymbol: 'trace_always_terminates',
    axiomClause: '∃ res, traceSegmentLifecycle g sid = res',
  },
  'inv-visual-homomorphism': {
    theoremCode: 'T-01',
    title: '视觉投影正交无碰撞定理',
    leanSymbol: 'visual_projection_never_collides',
    theoremSymbol: 'visual_projection_never_collides',
    axiomClause: '(p₁.strokePattern, p₁.particleShape) = (p₂.strokePattern, p₂.particleShape) → e₁,h₁ = e₂,h₂',
  },
  'inv-domain-hierarchy': {
    theoremCode: 'AX-13..14',
    title: '层次化域嵌套树无环与标识唯一定理',
    leanSymbol: 'checkGroupHierarchyAcyclic_iff',
    theoremSymbol: 'checkGroupHierarchyAcyclic_iff',
    axiomClause: 'g.groupIds.Nodup ∧ FwdAcyclic (groupParentEdges g.groups)',
  },
  'inv-abstract-homomorphism': {
    theoremCode: 'AX-15',
    title: '抽象域前向流无环定理',
    leanSymbol: 'checkDomainEdgesAcyclic_iff',
    theoremSymbol: 'checkDomainEdgesAcyclic_iff',
    axiomClause: 'FwdAcyclic (domainFwdEdges g)',
  },
};

export interface ProofTraceViolationItem {
  key: string;
  theoremCode: string;
  title: string;
  leanSymbol: string;
  theoremSymbol: string;
  axiomClause: string;
  lineNumber: number;
  severity: 'error' | 'warning';
  diagnostics: GraphDiagnostic[];
  nodeIds: string[];
  edgeIds: string[];
  groupIds: string[];
}

export const LEAN_SYMBOL_LINE_RANGES: Record<string, {startLine: number; endLine: number}> = {
  checkNodeIdsUnique: {startLine: 1026, endLine: 1027},
  verifySpec_iff_valid: {startLine: 1372, endLine: 1417},
  checkSegIdsUnique: {startLine: 1029, endLine: 1030},
  checkColorUnique: {startLine: 1032, endLine: 1033},
  checkSegOriginsValid: {startLine: 1035, endLine: 1036},
  checkSegLensPos: {startLine: 1038, endLine: 1039},
  checkConcreteEdgesValid: {startLine: 1041, endLine: 1043},
  checkSinkNoOwn: {startLine: 1045, endLine: 1049},
  conservation: {startLine: 867, endLine: 876},
  checkSinkNoFwdOut: {startLine: 1051, endLine: 1055},
  connectEdgeExec_preserves_sinkNoFwdOut: {startLine: 940, endLine: 985},
  checkSourceNoFwdIn: {startLine: 1057, endLine: 1061},
  checkFwdAcyclic: {startLine: 1063, endLine: 1064},
  verifySpec_acyclic: {startLine: 1557, endLine: 1559},
  checkFilterRefsValid: {startLine: 1066, endLine: 1070},
  checkFilterNonEmpty: {startLine: 1072, endLine: 1078},
  reachFwdBool_iff_reachFwd: {startLine: 653, endLine: 657},
  checkGroupHierarchyAcyclic: {startLine: 1099, endLine: 1101},
  checkGroupHierarchyAcyclic_iff: {startLine: 1290, endLine: 1316},
  checkDomainEdgesAcyclic_iff: {startLine: 1345, endLine: 1370},
  feedback_keeps_phase1: {startLine: 773, endLine: 779},
  traceSegmentLifecycle: {startLine: 1013, endLine: 1016},
  trace_always_terminates: {startLine: 1018, endLine: 1020},
  edgeAllows: {startLine: 351, endLine: 354},
  connectEdgeExec: {startLine: 679, endLine: 685},
  connectEdgeExec_preserves_acyclic: {startLine: 717, endLine: 762},
  ownWeightExec: {startLine: 805, endLine: 808},
  ownWeightExec_eq_ownWeight: {startLine: 829, endLine: 842},
  weightAtExec_eq_weightAt: {startLine: 862, endLine: 865},
  canReachIn_iff: {startLine: 639, endLine: 648},
  domainFwdEdges: {startLine: 1103, endLine: 1106},
  ValidGraph: {startLine: 1137, endLine: 1159},
  visual_projection_never_collides: {startLine: 395, endLine: 404},
};

export function findLeanSymbolLineRangeInSpec(
  symbol: string,
  specText: string
): {startLine: number; endLine: number} {
  const lines = specText.split('\n');
  const declRe = new RegExp(
    `^(?:noncomputable\\s+)?(?:def|theorem|structure|inductive|abbrev)\\s+${symbol}\\b`
  );
  let startIdx = lines.findIndex((line) => declRe.test(line.trim()));

  if (startIdx === -1) {
    // Fallback: search field/token mention inside ValidGraph or verifySpec
    startIdx = lines.findIndex((line) => line.includes(symbol));
  }
  if (startIdx === -1) {
    startIdx = 0;
  }

  // Find end of declaration block (until blank line followed by next decl/comment header, max 45 lines)
  let endIdx = startIdx;
  const maxEnd = Math.min(lines.length - 1, startIdx + 45);
  for (let i = startIdx + 1; i <= maxEnd; i++) {
    const trimmed = lines[i].trim();
    if (
      i > startIdx &&
      /^(?:-- =+|noncomputable\s+|def\s+|theorem\s+|structure\s+|inductive\s+|abbrev\s+|#guard\b|#print\b)/.test(
        trimmed
      )
    ) {
      endIdx = i - 1;
      break;
    }
    endIdx = i;
  }
  while (endIdx > startIdx && lines[endIdx].trim() === '') {
    endIdx--;
  }

  return {startLine: startIdx + 1, endLine: endIdx + 1};
}

export function findLeanSymbolLineRange(
  symbol: string,
  specText?: string
): {startLine: number; endLine: number} {
  const cached = LEAN_SYMBOL_LINE_RANGES[symbol];
  if (cached) return cached;
  if (specText) return findLeanSymbolLineRangeInSpec(symbol, specText);
  return {startLine: 1, endLine: 1};
}

export function getLeanRefForDiagnostic(code: GraphDiagnostic['code']): LeanTheoremRef {
  return DIAG_CODE_TO_THEOREM[code];
}

export function getLeanRefForCheck(checkId: string): LeanTheoremRef | undefined {
  return INVARIANT_CHECK_TO_THEOREM[checkId];
}

/**
 * Extracts all formal theorems/axioms violated by the current diagram, grouped by theorem code,
 * plus fallback entries for failed InvariantCheck items that didn't emit a per-item diagnostic.
 */
export function buildProofTraceEntries(report: VerificationReport): {
  violated: ProofTraceViolationItem[];
  coreSpecAnchors: Array<LeanTheoremRef & {lineNumber: number; check?: InvariantCheck}>;
} {
  const errorDiagnostics = report.diagnostics.filter((d) => d.severity === 'error');
  const grouped = new Map<string, ProofTraceViolationItem>();

  for (const d of errorDiagnostics) {
    const ref = getLeanRefForDiagnostic(d.code);
    const key = `${ref.theoremCode}:${ref.leanSymbol}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.diagnostics.push(d);
      for (const nid of d.nodeIds) {
        if (!existing.nodeIds.includes(nid)) existing.nodeIds.push(nid);
      }
      for (const eid of d.edgeIds) {
        if (!existing.edgeIds.includes(eid)) existing.edgeIds.push(eid);
      }
      for (const gid of d.groupIds ?? []) {
        if (!existing.groupIds.includes(gid)) existing.groupIds.push(gid);
      }
    } else {
      const range = findLeanSymbolLineRange(ref.leanSymbol);
      grouped.set(key, {
        key,
        theoremCode: ref.theoremCode,
        title: ref.title,
        leanSymbol: ref.leanSymbol,
        theoremSymbol: ref.theoremSymbol,
        axiomClause: ref.axiomClause,
        lineNumber: range.startLine,
        severity: 'error',
        diagnostics: [d],
        nodeIds: [...d.nodeIds],
        edgeIds: [...d.edgeIds],
        groupIds: [...(d.groupIds ?? [])],
      });
    }
  }

  // Ensure any failed InvariantCheck without an explicit grouped entry is also surfaced
  for (const chk of report.checks) {
    if (chk.passed) continue;
    const ref = getLeanRefForCheck(chk.id);
    if (!ref) continue;
    const alreadyCovered = [...grouped.values()].some(
      (item) => item.leanSymbol === ref.leanSymbol || item.theoremSymbol === ref.theoremSymbol
    );
    if (!alreadyCovered) {
      const range = findLeanSymbolLineRange(ref.leanSymbol);
      grouped.set(`chk:${chk.id}`, {
        key: `chk:${chk.id}`,
        theoremCode: ref.theoremCode,
        title: ref.title,
        leanSymbol: ref.leanSymbol,
        theoremSymbol: ref.theoremSymbol,
        axiomClause: ref.axiomClause,
        lineNumber: range.startLine,
        severity: 'error',
        diagnostics: [],
        nodeIds: [],
        edgeIds: [],
        groupIds: [],
      });
    }
  }

  const coreSpecAnchors = report.checks
    .map((chk) => {
      const ref = getLeanRefForCheck(chk.id);
      if (!ref) return null;
      return {
        ...ref,
        lineNumber: findLeanSymbolLineRange(ref.leanSymbol).startLine,
        check: chk,
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  return {
    violated: [...grouped.values()],
    coreSpecAnchors,
  };
}

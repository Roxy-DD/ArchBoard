use arch_types::{
    ArchProjectDocument, GraphDiagnostic, InvariantCheck, NodeEvaluation, NodeRole,
    VerificationReport,
};
use petgraph::algo::tarjan_scc;
use petgraph::graph::DiGraph;
use std::collections::{BTreeMap, HashMap, HashSet};

pub fn verify_framework_invariants(doc: &ArchProjectDocument) -> VerificationReport {
    let mut diagnostics: Vec<GraphDiagnostic> = Vec::new();
    let mut checks: Vec<InvariantCheck> = Vec::new();

    // 1. Unique node IDs & lookup map
    let mut node_by_id: HashMap<&str, &arch_types::CanvasNode> = HashMap::new();
    let mut dup_node_ids: Vec<String> = Vec::new();
    for n in &doc.nodes {
        if node_by_id.insert(n.id.as_str(), n).is_some() {
            dup_node_ids.push(n.id.clone());
        }
    }
    checks.push(InvariantCheck {
        id: "node-ids-unique".into(),
        title: "节点 ID 唯一性 (AX-01)".into(),
        lean_theorem: "ValidGraph.nodeIdsUnique".into(),
        passed: dup_node_ids.is_empty(),
        detail: if dup_node_ids.is_empty() {
            format!("{} 个节点 ID 唯一", doc.nodes.len())
        } else {
            format!("发现重复节点 ID: {}", dup_node_ids.join(", "))
        },
    });
    for id in dup_node_ids {
        diagnostics.push(GraphDiagnostic {
            id: format!("err-dup-node-{}", id),
            severity: "error".into(),
            code: "ERR_DUPLICATE_NODE_ID".into(),
            title: "节点 ID 重复".into(),
            detail: format!("节点 ID \"{}\" 重复定义", id),
            node_ids: vec![id],
            edge_ids: vec![],
            segment_ids: vec![],
        });
    }

    // 2. Color uniqueness & Sink owns segment check
    let mut seen_colors: HashSet<String> = HashSet::new();
    let mut color_collisions = 0usize;
    let mut sink_own_violations = 0usize;

    for seg in &doc.segments {
        let key = seg.fill_color.to_lowercase();
        if !seen_colors.insert(key) {
            color_collisions += 1;
            diagnostics.push(GraphDiagnostic {
                id: format!("err-color-{}", seg.id),
                severity: "error".into(),
                code: "ERR_COLOR_COLLISION".into(),
                title: "信息段色码冲突".into(),
                detail: format!("字段 \"{}\" 与已有字段共享颜色 {}", seg.short_label, seg.fill_color),
                node_ids: vec![seg.origin_node_id.clone()],
                edge_ids: vec![],
                segment_ids: vec![seg.id.clone()],
            });
        }

        if let Some(origin) = node_by_id.get(seg.origin_node_id.as_str()) {
            if origin.role == NodeRole::Sink {
                sink_own_violations += 1;
                diagnostics.push(GraphDiagnostic {
                    id: format!("err-sink-own-{}", seg.id),
                    severity: "error".into(),
                    code: "ERR_SINK_OWNS_SEGMENT".into(),
                    title: "结束节点不得私自产生新字段".into(),
                    detail: format!("Sink 节点 \"{}\" 违法衍生字段 \"{}\"", origin.name, seg.short_label),
                    node_ids: vec![origin.id.clone()],
                    edge_ids: vec![],
                    segment_ids: vec![seg.id.clone()],
                });
            }
        }
    }

    checks.push(InvariantCheck {
        id: "color-injective".into(),
        title: "字段颜色单射唯一 (AX-03)".into(),
        lean_theorem: "ValidGraph.colorUnique".into(),
        passed: color_collisions == 0,
        detail: if color_collisions == 0 {
            format!("{} 个字段色码单射无冲突", doc.segments.len())
        } else {
            format!("存在 {} 处色码碰撞", color_collisions)
        },
    });

    checks.push(InvariantCheck {
        id: "sink-no-own-segments".into(),
        title: "结束节点零衍生公理 (AX-07)".into(),
        lean_theorem: "ValidGraph.sinkNoOwn".into(),
        passed: sink_own_violations == 0,
        detail: if sink_own_violations == 0 {
            "所有结束节点遵循信息守恒".into()
        } else {
            format!("{} 个字段违法起源于结束节点", sink_own_violations)
        },
    });

    // 3. Forward DAG SCC cycle check & role edge boundaries
    let mut graph = DiGraph::<&str, ()>::new();
    let mut idx_map: HashMap<&str, _> = HashMap::new();
    for n in &doc.nodes {
        let idx = graph.add_node(n.id.as_str());
        idx_map.insert(n.id.as_str(), idx);
    }

    let mut role_boundary_violations = 0usize;
    for e in &doc.edges {
        if e.is_abstract_domain_flow.unwrap_or(false) {
            continue;
        }
        let is_fb = e.is_feedback.unwrap_or(false);
        if !is_fb {
            if let (Some(&s_idx), Some(&t_idx)) =
                (idx_map.get(e.source_id.as_str()), idx_map.get(e.target_id.as_str()))
            {
                graph.add_edge(s_idx, t_idx, ());
            }
            if let Some(src) = node_by_id.get(e.source_id.as_str()) {
                if src.role == NodeRole::Sink {
                    role_boundary_violations += 1;
                    diagnostics.push(GraphDiagnostic {
                        id: format!("err-sink-emit-{}", e.id),
                        severity: "error".into(),
                        code: "ERR_SINK_EMITS_FORWARD".into(),
                        title: "结束节点禁止发出前向实线".into(),
                        detail: format!("边 {} 从结束节点 {} 发出前向连线", e.id, src.name),
                        node_ids: vec![src.id.clone()],
                        edge_ids: vec![e.id.clone()],
                        segment_ids: vec![],
                    });
                }
            }
            if let Some(dst) = node_by_id.get(e.target_id.as_str()) {
                if dst.role == NodeRole::Source {
                    role_boundary_violations += 1;
                    diagnostics.push(GraphDiagnostic {
                        id: format!("err-src-recv-{}", e.id),
                        severity: "error".into(),
                        code: "ERR_SOURCE_RECEIVES_FORWARD".into(),
                        title: "产生节点禁止接收前向输入".into(),
                        detail: format!("边 {} 将前向实线接入产生节点 {}", e.id, dst.name),
                        node_ids: vec![dst.id.clone()],
                        edge_ids: vec![e.id.clone()],
                        segment_ids: vec![],
                    });
                }
            }
        }
    }

    let sccs = tarjan_scc(&graph);
    let mut detected_cycles: Vec<Vec<String>> = Vec::new();
    for scc in sccs {
        if scc.len() > 1 {
            let cycle_ids: Vec<String> = scc.into_iter().map(|ix| graph[ix].to_string()).collect();
            detected_cycles.push(cycle_ids.clone());
            diagnostics.push(GraphDiagnostic {
                id: format!("err-fwd-cycle-{}", detected_cycles.len()),
                severity: "error".into(),
                code: "ERR_FORWARD_CYCLE".into(),
                title: "前向流存在非法环路".into(),
                detail: format!("检测到强连通环路: {}", cycle_ids.join(" -> ")),
                node_ids: cycle_ids,
                edge_ids: vec![],
                segment_ids: vec![],
            });
        }
    }

    checks.push(InvariantCheck {
        id: "forward-dag-acyclic".into(),
        title: "前向信息流严格无环 (AX-08)".into(),
        lean_theorem: "ValidGraph.fwdAcyclic".into(),
        passed: detected_cycles.is_empty(),
        detail: if detected_cycles.is_empty() {
            "所有前向实线拓扑构成合法 DAG".into()
        } else {
            format!("检测到 {} 组前向非法强连通环", detected_cycles.len())
        },
    });

    checks.push(InvariantCheck {
        id: "role-boundaries".into(),
        title: "起止角色流向边界 (T-05)".into(),
        lean_theorem: "ValidGraph.roleBoundaries".into(),
        passed: role_boundary_violations == 0,
        detail: if role_boundary_violations == 0 {
            "所有产生/结束节点遵循单向语义约束".into()
        } else {
            format!("{} 条前向边违反起止角色约束", role_boundary_violations)
        },
    });

    let mut node_evaluations = BTreeMap::new();
    for n in &doc.nodes {
        let own_segments: Vec<_> = doc
            .segments
            .iter()
            .filter(|s| s.origin_node_id == n.id)
            .cloned()
            .collect();
        let total_output_length: f64 = own_segments.iter().map(|s| s.length).sum();
        node_evaluations.insert(
            n.id.clone(),
            NodeEvaluation {
                node_id: n.id.clone(),
                own_segments,
                incoming_segments: vec![],
                total_output_length,
                formula: format!("{}", total_output_length),
                is_cycle_participant: false,
            },
        );
    }

    let has_errors = diagnostics.iter().any(|d| d.severity == "error");
    VerificationReport {
        all_passed: !has_errors && checks.iter().all(|c| c.passed),
        node_count: doc.nodes.len(),
        edge_count: doc.edges.len(),
        segment_count: doc.segments.len(),
        detected_cycles,
        checks,
        diagnostics,
        node_evaluations,
    }
}

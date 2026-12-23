use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NodeShape {
    Circle,
    Diamond,
    Square,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NodeRole {
    Source,
    Compute,
    Sink,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LabelSide {
    Left,
    Right,
    Top,
    Bottom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BarSide {
    Left,
    Right,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasPoint {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InfoSegment {
    pub id: String,
    pub origin_node_id: String,
    pub name: String,
    pub short_label: String,
    pub field_key: String,
    pub field_type: String,
    pub length: f64,
    pub fill_color: String,
    pub border_color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasNode {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub subtitle: Option<String>,
    pub shape: NodeShape,
    pub role: NodeRole,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub label_side: LabelSide,
    pub bar_side: BarSide,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasEdge {
    pub id: String,
    pub source_id: String,
    pub target_id: String,
    #[serde(default)]
    pub is_feedback: Option<bool>,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub blocked_segment_ids: Option<Vec<String>>,
    #[serde(default)]
    pub allowed_segment_ids: Option<Vec<String>>,
    #[serde(default)]
    pub control_points: Option<Vec<CanvasPoint>>,
    #[serde(default)]
    pub is_abstract_domain_flow: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasGroup {
    pub id: String,
    pub title: String,
    pub node_ids: Vec<String>,
    #[serde(default)]
    pub parent_group_id: Option<String>,
    #[serde(default)]
    pub collapsed: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoryStep {
    pub id: String,
    pub title: String,
    pub narrative: String,
    pub focus_node_ids: Vec<String>,
    #[serde(default)]
    pub focus_edge_ids: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchProjectDocument {
    #[serde(default)]
    pub schema: Option<String>,
    pub project_name: String,
    pub nodes: Vec<CanvasNode>,
    pub edges: Vec<CanvasEdge>,
    pub segments: Vec<InfoSegment>,
    pub groups: Vec<CanvasGroup>,
    #[serde(default)]
    pub stories: Option<Vec<StoryStep>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InvariantCheck {
    pub id: String,
    pub title: String,
    pub lean_theorem: String,
    pub passed: bool,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphDiagnostic {
    pub id: String,
    pub severity: String,
    pub code: String,
    pub title: String,
    pub detail: String,
    pub node_ids: Vec<String>,
    pub edge_ids: Vec<String>,
    pub segment_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeEvaluation {
    pub node_id: String,
    pub own_segments: Vec<InfoSegment>,
    pub incoming_segments: Vec<InfoSegment>,
    pub total_output_length: f64,
    pub formula: String,
    pub is_cycle_participant: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerificationReport {
    pub all_passed: bool,
    pub node_count: usize,
    pub edge_count: usize,
    pub segment_count: usize,
    pub detected_cycles: Vec<Vec<String>>,
    pub checks: Vec<InvariantCheck>,
    pub diagnostics: Vec<GraphDiagnostic>,
    pub node_evaluations: BTreeMap<String, NodeEvaluation>,
}

use arch_algebra::verify_framework_invariants;
use arch_routing::count_polyline_crossings;
use arch_types::{ArchProjectDocument, CanvasPoint};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn verify_invariants_json(input_json: &str) -> Result<String, JsValue> {
    let doc: ArchProjectDocument = serde_json::from_str(input_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid archboard/v2 JSON: {e}")))?;
    let report = verify_framework_invariants(&doc);
    serde_json::to_string(&report)
        .map_err(|e| JsValue::from_str(&format!("Failed to serialize report: {e}")))
}

#[wasm_bindgen]
pub fn count_edge_crossings_json(polylines_json: &str) -> Result<u32, JsValue> {
    let polylines: Vec<Vec<CanvasPoint>> = serde_json::from_str(polylines_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid polylines JSON: {e}")))?;
    Ok(count_polyline_crossings(&polylines) as u32)
}

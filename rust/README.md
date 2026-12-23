# ArchBoard Rust Workspace & WASM Core

This Cargo workspace implements the Rust side of `docs/MONOREPO_AND_RUST_ROADMAP.md`, aligned field-for-field with `archboard/v2` (`src/types/canvas.ts`) and `src/engine/rustBridge.ts`:

- `crates/arch-types`: Canonical `serde` schemas for `ArchProjectDocument`, `CanvasNode`, `CanvasEdge`, `InfoSegment`, `CanvasGroup`, `StoryStep`, and `VerificationReport`.
- `crates/arch-algebra`: `petgraph` Tarjan SCC cycle verifier and formal axiom checks (`verify_framework_invariants`).
- `crates/arch-routing`: `rstar` R-Tree spatial index & proper segment crossing counter.
- `crates/arch-wasm`: `wasm-bindgen` exports (`verify_invariants_json`, `count_edge_crossings_json`) consumed by `src/engine/rustBridge.ts`.

## Local / CI Build Commands

> Note: Ensure `cargo` and `wasm-pack` are installed locally or in CI before running.

```bash
cargo check --workspace
cargo test --workspace
wasm-pack build crates/arch-wasm --target web --out-dir ../../src/wasm-pkg
```

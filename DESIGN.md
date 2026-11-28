# ArchBoard Design Constitution (`DESIGN.md`)

> Dual-Theme Industrial Blueprint Workbench for Formal Information-Flow Architecture

## 1. Visual Identity & Blueprint Metaphor
ArchBoard pairs **technical drafting blueprint precision** with a **high-density engineering workbench**. Both themes feel like architectural CAD/schematic drafting sheets—never generic SaaS rounded cards or neon dashboards.

- **Light Mode — Engineering Drafting Paper (`浅色工程图纸`)**
  - Canvas Paper: `#F7F8FA`
  - Minor Blueprint Grid (`24px`): `#E5E9F0`
  - Major Coordinate Grid (`120px`): `#D2DAE6`
  - Structural Panels: `#FFFFFF` / `rgba(255, 255, 255, 0.94)` with `1px solid #CBD5E1`
  - Primary Drafting Ink: `#0F172A`
  - Secondary Muted Ink: `#475569`

- **Dark Mode — CAD Blueprint Slate (`深色蓝图工作台`)**
  - Canvas Slate: `#0B111A`
  - Minor Blueprint Grid (`24px`): `#131E2E`
  - Major Coordinate Grid (`120px`): `#1C2C42`
  - Structural Panels: `#111A27` / `rgba(17, 26, 39, 0.94)` with `1px solid #233248`
  - Primary Drafting Ink: `#E2E8F0`
  - Secondary Muted Ink: `#94A3B8`

## 2. Typography & Tabular Discipline
- **UI & Structural Labels**: `Plus Jakarta Sans`, PingFang SC / Microsoft YaHei
- **Keys, Formulas, Coordinates, Node IDs**: `JetBrains Mono` with `font-variant-numeric: tabular-nums`
- Single-line controls (`whitespace-nowrap shrink-0`) with `truncate` + Radix `Tooltip` for long industrial identifiers.

## 3. Strict 3-Shape & 4-Channel Visual Homomorphism
1. **Nodes**:
   - `○` Circle (`source`): Origin of uniquely colored fields/segments.
   - `◇` Diamond (`compute`): Aggregates upstream segments and optionally adds derived segments (`#9e3b2b` warm architectural rust frame).
   - `□` Square (`sink`): Boundary encapsulation with zero derivation (`#16a34a` emerald boundary frame).
2. **Orthogonal Edge Channels**:
   - **Stroke Pattern → Semantics**: Forward dataflow = **Solid** (`#0F172A` light / `#CBD5E1` dark); Feedback / self-loop = **Dashed `6 5`** (`#B45309` light / `#F59E0B` dark).
   - **Animated Particle → Active Trace**: Active forward edge = **Solid Bead** (`1.4s`); Active feedback edge = **Hollow Ring** (`2.1s`).

## 4. Industrial Scale & Anti-Clutter Rules
- **60-30-10 Budget**: 60% drafting canvas, 30% structural hairlines & sidebars, 10% focused semantic accent (`#2563EB` / `#38BDF8` or active segment hue).
- **Zero-Pill Discipline**: No rounded capsule tags for static metadata; use unboxed monospace separators (`·`, `/`).
- **3-Tier Semantic LOD**:
  - Macro (`zoom < 0.38`): Pure WebGL2 batched shapes, collapsed subsystem boxes, zero text clutter.
  - Meso (`0.38 <= zoom < 0.72`): WebGL2 shapes + compact bar previews + labels.
  - Micro (`zoom >= 0.72`): Mounted DOM interactive bars/tables only for visible nodes inside the viewport (`rbush` R-Tree culled).

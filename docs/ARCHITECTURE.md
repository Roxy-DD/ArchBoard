# ArchBoard 系统架构与核心引擎指南

本文档描述 ArchBoard 当前代码库的模块分层、严格的无头计算（Pure TypeScript）与浏览器渲染（DOM / Canvas2D / PixiJS）隔离边界、形式化验证管线，以及导出/实时画布的拓扑排布与连线避让机制。

---

## 1. 模块规模与有向无环依赖（DAG）

当前核心逻辑集中在 `src/engine/`、`src/formal/` 与 `src/types/`（纯 TypeScript 代码量约 1.3 万行，已验证零循环依赖）：

```text
                ┌──────────────────────────┐
                │     src/types/canvas     │  领域模型 / 26 诊断码 / archboard/v2
                └────────────┬─────────────┘
                             │
              ┌──────────────┴──────────────┐
              ▼                             ▼
   ┌─────────────────────┐       ┌──────────────────────┐
   │ src/formal/         │       │ engine/visualFootprint│  几何常量 / 视觉包络
   │ lean4Spec & Refs    │       └──────────┬───────────┘
   └──────────┬──────────┘                  │
              │                             ▼
              │                  ┌──────────────────────┐
              │                  │ engine/infoFlowAlgebra│  代数求值 / 10项不变式 / 追踪
              │                  └──────────┬───────────┘
              │                             │
              │              ┌──────────────┼──────────────┐
              │              ▼              ▼              ▼
              │    ┌─────────────┐  ┌─────────────┐  ┌────────────┐
              │    │edgeGeometry │  │ traceLayout │  │ elkLayout  │
              │    └──────┬──────┘  └─────────────┘  └─────┬──────┘
              │           │                                │
              └───────────┼────────────────┐               │
                          ▼                ▼               ▼
                   ┌────────────────────────────────────────────┐
                   │ engine/codeExport.ts  (SVG/TS/Mermaid/MD)  │
                   └──────────────────────┬─────────────────────┘
                                          │
          ┌───────────────────────────────┴───────────────────────────────┐
          ▼ (Pure Node / MCP / API)                                       ▼ (Browser Only)
┌───────────────────┐                                     ┌─────────────────────────────────┐
│ engine/headless.ts│                                     │ engine/pngExport.ts (Canvas2D)  │
│ (Zero DOM / Safe) │                                     │ engine/workerClient.ts (Worker) │
└───────────────────┘                                     │ store/* & components/* (PixiJS) │
                                                          └─────────────────────────────────┘
```

### 1.1 Pure-Headless vs Browser-Only 隔离边界

| 模块路径 | 运行环境 | 浏览器全局变量 | 职责定位 |
| :--- | :--- | :--- | :--- |
| `src/types/canvas.ts` | Pure TS | 无 | 核心图元、诊断码、报告与 `ArchProjectDocument` 定义 |
| `src/formal/lean4Spec.ts` & `leanTheoremRefs.ts` | Pure TS | 无 | Lean 4 源码文本与 `AX-01..15` / `T-01..16` 映射 |
| `src/engine/infoFlowAlgebra.ts` | Pure TS | 无 | 前向可达、体量守恒、环路探测、无状态边修复 |
| `src/engine/visualFootprint.ts` | Pure TS | 无 | 节点主体 + 比例条形 + 完整字段表的外接矩形估算 |
| `src/engine/edgeGeometry.ts` | Pure TS | 无 | 锚点计算、三阶贝塞尔/正交路由、3-Pass 避让、标签避让 |
| `src/engine/elkLayout.ts` & `traceLayout.ts` | Pure TS | 无 | ELK 分层布局、保序导出重排与单链聚焦重排 |
| `src/engine/codeExport.ts` | Pure TS | 无 | `generateBlueprintSvg` / `generateTypeScriptArchitectureCode` / `generateMermaidC4Code` / `generateAuditMarkdown` |
| `src/engine/headless.ts` | Pure TS | 无 | **MCP / REST / CLI 统一无头入口**与 JSON 解析管线 |
| `src/engine/pngExport.ts` | Browser | `document.createElement('canvas')`, `Blob` | 复用 `codeExport` 的场景模型与标签避让算法进行 2x–8x PNG 光栅化 |
| `src/engine/workerClient.ts` | Hybrid | `window`, `Worker`（带 Node 回退） | 在浏览器内卸载计算到 `graphCompute.worker.ts`，Node 下自动回退主线程同步/异步调用 |
| `src/store/idbPersistence.ts` | Browser | `window`, `indexedDB` | 客户端工作区自动持久化 |
| `src/components/*` | Browser | React 19, PixiJS v8, DOM | LOD 混合画布渲染（`BlueprintHybridCanvas.tsx`）与工作台 UI |

> **关键重构成果**：`renderBlueprintPngBlob` 已从 `codeExport.ts` 剥离至 `pngExport.ts`，`applyDiagnosticEdgeFix` 已从 `useArchStore.ts` 下沉至 `infoFlowAlgebra.ts`，且 SVG 与 PNG 导出共享 `prepareSceneSampledEdges` 与 `resolveSceneEdgeLabels`，确保双端标注防重叠与拦截计数徽标 100% 一致。

---

## 2. 形式化不变式与 Lean 4 规范映射

`verifyFrameworkInvariants` 在运行时校验 10 项核心不变式，并与 `src/formal/lean4Spec.ts`（`InfoFlowCompleteSpec.lean`）中的 15 条公理及 16 条定理保持语义对齐：

| 运行时 Check ID | 对应 Lean 4 符号 | 核心语义约束 | 关联错误/警告诊断码 |
| :--- | :--- | :--- | :--- |
| `inv-structural-ids` | `ValidGraph` / `verifySpec_iff_valid` (`AX-01..06`, `T-15`) | 节点/段 ID 唯一、段起源有效、体量 `> 0`、具象边端点有效 | `ERR_DUPLICATE_NODE_ID`, `ERR_DUPLICATE_SEGMENT_ID`, `ERR_DANGLING_SEGMENT_ORIGIN`, `ERR_INVALID_SEGMENT_LENGTH`, `ERR_DANGLING_EDGE` |
| `inv-color-unique` | `checkColorUnique` (`AX-03`, `T-15`) | 信息段 `fillColor` 单射唯一，禁止视觉混淆 | `ERR_COLOR_COLLISION` |
| `inv-forward-dag` | `verifySpec_acyclic` (`AX-10`, `T-16`) | 前向实线子图严格无环（DAG） | `ERR_FORWARD_CYCLE`, `WARN_FEEDBACK_CYCLE` |
| `inv-sink-zero` | `checkSourceNoFwdIn` / `conservation` (`AX-07..09`, `T-05`) | `□` 零衍生/零前向出；`○` 零前向入 | `ERR_SINK_OWNS_SEGMENT`, `ERR_SINK_EMITS_FORWARD`, `ERR_SOURCE_RECEIVES_FORWARD` |
| `inv-filter-routing` | `checkFilterNonEmpty` / `reachFwdBool_iff_reachFwd` (`AX-11..12`, `T-07`) | 边过滤拦截引用合法，且具备上游输入的边不能被彻底阻断 | `ERR_FILTER_DEAD_REF`, `ERR_FILTER_EMPTY_PAYLOAD`, `WARN_FILTER_BLOCKS_ALL` |
| `inv-conservation` | `conservation` / `weightAtExec_eq_weightAt` (`T-10..T-13`) | `totalOutputLength = ownWeight + incomingWeight` 且可审计 | `WARN_EMPTY_SOURCE`, `WARN_EMPTY_SINK` |
| `inv-termination` | `trace_always_terminates` (`T-14`) | 全生命周期追踪状态机在 `|V|` 步内必然停机 | `WARN_UNCONSUMED_SEGMENT`, `WARN_ORPHAN_NODE`, `WARN_DEAD_END_NODE` |
| `inv-visual-homomorphism` | `projectVisualEdge` | 前向实线/实心珠 vs 反馈虚线/空心环语义同态投影 | — |
| `inv-domain-hierarchy` | `checkGroupHierarchyAcyclic_iff` (`AX-13..14`, `T-15`) | `groupIds` 唯一且嵌套子域 `parentGroupId` 严格成树无环 | `ERR_DUPLICATE_GROUP_ID`, `ERR_GROUP_CYCLE`, `WARN_GROUP_SIBLING_OVERLAP`, `WARN_GROUP_FOREIGN_INTRUSION` |
| `inv-abstract-homomorphism` | `checkDomainEdgesAcyclic_iff` (`AX-15`) | `isAbstractDomainFlow` 抽象域前向流保持 DAG 约束 | `ERR_DOMAIN_EDGE_CYCLE`, `WARN_ABSTRACT_DOMAIN_UNREFINED` |

### 2.1 大规模图计算保护阈值（JS 引擎）

为避免 1,500–10,000+ 节点图在浏览器主线程卡顿，当前 JS 实现存在以下降级保护：
- **`infoFlowAlgebra.ts`**：
  - `segments.length > 400 || nodes.length > 400` 时，跳过全量逐段生命周期扫描（`WARN_UNCONSUMED_SEGMENT`）。
  - `groups.length > 200` 时，跳过同级域重叠扫描；`nodes.length > 400` 时，跳过外部节点越界入侵扫描。
- **`elkLayout.ts`**：
  - `nodes.length > 1500` 时，自动跳过 ELK Sugiyama 交叉最小化，切换为 `O(V + E)` `computeFastTopologicalLayout`。
- **`edgeGeometry.ts`**：
  - `exportNodes.length > 1500` 时，`prepareExportEdgesWithMinimalClearance` 仅做端点平移而跳过障碍检测。

> 在迁移至 Rust 后端（见 `MONOREPO_AND_RUST_ROADMAP.md`）后，上述阈值可大幅提升或彻底移除。

---

## 3. 排版、连线避让与标签防遮挡管线

ArchBoard 在**实时画布**与**高清蓝图导出（SVG / PNG）**中采用多阶段耦合算法：

1. **视觉包络预估 (`visualFootprint.ts`)**：
   - `computeAllNodeFootprints` 先于排版计算每个节点在 `bars` / `table` / `both` 模式下的左右/上下真实占用矩形（含节点本体 + 标签 + 比例条 / 完整数据表）。
2. **层级与保序布局 (`elkLayout.ts`)**：
   - `computeElkLayout`：利用 `elkjs` 对嵌套域与节点进行自上而下的拓扑分层、同层顺序交叉最小化（Crossing Minimization）并注入 `barSide` / `labelSide` 推荐。
   - `computeOrderPreservingExportLayout`：导出前展开 `both` 模式大型数据表时，保留用户当前画布的水平/垂直相对秩序，仅作最小化间距扩张并同步消除域边界交叠。
   - `autoChooseNodeBarSides`：根据进出边扇入扇出角度，将条形图与数据表推向连线稀疏一侧。
3. **3-Pass 导出连线避让 (`prepareExportEdgesWithMinimalClearance` in `edgeGeometry.ts`)**：
   - **Pass 1**：按节点位移向量比例平移已有用户手调控制点，完全保留未碰撞的高质量走线。
   - **Pass 2**：对直接穿透节点核心或展开数据表的连线，从左/右最近走廊提取单调局部避让路径点，避免发卡弯与并行贴合假交叉。
   - **Pass 3**：基于交叉计数与节点核心距进行多端口/锚角微调搜索，在不引入自交的前提下最小化全局拓扑交叉。
4. **标签防遮挡 (`resolveNonOverlappingEdgeLabels` + `buildDomainHeaderRects`)**：
   - 将展开域标题栏、节点主体+附件包络、折叠域胶囊纳入硬障碍矩形集，沿曲线 `t ∈ [0.22, 0.78]` 多候选位与法向偏移搜索，确保边标注与拦截徽标（如 `拦截:1`）既不压字、也不与域标题或邻近边文字叠加。

---

## 4. 前端混合画布渲染管线

`src/components/canvas/BlueprintHybridCanvas.tsx` 采用 **PixiJS v8 + React DOM 双层混合架构** 配合 `rbush` 空间索引实现 60fps 交互：
- **PixiJS WebGL2/Canvas 底层**：负责无限图纸网格、嵌套域虚线框、带 Halo Casing 的平滑/正交边、流动粒子（实心珠 / 空心环）与节点基础图元。
- **React DOM / HTML LOD 覆盖层 (`BlueprintNodeAttachment.tsx`)**：依据缩放级别切换宏观简略视图与中观/微观可交互节点附件（比例色块、展开数据表），保证文字与表格边框像素级锐利。
- **状态管理 (`src/store/useArchStore.ts`)**：结合 `zustand` 与 `zundo` 提供撤销/重做时间旅行，边缘修改与拓扑校验经由 `workerClient.ts` 异步推送至 `graphCompute.worker.ts`。

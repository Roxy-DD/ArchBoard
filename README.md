# ArchBoard — 架构与项目分析白板

ArchBoard 是一个面向软件架构、数据流代数、系统边界审计与教学演示的工程级可视化建模工作台。项目将**“三态节点 × 四维流通道”图形代数**与 **Lean 4 形式化规范**结合，支持从 10 节点教学案例到 10,000+ 节点超大规模拓扑的实时验证、无交叉路由排布以及多格式无头导出（SVG / PNG / TypeScript / Mermaid C4 / Audit Markdown）。

---

## 1. 核心设计语法：3 态节点 × 4 维流通道

| 维度 | 符号 / 规则 | 语义约束与物理含义 |
| :--- | :--- | :--- |
| **产生节点 (`source`)** | `○` 圆形 | 信息段（`InfoSegment`）诞生地，禁止接收前向实线输入 (`AX-09`)。 |
| **计算节点 (`compute`)** | `◇` 菱形 | 汇总上游引入字段并可派生自有字段（红棕复合框 `C_FRAME_COLOR`）。 |
| **结束节点 (`sink`)** | `□` 方形 | 终态封装/持久化边界，禁止自有字段 (`AX-07`) 与前向实线输出 (`AX-08`)，体量严格守恒 (`T-13`)。 |
| **前向实线 (`forward_solid`)** | 实线 + 实心珠 | 有向无环（DAG）主流传输；通过 `blockedSegmentIds` 支持字段级拦截过滤。 |
| **反馈虚线 (`feedback_dashed`)** | 虚线 + 空心环 | 状态反馈/归还/熔断回环；可成环但不参与前向体量累加 (`T-06`)。 |
| **比例色块 (`bars`)** | 等比例条形 | 按 `length`（体量/字节数）按比例绘制，保留色码单射唯一性 (`AX-03`)。 |
| **展开数据表 (`table`)** | 结构化字段表 | 展开 `fieldKey · fieldType · origin · length`，导出支持 `bars` / `table` / `both` 三态。 |

---

## 2. 快速开始

```bash
# 安装依赖
npm install

# 启动本地开发服务（端口 3000）
npm run dev

# 运行全量单元测试（包含代数验证、布局路由、Schema 校验、无头引擎与 Golden 回归）
npm test

# TypeScript 类型检查
npm run lint

# Monorepo 全包类型检查
npm run turbo:lint

# 校验 Golden 视觉与 IR 回归集
npm run verify:golden

# 生产构建
npm run build
```

---

## 3. 内置模板与教学案例

| 模板 ID | 入口函数 / 位置 | 说明 |
| :--- | :--- | :--- |
| `c4-enterprise-clean` | `createC4EnterpriseCleanProject` (`src/data/c4SampleProject.ts`) | 零报错企业级 C4 分层电商与实时风控微服务架构（4 个 L1 域嵌套 7 个 L2 子域） |
| `c4-ecommerce-faulty` | `createC4EcommerceFaultyProject` (`src/data/c4SampleProject.ts`) | 故意埋设前向环路、跨边界回流与死拦截引用的教学排错模板（支持一键自愈） |
| `rust-ownership-memory` | `createRustOwnershipProject` (`src/data/rustOwnershipProject.ts`) | **Rust 所有权、栈与堆存取教学案例**：对比 `i32/bool Copy` 栈直取、`String` 胖指针解引用、`Move` 拦截失效、`&T` 借用归还与 `Heap Free` 唯一析构 |
| `base` / `multi-cycle` | `GRAPH_PRESETS` (`src/data/presets.ts`) | 极简 `A·B→C→D` 代数演示与多反馈环路拓扑 |
| `industrial-10k` | `generateIndustrial10kPreset` (`src/data/presets.ts`) | 10,000+ 节点超大规模拓扑压测生成器（触发 `O(V+E)` 线性布局与空间索引降级保护） |

---

## 4. 目录总览

```text
src/
├── types/canvas.ts                  # 核心领域模型、诊断码 (26) 与 archboard/v2 文档契约
├── formal/
│   ├── lean4Spec.ts                 # 内嵌 Lean 4 完整形式化规范 (InfoFlowCompleteSpec.lean)
│   └── leanTheoremRefs.ts           # 诊断码 / 10 项不变式与 Lean 公理/定理 (AX-01..15, T-01..16) 双向映射
├── engine/                          # 核心计算引擎（无头纯 TS 与浏览器适配严格隔离）
│   ├── headless.ts                  # ★ Node/MCP/API 无头总入口（零 DOM / 零浏览器全局依赖）
│   ├── projectSchema.ts             # Zod v4 运行时 Schema 校验（archboard/v2 与旧版兼容）
│   ├── infoFlowAlgebra.ts           # 代数求值、10 项不变式检验、生命周期追踪、无状态修复函数
│   ├── visualFootprint.ts           # 节点/色块/表格外接视觉包络计算与常量规范
│   ├── edgeGeometry.ts              # 统一导出入口（聚合 geometry/ 下拆分模块）
│   ├── geometry/                    # 拆分后的几何原语、贝塞尔/正交路由、避让与标签布局模块
│   ├── sceneIr.ts                   # 纯数据渲染中间表示（Scene IR）
│   ├── elkLayout.ts                 # ELK 层次化布局、保序导出重排与 >1500 节点线性降级
│   ├── traceLayout.ts               # 单字段/复合溯源主干拉直与侧边自动避让投影
│   ├── codeExport.ts                # 纯文本/SVG/TS/Mermaid/Audit Markdown 生成器（无 DOM）
│   ├── pngExport.ts                 # 浏览器 Canvas2D 离屏 2x–8x PNG 光栅化（DOM 隔离）
│   ├── rustBridge.ts                # Rust WASM 迁移骨架调度器（当前默认走纯 TS 实现）
│   ├── workerClient.ts              # WebWorker 异步桥接（受限或无 Worker 环境自动降级纯 TS）
│   └── __tests__/                   # Vitest 单元测试套件（代数 / 路由 / Schema / IR 回归 / MCP）
├── data/                            # 内置 C4、Rust 所有权与工业级预设生成器
├── hooks/                           # useDialogA11y 等可复用交互与无障碍 Hook
├── store/                           # Zustand + Zundo 时光机状态管理与 IndexedDB 持久化
├── workers/                         # graphCompute.worker.ts 后台验证与 ELK 线程
└── components/                      # PixiJS + React 混合 LOD 画布、检查器、诊断抽屉、Story 导览、ErrorBoundary 与导出模态框
packages/                            # Turborepo 工作区拆包（engine-core / formal-spec / schema / mcp-server）
fixtures/                            # Golden 视觉与 IR 回归测试基准集
rust/                                # Rust 后端迁移骨架（Cargo workspace）
docs/
├── ARCHITECTURE.md                  # 架构分层、依赖 DAG、纯 TS/DOM 边界、形式化与排布管线
├── MCP_AND_API_SPEC.md              # archboard/v2 Schema、无头 API、MCP Tools/Resources 与 REST 契约
└── MONOREPO_AND_RUST_ROADMAP.md     # Turborepo 拆包方案与 Rust 后端迁移路线图（含热路径基准）
```

---

## 5. 深入文档

- **[架构设计与引擎实现 (`docs/ARCHITECTURE.md`)](./docs/ARCHITECTURE.md)**：模块分层、DOM 隔离边界、10 项形式化不变式映射、ELK 保序重排及 3-Pass 连线与文字避让管线。
- **[MCP 工具与 API 接口规范 (`docs/MCP_AND_API_SPEC.md`)](./docs/MCP_AND_API_SPEC.md)**：面向 MCP Server / AI Agent / REST 服务的 `archboard/v2` JSON Schema、无头函数签名及协议契约。
- **[Monorepo 与 Rust 后端迁移路线图 (`docs/MONOREPO_AND_RUST_ROADMAP.md`)](./docs/MONOREPO_AND_RUST_ROADMAP.md)**：Turborepo 工作区拆分、Rust Crates 设计（`axum` / `rmcp` / `resvg`）与双端回归基准策略。

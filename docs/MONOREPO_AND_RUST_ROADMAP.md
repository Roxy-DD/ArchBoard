# Monorepo (Turborepo) 拆包与 Rust 后端迁移路线图

本文档为 ArchBoard 向 **Turborepo 多包工程**、**独立 MCP/HTTP API 服务** 与 **Rust 高性能核心后端** 演进的落地指南，拆包边界与当前代码库现状保持严格一致。

---

## 1. Turborepo 工作区拆包设计

建议采用 `pnpm` 或 `bun` workspaces + `turbo.json` 管理依赖有向无环图，将现有单仓 `src/` 拆分为职责正交的内部包与应用：

```text
archboard/
├── turbo.json
├── package.json
├── packages/
│   ├── schema/          # ← src/types/canvas.ts (零外部依赖，archboard/v2 契约)
│   ├── formal-spec/     # ← src/formal/lean4Spec.ts + leanTheoremRefs.ts + 未来 Lake 编译校验
│   ├── core-algebra/    # ← src/engine/infoFlowAlgebra.ts + visualFootprint.ts + headless JSON 解析
│   ├── core-layout/     # ← src/engine/elkLayout.ts + traceLayout.ts + edgeGeometry.ts
│   ├── core-export/     # ← src/engine/codeExport.ts (纯 SVG/TS/Mermaid/MD) + templates (src/data/*)
│   └── mcp-server/      # ← 基于 @modelcontextprotocol/sdk 暴露 headless.ts 为 stdio/SSE MCP Server
└── apps/
    ├── web/             # ← Vite + React 19 + PixiJS v8 + Zustand + pngExport.ts + Worker
    └── api/             # ← 无头 HTTP API（初期 Node/Fastify 调 core-*，后续切至 Rust Axum）
```

### 1.1 `turbo.json` 任务编排草案

```json
{
  "$schema": "https://turbo.build/schema.json",
  "tasks": {
    "build": {
      "dependsOn": ["^build"],
      "outputs": ["dist/**", "target/release/**"]
    },
    "lint": {
      "dependsOn": ["^build"]
    },
    "test": {
      "dependsOn": ["^build"]
    },
    "dev": {
      "cache": false,
      "persistent": true
    }
  }
}
```

### 1.2 拆包前现状检查清单（当前已完成/待办）

- [x] **无头内核零 DOM 隔离**：`codeExport.ts` 已剥离 Canvas2D 代码至 `pngExport.ts`；`applyDiagnosticEdgeFix` 已归位 `infoFlowAlgebra.ts`；`src/engine/headless.ts` 已就绪。
- [x] **核心包之间零循环依赖**：`schema -> formal-spec -> core-algebra -> core-layout -> core-export` 严格单向。
- [ ] **工程元信息规范**：当前根 `package.json` 的 `"name"` 仍为 `"react-example"`，拆包时可重命名为 `"@archboard/web"`（注：保留 AI Studio `metadata.json` 不变）。
- [ ] **Lockfile 统一**：当前目录存在 `bun.lock`，迁移 Turborepo 时建议统一包管理器（`pnpm-workspace.yaml` 或 `bun` workspaces）。

---

## 2. 后端 Rust 化规划（Workspace Crates）

当图规模突破数千节点、或需要在服务器端无浏览器环境渲染高分辨率 PNG 与运行密集型防交叉搜索时，TypeScript 引擎存在明显瓶颈：
1. `elkjs` 打包体积大，在 JS 单线程下超过 `1500` 节点被迫降级为简单线性分层；
2. `edgeGeometry.ts`（4,441 行）中的多候选平滑/正交避让及 3-Pass 交叉最小化计算密集；
3. `infoFlowAlgebra.ts` 在 `> 400` 节点/字段时会跳过全量生命周期扫描与域入侵检测；
4. Node 环境缺乏原生 `Canvas2D`，难以输出 2x–8x 位图 PNG。

### 2.1 Rust Workspace 目录映射

```text
rust/
├── Cargo.toml
└── crates/
    ├── arch-types/      # serde 强类型结构体：ArchProjectDocument, CanvasNode, CanvasEdge, VerificationReport
    ├── arch-algebra/    # petgraph / 邻接矩阵并行求值：10 项不变式、Tarjan SCC 环探测、生命周期追踪
    ├── arch-routing/    # 视觉包络计算、分层 Sugiyama 排布、rstar(R-Tree) 障碍碰撞、Pass1-3 避让与标签布局
    ├── arch-svg/        # SVG 字符串生成 + resvg/tiny-skia 服务端 2x-8x 无头 PNG 光栅化（替代浏览器 Canvas2D）
    ├── arch-wasm/       # (可选) wasm-bindgen 编译核心代数与避让供前端 WebWorker 加速
    └── arch-server/     # axum (REST API) + rmcp (MCP Server stdio/Streamable HTTP)
```

### 2.2 模块热点与 Rust 替代收益分析

| 目标模块 | 当前 TS 瓶颈与妥协阈值 | Rust 选型与预期收益 |
| :--- | :--- | :--- |
| **`arch-algebra`** (`infoFlowAlgebra.ts`) | `> 400` 节点/段跳过全量追踪与入侵扫描 | 基于 `petgraph` + `rayon` 并行 BFS/DFS，移除 400 节点跳过上限，10,000 节点全量检查降至 `< 30 ms` |
| **`arch-routing`** (`elkLayout.ts` + `edgeGeometry.ts`) | `elkjs` 内存占用高；`> 1500` 节点跳过避让搜索 | 自研轻量 Sugiyama + `rstar` R-Tree 空间检索，支持万级拓扑避让与多核并行 3-Pass 交叉搜索 |
| **`arch-svg`** (`codeExport.ts` + `pngExport.ts`) | 浏览器外无法生成 2x–8x 位图 PNG | 服务端一次生成标准 SVG，直接用 `resvg` + `tiny-skia` 渲染 4x–8x 无头 PNG，彻底免除 Headless Chromium |
| **`arch-server`** | 前端与本地 CLI 无法统一调度 | `axum` 暴露 `/api/v1/*` REST 接口，`rmcp` 原生暴露 `arch_*` MCP 工具，与前端共享 `archboard/v2` JSON |

---

## 3. 分阶段演进路径与一致性保障

### 阶段一：Node Headless + MCP MVP（立即可行）
- 直接在 Node/Bun 进程导入 `src/engine/headless.ts`，配合 `@modelcontextprotocol/sdk` 启动本地 stdio MCP Server。
- 用例覆盖率基线：继续扩充 `src/engine/__tests__/headless.test.ts` 与 `layoutAndRouting.test.ts`。

### 阶段二：Turborepo 单体拆包
- 将 `src/types`、`src/formal`、`src/engine` 抽取至 `packages/*`，`apps/web` 与 `apps/api` 通过工作区协议引用。
- 引入 **Golden Fixtures** 目录（包含 `c4-enterprise-clean`、`c4-ecommerce-faulty`、`rust-ownership-memory` 的输入 JSON 与期望 `VerificationReport` / SVG 几何锚点快照）。

### 阶段三：Rust 核心替换（Shadow Verification 模式）
1. 先实现 `arch-types` 与 `arch-algebra`，在 CI 中对比 TS `verifyFrameworkInvariants` 与 Rust `arch_algebra::verify` 对全部 Golden Fixtures 的 `allPassed`、26 类 `diagnostics` 与 `nodeEvaluations` 字段级一致性（Zero Diff）。
2. 替换 `arch-svg` + `resvg` 实现服务端 `/api/v1/export/png`，替代高成本的无头浏览器截图。
3. 最后迁移 `arch-routing` 并通过 `arch-wasm` 反哺浏览器前端 WebWorker，实现前后端 **同一份 Rust 核心、双端零漂移**。

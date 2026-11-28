# ArchBoard MCP 与 API 接口规范

本文档定义 ArchBoard 面向 **Model Context Protocol (MCP)**、**AI Agent 自动化编排** 与 **无状态 HTTP REST / RPC 后端** 的数据契约、纯 TypeScript 无头入口 API、MCP Tools / Resources 规范以及服务端接口草案。

> 对应无头入口：`src/engine/headless.ts`（零 DOM、零 `window`/`document`、零 React/Pixi 依赖）。

---

## 1. 标准文档契约：`archboard/v2`

由 `ArchProjectDocument` (`src/types/canvas.ts`) 定义，可经 `parseArchProjectJson` / `serializeArchProjectJson` 校验与序列化：

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "ArchProjectDocument",
  "type": "object",
  "required": ["projectName", "nodes", "edges", "segments", "groups"],
  "properties": {
    "schema": { "const": "archboard/v2" },
    "projectName": { "type": "string", "minLength": 1 },
    "exportedAt": { "type": "string", "format": "date-time" },
    "nodes": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["id", "name", "shape", "role", "x", "y", "width", "height", "labelSide", "barSide"],
        "properties": {
          "id": { "type": "string" },
          "name": { "type": "string" },
          "subtitle": { "type": "string" },
          "shape": { "enum": ["circle", "diamond", "square"] },
          "role": { "enum": ["source", "compute", "sink"] },
          "x": { "type": "number" },
          "y": { "type": "number" },
          "width": { "type": "number" },
          "height": { "type": "number" },
          "labelSide": { "enum": ["left", "right", "top", "bottom"] },
          "barSide": { "enum": ["left", "right"] }
        }
      }
    },
    "edges": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["id", "sourceId", "targetId"],
        "properties": {
          "id": { "type": "string" },
          "sourceId": { "type": "string" },
          "targetId": { "type": "string" },
          "isFeedback": { "type": "boolean" },
          "isAbstractDomainFlow": { "type": "boolean" },
          "label": { "type": "string" },
          "blockedSegmentIds": { "type": "array", "items": { "type": "string" } },
          "allowedSegmentIds": { "type": "array", "items": { "type": "string" } },
          "controlPoints": {
            "type": "array",
            "items": {
              "type": "object",
              "required": ["x", "y"],
              "properties": { "x": { "type": "number" }, "y": { "type": "number" } }
            }
          },
          "sourceAnchorAngle": { "type": "number" },
          "targetAnchorAngle": { "type": "number" }
        }
      }
    },
    "segments": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["id", "originNodeId", "name", "shortLabel", "fieldKey", "fieldType", "length", "fillColor", "borderColor"],
        "properties": {
          "id": { "type": "string" },
          "originNodeId": { "type": "string" },
          "name": { "type": "string" },
          "shortLabel": { "type": "string" },
          "fieldKey": { "type": "string" },
          "fieldType": { "type": "string" },
          "length": { "type": "number", "exclusiveMinimum": 0 },
          "fillColor": { "type": "string" },
          "borderColor": { "type": "string" }
        }
      }
    },
    "groups": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["id", "title", "nodeIds"],
        "properties": {
          "id": { "type": "string" },
          "title": { "type": "string" },
          "nodeIds": { "type": "array", "items": { "type": "string" } },
          "parentGroupId": { "type": ["string", "null"] },
          "collapsed": { "type": "boolean" },
          "x": { "type": "number" },
          "y": { "type": "number" },
          "width": { "type": "number" },
          "height": { "type": "number" }
        }
      }
    }
  }
}
```

---

## 2. 无头 TypeScript 核心 API (`src/engine/headless.ts`)

Node MCP Server、CLI 工具或测试脚本应仅导入 `src/engine/headless.ts`：

```ts
import {
  parseArchProjectJson,
  serializeArchProjectJson,
  verifyFrameworkInvariants,
  applyDiagnosticEdgeFix,
  traceSegmentLifecycle,
  traceCompositeProvenance,
  computeElkLayout,
  computeOrderPreservingExportLayout,
  applyLayoutOverridesToNodes,
  runHeadlessExportPipeline,
  getDiagnosticTheoremRef,
  createRustOwnershipProject,
} from './src/engine/headless';
```

### 主要无状态导出函数

| 函数 | 签名摘要 | 返回结果 |
| :--- | :--- | :--- |
| `parseArchProjectJson` | `(raw: string) => { ok: true; doc } \| { ok: false; error }` | 结构验证并归一化为 `archboard/v2` 文档 |
| `serializeArchProjectJson` | `(doc: ArchProjectDocument, pretty?: boolean) => string` | 标准格式化 JSON 文本 |
| `verifyFrameworkInvariants` | `(nodes, edges, segments, groups?, displayMode?) => VerificationReport` | 10 项形式化不变式 + 26 类诊断 + 节点代数求值 |
| `applyDiagnosticEdgeFix` | `(edges, kind: DiagnosticFixKind, edgeId) => CanvasEdge[]` | 无状态边修复（转反馈虚线 / 删边 / 清空拦截器） |
| `traceSegmentLifecycle` | `(segmentId, nodes, edges, segments) => LifecycleTrace \| null` | 单信息段诞生、流转、周期重入与消亡追踪 |
| `traceCompositeProvenance` | `(sinkNodeId, nodes, edges, segments) => CompositeProvenanceTrace \| null` | `□` 终态节点全量上游数据血缘与公式展开 |
| `computeElkLayout` | `(nodes, edges, groups?, segments?, displayMode?, opts?) => Promise<Record<string, NodeLayoutOverride>>` | 全量 ELK 拓扑层次排版与附件侧推荐 |
| `computeOrderPreservingExportLayout` | `(nodes, edges, groups?, segments?, displayMode?, opts?) => Promise<Record<string, NodeLayoutOverride>>` | 保序自适应导出防拥挤重排 |
| `runHeadlessExportPipeline` | `(doc, options?: HeadlessExportOptions) => Promise<HeadlessExportResult>` | 一步执行验证 + 排版 + 3-Pass 连线避让 + SVG/TS/Mermaid/Audit 导出 |

---

## 3. MCP Server 工具与资源规范

### 3.1 MCP Tools（建议工具集）

| Tool 名称 | 输入参数（核心字段） | 底层调用映射 | 返回结构 |
| :--- | :--- | :--- | :--- |
| `arch_validate` | `document: ArchProjectDocument`, `displayMode?: "bars" \| "table"` | `verifyFrameworkInvariants` + `getDiagnosticTheoremRef` | `{ allPassed, summary, checks, diagnosticsWithLeanRefs, nodeEvaluations }` |
| `arch_apply_fix` | `document: ArchProjectDocument`, `kind: DiagnosticFixKind`, `edgeId?: string` | `applyDiagnosticEdgeFix` 或 `computeElkLayout`（当 `kind === "relayout_hierarchical"`） | `{ document, report }`（返回修复后文档与二次验证报告） |
| `arch_trace_segment` | `document: ArchProjectDocument`, `segmentId: string` | `traceSegmentLifecycle` | `{ steps, visitedNodeIds, traversedEdgeIds, hasCycle, reachesSink }` |
| `arch_trace_provenance` | `document: ArchProjectDocument`, `sinkNodeId: string` | `traceCompositeProvenance` | `{ formula, totalLength, ownSegments, incomingSegments, visitedNodeIds }` |
| `arch_layout` | `document: ArchProjectDocument`, `strategy: "elk" \| "preserve-order"`, `displayMode?: "bars" \| "table" \| "both"` | `computeElkLayout` / `computeOrderPreservingExportLayout` + `applyLayoutOverridesToNodes` | `{ document, overrides }` |
| `arch_export_svg` | `document`, `layoutStrategy?`, `displayMode?`, `edgeRoutingMode?`, `themeMode?` | `runHeadlessExportPipeline` | `{ svg, width, height, report }` |
| `arch_export_code` | `document`, `format: "typescript" \| "mermaid" \| "audit_markdown" \| "all"` | `generateTypeScriptArchitectureCode` / `generateMermaidC4Code` / `generateAuditMarkdown` | `{ typescript?, mermaid?, auditMarkdown? }` |

### 3.2 MCP Resources（只读上下文资源）

| Resource URI | MIME Type | 内容来源 | 用途 |
| :--- | :--- | :--- | :--- |
| `arch://spec/lean4` | `text/plain` | `LEAN4_FORMAL_SPEC` (`src/formal/lean4Spec.ts`) | 提供完整 `InfoFlowCompleteSpec.lean` 公理与定理证明供 Agent 检索 |
| `arch://spec/theorems` | `application/json` | `src/formal/leanTheoremRefs.ts` | 提供 `26` 诊断码与 `10` 不变式到 `AX-*`/`T-*` 的映射索引 |
| `arch://templates/c4-enterprise-clean` | `application/json` | `createC4EnterpriseCleanProject()` | 企业级零报错 C4 架构参考范本 |
| `arch://templates/c4-ecommerce-faulty` | `application/json` | `createC4EcommerceFaultyProject()` | 含前向环路与边界越权的典型诊断测试集 |
| `arch://templates/rust-ownership-memory` | `application/json` | `createRustOwnershipProject()` | Rust 所有权、栈与堆存取机制教学案例 |

---

## 4. 无状态 HTTP REST API 规范 (`/api/v1`)

面向未来独立服务端（Node Fastify/Express 或 Rust Axum），建议采用统一的 JSON 请求体包装 `{ "document": ArchProjectDocument, "options": { ... } }`：

| Method & Endpoint | Content-Type (Resp) | 功能说明 |
| :--- | :--- | :--- |
| `GET /api/v1/health` | `application/json` | 服务健康检查与引擎版本（`ts` / `rust`） |
| `GET /api/v1/templates/:id` | `application/json` | 获取内置模板标准 `archboard/v2` JSON |
| `POST /api/v1/verify` | `application/json` | 执行 10 项形式化不变式检验并返回诊断与求值表 |
| `POST /api/v1/fix` | `application/json` | 应用单个或批量 `fixAction` 并回传修复后 `ArchProjectDocument` |
| `POST /api/v1/trace/segment/:segmentId` | `application/json` | 返回指定信息段的生命周期追踪链路 |
| `POST /api/v1/trace/provenance/:sinkId` | `application/json` | 返回指定 `□` 终态节点的复合血缘公式与上游来源 |
| `POST /api/v1/layout` | `application/json` | 执行 `elk` 或 `preserve-order` 布局计算，返回新坐标及附件方向 |
| `POST /api/v1/export/svg` | `image/svg+xml` | 无头生成带 Grid、Halo Casing 与防重叠标签的矢量化蓝图 |
| `POST /api/v1/export/png` | `image/png` | 服务端光栅化（Rust 端基于 `resvg` + `tiny-skia`，支持 `scale=2..8`） |
| `POST /api/v1/export/bundle` | `application/json` | 一次返回 `{ report, svg, typescript, mermaid, auditMarkdown, size }` |

### 统一错误响应结构

```json
{
  "error": {
    "code": "INVALID_ARCH_DOCUMENT",
    "message": "edges[3] 缺少有效 id / sourceId / targetId",
    "details": { "path": "edges[3]" }
  }
}
```

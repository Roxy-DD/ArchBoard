import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {z} from 'zod';
import {
  applyDiagnosticEdgeFix,
  applyLayoutOverridesToNodes,
  computeElkLayout,
  computeOrderPreservingExportLayout,
  createC4EcommerceFaultyProject,
  createC4EnterpriseCleanProject,
  createRustOwnershipProject,
  generateAuditMarkdown,
  generateMermaidC4Code,
  generateTypeScriptArchitectureCode,
  getLeanRefForCheck,
  getLeanRefForDiagnostic,
  LEAN4_FORMAL_SPEC,
  parseArchProjectJson,
  runHeadlessExportPipeline,
  serializeArchProjectJson,
  traceCompositeProvenance,
  traceSegmentLifecycle,
  verifyFrameworkInvariants,
  type ArchProjectDocument,
} from '../../engine-core/src/index';

function normalizeDocumentInput(
  rawOrObj: unknown
): {ok: true; doc: ArchProjectDocument} | {ok: false; error: string} {
  const raw = typeof rawOrObj === 'string' ? rawOrObj : JSON.stringify(rawOrObj);
  return parseArchProjectJson(raw);
}

function toolJsonResult(payload: unknown) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

function toolErrorResult(message: string) {
  return {
    isError: true,
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({error: {code: 'ARCHBOARD_MCP_ERROR', message}}, null, 2),
      },
    ],
  };
}

const DocumentInputSchema = z.union([z.string(), z.record(z.string(), z.unknown())]);

export function createArchBoardMcpServer(): McpServer {
  const server = new McpServer({
    name: 'archboard-mcp',
    version: '0.1.0',
  });

  // ===========================================================================
  // MCP Tools (7 core semantic architecture tools)
  // ===========================================================================

  server.registerTool(
    'arch_validate',
    {
      title: 'Validate ArchBoard Architecture',
      description:
        'Runs all 10 formal information-flow invariants, 26 semantic/boundary diagnostics with Lean 4 theorem mappings, and algebraic node evaluations on an archboard/v2 document.',
      inputSchema: {
        document: DocumentInputSchema,
        displayMode: z.enum(['bars', 'table']).optional(),
      },
    },
    async ({document, displayMode}) => {
      const parsed = normalizeDocumentInput(document);
      if (!parsed.ok) return toolErrorResult(parsed.error);

      const {doc} = parsed;
      const report = verifyFrameworkInvariants(
        doc.nodes,
        doc.edges,
        doc.segments,
        doc.groups,
        displayMode ?? 'bars'
      );
      const errorCount = report.diagnostics.filter((d) => d.severity === 'error').length;
      const warningCount = report.diagnostics.filter((d) => d.severity === 'warning').length;

      return toolJsonResult({
        allPassed: report.allPassed,
        summary: {
          projectName: doc.projectName,
          nodeCount: report.nodeCount,
          edgeCount: report.edgeCount,
          segmentCount: report.segmentCount,
          errorCount,
          warningCount,
          detectedCycles: report.detectedCycles,
        },
        checks: report.checks,
        diagnosticsWithLeanRefs: report.diagnostics.map((d) => ({
          ...d,
          leanRef: getLeanRefForDiagnostic(d.code),
        })),
        nodeEvaluations: report.nodeEvaluations,
      });
    }
  );

  server.registerTool(
    'arch_apply_fix',
    {
      title: 'Apply Diagnostic Fix to Architecture',
      description:
        'Applies a diagnostic remediation action (convert_edge_to_feedback, delete_edge, clear_edge_filter, or relayout_hierarchical) and returns the updated document + re-verification report.',
      inputSchema: {
        document: DocumentInputSchema,
        kind: z.enum([
          'convert_edge_to_feedback',
          'delete_edge',
          'clear_edge_filter',
          'relayout_hierarchical',
        ]),
        edgeId: z.string().optional(),
      },
    },
    async ({document, kind, edgeId}) => {
      const parsed = normalizeDocumentInput(document);
      if (!parsed.ok) return toolErrorResult(parsed.error);

      const {doc} = parsed;
      let nextNodes = doc.nodes;
      let nextEdges = doc.edges;

      if (kind === 'relayout_hierarchical') {
        const overrides = await computeElkLayout(
          doc.nodes,
          doc.edges,
          doc.groups,
          doc.segments,
          'bars'
        );
        nextNodes = applyLayoutOverridesToNodes(doc.nodes, overrides);
      } else {
        if (!edgeId) {
          return toolErrorResult(`Fix kind "${kind}" requires a non-empty edgeId`);
        }
        nextEdges = applyDiagnosticEdgeFix(doc.edges, kind, edgeId);
      }

      const nextDoc: ArchProjectDocument = {
        ...doc,
        nodes: nextNodes,
        edges: nextEdges,
      };
      const report = verifyFrameworkInvariants(
        nextDoc.nodes,
        nextDoc.edges,
        nextDoc.segments,
        nextDoc.groups,
        'bars'
      );

      return toolJsonResult({document: nextDoc, report});
    }
  );

  server.registerTool(
    'arch_trace_segment',
    {
      title: 'Trace Information Segment Lifecycle',
      description:
        'Traces a single information segment from origin source node through forward transforms, filters, cycles, and terminal sinks.',
      inputSchema: {
        document: DocumentInputSchema,
        segmentId: z.string(),
      },
    },
    async ({document, segmentId}) => {
      const parsed = normalizeDocumentInput(document);
      if (!parsed.ok) return toolErrorResult(parsed.error);

      const {doc} = parsed;
      const trace = traceSegmentLifecycle(
        segmentId,
        doc.nodes,
        doc.edges,
        doc.segments
      );
      if (!trace) {
        return toolErrorResult(`Segment "${segmentId}" was not found or has no valid origin`);
      }

      return toolJsonResult({
        segment: trace.segment,
        steps: trace.steps,
        visitedNodeIds: trace.visitedNodeIds,
        traversedEdgeIds: trace.traversedEdgeIds,
        hasCycle: trace.hasCycle,
        cycleTargets: trace.cycleTargets,
        reachesSink: trace.reachesSink,
      });
    }
  );

  server.registerTool(
    'arch_trace_provenance',
    {
      title: 'Trace Composite Sink Provenance',
      description:
        'Traces upstream composite data provenance feeding a terminal sink node (automatically locates upstream compute node when computeNodeId is omitted).',
      inputSchema: {
        document: DocumentInputSchema,
        sinkNodeId: z.string(),
        computeNodeId: z.string().optional(),
      },
    },
    async ({document, sinkNodeId, computeNodeId}) => {
      const parsed = normalizeDocumentInput(document);
      if (!parsed.ok) return toolErrorResult(parsed.error);

      const {doc} = parsed;
      const report = verifyFrameworkInvariants(
        doc.nodes,
        doc.edges,
        doc.segments,
        doc.groups,
        'bars'
      );

      let resolvedComputeId = computeNodeId;
      if (!resolvedComputeId) {
        const nodeMap = new Map(doc.nodes.map((n) => [n.id, n]));
        const directComputeEdge = doc.edges.find(
          (e) =>
            !e.isFeedback &&
            e.targetId === sinkNodeId &&
            nodeMap.get(e.sourceId)?.role === 'compute'
        );
        if (directComputeEdge) {
          resolvedComputeId = directComputeEdge.sourceId;
        }
      }

      if (resolvedComputeId) {
        const prov = traceCompositeProvenance(
          resolvedComputeId,
          sinkNodeId,
          doc.nodes,
          doc.edges,
          doc.segments,
          report.nodeEvaluations
        );
        if (prov) {
          return toolJsonResult({
            computeNode: prov.computeNode,
            sinkNode: prov.sinkNode,
            formula: prov.formula,
            totalLength: prov.totalLength,
            ownSegments: prov.ownSegments,
            incomingSegments: prov.incomingSegments,
            visitedNodeIds: prov.visitedNodeIds,
            traversedEdgeIds: prov.traversedEdgeIds,
            hasCycle: prov.hasCycle,
          });
        }
      }

      const fallbackEval = report.nodeEvaluations[sinkNodeId];
      if (!fallbackEval) {
        return toolErrorResult(`Sink node "${sinkNodeId}" was not found`);
      }
      return toolJsonResult({
        sinkNodeId,
        formula: fallbackEval.formula,
        totalLength: fallbackEval.totalOutputLength,
        ownSegments: fallbackEval.ownSegments,
        incomingSegments: fallbackEval.incomingSegments,
        visitedNodeIds: [sinkNodeId],
        traversedEdgeIds: [],
      });
    }
  );

  server.registerTool(
    'arch_layout',
    {
      title: 'Compute Hierarchical Domain Layout',
      description:
        'Runs ELK hierarchical or order-preserving layout to pack sibling domains, resolve table/bar footprints, and return updated coordinates.',
      inputSchema: {
        document: DocumentInputSchema,
        strategy: z.enum(['elk', 'preserve-order']).optional(),
        displayMode: z.enum(['bars', 'table', 'both']).optional(),
      },
    },
    async ({document, strategy, displayMode}) => {
      const parsed = normalizeDocumentInput(document);
      if (!parsed.ok) return toolErrorResult(parsed.error);

      const {doc} = parsed;
      const mode = displayMode ?? 'bars';
      const chosen = strategy ?? 'elk';

      const overrides =
        chosen === 'preserve-order'
          ? await computeOrderPreservingExportLayout(
              doc.nodes,
              doc.edges,
              doc.groups,
              doc.segments,
              mode
            )
          : await computeElkLayout(doc.nodes, doc.edges, doc.groups, doc.segments, mode);

      const nextDoc: ArchProjectDocument = {
        ...doc,
        nodes: applyLayoutOverridesToNodes(doc.nodes, overrides),
      };

      return toolJsonResult({
        document: nextDoc,
        overrides,
      });
    }
  );

  server.registerTool(
    'arch_export_svg',
    {
      title: 'Export Vector Blueprint SVG',
      description:
        'Runs the full headless verification, layout, clearance routing, and SceneRenderIR pipeline to generate a standalone vector SVG blueprint.',
      inputSchema: {
        document: DocumentInputSchema,
        layoutStrategy: z.enum(['none', 'preserve-order', 'elk']).optional(),
        displayMode: z.enum(['bars', 'table', 'both']).optional(),
        edgeRoutingMode: z.enum(['bezier', 'orthogonal']).optional(),
        themeMode: z.enum(['light', 'dark']).optional(),
        backgroundMode: z.enum(['grid', 'dots', 'blank']).optional(),
        animated: z.boolean().optional(),
      },
    },
    async ({
      document,
      layoutStrategy,
      displayMode,
      edgeRoutingMode,
      themeMode,
      backgroundMode,
      animated,
    }) => {
      const parsed = normalizeDocumentInput(document);
      if (!parsed.ok) return toolErrorResult(parsed.error);

      const res = await runHeadlessExportPipeline(parsed.doc, {
        layoutStrategy: layoutStrategy ?? 'none',
        displayMode: displayMode ?? 'bars',
        edgeRoutingMode: edgeRoutingMode ?? 'bezier',
        themeMode: themeMode ?? 'light',
        backgroundMode: backgroundMode ?? 'grid',
        animated: animated ?? false,
      });

      return toolJsonResult({
        svg: res.svg,
        width: res.size.width,
        height: res.size.height,
        report: res.report,
      });
    }
  );

  server.registerTool(
    'arch_export_code',
    {
      title: 'Export Architecture Code & Audit Report',
      description:
        'Exports structured TypeScript architecture contracts, Mermaid C4 topology diagrams, and formal Lean 4 audit Markdown.',
      inputSchema: {
        document: DocumentInputSchema,
        format: z.enum(['typescript', 'mermaid', 'audit_markdown', 'all']).optional(),
        includeLeanSpecInAudit: z.boolean().optional(),
      },
    },
    async ({document, format, includeLeanSpecInAudit}) => {
      const parsed = normalizeDocumentInput(document);
      if (!parsed.ok) return toolErrorResult(parsed.error);

      const {doc} = parsed;
      const report = verifyFrameworkInvariants(
        doc.nodes,
        doc.edges,
        doc.segments,
        doc.groups,
        'bars'
      );
      const target = format ?? 'all';
      const out: Record<string, string> = {};

      if (target === 'typescript' || target === 'all') {
        out.typescript = generateTypeScriptArchitectureCode(
          doc.projectName,
          doc.nodes,
          doc.edges,
          doc.segments,
          doc.groups,
          report
        );
      }
      if (target === 'mermaid' || target === 'all') {
        out.mermaid = generateMermaidC4Code(
          doc.projectName,
          doc.nodes,
          doc.edges,
          doc.groups
        );
      }
      if (target === 'audit_markdown' || target === 'all') {
        out.auditMarkdown = generateAuditMarkdown(
          doc.projectName,
          report,
          includeLeanSpecInAudit ? LEAN4_FORMAL_SPEC : undefined
        );
      }

      return toolJsonResult(out);
    }
  );

  // ===========================================================================
  // MCP Resources (5 read-only formal specs & canonical project templates)
  // ===========================================================================

  server.registerResource(
    'lean4-spec',
    'arch://spec/lean4',
    {
      title: 'ArchBoard Lean 4 Formal Specification',
      description: 'Complete InfoFlowCompleteSpec.lean axioms and formal theorems.',
      mimeType: 'text/plain',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'text/plain',
          text: LEAN4_FORMAL_SPEC,
        },
      ],
    })
  );

  server.registerResource(
    'theorem-mappings',
    'arch://spec/theorems',
    {
      title: 'ArchBoard Axiom & Theorem Index',
      description: 'Mapping of all 10 invariants and diagnostic codes to Lean 4 theorems.',
      mimeType: 'application/json',
    },
    async (uri) => {
      const sampleReport = verifyFrameworkInvariants([], [], [], []);
      const invariantRefs = sampleReport.checks.map((c) => ({
        checkId: c.id,
        title: c.title,
        theorem: getLeanRefForCheck(c.id),
      }));
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                schema: 'archboard/theorems-v1',
                invariants: invariantRefs,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  const registerTemplateResource = (
    name: string,
    uri: string,
    title: string,
    description: string,
    builder: () => ReturnType<typeof createC4EnterpriseCleanProject>
  ) => {
    server.registerResource(
      name,
      uri,
      {
        title,
        description,
        mimeType: 'application/json',
      },
      async (reqUri) => {
        const tpl = builder();
        const json = serializeArchProjectJson({
          schema: 'archboard/v2',
          projectName: tpl.fileName,
          nodes: tpl.nodes,
          edges: tpl.edges,
          segments: tpl.segments,
          groups: tpl.groups,
          stories: tpl.stories,
        });
        return {
          contents: [
            {
              uri: reqUri.href,
              mimeType: 'application/json',
              text: json,
            },
          ],
        };
      }
    );
  };

  registerTemplateResource(
    'template-c4-enterprise-clean',
    'arch://templates/c4-enterprise-clean',
    'C4 Enterprise Nested Clean Architecture',
    'Clean 16-node nested C4 architecture reference passing all invariants.',
    createC4EnterpriseCleanProject
  );

  registerTemplateResource(
    'template-c4-ecommerce-faulty',
    'arch://templates/c4-ecommerce-faulty',
    'C4 E-Commerce Faulty Diagnostic Case',
    'Intentionally flawed C4 architecture with forward cycles and role violations for verification.',
    createC4EcommerceFaultyProject
  );

  registerTemplateResource(
    'template-rust-ownership-memory',
    'arch://templates/rust-ownership-memory',
    'Stack/Heap Storage & Rust Ownership Dual-Diagram',
    'Side-by-side teaching diagram with 6 interactive Story Mode steps.',
    createRustOwnershipProject
  );

  return server;
}

import {describe, expect, it} from 'vitest';
import {
  applyDiagnosticEdgeFix,
  applyLayoutOverridesToNodes,
  createC4EcommerceFaultyProject,
  createRustOwnershipProject,
  parseArchProjectJson,
  runHeadlessExportPipeline,
  serializeArchProjectJson,
  verifyFrameworkInvariants,
  type ArchProjectDocument,
} from '../headless';

describe('headless pure-TypeScript engine barrel', () => {
  it('round-trips ArchProjectDocument JSON with schema validation and handles invalid input', () => {
    const tpl = createRustOwnershipProject();
    const doc: ArchProjectDocument = {
      projectName: tpl.fileName,
      nodes: tpl.nodes,
      edges: tpl.edges,
      segments: tpl.segments,
      groups: tpl.groups,
    };

    const json = serializeArchProjectJson(doc);
    const parsed = parseArchProjectJson(json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.doc.schema).toBe('archboard/v2');
    expect(parsed.doc.projectName).toBe(tpl.fileName);
    expect(parsed.doc.nodes).toHaveLength(tpl.nodes.length);
    expect(parsed.doc.edges).toHaveLength(tpl.edges.length);
    expect(parsed.doc.segments).toHaveLength(tpl.segments.length);
    expect(parsed.doc.groups).toHaveLength(tpl.groups.length);

    const invalidJson = parseArchProjectJson('{bad json');
    expect(invalidJson.ok).toBe(false);

    const missingFields = parseArchProjectJson(JSON.stringify({projectName: 'broken', nodes: []}));
    expect(missingFields.ok).toBe(false);
  });

  it('applies stateless diagnostic edge fixes to turn faulty C4 ecommerce template clean', () => {
    const faulty = createC4EcommerceFaultyProject();
    const initialReport = verifyFrameworkInvariants(
      faulty.nodes,
      faulty.edges,
      faulty.segments,
      faulty.groups
    );
    expect(initialReport.allPassed).toBe(false);

    let edges = faulty.edges;
    for (const diag of initialReport.diagnostics) {
      if (diag.severity === 'error' && diag.fixAction?.edgeId) {
        edges = applyDiagnosticEdgeFix(edges, diag.fixAction.kind, diag.fixAction.edgeId);
      }
    }

    const fixedReport = verifyFrameworkInvariants(
      faulty.nodes,
      edges,
      faulty.segments,
      faulty.groups
    );
    expect(fixedReport.allPassed).toBe(true);
    expect(fixedReport.diagnostics.filter((d) => d.severity === 'error')).toHaveLength(0);
  });

  it('executes full headless export pipeline for Rust ownership template without DOM globals', async () => {
    const tpl = createRustOwnershipProject();
    const result = await runHeadlessExportPipeline(
      {
        projectName: tpl.fileName,
        nodes: tpl.nodes,
        edges: tpl.edges,
        segments: tpl.segments,
        groups: tpl.groups,
      },
      {
        layoutStrategy: 'preserve-order',
        displayMode: 'both',
        edgeRoutingMode: 'bezier',
        themeMode: 'light',
      }
    );

    expect(result.report.allPassed).toBe(true);
    expect(result.size.width).toBeGreaterThan(400);
    expect(result.size.height).toBeGreaterThan(300);
    expect(result.svg.startsWith('<svg ')).toBe(true);
    expect(result.svg).toContain('</svg>');
    expect(result.svg).toContain(tpl.fileName);
    expect(result.svg).toContain('Heap Free');
    expect(result.svg).toContain('bp-grid-major');
    expect(result.typescript).toContain('export const ARCH_NODES');
    expect(result.typescript).toContain('export const ARCH_EDGES');
    expect(result.mermaid).toContain('flowchart TD');
    expect(result.auditMarkdown).toContain('形式化不变式检验');

    const dotsRes = await runHeadlessExportPipeline(
      {
        projectName: tpl.fileName,
        nodes: tpl.nodes,
        edges: tpl.edges,
        segments: tpl.segments,
        groups: tpl.groups,
      },
      {layoutStrategy: 'none', backgroundMode: 'dots'}
    );
    expect(dotsRes.svg).toContain('bp-dot-major');
    expect(dotsRes.svg).not.toContain('bp-grid-major');

    const blankRes = await runHeadlessExportPipeline(
      {
        projectName: tpl.fileName,
        nodes: tpl.nodes,
        edges: tpl.edges,
        segments: tpl.segments,
        groups: tpl.groups,
      },
      {layoutStrategy: 'none', backgroundMode: 'blank'}
    );
    expect(blankRes.svg).not.toContain('bp-grid-major');
    expect(blankRes.svg).not.toContain('bp-dot-major');
  });

  it('applies layout overrides immutably without mutating original node array', () => {
    const tpl = createRustOwnershipProject();
    const first = tpl.nodes[0];
    const updated = applyLayoutOverridesToNodes(tpl.nodes, {
      [first.id]: {x: 999, y: -444, barSide: 'left', labelSide: 'left'},
    });

    expect(updated[0].x).toBe(999);
    expect(updated[0].y).toBe(-444);
    expect(updated[0].barSide).toBe('left');
    expect(first.x).not.toBe(999);
  });
});

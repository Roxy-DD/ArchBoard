import fs from 'node:fs';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {
  buildSceneRenderIR,
  createC4EnterpriseCleanProject,
  createRustOwnershipProject,
  generateBlueprintSvg,
  parseArchProjectJson,
  serializeArchProjectJson,
  verifyFrameworkInvariants,
  type ArchProjectDocument,
  type BackgroundMode,
} from '../headless';

interface GoldenFixture {
  schema: 'archboard/golden-v1';
  templateId: string;
  document: ArchProjectDocument;
  expectedReport: {
    allPassed: boolean;
    errorCount: number;
    warningCount: number;
    diagnosticCodes: string[];
    checkIdsPassed: string[];
    checkIdsFailed: string[];
    nodeCount: number;
    edgeCount: number;
    segmentCount: number;
  };
  expectedSceneMetrics: {
    bezier: {
      nodeCount: number;
      edgeCount: number;
      segmentCount: number;
      crossingPairCount: number;
      labelOverlapCount: number;
      width: number;
      height: number;
    };
    orthogonal: {
      nodeCount: number;
      edgeCount: number;
      segmentCount: number;
      crossingPairCount: number;
      labelOverlapCount: number;
      width: number;
      height: number;
    };
  };
}

const GOLDEN_DIR = path.resolve(process.cwd(), 'fixtures/golden');

function loadGoldenFixtures(): GoldenFixture[] {
  const files = fs
    .readdirSync(GOLDEN_DIR)
    .filter((f) => f.endsWith('.golden.json'))
    .sort();
  return files.map((file) => {
    const raw = fs.readFileSync(path.join(GOLDEN_DIR, file), 'utf8');
    return JSON.parse(raw) as GoldenFixture;
  });
}

describe('Golden Fixtures & SceneRenderIR Visual Regression Baseline', () => {
  const fixtures = loadGoldenFixtures();

  it('loads all expected Golden fixtures from fixtures/golden/', () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(4);
    const ids = fixtures.map((f) => f.templateId);
    expect(ids).toContain('c4-enterprise-clean');
    expect(ids).toContain('rust-ownership-memory');
    expect(ids).toContain('c4-ecommerce-faulty');
    expect(ids).toContain('base-minimal');
  });

  for (const fixture of fixtures) {
    it(`matches verification invariants and visual IR baselines for ${fixture.templateId}`, () => {
      const doc = fixture.document;
      const report = verifyFrameworkInvariants(
        doc.nodes,
        doc.edges,
        doc.segments,
        doc.groups,
        'bars'
      );

      const errorCount = report.diagnostics.filter((d) => d.severity === 'error').length;
      const warningCount = report.diagnostics.filter((d) => d.severity === 'warning').length;

      expect(report.allPassed).toBe(fixture.expectedReport.allPassed);
      expect(errorCount).toBe(fixture.expectedReport.errorCount);
      expect(warningCount).toBe(fixture.expectedReport.warningCount);
      expect(report.diagnostics.map((d) => d.code)).toEqual(
        fixture.expectedReport.diagnosticCodes
      );
      expect(report.nodeCount).toBe(fixture.expectedReport.nodeCount);
      expect(report.edgeCount).toBe(fixture.expectedReport.edgeCount);
      expect(report.segmentCount).toBe(fixture.expectedReport.segmentCount);

      for (const routingMode of ['bezier', 'orthogonal'] as const) {
        const expected = fixture.expectedSceneMetrics[routingMode];
        const ir = buildSceneRenderIR({
          projectName: doc.projectName,
          nodes: doc.nodes,
          edges: doc.edges,
          segments: doc.segments,
          groups: doc.groups,
          report,
          themeMode: 'light',
          backgroundMode: 'grid',
          edgeRoutingMode: routingMode,
          displayMode: 'bars',
          unclipped: true,
          preserveUserRoutes: false,
          showGroups: true,
          animated: false,
        });

        expect(ir.metrics.nodeCount).toBe(expected.nodeCount);
        expect(ir.metrics.edgeCount).toBe(expected.edgeCount);
        expect(ir.metrics.segmentCount).toBe(expected.segmentCount);
        expect(ir.metrics.labelOverlapCount).toBe(0);
        expect(ir.metrics.crossingPairCount).toBeLessThanOrEqual(
          expected.crossingPairCount
        );
        expect(Number.isFinite(ir.bounds.width)).toBe(true);
        expect(Number.isFinite(ir.bounds.height)).toBe(true);
        expect(ir.bounds.width).toBeGreaterThan(200);
        expect(ir.bounds.height).toBeGreaterThan(200);

        for (const edge of ir.edges) {
          expect(edge.points.length).toBeGreaterThanOrEqual(2);
          expect(edge.svgPathD.startsWith('M ')).toBe(true);
        }
      }
    });
  }

  it('produces parity across grid, dots, and blank backgroundModes in SceneRenderIR and SVG export', () => {
    const rustTpl = createRustOwnershipProject();
    const report = verifyFrameworkInvariants(
      rustTpl.nodes,
      rustTpl.edges,
      rustTpl.segments,
      rustTpl.groups,
      'bars'
    );

    const modes: BackgroundMode[] = ['grid', 'dots', 'blank'];
    for (const bg of modes) {
      for (const themeMode of ['light', 'dark'] as const) {
        const ir = buildSceneRenderIR({
          projectName: rustTpl.fileName,
          nodes: rustTpl.nodes,
          edges: rustTpl.edges,
          segments: rustTpl.segments,
          groups: rustTpl.groups,
          report,
          themeMode,
          backgroundMode: bg,
          edgeRoutingMode: 'bezier',
          displayMode: 'bars',
        });
        expect(ir.backgroundMode).toBe(bg);
        expect(ir.themeMode).toBe(themeMode);

        const svg = generateBlueprintSvg({
          projectName: rustTpl.fileName,
          nodes: rustTpl.nodes,
          edges: rustTpl.edges,
          segments: rustTpl.segments,
          groups: rustTpl.groups,
          report,
          themeMode,
          backgroundMode: bg,
          edgeRoutingMode: 'bezier',
          displayMode: 'bars',
        });

        expect(svg.startsWith('<svg ')).toBe(true);
        expect(svg.includes('</svg>')).toBe(true);
        if (bg === 'grid') {
          expect(svg).toContain('id="bp-grid-major"');
          expect(svg).not.toContain('id="bp-dot-major"');
        } else if (bg === 'dots') {
          expect(svg).toContain('id="bp-dot-major"');
          expect(svg).not.toContain('id="bp-grid-major"');
        } else {
          expect(svg).not.toContain('id="bp-grid-major"');
          expect(svg).not.toContain('id="bp-dot-major"');
        }
      }
    }
  });

  it('validates Story Mode scripts and lossless v2 JSON round-tripping', () => {
    const templates = [createRustOwnershipProject(), createC4EnterpriseCleanProject()];
    expect(templates[0].stories?.length).toBe(6);
    expect(templates[1].stories?.length).toBe(3);

    for (const tpl of templates) {
      const nodeIds = new Set(tpl.nodes.map((n) => n.id));
      const edgeIds = new Set(tpl.edges.map((e) => e.id));

      for (const step of tpl.stories ?? []) {
        expect(step.focusNodeIds.length).toBeGreaterThan(0);
        for (const nid of step.focusNodeIds) {
          expect(nodeIds.has(nid)).toBe(true);
        }
        for (const eid of step.focusEdgeIds ?? []) {
          expect(edgeIds.has(eid)).toBe(true);
        }
      }

      const json = serializeArchProjectJson({
        schema: 'archboard/v2',
        projectName: tpl.fileName,
        nodes: tpl.nodes,
        edges: tpl.edges,
        segments: tpl.segments,
        groups: tpl.groups,
        stories: tpl.stories,
      });
      const parsed = parseArchProjectJson(json);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.doc.stories?.length).toBe(tpl.stories?.length);
      }
    }
  });
});

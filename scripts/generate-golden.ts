import fs from 'node:fs';
import path from 'node:path';
import {
  buildSceneRenderIR,
  createC4EcommerceFaultyProject,
  createC4EnterpriseCleanProject,
  createRustOwnershipProject,
  GRAPH_PRESETS,
  verifyFrameworkInvariants,
  type ArchProjectDocument,
} from '../src/engine/headless';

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

function buildFixture(
  templateId: string,
  doc: ArchProjectDocument
): GoldenFixture {
  const report = verifyFrameworkInvariants(
    doc.nodes,
    doc.edges,
    doc.segments,
    doc.groups,
    'bars'
  );

  const buildIr = (edgeRoutingMode: 'bezier' | 'orthogonal') =>
    buildSceneRenderIR({
      projectName: doc.projectName,
      nodes: doc.nodes,
      edges: doc.edges,
      segments: doc.segments,
      groups: doc.groups,
      report,
      themeMode: 'light',
      backgroundMode: 'grid',
      edgeRoutingMode,
      displayMode: 'bars',
      unclipped: true,
      preserveUserRoutes: false,
      showGroups: true,
      animated: false,
    });

  const irBezier = buildIr('bezier');
  const irOrtho = buildIr('orthogonal');

  const errorCount = report.diagnostics.filter((d) => d.severity === 'error').length;
  const warningCount = report.diagnostics.filter((d) => d.severity === 'warning').length;

  return {
    schema: 'archboard/golden-v1',
    templateId,
    document: {
      schema: 'archboard/v2',
      projectName: doc.projectName,
      nodes: doc.nodes,
      edges: doc.edges,
      segments: doc.segments,
      groups: doc.groups,
      ...(doc.stories && doc.stories.length > 0 ? {stories: doc.stories} : {}),
    },
    expectedReport: {
      allPassed: report.allPassed,
      errorCount,
      warningCount,
      diagnosticCodes: report.diagnostics.map((d) => d.code),
      checkIdsPassed: report.checks.filter((c) => c.passed).map((c) => c.id),
      checkIdsFailed: report.checks.filter((c) => !c.passed).map((c) => c.id),
      nodeCount: report.nodeCount,
      edgeCount: report.edgeCount,
      segmentCount: report.segmentCount,
    },
    expectedSceneMetrics: {
      bezier: {
        nodeCount: irBezier.metrics.nodeCount,
        edgeCount: irBezier.metrics.edgeCount,
        segmentCount: irBezier.metrics.segmentCount,
        crossingPairCount: irBezier.metrics.crossingPairCount,
        labelOverlapCount: irBezier.metrics.labelOverlapCount,
        width: Math.round(irBezier.bounds.width * 100) / 100,
        height: Math.round(irBezier.bounds.height * 100) / 100,
      },
      orthogonal: {
        nodeCount: irOrtho.metrics.nodeCount,
        edgeCount: irOrtho.metrics.edgeCount,
        segmentCount: irOrtho.metrics.segmentCount,
        crossingPairCount: irOrtho.metrics.crossingPairCount,
        labelOverlapCount: irOrtho.metrics.labelOverlapCount,
        width: Math.round(irOrtho.bounds.width * 100) / 100,
        height: Math.round(irOrtho.bounds.height * 100) / 100,
      },
    },
  };
}

const outDir = path.resolve(process.cwd(), 'fixtures/golden');
fs.mkdirSync(outDir, {recursive: true});

const c4Clean = createC4EnterpriseCleanProject();
const c4Faulty = createC4EcommerceFaultyProject();
const rustMem = createRustOwnershipProject();
const basePreset = GRAPH_PRESETS[0];

const templates: Array<{id: string; file: string; doc: ArchProjectDocument}> = [
  {
    id: 'c4-enterprise-clean',
    file: 'c4-enterprise-clean.golden.json',
    doc: {
      schema: 'archboard/v2',
      projectName: c4Clean.fileName,
      nodes: c4Clean.nodes,
      edges: c4Clean.edges,
      segments: c4Clean.segments,
      groups: c4Clean.groups,
      stories: c4Clean.stories,
    },
  },
  {
    id: 'rust-ownership-memory',
    file: 'rust-ownership-memory.golden.json',
    doc: {
      schema: 'archboard/v2',
      projectName: rustMem.fileName,
      nodes: rustMem.nodes,
      edges: rustMem.edges,
      segments: rustMem.segments,
      groups: rustMem.groups,
      stories: rustMem.stories,
    },
  },
  {
    id: 'c4-ecommerce-faulty',
    file: 'c4-ecommerce-faulty.golden.json',
    doc: {
      schema: 'archboard/v2',
      projectName: c4Faulty.fileName,
      nodes: c4Faulty.nodes,
      edges: c4Faulty.edges,
      segments: c4Faulty.segments,
      groups: c4Faulty.groups,
    },
  },
  {
    id: 'base-minimal',
    file: 'base-minimal.golden.json',
    doc: {
      schema: 'archboard/v2',
      projectName: 'minimal-flow.arch.json',
      nodes: basePreset.nodes,
      edges: basePreset.edges,
      segments: basePreset.segments,
      groups: basePreset.groups,
    },
  },
];

for (const item of templates) {
  const fixture = buildFixture(item.id, item.doc);
  const targetPath = path.join(outDir, item.file);
  fs.writeFileSync(targetPath, `${JSON.stringify(fixture, null, 2)}\n`, 'utf8');
  console.log(
    `Generated ${item.file}: errors=${fixture.expectedReport.errorCount}, warnings=${fixture.expectedReport.warningCount}, crossings(bezier=${fixture.expectedSceneMetrics.bezier.crossingPairCount}, ortho=${fixture.expectedSceneMetrics.orthogonal.crossingPairCount}), labelOverlaps(bezier=${fixture.expectedSceneMetrics.bezier.labelOverlapCount})`
  );
}
process.exit(0);


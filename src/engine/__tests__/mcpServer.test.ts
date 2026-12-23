import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {describe, expect, it} from 'vitest';
import {createArchBoardMcpServer} from '../../../packages/mcp-server/src/server';

async function createConnectedMcpPair() {
  const server = createArchBoardMcpServer();
  const client = new Client({name: 'archboard-vitest-client', version: '0.1.0'});
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return {
    server,
    client,
    close: async () => {
      await Promise.all([client.close(), server.close()]);
    },
  };
}

describe('ArchBoard MCP Server End-to-End Integration', () => {
  it('exposes all 7 semantic tools and 5 read-only resources', async () => {
    const {client, close} = await createConnectedMcpPair();
    try {
      const toolsRes = await client.listTools();
      const toolNames = toolsRes.tools.map((t) => t.name).sort();
      expect(toolNames).toEqual([
        'arch_apply_fix',
        'arch_export_code',
        'arch_export_svg',
        'arch_layout',
        'arch_trace_provenance',
        'arch_trace_segment',
        'arch_validate',
      ]);

      const resourcesRes = await client.listResources();
      const uris = resourcesRes.resources.map((r) => r.uri).sort();
      expect(uris).toEqual([
        'arch://spec/lean4',
        'arch://spec/theorems',
        'arch://templates/c4-ecommerce-faulty',
        'arch://templates/c4-enterprise-clean',
        'arch://templates/rust-ownership-memory',
      ]);
    } finally {
      await close();
    }
  });

  it('reads built-in template resources and executes validate, trace, export_svg, and export_code', async () => {
    const {client, close} = await createConnectedMcpPair();
    try {
      const rustResource = await client.readResource({
        uri: 'arch://templates/rust-ownership-memory',
      });
      const rustText = (rustResource.contents[0] as {text: string}).text;
      const rustDoc = JSON.parse(rustText);
      expect(rustDoc.schema).toBe('archboard/v2');
      expect(rustDoc.stories?.length).toBe(6);

      const validateRes = await client.callTool({
        name: 'arch_validate',
        arguments: {document: rustDoc, displayMode: 'bars'},
      });
      const validatePayload = JSON.parse(
        (validateRes.content as Array<{text: string}>)[0].text
      );
      expect(validatePayload.allPassed).toBe(true);
      expect(validatePayload.summary.errorCount).toBe(0);

      const traceRes = await client.callTool({
        name: 'arch_trace_segment',
        arguments: {document: rustDoc, segmentId: 'seg-own-heap'},
      });
      const tracePayload = JSON.parse(
        (traceRes.content as Array<{text: string}>)[0].text
      );
      expect(tracePayload.reachesSink).toBe(true);
      expect(tracePayload.visitedNodeIds).toContain('own-heap-free-sink');

      const svgRes = await client.callTool({
        name: 'arch_export_svg',
        arguments: {
          document: rustDoc,
          backgroundMode: 'dots',
          themeMode: 'dark',
          edgeRoutingMode: 'orthogonal',
        },
      });
      const svgPayload = JSON.parse(
        (svgRes.content as Array<{text: string}>)[0].text
      );
      expect(svgPayload.svg).toContain('<svg ');
      expect(svgPayload.svg).toContain('id="bp-dot-major"');
      expect(svgPayload.width).toBeGreaterThan(200);

      const codeRes = await client.callTool({
        name: 'arch_export_code',
        arguments: {document: rustDoc, format: 'all'},
      });
      const codePayload = JSON.parse(
        (codeRes.content as Array<{text: string}>)[0].text
      );
      expect(codePayload.typescript).toContain('INFO_SEGMENTS');
      expect(codePayload.mermaid).toContain('flowchart');
      expect(codePayload.auditMarkdown).toContain('rust-stack-heap-and-ownership');
    } finally {
      await close();
    }
  });

  it('reads Lean 4 formal spec and applies diagnostic fixes to faulty C4 template', async () => {
    const {client, close} = await createConnectedMcpPair();
    try {
      const leanRes = await client.readResource({uri: 'arch://spec/lean4'});
      const leanText = (leanRes.contents[0] as {text: string}).text;
      expect(leanText).toContain('ValidGraph');

      const faultyRes = await client.readResource({
        uri: 'arch://templates/c4-ecommerce-faulty',
      });
      const faultyDoc = JSON.parse(
        (faultyRes.contents[0] as {text: string}).text
      );

      const preValidate = await client.callTool({
        name: 'arch_validate',
        arguments: {document: faultyDoc},
      });
      const prePayload = JSON.parse(
        (preValidate.content as Array<{text: string}>)[0].text
      );
      expect(prePayload.allPassed).toBe(false);
      const fixable = prePayload.diagnosticsWithLeanRefs.find(
        (d: {fixAction?: {kind: string; edgeId?: string}}) =>
          d.fixAction?.kind && d.fixAction?.edgeId
      );
      expect(fixable).toBeTruthy();

      const fixRes = await client.callTool({
        name: 'arch_apply_fix',
        arguments: {
          document: faultyDoc,
          kind: fixable.fixAction.kind,
          edgeId: fixable.fixAction.edgeId,
        },
      });
      const fixPayload = JSON.parse(
        (fixRes.content as Array<{text: string}>)[0].text
      );
      expect(fixPayload.document.edges.length).toBeGreaterThan(0);
      expect(fixPayload.report.diagnostics.length).toBeLessThanOrEqual(
        prePayload.diagnosticsWithLeanRefs.length
      );
    } finally {
      await close();
    }
  });
});

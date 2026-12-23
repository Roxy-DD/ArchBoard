#!/usr/bin/env bun
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {createArchBoardMcpServer} from './server';

async function main() {
  const server = createArchBoardMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('ArchBoard MCP server fatal error:', err);
  process.exit(1);
});

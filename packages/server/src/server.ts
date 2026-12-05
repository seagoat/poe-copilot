import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  APP_MIME,
  APP_URI,
  RESOURCE_META,
  defineCopilotTools,
  type CopilotRuntime,
  type ToolRegistrar
} from '@poe-copilot/runtime';

/**
 * MCP transport only.
 *
 * The tool table lives in `@poe-copilot/runtime`; this file wires it to an
 * `McpServer` and publishes the MCP App resource. Any other host (the DSH
 * bundle, tests) implements the same `ToolRegistrar` and gets the same tools.
 */
export function createCopilotServer(runtime: CopilotRuntime, version = '0.1.0'): McpServer {
  const server = new McpServer(
    { name: 'poe-copilot', version },
    { capabilities: { tools: {}, resources: {} } }
  );

  // MCP App UI resource (with PoE icon CDN CSP allowed)
  server.registerResource(
    'PoE Copilot UI',
    APP_URI,
    {
      title: 'PoE Build Copilot Sidebar App',
      description:
        'Interactive PoE1 + PoE2 Build Copilot dashboard (diagnostics, TODOs, 1:1 stash layout, gear appraisal, trade)',
      mimeType: APP_MIME,
      _meta: RESOURCE_META
    },
    async () => ({
      contents: [
        {
          uri: APP_URI,
          mimeType: APP_MIME,
          text: runtime.readUiHtml(),
          _meta: RESOURCE_META
        }
      ]
    })
  );

  defineCopilotTools(server as unknown as ToolRegistrar, runtime);

  return server;
}

export { APP_MIME, APP_URI };

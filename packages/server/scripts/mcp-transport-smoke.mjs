// Drives packages/server exactly the way Antigravity does: stdio MCP, the live
// plugin data dir, then tools/list + a few calls. Proves the MCP transport and
// the shared journal still line up after the runtime split.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const DATA_DIR =
  process.env.POE_SMOKE_DATA_DIR ?? 'C:/Users/Brian/.gemini/antigravity/plugin_data/poe-copilot';

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ['--no-warnings', 'packages/server/dist/index.js', `--data_dir=${DATA_DIR}`],
  cwd: process.cwd(),
  stderr: 'pipe'
});

const client = new Client({ name: 'antigravity-smoke', version: '0.0.0' }, { capabilities: {} });
await client.connect(transport);

const tools = await client.listTools();
console.log('tools:', tools.tools.length);
const hasResources = client.getServerCapabilities()?.resources;
console.log('resources capability:', Boolean(hasResources));

const resources = await client.listResources();
console.log(
  'resources:',
  resources.resources.map((r) => `${r.uri} ${r.mimeType}`).join(', ')
);

const text = (result) => {
  const part = result.content?.find((c) => c.type === 'text');
  return part?.text ?? '';
};

const todo = await client.callTool({ name: 'manage_todo', arguments: { action: 'list', game: 'poe1' } });
const todoLines = text(todo).split('\n').filter(Boolean);
console.log('manage_todo list:', todoLines.length, 'items; first =', todoLines[0]);

const goals = await client.callTool({ name: 'list_goals', arguments: { game: 'poe1' } });
console.log('list_goals:', text(goals).split('\n')[0]);

const diag = await client.callTool({
  name: 'diagnose_build',
  arguments: { game: 'poe1' }
});
const structured = diag.structuredContent ?? {};
console.log(
  'diagnose_build:',
  structured.snapshot?.character?.name,
  'Lv' + structured.snapshot?.character?.level,
  'red=' + structured.report?.summary?.red,
  'todos=' + (structured.todos?.length ?? 0),
  'annotations=' + Object.keys(structured.annotations ?? {}).length
);

// Cross-harness UI state: read what the other harness wrote, then write back.
const uiGet = await client.callTool({ name: 'app_ui_state_get', arguments: {} });
const uiState = uiGet.structuredContent ?? {};
console.log('app_ui_state_get:', JSON.stringify(uiState.ui ?? null), 'source=' + (uiState.source ?? ''));

const uiPut = await client.callTool({
  name: 'app_ui_state_put',
  arguments: { patch: { activeTab: 'layout', lastWriterCheck: 'antigravity' }, source: 'antigravity' }
});
console.log('app_ui_state_put:', uiPut.structuredContent?.source, JSON.stringify(uiPut.structuredContent?.ui ?? null));

await client.close();
process.exit(0);

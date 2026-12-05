// Smoke test for the DSH bundle host half: mount the routes on a throwaway
// http server and exercise them the way the panel would, plus the native
// agent tool registrations.
import http from 'node:http';
import { apply } from '../lib/host.js';

const routes = new Map();
const nativeTools = new Map();
const ctx = {
  webServer: {
    register(route) {
      routes.set(route.path, route.handler);
      return () => routes.delete(route.path);
    }
  },
  tools: {
    register(definition) {
      nativeTools.set(definition.name, definition);
      return () => nativeTools.delete(definition.name);
    }
  },
  effect(fn) {
    fn();
    return () => {};
  }
};

apply(ctx);

const server = http.createServer(async (req, res) => {
  const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
  const handler = routes.get(path);
  if (!handler) {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
    return;
  }
  try {
    await handler(req, res);
  } catch (error) {
    res.writeHead(500, { 'content-type': 'text/plain' });
    res.end(String(error));
  }
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const toolsRes = await fetch(`${base}/poe/api/tools`);
const tools = await toolsRes.json();
console.log('tools', toolsRes.status, 'count', tools.count, 'native', tools.native.length);

const appRes = await fetch(`${base}/poe/app`);
const appHtml = await appRes.text();
console.log('app', appRes.status, 'booted', appHtml.includes('__POE_COPILOT_HOST__="dsh"'));

const info = await (await fetch(`${base}/poe/api/info`)).json();
console.log('info build', info.build, 'dataDir', info.dataDir);

console.log('native tools:', [...nativeTools.keys()].join(', '));
const diagnose = nativeTools.get('poe_diagnose_build');
console.log(
  'diagnose params:',
  JSON.stringify(diagnose?.parameters?.properties ? Object.keys(diagnose.parameters.properties) : null)
);
console.log('diagnose output schema:', JSON.stringify(diagnose?.output?.schema)?.slice(0, 120));
const meta = nativeTools.get('poe_copilot');
console.log('meta description bytes:', meta?.description?.length);

// Execute a native tool exactly as the registry would.
const todoResult = await nativeTools.get('poe_manage_todo').execute({ action: 'list', game: 'poe1' }, {});
console.log('poe_manage_todo:', todoResult.text.slice(0, 120).replace(/\n/g, ' | '));
console.log('  render:', JSON.stringify(todoResult.text).slice(0, 60));

const goalsResult = await nativeTools.get('poe_list_goals').execute({}, {});
console.log('poe_list_goals:', goalsResult.text.split('\n')[0]);

const metaResult = await nativeTools
  .get('poe_copilot')
  .execute({ tool: 'upstream_status', args: {} }, {});
console.log('poe_copilot(upstream_status):', metaResult.text.slice(0, 80).replace(/\n/g, ' '));

// A failing tool must throw, not return.
try {
  await nativeTools.get('poe_copilot').execute({ tool: 'nope', args: {} }, {});
  console.log('unknown meta tool: DID NOT THROW (bug)');
} catch (error) {
  console.log('unknown meta tool throws:', String(error.message).slice(0, 60));
}

server.close();
process.exit(0);

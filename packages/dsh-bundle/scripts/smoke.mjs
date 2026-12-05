// Smoke test for the DSH bundle host half: mount the routes on a throwaway
// http server and exercise them the way the panel would.
import http from 'node:http';
import { apply } from '../lib/host.js';

const routes = new Map();
const ctx = {
  webServer: {
    register(route) {
      routes.set(route.path, route.handler);
      return () => routes.delete(route.path);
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
console.log('base', base);
console.log('routes', [...routes.keys()]);

const toolsRes = await fetch(`${base}/poe/api/tools`);
const tools = await toolsRes.json();
console.log('tools status', toolsRes.status, 'count', tools.count);

const appRes = await fetch(`${base}/poe/app`);
const appHtml = await appRes.text();
console.log(
  'app status',
  appRes.status,
  'bytes',
  appHtml.length,
  'booted',
  appHtml.includes('__POE_COPILOT_HOST__="dsh"')
);

const call = async (name, args = {}) => {
  const res = await fetch(`${base}/poe/api/call`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, args })
  });
  const json = await res.json();
  return { status: res.status, json };
};

const goals = await call('list_goals', {});
console.log('list_goals', goals.status, JSON.stringify(goals.json.structuredContent?.goals?.map((g) => g.id)));

const bad = await call('nope');
console.log('unknown tool', bad.status, bad.json.structuredContent?.error?.code);

const state = await call('app_load_state', { game: 'poe1' });
console.log(
  'app_load_state',
  state.status,
  state.json.isError ? `ERROR ${JSON.stringify(state.json.structuredContent?.error)}` : `${state.json.structuredContent?.snapshot?.character?.name} Lv${state.json.structuredContent?.snapshot?.character?.level} gaps red=${state.json.structuredContent?.report?.summary?.red}`
);

server.close();
process.exit(0);

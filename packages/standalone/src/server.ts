/**
 * Standalone HTTP host for the PoE Copilot panel.
 *
 * No DSH and no Antigravity: a plain Node server that serves the same single-file
 * UI build and executes the same tool table from `@poe-copilot/runtime` over HTTP.
 * The UI selects this host through
 * `window.__POE_COPILOT_HOST__ === 'standalone'` + `window.__POE_COPILOT_API__`.
 *
 * Routes (the DSH bundle runs the same protocol under `/poe/api`, so the view
 * layer only needs a different prefix):
 *   GET  /              the panel
 *   GET  /api/health    server + runtime info
 *   GET  /api/tools     tool catalog
 *   POST /api/call      run one tool
 *   GET  /api/stamp     shared data-dir modification stamp
 *   GET  /api/ui-state  cross-harness UI state
 *   PUT  /api/ui-state  patch UI state
 *
 * Configuration: `packages/standalone/config.json` (optional) then env overrides
 * (`POE_STANDALONE_PORT`, `POE_STANDALONE_HOST`, `POE_STANDALONE_DATA`,
 * `POE_STANDALONE_UI`, `POE_COPILOT_ROOT`).
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CopilotRuntime, defineCopilotTools, type ServerConfig } from '@poe-copilot/runtime';
import { describeLlm, resolveLlmConfig, runChat, type ChatMessage } from './llm.js';
import { shellHtml } from './shell.js';

const REPO_ROOT = process.env.POE_COPILOT_ROOT ?? 'E:/worksrc/poe-copilot';
const PACKAGE_DIR = path.dirname(new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const CONFIG_FILE = process.env.POE_STANDALONE_CONFIG ?? path.join(PACKAGE_DIR, 'config.json');

function readJson(file: string): Record<string, unknown> {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
}

const fileConfig = readJson(CONFIG_FILE);
const str = (value: unknown, fallback: string): string =>
  typeof value === 'string' && value.trim() ? value.trim() : fallback;

interface StandaloneConfig extends ServerConfig {
  pipelineRoot: string;
}

function resolveConfig(): StandaloneConfig {
  const dataDir = str(process.env.POE_STANDALONE_DATA, str(fileConfig.dataDir, `${REPO_ROOT}/.data-standalone`));
  return {
    repoRoot: REPO_ROOT,
    dataDir,
    bundledGoalsDir: str(fileConfig.goalsDir, `${REPO_ROOT}/goals`),
    userGoalsDir: `${dataDir}/goals`,
    uiHtmlPath: str(process.env.POE_STANDALONE_UI, str(fileConfig.uiHtml, `${REPO_ROOT}/packages/ui/dist/index.html`)),
    characterMcpEntry: str(
      fileConfig.characterMcp,
      'E:/worksrc/PathOfBuildingCommunity/_bdanalysis/poe-character-mcp/src/index.mjs'
    ),
    tradeMcpEntry: str(fileConfig.tradeMcp, 'E:/worksrc/poe-trade-mcp/src/index.mjs'),
    appraisalMcpEntry: str(fileConfig.appraisalMcp, 'E:/worksrc/poe-trade-mcp/appraisal/index.mjs'),
    pobCalcMcpEntry: str(fileConfig.pobCalcMcp, 'E:/worksrc/pob-calc-mcp/dist/index.js'),
    ninjaMcpEntry: str(fileConfig.ninjaMcp, 'E:/worksrc/poe-ninja-mcp/dist/index.js'),
    nodeExecutable: process.execPath,
    tradeMinIntervalMs: Number(fileConfig.tradeMinIntervalMs) || 1800,
    pipelineRoot: str(fileConfig.pipelineRoot, 'E:/worksrc/PathOfBuildingCommunity/_bdanalysis/poe1_cn'),
    upstreamTimeoutMs: Number(fileConfig.upstreamTimeoutMs) || 120000
  };
}

const cfg = resolveConfig();
const runtime = new CopilotRuntime(cfg);
const llm = resolveLlmConfig(fileConfig, process.env);

// Chat state lives in memory: the standalone host is a local single-user tool, and
// the panel's own state already lives in the shared data dir.
const CHAT_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_HISTORY_MESSAGES = 24;
const chats = new Map<string, { messages: ChatMessage[]; updatedAt: number }>();

function pruneChats(): void {
  const now = Date.now();
  for (const [id, chat] of chats) {
    if (now - chat.updatedAt > CHAT_TTL_MS) chats.delete(id);
  }
}

interface TableEntry {
  definition: { title?: string; description?: string; inputSchema?: Record<string, unknown>; _meta?: Record<string, unknown> };
  handler: (args: any) => Promise<any>;
}

const table = new Map<string, TableEntry>();
defineCopilotTools(
  {
    registerTool(toolName: string, definition: any, handler: any) {
      table.set(toolName, { definition, handler });
      return undefined;
    }
  },
  runtime
);

function writeJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body)
  });
  res.end(body);
}

function readBody(req: IncomingMessage, limitBytes = 4 * 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const BOOT_SCRIPT =
  '<script>window.__POE_COPILOT_HOST__="standalone";window.__POE_COPILOT_API__="/api";</script>';

const STAMP_FILES: Record<string, string> = {
  todos: 'todos.json',
  annotations: 'annotations.json',
  pinned: 'pinned-benchmarks.json',
  dossiers: 'dossiers.json',
  shoppingList: 'shopping-list.json'
};

function stamp(): Record<string, number> {
  const mtime = (target: string): number => {
    try {
      return fs.statSync(target).mtimeMs;
    } catch {
      return 0;
    }
  };
  const out: Record<string, number> = {};
  for (const [key, file] of Object.entries(STAMP_FILES)) {
    out[key] = mtime(path.join(cfg.dataDir, file));
  }
  out.goals = mtime(cfg.userGoalsDir);
  out.treeScans = mtime(path.join(cfg.dataDir, 'tree-scans'));
  return out;
}

let cachedHtml: { mtimeMs: number; body: string } | null = null;

function appHtml(): string {
  const stat = fs.statSync(cfg.uiHtmlPath);
  if (cachedHtml && cachedHtml.mtimeMs === stat.mtimeMs) return cachedHtml.body;
  let html = fs.readFileSync(cfg.uiHtmlPath, 'utf8');
  const head = html.indexOf('</head>');
  html = head === -1 ? `${BOOT_SCRIPT}${html}` : `${html.slice(0, head)}${BOOT_SCRIPT}${html.slice(head)}`;
  cachedHtml = { mtimeMs: stat.mtimeMs, body: html };
  return html;
}

async function handleCall(req: IncomingMessage, res: ServerResponse): Promise<void> {
  let toolName = '';
  let toolArgs: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(await readBody(req)) as { name?: unknown; args?: unknown };
    if (typeof parsed.name !== 'string') throw new Error('name is required');
    toolName = parsed.name;
    toolArgs = (parsed.args && typeof parsed.args === 'object' ? parsed.args : {}) as Record<string, unknown>;
  } catch (error) {
    writeJson(res, 400, {
      isError: true,
      structuredContent: {
        ok: false,
        error: { code: 'BAD_REQUEST', message: error instanceof Error ? error.message : String(error) }
      }
    });
    return;
  }
  const entry = table.get(toolName);
  if (!entry) {
    writeJson(res, 404, {
      isError: true,
      structuredContent: { ok: false, error: { code: 'UNKNOWN_TOOL', message: `no such tool: ${toolName}` } }
    });
    return;
  }
  try {
    const result = await entry.handler(toolArgs);
    writeJson(res, 200, result ?? { ok: true });
  } catch (error) {
    writeJson(res, 500, {
      isError: true,
      structuredContent: {
        ok: false,
        error: { code: 'TOOL_ERROR', message: error instanceof Error ? error.message : String(error) }
      }
    });
  }
}

/**
 * SSE chat endpoint: the model may call tools several times before answering, so
 * every step is streamed as a `data: {json}` event the shell renders live.
 */
async function handleChat(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!llm) {
    writeJson(res, 503, { ok: false, error: 'LLM 未配置：设置 DEEPSEEK_API_KEY 或配置 llm.apiKey' });
    return;
  }
  let payload: { chatId?: unknown; text?: unknown };
  try {
    payload = JSON.parse(await readBody(req, 256 * 1024)) as { chatId?: unknown; text?: unknown };
  } catch {
    writeJson(res, 400, { ok: false, error: 'invalid JSON' });
    return;
  }
  const text = typeof payload.text === 'string' ? payload.text.trim() : '';
  if (!text) {
    writeJson(res, 400, { ok: false, error: 'text is required' });
    return;
  }
  pruneChats();
  const chatId = typeof payload.chatId === 'string' && payload.chatId ? payload.chatId : randomUUID();
  const chat = chats.get(chatId) ?? { messages: [] as ChatMessage[], updatedAt: Date.now() };
  chat.messages.push({ role: 'user', content: text });

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no'
  });
  let closed = false;
  req.on('close', () => {
    closed = true;
  });
  const send = (event: Record<string, unknown>): void => {
    if (closed || res.writableEnded) return;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };

  try {
    send({ type: 'start', chatId, model: llm.model });
    const result = await runChat({
      llm,
      table,
      history: chat.messages,
      onEvent: (event) => send(event as Record<string, unknown>)
    });
    chat.messages = result.messages.slice(-MAX_HISTORY_MESSAGES);
    chat.updatedAt = Date.now();
    chats.set(chatId, chat);
    send({ type: 'done', text: result.text, chatId, rounds: result.rounds, usage: result.usage });
  } catch (error) {
    send({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  } finally {
    if (!res.writableEnded) res.end();
  }
}

/**
 * History payload for the shell's 历史 view: the timeline (which already carries
 * per-snapshot Divine/Chaos and deltas) plus the latest diff. Both are
 * character-mcp tools — this route only gathers them for the page.
 */
async function handleHistory(res: ServerResponse, url: URL): Promise<void> {
  const limit = Math.max(3, Math.min(60, Number(url.searchParams.get('limit')) || 30));
  const characterName = url.searchParams.get('characterName') || undefined;
  try {
    const timeline = await runtime.upstream.getCharacterTimeline({ characterName, limit });
    let diff: unknown = null;
    try {
      diff = await runtime.upstream.getCharacterDiff({ characterName });
    } catch (error) {
      diff = { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    writeJson(res, 200, {
      ok: true,
      characterName: (timeline as { characterName?: string }).characterName ?? characterName ?? null,
      timeline,
      diff
    });
  } catch (error) {
    writeJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
  }
}

async function handleUiState(req: IncomingMessage, res: ServerResponse): Promise<void> {  if (req.method === 'GET') {
    writeJson(res, 200, { ok: true, ...runtime.uiState.read() });
    return;
  }
  if (req.method !== 'PUT' && req.method !== 'POST') {
    writeJson(res, 405, { ok: false, error: 'GET or PUT only' });
    return;
  }
  try {
    const parsed = JSON.parse(await readBody(req, 256 * 1024)) as { patch?: unknown };
    const patch = (parsed.patch && typeof parsed.patch === 'object' ? parsed.patch : parsed) as Record<string, unknown>;
    const next = runtime.uiState.patch(patch as Record<string, unknown>, 'standalone');
    writeJson(res, 200, { ok: true, ...next });
  } catch (error) {
    writeJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
  }
}

const server = http.createServer((req, res) => {
  void (async () => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = url.pathname;

    if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html' || pathname === '/chat' || pathname === '/history')) {
      try {
        const body = shellHtml({
          title: 'PoE Copilot · standalone',
          toolCount: table.size,
          llm: describeLlm(llm)
        });
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'content-length': Buffer.byteLength(body)
        });
        res.end(body);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
        res.end(`shell 渲染失败：${message}`);
      }
      return;
    }
    if (req.method === 'GET' && (pathname === '/panel' || pathname === '/panel/')) {
      try {
        const body = appHtml();
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'content-length': Buffer.byteLength(body)
        });
        res.end(body);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
        res.end(`PoE Copilot UI 未构建：${message}\n请运行 pnpm build:ui`);
      }
      return;
    }
    if (req.method === 'GET' && pathname === '/api/health') {
      writeJson(res, 200, {
        ok: true,
        service: 'poe-copilot-standalone',
        version: '0.2.0',
        uptimeSec: Math.round(process.uptime()),
        tools: table.size,
        dataDir: cfg.dataDir,
        uiHtmlPath: cfg.uiHtmlPath,
        pipelineRoot: cfg.pipelineRoot,
        llm: describeLlm(llm),
        chats: chats.size
      });
      return;
    }
    if (req.method === 'GET' && pathname === '/api/history') {
      await handleHistory(res, url);
      return;
    }
    if (req.method === 'GET' && pathname === '/api/llm') {
      writeJson(res, 200, { ok: true, ...describeLlm(llm) });
      return;
    }
    if (req.method === 'POST' && pathname === '/api/chat') {
      await handleChat(req, res);
      return;
    }
    if (req.method === 'POST' && pathname === '/api/chat/reset') {
      try {
        const parsed = JSON.parse(await readBody(req, 64 * 1024)) as { chatId?: unknown };
        const chatId = typeof parsed.chatId === 'string' ? parsed.chatId : '';
        const removed = chatId ? chats.delete(chatId) : false;
        writeJson(res, 200, { ok: true, removed });
      } catch {
        writeJson(res, 400, { ok: false, error: 'invalid JSON' });
      }
      return;
    }
    if (req.method === 'GET' && pathname === '/api/tools') {
      writeJson(res, 200, { ok: true, count: table.size, tools: [...table.keys()] });
      return;
    }
    if (req.method === 'POST' && pathname === '/api/call') {
      await handleCall(req, res);
      return;
    }
    if (req.method === 'GET' && pathname === '/api/stamp') {
      writeJson(res, 200, { ok: true, ...stamp() });
      return;
    }
    if (pathname === '/api/ui-state') {
      await handleUiState(req, res);
      return;
    }
    writeJson(res, 404, { ok: false, error: `no route: ${req.method} ${pathname}` });
  })().catch((error) => {
    try {
      writeJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
    } catch {
      res.destroy();
    }
  });
});

const port = Number(process.env.POE_STANDALONE_PORT ?? fileConfig.port ?? 4719);
const host = process.env.POE_STANDALONE_HOST ?? str(fileConfig.host, '127.0.0.1');

server.listen(port, host, () => {
  console.log(`[poe-copilot standalone] http://${host}:${port}/`);
  console.log(`  tools: ${table.size}  dataDir: ${cfg.dataDir}`);
  console.log(`  ui: ${cfg.uiHtmlPath}`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}

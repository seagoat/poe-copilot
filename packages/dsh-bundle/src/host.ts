/**
 * DSH host half of the PoE Copilot bundle.
 *
 * Three things, all on the shared runtime:
 *
 *   GET  /poe/app        the copilot UI (same single-file build the Antigravity
 *                        MCP App ships, booted in `dsh` transport mode)
 *   POST /poe/api/call   { name, args } → the shared tool table's result
 *   GET  /poe/api/tools  tool inventory, for debugging
 *   GET  /poe/api/info   native agent tools + resolved config, for debugging
 *
 * plus a curated slice of the same tool table registered as native DSH agent
 * tools, so the conversation can drive PoB math, benchmarks and diagnostics
 * without going through MCP.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  CopilotRuntime,
  defineCopilotTools,
  toolInputJsonSchema,
  type ServerConfig
} from '@poe-copilot/runtime';

export const name = 'poe-copilot-dsh';
export const inject = ['webServer', 'tools'];

const REPO_ROOT = 'E:/worksrc/poe-copilot';

export interface BundleConfig {
  /** Persisted copilot state (todos, custom goals, annotations). Share it with Antigravity. */
  dataDir?: string;
  /** Bundled build-goal.yaml directory. */
  goalsDir?: string;
  /** Single-file UI build. */
  uiHtml?: string;
  characterMcp?: string;
  tradeMcp?: string;
  appraisalMcp?: string;
  pobCalcMcp?: string;
  ninjaMcp?: string;
  /** Minimum spacing between CN trade requests, in ms. */
  tradeMinIntervalMs?: number;
}

/**
 * Tools the conversation drives directly. `app_*` tools stay panel-internal;
 * everything else is reachable through the `poe_copilot` meta-tool.
 */
const NATIVE_TOOLS: ReadonlyArray<readonly [modelName: string, tableName: string]> = [
  ['poe_diagnose_build', 'diagnose_build'],
  ['poe_manage_todo', 'manage_todo'],
  ['poe_list_goals', 'list_goals'],
  ['poe_save_goal', 'save_goal'],
  ['poe_pob_diff_item', 'pob_diff_item'],
  ['poe_pob_simulate_mod', 'pob_simulate_mod'],
  ['poe_benchmark_list', 'app_benchmark_list'],
  ['poe_benchmark_diff', 'benchmark_diff'],
  ['poe_wealth', 'get_wealth'],
  ['poe_my_market', 'my_market'],
  ['poe_meta_overview', 'meta_overview']
];

function resolveConfig(config: BundleConfig): ServerConfig {
  const dataDir = config.dataDir ?? `${REPO_ROOT}/.data`;
  return {
    repoRoot: REPO_ROOT,
    dataDir,
    bundledGoalsDir: config.goalsDir ?? `${REPO_ROOT}/goals`,
    userGoalsDir: `${dataDir}/goals`,
    uiHtmlPath: config.uiHtml ?? `${REPO_ROOT}/packages/ui/dist/index.html`,
    characterMcpEntry:
      config.characterMcp ??
      'E:/worksrc/PathOfBuildingCommunity/_bdanalysis/poe-character-mcp/src/index.mjs',
    tradeMcpEntry: config.tradeMcp ?? 'E:/worksrc/poe-trade-mcp/src/index.mjs',
    appraisalMcpEntry: config.appraisalMcp ?? 'E:/worksrc/poe-trade-mcp/appraisal/index.mjs',
    pobCalcMcpEntry: config.pobCalcMcp ?? 'E:/worksrc/pob-calc-mcp/dist/index.js',
    ninjaMcpEntry: config.ninjaMcp ?? 'E:/worksrc/poe-ninja-mcp/dist/index.js',
    nodeExecutable: process.execPath,
    tradeMinIntervalMs: config.tradeMinIntervalMs ?? 1800,
    upstreamTimeoutMs: 120000
  };
}

interface TableEntry {
  definition: {
    title?: string;
    description?: string;
    inputSchema?: Record<string, unknown>;
    _meta?: Record<string, unknown>;
  };
  handler: (args: any) => Promise<any>;
}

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

/** Same-origin check: the panel is the only browser caller that should reach this API. */
function originAllowed(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // non-browser callers and same-origin form posts
  try {
    const host = req.headers.host;
    return Boolean(host) && new URL(origin).host === host;
  } catch {
    return false;
  }
}

const BOOT_SCRIPT =
  '<script>window.__POE_COPILOT_HOST__="dsh";window.__POE_COPILOT_API__="/poe/api";</script>';

function renderAppHtml(html: string): string {
  const head = html.indexOf('</head>');
  if (head === -1) return `${BOOT_SCRIPT}${html}`;
  return `${html.slice(0, head)}${BOOT_SCRIPT}${html.slice(head)}`;
}

/** The MCP-shaped result's model-facing text. */
function textOf(result: any): string {
  const content = result?.content;
  if (Array.isArray(content)) {
    const line = content.find(
      (part: any) => part?.type === 'text' && typeof part.text === 'string'
    );
    if (line) return line.text as string;
  }
  return JSON.stringify(result?.structuredContent ?? result ?? null, null, 2);
}

function structuredOf(result: any): Record<string, unknown> | undefined {
  const structured = result?.structuredContent;
  if (!structured || typeof structured !== 'object') return undefined;
  // DSH requires lossless JSON: `undefined` object members (an unset gapCode,
  // an absent snapshot id) make a tool result invalid, so normalize through a
  // JSON round-trip before handing it to the registry.
  try {
    return JSON.parse(JSON.stringify(structured)) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

export function apply(ctx: any, config: BundleConfig = {}): void {
  const cfg = resolveConfig(config);
  const runtime = new CopilotRuntime(cfg);

  // ── Session agents, for panel → conversation ───────────────────────────────
  // `agent/created` runs on every entered agent; keep the last one per session
  // so a panel button can wake or contextualize the conversation it sits in.
  const agents = new Map<string, any>();
  let lastAgent: any = null;
  const sessionIdOf = (agent: any): string | undefined =>
    agent?.session?.id ?? agent?.session?.sessionId ?? agent?.sessionId;

  if (typeof ctx.on === 'function') {
    ctx.on('agent/created', ({ agent }: { agent: any }) => {
      lastAgent = agent;
      const id = sessionIdOf(agent);
      if (id) agents.set(id, agent);
    });
    ctx.on('agent/disposed', ({ agent }: { agent: any }) => {
      const id = sessionIdOf(agent);
      if (id && agents.get(id) === agent) agents.delete(id);
      if (lastAgent === agent) lastAgent = null;
    });
  }

  let messageSeq = 0;
  const userMessage = (text: string): unknown => ({
    id: `poe-copilot-${Date.now().toString(36)}-${(messageSeq += 1).toString(36)}`,
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user' }
  });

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

  const runTool = async (toolName: string, args: Record<string, unknown>): Promise<any> => {
    const entry = table.get(toolName);
    if (!entry) throw new Error(`[poe-copilot] 未知工具：${toolName}`);
    const result = await entry.handler(args);
    if (result?.isError) throw new Error(textOf(result));
    return result;
  };

  // ── Native DSH tools ───────────────────────────────────────────────────────
  if (typeof ctx.tools?.register === 'function') {
    for (const [modelName, tableName] of NATIVE_TOOLS) {
      const entry = table.get(tableName);
      if (!entry) continue;
      ctx.effect(() =>
        ctx.tools.register({
          name: modelName,
          description: `[PoE Copilot] ${entry.definition.description ?? tableName}`,
          parameters: toolInputJsonSchema(entry.definition),
          output: {
            schema: {
              type: 'object',
              properties: {
                text: { type: 'string' },
                data: { type: 'object', additionalProperties: true }
              },
              required: ['text'],
              additionalProperties: false
            },
            render: (_args: unknown, value: any) => [{ type: 'text', text: String(value?.text ?? '') }]
          },
          async execute(args: Record<string, unknown>, exec: any) {
            exec?.signal?.throwIfAborted?.();
            const result = await runTool(tableName, args ?? {});
            const data = structuredOf(result);
            return data ? { text: textOf(result), data } : { text: textOf(result) };
          }
        })
      );
    }

    // Long tail: any table tool by name. app_* tools stay panel-internal.
    const catalog = [...table.entries()]
      .filter(([toolName]) => !toolName.startsWith('app_'))
      .map(([toolName, entry]) => {
        const first = (entry.definition.description ?? '').split('\n')[0] ?? '';
        return `- ${toolName}: ${first.slice(0, 130)}`;
      })
      .join('\n');

    ctx.effect(() =>
      ctx.tools.register({
        name: 'poe_copilot',
        description:
          '运行 PoE Copilot 工具表中的任意一条（诊断、目标、待办、估价、仓库、PoB 实算、行情）。' +
          '把工具名放在 tool，参数对象放在 args。可用工具：\n' +
          catalog,
        parameters: {
          type: 'object',
          properties: {
            tool: { type: 'string', description: '工具名，取自描述里的清单' },
            args: {
              type: 'object',
              additionalProperties: true,
              description: '该工具的参数对象；省略即 {}'
            }
          },
          required: ['tool'],
          additionalProperties: false
        },
        output: {
          schema: {
            type: 'object',
            properties: {
              text: { type: 'string' },
              data: { type: 'object', additionalProperties: true }
            },
            required: ['text'],
            additionalProperties: false
          },
          render: (_args: unknown, value: any) => [{ type: 'text', text: String(value?.text ?? '') }]
        },
        async execute(args: Record<string, unknown>, exec: any) {
          exec?.signal?.throwIfAborted?.();
          const toolName = String((args as any)?.tool ?? '');
          const toolArgs =
            (args as any)?.args && typeof (args as any).args === 'object'
              ? ((args as any).args as Record<string, unknown>)
              : {};
          const result = await runTool(toolName, toolArgs);
          const data = structuredOf(result);
          return data ? { text: textOf(result), data } : { text: textOf(result) };
        }
      })
    );
  }

  // ── HTTP routes ────────────────────────────────────────────────────────────
  let cachedHtml: { mtimeMs: number; body: string } | null = null;
  const appHtml = (): string => {
    const stat = fs.statSync(cfg.uiHtmlPath);
    if (cachedHtml && cachedHtml.mtimeMs === stat.mtimeMs) return cachedHtml.body;
    const body = renderAppHtml(fs.readFileSync(cfg.uiHtmlPath, 'utf8'));
    cachedHtml = { mtimeMs: stat.mtimeMs, body };
    return body;
  };

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: '/poe/app',
      handler: (_req: IncomingMessage, res: ServerResponse) => {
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
      }
    })
  );

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: '/poe/api/tools',
      handler: (_req: IncomingMessage, res: ServerResponse) => {
        writeJson(res, 200, {
          ok: true,
          count: table.size,
          tools: [...table.keys()],
          native: NATIVE_TOOLS.map(([modelName]) => modelName)
        });
      }
    })
  );

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: '/poe/api/stamp',
      handler: (_req: IncomingMessage, res: ServerResponse) => {
        // Cheap freshness probe: the panel polls this and re-reads state only
        // when another harness (the MCP server, the agent's native tools)
        // actually wrote something into the shared data dir.
        const mtime = (target: string): number => {
          try {
            return fs.statSync(target).mtimeMs;
          } catch {
            return 0;
          }
        };
        writeJson(res, 200, {
          ok: true,
          todos: mtime(path.join(cfg.dataDir, 'todos.json')),
          annotations: mtime(path.join(cfg.dataDir, 'annotations.json')),
          pinned: mtime(path.join(cfg.dataDir, 'pinned-benchmarks.json')),
          goals: mtime(cfg.userGoalsDir)
        });
      }
    })
  );

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: '/poe/api/agents',
      handler: (req: IncomingMessage, res: ServerResponse) => {
        const probeId = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('sessionId');
        const info: Record<string, unknown> = {
          ok: true,
          sessions: [...agents.keys()],
          last: lastAgent ? sessionIdOf(lastAgent) ?? null : null,
          probe: probeId
        };
        try {
          const viaGet = typeof ctx.get === 'function' ? ctx.get('agents') : undefined;
          info.viaGetKind = typeof viaGet;
          info.viaGetHasGet = typeof viaGet?.get;
          if (probeId && typeof viaGet?.get === 'function') {
            const resolved = viaGet.get(probeId);
            info.resolved = resolved
              ? {
                  id: sessionIdOf(resolved) ?? null,
                  sessionKeys: Object.keys(resolved.session ?? {})
                }
              : null;
          }
        } catch (error) {
          info.viaGetError = error instanceof Error ? error.message : String(error);
        }
        try {
          const direct = ctx.agents;
          info.directKind = typeof direct;
          info.directHasGet = typeof direct?.get;
          if (probeId && typeof direct?.get === 'function') {
            const resolved = direct.get(probeId);
            info.resolved = resolved ? { id: sessionIdOf(resolved) ?? null } : null;
          }
        } catch (error) {
          info.directError = error instanceof Error ? error.message : String(error);
        }
        writeJson(res, 200, info);
      }
    })
  );

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: '/poe/api/inject',
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        if (req.method !== 'POST') {
          writeJson(res, 405, { ok: false, error: 'POST only' });
          return;
        }
        if (!originAllowed(req)) {
          writeJson(res, 403, { ok: false, error: 'origin' });
          return;
        }
        let sessionId: string | undefined;
        let text: string;
        let mode: 'prompt' | 'context';
        try {
          const parsed = JSON.parse(await readBody(req)) as {
            sessionId?: unknown;
            text?: unknown;
            mode?: unknown;
          };
          if (typeof parsed.text !== 'string' || parsed.text.trim() === '') {
            throw new Error('text 不能为空');
          }
          text = parsed.text;
          mode = parsed.mode === 'context' ? 'context' : 'prompt';
          if (typeof parsed.sessionId === 'string' && parsed.sessionId) {
            sessionId = parsed.sessionId;
          }
        } catch (error) {
          writeJson(res, 400, {
            ok: false,
            error: error instanceof Error ? error.message : String(error)
          });
          return;
        }

        try {
          // The agent registry keys sessions by the `session-<uuid>` form while
          // the sidebar DOM may carry either form, so try both spellings.
          const registry = typeof ctx.get === 'function' ? ctx.get('agents') : undefined;
          const candidates: string[] = [];
          if (sessionId) {
            candidates.push(sessionId);
            candidates.push(
              sessionId.startsWith('session-')
                ? sessionId.slice('session-'.length)
                : `session-${sessionId}`
            );
          }
          let agent: any;
          for (const candidate of candidates) {
            agent = registry?.get?.(candidate) ?? agents.get(candidate);
            if (agent) break;
          }
          agent ??= lastAgent;
          if (!agent?.inbox) {
            writeJson(res, 409, {
              ok: false,
              error: '当前没有可用的会话 agent（对话窗口还没跑过一轮？）'
            });
            return;
          }

          const message = userMessage(text);
          // Agent delegates the Inbox surface, so `agent.inject` /
          // `agent.followup` are the public entry points; fall back to the
          // inbox object on builds that expose only that.
          const invoke =
            mode === 'context'
              ? agent.inject ?? agent.inbox?.inject
              : agent.followup ?? agent.inbox?.followup;
          if (typeof invoke !== 'function') throw new Error(`当前 agent 不提供 ${mode} 入口`);
          invoke.call(agent, message);
          writeJson(res, 200, {
            ok: true,
            mode,
            sessionId: sessionIdOf(agent) ?? null,
            queued: true
          });
        } catch (error) {
          writeJson(res, 500, {
            ok: false,
            error: error instanceof Error ? error.message : String(error)
          });
        }
      }
    })
  );

  // Client-half self-check landline: the browser has no console I can read, so
  // the client posts what it managed to register and the host keeps the last one.
  let clientReport: Record<string, unknown> | null = null;
  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: '/poe/api/client-report',
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        if (req.method === 'POST') {
          try {
            const parsed = JSON.parse(await readBody(req)) as Record<string, unknown>;
            clientReport = parsed;
            writeJson(res, 200, { ok: true });
          } catch (error) {
            writeJson(res, 400, {
              ok: false,
              error: error instanceof Error ? error.message : String(error)
            });
          }
          return;
        }
        writeJson(res, 200, { ok: true, report: clientReport });
      }
    })
  );

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: '/poe/api/client',
      handler: (req: IncomingMessage, res: ServerResponse) => {
        // Diagnostic: is this bundle's client half actually in the composed
        // browser graph? `clientModules` is the host-side registry the web shell
        // boots from, so a resolvable path means the module ships to the page.
        const query = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams;
        const probeId = query.get('id') ?? '@local/poe-copilot-dsh';
        const report: Record<string, unknown> = { ok: true, package: probeId };
        try {
          const modules = typeof ctx.get === 'function' ? ctx.get('clientModules') : undefined;
          report.registry = typeof modules;
          const clientPath = modules?.clientPath?.(probeId);
          report.clientPath = clientPath ?? null;
          if (clientPath && probeId === '@local/poe-copilot-dsh') {
            const body = fs.readFileSync(clientPath, 'utf8');
            report.bundle = {
              bytes: body.length,
              hasTabKind: body.includes('poe-copilot'),
              hasSlotKey: body.includes('sidebar.right.pane.tab'),
              hasInjectBridge: body.includes('poe-copilot:inject') || body.includes('inject')
            };
          }
          const graph = modules?.graph?.();
          if (graph && typeof graph === 'object') {
            report.graphKeys = Object.keys(graph);
            const entries = (graph as { entries?: unknown }).entries;
            if (Array.isArray(entries)) {
              report.entryIds = entries
                .map((entry: any) => entry?.id ?? entry?.name ?? null)
                .filter((id: unknown) => typeof id === 'string');
            } else if (entries && typeof entries === 'object') {
              report.entryIds = Object.keys(entries as Record<string, unknown>);
            }
            const serialized = JSON.stringify(graph);
            report.graphHasPoE = serialized.includes('poe-copilot-dsh');
            report.graphHasBetterSidebar = serialized.includes('better-sidebar');
          }
        } catch (error) {
          report.error = error instanceof Error ? error.message : String(error);
        }
        writeJson(res, 200, report);
      }
    })
  );

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: '/poe/api/ui-state',
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        if (!originAllowed(req)) {
          writeJson(res, 403, { ok: false, error: 'origin' });
          return;
        }
        if (req.method === 'GET') {
          writeJson(res, 200, { ok: true, ...runtime.uiState.read() });
          return;
        }
        if (req.method !== 'PUT' && req.method !== 'POST') {
          writeJson(res, 405, { ok: false, error: 'GET/PUT only' });
          return;
        }
        try {
          const parsed = JSON.parse(await readBody(req)) as { patch?: unknown };
          const patch =
            parsed.patch && typeof parsed.patch === 'object'
              ? (parsed.patch as Record<string, unknown>)
              : {};
          const next = runtime.uiState.patch(patch, 'dsh');
          writeJson(res, 200, { ok: true, ...next });
        } catch (error) {
          writeJson(res, 400, {
            ok: false,
            error: error instanceof Error ? error.message : String(error)
          });
        }
      }
    })
  );

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: '/poe/api/info',
      handler: (_req: IncomingMessage, res: ServerResponse) => {
        writeJson(res, 200, {
          ok: true,
          build: 'native-tools-1',
          dataDir: cfg.dataDir,
          userGoalsDir: cfg.userGoalsDir,
          uiHtmlPath: cfg.uiHtmlPath,
          toolCount: table.size,
          nativeTools: NATIVE_TOOLS.map(([modelName, tableName]) => ({ modelName, tableName })),
          upstream: {
            character: cfg.characterMcpEntry,
            trade: cfg.tradeMcpEntry,
            appraisal: cfg.appraisalMcpEntry,
            pobCalc: cfg.pobCalcMcpEntry,
            ninja: cfg.ninjaMcpEntry
          }
        });
      }
    })
  );

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: '/poe/api/call',
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        if (req.method !== 'POST') {
          writeJson(res, 405, {
            isError: true,
            structuredContent: { ok: false, error: { code: 'METHOD', message: 'POST only' } }
          });
          return;
        }
        if (!originAllowed(req)) {
          writeJson(res, 403, {
            isError: true,
            structuredContent: { ok: false, error: { code: 'FORBIDDEN', message: 'origin' } }
          });
          return;
        }
        let toolName: string;
        let toolArgs: Record<string, unknown>;
        try {
          const parsed = JSON.parse(await readBody(req)) as {
            name?: unknown;
            args?: unknown;
          };
          if (typeof parsed.name !== 'string') throw new Error('name is required');
          toolName = parsed.name;
          toolArgs = (parsed.args && typeof parsed.args === 'object' ? parsed.args : {}) as Record<
            string,
            unknown
          >;
        } catch (error) {
          writeJson(res, 400, {
            isError: true,
            structuredContent: {
              ok: false,
              error: {
                code: 'BAD_REQUEST',
                message: error instanceof Error ? error.message : String(error)
              }
            }
          });
          return;
        }
        const entry = table.get(toolName);
        if (!entry) {
          writeJson(res, 404, {
            isError: true,
            structuredContent: {
              ok: false,
              error: { code: 'UNKNOWN_TOOL', message: `no such tool: ${toolName}` }
            }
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
              error: {
                code: 'TOOL_ERROR',
                message: error instanceof Error ? error.message : String(error)
              }
            }
          });
        }
      }
    })
  );
}

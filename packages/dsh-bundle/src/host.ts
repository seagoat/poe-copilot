/**
 * DSH host half of the PoE Copilot bundle.
 *
 * Serves two things from the DSH web server:
 *   GET  /poe/app        the copilot UI (same single-file build the Antigravity
 *                        MCP App ships, booted in `dsh` transport mode)
 *   POST /poe/api/call   { name, args } → the shared tool table's result
 *   GET  /poe/api/tools  tool inventory, for debugging
 *
 * The tool table comes from `@poe-copilot/runtime`, so the panel and the agent
 * exercise exactly the same code as the Antigravity MCP server does.
 */
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ServerConfig } from '@poe-copilot/runtime';
import { CopilotRuntime, defineCopilotTools } from '@poe-copilot/runtime';

export const name = 'poe-copilot-dsh';
export const inject = ['webServer'];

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

/** Same-origin check: the panel is the only thing that should reach this API. */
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

export function apply(ctx: any, config: BundleConfig = {}): void {
  const cfg = resolveConfig(config);
  const runtime = new CopilotRuntime(cfg);

  const handlers = new Map<string, (args: any) => Promise<any>>();
  defineCopilotTools(
    {
      registerTool(toolName: string, _definition: unknown, handler: any) {
        handlers.set(toolName, handler);
        return undefined;
      }
    },
    runtime
  );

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
        writeJson(res, 200, { ok: true, count: handlers.size, tools: [...handlers.keys()] });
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
        let name: string;
        let args: Record<string, unknown>;
        try {
          const parsed = JSON.parse(await readBody(req)) as {
            name?: unknown;
            args?: unknown;
          };
          if (typeof parsed.name !== 'string') throw new Error('name is required');
          name = parsed.name;
          args = (parsed.args && typeof parsed.args === 'object' ? parsed.args : {}) as Record<
            string,
            unknown
          >;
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
        const handler = handlers.get(name);
        if (!handler) {
          writeJson(res, 404, {
            isError: true,
            structuredContent: {
              ok: false,
              error: { code: 'UNKNOWN_TOOL', message: `no such tool: ${name}` }
            }
          });
          return;
        }
        try {
          const result = await handler(args);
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

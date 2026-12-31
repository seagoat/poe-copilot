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
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  CopilotRuntime,
  defineCopilotTools,
  resolvePoEHomeConfig,
  toolInputJsonSchema,
  type ServerConfig
} from '@poe-copilot/runtime';

export const name = 'poe-copilot-dsh';
export const inject = ['webServer', 'tools'];

// This file is built to <repo>/packages/dsh-bundle/lib/host.js. Two layouts exist:
//   * repo checkout  → three levels up is the checkout (packages/ui/dist is here)
//   * installed pkg  → the profile's node_modules copy, which ships ui/index.html
//     and goals/ inside the package (see scripts/build.mjs).
const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const PACKAGE_DIR = path.resolve(HERE, '..');
function detectRepoRoot(): string {
  const candidate = path.resolve(HERE, '..', '..', '..');
  if (fs.existsSync(path.join(candidate, 'packages', 'ui', 'dist', 'index.html'))) return candidate;
  return PACKAGE_DIR;
}
const REPO_ROOT = process.env.POE_COPILOT_ROOT ?? detectRepoRoot();
const BUNDLED_UI = fs.existsSync(path.join(REPO_ROOT, 'packages', 'ui', 'dist', 'index.html'))
  ? path.join(REPO_ROOT, 'packages', 'ui', 'dist', 'index.html')
  : path.join(PACKAGE_DIR, 'ui', 'index.html');
const BUNDLED_GOALS = fs.existsSync(path.join(REPO_ROOT, 'goals'))
  ? path.join(REPO_ROOT, 'goals')
  : path.join(PACKAGE_DIR, 'goals');

// The PoE1 CN data pipeline (fetch / report / PoB export / bundle import) is
// written for Windows PowerShell 5.1 + `curl.exe`. On Windows it just runs. On
// Linux/macOS it also runs — PowerShell 7 is portable and the only Windows-ism
// left is the `curl.exe` name, which a symlink in <home>/tools/bin satisfies —
// so all this host has to do is pick a runner and put that shim on PATH. When
// neither exists we say so instead of failing with `spawn powershell.exe ENOENT`.
// Everything else here is plain Node on every platform: trade, poe.ninja, PoB
// math on an exported XML, diagnostics over an existing snapshot, and the whole
// PoE2 WeGame path.
const PIPELINE_SHIM_DIR = path.join(os.homedir(), '.poe-copilot', 'tools', 'bin');
const PORTABLE_PWSH = path.join(os.homedir(), '.poe-copilot', 'tools', 'pwsh', 'pwsh');

interface PipelineRunner {
  /** Interpreter to spawn. */
  command: string;
  /** Build the argv for one pipeline verb (e.g. `validate`). */
  argv: (script: string, verb: string) => string[];
}

function findPwsh(): string | null {
  const explicit = process.env.POE_PWSH;
  const candidates = [
    explicit,
    PORTABLE_PWSH,
    '/usr/bin/pwsh',
    '/usr/local/bin/pwsh',
    '/opt/microsoft/powershell/7/pwsh',
    '/snap/bin/pwsh'
  ].filter((value): value is string => typeof value === 'string' && value.length > 0);
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // try the next candidate
    }
  }
  // Last resort: whatever `pwsh` on PATH resolves to.
  const probe = spawnSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], {
    encoding: 'utf8',
    timeout: 15000
  });
  return probe.status === 0 ? 'pwsh' : null;
}

function resolvePipelineRunner(): PipelineRunner | null {
  if (process.platform === 'win32') {
    return {
      command: 'powershell.exe',
      argv: (script, verb) => [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        // PS 5.1 writes redirected stdout in the console codepage; force UTF-8 so
        // the Chinese character list survives the trip to the browser page.
        `[Console]::OutputEncoding=[Text.Encoding]::UTF8; & '${script}' ${verb}`
      ]
    };
  }
  const pwsh = findPwsh();
  if (!pwsh) return null;
  return {
    command: pwsh,
    argv: (script, verb) => ['-NoProfile', '-File', script, verb]
  };
}

const PIPELINE_RUNNER = resolvePipelineRunner();
const PIPELINE_SUPPORTED = PIPELINE_RUNNER !== null;
const PIPELINE_UNSUPPORTED_HINT =
  `PoE1 抓取/导入管线需要一个 PowerShell 运行时，本机（${process.platform}）没找到。` +
  '两条路：① 装便携版 PowerShell 7 —— 在仓库里跑 `node scripts/install-pwsh.mjs`（插件安装的在插件目录跑 `node install-pwsh.mjs`），' +
  '它会下载到 ~/.poe-copilot/tools/pwsh 并顺手建 curl.exe 垫片，无需 root；' +
  '② 在 Windows 机器上抓一次（或书签导出后 import），再把整个 ~/.poe-copilot 目录拷过来。' +
  '装好之后本机的抓取、验证登录态、报告、PoB 导出、书签包导入全部可用；' +
  '市集查价、poe.ninja 行情、快照诊断、PoE2（WeGame API）本来就不依赖管线。';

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
  /** PoE1 CN pipeline root (holds session.txt + config.json). Only used by the
   *  local login-session page; overridable when the pipeline lives elsewhere. */
  pipelineRoot?: string;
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
  ['poe_search_trade', 'search_trade'],
  ['poe_evaluate_gear_candidates', 'evaluate_gear_candidates'],
  ['poe_appraise_item', 'appraise_item'],
  ['poe_shopping_list', 'manage_shopping_list'],
  ['poe_manage_dossier', 'manage_dossier'],
  ['poe_pob_diff_item', 'pob_diff_item'],
  ['poe_pob_simulate_mod', 'pob_simulate_mod'],
  ['poe_pob_simulate_gem', 'pob_simulate_gem'],
  ['poe_pob_scan_tree', 'pob_scan_tree'],
  ['poe_evaluate_upgrade_ev', 'evaluate_upgrade_ev'],
  ['poe_generate_loot_filter', 'generate_loot_filter'],
  ['poe_validate_loot_filter', 'validate_loot_filter'],
  ['poe_search_gamedata', 'search_gamedata'],
  ['poe_benchmark_list', 'app_benchmark_list'],
  ['poe_benchmark_diff', 'benchmark_diff'],
  ['poe_wealth', 'get_wealth'],
  ['poe_my_market', 'my_market'],
  ['poe_meta_overview', 'meta_overview'],
  ['poe_poe2_read_items', 'poe2_read_items']
];

/**
 * Resolve an MCP entry from the installed package graph.
 *
 * Bundle-only installs (DSH plugin market / git-ref) get the MCP servers as npm
 * dependencies (git pins in release/dsh-bundle/package.json), so node_modules
 * already holds them — no home config, no clone. Returns null when the package is
 * not installed (dev checkout relying on ~/.poe-copilot/repos).
 */
function resolveInstalled(pkgName: string): string | null {
  try {
    return createRequire(import.meta.url).resolve(pkgName);
  } catch {
    return null;
  }
}

function resolveInstalledFile(pkgName: string, ...parts: string[]): string | null {
  const main = resolveInstalled(pkgName);
  if (!main) return null;
  const target = path.join(path.dirname(main), ...parts);
  return fs.existsSync(target) ? target : null;
}

function resolveInstalledPipeline(): string | null {
  const pkgJson = resolveInstalled('poe1cn-pipeline/package.json');
  return pkgJson ? path.dirname(pkgJson) : null;
}

function resolveConfig(config: BundleConfig): ServerConfig & { pipelineRoot: string } {
  // Everything defaults to the shared home (`$POE_COPILOT_HOME` or ~/.poe-copilot)
  // written by scripts/setup.mjs; the bundle row config only overrides.
  const home = resolvePoEHomeConfig({ repoRoot: REPO_ROOT, overrides: config as Record<string, unknown> });
  const dataDir = home.dataDir;
  // Prefer a usable home-config path, then the installed package, then the default.
  const entry = (homeValue: string, pkgName: string): string => {
    if (fs.existsSync(homeValue)) return homeValue;
    return resolveInstalled(pkgName) ?? homeValue;
  };
  let pipelineRoot = home.pipelineRoot;
  if (!fs.existsSync(path.join(pipelineRoot, 'PoE1CN.ps1'))) {
    pipelineRoot = resolveInstalledPipeline() ?? pipelineRoot;
  }
  // PoE2 live item reader (stash page + 12x5 inventory): env > home config > default checkout path.
  let poe2ReaderScript: string | undefined =
    process.env.POE2_ITEM_READER_SCRIPT || process.env.POE2_READER_SCRIPT || undefined;
  if (!poe2ReaderScript) {
    try {
      const homeCfg = JSON.parse(fs.readFileSync(home.configFile, 'utf8')) as Record<string, unknown>;
      if (typeof homeCfg.poe2ReaderScript === 'string' && homeCfg.poe2ReaderScript.trim()) {
        poe2ReaderScript = path.resolve(homeCfg.poe2ReaderScript.trim());
      }
    } catch {
      // optional
    }
  }
  if (!poe2ReaderScript) {
    const def = 'E:/worksrc/PathOfBuildingCommunity/_bdanalysis/stash_tool/app/PoE2ItemReader.ps1';
    if (fs.existsSync(def)) poe2ReaderScript = def;
  }
  return {
    repoRoot: REPO_ROOT,
    dataDir,
    bundledGoalsDir: config.goalsDir ?? BUNDLED_GOALS,
    userGoalsDir: path.join(home.dataDir, 'goals'),
    uiHtmlPath: fs.existsSync(home.uiHtml) ? home.uiHtml : BUNDLED_UI,
    characterMcpEntry: entry(home.characterMcp, 'poe-character-mcp'),
    tradeMcpEntry: entry(home.tradeMcp, 'poe-trade-mcp'),
    // The appraisal server ships next to the trade entry inside its package.
    appraisalMcpEntry:
      fs.existsSync(home.appraisalMcp) ? home.appraisalMcp : (resolveInstalledFile('poe-trade-mcp', 'appraisal.mjs') ?? home.appraisalMcp),
    pobCalcMcpEntry: entry(home.pobCalcMcp, 'pob-calc-mcp'),
    ninjaMcpEntry: entry(home.ninjaMcp, 'poe-ninja-mcp'),
    nodeExecutable: process.execPath,
    tradeMinIntervalMs: config.tradeMinIntervalMs ?? 1800,
    pipelineRoot,
    upstreamTimeoutMs: 120000,
    poe2ReaderScript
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

/** Pinned commits the release ships (repos.json next to this bundle). Empty for
 * installs that resolve the MCP servers from node_modules instead of the bootstrap
 * cache — those are versioned by their package manager and need no pin check. */
function releasePins(): Record<string, string> {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(PACKAGE_DIR, 'repos.json'), 'utf8')) as {
      repos?: Record<string, string>;
    };
    return raw.repos ?? {};
  } catch {
    return {};
  }
}

/** The repo directory owning `entry`, found by walking up to a segment named `name`. */
function repoDirOf(entry: string, name: string): string | null {
  let dir = entry;
  for (let depth = 0; depth < 6; depth += 1) {
    dir = path.dirname(dir);
    if (path.basename(dir) === name) return dir;
  }
  return null;
}

/**
 * True when a bootstrapped repo no longer matches its pin in repos.json: a release
 * that bumped the pin, or a directory installed before pins were recorded (no `.pin`).
 * Either way the cached copy is stale, and without this check a bumped pin reached
 * nobody — bootstrap only ever noticed missing files, so existing installs stayed on
 * the commit they first downloaded and pipeline fixes never shipped.
 */
function pinsDrifted(candidate: ServerConfig & { pipelineRoot: string }): boolean {
  const pins = releasePins();
  const owned: Array<[string, string]> = [
    ['poe-character-mcp', candidate.characterMcpEntry],
    ['poe-trade-mcp', candidate.tradeMcpEntry],
    ['pob-calc-mcp', candidate.pobCalcMcpEntry],
    ['poe-ninja-mcp', candidate.ninjaMcpEntry],
    ['poe1cn-pipeline', path.join(candidate.pipelineRoot, 'PoE1CN.ps1')]
  ];
  for (const [name, entry] of owned) {
    const pinned = pins[name];
    if (!pinned) continue;
    const dir = repoDirOf(entry, name);
    if (!dir) continue;
    let recorded = '';
    try {
      recorded = fs.readFileSync(path.join(dir, '.pin'), 'utf8').trim();
    } catch {
      recorded = '';
    }
    if (recorded !== pinned) return true;
  }
  return false;
}

export function apply(ctx: any, config: BundleConfig = {}): void {
  // Non-Windows: hand the pipeline a working interpreter and the `curl.exe` shim
  // before any MCP child spawns — those children inherit this process's env, and
  // poe-character-mcp reads POE1CN_PS for its own pipeline actions.
  if (PIPELINE_RUNNER && process.platform !== 'win32') {
    process.env.POE1CN_PS = PIPELINE_RUNNER.command;
    const parts = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
    if (!parts.includes(PIPELINE_SHIM_DIR)) {
      process.env.PATH = [PIPELINE_SHIM_DIR, ...parts].join(path.delimiter);
    }
  }
  // Bundle-only installs (market / git-ref) have no home-config MCP paths yet: the
  // release ships bootstrap.mjs + repos.json, so fetch the pinned prebuilt repos on
  // first activation. One-time and synchronous on purpose — the runtime cannot be
  // built before its upstream entries exist, and a half-working panel is worse than
  // one slow first start (subsequent starts read the written home config).
  const needsBootstrap = (candidate: ServerConfig & { pipelineRoot: string }): boolean => {
    const entries = [
      candidate.characterMcpEntry,
      candidate.tradeMcpEntry,
      candidate.pobCalcMcpEntry,
      candidate.ninjaMcpEntry,
      path.join(candidate.pipelineRoot, 'PoE1CN.ps1')
    ];
    if (entries.some((entry) => !fs.existsSync(entry))) return true;
    return pinsDrifted(candidate);
  };
  const initial = resolveConfig(config);
  if (needsBootstrap(initial)) {
    const script = path.join(PACKAGE_DIR, 'bootstrap.mjs');
    if (fs.existsSync(script)) {
      process.stderr.write('[poe-copilot] first run: downloading MCP servers + pipeline (~10-60s)…\n');
      spawnSync(process.execPath, [script], { stdio: 'inherit', timeout: 240_000 });
    }
  }
  const cfg = resolveConfig(config);

  // One cookie, one file. The login page (/poe/session) writes
  // <pipelineRoot>/session.txt and the pipeline reads exactly that; poe-trade-mcp
  // has its own candidate list whose defaults are Windows dev paths
  // (poe-trade-mcp/src/config.mjs DEFAULT_SESSION_FILES), so on any other install it
  // finds no POESESSID and the panel reports "market tools have no credentials" while
  // the session badge next to it is green. Point it at the same file. MCP children
  // inherit this process's env and spawn after this line.
  if (!process.env.POE_TRADE_SESSION_FILE) {
    process.env.POE_TRADE_SESSION_FILE = path.join(cfg.pipelineRoot, 'session.txt');
  }

  // The pipeline's own config.json (account + character) is local state and ships
  // only as config.example.json. Bundle-first installs never ran setup.mjs, so
  // `validate` would die with "Config file not found" before it ever reached the
  // network. Seed it from the example: the placeholders satisfy the required keys,
  // `validate` lists the account's characters regardless of accountName, and the
  // panel's account switch then writes the real account/character in.
  const seedPipelineConfig = (root: string): void => {
    const target = path.join(root, 'config.json');
    const example = path.join(root, 'config.example.json');
    if (fs.existsSync(target) || !fs.existsSync(example)) return;
    try {
      const seeded = JSON.parse(fs.readFileSync(example, 'utf8')) as Record<string, any>;
      if (process.platform !== 'win32') {
        // The example is a Windows install; only the interpreter name actually
        // differs for a workflow that would run here.
        seeded.warehouse = { ...(seeded.warehouse ?? {}), pythonExe: 'python3' };
      }
      fs.writeFileSync(target, JSON.stringify(seeded, null, 2) + '\n', 'utf8');
    } catch {
      // A missing seed only downgrades the first validate to "config not found".
    }
  };
  seedPipelineConfig(cfg.pipelineRoot);

  const runtime = new CopilotRuntime(cfg);

// PREWARM: first panel open otherwise waits for the PoB calculation MCP to boot and
// the tree scan to run (~10s). Warm the dashboard for the last active game in the
// background once the host is up.
setTimeout(() => {
  const remembered = runtime.uiState.read().ui?.activeGame;
  const game = remembered === 'poe2' ? 'poe2' : 'poe1';
  void runtime.prewarmDashboard(game);
}, 400);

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

  // ── Runtime skills (model-invocable workflows) ─────────────────────────────
  // 1) `poe-desktop-operator`: DSH ships `cua_run_code` to standard agents, so the
  //    plugin contributes how to combine PoE tools with Computer Use (trade site,
  //    market stall, read-only in-game checks) and where the safety boundaries are
  //    (confirm whispers/trades, never automate gameplay).
  // 2) `poe-gear-eval` (F-014): the standard whole-build, cost-aware gear upgrade
  //    evaluation workflow/template — multi-dimensional % gains, real cost and
  //    cost-efficiency, ranked recommendations with an explicit focus.
  // Registered through ctx.skills; skipped transparently on hosts without it.
  const RUNTIME_SKILLS: Array<{ name: string; file: string; description: string }> = [
    {
      name: 'poe-desktop-operator',
      file: 'poe-desktop-operator.md',
      description:
        '用 DSH 的 Computer Use（cua_run_code）配合 PoE Copilot 工具操作市集网页、个人摊位与游戏界面：打开交易链接、核对挂单/物价、读取仓库与角色面板、在用户确认后发私聊或改价。涉及点击/截图/浏览器/游戏窗口时先读本技能。'
    },
    {
      name: 'poe-gear-eval',
      file: 'poe-gear-eval.md',
      description:
        '装备升级/换装/市集候选的标准量化评估流程：对当前整套 build 做 PoB 前后实算，给多维百分比增益、真实成本与性价比、综合加权排序和推荐重点。用户问“换什么装备/值不值得买/提升多少/市集哪件好/为什么推荐它”时先读本技能，不要孤立看单件装备或只推三条词缀分。'
    }
  ];
  ctx.inject(['skills'], (skillCtx: any) => {
    for (const skill of RUNTIME_SKILLS) {
      try {
        const skillFile = path.join(PACKAGE_DIR, 'docs', 'skills', skill.file);
        if (!fs.existsSync(skillFile)) continue;
        const content = fs
          .readFileSync(skillFile, 'utf8')
          .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
          .trim();
        if (!content) continue;
        const register = () =>
          skillCtx.skills.register({
            name: skill.name,
            description: skill.description,
            source: 'runtime',
            provider: 'poe-copilot-dsh',
            content
          });
        if (typeof skillCtx.effect === 'function') skillCtx.effect(register);
        else register();
      } catch (error) {
        process.stderr.write(
          `[poe-copilot] ${skill.name} skill skipped: ${error instanceof Error ? error.message : String(error)}\n`
        );
      }
    }
  });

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

    // Login session probe: lets the conversation notice an expired POESESSID and
    // point the user at the local page instead of asking for the cookie in chat.
    ctx.effect(() =>
      ctx.tools.register({
        name: 'poe_session_check',
        description:
          '[PoE Copilot] 检查国服登录态（POESESSID）：是否已保存、写入时间、最近一次抓取是否因 401 失败，' +
          '并给出本机保存页 /poe/session。返回里永远没有 cookie 值——不要把 POESESSID 粘到对话里，' +
          '让用户打开那个页面粘贴，页面会直接写 session.txt。',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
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
        async execute() {
          const status = readSessionStatus();
          const expired = Boolean(status.expired);
          const last = (status.lastFailure ?? null) as { snapshotId?: string } | null;
          const lines = [
            `登录态：${status.present ? (expired ? '已保存但已过期（最近一次抓取 401）' : '已保存') : '未配置'}`,
            status.savedAt ? `写入时间：${String(status.savedAt)}` : '',
            last?.snapshotId ? `最近失败快照：${last.snapshotId}` : '',
            expired || !status.present
              ? '处理：在本机打开 http://127.0.0.1:3080/poe/session 重新粘贴 POESESSID（页面直接写 session.txt，不经过对话）。'
              : ''
          ].filter(Boolean);
          return { text: lines.join('\n'), data: status };
        }
      })
    );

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

  // ── PoE1 CN login session (POESESSID) ──────────────────────────────────────
  // The cookie must never pass through the model, a tool argument or a
  // transcript: the browser page posts it straight to this local route, which
  // writes the pipeline's session.txt. Status responses never echo the value.
  const sessionFile = (): string => {
    try {
      const raw = JSON.parse(
        fs.readFileSync(path.join(cfg.pipelineRoot, 'config.json'), 'utf8')
      ) as { sessionFile?: unknown };
      if (typeof raw.sessionFile === 'string' && raw.sessionFile) {
        return path.join(cfg.pipelineRoot, raw.sessionFile);
      }
    } catch {
      // fall through to the conventional name
    }
    return path.join(cfg.pipelineRoot, 'session.txt');
  };

  const readSessionStatus = (): Record<string, unknown> => {
    const file = sessionFile();
    let text = '';
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      text = '';
    }
    let savedAt: string | null = null;
    try {
      savedAt = fs.statSync(file).mtime.toISOString();
    } catch {
      savedAt = null;
    }
    // Newest failed snapshot carries the last 401 (if that is why it failed).
    let lastFailure: Record<string, unknown> | null = null;
    try {
      const dir = path.join(cfg.pipelineRoot, 'data', 'failed');
      const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
      const newest = files[files.length - 1];
      if (newest) {
        const raw = JSON.parse(fs.readFileSync(path.join(dir, newest), 'utf8')) as Record<string, unknown>;
        const errors = Array.isArray(raw.errors) ? raw.errors.map(String) : [];
        lastFailure = {
          snapshotId: typeof raw.snapshotId === 'string' ? raw.snapshotId : newest.replace(/\.json$/, ''),
          at: typeof raw.startedAt === 'string' ? raw.startedAt : null,
          error: errors[0] ?? (typeof raw.error === 'string' ? raw.error : null)
        };
      }
    } catch {
      lastFailure = null;
    }
    // Only a 401 that happened AFTER the cookie was last written counts: an old
    // failure record must not keep the badge red once the user refreshed it.
    const failureAt = lastFailure && lastFailure.at ? Date.parse(String(lastFailure.at)) : 0;
    const savedMs = savedAt ? Date.parse(savedAt) : 0;
    const expired = Boolean(
      lastFailure && /401/.test(String(lastFailure.error ?? '')) && failureAt > savedMs
    );
    return {
      ok: true,
      present: /POESESSID\s*=/.test(text),
      savedAt,
      bytes: text.length,
      pipelineRoot: cfg.pipelineRoot,
      sessionFile: file,
      loginUrl: 'https://poe.game.qq.com/',
      pageUrl: '/poe/session',
      expired,
      lastFailure
    };
  };

  const sessionPage = (): string => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>PoE 登录态（POESESSID）· v3</title>
<style>
body{font:14px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;background:#0f1115;color:#e6e6e6;margin:0;padding:22px}
.wrap{max-width:760px;margin:0 auto}
h1{font-size:18px;margin:0 0 2px}
.muted{color:#8a8f98}
.card{background:#171a21;border:1px solid #262b35;border-radius:10px;padding:14px 16px;margin:12px 0}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
button,a.btn{background:#2a6df4;color:#fff;border:0;border-radius:8px;padding:8px 14px;font-size:13px;cursor:pointer;text-decoration:none}
button.ghost,a.ghost{background:#232833;color:#dfe3ea}
input[type=text]{flex:1;min-width:280px;background:#0f1115;border:1px solid #2b313d;border-radius:8px;color:#e6e6e6;padding:9px 10px;font-family:ui-monospace,Consolas,monospace}
.ok{color:#4ade80}.bad{color:#f87171}.warn{color:#fbbf24}
code{background:#0f1115;padding:1px 5px;border-radius:4px}
ol{margin:6px 0 0 18px;padding:0}
</style></head><body><div class="wrap">
<h1>PoE 登录态（POESESSID）</h1>
<div class="muted">只写入本机 <code id="path">…</code>；不经过对话，也不上传。</div>
${PIPELINE_SUPPORTED
  ? ''
  : `<div class="card" style="border-color:#7c2d12"><b class="warn">本机不运行 PoE1 抓取管线</b>
<div class="muted" style="margin-top:6px">${PIPELINE_UNSUPPORTED_HINT}</div>
<div class="muted" style="margin-top:6px">因此「验证登录态」和「导入快照」在这里会直接返回这条说明，不会再报 <code>spawn powershell.exe ENOENT</code>。</div></div>`}

<div class="card"><div class="row"><b>当前状态：</b><span id="state" class="muted">检测中…</span></div>
<div class="muted" id="meta" style="margin-top:6px"></div>
<div class="row" style="margin-top:10px">
<a class="btn ghost" href="https://poe.game.qq.com/" target="_blank" rel="noreferrer">打开登录页</a>
<button class="ghost" id="refresh">重新检测</button>
<button id="verify">验证登录态</button></div>
<div class="muted" id="vmsg" style="margin-top:8px"></div></div>

<div class="card"><b>粘贴 Cookie</b>
<div class="muted" style="margin:4px 0 8px">支持整段 <code>POESESSID=…; POETOKEN=…</code>，也支持只粘贴 32 位值。</div>
<div class="row"><input type="text" id="cookie" placeholder="POESESSID=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" autocomplete="off" spellcheck="false">
<button id="save">保存到本机</button></div>
<div id="msg" style="margin-top:8px"></div></div>

<div class="card"><b>怎么拿到它</b>
<ol>
<li>用 Chrome/Edge 登录 <a href="https://poe.game.qq.com/" target="_blank" rel="noreferrer">poe.game.qq.com</a>，确认能看到自己的角色。</li>
<li>按 <code>F12</code> → <b>Application / 应用</b> → <b>Cookies</b> → 选 <code>https://poe.game.qq.com</code> → 复制 <code>POESESSID</code> 的值。</li>
<li>或者：Network 里对任意返回角色数据的请求右键 <b>Copy as cURL</b>，把整段 cookie 粘贴到上面。</li>
</ol>
<p class="muted" style="margin-top:8px">安全提醒：POESESSID 等于账号登录态，不要发给别人；这里只写本机文件。</p></div>

<div class="card"><b>免 Cookie：书签导出角色数据</b>
<div class="muted" style="margin:4px 0 8px">把下面链接拖到书签栏，在已登录的 <code>poe.game.qq.com</code> 页面点它，选择角色 → 自动拉取并复制数据。回到本页粘贴到下面，点「导入」即可建成一个本地快照（完全不读 cookie）。</div>
<a class="btn ghost" id="bm" href="javascript:void(0)">PoE 导出角色数据</a>
<div style="margin-top:10px"><textarea id="bundle" rows="3" placeholder="粘贴书签复制的 JSON" style="width:100%;box-sizing:border-box;background:#0f1115;border:1px solid #2b313d;border-radius:8px;color:#e6e6e6;padding:8px;font-family:ui-monospace,Consolas,monospace"></textarea></div>
<div class="row" style="margin-top:8px"><button id="import">导入到本地快照</button><span id="imsg" class="muted"></span></div>
</div>
<div class="muted" style="margin-top:16px;font-size:12px">page v3 · 过期时用「粘贴 Cookie」或「免 Cookie 书签导出」，两者都不经过对话</div>
<script>
var $=function(id){return document.getElementById(id);};
function setState(text,cls){var el=$('state');el.textContent=text;el.className=cls||'';}
function esc(t){return String(t==null?'':t).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
function refresh(){setState('检测中…','muted');$('meta').textContent='';fetch('/poe/api/session',{cache:'no-store'}).then(function(r){return r.json();}).then(function(j){
  $('path').textContent=j.sessionFile||'?';
  // Trust the server-side expired flag (it compares the 401 time against the cookie
  // write time). Deriving it from lastFailure alone made a stale 401 keep the badge
  // red forever, even right after pasting a fresh cookie.
  var failAt=j.lastFailure&&j.lastFailure.at?Date.parse(j.lastFailure.at):0;
  var savedAt=j.savedAt?Date.parse(j.savedAt):0;
  if(!j.present){setState('未配置','warn');}
  else if(j.expired){setState('已过期（写入后有抓取返回 401）','bad');}
  else {setState('已保存'+(j.savedAt?' · '+new Date(j.savedAt).toLocaleString():''),'ok');}
  var meta=[];
  if(j.accountName)meta.push('配置账号：'+j.accountName+(j.league?' / '+j.league:''));
  if(j.targetCharacter)meta.push('配置目标角色：'+j.targetCharacter);
  if(j.sessionFile)meta.push('文件：'+j.sessionFile);
  if(j.savedAt)meta.push('写入：'+new Date(j.savedAt).toLocaleString());
  if(j.lastFailure&&j.lastFailure.snapshotId){
    meta.push('最近失败快照：'+j.lastFailure.snapshotId+(failAt&&savedAt&&failAt<=savedAt?'（早于本次写入，已忽略）':''));
  }
  meta.push('检测于 '+new Date().toLocaleTimeString());
  $('meta').textContent=meta.join(' · ');
}).catch(function(e){setState('检测失败：'+e.message,'bad');});}
$('refresh').onclick=refresh;
$('verify').onclick=function(){
  $('vmsg').textContent='验证中（约 2-4 秒，会真的连一次国服接口）…';
  fetch('/poe/api/session/verify',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})
   .then(function(r){return r.json();}).then(function(j){
     var tail=((j.lines||[]).slice(-4)).join(' · ');
     var target=j.targetCharacter?'<div class="muted" style="margin-top:4px">当前配置目标：'+(j.accountName?esc(j.accountName)+' / ':'')+'<b>'+esc(j.targetCharacter)+
       '</b> —— POESESSID 是账号级凭证；这里列的是<b>配置账号</b>下的全部角色（角色列表接口不校验账号归属）。换账号要改配置。</div>':'';
     if(j.trade){target+='<div class="muted">交易 API 校验：'+(j.trade.ok?'<span class="ok">通过</span>':'<span class="bad">'+esc(j.trade.message)+'</span>')+'</div>';}
     if(j.ok){$('vmsg').innerHTML='<span class="ok">✓ 登录态可用</span> '+(tail||'')+target;}
     else {$('vmsg').innerHTML='<span class="bad">✗ '+(j.unauthorized?'POESESSID 无效/已过期':(j.pipelineSupported===false?'本机不运行 PoE1 管线':'验证失败（exit '+j.exitCode+'）'))+'</span> '+(j.hint?esc(j.hint):(tail||''))+target;}
     refresh();
   }).catch(function(e){$('vmsg').innerHTML='<span class="bad">'+e.message+'</span>';});
};
$('save').onclick=function(){
  var v=$('cookie').value.trim();
  if(!v){$('msg').innerHTML='<span class="bad">请先粘贴</span>';return;}
  fetch('/poe/api/session',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({cookie:v})})
   .then(function(r){return r.json();}).then(function(j){
     $('msg').innerHTML=j.ok?'<span class="ok">已保存：'+(j.sessionFile||'')+'</span>':'<span class="bad">'+(j.error||'保存失败')+'</span>';
     $('cookie').value='';if(j.ok)refresh();});
};
async function exportBundle(){
  var req=async function(url,body){
    var headers={'X-Requested-With':'XMLHttpRequest'};
    if(body)headers['Content-Type']='application/x-www-form-urlencoded; charset=UTF-8';
    var r=await fetch(url,{method:body?'POST':'GET',credentials:'same-origin',headers:headers,body:body});
    if(!r.ok)throw new Error('请求失败（'+r.status+'）');
    var d=await r.json();
    if(d&&d.error)throw new Error(d.message||d.error);
    return d;
  };
  try{
    var cr=await req('/character-window/get-characters');
    var chars=Array.isArray(cr)?cr:(cr&&cr.characters)||(cr&&cr.data&&cr.data.characters)||[];
    if(!chars.length){alert('未找到角色，请确认已登录国服官网');return;}
    var acc='';
    try{var pf=await req('/api/profile');acc=(pf&&(pf.name||pf.accountName||pf.account_name))||'';}catch(e){}
    var ov=document.createElement('div');
    ov.style='position:fixed;inset:0;background:#000c;z-index:2147483647;display:flex;align-items:center;justify-content:center';
    var pn=document.createElement('div');
    pn.style='background:#fff;color:#000;padding:20px;border-radius:8px;min-width:300px;font-family:sans-serif';
    pn.innerHTML='<h3 style="margin:0 0 12px">选择要导出的角色</h3>';
    var sel=document.createElement('select');
    sel.style='width:100%;padding:8px;margin-bottom:12px';
    for(var i=0;i<chars.length;i++){
      var c=chars[i];var o=document.createElement('option');o.value=c.name;
      o.textContent=c.name+' (Lv.'+(c.level||'?')+' '+(c.class||c.className||'')+')';
      sel.appendChild(o);
    }
    var okBtn=document.createElement('button');okBtn.textContent='导出并复制';okBtn.style='padding:8px 14px;margin-right:8px';
    var noBtn=document.createElement('button');noBtn.textContent='取消';noBtn.onclick=function(){ov.remove();};
    okBtn.onclick=async function(){
      okBtn.disabled=true;okBtn.textContent='拉取中…';
      try{
        var body=new URLSearchParams({realm:'pc',character:sel.value});
        if(acc)body.set('accountName',acc);
        var res=await Promise.all([
          req('/character-window/get-items',body.toString()),
          req('/character-window/get-passive-skills',body.toString())
        ]);
        var items=res[0],passives=res[1];
        var bundle={schema:'poe1cn-browser-export',capturedAt:new Date().toISOString(),accountName:acc,character:sel.value,
          league:(items&&items.character&&items.character.league)||'',realm:'pc',baseUrl:location.origin,
          responses:{characters:cr,items:items,passives:passives}};
        var text=JSON.stringify(bundle);
        try{await navigator.clipboard.writeText(text);}catch(e){var ta=document.createElement('textarea');ta.value=text;document.body.appendChild(ta);ta.select();document.execCommand('copy');ta.remove();}
        alert('已复制角色数据：回到 Copilot 登录态页面，粘贴后点「导入到本地快照」');
        ov.remove();
      }catch(e){okBtn.disabled=false;okBtn.textContent='导出并复制';alert(e&&e.message?e.message:'导出失败');}
    };
    pn.append(sel,okBtn,noBtn);ov.appendChild(pn);document.body.appendChild(ov);
  }catch(e){alert(e&&e.message?e.message:'角色列表获取失败');}
}
$('bm').href='javascript:('+exportBundle.toString()+')()';
$('import').onclick=function(){
  var v=$('bundle').value.trim();
  if(!v){$('imsg').innerHTML='<span class="bad">请先粘贴书签复制的 JSON</span>';return;}
  $('imsg').textContent='导入中…';
  fetch('/poe/api/browser-export',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({bundle:v})})
   .then(function(r){return r.json();}).then(function(j){
     if(j.ok){$('imsg').innerHTML='<span class="ok">已导入快照 '+(j.snapshotId||'')+'（'+(j.characterName||'')+'）</span>';$('bundle').value='';refresh();}
     else{$('imsg').innerHTML='<span class="bad">'+esc(j.error||j.hint||'导入失败')+'</span>';}
   }).catch(function(e){$('imsg').innerHTML='<span class="bad">'+e.message+'</span>';});
};
refresh();setInterval(refresh,15000);
</script>
</div></body></html>`;

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: '/poe/api/session',
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        if (req.method === 'GET') {
          // Merge the shared runtime's view (it also reports the pipeline's target
          // character) with this host's local status reader.
          const local = readSessionStatus();
          const shared = runtime.readSessionStatus();
          writeJson(res, 200, {
            ...local,
            expired: shared.expired,
            targetCharacter: shared.targetCharacter,
            accountName: shared.accountName,
            league: shared.league,
            platform: process.platform,
            pipelineSupported: PIPELINE_SUPPORTED,
            hint: PIPELINE_SUPPORTED ? null : PIPELINE_UNSUPPORTED_HINT
          });
          return;
        }
        if (req.method !== 'POST') {
          writeJson(res, 405, { ok: false, error: 'GET or POST only' });
          return;
        }
        if (!originAllowed(req)) {
          writeJson(res, 403, { ok: false, error: 'origin' });
          return;
        }
        try {
          const body = JSON.parse(await readBody(req, 64 * 1024)) as { cookie?: unknown };
          const input = typeof body.cookie === 'string' ? body.cookie : '';
          const match =
            input.match(/POESESSID\s*=\s*([0-9a-fA-F]{32})/) || input.match(/^\s*([0-9a-fA-F]{32})\s*$/);
          if (!match) {
            writeJson(res, 400, {
              ok: false,
              error: '未找到 32 位 POESESSID：可粘贴整段 Cookie 行或 32 位值'
            });
            return;
          }
          const file = sessionFile();
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, `POESESSID=${match[1].toLowerCase()}\n`, { encoding: 'utf8' });
          writeJson(res, 200, { ok: true, savedAt: new Date().toISOString(), sessionFile: file });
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
      path: '/poe/api/browser-export',
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        // Cookie-free import path: the bookmarklet on the official site copies a
        // bundle to the clipboard (HttpOnly makes the cookie unreadable from JS),
        // the user pastes it here, and the pipeline's own importer turns it into a
        // normal snapshot. Same server-side importer as `import_bundle`.
        if (req.method !== 'POST') {
          writeJson(res, 405, { ok: false, error: 'POST only' });
          return;
        }
        if (!originAllowed(req)) {
          writeJson(res, 403, { ok: false, error: 'origin' });
          return;
        }
        if (!PIPELINE_SUPPORTED) {
          // Turning a bundle into a snapshot is a pipeline verb (BrowserImport.ps1),
          // so a non-Windows host can receive the JSON but cannot ingest it.
          writeJson(res, 501, {
            ok: false,
            pipelineSupported: false,
            hint: PIPELINE_UNSUPPORTED_HINT
          });
          return;
        }
        try {
          const body = JSON.parse(await readBody(req, 8 * 1024 * 1024)) as { bundle?: unknown };
          const raw = typeof body.bundle === 'string' ? JSON.parse(body.bundle) : body.bundle;
          if (!raw || typeof raw !== 'object') throw new Error('bundle 不是有效 JSON');
          const bundle = raw as Record<string, any>;
          const responses = (bundle.responses && typeof bundle.responses === 'object'
            ? bundle.responses
            : {}) as Record<string, any>;
          if (!responses.items || !Array.isArray(responses.items.items)) {
            throw new Error('缺少 responses.items.items（书签是不是导出失败了？）');
          }
          if (!responses.passives || !Array.isArray(responses.passives.hashes)) {
            throw new Error('缺少 responses.passives.hashes');
          }
          const characterLeague = responses.items?.character?.league;
          const normalized = {
            schema: 'poe1cn-browser-export',
            capturedAt: typeof bundle.capturedAt === 'string' ? bundle.capturedAt : new Date().toISOString(),
            accountName: typeof bundle.accountName === 'string' ? bundle.accountName : '',
            character: typeof bundle.character === 'string' ? bundle.character : '',
            league: typeof bundle.league === 'string' ? bundle.league : typeof characterLeague === 'string' ? characterLeague : '',
            realm: typeof bundle.realm === 'string' ? bundle.realm : 'pc',
            baseUrl: typeof bundle.baseUrl === 'string' ? bundle.baseUrl : 'https://poe.game.qq.com',
            responses: { ...responses }
          };
          const dir = path.join(cfg.pipelineRoot, 'data', 'incoming');
          fs.mkdirSync(dir, { recursive: true });
          const file = path.join(dir, `browser-export-${Date.now()}.json`);
          fs.writeFileSync(file, JSON.stringify(normalized), 'utf8');
          const imported = await runtime.upstream.importBrowserBundle(file);
          let history: unknown = null;
          if (imported && imported.ok && imported.snapshotId) {
            try {
              history = await runtime.upstream.ingestHistory([String(imported.snapshotId)]);
            } catch (error) {
              history = { ok: false, error: error instanceof Error ? error.message : String(error) };
            }
          }
          writeJson(res, imported && imported.ok ? 200 : 400, {
            ok: Boolean(imported && imported.ok),
            snapshotId: imported?.snapshotId ?? null,
            characterName: imported?.characterName ?? null,
            league: imported?.league ?? null,
            warnings: imported?.warnings ?? [],
            history,
            file
          });
        } catch (error) {
          writeJson(res, 400, {
            ok: false,
            error: error instanceof Error ? error.message : String(error)
          });
        }
      }
    })
  );

  // The character-list endpoint accepts ANY accountName as long as the session is
  // valid, so it proves the cookie works but not which account it belongs to.
  // Probe the trade API too (that one is account-bound). Split out so the
  // non-Windows branch below can still report it.
  const probeTradeSession = async (): Promise<{ ok: boolean; message: string }> => {
    try {
      await runtime.upstream.getMyMarket({ game: 'poe1', mode: 'listings', limit: 1, cacheMode: 'live' });
      return { ok: true, message: '交易 API 可访问（会话确实有效）' };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  };

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: '/poe/api/session/verify',
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        // A real network check: the pipeline's own `validate` command lists the
        // account's characters, so a 401 here means the cookie is genuinely dead.
        if (req.method !== 'POST') {
          writeJson(res, 405, { ok: false, error: 'POST only' });
          return;
        }
        if (!originAllowed(req)) {
          writeJson(res, 403, { ok: false, error: 'origin' });
          return;
        }
        if (!PIPELINE_SUPPORTED) {
          // No PowerShell here: report the platform limit plus whatever the trade
          // API can still tell us, instead of an opaque `spawn powershell.exe ENOENT`.
          const trade = await probeTradeSession();
          const account = runtime.readPipelineAccount();
          writeJson(res, 200, {
            ok: false,
            pipelineSupported: false,
            unauthorized: false,
            exitCode: null,
            ms: 0,
            hint: PIPELINE_UNSUPPORTED_HINT,
            targetCharacter: runtime.readSessionStatus().targetCharacter,
            accountName: account.accountName,
            league: account.league,
            trade,
            note: '本机不运行 PoE1 管线，所以这里只能用交易 API 探一次网络连通性；' +
              'POESESSID 是否有效需要在 Windows 机器上或抓取/导入时才能验证。',
            lines: []
          });
          return;
        }
        const script = path.join(cfg.pipelineRoot, 'PoE1CN.ps1');
        if (!fs.existsSync(script)) {
          writeJson(res, 500, { ok: false, error: `找不到 ${script}` });
          return;
        }
        const started = Date.now();
        const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
          const child = spawn(PIPELINE_RUNNER!.command, PIPELINE_RUNNER!.argv(script, 'validate'), {
            cwd: cfg.pipelineRoot,
            windowsHide: true
          });
          let stdout = '';
          let stderr = '';
          const timer = setTimeout(() => child.kill(), 60000);
          child.stdout.on('data', (chunk: Buffer) => {
            stdout += chunk;
          });
          child.stderr.on('data', (chunk: Buffer) => {
            stderr += chunk;
          });
          child.on('close', (code: number | null) => {
            clearTimeout(timer);
            resolve({ code, stdout, stderr });
          });
          child.on('error', (error: Error) => {
            clearTimeout(timer);
            resolve({ code: -1, stdout, stderr: stderr + error.message });
          });
        });
        const text = `${result.stdout}\n${result.stderr}`;
        const unauthorized = /Unauthorized|invalid or expired|\b401\b/i.test(text);
        const lines = text
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
          .slice(-14);
        // The character-list endpoint accepts ANY accountName as long as the session
        // is valid, so it proves the cookie works but not which account it belongs
        // to. Probe the trade API too (that one is account-bound) and report both.
        const trade = await probeTradeSession();
        const account = runtime.readPipelineAccount();
        writeJson(res, 200, {
          ok: !unauthorized && result.code === 0 && trade.ok,
          unauthorized: unauthorized || !trade.ok,
          exitCode: result.code,
          ms: Date.now() - started,
          targetCharacter: runtime.readSessionStatus().targetCharacter,
          accountName: account.accountName,
          league: account.league,
          trade,
          // POESESSID is account-wide, so this list is every character on the
          // account; "target" only marks the pipeline's configured character.
          note: 'POESESSID 是账号级凭证：这里列出的是配置账号下的全部角色；目标角色由 config.characterName 决定，切换角色后需要抓取新快照或改配置。',
          lines
        });
      }
    })
  );

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: '/poe/session',
      handler: (_req: IncomingMessage, res: ServerResponse) => {
        const body = sessionPage();
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'content-length': Buffer.byteLength(body)
        });
        res.end(body);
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

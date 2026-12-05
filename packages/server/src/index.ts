#!/usr/bin/env node
import fs from 'node:fs';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CopilotRuntime, loadServerConfig } from '@poe-copilot/runtime';
import { createCopilotServer } from './server.js';

const VERSION = '0.1.0';

function log(message: string): void {
  process.stderr.write(`[poe-copilot] ${message}\n`);
}

const USAGE = `poe-copilot ${VERSION} - PoE1 + PoE2 Build Copilot MCP Server (stdio)

Usage:
  node packages/server/dist/index.js [--data_dir=<path>]   serve MCP over stdio
  node packages/server/dist/index.js --selftest            verify goals, UI bundle, PoE1 & PoE2 upstream read
  node packages/server/dist/index.js --version             print version
  node packages/server/dist/index.js --help                print help

Environment overrides:
  POE_COPILOT_DATA_DIR       persistent data dir (todos + custom goals)
  POE_COPILOT_GOALS_DIR      bundled goals dir
  POE_COPILOT_APP_HTML       override single-file UI HTML path (fast UI iteration)
  POE_CHARACTER_MCP_ENTRY    poe-character-mcp src/index.mjs path
  POE_TRADE_MCP_ENTRY        poe-trade-mcp src/index.mjs path
  POE_APPRAISAL_MCP_ENTRY    poe-trade-mcp appraisal/index.mjs path
  POE_TRADE_MIN_INTERVAL_MS  min spacing between market requests (default 1800ms)
`;

async function runSelftest(): Promise<boolean> {
  const cfg = loadServerConfig();
  const runtime = new CopilotRuntime(cfg);
  const out: Record<string, unknown> = {
    server: 'poe-copilot',
    version: VERSION,
    node: process.version,
    config: {
      dataDir: cfg.dataDir,
      bundledGoalsDir: cfg.bundledGoalsDir,
      uiHtmlPath: cfg.uiHtmlPath,
      uiHtmlExists: fs.existsSync(cfg.uiHtmlPath),
      uiHtmlBytes: fs.existsSync(cfg.uiHtmlPath) ? fs.statSync(cfg.uiHtmlPath).size : 0,
      characterMcpExists: fs.existsSync(cfg.characterMcpEntry),
      tradeMcpExists: fs.existsSync(cfg.tradeMcpEntry),
      appraisalMcpExists: fs.existsSync(cfg.appraisalMcpEntry)
    }
  };

  let ok = true;
  try {
    const goals = runtime.loadAllGoals();
    out.goals = goals.map((g) => ({ id: g.id, game: g.game, characterName: g.characterName }));

    const health = await runtime.upstream.getHealthSummary();
    out.upstream = health;
    if (!health.characterMcp.connected) ok = false;

    // PoE1 read & diagnose smoke
    const poe1State = await runtime.buildDashboardState({ game: 'poe1', includeUpstreamHealth: false });
    out.poe1Smoke = {
      ok: true,
      character: poe1State.snapshot.character,
      snapshotId: poe1State.snapshot.snapshotId,
      goalId: poe1State.activeGoal.id,
      summary: poe1State.report.summary,
      todoCount: poe1State.todos.length
    };

    // PoE2 read & diagnose smoke
    const poe2State = await runtime.buildDashboardState({ game: 'poe2', includeUpstreamHealth: false });
    out.poe2Smoke = {
      ok: true,
      character: poe2State.snapshot.character,
      snapshotId: poe2State.snapshot.snapshotId,
      goalId: poe2State.activeGoal.id,
      summary: poe2State.report.summary,
      todoCount: poe2State.todos.length
    };

    // Appraisal local candidate list smoke (0 network hits)
    if (health.appraisalMcp.connected) {
      const candidates = await runtime.upstream.listAppraisableItems({ game: 'poe1', scope: 'equipment', limit: 5 });
      out.appraisalSmoke = {
        ok: true,
        snapshotId: candidates.snapshotId,
        equipmentRareCount: candidates.count
      };
    }
  } catch (error) {
    ok = false;
    out.error = error instanceof Error ? error.message : String(error);
  } finally {
    await runtime.upstream.closeAll();
  }

  out.ok = ok;
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  return ok;
}

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  process.stdout.write(USAGE);
  process.exit(0);
}
if (argv.includes('--version') || argv.includes('-v')) {
  process.stdout.write(`${VERSION}\n`);
  process.exit(0);
}
if (argv.includes('--selftest')) {
  const ok = await runSelftest();
  process.exit(ok ? 0 : 1);
}

const cfg = loadServerConfig(argv);
const runtime = new CopilotRuntime(cfg);
const server = createCopilotServer(runtime, VERSION);
const transport = new StdioServerTransport();

process.on('SIGINT', async () => {
  await runtime.upstream.closeAll();
  process.exit(0);
});
process.on('SIGTERM', async () => {
  await runtime.upstream.closeAll();
  process.exit(0);
});
process.on('uncaughtException', (err) => log(`uncaughtException: ${err?.stack || err}`));
process.on('unhandledRejection', (err) => log(`unhandledRejection: ${String(err)}`));

await server.connect(transport);
log(`v${VERSION} ready (dataDir=${cfg.dataDir})`);

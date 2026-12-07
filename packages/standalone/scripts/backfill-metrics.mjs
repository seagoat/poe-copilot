// Backfill PoB metric samples for snapshots that were never calculated.
//
// Runs outside any host (plain node) so a 20-snapshot run is not limited by an MCP
// tool timeout: export the snapshot -> load it in pob-calc -> record the numbers.
// Idempotent: snapshots that already have a sample are skipped unless --force.
//
// Usage:
//   node packages/standalone/scripts/backfill-metrics.mjs [--limit 20] [--force] [--character 名字]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { CopilotRuntime } from '@poe-copilot/runtime';

const REPO_ROOT = process.env.POE_COPILOT_ROOT ?? 'E:/worksrc/poe-copilot';
const PACKAGE_DIR = path.dirname(new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const configFile = process.env.POE_STANDALONE_CONFIG ?? path.join(PACKAGE_DIR, '..', 'config.json');
let fileConfig = {};
try {
  fileConfig = JSON.parse(fs.readFileSync(configFile, 'utf8'));
} catch {
  fileConfig = {};
}

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 && argv[index + 1] ? argv[index + 1] : fallback;
};
const limit = Number(flag('limit', '20')) || 20;
const force = argv.includes('--force');
const characterName = flag('character', undefined);

const dataDir = process.env.POE_STANDALONE_DATA ?? fileConfig.dataDir ?? `${REPO_ROOT}/.data-standalone`;
const cfg = {
  repoRoot: REPO_ROOT,
  dataDir,
  bundledGoalsDir: `${REPO_ROOT}/goals`,
  userGoalsDir: `${dataDir}/goals`,
  uiHtmlPath: `${REPO_ROOT}/packages/ui/dist/index.html`,
  characterMcpEntry: 'E:/worksrc/PathOfBuildingCommunity/_bdanalysis/poe-character-mcp/src/index.mjs',
  tradeMcpEntry: 'E:/worksrc/poe-trade-mcp/src/index.mjs',
  appraisalMcpEntry: 'E:/worksrc/poe-trade-mcp/appraisal/index.mjs',
  pobCalcMcpEntry: 'E:/worksrc/pob-calc-mcp/dist/index.js',
  ninjaMcpEntry: 'E:/worksrc/poe-ninja-mcp/dist/index.js',
  nodeExecutable: process.execPath,
  tradeMinIntervalMs: 1800,
  pipelineRoot: 'E:/worksrc/PathOfBuildingCommunity/_bdanalysis/poe1_cn',
  upstreamTimeoutMs: 300000
};

const runtime = new CopilotRuntime(cfg);
const started = Date.now();

const timeline = await runtime.upstream.getCharacterTimeline({ characterName, limit: 60 });
const snapshots = Array.isArray(timeline?.snapshots) ? timeline.snapshots : [];
if (snapshots.length === 0) {
  console.log('没有快照可回填');
  process.exit(0);
}
const pending = snapshots.filter((row) => force || !row.metrics).slice(0, limit);
console.log(
  `快照 ${snapshots.length} 个，已有指标 ${snapshots.filter((row) => row.metrics).length} 个，本次回填 ${pending.length} 个`
);

let done = 0;
let failed = 0;
for (const [index, row] of pending.entries()) {
  const label = `${row.snapshotId} (${index + 1}/${pending.length})`;
  try {
    const exported = await runtime.upstream.exportCharacterPobXml(row.snapshotId);
    if (!exported.ok || !exported.path) throw new Error(`export failed: ${exported.warnings?.join('; ') ?? ''}`);
    const summary = await runtime.upstream.loadPobBuild({
      game: 'poe1',
      xmlPath: exported.path,
      forceReload: true
    });
    const metrics = summary?.metrics;
    if (!metrics) throw new Error('pob_load_build returned no metrics');
    let xmlHash;
    try {
      xmlHash = crypto.createHash('sha256').update(fs.readFileSync(exported.path)).digest('hex').slice(0, 16);
    } catch {
      xmlHash = undefined;
    }
    await runtime.upstream.recordPobMetrics({
      snapshot: row.snapshotId,
      characterName: timeline.characterName ?? characterName ?? undefined,
      source: 'backfill',
      pobVersion: summary.pobVersion,
      ...(xmlHash ? { xmlHash } : {}),
      metrics: {
        dps: metrics.primaryDps,
        dpsSource: metrics.primaryDpsSource,
        ehp: metrics.defence.totalEhp,
        life: metrics.defence.life,
        energyShield: metrics.defence.energyShield,
        physMaxHit: metrics.defence.physMaxHit,
        resistances: {
          fire: metrics.resistances?.fire,
          cold: metrics.resistances?.cold,
          lightning: metrics.resistances?.lightning,
          chaos: metrics.resistances?.chaos
        }
      }
    });
    done += 1;
    console.log(
      `✓ ${label} DPS=${Math.round(metrics.primaryDps).toLocaleString('en-US')} EHP=${Math.round(metrics.defence.totalEhp).toLocaleString('en-US')}`
    );
  } catch (error) {
    failed += 1;
    console.log(`✗ ${label} ${error instanceof Error ? error.message : String(error)}`);
  }
}

console.log(`完成：成功 ${done}，失败 ${failed}，用时 ${Math.round((Date.now() - started) / 1000)}s`);
await runtime.upstream.close?.();
process.exit(failed > 0 ? 1 : 0);

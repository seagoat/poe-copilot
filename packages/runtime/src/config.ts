import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface ServerConfig {
  repoRoot: string;
  dataDir: string;
  bundledGoalsDir: string;
  userGoalsDir: string;
  uiHtmlPath: string;
  characterMcpEntry: string;
  tradeMcpEntry: string;
  appraisalMcpEntry: string;
  pobCalcMcpEntry: string;
  ninjaMcpEntry: string;
  nodeExecutable: string;
  tradeMinIntervalMs: number;
  upstreamTimeoutMs: number;
  /** PoE1 CN pipeline root (holds session.txt + config.json); optional. */
  pipelineRoot?: string;
  /** PoE2 live item reader (stash page + inventory 12x5) PowerShell script; optional. */
  poe2ReaderScript?: string;
}

function parseArgValue(argv: string[], flag: string): string | null {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith(`${flag}=`)) {
      return arg.slice(flag.length + 1);
    }
    if (arg === flag && i + 1 < argv.length) {
      return argv[i + 1];
    }
  }
  return null;
}

function resolveRepoRoot(): string {
  // dist/config.js -> packages/server/dist -> repo root is ../../..
  const candidate = path.resolve(import.meta.dirname, '../../..');
  if (fs.existsSync(path.join(candidate, 'goals'))) {
    return candidate;
  }
  return process.cwd();
}

export function loadServerConfig(argv: string[] = process.argv.slice(2)): ServerConfig {
  const repoRoot = resolveRepoRoot();
  const cliDataDir = parseArgValue(argv, '--data_dir') ?? parseArgValue(argv, '--data-dir');
  const dataDir = path.resolve(
    cliDataDir || process.env.POE_COPILOT_DATA_DIR || path.join(repoRoot, '.data')
  );
  const bundledGoalsDir = path.resolve(
    process.env.POE_COPILOT_GOALS_DIR || path.join(repoRoot, 'goals')
  );
  const userGoalsDir = path.join(dataDir, 'goals');
  const uiHtmlPath = path.resolve(
    process.env.POE_COPILOT_APP_HTML || path.join(repoRoot, 'packages', 'ui', 'dist', 'index.html')
  );

  const characterMcpEntry = path.resolve(
    process.env.POE_CHARACTER_MCP_ENTRY ||
      'E:/worksrc/PathOfBuildingCommunity/_bdanalysis/poe-character-mcp/src/index.mjs'
  );
  const tradeMcpEntry = path.resolve(
    process.env.POE_TRADE_MCP_ENTRY || 'E:/worksrc/poe-trade-mcp/src/index.mjs'
  );
  const appraisalMcpEntry = path.resolve(
    process.env.POE_APPRAISAL_MCP_ENTRY || 'E:/worksrc/poe-trade-mcp/appraisal/index.mjs'
  );
  const pobCalcMcpEntry = path.resolve(
    process.env.POE_CALC_MCP_ENTRY || 'E:/worksrc/pob-calc-mcp/dist/index.js'
  );
  const ninjaMcpEntry = path.resolve(
    process.env.POE_NINJA_MCP_ENTRY || 'E:/worksrc/poe-ninja-mcp/dist/index.js'
  );

  const minInterval = Number(process.env.POE_TRADE_MIN_INTERVAL_MS || 1800);
  const timeout = Number(process.env.POE_UPSTREAM_TIMEOUT_MS || 120000);

  let pipelineRoot: string | undefined = process.env.POE_PIPELINE_ROOT || undefined;
  let poe2ReaderScript: string | undefined =
    process.env.POE2_ITEM_READER_SCRIPT || process.env.POE2_READER_SCRIPT || undefined;
  if (!pipelineRoot) {
    try {
      const home = process.env.POE_COPILOT_HOME || path.join(os.homedir(), '.poe-copilot');
      const homeCfg = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')) as Record<string, unknown>;
      if (typeof homeCfg.pipelineRoot === 'string' && homeCfg.pipelineRoot.trim()) {
        pipelineRoot = path.resolve(homeCfg.pipelineRoot.trim());
      }
    } catch {
      // optional
    }
  }
  if (!poe2ReaderScript) {
    try {
      const home = process.env.POE_COPILOT_HOME || path.join(os.homedir(), '.poe-copilot');
      const homeCfg = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')) as Record<string, unknown>;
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
    repoRoot,
    dataDir,
    bundledGoalsDir,
    userGoalsDir,
    uiHtmlPath,
    characterMcpEntry,
    tradeMcpEntry,
    appraisalMcpEntry,
    pobCalcMcpEntry,
    ninjaMcpEntry,
    nodeExecutable: process.execPath,
    tradeMinIntervalMs: Number.isFinite(minInterval) && minInterval >= 0 ? minInterval : 1800,
    upstreamTimeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : 120000,
    pipelineRoot,
    poe2ReaderScript
  };
}

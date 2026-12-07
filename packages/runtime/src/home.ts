// One place that decides where everything lives.
//
// A user installs the code (this repo) and the data lives under a single home
// directory (`POE_COPILOT_HOME`, default `~/.poe-copilot`). `scripts/setup.mjs`
// writes `home/config.json`; every host and MCP server reads it, so nothing else
// needs to hard-code `E:/...` or `C:/Users/...` again.
//
// Resolution order for each field: explicit override (bundle patch / host config)
// > environment variable > `home/config.json` > a default derived from the home
// directory or the repo checkout.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface PoEHomeConfig {
  home: string;
  configFile: string;
  dataDir: string;
  reposDir: string;
  pipelineRoot: string;
  characterMcp: string;
  tradeMcp: string;
  appraisalMcp: string;
  pobCalcMcp: string;
  ninjaMcp: string;
  /** Optional PoB installs; pob-calc-mcp also probes these. */
  pobDir: string | null;
  pob2Dir: string | null;
  translateZhDir: string | null;
  /** Built UI html; defaults to the checkout's packages/ui/dist/index.html. */
  uiHtml: string;
}

function readJson(file: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function pick(...values: Array<unknown>): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

export function poeCopilotHome(): string {
  const fromEnv = pick(process.env.POE_COPILOT_HOME);
  return fromEnv ? path.resolve(fromEnv) : path.join(os.homedir(), '.poe-copilot');
}

/**
 * Resolve the effective configuration.
 *
 * @param repoRoot directory of this checkout (used for the built UI default)
 * @param overrides explicit values (e.g. the DSH bundle row config)
 */
export function resolvePoEHomeConfig(
  options: { repoRoot?: string; overrides?: Record<string, unknown> } = {}
): PoEHomeConfig {
  const home = poeCopilotHome();
  const configFile = path.join(home, 'config.json');
  const file = readJson(configFile);
  const o = options.overrides ?? {};
  const env = process.env;
  const reposDir = path.resolve(pick(o.reposDir, env.POE_COPILOT_REPOS_DIR, file.reposDir) ?? path.join(home, 'repos'));
  const dataDir = path.resolve(pick(o.dataDir, env.POE_COPILOT_DATA, file.dataDir) ?? path.join(home, 'data'));
  const repoRoot = options.repoRoot ?? pick(o.repoRoot) ?? process.cwd();
  const repoDir = (name: string, sub: string): string =>
    path.join(reposDir, name, sub);

  return {
    home,
    configFile,
    dataDir,
    reposDir,
    pipelineRoot: path.resolve(
      pick(o.pipelineRoot, env.POE1CN_ROOT, file.pipelineRoot) ?? repoDir('poe1cn-pipeline', '')
    ),
    characterMcp: path.resolve(
      pick(o.characterMcp, env.POE_CHARACTER_MCP, file.characterMcp) ??
        repoDir('poe-character-mcp', 'src/index.mjs')
    ),
    tradeMcp: path.resolve(
      pick(o.tradeMcp, env.POE_TRADE_MCP, file.tradeMcp) ?? repoDir('poe-trade-mcp', 'src/index.mjs')
    ),
    appraisalMcp: path.resolve(
      pick(o.appraisalMcp, env.POE_APPRAISAL_MCP, file.appraisalMcp) ??
        repoDir('poe-trade-mcp', 'appraisal/index.mjs')
    ),
    pobCalcMcp: path.resolve(
      pick(o.pobCalcMcp, env.POB_CALC_MCP, file.pobCalcMcp) ?? repoDir('pob-calc-mcp', 'dist/index.js')
    ),
    ninjaMcp: path.resolve(
      pick(o.ninjaMcp, env.POE_NINJA_MCP, file.ninjaMcp) ?? repoDir('poe-ninja-mcp', 'dist/index.js')
    ),
    pobDir: pick(o.pobDir, env.POB_DIR, file.pobDir) ?? null,
    pob2Dir: pick(o.pob2Dir, env.POB2_DIR, file.pob2Dir) ?? null,
    translateZhDir: pick(o.translateZhDir, env.POB_TRANSLATE_ZH_DIR, file.translateZhDir) ?? null,
    uiHtml: path.resolve(
      pick(o.uiHtml, env.POE_COPILOT_UI, file.uiHtml) ?? path.join(repoRoot, 'packages/ui/dist/index.html')
    )
  };
}

/** Write the home config (used by scripts/setup.mjs). */
export function writePoEHomeConfig(config: Record<string, unknown>): string {
  const home = poeCopilotHome();
  fs.mkdirSync(home, { recursive: true });
  const file = path.join(home, 'config.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, ...config }, null, 2) + '\n', 'utf8');
  return file;
}

/** True when a path looks like a runnable MCP entry / script (for doctor). */
export function pathExists(...parts: string[]): boolean {
  try {
    return fs.existsSync(path.join(...parts));
  } catch {
    return false;
  }
}

#!/usr/bin/env node
// Generate (and optionally install) the Antigravity plugin for this checkout.
//
//   node scripts/install-antigravity-plugin.mjs            # write plugin/mcp_config.json
//   node scripts/install-antigravity-plugin.mjs --install  # also copy to ~/.gemini/config/plugins/poe-copilot
//
// Antigravity discovers plugins as directories containing `plugin.json` (and
// optionally `mcp_config.json`, `skills/`, `hooks.json`). The checked-in
// `plugin/mcp_config.example.json` has placeholders; this script fills it from
// `$POE_COPILOT_HOME/config.json` (written by scripts/setup.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const install = args.includes('--install');

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const HOME = path.resolve(process.env.POE_COPILOT_HOME || path.join(os.homedir(), '.poe-copilot'));
const CONFIG_FILE = path.join(HOME, 'config.json');
const readJson = (p) => {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return {};
  }
};
const cfg = readJson(CONFIG_FILE);
if (!cfg.characterMcp) {
  console.error(`找不到 ${CONFIG_FILE}。先运行: node scripts/setup.mjs`);
  process.exit(1);
}

const serverEntry = path.join(REPO_ROOT, 'packages/server/dist/index.js');
const uiHtml = path.join(REPO_ROOT, 'packages/ui/dist/index.html');
const missing = [serverEntry, uiHtml].filter((p) => !fs.existsSync(p));
if (missing.length > 0) {
  console.error('缺少构建产物（先在仓库根运行 pnpm build）:\n  ' + missing.join('\n  '));
  process.exit(1);
}

const mcpConfig = {
  mcpServers: {
    poe_copilot: {
      command: 'node',
      args: [serverEntry, '--data_dir=${PLUGIN_DATA}'],
      env: {
        POE_COPILOT_APP_HTML: uiHtml,
        POE_COPILOT_GOALS_DIR: path.join(REPO_ROOT, 'goals'),
        POE_CHARACTER_MCP_ENTRY: cfg.characterMcp,
        POE_TRADE_MCP_ENTRY: cfg.tradeMcp,
        POE_APPRAISAL_MCP_ENTRY: cfg.appraisalMcp,
        POE_CALC_MCP_ENTRY: cfg.pobCalcMcp,
        POE_NINJA_MCP_ENTRY: cfg.ninjaMcp
      }
    }
  }
};

const outFile = path.join(REPO_ROOT, 'plugin/mcp_config.json');
fs.writeFileSync(outFile, JSON.stringify(mcpConfig, null, 2) + '\n', 'utf8');
console.log(`已生成 ${outFile}`);

if (install) {
  const target = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'poe-copilot');
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });
  fs.cpSync(path.join(REPO_ROOT, 'plugin'), target, { recursive: true });
  console.log(`已安装到 ${target}（Antigravity 会自动发现）`);
} else {
  console.log('安装：Antigravity → /plugin → Install from local directory → 选择 ' + path.join(REPO_ROOT, 'plugin'));
  console.log('或重跑本脚本加 --install 直接复制到 ~/.gemini/config/plugins/poe-copilot');
}

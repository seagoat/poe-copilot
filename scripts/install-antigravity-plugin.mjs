#!/usr/bin/env node
// Install (or refresh) the Antigravity plugin from this checkout.
//
//   node scripts/install-antigravity-plugin.mjs            # generate mcp_config.json only
//   node scripts/install-antigravity-plugin.mjs --install  # also copy to ~/.gemini/config/plugins/poe-copilot
//
// The plugin directory ships prebuilt (plugin/server/index.js + plugin/ui/index.html,
// built by scripts/build-antigravity-plugin.mjs). This script only resolves the
// upstream MCP entry paths from the shared home config — written by
// scripts/bootstrap-repos.mjs on a fresh machine — so no build, no clone of the MCP
// repos is needed here.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const install = args.includes('--install');

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const PLUGIN = path.join(REPO_ROOT, 'plugin');
const HOME = path.resolve(process.env.POE_COPILOT_HOME || path.join(os.homedir(), '.poe-copilot'));
const CONFIG_FILE = path.join(HOME, 'config.json');

const readJson = (p) => {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
};

const serverEntry = path.join(PLUGIN, 'server/index.js');
const uiHtml = path.join(PLUGIN, 'ui/index.html');
const missing = [serverEntry, uiHtml].filter((p) => !fs.existsSync(p));
if (missing.length > 0) {
  console.error('缺少预编译插件产物：先运行 node scripts/build-antigravity-plugin.mjs\n  ' + missing.join('\n  '));
  process.exit(1);
}

const cfg = readJson(CONFIG_FILE);
if (!cfg?.characterMcp) {
  console.error(`找不到 ${CONFIG_FILE}（上游 MCP 路径）。先运行 node scripts/bootstrap-repos.mjs；`);
  console.error('然后重跑本脚本。');
  process.exit(1);
}

const mcpConfig = {
  mcpServers: {
    poe_copilot: {
      command: 'node',
      args: [`${PLUGIN}/server/index.js`, '--data_dir=${PLUGIN_DATA}'],
      env: {
        POE_COPILOT_APP_HTML: `${PLUGIN}/ui/index.html`,
        POE_COPILOT_GOALS_DIR: `${PLUGIN}/goals`,
        POE_CHARACTER_MCP_ENTRY: cfg.characterMcp,
        POE_TRADE_MCP_ENTRY: cfg.tradeMcp,
        POE_APPRAISAL_MCP_ENTRY: cfg.appraisalMcp,
        POE_CALC_MCP_ENTRY: cfg.pobCalcMcp,
        POE_NINJA_MCP_ENTRY: cfg.ninjaMcp,
        ...(cfg.pipelineRoot ? { POE_PIPELINE_ROOT: cfg.pipelineRoot } : {})
      }
    }
  }
};
fs.writeFileSync(path.join(PLUGIN, 'mcp_config.json'), JSON.stringify(mcpConfig, null, 2) + '\n', 'utf8');
console.log(`已生成 ${path.join(PLUGIN, 'mcp_config.json')}`);

if (install) {
  const target = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'poe-copilot');
  // Antigravity may hold the plugin directory open while it runs (Windows EPERM on
  // delete). Fall back to renaming it aside, then to copying over it in place.
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch (error) {
    console.warn(`! 无法删除 ${target}（${error.code ?? error.message}），改用备份+覆盖`);
    try {
      fs.renameSync(target, `${target}.bak-${stamp}`);
    } catch {
      console.warn('! 重命名也失败，直接覆盖写入（可能有旧文件残留）');
    }
  }
  fs.mkdirSync(target, { recursive: true });
  fs.cpSync(PLUGIN, target, { recursive: true, force: true });
  console.log(`已安装到 ${target}（Antigravity 会自动发现）`);
  if (fs.existsSync(`${target}.bak-${stamp}`)) console.log(`旧版本备份：${target}.bak-${stamp}`);
} else {
  console.log('安装：Antigravity → /plugin → Install from local directory → 选择 ' + PLUGIN);
  console.log('或重跑本脚本加 --install 直接复制到 ~/.gemini/config/plugins/poe-copilot');
}

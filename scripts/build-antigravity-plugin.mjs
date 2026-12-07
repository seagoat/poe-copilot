#!/usr/bin/env node
// Build the Antigravity plugin as a self-contained, prebuilt directory.
//
//   node scripts/build-antigravity-plugin.mjs
//
// Output (checked in): plugin/server/index.js (MCP App server with runtime+core
// inlined), plugin/ui/index.html, plugin/goals/, and plugin/mcp_config.json with
// resolved absolute paths. Consumers install the plugin directory and need no
// build at all; the upstream MCP entry paths come from the shared home config
// (scripts/bootstrap-repos.mjs writes them for bundle-only installs).
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const PLUGIN = path.join(REPO_ROOT, 'plugin');
const HOME = process.env.POE_COPILOT_HOME || path.join(os.homedir(), '.poe-copilot');
const CONFIG_FILE = path.join(HOME, 'config.json');

const readJson = (p) => {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
};

fs.mkdirSync(path.join(PLUGIN, 'server'), { recursive: true });
fs.mkdirSync(path.join(PLUGIN, 'ui'), { recursive: true });

await build({
  entryPoints: [path.join(REPO_ROOT, 'packages/server/src/index.ts')],
  outfile: path.join(PLUGIN, 'server/index.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: false,
  logLevel: 'info',
  banner: {
    js: [
      "import { createRequire as __pluginCreateRequire } from 'node:module';",
      'const require = __pluginCreateRequire(import.meta.url);'
    ].join('\n')
  }
});

fs.copyFileSync(path.join(REPO_ROOT, 'packages/ui/dist/index.html'), path.join(PLUGIN, 'ui/index.html'));
fs.cpSync(path.join(REPO_ROOT, 'goals'), path.join(PLUGIN, 'goals'), { recursive: true });

const cfg = readJson(CONFIG_FILE);
if (!cfg?.characterMcp) {
  console.warn(`! ${CONFIG_FILE} 缺失：先运行 node scripts/bootstrap-repos.mjs（首装用户）或 node scripts/setup.mjs（开发者）`);
  console.warn('  生成的 plugin/mcp_config.json 里上游 MCP 路径会留空，装插件后需先 bootstrap。');
}

const mcpConfig = {
  mcpServers: {
    poe_copilot: {
      command: 'node',
      args: ['${PLUGIN_ROOT}/server/index.js', '--data_dir=${PLUGIN_DATA}'],
      env: {
        POE_COPILOT_APP_HTML: '${PLUGIN_ROOT}/ui/index.html',
        POE_COPILOT_GOALS_DIR: '${PLUGIN_ROOT}/goals',
        ...(cfg?.characterMcp ? { POE_CHARACTER_MCP_ENTRY: cfg.characterMcp } : {}),
        ...(cfg?.tradeMcp ? { POE_TRADE_MCP_ENTRY: cfg.tradeMcp } : {}),
        ...(cfg?.appraisalMcp ? { POE_APPRAISAL_MCP_ENTRY: cfg.appraisalMcp } : {}),
        ...(cfg?.pobCalcMcp ? { POE_CALC_MCP_ENTRY: cfg.pobCalcMcp } : {}),
        ...(cfg?.ninjaMcp ? { POE_NINJA_MCP_ENTRY: cfg.ninjaMcp } : {})
      }
    }
  }
};
fs.writeFileSync(path.join(PLUGIN, 'mcp_config.json'), JSON.stringify(mcpConfig, null, 2) + '\n', 'utf8');

const kb = (p) => Math.round(fs.statSync(p).size / 1024);
console.log(`\nplugin ready: server ${kb(path.join(PLUGIN, 'server/index.js'))} KB, ui ${kb(path.join(PLUGIN, 'ui/index.html'))} KB`);
console.log('install: node scripts/install-antigravity-plugin.mjs --install  (or Antigravity → /plugin → local directory)');

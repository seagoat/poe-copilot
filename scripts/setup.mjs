#!/usr/bin/env node
// One-command bootstrap for a fresh machine.
//
//   node scripts/setup.mjs
//
// Clones the four sibling MCP servers + the PoE1 CN pipeline into
// `$POE_COPILOT_HOME/repos` (default ~/.poe-copilot/repos), installs their
// dependencies, builds what needs building, writes `~/.poe-copilot/config.json`,
// and finally runs the doctor. The copilot bundle must be built first
// (`pnpm install && pnpm build` at the repo root) — this script does that too
// when the UI build is missing.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const GH = 'https://github.com/seagoat';
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const HOME = path.resolve(opt('home', process.env.POE_COPILOT_HOME || path.join(os.homedir(), '.poe-copilot')));
const REPOS_DIR = path.resolve(opt('repos-dir', path.join(HOME, 'repos')));

const REPOS = [
  { name: 'poe-character-mcp', install: true },
  { name: 'poe-trade-mcp', install: true },
  { name: 'pob-calc-mcp', install: true, build: true },
  { name: 'poe-ninja-mcp', install: true, build: true },
  { name: 'poe1cn-pipeline', install: false }
];

const log = (msg) => console.log(`\n== ${msg}`);
const run = (cmd, cmdArgs, cwd, opts = {}) => {
  const result = spawnSync(cmd, cmdArgs, { cwd, stdio: 'inherit', shell: process.platform === 'win32', ...opts });
  if (result.status !== 0 && !opts.allowFailure) {
    throw new Error(`${cmd} ${cmdArgs.join(' ')} exited with ${result.status}`);
  }
  return result.status === 0;
};
const exists = (p) => {
  try {
    fs.existsSync(p);
    return true;
  } catch {
    return false;
  }
};

log('环境检查');
run('git', ['--version'], REPO_ROOT);
run(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['--version'], REPO_ROOT);

if (!exists(path.join(REPO_ROOT, 'packages/ui/dist/index.html'))) {
  log('构建 poe-copilot（core/runtime/ui/server/dsh-bundle/standalone）');
  run(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['install'], REPO_ROOT);
  run(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['build'], REPO_ROOT);
}

fs.mkdirSync(REPOS_DIR, { recursive: true });

for (const repo of REPOS) {
  const dir = path.join(REPOS_DIR, repo.name);
  if (!exists(path.join(dir, '.git'))) {
    log(`克隆 ${repo.name}`);
    run('git', ['clone', '--depth', '1', `${GH}/${repo.name}.git`, dir], REPOS_DIR);
  } else {
    log(`更新 ${repo.name}`);
    run('git', ['fetch', '--depth', '1', 'origin', 'HEAD'], dir, { allowFailure: true });
    run('git', ['merge', '--ff-only', 'FETCH_HEAD'], dir, { allowFailure: true });
  }
  if (repo.install && !exists(path.join(dir, 'node_modules'))) {
    log(`安装依赖 ${repo.name}`);
    run(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['install'], dir, { allowFailure: true });
  }
  if (repo.build) {
    log(`构建 ${repo.name}`);
    run(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['run', 'build'], dir, { allowFailure: true });
  }
}

// Keep an existing config (it may point at a PoB install / custom data dir).
const configFile = path.join(HOME, 'config.json');

// The pipeline's own config.json is local state (account + character) and is not
// in git; seed it from the shipped example so the first account switch works.
const pipelineConfig = path.join(REPOS_DIR, 'poe1cn-pipeline', 'config.json');
const pipelineExample = path.join(REPOS_DIR, 'poe1cn-pipeline', 'config.example.json');
if (!exists(pipelineConfig) && exists(pipelineExample)) {
  fs.copyFileSync(pipelineExample, pipelineConfig);
  log(`初始化管线配置 ${pipelineConfig}（账号/角色后续在面板里切换）`);
}

let existing = {};
try {
  existing = JSON.parse(fs.readFileSync(configFile, 'utf8'));
} catch {
  existing = {};
}

const config = {
  version: 1,
  ...existing,
  home: HOME,
  reposDir: REPOS_DIR,
  dataDir: existing.dataDir ?? path.join(HOME, 'data'),
  pipelineRoot: path.join(REPOS_DIR, 'poe1cn-pipeline'),
  characterMcp: path.join(REPOS_DIR, 'poe-character-mcp', 'src/index.mjs'),
  tradeMcp: path.join(REPOS_DIR, 'poe-trade-mcp', 'src/index.mjs'),
  appraisalMcp: path.join(REPOS_DIR, 'poe-trade-mcp', 'appraisal/index.mjs'),
  pobCalcMcp: path.join(REPOS_DIR, 'pob-calc-mcp', 'dist/index.js'),
  ninjaMcp: path.join(REPOS_DIR, 'poe-ninja-mcp', 'dist/index.js'),
  uiHtml: path.join(REPO_ROOT, 'packages/ui/dist/index.html')
};
fs.mkdirSync(HOME, { recursive: true });
fs.writeFileSync(configFile, JSON.stringify(config, null, 2) + '\n', 'utf8');
log(`写入配置 ${configFile}`);

if (flag('with-pob')) {
  log('安装 Path of Building（--with-pob）');
  run(process.execPath, [path.join(REPO_ROOT, 'scripts/install-pob.mjs'), '--home', HOME], REPO_ROOT, {
    allowFailure: true
  });
}

if (!flag('no-doctor')) {
  log('运行 doctor');
  run(process.execPath, [path.join(REPO_ROOT, 'scripts/doctor.mjs'), '--home', HOME], REPO_ROOT, { allowFailure: true });
}

console.log(`
下一步：
  1. 登录态：浏览器登录 https://poe.game.qq.com ，把 POESESSID 粘贴到面板「更新登录态」页（或直接写 ${path.join(REPOS_DIR, 'poe1cn-pipeline', 'session.txt')}）
  2. PoB（可选但推荐）：node scripts/install-pob.mjs 自动下载 PoB1/PoB2（约 365MB/个）
  3. DSH：Plugins → Install from local directory → ${path.join(REPO_ROOT, 'packages/dsh-bundle')}
  4. Antigravity：node scripts/install-antigravity-plugin.mjs
  5. 独立网页：pnpm start:standalone → http://127.0.0.1:4719/
`);

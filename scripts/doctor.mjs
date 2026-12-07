#!/usr/bin/env node
// Diagnose a PoE Copilot install and print exactly what to fix.
//
//   node scripts/doctor.mjs
//
// Read-only: checks the shared home config, the five sibling repos, build outputs,
// the PoE1 CN login session and the optional Path of Building install.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const HOME = path.resolve(opt('home', process.env.POE_COPILOT_HOME || path.join(os.homedir(), '.poe-copilot')));
const CONFIG_FILE = path.join(HOME, 'config.json');

const results = [];
const ok = (label, detail = '') => results.push({ level: 'ok', label, detail });
const warn = (label, detail = '') => results.push({ level: 'warn', label, detail });
const bad = (label, detail = '') => results.push({ level: 'bad', label, detail });

const exists = (p) => {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
};
const readJson = (p) => {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
};

function checkConfig() {
  const cfg = readJson(CONFIG_FILE);
  if (!cfg) {
    bad('home config', `缺少 ${CONFIG_FILE} → 运行 node scripts/setup.mjs`);
    return {};
  }
  ok('home config', CONFIG_FILE);
  return cfg;
}

function checkEntries(cfg) {
  const entries = [
    ['character MCP', cfg.characterMcp],
    ['trade MCP', cfg.tradeMcp],
    ['appraisal MCP', cfg.appraisalMcp],
    ['pob-calc MCP', cfg.pobCalcMcp],
    ['poe-ninja MCP', cfg.ninjaMcp]
  ];
  for (const [label, entry] of entries) {
    if (!entry) {
      bad(label, '未配置 → setup.mjs 会写入默认路径');
      continue;
    }
    if (!exists(entry)) {
      bad(label, `不存在：${entry} → 运行 node scripts/setup.mjs（会克隆/构建）`);
      continue;
    }
    ok(label, entry);
  }
}

function checkPipeline(cfg) {
  const root = cfg.pipelineRoot;
  if (!root) {
    bad('PoE1 管线', '未配置 pipelineRoot → 运行 node scripts/setup.mjs');
    return;
  }
  const script = path.join(root, 'PoE1CN.ps1');
  if (!exists(script)) {
    bad('PoE1 管线', `缺少 ${script} → setup.mjs 会克隆 seagoat/poe1cn-pipeline`);
    return;
  }
  ok('PoE1 管线脚本', script);

  const sessionFile = path.join(root, 'session.txt');
  if (!exists(sessionFile)) {
    bad('登录态 POESESSID', '没有 session.txt → 在面板「更新登录态」页粘贴，或直接写入该文件');
  } else {
    const stat = fs.statSync(sessionFile);
    const text = fs.readFileSync(sessionFile, 'utf8');
    if (!/POESESSID\s*=/.test(text)) {
      bad('登录态 POESESSID', 'session.txt 里没有 POESESSID → 重新粘贴');
    } else {
      ok('登录态 POESESSID', `写入于 ${stat.mtime.toISOString()}`);
    }
  }

  const dataDir = path.join(root, 'data');
  if (exists(dataDir)) {
    const snaps = exists(path.join(dataDir, 'snapshots'))
      ? fs.readdirSync(path.join(dataDir, 'snapshots')).length
      : 0;
    ok('本地数据', `${dataDir}（${snaps} 个快照）`);
  } else {
    warn('本地数据', '还没有 data/：第一次抓取会自动创建');
  }
}

function checkPob(cfg) {
  const candidates = [
    cfg.pobDir,
    path.join(os.homedir(), 'PoeCharm/PathOfBuildingCommunity-Portable'),
    'D:/PoeCharm/PathOfBuildingCommunity-Portable',
    path.join(cfg.reposDir ?? '', 'PathOfBuildingCommunity/PathOfBuilding')
  ].filter(Boolean);
  const found = candidates.find((p) => exists(p));
  if (found) ok('Path of Building（可选）', found);
  else warn('Path of Building（可选）', '未找到 PoB：实算/天赋扫描不可用。装 PoeCharm 便携版，或在 config.json 里设 pobDir');
  if (cfg.pob2Dir) {
    if (exists(cfg.pob2Dir)) ok('PoB2（可选）', cfg.pob2Dir);
    else warn('PoB2（可选）', `pob2Dir 不存在：${cfg.pob2Dir}`);
  }
}

function checkUi(cfg) {
  const ui = cfg.uiHtml ?? path.join(REPO_ROOT, 'packages/ui/dist/index.html');
  if (exists(ui)) ok('面板 UI 构建', ui);
  else bad('面板 UI 构建', `缺少 ${ui} → 在仓库根运行 pnpm build`);
}

console.log(`PoE Copilot doctor`);
console.log(`  home:  ${HOME}`);
console.log(`  repo:  ${REPO_ROOT}`);
const cfg = checkConfig();
if (Object.keys(cfg).length > 0) {
  checkEntries(cfg);
  checkPipeline(cfg);
  checkPob(cfg);
  checkUi(cfg);
}

const icon = { ok: '✓', warn: '!', bad: '✗' };
for (const r of results) {
  console.log(`${icon[r.level]} ${r.label}${r.detail ? ` — ${r.detail}` : ''}`);
}
const badCount = results.filter((r) => r.level === 'bad').length;
const warnCount = results.filter((r) => r.level === 'warn').length;
console.log(`\n${badCount === 0 ? '可以用了' : '还有问题'}（${badCount} 项阻塞，${warnCount} 项可选）`);
process.exitCode = badCount === 0 ? 0 : 1;

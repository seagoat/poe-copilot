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

// Locate the PowerShell 7 the PoE1 pipeline can run under off Windows.
function findPwsh() {
  const candidates = [
    process.env.POE_PWSH,
    path.join(HOME, 'tools', 'pwsh', 'pwsh'),
    '/usr/bin/pwsh',
    '/usr/local/bin/pwsh',
    '/opt/microsoft/powershell/7/pwsh',
    '/snap/bin/pwsh'
  ].filter((value) => typeof value === 'string' && value.length > 0);
  return candidates.find((candidate) => exists(candidate)) ?? null;
}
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

  // The pipeline is written for Windows PowerShell 5.1 + curl.exe. PowerShell 7 is
  // portable and the curl.exe name is satisfied by a symlink, so a non-Windows host
  // can run it too — it just needs an interpreter. Everything else (snapshot
  // reading, diagnostics, trade, poe.ninja, PoB math) is plain Node everywhere.
  const pwsh = process.platform === 'win32' ? 'powershell.exe' : findPwsh();
  const ingest = Boolean(pwsh);
  if (process.platform === 'win32') {
    ok('PoE1 抓取/导入', 'Windows PowerShell');
  } else if (pwsh) {
    ok('PoE1 抓取/导入', `${pwsh}（+ ${path.join(HOME, 'tools', 'bin', 'curl.exe')} 垫片）`);
  } else {
    warn(
      'PoE1 抓取/导入',
      `本机是 ${process.platform} 且没找到 pwsh → node scripts/install-pwsh.mjs 装便携版 PowerShell 7（无需 root）；` +
        '或在 Windows 上 fetch/import 后把整个 ~/.poe-copilot 拷过来'
    );
  }

  const sessionFile = path.join(root, 'session.txt');
  if (!exists(sessionFile)) {
    const detail = '没有 session.txt → 在面板「更新登录态」页粘贴，或直接写入该文件';
    if (ingest) bad('登录态 POESESSID', detail);
    else warn('登录态 POESESSID', `${detail}（本机跑不了管线，可忽略）`);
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

/** A PoB dir only counts when the headless entry point + Lua runtime are really there. */
function isHeadlessPob(dir) {
  if (!dir || !exists(dir)) return false;
  const wrapper = path.join(dir, 'src', 'HeadlessWrapper.lua');
  const runtime =
    process.platform === 'win32' ? path.join(dir, 'runtime', 'lua51.dll') : path.join(dir, 'runtime');
  return exists(wrapper) && exists(runtime);
}

function checkPob(cfg) {
  const home = path.join(os.homedir(), '.poe-copilot');
  const candidates = [
    cfg.pobDir,
    path.join(home, 'pob', 'poe1'),
    path.join(os.homedir(), 'PoeCharm/PathOfBuildingCommunity-Portable'),
    'D:/PoeCharm/PathOfBuildingCommunity-Portable',
    path.join(cfg.reposDir ?? '', 'PathOfBuildingCommunity/PathOfBuilding')
  ].filter(Boolean);
  const found = candidates.find((p) => isHeadlessPob(p));
  if (found) ok('Path of Building（可选）', found);
  else
    warn(
      'Path of Building（可选）',
      process.platform === 'win32'
        ? '未找到可用的 headless PoB：实算/天赋扫描不可用。运行 node scripts/install-pob.mjs 自动下载'
        : 'PoB 实算/天赋扫描在 Linux/macOS 不支持（官方只有 Windows 构建）；抓取/市集/诊断/历史不受影响'
    );
  const pob2Candidates = [cfg.pob2Dir, path.join(home, 'pob', 'poe2')].filter(Boolean);
  const found2 = pob2Candidates.find((p) => isHeadlessPob(p));
  if (found2) ok('PoB2（可选）', found2);
  else if (cfg.pob2Dir) warn('PoB2（可选）', 'pob2Dir 不是可用的 headless PoB：' + cfg.pob2Dir);
  const translate = path.join(home, 'translate', 'zh-rCN');
  if (exists(translate)) ok('PoE1 中文翻译表（可选）', translate);
}

function checkUi(cfg) {
  // `packages/ui/dist` only exists after a full `pnpm build`. A DSH bundle install
  // ships its own single-file UI (release/…, packages/dsh-bundle/ui), and the host
  // serves that one — so a missing dist/ is not a broken panel.
  const ui = cfg.uiHtml ?? path.join(REPO_ROOT, 'packages/ui/dist/index.html');
  const candidates = [
    ui,
    path.join(REPO_ROOT, 'packages/ui/dist/index.html'),
    path.join(REPO_ROOT, 'release/dsh-bundle/ui/index.html'),
    path.join(REPO_ROOT, 'packages/dsh-bundle/ui/index.html')
  ];
  const found = candidates.find((p) => exists(p));
  if (found) ok('面板 UI', found);
  else bad('面板 UI', `缺少 ${ui} → 在仓库根运行 pnpm build`);
}

console.log(`PoE Copilot doctor`);
console.log(`  home:  ${HOME}`);
console.log(`  repo:  ${REPO_ROOT}`);
console.log(`  platform: ${process.platform} (${process.arch})`);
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

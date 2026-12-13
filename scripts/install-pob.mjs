#!/usr/bin/env node
// Install Path of Building (PoE1) and Path of Building 2 (PoE2) for PoE Copilot.
//
//   node scripts/install-pob.mjs                    # both games (Windows portable zips)
//   node scripts/install-pob.mjs --game poe2        # only PoB2 (~365 MB)
//   node scripts/install-pob.mjs --game poe1        # only PoB1 (~624 MB) + CN translate CSVs
//   node scripts/install-pob.mjs --dry-run          # show what would be downloaded
//   node scripts/install-pob.mjs --check            # report current install/config only
//   node scripts/install-pob.mjs --check-update     # compare local version vs GitHub latest tag
//   node scripts/install-pob.mjs --update           # update only when a newer GitHub tag exists
//   node scripts/install-pob.mjs --game poe1 --from D:/PoeCharm/...   # register an existing install
//   node scripts/install-pob.mjs --game poe2 --force-source           # Linux: source only (boot, no calc)
//
// What it does
//   1. downloads the release source archive from GitHub (git tag zip, cached in <home>/downloads)
//   2. extracts it to <home>/pob/poe1 | poe2 and verifies the headless layout
//      (src/HeadlessWrapper.lua + runtime/ with the Lua runtime)
//      Windows: runtime/lua51.dll ships in the repo and this works.
//      Linux/macOS: NOT SUPPORTED — upstream only ships Windows builds, and loading a
//      build needs native modules (lua-utf8/re2/...) that the repo does not provide for
//      Linux. Use wine/Lutris + the Windows build, a Windows machine, or --from with
//      an existing working install. --force-source installs the sources but cannot
//   3. points the shared home config at it: pobDir / pob2Dir, plus treeDataDir
//      (PoE1) and poe2.treeDataDir so the tree scans resolve without manual edits
//   4. PoE1 only: fetches the PoeCharm zh-rCN CSV tables (~6 MB) used to translate
//      CN item/gem names into the English names PoB expects
//
// The GUI "portable" zips do NOT contain src/HeadlessWrapper.lua, so they are the wrong
// artifact for headless calculation — the release source archive is what pob-calc-mcp
// needs on every platform.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const has = (name) => args.includes(`--${name}`);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const HOME = path.resolve(opt('home', process.env.POE_COPILOT_HOME || path.join(os.homedir(), '.poe-copilot')));
const CONFIG_FILE = path.join(HOME, 'config.json');
const STATE_FILE = path.join(HOME, 'pob-state.json');
const DOWNLOADS = path.join(HOME, 'downloads');
const DRY_RUN = has('dry-run');
const FORCE = has('force');
const UPDATE_ONLY = has('update');
const CHECK_ONLY = has('check');
const CHECK_UPDATE = has('check-update');
const NO_CONFIG = has('no-config');
const WITH_TRANSLATE = !has('no-translate');
const GAME = String(opt('game', 'all')).toLowerCase();
const FROM = opt('from', null);
const IS_WINDOWS = process.platform === 'win32';

const GAMES = {
  poe1: {
    label: 'PoB1',
    repo: 'PathOfBuildingCommunity/PathOfBuilding',
    configKey: 'pobDir',
    treePrefix: '3',
    envUrl: 'POB1_URL'
  },
  poe2: {
    label: 'PoB2',
    repo: 'PathOfBuildingCommunity/PathOfBuilding-PoE2',
    configKey: 'pob2Dir',
    // PoE2 moved from 0_1..0_5 to 1_0 on release; match any major_minor dir.
    treePrefix: '\\d+',
    envUrl: 'POB2_URL'
  }
};

const TRANSLATE_REPO = 'Chuanhsing/PoeCharm';
const TRANSLATE_DIR = path.join(HOME, 'translate', 'zh-rCN');
// The directory listing is fixed and small enough to embed: using the GitHub contents
// API here breaks on shared IPs because of the unauthenticated 60 req/h rate limit.
const TRANSLATE_FILES = [
  'Build.csv', 'BuildDisplayStats.csv', 'BuildListControl.csv', 'CalcBreakdown.csv',
  'CalcDefence.csv', 'CalcOffence.csv', 'CalcSections.csv', 'CalcSetup.csv', 'CalcsTab.csv',
  'CompareBuySimilar.csv', 'ComparePowerReportListControl.csv', 'CompareTab.csv',
  'ConfigOptions.csv', 'ConfigTab.csv', 'Data.csv', 'ExtBuildListControl.csv', 'Flask_tag.csv',
  'GUI.csv', 'GemSelectControl.csv', 'Gems_data.csv', 'Gems_data.txt.csv', 'Gems_tag.csv',
  'Help.csv', 'ImportTab.csv', 'ItemDBControl.csv', 'ItemListControl.csv',
  'ItemSetListControl.csv', 'ItemsTab.csv', 'Items_Accessories.txt.csv', 'Items_Armour.txt.csv',
  'Items_Flasks.txt.csv', 'Items_Gems.csv', 'Items_Gems.txt.csv', 'Items_Jewels.txt.csv',
  'Items_Minions.csv', 'Items_Oils.csv', 'Items_Weapons.txt.csv', 'Main.csv',
  'MinionListControl.csv', 'Minions_tag.csv', 'ModMap.csv', 'Monsters.csv', 'NotesTab.csv',
  'PartyTab.csv', 'PassiveTreeView.csv', 'PoBArchivesProvider.csv',
  'PowerReportListControl.csv', 'Query_Mod.csv', 'SharedItemListControl.csv',
  'SharedItemSetListControl.csv', 'SkillsTab.csv', 'Tatto.csv', 'TattooPassives.csv',
  'Test.csv', 'TimelessJewelListControl.csv', 'TradeQuery.csv', 'TradeQueryGenerator.csv',
  'Tree.csv', 'TreeTab.csv', 'Uniques.txt.csv', 'Unsorted.csv', 'Z.csv', 'passiveTree.csv',
  'statDescriptions.csv', 'stats_words_prefix.csv', 'stats_words_suffix.csv', 'tree_dn.csv',
  'tree_rt.csv', 'tree_sd.csv', 'unused.csv'
];

function log(message) {
  console.log(message);
}
function fail(message) {
  console.error(`x ${message}`);
  process.exitCode = 1;
}

function readConfig() {
  try {
    const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeConfig(config) {
  fs.mkdirSync(HOME, { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2) + '\n', 'utf8');
}

function readState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : { version: 1 };
  } catch {
    return { version: 1 };
  }
}

function writeState(state) {
  fs.mkdirSync(HOME, { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify({ version: 1, ...state }, null, 2) + '\n', 'utf8');
}

function readManifestVersion(root) {
  for (const file of [path.join(root, 'manifest.xml'), path.join(root, 'src', 'manifest.xml')]) {
    if (!exists(file)) continue;
    try {
      const xml = fs.readFileSync(file, 'utf8');
      const m = xml.match(/<Version\b[^>]*\bnumber="([^"]+)"/i);
      if (m && m[1]) {
        const ver = m[1].trim();
        return ver.startsWith('v') ? ver : `v${ver}`;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

function normalizeTag(tag) {
  if (!tag) return null;
  return String(tag).trim().replace(/^v/i, '') || null;
}

function isNewerTag(installed, latest) {
  const a = normalizeTag(installed);
  const b = normalizeTag(latest);
  if (!b) return false;
  if (!a) return true;
  if (a === b) return false;
  const pa = a.split('.').map((n) => Number.parseInt(n, 10));
  const pb = b.split('.').map((n) => Number.parseInt(n, 10));
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = Number.isFinite(pa[i]) ? pa[i] : 0;
    const vb = Number.isFinite(pb[i]) ? pb[i] : 0;
    if (vb !== va) return vb > va;
  }
  return a !== b;
}

function exists(p) {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

function isHeadlessPob(root) {
  const wrapper = path.join(root, 'src', 'HeadlessWrapper.lua');
  const lua = IS_WINDOWS ? path.join(root, 'runtime', 'lua51.dll') : path.join(root, 'runtime');
  return exists(wrapper) && exists(lua);
}

/** Newest TreeData table under the layouts PoB uses (<root>/TreeData or <root>/src/TreeData). */
function newestTreeDir(root, prefix) {
  const bases = [path.join(root, 'TreeData'), path.join(root, 'src', 'TreeData')];
  let best = null;
  for (const base of bases) {
    if (!exists(base)) continue;
    for (const name of fs.readdirSync(base)) {
      if (!new RegExp(`^${prefix}_\\d+`).test(name)) continue;
      const numeric = name
        .split('_')
        .slice(0, 2)
        .map((n) => Number.parseInt(n, 10));
      if (numeric.some((n) => Number.isNaN(n))) continue;
      if (!best || numeric[0] > best.numeric[0] || (numeric[0] === best.numeric[0] && numeric[1] > best.numeric[1])) {
        best = { numeric, dir: path.join(base, name) };
      }
    }
  }
  return best ? best.dir : null;
}

async function fetchJson(url) {
  const headers = { 'user-agent': 'poe-copilot-install-pob' };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

/** `/releases/latest` redirects to /tag/<tag> — no API quota, unlike api.github.com. */
async function resolveTag(repo) {
  try {
    const res = await fetch(`https://github.com/${repo}/releases/latest`, {
      redirect: 'manual',
      headers: { 'user-agent': 'poe-copilot-install-pob' }
    });
    const location = res.headers.get('location') || '';
    const match = location.match(/\/tag\/(.+)$/);
    if (match) return decodeURIComponent(match[1]);
  } catch {
    // fall through to the API
  }
  const release = await fetchJson(`https://api.github.com/repos/${repo}/releases/latest`);
  return release.tag_name;
}

async function resolveAsset(game) {
  const spec = GAMES[game];
  const override = process.env[spec.envUrl];
  if (override) return { url: override, size: null, tag: 'from ' + spec.envUrl };
  const tag = await resolveTag(spec.repo);
  if (!tag) throw new Error(`${spec.repo}: cannot resolve the latest release tag`);
  // Source archive, not the GUI installer: only this layout has src/HeadlessWrapper.lua.
  return {
    url: `https://codeload.github.com/${spec.repo}/zip/refs/tags/${tag}`,
    size: null,
    tag
  };
}

async function download(url, dest, expectedSize) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (exists(dest) && expectedSize && fs.statSync(dest).size === expectedSize) {
    log(`  cached ${path.basename(dest)} (${fmtSize(expectedSize)})`);
    return dest;
  }
  const tmp = `${dest}.part`;
  fs.rmSync(tmp, { force: true });
  log(`  downloading ${url}`);
  const res = await fetch(url, { headers: { 'user-agent': 'poe-copilot-install-pob' }, redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} while downloading`);
  const total = expectedSize ?? Number(res.headers.get('content-length')) ?? 0;
  let received = 0;
  let lastTick = 0;
  const out = fs.createWriteStream(tmp);
  for await (const chunk of res.body) {
    out.write(chunk);
    received += chunk.length;
    const now = Date.now();
    if (now - lastTick > 3000) {
      lastTick = now;
      const pct = total ? ` (${Math.round((received / total) * 100)}%)` : '';
      log(`  ${fmtSize(received)}${total ? ' / ' + fmtSize(total) : ''}${pct}`);
    }
  }
  await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
  if (total && received !== total) throw new Error(`size mismatch: got ${received}, expected ${total}`);
  fs.rmSync(dest, { force: true });
  fs.renameSync(tmp, dest);
  return dest;
}

function fmtSize(bytes) {
  if (!bytes) return '0 B';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function extractZip(zip, dest) {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  // GNU tar (Linux) cannot read zips; bsdtar (Windows) can; python zipfile always can.
  const attempts = [
    ['python3', ['-c', 'import sys,zipfile;zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])', zip, dest]],
    ['python', ['-c', 'import sys,zipfile;zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])', zip, dest]],
    ['tar', ['-xf', zip, '-C', dest]]
  ];
  for (const [cmd, argv] of attempts) {
    const probe = spawnSync(cmd, ['--version'], { encoding: 'utf8' });
    if (probe.error) continue;
    const res = spawnSync(cmd, argv, { stdio: 'inherit' });
    if (res.status === 0) return;
  }
  throw new Error('no zip extractor available (tried tar / python / python3)');
}

/** Find the directory that actually contains src/HeadlessWrapper.lua inside an extracted tree. */
function findPobRoot(dir, depth = 0) {
  if (depth > 4) return null;
  if (isHeadlessPob(dir)) return dir;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = findPobRoot(path.join(dir, entry.name), depth + 1);
    if (found) return found;
  }
  return null;
}

function moveDir(from, to) {
  fs.rmSync(to, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    fs.renameSync(from, to);
  } catch {
    // different drives / cross-device: copy then remove
    fs.cpSync(from, to, { recursive: true });
    fs.rmSync(from, { recursive: true, force: true });
  }
}

async function installGame(game, state) {
  const spec = GAMES[game];
  const target = path.join(HOME, 'pob', game);
  log(`\n== ${spec.label} ==`);
  const alreadyInstalled = isHeadlessPob(target);
  const currentVer = alreadyInstalled ? readManifestVersion(target) || state[game]?.installedTag || null : null;
  if (alreadyInstalled && !FORCE && !UPDATE_ONLY) {
    log(`  already installed: ${target}${currentVer ? ` (${currentVer})` : ''}`);
    return { root: target, updated: false };
  }

  let root = null;
  let installedTag = currentVer;
  let source = 'auto_download';
  if (FROM) {
    source = 'local_path';
    log(`  using --from ${FROM}`);
    if (!exists(FROM)) throw new Error(`--from path does not exist: ${FROM}`);
    if (FROM.toLowerCase().endsWith('.zip')) {
      const tmp = path.join(HOME, 'downloads', `from-${path.basename(FROM, path.extname(FROM))}`);
      extractZip(FROM, tmp);
      const found = findPobRoot(tmp);
      if (!found) throw new Error(`no src/HeadlessWrapper.lua inside ${FROM}`);
      moveDir(found, target);
      root = target;
    } else if (isHeadlessPob(FROM)) {
      // Register in place: no copy of a 600 MB install, just point the config at it.
      root = path.resolve(FROM);
    } else {
      const found = findPobRoot(FROM);
      if (!found) throw new Error(`${FROM} is neither a PoB install nor a folder containing one`);
      root = path.resolve(found);
    }
    installedTag = readManifestVersion(root) || null;
  } else {
    if (!IS_WINDOWS && !has('force-source')) {
      throw new Error(
        'Path of Building 官方只有 Windows 构建（GUI 便携包/安装器都没有 Linux 原生版）。' +
          'PoB 实算在 Linux/macOS 需要 wine/Lutris 运行 Windows 版，或在另一台 Windows 上跑；' +
          '用 --from <已有的可用 PoB 目录> 注册一个现成安装。' +
          '其余功能（抓取/市集/估价/poe.ninja/诊断/历史）在 Linux 已经可用。'
      );
    }
    const resolved = await resolveAsset(game);
    log(`  release ${resolved.tag} (source archive)`);
    state[game] = { ...(state[game] || {}), latestTag: resolved.tag, lastCheckedAt: new Date().toISOString() };
    if (UPDATE_ONLY && alreadyInstalled && !FORCE && !isNewerTag(currentVer, resolved.tag)) {
      log(`  up to date: ${currentVer || resolved.tag}`);
      return { root: target, updated: false };
    }
    if (DRY_RUN) return { root: null, updated: false };
    const zipName = `${spec.repo.split('/')[1]}-${resolved.tag}.zip`;
    const zip = await download(resolved.url, path.join(DOWNLOADS, zipName), resolved.size ?? undefined);
    const tmp = path.join(DOWNLOADS, `extract-${game}`);
    log('  extracting ...');
    extractZip(zip, tmp);
    const found = findPobRoot(tmp);
    if (!found) throw new Error(`extracted archive has no src/HeadlessWrapper.lua: ${tmp}`);
    moveDir(found, target);
    fs.rmSync(tmp, { recursive: true, force: true });
    root = target;
    installedTag = resolved.tag;
  }

  if (!isHeadlessPob(root)) {
    throw new Error(
      `not a headless PoB root (need src/HeadlessWrapper.lua + a runtime/ dir): ${root}`
    );
  }
  state[game] = {
    ...(state[game] || {}),
    installedTag,
    installedAt: new Date().toISOString(),
    source
  };
  log(`  installed: ${root}${installedTag ? ` (${installedTag})` : ''}`);
  if (!IS_WINDOWS) {
    log('  ! 源码只够 PoB 启动；加载 build 还缺 Linux 原生模块（lua-utf8 等），官方不提供。');
    log('    实算请用 Windows 版 PoB（或 --from 注册 wine 下可用的安装）。');
  }
  return { root, updated: true };
}

/**
 * PoB's headless host dlopen()s libluajit-5.1 on Linux/macOS. Instead of requiring
 * sudo, pull the distro package with `apt-get download` (userland, no root) and drop
 * the .so into <pob>/runtime where the worker looks first.
 */
function fetchLuaJitNoSudo(root) {
  const runtime = path.join(root, 'runtime');
  const dest = path.join(runtime, 'libluajit-5.1.so');
  const names = ['libluajit-5.1.so.2', 'libluajit-5.1.so'];
  if (names.some((name) => exists(path.join(runtime, name)))) return true;
  const tmp = path.join(HOME, 'downloads', 'luajit-deb');
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  const has = (cmd) => !spawnSync(cmd, ['--version'], { encoding: 'utf8' }).error;
  let deb = null;
  if (has('apt-get')) {
    const res = spawnSync('apt-get', ['download', 'libluajit-5.1-2'], { cwd: tmp, encoding: 'utf8' });
    if (res.status === 0) {
      deb = fs.readdirSync(tmp).find((f) => f.endsWith('.deb')) ?? null;
    }
  }
  if (!deb) {
    log('  ! 无法自动获取 LuaJIT（需要 apt-get，或手动安装）');
    return false;
  }
  const extracted = path.join(tmp, 'x');
  fs.mkdirSync(extracted, { recursive: true });
  if (has('dpkg-deb')) spawnSync('dpkg-deb', ['-x', path.join(tmp, deb), extracted], { encoding: 'utf8' });
  else spawnSync('ar', ['x', path.join(tmp, deb)], { cwd: tmp, encoding: 'utf8' });
  let so = null;
  const walk = (dir, depth = 0) => {
    if (so || depth > 5) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (/^libluajit-5\.1\.so(\.[0-9]+)*$/.test(entry.name)) so = full;
    }
  };
  walk(tmp);
  if (!so) {
    log('  ! LuaJIT .so not found inside the downloaded package');
    return false;
  }
  fs.copyFileSync(so, path.join(runtime, path.basename(so)));
  fs.rmSync(dest, { force: true });
  try {
    fs.symlinkSync(path.basename(so), dest);
  } catch {
    fs.copyFileSync(so, dest);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  log(`  LuaJIT -> ${runtime}/${path.basename(so)}`);
  return true;
}

/** PoB's headless host dlopen()s libluajit-5.1 on Linux/macOS; without it the engine cannot boot. */
function probeLinuxLuaJit(root) {
  const python = ['python3', 'python'].find((cmd) => !spawnSync(cmd, ['--version'], { encoding: 'utf8' }).error);
  if (!python) {
    log('  ! python not found, cannot verify LuaJIT (needed by the headless worker)');
    return;
  }
  const localSo = ['libluajit-5.1.so', 'libluajit-5.1.so.2'].map((n) => path.join(root, 'runtime', n)).find((p) => exists(p));
  // The worker loads <pob>/runtime first, so a vendored .so is all that matters.
  const libPath = localSo || 'libluajit-5.1.so.2';
  const probe = spawnSync(
    python,
    ['-c', 'import ctypes,sys; ctypes.CDLL(sys.argv[1]); print("ok")', libPath],
    { encoding: 'utf8' }
  );
  if (probe.status !== 0 || !String(probe.stdout).includes('ok')) {
    log('  ! LuaJIT not usable — PoB calculation will fail:');
    log('      Debian/Ubuntu: sudo apt install libluajit-5.1-2');
    log('      Fedora:        sudo dnf install luajit');
    log('      macOS:         brew install luajit');
  } else {
    log('  LuaJIT: ok');
  }
}

/** PoeCharm zh-rCN CSVs: CN->EN tables PoE1 export needs so PoB can parse the XML. */
async function installTranslate(overwrite = false) {
  log('\n== PoE1 CN->EN translate tables (PoeCharm zh-rCN) ==');
  if (exists(path.join(TRANSLATE_DIR, 'Items_Weapons.txt.csv')) && !overwrite) {
    log(`  already present: ${TRANSLATE_DIR}`);
    return TRANSLATE_DIR;
  }
  if (DRY_RUN) {
    log('  would download 70 CSV files from Chuanhsing/PoeCharm/Data/Translate/zh-rCN');
    return null;
  }
  fs.mkdirSync(TRANSLATE_DIR, { recursive: true });
  const base = `https://raw.githubusercontent.com/${TRANSLATE_REPO}/main/Data/Translate/zh-rCN`;
  let done = 0;
  let skipped = 0;
  for (const name of TRANSLATE_FILES) {
    const dest = path.join(TRANSLATE_DIR, name);
    if (!overwrite && exists(dest) && fs.statSync(dest).size > 0) {
      done += 1;
      continue;
    }
    const res = await fetch(`${base}/${name}`, { headers: { 'user-agent': 'poe-copilot-install-pob' } });
    if (!res.ok) {
      skipped += 1;
      continue;
    }
    fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
    done += 1;
    if (done % 20 === 0) log(`  ${done}/${TRANSLATE_FILES.length} files`);
  }
  log(`  ${done}/${TRANSLATE_FILES.length} CSV files -> ${TRANSLATE_DIR}${skipped ? ` (${skipped} skipped)` : ''}`);
  return TRANSLATE_DIR;
}

async function check(checkRemote = false) {
  const config = readConfig();
  const state = readState();
  for (const game of Object.keys(GAMES)) {
    const spec = GAMES[game];
    const target = path.join(HOME, 'pob', game);
    const configured = config[spec.configKey];
    const installed = isHeadlessPob(target);
    const configuredOk = typeof configured === 'string' && isHeadlessPob(configured);
    const activeRoot = installed ? target : configuredOk ? configured : null;
    const localVer = activeRoot ? readManifestVersion(activeRoot) || state[game]?.installedTag || null : null;
    let remoteSuffix = '';
    if (checkRemote) {
      try {
        const latest = await resolveTag(spec.repo);
        state[game] = { ...(state[game] || {}), latestTag: latest, lastCheckedAt: new Date().toISOString() };
        const hasUp = Boolean(activeRoot && isNewerTag(localVer, latest));
        remoteSuffix = hasUp ? ` [⬆ 有新版本 ${latest}]` : ` [最新 ${latest}]`;
      } catch (err) {
        remoteSuffix = ` [远端检查失败: ${err && err.message ? err.message : err}]`;
      }
    }
    log(`\n${spec.label}: ${activeRoot || '(not installed)'}${localVer ? ` (${localVer})` : ''}${remoteSuffix}`);
    if (!installed && !configuredOk && configured) log(`  config ${spec.configKey}=${configured} is not a headless PoB root`);
  }
  if (checkRemote) writeState(state);
  log(`\ntranslate: ${exists(path.join(TRANSLATE_DIR, 'Items_Weapons.txt.csv')) ? TRANSLATE_DIR : '(missing)'}`);
  log(`config: ${CONFIG_FILE}`);
}

async function main() {
  if (CHECK_ONLY || CHECK_UPDATE) {
    await check(CHECK_UPDATE);
    return;
  }
  if (!['all', 'poe1', 'poe2'].includes(GAME)) {
    throw new Error(`--game must be poe1|poe2|all (got ${GAME})`);
  }
  if (FROM && GAME === 'all') {
    throw new Error('--from requires an explicit --game poe1|poe2');
  }
  const games = GAME === 'all' ? ['poe1', 'poe2'] : [GAME];
  log(`PoE Copilot PoB installer`);
  log(`  home: ${HOME}`);
  log(`  platform: ${process.platform}`);
  if (DRY_RUN) log('  mode: dry-run');
  if (UPDATE_ONLY) log('  mode: update');

  const config = readConfig();
  const state = readState();
  const next = { version: 1, ...config };
  for (const game of games) {
    const { root, updated } = await installGame(game, state);
    if (!root) continue;
    if (!NO_CONFIG) next[GAMES[game].configKey] = root;
    if (game === 'poe1') {
      const tree = newestTreeDir(root, GAMES[game].treePrefix);
      if (tree && !NO_CONFIG && (!config.treeDataDir || FORCE || updated)) {
        next.treeDataDir = tree;
        log(`  treeDataDir -> ${tree}`);
      }
      if (WITH_TRANSLATE) {
        const overwriteTranslate = FORCE || (UPDATE_ONLY && updated);
        const translate = await installTranslate(overwriteTranslate);
        if (translate && !NO_CONFIG && (!config.translateZhDir || FORCE || overwriteTranslate)) {
          next.translateZhDir = translate;
          state.translateUpdatedAt = new Date().toISOString();
          log(`  translateZhDir -> ${translate}`);
        }
      }
    }
    if (game === 'poe2') {
      const tree = newestTreeDir(root, GAMES[game].treePrefix);
      if (tree) {
        const poe2 = { ...(config.poe2 && typeof config.poe2 === 'object' ? config.poe2 : {}) };
        if (!poe2.treeDataDir || FORCE || updated) {
          poe2.treeDataDir = tree;
          if (!NO_CONFIG) next.poe2 = poe2;
          log(`  poe2.treeDataDir -> ${tree}`);
        }
      }
    }
  }
  if (!DRY_RUN) {
    writeState(state);
    if (!NO_CONFIG) {
      writeConfig(next);
      log(`\nconfig updated: ${CONFIG_FILE}`);
    }
  }
  log(`
下一步：
  1. 重启 DSH 插件 / standalone（让 pob-calc-mcp 读到新配置）
  2. node scripts/doctor.mjs  —— PoB 一项应显示 ✓
  3. 面板 → 校准 → 需要有 PoB XML（抓一份新快照后自动导出）
`);
}

main().catch((error) => {
  console.error(`\nx ${error && error.message ? error.message : String(error)}`);
  process.exit(1);
});

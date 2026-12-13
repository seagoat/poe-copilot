import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import type { GameId } from '@poe-copilot/core';
import { poeCopilotHome } from './home.js';

export type PobInstallStatus = 'ready' | 'missing' | 'invalid';
export type PobInstallMode = 'install' | 'update' | 'force';

export interface PobGameEnvStatus {
  game: GameId;
  label: string;
  repo: string;
  status: PobInstallStatus;
  root: string | null;
  source: 'env' | 'config' | 'default' | 'legacy' | 'none';
  installedVersion: string | null;
  installedAt: string | null;
  latestTag: string | null;
  lastCheckedAt: string | null;
  hasUpdate: boolean;
  treeDataDir: string | null;
  detail: string;
}

export interface PobTranslateStatus {
  dir: string | null;
  presentCount: number;
  expectedCount: number;
  ready: boolean;
  updatedAt: string | null;
}

export interface PobEnvStatusPayload {
  home: string;
  configFile: string;
  platform: string;
  windowsNativeSupported: boolean;
  poe1: PobGameEnvStatus;
  poe2: PobGameEnvStatus;
  translate: PobTranslateStatus;
  checkedRemote: boolean;
  remoteError: string | null;
}

export interface PobInstallJobState {
  jobId: string;
  game: GameId | 'all';
  mode: PobInstallMode;
  status: 'running' | 'done' | 'error';
  stage: string;
  percent: number | null;
  logs: string[];
  alreadyLatest?: boolean;
  updatedGames: GameId[];
  envStatus?: PobEnvStatusPayload | null;
  error?: string | null;
  startedAt: string;
  finishedAt?: string | null;
}

interface PobStateGameRecord {
  installedTag?: string | null;
  installedAt?: string | null;
  source?: 'auto_download' | 'local_path';
  latestTag?: string | null;
  lastCheckedAt?: string | null;
}

interface PobStateFile {
  version: 1;
  poe1?: PobStateGameRecord;
  poe2?: PobStateGameRecord;
  translateUpdatedAt?: string | null;
}

const GAMES: Record<
  GameId,
  { label: string; repo: string; configKey: 'pobDir' | 'pob2Dir'; treePrefix: string; envKeys: string[] }
> = {
  poe1: {
    label: 'PoB1',
    repo: 'PathOfBuildingCommunity/PathOfBuilding',
    configKey: 'pobDir',
    treePrefix: '3',
    envKeys: ['POB1_ROOT', 'POB_DIR']
  },
  poe2: {
    label: 'PoB2',
    repo: 'PathOfBuildingCommunity/PathOfBuilding-PoE2',
    configKey: 'pob2Dir',
    // PoE2 moved from 0_1..0_5 to 1_0 on release; match any major_minor dir.
    treePrefix: '\\d+',
    envKeys: ['POB2_ROOT', 'POB2_DIR']
  }
};

const TRANSLATE_REPO = 'Chuanhsing/PoeCharm';
export const POB_TRANSLATE_FILES = [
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

const IS_WINDOWS = process.platform === 'win32';
const installJobs = new Map<string, PobInstallJobState>();

function exists(p: string): boolean {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

function readJsonObj(file: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function writeJsonObj(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function stateFilePath(): string {
  return path.join(poeCopilotHome(), 'pob-state.json');
}

function configFilePath(): string {
  return path.join(poeCopilotHome(), 'config.json');
}

function readPobState(): PobStateFile {
  const raw = readJsonObj(stateFilePath());
  return {
    version: 1,
    poe1: (raw.poe1 as PobStateGameRecord | undefined) ?? {},
    poe2: (raw.poe2 as PobStateGameRecord | undefined) ?? {},
    translateUpdatedAt: typeof raw.translateUpdatedAt === 'string' ? raw.translateUpdatedAt : null
  };
}

function writePobState(next: PobStateFile): void {
  writeJsonObj(stateFilePath(), next);
}

export function isHeadlessPobDir(root: string): boolean {
  const wrapper = path.join(root, 'src', 'HeadlessWrapper.lua');
  const lua = IS_WINDOWS ? path.join(root, 'runtime', 'lua51.dll') : path.join(root, 'runtime');
  return exists(wrapper) && exists(lua);
}

export function findPobRootInTree(dir: string, depth = 0): string | null {
  if (depth > 4) return null;
  if (isHeadlessPobDir(dir)) return dir;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = findPobRootInTree(path.join(dir, entry.name), depth + 1);
    if (found) return found;
  }
  return null;
}

export function newestTreeDir(root: string, prefix: string): string | null {
  const bases = [path.join(root, 'TreeData'), path.join(root, 'src', 'TreeData')];
  let best: { numeric: number[]; dir: string } | null = null;
  for (const base of bases) {
    if (!exists(base)) continue;
    for (const name of fs.readdirSync(base)) {
      if (!new RegExp(`^${prefix}_\\d+`).test(name)) continue;
      const numeric = name
        .split('_')
        .slice(0, 2)
        .map((n) => Number.parseInt(n, 10));
      if (numeric.some((n) => Number.isNaN(n))) continue;
      if (
        !best ||
        numeric[0] > best.numeric[0] ||
        (numeric[0] === best.numeric[0] && numeric[1] > best.numeric[1])
      ) {
        best = { numeric, dir: path.join(base, name) };
      }
    }
  }
  return best ? best.dir : null;
}

/** Parse version from PoB's local manifest.xml (e.g. <Version number="2.69.0" .../>). */
export function readManifestVersion(root: string): string | null {
  const candidates = [path.join(root, 'manifest.xml'), path.join(root, 'src', 'manifest.xml')];
  for (const file of candidates) {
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

function normalizeTag(tag: string | null | undefined): string | null {
  if (!tag) return null;
  const trimmed = tag.trim();
  if (!trimmed) return null;
  return trimmed.replace(/^v/i, '');
}

export function isNewerTag(installed: string | null, latest: string | null): boolean {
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

/** Zero-quota GitHub latest tag resolution via /releases/latest 302 redirect. */
export async function resolveLatestPobTag(repo: string): Promise<string> {
  try {
    const res = await fetch(`https://github.com/${repo}/releases/latest`, {
      redirect: 'manual',
      headers: { 'user-agent': 'poe-copilot-pob-manager' }
    });
    const location = res.headers.get('location') || '';
    const match = location.match(/\/tag\/(.+)$/);
    if (match) return decodeURIComponent(match[1]);
  } catch {
    // fall through to API
  }
  const headers: Record<string, string> = { 'user-agent': 'poe-copilot-pob-manager' };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers });
  if (!res.ok) throw new Error(`HTTP ${res.status} querying latest release for ${repo}`);
  const data = (await res.json()) as { tag_name?: string };
  if (!data.tag_name) throw new Error(`Empty tag_name for ${repo}`);
  return data.tag_name;
}

function resolveCandidateForGame(game: GameId, config: Record<string, unknown>): {
  root: string | null;
  source: PobGameEnvStatus['source'];
} {
  const spec = GAMES[game];
  const home = poeCopilotHome();
  const candidates: Array<{ dir: string | undefined; source: PobGameEnvStatus['source'] }> = [
    ...spec.envKeys.map((k) => ({ dir: process.env[k], source: 'env' as const })),
    {
      dir: typeof config[spec.configKey] === 'string' ? (config[spec.configKey] as string) : undefined,
      source: 'config'
    },
    { dir: path.join(home, 'pob', game), source: 'default' }
  ];
  if (game === 'poe1') {
    candidates.push(
      { dir: 'D:/PoeCharm/PathOfBuildingCommunity-Portable', source: 'legacy' },
      { dir: path.join(os.homedir(), 'PoeCharm/PathOfBuildingCommunity-Portable'), source: 'legacy' }
    );
  }

  for (const c of candidates) {
    if (c.dir && isHeadlessPobDir(c.dir)) {
      return { root: path.resolve(c.dir), source: c.source };
    }
  }
  for (const c of candidates) {
    if (c.dir && c.source !== 'default' && c.source !== 'legacy') {
      return { root: path.resolve(c.dir), source: c.source };
    }
  }
  return { root: null, source: 'none' };
}

function inspectTranslateStatus(config: Record<string, unknown>, state: PobStateFile): PobTranslateStatus {
  const home = poeCopilotHome();
  const homePob = typeof config.pobDir === 'string' ? config.pobDir : null;
  const candidates = [
    process.env.POB_TRANSLATE_ZH_DIR,
    typeof config.translateZhDir === 'string' ? config.translateZhDir : undefined,
    homePob ? path.join(homePob, 'Data', 'Translate', 'zh-rCN') : undefined,
    path.join(home, 'translate', 'zh-rCN'),
    'D:/PoeCharm/Data/Translate/zh-rCN'
  ];

  for (const dir of candidates) {
    if (!dir || !exists(dir)) continue;
    let count = 0;
    for (const f of POB_TRANSLATE_FILES) {
      const full = path.join(dir, f);
      if (exists(full)) {
        try {
          if (fs.statSync(full).size > 0) count += 1;
        } catch {
          // ignore
        }
      }
    }
    if (count > 0) {
      return {
        dir: path.resolve(dir),
        presentCount: count,
        expectedCount: POB_TRANSLATE_FILES.length,
        ready: exists(path.join(dir, 'Items_Weapons.txt.csv')) && exists(path.join(dir, 'tree_dn.csv')),
        updatedAt: state.translateUpdatedAt ?? null
      };
    }
  }
  return {
    dir: null,
    presentCount: 0,
    expectedCount: POB_TRANSLATE_FILES.length,
    ready: false,
    updatedAt: state.translateUpdatedAt ?? null
  };
}

export async function getPobEnvStatus(options: { checkRemote?: boolean } = {}): Promise<PobEnvStatusPayload> {
  const home = poeCopilotHome();
  const configFile = configFilePath();
  const config = readJsonObj(configFile);
  const state = readPobState();
  let remoteError: string | null = null;
  const nowIso = new Date().toISOString();

  if (options.checkRemote) {
    let stateChanged = false;
    for (const game of ['poe1', 'poe2'] as const) {
      try {
        const latestTag = await resolveLatestPobTag(GAMES[game].repo);
        state[game] = {
          ...(state[game] ?? {}),
          latestTag,
          lastCheckedAt: nowIso
        };
        stateChanged = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        remoteError = remoteError ? `${remoteError}; ${game}: ${msg}` : `${game}: ${msg}`;
      }
    }
    if (stateChanged) writePobState(state);
  }

  const buildGameStatus = (game: GameId): PobGameEnvStatus => {
    const spec = GAMES[game];
    const resolved = resolveCandidateForGame(game, config);
    const rec = state[game] ?? {};
    const valid = Boolean(resolved.root && isHeadlessPobDir(resolved.root));
    const manifestVer = valid && resolved.root ? readManifestVersion(resolved.root) : null;
    const installedVersion = manifestVer ?? rec.installedTag ?? null;
    const latestTag = rec.latestTag ?? null;
    const treeDataDir = valid && resolved.root ? newestTreeDir(resolved.root, spec.treePrefix) : null;
    const status: PobInstallStatus = !resolved.root ? 'missing' : valid ? 'ready' : 'invalid';
    const hasUpdate = valid && isNewerTag(installedVersion, latestTag);

    let detail = '';
    if (status === 'ready') {
      detail = hasUpdate
        ? `已就绪（发现新版本 ${latestTag}，当前 ${installedVersion ?? '未知'}）`
        : `已就绪${installedVersion ? ` (${installedVersion})` : ''}`;
    } else if (status === 'invalid') {
      detail = `目录缺少 src/HeadlessWrapper.lua 或 ${IS_WINDOWS ? 'runtime/lua51.dll' : 'runtime/'}`;
    } else {
      detail = '尚未安装或配置路径';
    }

    return {
      game,
      label: spec.label,
      repo: spec.repo,
      status,
      root: resolved.root,
      source: resolved.source,
      installedVersion,
      installedAt: rec.installedAt ?? null,
      latestTag,
      lastCheckedAt: rec.lastCheckedAt ?? null,
      hasUpdate,
      treeDataDir,
      detail
    };
  };

  return {
    home,
    configFile,
    platform: process.platform,
    windowsNativeSupported: IS_WINDOWS,
    poe1: buildGameStatus('poe1'),
    poe2: buildGameStatus('poe2'),
    translate: inspectTranslateStatus(config, state),
    checkedRemote: Boolean(options.checkRemote),
    remoteError
  };
}

export async function setPobLocalPath(params: {
  game: GameId;
  dir: string;
}): Promise<{ root: string; treeDataDir: string | null; envStatus: PobEnvStatusPayload }> {
  const rawDir = params.dir.trim();
  if (!rawDir) throw new Error('请填写本地 PoB 目录路径');
  const resolvedInput = path.resolve(rawDir);
  if (!exists(resolvedInput)) {
    throw new Error(`路径不存在：${resolvedInput}`);
  }
  const found = isHeadlessPobDir(resolvedInput) ? resolvedInput : findPobRootInTree(resolvedInput);
  if (!found) {
    throw new Error(
      `该目录下未找到有效的 PoB 源码布局（需包含 src/HeadlessWrapper.lua 与 ${IS_WINDOWS ? 'runtime/lua51.dll' : 'runtime/'}）：${resolvedInput}`
    );
  }

  const spec = GAMES[params.game];
  const configFile = configFilePath();
  const config = readJsonObj(configFile);
  const next: Record<string, unknown> = { version: 1, ...config };
  next[spec.configKey] = found;

  const tree = newestTreeDir(found, spec.treePrefix);
  if (params.game === 'poe1') {
    if (tree) next.treeDataDir = tree;
    const bundledTranslate = path.join(found, 'Data', 'Translate', 'zh-rCN');
    if (exists(path.join(bundledTranslate, 'Items_Weapons.txt.csv'))) {
      next.translateZhDir = bundledTranslate;
    }
  } else if (tree) {
    const poe2Obj =
      next.poe2 && typeof next.poe2 === 'object' ? { ...(next.poe2 as Record<string, unknown>) } : {};
    poe2Obj.treeDataDir = tree;
    next.poe2 = poe2Obj;
  }
  writeJsonObj(configFile, next);

  const state = readPobState();
  state[params.game] = {
    ...(state[params.game] ?? {}),
    installedTag: readManifestVersion(found) ?? state[params.game]?.installedTag ?? null,
    installedAt: new Date().toISOString(),
    source: 'local_path'
  };
  writePobState(state);

  const envStatus = await getPobEnvStatus({ checkRemote: false });
  return { root: found, treeDataDir: tree, envStatus };
}

function fmtSize(bytes: number): string {
  if (!bytes) return '0 B';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function extractZipArchive(zip: string, dest: string): void {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  const attempts: Array<[string, string[]]> = [
    ['python3', ['-c', 'import sys,zipfile;zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])', zip, dest]],
    ['python', ['-c', 'import sys,zipfile;zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])', zip, dest]],
    ['tar', ['-xf', zip, '-C', dest]]
  ];
  for (const [cmd, argv] of attempts) {
    const probe = spawnSync(cmd, ['--version'], { encoding: 'utf8' });
    if (probe.error) continue;
    const res = spawnSync(cmd, argv, { encoding: 'utf8' });
    if (res.status === 0) return;
  }
  throw new Error('未找到可用解压工具（python / python3 / tar 均不可用）');
}

function moveDirSafe(from: string, to: string): void {
  fs.rmSync(to, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    fs.renameSync(from, to);
  } catch {
    fs.cpSync(from, to, { recursive: true });
    fs.rmSync(from, { recursive: true, force: true });
  }
}

async function downloadFileWithProgress(
  url: string,
  dest: string,
  onProgress: (received: number, total: number) => void
): Promise<string> {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.part`;
  fs.rmSync(tmp, { force: true });
  const res = await fetch(url, { headers: { 'user-agent': 'poe-copilot-pob-manager' }, redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`下载失败 HTTP ${res.status}: ${url}`);
  const total = Number(res.headers.get('content-length')) || 0;
  let received = 0;
  let lastTick = 0;
  const out = fs.createWriteStream(tmp);
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        out.write(Buffer.from(value));
        received += value.length;
        const now = Date.now();
        if (now - lastTick > 1000) {
          lastTick = now;
          onProgress(received, total);
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
  await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
  onProgress(received, total);
  fs.rmSync(dest, { force: true });
  fs.renameSync(tmp, dest);
  return dest;
}

async function syncTranslateTables(
  forceOverwrite: boolean,
  pushLog: (msg: string) => void
): Promise<string> {
  const translateDir = path.join(poeCopilotHome(), 'translate', 'zh-rCN');
  fs.mkdirSync(translateDir, { recursive: true });
  const base = `https://raw.githubusercontent.com/${TRANSLATE_REPO}/main/Data/Translate/zh-rCN`;
  let done = 0;
  let skipped = 0;
  for (const name of POB_TRANSLATE_FILES) {
    const dest = path.join(translateDir, name);
    if (!forceOverwrite && exists(dest) && fs.statSync(dest).size > 0) {
      done += 1;
      continue;
    }
    const res = await fetch(`${base}/${name}`, { headers: { 'user-agent': 'poe-copilot-pob-manager' } });
    if (!res.ok) {
      skipped += 1;
      continue;
    }
    fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
    done += 1;
  }
  pushLog(`简中翻译表同步完成：${done}/${POB_TRANSLATE_FILES.length} CSV${skipped ? `（跳过 ${skipped}）` : ''}`);
  return translateDir;
}

export function startPobInstallJob(params: {
  game: GameId | 'all';
  mode: PobInstallMode;
  withTranslate?: boolean;
  onFinished?: () => Promise<void>;
}): PobInstallJobState {
  // Reuse active running job if any
  for (const existing of installJobs.values()) {
    if (existing.status === 'running') {
      return existing;
    }
  }

  const jobId = `pob-inst-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const job: PobInstallJobState = {
    jobId,
    game: params.game,
    mode: params.mode,
    status: 'running',
    stage: '初始化任务...',
    percent: 0,
    logs: [],
    updatedGames: [],
    startedAt: new Date().toISOString()
  };
  installJobs.set(jobId, job);

  const pushLog = (msg: string) => {
    job.logs.push(msg);
    if (job.logs.length > 40) job.logs.shift();
  };

  void (async () => {
    try {
      if (!IS_WINDOWS) {
        throw new Error('自动下载仅支持 Windows（Path of Building 官方仅发布 Windows LuaJIT 原生构建）');
      }
      const games: GameId[] = params.game === 'all' ? ['poe1', 'poe2'] : [params.game];
      const home = poeCopilotHome();
      const downloads = path.join(home, 'downloads');
      const configFile = configFilePath();
      const config = readJsonObj(configFile);
      const nextConfig: Record<string, unknown> = { version: 1, ...config };
      const state = readPobState();
      let anyUpdated = false;

      for (let idx = 0; idx < games.length; idx++) {
        const game = games[idx];
        const spec = GAMES[game];
        const target = path.join(home, 'pob', game);
        const alreadyInstalled = isHeadlessPobDir(target);

        job.stage = `[${spec.label}] 正在查询 GitHub 最新版本...`;
        pushLog(`查询 ${spec.repo} 最新 release tag...`);
        const latestTag = await resolveLatestPobTag(spec.repo);
        const currentVer = alreadyInstalled
          ? readManifestVersion(target) ?? state[game]?.installedTag ?? null
          : null;
        state[game] = {
          ...(state[game] ?? {}),
          latestTag,
          lastCheckedAt: new Date().toISOString()
        };

        if (params.mode === 'install' && alreadyInstalled) {
          pushLog(`${spec.label} 已安装于 ${target}（${currentVer ?? '未知版本'}），跳过重复下载`);
          continue;
        }
        if (params.mode === 'update' && alreadyInstalled && !isNewerTag(currentVer, latestTag)) {
          pushLog(`${spec.label} 已是最新版本（${currentVer ?? latestTag}），无需更新`);
          continue;
        }

        const url = `https://codeload.github.com/${spec.repo}/zip/refs/tags/${latestTag}`;
        const zipName = `${spec.repo.split('/')[1]}-${latestTag}.zip`;
        const zipPath = path.join(downloads, zipName);
        job.stage = `[${spec.label}] 正在下载 ${latestTag}...`;
        pushLog(`开始下载 ${spec.label} ${latestTag}...`);
        await downloadFileWithProgress(url, zipPath, (received, total) => {
          const pct = total > 0 ? Math.min(90, Math.round((received / total) * 85)) : null;
          job.percent = pct;
          job.stage = `[${spec.label}] 下载 ${latestTag}：${fmtSize(received)}${total ? ` / ${fmtSize(total)}` : ''}`;
        });

        job.stage = `[${spec.label}] 正在解压并校验 HeadlessWrapper.lua...`;
        job.percent = 88;
        const tmpExtract = path.join(downloads, `extract-${game}`);
        extractZipArchive(zipPath, tmpExtract);
        const found = findPobRootInTree(tmpExtract);
        if (!found) {
          throw new Error(`${spec.label} 压缩包中未找到 src/HeadlessWrapper.lua`);
        }
        moveDirSafe(found, target);
        fs.rmSync(tmpExtract, { recursive: true, force: true });
        if (!isHeadlessPobDir(target)) {
          throw new Error(`${spec.label} 解压校验失败：缺少 runtime/lua51.dll`);
        }

        nextConfig[spec.configKey] = target;
        const tree = newestTreeDir(target, spec.treePrefix);
        if (game === 'poe1') {
          if (tree) nextConfig.treeDataDir = tree;
        } else if (tree) {
          const poe2Obj =
            nextConfig.poe2 && typeof nextConfig.poe2 === 'object'
              ? { ...(nextConfig.poe2 as Record<string, unknown>) }
              : {};
          poe2Obj.treeDataDir = tree;
          nextConfig.poe2 = poe2Obj;
        }

        state[game] = {
          installedTag: latestTag,
          installedAt: new Date().toISOString(),
          source: 'auto_download',
          latestTag,
          lastCheckedAt: new Date().toISOString()
        };
        job.updatedGames.push(game);
        anyUpdated = true;
        pushLog(`${spec.label} ${latestTag} 安装完成 -> ${target}`);
      }

      const shouldSyncTranslate =
        params.withTranslate !== false &&
        (games.includes('poe1') && (anyUpdated || params.mode === 'force' || !inspectTranslateStatus(nextConfig, state).ready));
      if (shouldSyncTranslate) {
        job.stage = '正在同步 PoE1 简中翻译表（PoeCharm zh-rCN）...';
        job.percent = 94;
        const tDir = await syncTranslateTables(params.mode === 'update' || params.mode === 'force', pushLog);
        nextConfig.translateZhDir = tDir;
        state.translateUpdatedAt = new Date().toISOString();
      }

      writeJsonObj(configFile, nextConfig);
      writePobState(state);

      if (anyUpdated && params.onFinished) {
        job.stage = '正在热重启 pob-calc-mcp 引擎...';
        job.percent = 98;
        await params.onFinished();
        pushLog('已自动热重启 pob-calc-mcp');
      }

      job.envStatus = await getPobEnvStatus({ checkRemote: false });
      job.alreadyLatest = !anyUpdated && params.mode === 'update';
      job.percent = 100;
      job.stage = job.alreadyLatest ? '已是最新版本' : '完成';
      job.status = 'done';
      job.finishedAt = new Date().toISOString();
    } catch (err) {
      job.status = 'error';
      job.error = err instanceof Error ? err.message : String(err);
      job.stage = `失败：${job.error}`;
      job.finishedAt = new Date().toISOString();
      pushLog(`错误：${job.error}`);
    }
  })();

  return job;
}

export function pollPobInstallJob(jobId: string): PobInstallJobState | null {
  return installJobs.get(jobId) ?? null;
}

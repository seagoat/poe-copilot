/**
 * PoE2 live item reader bridge + local multi-page stash cache.
 *
 * PoE2 has no public stash / inventory API, so the 1:1 layout is filled by
 * screen-reading the open stash page(s) + 12x5 bag with
 * `stash_tool/app/PoE2ItemReader.ps1` (a standalone PowerShell CLI).
 *
 * Elevation: the CN game client often runs elevated (High integrity), while
 * DSH/Node is Medium — Windows UIPI then blocks SetCursorPos / SendInput, so a
 * direct child process can read the screen but cannot hover items. When the
 * `PoE2ItemReaderTask` scheduled task (RunLevel Highest) exists, we hand the
 * request to it through data/reader_request.json → reader_result.json.
 *
 * Multi-page & caching:
 * - Supports single-page read, `-AllPages` multi-page scan (keyboard/mouse V-list
 *   and gamepad scroll), `-ListPages`, and folder subpages (`-ListSubpages` /
 *   `-ClickSubpage`), with automatic keyboard/gamepad profile detection.
 * - Successful scans are persisted into `<dataDir>/poe2-stash-cache.json` so
 *   opening/switching tabs in the 1:1 UI is instant and never hijacks the mouse
 *   unless the user explicitly triggers a live scan.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export type Poe2StashScanMode = 'cached' | 'current' | 'all_pages';

export interface Poe2ReaderProfile {
  name?: string;
  dist?: number;
}

export interface Poe2ReaderItem {
  row: number;
  col: number;
  x: number;
  y: number;
  category?: string;
  rarity?: string;
  name?: string;
  base?: string;
  ilvl?: number;
  mods?: string[];
  text?: string;
}

export interface Poe2ReaderTarget {
  layout?: string;
  page?: string;
  mode?: string;
  cols?: number;
  rows?: number;
  detected?: number;
  scanned?: number;
  missed?: number;
  items?: Poe2ReaderItem[];
  error?: string;
  calibrated?: boolean;
  by?: string;
}

export interface Poe2ReaderPageResult {
  index?: number;
  name: string;
  kind?: string;
  skipped?: boolean;
  reason?: string;
  error?: string;
  detail?: string;
  detected?: number;
  scanned?: number;
  missed?: number;
  cols?: number;
  rows?: number;
  items?: Poe2ReaderItem[];
}

export interface Poe2ReaderSubpage {
  name: string;
  x: number;
  y: number;
}

export interface Poe2ReaderResult {
  ok: boolean;
  generatedAt?: string;
  elapsedMs?: number;
  window?: { hwnd: number; width: number; height: number; originX: number; originY: number } | null;
  profile?: Poe2ReaderProfile | null;
  inventory?: Poe2ReaderTarget | null;
  stash?: Poe2ReaderTarget | null;
  errors?: string[];
  /** -ListPages 输出：标签列表（rows/selected/selectedName） */
  tablist?: unknown;
  /** -AllPages 输出：每页 {index,name,kind,detected,items} */
  pages?: Poe2ReaderPageResult[];
  /** -WheelSteps 输出 */
  wheel?: unknown;
  /** -ClickRow 输出 */
  clickRow?: unknown;
  /** -ListSubpages 输出 */
  subpages?: Poe2ReaderSubpage[] | null;
}

export interface Poe2CachedStashPage {
  name: string;
  kind: 'normal' | 'special';
  cols: number;
  rows: number;
  detected: number;
  scanned: number;
  missed: number;
  items: Poe2ReaderItem[];
  updatedAt: string;
}

export interface Poe2StashCache {
  version: 1;
  updatedAt: string;
  profile: Poe2ReaderProfile | null;
  lastMode: 'current' | 'all_pages' | 'imported';
  pages: Record<string, Poe2CachedStashPage>;
  skippedPages: Array<{ name: string; reason: string }>;
  inventory: {
    cols: number;
    rows: number;
    detected: number;
    items: Poe2ReaderItem[];
    updatedAt: string;
  } | null;
}

export interface ReadPoe2ItemsOpts {
  target?: 'inventory' | 'stash' | 'both';
  /** Stash page name (matches data/reader_layouts.json key or stash_config layout/alias). */
  page?: string;
  /** Direct layout name (calibrated reader layout or stash_config layout). */
  layout?: string;
  /** Offline test: read a saved screenshot instead of capturing the game window. */
  image?: string;
  maxCells?: number;
  hoverMs?: number;
  dryRun?: boolean;
  timeoutMs?: number;
  /** 多页：依次点击标签行读所有"普通"页（特殊页跳过）。 */
  allPages?: boolean;
  /** 只列标签列表（OCR 名字 + 行坐标 + 当前选中行）。 */
  listPages?: boolean;
  /** AllPages 最多扫几页（0/缺省 = 全部可识别页）。 */
  maxPages?: number;
  /** 调试: 滚轮滚 N 格（正=向下），返回滚动前后 tablist 状态。 */
  wheelSteps?: number;
  /** 调试: 点击 tablist 第 i 行。 */
  clickRow?: number;
  /** 文件夹页：只列子页面卡片（名字+坐标）。 */
  listSubpages?: boolean;
  /** 文件夹页：点击指定子页卡片（名字如 24/7 或坐标 "x,y"）后再读当前页。 */
  clickSubpage?: string;
  /** Override the reader script path (default: POE2_ITEM_READER_SCRIPT env or cfg.poe2ReaderScript). */
  scriptPath?: string;
  /** Transport: auto(默认) = 有 PoE2ItemReaderTask 计划任务就走它（管理员权限，绕过 UIPI），否则直接 spawn。 */
  via?: 'auto' | 'direct' | 'task';
  /** 计划任务名（默认 POE2_READER_TASK 或 'PoE2ItemReaderTask'）。 */
  taskName?: string;
}

export const DEFAULT_POE2_READER_SCRIPT =
  'E:/worksrc/PathOfBuildingCommunity/_bdanalysis/stash_tool/app/PoE2ItemReader.ps1';
export const DEFAULT_POE2_READER_TASK = 'PoE2ItemReaderTask';

export function isPoe2ReaderAvailable(scriptPath?: string): boolean {
  try {
    return fs.existsSync(scriptPath || process.env.POE2_ITEM_READER_SCRIPT || DEFAULT_POE2_READER_SCRIPT);
  } catch {
    return false;
  }
}

export function resolvePoe2StashCachePath(dataDir: string): string {
  return path.join(dataDir, 'poe2-stash-cache.json');
}

function isLikelyGarbageTabName(name: string): boolean {
  const s = name.trim();
  if (!s) return true;
  if (/[%％+：:()（）,，。/\\#\[\]]/.test(s)) return true;
  if (/^0+$/.test(s)) return true;
  if (/^\d+$/.test(s) && Number(s) > 20) return true;
  if (/^0[\u4e00-\u9fff]$/.test(s)) return true;
  return false;
}

/** Merge a reader scan result into an existing PoE2 stash cache (pure, non-destructive). */
export function mergePoe2ReaderResultIntoCache(
  existing: Poe2StashCache | null,
  res: Poe2ReaderResult,
  mode: 'current' | 'all_pages' | 'imported'
): Poe2StashCache {
  const now = res.generatedAt || new Date().toISOString();
  const next: Poe2StashCache = existing
    ? {
        version: 1,
        updatedAt: now,
        profile: res.profile ?? existing.profile ?? null,
        lastMode: mode,
        pages: { ...existing.pages },
        skippedPages: [...(existing.skippedPages ?? [])],
        inventory: existing.inventory ? { ...existing.inventory } : null
      }
    : {
        version: 1,
        updatedAt: now,
        profile: res.profile ?? null,
        lastMode: mode,
        pages: {},
        skippedPages: [],
        inventory: null
      };

  const pagesArr = Array.isArray(res.pages) ? res.pages : [];
  if (pagesArr.length > 0) {
    const skipped: Array<{ name: string; reason: string }> = [];
    const seenSkipped = new Set<string>();
    for (const p of pagesArr) {
      const name = String(p?.name ?? '').trim();
      if (!name) continue;
      if (p.skipped) {
        if (!seenSkipped.has(name) && !isLikelyGarbageTabName(name)) {
          seenSkipped.add(name);
          skipped.push({ name, reason: String(p.reason ?? 'special/folder') });
        }
        continue;
      }
      if (p.error) continue;
      const items = Array.isArray(p.items) ? p.items : [];
      next.pages[name] = {
        name,
        kind: p.kind === 'special' ? 'special' : 'normal',
        cols: Math.max(1, Number(p.cols ?? 12) || 12),
        rows: Math.max(1, Number(p.rows ?? 12) || 12),
        detected: Number(p.detected ?? items.length) || 0,
        scanned: Number(p.scanned ?? items.length) || 0,
        missed: Number(p.missed ?? 0) || 0,
        items,
        updatedAt: now
      };
    }
    next.skippedPages = skipped;
  }

  if (res.stash && !res.stash.error) {
    const pageName = String(res.stash.page ?? '').trim() || '当前页';
    const items = Array.isArray(res.stash.items) ? res.stash.items : [];
    const hasData =
      items.length > 0 || Number(res.stash.detected ?? 0) > 0 || Number(res.stash.scanned ?? 0) > 0;
    if (hasData) {
      next.pages[pageName] = {
        name: pageName,
        kind: 'normal',
        cols: Math.max(1, Number(res.stash.cols ?? 12) || 12),
        rows: Math.max(1, Number(res.stash.rows ?? 12) || 12),
        detected: Number(res.stash.detected ?? items.length) || 0,
        scanned: Number(res.stash.scanned ?? items.length) || 0,
        missed: Number(res.stash.missed ?? 0) || 0,
        items,
        updatedAt: now
      };
    }
  }

  if (res.inventory && !res.inventory.error) {
    const items = Array.isArray(res.inventory.items) ? res.inventory.items : [];
    const wasScanned =
      items.length > 0 || res.inventory.scanned !== undefined || res.inventory.detected !== undefined;
    if (wasScanned) {
      next.inventory = {
        cols: Math.max(1, Number(res.inventory.cols ?? 12) || 12),
        rows: Math.max(1, Number(res.inventory.rows ?? 5) || 5),
        detected: Number(res.inventory.detected ?? items.length) || 0,
        items,
        updatedAt: now
      };
    }
  }

  return next;
}

export function savePoe2StashCache(dataDir: string, cache: Poe2StashCache): void {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const file = resolvePoe2StashCachePath(dataDir);
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    // best-effort persistence
  }
}

/**
 * Load persisted PoE2 live stash cache from dataDir.
 * If a fresher `stash_tool/data/reader_result.json` exists from a recent CLI/task
 * scan, automatically merge it in so the UI immediately reflects it at 0ms cost.
 */
export function loadPoe2StashCache(dataDir: string, scriptPath?: string): Poe2StashCache | null {
  const file = resolvePoe2StashCachePath(dataDir);
  let cache: Poe2StashCache | null = null;
  let cacheMtimeMs = 0;
  try {
    if (fs.existsSync(file)) {
      const stat = fs.statSync(file);
      cacheMtimeMs = stat.mtimeMs;
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Poe2StashCache;
      if (parsed && parsed.version === 1 && parsed.pages && typeof parsed.pages === 'object') {
        cache = parsed;
      }
    }
  } catch {
    cache = null;
  }

  // Opportunistic import from reader_result.json when newer than our cache
  const resolvedScript =
    scriptPath || process.env.POE2_ITEM_READER_SCRIPT || process.env.POE2_READER_SCRIPT || DEFAULT_POE2_READER_SCRIPT;
  try {
    const externalResult = path.join(path.dirname(resolvedScript), '..', 'data', 'reader_result.json');
    if (fs.existsSync(externalResult)) {
      const extStat = fs.statSync(externalResult);
      if (!cache || extStat.mtimeMs > cacheMtimeMs + 1000) {
        const raw = JSON.parse(fs.readFileSync(externalResult, 'utf8')) as Poe2ReaderResult;
        const hasUseful =
          Boolean(raw?.ok) &&
          ((Array.isArray(raw.pages) && raw.pages.some((p) => !p.skipped && !p.error)) ||
            Boolean(raw.stash && !raw.stash.error && (raw.stash.items?.length ?? 0) > 0) ||
            Boolean(raw.inventory && !raw.inventory.error && (raw.inventory.items?.length ?? 0) > 0));
        if (hasUseful) {
          const merged = mergePoe2ReaderResultIntoCache(cache, raw, 'imported');
          savePoe2StashCache(dataDir, merged);
          cache = merged;
        }
      }
    }
  } catch {
    // ignore external reader_result read errors
  }

  return cache;
}

/** Sort PoE2 cached pages naturally: numeric tab names (1, 2, 4, 5, 6) first, then alphabetical. */
export function sortPoe2CachedPages(pages: Poe2CachedStashPage[]): Poe2CachedStashPage[] {
  return [...pages].sort((a, b) => {
    const aNum = /^\d+$/.test(a.name) ? Number(a.name) : null;
    const bNum = /^\d+$/.test(b.name) ? Number(b.name) : null;
    if (aNum != null && bNum != null) return aNum - bNum;
    if (aNum != null) return -1;
    if (bNum != null) return 1;
    return a.name.localeCompare(b.name, 'zh-CN');
  });
}

interface ExecOut {
  code: number | null;
  stdout: string;
  stderr: string;
}

function execP(cmd: string, args: string[], timeoutMs: number, maxBuffer = 8 * 1024 * 1024): Promise<ExecOut> {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { encoding: 'utf8', timeout: timeoutMs, maxBuffer, windowsHide: true }, (err, stdout, stderr) => {
        const code = err && typeof (err as { code?: unknown }).code === 'number' ? ((err as { code?: number }).code ?? 1) : err ? 1 : 0;
        resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      });
    } catch (e) {
      resolve({ code: 1, stdout: '', stderr: String(e) });
    }
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms));
}

let taskCheckCache: { name: string; at: number; ok: boolean } | null = null;

async function taskExists(taskName: string): Promise<boolean> {
  const now = Date.now();
  if (taskCheckCache && taskCheckCache.name === taskName && now - taskCheckCache.at < 60_000) {
    return taskCheckCache.ok;
  }
  const r = await execP('schtasks', ['/query', '/tn', taskName], 8000);
  const ok = r.code === 0;
  taskCheckCache = { name: taskName, at: now, ok };
  return ok;
}

/** 通过计划任务（管理员权限）跑读取器：写 request → schtasks /run → 轮询 done/result。 */
async function readViaTask(script: string, opts: ReadPoe2ItemsOpts, taskName: string): Promise<Poe2ReaderResult> {
  const dataDir = path.join(path.dirname(script), '..', 'data');
  const reqFile = path.join(dataDir, 'reader_request.json');
  const resFile = path.join(dataDir, 'reader_result.json');
  const doneFile = path.join(dataDir, 'reader_done.json');
  const nonce = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const req = {
    nonce,
    target: opts.target ?? 'both',
    page: opts.page,
    layout: opts.layout,
    maxCells: opts.maxCells,
    hoverMs: opts.hoverMs,
    dryRun: Boolean(opts.dryRun),
    image: opts.image,
    allPages: Boolean(opts.allPages),
    listPages: Boolean(opts.listPages),
    maxPages: opts.maxPages ?? 0,
    wheelSteps: opts.wheelSteps ?? 0,
    clickRow: opts.clickRow ?? -1,
    listSubpages: Boolean(opts.listSubpages),
    clickSubpage: opts.clickSubpage ?? ''
  };
  try {
    fs.writeFileSync(reqFile + '.tmp', JSON.stringify(req), 'utf8');
    fs.renameSync(reqFile + '.tmp', reqFile);
  } catch (e) {
    return { ok: false, elapsedMs: 0, errors: [`写读取请求失败: ${String(e)}`] };
  }
  const run = await execP('schtasks', ['/run', '/tn', taskName], 15000);
  if (run.code !== 0) {
    return {
      ok: false,
      elapsedMs: 0,
      errors: [`无法启动计划任务 ${taskName}: ${(run.stderr || run.stdout || '').slice(0, 300)}`]
    };
  }
  const deadline = Date.now() + (opts.timeoutMs ?? 300000);
  while (Date.now() < deadline) {
    try {
      if (fs.existsSync(doneFile)) {
        const done = JSON.parse(fs.readFileSync(doneFile, 'utf8')) as { nonce?: string; exitCode?: number };
        if (done.nonce === nonce) {
          try {
            const parsed = JSON.parse(fs.readFileSync(resFile, 'utf8')) as Poe2ReaderResult;
            if (parsed && typeof parsed === 'object') return parsed;
          } catch {
            /* fallthrough */
          }
          return { ok: false, elapsedMs: 0, errors: ['计划任务已完成，但结果文件不是有效 JSON'] };
        }
      }
    } catch {
      /* ignore transient read errors */
    }
    await sleep(250);
  }
  return { ok: false, elapsedMs: 0, errors: ['等待 PoE2ItemReaderTask 计划任务超时'] };
}

/** Spawn the PoE2 item reader CLI directly (same-integrity child) and return its JSON. Never throws. */
function readDirect(script: string, opts: ReadPoe2ItemsOpts): Promise<Poe2ReaderResult> {
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Target', opts.target ?? 'both'];
  if (opts.page) args.push('-Page', opts.page);
  if (opts.layout) args.push('-Layout', opts.layout);
  if (opts.image) args.push('-Image', opts.image);
  if (opts.maxCells) args.push('-MaxCells', String(opts.maxCells));
  if (opts.hoverMs) args.push('-HoverMs', String(opts.hoverMs));
  if (opts.dryRun) args.push('-DryRun');
  if (opts.allPages) args.push('-AllPages');
  if (opts.listPages) args.push('-ListPages');
  if (opts.maxPages) args.push('-MaxPages', String(opts.maxPages));
  if (opts.wheelSteps) args.push('-WheelSteps', String(opts.wheelSteps));
  if (opts.clickRow !== undefined && opts.clickRow >= 0) args.push('-ClickRow', String(opts.clickRow));
  if (opts.listSubpages) args.push('-ListSubpages');
  if (opts.clickSubpage) args.push('-ClickSubpage', opts.clickSubpage);

  return new Promise<Poe2ReaderResult>((resolve) => {
    try {
      execFile(
        'powershell.exe',
        args,
        { encoding: 'utf8', timeout: opts.timeoutMs ?? 300000, maxBuffer: 64 * 1024 * 1024, windowsHide: true },
        (err, stdout, stderr) => {
          const out = String(stdout ?? '').trim();
          try {
            const parsed = JSON.parse(out) as Poe2ReaderResult;
            if (parsed && typeof parsed === 'object') {
              resolve(parsed);
              return;
            }
          } catch {
            /* fall through */
          }
          const detail = `${String(stderr ?? '').slice(-600)} | stdout: ${out.slice(0, 200)}`;
          resolve({
            ok: false,
            elapsedMs: 0,
            errors: [`PoE2 物品读取器执行失败 (${(err as NodeJS.ErrnoException | null)?.code ?? 'parse-error'}): ${detail}`]
          });
        }
      );
    } catch (e) {
      resolve({ ok: false, elapsedMs: 0, errors: [`PoE2 物品读取器启动失败: ${String(e)}`] });
    }
  });
}

/** Read PoE2 stash page + inventory through the standalone reader CLI. Never throws. */
export async function readPoe2Items(opts: ReadPoe2ItemsOpts = {}): Promise<Poe2ReaderResult> {
  const script =
    opts.scriptPath || process.env.POE2_ITEM_READER_SCRIPT || process.env.POE2_READER_SCRIPT || DEFAULT_POE2_READER_SCRIPT;
  if (!fs.existsSync(script)) {
    return { ok: false, elapsedMs: 0, errors: [`找不到 PoE2 物品读取器脚本: ${script}`] };
  }
  const via =
    opts.via ?? ((process.env.POE2_READER_VIA as 'auto' | 'direct' | 'task' | undefined) ?? 'auto');
  const taskName = opts.taskName || process.env.POE2_READER_TASK || DEFAULT_POE2_READER_TASK;
  if (via === 'task' || (via === 'auto' && (await taskExists(taskName)))) {
    return readViaTask(script, opts, taskName);
  }
  return readDirect(script, opts);
}

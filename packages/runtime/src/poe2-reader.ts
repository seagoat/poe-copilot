/**
 * PoE2 live item reader bridge.
 *
 * PoE2 has no public stash / inventory API, so the 1:1 layout is filled by
 * screen-reading the currently open stash page + the 12x5 bag with
 * `stash_tool/app/PoE2ItemReader.ps1` (a standalone PowerShell CLI).
 *
 * Elevation: the CN game client often runs elevated (High integrity), while
 * DSH/Node is Medium — Windows UIPI then blocks SetCursorPos / SendInput, so a
 * direct child process can read the screen but cannot hover items. When the
 * `PoE2ItemReaderTask` scheduled task (RunLevel Highest) exists, we hand the
 * request to it through data/reader_request.json → reader_result.json.
 *
 * The reader returns raw item text (game Ctrl+C) plus light parsed fields.
 * This module only spawns / parses; mapping to StashLayoutItem happens in
 * upstream.ts (getStashLayout PoE2 branch).
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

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

export interface Poe2ReaderResult {
  ok: boolean;
  generatedAt?: string;
  elapsedMs?: number;
  window?: { hwnd: number; width: number; height: number; originX: number; originY: number } | null;
  inventory?: Poe2ReaderTarget | null;
  stash?: Poe2ReaderTarget | null;
  errors?: string[];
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
    image: opts.image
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

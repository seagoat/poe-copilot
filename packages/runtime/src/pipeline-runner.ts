// "Can this host run the PoE1 capture pipeline?" — a capability question, not an OS
// question.
//
// The pipeline is plain PowerShell 5.1-era script, but nothing in it is Windows-only:
// PowerShell 7 runs it on linux/darwin, and the single Windows-flavoured name left in
// it is the HTTP client `curl.exe` (lib/Api.ps1 resolves it with Get-Command), which
// the installer satisfies with a symlink shim. Gating on `process.platform` therefore
// blocked hosts that could have worked. Gate on the runner instead — the same rule the
// DSH host applies when it decides `pipelineSupported`.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export interface Poe1Runner {
  /** A PowerShell interpreter was found (or this is Windows, which always has one). */
  ok: boolean;
  /** Interpreter that will run PoE1CN.ps1, e.g. `pwsh` or `C:\…\powershell.exe`. */
  command: string | null;
  /** Actionable next step when `ok` is false. */
  hint?: string;
}

/** Where `scripts/install-pwsh.mjs` puts the portable interpreter + the curl.exe shim. */
const PORTABLE_ROOT = path.join(os.homedir(), '.poe-copilot', 'tools');

function isExecutable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

let cached: Poe1Runner | null = null;

/**
 * Resolve (once) the interpreter that will drive PoE1CN.ps1, and prepare the process
 * environment the MCP child inherits: `POE1CN_PS` for poe-character-mcp's own actions
 * and the `curl.exe` shim directory on PATH for the pipeline's HTTP calls.
 */
export function poe1Runner(): Poe1Runner {
  if (cached) return cached;
  if (process.platform === 'win32') {
    cached = { ok: true, command: 'powershell.exe' };
    return cached;
  }
  const candidates: string[] = [];
  if (process.env.POE1CN_PS) candidates.push(process.env.POE1CN_PS);
  candidates.push(path.join(PORTABLE_ROOT, 'pwsh', 'pwsh'), 'pwsh');
  for (const candidate of candidates) {
    // A bare name goes through PATH; a path must actually exist and be executable.
    if (candidate.includes(path.sep) && !isExecutable(candidate)) continue;
    const probe = spawnSync(candidate, ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], {
      encoding: 'utf8',
      timeout: 15000
    });
    if (probe.status !== 0) continue;
    process.env.POE1CN_PS = candidate;
    const shimDir = path.join(PORTABLE_ROOT, 'bin');
    const parts = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
    if (fs.existsSync(shimDir) && !parts.includes(shimDir)) {
      process.env.PATH = [shimDir, ...parts].join(path.delimiter);
    }
    cached = { ok: true, command: candidate };
    return cached;
  }
  cached = {
    ok: false,
    command: null,
    hint:
      `本机（${process.platform}）没找到 PowerShell 解释器。装便携版：在仓库里跑 \`node scripts/install-pwsh.mjs\`` +
      '（插件安装的跑 `node install-pwsh.mjs`），它会下载到 ~/.poe-copilot/tools/pwsh 并建好 curl.exe 垫片，无需 root。' +
      '装好后抓取、验证登录态、报告、PoB 导出、书签包导入全部可用；' +
      '市集查价、poe.ninja 行情、已有快照的诊断本来就不依赖管线。'
  };
  return cached;
}

/** Test hook: forget the cached probe (does not unset env side effects). */
export function resetPoe1RunnerCache(): void {
  cached = null;
}

import fs from 'node:fs';
import path from 'node:path';

/**
 * Tiny cross-process advisory lock for the JSON stores.
 *
 * Two harnesses (the Antigravity MCP server and the DSH bundle) share one data
 * directory, and every store is a read-modify-write of a whole JSON file. The
 * atomic `tmp` + `rename` write keeps readers consistent but cannot stop a lost
 * update when both sides read the same snapshot and write back different
 * results. This lock serializes the read-modify-write window across processes.
 *
 * The lock is a `wx`-created file holding an owner token. `staleMs` breaks a
 * lock left behind by a crashed process; `timeoutMs` bounds the wait so a
 * wedged holder degrades to the previous behaviour instead of hanging a tool.
 */
export interface FileLockOptions {
  /** Give up (and run unlocked) after this long. @default 3000 */
  timeoutMs?: number;
  /** Treat a lock older than this as orphaned. @default 10000 */
  staleMs?: number;
  /** Poll interval. @default 15 */
  retryMs?: number;
}

function sleepSync(ms: number): void {
  const buffer = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(buffer, 0, 0, ms);
}

function ownerAlive(token: string): boolean {
  const pid = Number(token.split(':')[0]);
  if (!Number.isFinite(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export class FileLock {
  private readonly lockPath: string;
  private readonly timeoutMs: number;
  private readonly staleMs: number;
  private readonly retryMs: number;
  private readonly token: string;
  private held = false;

  constructor(targetPath: string, options: FileLockOptions = {}) {
    this.lockPath = `${targetPath}.lock`;
    this.timeoutMs = options.timeoutMs ?? 3000;
    this.staleMs = options.staleMs ?? 10_000;
    this.retryMs = options.retryMs ?? 15;
    this.token = `${process.pid}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
  }

  /** @returns whether the lock was actually taken (false = ran unlocked after the timeout). */
  acquire(): boolean {
    fs.mkdirSync(path.dirname(this.lockPath), { recursive: true });
    const deadline = Date.now() + this.timeoutMs;
    for (;;) {
      try {
        const fd = fs.openSync(this.lockPath, 'wx');
        fs.writeSync(fd, this.token);
        fs.closeSync(fd);
        this.held = true;
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      if (this.breakIfStale()) continue;
      if (Date.now() >= deadline) return false;
      sleepSync(this.retryMs);
    }
  }

  release(): void {
    if (!this.held) return;
    this.held = false;
    try {
      // Only the owner removes the file: a stale lock may already belong to another process.
      const current = fs.readFileSync(this.lockPath, 'utf8');
      if (current === this.token) fs.unlinkSync(this.lockPath);
    } catch {
      // Already gone or unreadable; nothing to release.
    }
  }

  private breakIfStale(): boolean {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(this.lockPath);
    } catch {
      return false;
    }
    const age = Date.now() - stat.mtimeMs;
    if (age < this.staleMs) return false;
    let token = '';
    try {
      token = fs.readFileSync(this.lockPath, 'utf8');
    } catch {
      // vanished between stat and read
    }
    // A live owner that is merely slow keeps its lock; only a dead pid or an
    // unreadable/empty lock is stolen.
    if (token && ownerAlive(token)) return false;
    try {
      fs.unlinkSync(this.lockPath);
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Run `fn` while holding an advisory lock on `targetPath`'s sibling `.lock`.
 * Falls back to an unlocked run when the lock cannot be taken in time; the
 * store's atomic write still keeps the file parseable in that case.
 */
export function withFileLock<T>(targetPath: string, fn: () => T, options?: FileLockOptions): T {
  const lock = new FileLock(targetPath, options);
  lock.acquire();
  try {
    return fn();
  } finally {
    lock.release();
  }
}

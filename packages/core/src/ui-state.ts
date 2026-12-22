import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from './file-lock.js';

/**
 * Cross-harness UI state: which panel the user was looking at, which sub-view,
 * which preferences. Both harnesses (Antigravity's side pane and the DSH
 * sidebar tab) keep it in the shared data dir so "carry on where I left off"
 * works across them.
 *
 * Deliberately not a live mirror: it is written on change (debounced by the
 * caller) and read on mount, so two harnesses never fight over focus.
 * Values must be JSON; anything unserializable or oversized is dropped rather
 * than stored, because the other harness has to be able to read it.
 */
export interface UiStateFile {
  version: 1;
  updatedAt: string;
  source: string;
  ui: Record<string, unknown>;
}

const MAX_BYTES = 64 * 1024;

function sanitize(value: unknown): unknown {
  if (value === null) return null;
  const type = typeof value;
  if (type === 'string' || type === 'boolean') return value;
  if (type === 'number') return Number.isFinite(value as number) ? value : undefined;
  if (Array.isArray(value)) {
    return value.map(sanitize).filter((item) => item !== undefined);
  }
  if (type === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const clean = sanitize(item);
      if (clean !== undefined) out[key] = clean;
    }
    return out;
  }
  return undefined;
}

export class UiStateStore {
  private readonly filePath: string;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'ui-state.json');
  }

  read(): UiStateFile {
    const empty: UiStateFile = {
      version: 1,
      updatedAt: new Date(0).toISOString(),
      source: '',
      ui: {}
    };
    if (!fs.existsSync(this.filePath)) return empty;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<UiStateFile>;
      const ui = parsed.ui && typeof parsed.ui === 'object' ? (sanitize(parsed.ui) as Record<string, unknown>) : {};
      return {
        version: 1,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : empty.updatedAt,
        source: typeof parsed.source === 'string' ? parsed.source : '',
        ui
      };
    } catch {
      return empty;
    }
  }

  /**
   * Merge a partial UI state into the shared file.
   * @param patch - keys to write; `undefined` removes a key, other non-JSON values are ignored.
   * @param source - which harness wrote this (`antigravity` | `dsh`).
   */
  patch(patch: Record<string, unknown>, source = 'unknown'): UiStateFile {
    return withFileLock(this.filePath, () => {
      const current = this.read();
      const next: Record<string, unknown> = { ...current.ui };
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) {
          delete next[key];
          continue;
        }
        const clean = sanitize(value);
        if (clean !== undefined) {
          // Merge per-game snapshot maps so updating PoE1 never wipes saved PoE2 snapshot (and vice versa).
          if (
            key === 'activeSnapshotByGame' &&
            clean &&
            typeof clean === 'object' &&
            !Array.isArray(clean) &&
            next[key] &&
            typeof next[key] === 'object' &&
            !Array.isArray(next[key])
          ) {
            next[key] = {
              ...(next[key] as Record<string, unknown>),
              ...(clean as Record<string, unknown>)
            };
          } else {
            next[key] = clean;
          }
        }
      }
      // Two patches can land inside the same millisecond (fast disks, tmpfs), and
      // `updatedAt` is how the other harness decides the state actually changed —
      // so keep it strictly increasing instead of letting it repeat.
      const now = Date.now();
      const previous = Date.parse(current.updatedAt);
      const stamp = Number.isFinite(previous) && now <= previous ? previous + 1 : now;
      const result: UiStateFile = {
        version: 1,
        updatedAt: new Date(stamp).toISOString(),
        source,
        ui: next
      };
      const body = JSON.stringify(result, null, 2);
      if (Buffer.byteLength(body, 'utf8') > MAX_BYTES) {
        throw new Error(`ui-state 超过 ${MAX_BYTES} 字节上限`);
      }
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
      fs.writeFileSync(tmp, body, 'utf8');
      fs.renameSync(tmp, this.filePath);
      return result;
    });
  }
}

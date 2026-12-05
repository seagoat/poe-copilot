import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  GameId,
  PobTreeScanCacheEntry,
  PobTreeScanResult,
  PobTreeScanSortBy,
  TreeScanTriggerReason
} from './types.js';

interface TreeScanStoreFile {
  version: 1;
  entries: Record<string, PobTreeScanCacheEntry>;
}

export function makeTreeScanKey(game: GameId, characterName: string): string {
  return `${game}:${characterName.trim()}`;
}

/**
 * Extract a deterministic fingerprint of the active passive spec directly from a PoB XML file
 * (<Spec nodes="..." masteryEffects="..."/>) so we can detect passive tree edits in <1ms
 * without re-running full node-power calculations when nothing changed.
 */
export function extractXmlTreeSignature(xmlPath: string | null | undefined): string | null {
  if (!xmlPath || !fs.existsSync(xmlPath)) return null;
  try {
    const xml = fs.readFileSync(xmlPath, 'utf8');
    const activeMatch = xml.match(/<Tree[^>]*activeSpec="(\d+)"/);
    const activeIdx = activeMatch ? Math.max(1, Number(activeMatch[1])) : 1;
    const specs = [...xml.matchAll(/<Spec\s+([^>]+)>/g)];
    const specAttrs = (specs[activeIdx - 1] ?? specs[0])?.[1];
    if (!specAttrs) return null;
    const nodesRaw = (specAttrs.match(/nodes="([^"]*)"/) ?? [])[1] ?? '';
    const masteryRaw = (specAttrs.match(/masteryEffects="([^"]*)"/) ?? [])[1] ?? '';
    const sortedNodes = nodesRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .sort()
      .join(',');
    const sortedMasteries = [...masteryRaw.matchAll(/\{(\d+),(\d+)\}/g)]
      .map((m) => `${m[1]}:${m[2]}`)
      .sort()
      .join(',');
    const rawSig = `${sortedNodes}|${sortedMasteries}`;
    return crypto.createHash('sha1').update(rawSig).digest('hex');
  } catch {
    return null;
  }
}

export function defaultSortByFromGoalStrategy(
  survivalVsDps?: 'survival-first' | 'balanced' | 'dps-first'
): PobTreeScanSortBy {
  if (survivalVsDps === 'survival-first') return 'survival';
  if (survivalVsDps === 'dps-first') return 'dps';
  return 'balanced';
}

export class TreeScanStore {
  private readonly filePath: string;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'tree-scans.json');
  }

  private readFile(): TreeScanStoreFile {
    try {
      if (!fs.existsSync(this.filePath)) {
        return { version: 1, entries: {} };
      }
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<TreeScanStoreFile>;
      if (raw && typeof raw.entries === 'object' && raw.entries) {
        return { version: 1, entries: raw.entries };
      }
    } catch {
      // recover cleanly
    }
    return { version: 1, entries: {} };
  }

  private writeFile(data: TreeScanStoreFile): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  get(game: GameId, characterName: string): PobTreeScanCacheEntry | null {
    const key = makeTreeScanKey(game, characterName);
    return this.readFile().entries[key] ?? null;
  }

  /**
   * Determine whether a fresh PoB tree scan should run based on level & tree signature changes.
   * Returns null when the cached scan is still valid and up to date.
   */
  detectTrigger(opts: {
    game: GameId;
    characterName: string;
    characterLevel: number;
    treeSignature: string;
    sortBy: PobTreeScanSortBy;
    maxDist: number;
  }): { reason: Exclude<TreeScanTriggerReason, 'cached' | 'manual'>; previousLevel: number | null } | null {
    const prev = this.get(opts.game, opts.characterName);
    if (!prev) {
      return { reason: 'initial', previousLevel: null };
    }
    if (opts.characterLevel > prev.characterLevel) {
      return { reason: 'level_up', previousLevel: prev.characterLevel };
    }
    if (prev.treeSignature !== opts.treeSignature) {
      return { reason: 'tree_changed', previousLevel: prev.characterLevel };
    }
    if (prev.sortBy !== opts.sortBy || prev.maxDist !== opts.maxDist) {
      return { reason: 'tree_changed', previousLevel: prev.characterLevel };
    }
    return null;
  }

  save(input: {
    game: GameId;
    characterName: string;
    snapshotId: string;
    characterLevel: number;
    previousLevel?: number | null;
    treeSignature: string;
    sortBy: PobTreeScanSortBy;
    maxDist: number;
    triggerReason: TreeScanTriggerReason;
    scan: PobTreeScanResult;
  }): PobTreeScanCacheEntry {
    const data = this.readFile();
    const key = makeTreeScanKey(input.game, input.characterName);
    const entry: PobTreeScanCacheEntry = {
      key,
      game: input.game,
      characterName: input.characterName.trim(),
      snapshotId: input.snapshotId,
      characterLevel: input.characterLevel,
      previousLevel: input.previousLevel ?? null,
      treeSignature: input.treeSignature,
      sortBy: input.sortBy,
      maxDist: input.maxDist,
      triggerReason: input.triggerReason,
      updatedAt: new Date().toISOString(),
      scan: input.scan
    };
    data.entries[key] = entry;
    this.writeFile(data);
    return entry;
  }
}

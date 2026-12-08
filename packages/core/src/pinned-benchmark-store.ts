import fs from 'node:fs';
import path from 'node:path';
import type { BenchmarkTier, GameId, PinnedBenchmark } from './types.js';

interface PinnedBenchmarkFile {
  version: 1;
  items: Record<string, PinnedBenchmark>;
}

export class PinnedBenchmarkStore {
  private readonly filePath: string;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'pinned-benchmarks.json');
  }

  private key(game: GameId, characterName: string): string {
    return `${game}:${characterName.trim()}`;
  }

  private readAll(): PinnedBenchmarkFile {
    try {
      if (!fs.existsSync(this.filePath)) return { version: 1, items: {} };
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as PinnedBenchmarkFile;
      if (!parsed || typeof parsed !== 'object' || !parsed.items) return { version: 1, items: {} };
      return parsed;
    } catch {
      return { version: 1, items: {} };
    }
  }

  private writeAll(data: PinnedBenchmarkFile): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  get(game: GameId, characterName: string): PinnedBenchmark | null {
    if (!characterName) return null;
    const all = this.readAll();
    return all.items[this.key(game, characterName)] ?? null;
  }

  pin(input: {
    game: GameId;
    characterName: string;
    benchmarkId: string;
    benchmarkTitle: string;
    itemSetId?: string | null;
    itemSetTitle?: string | null;
    tier?: BenchmarkTier | null;
    league?: string | null;
    mainSkillName?: string | null;
    reason?: string | null;
  }): PinnedBenchmark {
    const all = this.readAll();
    const record: PinnedBenchmark = {
      game: input.game,
      characterName: input.characterName.trim(),
      benchmarkId: input.benchmarkId,
      benchmarkTitle: input.benchmarkTitle,
      itemSetId: input.itemSetId ?? null,
      itemSetTitle: input.itemSetTitle ?? null,
      tier: input.tier ?? null,
      league: input.league ?? null,
      mainSkillName: input.mainSkillName ?? null,
      reason: input.reason?.trim() || null,
      pinnedAt: new Date().toISOString()
    };
    all.items[this.key(input.game, input.characterName)] = record;
    this.writeAll(all);
    return record;
  }

  unpin(game: GameId, characterName: string): boolean {
    const all = this.readAll();
    const k = this.key(game, characterName);
    if (!all.items[k]) return false;
    delete all.items[k];
    this.writeAll(all);
    return true;
  }
}

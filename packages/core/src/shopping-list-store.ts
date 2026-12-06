import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from './file-lock.js';
import type { GameId, ShoppingListItem, ShoppingListQuote, TradeQueryHint } from './types.js';

interface PersistedShoppingListFile {
  version: 1;
  updatedAt: string;
  items: ShoppingListItem[];
}

/**
 * Persistent trade shopping list (`shopping-list.json`) shared across Antigravity
 * and DSH harnesses. Stores exact structured trade filters + clickable trade URLs
 * + latest price snapshots so the sidebar can one-click scan without LLM token spend.
 */
export class ShoppingListStore {
  private readonly filePath: string;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'shopping-list.json');
  }

  private readAll(): ShoppingListItem[] {
    if (!fs.existsSync(this.filePath)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as PersistedShoppingListFile;
      return Array.isArray(parsed.items) ? parsed.items : [];
    } catch {
      return [];
    }
  }

  private writeAll(items: ShoppingListItem[]): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const payload: PersistedShoppingListFile = {
      version: 1,
      updatedAt: new Date().toISOString(),
      items
    };
    const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  list(game: GameId, characterName?: string | null): ShoppingListItem[] {
    const all = this.readAll();
    const charKey = characterName?.trim() || null;
    return all.filter(
      (it) => it.game === game && (!charKey || !it.characterName || it.characterName === charKey)
    );
  }

  get(id: string): ShoppingListItem | null {
    return this.readAll().find((it) => it.id === id) ?? null;
  }

  upsert(input: {
    id?: string;
    game: GameId;
    characterName?: string | null;
    title: string;
    priority?: 'P0' | 'P1' | 'P2';
    status?: 'watching' | 'bought';
    targetBudget?: string | null;
    note?: string | null;
    query: Omit<TradeQueryHint, 'label'>;
    tradeUrl?: string | null;
  }): ShoppingListItem {
    return withFileLock(this.filePath, () => {
      const all = this.readAll();
      const now = new Date().toISOString();
      const title = input.title.trim();
      const existingIdx = all.findIndex(
        (it) =>
          (input.id && it.id === input.id) ||
          (it.game === input.game &&
            (it.characterName ?? null) === (input.characterName ?? null) &&
            it.title.toLowerCase() === title.toLowerCase())
      );

      if (existingIdx >= 0) {
        const prev = all[existingIdx];
        const updated: ShoppingListItem = {
          ...prev,
          title,
          priority: input.priority ?? prev.priority,
          status: input.status ?? prev.status,
          targetBudget: input.targetBudget !== undefined ? input.targetBudget : prev.targetBudget,
          note: input.note !== undefined ? input.note : prev.note,
          query: input.query,
          tradeUrl: input.tradeUrl !== undefined ? input.tradeUrl : prev.tradeUrl,
          updatedAt: now
        };
        all[existingIdx] = updated;
        this.writeAll(all);
        return updated;
      }

      const created: ShoppingListItem = {
        id: input.id || `shop-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        game: input.game,
        characterName: input.characterName?.trim() || null,
        title,
        priority: input.priority ?? 'P1',
        status: input.status ?? 'watching',
        targetBudget: input.targetBudget ?? null,
        note: input.note ?? null,
        query: input.query,
        tradeUrl: input.tradeUrl ?? null,
        lastQuote: null,
        createdAt: now,
        updatedAt: now
      };
      all.push(created);
      this.writeAll(all);
      return created;
    });
  }

  recordScan(id: string, data: { tradeUrl?: string | null; lastQuote: ShoppingListQuote }): ShoppingListItem | null {
    return withFileLock(this.filePath, () => {
      const all = this.readAll();
      const idx = all.findIndex((it) => it.id === id);
      if (idx < 0) return null;
      const prev = all[idx];
      const prevHist = Array.isArray(prev.priceHistory) ? prev.priceHistory : [];
      const point = {
        fetchedAt: data.lastQuote.fetchedAt,
        total: data.lastQuote.total,
        summaryText: data.lastQuote.summaryText
      };
      const lastPt = prevHist[prevHist.length - 1];
      const sameRecent =
        lastPt &&
        lastPt.summaryText === point.summaryText &&
        Math.abs(Date.parse(point.fetchedAt) - Date.parse(lastPt.fetchedAt)) < 3600_000;
      const priceHistory = sameRecent
        ? [...prevHist.slice(0, -1), point]
        : [...prevHist, point].slice(-12);

      const updated: ShoppingListItem = {
        ...prev,
        tradeUrl: data.tradeUrl ?? prev.tradeUrl ?? null,
        lastQuote: data.lastQuote,
        priceHistory,
        updatedAt: new Date().toISOString()
      };
      all[idx] = updated;
      this.writeAll(all);
      return updated;
    });
  }

  toggleStatus(id: string, status?: 'watching' | 'bought'): ShoppingListItem | null {
    return withFileLock(this.filePath, () => {
      const all = this.readAll();
      const idx = all.findIndex((it) => it.id === id);
      if (idx < 0) return null;
      const prev = all[idx];
      const nextStatus = status ?? (prev.status === 'bought' ? 'watching' : 'bought');
      const updated: ShoppingListItem = {
        ...prev,
        status: nextStatus,
        updatedAt: new Date().toISOString()
      };
      all[idx] = updated;
      this.writeAll(all);
      return updated;
    });
  }

  remove(id: string): boolean {
    return withFileLock(this.filePath, () => {
      const all = this.readAll();
      const next = all.filter((it) => it.id !== id);
      if (next.length === all.length) return false;
      this.writeAll(next);
      return true;
    });
  }
}

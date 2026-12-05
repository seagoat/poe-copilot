import fs from 'node:fs';
import path from 'node:path';
import type { AppraisalResult, GameId, ItemAnnotation, ItemEvalStatus } from './types.js';

interface PersistedAnnotationsFile {
  version: 1;
  updatedAt: string;
  items: Record<string, ItemAnnotation>;
}

export interface UpsertAnnotationInput {
  itemKey: string;
  game: GameId;
  status?: ItemEvalStatus;
  market?: ItemAnnotation['market'];
  build?: ItemAnnotation['build'];
}

export function deriveStatusFromMarket(market: ItemAnnotation['market']): ItemEvalStatus {
  if (!market) return 'unevaluated';
  if (market.snipe) return 'high_price';
  const price = market.price;
  const cur = (market.currency ?? '').toLowerCase();
  if (price == null || !Number.isFinite(price)) return 'useless';
  if (cur.includes('divine') || cur.includes('mirror') || cur.includes('神圣') || cur.includes('卡兰德')) {
    return price >= 1 ? 'high_price' : 'useful';
  }
  if (cur.includes('exalted') || cur.includes('崇高')) {
    return price >= 15 ? 'high_price' : price >= 5 ? 'useful' : 'useless';
  }
  if (cur.includes('chaos') || cur.includes('混沌')) {
    return price >= 30 ? 'high_price' : price >= 15 ? 'useful' : 'useless';
  }
  return 'useful';
}

export function isHighPriceAppraisal(res: AppraisalResult): boolean {
  return (
    deriveStatusFromMarket({
      price: res.estimate.price,
      currency: res.estimate.currency,
      snipe: res.estimate.snipe,
      appraisedAt: '',
      source: 'poe_appraisal'
    }) === 'high_price'
  );
}

export function formatShortPrice(market: ItemAnnotation['market']): string | null {
  if (!market) return null;
  if (market.price != null && market.currency) {
    const cur = market.currency.toLowerCase();
    const unit =
      cur === 'divine' || cur.includes('神圣')
        ? 'D'
        : cur === 'chaos' || cur.includes('混沌')
          ? 'c'
          : cur === 'exalted' || cur.includes('崇高')
            ? 'E'
            : cur === 'mirror' || cur.includes('卡兰德')
              ? 'Mir'
              : market.currency;
    return `${market.price}${unit}`;
  }
  return market.label ?? null;
}

export class AnnotationStore {
  private readonly filePath: string;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'annotations.json');
  }

  private readMap(): Record<string, ItemAnnotation> {
    if (!fs.existsSync(this.filePath)) return {};
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as PersistedAnnotationsFile;
      if (!parsed || typeof parsed.items !== 'object' || parsed.items === null) return {};
      // Auto-migrate legacy records that have a recorded market price but stayed 'unevaluated'
      const out: Record<string, ItemAnnotation> = {};
      for (const [key, entry] of Object.entries(parsed.items)) {
        if (entry && entry.status === 'unevaluated' && entry.market && entry.market.price != null) {
          out[key] = { ...entry, status: deriveStatusFromMarket(entry.market) };
        } else {
          out[key] = entry;
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  private writeMap(items: Record<string, ItemAnnotation>): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const payload: PersistedAnnotationsFile = {
      version: 1,
      updatedAt: new Date().toISOString(),
      items
    };
    const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  get(itemKey: string): ItemAnnotation | null {
    const map = this.readMap();
    return map[itemKey] ?? null;
  }

  getAllMap(game?: GameId): Record<string, ItemAnnotation> {
    const map = this.readMap();
    if (!game) return map;
    const out: Record<string, ItemAnnotation> = {};
    for (const [k, v] of Object.entries(map)) {
      if (v.game === game) out[k] = v;
    }
    return out;
  }

  list(opts: { game?: GameId; status?: ItemEvalStatus } = {}): ItemAnnotation[] {
    const map = this.readMap();
    return Object.values(map)
      .filter((a) => (!opts.game || a.game === opts.game) && (!opts.status || a.status === opts.status))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  upsert(input: UpsertAnnotationInput): ItemAnnotation {
    const map = this.readMap();
    const existing = map[input.itemKey];
    const now = new Date().toISOString();

    const nextStatus: ItemEvalStatus = input.status ?? existing?.status ?? 'unevaluated';
    const next: ItemAnnotation = {
      itemKey: input.itemKey,
      game: input.game,
      status: nextStatus,
      market: input.market === undefined ? (existing?.market ?? null) : input.market,
      build: input.build === undefined ? (existing?.build ?? null) : input.build,
      updatedAt: now
    };

    // If explicitly reset to unevaluated with no market/build notes, delete the entry cleanly
    if (next.status === 'unevaluated' && !next.market && !next.build) {
      delete map[input.itemKey];
      this.writeMap(map);
      return next;
    }

    map[input.itemKey] = next;
    this.writeMap(map);
    return next;
  }

  remove(itemKey: string): boolean {
    const map = this.readMap();
    if (!(itemKey in map)) return false;
    delete map[itemKey];
    this.writeMap(map);
    return true;
  }

  /**
   * Automatically persists a poe_appraisal valuation onto the item's annotation.
   * Preserves an explicit 'useful' tag while attaching market data; promotes
   * 'unevaluated' items to 'high_price' when valuation exceeds high-value heuristics.
   */
  recordAppraisal(appraisal: AppraisalResult, fallbackItemKey?: string): ItemAnnotation | null {
    const itemKey = appraisal.target.itemKey || fallbackItemKey;
    if (!itemKey) return null;

    const existing = this.get(itemKey);
    const high = isHighPriceAppraisal(appraisal);
    const now = new Date().toISOString();

    let nextStatus: ItemEvalStatus;
    if (high) {
      // Keep explicit 'useful' if user already marked it as build-useful; otherwise highlight as 'high_price'
      nextStatus = existing?.status === 'useful' ? 'useful' : 'high_price';
    } else if (existing && existing.status !== 'unevaluated') {
      nextStatus = existing.status;
    } else if (appraisal.estimate.price != null) {
      // Once appraised with a concrete price, never leave it as 'unevaluated'!
      const price = appraisal.estimate.price;
      const cur = (appraisal.estimate.currency ?? '').toLowerCase();
      const isMidChaos = (cur.includes('chaos') || cur.includes('混沌')) && price >= 15;
      nextStatus = isMidChaos ? 'useful' : 'useless';
    } else {
      // Appraisal returned no market price at all
      nextStatus = 'useless';
    }

    return this.upsert({
      itemKey,
      game: appraisal.game,
      status: nextStatus,
      market: {
        price: appraisal.estimate.price,
        currency: appraisal.estimate.currency,
        label: appraisal.estimate.label,
        range: appraisal.estimate.range,
        classification: appraisal.estimate.classification,
        snipe: appraisal.estimate.snipe,
        appraisedAt: now,
        source: 'poe_appraisal',
        note: appraisal.note ?? undefined
      }
    });
  }
}

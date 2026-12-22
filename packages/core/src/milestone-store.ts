import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from './file-lock.js';
import type {
  BuildMilestoneSpec,
  GameId,
  MilestoneExchangeRates,
  MilestoneHistoryPoint,
  MilestoneTrackingPayload,
  TradeSearchResult
} from './types.js';

interface PersistedMilestoneSeries {
  game: GameId;
  characterName: string;
  goalId: string;
  points: MilestoneHistoryPoint[];
  updatedAt: string;
}

interface PersistedMilestoneFile {
  version: 1;
  updatedAt: string;
  series: Record<string, PersistedMilestoneSeries>;
}

const MAX_POINTS_PER_SERIES = 120;

export function milestoneSeriesKey(game: GameId, characterName: string, goalId: string): string {
  return `${game}:${characterName.trim().toLowerCase()}:${goalId.trim().toLowerCase()}`;
}

export function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * Convert a raw currency quote into Divine Orbs using ONLY real queried exchange
 * rates. Returns null if the currency is unknown or its live rate is missing.
 */
export function normalizePriceToDivine(
  amount: number | null | undefined,
  currency: string | null | undefined,
  rates: MilestoneExchangeRates
): number | null {
  if (amount == null || !Number.isFinite(amount) || amount < 0) return null;
  if (amount === 0) return 0;
  const cur = (currency ?? '').trim().toLowerCase();
  if (!cur) return null;

  if (cur === 'divine' || cur === 'd' || cur.includes('神圣')) {
    return round2(amount);
  }
  if (cur === 'exalted' || cur === 'exalt' || cur === 'e' || cur.includes('崇高')) {
    if (rates.divineToExalted && rates.divineToExalted > 0) {
      return round2(amount / rates.divineToExalted);
    }
    return null;
  }
  if (cur === 'chaos' || cur === 'c' || cur.includes('混沌')) {
    if (rates.divineToChaos && rates.divineToChaos > 0) {
      return round2(amount / rates.divineToChaos);
    }
    if (
      rates.divineToExalted &&
      rates.divineToExalted > 0 &&
      rates.chaosToExalted &&
      rates.chaosToExalted > 0
    ) {
      return round2((amount * rates.chaosToExalted) / rates.divineToExalted);
    }
    return null;
  }
  if (cur === 'mirror' || cur.includes('卡兰德的魔镜') || cur.includes('魔镜')) {
    return null;
  }
  return null;
}

/**
 * Parse live exchange rate numbers (`1D ≈ 378E`, `1D ≈ 160C`, etc.) from a
 * `poe-trade-mcp` currency_exchange response (poecurrency.top).
 */
export function parseExchangeRateFromTradeResult(
  result: TradeSearchResult | null | undefined,
  queriedTerm?: string
): {
  divineToExalted?: number | null;
  divineToChaos?: number | null;
  chaosToExalted?: number | null;
} {
  if (!result) return {};
  const out: {
    divineToExalted?: number | null;
    divineToChaos?: number | null;
    chaosToExalted?: number | null;
  } = {};
  const joinedNotes = (result.notes ?? []).join(' ');

  // Match e.g. "（1D≈378E）" or "1D≈335E" or "1D = 165C"
  const dToE = joinedNotes.match(/1\s*D\s*[≈=~]\s*(\d+(?:\.\d+)?)\s*E/i);
  if (dToE) out.divineToExalted = Number(dToE[1]);

  const dToC = joinedNotes.match(/1\s*D\s*[≈=~]\s*(\d+(?:\.\d+)?)\s*C/i);
  if (dToC) out.divineToChaos = Number(dToC[1]);

  // Also check direct currencyStats when querying "神圣石" or "混沌石"
  const term = (queriedTerm ?? '').trim();
  if (result.currencyStats && result.currencyStats.length > 0) {
    for (const stat of result.currencyStats) {
      const c = stat.currency.toLowerCase();
      const val = stat.median > 0 ? stat.median : stat.min;
      if (!val || !Number.isFinite(val)) continue;
      if (/神圣/.test(term)) {
        if ((c === 'exalted' || c.includes('崇高')) && !out.divineToExalted) {
          out.divineToExalted = val;
        }
        if ((c === 'chaos' || c.includes('混沌')) && !out.divineToChaos) {
          out.divineToChaos = val;
        }
      } else if (/混沌/.test(term)) {
        if ((c === 'exalted' || c.includes('崇高')) && !out.chaosToExalted) {
          out.chaosToExalted = val;
        }
        if ((c === 'divine' || c.includes('神圣')) && val > 0 && !out.divineToChaos) {
          out.divineToChaos = round2(1 / val);
        }
      }
    }
  }
  return out;
}

/**
 * Evaluate whether an item's current unit price in Divine Orbs represents a dip /
 * bargain opportunity against either an explicit user `alertMaxDivine` threshold
 * or its rolling 7-day average (>= 15% below 7d mean with >= 2 prior points).
 */
export function detectItemDip(opts: {
  unitPriceDivine: number | null;
  itemId: string;
  milestoneId: string;
  priorPoints: MilestoneHistoryPoint[];
  alertMaxDivine?: number | null;
  nowMs?: number;
}): {
  avg7dDivine: number | null;
  deltaVs7dPct: number | null;
  dipAlert: boolean;
  dipReason: string | null;
} {
  const { unitPriceDivine, itemId, milestoneId, priorPoints, alertMaxDivine } = opts;
  if (unitPriceDivine == null || !Number.isFinite(unitPriceDivine) || unitPriceDivine <= 0) {
    return { avg7dDivine: null, deltaVs7dPct: null, dipAlert: false, dipReason: null };
  }

  const nowMs = opts.nowMs ?? Date.now();
  const sevenDaysMs = 7 * 24 * 3600_000;
  const samples: number[] = [];

  for (const pt of priorPoints) {
    const ts = Date.parse(pt.recordedAt);
    if (!Number.isFinite(ts) || nowMs - ts > sevenDaysMs || ts > nowMs) continue;
    const ms = pt.milestones.find((m) => m.milestoneId === milestoneId);
    const it = ms?.items.find((x) => x.itemId === itemId);
    if (it && it.unitPriceDivine != null && it.unitPriceDivine > 0 && it.source !== 'owned') {
      samples.push(it.unitPriceDivine);
    }
  }

  const avg7dDivine =
    samples.length > 0 ? round2(samples.reduce((sum, v) => sum + v, 0) / samples.length) : null;
  const deltaVs7dPct =
    avg7dDivine && avg7dDivine > 0 ? round2(((unitPriceDivine - avg7dDivine) / avg7dDivine) * 100) : null;

  const reasons: string[] = [];
  if (alertMaxDivine != null && unitPriceDivine <= alertMaxDivine) {
    reasons.push(`低于抄底预警线 (${unitPriceDivine}D <= ${alertMaxDivine}D)`);
  }
  if (samples.length >= 2 && deltaVs7dPct != null && deltaVs7dPct <= -15) {
    reasons.push(`低于 7 日均价 ${Math.abs(deltaVs7dPct)}% (均价 ${avg7dDivine}D)`);
  }

  return {
    avg7dDivine,
    deltaVs7dPct,
    dipAlert: reasons.length > 0,
    dipReason: reasons.length > 0 ? reasons.join('；') : null
  };
}

/**
 * Persistent store for F-012 milestone cost & character wealth history curves
 * (`milestone-history.json`). Shared across MCP server and side-pane UI.
 */
export class MilestoneHistoryStore {
  private readonly filePath: string;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'milestone-history.json');
  }

  private readFile(): PersistedMilestoneFile {
    if (!fs.existsSync(this.filePath)) {
      return { version: 1, updatedAt: new Date().toISOString(), series: {} };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as PersistedMilestoneFile;
      if (parsed && typeof parsed === 'object' && parsed.series && typeof parsed.series === 'object') {
        return parsed;
      }
    } catch {
      // fall through
    }
    return { version: 1, updatedAt: new Date().toISOString(), series: {} };
  }

  private writeFile(data: PersistedMilestoneFile): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    data.updatedAt = new Date().toISOString();
    const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  getHistory(game: GameId, characterName: string, goalId: string): MilestoneHistoryPoint[] {
    const file = this.readFile();
    const key = milestoneSeriesKey(game, characterName, goalId);
    const entry = file.series[key];
    return Array.isArray(entry?.points) ? entry.points : [];
  }

  getLatestPoint(game: GameId, characterName: string, goalId: string): MilestoneHistoryPoint | null {
    const pts = this.getHistory(game, characterName, goalId);
    return pts.length > 0 ? pts[pts.length - 1] : null;
  }

  recordPoint(
    game: GameId,
    characterName: string,
    goalId: string,
    point: MilestoneHistoryPoint
  ): MilestoneHistoryPoint[] {
    return withFileLock(this.filePath, () => {
      const file = this.readFile();
      const key = milestoneSeriesKey(game, characterName, goalId);
      const prev = file.series[key]?.points ?? [];
      const last = prev[prev.length - 1];
      const sameRecentWindow =
        last != null &&
        Math.abs(Date.parse(point.recordedAt) - Date.parse(last.recordedAt)) < 30 * 60_000;
      const nextPoints = sameRecentWindow
        ? [...prev.slice(0, -1), point]
        : [...prev, point].slice(-MAX_POINTS_PER_SERIES);

      file.series[key] = {
        game,
        characterName: characterName.trim(),
        goalId: goalId.trim(),
        points: nextPoints,
        updatedAt: new Date().toISOString()
      };
      this.writeFile(file);
      return nextPoints;
    });
  }

  buildTrackingPayload(
    game: GameId,
    characterName: string,
    goalId: string,
    specs: BuildMilestoneSpec[]
  ): MilestoneTrackingPayload {
    const history = this.getHistory(game, characterName, goalId);
    const latest = history.length > 0 ? history[history.length - 1] : null;
    const dipAlerts: MilestoneTrackingPayload['dipAlerts'] = [];

    if (latest) {
      for (const ms of latest.milestones) {
        for (const it of ms.items) {
          if (it.dipAlert && !it.owned && it.unitPriceDivine != null) {
            dipAlerts.push({
              milestoneId: ms.milestoneId,
              milestoneTitle: ms.title,
              itemId: it.itemId,
              itemName: it.name,
              unitPriceDivine: it.unitPriceDivine,
              rawSummary: it.rawSummary,
              reason: it.dipReason ?? '低位预警',
              tradeUrl: it.tradeUrl
            });
          }
        }
      }
    }

    return {
      game,
      characterName,
      goalId,
      specs,
      latest,
      history,
      dipAlerts
    };
  }
}

import { normalizePriceToDivine, round2 } from './milestone-store.js';
import type { MilestoneExchangeRates } from './types.js';

export type UpgradeStrategyBias = 'survival-first' | 'balanced' | 'dps-first';

export interface CraftStepSpec {
  /** Human label for this crafting stage (e.g. "改造洗T1前缀", "锁前重铸混沌"). */
  name?: string;
  /** Cost per single attempt in Divine Orbs (or converted before calling). */
  attemptCostDivine: number;
  /** Single-attempt success probability in (0, 1]. */
  hitProbability: number;
  /** Optional probability in [0, 1 - hitProbability) that an attempt bricks the base. */
  brickProbability?: number;
  /** If true (default), a brick restarts from the base + earlier steps. */
  restartOnBrick?: boolean;
}

export interface CraftPlanInput {
  /** Starting base item cost in Divine Orbs. */
  baseCostDivine: number;
  /** Shorthand single-step attempt cost in Divine Orbs (ignored when `steps` is non-empty). */
  attemptCostDivine?: number;
  /** Shorthand single-step hit probability in (0, 1]. */
  hitProbability?: number;
  /** Shorthand single-step brick probability in [0, 1). */
  brickProbability?: number;
  /** Optional multi-step crafting sequence. */
  steps?: CraftStepSpec[];
  /** Optional notes describing the crafting method. */
  method?: string;
}

export interface CraftStepBreakdown {
  name: string;
  hitProbability: number;
  brickProbability: number;
  attemptCostDivine: number;
  expectedAttempts: number;
  p50Attempts: number;
  p80Attempts: number;
  p90Attempts: number;
  meanCostDivine: number;
  p80CostDivine: number;
  p90CostDivine: number;
}

export interface CraftEvResult {
  baseCostDivine: number;
  expectedAttempts: number;
  expectedBricks: number;
  meanCostDivine: number;
  p50CostDivine: number;
  p63CostDivine: number;
  p80CostDivine: number;
  p90CostDivine: number;
  steps: CraftStepBreakdown[];
  method?: string;
}

export type BuyVsCraftVerdict =
  | 'buy'
  | 'craft'
  | 'close_call'
  | 'buy_only'
  | 'craft_only'
  | 'unknown';

export interface UpgradeEvCandidateInput {
  id?: string;
  title: string;
  slot?: string | null;
  deltaDps?: number | null;
  deltaDpsPct?: number | null;
  deltaEhp?: number | null;
  deltaEhpPct?: number | null;
  deltaPhysMaxHit?: number | null;
  deltaLife?: number | null;
  buyPrice?: { amount: number; currency: string } | null;
  buyPriceDivine?: number | null;
  craftPlan?: CraftPlanInput | null;
  note?: string | null;
}

export interface UpgradeEvRankedItem {
  rank: number;
  id: string;
  title: string;
  slot: string | null;
  deltaDps: number | null;
  deltaDpsPct: number | null;
  deltaEhp: number | null;
  deltaEhpPct: number | null;
  deltaPhysMaxHit: number | null;
  deltaLife: number | null;
  buyPriceDivine: number | null;
  craftEv: CraftEvResult | null;
  buyVsCraft: {
    verdict: BuyVsCraftVerdict;
    recommendedPath: 'buy' | 'craft' | null;
    effectiveCostDivine: number | null;
    savingsDivine: number | null;
    p80RiskExceedsBuy: boolean;
    reason: string;
  };
  valueMetrics: {
    dpsPerDivine: number | null;
    dpsPctPerDivine: number | null;
    ehpPerDivine: number | null;
    ehpPctPerDivine: number | null;
    physMaxHitPerDivine: number | null;
    compositeScore: number | null;
  };
  funding: {
    affordableNow: boolean | null;
    shortfallDivine: number | null;
    hoursToFund: number | null;
  };
  note: string | null;
}

export interface UpgradeEvReport {
  strategy: UpgradeStrategyBias;
  currentLiquidDivine: number | null;
  divPerHour: number | null;
  rates: MilestoneExchangeRates;
  ranked: UpgradeEvRankedItem[];
  summaryText: string;
}

/** Exact geometric quantile: minimum k >= 1 such that 1 - (1 - p)^k >= q. */
export function geometricQuantileAttempts(p: number, q: number): number {
  if (!Number.isFinite(p) || p <= 0) {
    throw new Error(`hitProbability must be in (0, 1], got ${p}`);
  }
  if (p >= 1) return 1;
  if (q <= 0) return 1;
  if (q >= 1) return Number.POSITIVE_INFINITY;
  return Math.max(1, Math.ceil(Math.log(1 - q) / Math.log(1 - p)));
}

/**
 * Compute exact expected value and quantile safety budgets (P50 / P63 / P80 / P90)
 * for a single-step or multi-step crafting plan, accounting for brick restarts.
 */
export function computeCraftEv(plan: CraftPlanInput): CraftEvResult {
  const baseCost = Math.max(0, Number(plan.baseCostDivine) || 0);
  const rawSteps: CraftStepSpec[] =
    plan.steps && plan.steps.length > 0
      ? plan.steps
      : [
          {
            name: plan.method || '核心词缀制作',
            attemptCostDivine: Number(plan.attemptCostDivine ?? 0),
            hitProbability: Number(plan.hitProbability ?? 0),
            brickProbability: Number(plan.brickProbability ?? 0),
            restartOnBrick: true
          }
        ];

  const breakdowns: CraftStepBreakdown[] = [];
  let cumulativeMean = baseCost;
  let cumulativeP50 = baseCost;
  let cumulativeP63 = baseCost;
  let cumulativeP80 = baseCost;
  let cumulativeP90 = baseCost;
  let totalExpectedAttempts = 0;
  let totalExpectedBricks = 0;

  for (let i = 0; i < rawSteps.length; i += 1) {
    const step = rawSteps[i];
    const p = Number(step.hitProbability);
    if (!Number.isFinite(p) || p <= 0 || p > 1) {
      throw new Error(`Step #${i + 1} (${step.name ?? 'unnamed'}) hitProbability must be in (0, 1], got ${p}`);
    }
    const attemptCost = Math.max(0, Number(step.attemptCostDivine) || 0);
    const bRaw = Math.max(0, Number(step.brickProbability ?? 0));
    const b = Math.min(bRaw, Math.max(0, 1 - p - 1e-9));
    const restartOnBrick = step.restartOnBrick !== false;

    const expAttempts = 1 / p;
    const p50Attempts = geometricQuantileAttempts(p, 0.5);
    const p63Attempts = geometricQuantileAttempts(p, 1 - Math.exp(-1)); // ~63.2%
    const p80Attempts = geometricQuantileAttempts(p, 0.8);
    const p90Attempts = geometricQuantileAttempts(p, 0.9);

    // If an attempt bricks and forces restarting prior investment, each attempt carries
    // an expected brick replacement tax of `b * priorInvestment`.
    const brickPenaltyPerAttempt = restartOnBrick && b > 0 ? b * cumulativeMean : 0;
    const effectivePerAttempt = attemptCost + brickPenaltyPerAttempt;

    const stepMean = expAttempts * effectivePerAttempt;
    const stepP50 = p50Attempts * effectivePerAttempt;
    const stepP63 = p63Attempts * effectivePerAttempt;
    const stepP80 = p80Attempts * effectivePerAttempt;
    const stepP90 = p90Attempts * effectivePerAttempt;

    totalExpectedAttempts += expAttempts;
    totalExpectedBricks += b * expAttempts;

    cumulativeMean += stepMean;
    cumulativeP50 += stepP50;
    cumulativeP63 += stepP63;
    cumulativeP80 += stepP80;
    cumulativeP90 += stepP90;

    breakdowns.push({
      name: step.name?.trim() || `步骤 ${i + 1}`,
      hitProbability: round2(p * 10000) / 10000,
      brickProbability: round2(b * 10000) / 10000,
      attemptCostDivine: round2(attemptCost),
      expectedAttempts: round2(expAttempts),
      p50Attempts,
      p80Attempts,
      p90Attempts,
      meanCostDivine: round2(stepMean),
      p80CostDivine: round2(stepP80),
      p90CostDivine: round2(stepP90)
    });
  }

  return {
    baseCostDivine: round2(baseCost),
    expectedAttempts: round2(totalExpectedAttempts),
    expectedBricks: round2(totalExpectedBricks),
    meanCostDivine: round2(cumulativeMean),
    p50CostDivine: round2(cumulativeP50),
    p63CostDivine: round2(cumulativeP63),
    p80CostDivine: round2(cumulativeP80),
    p90CostDivine: round2(cumulativeP90),
    steps: breakdowns,
    ...(plan.method ? { method: plan.method } : {})
  };
}

function resolveBuyVsCraft(
  buyPriceDivine: number | null,
  craftEv: CraftEvResult | null
): UpgradeEvRankedItem['buyVsCraft'] {
  if (buyPriceDivine != null && craftEv != null) {
    const savings = round2(buyPriceDivine - craftEv.meanCostDivine);
    const p80Exceeds = craftEv.p80CostDivine > buyPriceDivine;
    const ratio = buyPriceDivine > 0 ? craftEv.meanCostDivine / buyPriceDivine : 1;

    if (ratio <= 0.85 && !p80Exceeds) {
      return {
        verdict: 'craft',
        recommendedPath: 'craft',
        effectiveCostDivine: craftEv.meanCostDivine,
        savingsDivine: savings,
        p80RiskExceedsBuy: false,
        reason: `自制明显更省：期望 ${craftEv.meanCostDivine}D（P80 防脸黑 ${craftEv.p80CostDivine}D）仍低于市集现买 ${buyPriceDivine}D，预计省 ${savings}D。`
      };
    }
    if (ratio <= 0.88 && p80Exceeds) {
      return {
        verdict: 'close_call',
        recommendedPath: 'craft',
        effectiveCostDivine: craftEv.meanCostDivine,
        savingsDivine: savings,
        p80RiskExceedsBuy: true,
        reason: `自制期望便宜（${craftEv.meanCostDivine}D vs 买 ${buyPriceDivine}D），但方差偏大：P80 需 ${craftEv.p80CostDivine}D（已超买价），手头紧建议直接买现成。`
      };
    }
    if (ratio >= 1.05) {
      return {
        verdict: 'buy',
        recommendedPath: 'buy',
        effectiveCostDivine: buyPriceDivine,
        savingsDivine: savings,
        p80RiskExceedsBuy: p80Exceeds,
        reason: `直接买更稳：市集现买 ${buyPriceDivine}D < 自制期望 ${craftEv.meanCostDivine}D（P80 需 ${craftEv.p80CostDivine}D），没必要自己赌。`
      };
    }
    return {
      verdict: 'close_call',
      recommendedPath: 'buy',
      effectiveCostDivine: buyPriceDivine,
      savingsDivine: savings,
      p80RiskExceedsBuy: p80Exceeds,
      reason: `买做接近（买 ${buyPriceDivine}D vs 自制期望 ${craftEv.meanCostDivine}D / P80 ${craftEv.p80CostDivine}D），省心防上头优先直接买。`
    };
  }

  if (buyPriceDivine != null) {
    return {
      verdict: 'buy_only',
      recommendedPath: 'buy',
      effectiveCostDivine: buyPriceDivine,
      savingsDivine: null,
      p80RiskExceedsBuy: false,
      reason: `按市集现买 ${buyPriceDivine}D 评估（未提供自制方案）。`
    };
  }

  if (craftEv != null) {
    return {
      verdict: 'craft_only',
      recommendedPath: 'craft',
      effectiveCostDivine: craftEv.meanCostDivine,
      savingsDivine: null,
      p80RiskExceedsBuy: false,
      reason: `按自制期望 ${craftEv.meanCostDivine}D（P80 ${craftEv.p80CostDivine}D / P90 ${craftEv.p90CostDivine}D）评估。`
    };
  }

  return {
    verdict: 'unknown',
    recommendedPath: null,
    effectiveCostDivine: null,
    savingsDivine: null,
    p80RiskExceedsBuy: false,
    reason: '缺少可折算为神圣石的买价或做装成本。'
  };
}

function strategyWeights(strategy: UpgradeStrategyBias): { dps: number; ehp: number } {
  if (strategy === 'dps-first') return { dps: 0.72, ehp: 0.28 };
  if (strategy === 'survival-first') return { dps: 0.28, ehp: 0.72 };
  return { dps: 0.5, ehp: 0.5 };
}

/**
 * Rank upgrade candidates by value-per-Divine (DPS/D, EHP/D, weighted composite),
 * Buy-vs-Craft EV, and optional farming hours to fund.
 */
export function evaluateUpgradeEv(input: {
  candidates: UpgradeEvCandidateInput[];
  rates?: MilestoneExchangeRates;
  strategy?: UpgradeStrategyBias;
  currentLiquidDivine?: number | null;
  divPerHour?: number | null;
}): UpgradeEvReport {
  const strategy: UpgradeStrategyBias = input.strategy ?? 'balanced';
  const rates: MilestoneExchangeRates = input.rates ?? { source: 'none' };
  const currentLiquidDivine =
    input.currentLiquidDivine != null && Number.isFinite(input.currentLiquidDivine)
      ? round2(Math.max(0, input.currentLiquidDivine))
      : null;
  const divPerHour =
    input.divPerHour != null && Number.isFinite(input.divPerHour) && input.divPerHour > 0
      ? round2(input.divPerHour)
      : null;
  const weights = strategyWeights(strategy);

  const items: UpgradeEvRankedItem[] = input.candidates.map((cand, idx) => {
    const buyPriceDivine =
      cand.buyPriceDivine != null && Number.isFinite(cand.buyPriceDivine)
        ? round2(Math.max(0, cand.buyPriceDivine))
        : cand.buyPrice
          ? normalizePriceToDivine(cand.buyPrice.amount, cand.buyPrice.currency, rates)
          : null;

    const craftEv = cand.craftPlan ? computeCraftEv(cand.craftPlan) : null;
    const buyVsCraft = resolveBuyVsCraft(buyPriceDivine, craftEv);
    const effCost = buyVsCraft.effectiveCostDivine;

    const dDps = cand.deltaDps != null && Number.isFinite(cand.deltaDps) ? cand.deltaDps : null;
    const dDpsPct = cand.deltaDpsPct != null && Number.isFinite(cand.deltaDpsPct) ? cand.deltaDpsPct : null;
    const dEhp = cand.deltaEhp != null && Number.isFinite(cand.deltaEhp) ? cand.deltaEhp : null;
    const dEhpPct = cand.deltaEhpPct != null && Number.isFinite(cand.deltaEhpPct) ? cand.deltaEhpPct : null;
    const dPhys =
      cand.deltaPhysMaxHit != null && Number.isFinite(cand.deltaPhysMaxHit) ? cand.deltaPhysMaxHit : null;
    const dLife = cand.deltaLife != null && Number.isFinite(cand.deltaLife) ? cand.deltaLife : null;

    // Denominator guard: free/0D upgrades still get high finite score via 0.1D floor
    const costDivisor = effCost != null ? Math.max(effCost, 0.1) : null;

    const dpsPerDivine = dDps != null && costDivisor != null ? round2(dDps / costDivisor) : null;
    const dpsPctPerDivine = dDpsPct != null && costDivisor != null ? round2(dDpsPct / costDivisor) : null;
    const ehpPerDivine = dEhp != null && costDivisor != null ? round2(dEhp / costDivisor) : null;
    const ehpPctPerDivine = dEhpPct != null && costDivisor != null ? round2(dEhpPct / costDivisor) : null;
    const physMaxHitPerDivine = dPhys != null && costDivisor != null ? round2(dPhys / costDivisor) : null;

    let compositeScore: number | null = null;
    if (costDivisor != null && (dDpsPct != null || dEhpPct != null || dDps != null || dEhp != null)) {
      const dpsSignal = dDpsPct != null ? dDpsPct : dDps != null ? dDps / 10000 : 0;
      const ehpSignal = dEhpPct != null ? dEhpPct : dEhp != null ? dEhp / 5000 : 0;
      compositeScore = round2((weights.dps * dpsSignal + weights.ehp * ehpSignal) / costDivisor);
    }

    const affordableNow =
      effCost != null && currentLiquidDivine != null ? currentLiquidDivine >= effCost : null;
    const shortfallDivine =
      effCost != null && currentLiquidDivine != null ? round2(Math.max(0, effCost - currentLiquidDivine)) : null;
    const hoursToFund =
      divPerHour != null && effCost != null
        ? round2((shortfallDivine != null ? shortfallDivine : effCost) / divPerHour)
        : null;

    return {
      rank: 0,
      id: cand.id?.trim() || `cand-${idx + 1}`,
      title: cand.title,
      slot: cand.slot ?? null,
      deltaDps: dDps,
      deltaDpsPct: dDpsPct,
      deltaEhp: dEhp,
      deltaEhpPct: dEhpPct,
      deltaPhysMaxHit: dPhys,
      deltaLife: dLife,
      buyPriceDivine,
      craftEv,
      buyVsCraft,
      valueMetrics: {
        dpsPerDivine,
        dpsPctPerDivine,
        ehpPerDivine,
        ehpPctPerDivine,
        physMaxHitPerDivine,
        compositeScore
      },
      funding: {
        affordableNow,
        shortfallDivine,
        hoursToFund
      },
      note: cand.note ?? null
    };
  });

  items.sort((a, b) => {
    const sa = a.valueMetrics.compositeScore;
    const sb = b.valueMetrics.compositeScore;
    if (sa != null && sb != null && sa !== sb) return sb - sa;
    if (sa != null && sb == null) return -1;
    if (sa == null && sb != null) return 1;
    const ca = a.buyVsCraft.effectiveCostDivine ?? Number.POSITIVE_INFINITY;
    const cb = b.buyVsCraft.effectiveCostDivine ?? Number.POSITIVE_INFINITY;
    return ca - cb;
  });

  items.forEach((it, idx) => {
    it.rank = idx + 1;
  });

  const lines = [
    `[升级性价比 & 买 vs 做评估 · 策略=${strategy}${currentLiquidDivine != null ? ` · 当前流动 ${currentLiquidDivine}D` : ''}${divPerHour != null ? ` · 刷图效率 ${divPerHour}D/h` : ''}]`
  ];
  for (const it of items) {
    const gains = [
      it.deltaDpsPct != null ? `ΔDPS ${it.deltaDpsPct >= 0 ? '+' : ''}${it.deltaDpsPct}%` : it.deltaDps != null ? `ΔDPS ${it.deltaDps >= 0 ? '+' : ''}${it.deltaDps}` : null,
      it.deltaEhpPct != null ? `ΔEHP ${it.deltaEhpPct >= 0 ? '+' : ''}${it.deltaEhpPct}%` : it.deltaEhp != null ? `ΔEHP ${it.deltaEhp >= 0 ? '+' : ''}${it.deltaEhp}` : null,
      it.valueMetrics.dpsPctPerDivine != null ? `(${it.valueMetrics.dpsPctPerDivine}%DPS/D)` : null,
      it.valueMetrics.ehpPctPerDivine != null ? `(${it.valueMetrics.ehpPctPerDivine}%EHP/D)` : null
    ].filter(Boolean);
    const fundBit =
      it.funding.affordableNow === true
        ? '现钱够买'
        : it.funding.shortfallDivine != null
          ? `还差 ${it.funding.shortfallDivine}D${it.funding.hoursToFund != null ? `（约 ${it.funding.hoursToFund}h）` : ''}`
          : it.funding.hoursToFund != null
            ? `需刷约 ${it.funding.hoursToFund}h`
            : null;
    lines.push(
      `#${it.rank} ${it.title}${it.slot ? ` [${it.slot}]` : ''} | 有效成本 ${it.buyVsCraft.effectiveCostDivine != null ? `${it.buyVsCraft.effectiveCostDivine}D` : '?'}` +
        (gains.length ? ` | ${gains.join(' ')}` : '') +
        (fundBit ? ` | ${fundBit}` : '') +
        `\n   结论：${it.buyVsCraft.reason}`
    );
  }

  return {
    strategy,
    currentLiquidDivine,
    divPerHour,
    rates,
    ranked: items,
    summaryText: lines.join('\n')
  };
}

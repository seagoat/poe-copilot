// F-014 — whole-build, cost-aware gear upgrade evaluation.
//
// The core idea: a candidate item (or a bundle of several items) is only judged
// through the character's EXACT PoB build before/after, never in isolation. Every
// candidate therefore arrives here with `before` (the shared baseline metrics),
// `after` and `delta` from `pob-calc-mcp`'s whole-build diff (`pob_diff_bundles`).
//
// This module is pure: it derives multi-dimensional percentage deltas (DPS, EHP,
// phys max hit, life/ES, resistances/caps, attributes, utility), scores them with
// goal-derived weights, converts real market prices to Divine using only queried
// exchange rates, rejects noise / near-duplicates / dominated picks, and produces
// both a ranked structure and a human-readable report with an explicit "focus".
import type {
  BuildGoalSpec,
  GameId,
  MilestoneExchangeRates,
  PobCalcDelta,
  PobCalcMetrics
} from './types.js';
import { normalizePriceToDivine } from './milestone-store.js';

export type GearEvalFocus = 'auto' | 'dps' | 'tank' | 'balanced' | 'budget' | 'resist' | 'attribute';

export interface GearEvalChange {
  slot: string;
  slotCn?: string;
  candidateName?: string | null;
  replacedItem?: string | null;
}

export interface GearEvalVariantInput {
  id: string;
  label: string;
  source: 'market' | 'manual' | 'bundle';
  changes: GearEvalChange[];
  price?: { amount: number | null; currency: string | null; text?: string | null } | null;
  tradeUrl?: string | null;
  seller?: string | null;
  ok: boolean;
  error?: string;
  after?: PobCalcMetrics;
  delta?: PobCalcDelta;
  /** Non-fatal: CN mod lines that could not be translated into PoB mods. */
  untranslatedMods?: string[];
  warnings?: string[];
}

export interface GearEvalInput {
  game: GameId;
  characterName?: string | null;
  slot?: string | null;
  slotCn?: string | null;
  focus?: GearEvalFocus;
  goal?: BuildGoalSpec | null;
  before: PobCalcMetrics;
  variants: GearEvalVariantInput[];
  rates?: MilestoneExchangeRates | null;
  budgetDivine?: number | null;
  /** Minimum weighted composite gain (%) for a candidate to be worth buying. */
  minGainPct?: number;
  /** How many ranked candidates to surface in the report (default 8, not 3). */
  topK?: number;
  notes?: string[];
}

export interface GearEvalWeights {
  offense: number;
  survival: number;
  resist: number;
  utility: number;
}

export interface GearEvalMetricDelta {
  before: number;
  after: number;
  delta: number;
  pct: number | null;
}

export interface GearEvalResistDelta {
  before: number;
  after: number;
  delta: number;
  cap: number;
  deficitBefore: number;
  deficitAfter: number;
}

export interface GearEvalCandidateMetrics {
  dps: GearEvalMetricDelta;
  ehp: GearEvalMetricDelta;
  physMaxHit: GearEvalMetricDelta;
  life: GearEvalMetricDelta;
  energyShield: GearEvalMetricDelta;
  armour: GearEvalMetricDelta;
  evasion: GearEvalMetricDelta;
  block: GearEvalMetricDelta;
  suppression: GearEvalMetricDelta;
  moveSpeed: GearEvalMetricDelta;
  resistances: {
    fire: GearEvalResistDelta;
    cold: GearEvalResistDelta;
    lightning: GearEvalResistDelta;
    chaos: GearEvalMetricDelta;
  };
  attributes: {
    str: GearEvalMetricDelta & { req: number | null };
    dex: GearEvalMetricDelta & { req: number | null };
    int: GearEvalMetricDelta & { req: number | null };
  };
}

export type GearEvalProfile = 'dps' | 'tank' | 'balanced' | 'resist' | 'attribute' | 'budget';

export interface GearEvalCandidate {
  id: string;
  label: string;
  source: GearEvalVariantInput['source'];
  changes: GearEvalChange[];
  priceText: string;
  costDivine: number | null;
  costEfficiency: number | null;
  tradeUrl: string | null;
  seller: string | null;
  ok: boolean;
  error?: string;
  untranslatedMods: string[];
  warnings: string[];
  rank: number | null;
  verdict: 'recommend' | 'skip';
  skipReason?: string;
  isMaterial: boolean;
  profile: GearEvalProfile;
  gainPct: number;
  gainBreakdown: {
    offense: number;
    survival: number;
    resist: number;
    utility: number;
    penalties: number;
  };
  metrics?: GearEvalCandidateMetrics;
  reasons: string[];
  tradeoff: string;
  dominatedBy: string | null;
  similarTo: string | null;
}

export interface GearEvalBaseline {
  dps: number;
  ehp: number;
  physMaxHit: number;
  life: number;
  energyShield: number;
  armour: number;
  evasion: number;
  blockChance: number;
  spellSuppressionChance: number;
  movementSpeedMod: number | null;
  resistances: { fire: number; cold: number; lightning: number; chaos: number; fireMax: number; coldMax: number; lightningMax: number };
  attributes: { str: number; dex: number; int: number };
}

export interface GearEvalResult {
  game: GameId;
  characterName: string | null;
  slot: string | null;
  slotCn: string | null;
  focus: GearEvalFocus;
  weights: GearEvalWeights;
  weightNotes: string[];
  baseline: GearEvalBaseline;
  candidates: GearEvalCandidate[];
  recommended: GearEvalCandidate[];
  skipped: GearEvalCandidate[];
  bestBy: { dps: string | null; tank: string | null; resist: string | null; budget: string | null };
  topK: number;
  minGainPct: number;
  generatedAt: string;
  notes: string[];
}

const EPS = 1e-9;
const round1 = (n: number): number => Math.round(n * 10) / 10;
const round2 = (n: number): number => Math.round(n * 100) / 100;

function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function pctDelta(before: number, after: number): number | null {
  if (!Number.isFinite(before) || !Number.isFinite(after)) return null;
  if (Math.abs(before) < EPS) return Math.abs(after) < EPS ? 0 : null;
  return ((after - before) / Math.abs(before)) * 100;
}

function metricDelta(before: number, after: number): GearEvalMetricDelta {
  const b = num(before);
  const a = num(after);
  return { before: b, after: a, delta: a - b, pct: pctDelta(b, a) };
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function baselineOf(before: PobCalcMetrics): GearEvalBaseline {
  const r = before.resistances;
  const d = before.defence;
  return {
    dps: num(before.primaryDps),
    ehp: num(d.totalEhp),
    physMaxHit: num(d.physMaxHit),
    life: num(d.life),
    energyShield: num(d.energyShield),
    armour: num(d.armour),
    evasion: num(d.evasion),
    blockChance: num(d.blockChance),
    spellSuppressionChance: num(d.spellSuppressionChance),
    movementSpeedMod: d.movementSpeedMod ?? null,
    resistances: {
      fire: num(r.fire),
      cold: num(r.cold),
      lightning: num(r.lightning),
      chaos: num(r.chaos),
      fireMax: num(r.fireMax, 75) || 75,
      coldMax: num(r.coldMax, 75) || 75,
      lightningMax: num(r.lightningMax, 75) || 75
    },
    attributes: {
      str: num(before.attributes.str),
      dex: num(before.attributes.dex),
      int: num(before.attributes.int)
    }
  };
}

/**
 * Resolve goal-derived weights. `auto` follows `goal.strategy.survivalVsDps`
 * (`survival-first` / `balanced` / `dps-first`) and boosts resist/attribute weight
 * when the baseline character is actually short on them.
 */
export function resolveGearWeights(
  focus: GearEvalFocus,
  goal: BuildGoalSpec | null | undefined,
  before: PobCalcMetrics
): { focus: GearEvalFocus; weights: GearEvalWeights; notes: string[] } {
  const notes: string[] = [];
  let resolved: Exclude<GearEvalFocus, 'auto'>;
  if (focus && focus !== 'auto') {
    resolved = focus;
  } else {
    const pref = goal?.strategy?.survivalVsDps;
    if (pref === 'survival-first') resolved = 'tank';
    else if (pref === 'dps-first') resolved = 'dps';
    else resolved = 'balanced';
    notes.push(`focus=auto → 按目标策略 ${pref ?? 'balanced'} 取「${resolved}」权重`);
  }

  let weights: GearEvalWeights;
  switch (resolved) {
    case 'dps':
      weights = { offense: 0.6, survival: 0.24, resist: 0.08, utility: 0.08 };
      break;
    case 'tank':
      weights = { offense: 0.14, survival: 0.56, resist: 0.2, utility: 0.1 };
      break;
    case 'resist':
      weights = { offense: 0.12, survival: 0.28, resist: 0.5, utility: 0.1 };
      break;
    case 'attribute':
      weights = { offense: 0.25, survival: 0.25, resist: 0.1, utility: 0.4 };
      break;
    case 'budget':
    case 'balanced':
    default:
      weights = { offense: 0.42, survival: 0.36, resist: 0.12, utility: 0.1 };
      break;
  }

  // Reality-check against the baseline: a character below elemental caps does
  // not need a pure-DPS advisor. Shift weight to resistance instead of lying.
  const r = before.resistances;
  const deficits: string[] = [];
  if (num(r.fire) < num(r.fireMax, 75)) deficits.push(`火 ${round1(num(r.fire))}/${num(r.fireMax, 75)}`);
  if (num(r.cold) < num(r.coldMax, 75)) deficits.push(`冰 ${round1(num(r.cold))}/${num(r.coldMax, 75)}`);
  if (num(r.lightning) < num(r.lightningMax, 75)) deficits.push(`电 ${round1(num(r.lightning))}/${num(r.lightningMax, 75)}`);
  if (deficits.length > 0 && resolved !== 'resist') {
    const shift = Math.min(0.2, 0.07 * deficits.length);
    const takeFromOffense = shift * (weights.offense / Math.max(EPS, weights.offense + weights.survival));
    const takeFromSurvival = shift - takeFromOffense;
    weights.offense = round2(weights.offense - takeFromOffense);
    weights.survival = round2(weights.survival - takeFromSurvival);
    weights.resist = round2(weights.resist + shift);
    notes.push(`基线抗性未满（${deficits.join('、')}）→ 抗性权重 +${Math.round(shift * 100)}%`);
  }
  const a = before.attributes;
  const unmetAttrs: string[] = [];
  for (const key of ['str', 'dex', 'int'] as const) {
    const req = a[`${key}Req` as 'strReq' | 'dexReq' | 'intReq'];
    if (req != null && num(a[key]) < req) unmetAttrs.push(`${key.toUpperCase()} ${num(a[key])}/${req}`);
  }
  if (unmetAttrs.length > 0) {
    weights.utility = round2(weights.utility + 0.12);
    weights.offense = round2(Math.max(0.05, weights.offense - 0.06));
    weights.survival = round2(Math.max(0.05, weights.survival - 0.06));
    notes.push(`基线属性未达需求（${unmetAttrs.join('、')}）→ 属性/效用权重 +12%`);
  }

  // Normalise to exactly 1.0 so gainPct stays interpretable.
  const total = weights.offense + weights.survival + weights.resist + weights.utility;
  weights.offense = round2(weights.offense / total);
  weights.survival = round2(weights.survival / total);
  weights.resist = round2(weights.resist / total);
  weights.utility = round2(1 - weights.offense - weights.survival - weights.resist);

  return { focus: resolved, weights, notes };
}

function buildMetrics(before: PobCalcMetrics, after: PobCalcMetrics): GearEvalCandidateMetrics {
  const bd = before.defence;
  const ad = after.defence;
  const br = before.resistances;
  const ar = after.resistances;
  const capOf = (v: number | undefined, fallback = 75): number => (Number.isFinite(v) && (v as number) > 0 ? (v as number) : fallback);
  const resistDelta = (key: 'fire' | 'cold' | 'lightning'): GearEvalResistDelta => {
    const cap = capOf((br as any)[`${key}Max`], 75);
    const b = num((br as any)[key]);
    const a = num((ar as any)[key]);
    return { before: b, after: a, delta: a - b, cap, deficitBefore: Math.max(0, cap - b), deficitAfter: Math.max(0, cap - a) };
  };
  const attr = (key: 'str' | 'dex' | 'int'): GearEvalMetricDelta & { req: number | null } => {
    const req = (after.attributes as any)[`${key}Req`] ?? (before.attributes as any)[`${key}Req`] ?? null;
    return { ...metricDelta(before.attributes[key], after.attributes[key]), req: typeof req === 'number' ? req : null };
  };
  const bMove = bd.movementSpeedMod;
  const aMove = ad.movementSpeedMod;
  return {
    dps: metricDelta(before.primaryDps, after.primaryDps),
    ehp: metricDelta(bd.totalEhp, ad.totalEhp),
    physMaxHit: metricDelta(bd.physMaxHit, ad.physMaxHit),
    life: metricDelta(bd.life, ad.life),
    energyShield: metricDelta(bd.energyShield, ad.energyShield),
    armour: metricDelta(bd.armour, ad.armour),
    evasion: metricDelta(bd.evasion, ad.evasion),
    block: metricDelta(bd.blockChance, ad.blockChance),
    suppression: metricDelta(bd.spellSuppressionChance, ad.spellSuppressionChance),
    moveSpeed: {
      before: bMove ?? 0,
      after: aMove ?? 0,
      delta: (aMove ?? 0) - (bMove ?? 0),
      pct: null
    },
    resistances: {
      fire: resistDelta('fire'),
      cold: resistDelta('cold'),
      lightning: resistDelta('lightning'),
      chaos: metricDelta(br.chaos, ar.chaos)
    },
    attributes: { str: attr('str'), dex: attr('dex'), int: attr('int') }
  };
}

function evaluateScore(
  m: GearEvalCandidateMetrics,
  weights: GearEvalWeights
): {
  gainPct: number;
  breakdown: GearEvalCandidate['gainBreakdown'];
  survivalScore: number;
  resistScore: number;
  utilityScore: number;
  lostCaps: string[];
  brokeAttrs: string[];
  remainingUnmet: string[];
  fixedDeficit: boolean;
  fixedAttr: boolean;
  unmetBefore: boolean;
} {
  const dpsPct = m.dps.pct ?? 0;
  const ehpPct = m.ehp.pct ?? 0;
  const physPct = m.physMaxHit.pct ?? 0;
  const survivalScore = 0.55 * ehpPct + 0.45 * physPct;
  const offenseScore = dpsPct;

  let resistScore = 0;
  let lostCapsCount = 0;
  const lostCaps: string[] = [];
  let deficitBefore = 0;
  let deficitAfter = 0;
  for (const key of ['fire', 'cold', 'lightning'] as const) {
    const r = m.resistances[key];
    deficitBefore += r.deficitBefore;
    deficitAfter += r.deficitAfter;
    if (r.deficitBefore <= 0 && r.deficitAfter > 0) {
      resistScore -= 25;
      lostCapsCount += 1;
      lostCaps.push(`${key} ${round1(r.before)}→${round1(r.after)}`);
    }
    if (r.deficitBefore > 0) {
      resistScore += (r.deficitBefore - r.deficitAfter) * 0.8;
    }
  }
  resistScore += clamp(m.resistances.chaos.delta * 0.35, -12, 12);

  let utilityScore = 0;
  utilityScore += clamp(m.moveSpeed.delta * 0.8, -10, 10);
  utilityScore += clamp(m.block.delta, -25, 25) * 0.3;
  utilityScore += clamp(m.suppression.delta, -30, 30) * 0.3;

  let unmetBefore = false;
  let fixedAttr = false;
  const brokeAttrs: string[] = [];
  const remainingUnmet: string[] = [];
  for (const key of ['str', 'dex', 'int'] as const) {
    const a = m.attributes[key];
    if (a.req == null) continue;
    const okBefore = a.before >= a.req;
    const okAfter = a.after >= a.req;
    if (!okBefore) unmetBefore = true;
    if (!okAfter) remainingUnmet.push(`${key.toUpperCase()} ${round1(a.after)}/${a.req}`);
    if (!okBefore && okAfter) {
      utilityScore += 10;
      fixedAttr = true;
    } else if (okBefore && !okAfter) {
      utilityScore -= 20;
      brokeAttrs.push(`${key.toUpperCase()} ${round1(a.before)}→${round1(a.after)}/${a.req}`);
    } else {
      utilityScore += clamp(a.delta * 0.05, -3, 3);
    }
  }

  let gainPct =
    weights.offense * offenseScore +
    weights.survival * survivalScore +
    weights.resist * resistScore +
    weights.utility * utilityScore;

  // Hard penalties: losing a capped resistance or breaking an attribute
  // requirement must not be averaged away by a big DPS roll. Requirements that
  // were ALREADY unmet in the baseline are not the candidate's fault — they are
  // reported as a warning and only fixing them earns the utility bonus.
  let penalties = 0;
  if (lostCapsCount > 0) penalties -= 30 * lostCapsCount * (weights.resist / 0.12);
  if (brokeAttrs.length > 0) penalties -= 25 * brokeAttrs.length * (weights.utility / 0.1);
  gainPct += penalties;

  return {
    gainPct,
    breakdown: {
      offense: round2(weights.offense * offenseScore),
      survival: round2(weights.survival * survivalScore),
      resist: round2(weights.resist * resistScore),
      utility: round2(weights.utility * utilityScore),
      penalties: round2(penalties)
    },
    survivalScore,
    resistScore,
    utilityScore,
    lostCaps,
    brokeAttrs,
    remainingUnmet,
    fixedDeficit: deficitBefore > 0 && deficitAfter < deficitBefore,
    fixedAttr,
    unmetBefore
  };
}

function classifyProfile(
  m: GearEvalCandidateMetrics,
  scored: ReturnType<typeof evaluateScore>,
  focus: GearEvalFocus
): GearEvalProfile {
  if (scored.fixedDeficit || scored.lostCaps.length > 0) return 'resist';
  if (scored.fixedAttr || scored.brokeAttrs.length > 0) return 'attribute';
  const dpsPct = m.dps.pct ?? 0;
  const ehpPct = m.ehp.pct ?? 0;
  const physPct = m.physMaxHit.pct ?? 0;
  const surv = 0.55 * ehpPct + 0.45 * physPct;
  if (focus === 'budget' && scored.gainPct > 0) return 'budget';
  if (dpsPct >= 3 && dpsPct >= surv * 1.25) return 'dps';
  if (surv >= 3 && surv >= dpsPct * 1.25) return 'tank';
  return 'balanced';
}

export function formatPriceText(price: GearEvalVariantInput['price']): string {
  if (!price || price.amount == null || !price.currency) return '—';
  const text = price.text && price.text.trim() ? price.text.trim() : null;
  return text ?? `${price.amount} ${price.currency}`;
}

function profileLabel(profile: GearEvalProfile): string {
  switch (profile) {
    case 'dps':
      return 'DPS 向';
    case 'tank':
      return '肉度向';
    case 'resist':
      return '补抗向';
    case 'attribute':
      return '补属性向';
    case 'budget':
      return '性价比向';
    default:
      return '均衡向';
  }
}

export { profileLabel };

function buildTradeoff(m: GearEvalCandidateMetrics): string {
  const parts: Array<{ label: string; value: number }> = [
    { label: 'DPS', value: m.dps.pct ?? 0 },
    { label: 'EHP', value: m.ehp.pct ?? 0 },
    { label: '物承', value: m.physMaxHit.pct ?? 0 }
  ];
  const gains = parts.filter((p) => p.value >= 1.5).sort((a, b) => b.value - a.value);
  const losses = parts.filter((p) => p.value <= -1.5).sort((a, b) => a.value - b.value);
  if (gains.length === 0 && losses.length === 0) return '三维变化都不大';
  if (gains.length === 0) return `主要代价：${losses.map((l) => `${l.label} ${l.value.toFixed(1)}%`).join('、')}`;
  if (losses.length === 0) return `主要收益：${gains.map((g) => `${g.label} +${g.value.toFixed(1)}%`).join('、')}`;
  return `以 ${losses.map((l) => `${l.label} ${l.value.toFixed(1)}%`).join('、')} 换 ${gains.map((g) => `${g.label} +${g.value.toFixed(1)}%`).join('、')}`;
}

/**
 * Score, filter and rank whole-build gear variants. Deterministic and pure.
 */
export function evaluateGearVariants(input: GearEvalInput): GearEvalResult {
  const focusInput: GearEvalFocus = input.focus ?? 'auto';
  const { focus, weights, notes: weightNotes } = resolveGearWeights(focusInput, input.goal, input.before);
  const topK = Math.max(1, Math.min(30, input.topK ?? 8));
  const minGainPct = input.minGainPct ?? 2.0;
  const baseline = baselineOf(input.before);
  const rates: MilestoneExchangeRates = input.rates ?? { source: 'unavailable' };
  const notes = [...(input.notes ?? [])];

  // Baseline sanity: a 0-DPS baseline or already-unmet requirements make DPS%
  // meaningless and must be flagged, not silently treated as "no change".
  if (!(num(input.before.primaryDps) > 0)) {
    notes.push(
      '⚠ 基线 DPS = 0：当前 PoB 没有算出主技能伤害（常见原因：属性需求未满足导致技能石被禁用 / 主技能组未启用 / 导出不完整）。DPS% 维度不可用，本次排序只按 EHP、物理承伤、抗性、属性等可用维度；请先修 PoB 导出或补齐属性后复核。'
    );
  }
  const baseAttrs = input.before.attributes;
  const baseUnmet: string[] = [];
  for (const key of ['str', 'dex', 'int'] as const) {
    const req = baseAttrs[`${key}Req` as 'strReq' | 'dexReq' | 'intReq'];
    if (req != null && num(baseAttrs[key]) < req) baseUnmet.push(`${key.toUpperCase()} ${round1(num(baseAttrs[key]))}/${req}`);
  }
  if (baseUnmet.length) {
    notes.push(`⚠ 基线 PoB 属性需求未满足（${baseUnmet.join('、')}）：候选不会因此被误判为“破坏需求”，但只有补足属性才会获得正收益。`);
  }
  if (input.before.resistances && ['fire', 'cold', 'lightning'].some((k) => num((input.before.resistances as any)[k]) < (num((input.before.resistances as any)[`${k}Max`], 75) || 75))) {
    notes.push('基线元素抗性未满：抗性权重已自动上调，补抗候选会获得正收益；建议优先补满再追 DPS。');
  }

  const candidates: GearEvalCandidate[] = [];

  for (const v of input.variants) {
    const untranslated = [...(v.untranslatedMods ?? [])];
    const warnings = [...(v.warnings ?? [])];
    const priceText = formatPriceText(v.price);
    let costDivine: number | null = null;
    if (v.price && v.price.amount != null && v.price.currency) {
      costDivine = normalizePriceToDivine(v.price.amount, v.price.currency, rates);
      if (costDivine == null) warnings.push(`价格 ${priceText} 的币种无法用已查到的汇率折算为神圣石，性价比未知`);
    }
    const base: GearEvalCandidate = {
      id: v.id,
      label: v.label,
      source: v.source,
      changes: v.changes,
      priceText,
      costDivine,
      costEfficiency: null,
      tradeUrl: v.tradeUrl ?? null,
      seller: v.seller ?? null,
      ok: false,
      untranslatedMods: untranslated,
      warnings,
      rank: null,
      verdict: 'skip',
      isMaterial: false,
      profile: 'balanced',
      gainPct: 0,
      gainBreakdown: { offense: 0, survival: 0, resist: 0, utility: 0, penalties: 0 },
      reasons: [],
      tradeoff: '',
      dominatedBy: null,
      similarTo: null
    };

    if (!v.ok || !v.after) {
      candidates.push({ ...base, error: v.error || 'PoB 实算失败', skipReason: `PoB 实算失败：${v.error || '未知错误'}` });
      continue;
    }
    if (v.untranslatedMods && v.untranslatedMods.length > 0) {
      warnings.push(
        `有 ${v.untranslatedMods.length} 条词缀未能转成 PoB 英文（${v.untranslatedMods.slice(0, 3).join('；')}…）→ 实算偏低，仅作参考`
      );
    }

    const m = buildMetrics(input.before, v.after);
    const scored = evaluateScore(m, weights);
    const profile = classifyProfile(m, scored, focus);
    const gainPct = round2(scored.gainPct);
    const costEfficiency = costDivine != null && costDivine > 0.05 && gainPct > 0 ? round2(gainPct / costDivine) : null;

    // Reasons & warnings for the report.
    const reasons: string[] = [];
    const dpsTxt = `${(m.dps.pct ?? 0) >= 0 ? '+' : ''}${(m.dps.pct ?? 0).toFixed(1)}%`;
    const ehpTxt = `${(m.ehp.pct ?? 0) >= 0 ? '+' : ''}${(m.ehp.pct ?? 0).toFixed(1)}%`;
    const physTxt = `${(m.physMaxHit.pct ?? 0) >= 0 ? '+' : ''}${(m.physMaxHit.pct ?? 0).toFixed(1)}%`;
    reasons.push(`DPS ${dpsTxt}`, `EHP ${ehpTxt}`, `物承 ${physTxt}`);
    if (scored.fixedDeficit) {
      const parts: string[] = [];
      for (const key of ['fire', 'cold', 'lightning'] as const) {
        const r = m.resistances[key];
        if (r.deficitBefore > 0 && r.deficitAfter < r.deficitBefore) parts.push(`${key === 'fire' ? '火' : key === 'cold' ? '冰' : '电'} ${round1(r.before)}→${round1(r.after)}`);
      }
      if (parts.length) reasons.push(`补抗：${parts.join('、')}`);
    }
    if (m.resistances.chaos.delta > 0) reasons.push(`混沌抗 +${round1(m.resistances.chaos.delta)}%`);
    if (scored.fixedAttr) reasons.push('补足属性需求');
    if (profile === 'dps') reasons.push('推荐重点：DPS');
    else if (profile === 'tank') reasons.push('推荐重点：肉度/生存');
    else if (profile === 'resist') reasons.push('推荐重点：抗性');
    else if (profile === 'attribute') reasons.push('推荐重点：属性需求');

    for (const lost of scored.lostCaps) warnings.push(`破坏抗性上限：${lost}`);
    if (scored.brokeAttrs.length) warnings.push(`破坏了原本满足的属性需求：${scored.brokeAttrs.join('、')}`);
    if (scored.remainingUnmet.length) {
      warnings.push(
        `属性需求未满足：${scored.remainingUnmet.join('、')}${scored.unmetBefore ? '（基线 PoB 就未满足，候选没有加剧；需另补属性或检查 PoB 导出）' : ''}`
      );
    }
    if (costEfficiency != null) reasons.push(`性价比 ${costEfficiency} 分/D`);
    if (input.budgetDivine != null && costDivine != null && costDivine > input.budgetDivine) {
      warnings.push(`超出预算 ${round2(costDivine)}D > ${round2(input.budgetDivine)}D`);
    }
    const tradeoff = buildTradeoff(m);

    let skipReason: string | undefined;
    let isMaterial = false;
    const nearCurrent =
      Math.abs(m.dps.pct ?? 0) < 2 && Math.abs(m.ehp.pct ?? 0) < 3 && Math.abs(m.physMaxHit.pct ?? 0) < 3;

    if (untranslated.length > 0 && !v.warnings?.includes('allowIncomplete')) {
      // If we could not translate every mod, the PoB number is a lower bound —
      // never rank it as a confident recommendation.
      skipReason = `有 ${untranslated.length} 条词缀未翻译，无法精确整套实算（不参与排名）`;
    } else if (scored.lostCaps.length > 0) {
      skipReason = `会让已满抗性跌破上限（${scored.lostCaps.join('、')}），综合 ${gainPct >= 0 ? '+' : ''}${gainPct}%`;
    } else if (scored.brokeAttrs.length > 0) {
      skipReason = `会导致属性需求不满足（${scored.brokeAttrs.join('、')}）`;
    } else if (gainPct < 0) {
      skipReason = `整体不升反降（综合 ${gainPct}%：${tradeoff}）`;
    } else if (!scored.fixedDeficit && !scored.fixedAttr && nearCurrent && gainPct < minGainPct) {
      skipReason = `与现装备差异不大（DPS ${dpsTxt} · EHP ${ehpTxt} · 物承 ${physTxt}，综合 ${gainPct >= 0 ? '+' : ''}${gainPct}% < 阈值 ${minGainPct}%）`;
    } else if (gainPct < minGainPct && !(scored.fixedDeficit || scored.fixedAttr)) {
      skipReason = `综合提升 ${gainPct >= 0 ? '+' : ''}${gainPct}% 低于阈值 +${minGainPct}%（${tradeoff}），不值得为此花钱`;
    } else {
      isMaterial = true;
    }

    candidates.push({
      ...base,
      ok: true,
      costDivine,
      costEfficiency,
      isMaterial,
      profile,
      gainPct,
      gainBreakdown: scored.breakdown,
      metrics: m,
      reasons,
      tradeoff,
      warnings,
      ...(skipReason ? { skipReason } : {})
    });
  }

  // Pass 1: rank material candidates.
  const material = candidates.filter((c) => c.isMaterial);
  const sortByBudget = focus === 'budget';
  material.sort((a, b) => {
    if (sortByBudget) {
      const ea = a.costEfficiency ?? -Infinity;
      const eb = b.costEfficiency ?? -Infinity;
      if (Math.abs(ea - eb) > 1e-6) return eb - ea;
    }
    if (Math.abs(b.gainPct - a.gainPct) > 1e-6) return b.gainPct - a.gainPct;
    const ca = a.costDivine ?? Infinity;
    const cb = b.costDivine ?? Infinity;
    return ca - cb;
  });

  // Pass 2: dominance (another candidate is >= on every weighted gain at <= cost).
  for (const b of material) {
    if (b.costDivine == null) continue;
    const dominator = material.find(
      (a) =>
        a.id !== b.id &&
        a.costDivine != null &&
        a.costDivine <= b.costDivine! + 1e-6 &&
        a.gainPct >= b.gainPct + 0.5
    );
    if (dominator) {
      b.dominatedBy = dominator.id;
      b.isMaterial = false;
      b.verdict = 'skip';
      b.skipReason = `被 ${dominator.label} 压制：综合增益 ${dominator.gainPct}% ≥ ${b.gainPct}%，价格 ${formatCost(dominator.costDivine)} ≤ ${formatCost(b.costDivine)}`;
    }
  }

  // Pass 3: de-duplicate near-identical options (avoid three indistinguishable picks).
  // When two options are statistically the same, keep the cheaper / better-value one.
  const kept: GearEvalCandidate[] = [];
  for (const c of material.filter((x) => x.isMaterial)) {
    const dupIdx = kept.findIndex((k) => areSimilar(k, c));
    if (dupIdx >= 0) {
      const dup = kept[dupIdx];
      const cheaper =
        c.costDivine != null && dup.costDivine != null && c.costDivine < dup.costDivine - 0.01 && c.gainPct >= dup.gainPct - 1.0;
      if (cheaper) {
        // The new candidate is essentially the same upgrade but cheaper: keep it, demote the pricey one.
        dup.isMaterial = false;
        dup.verdict = 'skip';
        dup.rank = null;
        dup.similarTo = c.id;
        dup.skipReason = `与 ${c.label} 效果几乎相同（综合差 ${Math.abs(c.gainPct - dup.gainPct).toFixed(1)}% 内），但它更贵（${formatCost(dup.costDivine)} vs ${formatCost(c.costDivine)}）→ 选更便宜的`;
        kept.splice(dupIdx, 1, c);
        continue;
      }
      c.similarTo = dup.id;
      c.isMaterial = false;
      c.verdict = 'skip';
      c.skipReason = `与 ${dup.label} 效果几乎相同（综合差 ${Math.abs(c.gainPct - dup.gainPct).toFixed(1)}% 内）；保留更优者${
        c.costDivine != null && dup.costDivine != null && c.costDivine < dup.costDivine ? `（但当前更便宜 ${formatCost(c.costDivine)} vs ${formatCost(dup.costDivine)}，预算紧可选它）` : ''
      }`;
      continue;
    }
    kept.push(c);
  }
  kept.forEach((c, i) => {
    c.rank = i + 1;
    c.verdict = 'recommend';
  });

  // Order: ranked keeps first (rank asc), then skipped (material skips first, then failures/noise).
  const ordered = [
    ...kept,
    ...candidates
      .filter((c) => c.verdict === 'skip' && c.ok)
      .sort((a, b) => b.gainPct - a.gainPct),
    ...candidates.filter((c) => !c.ok)
  ];

  const recommended = kept;
  const skipped = ordered.filter((c) => c.verdict === 'skip');

  const bestBy = {
    dps: pickBest(kept, (c) => c.metrics?.dps.pct ?? -Infinity),
    tank: pickBest(kept, (c) => {
      const m = c.metrics;
      if (!m) return -Infinity;
      return 0.55 * (m.ehp.pct ?? 0) + 0.45 * (m.physMaxHit.pct ?? 0);
    }),
    resist:
      pickBest(kept.filter((c) => c.profile === 'resist'), (c) => {
        const m = c.metrics;
        if (!m) return -Infinity;
        return (
          (m.resistances.fire.delta + m.resistances.cold.delta + m.resistances.lightning.delta) / 3 + m.resistances.chaos.delta * 0.5
        );
      }) ?? null,
    budget: pickBest(
      kept.filter((c) => c.costEfficiency != null),
      (c) => c.costEfficiency ?? -Infinity
    )
  };

  return {
    game: input.game,
    characterName: input.characterName ?? null,
    slot: input.slot ?? null,
    slotCn: input.slotCn ?? null,
    focus,
    weights,
    weightNotes,
    baseline,
    candidates: ordered,
    recommended,
    skipped,
    bestBy,
    topK,
    minGainPct,
    generatedAt: new Date().toISOString(),
    notes
  };
}

function formatCost(cost: number | null): string {
  if (cost == null) return '?';
  return `${round2(cost)}D`;
}

function areSimilar(a: GearEvalCandidate, b: GearEvalCandidate): boolean {
  const am = a.metrics;
  const bm = b.metrics;
  if (!am || !bm) return false;
  if (Math.abs(a.gainPct - b.gainPct) > 1.5) return false;
  const diffs = [
    Math.abs((am.dps.pct ?? 0) - (bm.dps.pct ?? 0)),
    Math.abs((am.ehp.pct ?? 0) - (bm.ehp.pct ?? 0)),
    Math.abs((am.physMaxHit.pct ?? 0) - (bm.physMaxHit.pct ?? 0))
  ];
  if (Math.max(...diffs) > 3) return false;
  return true;
}

function pickBest(list: GearEvalCandidate[], score: (c: GearEvalCandidate) => number): string | null {
  let best: GearEvalCandidate | null = null;
  let bestScore = -Infinity;
  for (const c of list) {
    const s = score(c);
    if (Number.isFinite(s) && s > bestScore) {
      best = c;
      bestScore = s;
    }
  }
  return best?.id ?? null;
}

function fmtPct(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`;
}

function fmtSigned(v: number, digits = 0): string {
  if (!Number.isFinite(v)) return '—';
  const f = digits === 0 ? Math.round(v).toLocaleString('en-US') : v.toFixed(digits);
  return `${v >= 0 ? '+' : ''}${f}`;
}

function fmtNum(v: number, digits = 0): string {
  if (!Number.isFinite(v)) return '—';
  return digits === 0 ? Math.round(v).toLocaleString('en-US') : v.toFixed(digits);
}

export function renderGearEvalReport(result: GearEvalResult): string {
  const b = result.baseline;
  const lines: string[] = [];
  const titleParts = [`${result.game.toUpperCase()}`, result.characterName ?? null, result.slotCn || result.slot || null].filter(Boolean);
  lines.push(`# 装备整套实算对比 [${titleParts.join(' · ')}]`);
  lines.push(
    `基线：DPS ${fmtNum(b.dps)} · EHP ${fmtNum(b.ehp)} · 物承 ${fmtNum(b.physMaxHit)} · 生命 ${fmtNum(b.life)} · ES ${fmtNum(b.energyShield)} · 护甲 ${fmtNum(b.armour)} · 闪避 ${fmtNum(b.evasion)} · 抗性 火${round1(b.resistances.fire)}/冰${round1(b.resistances.cold)}/电${round1(b.resistances.lightning)}/混${round1(b.resistances.chaos)}`
  );
  lines.push(
    `权重（focus=${result.focus}）：DPS ${Math.round(result.weights.offense * 100)}% · 肉度 ${Math.round(result.weights.survival * 100)}% · 抗性 ${Math.round(result.weights.resist * 100)}% · 其他 ${Math.round(result.weights.utility * 100)}%`
  );
  for (const n of result.weightNotes) lines.push(`- ${n}`);
  lines.push(
    `候选 ${result.candidates.length} 个：有效 ${result.recommended.length} 个进入排序；${result.skipped.length} 个未推荐（阈值 +${result.minGainPct}% 综合增益，默认最多展示 ${result.topK} 个）`
  );

  if (result.recommended.length === 0) {
    lines.push('', '## 结论', `没有候选越过「值得买」的门槛：现有装备仍是当前最优/差异不足，不建议为这些候选花钱。`);
  } else {
    lines.push('', '## 排序推荐（整套 PoB 前后对比）');
    lines.push('| # | 候选 | 价格 | 折算 | DPS | EHP | 物承 | 生命 / ES | 抗性变化 | 综合分 | 分/D | 推荐重点 |');
    lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|');
    for (const c of result.recommended) {
      const m = c.metrics!;
      const resTxt: string[] = [];
      for (const key of ['fire', 'cold', 'lightning'] as const) {
        const r = m.resistances[key];
        if (Math.abs(r.delta) >= 0.5) resTxt.push(`${key === 'fire' ? '火' : key === 'cold' ? '冰' : '电'}${fmtSigned(r.delta, 0)}`);
      }
      if (Math.abs(m.resistances.chaos.delta) >= 0.5) resTxt.push(`混${fmtSigned(m.resistances.chaos.delta, 0)}`);
      lines.push(
        `| ${c.rank} | ${c.label} | ${c.priceText} | ${c.costDivine != null ? `${round2(c.costDivine)}D` : '—'} | ${fmtPct(m.dps.pct)} | ${fmtPct(m.ehp.pct)} | ${fmtPct(m.physMaxHit.pct)} | ${fmtNum(m.life.before)}→${fmtNum(m.life.after)} / ${fmtNum(m.energyShield.before)}→${fmtNum(m.energyShield.after)} | ${resTxt.join(' ') || '不变'} | ${c.gainPct >= 0 ? '+' : ''}${c.gainPct}% | ${c.costEfficiency ?? '—'} | ${profileLabel(c.profile)} |`
      );
    }

    const top = result.recommended[0];
    const topM = top.metrics!;
    lines.push('', `## 首推：#${top.rank} ${top.label}（${profileLabel(top.profile)}，综合 +${top.gainPct}%）`);
    lines.push(
      `- 量化：DPS ${fmtPct(topM.dps.pct)}（${fmtSigned(topM.dps.delta)}）· EHP ${fmtPct(topM.ehp.pct)}（${fmtSigned(topM.ehp.delta)}）· 物承 ${fmtPct(topM.physMaxHit.pct)}（${fmtSigned(topM.physMaxHit.delta)}）`
    );
    lines.push(`- 权衡：${top.tradeoff}`);
    lines.push(
      `- 抗性：火 ${round1(topM.resistances.fire.before)}→${round1(topM.resistances.fire.after)} · 冰 ${round1(topM.resistances.cold.before)}→${round1(topM.resistances.cold.after)} · 电 ${round1(topM.resistances.lightning.before)}→${round1(topM.resistances.lightning.after)} · 混 ${round1(topM.resistances.chaos.before)}→${round1(topM.resistances.chaos.after)}`
    );
    lines.push(
      `- 成本：${top.priceText}${top.costDivine != null ? ` ≈ ${round2(top.costDivine)}D` : ''}${top.costEfficiency != null ? ` → ${top.costEfficiency} 综合分/D` : ''}${top.untranslatedMods.length ? ` · ⚠ ${top.untranslatedMods.length} 条词缀未翻译` : ''}`
    );
    if (top.reasons.length) lines.push(`- 要点：${top.reasons.join('；')}`);
    if (top.tradeUrl) lines.push(`- 交易链接：${top.tradeUrl}`);

    const others = result.recommended.slice(1);
    if (others.length) {
      lines.push('', '## 其余推荐（按综合分排序）');
      for (const c of others) {
        lines.push(
          `- #${c.rank} ${c.label}（${c.priceText}${c.costDivine != null ? `≈${round2(c.costDivine)}D` : ''}）：${c.tradeoff}；综合 +${c.gainPct}%${c.costEfficiency != null ? ` · ${c.costEfficiency} 分/D` : ''} · ${profileLabel(c.profile)}${c.warnings.length ? ` · ⚠ ${c.warnings[0]}` : ''}`
        );
      }
    }

    const categories: string[] = [];
    const byId = new Map(result.recommended.map((c) => [c.id, c]));
    if (result.bestBy.dps && byId.has(result.bestBy.dps)) categories.push(`DPS 最高：${byId.get(result.bestBy.dps)!.label}（${fmtPct(byId.get(result.bestBy.dps)!.metrics!.dps.pct)}）`);
    if (result.bestBy.tank && byId.has(result.bestBy.tank)) categories.push(`最肉：${byId.get(result.bestBy.tank)!.label}（EHP ${fmtPct(byId.get(result.bestBy.tank)!.metrics!.ehp.pct)} / 物承 ${fmtPct(byId.get(result.bestBy.tank)!.metrics!.physMaxHit.pct)}）`);
    if (result.bestBy.resist && byId.has(result.bestBy.resist)) categories.push(`补抗：${byId.get(result.bestBy.resist)!.label}`);
    if (result.bestBy.budget && byId.has(result.bestBy.budget)) categories.push(`性价比：${byId.get(result.bestBy.budget)!.label}（${byId.get(result.bestBy.budget)!.costEfficiency} 分/D）`);
    if (categories.length) lines.push('', `## 按需求挑：${categories.join('；')}`);
  }

  if (result.skipped.length) {
    lines.push('', '## 未推荐 / 剔除（及原因）');
    for (const c of result.skipped) {
      lines.push(`- ${c.label}（${c.priceText}${c.costDivine != null ? `≈${round2(c.costDivine)}D` : ''}）：${c.skipReason ?? '未达门槛'}${c.metrics ? `；${c.tradeoff}` : ''}`);
    }
  }

  if (result.notes.length) {
    lines.push('', '## 备注');
    for (const n of result.notes) lines.push(`- ${n}`);
  }
  lines.push('', `_生成时间 ${result.generatedAt} · 数值来自当前角色整套 PoB 实算前后对比；价格来自市集挂单，≠ 成交价_`);
  return lines.join('\n');
}

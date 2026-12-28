import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateGearVariants,
  renderGearEvalReport,
  resolveGearWeights,
  type GearEvalVariantInput
} from '../gear-eval.js';
import type { PobCalcMetrics } from '../types.js';

type Overrides = {
  dps?: number;
  ehp?: number;
  phys?: number;
  life?: number;
  es?: number;
  fire?: number;
  cold?: number;
  lightning?: number;
  chaos?: number;
  str?: number;
  dex?: number;
  int?: number;
  strReq?: number | null;
  intReq?: number | null;
  movespeed?: number | null;
  block?: number;
  suppress?: number;
};

function metrics(o: Overrides = {}): PobCalcMetrics {
  return {
    primaryDps: o.dps ?? 1_000_000,
    primaryDpsSource: 'Eviscerate',
    isMinion: false,
    offence: {
      fullDps: o.dps ?? 1_000_000,
      combinedDps: o.dps ?? 1_000_000,
      totalDps: o.dps ?? 1_000_000,
      totalDotDps: 0,
      hitChance: 100,
      speed: 1,
      critChance: null,
      critMultiplier: null,
      minion: null
    },
    defence: {
      life: o.life ?? 1,
      lifeUnreserved: o.life ?? 1,
      mana: 500,
      manaUnreserved: 500,
      energyShield: o.es ?? 8000,
      ward: null,
      armour: 1000,
      evasion: 10000,
      totalEhp: o.ehp ?? 50_000,
      physMaxHit: o.phys ?? 15_000,
      fireMaxHit: 20_000,
      coldMaxHit: 20_000,
      lightningMaxHit: 20_000,
      chaosMaxHit: 20_000,
      blockChance: o.block ?? 0,
      spellBlockChance: 0,
      spellSuppressionChance: o.suppress ?? 0,
      lifeRegen: null,
      netLifeRegen: null,
      movementSpeedMod: o.movespeed ?? 30
    },
    resistances: {
      fire: o.fire ?? 75,
      cold: o.cold ?? 75,
      lightning: o.lightning ?? 75,
      chaos: o.chaos ?? -20,
      fireMax: 75,
      coldMax: 75,
      lightningMax: 75,
      chaosMax: 0,
      fireTotal: null,
      coldTotal: null,
      lightningTotal: null,
      chaosTotal: null,
      fireOverCap: null,
      coldOverCap: null,
      lightningOverCap: null,
      chaosOverCap: null
    },
    attributes: {
      str: o.str ?? 100,
      dex: o.dex ?? 100,
      int: o.int ?? 200,
      strReq: o.strReq ?? null,
      dexReq: null,
      intReq: o.intReq ?? null
    }
  };
}

function variant(
  id: string,
  label: string,
  before: PobCalcMetrics,
  after: PobCalcMetrics,
  extra: Partial<GearEvalVariantInput> = {}
): GearEvalVariantInput {
  return {
    id,
    label,
    source: 'market',
    changes: [{ slot: 'Helm', slotCn: '头盔', candidateName: label }],
    price: { amount: 100, currency: 'exalted', text: '100 崇高石' },
    ok: true,
    after,
    delta: {} as never,
    ...extra
  };
}

const RATES = { divineToExalted: 100, divineToChaos: 100, chaosToExalted: 1, source: 'test' };

test('resolveGearWeights: auto follows goal, boosts resist when baseline is short', () => {
  const goal = {
    strategy: { survivalVsDps: 'dps-first' }
  } as never;
  const ok = resolveGearWeights('auto', goal, metrics());
  assert.equal(ok.focus, 'dps');
  assert.equal(ok.weights.offense, 0.6);

  const short = resolveGearWeights('balanced', null, metrics({ lightning: 50 }));
  assert.ok(short.weights.resist > 0.12, `resist weight should rise, got ${short.weights.resist}`);
  assert.ok(short.notes.some((n) => n.includes('抗性未满')));
  const sum = short.weights.offense + short.weights.survival + short.weights.resist + short.weights.utility;
  assert.ok(Math.abs(sum - 1) < 1e-6, 'weights must sum to 1');
});

test('whole-build ranking: multi-dim %, cost-efficiency, noise/dominance/near-duplicate filtering', () => {
  const before = metrics();
  const inputs: GearEvalVariantInput[] = [
    // A: +12% DPS, -4% EHP, price 2D -> 6 composite/D, DPS-focused
    variant('a', 'DPS 戒指 A', before, metrics({ dps: 1_120_000, ehp: 48_000, phys: 15_000 }), {
      price: { amount: 200, currency: 'exalted', text: '200 崇高石' }
    }),
    // B: -2% DPS, +16% EHP, +10% phys -> tank focus
    variant('b', '肉度胸甲 B', before, metrics({ dps: 980_000, ehp: 58_000, phys: 16_500 }), {
      price: { amount: 2, currency: 'divine', text: '2 神圣石' }
    }),
    // C: near-identical to A and more expensive -> near-duplicate, skipped
    variant('c', '近似 A 的贵货 C', before, metrics({ dps: 1_121_000, ehp: 47_900, phys: 15_000 }), {
      price: { amount: 600, currency: 'exalted', text: '600 崇高石' }
    }),
    // D: noise-level gain -> skipped below threshold
    variant('d', '几乎一样的 D', before, metrics({ dps: 1_004_000, ehp: 50_100, phys: 15_050 })),
    // E: huge DPS but breaks lightning cap 75 -> 60 -> never recommended
    variant('e', '破抗神装 E', before, metrics({ dps: 1_300_000, lightning: 60 }), {
      price: { amount: 3, currency: 'divine', text: '3 神圣石' }
    }),
    // F: dominated by A (lower gain, higher price)
    variant('f', '被 A 压制 F', before, metrics({ dps: 1_090_000, ehp: 47_000 }), {
      price: { amount: 400, currency: 'exalted', text: '400 崇高石' }
    }),
    // G: untranslated mods -> excluded from ranking unless allowIncomplete
    variant('g', '词缀没翻全 G', before, metrics({ dps: 1_200_000, ehp: 51_000 }), {
      untranslatedMods: ['某条没翻译的词缀']
    })
  ];

  const res = evaluateGearVariants({
    game: 'poe2',
    characterName: 'Test',
    slot: 'Helm',
    slotCn: '头盔',
    goal: { strategy: { survivalVsDps: 'balanced' } } as never,
    before,
    variants: inputs,
    rates: RATES,
    minGainPct: 2,
    topK: 8
  });

  // A (DPS) and B (tank) both recommended; C/D/E/F/G skipped.
  const ids = res.recommended.map((c) => c.id);
  assert.deepEqual(ids, ['a', 'b'], `expected a,b recommended, got ${ids.join(',')}`);

  const a = res.candidates.find((c) => c.id === 'a')!;
  assert.equal(a.rank, 1);
  assert.equal(a.profile, 'dps');
  assert.equal(a.verdict, 'recommend');
  assert.ok((a.metrics!.dps.pct ?? 0) > 11.9 && (a.metrics!.dps.pct ?? 0) < 12.1);
  assert.ok((a.metrics!.ehp.pct ?? 0) < -3.9);
  // 200 exalted / 100 per D = 2D; balanced composite ≈ 0.42*12 + 0.36*(-2.2) = 4.25 → ~2.1 per D
  assert.equal(a.costDivine, 2);
  assert.ok(a.costEfficiency != null && a.costEfficiency > 2.0 && a.costEfficiency < 2.3, `eff=${a.costEfficiency}`);

  const b = res.candidates.find((c) => c.id === 'b')!;
  assert.equal(b.profile, 'tank');
  assert.equal(b.costDivine, 2);
  assert.ok((b.metrics!.ehp.pct ?? 0) > 15.9);
  assert.ok((b.tradeoff.includes('DPS')) && b.tradeoff.includes('EHP'), b.tradeoff);

  const c = res.candidates.find((c) => c.id === 'c')!;
  assert.equal(c.similarTo, 'a');
  assert.equal(c.verdict, 'skip');
  assert.ok(c.skipReason?.includes('几乎相同'));

  const d = res.candidates.find((c) => c.id === 'd')!;
  assert.equal(d.verdict, 'skip');
  assert.ok(d.skipReason?.includes('差异不大') || d.skipReason?.includes('低于阈值'), d.skipReason);

  const e = res.candidates.find((c) => c.id === 'e')!;
  assert.equal(e.verdict, 'skip');
  assert.ok(e.profile === 'resist' && e.skipReason?.includes('抗性'), `E skipReason=${e.skipReason}`);
  assert.ok(e.warnings.some((w) => w.includes('破坏抗性上限')));

  const f = res.candidates.find((c) => c.id === 'f')!;
  assert.equal(f.dominatedBy, 'a');
  assert.ok(f.skipReason?.includes('压制'));

  const g = res.candidates.find((c) => c.id === 'g')!;
  assert.equal(g.verdict, 'skip');
  assert.ok(g.skipReason?.includes('未翻译'));

  // Report surfaces the numbers, tradeoff, focus and the skip reasons.
  const text = renderGearEvalReport(res);
  assert.ok(text.includes('DPS +12.0%'), 'report should show DPS %');
  assert.ok(text.includes('EHP -4.0%'), 'report should show EHP loss');
  assert.ok(text.includes('首推：#1'), 'report should name the top pick');
  assert.ok(text.includes('DPS 向') || text.includes('均衡向'));
  assert.ok(text.includes('未推荐 / 剔除'), 'report should list skipped candidates');
  assert.ok(text.includes('被') && text.includes('压制'), 'report should mention dominance');
});

test('focus=budget ranks by cost-efficiency; explicit budget flags over-budget', () => {
  const before = metrics();
  const variants: GearEvalVariantInput[] = [
    // strong but pricey: 10D, ~+8.5 composite
    variant('expensive', '大件', before, metrics({ dps: 1_100_000, ehp: 53_000 }), {
      price: { amount: 10, currency: 'divine', text: '10 神圣石' }
    }),
    // modest but cheap: 0.5D, ~+4 composite -> 8/D
    variant('cheap', '小件', before, metrics({ dps: 1_050_000, ehp: 52_000 }), {
      price: { amount: 50, currency: 'exalted', text: '50 崇高石' }
    })
  ];
  const res = evaluateGearVariants({
    game: 'poe2',
    focus: 'budget',
    before,
    variants,
    rates: RATES,
    budgetDivine: 1
  });
  assert.equal(res.recommended[0].id, 'cheap', 'budget focus should put the cheaper efficient item first');
  const expensive = res.candidates.find((c) => c.id === 'expensive')!;
  assert.ok(expensive.warnings.some((w) => w.includes('超出预算')), 'over-budget flag expected');
  assert.ok(res.recommended[0].profile === 'budget');
});

test('no candidate passes the bar -> explicit "keep current gear" conclusion', () => {
  const before = metrics();
  const res = evaluateGearVariants({
    game: 'poe2',
    before,
    variants: [variant('x', '几乎一样', before, metrics({ dps: 1_005_000, ehp: 50_200 }))],
    rates: RATES
  });
  assert.equal(res.recommended.length, 0);
  const text = renderGearEvalReport(res);
  assert.ok(text.includes('没有候选越过'), text);
});

test('allowIncomplete warning lets a partially translated candidate be evaluated with a warning', () => {
  const before = metrics();
  const res = evaluateGearVariants({
    game: 'poe2',
    before,
    rates: RATES,
    variants: [
      variant('g', '词缀没翻全', before, metrics({ dps: 1_200_000, ehp: 51_000 }), {
        untranslatedMods: ['某条没翻译的词缀'],
        warnings: ['allowIncomplete']
      })
    ]
  });
  assert.equal(res.recommended.length, 1);
  assert.ok(res.recommended[0].warnings.some((w) => w.includes('未能转成 PoB 英文')));
});

test('multi-slot bundle is treated as one candidate with combined deltas', () => {
  const before = metrics();
  const res = evaluateGearVariants({
    game: 'poe2',
    before,
    rates: RATES,
    variants: [
      variant('bundle', '双戒指组合', before, metrics({ dps: 1_080_000, ehp: 54_000, phys: 16_200 }), {
        source: 'bundle',
        changes: [
          { slot: 'Ring 1', slotCn: '戒指 1', candidateName: '戒指 A' },
          { slot: 'Ring 2', slotCn: '戒指 2', candidateName: '戒指 B' }
        ]
      })
    ]
  });
  assert.equal(res.recommended.length, 1);
  const b = res.recommended[0];
  assert.equal(b.source, 'bundle');
  assert.equal(b.changes.length, 2);
  assert.ok((b.metrics!.dps.pct ?? 0) > 7.9);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeCraftEv,
  evaluateUpgradeEv,
  generateMilestoneFilterPatch,
  geometricQuantileAttempts,
  validateLootFilter,
  type BuildGoalSpec,
  type CharacterSnapshot
} from '../index.js';

test('geometricQuantileAttempts & computeCraftEv compute exact mean/P50/P80/P90 with brick restarts', () => {
  assert.equal(geometricQuantileAttempts(0.1, 0.5), 7);
  assert.equal(geometricQuantileAttempts(0.1, 0.8), 16);
  assert.equal(geometricQuantileAttempts(0.1, 0.9), 22);

  // Single-step craft without brick
  const clean = computeCraftEv({
    baseCostDivine: 2,
    attemptCostDivine: 0.5,
    hitProbability: 0.1
  });
  assert.equal(clean.expectedAttempts, 10);
  assert.equal(clean.meanCostDivine, 7); // 2 + 10 * 0.5
  assert.equal(clean.p80CostDivine, 10); // 2 + 16 * 0.5
  assert.equal(clean.p90CostDivine, 13); // 2 + 22 * 0.5

  // With 10% brick probability per try: each try carries 0.1 * 2 = 0.2D brick tax -> 0.7D/try
  const risky = computeCraftEv({
    baseCostDivine: 2,
    attemptCostDivine: 0.5,
    hitProbability: 0.1,
    brickProbability: 0.1
  });
  assert.equal(risky.meanCostDivine, 9); // 2 + 10 * 0.7
  assert.equal(risky.expectedBricks, 1);
  assert.ok(risky.p80CostDivine > clean.p80CostDivine);
});

test('evaluateUpgradeEv ranks candidates by DPS/EHP per Divine and detects P80 craft risk vs buy', () => {
  const report = evaluateUpgradeEv({
    strategy: 'dps-first',
    currentLiquidDivine: 8,
    divPerHour: 4,
    rates: { source: 'test', divineToExalted: 400, divineToChaos: 160 },
    candidates: [
      {
        title: 'Expensive Wand (Buy vs Risky Craft)',
        slot: 'Weapon',
        deltaDpsPct: 18,
        deltaEhpPct: 0,
        buyPriceDivine: 16,
        craftPlan: {
          baseCostDivine: 3,
          attemptCostDivine: 1,
          hitProbability: 0.1,
          brickProbability: 0.05
        }
      },
      {
        title: 'High-Value Ring (Exalted quote)',
        slot: 'Ring',
        deltaDpsPct: 10,
        deltaEhpPct: 8,
        buyPrice: { amount: 1600, currency: 'exalted' } // 4D at 400E/D
      }
    ]
  });

  assert.equal(report.ranked.length, 2);
  // Ring gives 10% DPS + 8% EHP for 4D -> way better DPS/D than Wand (18% for ~14.5D)
  assert.equal(report.ranked[0].title, 'High-Value Ring (Exalted quote)');
  assert.equal(report.ranked[0].buyPriceDivine, 4);
  assert.equal(report.ranked[0].funding.affordableNow, true);
  assert.equal(report.ranked[0].valueMetrics.dpsPctPerDivine, 2.5);

  const wand = report.ranked[1];
  assert.equal(wand.buyVsCraft.p80RiskExceedsBuy, true);
  assert.equal(wand.funding.affordableNow, false);
  assert.ok((wand.funding.hoursToFund ?? 0) > 0);
});

test('validateLootFilter catches PoE1-only keywords in PoE2 1.0 filters and invalid RGB/FontSize', () => {
  const badPoe2 = `
Show
    LinkedSockets >= 5
    SetFontSize 60
    SetBorderColor 300 0 0
`;
  const res = validateLootFilter(badPoe2, { game: 'poe2' });
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.code === 'POE1_ONLY_IN_POE2'));
  assert.ok(res.errors.some((e) => e.code === 'INVALID_FONT_SIZE'));
  assert.ok(res.errors.some((e) => e.code === 'INVALID_RGBA'));

  const poe1Minimal = `Minimal\n    BaseType "Divine Orb"\n`;
  const resPoe1 = validateLootFilter(poe1Minimal, { game: 'poe1' });
  assert.equal(resPoe1.ok, false);
  assert.ok(resPoe1.errors.some((e) => e.code === 'POE2_ONLY_BLOCK'));
});

test('generateMilestoneFilterPatch emits self-validated PoE2 milestone-diff filter', () => {
  const snapshot: CharacterSnapshot = {
    game: 'poe2',
    snapshotId: '20261230-000001',
    generatedAt: '2026-12-30T00:00:00Z',
    accountName: 'Test#0001',
    character: {
      name: 'TestRanger',
      level: 88,
      className: 'Deadeye',
      league: 'Standard'
    },
    equipment: [],
    skills: [],
    passives: { nodeCount: 95, masteryEffectCount: 0, treeJewelCount: 0 },
    jewels: [],
    counts: { equipment: 0, skills: 0, treeJewels: 0, passiveNodes: 95 },
    warnings: []
  };
  const goal: BuildGoalSpec = {
    id: 'test-poe2',
    game: 'poe2',
    title: 'Test Bow',
    characterName: 'TestRanger',
    archetype: 'Bow Deadeye',
    mainSkill: 'Lightning Arrow',
    league: 'Standard',
    strategy: { budgetTier: 'mid', survivalVsDps: 'balanced', contentTarget: 'T15', craftPreference: 'hybrid' },
    slotChecks: [
      {
        id: 'weapon-base',
        slot: 'Weapon',
        title: 'Gemini Bow base',
        suggestedAction: 'Upgrade to Gemini Bow',
        tradeHint: { label: 'Gemini Bow', type: 'Gemini Bow', ilvl: { min: 82 } }
      }
    ],
    upgradeRoadmap: [],
    reservedStash: [],
    initialTodos: [],
    mechanicsNotes: []
  };

  const out = generateMilestoneFilterPatch({
    game: 'poe2',
    snapshot,
    goal,
    knownBaseTypes: ['Gemini Bow', 'Divine Orb', 'Greater Exalted Orb', 'Perfect Exalted Orb', 'Omen of']
  });
  assert.equal(out.validation.ok, true);
  assert.ok(out.filterText.includes('"Gemini Bow"'));
  assert.ok(out.fileName.startsWith('poe_copilot_poe2_'));
});

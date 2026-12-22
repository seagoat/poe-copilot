import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  BuildGoalSpecSchema,
  MilestoneHistoryStore,
  detectItemDip,
  evaluateBuildDrift,
  normalizePriceToDivine,
  parseExchangeRateFromTradeResult,
  type BuildGoalSpec,
  type CharacterSnapshot,
  type MilestoneHistoryPoint
} from '../index.js';

function makeBowSnapshot(): CharacterSnapshot {
  return {
    game: 'poe2',
    snapshotId: '20261221-211512',
    generatedAt: '2026-12-21T13:15:12.000Z',
    accountName: '布萊恩#5012',
    character: { name: '丝翼零瓜', level: 86, className: 'Infiltrator', league: '瓦尔克拉斯征服者' },
    counts: { equipment: 17, skills: 11, treeJewels: 3 },
    equipment: [
      {
        itemKey: 'w1',
        slot: 'Weapon',
        locationKind: 'equipment',
        rarity: 'Unique',
        name: '希望之火',
        typeLine: '部族弓',
        baseType: '部族弓',
        ilvl: 81,
        corrupted: false,
        links: 0,
        sockets: null,
        socketCount: 2,
        socketedCount: 2,
        icon: null,
        modsText: ['火之化身'],
        rawModsText: ['火之化身']
      }
    ],
    skills: [
      {
        itemKey: 's1',
        slot: 'SkillSlots',
        name: '瓦斯之箭',
        typeLine: '瓦斯之箭',
        icon: null,
        support: false,
        level: 19,
        quality: null,
        corrupted: false,
        socketCount: 5,
        groupId: 's1',
        socketIndex: null,
        colour: null,
        groupColours: [],
        linkSize: 5,
        supports: []
      },
      {
        itemKey: 's2',
        slot: 'SkillSlots',
        name: '炽焰漩涡',
        typeLine: '炽焰漩涡',
        icon: null,
        support: false,
        level: 18,
        quality: null,
        corrupted: false,
        socketCount: 4,
        groupId: 's2',
        socketIndex: null,
        colour: null,
        groupColours: [],
        linkSize: 4,
        supports: []
      }
    ],
    jewels: [],
    passives: { nodeCount: 109, masteryEffectCount: null, treeJewelCount: 3 },
    warnings: []
  };
}

test('evaluateBuildDrift flags red BUILD_DRIFT_ARCHETYPE when trap goal meets bow character', () => {
  const snapshot = makeBowSnapshot();
  const staleTrapGoal: BuildGoalSpec = {
    id: 'poe2-siyilinggua',
    game: 'poe2',
    title: 'PoE2 潜行者陷阱开荒 · Fubgun 冰震直通流',
    characterName: '丝翼零瓜',
    mainSkill: '冻结陷阱',
    archetype: '潜行者（Infiltrator）· 冰震陷阱开荒',
    strategy: {
      budgetTier: '开荒',
      contentTarget: 'Act 6',
      craftPreference: 'self-craft',
      survivalVsDps: 'balanced'
    },
    upgradeRoadmap: [],
    reservedStash: [],
    mechanicsNotes: [],
    initialTodos: []
  };
  const gaps = evaluateBuildDrift(snapshot, staleTrapGoal);
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].code, 'BUILD_DRIFT_ARCHETYPE');
  assert.equal(gaps[0].severity, 'red');

  // Once synced to Gas Arrow Bow goal, zero drift warnings are emitted.
  const syncedGoal: BuildGoalSpec = {
    ...staleTrapGoal,
    title: 'PoE2 潜行者瓦斯之箭终局 · Fubgun 希望之火直通流',
    mainSkill: '瓦斯之箭',
    archetype: '潜行者（Infiltrator）· 瓦斯之箭弓'
  };
  assert.equal(evaluateBuildDrift(snapshot, syncedGoal).length, 0);
});

test('normalizePriceToDivine and parseExchangeRateFromTradeResult convert accurately without fabricating rates', () => {
  const rates = parseExchangeRateFromTradeResult(
    {
      game: 'poe2',
      league: '瓦尔克拉斯征服者',
      channel: 'currency_exchange',
      queryId: 'test',
      total: 2,
      returned: 2,
      tradeUrl: 'https://poecurrency.top/',
      currencyStats: [{ currency: 'exalted', count: 2, min: 375, median: 380, max: 385 }],
      listings: [],
      rateLimit: {} as any,
      warnings: [],
      notes: ['快照行情：神圣石 买一 385崇高石 / 卖一 375崇高石（1D≈378E）']
    },
    '神圣石'
  );
  assert.equal(rates.divineToExalted, 378);

  assert.equal(normalizePriceToDivine(12.5, '神圣石', { ...rates, source: 'poecurrency.top' }), 12.5);
  assert.equal(normalizePriceToDivine(189, '崇高石', { ...rates, source: 'poecurrency.top' }), 0.5);
  // Missing chaos rate must return null instead of guessing
  assert.equal(normalizePriceToDivine(20, '混沌石', { ...rates, source: 'poecurrency.top' }), null);
  assert.equal(
    normalizePriceToDivine(20, '混沌石', { ...rates, chaosToExalted: 18.9, source: 'poecurrency.top' }),
    1
  );
});

test('detectItemDip flags threshold and 7-day rolling drop alerts and MilestoneHistoryStore persists cleanly', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-copilot-milestones-'));
  try {
    const store = new MilestoneHistoryStore(dir);
    const t0 = Date.parse('2026-12-20T10:00:00.000Z');
    const makePt = (iso: string, voranaD: number, wealthD: number): MilestoneHistoryPoint => ({
      recordedAt: iso,
      snapshotId: 'snap-1',
      characterLevel: 86,
      exchangeRates: { divineToExalted: 380, source: 'poecurrency.top' },
      wealthDivine: wealthD,
      wealthRawText: `${wealthD}D`,
      milestones: [
        {
          milestoneId: 'm1-midgame',
          title: 'M1 · 中期毕业',
          totalCostDivine: voranaD,
          remainingCostDivine: voranaD,
          ownedCount: 0,
          totalCount: 1,
          quotedCount: 1,
          unquotedCount: 0,
          dipAlertCount: 0,
          items: [
            {
              itemId: 'vorana',
              name: '沃拉娜的围城',
              quantity: 1,
              owned: false,
              unitPriceDivine: voranaD,
              totalPriceDivine: voranaD,
              rawSummary: `神圣石 ${voranaD}D`,
              currency: 'divine',
              minRaw: voranaD,
              medianRaw: voranaD,
              totalListings: 2,
              tradeUrl: 'https://poecurrency.top/',
              fetchedAt: iso,
              source: 'live'
            }
          ]
        }
      ]
    });

    store.recordPoint('poe2', '丝翼零瓜', 'poe2-siyilinggua', makePt('2026-12-18T10:00:00.000Z', 14, 1.2));
    store.recordPoint('poe2', '丝翼零瓜', 'poe2-siyilinggua', makePt('2026-12-19T10:00:00.000Z', 13, 1.8));
    const prior = store.getHistory('poe2', '丝翼零瓜', 'poe2-siyilinggua');
    assert.equal(prior.length, 2);

    // Current price drops to 10D (-25.9% vs 13.5D avg, and <= alertMaxDivine 11D)
    const dip = detectItemDip({
      unitPriceDivine: 10,
      itemId: 'vorana',
      milestoneId: 'm1-midgame',
      priorPoints: prior,
      alertMaxDivine: 11,
      nowMs: t0
    });
    assert.equal(dip.dipAlert, true);
    assert.equal(dip.avg7dDivine, 13.5);
    assert.ok((dip.deltaVs7dPct ?? 0) <= -20);
    assert.match(dip.dipReason ?? '', /抄底预警线/);
    assert.match(dip.dipReason ?? '', /7 日均价/);

    // Validate BuildGoalSpecSchema accepts milestones[] cleanly
    const parsedGoal = BuildGoalSpecSchema.parse({
      id: 'poe2-siyilinggua',
      game: 'poe2',
      title: 'Test',
      characterName: '丝翼零瓜',
      archetype: 'Gas Arrow',
      strategy: {
        budgetTier: 'mid',
        contentTarget: 'T15',
        craftPreference: 'buy',
        survivalVsDps: 'balanced'
      },
      milestones: [
        {
          id: 'm1-midgame',
          title: 'M1 · 中期毕业',
          minLevel: 85,
          requirements: ['Lv85+', '总精魂 ≥ 150'],
          items: [
            {
              id: 'vorana',
              name: '沃拉娜的围城',
              alertMaxDivine: 10,
              query: { term: '沃拉娜的围城' }
            }
          ]
        }
      ]
    });
    assert.equal(parsedGoal.milestones.length, 1);
    assert.equal(parsedGoal.milestones[0].items[0].alertMaxDivine, 10);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSlotUpgradeAdvice,
  diagnoseBuild,
  scoreAndRankTradeCandidates,
  type BuildGoalSpec,
  type CharacterSnapshot,
  type TradeSearchResult
} from '../index.js';

function makePoe2TrapSnapshot(): CharacterSnapshot {
  return {
    game: 'poe2',
    snapshotId: '20261219-112754',
    generatedAt: '2026-12-19T03:27:54.044Z',
    accountName: 'test#0001',
    character: {
      name: '丝翼零瓜',
      level: 63,
      className: 'Infiltrator',
      league: '瓦尔克拉斯征服者'
    },
    counts: { equipment: 10, skills: 8, treeJewels: 0, passiveNodes: 94 },
    equipment: [
      {
        itemKey: 'w1',
        slot: 'Weapon',
        locationKind: 'equipment',
        rarity: 'Rare',
        name: '剧痛 工具',
        typeLine: '套索陷阱',
        baseType: '套索陷阱',
        ilvl: 46,
        corrupted: false,
        links: 0,
        sockets: null,
        socketCount: 2,
        socketedCount: 2,
        icon: null,
        modsText: ['诱捕击中的目标', '物理伤害提高 110%', '属性需求降低 20%', '暴击率提高 36%', '附加 15 - 25 冰霜伤害'],
        rawModsText: []
      },
      {
        itemKey: 'b1',
        slot: 'Belt',
        locationKind: 'equipment',
        rarity: 'Rare',
        name: '日象 护环',
        typeLine: '加长腰带',
        baseType: '加长腰带',
        ilvl: 57,
        corrupted: false,
        links: 0,
        sockets: null,
        socketCount: 0,
        socketedCount: 0,
        icon: null,
        modsText: ['具有 2 个咒符位', '+122 生命上限', '药剂生命回复速度提高 28%'],
        rawModsText: []
      },
      {
        itemKey: 'r1',
        slot: 'Ring',
        locationKind: 'equipment',
        rarity: 'Rare',
        name: '兽语 之旋',
        typeLine: '翡翠戒指',
        baseType: '翡翠戒指',
        ilvl: 69,
        corrupted: false,
        links: 0,
        sockets: null,
        socketCount: 0,
        socketedCount: 0,
        icon: null,
        modsText: ['+130 命中值', '攻击附加 9 - 17 物理伤害', '攻击附加 11 - 26 基础火焰伤害', '+23 敏捷'],
        rawModsText: []
      },
      {
        itemKey: 'r2',
        slot: 'Ring2',
        locationKind: 'equipment',
        rarity: 'Rare',
        name: '嵌合 灵指',
        typeLine: '潜能之戒',
        baseType: '潜能之戒',
        ilvl: 72,
        corrupted: false,
        links: 0,
        sockets: null,
        socketCount: 0,
        socketedCount: 0,
        icon: null,
        modsText: ['获得 1 个额外技能栏位', '攻击附加 6 - 10 物理伤害', '+40 魔力上限'],
        rawModsText: []
      },
      {
        itemKey: 'a1',
        slot: 'Amulet',
        locationKind: 'equipment',
        rarity: 'Rare',
        name: '祸害 圣符',
        typeLine: '月影项链',
        baseType: '月影项链',
        ilvl: 23,
        corrupted: false,
        links: 0,
        sockets: null,
        socketCount: 0,
        socketedCount: 0,
        icon: null,
        modsText: ['+23 能量护盾上限', '+2 所有陷阱技能等级', '+38 生命上限', '冰霜抗性 +8%'],
        rawModsText: []
      },
      {
        itemKey: 'bo1',
        slot: 'Boots',
        locationKind: 'equipment',
        rarity: 'Rare',
        name: '天启 行靴',
        typeLine: '织履绑腿',
        baseType: '织履绑腿',
        ilvl: 51,
        corrupted: false,
        links: 0,
        sockets: null,
        socketCount: 1,
        socketedCount: 1,
        icon: null,
        modsText: ['移动速度提高 25%', '闪电抗性 +25%', '混沌抗性 +12%', '+20 生命上限'],
        rawModsText: []
      }
    ],
    skills: [
      {
        itemKey: 's1',
        slot: 'SkillSlots',
        name: '冻结陷阱',
        typeLine: '冻结陷阱',
        icon: null,
        support: false,
        level: 13,
        quality: 5,
        corrupted: false,
        socketCount: 4,
        groupId: 's1',
        socketIndex: null,
        colour: null,
        groupColours: ['W', 'W', 'W', 'W'],
        linkSize: 4,
        supports: []
      }
    ],
    jewels: [],
    passives: { nodeCount: 94, masteryEffectCount: 0, treeJewelCount: 0, weaponSet1Count: 0, weaponSet2Count: 6 },
    warnings: []
  };
}

function makePoe2Goal(): BuildGoalSpec {
  return {
    id: 'poe2-siyilinggua',
    game: 'poe2',
    title: '潜行者冰冻震荡陷阱',
    characterName: '丝翼零瓜',
    league: '瓦尔克拉斯征服者',
    mainSkill: '冻结陷阱',
    archetype: 'Infiltrator 冰冻震荡陷阱',
    strategy: {
      budgetTier: '开荒过渡',
      contentTarget: 'Act 5 → 异界',
      craftPreference: 'hybrid',
      survivalVsDps: 'balanced'
    },
    upgradeRoadmap: [],
    reservedStash: [],
    mechanicsNotes: [],
    initialTodos: []
  };
}

test('buildSlotUpgradeAdvice diagnoses PoE2 trap weapon + negative fire/cold resists accurately', () => {
  const snapshot = makePoe2TrapSnapshot();
  const goal = makePoe2Goal();
  const report = diagnoseBuild(snapshot, goal, null);

  const slots = buildSlotUpgradeAdvice({
    snapshot,
    goal,
    report,
    poe2Wealth: { divine: 1, exalted: 69, yesterdayDivine: 0, yesterdayExalted: 31 },
    poe2KeyData: {
      life: 1760,
      mana: 594,
      spirit: 100,
      rarity: 0,
      movementVelocity: 120,
      evasion: 1907,
      evasionRate: 30,
      resistances: { fire: -10, cold: -2, lightning: 75, chaos: 12 },
      attributes: { strength: 57, dexterity: 102, intelligence: 85 },
      damageIncrease: 0,
      skills: []
    }
  });

  // Two-hand trap with no Offhand should skip Offhand
  assert.equal(slots.some((s) => s.slot === 'Offhand'), false);

  const weapon = slots.find((s) => s.slot === 'Weapon')!;
  assert.equal(weapon.archetype, 'trap');
  assert.equal(weapon.priority, 'P0');
  assert.equal(weapon.tradeQuery.category, 'weapon.trap');
  assert.ok((weapon.altTradeQueries?.length ?? 0) >= 1, 'weapon should provide alternate trap-level strategy');
  assert.ok(weapon.recommendedBases.some((b) => b.includes('发条陷阱')));

  const belt = slots.find((s) => s.slot === 'Belt')!;
  assert.equal(belt.priority, 'P0');
  assert.ok(belt.mustAffixes.some((a) => a.statText === '火焰抗性'), 'belt should prioritize Fire Res (-10%)');
  assert.equal(
    belt.mustAffixes.some((a) => a.statText === '闪电抗性'),
    false,
    'belt should NOT ask for capped Lightning Res (75%)'
  );

  const ring1 = slots.find((s) => s.slot === 'Ring')!;
  assert.equal(ring1.priority, 'P0');
  assert.equal(ring1.tradeQuery.type, '红玉戒指');
  assert.equal(ring1.altTradeQueries?.[0]?.type, '蓝玉戒指');
  assert.equal(ring1.tradeQuery.ilvl?.max, 66, 'Lv63 jewelry should auto-cap ilvl <= 66');

  const boots = slots.find((s) => s.slot === 'Boots')!;
  assert.equal(boots.tradeQuery.ilvl?.max, 64, 'Lv63 armour should auto-cap ilvl <= 64');

  const ring2 = slots.find((s) => s.slot === 'Ring2')!;
  assert.equal(ring2.priority, 'P2', 'Unset Ring should be deferred so user does not lose a skill slot');
  assert.ok(ring2.avoidNotes.some((n) => n.includes('潜能之戒')));

  const amulet = slots.find((s) => s.slot === 'Amulet')!;
  assert.equal(amulet.priority, 'keep', '+2 trap skill amulet should be kept');
});

test('scoreAndRankTradeCandidates disqualifies corrupted items and ranks high-value dual-phys trap #1', () => {
  const snapshot = makePoe2TrapSnapshot();
  const goal = makePoe2Goal();
  const report = diagnoseBuild(snapshot, goal, null);
  const slots = buildSlotUpgradeAdvice({
    snapshot,
    goal,
    report,
    poe2Wealth: { divine: 1, exalted: 69, yesterdayDivine: 0, yesterdayExalted: 31 }
  });
  const weaponAdvice = slots.find((s) => s.slot === 'Weapon')!;

  const mockSearch: TradeSearchResult = {
    game: 'poe2',
    league: '瓦尔克拉斯征服者',
    queryId: 'test-q1',
    total: 3,
    returned: 3,
    tradeUrl: 'https://poe.game.qq.com/trade2/search/test',
    currencyStats: [{ currency: '崇高石', count: 3, min: 3, median: 16, max: 20 }],
    rateLimit: {
      inFlight: false,
      queueLength: 0,
      minIntervalMs: 1800,
      nextAvailableAt: null,
      cooldownRemainingMs: 0,
      lastError: null
    },
    warnings: [],
    listings: [
      {
        listingId: 'corrupted-trap',
        game: 'poe2',
        indexedAt: '2天前',
        price: { amount: 20, currency: '崇高石', type: '~b/o' },
        seller: { account: 'sellerA', online: true, status: null },
        item: {
          rarity: 'Rare',
          name: '心灵 道具',
          typeLine: '导管陷阱',
          baseType: '导管陷阱',
          ilvl: 56,
          corrupted: true,
          modsCn: ['物理伤害提高 105%', '+2 所有陷阱技能等级']
        },
        whisper: null
      },
      {
        listingId: 'clockwork-3e',
        game: 'poe2',
        indexedAt: '10小时前',
        price: { amount: 3, currency: '崇高石', type: '~b/o' },
        seller: { account: 'Mr白小飞', online: true, status: null },
        item: {
          rarity: 'Rare',
          name: '劲风 仪器',
          typeLine: '发条陷阱',
          baseType: '发条陷阱',
          ilvl: 57,
          corrupted: false,
          implicitMods: ['陷阱投掷技能 +1 冷却时间次数'],
          explicitMods: ['物理伤害提高 84%', '附加 24 - 35 物理伤害', '投掷陷阱冷却回复速度提高 17%'],
          modsCn: []
        },
        whisper: null
      },
      {
        listingId: 'snare-15e',
        game: 'poe2',
        indexedAt: '3天前',
        price: { amount: 15, currency: '崇高石', type: '~b/o' },
        seller: { account: 'sellerC', online: true, status: null },
        item: {
          rarity: 'Rare',
          name: '旧货',
          typeLine: '套索陷阱',
          baseType: '套索陷阱',
          ilvl: 72,
          corrupted: false,
          implicitMods: ['诱捕击中的目标'],
          explicitMods: ['物理伤害提高 85%', '附加 10 - 14 物理伤害'],
          modsCn: []
        },
        whisper: null
      }
    ]
  };

  const scout = scoreAndRankTradeCandidates({
    advice: weaponAdvice,
    searchResult: mockSearch,
    queryUsed: weaponAdvice.tradeQuery,
    characterLevel: 63,
    topK: 3
  });

  assert.equal(scout.eliminated.some((e) => e.reason.includes('已腐化')), true);
  assert.equal(scout.topCandidates[0].listing.listingId, 'clockwork-3e');
  assert.ok(scout.topCandidates[0].matchedAffixes.some((m) => m.includes('发条')));
  const snare = scout.topCandidates.find((c) => c.listing.listingId === 'snare-15e');
  assert.ok(snare?.warnings.some((w) => w.includes('需求等级 ≤ 63')));
});

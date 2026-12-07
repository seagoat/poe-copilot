import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AnnotationStore,
  cleanPoeMarkup,
  diagnoseBuild,
  extractMcpPayload,
  formatShortPrice,
  loadGoalsFromDir,
  normalizeAppraisalResult,
  normalizeCharacterSnapshot,
  normalizeTradeSearchResult,
  renderShareableReportHtml,
  selectGoalForCharacter,
  TodoStore,
  TreeScanStore,
  extractXmlTreeSignature
} from '../index.js';

const GOALS_DIR = path.resolve(import.meta.dirname, '../../../../goals');

test('extractMcpPayload prefers structuredContent and falls back to text JSON', () => {
  const res1 = extractMcpPayload<{ ok: boolean }>({
    structuredContent: { ok: true },
    content: [{ type: 'text', text: '{"ok":false}' }]
  });
  assert.equal(res1.ok, true);
  assert.equal(res1.source, 'structuredContent');
  assert.deepEqual(res1.data, { ok: true });

  const res2 = extractMcpPayload<{ game: string }>({
    content: [{ type: 'text', text: '{"game":"poe1"}' }]
  });
  assert.equal(res2.ok, true);
  assert.equal(res2.source, 'textJson');
  assert.deepEqual(res2.data, { game: 'poe1' });

  const errRate = extractMcpPayload({
    isError: true,
    content: [{ type: 'text', text: 'HTTP 429 rate limited, retry after 5s' }]
  });
  assert.equal(errRate.ok, false);
  assert.equal(errRate.error?.code, 'RATE_LIMITED');
  assert.equal(errRate.error?.retryable, true);
  assert.equal(errRate.error?.retryAfterMs, 5000);
});

test('cleanPoeMarkup strips PoE1 and PoE2 rich brackets cleanly', () => {
  assert.equal(cleanPoeMarkup('[Resistances|火焰抗性] +27%'), '火焰抗性 +27%');
  assert.equal(
    cleanPoeMarkup('镶嵌的宝石被 29 级 [SupportAddedChaosDamage::29|附加混沌伤害（辅）] 辅助'),
    '镶嵌的宝石被 29 级 附加混沌伤害（辅） 辅助'
  );
});

test('diagnoseBuild accurately flags S31 sigua gaps and resolves when fixed', () => {
  const goals = loadGoalsFromDir(GOALS_DIR);
  const siguaGoal = selectGoalForCharacter(goals, 'poe1', '叁翼丝瓜');
  assert.equal(siguaGoal.id, 's31-praw-sigua');

  const snapshot = normalizeCharacterSnapshot(
    {
      game: 'poe1',
      snapshotId: '20261203-001919',
      generatedAt: '2026-12-03T00:19:40+08:00',
      character: { name: '叁翼丝瓜', level: 94, class: 'Necromancer', league: 'S31赛季' },
      counts: { equipment: 17, treeJewels: 7, passiveNodes: 116 },
      equipment: [
        {
          slot: 'Ring2',
          itemKey: 'ring2',
          name: '灾病 指套',
          typeLine: '骨环',
          rarity: 'rare',
          ilvl: 68,
          modsText: ['+112 最大生命', '+16% 冰霜与闪电抗性']
        },
        {
          slot: 'Gloves',
          itemKey: 'gloves',
          name: '精魂 护指套',
          typeLine: '瓦尔护手',
          rarity: 'rare',
          ilvl: 84,
          modsText: ['+82 护甲', '+44% 火焰抗性', '+39% 冰霜抗性', '+38% 闪电抗性']
        },
        {
          slot: 'Boots',
          itemKey: 'boots',
          name: '魔像 踪迹',
          typeLine: '巨灵胫甲',
          rarity: 'rare',
          ilvl: 71,
          modsText: ['生命再生速度提高 7%', '+6% 混沌抗性', '+119 最大生命', '+21% 混沌抗性', '+15% 火焰与混沌抗性']
        },
        {
          slot: 'Helm',
          itemKey: 'helm',
          name: '冷酷 桂冠',
          typeLine: '全罩战盔',
          rarity: 'rare',
          ilvl: 77,
          modsText: ['受到击中物理伤害的 6% 视作火焰伤害', '召唤生物的移动速度加快 14%', '所有召唤生物主动技能石等级 +2']
        },
        {
          slot: 'Flask',
          itemKey: 'f1',
          name: '',
          typeLine: '鞭笞的犰狳之石英药剂',
          rarity: 'magic',
          modsText: ['充能全满时自动使用', '生效期间，护甲提高 57%']
        },
        {
          slot: 'Flask',
          itemKey: 'f2',
          name: '',
          typeLine: '违规者的麻鹬之坚岩药剂',
          rarity: 'magic',
          modsText: ['充能全满时自动使用', '生效期间，你受到的诅咒效果降低 52%']
        },
        {
          slot: 'Flask',
          itemKey: 'f3',
          name: '',
          typeLine: '沸腾的封闭之永恒生命药剂',
          rarity: 'magic',
          modsText: ['立即回复', '在流血时使用可以在接下来 7 秒免疫流血']
        }
      ],
      gems: [
        { slot: 'BodyArmour', name: '释出（辅）', typeLine: '释出（辅）', support: true, level: 20, quality: 0 },
        { slot: 'BodyArmour', name: '虚空操纵（辅）', typeLine: '虚空操纵（辅）', support: true, level: 20, quality: 8 },
        { slot: 'Helm', name: '装甲奉献', typeLine: '装甲奉献', support: false, level: 20, quality: 0 }
      ],
      passives: { nodeCount: 116, masteryEffectCount: 5, treeJewelCount: 7 }
    },
    'poe1'
  );

  const report = diagnoseBuild(snapshot, siguaGoal);
  const gapCodes = new Map(report.gaps.map((g) => [g.code, g.severity]));

  assert.equal(gapCodes.get('RES_COLD_DEFICIT'), 'red');
  assert.equal(gapCodes.get('RES_LIGHTNING_DEFICIT'), 'red');
  assert.equal(gapCodes.get('RES_CHAOS_DEFICIT'), 'red');
  assert.equal(gapCodes.get('SLOT_RING2-CATALYST'), 'red');
  assert.equal(gapCodes.get('SLOT_GLOVES-ELDRITCH'), 'red');
  assert.equal(gapCodes.get('SLOT_BOOTS-CHAOS-IMPLICIT'), 'red');
  assert.equal(gapCodes.get('SLOT_HELM-DESPAIR-IMPLICIT'), 'yellow');
  assert.equal(gapCodes.get('GEM_SUPPORT_QUALITY'), 'yellow');
  assert.equal(gapCodes.get('GEM_ACTIVE_QUALITY'), 'yellow');
  assert.equal(gapCodes.get('FLASK_SUFFIX_CLEAN'), 'green');

  // Verify TodoStore seeding + re-verification
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-copilot-test-'));
  try {
    const store = new TodoStore(tmpDir);
    const seeded = store.ensureSeeded(siguaGoal, snapshot.snapshotId);
    assert.ok(seeded.length >= 5);
    const toggled = store.toggle(seeded[0].id, 'done', snapshot.snapshotId);
    assert.equal(toggled?.status, 'done');

    // Simulate fixing the ring2 catalyst (+19%)
    snapshot.equipment[0].modsText = ['+112 最大生命', '+19% 冰霜与闪电抗性'];
    const fixedReport = diagnoseBuild(snapshot, siguaGoal);
    const reverified = store.reverifyAgainstReport(fixedReport);
    const ringTodo = reverified.find((t) => t.id === 'sigua-ring2-catalyst');
    assert.equal(ringTodo?.autoStatus, 'gap_resolved');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('diagnoseBuild normalizes and checks PoE2 WeGame snapshot', () => {
  const goals = loadGoalsFromDir(GOALS_DIR);
  const poe2Goal = selectGoalForCharacter(goals, 'poe2', '黄瓜不');
  assert.equal(poe2Goal.id, 'poe2-huangguabu');

  const snapshot = normalizeCharacterSnapshot(
    {
      game: 'poe2',
      snapshotId: '20261203-115521-2',
      character: { name: '黄瓜不', level: 98, className: 'Gemling Legionnaire', league: '周年庆巅峰挑战' },
      counts: { equipment: 2, skills: 2, treeJewels: 0, talentNodes: 107 },
      equipment: [
        {
          slot: 'Gloves',
          itemKey: 'g1',
          name: '灵魂 护掌',
          typeLine: '符文巨型护手',
          rarity: 'Rare',
          socketCount: 2,
          socketedCount: 2,
          modsText: ['[Resistances|火焰抗性] +27%', '[Resistances|闪电抗性] +44%', '[Resistances|冰霜抗性] +31%']
        },
        {
          slot: 'Weapon',
          itemKey: 'w1',
          name: '海怪 星核',
          typeLine: '摧城弩',
          rarity: 'Rare',
          socketCount: 4,
          socketedCount: 3,
          modsText: ['+72 [Spirit|精魂]']
        }
      ],
      skills: [
        { itemKey: 's1', name: '黏油榴弹', typeLine: '黏油榴弹', support: false, level: 17, socketCount: 5 },
        { itemKey: 's2', name: '龙卷旋风', typeLine: '龙卷旋风', support: false, level: 19, socketCount: 5 }
      ],
      talents: { nodeCount: 107, weaponSet1Count: 23, weaponSet2Count: 24 },
      profile: { totalTalentCount: 130, assignedTalentCount: 106 }
    },
    'poe2'
  );

  const report = diagnoseBuild(snapshot, poe2Goal);
  const codes = new Set(report.gaps.map((g) => g.code));
  assert.ok(codes.has('POE2_EMPTY_AUGMENT_SOCKETS'));
  assert.ok(codes.has('POE2_LOW_SKILL_LEVEL'));
  assert.ok(codes.has('POE2_UNASSIGNED_TALENTS'));
  assert.equal(snapshot.equipment[0].modsText[0], '火焰抗性 +27%');
});

test('normalizeTradeSearchResult and normalizeAppraisalResult compute per-currency stats', () => {
  const rl = {
    inFlight: false,
    queueLength: 0,
    minIntervalMs: 1800,
    nextAvailableAt: null,
    cooldownRemainingMs: 0,
    lastError: null
  };
  const trade = normalizeTradeSearchResult(
    {
      game: 'poe1',
      league: 'S31赛季',
      total: 2,
      listings: [
        { id: 'a', price: { amount: 5, currency: 'divine', type: '~price' }, item: { name: '无常法袍', typeLine: '华丽链甲', rarity: 'unique' } },
        { id: 'b', price: { amount: 6, currency: 'divine', type: '~price' }, item: { name: '无常法袍', typeLine: '华丽链甲', rarity: 'unique' } }
      ]
    },
    'poe1',
    rl
  );
  assert.equal(trade.currencyStats.length, 1);
  assert.equal(trade.currencyStats[0].currency, 'divine');
  assert.equal(trade.currencyStats[0].median, 5.5);

  const appraisal = normalizeAppraisalResult(
    {
      snapshotId: '20261203-001919',
      league: 'S31赛季',
      target: { slot: 'Ring2', name: '灾病 指套', baseType: '骨环', ilvl: 68 },
      effectiveMods: [
        { id: 'explicit.stat_1', text: '+112 最大生命', value: 112 },
        { id: 'explicit.stat_2', text: '召唤生物的攻击和施法速度加快 #%', value: 13 }
      ],
      baseOnly: false,
      comparableCount: 8,
      looseCount: 14,
      pool: { base: '骨环', count: 100, total: 500, cached: true },
      estimate: {
        price: 48,
        currency: 'chaos',
        classification: 'depth',
        label: '有深度：按最低密集档给价',
        range: [30, 500],
        looseFloor: { price: 20, currency: 'chaos' },
        snipe: false
      }
    },
    rl
  );
  assert.equal(appraisal.estimate.price, 48);
  assert.equal(appraisal.estimate.looseFloor, '20 chaos');
  assert.equal(appraisal.effectiveMods[0], '+112 最大生命');
  assert.equal(appraisal.effectiveMods[1], '召唤生物的攻击和施法速度加快 #% [13]');
  assert.equal(appraisal.pool.cached, true);
});

test('AnnotationStore persists 4-state tags and syncs appraisal valuations', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-copilot-ann-'));
  try {
    const store = new AnnotationStore(tmpDir);
    const saved = store.upsert({
      itemKey: 'item-useful-base',
      game: 'poe1',
      status: 'useful',
      build: { role: 'craft_base', reason: '82 召集法杖底子', updatedAt: new Date().toISOString() }
    });
    assert.equal(saved.status, 'useful');

    // High-price appraisal on unevaluated item auto-promotes to high_price
    const rl = {
      inFlight: false,
      queueLength: 0,
      minIntervalMs: 1800,
      nextAvailableAt: null,
      cooldownRemainingMs: 0,
      lastError: null
    };
    const highAppraisal = normalizeAppraisalResult(
      {
        snapshotId: '20261203-001919',
        league: 'S31赛季',
        target: { itemKey: 'item-sell', baseType: '瓦尔护手', ilvl: 84 },
        comparableCount: 5,
        estimate: { price: 3, currency: 'divine', label: '3 divine', range: [2.5, 4], snipe: false }
      },
      rl,
      'poe1'
    );
    const annHigh = store.recordAppraisal(highAppraisal);
    assert.equal(annHigh?.status, 'high_price');
    assert.equal(formatShortPrice(annHigh?.market), '3D');

    // High-price appraisal on already-useful item keeps 'useful' AND attaches market valuation
    const usefulAppraisal = normalizeAppraisalResult(
      {
        snapshotId: '20261203-001919',
        league: 'S31赛季',
        target: { itemKey: 'item-useful-base', baseType: '召集法杖', ilvl: 82 },
        comparableCount: 4,
        estimate: { price: 2, currency: 'divine', label: '2 divine', range: [1.5, 3], snipe: false }
      },
      rl,
      'poe1'
    );
    const annUseful = store.recordAppraisal(usefulAppraisal);
    assert.equal(annUseful?.status, 'useful');
    assert.equal(formatShortPrice(annUseful?.market), '2D');

    // Low-price liquid appraisal marks useless
    const cheapAppraisal = normalizeAppraisalResult(
      {
        snapshotId: '20261203-001919',
        league: 'S31赛季',
        target: { itemKey: 'item-junk', baseType: '蓝玉戒指', ilvl: 72 },
        comparableCount: 6,
        estimate: { price: 3, currency: 'chaos', label: '3 chaos', range: [1, 5], snipe: false }
      },
      rl,
      'poe1'
    );
    const annJunk = store.recordAppraisal(cheapAppraisal);
    assert.equal(annJunk?.status, 'useless');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TreeScanStore detects initial, cached, level_up, and tree_changed triggers accurately', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-copilot-tree-'));
  try {
    const xmlFile = path.join(tmpDir, 'test.xml');
    fs.writeFileSync(
      xmlFile,
      '<PathOfBuilding><Tree activeSpec="1"><Spec nodes="300,100,200" masteryEffects="{10,1},{20,2}"/></Tree></PathOfBuilding>',
      'utf8'
    );
    const sig1 = extractXmlTreeSignature(xmlFile);
    assert.ok(sig1 && sig1.length === 40);

    // Same nodes in different order produce identical signature
    fs.writeFileSync(
      xmlFile,
      '<PathOfBuilding><Tree activeSpec="1"><Spec nodes="100,200,300" masteryEffects="{20,2},{10,1}"/></Tree></PathOfBuilding>',
      'utf8'
    );
    assert.equal(extractXmlTreeSignature(xmlFile), sig1);

    const store = new TreeScanStore(tmpDir);
    const t0 = store.detectTrigger({
      game: 'poe1',
      characterName: '叁翼丝瓜',
      characterLevel: 94,
      treeSignature: sig1!,
      sortBy: 'survival',
      maxDist: 4
    });
    assert.equal(t0?.reason, 'initial');

    store.save({
      game: 'poe1',
      characterName: '叁翼丝瓜',
      snapshotId: '20261204-210613',
      characterLevel: 94,
      treeSignature: sig1!,
      sortBy: 'survival',
      maxDist: 4,
      triggerReason: 'initial',
      scan: {
        game: 'poe1',
        pobVersion: '2.60',
        buildName: 'sigua',
        xmlPath: xmlFile,
        characterLevel: 94,
        treeMeta: { allocatedCount: 117, treeSignature: sig1!, evaluatedCount: 40 },
        sortBy: 'survival',
        maxDist: 4,
        before: {} as never,
        topAddNodes: [],
        topMasteries: [],
        utilityMasteries: [],
        nearbySockets: [],
        lowValueAllocated: [],
        calcMs: 250
      }
    });

    // Identical state -> cached (null trigger)
    assert.equal(
      store.detectTrigger({
        game: 'poe1',
        characterName: '叁翼丝瓜',
        characterLevel: 94,
        treeSignature: sig1!,
        sortBy: 'survival',
        maxDist: 4
      }),
      null
    );

    // Level up -> level_up trigger
    const tLevel = store.detectTrigger({
      game: 'poe1',
      characterName: '叁翼丝瓜',
      characterLevel: 95,
      treeSignature: sig1!,
      sortBy: 'survival',
      maxDist: 4
    });
    assert.equal(tLevel?.reason, 'level_up');
    assert.equal(tLevel?.previousLevel, 94);

    // Tree change at same level -> tree_changed trigger
    const tTree = store.detectTrigger({
      game: 'poe1',
      characterName: '叁翼丝瓜',
      characterLevel: 94,
      treeSignature: 'different-sig',
      sortBy: 'survival',
      maxDist: 4
    });
    assert.equal(tTree?.reason, 'tree_changed');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('selectGoalForCharacter never binds another character goal to an unknown character', () => {
  const goals = loadGoalsFromDir(GOALS_DIR);
  const picked = selectGoalForCharacter(goals, 'poe1', '全新小号角色');
  assert.equal(picked.id, 'poe1-default');
  assert.equal(picked.characterName, '全新小号角色');
});

test('renderShareableReportHtml produces self-contained sanitized HTML', () => {
  const goals = loadGoalsFromDir(GOALS_DIR);
  const goal = selectGoalForCharacter(goals, 'poe1', '君不见风起云涌');
  const snapshot = normalizeCharacterSnapshot(
    {
      game: 'poe1',
      snapshotId: '20261207-133846',
      accountName: 'PowerOWM#0380',
      character: { name: '君不见风起云涌', level: 92, className: 'Hierophant', league: 'S31赛季' },
      equipment: [
        {
          slot: 'BodyArmour',
          itemKey: 'b1',
          name: '祖灵之约',
          typeLine: '蛛丝之袍',
          rarity: 'Unique',
          links: 6,
          modsText: ['法术伤害提高 25%']
        }
      ],
      gems: [{ slot: 'BodyArmour', name: '抗拒之裂风雷球', typeLine: '抗拒之裂风雷球', support: false, level: 20, quality: 20 }],
      passives: { nodeCount: 122, treeJewelCount: 3 }
    },
    'poe1'
  );
  const report = diagnoseBuild(snapshot, goal);
  const html = renderShareableReportHtml({
    game: 'poe1',
    context: {
      game: 'poe1',
      accountName: 'PowerOWM#0380',
      characterName: '君不见风起云涌',
      league: 'S31赛季',
      snapshotId: '20261207-133846',
      goalId: goal.id,
      pobXmlPath: null,
      acquisitionMode: 'poe1_session_or_bundle'
    },
    contextWarnings: [],
    availableGoals: [],
    activeGoal: goal,
    snapshot,
    report,
    todos: [],
    annotations: {},
    upstream: {
      characterMcp: { connected: true, poe1Latest: '20261207-133846', poe2Latest: null },
      tradeMcp: {
        connected: true,
        poe1League: 'S31赛季',
        poe2League: null,
        sessionPresent: true,
        rateLimit: { inFlight: false, queueLength: 0, minIntervalMs: 1800, nextAvailableAt: null, cooldownRemainingMs: 0, lastError: null }
      },
      appraisalMcp: { connected: true, poe1Only: true, snapshotId: null, league: null, itemCount: null }
    }
  });
  assert.ok(html.startsWith('<!doctype html>'));
  assert.ok(html.includes('君不见风起云涌'));
  assert.ok(html.includes('祖灵之约'));
  assert.ok(html.includes('抗拒之裂风雷球'));
  assert.ok(!html.includes('POESESSID'));
});

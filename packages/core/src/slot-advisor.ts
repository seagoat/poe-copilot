import type {
  BuildGoalSpec,
  CharacterSnapshot,
  CopilotDashboardState,
  DiagnosticReport,
  GameId,
  NormalizedItem,
  SlotAffixRecommendation,
  SlotScoutCandidate,
  SlotScoutEliminated,
  SlotScoutResult,
  SlotUpgradeAdvice,
  SlotUpgradePriority,
  TradeListing,
  TradeQueryHint,
  TradeSearchResult,
  WealthSummary
} from './types.js';

type BuildArchetype = 'trap' | 'minion' | 'spell' | 'attack';
type DefenceFlavor = 'es' | 'evasion' | 'armour' | 'ev_es' | 'hybrid';
type ResistElement = 'fire' | 'cold' | 'lightning' | 'chaos';

interface ResistDeficit {
  element: ResistElement;
  label: string;
  statText: string;
  current: number;
  cap: number;
  deficit: number;
}

interface ParsedItemFacts {
  life: number;
  es: number;
  moveSpeed: number;
  fireRes: number;
  coldRes: number;
  lightningRes: number;
  chaosRes: number;
  totalEleRes: number;
  physPct: number;
  hasFlatPhys: boolean;
  flatPhysAvg: number;
  hasFlatEle: boolean;
  skillLevelBonus: number;
  trapLevelBonus: number;
  minionLevelBonus: number;
  spellLevelBonus: number;
  spirit: number;
  cooldownRecovery: number;
  hasAttackFlat: boolean;
  hasCrit: boolean;
  hasAttackSpeed: boolean;
  hasCastSpeed: boolean;
  hasUnsetSlot: boolean;
  emptySockets: number;
  isUnique: boolean;
}

interface BudgetProfile {
  currency: 'exalted' | 'chaos' | 'divine';
  currencyCn: string;
  weaponMax: number;
  armourMax: number;
  jewelryMax: number;
  tierLabel: string;
}

export interface BuildSlotAdviceInput {
  snapshot: CharacterSnapshot;
  goal: BuildGoalSpec;
  report: DiagnosticReport;
  wealth?: WealthSummary | null;
  poe2Wealth?: CopilotDashboardState['poe2Wealth'];
  poe2KeyData?: CopilotDashboardState['poe2KeyData'];
}

const SLOT_ORDER = [
  'Weapon',
  'Offhand',
  'Helm',
  'BodyArmour',
  'Gloves',
  'Boots',
  'Amulet',
  'Ring',
  'Ring2',
  'Belt'
] as const;

const SLOT_LABELS_CN: Record<string, string> = {
  Weapon: '主武器',
  Offhand: '副手',
  Helm: '头盔',
  BodyArmour: '胸甲',
  Gloves: '手套',
  Boots: '鞋子',
  Amulet: '项链',
  Ring: '戒指 1',
  Ring2: '戒指 2',
  Belt: '腰带'
};

const RESIST_META: Record<ResistElement, { label: string; statText: string; poe2RingBase?: string }> = {
  fire: { label: '火焰抗性', statText: '火焰抗性', poe2RingBase: '红玉戒指' },
  cold: { label: '冰霜抗性', statText: '冰霜抗性', poe2RingBase: '蓝玉戒指' },
  lightning: { label: '闪电抗性', statText: '闪电抗性', poe2RingBase: '黄玉戒指' },
  chaos: { label: '混沌抗性', statText: '混沌抗性', poe2RingBase: '紫晶戒指' }
};

function parseItemFacts(item: NormalizedItem | null): ParsedItemFacts {
  const facts: ParsedItemFacts = {
    life: 0,
    es: 0,
    moveSpeed: 0,
    fireRes: 0,
    coldRes: 0,
    lightningRes: 0,
    chaosRes: 0,
    totalEleRes: 0,
    physPct: 0,
    hasFlatPhys: false,
    flatPhysAvg: 0,
    hasFlatEle: false,
    skillLevelBonus: 0,
    trapLevelBonus: 0,
    minionLevelBonus: 0,
    spellLevelBonus: 0,
    spirit: 0,
    cooldownRecovery: 0,
    hasAttackFlat: false,
    hasCrit: false,
    hasAttackSpeed: false,
    hasCastSpeed: false,
    hasUnsetSlot: false,
    emptySockets: 0,
    isUnique: false
  };
  if (!item) return facts;

  facts.isUnique = /unique|传奇/i.test(item.rarity);
  if ((item.socketCount ?? 0) > (item.socketedCount ?? 0)) {
    facts.emptySockets = (item.socketCount ?? 0) - (item.socketedCount ?? 0);
  }
  if (/潜能之戒|Unset Ring/i.test(`${item.typeLine} ${item.baseType}`)) {
    facts.hasUnsetSlot = true;
  }

  for (const rawMod of item.modsText) {
    // Strip Shaman-only bonded rune preview lines so non-Shaman items aren't miscounted
    const mod = rawMod.trim();
    if (/^羁绊：/.test(mod)) continue;

    // Life
    const lifeM =
      mod.match(/\+(\d+)\s*(?:生命上限|最大生命)/) ??
      mod.match(/\+(\d+)\s*to maximum Life/i);
    if (lifeM && !/召唤生物|图腾|Minion|Totem/i.test(mod)) {
      facts.life += Number(lifeM[1]);
    }

    // ES
    const esM =
      mod.match(/\+(\d+)\s*(?:能量护盾上限|最大能量护盾)/) ??
      mod.match(/\+(\d+)\s*to maximum Energy Shield/i);
    if (esM && !/召唤生物|Minion/i.test(mod)) {
      facts.es += Number(esM[1]);
    }

    // Movement speed
    const msM =
      mod.match(/移动速度(?:提高|加快)\s*(\d+)%/) ??
      mod.match(/(\d+)%\s*increased Movement Speed/i);
    if (msM) {
      facts.moveSpeed = Math.max(facts.moveSpeed, Number(msM[1]));
    }

    // Resistances
    if (!/召唤生物|图腾|Minion|Totem/i.test(mod)) {
      const allEle =
        mod.match(/([+-]?\d+)%\s*所有元素抗性/) ??
        mod.match(/所有元素抗性\s*([+-]?\d+)%/) ??
        mod.match(/([+-]?\d+)%\s*to all Elemental Resistances/i);
      if (allEle) {
        const v = Number(allEle[1]);
        facts.fireRes += v;
        facts.coldRes += v;
        facts.lightningRes += v;
      } else {
        const dual =
          mod.match(/([+-]?\d+)%\s*(火焰|冰霜|闪电|混沌)(?:与|和)(火焰|冰霜|闪电|混沌)抗性/) ??
          mod.match(/(火焰|冰霜|闪电|混沌)(?:与|和)(火焰|冰霜|闪电|混沌)抗性\s*([+-]?\d+)%/);
        if (dual) {
          const v = Number(/^[+-]?\d+$/.test(dual[1]) ? dual[1] : dual[3]);
          const e1 = /^[+-]?\d+$/.test(dual[1]) ? dual[2] : dual[1];
          const e2 = /^[+-]?\d+$/.test(dual[1]) ? dual[3] : dual[2];
          for (const el of [e1, e2]) {
            if (el === '火焰') facts.fireRes += v;
            if (el === '冰霜') facts.coldRes += v;
            if (el === '闪电') facts.lightningRes += v;
            if (el === '混沌') facts.chaosRes += v;
          }
        } else {
          const fm = mod.match(/([+-]?\d+)%\s*火焰抗性/) ?? mod.match(/火焰抗性\s*([+-]?\d+)%/);
          const cm = mod.match(/([+-]?\d+)%\s*冰霜抗性/) ?? mod.match(/冰霜抗性\s*([+-]?\d+)%/);
          const lm = mod.match(/([+-]?\d+)%\s*闪电抗性/) ?? mod.match(/闪电抗性\s*([+-]?\d+)%/);
          const chm = mod.match(/([+-]?\d+)%\s*混沌抗性/) ?? mod.match(/混沌抗性\s*([+-]?\d+)%/);
          if (fm) facts.fireRes += Number(fm[1]);
          if (cm) facts.coldRes += Number(cm[1]);
          if (lm) facts.lightningRes += Number(lm[1]);
          if (chm && !/每个镶嵌/.test(mod)) facts.chaosRes += Number(chm[1]);
        }
      }
    }

    // Physical %
    const physPctM = mod.match(/物理伤害提高\s*(\d+)%/) ?? mod.match(/(\d+)%\s*increased Physical Damage/i);
    if (physPctM) {
      facts.physPct += Number(physPctM[1]);
    }

    // Flat physical
    const flatPhysM = mod.match(/附加\s*(\d+)\s*[-至到~]\s*(\d+)\s*(?:基础)?物理伤害/);
    if (flatPhysM) {
      facts.hasFlatPhys = true;
      facts.flatPhysAvg += (Number(flatPhysM[1]) + Number(flatPhysM[2])) / 2;
      if (/攻击/.test(mod)) facts.hasAttackFlat = true;
    }

    // Flat elemental
    if (/附加\s*\d+\s*[-至到~]\s*\d+\s*(?:基础)?(?:火焰|冰霜|闪电|混沌)伤害/.test(mod)) {
      facts.hasFlatEle = true;
      if (/攻击/.test(mod)) facts.hasAttackFlat = true;
    }

    // Skill level bonuses
    const lvlM = mod.match(/\+(\d+)\s*所有([^等级]{1,12})技能(?:宝石)?等级/);
    if (lvlM) {
      const n = Number(lvlM[1]);
      const kind = lvlM[2];
      facts.skillLevelBonus = Math.max(facts.skillLevelBonus, n);
      if (/陷阱/.test(kind)) facts.trapLevelBonus = Math.max(facts.trapLevelBonus, n);
      if (/召唤/.test(kind)) facts.minionLevelBonus = Math.max(facts.minionLevelBonus, n);
      if (/法术|冰霜|火焰|闪电|混沌|物理/.test(kind)) facts.spellLevelBonus = Math.max(facts.spellLevelBonus, n);
    }

    // Spirit
    const spiritM = mod.match(/\+(\d+)\s*精魂/);
    if (spiritM && !/每个镶嵌/.test(mod)) {
      facts.spirit += Number(spiritM[1]);
    }

    // Cooldown recovery
    const cdrM = mod.match(/冷却回复速度提高\s*(\d+)%/);
    if (cdrM) {
      facts.cooldownRecovery += Number(cdrM[1]);
    }

    if (/暴击率|暴击伤害/.test(mod)) facts.hasCrit = true;
    if (/攻击速度/.test(mod)) facts.hasAttackSpeed = true;
    if (/施法速度/.test(mod)) facts.hasCastSpeed = true;
    if (/获得\s*1\s*个额外技能栏位/.test(mod)) facts.hasUnsetSlot = true;
  }

  facts.totalEleRes = facts.fireRes + facts.coldRes + facts.lightningRes;
  return facts;
}

function detectArchetype(snapshot: CharacterSnapshot, goal: BuildGoalSpec, report: DiagnosticReport): BuildArchetype {
  const weapon = snapshot.equipment.find((i) => i.slot === 'Weapon');
  const weaponText = weapon ? `${weapon.typeLine} ${weapon.baseType} ${weapon.modsText.join(' ')}` : '';
  const skillText = [
    goal.mainSkill ?? '',
    goal.archetype ?? '',
    goal.title ?? '',
    ...snapshot.skills.filter((s) => !s.support).map((s) => s.name)
  ].join(' ');

  if (/陷阱|Trap/i.test(weaponText) || /陷阱|Trap/i.test(goal.mainSkill ?? '') || /陷阱|Trap/i.test(goal.archetype ?? '')) {
    return 'trap';
  }
  if (
    report.pobCalc?.metrics.isMinion ||
    /召唤|幻化武器|灵体|魔像|僵尸|骷髅|Minion|Spectre|Necromancer|死灵/i.test(skillText)
  ) {
    return 'minion';
  }
  if (/法杖|长杖|短杖|Wand|Staff|Sceptre|法术|Spell|爆破|电球|冰霜新星/i.test(`${weaponText} ${goal.archetype}`)) {
    return 'spell';
  }
  return 'attack';
}

function detectDefenceFlavor(snapshot: CharacterSnapshot, report: DiagnosticReport): DefenceFlavor {
  const pm = report.pobCalc?.metrics.defence;
  if (pm) {
    if (pm.energyShield >= pm.life * 0.8 && pm.evasion < pm.energyShield) return 'es';
    if (pm.evasion > pm.armour * 1.5 && pm.energyShield > 400) return 'ev_es';
    if (pm.evasion > pm.armour * 1.8) return 'evasion';
    if (pm.armour > pm.evasion * 1.8) return 'armour';
    return 'hybrid';
  }
  const armourText = snapshot.equipment
    .filter((i) => i.slot && ['Helm', 'BodyArmour', 'Gloves', 'Boots'].includes(i.slot))
    .map((i) => `${i.typeLine} ${i.modsText.join(' ')}`)
    .join(' ');
  const hasEv = /闪避/.test(armourText);
  const hasEs = /能量护盾/.test(armourText);
  const hasAr = /护甲/.test(armourText);
  if (hasEv && hasEs) return 'ev_es';
  if (hasEs && !hasAr) return 'es';
  if (hasEv && !hasAr) return 'evasion';
  if (hasAr && !hasEv) return 'armour';
  return 'hybrid';
}

function resolveResistDeficits(
  snapshot: CharacterSnapshot,
  report: DiagnosticReport,
  poe2KeyData?: CopilotDashboardState['poe2KeyData']
): ResistDeficit[] {
  const deficits: ResistDeficit[] = [];
  const capFor = (el: ResistElement) => (el === 'chaos' ? (snapshot.character.level >= 75 ? 50 : 25) : 75);

  // Prefer official PoE2 keyData when available (exact in-game resistances!)
  if (snapshot.game === 'poe2' && poe2KeyData?.resistances) {
    const r = poe2KeyData.resistances;
    const entries: Array<[ResistElement, number | null]> = [
      ['fire', r.fire],
      ['cold', r.cold],
      ['lightning', r.lightning],
      ['chaos', r.chaos]
    ];
    for (const [el, cur] of entries) {
      if (typeof cur !== 'number') continue;
      const cap = capFor(el);
      if (cur < cap) {
        deficits.push({
          element: el,
          label: RESIST_META[el].label,
          statText: RESIST_META[el].statText,
          current: cur,
          cap,
          deficit: cap - cur
        });
      }
    }
    return deficits.sort((a, b) => {
      // Elemental resistances always rank above chaos during campaign/early maps
      const aChaos = a.element === 'chaos' ? 1 : 0;
      const bChaos = b.element === 'chaos' ? 1 : 0;
      if (aChaos !== bChaos) return aChaos - bChaos;
      return b.deficit - a.deficit;
    });
  }

  // Fallback to report.resistances (PoB calc or verified/estimated)
  for (const rs of report.resistances) {
    if (rs.delta < 0) {
      deficits.push({
        element: rs.element,
        label: RESIST_META[rs.element].label,
        statText: RESIST_META[rs.element].statText,
        current: rs.current,
        cap: rs.cap,
        deficit: Math.abs(rs.delta)
      });
    }
  }
  return deficits.sort((a, b) => {
    const aChaos = a.element === 'chaos' ? 1 : 0;
    const bChaos = b.element === 'chaos' ? 1 : 0;
    if (aChaos !== bChaos) return aChaos - bChaos;
    return b.deficit - a.deficit;
  });
}

function resolveBudgetProfile(
  game: GameId,
  level: number,
  wealth?: WealthSummary | null,
  poe2Wealth?: CopilotDashboardState['poe2Wealth']
): BudgetProfile {
  if (game === 'poe2') {
    const div = poe2Wealth?.divine ?? 0;
    const ex = poe2Wealth?.exalted ?? 0;
    if (level < 68 || (div <= 2 && ex <= 120)) {
      const capEx = Math.max(10, Math.min(40, Math.floor((ex || 30) * 0.6)));
      return {
        currency: 'exalted',
        currencyCn: '崇高石',
        weaponMax: Math.max(15, Math.min(35, capEx)),
        armourMax: Math.max(8, Math.min(20, Math.floor(capEx * 0.5))),
        jewelryMax: Math.max(8, Math.min(18, Math.floor(capEx * 0.45))),
        tierLabel: `剧情/初期过渡（身家 ${div}D + ${ex}E）`
      };
    }
    if (div < 15) {
      return {
        currency: 'exalted',
        currencyCn: '崇高石',
        weaponMax: 60,
        armourMax: 35,
        jewelryMax: 35,
        tierLabel: `异界中配（身家 ${div}D + ${ex}E）`
      };
    }
    return {
      currency: 'divine',
      currencyCn: '神圣石',
      weaponMax: Math.max(2, Math.min(10, Math.floor(div * 0.25))),
      armourMax: Math.max(1, Math.min(5, Math.floor(div * 0.15))),
      jewelryMax: Math.max(1, Math.min(5, Math.floor(div * 0.15))),
      tierLabel: `异界高配（身家 ${div}D + ${ex}E）`
    };
  }

  // PoE1
  const div = wealth?.liquidUnbound?.divine ?? 0;
  const chaos = wealth?.liquidUnbound?.chaos ?? 0;
  if (div < 2) {
    const capC = Math.max(30, Math.min(150, Math.floor((chaos || 80) * 0.6)));
    return {
      currency: 'chaos',
      currencyCn: '混沌石',
      weaponMax: capC,
      armourMax: Math.max(20, Math.floor(capC * 0.6)),
      jewelryMax: Math.max(20, Math.floor(capC * 0.6)),
      tierLabel: `开荒/过渡（流动 ${div}D + ${chaos}C）`
    };
  }
  const capD = Math.max(1, Math.min(15, Math.floor(div * 0.35)));
  return {
    currency: 'divine',
    currencyCn: '神圣石',
    weaponMax: Math.max(2, capD),
    armourMax: Math.max(1, Math.ceil(capD * 0.6)),
    jewelryMax: Math.max(1, Math.ceil(capD * 0.6)),
    tierLabel: `异界调号（流动 ${div}D + ${chaos}C）`
  };
}

function inferWeaponCategory(game: GameId, archetype: BuildArchetype, item: NormalizedItem | null): string {
  const text = `${item?.typeLine ?? ''} ${item?.baseType ?? ''}`;
  if (archetype === 'trap' || /陷阱|Trap/i.test(text)) return 'weapon.trap';
  if (/弓|Bow/i.test(text)) return 'weapon.bow';
  if (/战弩|弩|Crossbow/i.test(text)) return 'weapon.crossbow';
  if (/法杖|Wand/i.test(text)) return 'weapon.wand';
  if (/短杖|权杖|Sceptre/i.test(text)) return 'weapon.sceptre';
  if (/节杖|Warstaff|Quarterstaff/i.test(text)) return game === 'poe2' ? 'weapon.warstaff' : 'weapon.staff';
  if (/长杖|Staff/i.test(text)) return 'weapon.staff';
  if (/匕首|短剑|Dagger/i.test(text)) return 'weapon.dagger';
  if (/爪|Claw/i.test(text)) return 'weapon.claw';
  if (/战矛|Spear/i.test(text)) return 'weapon.spear';
  if (archetype === 'minion' || archetype === 'spell') return 'weapon.wand';
  return 'weapon';
}

function inferOffhandCategory(game: GameId, item: NormalizedItem | null): string {
  const text = `${item?.typeLine ?? ''} ${item?.baseType ?? ''}`;
  if (/箭袋|Quiver/i.test(text)) return 'armour.quiver';
  if (/法器|Focus/i.test(text)) return game === 'poe2' ? 'armour.focus' : 'armour.shield';
  if (/轻盾|Buckler/i.test(text)) return game === 'poe2' ? 'armour.buckler' : 'armour.shield';
  return 'armour.shield';
}

function summarizeKeyStats(item: NormalizedItem, facts: ParsedItemFacts): string[] {
  const out: string[] = [];
  if (facts.physPct > 0) out.push(`物伤+${facts.physPct}%`);
  if (facts.hasFlatPhys) out.push(`物点伤`);
  if (facts.trapLevelBonus > 0) out.push(`+${facts.trapLevelBonus}陷阱等级`);
  else if (facts.minionLevelBonus > 0) out.push(`+${facts.minionLevelBonus}召唤等级`);
  else if (facts.spellLevelBonus > 0) out.push(`+${facts.spellLevelBonus}法术等级`);
  else if (facts.skillLevelBonus > 0) out.push(`+${facts.skillLevelBonus}技能等级`);
  if (facts.moveSpeed > 0) out.push(`移速+${facts.moveSpeed}%`);
  if (facts.life > 0) out.push(`+${facts.life}血`);
  if (facts.es > 0) out.push(`+${facts.es}盾`);
  if (facts.spirit > 0) out.push(`+${facts.spirit}精魂`);
  if (facts.cooldownRecovery > 0) out.push(`冷却+${facts.cooldownRecovery}%`);
  if (facts.fireRes > 0) out.push(`火${facts.fireRes}%`);
  if (facts.coldRes > 0) out.push(`冰${facts.coldRes}%`);
  if (facts.lightningRes > 0) out.push(`雷${facts.lightningRes}%`);
  if (facts.chaosRes > 0) out.push(`混${facts.chaosRes}%`);
  if (facts.hasUnsetSlot) out.push(`+1技能栏`);
  if (facts.emptySockets > 0) out.push(`空${facts.emptySockets}孔`);
  if (out.length === 0 && item.modsText.length > 0) {
    out.push(...item.modsText.slice(0, 2));
  }
  return out.slice(0, 6);
}

function formatBudgetRange(maxVal: number, currencyCn: string): string {
  const low = Math.max(1, Math.floor(maxVal * 0.25));
  return `${low}–${maxVal} ${currencyCn}`;
}

function priorityRank(p: SlotUpgradePriority): number {
  switch (p) {
    case 'P0':
      return 0;
    case 'P1':
      return 1;
    case 'P2':
      return 2;
    case 'keep':
      return 3;
  }
}

/**
 * Compute per-slot upgrade affix recommendations and ready-to-run CN market queries
 * for every equipped gear slot (PoE1 + PoE2, zero network calls).
 */
export function buildSlotUpgradeAdvice(input: BuildSlotAdviceInput): SlotUpgradeAdvice[] {
  const { snapshot, goal, report, wealth, poe2Wealth, poe2KeyData } = input;
  const game = snapshot.game;
  const level = snapshot.character.level || 60;
  const archetype = detectArchetype(snapshot, goal, report);
  const defenceFlavor = detectDefenceFlavor(snapshot, report);
  const deficits = resolveResistDeficits(snapshot, report, poe2KeyData);
  const eleDeficits = deficits.filter((d) => d.element !== 'chaos');
  const chaosDeficit = deficits.find((d) => d.element === 'chaos') ?? null;
  const topRes1 = eleDeficits[0] ?? chaosDeficit ?? null;
  const topRes2 = eleDeficits[1] ?? (eleDeficits.length === 1 ? chaosDeficit : null);
  const budget = resolveBudgetProfile(game, level, wealth, poe2Wealth);

  const lifeStatText = game === 'poe2' ? '生命上限' : '最大生命';
  const esStatText = game === 'poe2' ? '能量护盾上限' : '最大能量护盾';
  const msStatText = game === 'poe2' ? '移动速度提高' : '移动速度';
  const minLifeFloor = level >= 75 ? 80 : level >= 55 ? 65 : 45;
  const targetResFloor = level >= 75 ? 30 : 25;
  const safeIlvlMax = game === 'poe2' && level < 70 ? Math.min(68, level + 4) : undefined;

  const equipBySlot = new Map<string, NormalizedItem>();
  for (const item of snapshot.equipment) {
    if (!item.slot || item.slot === 'Flask' || item.slot === 'Weapon2' || item.slot === 'Offhand2') continue;
    if (!equipBySlot.has(item.slot)) {
      equipBySlot.set(item.slot, item);
    }
  }

  // Skip Offhand if main weapon is two-handed (e.g. PoE2 Trap / Bow / Staff / Crossbow) and no Offhand is equipped
  const mainWeapon = equipBySlot.get('Weapon') ?? null;
  const isTwoHandWeapon =
    mainWeapon != null &&
    /陷阱|长杖|节杖|弓|战弩|双手|Trap|Staff|Bow|Crossbow/i.test(`${mainWeapon.typeLine} ${mainWeapon.baseType}`) &&
    !equipBySlot.has('Offhand');

  const adviceList: SlotUpgradeAdvice[] = [];

  for (const slot of SLOT_ORDER) {
    if (slot === 'Offhand' && isTwoHandWeapon) continue;

    const item = equipBySlot.get(slot) ?? null;
    const facts = parseItemFacts(item);
    const slotCn = SLOT_LABELS_CN[slot] ?? slot;

    // Pull any goal-level slotChecks / roadmap items referencing this slot
    const goalSlotGaps = report.gaps.filter((g) => g.slot === slot && g.severity !== 'green');
    const goalRoadmap = report.roadmap.find(
      (r) => r.slot?.toLowerCase() === slot.toLowerCase()
    );

    const issues: string[] = [];
    const recommendedBases: string[] = [];
    const mustAffixes: SlotAffixRecommendation[] = [];
    const bonusAffixes: SlotAffixRecommendation[] = [];
    const avoidNotes: string[] = [];
    let priority: SlotUpgradePriority = 'keep';
    let tradeQuery: TradeQueryHint = {
      label: `搜 ${slotCn}`,
      game,
      status: 'securable',
      rarity: 'rare',
      limit: 12
    };
    const altTradeQueries: TradeQueryHint[] = [];

    if (!item) {
      issues.push('当前槽位为空');
      priority = 'P0';
    } else {
      if (facts.emptySockets > 0 && game === 'poe2') {
        issues.push(`存在 ${facts.emptySockets} 个未插满符文/魂核插槽`);
      }
      if (goalSlotGaps.length > 0) {
        for (const g of goalSlotGaps) {
          issues.push(`目标规则未达标：${g.title}`);
        }
      }
    }

    // Slot-specific intelligence
    if (slot === 'Weapon') {
      const cat = inferWeaponCategory(game, archetype, item);
      if (archetype === 'trap' && game === 'poe2') {
        recommendedBases.push('发条陷阱（+1 冷却时间次数，节奏最顺）', '精工陷阱（+1 陷阱上限）', '铅链陷阱（100% 自动重新武装）');
        mustAffixes.push(
          { label: '高 % 物理伤害提高 (≥90%)', tier: 'must', statText: '物理伤害提高', minValue: 85, reason: '物理转冰/穿刺的伤害母体' },
          { label: '附加物理伤害（物理点伤）或 +3/+4 所有陷阱技能等级', tier: 'must', statText: '附加 # 至 # 物理伤害', minValue: 12, reason: '40E 以内双物理性价比极高，进异界追双物理+陷阱等级' }
        );
        bonusAffixes.push(
          { label: '+3/+4 所有陷阱技能等级', tier: 'bonus', statText: '所有陷阱技能等级', minValue: 3 },
          { label: '攻击技能的元素伤害提高 (80%+)', tier: 'bonus' },
          { label: '投掷陷阱冷却回复速度 / 物理魔力偷取', tier: 'bonus' },
          { label: '暴击率 / 暴击伤害加成', tier: 'bonus' }
        );
        avoidNotes.push(
          '陷阱看「单发物理伤害区间」×「陷阱技能等级」，别被高攻速虚高的 pDPS 误导',
          '避开已腐化无法打 20% 品质和 2 颗铁符文的陷阱'
        );
        if (level < 70) avoidNotes.push(`下单前核对需求等级 ≤ ${level}`);

        if (item) {
          if (item.ilvl != null && level - item.ilvl >= 12) {
            issues.push(`物品等级仅 ${item.ilvl}（落后当前等级 ${level - item.ilvl} 级），基础白字过低`);
          }
          if (facts.physPct < 70) {
            issues.push(`物理伤害提高偏低（当前 ${facts.physPct}%）`);
          }
          if (!facts.hasFlatPhys && facts.trapLevelBonus < 2) {
            issues.push('既无物理点伤也无 +所有陷阱技能等级，核心伤害乘区缺失');
          }
          if (/套索陷阱/.test(item.typeLine) && level >= 55) {
            issues.push('「套索陷阱」基底收益弱于发条/精工/铅链陷阱');
          }
        }

        if (issues.length >= 2 || (item?.ilvl != null && level - item.ilvl >= 14 && facts.trapLevelBonus < 2)) {
          priority = 'P0';
        } else if (issues.length === 1 || (!facts.hasFlatPhys && facts.trapLevelBonus < 3)) {
          priority = 'P1';
        } else if (facts.trapLevelBonus >= 3 && facts.hasFlatPhys && facts.physPct >= 70) {
          priority = 'keep';
        } else {
          priority = 'P2';
        }

        tradeQuery = {
          label: '双物理陷阱（%物理 + 物理点伤）',
          game: 'poe2',
          category: 'weapon.trap',
          rarity: 'rare',
          status: 'securable',
          ilvl: safeIlvlMax ? { min: Math.max(50, level - 8), max: safeIlvlMax } : { min: Math.max(55, level - 6) },
          price: { currency: budget.currency, max: budget.weaponMax },
          stats: [
            { text: '物理伤害提高', min: 80 },
            { text: '附加 # 至 # 物理伤害', min: 12 }
          ],
          corrupted: false,
          limit: 12
        };
        altTradeQueries.push({
          label: '技能等级陷阱（%物理 + 陷阱等级）',
          game: 'poe2',
          category: 'weapon.trap',
          rarity: 'rare',
          status: 'securable',
          ilvl: safeIlvlMax ? { min: Math.max(52, level - 8), max: safeIlvlMax } : { min: Math.max(58, level - 5) },
          price: { currency: budget.currency, max: budget.weaponMax },
          stats: [
            { text: '物理伤害提高', min: 80 },
            { text: '所有陷阱技能等级', min: level >= 70 ? 3 : 2 }
          ],
          corrupted: false,
          limit: 12
        });
      } else if (archetype === 'minion') {
        recommendedBases.push(game === 'poe1' ? '召集法杖（高基底召唤伤）' : '响骨短杖 / 召唤法杖');
        const minionLvlStat = game === 'poe1' ? '所有召唤生物技能宝石等级' : '所有召唤生物技能等级';
        mustAffixes.push(
          { label: '+1/+2 所有召唤生物技能等级', tier: 'must', statText: minionLvlStat, minValue: 1 },
          { label: '召唤生物伤害提高 (60%+)', tier: 'must', statText: '召唤生物伤害提高', minValue: 50 }
        );
        bonusAffixes.push(
          { label: '召唤生物攻击和施法速度提高', tier: 'bonus' },
          { label: game === 'poe1' ? '空后缀（工艺台触发插槽法术）' : '精魂上限 / 召唤物抗性', tier: 'bonus' }
        );
        avoidNotes.push(game === 'poe1' ? '注意核对工艺台触发后缀是否被原生/工艺攻速占满' : '避开已腐化装备');
        if (item && facts.minionLevelBonus < 1 && !facts.isUnique) {
          issues.push('缺少 +所有召唤生物技能等级');
          priority = 'P1';
        } else if (goalSlotGaps.length > 0) {
          priority = 'P1';
        }
        tradeQuery = {
          label: `搜召唤${slotCn}`,
          game,
          category: cat,
          rarity: 'rare',
          status: 'securable',
          price: { currency: budget.currency, max: budget.weaponMax },
          stats: [
            { text: minionLvlStat, min: 1 },
            { text: '召唤生物伤害提高', min: 50 }
          ],
          corrupted: false,
          limit: 12
        };
      } else if (archetype === 'spell') {
        const spellLvlStat = game === 'poe1' ? '所有法术技能宝石等级' : '所有法术技能等级';
        recommendedBases.push(game === 'poe2' ? '高阶元素法杖 / 长杖' : '亵渎魔杖 / 符文匕首');
        mustAffixes.push(
          { label: `+${level >= 70 ? 2 : 1} 所有法术/对应元素技能等级`, tier: 'must', statText: spellLvlStat, minValue: level >= 70 ? 2 : 1 },
          { label: '法术伤害提高 (60%+)', tier: 'must', statText: '法术伤害提高', minValue: 55 }
        );
        bonusAffixes.push(
          { label: '施法速度提高 / 额外获得元素伤害', tier: 'bonus' },
          { label: '法术暴击率 / 暴击伤害加成', tier: 'bonus' }
        );
        avoidNotes.push('优先未腐化且尽量留空位方便后续补魔/工艺');
        if (item && facts.spellLevelBonus < 1 && !facts.isUnique) {
          issues.push('缺少法术技能等级加成');
          priority = 'P1';
        }
        tradeQuery = {
          label: `搜法术${slotCn}`,
          game,
          category: cat,
          rarity: 'rare',
          status: 'securable',
          price: { currency: budget.currency, max: budget.weaponMax },
          stats: [{ text: spellLvlStat, min: 1 }],
          corrupted: false,
          limit: 12
        };
      } else {
        recommendedBases.push(`Lv${Math.max(45, level - 8)}+ 高物理底子武器`);
        mustAffixes.push(
          { label: '高 % 物理伤害提高 (≥100%)', tier: 'must', statText: '物理伤害提高', minValue: 95 },
          { label: '高物理点伤（或高三元素点伤）', tier: 'must', statText: '附加 # 至 # 物理伤害', minValue: 15 }
        );
        bonusAffixes.push(
          { label: '攻击速度提高', tier: 'bonus' },
          { label: '暴击率 / 暴击伤害加成 / +攻击技能等级', tier: 'bonus' }
        );
        if (item?.ilvl != null && level - item.ilvl >= 15 && !facts.isUnique) {
          issues.push(`物品等级 ${item.ilvl} 明显落后当前等级 Lv${level}`);
          priority = 'P0';
        } else if (item && facts.physPct < 80 && !facts.hasFlatEle && !facts.isUnique) {
          issues.push('武器增伤与点伤偏弱');
          priority = 'P1';
        }
        tradeQuery = {
          label: `搜高物理${slotCn}`,
          game,
          category: cat,
          rarity: 'rare',
          status: 'securable',
          price: { currency: budget.currency, max: budget.weaponMax },
          stats: [{ text: '物理伤害提高', min: 90 }],
          corrupted: false,
          limit: 12
        };
      }
    } else if (slot === 'Belt') {
      if (game === 'poe2') {
        recommendedBases.push('万用腰带（20% 药剂立即生效，最救命）', '精致腰带（2 咒符位 + 药剂每秒充能）', '宽大/亚麻腰带');
      } else {
        recommendedBases.push('冥河紧身束带（深渊孔）', '重革腰带（力量）', '素布腰带');
      }
      mustAffixes.push({
        label: `${lifeStatText} ≥ +${Math.max(75, minLifeFloor)}`,
        tier: 'must',
        statText: lifeStatText,
        minValue: Math.max(75, minLifeFloor)
      });
      if (topRes1) {
        mustAffixes.push({
          label: `${topRes1.label} ≥ +${targetResFloor}%`,
          tier: 'must',
          statText: topRes1.statText,
          minValue: targetResFloor,
          reason: `当前 ${topRes1.current}%（缺口 ${topRes1.deficit}%）`
        });
      }
      if (topRes2) {
        bonusAffixes.push({
          label: `${topRes2.label} ≥ +${Math.max(20, targetResFloor - 5)}%`,
          tier: 'bonus',
          statText: topRes2.statText,
          minValue: Math.max(20, targetResFloor - 5),
          reason: `当前 ${topRes2.current}%（缺口 ${topRes2.deficit}%）`
        });
      }
      bonusAffixes.push(
        { label: game === 'poe2' ? '药剂充能获取 / 2 咒符位 / 力量' : '混沌抗性 / 药剂持续与充能 / 力量', tier: 'bonus' }
      );
      avoidNotes.push('避开被高荆棘/回蓝废词占满的 0 抗腰带');

      if (item && !facts.isUnique) {
        if (facts.totalEleRes === 0 && facts.chaosRes === 0 && deficits.length > 0) {
          issues.push(`腰带 0% 抗性，白白浪费大额补抗槽位（当前缺 ${deficits.slice(0, 2).map((d) => `${d.label}${d.current}%`).join('、')}）`);
          priority = eleDeficits.some((d) => d.deficit >= 25) ? 'P0' : 'P1';
        }
        if (facts.life < minLifeFloor && defenceFlavor !== 'es') {
          issues.push(`生命偏低（当前 +${facts.life}）`);
          if (priority === 'keep') priority = 'P1';
        }
      }

      const beltStats: NonNullable<TradeQueryHint['stats']> = [{ text: lifeStatText, min: Math.max(75, minLifeFloor) }];
      if (topRes1) beltStats.push({ text: topRes1.statText, min: targetResFloor });
      tradeQuery = {
        label: `搜高血${topRes1 ? `+${topRes1.label.slice(0, 2)}抗` : ''}腰带`,
        game,
        category: 'accessory.belt',
        rarity: 'rare',
        status: 'securable',
        price: { currency: budget.currency, max: budget.jewelryMax },
        stats: beltStats,
        corrupted: false,
        limit: 12
      };
      if (topRes1 && topRes2) {
        altTradeQueries.push({
          label: `双抗腰带（${topRes1.label.slice(0, 2)}+${topRes2.label.slice(0, 2)}抗+血）`,
          game,
          category: 'accessory.belt',
          rarity: 'rare',
          status: 'securable',
          price: { currency: budget.currency, max: Math.ceil(budget.jewelryMax * 1.5) },
          stats: [
            { text: lifeStatText, min: Math.max(65, minLifeFloor - 10) },
            { text: topRes1.statText, min: Math.max(22, targetResFloor - 5) },
            { text: topRes2.statText, min: Math.max(20, targetResFloor - 8) }
          ],
          corrupted: false,
          limit: 12
        });
      }
    } else if (slot === 'Ring' || slot === 'Ring2') {
      if (topRes1 && RESIST_META[topRes1.element].poe2RingBase) {
        recommendedBases.push(`${RESIST_META[topRes1.element].poe2RingBase}（基底自带 ${topRes1.label}）`);
      }
      if (topRes2 && RESIST_META[topRes2.element].poe2RingBase) {
        recommendedBases.push(`${RESIST_META[topRes2.element].poe2RingBase}（基底自带 ${topRes2.label}）`);
      }
      if (game === 'poe1') {
        recommendedBases.push('紫晶戒指（混沌抗基底）', '双玉戒指', '骨环（召唤专用）');
      } else {
        recommendedBases.push('三相戒指（全元素抗）', '锻铁戒指（物理点伤）');
      }

      if (defenceFlavor !== 'es') {
        mustAffixes.push({
          label: `${lifeStatText} ≥ +${Math.max(50, minLifeFloor - 15)}`,
          tier: 'must',
          statText: lifeStatText,
          minValue: Math.max(50, minLifeFloor - 15)
        });
      }
      if (topRes1) {
        mustAffixes.push({
          label: `${topRes1.label} ≥ +${targetResFloor}%`,
          tier: 'must',
          statText: topRes1.statText,
          minValue: targetResFloor,
          reason: `当前 ${topRes1.current}%`
        });
      }
      if (topRes2) {
        mustAffixes.push({
          label: `${topRes2.label} ≥ +${Math.max(20, targetResFloor - 5)}%`,
          tier: 'must',
          statText: topRes2.statText,
          minValue: Math.max(20, targetResFloor - 5),
          reason: `当前 ${topRes2.current}%`
        });
      }
      if (archetype === 'trap' || archetype === 'attack') {
        bonusAffixes.push({ label: '攻击附加物理 / 冰霜 / 元素点伤', tier: 'bonus' });
      } else if (archetype === 'minion') {
        bonusAffixes.push({ label: '召唤生物伤害 / 攻施速 / 混沌抗性', tier: 'bonus' });
      } else {
        bonusAffixes.push({ label: '施法速度 / 魔力再生 / 能量护盾', tier: 'bonus' });
      }
      bonusAffixes.push({ label: '缺口属性（力量 / 敏捷 / 智慧）或魔力再生', tier: 'bonus' });

      if (facts.hasUnsetSlot) {
        avoidNotes.push('当前佩戴潜能之戒（+1 技能栏），替换前确认是否会少 1 个技能位');
      }
      avoidNotes.push('优先选红玉/蓝玉抗性基底戒，1–10E 即可省出 50%+ 双抗');

      if (item && !facts.isUnique) {
        const missingLife = facts.life < 35 && defenceFlavor !== 'es';
        const missingRes = facts.totalEleRes < 15 && facts.chaosRes < 15;
        if (missingLife && missingRes && deficits.length > 0) {
          issues.push(`0 生命 + 0 抗性纯输出戒（当前抗性缺口大）`);
          priority = facts.hasUnsetSlot ? 'P2' : eleDeficits.some((d) => d.deficit >= 25) ? 'P0' : 'P1';
        } else if (missingRes && eleDeficits.some((d) => d.deficit >= 30)) {
          issues.push('缺少缺口元素抗性');
          priority = facts.hasUnsetSlot ? 'P2' : 'P1';
        } else if (missingLife) {
          issues.push('缺少生命上限');
          priority = 'P2';
        }
      }

      // Smart ring query: if PoE2 and we have 2 missing resistances, use implicit ring base of res1 + explicit res2!
      if (game === 'poe2' && topRes1 && topRes2 && RESIST_META[topRes1.element].poe2RingBase) {
        tradeQuery = {
          label: `${RESIST_META[topRes1.element].poe2RingBase}（基底${topRes1.label.slice(0, 2)}抗+${topRes2.label.slice(0, 2)}抗+血）`,
          game: 'poe2',
          type: RESIST_META[topRes1.element].poe2RingBase,
          rarity: 'rare',
          status: 'securable',
          price: { currency: budget.currency, max: budget.jewelryMax },
          stats: [
            { text: lifeStatText, min: Math.max(45, minLifeFloor - 20) },
            { text: topRes2.statText, min: Math.max(20, targetResFloor - 5) }
          ],
          corrupted: false,
          limit: 12
        };
        if (RESIST_META[topRes2.element].poe2RingBase) {
          altTradeQueries.push({
            label: `${RESIST_META[topRes2.element].poe2RingBase}（基底${topRes2.label.slice(0, 2)}抗+${topRes1.label.slice(0, 2)}抗+血）`,
            game: 'poe2',
            type: RESIST_META[topRes2.element].poe2RingBase,
            rarity: 'rare',
            status: 'securable',
            price: { currency: budget.currency, max: budget.jewelryMax },
            stats: [
              { text: lifeStatText, min: Math.max(45, minLifeFloor - 20) },
              { text: topRes1.statText, min: Math.max(20, targetResFloor - 5) }
            ],
            corrupted: false,
            limit: 12
          });
        }
      } else {
        const ringStats: NonNullable<TradeQueryHint['stats']> = [];
        if (defenceFlavor !== 'es') ringStats.push({ text: lifeStatText, min: Math.max(45, minLifeFloor - 20) });
        if (topRes1) ringStats.push({ text: topRes1.statText, min: targetResFloor });
        if (topRes2) ringStats.push({ text: topRes2.statText, min: Math.max(20, targetResFloor - 5) });
        tradeQuery = {
          label: `搜双抗生命${slotCn}`,
          game,
          category: 'accessory.ring',
          rarity: 'rare',
          status: 'securable',
          price: { currency: budget.currency, max: budget.jewelryMax },
          stats: ringStats,
          corrupted: false,
          limit: 12
        };
      }
    } else if (slot === 'Boots') {
      const targetMs = level >= 70 ? 30 : 25;
      recommendedBases.push(
        defenceFlavor === 'ev_es' || defenceFlavor === 'es' ? '高闪避/能量护盾底子鞋' : '高护甲/闪避底子鞋'
      );
      mustAffixes.push(
        { label: `移动速度提高 ≥ ${targetMs}%`, tier: 'must', statText: msStatText, minValue: targetMs, reason: '走位躲 Boss 技能刚需' },
        { label: `${lifeStatText} ≥ +${minLifeFloor}`, tier: 'must', statText: lifeStatText, minValue: minLifeFloor }
      );
      if (topRes1) {
        bonusAffixes.push({
          label: `${topRes1.label} ≥ +${targetResFloor}%`,
          tier: 'bonus',
          statText: topRes1.statText,
          minValue: targetResFloor
        });
      }
      if (topRes2) {
        bonusAffixes.push({ label: `${topRes2.label} / 混沌抗性`, tier: 'bonus' });
      }
      avoidNotes.push('铁律：绝不换掉高移速鞋去穿 0 移速黄鞋');
      if (item && !facts.isUnique) {
        if (facts.moveSpeed < 20) {
          issues.push(`移速过低（当前 ${facts.moveSpeed}%，目标 ≥ ${targetMs}%）`);
          priority = 'P0';
        } else if (facts.moveSpeed < targetMs && level >= 72) {
          issues.push(`移速 ${facts.moveSpeed}% 可升级到 ${targetMs}%`);
          priority = 'P2';
        }
        if (facts.life < 40 && defenceFlavor !== 'es') {
          issues.push(`生命偏低（+${facts.life}）`);
          if (priority === 'keep') priority = 'P2';
        }
      }
      const bootStats: NonNullable<TradeQueryHint['stats']> = [{ text: msStatText, min: targetMs }];
      if (topRes1) bootStats.push({ text: topRes1.statText, min: Math.max(20, targetResFloor - 5) });
      tradeQuery = {
        label: `搜 ${targetMs}% 移速${topRes1 ? `+${topRes1.label.slice(0, 2)}抗` : ''}鞋`,
        game,
        category: 'armour.boots',
        rarity: 'rare',
        status: 'securable',
        price: { currency: budget.currency, max: budget.armourMax },
        stats: bootStats,
        corrupted: false,
        limit: 12
      };
    } else if (slot === 'Gloves') {
      recommendedBases.push(defenceFlavor === 'ev_es' ? '闪避+能量护盾手套' : '高防御底子手套');
      if (archetype === 'trap' || archetype === 'attack') {
        mustAffixes.push(
          { label: '攻击附加物理 / 冰霜 / 元素点伤', tier: 'must' },
          { label: `${lifeStatText} ≥ +${minLifeFloor}`, tier: 'must', statText: lifeStatText, minValue: minLifeFloor }
        );
        bonusAffixes.push({ label: '攻击速度提高 / 缺口元素抗性 / 暴击', tier: 'bonus' });
      } else {
        mustAffixes.push({ label: `${lifeStatText} ≥ +${minLifeFloor}`, tier: 'must', statText: lifeStatText, minValue: minLifeFloor });
        if (topRes1) mustAffixes.push({ label: `${topRes1.label} ≥ +${targetResFloor}%`, tier: 'must', statText: topRes1.statText, minValue: targetResFloor });
        bonusAffixes.push({ label: archetype === 'minion' ? '召唤生物伤害 / 命中 / 混沌抗性' : '施法速度 / 抗性 / 护盾', tier: 'bonus' });
      }
      if (item && !facts.isUnique) {
        if ((archetype === 'trap' || archetype === 'attack') && !facts.hasAttackFlat) {
          issues.push('缺少攻击附加点伤');
          priority = 'P1';
        }
        if (facts.life < 45 && defenceFlavor !== 'es') {
          issues.push(`生命偏低（+${facts.life}）`);
          if (priority === 'keep') priority = 'P2';
        }
      }
      const gloveStats: NonNullable<TradeQueryHint['stats']> = [{ text: lifeStatText, min: minLifeFloor }];
      if (topRes1) gloveStats.push({ text: topRes1.statText, min: Math.max(20, targetResFloor - 5) });
      tradeQuery = {
        label: `搜高血${topRes1 ? `+${topRes1.label.slice(0, 2)}抗` : ''}手套`,
        game,
        category: 'armour.gloves',
        rarity: 'rare',
        status: 'securable',
        price: { currency: budget.currency, max: budget.armourMax },
        stats: gloveStats,
        corrupted: false,
        limit: 12
      };
    } else if (slot === 'Helm') {
      recommendedBases.push(defenceFlavor === 'ev_es' ? '闪避+能量护盾头盔' : '高防御底子头盔');
      mustAffixes.push({
        label: defenceFlavor === 'es' ? `${esStatText} 高盾底子` : `${lifeStatText} ≥ +${Math.max(80, minLifeFloor)}`,
        tier: 'must',
        statText: defenceFlavor === 'es' ? esStatText : lifeStatText,
        minValue: Math.max(80, minLifeFloor)
      });
      if (topRes1) {
        bonusAffixes.push({ label: `${topRes1.label} ≥ +${targetResFloor}%`, tier: 'bonus', statText: topRes1.statText, minValue: targetResFloor });
      }
      if (archetype === 'minion') {
        mustAffixes.push({ label: '+2 所有召唤生物技能宝石等级（召唤头）', tier: 'must' });
      } else {
        bonusAffixes.push({ label: '暴击率 / 缺口属性 / 物品稀有度 / 双抗', tier: 'bonus' });
      }
      if (item && !facts.isUnique) {
        if (facts.life < minLifeFloor && facts.es < 120) {
          issues.push(`血/盾基线偏低（血 +${facts.life} / 盾 +${facts.es}）`);
          priority = 'P1';
        } else if (facts.totalEleRes === 0 && eleDeficits.length > 0 && facts.life < 180) {
          issues.push('0 抗性头盔（若已插抗性符文可暂留）');
          priority = 'P2';
        }
      }
      const helmStats: NonNullable<TradeQueryHint['stats']> = [{ text: lifeStatText, min: Math.max(80, minLifeFloor) }];
      if (topRes1) helmStats.push({ text: topRes1.statText, min: Math.max(22, targetResFloor - 5) });
      tradeQuery = {
        label: `搜高血${topRes1 ? `+${topRes1.label.slice(0, 2)}抗` : ''}头盔`,
        game,
        category: 'armour.helmet',
        rarity: 'rare',
        status: 'securable',
        price: { currency: budget.currency, max: budget.armourMax },
        stats: helmStats,
        corrupted: false,
        limit: 12
      };
    } else if (slot === 'BodyArmour') {
      recommendedBases.push(
        game === 'poe2'
          ? defenceFlavor === 'ev_es'
            ? '清算外衣（潜行尾流） / 猎鹰师外衣（5%移速） / 漫步者外衣（混沌抗） / 刺客束衣'
            : '层叠锁甲（19%冷却） / 猎鹰师外衣（5%移速） / 刺客束衣'
          : '高底子 6L 胸甲'
      );
      mustAffixes.push({
        label: `${lifeStatText} ≥ +${Math.max(100, minLifeFloor + 20)}（或高护盾/闪避底子）`,
        tier: 'must',
        statText: lifeStatText,
        minValue: Math.max(100, minLifeFloor + 20)
      });
      if (topRes1) {
        bonusAffixes.push({ label: `${topRes1.label} ≥ +${targetResFloor}%`, tier: 'bonus', statText: topRes1.statText, minValue: targetResFloor });
      }
      bonusAffixes.push({
        label: game === 'poe2' ? '闪避与能量护盾提高 % / 闪避偏转值 (Deflection) / 双抗（精魂仅四开 120+ 时才需占前缀）' : '额外物理减伤 / 混沌抗性 / 法术压制',
        tier: 'bonus'
      });
      if (item && !facts.isUnique) {
        if (game === 'poe1' && (item.links ?? 0) < 6 && level >= 75) {
          issues.push(`胸甲非 6L（当前 ${item.links ?? '?'}L）`);
          priority = 'P0';
        } else if (facts.life < 90 && facts.es < 250 && facts.cooldownRecovery === 0 && facts.spirit === 0) {
          issues.push('胸甲血盾防御与功能词缀偏弱');
          priority = 'P1';
        }
      }
      const chestStats: NonNullable<TradeQueryHint['stats']> = [{ text: lifeStatText, min: Math.max(95, minLifeFloor + 15) }];
      if (topRes1) chestStats.push({ text: topRes1.statText, min: Math.max(25, targetResFloor - 5) });
      tradeQuery = {
        label: `搜高血${topRes1 ? `+${topRes1.label.slice(0, 2)}抗` : ''}胸甲`,
        game,
        category: 'armour.chest',
        rarity: 'rare',
        status: 'securable',
        price: { currency: budget.currency, max: budget.armourMax },
        stats: chestStats,
        corrupted: false,
        links: game === 'poe1' && level >= 75 ? 6 : undefined,
        limit: 12
      };
      if (game === 'poe2') {
        const evEsStats: NonNullable<TradeQueryHint['stats']> = [
          { text: '闪避与能量护盾提高', min: level >= 72 ? 90 : 70 },
          { text: lifeStatText, min: Math.max(90, minLifeFloor + 10) }
        ];
        if (topRes1) evEsStats.push({ text: topRes1.statText, min: Math.max(22, targetResFloor - 5) });
        altTradeQueries.push({
          label: `高闪避护盾+血${topRes1 ? `+${topRes1.label.slice(0, 2)}抗` : ''}（不占精魂前缀）`,
          game: 'poe2',
          category: 'armour.chest',
          rarity: 'rare',
          status: 'securable',
          price: { currency: budget.currency, max: budget.armourMax },
          stats: evEsStats,
          corrupted: false,
          limit: 12
        });
      }
    } else if (slot === 'Amulet') {
      recommendedBases.push(game === 'poe2' ? '星辉项链（全属性） / 太阳项链（精魂）' : '黑曜护身符 / 玛瑙护身符');
      if (archetype === 'trap' && game === 'poe2') {
        mustAffixes.push({ label: '+2/+3 所有陷阱技能等级', tier: 'must', statText: '所有陷阱技能等级', minValue: 2 });
      } else if (archetype === 'minion') {
        mustAffixes.push({ label: '+1/+2 全部技能或召唤技能等级', tier: 'must' });
      } else if (archetype === 'spell') {
        mustAffixes.push({ label: '+2/+3 所有法术技能等级', tier: 'must' });
      } else {
        mustAffixes.push({ label: '+技能等级 / 暴击 / 攻击点伤', tier: 'must' });
      }
      bonusAffixes.push(
        { label: game === 'poe2' ? '精魂上限 (+30~50)' : '涂油大点 / 魔力保留效率', tier: 'bonus' },
        { label: `${lifeStatText} + 缺口抗性 + 属性`, tier: 'bonus' }
      );
      if (item && !facts.isUnique) {
        if (archetype === 'trap' && facts.trapLevelBonus >= 2) {
          // +2/+3 trap amulet is huge; keep unless endgame upgrade
          if (level >= 78 && facts.life < 50 && facts.spirit === 0) {
            issues.push('已有 +陷阱等级，后期可换带生命/精魂/抗性的高配版');
            priority = 'P2';
          }
        } else if (facts.skillLevelBonus === 0 && level >= 60) {
          issues.push('项链缺少 +技能等级核心词缀');
          priority = 'P1';
        }
      }
      const ammyStats: NonNullable<TradeQueryHint['stats']> = [];
      if (archetype === 'trap' && game === 'poe2') {
        ammyStats.push({ text: '所有陷阱技能等级', min: 2 });
      } else if (topRes1) {
        ammyStats.push({ text: topRes1.statText, min: targetResFloor });
      }
      if (defenceFlavor !== 'es') ammyStats.push({ text: lifeStatText, min: 45 });
      tradeQuery = {
        label: `搜核心${slotCn}`,
        game,
        category: 'accessory.amulet',
        rarity: 'rare',
        status: 'securable',
        price: { currency: budget.currency, max: budget.jewelryMax },
        stats: ammyStats,
        corrupted: false,
        limit: 12
      };
    } else if (slot === 'Offhand') {
      const cat = inferOffhandCategory(game, item);
      recommendedBases.push(cat === 'armour.quiver' ? '高点伤箭袋' : cat === 'armour.focus' ? '高护盾+技能等级法器' : '高格挡盾牌');
      mustAffixes.push({ label: `${lifeStatText} / ${esStatText}`, tier: 'must', statText: lifeStatText, minValue: minLifeFloor });
      if (topRes1) mustAffixes.push({ label: `${topRes1.label} ≥ +${targetResFloor}%`, tier: 'must', statText: topRes1.statText, minValue: targetResFloor });
      bonusAffixes.push({ label: '格挡几率 / 技能等级 / 暴击 / 混沌抗性', tier: 'bonus' });
      if (item && !facts.isUnique && facts.life < 40 && facts.es < 120 && facts.totalEleRes < 20) {
        issues.push('副手血盾与抗性偏弱');
        priority = 'P1';
      }
      tradeQuery = {
        label: `搜升级${slotCn}`,
        game,
        category: cat,
        rarity: 'rare',
        status: 'securable',
        price: { currency: budget.currency, max: budget.armourMax },
        stats: topRes1 ? [{ text: topRes1.statText, min: Math.max(20, targetResFloor - 5) }] : [],
        corrupted: false,
        limit: 12
      };
    }

    // Fold Goal roadmap override if present
    if (goalRoadmap) {
      if (goalRoadmap.priority === 'P0' && priority !== 'P0') priority = 'P0';
      else if (goalRoadmap.priority === 'P1' && priority === 'keep') priority = 'P1';
      issues.push(`大件路线 #${goalRoadmap.order}：${goalRoadmap.title}（${goalRoadmap.estimatedCost}）`);
      if (goalRoadmap.tradeHint) {
        altTradeQueries.unshift(goalRoadmap.tradeHint);
      }
    }

    const verdictMap: Record<SlotUpgradePriority, string> = {
      P0: '必换',
      P1: '优先升级',
      P2: '可优化',
      keep: '暂留'
    };

    const isJewelrySlot = slot === 'Ring' || slot === 'Ring2' || slot === 'Belt' || slot === 'Amulet';
    const levelGateThreshold = game === 'poe2' ? 78 : 70;
    const slotIlvlCap =
      level < levelGateThreshold
        ? Math.min(levelGateThreshold, level + (isJewelrySlot ? 3 : 1))
        : undefined;
    const withLevelCap = (q: TradeQueryHint): TradeQueryHint => {
      if (slotIlvlCap == null) return q;
      const existingMax = q.ilvl?.max;
      const maxVal = existingMax != null ? Math.min(existingMax, slotIlvlCap) : slotIlvlCap;
      const minVal = q.ilvl?.min != null ? Math.min(q.ilvl.min, Math.max(1, maxVal - 4)) : undefined;
      return {
        ...q,
        ilvl: {
          ...(minVal != null ? { min: minVal } : {}),
          max: maxVal
        }
      };
    };
    const cappedTradeQuery = withLevelCap(tradeQuery);
    const cappedAltQueries = altTradeQueries.map(withLevelCap);
    if (slotIlvlCap != null && !avoidNotes.some((n) => /需求等级|限制物等/.test(n))) {
      avoidNotes.push(`已按当前 Lv${level} 自动限制物等 ≤ ${slotIlvlCap}（防买到穿不了的高等级底子）`);
    }

    const budgetMax =
      slot === 'Weapon'
        ? budget.weaponMax
        : isJewelrySlot
          ? budget.jewelryMax
          : budget.armourMax;

    adviceList.push({
      slot,
      slotCn,
      priority,
      verdict: verdictMap[priority],
      archetype,
      currentItem: item
        ? {
            itemKey: item.itemKey,
            name: item.name,
            typeLine: item.typeLine,
            baseType: item.baseType,
            rarity: item.rarity,
            ilvl: item.ilvl,
            corrupted: item.corrupted,
            links: item.links,
            keyStats: summarizeKeyStats(item, facts)
          }
        : null,
      issues,
      recommendedBases,
      mustAffixes,
      bonusAffixes,
      avoidNotes,
      estimatedBudget: goalRoadmap?.estimatedCost ?? formatBudgetRange(budgetMax, budget.currencyCn),
      tradeQuery: cappedTradeQuery,
      altTradeQueries: cappedAltQueries.length > 0 ? cappedAltQueries : undefined
    });
  }

  return adviceList.sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority));
}

function normalizePriceUnit(listing: TradeListing, game: GameId): number | null {
  const amt = listing.price?.amount;
  const cur = (listing.price?.currency ?? '').toLowerCase();
  if (typeof amt !== 'number' || !Number.isFinite(amt) || amt <= 0) return null;
  // Approximate relative weights strictly for intra-search性价比 sorting (not reported as exchange rates!)
  if (cur === 'divine' || cur === '神圣石') return amt * (game === 'poe2' ? 80 : 120);
  if (cur === 'exalted' || cur === '崇高石') return amt;
  if (cur === 'chaos' || cur === '混沌石') return game === 'poe2' ? amt * 4 : amt;
  if (cur === 'alch' || cur === 'regal' || cur === 'vaal') return amt * 0.5;
  return amt;
}

function formatListingPrice(listing: TradeListing): string {
  if (!listing.price || listing.price.amount == null) return '无标价';
  return `${listing.price.amount} ${listing.price.currency ?? ''}`.trim();
}

/**
 * Screen, disqualify traps, and rank returned CN trade listings for a slot upgrade
 * by affix quality × cost-effectiveness (性价比).
 */
export function scoreAndRankTradeCandidates(opts: {
  advice: SlotUpgradeAdvice;
  searchResult: TradeSearchResult;
  queryUsed: TradeQueryHint;
  characterLevel: number;
  topK?: number;
}): SlotScoutResult {
  const { advice, searchResult, queryUsed, characterLevel } = opts;
  const topK = opts.topK ?? 3;
  const game = searchResult.game;

  const scored: Array<Omit<SlotScoutCandidate, 'rank'>> = [];
  const eliminated: SlotScoutEliminated[] = [];

  for (const listing of searchResult.listings) {
    const title =
      listing.item.name && listing.item.name !== listing.item.typeLine
        ? `${listing.item.name}（${listing.item.typeLine}）`
        : listing.item.typeLine || listing.item.baseType || '未知物品';
    const priceText = formatListingPrice(listing);

    // Hard disqualification: corrupted when we want craftable/socketable gear
    if (listing.item.corrupted && queryUsed.corrupted === false) {
      eliminated.push({ title, priceText, reason: '已腐化，无法打孔/补品质/工艺台改词' });
      continue;
    }

    const allMods = [
      ...(listing.item.implicitMods ?? []),
      ...(listing.item.fracturedMods ?? []),
      ...(listing.item.explicitMods ?? []),
      ...(listing.item.craftedMods ?? []),
      ...(listing.item.runeMods ?? [])
    ];
    const modsToParse = allMods.length > 0 ? allMods : listing.item.modsCn;

    const fakeItem: NormalizedItem = {
      itemKey: listing.listingId,
      slot: advice.slot,
      locationKind: 'trade',
      rarity: listing.item.rarity,
      name: listing.item.name,
      typeLine: listing.item.typeLine,
      baseType: listing.item.baseType,
      ilvl: listing.item.ilvl,
      corrupted: listing.item.corrupted,
      links: null,
      sockets: listing.item.sockets ?? null,
      socketCount: null,
      socketedCount: null,
      icon: null,
      modsText: modsToParse,
      rawModsText: modsToParse
    };
    const facts = parseItemFacts(fakeItem);

    let score = 20;
    const matched: string[] = [];
    const warnings: string[] = [];

    // Slot-specific quality scoring
    if (advice.slot === 'Weapon' && advice.archetype === 'trap') {
      if (facts.physPct >= 120) {
        score += 24;
        matched.push(`物理+${facts.physPct}%`);
      } else if (facts.physPct >= 85) {
        score += 16;
        matched.push(`物理+${facts.physPct}%`);
      }
      if (facts.hasFlatPhys) {
        const pts = facts.flatPhysAvg >= 22 ? 22 : 14;
        score += pts;
        matched.push(`高物理点伤(~${Math.round(facts.flatPhysAvg)})`);
      }
      if (facts.trapLevelBonus >= 4) {
        score += 26;
        matched.push(`+${facts.trapLevelBonus} 陷阱等级`);
      } else if (facts.trapLevelBonus >= 2) {
        score += 18;
        matched.push(`+${facts.trapLevelBonus} 陷阱等级`);
      }
      if (/发条陷阱/.test(listing.item.typeLine)) {
        score += 10;
        matched.push('发条(+1冷却次数)');
      } else if (/精工陷阱/.test(listing.item.typeLine)) {
        score += 8;
        matched.push('精工(+1陷阱上限)');
      } else if (/铅链陷阱/.test(listing.item.typeLine)) {
        score += 8;
        matched.push('铅链(自动重装)');
      } else if (/套索陷阱/.test(listing.item.typeLine)) {
        score -= 6;
        warnings.push('套索基底偏弱');
      }
      if (modsToParse.some((m) => /攻击技能的元素伤害提高\s*(?:[89]\d|1\d\d)%/.test(m))) {
        score += 12;
        matched.push('高攻击元素伤');
      }
      if (facts.cooldownRecovery > 0) {
        score += 8;
        matched.push(`冷却+${facts.cooldownRecovery}%`);
      }
      if (modsToParse.some((m) => /转化为魔力偷取/.test(m))) {
        score += 5;
        matched.push('魔力偷取');
      }
      if (facts.hasCrit) {
        score += 5;
        matched.push('暴击词缀');
      }
    } else {
      // Defensive / jewelry scoring
      if (facts.life >= 100) {
        score += 22;
        matched.push(`+${facts.life} 生命`);
      } else if (facts.life >= 65) {
        score += 15;
        matched.push(`+${facts.life} 生命`);
      } else if (facts.life >= 40) {
        score += 8;
        matched.push(`+${facts.life} 生命`);
      }

      if (facts.moveSpeed >= 30) {
        score += 22;
        matched.push(`移速+${facts.moveSpeed}%`);
      } else if (facts.moveSpeed >= 25) {
        score += 15;
        matched.push(`移速+${facts.moveSpeed}%`);
      }

      // Check resistance matches against must/bonus affix targets
      const targetResTexts = [...advice.mustAffixes, ...advice.bonusAffixes]
        .map((a) => a.statText)
        .filter((t): t is string => Boolean(t && /抗性/.test(t)));

      let targetResSum = 0;
      if (targetResTexts.includes('火焰抗性') && facts.fireRes > 0) {
        targetResSum += facts.fireRes;
        matched.push(`火抗+${facts.fireRes}%`);
      }
      if (targetResTexts.includes('冰霜抗性') && facts.coldRes > 0) {
        targetResSum += facts.coldRes;
        matched.push(`冰抗+${facts.coldRes}%`);
      }
      if (targetResTexts.includes('闪电抗性') && facts.lightningRes > 0) {
        targetResSum += facts.lightningRes;
        matched.push(`雷抗+${facts.lightningRes}%`);
      }
      if (targetResTexts.includes('混沌抗性') && facts.chaosRes > 0) {
        targetResSum += facts.chaosRes;
        matched.push(`混抗+${facts.chaosRes}%`);
      }
      if (targetResSum > 0) {
        score += Math.min(36, Math.round(targetResSum * 0.55));
      } else if (facts.totalEleRes >= 40) {
        score += 14;
        matched.push(`元素抗合计+${facts.totalEleRes}%`);
      }

      if (facts.skillLevelBonus > 0) {
        score += Math.min(28, facts.skillLevelBonus * 10);
        matched.push(`+${facts.skillLevelBonus} 技能等级`);
      }
      if (facts.spirit > 0) {
        score += Math.min(18, Math.round(facts.spirit * 0.4));
        matched.push(`+${facts.spirit} 精魂`);
      }
      if (facts.hasAttackFlat && (advice.archetype === 'trap' || advice.archetype === 'attack')) {
        score += 10;
        matched.push('攻击点伤');
      }
      if (advice.slot === 'Belt') {
        if (modsToParse.some((m) => /药剂回复量立即生效/.test(m))) {
          score += 12;
          matched.push('20% 药剂瞬回');
        }
        if (modsToParse.some((m) => /具有\s*2\s*个.*咒符/.test(m))) {
          score += 8;
          matched.push('2 咒符位');
        }
        if (modsToParse.some((m) => /药剂每秒获得/.test(m))) {
          score += 8;
          matched.push('药剂自动充能');
        }
      }
    }

    // Open affix bonus
    if (listing.item.affixes) {
      const openTotal = listing.item.affixes.openPrefixes + listing.item.affixes.openSuffixes;
      if (openTotal > 0) {
        score += Math.min(8, openTotal * 4);
        const openParts = [
          listing.item.affixes.openPrefixes > 0 ? `空${listing.item.affixes.openPrefixes}前` : null,
          listing.item.affixes.openSuffixes > 0 ? `空${listing.item.affixes.openSuffixes}后` : null
        ].filter(Boolean);
        matched.push(openParts.join('/'));
      }
    }

    // Warnings (non-fatal traps to surface honestly)
    const highLevelRiskThreshold = game === 'poe2' ? 78 : 70;
    if (
      listing.item.ilvl != null &&
      characterLevel < highLevelRiskThreshold &&
      listing.item.ilvl > characterLevel + 5
    ) {
      score -= 15;
      warnings.push(`iLvl ${listing.item.ilvl}，买前核对需求等级 ≤ ${characterLevel}`);
    }
    if ((listing.item.craftedMods?.length ?? 0) > 0) {
      warnings.push(`含工艺词缀（${listing.item.craftedMods!.slice(0, 1).join('')}）`);
    }
    if (listing.item.corrupted) {
      score -= 15;
      warnings.push('已腐化（不可再改词/打孔）');
    }

    const clampedScore = Math.max(0, Math.min(100, Math.round(score)));
    const priceUnits = normalizePriceUnit(listing, game);
    // Value score rewards high quality AND strong affordability (log-scaled price curve so 2E gems shine without letting 1E trash beat 5E monsters)
    const affordabilityFactor = priceUnits != null ? 1 / (1 + Math.log2(Math.max(1, priceUnits)) * 0.14) : 0.7;
    const valueScore = Math.round(clampedScore * affordabilityFactor * 10) / 10;

    if (clampedScore < 32 && matched.length <= 1) {
      eliminated.push({ title, priceText, reason: `有效核心词缀偏少（得分 ${clampedScore}）` });
      continue;
    }

    scored.push({
      listing,
      score: clampedScore,
      valueScore,
      priceText,
      matchedAffixes: matched.slice(0, 6),
      warnings,
      reason:
        matched.length > 0
          ? `命中 ${matched.slice(0, 4).join(' + ')}${warnings.length ? `（留意：${warnings[0]}）` : ''}`
          : `基础词缀可用（得分 ${clampedScore}）`
    });
  }

  scored.sort((a, b) => b.valueScore - a.valueScore || b.score - a.score);
  const topCandidates: SlotScoutCandidate[] = scored.slice(0, topK).map((entry, idx) => ({
    rank: idx + 1,
    ...entry
  }));

  // Record a few skipped candidates beyond topK for transparency if eliminated is short
  if (eliminated.length < 3 && scored.length > topK) {
    for (const extra of scored.slice(topK, topK + (3 - eliminated.length))) {
      const title =
        extra.listing.item.name && extra.listing.item.name !== extra.listing.item.typeLine
          ? `${extra.listing.item.name}（${extra.listing.item.typeLine}）`
          : extra.listing.item.typeLine || extra.listing.item.baseType || '候选';
      eliminated.push({
        title,
        priceText: extra.priceText,
        reason: `性价比低于 Top-${topK}（词缀分 ${extra.score} / 性价比 ${extra.valueScore}）`
      });
    }
  }

  const notes: string[] = [];
  if (searchResult.total === 0) {
    notes.push('当前过滤条件命中 0 件，可点击「填入市集手搜」放宽 1 条词缀或预算上限再试。');
  } else if (topCandidates.length === 0) {
    notes.push(`市集返回 ${searchResult.returned} 件，但全部因腐化/词缀不足被筛除，建议放宽条件或换备选方案。`);
  }

  return {
    game,
    slot: advice.slot,
    slotCn: advice.slotCn,
    strategyLabel: queryUsed.label,
    queryUsed,
    tradeUrl: searchResult.tradeUrl ?? null,
    totalMatched: searchResult.total,
    returnedCount: searchResult.returned,
    freshness: searchResult.freshness ?? null,
    currencyStats: searchResult.currencyStats,
    topCandidates,
    eliminated: eliminated.slice(0, 5),
    notes
  };
}

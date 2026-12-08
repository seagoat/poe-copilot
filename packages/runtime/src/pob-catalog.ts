import fs from 'node:fs';
import path from 'node:path';
import type {
  GameId,
  PobAgPreset,
  PobCatalogPayload,
  PobQuickModPreset,
  PobSpectreCatalogEntry
} from '@poe-copilot/core';

interface CorpseFamilyMeta {
  cnBase: string;
  aliases?: string[];
  buffNote: string;
  popular?: boolean;
}

/**
 * Official Tencent CN corpse names (aligned with poe.game.qq.com/api/trade/data/items `corpse` catalog)
 * keyed by base English monster name in PoB1 Data/Spectres.lua.
 * Automatically generates 完美 (Perfect) / 普通 / 残次 (Imperfect) entries against verified PoB IDs.
 */
const CORPSE_FAMILY_CN: Record<string, CorpseFamilyMeta> = {
  'Guardian Turtle': {
    cnBase: '守卫巨龟',
    aliases: ['守护灵龟', '守护者海龟', '坚定龟', '护甲龟', '物理减伤'],
    buffNote: '坚定光环（护甲）+ 5% 物理减伤',
    popular: true
  },
  'Hulking Miscreation': {
    cnBase: '笨重畸怪',
    aliases: ['魁梧造物', '构装体增伤', '畸怪'],
    buffNote: '构装体/召唤物 +100% 伤害 & +30% 攻速',
    popular: true
  },
  'Conjuror of Rot': {
    cnBase: '腐化咒师',
    aliases: ['腐败咒师', '腐败侍卫', '怨毒光环', '持续伤害', '毒召唤'],
    buffNote: '怨毒光环 Malevolence（持续伤害更多 + 技能持续时间，毒召唤核心）',
    popular: true
  },
  'Astral Lich': {
    cnBase: '星界巫妖',
    aliases: ['怨毒光环', '时空锁链', '持续伤害', '巫妖'],
    buffNote: '怨毒光环 Malevolence + 击中施加时空锁链',
    popular: true
  },
  'Adherent of Zarokh': {
    cnBase: '扎洛卡信徒',
    aliases: ['扎洛卡', '愤怒光环', '火焰点伤'],
    buffNote: '愤怒光环 Anger（附加火焰点伤）',
    popular: true
  },
  'Forest Tiger': {
    cnBase: '森林猛虎',
    aliases: ['迅捷虎', '迅捷光环', '绿球', '狂怒球'],
    buffNote: '迅捷光环 Haste + 全队狂怒球（绿球）',
    popular: true
  },
  'Forest Warrior': {
    cnBase: '森林战士',
    aliases: ['猛攻', '扑杀'],
    buffNote: '猛攻 + 扑杀光环',
    popular: true
  },
  Warlord: {
    cnBase: '督军',
    aliases: ['军阀', '活力光环', '红球', '耐力球'],
    buffNote: '活力光环 Vitality + 全队耐力球（红球）',
    popular: true
  },
  'Primal Thunderbird': {
    cnBase: '原始雷鸟',
    aliases: ['优雅光环', '感电', '雷鸟'],
    buffNote: '优雅光环 Grace + 闪电感电',
    popular: true
  },
  'Spirit of Fortune': {
    cnBase: '运势之魂',
    aliases: ['幸运之灵', '财富之灵', '雷霆光环', '闪电幸运'],
    buffNote: '雷霆光环 Wrath + 闪电伤害幸运',
    popular: true
  },
  'Naval Officer': {
    cnBase: '海军军官',
    aliases: ['精准光环', '护体'],
    buffNote: '精准光环 Precision + 护体',
    popular: true
  },
  'Judgemental Spirit': {
    cnBase: '审判之魂',
    aliases: ['审判之灵', '纪律光环', '混沌点伤'],
    buffNote: '纪律光环 Discipline + 附加混沌伤害',
    popular: true
  },
  'Pain Artist': {
    cnBase: '苦痛尊师',
    aliases: ['痛苦大师', '狂热光环', '暴击伤害'],
    buffNote: '狂热光环 Zealotry + 暴击伤害加成',
    popular: true
  },
  Blasphemer: {
    cnBase: '亵渎者',
    aliases: ['诅咒', '额外诅咒', '惩戒', '衰弱'],
    buffNote: '多诅咒光环（衰弱/脆弱/时空锁链）+ 额外诅咒上限',
    popular: true
  },
  'Dark Marionette': {
    cnBase: '黑暗木偶',
    aliases: ['暗黑木偶', '木偶', '自爆', '自动复活'],
    buffNote: '死亡火焰爆炸 + 1秒自动复活',
    popular: true
  },
  Meatsack: {
    cnBase: '血肉皮囊',
    aliases: ['肉袋', '召唤物生命'],
    buffNote: '超高血量肉盾（召唤物最大生命光环）',
    popular: true
  },
  'Shadow Construct': {
    cnBase: '暗影构造体',
    aliases: ['影魔构装体', '闪电点伤'],
    buffNote: '附加闪电伤害光环',
    popular: true
  },
  'Spider Matriarch': {
    cnBase: '蛛巢主母',
    aliases: ['蜘蛛主母', '凋零', '毒召唤'],
    buffNote: '凋零 Wither + 混沌/中毒辅助',
    popular: true
  },
  'Blood Demon': {
    cnBase: '血魔',
    aliases: ['骄傲光环', '物理易伤'],
    buffNote: '骄傲光环 Pride（敌人承受更多物理伤害）',
    popular: true
  },
  'Sanguimancer Demon': {
    cnBase: '血咒恶魔',
    aliases: ['流血增伤', '脆弱'],
    buffNote: '敌人流血/增伤辅助',
    popular: true
  },
  'Dancing Sword': {
    cnBase: '舞动之剑',
    buffNote: '近战旋风/物理输出灵体'
  },
  'Needle Horror': {
    cnBase: '飞棘魔',
    buffNote: '穿刺/物理弹幕输出'
  },
  'Serpent Warrior': {
    cnBase: '蠕蛇战士',
    aliases: ['蛇战士', '中毒'],
    buffNote: '混沌/中毒攻击灵体'
  },
  'Sawblade Horror': {
    cnBase: '锯刃魔',
    buffNote: '旋风斩物理输出'
  },
  'Slashing Horror': {
    cnBase: '乱刃魔',
    buffNote: '双重打击近战输出'
  },
  'Fiery Cannibal': {
    cnBase: '炽焰食人族',
    buffNote: '火焰弹幕/点燃输出'
  },
  'Frozen Cannibal': {
    cnBase: '冰封食人族',
    buffNote: '冰霜投射物/冰缓输出'
  },
  'Druidic Alchemist': {
    cnBase: '德鲁伊炼金师',
    buffNote: '毒瓶/药剂效果辅助'
  },
  Hydra: {
    cnBase: '九头蛇',
    buffNote: '冰霜投射物输出灵体'
  },
  'Primal Demiurge': {
    cnBase: '原始匠神',
    buffNote: '法力/能量护盾相关辅助'
  },
  'Runic Skeleton': {
    cnBase: '符文魔侍',
    buffNote: '冰霜法术/符文输出'
  },
  'Dark Reaper': {
    cnBase: '黑暗死神',
    buffNote: '物理流血输出灵体'
  },
  'Half-remembered Goliath': {
    cnBase: '遗世巨像',
    buffNote: '高护甲近战肉盾'
  },
  'Eldritch Eye': {
    cnBase: '古灵之目',
    aliases: ['暴击率光环'],
    buffNote: '暴击率光环/远程法术'
  },
  'Escaped Prototype': {
    cnBase: '逃逸原型',
    buffNote: '火焰/熔岩攻击灵体'
  },
  'Restless Knight': {
    cnBase: '不息骑士',
    aliases: ['亡灵骑士', '死亡骑士'],
    buffNote: '冰霜震地/近战肉盾'
  },
  Riftcaster: {
    cnBase: '裂隙施法者',
    buffNote: '烈焰爆破远程法术'
  },
  'Shadow Berserker': {
    cnBase: '暗影狂战士',
    buffNote: '物理重击近战输出'
  }
};

const CLASSIC_SPECTRE_CN: Record<string, { cnName: string; aliases?: string[]; buffNote: string }> = {
  'Metadata/Monsters/BloodChieftain/MonkeyChiefBloodEnrage2': {
    cnName: '冥界银背兽',
    aliases: ['冥界背猴', '冥界银背猿', '绿球猴', '绿球', '狂怒球', '狂怒球猴'],
    buffNote: '全队狂怒球（绿球）战吼，身板较硬（A2/A6 河道抓取）'
  },
  'Metadata/Monsters/BloodChieftain/MonkeyChiefBloodEnrage': {
    cnName: '冷血酋长',
    aliases: ['绿球猴', '绿球', '狂怒球', '狂怒球猴', '血猿酋长'],
    buffNote: '全队狂怒球（绿球）战吼（A2 破旧桥/A7 灰烬原抓取）'
  },
  'Metadata/Monsters/BloodChieftain/MonkeyChiefBloodParasite': {
    cnName: '宿主酋长',
    aliases: ['寄主酋长', '蓝球猴', '蓝球', '暴击球', '暴击球猴'],
    buffNote: '全队暴击球（蓝球）战吼（A6 河道/A7 灰烬原抓取）'
  },
  'Metadata/Monsters/LeagueHellscape/PaleFaction/HellscapePaleElite2Spectre': {
    cnName: '苍白炽天使',
    aliases: ['易伤', '承受伤害提高'],
    buffNote: '敌人承受伤害提高 15% + 行动减速'
  },
  'Metadata/Monsters/AtlasExiles/AdjudicatorInfluenceMonsters/AdjudicatorGrandMasterSpectre': {
    cnName: '竞技场大师',
    aliases: ['角斗场大师', '增伤攻速'],
    buffNote: '周期性 +20% 伤害 / 攻速 / 移速'
  },
  'Metadata/Monsters/WarHero/WarHeroCasterAtlasUber': {
    cnName: '幽灵领袖',
    aliases: ['行动速度'],
    buffNote: '行动速度提高 20%'
  },
  'Metadata/Monsters/LeagueBetrayal/BetrayalSyndicateOperativeSpectre': {
    cnName: '辛迪加特工',
    aliases: ['特工'],
    buffNote: '经典高频物理投射物输出灵体'
  },
  'Metadata/Monsters/HolyFireElemental/HolyFireElementalSolarisBeam': {
    cnName: '太阳军卫',
    aliases: ['火卫', '日耀军卫'],
    buffNote: '经典火焰法术清图灵体'
  },
  'Metadata/Monsters/Daemon/DaemonSlaveDriver': {
    cnName: '驱奴者',
    buffNote: '经典闪电陷阱输出灵体'
  },
  'Metadata/Monsters/KaomWarrior/KaomWarrior7': {
    cnName: '图克哈玛先锋',
    aliases: ['图腾怪', '灼热图腾'],
    buffNote: '灼热光线图腾（降火抗）'
  },
  'Metadata/Monsters/WickerMan/WickerMan': {
    cnName: '诡异行者',
    aliases: ['柳条人', '正义之火'],
    buffNote: '经典范围正火燃烧灵体'
  },
  'Metadata/Monsters/LeagueCrucible/CrucibleMonsterFrostbearerSpectre': {
    cnName: '锻造霜行者',
    aliases: ['霜行者', '冰弹'],
    buffNote: '高频冰霜迫击炮清图/攻坚灵体'
  },
  'Metadata/Monsters/LeagueBreach/BreachColdMonsterSpectre': {
    cnName: '托尔之徒',
    aliases: ['雪域', '减伤'],
    buffNote: '雪域阵：15% 减伤 + 20% 攻击/法术闪避'
  }
};

export const AG_UNIQUE_PRESETS: PobAgPreset[] = [
  {
    id: 'ag-garb',
    slot: 'Body Armour',
    cnName: '无常法袍',
    enName: 'Garb of the Ephemeral',
    effectNote: '附近友军行动速度不低于基础值（免冰缓/时空锁链）+ 附近敌人无法暴击',
    itemText: [
      'Rarity: UNIQUE',
      'Garb of the Ephemeral',
      "Savant's Robe",
      'Item Level: 84',
      'Implicits: 0',
      'Gain a Divinity Charge every second',
      '180% increased Energy Shield',
      '+10 to Maximum Energy Shield per 100 Maximum Life',
      "Nearby Allies' Action Speed cannot be modified to below base value",
      'Nearby Enemies cannot deal Critical Strikes'
    ].join('\n')
  },
  {
    id: 'ag-doppelganger',
    slot: 'Body Armour',
    cnName: '变形者外衣',
    enName: 'Doppelgänger Guise',
    effectNote: '守卫自身极硬（40% 物/混减伤 + 受击回血）',
    itemText: [
      'Rarity: UNIQUE',
      'Doppelgänger Guise',
      'Sadist Garb',
      'Item Level: 84',
      'Implicits: 0',
      '40% less Physical Damage taken while Sane',
      '40% less Chaos Damage taken while Sane',
      'Regenerate 10% of Life over one second when Hit while Sane'
    ].join('\n')
  },
  {
    id: 'ag-gruthkul',
    slot: 'Body Armour',
    cnName: '欺诈獠牙',
    enName: "Gruthkul's Pelt",
    effectNote: '守卫高血 + 每秒 10% 生命再生（低成本肉衣）',
    itemText: [
      'Rarity: UNIQUE',
      "Gruthkul's Pelt",
      'Wyrmscale Doublet',
      'Item Level: 80',
      'Implicits: 0',
      '+200 to maximum Life',
      '+30% to Cold Resistance',
      'Regenerate 10% of Life per second'
    ].join('\n')
  },
  {
    id: 'ag-kingmaker',
    slot: 'Weapon 1',
    cnName: '王者之刃',
    enName: 'Kingmaker',
    effectNote: '附近友军 +10 护体、扑杀、+50% 暴击伤害加成、+30% 物品稀有度',
    itemText: [
      'Rarity: UNIQUE',
      'Kingmaker',
      'Despot Axe',
      'Item Level: 84',
      'Implicits: 0',
      'Nearby Allies have 30% increased Item Rarity',
      'Nearby Allies have Culling Strike',
      'Nearby Allies have +50% to Critical Strike Multiplier',
      'Nearby Allies have +10 to Fortification'
    ].join('\n')
  },
  {
    id: 'ag-dying-breath',
    slot: 'Weapon 1',
    cnName: '幽魂之息',
    enName: 'Dying Breath',
    effectNote: '低成本过渡：附近友军 +18% 伤害、附近敌人诅咒效果 +18%',
    itemText: [
      'Rarity: UNIQUE',
      'Dying Breath',
      'Iron Staff',
      'Item Level: 75',
      'Implicits: 0',
      'Nearby Enemies have 18% increased Effect of Curses on them',
      'Nearby Allies gain 18% increased Damage'
    ].join('\n')
  },
  {
    id: 'ag-crown-tyrant-white',
    slot: 'Helmet',
    cnName: '暴君王冠（白孔·混沌点伤）',
    enName: 'Crown of the Tyrant',
    effectNote: '附近敌人 -10% 全抗 + 友军附加 47–61 混沌伤害（毒系毕业）',
    itemText: [
      'Rarity: UNIQUE',
      'Crown of the Tyrant',
      'Magistrate Crown',
      'Sockets: W',
      'Item Level: 84',
      'Implicits: 0',
      'Has 1 Socket',
      '+150 to maximum Life',
      'Nearby Enemies have -10% to all Resistances',
      'You and Nearby Allies have 47 to 61 added Chaos Damage per White Socket'
    ].join('\n')
  },
  {
    id: 'ag-leer-cast',
    slot: 'Helmet',
    cnName: '共鸣之面',
    enName: 'Leer Cast',
    effectNote: '低成本过渡：你与附近友军伤害提高 50%',
    itemText: [
      'Rarity: UNIQUE',
      'Leer Cast',
      'Festival Mask',
      'Item Level: 75',
      'Implicits: 0',
      '+30 to Dexterity',
      '+60 to maximum Life',
      'You and nearby Allies gain 50% increased Damage'
    ].join('\n')
  },
  {
    id: 'ag-asenath',
    slot: 'Gloves',
    cnName: '安赛娜丝的安抚之语',
    enName: "Asenath's Gentle Touch",
    effectNote: '击中施加时空锁链 + 死亡爆炸清图',
    itemText: [
      'Rarity: UNIQUE',
      "Asenath's Gentle Touch",
      'Silk Gloves',
      'Item Level: 82',
      'Implicits: 0',
      '+30 to Intelligence',
      '+70 to maximum Life',
      'Curse Enemies with Temporal Chains on Hit'
    ].join('\n')
  },
  {
    id: 'ag-gravebind',
    slot: 'Gloves',
    cnName: '坟场之链',
    enName: 'Gravebind',
    effectNote: '附近敌人死亡算作守卫击杀（配合爆炸/稀有度）',
    itemText: [
      'Rarity: UNIQUE',
      'Gravebind',
      'Hydrascale Gauntlets',
      'Item Level: 80',
      'Implicits: 0',
      'Nearby Enemies Killed by anyone count as being Killed by you instead'
    ].join('\n')
  },
  {
    id: 'ag-legacy-of-fury',
    slot: 'Boots',
    cnName: '毁灭的逼近',
    enName: 'Legacy of Fury',
    effectNote: '附近敌人灼烧（降元素抗）+ 清图燃烧扩散',
    itemText: [
      'Rarity: UNIQUE',
      'Legacy of Fury',
      'Wyrmscale Boots',
      'Item Level: 84',
      'Implicits: 0',
      'Scorch Enemies in your Presence',
      '30% increased Movement Speed'
    ].join('\n')
  },
  {
    id: 'ag-windscream',
    slot: 'Boots',
    cnName: '恶风足迹',
    enName: 'Windscream',
    effectNote: '可施加额外 1 个诅咒 + 全元素抗性',
    itemText: [
      'Rarity: UNIQUE',
      'Windscream',
      'Reinforced Greaves',
      'Item Level: 80',
      'Implicits: 0',
      '+15% to all Elemental Resistances',
      'You can apply an additional Curse'
    ].join('\n')
  }
];

export const QUICK_MOD_PRESETS: PobQuickModPreset[] = [
  { label: '+10% 混沌抗', modLine: '+10% to Chaos Resistance' },
  { label: '+15% 混沌抗', modLine: '+15% to Chaos Resistance' },
  { label: '+15% 全元素抗', modLine: '+15% to all Elemental Resistances' },
  { label: '+50 最大生命', modLine: '+50 to maximum Life' },
  { label: '+80 最大生命', modLine: '+80 to maximum Life' },
  { label: '+20% 召唤物伤害', modLine: 'Minions deal 20% increased Damage' },
  { label: '+15% 召唤攻/施速', modLine: 'Minions have 15% increased Attack and Cast Speed' },
  { label: '+10% 法术压制', modLine: '+10% chance to Suppress Spell Damage' },
  { label: '+5% 格挡几率', modLine: '+5% Chance to Block Attack Damage' }
];

export const CUSTOM_COMBAT_PRESETS = [
  {
    label: '王者之刃光环（扑杀/护体/爆伤）',
    note: '如果尚未写入 AG ItemSet，可直接用自定义词缀模拟王者之刃',
    lines: [
      'Nearby Allies have Culling Strike',
      'Minions have +50% to Critical Strike Multiplier',
      'Nearby Allies have +10 to Fortification'
    ]
  },
  {
    label: '暴君王冠白孔（-10%全抗 + 混沌点伤）',
    note: '模拟幻化守卫暴君王冠对毒系召唤的增益',
    lines: ['Nearby Enemies have -10% to all Resistances', 'Minions have 47 to 61 added Chaos Damage']
  },
  {
    label: '无常法袍（附近敌人无法暴击）',
    note: '大幅提升生存与 EHP',
    lines: ['Nearby Enemies cannot deal Critical Strikes']
  },
  {
    label: '共鸣之面 + 幽魂之息（过渡守卫）',
    note: '召唤物 +68% 伤害 + 18% 诅咒效果',
    lines: [
      'Minions deal 68% increased Damage',
      'Nearby Enemies have 18% increased Effect of Curses on them'
    ]
  }
];

let cachedSpectres: PobSpectreCatalogEntry[] | null = null;
let cachedViscera: string[] | null = null;

export function loadVisceraCatalog(): string[] {
  if (cachedViscera) return cachedViscera;
  const candidates = [
    process.env.POE_TRADE_ITEMS_JSON ?? null,
    'E:/worksrc/poe-trade-mcp/cache/catalog/poe1/items.json'
  ];
  const filePath = candidates.find((c) => c && fs.existsSync(c));
  if (!filePath) {
    cachedViscera = [];
    return cachedViscera;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
      data?: { result?: Array<{ id?: string; entries?: Array<{ type?: string }> }> };
      result?: Array<{ id?: string; entries?: Array<{ type?: string }> }>;
    };
    const cats = parsed.data?.result ?? parsed.result ?? [];
    const cat = cats.find((c) => c.id === 'viscera');
    const names = Array.from(
      new Set(
        (cat?.entries ?? [])
          .map((e) => (typeof e.type === 'string' ? e.type.trim() : ''))
          .filter(Boolean)
      )
    ).sort((a, b) => a.localeCompare(b, 'zh-CN'));
    cachedViscera = names;
    return cachedViscera;
  } catch {
    cachedViscera = [];
    return cachedViscera;
  }
}

function resolvePob1SpectresPath(): string | null {
  const candidates = [
    process.env.POB1_ROOT ? path.join(process.env.POB1_ROOT, 'src', 'Data', 'Spectres.lua') : null,
    'E:/worksrc/PathOfBuildingCommunity/PathOfBuilding/src/Data/Spectres.lua'
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

function loadPoeCharmMonstersCsv(): Map<string, string> {
  const map = new Map<string, string>();
  const candidates = [
    process.env.POECHARM_MONSTERS_CSV ?? null,
    'D:/PoeCharm/Data/Translate/zh-rCN/Monsters.csv'
  ];
  const csvPath = candidates.find((c) => c && fs.existsSync(c));
  if (!csvPath) return map;

  try {
    const lines = fs.readFileSync(csvPath, 'utf8').split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      const m = line.match(/^(?:"([^"]+)"|([^,]+)),(?:"([^"]+)"|(.+))$/);
      if (!m) continue;
      const en = (m[1] ?? m[2] ?? '').trim();
      const cn = (m[3] ?? m[4] ?? '').trim();
      if (en && cn) {
        map.set(en.toLowerCase(), cn);
      }
    }
  } catch {
    // non-fatal optional translation file
  }
  return map;
}

function resolveCorpseTranslation(enName: string): {
  cnName: string;
  aliases: string[];
  buffNote: string;
  popular: boolean;
} | null {
  let tier: 'perfect' | 'imperfect' | 'mid' = 'mid';
  let base = enName;
  if (enName.startsWith('Perfect ')) {
    tier = 'perfect';
    base = enName.slice('Perfect '.length);
  } else if (enName.startsWith('Imperfect ')) {
    tier = 'imperfect';
    base = enName.slice('Imperfect '.length);
  }

  const fam = CORPSE_FAMILY_CN[base];
  if (!fam) return null;

  const prefix = tier === 'perfect' ? '完美' : tier === 'imperfect' ? '残次' : '';
  const tierNote = tier === 'perfect' ? '' : tier === 'imperfect' ? '（残次阶）' : '（中阶）';
  const cnName = `${prefix}${fam.cnBase}`;
  const aliases = (fam.aliases ?? []).flatMap((a) => (prefix ? [`${prefix}${a}`, a] : [a]));

  return {
    cnName,
    aliases,
    buffNote: `${fam.buffNote}${tierNote}`,
    popular: tier === 'perfect' && Boolean(fam.popular)
  };
}

export function loadSpectreCatalog(): PobSpectreCatalogEntry[] {
  if (cachedSpectres) return cachedSpectres;

  const entries: PobSpectreCatalogEntry[] = [];
  const seen = new Set<string>();
  const luaPath = resolvePob1SpectresPath();
  const poeCharmCn = loadPoeCharmMonstersCsv();

  if (luaPath) {
    try {
      const txt = fs.readFileSync(luaPath, 'utf8');
      const rx = /minions\["([^"]+)"\]\s*=\s*\{\s*\r?\n\s*name\s*=\s*"([^"]+)"/g;
      let m: RegExpExecArray | null;
      while ((m = rx.exec(txt)) !== null) {
        const id = m[1];
        const enName = m[2];
        if (seen.has(id)) continue;
        seen.add(id);

        const classic = CLASSIC_SPECTRE_CN[id];
        const corpse = resolveCorpseTranslation(enName);
        const csvCn = poeCharmCn.get(enName.toLowerCase()) ?? null;

        const cnName = classic?.cnName ?? corpse?.cnName ?? csvCn;
        const aliases = [
          ...(classic?.aliases ?? []),
          ...(corpse?.aliases ?? []),
          ...(csvCn && csvCn !== cnName ? [csvCn] : [])
        ];
        const buffNote = classic?.buffNote ?? corpse?.buffNote ?? null;
        const popular = Boolean(classic) || Boolean(corpse?.popular);

        entries.push({
          id,
          enName,
          cnName,
          aliases: aliases.length > 0 ? Array.from(new Set(aliases)) : undefined,
          buffNote,
          popular
        });
      }
    } catch {
      // fall through to curated fallback
    }
  }

  // Ensure curated classic spectres are present even if Spectres.lua wasn't readable
  for (const [id, meta] of Object.entries(CLASSIC_SPECTRE_CN)) {
    if (!seen.has(id)) {
      entries.push({
        id,
        enName: id.split('/').pop() ?? id,
        cnName: meta.cnName,
        aliases: meta.aliases,
        buffNote: meta.buffNote,
        popular: true
      });
    }
  }

  entries.sort((a, b) => {
    if (Boolean(a.popular) !== Boolean(b.popular)) return a.popular ? -1 : 1;
    const aHasCn = Boolean(a.cnName);
    const bHasCn = Boolean(b.cnName);
    if (aHasCn !== bHasCn) return aHasCn ? -1 : 1;
    return (a.cnName || a.enName).localeCompare(b.cnName || b.enName, 'zh-CN');
  });

  cachedSpectres = entries;
  return entries;
}

function tokenizeQuery(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[\s()（）[\]【】,，.。/·|、\-+]+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

function scoreSpectreMatch(entry: PobSpectreCatalogEntry, rawQuery: string, tokens: string[]): number {
  const cn = (entry.cnName ?? '').toLowerCase();
  const aliases = (entry.aliases ?? []).map((a) => a.toLowerCase());
  const en = entry.enName.toLowerCase();
  const id = entry.id.toLowerCase();
  const note = (entry.buffNote ?? '').toLowerCase();
  const fullHaystack = [cn, ...aliases, en, id, note].join(' ');

  if (cn === rawQuery || aliases.includes(rawQuery) || en === rawQuery) return 1000;
  if (cn.includes(rawQuery) || aliases.some((a) => a.includes(rawQuery))) return 500 + (entry.popular ? 50 : 0);
  if (en.includes(rawQuery) || id.includes(rawQuery)) return 400 + (entry.popular ? 50 : 0);

  if (tokens.length > 0 && tokens.every((t) => fullHaystack.includes(t))) {
    const primaryHits = tokens.filter((t) => cn.includes(t) || aliases.some((a) => a.includes(t)) || en.includes(t)).length;
    return 200 + primaryHits * 30 + (entry.popular ? 40 : 0);
  }

  return 0;
}

export const POE2_QUICK_MOD_PRESETS: PobQuickModPreset[] = [
  { label: '+15% 全元素抗', modLine: '+15% to all Elemental Resistances' },
  { label: '+15% 混沌抗', modLine: '+15% to Chaos Resistance' },
  { label: '+100 最大生命', modLine: '+100 to maximum Life' },
  { label: '+100 最大护盾', modLine: '+100 to maximum Energy Shield' },
  { label: '+30 精魂 Spirit', modLine: '+30 to Spirit' },
  { label: '+15% 攻速', modLine: '15% increased Attack Speed' },
  { label: '+15% 施法速度', modLine: '15% increased Cast Speed' },
  { label: '+25% 暴击伤害加成', modLine: '+25% to Critical Damage Bonus' },
  { label: '+10% 格挡几率', modLine: '+10% to Block chance' }
];

export const POE2_CUSTOM_COMBAT_PRESETS = [
  {
    label: '敌人感电 Shock (+20% 易伤)',
    note: '模拟 PoE2 常规感电（默认 20% 承受伤害提高）',
    lines: ['Enemies take 20% increased Damage']
  },
  {
    label: '元素抗性暴露 Exposure (-20%)',
    note: '模拟火焰/冰霜/闪电暴露减抗',
    lines: ['Nearby Enemies have -20% to all Elemental Resistances']
  },
  {
    label: '+30 精魂 Spirit 空间测试',
    note: '模拟项链/护甲新增精魂词缀后的光环承载余量',
    lines: ['+30 to Spirit']
  },
  {
    label: '全域攻速/施速 +20%（药剂/技能增益模拟）',
    note: '模拟战斗中常驻速度类 Buff',
    lines: ['20% increased Attack and Cast Speed']
  }
];

export function getPobCatalog(query?: string, limit = 80, game: GameId = 'poe1'): PobCatalogPayload {
  if (game === 'poe2') {
    return {
      spectres: [],
      agPresets: [],
      visceraCatalog: [],
      quickMods: POE2_QUICK_MOD_PRESETS,
      customCombatPresets: POE2_CUSTOM_COMBAT_PRESETS
    };
  }
  const all = loadSpectreCatalog();
  const rawQuery = (query ?? '').trim().toLowerCase();
  let filtered = all;

  if (rawQuery) {
    const tokens = tokenizeQuery(rawQuery);
    const scored = all
      .map((s) => ({ entry: s, score: scoreSpectreMatch(s, rawQuery, tokens) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score);
    filtered = scored.map((x) => x.entry);
  }

  return {
    spectres: filtered.slice(0, Math.min(Math.max(limit, 20), 200)),
    agPresets: AG_UNIQUE_PRESETS,
    visceraCatalog: loadVisceraCatalog(),
    quickMods: QUICK_MOD_PRESETS,
    customCombatPresets: CUSTOM_COMBAT_PRESETS
  };
}

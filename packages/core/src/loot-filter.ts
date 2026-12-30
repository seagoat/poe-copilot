import type {
  BuildGoalSpec,
  CharacterSnapshot,
  DiagnosticReport,
  GameId,
  ShoppingListItem
} from './types.js';

export interface LootFilterValidationIssue {
  line: number;
  severity: 'error' | 'warning';
  code: string;
  message: string;
}

export interface LootFilterValidationReport {
  ok: boolean;
  game: GameId;
  blockCount: number;
  lineCount: number;
  errors: LootFilterValidationIssue[];
  warnings: LootFilterValidationIssue[];
}

export interface MilestoneFilterTarget {
  kind: 'base_type' | 'unique' | 'currency_or_material' | 'jewel';
  label: string;
  baseTypes: string[];
  minItemLevel?: number | null;
  rarity?: 'Unique' | 'Rare' | 'Normal' | 'Magic' | null;
  itemClass?: string | null;
  reason: string;
}

export interface GeneratedLootFilterResult {
  game: GameId;
  characterName: string;
  league: string | null;
  fileName: string;
  targetCount: number;
  targets: MilestoneFilterTarget[];
  filterText: string;
  validation: LootFilterValidationReport;
}

const COMMON_CONDITIONS = new Set([
  'AreaLevel',
  'ItemLevel',
  'DropLevel',
  'Quality',
  'Rarity',
  'Class',
  'BaseType',
  'Sockets',
  'Height',
  'Width',
  'StackSize',
  'GemLevel',
  'Corrupted',
  'CorruptedMods',
  'Identified',
  'Mirrored',
  'HasExplicitMod',
  'HasImplicitMod',
  'FracturedItem',
  'BaseArmour',
  'BaseEvasion',
  'BaseEnergyShield',
  'BaseWard',
  'BaseDefencePercentile',
  'MapTier',
  'EnchantmentPassiveNode',
  'EnchantmentPassiveNum',
  'TransfiguredGem',
  'ZanaMemory',
  'Foulborn'
]);

const POE1_ONLY_CONDITIONS = new Set([
  'LinkedSockets',
  'SocketGroup',
  'ShaperItem',
  'ElderItem',
  'HasInfluence',
  'SynthesisedItem',
  'Replica',
  'AlternateQuality',
  'BlightedMap',
  'UberBlightedMap',
  'Scourged',
  'HasEnchantment',
  'AnyEnchantment',
  'HasSearingExarchImplicit',
  'HasEaterOfWorldsImplicit',
  'HasCruciblePassiveTree',
  'ArchnemesisMod',
  'ShapedMap',
  'ElderMap'
]);

const POE2_ONLY_CONDITIONS = new Set([
  'WaystoneTier',
  'UnidentifiedItemTier',
  'TwiceCorrupted'
]);

const COMMON_ACTIONS = new Set([
  'SetBorderColor',
  'SetTextColor',
  'SetBackgroundColor',
  'SetFontSize',
  'PlayAlertSound',
  'PlayAlertSoundPositional',
  'DisableDropSound',
  'EnableDropSound',
  'DisableDropSoundIfAlertSound',
  'EnableDropSoundIfAlertSound',
  'CustomAlertSound',
  'CustomAlertSoundOptional',
  'MinimapIcon',
  'PlayEffect',
  'Continue'
]);

const COLOR_ACTIONS = new Set(['SetBorderColor', 'SetTextColor', 'SetBackgroundColor']);

const VALID_RARITIES = new Set(['Normal', 'Magic', 'Rare', 'Unique']);
const VALID_COLORS = new Set(['Red', 'Green', 'Blue', 'Brown', 'White', 'Yellow', 'Cyan', 'Grey', 'Orange', 'Pink', 'Purple']);
const VALID_SHAPES = new Set(['Circle', 'Diamond', 'Hexagon', 'Square', 'Star', 'Triangle', 'Cross', 'Moon', 'Raindrop', 'Kite', 'Pentagon', 'UpsideDownHouse']);

function tokenizeFilterLine(line: string): { tokens: string[]; unclosedQuote: boolean } {
  const tokens: string[] = [];
  let i = 0;
  while (i < line.length) {
    while (i < line.length && /\s/.test(line[i])) i += 1;
    if (i >= line.length) break;
    if (line[i] === '"') {
      let j = i + 1;
      let buf = '';
      while (j < line.length && line[j] !== '"') {
        buf += line[j];
        j += 1;
      }
      if (j >= line.length) {
        return { tokens, unclosedQuote: true };
      }
      tokens.push(buf);
      i = j + 1;
    } else {
      let j = i;
      while (j < line.length && !/\s/.test(line[j])) j += 1;
      tokens.push(line.slice(i, j));
      i = j;
    }
  }
  return { tokens, unclosedQuote: false };
}

function stripFilterComment(raw: string): string {
  let inQuote = false;
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] === '"') inQuote = !inQuote;
    else if (raw[i] === '#' && !inQuote) return raw.slice(0, i);
  }
  return raw;
}

/**
 * Validate a PoE1 or PoE2 `.filter` script for syntax, game-version rule
 * compatibility (catching PoE1-only keywords in PoE2 1.0 filters and vice versa),
 * numeric ranges, and optional BaseType existence against local PoB game data.
 */
export function validateLootFilter(
  filterText: string,
  opts: { game: GameId; knownBaseTypes?: ReadonlySet<string> | string[] }
): LootFilterValidationReport {
  const game = opts.game;
  const knownLower = opts.knownBaseTypes
    ? new Set(Array.from(opts.knownBaseTypes, (s) => s.trim().toLowerCase()).filter(Boolean))
    : null;

  const lines = filterText.split(/\r?\n/);
  const errors: LootFilterValidationIssue[] = [];
  const warnings: LootFilterValidationIssue[] = [];

  let blockCount = 0;
  let inBlock = false;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNo = idx + 1;
    const stripped = stripFilterComment(lines[idx]).trim();
    if (!stripped) continue;

    const { tokens, unclosedQuote } = tokenizeFilterLine(stripped);
    if (unclosedQuote) {
      errors.push({
        line: lineNo,
        severity: 'error',
        code: 'UNCLOSED_QUOTE',
        message: '存在未闭合的双引号。'
      });
      continue;
    }
    if (tokens.length === 0) continue;

    const head = tokens[0];
    if (head === 'Show' || head === 'Hide' || head === 'Minimal') {
      if (head === 'Minimal' && game === 'poe1') {
        errors.push({
          line: lineNo,
          severity: 'error',
          code: 'POE2_ONLY_BLOCK',
          message: 'PoE1 过滤器不支持 `Minimal` 块关键字（仅 PoE2 支持）。'
        });
      }
      if (tokens.length > 1) {
        warnings.push({
          line: lineNo,
          severity: 'warning',
          code: 'EXTRA_BLOCK_TOKENS',
          message: `块头 ${head} 后不应跟多余参数。`
        });
      }
      blockCount += 1;
      inBlock = true;
      continue;
    }

    if (!inBlock) {
      errors.push({
        line: lineNo,
        severity: 'error',
        code: 'OUTSIDE_BLOCK',
        message: `规则 \`${head}\` 出现在任何 Show/Hide 块之外。`
      });
      continue;
    }

    // Check PoE1 vs PoE2 cross-game keyword leaks
    if (game === 'poe2' && POE1_ONLY_CONDITIONS.has(head)) {
      errors.push({
        line: lineNo,
        severity: 'error',
        code: 'POE1_ONLY_IN_POE2',
        message: `\`${head}\` 是 PoE1 专用条件，在 PoE2 1.0 过滤器中会报错导致无法加载。`
      });
      continue;
    }
    if (game === 'poe1' && POE2_ONLY_CONDITIONS.has(head)) {
      errors.push({
        line: lineNo,
        severity: 'error',
        code: 'POE2_ONLY_IN_POE1',
        message: `\`${head}\` 是 PoE2 专用条件，PoE1 过滤器不支持。`
      });
      continue;
    }

    const isKnownCondition =
      COMMON_CONDITIONS.has(head) ||
      (game === 'poe1' && POE1_ONLY_CONDITIONS.has(head)) ||
      (game === 'poe2' && POE2_ONLY_CONDITIONS.has(head));
    const isKnownAction = COMMON_ACTIONS.has(head);

    if (!isKnownCondition && !isKnownAction) {
      errors.push({
        line: lineNo,
        severity: 'error',
        code: 'UNKNOWN_KEYWORD',
        message: `未识别的过滤器关键字 \`${head}\`。`
      });
      continue;
    }

    if (COLOR_ACTIONS.has(head)) {
      const nums = tokens.slice(1).map(Number);
      if (nums.length < 3 || nums.length > 4 || nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
        errors.push({
          line: lineNo,
          severity: 'error',
          code: 'INVALID_RGBA',
          message: `\`${head}\` 需要 3 或 4 个 0–255 的整数（RGB/RGBA）。`
        });
      }
      continue;
    }

    if (head === 'SetFontSize') {
      const size = Number(tokens[1]);
      if (!Number.isInteger(size) || size < 18 || size > 45) {
        errors.push({
          line: lineNo,
          severity: 'error',
          code: 'INVALID_FONT_SIZE',
          message: `SetFontSize 必须在 18–45 之间（当前：${tokens[1] ?? '缺失'}）。`
        });
      }
      continue;
    }

    if (head === 'PlayAlertSound' || head === 'PlayAlertSoundPositional') {
      const soundId = tokens[1];
      const vol = tokens[2] != null ? Number(tokens[2]) : 100;
      const numericId = Number(soundId);
      const validId =
        (Number.isInteger(numericId) && numericId >= 1 && numericId <= 16) ||
        /^Sh(?:Alchemy|Blessed|Chaos|Divine|Exalted|Fusing|General|Mirror|Regal|Vaal)$/i.test(soundId ?? '') ||
        soundId === 'None';
      if (!validId) {
        errors.push({
          line: lineNo,
          severity: 'error',
          code: 'INVALID_SOUND_ID',
          message: `${head} 音效编号无效：${soundId ?? '缺失'}（应为 1–16 或 Sh*）。`
        });
      }
      if (!Number.isFinite(vol) || vol < 0 || vol > 300) {
        errors.push({
          line: lineNo,
          severity: 'error',
          code: 'INVALID_SOUND_VOLUME',
          message: `${head} 音量必须在 0–300 之间（当前：${tokens[2]}）。`
        });
      }
      continue;
    }

    if (head === 'MinimapIcon') {
      const size = Number(tokens[1]);
      if (!Number.isInteger(size) || size < -1 || size > 2) {
        errors.push({
          line: lineNo,
          severity: 'error',
          code: 'INVALID_MINIMAP_ICON',
          message: `MinimapIcon 尺寸必须为 -1 / 0 / 1 / 2（当前：${tokens[1] ?? '缺失'}）。`
        });
      } else if (size >= 0) {
        if (!VALID_COLORS.has(tokens[2] ?? '') || !VALID_SHAPES.has(tokens[3] ?? '')) {
          errors.push({
            line: lineNo,
            severity: 'error',
            code: 'INVALID_MINIMAP_ICON',
            message: `MinimapIcon 颜色或形状无效：${tokens.slice(1).join(' ')}。`
          });
        }
      }
      continue;
    }

    if (head === 'PlayEffect') {
      if (tokens[1] !== 'None' && !VALID_COLORS.has(tokens[1] ?? '')) {
        errors.push({
          line: lineNo,
          severity: 'error',
          code: 'INVALID_PLAY_EFFECT',
          message: `PlayEffect 光柱颜色无效：${tokens[1] ?? '缺失'}。`
        });
      }
      continue;
    }

    if (head === 'Rarity') {
      const args = tokens.slice(1).filter((t) => !['==', '=', '<=', '>=', '<', '>'].includes(t));
      if (args.length === 0 || args.some((r) => !VALID_RARITIES.has(r))) {
        errors.push({
          line: lineNo,
          severity: 'error',
          code: 'INVALID_RARITY',
          message: `Rarity 取值必须是 Normal/Magic/Rare/Unique 之一（当前：${args.join(' ')}）。`
        });
      }
      continue;
    }

    if (head === 'BaseType' && knownLower && knownLower.size > 0) {
      const exactOp = tokens[1] === '==' || tokens[1] === '=';
      const values = tokens.slice(exactOp ? 2 : 1);
      if (values.length === 0) {
        errors.push({
          line: lineNo,
          severity: 'error',
          code: 'EMPTY_BASE_TYPE',
          message: 'BaseType 后缺少底材名称。'
        });
      } else {
        for (const val of values) {
          const lower = val.toLowerCase();
          // Skip CJK names if knownBaseTypes only holds English PoB bases
          const isAscii = /^[\x20-\x7e]+$/.test(val);
          if (!isAscii) continue;
          const matched = exactOp
            ? knownLower.has(lower)
            : knownLower.has(lower) || [...knownLower].some((k) => k.includes(lower));
          if (!matched) {
            warnings.push({
              line: lineNo,
              severity: 'warning',
              code: 'UNKNOWN_BASE_TYPE',
              message: `BaseType "${val}" 未在本地 ${game.toUpperCase()} 底材库中命中（若是新赛季底材或中文客户端名可忽略）。`
            });
          }
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    game,
    blockCount,
    lineCount: lines.length,
    errors,
    warnings
  };
}

function quoteList(items: string[]): string {
  return [...new Set(items.map((s) => s.trim()).filter(Boolean))]
    .map((s) => `"${s.replace(/"/g, '')}"`)
    .join(' ');
}

function safeSlug(name: string): string {
  return (
    name
      .trim()
      .replace(/[\\/:*?"<>|\s]+/g, '_')
      .slice(0, 40) || 'character'
  );
}

/**
 * Generate a build-aware milestone-diff `.filter` patch that spotlights ONLY
 * the next-tier upgrade bases, chase uniques, jewels, and craft materials
 * required by the character's active shopping list, milestones, roadmap, and gaps.
 */
export function generateMilestoneFilterPatch(input: {
  game: GameId;
  snapshot: CharacterSnapshot;
  goal: BuildGoalSpec;
  report?: DiagnosticReport | null;
  shoppingList?: ShoppingListItem[];
  extraBaseTypes?: string[];
  extraUniques?: string[];
  minItemLevel?: number | null;
  knownBaseTypes?: ReadonlySet<string> | string[];
}): GeneratedLootFilterResult {
  const { game, snapshot, goal } = input;
  const charName = snapshot.character.name;
  const league = snapshot.character.league ?? goal.league ?? null;
  const defaultIlvl = input.minItemLevel ?? Math.min(84, Math.max(68, (snapshot.character.level || 80) - 6));

  const targets: MilestoneFilterTarget[] = [];
  const equippedBases = new Set(
    snapshot.equipment.map((e) => e.typeLine.trim().toLowerCase()).filter(Boolean)
  );
  const seenBaseBuckets = new Map<string, { ilvl: number; reasons: string[]; baseTypes: Set<string> }>();
  const uniqueReasons: string[] = [];
  const uniqueHintBases = new Set<string>();

  const addBaseTarget = (base: string, ilvl: number, reason: string) => {
    const clean = base.trim();
    if (!clean) return;
    const key = `ilvl:${ilvl}`;
    let bucket = seenBaseBuckets.get(key);
    if (!bucket) {
      bucket = { ilvl, reasons: [], baseTypes: new Set() };
      seenBaseBuckets.set(key, bucket);
    }
    bucket.baseTypes.add(clean);
    if (!bucket.reasons.includes(reason)) bucket.reasons.push(reason);
  };

  // 1. Active shopping list items
  for (const item of input.shoppingList ?? []) {
    if (item.status !== 'watching') continue;
    const q = item.query;
    if (q?.type) {
      const ilvl = q.ilvl?.min ?? defaultIlvl;
      addBaseTarget(q.type, ilvl, `采购清单「${item.title}」`);
    }
    if (q?.name && !q?.type) {
      uniqueReasons.push(`采购清单暗金「${item.title}」(${q.name})`);
    } else if (q?.name && q?.type) {
      uniqueHintBases.add(q.type);
      uniqueReasons.push(`采购清单暗金「${q.name}」(${q.type})`);
    }
  }

  // 2. Unowned milestone basket items
  for (const ms of goal.milestones ?? []) {
    for (const it of ms.items ?? []) {
      if (it.owned) continue;
      if (it.query?.type) {
        const ilvl = it.query.ilvl?.min ?? defaultIlvl;
        if (it.query.name) {
          uniqueHintBases.add(it.query.type);
          uniqueReasons.push(`里程碑「${ms.title}」暗金「${it.name}」`);
        } else {
          addBaseTarget(it.query.type, ilvl, `里程碑「${ms.title}」· ${it.name}`);
        }
      }
    }
  }

  // 3. Upgrade roadmap trade hints
  for (const step of goal.upgradeRoadmap ?? []) {
    const h = step.tradeHint;
    if (!h) continue;
    if (h.type) {
      const ilvl = h.ilvl?.min ?? defaultIlvl;
      if (h.name) {
        uniqueHintBases.add(h.type);
        uniqueReasons.push(`路线图 #${step.order}「${step.title}」`);
      } else {
        addBaseTarget(h.type, ilvl, `路线图 #${step.order}「${step.title}」`);
      }
    }
  }

  // 4. Goal slotChecks tradeHint base types not yet equipped
  for (const check of goal.slotChecks ?? []) {
    const base = check.tradeHint?.type;
    if (base && !equippedBases.has(base.trim().toLowerCase())) {
      addBaseTarget(base, check.tradeHint?.ilvl?.min ?? defaultIlvl, `槽位 ${check.slot} 目标底材`);
    }
  }

  // 5. Explicit user overrides
  for (const base of input.extraBaseTypes ?? []) {
    addBaseTarget(base, defaultIlvl, '手动指定升级底材');
  }
  for (const u of input.extraUniques ?? []) {
    if (u.trim()) {
      uniqueHintBases.add(u.trim());
      uniqueReasons.push(`手动指定暗金底材「${u.trim()}」`);
    }
  }

  const blocks: string[] = [];
  blocks.push('# ============================================================================');
  blocks.push(`# PoE Copilot 里程碑差异化掉落过滤器补丁 (${game.toUpperCase()})`);
  blocks.push(`# 角色: ${charName} (Lv${snapshot.character.level} ${snapshot.character.className}) | 赛季: ${league ?? '通用'}`);
  blocks.push(`# 构筑目标: ${goal.title}`);
  blocks.push('# 使用方式: 直接粘贴到你主力过滤器（如 NeverSink / 国服过滤器）最顶部，使用 Continue 不破坏原有规则。');
  blocks.push('# ============================================================================');
  blocks.push('');

  // Emit BaseType upgrade blocks grouped by minItemLevel
  const sortedBuckets = [...seenBaseBuckets.values()].sort((a, b) => b.ilvl - a.ilvl);
  for (const bucket of sortedBuckets) {
    const list = [...bucket.baseTypes];
    targets.push({
      kind: 'base_type',
      label: `升级底材 (iLvl >= ${bucket.ilvl})`,
      baseTypes: list,
      minItemLevel: bucket.ilvl,
      rarity: null,
      itemClass: null,
      reason: bucket.reasons.slice(0, 4).join('；')
    });
    blocks.push(`# [升级底材 iLvl >= ${bucket.ilvl}] ${bucket.reasons.slice(0, 4).join(' / ')}`);
    blocks.push('Show');
    blocks.push(`    ItemLevel >= ${bucket.ilvl}`);
    blocks.push('    Rarity <= Rare');
    blocks.push(`    BaseType ${quoteList(list)}`);
    blocks.push('    SetFontSize 42');
    blocks.push('    SetTextColor 255 240 160 255');
    blocks.push('    SetBorderColor 255 180 40 255');
    blocks.push('    SetBackgroundColor 45 28 10 245');
    blocks.push('    PlayAlertSound 2 260');
    blocks.push('    PlayEffect Yellow');
    blocks.push('    MinimapIcon 0 Yellow Star');
    blocks.push('');
  }

  // Emit Chase Unique BaseType highlight block
  if (uniqueHintBases.size > 0) {
    const list = [...uniqueHintBases];
    targets.push({
      kind: 'unique',
      label: '目标暗金底材',
      baseTypes: list,
      minItemLevel: null,
      rarity: 'Unique',
      itemClass: null,
      reason: uniqueReasons.slice(0, 4).join('；')
    });
    blocks.push(`# [目标暗金底材] ${uniqueReasons.slice(0, 4).join(' / ')}`);
    blocks.push('Show');
    blocks.push('    Rarity == Unique');
    blocks.push(`    BaseType ${quoteList(list)}`);
    blocks.push('    SetFontSize 45');
    blocks.push('    SetTextColor 255 255 255 255');
    blocks.push('    SetBorderColor 255 110 30 255');
    blocks.push('    SetBackgroundColor 150 45 10 255');
    blocks.push('    PlayAlertSound 6 300');
    blocks.push('    PlayEffect Orange');
    blocks.push('    MinimapIcon 0 Orange Diamond');
    blocks.push('');
  }

  // Emit Diagnostic-driven gap block (jewels / resist bases)
  const hasResistGap = Boolean(input.report?.resistances?.some((r) => r.delta < 0));
  const isMinion = /召唤|minion|necromancer|灵体|幻化/i.test(`${goal.archetype} ${goal.title} ${goal.mainSkill}`);
  if (game === 'poe1' && isMinion) {
    const jewelBases = ['Ghastly Eye Jewel', '苍白之眼珠宝'];
    targets.push({
      kind: 'jewel',
      label: '召唤深渊珠宝底材',
      baseTypes: jewelBases,
      minItemLevel: 82,
      rarity: null,
      itemClass: 'Abyss Jewels',
      reason: '召唤构筑高频需求高物等深渊珠宝（中毒/召唤点伤/生命）'
    });
    blocks.push('# [召唤深渊珠宝] 高物等苍白之眼珠宝（iLvl >= 82 可出 T1 召唤词缀）');
    blocks.push('Show');
    blocks.push('    ItemLevel >= 82');
    blocks.push(`    BaseType ${quoteList(jewelBases)}`);
    blocks.push('    SetFontSize 40');
    blocks.push('    SetTextColor 180 255 210 255');
    blocks.push('    SetBorderColor 50 220 140 255');
    blocks.push('    SetBackgroundColor 12 42 28 240');
    blocks.push('    PlayAlertSound 3 240');
    blocks.push('    PlayEffect Green');
    blocks.push('    MinimapIcon 1 Green Hexagon');
    blocks.push('');
  }

  if (hasResistGap) {
    const resBases =
      game === 'poe2'
        ? ['Amethyst Ring', 'Prismatic Ring', '紫晶戒指', '三相戒指']
        : ['Amethyst Ring', 'Two-Stone Ring', '紫晶戒指', '双玉戒指'];
    targets.push({
      kind: 'base_type',
      label: '补抗戒指底材',
      baseTypes: resBases,
      minItemLevel: Math.min(defaultIlvl, 81),
      rarity: 'Rare',
      itemClass: 'Rings',
      reason: '当前快照存在抗性缺口，高亮高物等抗性基底戒指便于自捡/工艺'
    });
    blocks.push('# [补抗缺口] 高物等抗性基底戒指（检测到当前抗性未满）');
    blocks.push('Show');
    blocks.push(`    ItemLevel >= ${Math.min(defaultIlvl, 81)}`);
    blocks.push('    Rarity == Rare');
    blocks.push(`    BaseType ${quoteList(resBases)}`);
    blocks.push('    SetFontSize 38');
    blocks.push('    SetTextColor 160 225 255 255');
    blocks.push('    SetBorderColor 70 175 255 255');
    blocks.push('    SetBackgroundColor 14 30 52 235');
    blocks.push('    PlayEffect Blue Temp');
    blocks.push('    MinimapIcon 2 Blue Circle');
    blocks.push('');
  }

  // Always include a clean high-value crafting/currency spotlight tailored to game
  const craftMaterials =
    game === 'poe2'
      ? ['Divine Orb', 'Greater Exalted Orb', 'Perfect Exalted Orb', 'Omen of', '神圣石', '崇高石', '预兆']
      : ['Divine Orb', 'Exalted Orb', 'Orb of Annulment', 'Prismatic Catalyst', '神圣石', '剥离石', '棱光催化剂'];
  targets.push({
    kind: 'currency_or_material',
    label: game === 'poe2' ? 'PoE2 核心通货与预兆' : 'PoE1 核心通货与催化剂',
    baseTypes: craftMaterials,
    minItemLevel: null,
    rarity: null,
    itemClass: null,
    reason: '当前构筑路线图刚需的核心通货与制作材料'
  });
  blocks.push(`# [${game.toUpperCase()} 里程碑核心通货/材料]`);
  blocks.push('Show');
  blocks.push(`    BaseType ${quoteList(craftMaterials)}`);
  blocks.push('    SetFontSize 44');
  blocks.push('    SetTextColor 255 255 255 255');
  blocks.push('    SetBorderColor 255 60 120 255');
  blocks.push('    SetBackgroundColor 140 15 55 250');
  blocks.push('    PlayAlertSound 1 300');
  blocks.push('    PlayEffect Red');
  blocks.push('    MinimapIcon 0 Red Star');
  blocks.push('');

  const filterText = blocks.join('\n');
  const validation = validateLootFilter(filterText, {
    game,
    knownBaseTypes: input.knownBaseTypes
  });

  return {
    game,
    characterName: charName,
    league,
    fileName: `poe_copilot_${game}_${safeSlug(charName)}.filter`,
    targetCount: targets.length,
    targets,
    filterText,
    validation
  };
}

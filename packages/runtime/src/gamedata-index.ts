import fs from 'node:fs';
import path from 'node:path';
import type { GameId } from '@poe-copilot/core';
import { poeCopilotHome } from './home.js';
import { isHeadlessPobDir, readManifestVersion } from './pob-manager.js';

export type GamedataEntryKind = 'gem' | 'base' | 'unique' | 'mechanic';

export interface GamedataEntry {
  id: string;
  game: GameId;
  kind: GamedataEntryKind;
  name: string;
  category: string;
  summary: string;
  details: string;
  tags: string;
  source: string;
}

export interface GamedataSearchResult {
  ok: boolean;
  game: GameId;
  pobVersion: string | null;
  backend: 'sqlite-fts5' | 'memory-fallback';
  dbPath: string | null;
  indexedCounts: Record<GamedataEntryKind, number>;
  query: string;
  kind: GamedataEntryKind | 'all';
  totalMatches: number;
  hits: GamedataEntry[];
  warnings: string[];
}

interface BuiltIndex {
  game: GameId;
  pobRoot: string | null;
  pobVersion: string;
  backend: 'sqlite-fts5' | 'memory-fallback';
  dbPath: string | null;
  counts: Record<GamedataEntryKind, number>;
  baseTypes: Set<string>;
  entries: GamedataEntry[];
  db: SqliteDbLike | null;
}

interface SqliteStatementLike {
  run(...params: unknown[]): unknown;
  all(...params: unknown[]): Array<Record<string, unknown>>;
  get(...params: unknown[]): Record<string, unknown> | undefined;
}

interface SqliteDbLike {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatementLike;
  close(): void;
}

const SCHEMA_VERSION = 1;

/**
 * Curated, game-scoped mechanics guardrails preventing PoE1 <-> PoE2 1.0
 * cross-game hallucination (craft bench, flasks, sockets, block, weapon sets,
 * GCP recipes, spectre persistence, etc.).
 */
const VERIFIED_MECHANICS: Array<Omit<GamedataEntry, 'id' | 'kind' | 'source'>> = [
  // ---- PoE2 1.0 Mechanics ----
  {
    game: 'poe2',
    name: 'No Crafting Bench — Runes, Soul Cores & Omens (无工艺台 / 符文 / 预兆)',
    category: 'Crafting',
    summary: 'PoE2 没有 PoE1 的藏身处工艺台；装备插槽改插符文/魂核，定向做装靠预兆（Omens）、精华与重铸。',
    details:
      'PoE2 装备上的插槽不是用来插技能宝石的，而是插符文（Runes）/ 魂核（Soul Cores）来补抗性、物理伤、攻速等；切勿建议玩家去工艺台附魔、锁前缀/锁后缀。定向制作依赖预兆（Omen of Whittling/Sinistral/Dextral 等）、高阶崇高/混沌/精华。',
    tags: 'poe2 crafting bench rune soul core omen 工艺台 符文 魂核 预兆 锁前 锁后'
  },
  {
    game: 'poe2',
    name: 'Skill Gems Panel & Spirit Reservation (技能面板 / 精魂保留)',
    category: 'Skills',
    summary: 'PoE2 技能宝石直接装在技能面板而非装备孔位；常驻光环/召唤/触发消耗精魂（Spirit）而非魔力保留。',
    details:
      'PoE2 没有装备连线（无 6L 装备概念），技能孔数由工匠石（Jeweller Orb）直接打在技能宝石上；同类辅助宝石默认全角色限装 1 颗（升华如宝石军团 Gemling Legionnaire 可放宽）。持续技能与召唤物占用精魂（Spirit），来自主线 Boss、胸甲/项链/权杖词缀。',
    tags: 'poe2 skills gems sockets links spirit reservation 精魂 技能孔 六连 辅助宝石 宝石军团'
  },
  {
    game: 'poe2',
    name: 'Flasks & Charms (药水与护符 — 无功能药剂)',
    category: 'Flasks',
    summary: 'PoE2 只有 1 瓶血药 + 1 瓶蓝药 + 护符（Charms），没有 PoE1 的花岗岩/石化/水银等功能药剂。',
    details:
      'PoE2 取消了 5 药槽和功能药水（无水银/花岗岩/翠玉/石化药水，也无启发石/附魔石）。异常状态免疫（冰冻/眩晕/流血/感电）改由腰带上的护符（Charms）自动触发，护符槽位数量由腰带词缀决定。',
    tags: 'poe2 flask charm utility quicksilver granite 药水 护符 腰带 功能药剂'
  },
  {
    game: 'poe2',
    name: 'PoE2 1.0 Weapon Sets (三武器组与天赋分支)',
    category: 'Passive Tree',
    summary: 'PoE2 1.0 起支持 3 套武器组切换与对应武器组天赋点分配（TreeData 1_0）。',
    details:
      'PoE2 支持按技能自动切换武器组，并把武器组天赋点（Weapon Set Passive Points）独立分配到不同武器专精分支上；PoB2 v0.25.0+ 已实装 1.0 天赋树（5422 节点 / 10 职业 / 27 升华）与第三武器组支持。',
    tags: 'poe2 1.0 weapon set passive tree third weapon set 武器组 天赋树 三武器组'
  },
  {
    game: 'poe2',
    name: 'PoE2 Block & Defence Mechanics (格挡与防御机制)',
    category: 'Defence',
    summary: 'PoE2 格挡可挡所有非红光不可格挡击中（不再拆分攻击/法术格挡），格挡率上限通常为 75%。',
    details:
      'PoE2 不区分 PoE1 的攻击格挡与法术格挡，且格挡时会累积晕眩/格挡槽；闪避默认可闪避所有击中投射物与打击（红光地板/范围技需靠翻滚或特定天赋）；护甲公式对高额单次物理击中衰减显著，抗大额物理伤需兼顾护盾/生命池/转伤/护甲。',
    tags: 'poe2 block evasion armour defence cap 格挡 闪避 护甲 生存 上限'
  },
  {
    game: 'poe2',
    name: 'PoE2 Loot Filter Compatibility (PoE2 过滤器语法红线)',
    category: 'Loot Filter',
    summary: 'PoE2 过滤器支持 Minimal 块和 WaystoneTier，禁止使用 PoE1 专属条件（LinkedSockets / SocketGroup / ElderItem 等）。',
    details:
      '在 PoE2 1.0 过滤器中使用 LinkedSockets、SocketGroup、ShaperItem、ElderItem、BlightedMap、AlternateQuality、HasEnchantment 会导致客户端直接报错无法加载。',
    tags: 'poe2 loot filter minimal waystone linked sockets 过滤器 语法 报错'
  },
  {
    game: 'poe2',
    name: 'PoE2 Tencent CN Currency Base (国服 PoE2 基准通货为崇高石 E)',
    category: 'Economy',
    summary: '国服 PoE2 通货交易所（poecurrency.top?version=2）以崇高石（Exalted, E）作为基准计价单位，而非 PoE1 的混沌石（C）。',
    details:
      '折算 PoE2 价格必须实时读取 D:E 汇率，绝不能沿用 PoE1 的混沌石基准；同时 WeGame 公开 API 不返回仓库页通货，仅提供赛季累计 D/E 统计。',
    tags: 'poe2 economy exalted divine chaos currency 崇高石 神圣石 汇率 通货'
  },
  // ---- PoE1 3.24+ Mechanics ----
  {
    game: 'poe1',
    name: 'PoE1 3.23+ Gem Vendor Recipe (20级+1GCP仅限辅助宝石)',
    category: 'Gems',
    summary: 'PoE1 3.23 起「20级宝石 + 1 宝石匠的棱镜 -> 1级20品」配方仅对辅助宝石生效，严禁卖主动技能石！',
    details:
      '主动技能石请直接吃宝石匠的棱镜（GCP）或走迷宫附魔台升品质，千万别把 20 级主动技能石拿去和 1 GCP 卖商店。',
    tags: 'poe1 gem quality gcp vendor recipe support active 宝石 品质 棱镜 配方 辅助 主动'
  },
  {
    game: 'poe1',
    name: 'PoE1 Ring Bench Dual-Res Cap (戒指工艺台双抗上限 T2)',
    category: 'Crafting',
    summary: 'PoE1 戒指工艺台双抗最高只到 T2（13–16%），打满 20% 棱光催化剂可放大至 19–20%。',
    details: '评估戒指补抗缺口时，不要假设工艺台能附出超过 16%（未催化）的双抗；搭配棱光催化剂是性价比最高的补抗手段之一。',
    tags: 'poe1 ring bench craft dual resist prismatic catalyst 戒指 工艺台 双抗 棱光催化剂'
  },
  {
    game: 'poe1',
    name: 'PoE1 Flask Quality, Stacking & Basalt Rules (药水品质/不叠加/石化药剂)',
    category: 'Flasks',
    summary: '同类基底功能药与相同「药剂效果期间」后缀永不叠加；血蓝药品质加回复量，功能药品质加持续时间；石化药剂给 20% 更多护甲而非物理减伤。',
    details:
      '1) 启发石/附魔石只能用于功能药水（不能用于血/蓝药）；2) 魔法药水不能在工艺台锁前/锁后，改造石会同时重洗前后缀；3) T1 药剂期间减少诅咒效果（iLvl 84+ of the Owl）为 60–65%，48–52% 是 T3；4) 3.15 起石化药剂（Basalt Flask）提供 20% more Armour + 3 秒嘲讽，不再给额外 PDR。',
    tags: 'poe1 flask basalt quality stacking curse instilling 药水 石化 品质 叠加 诅咒 启发石'
  },
  {
    game: 'poe1',
    name: 'PoE1 Physical Damage Reduction Scaling (物理减伤递增边际收益)',
    category: 'Defence',
    summary: 'PoE1 物理伤害减免（PDR）趋近 90% 上限时呈递增边际收益（与元素抗性相同），而非递减收益。',
    details: '例如从 70% PDR 提升到 80% PDR，实际承受的物理伤害直接减少 1/3（30% -> 20%），每一点高段位 PDR 的真实减伤价值远高于低段位。',
    tags: 'poe1 pdr physical damage reduction armour endurance charge 物理减伤 护甲 耐力球'
  },
  {
    game: 'poe1',
    name: 'PoE1 Minions & Azmeri Corpse Spectres (召唤物动态读辅石 / 特殊灵体掉地)',
    category: 'Minions',
    summary: '召唤物辅助宝石实时动态生效（无召唤时永久快照伤害）；3.24+ 藏身处脱灵体宝石会让特殊灵体安全掉地，但务必先摘掉奉献与亵渎！',
    details:
      'PoE1 3.24+ 在藏身处降低灵体上限或卸下召唤灵体技能石时，特殊荒林/灵柩灵体（如完美守护龟、完美畸变巨兽）会安全掉落在藏身处地板上免费重召，但操作前必须先卸下血肉/骸骨/护甲奉献与亵渎技能，防止尸体被瞬间吃掉。',
    tags: 'poe1 minion spectre azmeri corpse offering desecrate 召唤 灵体 守护龟 奉献 亵渎'
  }
];

function findPobRoot(game: GameId): { root: string | null; version: string } {
  const home = poeCopilotHome();
  let config: Record<string, unknown> = {};
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
    if (raw && typeof raw === 'object') config = raw as Record<string, unknown>;
  } catch {
    // ignore
  }
  const envKeys = game === 'poe1' ? ['POB1_ROOT', 'POB_DIR'] : ['POB2_ROOT', 'POB2_DIR'];
  const configKey = game === 'poe1' ? 'pobDir' : 'pob2Dir';
  const candidates: Array<string | undefined> = [
    ...envKeys.map((k) => process.env[k]),
    typeof config[configKey] === 'string' ? (config[configKey] as string) : undefined,
    path.join(home, 'pob', game)
  ];
  for (const dir of candidates) {
    if (dir && isHeadlessPobDir(dir)) {
      const root = path.resolve(dir);
      return { root, version: readManifestVersion(root) ?? 'unknown' };
    }
  }
  return { root: null, version: 'none' };
}

function unescapeLuaStr(raw: string): string {
  return raw.replace(/\\n/g, ' ').replace(/\\"/g, '"').replace(/\\\\/g, '\\').trim();
}

function parseGemsLua(filePath: string, game: GameId): GamedataEntry[] {
  if (!fs.existsSync(filePath)) return [];
  const text = fs.readFileSync(filePath, 'utf8');
  const entries: GamedataEntry[] = [];
  // Each gem starts with `\t["Metadata/..."] = {` and ends before the next `\t["` or `\n}`
  const blockRe = /\["([^"]+)"\]\s*=\s*\{([\s\S]*?)\n\t\},/g;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(text)) !== null) {
    const gameId = m[1];
    const body = m[2];
    const nameMatch = /\bname\s*=\s*"([^"]+)"/.exec(body);
    if (!nameMatch) continue;
    const name = unescapeLuaStr(nameMatch[1]);
    const tagStr = /\btagString\s*=\s*"([^"]*)"/.exec(body)?.[1] ?? '';
    const gemType = /\bgemType\s*=\s*"([^"]*)"/.exec(body)?.[1] ?? '';
    const maxLvl = /\bnaturalMaxLevel\s*=\s*(\d+)/.exec(body)?.[1] ?? '';
    const isSupport = /support\s*=\s*true/i.test(body) || /Support/i.test(gemType) || /Support$/i.test(name);
    const category = gemType || (isSupport ? 'Support Gem' : 'Active Skill Gem');
    const summary = `${category}${tagStr ? ` | ${tagStr}` : ''}${maxLvl ? ` | MaxLv ${maxLvl}` : ''}`;
    entries.push({
      id: `${game}:gem:${gameId}`,
      game,
      kind: 'gem',
      name,
      category,
      summary,
      details: `${name} (${gameId}) — ${summary}`,
      tags: `${name} ${category} ${tagStr} ${isSupport ? 'support 辅助' : 'skill 主动技能'}`,
      source: 'Gems.lua'
    });
  }
  return entries;
}

function parseBasesDir(dirPath: string, game: GameId): { entries: GamedataEntry[]; baseTypes: Set<string> } {
  const entries: GamedataEntry[] = [];
  const baseTypes = new Set<string>();
  if (!fs.existsSync(dirPath)) return { entries, baseTypes };

  const files = fs.readdirSync(dirPath).filter((f) => f.endsWith('.lua'));
  for (const file of files) {
    const text = fs.readFileSync(path.join(dirPath, file), 'utf8');
    const blockRe = /itemBases\["([^"]+)"\]\s*=\s*\{([\s\S]*?)\n\}/g;
    let m: RegExpExecArray | null;
    while ((m = blockRe.exec(text)) !== null) {
      const key = unescapeLuaStr(m[1]);
      const body = m[2];
      const nameField = /\bname\s*=\s*"([^"]+)"/.exec(body)?.[1];
      const name = nameField ? unescapeLuaStr(nameField) : key;
      if (!name || name.startsWith('Metadata/')) continue;
      baseTypes.add(name);
      const itemClass = /\btype\s*=\s*"([^"]+)"/.exec(body)?.[1] ?? file.replace(/\.lua$/i, '');
      const implicit = /\bimplicit\s*=\s*"([^"]*)"/.exec(body)?.[1];
      const reqLevel = /\blevel\s*=\s*(\d+)/.exec(body)?.[1];
      const socketLimit = /\bsocketLimit\s*=\s*(\d+)/.exec(body)?.[1];
      const summaryParts = [
        itemClass,
        reqLevel ? `ReqLv ${reqLevel}` : null,
        socketLimit ? `MaxSockets ${socketLimit}` : null,
        implicit ? `Implicit: ${unescapeLuaStr(implicit)}` : null
      ].filter(Boolean);
      const summary = summaryParts.join(' | ');
      entries.push({
        id: `${game}:base:${file}:${key}`,
        game,
        kind: 'base',
        name,
        category: itemClass,
        summary,
        details: `${name} [${itemClass}] — ${summary}`,
        tags: `${name} ${itemClass} ${implicit ? unescapeLuaStr(implicit) : ''} base 底材`,
        source: `Bases/${file}`
      });
    }
  }
  return { entries, baseTypes };
}

function parseUniquesDir(dirPath: string, game: GameId): GamedataEntry[] {
  const entries: GamedataEntry[] = [];
  if (!fs.existsSync(dirPath)) return entries;
  const files = fs.readdirSync(dirPath).filter((f) => f.endsWith('.lua'));
  let seq = 0;
  for (const file of files) {
    const text = fs.readFileSync(path.join(dirPath, file), 'utf8');
    const blockRe = /\[\[([\s\S]*?)\]\]/g;
    let m: RegExpExecArray | null;
    while ((m = blockRe.exec(text)) !== null) {
      const lines = m[1]
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length < 2) continue;
      const name = lines[0];
      const baseType = lines[1];
      const modLines = lines
        .slice(2)
        .filter((l) => !/^(?:Implicits|Variant|Selected Variant|Source|Upgrade|Has Alt Variant):/i.test(l));
      const summary = `${baseType} | ${modLines.slice(0, 4).join(' ; ')}`;
      entries.push({
        id: `${game}:unique:${file}:${++seq}`,
        game,
        kind: 'unique',
        name,
        category: baseType,
        summary,
        details: `${name} (${baseType})\n${modLines.slice(0, 12).join('\n')}`,
        tags: `${name} ${baseType} unique 暗金 传奇 ${file.replace(/\.lua$/i, '')}`,
        source: `Uniques/${file}`
      });
    }
  }
  return entries;
}

function buildFtsQuery(raw: string): string | null {
  const tokens = raw
    .trim()
    .split(/[\s,;|/]+/)
    .map((t) => t.replace(/["'*^()[\]{}:~-]/g, '').trim())
    .filter((t) => t.length >= 2 && /^[A-Za-z0-9_]+$/.test(t));
  if (tokens.length === 0) return null;
  return tokens.map((t) => `"${t}"*`).join(' AND ');
}

function scoreEntryInMemory(entry: GamedataEntry, queryLower: string, tokens: string[]): number {
  const nameL = entry.name.toLowerCase();
  const catL = entry.category.toLowerCase();
  const sumL = entry.summary.toLowerCase();
  const detL = entry.details.toLowerCase();
  const tagL = entry.tags.toLowerCase();

  let score = 0;
  if (nameL === queryLower) score += 100;
  else if (nameL.includes(queryLower)) score += 60;
  if (tagL.includes(queryLower)) score += 35;
  if (sumL.includes(queryLower)) score += 25;
  if (detL.includes(queryLower)) score += 15;

  let matchedTokens = 0;
  for (const tok of tokens) {
    if (nameL.includes(tok)) {
      score += 20;
      matchedTokens += 1;
    } else if (catL.includes(tok) || tagL.includes(tok)) {
      score += 12;
      matchedTokens += 1;
    } else if (sumL.includes(tok) || detL.includes(tok)) {
      score += 6;
      matchedTokens += 1;
    }
  }
  if (tokens.length > 0 && matchedTokens === tokens.length) score += 15;
  return score;
}

export class OfflineGamedataIndex {
  private readonly cache = new Map<GameId, BuiltIndex>();

  async ensureLoaded(game: GameId, forceRebuild = false): Promise<BuiltIndex> {
    const existing = this.cache.get(game);
    const { root: pobRoot, version: pobVersion } = findPobRoot(game);
    if (existing && !forceRebuild && existing.pobRoot === pobRoot && existing.pobVersion === pobVersion) {
      return existing;
    }
    if (existing?.db) {
      try {
        existing.db.close();
      } catch {
        // ignore
      }
    }

    const entries: GamedataEntry[] = [];
    const baseTypes = new Set<string>();

    // Always load curated game-scoped mechanics guardrails
    let mechSeq = 0;
    for (const m of VERIFIED_MECHANICS) {
      if (m.game !== game) continue;
      entries.push({
        id: `${game}:mechanic:${++mechSeq}`,
        kind: 'mechanic',
        source: 'verified-mechanics',
        ...m
      });
    }

    if (pobRoot) {
      const dataDir = path.join(pobRoot, 'src', 'Data');
      const gems = parseGemsLua(path.join(dataDir, 'Gems.lua'), game);
      const bases = parseBasesDir(path.join(dataDir, 'Bases'), game);
      const uniques = parseUniquesDir(path.join(dataDir, 'Uniques'), game);
      entries.push(...gems, ...bases.entries, ...uniques);
      for (const b of bases.baseTypes) baseTypes.add(b);
    }

    const counts: Record<GamedataEntryKind, number> = { gem: 0, base: 0, unique: 0, mechanic: 0 };
    for (const e of entries) counts[e.kind] += 1;

    // Try persisting into Node's built-in node:sqlite FTS5 database
    let backend: 'sqlite-fts5' | 'memory-fallback' = 'memory-fallback';
    let db: SqliteDbLike | null = null;
    let dbPath: string | null = null;

    try {
      // Dynamic import so environments without node:sqlite (e.g. older Node) degrade cleanly
      const sqliteMod = (await import('node:sqlite' as string)) as {
        DatabaseSync?: new (location: string) => SqliteDbLike;
      };
      if (sqliteMod?.DatabaseSync) {
        const dir = path.join(poeCopilotHome(), 'gamedata');
        fs.mkdirSync(dir, { recursive: true });
        const safeVer = pobVersion.replace(/[^A-Za-z0-9._-]+/g, '_');
        dbPath = path.join(dir, `gamedata-${game}-${safeVer}-s${SCHEMA_VERSION}.sqlite`);

        const conn = new sqliteMod.DatabaseSync(dbPath);
        conn.exec(`
          CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
          CREATE TABLE IF NOT EXISTS docs (
            id TEXT PRIMARY KEY,
            game TEXT NOT NULL,
            kind TEXT NOT NULL,
            name TEXT NOT NULL,
            category TEXT NOT NULL,
            summary TEXT NOT NULL,
            details TEXT NOT NULL,
            tags TEXT NOT NULL,
            source TEXT NOT NULL
          );
          CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(
            id UNINDEXED,
            name,
            category,
            summary,
            details,
            tags
          );
        `);

        const fingerprint = `${pobRoot ?? 'none'}|${pobVersion}|${entries.length}|v${SCHEMA_VERSION}`;
        const existingMeta = conn.prepare('SELECT value FROM meta WHERE key = ?').get('fingerprint');
        if (forceRebuild || !existingMeta || existingMeta.value !== fingerprint) {
          conn.exec('BEGIN; DELETE FROM docs; DELETE FROM docs_fts;');
          const insDoc = conn.prepare(
            'INSERT OR REPLACE INTO docs (id, game, kind, name, category, summary, details, tags, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
          );
          const insFts = conn.prepare(
            'INSERT INTO docs_fts (id, name, category, summary, details, tags) VALUES (?, ?, ?, ?, ?, ?)'
          );
          for (const e of entries) {
            insDoc.run(e.id, e.game, e.kind, e.name, e.category, e.summary, e.details, e.tags, e.source);
            insFts.run(e.id, e.name, e.category, e.summary, e.details, e.tags);
          }
          conn.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('fingerprint', fingerprint);
          conn.exec('COMMIT;');
        }
        db = conn;
        backend = 'sqlite-fts5';
      }
    } catch {
      db = null;
      dbPath = null;
      backend = 'memory-fallback';
    }

    const built: BuiltIndex = {
      game,
      pobRoot,
      pobVersion,
      backend,
      dbPath,
      counts,
      baseTypes,
      entries,
      db
    };
    this.cache.set(game, built);
    return built;
  }

  async getKnownBaseTypes(game: GameId): Promise<Set<string>> {
    const idx = await this.ensureLoaded(game);
    return idx.baseTypes;
  }

  async search(opts: {
    game: GameId;
    query: string;
    kind?: GamedataEntryKind | 'all';
    limit?: number;
    forceRebuild?: boolean;
  }): Promise<GamedataSearchResult> {
    const game = opts.game;
    const kind = opts.kind ?? 'all';
    const limit = Math.min(Math.max(opts.limit ?? 10, 1), 30);
    const query = opts.query.trim();
    const idx = await this.ensureLoaded(game, Boolean(opts.forceRebuild));
    const warnings: string[] = [];

    if (!idx.pobRoot) {
      warnings.push(
        `未检测到本地 ${game.toUpperCase()} PoB 源码目录，当前仅检索内置 ${game.toUpperCase()} 机制防踩坑知识库（安装 PoB 后会自动索引 Gems/Bases/Uniques）。`
      );
    }

    if (!query) {
      const sample = idx.entries.filter((e) => kind === 'all' || e.kind === kind).slice(0, limit);
      return {
        ok: true,
        game,
        pobVersion: idx.pobVersion === 'none' ? null : idx.pobVersion,
        backend: idx.backend,
        dbPath: idx.dbPath,
        indexedCounts: idx.counts,
        query,
        kind,
        totalMatches: sample.length,
        hits: sample,
        warnings
      };
    }

    let hits: GamedataEntry[] = [];
    if (idx.db) {
      const ftsQ = buildFtsQuery(query);
      if (ftsQ) {
        try {
          const rows =
            kind === 'all'
              ? idx.db
                  .prepare(
                    `SELECT d.id, d.game, d.kind, d.name, d.category, d.summary, d.details, d.tags, d.source
                     FROM docs_fts f JOIN docs d ON d.id = f.id
                     WHERE docs_fts MATCH ?
                     ORDER BY bm25(docs_fts, 10.0, 5.0, 3.0, 1.5, 4.0)
                     LIMIT ?`
                  )
                  .all(ftsQ, limit)
              : idx.db
                  .prepare(
                    `SELECT d.id, d.game, d.kind, d.name, d.category, d.summary, d.details, d.tags, d.source
                     FROM docs_fts f JOIN docs d ON d.id = f.id
                     WHERE docs_fts MATCH ? AND d.kind = ?
                     ORDER BY bm25(docs_fts, 10.0, 5.0, 3.0, 1.5, 4.0)
                     LIMIT ?`
                  )
                  .all(ftsQ, kind, limit);
          hits = rows.map((r) => ({
            id: String(r.id),
            game: r.game as GameId,
            kind: r.kind as GamedataEntryKind,
            name: String(r.name),
            category: String(r.category),
            summary: String(r.summary),
            details: String(r.details),
            tags: String(r.tags),
            source: String(r.source)
          }));
        } catch {
          // Fall through to substring LIKE / in-memory search
        }
      }

      // CJK / punctuation fallback via SQLite LIKE when FTS5 ASCII tokenization yields no matches
      if (hits.length === 0) {
        const like = `%${query}%`;
        const rows =
          kind === 'all'
            ? idx.db
                .prepare(
                  `SELECT id, game, kind, name, category, summary, details, tags, source
                   FROM docs
                   WHERE name LIKE ? OR summary LIKE ? OR tags LIKE ? OR details LIKE ?
                   LIMIT ?`
                )
                .all(like, like, like, like, limit)
            : idx.db
                .prepare(
                  `SELECT id, game, kind, name, category, summary, details, tags, source
                   FROM docs
                   WHERE kind = ? AND (name LIKE ? OR summary LIKE ? OR tags LIKE ? OR details LIKE ?)
                   LIMIT ?`
                )
                .all(kind, like, like, like, like, limit);
        hits = rows.map((r) => ({
          id: String(r.id),
          game: r.game as GameId,
          kind: r.kind as GamedataEntryKind,
          name: String(r.name),
          category: String(r.category),
          summary: String(r.summary),
          details: String(r.details),
          tags: String(r.tags),
          source: String(r.source)
        }));
      }
    } else {
      const qLower = query.toLowerCase();
      const tokens = qLower.split(/[\s,;|/]+/).filter((t) => t.length >= 1);
      hits = idx.entries
        .filter((e) => kind === 'all' || e.kind === kind)
        .map((e) => ({ e, s: scoreEntryInMemory(e, qLower, tokens) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .slice(0, limit)
        .map((x) => x.e);
    }

    return {
      ok: true,
      game,
      pobVersion: idx.pobVersion === 'none' ? null : idx.pobVersion,
      backend: idx.backend,
      dbPath: idx.dbPath,
      indexedCounts: idx.counts,
      query,
      kind,
      totalMatches: hits.length,
      hits,
      warnings
    };
  }
}

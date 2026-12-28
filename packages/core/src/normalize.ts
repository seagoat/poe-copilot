import type {
  AppraisalResult,
  CharacterSnapshot,
  GameId,
  NormalizedItem,
  NormalizedJewel,
  NormalizedSkill,
  TradeCurrencyStats,
  TradeListing,
  TradeRateLimitSnapshot,
  TradeSearchResult
} from './types.js';

/**
 * Cleans PoE1/PoE2 rich text markup like `[Resistances|火焰抗性]` or
 * `[SupportAddedChaosDamage::29|附加混沌伤害（辅）]` into plain display text.
 */
export function cleanPoeMarkup(text: string): string {
  if (!text) return '';
  return text.replace(/\[[^\]|]+\|([^\]]+)\]/g, '$1').replace(/\s+/g, ' ').trim();
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : value == null ? fallback : String(value);
}

function asNullableString(value: unknown): string | null {
  if (value == null || value === '') return null;
  return String(value);
}

function asNullableNumber(value: unknown): number | null {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((v) => String(v)).filter((v) => v.length > 0);
}

function normalizeItem(raw: Record<string, unknown>): NormalizedItem {
  const rawMods = asStringArray(raw.modsText);
  return {
    itemKey: asString(raw.itemKey, ''),
    slot: asNullableString(raw.slot ?? raw.inventoryId),
    locationKind: asString(raw.locationKind, 'equipment'),
    rarity: asString(raw.rarity, 'normal').toLowerCase(),
    name: asString(raw.name, ''),
    typeLine: asString(raw.typeLine, ''),
    baseType: asString(raw.baseType ?? raw.typeLine, ''),
    ilvl: asNullableNumber(raw.ilvl),
    corrupted: Boolean(raw.corrupted),
    links: asNullableNumber(raw.links),
    sockets: asNullableString(raw.sockets),
    socketCount: asNullableNumber(raw.socketCount),
    socketedCount: asNullableNumber(raw.socketedCount),
    icon: asNullableString(raw.icon),
    modsText: rawMods.map(cleanPoeMarkup),
    rawModsText: rawMods,
    en: raw.en && typeof raw.en === 'object' ? (raw.en as NormalizedItem['en']) : undefined,
    pobText: typeof raw.pobText === 'string' ? raw.pobText : undefined
  };
}

function normalizeSkill(raw: Record<string, unknown>): NormalizedSkill {
  return {
    itemKey: asNullableString(raw.itemKey),
    slot: asNullableString(raw.slot ?? raw.inventoryId),
    name: asString(raw.name || raw.typeLine, 'Unknown Skill'),
    typeLine: asString(raw.typeLine || raw.name, ''),
    icon: asNullableString(raw.icon),
    support: Boolean(raw.support),
    level: asNullableNumber(raw.level),
    quality: asNullableNumber(raw.quality),
    corrupted: Boolean(raw.corrupted),
    socketCount: asNullableNumber(raw.socketCount),
    groupId: asNullableString(raw.groupId),
    socketIndex: asNullableNumber(raw.socketIndex),
    colour: asNullableString(raw.colour),
    groupColours: asStringArray(raw.groupColours),
    linkSize: asNullableNumber(raw.linkSize),
    supports: Array.isArray(raw.supports)
      ? (raw.supports as Record<string, unknown>[])
          .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
          .map((support) => ({
            name: asString(support.name || support.typeLine, 'Support'),
            typeLine: asString(support.typeLine || support.name, ''),
            icon: asNullableString(support.icon),
            support: true as const,
            level: asNullableNumber(support.level),
            quality: asNullableNumber(support.quality)
          }))
      : []
  };
}

function normalizeJewel(raw: Record<string, unknown>): NormalizedJewel {
  const rawMods = Array.isArray(raw.modsText)
    ? asStringArray(raw.modsText)
    : Array.isArray(raw.explicitMods)
      ? asStringArray(raw.explicitMods)
      : [];
  return {
    itemKey: asNullableString(raw.itemKey),
    socketId: asNullableString(raw.socketId ?? raw.inventoryId),
    name: asString(raw.name, ''),
    typeLine: asString(raw.typeLine, ''),
    icon: asNullableString(raw.icon),
    baseType: asString(raw.baseType ?? raw.typeLine, ''),
    rarity: asString(raw.rarity, 'rare').toLowerCase(),
    ilvl: asNullableNumber(raw.ilvl),
    modsText: rawMods.map(cleanPoeMarkup)
  };
}

export function normalizeCharacterSnapshot(
  rawPayload: Record<string, unknown>,
  fallbackGame: GameId = 'poe1',
  passivesExtra?: Record<string, unknown> | null
): CharacterSnapshot {
  const game: GameId = rawPayload.game === 'poe2' ? 'poe2' : rawPayload.game === 'poe1' ? 'poe1' : fallbackGame;
  const charObj = (rawPayload.character && typeof rawPayload.character === 'object'
    ? rawPayload.character
    : {}) as Record<string, unknown>;
  const countsObj = (rawPayload.counts && typeof rawPayload.counts === 'object'
    ? rawPayload.counts
    : {}) as Record<string, unknown>;
  const invObj = (rawPayload.inventory && typeof rawPayload.inventory === 'object'
    ? rawPayload.inventory
    : {}) as Record<string, unknown>;
  const accObj = (rawPayload.account && typeof rawPayload.account === 'object'
    ? rawPayload.account
    : {}) as Record<string, unknown>;

  const equipment = Array.isArray(rawPayload.equipment)
    ? rawPayload.equipment
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .map(normalizeItem)
    : [];

  const rawSkillList = game === 'poe2' ? rawPayload.skills : rawPayload.gems ?? rawPayload.skills;
  const skills = Array.isArray(rawSkillList)
    ? rawSkillList
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .map(normalizeSkill)
    : [];

  const rawJewelList =
    Array.isArray(rawPayload.jewels)
      ? rawPayload.jewels
      : passivesExtra && Array.isArray(passivesExtra.jewels)
        ? passivesExtra.jewels
        : [];
  const jewels = rawJewelList
    .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
    .map(normalizeJewel);

  const passivesRaw = (rawPayload.passives ?? rawPayload.talents ?? {}) as Record<string, unknown>;
  const passives = {
    nodeCount: asNullableNumber(passivesRaw.nodeCount ?? countsObj.passiveNodes ?? countsObj.talentNodes),
    masteryEffectCount: asNullableNumber(passivesRaw.masteryEffectCount),
    treeJewelCount: Number(passivesRaw.treeJewelCount ?? countsObj.treeJewels ?? jewels.length) || 0,
    weaponSet1Count: asNullableNumber(passivesRaw.weaponSet1Count ?? countsObj.weaponSet1Nodes) ?? undefined,
    weaponSet2Count: asNullableNumber(passivesRaw.weaponSet2Count ?? countsObj.weaponSet2Nodes) ?? undefined,
    ascendancy: asNullableString(passivesRaw.ascendancy)
  };

  const profileRaw = rawPayload.profile && typeof rawPayload.profile === 'object'
    ? (rawPayload.profile as Record<string, unknown>)
    : null;

  const profile = profileRaw
    ? {
        buildTitle: asNullableString(profileRaw.buildTitle),
        buildSummary: asNullableString(profileRaw.buildSummary),
        totalTalentCount: asNullableNumber(profileRaw.totalTalentCount),
        assignedTalentCount: asNullableNumber(profileRaw.assignedTalentCount),
        skillsDps: Array.isArray(profileRaw.skillsDps)
          ? profileRaw.skillsDps
              .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
              .map((s) => ({
                name: asString(s.name, 'skill'),
                totalDps: Number(s.totalDps) || 0
              }))
          : []
      }
    : null;

  return {
    game,
    snapshotId: asString(rawPayload.snapshotId, 'unknown'),
    generatedAt: asNullableString(rawPayload.generatedAt),
    accountName: asNullableString(rawPayload.accountName ?? accObj.name ?? charObj.accountName),
    character: {
      name: asString(charObj.name, game === 'poe2' ? 'PoE2 Character' : 'PoE1 Character'),
      level: Number(charObj.level) || 0,
      className: asString(charObj.className ?? charObj.class, 'Unknown'),
      league: asNullableString(charObj.league)
    },
    counts: {
      equipment: Number(countsObj.equipment ?? equipment.length) || equipment.length,
      skills: Number(countsObj.skills ?? skills.length) || skills.length,
      treeJewels: Number(countsObj.treeJewels ?? jewels.length) || jewels.length,
      stashTabs: asNullableNumber(countsObj.stashTabs),
      stashItems: asNullableNumber(countsObj.stashItems),
      passiveNodes: asNullableNumber(countsObj.passiveNodes ?? countsObj.talentNodes ?? passives.nodeCount)
    },
    gold: asNullableNumber(invObj.gold),
    equipment,
    skills,
    jewels,
    passives,
    profile,
    warnings: asStringArray(rawPayload.warnings)
  };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(2));
}

function flattenTradeMods(itemObj: Record<string, unknown>): string[] {
  const mods: string[] = [];
  if (Array.isArray(itemObj.mods)) {
    mods.push(...asStringArray(itemObj.mods));
  }
  if (Array.isArray(itemObj.modsText)) {
    mods.push(...asStringArray(itemObj.modsText));
  }
  const modGroups = itemObj.modsCn && typeof itemObj.modsCn === 'object'
    ? (itemObj.modsCn as Record<string, unknown>)
    : itemObj;
  for (const key of ['implicit', 'enchant', 'fractured', 'explicit', 'crafted', 'implicitMods', 'enchantMods', 'fracturedMods', 'explicitMods', 'craftedMods']) {
    if (Array.isArray(modGroups[key])) {
      mods.push(...asStringArray(modGroups[key]));
    }
  }
  return [...new Set(mods.map(cleanPoeMarkup))];
}

function parsePrice(rawListing: Record<string, unknown>): TradeListing['price'] {
  const p = rawListing.price;
  if (p && typeof p === 'object') {
    const po = p as Record<string, unknown>;
    return {
      amount: asNullableNumber(po.amount),
      currency: asNullableString(po.currency),
      type: asNullableString(po.type)
    };
  }
  if (typeof p === 'string') {
    const m = p.match(/([\d.]+)\s*(\S+)/);
    if (m) {
      return { amount: Number(m[1]), currency: m[2], type: null };
    }
  }
  return null;
}

export function normalizeTradeSearchResult(
  rawPayload: Record<string, unknown>,
  fallbackGame: GameId,
  rateLimit: TradeRateLimitSnapshot
): TradeSearchResult {
  const game: GameId = rawPayload.game === 'poe2' ? 'poe2' : rawPayload.game === 'poe1' ? 'poe1' : fallbackGame;
  const rawItems = Array.isArray(rawPayload.listings)
    ? rawPayload.listings
    : Array.isArray(rawPayload.results)
      ? rawPayload.results
      : Array.isArray(rawPayload.items)
        ? rawPayload.items
        : [];

  const listings: TradeListing[] = rawItems
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .map((entry, idx) => {
      const itemObj = (entry.item && typeof entry.item === 'object'
        ? entry.item
        : entry) as Record<string, unknown>;
      const sellerObj = (entry.seller && typeof entry.seller === 'object'
        ? entry.seller
        : {}) as Record<string, unknown>;

      const cleanList = (v: unknown): string[] => (Array.isArray(v) ? asStringArray(v).map(cleanPoeMarkup).filter(Boolean) : []);
      const properties = Array.isArray(itemObj.properties)
        ? (itemObj.properties as unknown[])
            .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
            .map((p) => ({ name: asString(p.name, ''), value: asString(p.value, '') }))
            .filter((p) => p.name)
        : [];
      const implicitMods = cleanList(itemObj.implicitMods);
      const fracturedMods = cleanList(itemObj.fracturedMods);
      const explicitMods = cleanList(itemObj.explicitMods);
      const craftedMods = cleanList(itemObj.craftedMods);
      const enchantMods = cleanList(itemObj.enchantMods);
      const runeMods = cleanList(itemObj.runeMods);
      const rawAffixes = itemObj.affixes && typeof itemObj.affixes === 'object' ? (itemObj.affixes as Record<string, unknown>) : null;
      const affixes =
        rawAffixes &&
        typeof rawAffixes.prefixes === 'number' &&
        typeof rawAffixes.suffixes === 'number'
          ? {
              prefixes: rawAffixes.prefixes,
              suffixes: rawAffixes.suffixes,
              maxEach: typeof rawAffixes.maxEach === 'number' ? rawAffixes.maxEach : 3,
              openPrefixes:
                typeof rawAffixes.openPrefixes === 'number'
                  ? rawAffixes.openPrefixes
                  : Math.max(0, (typeof rawAffixes.maxEach === 'number' ? rawAffixes.maxEach : 3) - rawAffixes.prefixes),
              openSuffixes:
                typeof rawAffixes.openSuffixes === 'number'
                  ? rawAffixes.openSuffixes
                  : Math.max(0, (typeof rawAffixes.maxEach === 'number' ? rawAffixes.maxEach : 3) - rawAffixes.suffixes)
            }
          : null;

      return {
        listingId: asString(entry.listingId ?? entry.id, `listing-${idx}`),
        game,
        indexedAt: asNullableString(entry.indexedAt ?? entry.indexed),
        price: parsePrice(entry),
        seller: {
          account: asNullableString(sellerObj.account ?? entry.account ?? (typeof entry.seller === 'string' ? entry.seller : null)),
          online: typeof sellerObj.online === 'boolean' ? sellerObj.online : null,
          status: asNullableString(sellerObj.status ?? entry.status)
        },
        item: {
          rarity: asString(itemObj.rarity, 'rare').toLowerCase(),
          name: asString(itemObj.name, ''),
          typeLine: asString(itemObj.typeLine ?? itemObj.type, ''),
          baseType: asString(itemObj.baseType ?? itemObj.typeLine ?? itemObj.type, ''),
          ilvl: asNullableNumber(itemObj.ilvl),
          corrupted: Boolean(itemObj.corrupted),
          sockets: asNullableString(itemObj.sockets),
          modsCn: flattenTradeMods(itemObj),
          ...(implicitMods.length ? { implicitMods } : {}),
          ...(fracturedMods.length ? { fracturedMods } : {}),
          ...(explicitMods.length ? { explicitMods } : {}),
          ...(craftedMods.length ? { craftedMods } : {}),
          ...(enchantMods.length ? { enchantMods } : {}),
          ...(runeMods.length ? { runeMods } : {}),
          ...(affixes ? { affixes } : {}),
          ...(properties.length ? { properties } : {}),
          pobText: typeof itemObj.pobText === 'string' ? itemObj.pobText : undefined
        },
        whisper: asNullableString(entry.whisper)
      };
    });

  // Per-currency stats only — never fabricate unverified cross-currency exchange rates.
  const byCurrency = new Map<string, number[]>();
  for (const l of listings) {
    if (l.price?.amount != null && l.price.currency) {
      const arr = byCurrency.get(l.price.currency) ?? [];
      arr.push(l.price.amount);
      byCurrency.set(l.price.currency, arr);
    }
  }
  const currencyStats: TradeCurrencyStats[] = [...byCurrency.entries()]
    .map(([currency, amounts]) => ({
      currency,
      count: amounts.length,
      min: Math.min(...amounts),
      median: median(amounts),
      max: Math.max(...amounts)
    }))
    .sort((a, b) => b.count - a.count);

  const rawFreshness =
    rawPayload.freshness && typeof rawPayload.freshness === 'object'
      ? (rawPayload.freshness as Record<string, unknown>)
      : null;

  return {
    game,
    league: asNullableString(rawPayload.league),
    queryId: asNullableString(rawPayload.queryId ?? rawPayload.id),
    total: Number(rawPayload.total ?? listings.length) || 0,
    returned: listings.length,
    tradeUrl: asNullableString(rawPayload.url ?? rawPayload.tradeUrl),
    currencyStats,
    listings,
    freshness: rawFreshness
      ? {
          source: rawFreshness.source === 'cache' ? 'cache' : 'live',
          fetchedAt: asNullableString(rawFreshness.fetchedAt),
          ageSec: Number(rawFreshness.ageSec ?? 0) || 0,
          maxAgeSec: Number(rawFreshness.maxAgeSec ?? 21600) || 0,
          stale: Boolean(rawFreshness.stale),
          cacheMode:
            rawFreshness.cacheMode === 'live' || rawFreshness.cacheMode === 'cache_only'
              ? rawFreshness.cacheMode
              : 'prefer_cache',
          historyCount: Number(rawFreshness.historyCount ?? 0) || 0,
          history: Array.isArray(rawFreshness.history) ? (rawFreshness.history as TradeSearchResult['freshness'] extends infer T ? T extends { history: infer H } ? H : never : never) : []
        }
      : null,
    rateLimit,
    channel: rawPayload.channel === 'currency_exchange' ? 'currency_exchange' : 'web_trade',
    notes: asStringArray(rawPayload.notes),
    exchange:
      rawPayload.exchange && typeof rawPayload.exchange === 'object'
        ? (rawPayload.exchange as Record<string, unknown>)
        : null,
    warnings: asStringArray(rawPayload.warnings)
  };
}

export function normalizeAppraisalResult(
  rawPayload: Record<string, unknown>,
  rateLimit: TradeRateLimitSnapshot,
  fallbackGame: GameId = 'poe1'
): AppraisalResult {
  const game: GameId = rawPayload.game === 'poe2' ? 'poe2' : rawPayload.game === 'poe1' ? 'poe1' : fallbackGame;
  const targetObj = (rawPayload.target && typeof rawPayload.target === 'object'
    ? rawPayload.target
    : {}) as Record<string, unknown>;

  // Handle poe_appraisal's poecurrency.top currency valuation shape (kind === 'currency')
  if (rawPayload.kind === 'currency') {
    const totalObj = (rawPayload.total && typeof rawPayload.total === 'object'
      ? rawPayload.total
      : {}) as Record<string, unknown>;
    const curObj = (rawPayload.currency && typeof rawPayload.currency === 'object'
      ? rawPayload.currency
      : {}) as Record<string, unknown>;

    // Guard against upstream fuzzy currency mismatches (e.g. "墨色圣油" -> "金色圣油", "护甲片" -> "污秽护甲片")
    const targetName = asString(targetObj.baseType || targetObj.name, '').trim();
    const matchedName = asString(curObj.name, '').trim();
    const isNameMismatch = Boolean(targetName && matchedName && targetName !== matchedName);
    const isAnomaly = Boolean(curObj.anomaly);

    const chaosVal = isNameMismatch ? null : asNullableNumber(totalObj.chaos ?? curObj.chaos);
    const divineVal = isNameMismatch ? null : asNullableNumber(totalObj.divine ?? curObj.divine);
    const useDivine = divineVal != null && divineVal >= 1;
    const price = useDivine ? Number(divineVal!.toFixed(2)) : chaosVal != null && chaosVal > 0 ? Number(chaosVal.toFixed(1)) : null;
    const currency = price != null ? (useDivine ? 'divine' : 'chaos') : null;
    const label = isNameMismatch
      ? `通货表错配（${targetName} ≠ ${matchedName}），已拦截`
      : asNullableString(totalObj.text ?? totalObj.label) ??
        (price != null && currency ? `${price} ${currency}` : '无通货报价');
    const note = isNameMismatch
      ? `上游 poecurrency.top 模糊匹配将「${targetName}」错配为「${matchedName}」，已自动拦截避免误标高价。`
      : [asNullableString(rawPayload.note), isAnomaly ? `⚠ 数据异常标记：${asString(curObj.errorInfo, 'anomaly')}` : null]
          .filter(Boolean)
          .join(' ');

    return {
      game,
      snapshotId: asNullableString(rawPayload.snapshotId),
      league: asNullableString(rawPayload.league),
      target: {
        itemKey: asNullableString(targetObj.itemKey),
        slot: asNullableString(targetObj.tab ?? targetObj.slot),
        name: asNullableString(targetObj.name ?? targetObj.baseType),
        baseType: asNullableString(targetObj.baseType),
        ilvl: null
      },
      effectiveMods: [],
      baseOnly: true,
      comparableCount: 0,
      looseCount: 0,
      pool: {
        base: asNullableString(targetObj.baseType),
        count: Number(targetObj.stackSize ?? 1) || 1,
        total: Number(targetObj.stackSize ?? 1) || 1,
        cached: Boolean(curObj.cached)
      },
      estimate: {
        price,
        currency,
        classification: isNameMismatch ? 'mismatch' : 'currency',
        label,
        depthCount: null,
        samples: null,
        range: [price, price],
        snipe: false,
        looseFloor: null,
        otherCurrencies: null
      },
      samples: [],
      drivers: [],
      note: note || null,
      rateLimit
    };
  }

  // Handle poe_appraisal's type-only valuation shape (kind === 'typed': corpses/灵柩, gems, div cards, viscera, etc.)
  if (rawPayload.kind === 'typed') {
    const typeObj = (rawPayload.type && typeof rawPayload.type === 'object'
      ? rawPayload.type
      : {}) as Record<string, unknown>;
    const mqObj = (rawPayload.marketQuery && typeof rawPayload.marketQuery === 'object'
      ? rawPayload.marketQuery
      : {}) as Record<string, unknown>;
    const estObj = (rawPayload.estimate && typeof rawPayload.estimate === 'object'
      ? rawPayload.estimate
      : {}) as Record<string, unknown>;
    const rawRange = Array.isArray(estObj.range)
      ? estObj.range
      : [estObj.low ?? null, estObj.high ?? null];
    const samples = Array.isArray(rawPayload.samples)
      ? rawPayload.samples
          .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
          .map((s) => ({
            price: s.price ?? null,
            ilvl: asNullableNumber(s.ilvl),
            name: asNullableString(s.name),
            missing: [],
            extra: []
          }))
      : [];

    return {
      game,
      snapshotId: asNullableString(rawPayload.snapshotId),
      league: asNullableString(rawPayload.league),
      target: {
        itemKey: asNullableString(targetObj.itemKey),
        slot: asNullableString(targetObj.tab ?? targetObj.slot),
        name: asNullableString(targetObj.name ?? targetObj.baseType),
        baseType: asNullableString(typeObj.base ?? targetObj.baseType),
        ilvl: asNullableNumber(targetObj.ilvl)
      },
      effectiveMods: [],
      baseOnly: true,
      comparableCount: Number(mqObj.total ?? estObj.matched ?? samples.length) || 0,
      looseCount: 0,
      pool: {
        base: asNullableString(typeObj.base ?? targetObj.baseType),
        count: samples.length,
        total: Number(mqObj.total ?? estObj.matched ?? 0) || 0,
        cached: false
      },
      estimate: {
        price: asNullableNumber(estObj.price),
        currency: asNullableString(estObj.currency),
        classification: asNullableString(estObj.classification),
        label: asNullableString(estObj.label),
        depthCount: asNullableNumber(estObj.depthCount),
        samples: asNullableNumber(estObj.samples),
        range: [asNullableNumber(rawRange[0]), asNullableNumber(rawRange[1])],
        snipe: Boolean(estObj.snipe),
        looseFloor: null,
        otherCurrencies: null
      },
      samples,
      drivers: [],
      note: asNullableString(rawPayload.note),
      rateLimit
    };
  }

  const poolObj = (rawPayload.pool && typeof rawPayload.pool === 'object'
    ? rawPayload.pool
    : {}) as Record<string, unknown>;
  const estObj = (rawPayload.estimate && typeof rawPayload.estimate === 'object'
    ? rawPayload.estimate
    : {}) as Record<string, unknown>;
  const rawRange = Array.isArray(estObj.range) ? estObj.range : [null, null];

  const effectiveMods: string[] = Array.isArray(rawPayload.effectiveMods)
    ? rawPayload.effectiveMods
        .map((m) => {
          if (typeof m === 'string') return cleanPoeMarkup(m);
          if (m && typeof m === 'object') {
            const mo = m as Record<string, unknown>;
            const txt = cleanPoeMarkup(asString(mo.text || mo.id, ''));
            if (!txt) return '';
            if (mo.value != null && !txt.includes(String(mo.value))) {
              return `${txt} [${mo.value}]`;
            }
            return txt;
          }
          return '';
        })
        .filter((s) => s.length > 0)
    : [];

  let looseFloorStr: string | null = null;
  if (typeof estObj.looseFloor === 'string') {
    looseFloorStr = estObj.looseFloor;
  } else if (estObj.looseFloor && typeof estObj.looseFloor === 'object') {
    const lf = estObj.looseFloor as Record<string, unknown>;
    if (lf.price != null) {
      looseFloorStr = `${lf.price} ${lf.currency ?? ''}`.trim();
    }
  }

  const samples = Array.isArray(rawPayload.samples)
    ? rawPayload.samples
        .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
        .map((s) => ({
          price: s.price ?? null,
          ilvl: asNullableNumber(s.ilvl),
          name: asNullableString(s.name),
          missing: asStringArray(s.missing).map(cleanPoeMarkup),
          extra: asStringArray(s.extra).map(cleanPoeMarkup)
        }))
    : [];

  const drivers = Array.isArray(rawPayload.drivers)
    ? rawPayload.drivers.filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
    : [];

  return {
    game,
    snapshotId: asNullableString(rawPayload.snapshotId),
    league: asNullableString(rawPayload.league),
    target: {
      itemKey: asNullableString(targetObj.itemKey),
      slot: asNullableString(targetObj.slot),
      name: asNullableString(targetObj.name),
      baseType: asNullableString(targetObj.baseType),
      ilvl: asNullableNumber(targetObj.ilvl)
    },
    effectiveMods,
    baseOnly: Boolean(rawPayload.baseOnly),
    comparableCount: Number(rawPayload.comparableCount) || 0,
    looseCount: Number(rawPayload.looseCount) || 0,
    pool: {
      base: asNullableString(poolObj.base),
      count: Number(poolObj.count) || 0,
      total: Number(poolObj.total) || 0,
      cached: Boolean(poolObj.cached)
    },
    estimate: {
      price: asNullableNumber(estObj.price),
      currency: asNullableString(estObj.currency),
      classification: asNullableString(estObj.classification),
      label: asNullableString(estObj.label),
      depthCount: asNullableNumber(estObj.depthCount),
      samples: asNullableNumber(estObj.samples),
      range: [asNullableNumber(rawRange[0]), asNullableNumber(rawRange[1])],
      snipe: Boolean(estObj.snipe),
      looseFloor: looseFloorStr,
      otherCurrencies:
        estObj.otherCurrencies && typeof estObj.otherCurrencies === 'object'
          ? (estObj.otherCurrencies as Record<string, unknown>)
          : null
    },
    samples,
    drivers,
    note: asNullableString(rawPayload.note),
    rateLimit
  };
}


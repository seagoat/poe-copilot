export type GameId = 'poe1' | 'poe2';

export type Severity = 'red' | 'yellow' | 'green';

export type UpstreamErrorCode =
  | 'AUTH_EXPIRED'
  | 'RATE_LIMITED'
  | 'UNSUPPORTED_BY_GAME'
  | 'NOT_FOUND'
  | 'UPSTREAM_UNAVAILABLE'
  | 'UPSTREAM_ERROR';

export interface UpstreamErrorDetail {
  code: UpstreamErrorCode;
  message: string;
  retryable: boolean;
  retryAfterMs?: number;
}

export interface McpExtractedResult<T = unknown> {
  ok: boolean;
  data?: T;
  source: 'structuredContent' | 'textJson' | 'error';
  error?: UpstreamErrorDetail;
}

export interface NormalizedItem {
  itemKey: string;
  slot: string | null;
  locationKind: string;
  rarity: string;
  name: string;
  typeLine: string;
  baseType: string;
  ilvl: number | null;
  corrupted: boolean;
  links: number | null;
  sockets: string | null;
  socketCount: number | null;
  socketedCount: number | null;
  icon: string | null;
  modsText: string[];
  rawModsText: string[];
  en?: {
    name: string | null;
    typeLine: string | null;
    baseType: string | null;
    mods?: Record<string, string[]>;
    untranslatedMods?: string[];
  };
  pobText?: string;
}

export interface NormalizedSupportSkill {
  name: string;
  typeLine: string;
  icon: string | null;
  support: true;
  level: number | null;
  quality: number | null;
}

export interface NormalizedSkill {
  itemKey: string | null;
  slot: string | null;
  name: string;
  typeLine: string;
  /** Item icon URL (poecdn) when the source payload carries one. */
  icon: string | null;
  support: boolean;
  level: number | null;
  quality: number | null;
  corrupted: boolean;
  socketCount: number | null;
  /**
   * PoE1: the link group inside the parent item ("BodyArmour:0"), because gems
   * only affect the other gems they share sockets with.
   * PoE2: the main skill's item key — supports belong to that main skill.
   */
  groupId: string | null;
  /** PoE1: socket index inside the parent item (drives the displayed order). */
  socketIndex: number | null;
  /** PoE1: colour letter of the socket holding this gem (G/B/R/W). */
  colour: string | null;
  /** Colours of the whole group, in socket order (PoE1 layer) / gem sockets (PoE2). */
  groupColours: string[];
  /** PoE1: sockets in this link group (6 = six-link); PoE2: gem sockets on the group. */
  linkSize: number | null;
  /** PoE2: support gems attached to this main skill. */
  supports: NormalizedSupportSkill[];
}

export interface NormalizedJewel {
  itemKey: string | null;
  socketId: string | null;
  name: string;
  typeLine: string;
  baseType: string;
  rarity: string;
  ilvl: number | null;
  /** Item icon URL (poecdn) when the source payload carries one. */
  icon: string | null;
  modsText: string[];
}

export interface NormalizedPassives {
  nodeCount: number | null;
  masteryEffectCount: number | null;
  treeJewelCount: number;
  weaponSet1Count?: number;
  weaponSet2Count?: number;
  ascendancy?: string | null;
}

export interface CharacterProfileInfo {
  buildTitle?: string | null;
  buildSummary?: string | null;
  totalTalentCount?: number | null;
  assignedTalentCount?: number | null;
  skillsDps?: Array<{ name: string; totalDps: number }>;
}

export interface PassiveTreeNode {
  id: number;
  x: number;
  y: number;
  name: string;
  kind: 'normal' | 'notable' | 'keystone' | 'jewel' | 'mastery' | 'ascendancy';
  ascendancy?: string | null;
}

/** Local PoB tree geometry for the panel: node positions, adjacency and the snapshot's allocated ids. */
export interface PassiveTreeMapPayload {
  format: number;
  game: GameId;
  treeVersion: string;
  snapshotId?: string;
  allocated: number[];
  nodes: PassiveTreeNode[];
  edges: Array<[number, number]>;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
}

export interface CharacterSnapshot {
  game: GameId;
  snapshotId: string;
  generatedAt: string | null;
  accountName: string | null;
  character: {
    name: string;
    level: number;
    className: string;
    league: string | null;
  };
  counts: {
    equipment: number;
    skills: number;
    treeJewels: number;
    stashTabs?: number | null;
    stashItems?: number | null;
    passiveNodes?: number | null;
  };
  gold?: number | null;
  equipment: NormalizedItem[];
  skills: NormalizedSkill[];
  jewels: NormalizedJewel[];
  passives: NormalizedPassives;
  profile?: CharacterProfileInfo | null;
  warnings: string[];
}

export interface TradeQueryHint {
  label: string;
  game?: GameId;
  name?: string;
  type?: string;
  term?: string;
  category?: string;
  rarity?: 'normal' | 'magic' | 'rare' | 'unique' | 'nonunique' | 'uniquefoil';
  status?: 'securable' | 'any' | 'online';
  stats?: Array<{ id?: string; text?: string; min?: number; max?: number; value?: number }>;
  price?: { min?: number; max?: number; currency?: string };
  ilvl?: { min?: number; max?: number };
  corrupted?: boolean;
  links?: number;
  limit?: number;
}

export interface ResistTargetSpec {
  cap: number;
  /** Optional PoB/manual verified value bound to a specific snapshotId (used until Phase 2 pob-calc-mcp) */
  verifiedCurrent?: number;
  verifiedSnapshotId?: string;
  /** Optional additive offset (e.g. Kitava -60 + Purity of Elements + passives) for snapshot estimation */
  baselineOffset?: number;
  recommendedFix?: string;
  tradeHint?: TradeQueryHint;
}

export interface GemTargetRule {
  nameMatch: string;
  isSupport: boolean;
  minLevel?: number;
  minQuality?: number;
  note?: string;
}

export interface SlotCheckRule {
  id: string;
  slot: string;
  title: string;
  severity?: 'red' | 'yellow';
  /** Match specific item name/typeLine when multiple items share a slot */
  itemMatch?: string;
  /** Regex that must match at least one mod line (cleaned text) */
  requireModRegex?: string;
  /** Regex that must NOT match */
  forbidModRegex?: string;
  /** Extract first capture group as number and assert >= minValue */
  numericModRegex?: string;
  numericMatchMode?: 'max' | 'min' | 'first';
  minValue?: number;
  /** Minimum number of mods matching requireModRegex (default 1) */
  minMatches?: number;
  suggestedAction: string;
  tradeHint?: TradeQueryHint;
}

export interface UpgradeRoadmapItem {
  id: string;
  order: number;
  title: string;
  slot?: string;
  estimatedCost: string;
  priority: 'P0' | 'P1' | 'P2';
  rationale: string;
  craftOrBuy: 'buy' | 'craft' | 'farm';
  tradeHint?: TradeQueryHint;
}

export interface ReservedStashItem {
  location: string;
  item: string;
  purpose: string;
}

export interface GoalInitialTodo {
  id: string;
  title: string;
  detail: string;
  priority: 'P0' | 'P1' | 'P2';
  category: string;
  gapCode?: string;
}

export interface MilestoneItemSpec {
  id: string;
  name: string;
  slot?: string;
  quantity?: number;
  owned?: boolean;
  /** Optional bargain alert threshold in Divine Orbs (triggers dipAlert when unit price <= alertMaxDivine). */
  alertMaxDivine?: number;
  /** Optional fallback unit estimate in Divine Orbs when market has no quote yet. */
  fallbackPriceDivine?: number;
  note?: string;
  query: Omit<TradeQueryHint, 'label'>;
}

export interface BuildMilestoneSpec {
  id: string;
  title: string;
  stage?: string;
  color?: string;
  minLevel?: number;
  requirements?: string[];
  notes?: string;
  items: MilestoneItemSpec[];
}

export interface BuildGoalSpec {
  id: string;
  game: GameId;
  title: string;
  characterName: string;
  league?: string;
  /** Build intent: main skill to evaluate against (CN or EN name). */
  mainSkill?: string;
  archetype: string;
  referenceBuild?: string;
  pobXmlPath?: string;
  strategy: {
    budgetTier: string;
    contentTarget: string;
    craftPreference: 'buy' | 'hybrid' | 'self-craft';
    survivalVsDps: 'survival-first' | 'balanced' | 'dps-first';
    notes?: string[];
  };
  resistTargets?: {
    fire?: ResistTargetSpec;
    cold?: ResistTargetSpec;
    lightning?: ResistTargetSpec;
    chaos?: ResistTargetSpec;
  };
  gemTargets?: GemTargetRule[];
  slotChecks?: SlotCheckRule[];
  flaskRules?: {
    checkUtilityOverlap?: boolean;
    requireAutoUseEnchant?: boolean;
    requireBleedImmunityOnLifeFlask?: boolean;
  };
  poe2Rules?: {
    minSpirit?: number;
    checkAugmentSockets?: boolean;
    minSkillLevel?: number;
  };
  upgradeRoadmap: UpgradeRoadmapItem[];
  /** F-012: Structured transition milestones with prerequisite gates & market-tracked item baskets. */
  milestones?: BuildMilestoneSpec[];
  reservedStash: ReservedStashItem[];
  mechanicsNotes: string[];
  initialTodos: GoalInitialTodo[];
}

export interface ResistanceStatus {
  element: 'fire' | 'cold' | 'lightning' | 'chaos';
  label: string;
  current: number;
  cap: number;
  delta: number;
  severity: Severity;
  source: 'verified_snapshot' | 'gear_estimated' | 'pob_calc';
  gearSum: number;
  note?: string;
}

export interface DiagnosticMetric {
  key: string;
  label: string;
  value: string;
  target?: string;
  severity: Severity;
  source: 'snapshot' | 'goal_baseline' | 'pob_calc';
}

export interface DiagnosticGap {
  code: string;
  severity: Severity;
  category: 'resistance' | 'gem' | 'flask' | 'slot' | 'jewel' | 'poe2' | 'roadmap' | 'system';
  title: string;
  summary: string;
  evidence: string[];
  suggestedAction: string;
  slot?: string;
  tradeHint?: TradeQueryHint;
}

export interface PobCalcMetrics {
  primaryDps: number;
  primaryDpsSource: string;
  isMinion: boolean;
  offence: {
    fullDps: number;
    combinedDps: number;
    totalDps: number;
    totalDotDps: number;
    hitChance: number | null;
    speed: number | null;
    critChance: number | null;
    critMultiplier: number | null;
    minion: {
      combinedDps: number;
      totalDps: number;
      totalDotDps: number;
      poisonDps: number;
      poisonChance: number | null;
      poisonStacks: number | null;
      speed: number | null;
      life: number | null;
    } | null;
  };
  defence: {
    life: number;
    lifeUnreserved: number | null;
    mana: number;
    manaUnreserved: number | null;
    energyShield: number;
    ward: number | null;
    armour: number;
    evasion: number;
    totalEhp: number;
    physMaxHit: number;
    fireMaxHit: number;
    coldMaxHit: number;
    lightningMaxHit: number;
    chaosMaxHit: number;
    blockChance: number;
    spellBlockChance: number;
    spellSuppressionChance: number;
    lifeRegen: number | null;
    netLifeRegen: number | null;
    movementSpeedMod: number | null;
  };
  resistances: {
    fire: number;
    cold: number;
    lightning: number;
    chaos: number;
    fireMax: number;
    coldMax: number;
    lightningMax: number;
    chaosMax: number;
    fireTotal: number | null;
    coldTotal: number | null;
    lightningTotal: number | null;
    chaosTotal: number | null;
    fireOverCap: number | null;
    coldOverCap: number | null;
    lightningOverCap: number | null;
    chaosOverCap: number | null;
  };
  attributes: {
    str: number;
    dex: number;
    int: number;
    strReq: number | null;
    dexReq: number | null;
    intReq: number | null;
  };
}

export interface PobCalcDelta {
  primaryDps: number;
  primaryDpsPct: number | null;
  fullDps: number;
  minionCombinedDps: number;
  life: number;
  energyShield: number;
  armour: number;
  evasion: number;
  totalEhp: number;
  totalEhpPct: number | null;
  physMaxHit: number;
  fireMaxHit: number;
  coldMaxHit: number;
  lightningMaxHit: number;
  chaosMaxHit: number;
  blockChance: number;
  spellBlockChance: number;
  spellSuppressionChance: number;
  fireResist: number;
  coldResist: number;
  lightningResist: number;
  chaosResist: number;
  fireResistTotal: number;
  coldResistTotal: number;
  lightningResistTotal: number;
  chaosResistTotal: number;
  str: number;
  dex: number;
  int: number;
}

export interface PobMainSkillGem {
  index: number;
  name: string;
  level: number;
  quality: number;
  enabled: boolean;
  isSupport: boolean;
}

export interface PobCalcSnapshotSummary {
  game: GameId;
  pobVersion: string;
  buildName: string;
  xmlPath: string | null;
  characterLevel: number | null;
  className: string | null;
  ascendancyName: string | null;
  mainSkill: string | null;
  metrics: PobCalcMetrics;
  equippedSlots: Array<{
    slotName: string;
    itemId: number;
    name: string;
    baseName: string;
    rarity: string;
  }>;
  mainSkillGems?: PobMainSkillGem[];
  loadMs?: number;
  cacheHit?: boolean;
}

export interface PobGemSimulateResult {
  game: GameId;
  gemIndex: number;
  beforeGem: { index: number; name: string; level: number; quality: number; enabled: boolean };
  afterGem: { index: number; name: string; level: number; quality: number; enabled: boolean };
  before: PobCalcMetrics;
  after: PobCalcMetrics;
  delta: PobCalcDelta;
  calcMs: number;
}

export interface PobItemDiffResult {
  game: GameId;
  slotName: string;
  replacedItem: { name: string; baseName: string; rarity: string } | null;
  candidateItem: { name: string; baseName: string; rarity: string };
  before: PobCalcMetrics;
  after: PobCalcMetrics;
  delta: PobCalcDelta;
  calcMs: number;
}

/** A whole-build variant result: one or several slots swapped at once. */
export interface PobBundleDiffEntry {
  id: string;
  label: string;
  ok: boolean;
  price?: number | null;
  currency?: string | null;
  changes?: Array<{ slotName: string; candidateName: string | null; replacedItem: string | null }>;
  after?: PobCalcMetrics;
  delta?: PobCalcDelta;
  error?: string;
}

export interface PobBundleDiffResult {
  game: GameId;
  before: PobCalcMetrics;
  count: number;
  results: PobBundleDiffEntry[];
  calcMs: number;
}

export interface PobModSimulateResult {
  game: GameId;
  slotName: string;
  originalItem: { name: string; baseName: string; rarity: string };
  modifiedRaw: string;
  before: PobCalcMetrics;
  after: PobCalcMetrics;
  delta: PobCalcDelta;
  calcMs: number;
}

export type PobTreeScanSortBy = 'balanced' | 'dps' | 'ehp' | 'survival' | 'physMaxHit' | 'life';

export interface PobTreePathStep {
  id: number;
  nameEn: string;
  nameCn: string;
  type: string;
}

export interface PobTreeMaxResDelta {
  fire: number;
  cold: number;
  lightning: number;
  chaos: number;
}

export interface PobTreePerPointMetrics {
  dpsPct: number;
  ehpPct: number;
  physMaxHit: number;
  life: number;
}

export interface PobTreeAddCandidate {
  id: number;
  nameEn: string;
  nameCn: string;
  type: string;
  statsEn: string[];
  statsCn: string[];
  points: number;
  path: PobTreePathStep[];
  delta: PobCalcDelta;
  maxResDelta: PobTreeMaxResDelta;
  perPoint: PobTreePerPointMetrics;
  score: number;
}

export interface PobTreeMasteryCandidate {
  id: number;
  effectId: number;
  nameEn: string;
  nameCn: string;
  statsEn: string[];
  statsCn: string[];
  points: number;
  path: PobTreePathStep[];
  delta: PobCalcDelta;
  maxResDelta: PobTreeMaxResDelta;
  perPoint: PobTreePerPointMetrics;
  score: number;
  isUtility: boolean;
}

export interface PobTreeSocketCandidate {
  id: number;
  nameEn: string;
  nameCn: string;
  type: string;
  points: number;
  path: PobTreePathStep[];
}

export interface PobTreeRefundCandidate {
  id: number;
  nameEn: string;
  nameCn: string;
  type: string;
  statsEn: string[];
  statsCn: string[];
  refundPoints: number;
  nodes: PobTreePathStep[];
  isDeadEndStub: boolean;
  breaksAttrReq: boolean;
  breaksResCap: boolean;
  delta: PobCalcDelta;
  lossPerPoint: number;
}

export interface PobTreeScanResult {
  game: GameId;
  pobVersion: string;
  buildName: string;
  xmlPath: string | null;
  characterLevel: number | null;
  translationSource?: string;
  treeMeta: {
    allocatedCount: number;
    treeSignature: string;
    evaluatedCount: number;
  };
  sortBy: PobTreeScanSortBy;
  maxDist: number;
  before: PobCalcMetrics;
  topAddNodes: PobTreeAddCandidate[];
  topMasteries: PobTreeMasteryCandidate[];
  utilityMasteries: PobTreeMasteryCandidate[];
  nearbySockets: PobTreeSocketCandidate[];
  lowValueAllocated: PobTreeRefundCandidate[];
  calcMs: number;
}

export type TreeScanTriggerReason = 'initial' | 'level_up' | 'tree_changed' | 'manual' | 'cached';

export interface PobTreeScanCacheEntry {
  key: string;
  game: GameId;
  characterName: string;
  snapshotId: string;
  characterLevel: number;
  previousLevel?: number | null;
  treeSignature: string;
  sortBy: PobTreeScanSortBy;
  maxDist: number;
  triggerReason: TreeScanTriggerReason;
  updatedAt: string;
  scan: PobTreeScanResult;
}

export interface DiagnosticReport {
  game: GameId;
  goalId: string;
  goalTitle: string;
  snapshotId: string;
  generatedAt: string;
  character: CharacterSnapshot['character'];
  summary: {
    red: number;
    yellow: number;
    green: number;
    overallStatus: Severity;
    pobCalcAvailable: boolean;
  };
  pobCalc?: PobCalcSnapshotSummary | null;
  resistances: ResistanceStatus[];
  metrics: DiagnosticMetric[];
  gaps: DiagnosticGap[];
  roadmap: UpgradeRoadmapItem[];
  reservedStash: ReservedStashItem[];
  mechanicsNotes: string[];
  warnings: string[];
}

export interface TodoItem {
  id: string;
  game: GameId;
  goalId: string;
  title: string;
  detail: string;
  status: 'open' | 'done';
  priority: 'P0' | 'P1' | 'P2';
  category: string;
  gapCode?: string;
  boundSnapshotId: string;
  verifiedSnapshotId?: string | null;
  autoStatus?: 'gap_still_open' | 'gap_resolved' | 'manual';
  source: string;
  createdAt: string;
  updatedAt: string;
}

export interface TradePrice {
  amount: number | null;
  currency: string | null;
  type: string | null;
}

export interface TradeAffixSummary {
  prefixes: number;
  suffixes: number;
  maxEach: number;
  openPrefixes: number;
  openSuffixes: number;
}

export interface TradeListing {
  listingId: string;
  game: GameId;
  indexedAt: string | null;
  price: TradePrice | null;
  seller: {
    account: string | null;
    online: boolean | null;
    status: string | null;
  };
  item: {
    rarity: string;
    name: string;
    typeLine: string;
    baseType: string;
    ilvl: number | null;
    corrupted: boolean;
    sockets?: string | null;
    modsCn: string[];
    implicitMods?: string[];
    fracturedMods?: string[];
    explicitMods?: string[];
    craftedMods?: string[];
    enchantMods?: string[];
    runeMods?: string[];
    affixes?: TradeAffixSummary | null;
    /** Local item properties (defence values, weapon damage, quality, …) in CN text. */
    properties?: Array<{ name: string; value: string }>;
    pobText?: string;
  };
  whisper: string | null;
}

export interface TradeCurrencyStats {
  currency: string;
  count: number;
  min: number;
  median: number;
  max: number;
}

export interface TradeRateLimitSnapshot {
  inFlight: boolean;
  queueLength: number;
  minIntervalMs: number;
  nextAvailableAt: string | null;
  cooldownRemainingMs: number;
  lastError: string | null;
}

export type TradeCacheMode = 'prefer_cache' | 'live' | 'cache_only';

export interface TradePriceHistorySample {
  fetchedAt: string;
  total: number;
  currencyStats: Record<string, { count: number; min: number; median: number; max: number }>;
}

export interface TradeFreshnessMeta {
  source: 'cache' | 'live';
  fetchedAt: string | null;
  ageSec: number;
  maxAgeSec: number;
  stale: boolean;
  cacheMode: TradeCacheMode;
  historyCount: number;
  history: TradePriceHistorySample[];
}

export interface TradeSearchResult {
  game: GameId;
  league: string | null;
  queryId: string | null;
  total: number;
  returned: number;
  tradeUrl: string | null;
  currencyStats: TradeCurrencyStats[];
  listings: TradeListing[];
  freshness?: TradeFreshnessMeta | null;
  rateLimit: TradeRateLimitSnapshot;
  channel?: 'web_trade' | 'currency_exchange';
  notes?: string[];
  exchange?: Record<string, unknown> | null;
  warnings: string[];
}

export interface AppraisalCandidate {
  itemKey: string;
  slot: string | null;
  name: string | null;
  baseType: string;
  rarity: string;
  ilvl: number | null;
  modCount: number;
}

export interface AppraisalResult {
  game: GameId;
  snapshotId: string | null;
  league: string | null;
  target: {
    itemKey?: string | null;
    slot?: string | null;
    name?: string | null;
    baseType?: string | null;
    ilvl?: number | null;
  };
  effectiveMods: string[];
  baseOnly: boolean;
  comparableCount: number;
  looseCount: number;
  pool: {
    base: string | null;
    count: number;
    total: number;
    cached: boolean;
  };
  estimate: {
    price: number | null;
    currency: string | null;
    classification: string | null;
    label: string | null;
    depthCount: number | null;
    samples: number | null;
    range: [number | null, number | null];
    snipe: boolean;
    looseFloor: string | null;
    otherCurrencies: Record<string, unknown> | null;
  };
  samples: Array<{
    price: unknown;
    ilvl: number | null;
    name: string | null;
    missing: string[];
    extra: string[];
  }>;
  drivers: Array<Record<string, unknown>>;
  note: string | null;
  rateLimit: TradeRateLimitSnapshot;
}

export interface UpstreamHealthSummary {
  characterMcp: {
    connected: boolean;
    poe1Latest: string | null;
    poe2Latest: string | null;
    error?: string | null;
  };
  tradeMcp: {
    connected: boolean;
    poe1League: string | null;
    poe2League: string | null;
    sessionPresent: boolean | null;
    rateLimit: TradeRateLimitSnapshot;
    error?: string | null;
  };
  appraisalMcp: {
    connected: boolean;
    poe1Only: true;
    snapshotId: string | null;
    league: string | null;
    itemCount: number | null;
    error?: string | null;
  };
  pobCalcMcp?: {
    connected: boolean;
    poe1Available: boolean;
    poe2Available: boolean;
    poe1Loaded: string | null;
    poe2Loaded: string | null;
    error?: string | null;
  };
  ninjaMcp?: {
    connected: boolean;
    poe1League: string | null;
    poe2League: string | null;
    benchmarkCount: number;
    error?: string | null;
  };
}

export interface PobSpectreEntry {
  id: string;
  name?: string | null;
}

export interface PobAgGearEntry {
  slot: string;
  name?: string | null;
  itemText?: string | null;
}

export type PobVisceraSlot = 'Head' | 'Torso' | 'Upper Limb' | 'Lower Limb';

export interface PobVisceraEntry {
  slot: PobVisceraSlot;
  name: string;
  ilvl?: number | null;
  modSummary?: string | null;
  rawText?: string | null;
}

export interface PobSpectreCatalogEntry {
  id: string;
  enName: string;
  cnName?: string | null;
  aliases?: string[];
  buffNote?: string | null;
  popular?: boolean;
}

export interface PobAgPreset {
  id: string;
  slot: 'Weapon 1' | 'Weapon 2' | 'Helmet' | 'Body Armour' | 'Gloves' | 'Boots';
  cnName: string;
  enName: string;
  effectNote: string;
  itemText: string;
}

export interface PobQuickModPreset {
  label: string;
  modLine: string;
}

export interface PobCatalogPayload {
  spectres: PobSpectreCatalogEntry[];
  agPresets: PobAgPreset[];
  visceraCatalog?: string[];
  quickMods: PobQuickModPreset[];
  customCombatPresets: Array<{ label: string; lines: string[]; note: string }>;
}

export interface PobCharacterSupplement {
  key: string;
  game: GameId;
  characterName: string;
  customMods: string[];
  configInputs: Record<string, boolean | number | string>;
  /** Node ids allocated in <Spec nodes> on export (cluster-jewel passives carry
   *  dynamic PoB ids that the CN API cannot express). */
  extraTreeNodes?: number[];
  entities: {
    spectres?: PobSpectreEntry[];
    animateGuardian?: PobAgGearEntry[];
    graftOrMerc?: Array<string | PobVisceraEntry>;
    pantheon?: string;
    weaponSetNotes?: string;
    spiritNotes?: string;
  };
  updatedAt: string;
}

export interface ActiveContext {
  game: GameId;
  accountName: string | null;
  characterName: string;
  league: string | null;
  snapshotId: string;
  goalId: string;
  pobXmlPath: string | null;
  acquisitionMode: 'poe1_session_or_bundle' | 'poe2_wegame_share';
}

export interface ContextDriftWarning {
  code:
    | 'GOAL_CHARACTER_MISMATCH'
    | 'GOAL_LEAGUE_DRIFT'
    | 'GOAL_MAINSKILL_DRIFT'
    | 'BUILD_DRIFT'
    | 'BENCHMARK_LEAGUE_DRIFT'
    | 'TRADE_LEAGUE_DRIFT'
    | 'APPRAISAL_SNAPSHOT_DRIFT'
    | 'APPRAISAL_LEAGUE_DRIFT'
    | 'TRADE_SESSION_MISSING'
    | 'POB_SNAPSHOT_MISSING'
    | 'SNAPSHOT_OUTDATED';
  mcp: 'poe-copilot' | 'poe-character-mcp' | 'poe-trade-mcp' | 'poe-appraisal-mcp' | 'pob-calc-mcp';
  severity: 'yellow' | 'red';
  message: string;
  expected?: string | null;
  actual?: string | null;
}

export interface DashboardHistorySnapshot {
  snapshotId: string;
  time: string | null;
  level: number | null;
  passiveNodes: number | null;
  gems: number | null;
  divine: number | null;
  chaos: number | null;
  dps: number | null;
  ehp: number | null;
  delta: string | null;
}

/**
 * character-mcp already records every snapshot and its diff. Until now the dashboard
 * only looked at the current snapshot, so advice could not see that a character had
 * changed since (or that the panel was showing an old snapshot while newer ones
 * existed). This is that context, folded into every dashboard/diagnose call.
 */
export interface DashboardHistory {
  currentSnapshotId: string;
  latestSnapshotId: string | null;
  outdated: boolean;
  /** Newest first, at most ~6 rows. */
  snapshots: DashboardHistorySnapshot[];
  /** Human-readable changes between the current snapshot and the latest one. */
  changes: string[];
  /** Open manual todos bound to an older snapshot — re-verify before acting on them. */
  staleTodos: Array<{ id: string; title: string; boundSnapshotId: string; note: string }>;
}

export interface AvailableCharacterSummary {
  name: string;
  game: GameId;
  level: number | null;
  className: string | null;
  league: string | null;
  accountName: string | null;
  latestSnapshotId: string | null;
  hasSnapshot: boolean;
}

export interface CopilotDashboardState {
  game: GameId;
  context: ActiveContext;
  contextWarnings: ContextDriftWarning[];
  availableCharacters?: AvailableCharacterSummary[];
  availableGoals: Array<{ id: string; game: GameId; title: string; characterName: string }>;
  activeGoal: BuildGoalSpec;
  snapshot: CharacterSnapshot;
  report: DiagnosticReport;
  todos: TodoItem[];
  annotations: Record<string, ItemAnnotation>;
  pobSupplement?: PobCharacterSupplement | null;
  /** Snapshot timeline + changes since the shown snapshot (character-mcp history). */
  history?: DashboardHistory | null;
  treeScan?: PobTreeScanCacheEntry | null;
  wealth?: WealthSummary | null;
  /**
   * PoE2 only: season currency totals from the WeGame companion API.
   * PoE2 has no public stash/bag API, so this replaces stash-derived wealth with
   * the divine/exalted numbers the helper page shows for the role.
   */
  /** PoE2 only: official helper "key stats" (life/mana/evasion/resists/spirit/DPS). */
  poe2KeyData?: {
    life: number | null;
    mana: number | null;
    spirit: number | null;
    rarity: number | null;
    movementVelocity: number | null;
    evasion: number | null;
    evasionRate: number | null;
    resistances: { fire: number | null; cold: number | null; lightning: number | null; chaos: number | null };
    attributes: { strength: number | null; dexterity: number | null; intelligence: number | null };
    damageIncrease: number | null;
    skills: Array<{ name: string | null; totalDps: number | null }>;
    snapshotId?: string | null;
  } | null;
  poe2Wealth?: {
    divine: number | null;
    exalted: number | null;
    yesterdayDivine: number | null;
    yesterdayExalted: number | null;
    snapshotId?: string | null;
    source?: string | null;
  } | null;
  /**
   * Reference-check summary: which goal/benchmark the advice is based on, and whether
   * it actually matches this character's season and main skill. Without it a
   * Flameblast build can be told to buy a crossbow.
   */
  referenceStatus?: {
    goalId: string;
    goalTitle: string;
    goalLeague: string | null;
    characterLeague: string | null;
    leagueMatch: boolean | null;
    goalMainSkill: string | null;
    buildMainSkill: string | null;
    mainSkillMatch: boolean | null;
    pinnedBenchmarkId: string | null;
    pinnedBenchmarkTitle: string | null;
    pinnedBenchmarkLeague: string | null;
    pinnedBenchmarkMainSkill: string | null;
    benchmarkLeagueMatch: boolean | null;
    benchmarkMainSkillMatch: boolean | null;
    hasValidReference: boolean;
    warnings: string[];
  } | null;
  pinnedBenchmark?: PinnedBenchmark | null;
  dossier?: CharacterDossier | null;
  shoppingList?: ShoppingListItem[];
  /** Per-slot upgrade affix advisor cards (F-011), zero-network computed per snapshot. */
  slotUpgrades?: SlotUpgradeAdvice[];
  /** F-012: Transition milestone baskets, latest cost summary & wealth-vs-cost history points. */
  milestoneTracking?: MilestoneTrackingPayload | null;
  upstream: UpstreamHealthSummary;
}

export type ItemEvalStatus = 'high_price' | 'useful' | 'useless' | 'unevaluated';

export interface ItemAnnotation {
  itemKey: string;
  game: GameId;
  status: ItemEvalStatus;
  market?: {
    price: number | null;
    currency: string | null;
    label?: string | null;
    range?: [number | null, number | null];
    classification?: string | null;
    snipe?: boolean;
    appraisedAt: string;
    source: 'poe_appraisal' | 'manual';
    note?: string;
  } | null;
  build?: {
    role?: 'core' | 'craft_base' | 'upgrade_candidate' | 'keep_material' | 'sell_candidate' | 'junk';
    goalId?: string;
    reason: string;
    updatedAt: string;
  } | null;
  updatedAt: string;
}

export interface StashTabMeta {
  index: number;
  name: string | null;
  type: string | null;
  colourHex: string | null;
  quad: boolean;
  rows: number;
  cols: number;
  layoutType: 'grid' | 'special';
  itemCount: number;
}

export interface StashLayoutItem {
  itemKey: string;
  locationKind: 'stash' | 'inventory' | 'equipment';
  slot: string | null;
  tabIndex: number | null;
  tabName: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  icon: string | null;
  rarity: string;
  name: string;
  typeLine: string;
  ilvl: number | null;
  corrupted: boolean;
  links: number | null;
  sockets: string | null;
  stackSize: number;
  modsText: string[];
  locationText: string;
  annotation?: ItemAnnotation | null;
}

export interface StashTabGrid extends StashTabMeta {
  bounds: { rows: number; cols: number };
  items: StashLayoutItem[];
}

export interface StashLayoutPayload {
  game: GameId;
  snapshotId: string;
  generatedAt: string | null;
  tabsMeta: StashTabMeta[];
  activeTab: StashTabGrid | null;
  /** 所有仓库页的物品（allTabs=true 时返回），用于跨页列表与跳转 */
  allTabs?: StashTabGrid[];
  inventory: {
    rows: number;
    cols: number;
    gold?: number | null;
    items: StashLayoutItem[];
  };
  equipment: StashLayoutItem[];
  annotations: Record<string, ItemAnnotation>;
  counts: {
    tabs: number;
    stashItems: number;
    inventoryItems: number;
    equipment: number;
    annotated: {
      high_price: number;
      useful: number;
      useless: number;
    };
  };
  warnings: string[];
}

export type BenchmarkTier = 'leveling' | 'early' | 'mid' | 'late' | 'endgame' | 'ag' | 'other';

export interface NinjaMetaStatEntry {
  ascendancy: string;
  skill: string | null;
  percentage: number;
  estimatedCount: number;
  trend: number;
}

export interface NinjaLeagueMetaOverview {
  game: GameId;
  leagueName: string;
  leagueUrl: string;
  hardcore: boolean;
  totalBuilds: number;
  fetchedAt: string;
  fromCache: boolean;
  statistics: NinjaMetaStatEntry[];
}

export interface BenchmarkSummary {
  id: string;
  game: GameId;
  title: string;
  /** League/season the reference build was played in (null when unknown). */
  league?: string | null;
  sourceKind: 'xml_file' | 'pobb_in' | 'pob_code' | 'browser_import';
  sourceRef: string;
  className: string;
  ascendancyName: string;
  mainSkillName: string | null;
  level: number;
  tags: string[];
  importedAt: string;
  spectreCount: number;
  stages: Array<{
    itemSetId: string;
    title: string;
    tier: BenchmarkTier;
    hasMageblood: boolean;
    hasHeadhunter: boolean;
  }>;
  skillSetsCount: number;
  treeSpecsCount: number;
}

export interface BenchmarkDiffReport {
  game: GameId;
  player: {
    xmlPath: string;
    className: string;
    ascendancyName: string;
    level: number;
    mainSkillName: string | null;
  };
  benchmark: {
    id: string;
    title: string;
    itemSetId: string;
    itemSetTitle: string;
    skillSetId: string;
    skillSetTitle: string;
    treeSpecIndex: number;
    treeSpecTitle: string;
    tier: BenchmarkTier;
    hasMageblood: boolean;
  };
  gearDiff: Array<{
    slot: string;
    slotCn: string;
    status: 'match' | 'missing_unique' | 'different_unique' | 'upgrade_rare' | 'player_extra' | 'both_empty';
    playerItem: { name: string; baseType: string; rarity: string; isUnique: boolean } | null;
    targetItem: { name: string; baseType: string; rarity: string; isUnique: boolean; keyMods: string[] } | null;
    note: string;
  }>;
  skillDiff: {
    mainSkillPlayer: string | null;
    mainSkillTarget: string | null;
    playerMainSupports: string[];
    targetMainSupports: string[];
    missingSupports: string[];
    extraPlayerSupports: string[];
    levelOrQualityGaps: Array<{ gem: string; player: string; target: string }>;
    missingUtilityGems: string[];
    extraPlayerUtilityGems: string[];
  };
  treeDiff: {
    playerNodeCount: number;
    targetNodeCount: number;
    sharedNodeCount: number;
    overlapPct: number;
    missingInPlayer: Array<{ id: number; nameCn: string | null; nameEn: string | null }>;
    extraInPlayer: Array<{ id: number; nameCn: string | null; nameEn: string | null }>;
    playerMasteryCount: number;
    targetMasteryCount: number;
    missingMasteries: Array<{ nodeId: number; effectId: number; nodeNameCn: string | null }>;
  };
  spectreDiff: {
    playerSpectres: string[];
    targetSpectres: string[];
    missingInPlayer: string[];
    extraInPlayer: string[];
  };
  highlights: string[];
}

export interface DiscoveredBuildGuide {
  game: GameId;
  ascendancy: string | null;
  title: string;
  author: string | null;
  version: string | null;
  popularity: string | null;
  popularityScore: number;
  tags: string[];
  pobbInUrl: string | null;
  guideUrl: string | null;
  source: 'poebuilds.cc';
}

export interface WealthCurrencyCounts {
  divine: number;
  chaos: number;
  exalted: number;
  mirror: number;
  mirrorShard: number;
  annul: number;
  ancient: number;
  gcp: number;
  vaal: number;
  regal: number;
  chromatic: number;
  jeweller: number;
  fusing: number;
  prismaticCatalyst: number;
  [key: string]: number;
}

export interface WealthLocationBreakdown {
  location: string;
  unbound: Record<string, number>;
  bound: Record<string, number>;
}

export interface WealthSummary {
  game: GameId;
  requestedSnapshotId: string | null;
  snapshotId: string;
  generatedAt: string | null;
  fallbackUsed: boolean;
  liquidUnbound: WealthCurrencyCounts;
  accountBound: WealthCurrencyCounts;
  otherLiquidCounts?: Record<string, { unbound: number; bound: number }>;
  byLocation: WealthLocationBreakdown[];
  pricedStashCount: number;
  stashTabsScanned: number;
  notes: string[];
}

export interface MyMarketCurrencyTotal {
  currency: string;
  currencyText: string | null;
  count: number;
  total: number;
}

export interface MyMarketListing {
  id: string | null;
  name: string | null;
  type: string | null;
  base: string | null;
  rarity: string | null;
  ilvl: number | null;
  stackSize: number | null;
  price: string | null;
  priceAmount: number | null;
  priceCurrency: string | null;
  currencyText: string | null;
  stash: string | null;
  stashPos: { x: number; y: number } | null;
  indexedAt: string | null;
  indexed: string | null;
  indexedHours: number | null;
  stagnant: boolean;
  mods: string[];
}

export interface MyMarketSale {
  time: string | null;
  relativeTime: string | null;
  itemId: string | null;
  name: string | null;
  type: string | null;
  base: string | null;
  rarity: string | null;
  ilvl: number | null;
  stackSize: number | null;
  price: string | null;
  priceAmount: number | null;
  priceCurrency: string | null;
  currencyText: string | null;
}

export interface MyMarketPayload {
  game: GameId;
  league: string | null;
  accountName: string | null;
  mode: 'both' | 'listings' | 'history';
  notes: string[];
  listings: {
    total: number;
    returned: number;
    stagnantHours: number;
    stagnantCount: number;
    unpricedCount: number;
    listingsByCurrency: MyMarketCurrencyTotal[];
    listings: MyMarketListing[];
  } | null;
  history: {
    totalRecorded: number;
    last24hCount: number;
    last24hByCurrency: MyMarketCurrencyTotal[];
    last7dCount: number;
    last7dByCurrency: MyMarketCurrencyTotal[];
    allByCurrency: MyMarketCurrencyTotal[];
    sinceTimestamp: string | null;
    salesSinceSnapshotCount: number;
    possiblyUnclaimedByCurrency: MyMarketCurrencyTotal[];
    salesSinceSnapshot: MyMarketSale[];
    recentSales: MyMarketSale[];
  } | null;
  freshness: TradeFreshnessMeta | null;
}

export interface PinnedBenchmark {
  game: GameId;
  characterName: string;
  benchmarkId: string;
  benchmarkTitle: string;
  itemSetId?: string | null;
  itemSetTitle?: string | null;
  /** League the reference was played in (null when unknown). */
  league?: string | null;
  /** Reference build's main skill, used to check it matches the goal. */
  mainSkillName?: string | null;
  tier?: BenchmarkTier | null;
  reason?: string | null;
  pinnedAt: string;
}

export type DecisionVerdict = 'adopted' | 'rejected' | 'deferred' | 'done' | 'note';

export interface CharacterDecisionNote {
  id: string;
  topic: string;
  summary: string;
  /** 方案结论：adopted=采纳待做 | rejected=已否决(禁重提) | deferred=已搁置(待条件) | done=已完成 | note=一般备忘 */
  verdict?: DecisionVerdict;
  /** 解决的问题 / 诊断缺口 */
  problem?: string | null;
  /** 评估的具体方案 */
  proposal?: string | null;
  /** PoB 实算收益（ΔDPS / ΔEHP / ΔMaxHit / Δ抗性） */
  benefit?: string | null;
  /** Trade 实查成本与行情参考 */
  cost?: string | null;
  /** 最终结论的原因 */
  reason?: string | null;
  /** 允许重评的条件（防反复重提） */
  revisitWhen?: string | null;
  /** 评估时的快照 ID */
  snapshotId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CharacterDossier {
  game: GameId;
  characterName: string;
  direction?: string | null;
  stageNote?: string | null;
  decisions: CharacterDecisionNote[];
  updatedAt: string;
}

export interface ShoppingListQuote {
  total: number;
  summaryText: string;
  fetchedAt: string;
  source: 'cache' | 'live';
}

export interface ShoppingListItem {
  id: string;
  game: GameId;
  characterName?: string | null;
  title: string;
  priority: 'P0' | 'P1' | 'P2';
  status: 'watching' | 'bought';
  targetBudget?: string | null;
  note?: string | null;
  /** Exact structured search parameters passed directly to poe-trade-mcp without LLM regeneration. */
  query: Omit<TradeQueryHint, 'label'>;
  /** Cached clickable poe.game.qq.com trade URL (populated automatically on first scan or provided manually). */
  tradeUrl?: string | null;
  lastQuote?: ShoppingListQuote | null;
  priceHistory?: Array<{ fetchedAt: string; total: number; summaryText: string }>;
  createdAt: string;
  updatedAt: string;
}

export type SlotUpgradePriority = 'P0' | 'P1' | 'P2' | 'keep';

export interface SlotAffixRecommendation {
  label: string;
  tier: 'must' | 'bonus' | 'avoid';
  statText?: string;
  minValue?: number;
  reason?: string;
}

export interface SlotUpgradeAdvice {
  slot: string;
  slotCn: string;
  priority: SlotUpgradePriority;
  verdict: string;
  archetype: 'trap' | 'minion' | 'spell' | 'attack';
  currentItem: {
    itemKey: string;
    name: string;
    typeLine: string;
    baseType: string;
    rarity: string;
    ilvl: number | null;
    corrupted: boolean;
    links: number | null;
    keyStats: string[];
  } | null;
  issues: string[];
  recommendedBases: string[];
  mustAffixes: SlotAffixRecommendation[];
  bonusAffixes: SlotAffixRecommendation[];
  avoidNotes: string[];
  estimatedBudget: string;
  tradeQuery: TradeQueryHint;
  altTradeQueries?: TradeQueryHint[];
}

export interface SlotScoutCandidate {
  rank: number;
  listing: TradeListing;
  score: number;
  valueScore: number;
  priceText: string;
  matchedAffixes: string[];
  warnings: string[];
  reason: string;
}

export interface SlotScoutEliminated {
  title: string;
  priceText: string;
  reason: string;
}

export interface SlotScoutResult {
  game: GameId;
  slot: string;
  slotCn: string;
  strategyLabel: string;
  queryUsed: TradeQueryHint;
  tradeUrl: string | null;
  totalMatched: number;
  returnedCount: number;
  freshness: TradeFreshnessMeta | null;
  currencyStats: TradeCurrencyStats[];
  topCandidates: SlotScoutCandidate[];
  eliminated: SlotScoutEliminated[];
  notes: string[];
}

export interface MilestoneExchangeRates {
  divineToExalted?: number | null;
  divineToChaos?: number | null;
  chaosToExalted?: number | null;
  source: string;
  fetchedAt?: string | null;
}

export interface MilestoneItemQuoteSnapshot {
  itemId: string;
  name: string;
  slot?: string | null;
  quantity: number;
  owned: boolean;
  unitPriceDivine: number | null;
  totalPriceDivine: number | null;
  rawSummary: string;
  currency: string | null;
  minRaw: number | null;
  medianRaw: number | null;
  totalListings: number;
  tradeUrl: string | null;
  fetchedAt: string;
  source: 'live' | 'cache' | 'fallback' | 'owned';
  alertMaxDivine?: number | null;
  avg7dDivine?: number | null;
  deltaVs7dPct?: number | null;
  dipAlert?: boolean;
  dipReason?: string | null;
}

export interface MilestoneCostSnapshot {
  milestoneId: string;
  title: string;
  stage?: string | null;
  color?: string | null;
  minLevel?: number | null;
  requirements?: string[];
  totalCostDivine: number;
  remainingCostDivine: number;
  ownedCount: number;
  totalCount: number;
  quotedCount: number;
  unquotedCount: number;
  dipAlertCount: number;
  items: MilestoneItemQuoteSnapshot[];
}

export interface MilestoneHistoryPoint {
  recordedAt: string;
  snapshotId: string | null;
  characterLevel: number | null;
  exchangeRates: MilestoneExchangeRates;
  wealthDivine: number | null;
  wealthRawText: string | null;
  milestones: MilestoneCostSnapshot[];
}

export interface MilestoneTrackingPayload {
  game: GameId;
  characterName: string;
  goalId: string;
  specs: BuildMilestoneSpec[];
  latest: MilestoneHistoryPoint | null;
  history: MilestoneHistoryPoint[];
  dipAlerts: Array<{
    milestoneId: string;
    milestoneTitle: string;
    itemId: string;
    itemName: string;
    unitPriceDivine: number;
    rawSummary: string;
    reason: string;
    tradeUrl: string | null;
  }>;
}

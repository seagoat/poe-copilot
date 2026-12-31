// Transport-neutral orchestration core: owns upstream MCP hub connections,
// snapshot/goal/todo stores and the dashboard assembly. Hosts (MCP server,
// DSH bundle, tests) drive it through this class plus the tool table.
import fs from 'node:fs';
import path from 'node:path';
import { readSessionStatus, writeSessionCookie, readPipelineAccount, updatePipelineAccount, type SessionStatus } from './session.js';
import { OfflineGamedataIndex } from './gamedata-index.js';
import {
  AnnotationStore,
  BuildGoalSpecSchema,
  buildSlotUpgradeAdvice,
  CharacterDossierStore,
  defaultSortByFromGoalStrategy,
  detectItemDip,
  diagnoseBuild,
  evaluateGearVariants,
  extractXmlTreeSignature,
  formatShortPrice,
  loadGoalsFromDir,
  MilestoneHistoryStore,
  normalizePriceToDivine,
  parseBuildGoalYaml,
  parseExchangeRateFromTradeResult,
  PinnedBenchmarkStore,
  PobSupplementStore,
  renderGearEvalReport,
  round2,
  saveGoalToDir,
  scoreAndRankTradeCandidates,
  selectGoalForCharacter,
  ShoppingListStore,
  TodoStore,
  TreeScanStore,
  UiStateStore,
  type ActiveContext,
  type AppraisalResult,
  type BuildGoalSpec,
  type BuildMilestoneSpec,
  type CharacterDossier,
  type DashboardHistory,
  type CharacterSnapshot,
  type ContextDriftWarning,
  type CopilotDashboardState,
  type GameId,
  type GearEvalFocus,
  type GearEvalResult,
  type GearEvalVariantInput,
  type ItemAnnotation,
  type ItemEvalStatus,
  type MilestoneCostSnapshot,
  type MilestoneExchangeRates,
  type MilestoneHistoryPoint,
  type MilestoneItemQuoteSnapshot,
  type MilestoneTrackingPayload,
  type PinnedBenchmark,
  type PobCalcMetrics,
  type PobCalcSnapshotSummary,
  type PobCharacterSupplement,
  type PobTreeScanCacheEntry,
  type PobTreeScanSortBy,
  type SlotScoutResult,
  type SlotUpgradeAdvice,
  type TreeScanTriggerReason,
  type StashLayoutItem,
  type StashLayoutPayload,
  type TradeCacheMode,
  type TradeListing,
  type TradeQueryHint,
  type TradeSearchResult,
  type WealthSummary
} from '@poe-copilot/core';
import type { ServerConfig } from './config.js';
import { getPobCatalog } from './pob-catalog.js';
import type { Poe2StashScanMode } from './poe2-reader.js';
import { UpstreamMcpHub, UpstreamToolError } from './upstream.js';

/** Build-intent main skill used for the latest PoB export, persisted per snapshot.
 * The goal stores the CN name (烈焰爆破) while PoB reports EN (Flameblast), so a raw
 * string comparison always "mismatches" — the export hint is the authoritative signal. */
interface MainSkillHintRecord {
  requested: string | null;
  source: string | null;
  mainSkill: string | null;
}
function readMainSkillHints(dataDir: string): Record<string, MainSkillHintRecord> {
  try {
    const file = path.join(dataDir, 'pob-main-skill-hints.json');
    if (!fs.existsSync(file)) return {};
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, MainSkillHintRecord>) : {};
  } catch {
    return {};
  }
}
function writeMainSkillHints(dataDir: string, hints: Record<string, MainSkillHintRecord>): void {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'pob-main-skill-hints.json'), JSON.stringify(hints, null, 2), 'utf8');
  } catch {
    /* best effort only */
  }
}

interface AppraisalJobRecord {
  jobId: string;
  itemKey: string | null;
  status: 'running' | 'done' | 'error';
  selection: 'lift' | 'probe';
  startedAtMs: number;
  finishedAtMs?: number;
  result?: AppraisalResult;
  annotation?: ItemAnnotation | null;
  error?: string;
}

interface RefreshJobRecord {
  jobId: string;
  game: GameId;
  noStash: boolean;
  /** PoE1: fetch this character instead of the pipeline's configured one. */
  characterName?: string;
  status: 'running' | 'done' | 'error';
  stage?: string;
  startedAtMs: number;
  finishedAtMs?: number;
  dashboard?: CopilotDashboardState;
  fetchResult?: Record<string, unknown>;
  error?: string;
}

interface PobExportJobRecord {
  jobId: string;
  game: GameId;
  snapshotId: string;
  status: 'running' | 'done' | 'error';
  startedAtMs: number;
  finishedAtMs?: number;
  xmlPath?: string | null;
  translatedPct?: number | null;
  dashboard?: CopilotDashboardState;
  error?: string;
}

export class CopilotRuntime {
  readonly cfg: ServerConfig;
  readonly upstream: UpstreamMcpHub;
  readonly todos: TodoStore;
  readonly annotations: AnnotationStore;
  readonly pobSupplements: PobSupplementStore;
  readonly treeScans: TreeScanStore;
  readonly pinnedBenchmarks: PinnedBenchmarkStore;
  readonly dossiers: CharacterDossierStore;
  readonly shoppingList: ShoppingListStore;
  readonly milestones: MilestoneHistoryStore;
  readonly gamedata: OfflineGamedataIndex;
  /** Cross-harness UI state (active panel, preferences) kept in the shared data dir. */
  readonly uiState: UiStateStore;
  readonly appraisalJobs = new Map<string, AppraisalJobRecord>();
  readonly refreshJobs = new Map<string, RefreshJobRecord>();
  readonly pobExportJobs = new Map<string, PobExportJobRecord>();
  readonly activeContextByGame: Partial<Record<GameId, ActiveContext>> = {};
  private readonly milestoneSyncInFlight = new Set<string>();

  constructor(cfg: ServerConfig) {
    this.cfg = cfg;
    this.upstream = new UpstreamMcpHub(cfg);
    this.todos = new TodoStore(cfg.dataDir);
    this.annotations = new AnnotationStore(cfg.dataDir);
    this.pobSupplements = new PobSupplementStore(cfg.dataDir);
    this.treeScans = new TreeScanStore(cfg.dataDir);
    this.pinnedBenchmarks = new PinnedBenchmarkStore(cfg.dataDir);
    this.dossiers = new CharacterDossierStore(cfg.dataDir);
    this.shoppingList = new ShoppingListStore(cfg.dataDir);
    this.milestones = new MilestoneHistoryStore(cfg.dataDir);
    this.gamedata = new OfflineGamedataIndex();
    this.uiState = new UiStateStore(cfg.dataDir);
  }

  /** Fetch live CN D:E / D:C exchange rates via poecurrency.top (0 trade API rate-limit cost). */
  async fetchLiveExchangeRates(
    game: GameId,
    league?: string,
    cacheMode: TradeCacheMode = 'prefer_cache',
    maxAgeSec = 21600
  ): Promise<MilestoneExchangeRates> {
    const rates: MilestoneExchangeRates = {
      divineToExalted: null,
      divineToChaos: null,
      chaosToExalted: null,
      source: 'poecurrency.top',
      fetchedAt: new Date().toISOString()
    };
    try {
      const divRes = await this.upstream.searchTrade({
        game,
        league,
        term: '神圣石',
        cacheMode,
        maxAgeSec
      });
      const parsedDiv = parseExchangeRateFromTradeResult(divRes, '神圣石');
      if (parsedDiv.divineToExalted) rates.divineToExalted = parsedDiv.divineToExalted;
      if (parsedDiv.divineToChaos) rates.divineToChaos = parsedDiv.divineToChaos;
      if (divRes.freshness?.fetchedAt) rates.fetchedAt = divRes.freshness.fetchedAt;
    } catch {
      // keep null if unavailable; never fabricate rates
    }
    if (game === 'poe2' && !rates.chaosToExalted) {
      try {
        const chaosRes = await this.upstream.searchTrade({
          game,
          league,
          term: '混沌石',
          cacheMode,
          maxAgeSec
        });
        const parsedChaos = parseExchangeRateFromTradeResult(chaosRes, '混沌石');
        if (parsedChaos.chaosToExalted) rates.chaosToExalted = parsedChaos.chaosToExalted;
        if (parsedChaos.divineToChaos && !rates.divineToChaos) rates.divineToChaos = parsedChaos.divineToChaos;
        if (parsedChaos.divineToExalted && !rates.divineToExalted) rates.divineToExalted = parsedChaos.divineToExalted;
      } catch {
        // non-fatal
      }
    }
    if (!rates.divineToChaos && rates.divineToExalted && rates.divineToExalted > 0 && rates.chaosToExalted && rates.chaosToExalted > 0) {
      rates.divineToChaos = round2(rates.divineToExalted / rates.chaosToExalted);
    }
    return rates;
  }

  /** Fast (<1ms) mtime fingerprint of every shared file in dataDir for cross-harness sync. */
  getSharedStamp(): {
    todos: number;
    annotations: number;
    pinned: number;
    goals: number;
    dossiers: number;
    treeScans: number;
    shoppingList: number;
    milestoneHistory: number;
  } {
    const mtime = (rel: string): number => {
      try {
        return Math.round(fs.statSync(path.join(this.cfg.dataDir, rel)).mtimeMs);
      } catch {
        return 0;
      }
    };
    return {
      todos: mtime('todos.json'),
      annotations: mtime('annotations.json'),
      pinned: mtime('pinned-benchmarks.json'),
      goals: mtime('goals'),
      dossiers: mtime('dossiers.json'),
      treeScans: mtime('tree-scans.json'),
      shoppingList: mtime('shopping-list.json'),
      milestoneHistory: mtime('milestone-history.json')
    };
  }

  startAppraisalJob(params: {
    game?: GameId;
    itemKey?: string;
    slot?: string;
    name?: string;
    selection?: 'lift' | 'probe';
    poolSize?: number;
    refresh?: boolean;
  }): AppraisalJobRecord {
    const jobId = `apr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const selection = params.selection ?? 'lift';
    const record: AppraisalJobRecord = {
      jobId,
      itemKey: params.itemKey ?? null,
      status: 'running',
      selection,
      startedAtMs: Date.now()
    };
    this.appraisalJobs.set(jobId, record);

    // Trim old finished jobs
    if (this.appraisalJobs.size > 50) {
      for (const [id, job] of this.appraisalJobs) {
        if (job.status !== 'running' && Date.now() - job.startedAtMs > 1800_000) {
          this.appraisalJobs.delete(id);
        }
      }
    }

    const ctx = this.activeContextByGame[params.game ?? 'poe1'];
    void this.upstream
      .appraiseItem({
        ...params,
        selection,
        snapshot: ctx?.snapshotId,
        league: ctx?.league ?? undefined
      })
      .then((res) => {
        const annotation = this.annotations.recordAppraisal(res, params.itemKey);
        record.status = 'done';
        record.finishedAtMs = Date.now();
        record.result = res;
        record.annotation = annotation;
      })
      .catch((err) => {
        record.status = 'error';
        record.finishedAtMs = Date.now();
        record.error = err instanceof Error ? err.message : String(err);
      });

    return record;
  }

  startRefreshJob(params: {
    game?: GameId;
    noStash?: boolean;
    goalId?: string;
    characterName?: string;
    accountName?: string;
  }): RefreshJobRecord {
    const game: GameId = params.game ?? 'poe1';
    const noStash = Boolean(params.noStash);
    // Switching account/character is a config change, and a fetch with another
    // account's cookie dies with 401 — so persist the target BEFORE fetching.
    if (game === 'poe1' && params.accountName) {
      this.updatePipelineAccount({ accountName: params.accountName, characterName: params.characterName ?? null });
    }
    const jobId = `ref-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const record: RefreshJobRecord = {
      jobId,
      game,
      noStash,
      characterName: params.characterName,
      status: 'running',
      startedAtMs: Date.now()
    };
    this.refreshJobs.set(jobId, record);

    if (this.refreshJobs.size > 20) {
      for (const [id, job] of this.refreshJobs) {
        if (job.status !== 'running' && Date.now() - job.startedAtMs > 1800_000) {
          this.refreshJobs.delete(id);
        }
      }
    }

    void this.upstream
      .fetchNewSnapshot(game, noStash, params.characterName)
      .then(async (fetchResult) => {
        const snapId =
          typeof fetchResult.snapshotId === 'string' && fetchResult.snapshotId ? fetchResult.snapshotId : undefined;
        // Automatically export PoE1 snapshot XML via poe-character-mcp so pob-calc-mcp stays 100% in sync!
        if (game === 'poe1' && snapId) {
          record.stage = '正在由 poe-character-mcp 导出新快照 PoB XML...';
          try {
            await this.upstream.exportCharacterPobXml(snapId);
          } catch {
            // non-fatal: dashboard still loads snapshot rules
          }
        }
        record.stage = '正在生成诊断报告与 PoB 实算...';
        const dashboard = await this.buildDashboardState({
          game,
          goalId: params.goalId,
          snapshot: snapId,
          includeUpstreamHealth: true
        });
        record.status = 'done';
        record.finishedAtMs = Date.now();
        record.fetchResult = fetchResult;
        record.dashboard = dashboard;
        this.scheduleMilestoneSyncAfterRefresh({
          game,
          goalId: dashboard.activeGoal.id,
          snapshotId: dashboard.snapshot.snapshotId,
          hasMilestones: (dashboard.activeGoal.milestones?.length ?? 0) > 0
        });
      })
      .catch((err) => {
        record.status = 'error';
        record.finishedAtMs = Date.now();
        record.error = err instanceof Error ? err.message : String(err);
      });

    return record;
  }

  startPobExportJob(params: {
    game?: GameId;
    snapshotId: string;
    goalId?: string;
    mainSkill?: string | null;
  }): PobExportJobRecord {
    const game: GameId = params.game ?? 'poe1';
    const jobId = `pob-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const record: PobExportJobRecord = {
      jobId,
      game,
      snapshotId: params.snapshotId,
      status: 'running',
      startedAtMs: Date.now()
    };
    this.pobExportJobs.set(jobId, record);

    void (async () => {
      try {
        // The build goal carries the intended main skill (e.g. 烈焰爆破). Exporting
        // with it keeps PoB's primary DPS on the skill the player actually plays,
        // instead of whatever skill happens to have the highest documented DPS.
        let mainSkill = params.mainSkill ?? null;
        if (!mainSkill) {
          try {
            const snap = await this.upstream.getCharacterSnapshot(game, params.snapshotId);
            mainSkill = selectGoalForCharacter(this.loadAllGoals(), game, snap.character.name, params.goalId).mainSkill ?? null;
          } catch {
            mainSkill = null;
          }
        }
        const exported = await this.upstream.exportCharacterPobXml(params.snapshotId, game, undefined, mainSkill);
        if (!exported.ok || !exported.path) {
          throw new Error('poe-character-mcp pob_export 未返回有效 XML 路径');
        }
        record.xmlPath = exported.path;
        record.translatedPct = exported.translatedPct;
        if (exported.mainSkillRequested) {
          try {
            const hints = readMainSkillHints(this.cfg.dataDir);
            hints[`${game}:${params.snapshotId}`] = {
              requested: exported.mainSkillRequested,
              source: exported.mainSkillSource ?? null,
              mainSkill: exported.mainSkill ?? null
            };
            writeMainSkillHints(this.cfg.dataDir, hints);
          } catch {
            /* best effort only */
          }
        }
        const dashboard = await this.buildDashboardState({
          game,
          goalId: params.goalId,
          snapshot: params.snapshotId,
          includeUpstreamHealth: true
        });
        record.dashboard = dashboard;
        record.status = 'done';
        record.finishedAtMs = Date.now();
      } catch (err) {
        record.status = 'error';
        record.finishedAtMs = Date.now();
        record.error = err instanceof Error ? err.message : String(err);
      }
    })();

    return record;
  }

  async resolveSnapshotPobXml(
    game: GameId,
    snapshotId: string,
    exportIfMissing = false,
    meta?: { characterName?: string | null; snapshotGeneratedAt?: string | null }
  ): Promise<string | null> {
    const found = await this.upstream.findExportedPobXml(snapshotId, { ...meta, game });
    if (found) return found;
    if (exportIfMissing) {
      const exported = await this.upstream.exportCharacterPobXml(snapshotId, game, meta?.characterName);
      return exported.ok ? exported.path : null;
    }
    return null;
  }

  loadAllGoals(): BuildGoalSpec[] {
    const map = new Map<string, BuildGoalSpec>();
    for (const g of loadGoalsFromDir(this.cfg.bundledGoalsDir)) {
      map.set(g.id, g);
    }
    for (const g of loadGoalsFromDir(this.cfg.userGoalsDir)) {
      map.set(g.id, g);
    }
    return [...map.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  /**
   * The snapshot the user is actually looking at in the panel (shared ui-state),
   * used as the default whenever a tool caller omitted `snapshot`. Without this,
   * tools silently fall back to the character API's primary character (e.g. an
   * old 黄瓜不 snapshot) while the panel shows 丝翼零瓜 — every DSH/agent call
   * would then simulate the wrong build.
   */
  preferredSnapshotId(game: GameId): string | undefined {
    try {
      const ui = this.uiState.read().ui as Record<string, unknown>;
      const byGame = ui.activeSnapshotByGame;
      if (byGame && typeof byGame === 'object') {
        const v = (byGame as Record<string, unknown>)[game];
        if (typeof v === 'string' && v.trim()) return v.trim();
      }
    } catch {
      /* ui-state is optional */
    }
    return undefined;
  }

  // A dashboard build is expensive on the first call (spawn the PoB calculation MCP,
  // load the build, sometimes a full tree scan). The host prewarms it, and concurrent
  // opens share the same promise instead of each paying the cold start.
  private dashboardWarm = new Map<string, { at: number; promise: Promise<CopilotDashboardState> }>();

  async buildDashboardState(opts: {
    game?: GameId;
    goalId?: string;
    snapshot?: string;
    includeUpstreamHealth?: boolean;
  } = {}): Promise<CopilotDashboardState> {
    const key = [
      opts.game ?? 'poe1',
      opts.goalId ?? '',
      opts.snapshot ?? this.preferredSnapshotId(opts.game ?? 'poe1') ?? '',
      opts.includeUpstreamHealth ? '1' : '0'
    ].join('|');
    const cached = this.dashboardWarm.get(key);
    if (cached && Date.now() - cached.at < 15000) return cached.promise;
    const promise = this.buildDashboardStateUncached(opts).catch((error) => {
      this.dashboardWarm.delete(key);
      throw error;
    });
    this.dashboardWarm.set(key, { at: Date.now(), promise });
    return promise;
  }

  /** Background tree scan: runs off the dashboard path and stores the result. */
  private async runTreeScanInBackground(args: {
    game: GameId;
    xmlPath: string;
    configInputs?: Record<string, string | number | boolean>;
    customMods?: string[];
    snapshot: CharacterSnapshot;
    defaultSort: PobTreeScanSortBy;
    xmlSig: string;
    previousLevel: number | null | undefined;
    triggerReason: TreeScanTriggerReason;
  }): Promise<void> {
    try {
      const scan = await this.upstream.scanPobTree({
        game: args.game,
        xmlPath: args.xmlPath,
        configInputs: args.configInputs,
        customMods: args.customMods,
        maxDist: 4,
        sortBy: args.defaultSort,
        topK: 10
      });
      this.treeScans.save({
        game: args.game,
        characterName: args.snapshot.character.name,
        snapshotId: args.snapshot.snapshotId,
        characterLevel: args.snapshot.character.level,
        previousLevel: args.previousLevel,
        treeSignature: args.xmlSig,
        sortBy: args.defaultSort,
        maxDist: 4,
        triggerReason: args.triggerReason,
        scan
      });
    } catch {
      /* keep the previous scan cache */
    }
  }

  /** Used by the hosts at startup so the first panel open does not pay the cold start. */
  async prewarmDashboard(game: GameId): Promise<void> {
    try {
      await this.buildDashboardState({ game, includeUpstreamHealth: true });
    } catch {
      /* prewarm is best effort */
    }
  }

  private async buildDashboardStateUncached(opts: {
    game?: GameId;
    goalId?: string;
    snapshot?: string;
    includeUpstreamHealth?: boolean;
  } = {}): Promise<CopilotDashboardState> {
    const game: GameId = opts.game ?? 'poe1';
    const goals = this.loadAllGoals();
    // Follow the panel's active snapshot by default; if that snapshot has been
    // pruned on the server, fall back to the upstream default instead of failing.
    const preferredSnapshot = opts.snapshot ?? this.preferredSnapshotId(game);
    let snapshot: CharacterSnapshot;
    try {
      snapshot = await this.upstream.getCharacterSnapshot(game, preferredSnapshot);
    } catch (error) {
      if (opts.snapshot || !preferredSnapshot) throw error;
      snapshot = await this.upstream.getCharacterSnapshot(game, undefined);
    }
    const activeGoal = selectGoalForCharacter(goals, game, snapshot.character.name, opts.goalId);
    // Prefer poe-character-mcp's C-10 side table as Single Source of Truth; fall back to local cache
    const upstreamSupplement = await this.upstream.getCharacterSupplement(
      game,
      snapshot.character.name,
      snapshot.snapshotId
    );
    const pobSupplement = upstreamSupplement ?? this.pobSupplements.get(game, snapshot.character.name);

    // Strictly bind PoB calculation to the CURRENT snapshotId exported by poe-character-mcp.
    // NEVER silently substitute a hardcoded manual XML file from another date!
    let pobCalc: PobCalcSnapshotSummary | null = null;
    let treeScan: PobTreeScanCacheEntry | null = null;
    const exportedXmlPath = await this.resolveSnapshotPobXml(game, snapshot.snapshotId, false, {
      characterName: snapshot.character.name,
      snapshotGeneratedAt: snapshot.generatedAt
    });
    if (exportedXmlPath) {
      try {
        pobCalc = await this.upstream.loadPobBuild({
          game,
          xmlPath: exportedXmlPath,
          configInputs: pobSupplement?.configInputs,
          customMods: pobSupplement?.customMods
        });
      } catch {
        pobCalc = null;
      }
      if (pobCalc) {
        try {
          const defaultSort = defaultSortByFromGoalStrategy(activeGoal.strategy.survivalVsDps);
          const xmlSig = extractXmlTreeSignature(exportedXmlPath) ?? `${snapshot.snapshotId}:${snapshot.passives.nodeCount ?? 0}`;
          const trigger = this.treeScans.detectTrigger({
            game,
            characterName: snapshot.character.name,
            characterLevel: snapshot.character.level,
            treeSignature: xmlSig,
            sortBy: defaultSort,
            maxDist: 4
          });
          if (trigger) {
            // A cold PoB tree scan takes seconds; blocking the dashboard's first paint on
            // it made opening the panel feel frozen. Serve the last scan (if any) and let
            // the fresh scan land in the cache for the next load.
            treeScan = this.treeScans.get(game, snapshot.character.name) ?? null;
            void this.runTreeScanInBackground({
              game,
              xmlPath: exportedXmlPath,
              configInputs: pobSupplement?.configInputs,
              customMods: pobSupplement?.customMods,
              snapshot,
              defaultSort,
              xmlSig,
              previousLevel: trigger.previousLevel,
              triggerReason: trigger.reason
            });
          } else {
            const cached = this.treeScans.get(game, snapshot.character.name);
            treeScan = cached ? { ...cached, triggerReason: 'cached' } : null;
          }
        } catch {
          treeScan = this.treeScans.get(game, snapshot.character.name);
        }
      }
    }

    const report = diagnoseBuild(snapshot, activeGoal, pobCalc);
    this.todos.ensureSeeded(activeGoal, snapshot.snapshotId, 'goal-seed');
    // Diagnostics drive the todo list: every red/yellow gap becomes a todo (keyed by
    // gap code) and resolved gaps close themselves, so advice does not stay in chat.
    const todos = this.todos.syncFromReport(report, true);
    const rawWealth: WealthSummary | null = await this.upstream.getWealthSummary(game, snapshot.snapshotId);
    const hasMeaningfulWealth = Boolean(
      rawWealth &&
        ((rawWealth as unknown as { stashTabCount?: number }).stashTabCount ||
          rawWealth.stashTabsScanned ||
          rawWealth.liquidUnbound.divine > 0 ||
          rawWealth.liquidUnbound.chaos > 0 ||
          rawWealth.liquidUnbound.exalted > 0 ||
          rawWealth.accountBound.divine > 0 ||
          rawWealth.accountBound.chaos > 0)
    );
    const wealth: WealthSummary | null = hasMeaningfulWealth ? rawWealth : null;
    // PoE2: official helper "key stats" (life/mana/evasion/resists/spirit/DPS).
    let poe2KeyData: CopilotDashboardState['poe2KeyData'] = null;
    if (game === 'poe2') {
      try {
        const res = await this.upstream.getPoe2KeyData({
          characterName: snapshot.character.name,
          snapshot: snapshot.snapshotId
        });
        const raw = (res.keyData ?? null) as Record<string, unknown> | null;
        if (raw) {
          const num = (value: unknown): number | null =>
            typeof value === 'number' && Number.isFinite(value) ? value : null;
          const resists = (raw.resistances ?? {}) as Record<string, unknown>;
          const attrs = (raw.attributes ?? {}) as Record<string, unknown>;
          const skills = Array.isArray(raw.skills)
            ? (raw.skills as Array<Record<string, unknown>>).map((s) => ({
                name: typeof s.name === 'string' ? s.name : null,
                totalDps: num(s.totalDps)
              }))
            : [];
          poe2KeyData = {
            life: num(raw.life),
            mana: num(raw.mana),
            spirit: num(raw.spirit),
            rarity: num(raw.rarity),
            movementVelocity: num(raw.movementVelocity),
            evasion: num(raw.evasion),
            evasionRate: num(raw.evasionRate),
            resistances: {
              fire: num(resists.fire),
              cold: num(resists.cold),
              lightning: num(resists.lightning),
              chaos: num(resists.chaos)
            },
            attributes: {
              strength: num(attrs.strength),
              dexterity: num(attrs.dexterity),
              intelligence: num(attrs.intelligence)
            },
            damageIncrease: num(raw.damageIncrease),
            skills,
            snapshotId: typeof res.snapshotId === 'string' ? res.snapshotId : snapshot.snapshotId
          };
        }
      } catch {
        poe2KeyData = null;
      }
    }
    // PoE2 has no stash API: use the WeGame season currency totals instead.
    let poe2Wealth: {
      divine: number | null;
      exalted: number | null;
      yesterdayDivine: number | null;
      yesterdayExalted: number | null;
      snapshotId?: string | null;
      source?: string | null;
    } | null = null;
    if (game === 'poe2') {
      try {
        const res = await this.upstream.getPoe2Wealth({
          characterName: snapshot.character.name,
          snapshot: snapshot.snapshotId
        });
        const raw = (res.wealth ?? null) as Record<string, unknown> | null;
        if (raw) {
          const num = (value: unknown): number | null =>
            typeof value === 'number' && Number.isFinite(value) ? value : null;
          poe2Wealth = {
            divine: num(raw.divine),
            exalted: num(raw.exalted),
            yesterdayDivine: num(raw.yesterdayDivine),
            yesterdayExalted: num(raw.yesterdayExalted),
            snapshotId: typeof res.snapshotId === 'string' ? res.snapshotId : snapshot.snapshotId,
            source: typeof raw.source === 'string' ? raw.source : null
          };
        }
      } catch {
        poe2Wealth = null;
      }
    }
    const availableCharacters = await this.upstream.listCharacters(game);
    const pinnedBenchmark: PinnedBenchmark | null = this.pinnedBenchmarks.get(game, snapshot.character.name);
    const upstream =
      opts.includeUpstreamHealth !== false
        ? await this.upstream.getHealthSummary()
        : {
            characterMcp: { connected: true, poe1Latest: game === 'poe1' ? snapshot.snapshotId : null, poe2Latest: game === 'poe2' ? snapshot.snapshotId : null, error: null },
            tradeMcp: {
              connected: true,
              poe1League: null,
              poe2League: null,
              sessionPresent: null,
              rateLimit: this.upstream.marketQueue.getSnapshot(),
              error: null
            },
            appraisalMcp: {
              connected: true,
              poe1Only: true as const,
              snapshotId: null,
              league: null,
              itemCount: null,
              error: null
            }
          };

    const context: ActiveContext = {
      game,
      accountName: snapshot.accountName ?? null,
      characterName: snapshot.character.name,
      league: snapshot.character.league ?? activeGoal.league ?? null,
      snapshotId: snapshot.snapshotId,
      goalId: activeGoal.id,
      pobXmlPath: pobCalc?.xmlPath ?? null,
      acquisitionMode: game === 'poe1' ? 'poe1_session_or_bundle' : 'poe2_wegame_share'
    };
    this.activeContextByGame[game] = context;

    // character-mcp keeps the snapshot history and per-snapshot diffs; the dashboard
    // used to ignore both, so advice could not notice that the shown snapshot was
    // already several changes old. Fold the timeline + latest diff into the state.
    let history: DashboardHistory | null = null;
    try {
      const tl = await this.upstream.getCharacterTimeline({
        game,
        characterName: snapshot.character.name,
        limit: 6
      });
      const rawRows = Array.isArray((tl as Record<string, unknown>).snapshots)
        ? ((tl as Record<string, unknown>).snapshots as Array<Record<string, unknown>>)
        : Array.isArray((tl as Record<string, unknown>).rows)
          ? ((tl as Record<string, unknown>).rows as Array<Record<string, unknown>>)
          : [];
      const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
      const rows = rawRows.map((row) => {
        const metrics = row.metrics && typeof row.metrics === 'object' ? (row.metrics as Record<string, unknown>) : null;
        const delta = row.delta && typeof row.delta === 'object' ? (row.delta as Record<string, unknown>) : null;
        const deltaParts: string[] = [];
        if (delta) {
          for (const [key, label] of [['level', 'Lv'], ['nodes', '天赋'], ['gems', '宝石'], ['divine', 'D'], ['chaos', 'C']] as const) {
            const value = num(delta[key]);
            if (value != null && value !== 0) deltaParts.push(`${label}${value > 0 ? '+' : ''}${value}`);
          }
          if (Array.isArray(delta.gearSlots) && delta.gearSlots.length) deltaParts.push('换装 ' + delta.gearSlots.map(String).join('/'));
        }
        return {
          snapshotId: String(row.snapshotId ?? ''),
          time: typeof row.time === 'string' ? row.time : null,
          level: num(row.level),
          passiveNodes: num(row.passiveNodes),
          gems: num(row.gems),
          divine: num(row.divine),
          chaos: num(row.chaos),
          dps: metrics ? num(metrics.dps) : null,
          ehp: metrics ? num(metrics.ehp) : null,
          delta: deltaParts.length ? deltaParts.join(' ') : null
        };
      });
      const latestSnapshotId = rows.find((row) => row.snapshotId)?.snapshotId ?? null;
      const outdated = Boolean(latestSnapshotId && latestSnapshotId !== snapshot.snapshotId);
      let changes: string[] = [];
      if (outdated && latestSnapshotId) {
        try {
          const diff = await this.upstream.getCharacterDiff({
            game,
            characterName: snapshot.character.name,
            from: snapshot.snapshotId,
            to: latestSnapshotId
          });
          const text = typeof (diff as Record<string, unknown>).text === 'string' ? String((diff as Record<string, unknown>).text) : '';
          changes = text
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => line && !line.startsWith('通货：'))
            .slice(0, 10);
        } catch {
          changes = [];
        }
      }
      const staleTodos = todos
        .filter(
          (todo) =>
            todo.status === 'open' &&
            (todo.autoStatus ?? 'manual') === 'manual' &&
            todo.boundSnapshotId &&
            todo.boundSnapshotId !== snapshot.snapshotId
        )
        .slice(0, 8)
        .map((todo) => ({
          id: todo.id,
          title: todo.title,
          boundSnapshotId: todo.boundSnapshotId,
          note: latestSnapshotId
            ? `基于快照 ${todo.boundSnapshotId}，最新为 ${latestSnapshotId}；请用历史变更复核是否仍然成立`
            : `基于快照 ${todo.boundSnapshotId}，已不是当前快照`
        }));
      history = {
        currentSnapshotId: snapshot.snapshotId,
        latestSnapshotId,
        outdated,
        snapshots: rows,
        changes,
        staleTodos
      };
    } catch {
      history = null;
    }

    const contextWarnings: ContextDriftWarning[] = [];
    if (history?.outdated && history.latestSnapshotId) {
      contextWarnings.push({
        code: 'SNAPSHOT_OUTDATED',
        mcp: 'poe-copilot',
        severity: 'yellow',
        message: `面板当前快照 ${snapshot.snapshotId} 落后于角色最新快照 ${history.latestSnapshotId}；诊断与待办基于旧快照，请先复核最近变更。`,
        expected: history.latestSnapshotId,
        actual: snapshot.snapshotId
      });
    }
    if (
      activeGoal.characterName &&
      activeGoal.characterName !== snapshot.character.name &&
      !activeGoal.id.endsWith('-default')
    ) {
      contextWarnings.push({
        code: 'GOAL_CHARACTER_MISMATCH',
        mcp: 'poe-copilot',
        severity: 'yellow',
        message: `当前 Goal 绑定角色「${activeGoal.characterName}」，与实际快照角色「${snapshot.character.name}」不一致。`,
        expected: snapshot.character.name,
        actual: activeGoal.characterName
      });
    }
    const tradeDefaultLeague = game === 'poe1' ? upstream.tradeMcp.poe1League : upstream.tradeMcp.poe2League;
    if (upstream.tradeMcp.connected && context.league && tradeDefaultLeague && tradeDefaultLeague !== context.league) {
      contextWarnings.push({
        code: 'TRADE_LEAGUE_DRIFT',
        mcp: 'poe-trade-mcp',
        severity: 'yellow',
        message: `poe-trade-mcp 默认赛季为「${tradeDefaultLeague}」，与当前角色所在「${context.league}」不同（Copilot 已在查价时强制透传角色赛季，但直接调 trade-mcp 时请留意）。`,
        expected: context.league,
        actual: tradeDefaultLeague
      });
    }
    if (upstream.tradeMcp.connected && upstream.tradeMcp.sessionPresent === false) {
      contextWarnings.push({
        code: 'TRADE_SESSION_MISSING',
        mcp: 'poe-trade-mcp',
        severity: 'red',
        message:
          'poe-trade-mcp 未检测到有效登录凭证（POESESSID），市集搜索与估价可能受限或失败。' +
          '处理：打开登录态页更新 POESESSID（页面会直接写 session.txt，不经过对话）。'
      });
    }
    if (game === 'poe1' && upstream.appraisalMcp.connected) {
      if (upstream.appraisalMcp.snapshotId && upstream.appraisalMcp.snapshotId !== snapshot.snapshotId) {
        contextWarnings.push({
          code: 'APPRAISAL_SNAPSHOT_DRIFT',
          mcp: 'poe-appraisal-mcp',
          severity: 'yellow',
          message:
            `poe_appraisal 默认读取最新快照「${upstream.appraisalMcp.snapshotId}」，与主视图快照「${snapshot.snapshotId}」不一致。` +
            '（Copilot 的估价调用已显式带当前快照，结果不受影响；想让两边默认一致就切到最新快照。）',
          expected: snapshot.snapshotId,
          actual: upstream.appraisalMcp.snapshotId
        });
      }
      if (context.league && upstream.appraisalMcp.league && upstream.appraisalMcp.league !== context.league) {
        contextWarnings.push({
          code: 'APPRAISAL_LEAGUE_DRIFT',
          mcp: 'poe-appraisal-mcp',
          severity: 'red',
          message:
            `poe_appraisal 估价赛季「${upstream.appraisalMcp.league}」与当前角色赛季「${context.league}」不一致，可能导致跨区误估！` +
            '（Copilot 查价已强制透传角色赛季；直接调 appraisal-mcp 时要显式传 league。）',
          expected: context.league,
          actual: upstream.appraisalMcp.league
        });
      }
    }

    // ---- reference check: is the goal/benchmark we reason from actually this build? ----
    const normSkill = (value?: string | null) => String(value ?? '').toLowerCase().replace(/[^a-z0-9一-鿿]+/g, '');
    const buildMainSkill = pobCalc?.mainSkill ?? null;
    const goalMainSkill = activeGoal.mainSkill ?? null;
    let mainSkillHint: MainSkillHintRecord | null = null;
    try {
      mainSkillHint = readMainSkillHints(this.cfg.dataDir)[`${game}:${snapshot.snapshotId}`] ?? null;
    } catch {
      mainSkillHint = null;
    }
    const hintConfirms =
      Boolean(goalMainSkill) &&
      Boolean(mainSkillHint?.requested) &&
      normSkill(mainSkillHint?.requested) === normSkill(goalMainSkill);
    const mainSkillMatch =
      goalMainSkill && (buildMainSkill || hintConfirms)
        ? hintConfirms ||
          (buildMainSkill
            ? normSkill(goalMainSkill).includes(normSkill(buildMainSkill)) ||
              normSkill(buildMainSkill).includes(normSkill(goalMainSkill))
            : false)
        : null;
    const leagueMatch = activeGoal.league && context.league ? activeGoal.league === context.league : null;
    const benchMainSkill = pinnedBenchmark?.mainSkillName ?? null;
    const benchLeague = pinnedBenchmark?.league ?? null;
    const benchmarkLeagueMatch = benchLeague && context.league ? benchLeague === context.league : null;
    const benchmarkMainSkillMatch =
      benchMainSkill && goalMainSkill
        ? normSkill(benchMainSkill).includes(normSkill(goalMainSkill)) ||
          normSkill(goalMainSkill).includes(normSkill(benchMainSkill))
        : null;
    const referenceWarnings: string[] = [];
    if (leagueMatch === false) {
      referenceWarnings.push(`参照目标「${activeGoal.title}」属于赛季 ${activeGoal.league}，当前角色在 ${context.league}：跨赛季数值不可直接比较`);
      contextWarnings.push({
        code: 'GOAL_LEAGUE_DRIFT',
        mcp: 'poe-copilot',
        severity: 'red',
        message: referenceWarnings[referenceWarnings.length - 1],
        expected: context.league,
        actual: activeGoal.league ?? null
      });
    }
    if (mainSkillMatch === false) {
      referenceWarnings.push(`参照主技能 ${goalMainSkill} 与当前 PoB 主技能 ${buildMainSkill} 不一致：先确认参照再谈缺口`);
      contextWarnings.push({
        code: 'GOAL_MAINSKILL_DRIFT',
        mcp: 'poe-copilot',
        severity: 'red',
        message: referenceWarnings[referenceWarnings.length - 1],
        expected: goalMainSkill,
        actual: buildMainSkill
      });
    }
    if (benchmarkLeagueMatch === false) {
      referenceWarnings.push(`已固定参照「${pinnedBenchmark?.benchmarkTitle ?? ''}」属于赛季 ${benchLeague}，当前角色在 ${context.league}`);
      contextWarnings.push({
        code: 'BENCHMARK_LEAGUE_DRIFT',
        mcp: 'poe-copilot',
        severity: 'yellow',
        message: referenceWarnings[referenceWarnings.length - 1],
        expected: context.league,
        actual: benchLeague ?? null
      });
    }
    if (benchMainSkill && benchmarkMainSkillMatch === false) {
      referenceWarnings.push(`已固定参照主技能 ${benchMainSkill} 与目标主技能 ${goalMainSkill} 不一致`);
    }
    const hasValidReference = Boolean(
      (leagueMatch === true || mainSkillMatch === true) && leagueMatch !== false && mainSkillMatch !== false
    );
    const referenceStatus = {
      goalId: activeGoal.id,
      goalTitle: activeGoal.title,
      goalLeague: activeGoal.league ?? null,
      characterLeague: context.league,
      leagueMatch,
      goalMainSkill,
      buildMainSkill,
      mainSkillMatch,
      pinnedBenchmarkId: pinnedBenchmark?.benchmarkId ?? null,
      pinnedBenchmarkTitle: pinnedBenchmark?.benchmarkTitle ?? null,
      pinnedBenchmarkLeague: benchLeague,
      pinnedBenchmarkMainSkill: benchMainSkill,
      benchmarkLeagueMatch,
      benchmarkMainSkillMatch,
      hasValidReference,
      warnings: referenceWarnings
    };

    const dossier: CharacterDossier | null = this.dossiers.get(game, snapshot.character.name);
    const driftGap = report.gaps.find(
      (g) => g.code === 'BUILD_DRIFT_ARCHETYPE' || g.code === 'BUILD_DRIFT_MAIN_SKILL'
    );
    if (driftGap) {
      contextWarnings.push({
        code: 'BUILD_DRIFT',
        mcp: 'poe-copilot',
        severity: driftGap.severity === 'red' ? 'red' : 'yellow',
        message: `${driftGap.title}：${driftGap.summary}`,
        expected: activeGoal.mainSkill ?? activeGoal.title,
        actual: snapshot.equipment.find((e) => e.slot === 'Weapon')?.typeLine ?? null
      });
    }
    const slotUpgrades: SlotUpgradeAdvice[] = buildSlotUpgradeAdvice({
      snapshot,
      goal: activeGoal,
      report,
      wealth,
      poe2Wealth,
      poe2KeyData
    });
    const milestoneTracking: MilestoneTrackingPayload = this.milestones.buildTrackingPayload(
      game,
      snapshot.character.name,
      activeGoal.id,
      activeGoal.milestones ?? []
    );

    return {
      game,
      context,
      contextWarnings,
      history,
      availableCharacters,
      availableGoals: goals.map((g) => ({
        id: g.id,
        game: g.game,
        title: g.title,
        characterName: g.characterName
      })),
      activeGoal,
      snapshot,
      report,
      todos,
      annotations: this.annotations.getAllMap(game),
      pobSupplement,
      treeScan,
      wealth,
      poe2Wealth,
      poe2KeyData,
      pinnedBenchmark,
      referenceStatus,
      dossier,
      shoppingList: this.shoppingList.list(game, snapshot.character.name),
      slotUpgrades,
      milestoneTracking,
      upstream
    };
  }

  /**
   * Resolve the target character snapshot for a goal-scoped operation (e.g.
   * milestone scan/toggle) so cold CLI or scheduled runs targeting `goalId`
   * never accidentally fall back to a different character's default snapshot.
   */
  private async resolveSnapshotForGoal(
    game: GameId,
    goalId?: string,
    explicitSnapshot?: string
  ): Promise<string | undefined> {
    if (explicitSnapshot) return explicitSnapshot;
    const activeCtx = this.activeContextByGame[game];
    if (goalId) {
      const targetGoal = this.loadAllGoals().find((g) => g.id === goalId);
      if (targetGoal?.characterName) {
        if (activeCtx?.characterName === targetGoal.characterName && activeCtx.snapshotId) {
          return activeCtx.snapshotId;
        }
        try {
          const chars = await this.upstream.listCharacters(game);
          const matched = chars.find((c) => c.name === targetGoal.characterName);
          if (matched?.latestSnapshotId) return matched.latestSnapshotId;
        } catch {
          // fallback below
        }
      }
    }
    return activeCtx?.snapshotId;
  }

  /**
   * F-012: Serially sample real CN market prices for every unowned item in the
   * active goal's `milestones[]`, normalize to Divine Orbs using live
   * `poecurrency.top` exchange rates, compute 7-day dip / threshold bargain
   * alerts, and append a point to `milestone-history.json`.
   */
  async scanMilestones(opts: {
    game?: GameId;
    goalId?: string;
    snapshot?: string;
    milestoneId?: string;
    cacheMode?: TradeCacheMode;
    maxAgeSec?: number;
  } = {}): Promise<MilestoneTrackingPayload> {
    const game: GameId = opts.game ?? 'poe1';
    const resolvedSnapshot = await this.resolveSnapshotForGoal(game, opts.goalId, opts.snapshot);
    const dashboard = await this.buildDashboardState({
      game,
      goalId: opts.goalId,
      snapshot: resolvedSnapshot,
      includeUpstreamHealth: false
    });
    const goal = dashboard.activeGoal;
    const specs: BuildMilestoneSpec[] = goal.milestones ?? [];
    const charName = dashboard.snapshot.character.name;
    const league = dashboard.context.league ?? goal.league ?? undefined;
    const cacheMode: TradeCacheMode = opts.cacheMode ?? 'prefer_cache';
    const maxAgeSec = opts.maxAgeSec ?? 21600;

    if (specs.length === 0) {
      return this.milestones.buildTrackingPayload(game, charName, goal.id, []);
    }

    // Step 1: Query real live exchange rates via poecurrency.top (0 trade rate-limit cost).
    const exchangeRates: MilestoneExchangeRates = {
      divineToExalted: null,
      divineToChaos: null,
      chaosToExalted: null,
      source: 'poecurrency.top',
      fetchedAt: new Date().toISOString()
    };
    try {
      const divRes = await this.upstream.searchTrade({
        game,
        league,
        term: '神圣石',
        cacheMode,
        maxAgeSec
      });
      const parsedDiv = parseExchangeRateFromTradeResult(divRes, '神圣石');
      if (parsedDiv.divineToExalted) exchangeRates.divineToExalted = parsedDiv.divineToExalted;
      if (parsedDiv.divineToChaos) exchangeRates.divineToChaos = parsedDiv.divineToChaos;
      if (divRes.freshness?.fetchedAt) exchangeRates.fetchedAt = divRes.freshness.fetchedAt;
    } catch {
      // keep null if unavailable; never fabricate rates
    }
    if (game === 'poe2' && !exchangeRates.chaosToExalted) {
      try {
        const chaosRes = await this.upstream.searchTrade({
          game,
          league,
          term: '混沌石',
          cacheMode,
          maxAgeSec
        });
        const parsedChaos = parseExchangeRateFromTradeResult(chaosRes, '混沌石');
        if (parsedChaos.chaosToExalted) exchangeRates.chaosToExalted = parsedChaos.chaosToExalted;
        if (parsedChaos.divineToChaos && !exchangeRates.divineToChaos) {
          exchangeRates.divineToChaos = parsedChaos.divineToChaos;
        }
        if (parsedChaos.divineToExalted && !exchangeRates.divineToExalted) {
          exchangeRates.divineToExalted = parsedChaos.divineToExalted;
        }
      } catch {
        // non-fatal
      }
    }
    if (
      !exchangeRates.divineToChaos &&
      exchangeRates.divineToExalted &&
      exchangeRates.divineToExalted > 0 &&
      exchangeRates.chaosToExalted &&
      exchangeRates.chaosToExalted > 0
    ) {
      exchangeRates.divineToChaos = round2(exchangeRates.divineToExalted / exchangeRates.chaosToExalted);
    }

    const priorHistory = this.milestones.getHistory(game, charName, goal.id);
    const prevLatest = priorHistory.length > 0 ? priorHistory[priorHistory.length - 1] : null;
    const nowIso = new Date().toISOString();
    const nowMs = Date.now();

    // Step 2: Serially scan unowned items (respecting poe-trade-mcp serial lock).
    const milestoneSnapshots: MilestoneCostSnapshot[] = [];
    for (const spec of specs) {
      const shouldScanThis = !opts.milestoneId || opts.milestoneId === spec.id;
      const prevMs = prevLatest?.milestones.find((m) => m.milestoneId === spec.id);
      const itemQuotes: MilestoneItemQuoteSnapshot[] = [];
      let totalCostD = 0;
      let remainingCostD = 0;
      let ownedCount = 0;
      let quotedCount = 0;
      let unquotedCount = 0;
      let dipAlertCount = 0;

      for (const item of spec.items) {
        const qty = Math.max(1, item.quantity ?? 1);
        if (item.owned) {
          ownedCount += 1;
          const prevItem = prevMs?.items.find((x) => x.itemId === item.id);
          itemQuotes.push({
            itemId: item.id,
            name: item.name,
            slot: item.slot ?? null,
            quantity: qty,
            owned: true,
            unitPriceDivine: prevItem?.unitPriceDivine ?? item.fallbackPriceDivine ?? null,
            totalPriceDivine: 0,
            rawSummary: '已持有',
            currency: prevItem?.currency ?? null,
            minRaw: prevItem?.minRaw ?? null,
            medianRaw: prevItem?.medianRaw ?? null,
            totalListings: prevItem?.totalListings ?? 0,
            tradeUrl: prevItem?.tradeUrl ?? null,
            fetchedAt: nowIso,
            source: 'owned',
            alertMaxDivine: item.alertMaxDivine ?? null,
            dipAlert: false,
            dipReason: null
          });
          if (prevItem?.unitPriceDivine != null) {
            totalCostD += prevItem.unitPriceDivine * qty;
          }
          continue;
        }

        if (!shouldScanThis && prevMs) {
          const prevItem = prevMs.items.find((x) => x.itemId === item.id);
          if (prevItem) {
            itemQuotes.push(prevItem);
            if (prevItem.unitPriceDivine != null) {
              quotedCount += 1;
              totalCostD += prevItem.unitPriceDivine * qty;
              remainingCostD += prevItem.unitPriceDivine * qty;
            } else {
              unquotedCount += 1;
            }
            if (prevItem.dipAlert) dipAlertCount += 1;
            continue;
          }
        }

        let unitPriceD: number | null = null;
        let rawSummary = '暂无报价';
        let currency: string | null = null;
        let minRaw: number | null = null;
        let medianRaw: number | null = null;
        let totalListings = 0;
        let tradeUrl: string | null = null;
        let fetchedAt = nowIso;
        let source: MilestoneItemQuoteSnapshot['source'] = 'fallback';

        try {
          const res = await this.upstream.searchTrade({
            ...item.query,
            game: item.query.game ?? game,
            league,
            status: item.query.status ?? 'securable',
            limit: item.query.limit ?? 8,
            cacheMode,
            maxAgeSec
          });
          // Opportunistically harvest exchange rates if notes carry them
          const extraRates = parseExchangeRateFromTradeResult(res, item.query.term);
          if (extraRates.divineToExalted && !exchangeRates.divineToExalted) {
            exchangeRates.divineToExalted = extraRates.divineToExalted;
          }
          if (extraRates.divineToChaos && !exchangeRates.divineToChaos) {
            exchangeRates.divineToChaos = extraRates.divineToChaos;
          }

          tradeUrl = res.tradeUrl ?? null;
          totalListings = res.total ?? 0;
          fetchedAt = res.freshness?.fetchedAt ?? nowIso;
          source = res.freshness?.source === 'cache' ? 'cache' : 'live';

          if (res.currencyStats && res.currencyStats.length > 0) {
            // Pick primary currency bucket (prefer convertible stat with highest count)
            const rankedStats = [...res.currencyStats].sort((a, b) => {
              const aConv = normalizePriceToDivine(a.median || a.min, a.currency, exchangeRates) != null ? 1 : 0;
              const bConv = normalizePriceToDivine(b.median || b.min, b.currency, exchangeRates) != null ? 1 : 0;
              if (bConv !== aConv) return bConv - aConv;
              return b.count - a.count;
            });
            const primary = rankedStats[0];
            currency = primary.currency;
            minRaw = primary.min;
            medianRaw = primary.median;
            // Use median when >= 3 listings to resist single price-fixer outliers; otherwise min
            const repPrice = primary.count >= 3 && primary.median > 0 ? primary.median : primary.min;
            unitPriceD = normalizePriceToDivine(repPrice, primary.currency, exchangeRates);
            rawSummary = res.currencyStats
              .slice(0, 2)
              .map((c) => `${c.currency} 最低${c.min}/中位${c.median}`)
              .join('；');
          } else if (res.total === 0) {
            rawSummary = '市集暂无匹配 (0条)';
          }
        } catch (err) {
          rawSummary = `查询失败: ${err instanceof Error ? err.message : String(err)}`;
        }

        if (unitPriceD == null && item.fallbackPriceDivine != null) {
          unitPriceD = round2(item.fallbackPriceDivine);
          source = 'fallback';
          rawSummary = rawSummary === '暂无报价' ? `参考估价 ${unitPriceD}D` : `${rawSummary}（回退估价 ${unitPriceD}D）`;
        }

        const totalItemD = unitPriceD != null ? round2(unitPriceD * qty) : null;
        if (totalItemD != null) {
          quotedCount += 1;
          totalCostD += totalItemD;
          remainingCostD += totalItemD;
        } else {
          unquotedCount += 1;
        }

        const dip = detectItemDip({
          unitPriceDivine: unitPriceD,
          itemId: item.id,
          milestoneId: spec.id,
          priorPoints: priorHistory,
          alertMaxDivine: item.alertMaxDivine ?? null,
          nowMs
        });
        if (dip.dipAlert) dipAlertCount += 1;

        itemQuotes.push({
          itemId: item.id,
          name: item.name,
          slot: item.slot ?? null,
          quantity: qty,
          owned: false,
          unitPriceDivine: unitPriceD,
          totalPriceDivine: totalItemD,
          rawSummary,
          currency,
          minRaw,
          medianRaw,
          totalListings,
          tradeUrl,
          fetchedAt,
          source,
          alertMaxDivine: item.alertMaxDivine ?? null,
          avg7dDivine: dip.avg7dDivine,
          deltaVs7dPct: dip.deltaVs7dPct,
          dipAlert: dip.dipAlert,
          dipReason: dip.dipReason
        });
      }

      milestoneSnapshots.push({
        milestoneId: spec.id,
        title: spec.title,
        stage: spec.stage ?? null,
        color: spec.color ?? null,
        minLevel: spec.minLevel ?? null,
        requirements: spec.requirements ?? [],
        totalCostDivine: round2(totalCostD),
        remainingCostDivine: round2(remainingCostD),
        ownedCount,
        totalCount: spec.items.length,
        quotedCount,
        unquotedCount,
        dipAlertCount,
        items: itemQuotes
      });
    }

    // Step 3: Normalize current character wealth to Divine Orbs
    let wealthDivine: number | null = null;
    let wealthRawText: string | null = null;
    if (game === 'poe1' && dashboard.wealth) {
      const u = dashboard.wealth.liquidUnbound;
      const d = u.divine ?? 0;
      const c = u.chaos ?? 0;
      wealthRawText = `${d}D + ${c}C`;
      wealthDivine =
        exchangeRates.divineToChaos && exchangeRates.divineToChaos > 0
          ? round2(d + c / exchangeRates.divineToChaos)
          : round2(d);
    } else if (game === 'poe2' && dashboard.poe2Wealth) {
      const d = dashboard.poe2Wealth.divine ?? 0;
      const e = dashboard.poe2Wealth.exalted ?? 0;
      wealthRawText = `${d}D + ${e}E`;
      wealthDivine =
        exchangeRates.divineToExalted && exchangeRates.divineToExalted > 0
          ? round2(d + e / exchangeRates.divineToExalted)
          : round2(d);
    }

    const point: MilestoneHistoryPoint = {
      recordedAt: nowIso,
      snapshotId: dashboard.snapshot.snapshotId,
      characterLevel: dashboard.snapshot.character.level,
      exchangeRates,
      wealthDivine,
      wealthRawText,
      milestones: milestoneSnapshots
    };
    this.milestones.recordPoint(game, charName, goal.id, point);
    return this.milestones.buildTrackingPayload(game, charName, goal.id, specs);
  }

  /**
   * Non-blocking background sync triggered whenever a fresh character snapshot is
   * captured (`refresh_snapshot` / `startRefreshJob`). Uses `prefer_cache` (6h
   * market cache) so fresh quotes update wealth + level in <1s while stale quotes
   * refresh serially in the background without blocking snapshot UX.
   */
  scheduleMilestoneSyncAfterRefresh(opts: {
    game: GameId;
    goalId: string;
    snapshotId: string;
    hasMilestones: boolean;
  }): boolean {
    if (!opts.hasMilestones) return false;
    const key = `${opts.game}:${opts.goalId}`;
    if (this.milestoneSyncInFlight.has(key)) return false;
    this.milestoneSyncInFlight.add(key);
    void this.scanMilestones({
      game: opts.game,
      goalId: opts.goalId,
      snapshot: opts.snapshotId,
      cacheMode: 'prefer_cache'
    })
      .catch(() => {
        // non-fatal: snapshot refresh must never fail due to market/session hiccup
      })
      .finally(() => {
        this.milestoneSyncInFlight.delete(key);
      });
    return true;
  }

  /**
   * Toggle `owned` state on one milestone item inside `build-goal.yaml` and
   * immediately update the latest recorded point's remaining cost.
   */
  async toggleMilestoneItemOwned(opts: {
    game?: GameId;
    goalId?: string;
    milestoneId: string;
    itemId: string;
    owned?: boolean;
  }): Promise<MilestoneTrackingPayload> {
    const game: GameId = opts.game ?? 'poe1';
    const resolvedSnapshot = await this.resolveSnapshotForGoal(game, opts.goalId);
    const dashboard = await this.buildDashboardState({
      game,
      goalId: opts.goalId,
      snapshot: resolvedSnapshot,
      includeUpstreamHealth: false
    });
    const goal = dashboard.activeGoal;
    const specs: BuildMilestoneSpec[] = (goal.milestones ?? []).map((ms) => {
      if (ms.id !== opts.milestoneId) return ms;
      return {
        ...ms,
        items: ms.items.map((it) => {
          if (it.id !== opts.itemId) return it;
          return { ...it, owned: opts.owned != null ? opts.owned : !it.owned };
        })
      };
    });
    const updatedGoal: BuildGoalSpec = { ...goal, milestones: specs };
    saveGoalToDir(this.cfg.userGoalsDir, updatedGoal);

    // Mirror owned flag into latest history point so UI updates immediately without rescan
    const charName = dashboard.snapshot.character.name;
    const latest = this.milestones.getLatestPoint(game, charName, goal.id);
    if (latest) {
      const updatedPoint: MilestoneHistoryPoint = {
        ...latest,
        recordedAt: new Date().toISOString(),
        milestones: latest.milestones.map((ms) => {
          if (ms.milestoneId !== opts.milestoneId) return ms;
          const spec = specs.find((s) => s.id === ms.milestoneId);
          const nextItems = ms.items.map((it) => {
            const specItem = spec?.items.find((x) => x.id === it.itemId);
            const isOwned = Boolean(specItem?.owned);
            return {
              ...it,
              owned: isOwned,
              totalPriceDivine: isOwned ? 0 : it.unitPriceDivine != null ? round2(it.unitPriceDivine * it.quantity) : null
            };
          });
          const remainingCostDivine = round2(
            nextItems.reduce((sum, it) => sum + (!it.owned && it.totalPriceDivine != null ? it.totalPriceDivine : 0), 0)
          );
          const ownedCount = nextItems.filter((it) => it.owned).length;
          const dipAlertCount = nextItems.filter((it) => it.dipAlert && !it.owned).length;
          return {
            ...ms,
            items: nextItems,
            remainingCostDivine,
            ownedCount,
            dipAlertCount
          };
        })
      };
      this.milestones.recordPoint(game, charName, goal.id, updatedPoint);
    }

    return this.milestones.buildTrackingPayload(game, charName, goal.id, specs);
  }

  // ── F-014: whole-build, cost-aware gear evaluation ─────────────────────────
  /** Live exchange rates (poecurrency.top via poe-trade-mcp), never fabricated. */
  private async queryGearEvalRates(
    game: GameId,
    league: string | null | undefined,
    cacheMode: TradeCacheMode,
    maxAgeSec?: number
  ): Promise<MilestoneExchangeRates> {
    const exchangeRates: MilestoneExchangeRates = {
      divineToExalted: null,
      divineToChaos: null,
      chaosToExalted: null,
      source: 'poecurrency.top',
      fetchedAt: new Date().toISOString()
    };
    try {
      const divRes = await this.upstream.searchTrade({
        game,
        league: league ?? undefined,
        term: '神圣石',
        cacheMode,
        maxAgeSec
      });
      const parsedDiv = parseExchangeRateFromTradeResult(divRes, '神圣石');
      if (parsedDiv.divineToExalted) exchangeRates.divineToExalted = parsedDiv.divineToExalted;
      if (parsedDiv.divineToChaos) exchangeRates.divineToChaos = parsedDiv.divineToChaos;
      if (divRes.freshness?.fetchedAt) exchangeRates.fetchedAt = divRes.freshness.fetchedAt;
    } catch {
      /* rates unavailable → costs stay unknown, never fabricate */
    }
    if (game === 'poe2' && !exchangeRates.chaosToExalted) {
      try {
        const chaosRes = await this.upstream.searchTrade({
          game,
          league: league ?? undefined,
          term: '混沌石',
          cacheMode,
          maxAgeSec
        });
        const parsedChaos = parseExchangeRateFromTradeResult(chaosRes, '混沌石');
        if (parsedChaos.chaosToExalted) exchangeRates.chaosToExalted = parsedChaos.chaosToExalted;
        if (parsedChaos.divineToChaos && !exchangeRates.divineToChaos) exchangeRates.divineToChaos = parsedChaos.divineToChaos;
        if (parsedChaos.divineToExalted && !exchangeRates.divineToExalted) exchangeRates.divineToExalted = parsedChaos.divineToExalted;
      } catch {
        /* non-fatal */
      }
    }
    if (
      !exchangeRates.divineToChaos &&
      exchangeRates.divineToExalted &&
      exchangeRates.divineToExalted > 0 &&
      exchangeRates.chaosToExalted &&
      exchangeRates.chaosToExalted > 0
    ) {
      exchangeRates.divineToChaos = round2(exchangeRates.divineToExalted / exchangeRates.chaosToExalted);
    }
    return exchangeRates;
  }

  /**
   * F-014 — Whole-build gear upgrade evaluation.
   *
   * Two entry paths, same scoring:
   *  - market mode (opts.slot): scout the CN trade market for the slot, convert
   *    each PoE2 listing into English PoB2 item text via character-mcp, then apply
   *    every candidate to the CURRENT character build in PoB;
   *  - explicit variants (opts.variants): caller passes PoB item text (English);
   *    each variant may swap one or several slots (bundle) at once.
   *
   * Every candidate is a whole-build before/after PoB result; `gear-eval.ts` adds
   * multi-dimensional % deltas, goal-derived weights, real cost / cost-efficiency,
   * noise/dominance/near-duplicate filtering and a ranked report with a focus.
   */
  async evaluateGearCandidates(opts: {
    game?: GameId;
    goalId?: string;
    snapshot?: string;
    slot?: string;
    strategyIndex?: number;
    maxPrice?: number;
    currency?: string;
    cacheMode?: TradeCacheMode;
    maxAgeSec?: number;
    focus?: GearEvalFocus;
    topK?: number;
    maxCandidates?: number;
    budgetDivine?: number | null;
    minGainPct?: number;
    variants?: Array<{
      id?: string;
      label?: string;
      changes: Array<{ slot?: string; slotName?: string; itemText: string }>;
      price?: number | null;
      currency?: string | null;
    }>;
    includeMarket?: boolean;
    allowIncomplete?: boolean;
  }): Promise<{ evaluation: GearEvalResult; text: string; xmlPath: string; snapshotId: string }> {
    // Follow the panel's current game/snapshot when the caller did not pin them:
    // the user's "现在这套装备" is the snapshot they were just looking at, not
    // whichever character happens to be first in the character API.
    const ui = this.uiState.read().ui as Record<string, unknown>;
    const uiGame = ui.activeGame === 'poe2' ? 'poe2' : ui.activeGame === 'poe1' ? 'poe1' : null;
    const game: GameId = opts.game ?? uiGame ?? 'poe1';
    const uiSnapshots = (ui.activeSnapshotByGame && typeof ui.activeSnapshotByGame === 'object'
      ? ui.activeSnapshotByGame
      : {}) as Record<string, unknown>;
    const uiSnapshot = typeof uiSnapshots[game] === 'string' ? (uiSnapshots[game] as string) : undefined;
    const snapshotArg = opts.snapshot ?? uiSnapshot;
    const dashboard = await this.buildDashboardState({
      game,
      goalId: opts.goalId,
      snapshot: snapshotArg,
      includeUpstreamHealth: false
    });
    const snapshot = dashboard.snapshot;
    const snapshotId = snapshot.snapshotId;
    const charName = snapshot.character.name;
    const league = dashboard.context.league ?? dashboard.activeGoal.league ?? null;
    const cacheMode: TradeCacheMode = opts.cacheMode ?? 'prefer_cache';
    const maxAgeSec = opts.maxAgeSec ?? 21600;

    const xmlPath = await this.resolveSnapshotPobXml(game, snapshotId, true, {
      characterName: charName,
      snapshotGeneratedAt: snapshot.generatedAt
    });
    if (!xmlPath) {
      throw new Error('无法导出当前快照的 PoB XML（pob_export 未返回路径）——请先在面板刷新快照/导出 PoB 后再评估');
    }

    // PoB supplements are part of the exact build (config inputs / custom mods).
    let configInputs: Record<string, string | number | boolean> | undefined;
    let customMods: string[] | undefined;
    try {
      const sup =
        (await this.upstream.getCharacterSupplement(game, charName, snapshotId)) ?? this.pobSupplements.get(game, charName);
      if (sup?.configInputs) configInputs = sup.configInputs as Record<string, string | number | boolean>;
      if (sup?.customMods?.length) customMods = sup.customMods;
    } catch {
      /* supplements are optional */
    }

    type Meta = {
      source: GearEvalVariantInput['source'];
      label: string;
      changes: GearEvalVariantInput['changes'];
      price: GearEvalVariantInput['price'];
      tradeUrl?: string | null;
      seller?: string | null;
      untranslatedMods?: string[];
      warnings?: string[];
    };
    const metaById = new Map<string, Meta>();
    const preFailures = new Map<string, string>();
    const poeVariants: Array<{
      id: string;
      label: string;
      changes: Array<{ slotName?: string; itemText: string }>;
      price?: number | null;
      currency?: string | null;
    }> = [];
    const notes: string[] = [
      `基线来自当前快照的整套 PoB（${path.basename(xmlPath)} · 快照 ${snapshotId}）；每个候选/组合都替换到当前 build 上重新实算，单件强不强不看孤立面板。`
    ];

    // 1) explicit / manual variants (English PoB item text; may be multi-slot bundles)
    for (const [i, v] of (opts.variants ?? []).entries()) {
      const id = v.id ?? `manual-${i + 1}`;
      const label = v.label ?? `手动候选 ${i + 1}`;
      const changes = v.changes.map((c) => ({
        slotName: c.slotName ?? c.slot,
        itemText: c.itemText
      }));
      const price =
        v.price != null || v.currency
          ? { amount: v.price ?? null, currency: v.currency ?? null, text: `${v.price ?? '?'} ${v.currency ?? ''}`.trim() }
          : null;
      poeVariants.push({ id, label, changes, price: price?.amount ?? null, currency: price?.currency ?? null });
      metaById.set(id, {
        source: v.changes.length > 1 ? 'bundle' : 'manual',
        label,
        changes: v.changes.map((c) => ({ slot: c.slotName ?? c.slot ?? 'auto', candidateName: label })),
        price,
        warnings: opts.allowIncomplete ? ['allowIncomplete'] : []
      });
    }

    // 2) market mode: scout the slot and convert each listing to PoB item text
    const wantMarket = Boolean(opts.slot) && (opts.includeMarket ?? true);
    let advice: SlotUpgradeAdvice | undefined;
    let searchResult: TradeSearchResult | null = null;
    let effectiveQuery: TradeQueryHint | null = null;
    if (wantMarket) {
      if (game !== 'poe2') {
        throw new Error(
          '市集挂单→PoB 物品文本的自动转换目前只覆盖 PoE2（CN trade2 → PoB2 item text）；PoE1 请用 variants 传英文 itemText（pob_diff_item 同格式），或先看 advise_slot_upgrades 的词缀指南。'
        );
      }
      const slots = dashboard.slotUpgrades ?? [];
      const targetKey = (opts.slot ?? '').trim().toLowerCase();
      advice = slots.find((s) => s.slot.toLowerCase() === targetKey || s.slotCn.toLowerCase() === targetKey);
      if (!advice) {
        throw new Error(`未找到可扫描的装备部位「${opts.slot}」（可用：${slots.map((s) => s.slot).join(', ')}）`);
      }
      const strategies: TradeQueryHint[] = [advice.tradeQuery, ...(advice.altTradeQueries ?? [])];
      const idx = Math.max(0, Math.min(strategies.length - 1, opts.strategyIndex ?? 0));
      const baseQuery = strategies[idx];
      effectiveQuery = {
        ...baseQuery,
        game,
        status: baseQuery.status ?? 'securable',
        limit: baseQuery.limit ?? 16,
        price:
          opts.maxPrice != null || opts.currency
            ? {
                ...(baseQuery.price ?? {}),
                ...(opts.maxPrice != null ? { max: opts.maxPrice } : {}),
                ...(opts.currency ? { currency: opts.currency } : {})
              }
            : baseQuery.price
      };
      const { label: _ignoreLabel, ...searchArgs } = effectiveQuery;
      const maxCandidates = Math.max(1, Math.min(20, opts.maxCandidates ?? 12));
      const baseSearchArgs = {
        ...searchArgs,
        game,
        league: league ?? undefined,
        cacheMode,
        maxAgeSec
      };
      const priceCfg = effectiveQuery.price;
      const maxP = priceCfg && typeof priceCfg.max === 'number' && priceCfg.max > 0 ? priceCfg.max : null;
      const priceCur = priceCfg && typeof priceCfg.currency === 'string' ? priceCfg.currency : null;
      let listings: TradeListing[] = [];
      let matchedTotal = 0;
      let searchUrl: string | null = null;
      let bandNote = '';
      if (maxP != null && priceCur && maxP >= 0.2) {
        // Price-band sampling: cheapest-first alone returns a wall of 1D junk while
        // real upgrades sit in the mid band. Query low + high halves and interleave
        // so the evaluated candidates actually span the cost range.
        const split = Math.round(maxP * 0.3 * 100) / 100;
        const bandLimit = Math.min(20, Math.max(8, maxCandidates));
        const lowRes = await this.upstream.searchTrade({
          ...baseSearchArgs,
          price: { ...priceCfg, max: split },
          limit: bandLimit
        });
        const highRes = await this.upstream.searchTrade({
          ...baseSearchArgs,
          price: { ...priceCfg, min: split, max: maxP },
          limit: bandLimit
        });
        searchResult = lowRes;
        searchUrl = highRes.tradeUrl ?? lowRes.tradeUrl ?? null;
        matchedTotal = (lowRes.total ?? 0) + (highRes.total ?? 0);
        const seen = new Set<string>();
        const combined: TradeListing[] = [];
        const take = (l: TradeListing) => {
          if (seen.has(l.listingId)) return;
          seen.add(l.listingId);
          combined.push(l);
        };
        for (let i = 0; i < Math.max(lowRes.listings.length, highRes.listings.length); i += 1) {
          if (lowRes.listings[i]) take(lowRes.listings[i]);
          if (highRes.listings[i]) take(highRes.listings[i]);
        }
        listings = combined.slice(0, maxCandidates);
        bandNote = `；价格带采样 0–${split}D 与 ${split}–${maxP}D 交错取 ${listings.length} 条`;
      } else {
        searchResult = await this.upstream.searchTrade(baseSearchArgs);
        searchUrl = searchResult.tradeUrl ?? null;
        matchedTotal = searchResult.total ?? 0;
        listings = searchResult.listings.slice(0, maxCandidates);
      }
      const priceTextOf = (price: TradeListing['price']): string | null => {
        if (!price || price.amount == null) return null;
        const labels: Record<string, string> = {
          divine: '神圣石',
          exalted: '崇高石',
          chaos: '混沌石',
          regal: '富豪石',
          alch: '点金石',
          vaal: '瓦尔宝珠'
        };
        return `${price.amount} ${labels[price.currency ?? ''] ?? price.currency ?? ''}`.trim();
      };
      notes.push(
        `市集查询：${effectiveQuery.label ?? 'auto'}（匹配约 ${matchedTotal} 条${bandNote}，逐个整套实算）`
      );
      for (const [i, listing] of listings.entries()) {
        const id = `market-${i + 1}`;
        const item = listing.item;
        const label =
          item.name && item.name !== item.typeLine
            ? `${item.name}（${item.typeLine || item.baseType}）`
            : item.typeLine || item.baseType || '未知物品';
        const price = listing.price && listing.price.amount != null
          ? { amount: listing.price.amount, currency: listing.price.currency, text: priceTextOf(listing.price) }
          : null;
        const tradeUrl = searchUrl ?? null;
        if (!item || !item.typeLine && !item.baseType) {
          preFailures.set(id, '市集条目缺少物品名/基底，无法转换成 PoB 文本');
          metaById.set(id, { source: 'market', label, changes: [{ slot: advice.slot, slotCn: advice.slotCn }], price, tradeUrl, seller: listing.seller.account ?? null });
          continue;
        }
        try {
          const conv = await this.upstream.poe2TradeItemPobText(item as unknown as Record<string, unknown>);
          if (!conv?.itemText || !conv.itemText.trim()) throw new Error('转换结果为空');
          poeVariants.push({
            id,
            label,
            changes: [{ slotName: advice.slot, itemText: conv.itemText }],
            price: price?.amount ?? null,
            currency: price?.currency ?? null
          });
          metaById.set(id, {
            source: 'market',
            label,
            changes: [{ slot: advice.slot, slotCn: advice.slotCn, candidateName: item.name || item.typeLine || null }],
            price,
            tradeUrl,
            seller: listing.seller.account ?? null,
            untranslatedMods: conv.untranslatedMods ?? [],
            warnings: [...(conv.warnings ?? []), ...(opts.allowIncomplete ? ['allowIncomplete'] : [])]
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          preFailures.set(id, `无法转换成 PoB2 物品文本：${message}`);
          metaById.set(id, {
            source: 'market',
            label,
            changes: [{ slot: advice.slot, slotCn: advice.slotCn, candidateName: item.name || item.typeLine || null }],
            price,
            tradeUrl,
            seller: listing.seller.account ?? null
          });
        }
      }
    }

    // 3) exact whole-build PoB diff (all variants share the same baseline)
    const evalVariants: GearEvalVariantInput[] = [];
    let before: PobCalcMetrics | null = null;
    if (poeVariants.length > 0) {
      const diff = await this.upstream.diffPobBundles({
        game,
        xmlPath,
        configInputs,
        customMods,
        variants: poeVariants
      });
      before = diff.before;
      for (const res of diff.results) {
        const meta = metaById.get(res.id);
        const preErr = preFailures.get(res.id);
        const changes = res.changes?.length
          ? res.changes.map((c) => ({
              slot: c.slotName,
              slotCn: meta?.changes.find((x) => x.slot === c.slotName)?.slotCn,
              candidateName: meta?.label ?? c.candidateName,
              replacedItem: c.replacedItem
            }))
          : meta?.changes ?? [];
        evalVariants.push({
          id: res.id,
          label: meta?.label ?? res.label ?? res.id,
          source: meta?.source ?? 'manual',
          changes,
          price: meta?.price ?? null,
          tradeUrl: meta?.tradeUrl ?? null,
          seller: meta?.seller ?? null,
          ok: Boolean(res.ok) && !preErr,
          error: preErr ?? res.error,
          after: res.after,
          delta: res.delta,
          untranslatedMods: meta?.untranslatedMods ?? [],
          warnings: meta?.warnings ?? []
        });
      }
    } else {
      const summary = await this.upstream.loadPobBuild({ game, xmlPath, configInputs, customMods });
      before = summary.metrics;
    }
    for (const [id, error] of preFailures) {
      if (evalVariants.some((v) => v.id === id)) continue;
      const meta = metaById.get(id);
      evalVariants.push({
        id,
        label: meta?.label ?? id,
        source: meta?.source ?? 'market',
        changes: meta?.changes ?? [],
        price: meta?.price ?? null,
        tradeUrl: meta?.tradeUrl ?? null,
        seller: meta?.seller ?? null,
        ok: false,
        error,
        untranslatedMods: [],
        warnings: meta?.warnings ?? []
      });
    }
    if (!before) throw new Error('PoB 基线计算失败：未取得当前 build 的指标');

    // 4) live exchange rates only when a candidate actually carries a price
    const hasPrices = evalVariants.some((v) => v.price && v.price.amount != null && v.price.currency);
    let rates: MilestoneExchangeRates = { source: 'unavailable' };
    if (hasPrices) {
      rates = await this.queryGearEvalRates(game, league, cacheMode, maxAgeSec);
      const rateParts: string[] = [];
      if (rates.divineToExalted) rateParts.push(`1D≈${round2(rates.divineToExalted)}E`);
      if (rates.divineToChaos) rateParts.push(`1D≈${round2(rates.divineToChaos)}C`);
      notes.push(
        rateParts.length
          ? `汇率（实查 poecurrency.top）：${rateParts.join(' · ')}；仅神圣/崇高/混沌可折算，其余币种如实标注「未折算」。`
          : '未查到可用汇率：非神圣石标价的候选不计算「分/D」，只显示原价与综合增益。'
      );
    }

    const walletText =
      game === 'poe2'
        ? dashboard.poe2Wealth?.divine != null
          ? `${dashboard.poe2Wealth.divine}D${dashboard.poe2Wealth.exalted != null ? ` + ${dashboard.poe2Wealth.exalted}E` : ''}`
          : null
        : dashboard.wealth?.liquidUnbound?.divine != null
          ? `${dashboard.wealth.liquidUnbound.divine}D`
          : null;
    if (walletText) notes.push(`当前可用资金约 ${walletText}（仅提示，不硬性截断；如要设预算请传 budgetDivine）。`);

    const evaluation = evaluateGearVariants({
      game,
      characterName: charName,
      slot: advice?.slot ?? opts.slot ?? null,
      slotCn: advice?.slotCn ?? null,
      focus: opts.focus ?? 'auto',
      goal: dashboard.activeGoal,
      before,
      variants: evalVariants,
      rates,
      budgetDivine: opts.budgetDivine ?? null,
      minGainPct: opts.minGainPct,
      topK: opts.topK,
      notes
    });
    return {
      evaluation,
      text: renderGearEvalReport(evaluation),
      xmlPath,
      snapshotId
    };
  }

  /**
   * Auto-scout the CN trade market for a specific gear slot using the advisor's
   * recommended query (or an alternate strategy), then locally screen & rank Top-K
   * cost-effective candidates.
   */
  async scoutSlotUpgrade(opts: {
    game?: GameId;
    slot: string;
    goalId?: string;
    snapshot?: string;
    strategyIndex?: number;
    maxPrice?: number;
    currency?: string;
    cacheMode?: TradeCacheMode;
    maxAgeSec?: number;
    topK?: number;
    saveToShoppingList?: boolean;
  }): Promise<{ advice: SlotUpgradeAdvice; scout: SlotScoutResult; shoppingList?: import('@poe-copilot/core').ShoppingListItem[] }> {
    const game: GameId = opts.game ?? 'poe1';
    const dashboard = await this.buildDashboardState({
      game,
      goalId: opts.goalId,
      snapshot: opts.snapshot,
      includeUpstreamHealth: false
    });
    const slots = dashboard.slotUpgrades ?? [];
    const targetKey = opts.slot.trim().toLowerCase();
    const advice = slots.find(
      (s) => s.slot.toLowerCase() === targetKey || s.slotCn.toLowerCase() === targetKey
    );
    if (!advice) {
      throw new Error(`未找到可扫描的装备部位「${opts.slot}」（可用：${slots.map((s) => s.slot).join(', ')}）`);
    }

    const strategies: TradeQueryHint[] = [advice.tradeQuery, ...(advice.altTradeQueries ?? [])];
    const idx = Math.max(0, Math.min(strategies.length - 1, opts.strategyIndex ?? 0));
    const baseQuery = strategies[idx];
    const effectiveQuery: TradeQueryHint = {
      ...baseQuery,
      game,
      status: baseQuery.status ?? 'securable',
      limit: baseQuery.limit ?? 12,
      price:
        opts.maxPrice != null || opts.currency
          ? {
              ...(baseQuery.price ?? {}),
              ...(opts.maxPrice != null ? { max: opts.maxPrice } : {}),
              ...(opts.currency ? { currency: opts.currency } : {})
            }
          : baseQuery.price
    };

    const { label: _ignoreLabel, ...searchArgs } = effectiveQuery;
    const searchResult = await this.upstream.searchTrade({
      ...searchArgs,
      game,
      league: dashboard.context.league ?? undefined,
      cacheMode: opts.cacheMode ?? 'prefer_cache',
      maxAgeSec: opts.maxAgeSec
    });

    const scout = scoreAndRankTradeCandidates({
      advice,
      searchResult,
      queryUsed: effectiveQuery,
      characterLevel: dashboard.snapshot.character.level,
      topK: opts.topK ?? 3
    });

    let shoppingList: import('@poe-copilot/core').ShoppingListItem[] | undefined;
    if (opts.saveToShoppingList) {
      const topSummary = scout.topCandidates
        .slice(0, 2)
        .map((c) => `#${c.rank}[${c.priceText}] ${c.listing.item.typeLine} (${c.matchedAffixes.slice(0, 3).join('/')})`)
        .join('；');
      const saved = this.shoppingList.upsert({
        id: `slot-${game}-${dashboard.snapshot.character.name}-${advice.slot.toLowerCase()}-${idx}`,
        game,
        characterName: dashboard.snapshot.character.name,
        title: `[${advice.priority === 'keep' ? 'P2' : advice.priority} ${advice.slotCn}] ${effectiveQuery.label}`,
        priority: advice.priority === 'P0' ? 'P0' : advice.priority === 'P1' ? 'P1' : 'P2',
        targetBudget: advice.estimatedBudget,
        note: topSummary || advice.mustAffixes.map((a) => a.label).join(' / '),
        query: searchArgs,
        tradeUrl: scout.tradeUrl
      });
      if (scout.currencyStats.length > 0 || scout.totalMatched > 0) {
        const summaryText =
          scout.currencyStats.length > 0
            ? scout.currencyStats
                .slice(0, 2)
                .map((c) => `${c.currency} 最低${c.min}/中位${c.median}`)
                .join('；')
            : `共 ${scout.totalMatched} 条`;
        this.shoppingList.recordScan(saved.id, {
          tradeUrl: scout.tradeUrl,
          lastQuote: {
            total: scout.totalMatched,
            summaryText,
            fetchedAt: scout.freshness?.fetchedAt ?? new Date().toISOString(),
            source: scout.freshness?.source ?? 'live'
          }
        });
      }
      shoppingList = this.shoppingList.list(game, dashboard.snapshot.character.name);
    }

    return { advice, scout, shoppingList };
  }

  async loadStashLayout(opts: {
    game?: GameId;
    snapshot?: string;
    tab?: string | number;
    includeEmpty?: boolean;
    allTabs?: boolean;
    scanMode?: Poe2StashScanMode;
  } = {}): Promise<StashLayoutPayload> {
    const game: GameId = opts.game ?? 'poe1';
    const layout = await this.upstream.getStashLayout(opts);
    const annMap = this.annotations.getAllMap(game);

    const attach = (item: StashLayoutItem): StashLayoutItem => ({
      ...item,
      annotation: annMap[item.itemKey] ?? null
    });

    if (layout.activeTab) {
      layout.activeTab.items = layout.activeTab.items.map(attach);
    }
    if (layout.allTabs) {
      layout.allTabs = layout.allTabs.map((grid) => ({ ...grid, items: grid.items.map(attach) }));
    }
    layout.inventory.items = layout.inventory.items.map(attach);
    layout.equipment = layout.equipment.map(attach);
    layout.annotations = annMap;

    const annotatedCounts = { high_price: 0, useful: 0, useless: 0 };
    for (const ann of Object.values(annMap)) {
      if (ann.status === 'high_price') annotatedCounts.high_price += 1;
      else if (ann.status === 'useful') annotatedCounts.useful += 1;
      else if (ann.status === 'useless') annotatedCounts.useless += 1;
    }
    layout.counts.annotated = annotatedCounts;
    return layout;
  }

  /** Local POESESSID state (never the cookie itself). */
  readSessionStatus(): SessionStatus {
    return readSessionStatus(this.cfg);
  }

  /** Persist a pasted cookie into the pipeline's session.txt. */
  writeSessionCookie(raw: string): { ok: boolean; savedAt?: string; sessionFile?: string; error?: string } {
    return writeSessionCookie(this.cfg, raw);
  }

  /** Pipeline account/character/league currently targeted. */
  readPipelineAccount(): { accountName: string | null; characterName: string | null; league: string | null; configFile: string | null } {
    return readPipelineAccount(this.cfg);
  }

  /** Switch the pipeline to another account (POESESSID itself is account-wide). */
  updatePipelineAccount(input: { accountName: string; characterName?: string | null; league?: string | null }): {
    ok: boolean;
    error?: string;
    accountName?: string;
    characterName?: string | null;
    league?: string | null;
  } {
    return updatePipelineAccount(this.cfg, input);
  }

  readUiHtml(): string {
    if (fs.existsSync(this.cfg.uiHtmlPath)) {
      return fs.readFileSync(this.cfg.uiHtmlPath, 'utf8');
    }
    return `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8" /><title>PoE Copilot</title></head>
<body style="font-family:system-ui,sans-serif;padding:24px;background:#111;color:#eee;">
  <h2>PoE Copilot UI 尚未构建</h2>
  <p>请运行 <code>pnpm build:ui</code> 生成单文件包：<code>${this.cfg.uiHtmlPath}</code></p>
</body>
</html>`;
  }
}

export function summarizeDashboardForModel(state: CopilotDashboardState): string {
  const { report, snapshot, todos } = state;
  const openTodos = todos.filter((t) => t.status === 'open').length;
  const topGaps = report.gaps
    .filter((g) => g.severity !== 'green')
    .slice(0, 6)
    .map((g) => `- [${g.severity.toUpperCase()}] ${g.title}：${g.suggestedAction}`)
    .join('\n');

  const resLine = report.resistances
    .map((r) => `${r.label} ${r.current}/${r.cap}%${r.delta < 0 ? ` (${r.delta}%)` : ''}`)
    .join(' | ');

  let treeSection: string | null = null;
  if (state.treeScan?.scan) {
    const ts = state.treeScan;
    const triggerTag =
      ts.triggerReason === 'level_up'
        ? `升级触发 Lv${ts.previousLevel ?? '?'}→Lv${ts.characterLevel}`
        : ts.triggerReason === 'tree_changed'
          ? '天赋变动自动重扫'
          : ts.triggerReason === 'initial'
            ? '首次扫描'
            : '已缓存';
    const topAdd = ts.scan.topAddNodes
      .slice(0, 3)
      .map(
        (n) =>
          `- +【${n.nameCn}】(${n.points}点 | ${n.path.map((p) => p.nameCn).join('→')})：ΔEHP ${n.delta.totalEhp >= 0 ? '+' : ''}${n.delta.totalEhp} (${n.delta.totalEhpPct != null ? `${n.delta.totalEhpPct >= 0 ? '+' : ''}${n.delta.totalEhpPct}%` : '0%'}) | ΔDPS ${n.delta.primaryDpsPct != null ? `${n.delta.primaryDpsPct >= 0 ? '+' : ''}${n.delta.primaryDpsPct}%` : '0%'} | Δ物承伤 ${n.delta.physMaxHit >= 0 ? '+' : ''}${n.delta.physMaxHit}`
      )
      .join('\n');
    const stubs = ts.scan.lowValueAllocated
      .filter((r) => r.isDeadEndStub && !r.breaksAttrReq && !r.breaksResCap)
      .slice(0, 3)
      .map((r) => `- 可安全退 ${r.refundPoints} 点：${r.nodes.map((x) => x.nameCn).join(' + ')}`)
      .join('\n');
    treeSection = [
      `\n## 天赋路线建议（PoB 实算 · 官方简中 · ${triggerTag}）`,
      topAdd || null,
      stubs || null
    ]
      .filter(Boolean)
      .join('\n');
  }

  let supplementSection: string | null = null;
  if (state.pobSupplement) {
    const sup = state.pobSupplement;
    const specList = (sup.entities?.spectres ?? []).map((s) => s.name || s.id);
    const agList = (sup.entities?.animateGuardian ?? []).map((a) => `${a.slot}: ${a.name || '自定义'}`);
    const wickList = (sup.entities?.graftOrMerc ?? []).map((g) =>
      typeof g === 'string'
        ? g
        : `[${g.slot}] ${g.name}${g.modSummary ? `: ${g.modSummary}` : ''}`
    );
    const lines = [
      specList.length ? `- 灵体 (${specList.length})：${specList.join('、')}` : null,
      agList.length ? `- 幻化守卫 (${agList.length})：${agList.join(' ｜ ')}` : null,
      wickList.length ? `- 柳条人/脏器 (${wickList.length})：${wickList.join(' ； ')}` : null,
      sup.entities?.weaponSetNotes ? `- PoE2 武器组说明：${sup.entities.weaponSetNotes}` : null,
      sup.entities?.spiritNotes ? `- PoE2 精魂分配：${sup.entities.spiritNotes}` : null,
      sup.customMods.length ? `- PoB 自定义词缀：${sup.customMods.length} 条` : null
    ].filter(Boolean);
    if (lines.length > 0) {
      supplementSection = `\n## 角色扩展配置（character-mcp 侧表实读）\n${lines.join('\n')}`;
    }
  }

  let wealthLine: string | null = null;
  if (state.wealth) {
    const u = state.wealth.liquidUnbound;
    const b = state.wealth.accountBound;
    const extras: string[] = [];
    if (u.exalted) extras.push(`${u.exalted}崇高`);
    if (u.annul) extras.push(`${u.annul}剥离`);
    if (u.prismaticCatalyst) extras.push(`${u.prismaticCatalyst}棱光`);
    const boundStr = b.divine || b.chaos ? `（另有账号绑定 ${b.divine}D + ${b.chaos}C 不可交易）` : '';
    const fbNote = state.wealth.fallbackUsed ? ` [仓库快照 ${state.wealth.snapshotId}]` : '';
    wealthLine = `- 流动身家（非绑定可交易）：**${u.divine}D + ${u.chaos}C**${extras.length ? ` | ${extras.join(' / ')}` : ''}${boundStr}${fbNote}`;
  }

  let pinnedLine: string | null = null;
  if (state.pinnedBenchmark) {
    const pb = state.pinnedBenchmark;
    pinnedLine = `- 锁定主参考路线：**${pb.benchmarkTitle}**${pb.itemSetTitle ? ` · 阶段「${pb.itemSetTitle}」` : ''}${pb.reason ? `（理由：${pb.reason}）` : ''}`;
  }

  let dossierSection: string | null = null;
  if (state.dossier && (state.dossier.direction || state.dossier.decisions.length > 0)) {
    const verdictTag = (v?: string) => {
      switch (v) {
        case 'rejected':
          return '❌已否决';
        case 'deferred':
          return '⏸已搁置';
        case 'adopted':
          return '✅已采纳';
        case 'done':
          return '🏁已完成';
        default:
          return '📝备忘';
      }
    };
    const fmtDecisionLine = (d: import('@poe-copilot/core').CharacterDecisionNote): string => {
      const date = (d.updatedAt || d.createdAt || '').slice(0, 10);
      const structured = [
        d.problem ? `问题:${d.problem}` : null,
        d.proposal ? `方案:${d.proposal}` : null,
        d.benefit ? `收益:${d.benefit}` : null,
        d.cost ? `成本:${d.cost}` : null,
        d.reason ? `原因:${d.reason}` : null,
        d.revisitWhen ? `重评条件:${d.revisitWhen}` : null
      ].filter(Boolean);
      const body = structured.length > 0 ? structured.join(' ｜ ') : d.summary;
      return `- [${verdictTag(d.verdict)} · ${d.topic}${date ? ` · ${date}` : ''}] ${body}`;
    };

    const blocked = state.dossier.decisions.filter((d) => d.verdict === 'rejected' || d.verdict === 'deferred');
    const active = state.dossier.decisions.filter((d) => d.verdict !== 'rejected' && d.verdict !== 'deferred');

    const blocks: string[] = [];
    const mainLines = [
      state.dossier.direction ? `- 当前方向：${state.dossier.direction}` : null,
      state.dossier.stageNote ? `- 阶段备注：${state.dossier.stageNote}` : null,
      ...active.slice(-10).map(fmtDecisionLine)
    ].filter(Boolean);
    if (mainLines.length > 0) {
      blocks.push(`\n## 角色全局方向与已评估方案（dossier）\n${mainLines.join('\n')}`);
    }
    if (blocked.length > 0) {
      blocks.push(
        `\n## ⛔ 已否决 / 已搁置方案（严禁重复提议；仅当市场行情/身家/快照触发「重评条件」时才可说明变化并重评）\n${blocked
          .slice(-15)
          .map(fmtDecisionLine)
          .join('\n')}`
      );
    }
    if (blocks.length > 0) {
      dossierSection = blocks.join('\n');
    }
  }

  let shoppingSection: string | null = null;
  if (state.shoppingList && state.shoppingList.length > 0) {
    const fmtAgo = (iso: string): string => {
      const ms = Date.now() - Date.parse(iso);
      if (!Number.isFinite(ms) || ms < 0) return '';
      const mins = Math.round(ms / 60_000);
      if (mins < 60) return `，${mins}分钟前`;
      const hrs = Math.round(mins / 60);
      if (hrs < 48) return `，约${hrs}h前`;
      return `，约${Math.round(hrs / 24)}天前`;
    };
    const fmtLocalTime = (iso: string): string => {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return iso;
      const pad = (n: number) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    };
    const activeItems = state.shoppingList.filter((it) => it.status === 'watching');
    const boughtCount = state.shoppingList.length - activeItems.length;
    const lines = activeItems.slice(0, 10).map((it) => {
      const budget = it.targetBudget ? `（目标 ${it.targetBudget}）` : '';
      const quote = it.lastQuote
        ? `：**${it.lastQuote.summaryText}**（${it.lastQuote.total}条 · 查于 ${fmtLocalTime(it.lastQuote.fetchedAt)}${fmtAgo(it.lastQuote.fetchedAt)}）`
        : '：尚无缓存报价';
      const note = it.note ? ` ｜ ${it.note.slice(0, 80)}${it.note.length > 80 ? '…' : ''}` : '';
      return `- [${it.priority} · \`${it.id}\`] ${it.title}${budget}${quote}${note}`;
    });
    if (lines.length > 0) {
      const boughtNote = boughtCount > 0 ? `（另有 ${boughtCount} 件已购入）` : '';
      shoppingSection = `\n## 已缓存的关注物品报价（shopping-list · 带时间戳，新对话直接复用；需刷新时用 manage_shopping_list scan）${boughtNote}\n${lines.join('\n')}`;
    }
  }

  let historySection: string | null = null;
  if (state.history) {
    const h = state.history;
    const lines: string[] = [];
    if (h.outdated && h.latestSnapshotId) {
      lines.push(
        `- ⚠ 面板快照 \`${h.currentSnapshotId}\` 落后于最新 \`${h.latestSnapshotId}\`；诊断与待办基于旧快照，下列变更尚未计入。`
      );
    } else {
      lines.push(`- 当前快照已是最新（\`${h.currentSnapshotId}\`）。`);
    }
    for (const row of h.snapshots.slice(0, 4)) {
      const metrics = row.dps ? ` DPS ${Math.round(row.dps)} / EHP ${row.ehp ? Math.round(row.ehp) : '?'}` : '';
      lines.push(
        `- \`${row.snapshotId}\` ${row.time ?? ''} Lv${row.level ?? '?'} · 天赋 ${row.passiveNodes ?? '?'} · 宝石 ${row.gems ?? '?'}${metrics}${row.delta ? ` ← ${row.delta}` : ''}`
      );
    }
    if (h.changes.length > 0) {
      lines.push(
        `变更（当前快照 → 最新快照，诊断尚未反映）：`,
        ...h.changes.map((change) => `  - ${change}`)
      );
    }
    if (h.staleTodos.length > 0) {
      lines.push(
        '待复核待办（基于旧快照，行动前先用上面的变更确认是否仍成立）：',
        ...h.staleTodos.map((todo) => `  - \`${todo.id}\` ${todo.title} · ${todo.note}`)
      );
    }
    historySection = `\n## 快照历史与变更（character-mcp 时间线）\n${lines.join('\n')}`;
  }

  // Compact factual audit of flasks & jewels directly from snapshot so models never hallucinate flask quality or miss Belt abyss jewels
  let equipmentAuditSection: string | null = null;
  {
    const auditLines: string[] = [];
    const flasks = (snapshot.equipment ?? []).filter((e) => e.slot === 'Flask');
    if (flasks.length > 0) {
      const flaskSummaries = flasks.map((f) => {
        const qMatch = f.pobText?.match(/^Quality:\s*\+?(\d+)/m);
        const q = qMatch
          ? `Q${qMatch[1]}`
          : f.pobText
            ? 'Q0'
            : f.typeLine?.includes('精良') || f.typeLine?.includes('Superior')
              ? 'Q>0'
              : 'Q未提供';
        const mods = (f.modsText ?? []).slice(0, 3).join(' / ');
        return `${f.baseType || f.typeLine}(${q}${mods ? `, ${mods}` : ''})`;
      });
      auditLines.push(`- 药剂 (${flasks.length})：${flaskSummaries.join(' ｜ ')}`);
    }
    const belt = (snapshot.equipment ?? []).find((e) => e.slot === 'Belt');
    const beltMods = belt ? (belt.modsText ?? []).join(' / ') : '';
    const treeJewels = snapshot.jewels ?? [];
    if (belt || treeJewels.length > 0) {
      if (belt) {
        auditLines.push(`- 腰带：${belt.name ? `${belt.name}（${belt.typeLine}）` : belt.typeLine}${beltMods ? ` · ${beltMods}` : ''}`);
      }
      if (treeJewels.length > 0) {
        const jSummaries = treeJewels.slice(0, 10).map((j) => {
          const mods = (j.modsText ?? []).slice(0, 4).join(' / ');
          return `${j.name || j.baseType}${mods ? `(${mods})` : ''}`;
        });
        auditLines.push(`- 天赋树珠宝 (${treeJewels.length})：${jSummaries.join(' ； ')}`);
      }
    }
    if (auditLines.length > 0) {
      equipmentAuditSection = `\n## 药剂与珠宝实况（快照直读，严禁盲猜品质/词缀）\n${auditLines.join('\n')}`;
    }
  }

  const urgentSlots = (state.slotUpgrades ?? []).filter((s) => s.priority === 'P0' || s.priority === 'P1');
  const slotUpgradeSection =
    urgentSlots.length > 0
      ? `\n## 逐部位优先提升词缀（F-011 自动分析，可用 scout_slot_upgrade 一键扫货）\n` +
        urgentSlots
          .slice(0, 5)
          .map(
            (s) =>
              `- [${s.priority} ${s.slotCn}] 现状:${s.currentItem ? `${s.currentItem.typeLine}(iLvl${s.currentItem.ilvl ?? '?'})` : '空'} ｜ 痛点:${s.issues.slice(0, 2).join('；') || '待补强'} ｜ 推荐词缀:${s.mustAffixes.map((a) => a.label).join(' + ')} ｜ 预算:${s.estimatedBudget}`
          )
          .join('\n')
      : null;

  let milestoneSection: string | null = null;
  if (state.milestoneTracking && state.milestoneTracking.specs.length > 0) {
    const mt = state.milestoneTracking;
    const latest = mt.latest;
    const rateNote = latest?.exchangeRates?.divineToExalted
      ? `（汇率 1D≈${latest.exchangeRates.divineToExalted}E · ${latest.recordedAt.slice(0, 16).replace('T', ' ')}）`
      : latest?.exchangeRates?.divineToChaos
        ? `（汇率 1D≈${latest.exchangeRates.divineToChaos}C · ${latest.recordedAt.slice(0, 16).replace('T', ' ')}）`
        : '（尚未采样，可用 manage_milestones scan 采样）';
    const msLines = mt.specs.map((spec) => {
      const snapped = latest?.milestones.find((m) => m.milestoneId === spec.id);
      if (!snapped) {
        return `- **${spec.title}**（${spec.items.length} 件待采样${spec.minLevel ? ` · Lv${spec.minLevel}+` : ''}）`;
      }
      const gapD =
        latest?.wealthDivine != null
          ? round2(Math.max(0, snapped.remainingCostDivine - latest.wealthDivine))
          : null;
      const dipTag = snapped.dipAlertCount > 0 ? ` · 🟢${snapped.dipAlertCount}件低位捡漏` : '';
      return `- **${spec.title}**：剩余造价 **${snapped.remainingCostDivine}D**（已备 ${snapped.ownedCount}/${snapped.totalCount}${gapD != null ? ` · 距当前身家差 ${gapD}D` : ''}${dipTag}）`;
    });
    const alertLines = mt.dipAlerts.slice(0, 5).map(
      (a) => `  - 🟢 捡漏预警 [${a.milestoneTitle}] **${a.itemName}** 当前 ${a.unitPriceDivine}D（${a.rawSummary}）— ${a.reason}`
    );
    milestoneSection = `\n## 转型里程碑造价追踪（F-012 · ${mt.history.length} 个历史点）${rateNote}\n${[...msLines, ...alertLines].join('\n')}`;
  }

  return [
    `# PoE Build Copilot (${state.game.toUpperCase()}) — ${snapshot.character.name} Lv${snapshot.character.level} ${snapshot.character.className}`,
    `- 快照：\`${snapshot.snapshotId}\` | 目标：${report.goalTitle} (\`${report.goalId}\`)`,
    wealthLine,
    pinnedLine,
    `- 诊断汇总：🔴 ${report.summary.red} 项严重 | 🟡 ${report.summary.yellow} 项优化 | 🟢 ${report.summary.green} 项达标 | 待办未完成：${openTodos}`,
    resLine ? `- 抗性：${resLine}` : null,
    historySection,
    dossierSection,
    milestoneSection,
    shoppingSection,
    slotUpgradeSection,
    supplementSection,
    equipmentAuditSection,
    topGaps ? `\n## 关键缺口\n${topGaps}` : '\n当前硬规则无红/黄灯缺口。',
    treeSection
  ]
    .filter(Boolean)
    .join('\n');
}

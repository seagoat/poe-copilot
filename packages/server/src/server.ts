import fs from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  AnnotationStore,
  BuildGoalSpecSchema,
  defaultSortByFromGoalStrategy,
  diagnoseBuild,
  extractXmlTreeSignature,
  formatShortPrice,
  loadGoalsFromDir,
  parseBuildGoalYaml,
  PinnedBenchmarkStore,
  PobSupplementStore,
  saveGoalToDir,
  selectGoalForCharacter,
  TodoStore,
  TreeScanStore,
  type ActiveContext,
  type AppraisalResult,
  type BuildGoalSpec,
  type ContextDriftWarning,
  type CopilotDashboardState,
  type GameId,
  type ItemAnnotation,
  type ItemEvalStatus,
  type PinnedBenchmark,
  type PobCalcSnapshotSummary,
  type PobCharacterSupplement,
  type PobTreeScanCacheEntry,
  type PobTreeScanSortBy,
  type StashLayoutItem,
  type StashLayoutPayload,
  type WealthSummary
} from '@poe-copilot/core';
import type { ServerConfig } from './config.js';
import { getPobCatalog } from './pob-catalog.js';
import { UpstreamMcpHub, UpstreamToolError } from './upstream.js';

export const APP_URI = 'ui://poe-copilot/app.html';
export const APP_MIME = 'text/html;profile=mcp-app';

const RESOURCE_META = {
  ui: {
    prefersBorder: false,
    csp: {
      resourceDomains: ['https://poecdn.game.qq.com', 'https://web.poecdn.com']
    }
  }
};

const PANE_META = {
  ui: { resourceUri: APP_URI },
  'com.google.antigravity/ui': {
    entrypoints: [
      { type: 'aux_pane', title: 'PoE Copilot' },
      { type: 'global', title: 'PoE Copilot' }
    ]
  }
};

const INLINE_META = {
  ui: { resourceUri: APP_URI }
};

const APP_ONLY_META = {
  ui: { visibility: ['app'] }
};

function okResult(summaryText: string, structured: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text: summaryText }],
    structuredContent: structured
  };
}

function errResult(error: unknown) {
  if (error instanceof UpstreamToolError) {
    return {
      isError: true,
      content: [{ type: 'text' as const, text: `[${error.detail.code}] ${error.detail.message}` }],
      structuredContent: { ok: false, error: error.detail }
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [{ type: 'text' as const, text: message }],
    structuredContent: {
      ok: false,
      error: { code: 'UPSTREAM_ERROR', message, retryable: false }
    }
  };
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
  readonly appraisalJobs = new Map<string, AppraisalJobRecord>();
  readonly refreshJobs = new Map<string, RefreshJobRecord>();
  readonly pobExportJobs = new Map<string, PobExportJobRecord>();
  readonly activeContextByGame: Partial<Record<GameId, ActiveContext>> = {};

  constructor(cfg: ServerConfig) {
    this.cfg = cfg;
    this.upstream = new UpstreamMcpHub(cfg);
    this.todos = new TodoStore(cfg.dataDir);
    this.annotations = new AnnotationStore(cfg.dataDir);
    this.pobSupplements = new PobSupplementStore(cfg.dataDir);
    this.treeScans = new TreeScanStore(cfg.dataDir);
    this.pinnedBenchmarks = new PinnedBenchmarkStore(cfg.dataDir);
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
  }): RefreshJobRecord {
    const game: GameId = params.game ?? 'poe1';
    const noStash = Boolean(params.noStash);
    const jobId = `ref-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const record: RefreshJobRecord = {
      jobId,
      game,
      noStash,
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
      .fetchNewSnapshot(game, noStash)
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
        if (game !== 'poe1') {
          throw new Error('PoE2 暂未支持 poe-character-mcp pob_export（契约 C-02 排期中）');
        }
        const exported = await this.upstream.exportCharacterPobXml(params.snapshotId);
        if (!exported.ok || !exported.path) {
          throw new Error('poe-character-mcp pob_export 未返回有效 XML 路径');
        }
        record.xmlPath = exported.path;
        record.translatedPct = exported.translatedPct;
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
    if (game !== 'poe1') return null;
    const found = await this.upstream.findExportedPobXml(snapshotId, meta);
    if (found) return found;
    if (exportIfMissing) {
      const exported = await this.upstream.exportCharacterPobXml(snapshotId);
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

  async buildDashboardState(opts: {
    game?: GameId;
    goalId?: string;
    snapshot?: string;
    includeUpstreamHealth?: boolean;
  } = {}): Promise<CopilotDashboardState> {
    const game: GameId = opts.game ?? 'poe1';
    const goals = this.loadAllGoals();
    const snapshot = await this.upstream.getCharacterSnapshot(game, opts.snapshot);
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
            const scan = await this.upstream.scanPobTree({
              game,
              xmlPath: exportedXmlPath,
              configInputs: pobSupplement?.configInputs,
              customMods: pobSupplement?.customMods,
              maxDist: 4,
              sortBy: defaultSort,
              topK: 10
            });
            treeScan = this.treeScans.save({
              game,
              characterName: snapshot.character.name,
              snapshotId: snapshot.snapshotId,
              characterLevel: snapshot.character.level,
              previousLevel: trigger.previousLevel,
              treeSignature: xmlSig,
              sortBy: defaultSort,
              maxDist: 4,
              triggerReason: trigger.reason,
              scan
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
    const todos = this.todos.reverifyAgainstReport(report, false);
    const wealth: WealthSummary | null = await this.upstream.getWealthSummary(game, snapshot.snapshotId);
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

    const contextWarnings: ContextDriftWarning[] = [];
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
        message: 'poe-trade-mcp 未检测到有效登录凭证（POESESSID），市集搜索与估价可能受限或失败。'
      });
    }
    if (game === 'poe1' && upstream.appraisalMcp.connected) {
      if (upstream.appraisalMcp.snapshotId && upstream.appraisalMcp.snapshotId !== snapshot.snapshotId) {
        contextWarnings.push({
          code: 'APPRAISAL_SNAPSHOT_DRIFT',
          mcp: 'poe-appraisal-mcp',
          severity: 'yellow',
          message: `poe_appraisal 当前读取快照「${upstream.appraisalMcp.snapshotId}」，与主视图快照「${snapshot.snapshotId}」不一致。`,
          expected: snapshot.snapshotId,
          actual: upstream.appraisalMcp.snapshotId
        });
      }
      if (context.league && upstream.appraisalMcp.league && upstream.appraisalMcp.league !== context.league) {
        contextWarnings.push({
          code: 'APPRAISAL_LEAGUE_DRIFT',
          mcp: 'poe-appraisal-mcp',
          severity: 'red',
          message: `poe_appraisal 估价赛季「${upstream.appraisalMcp.league}」与当前角色赛季「${context.league}」不一致，可能导致跨区误估！`,
          expected: context.league,
          actual: upstream.appraisalMcp.league
        });
      }
    }

    return {
      game,
      context,
      contextWarnings,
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
      pinnedBenchmark,
      upstream
    };
  }

  async loadStashLayout(opts: {
    game?: GameId;
    snapshot?: string;
    tab?: string | number;
    includeEmpty?: boolean;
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

function summarizeDashboardForModel(state: CopilotDashboardState): string {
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

  return [
    `# PoE Build Copilot (${state.game.toUpperCase()}) — ${snapshot.character.name} Lv${snapshot.character.level} ${snapshot.character.className}`,
    `- 快照：\`${snapshot.snapshotId}\` | 目标：${report.goalTitle} (\`${report.goalId}\`)`,
    wealthLine,
    pinnedLine,
    `- 诊断汇总：🔴 ${report.summary.red} 项严重 | 🟡 ${report.summary.yellow} 项优化 | 🟢 ${report.summary.green} 项达标 | 待办未完成：${openTodos}`,
    resLine ? `- 抗性：${resLine}` : null,
    supplementSection,
    topGaps ? `\n## 关键缺口\n${topGaps}` : '\n当前硬规则无红/黄灯缺口。',
    treeSection
  ]
    .filter(Boolean)
    .join('\n');
}

const gameEnum = z.enum(['poe1', 'poe2']).optional().describe('Game: poe1 (default) or poe2');

const tradeSearchSchema = {
  game: gameEnum,
  league: z.string().optional().describe('League name (defaults to upstream current league)'),
  name: z.string().optional().describe('Unique item name'),
  type: z.string().optional().describe('Base type name, e.g. 召集法杖'),
  term: z.string().optional().describe('Free text search, e.g. 棱光催化剂'),
  category: z.string().optional().describe('Trade category id'),
  rarity: z.enum(['normal', 'magic', 'rare', 'unique', 'nonunique', 'uniquefoil']).optional(),
  status: z.enum(['securable', 'any', 'online']).optional().describe('Default securable on CN (online returns 0)'),
  stats: z
    .array(
      z.object({
        id: z.string().optional(),
        text: z.string().optional(),
        min: z.number().optional(),
        max: z.number().optional(),
        value: z.number().optional()
      })
    )
    .optional(),
  price: z
    .object({
      min: z.number().optional(),
      max: z.number().optional(),
      currency: z.string().optional()
    })
    .optional(),
  ilvl: z
    .object({
      min: z.number().optional(),
      max: z.number().optional()
    })
    .optional(),
  corrupted: z.boolean().optional(),
  links: z.number().optional(),
  limit: z.number().int().min(1).max(20).optional(),
  cacheMode: z
    .enum(['prefer_cache', 'live', 'cache_only'])
    .optional()
    .describe('Price cache policy: prefer_cache (default 6h), live (force fresh query), cache_only (offline)'),
  maxAgeSec: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Max cache age in seconds (default 21600 = 6h; 0 forces live)')
};

export function createCopilotServer(runtime: CopilotRuntime, version = '0.1.0'): McpServer {
  const server = new McpServer(
    { name: 'poe-copilot', version },
    { capabilities: { tools: {}, resources: {} } }
  );

  // 1. Register MCP App UI resource (with PoE icon CDN CSP allowed)
  server.registerResource(
    'PoE Copilot UI',
    APP_URI,
    {
      title: 'PoE Build Copilot Sidebar App',
      description: 'Interactive PoE1 + PoE2 Build Copilot dashboard (diagnostics, TODOs, 1:1 stash layout, gear appraisal, trade)',
      mimeType: APP_MIME,
      _meta: RESOURCE_META
    },
    async () => ({
      contents: [
        {
          uri: APP_URI,
          mimeType: APP_MIME,
          text: runtime.readUiHtml(),
          _meta: RESOURCE_META
        }
      ]
    })
  );

  // 2. Primary UI Entrypoint (aux_pane + global) — all args optional for {} launch
  server.registerTool(
    'open_copilot',
    {
      title: 'PoE Copilot',
      description:
        'Open the PoE1/PoE2 Build Copilot interactive panel with live character snapshot, hard-rule diagnostics, ' +
        'TODO checklist, upgrade roadmap, trade lookup, and PoE1 item appraisal.',
      inputSchema: {
        game: gameEnum,
        goalId: z.string().optional().describe('Build goal id (auto-selected by character if omitted)'),
        snapshot: z.string().optional().describe('Snapshot id or "latest" (default)')
      },
      _meta: PANE_META
    },
    async (args) => {
      try {
        const state = await runtime.buildDashboardState({
          game: args.game,
          goalId: args.goalId,
          snapshot: args.snapshot,
          includeUpstreamHealth: true
        });
        return okResult(summarizeDashboardForModel(state), state as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // 3. Inline diagnostic tool
  server.registerTool(
    'diagnose_build',
    {
      title: 'Diagnose PoE1/PoE2 build gaps',
      description:
        'Run hard-rule diagnostics comparing a character snapshot (PoE1 or PoE2) against build-goal.yaml. ' +
        'Returns red/yellow/green gaps, resistance status, gem quality audit, and upgrade roadmap.',
      inputSchema: {
        game: gameEnum,
        goalId: z.string().optional(),
        snapshot: z.string().optional()
      },
      _meta: INLINE_META
    },
    async (args) => {
      try {
        const state = await runtime.buildDashboardState({
          game: args.game,
          goalId: args.goalId,
          snapshot: args.snapshot,
          includeUpstreamHealth: false
        });
        return okResult(summarizeDashboardForModel(state), state as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // 3b. Cookie-free browser bookmarklet import (PoE1 — PoBZh-style official page export JSON)
  server.registerTool(
    'import_browser_bundle',
    {
      title: 'Import PoE1 browser bookmarklet export bundle (cookie-free)',
      description:
        'Import a PoE1 character/stash JSON bundle exported via browser bookmarklet (poe1cn-browser-export-*.json) ' +
        'into poe-character-mcp without requiring POESESSID, optionally run pob_export, and refresh diagnostics.',
      inputSchema: {
        path: z.string().min(1).describe('Absolute path to the downloaded browser-export JSON bundle'),
        exportPob: z.boolean().default(true).describe('Automatically run pob_export on the imported snapshot'),
        goalId: z.string().optional()
      }
    },
    async (args) => {
      try {
        const imported = await runtime.upstream.importBrowserBundle(args.path);
        const snapId = typeof imported.snapshotId === 'string' && imported.snapshotId ? imported.snapshotId : undefined;
        if (args.exportPob && snapId) {
          try {
            await runtime.upstream.exportCharacterPobXml(snapId);
          } catch {
            // non-fatal
          }
        }
        const dashboard = await runtime.buildDashboardState({
          game: 'poe1',
          goalId: args.goalId,
          snapshot: snapId,
          includeUpstreamHealth: true
        });
        return okResult(
          `已通过免 Cookie 浏览器导出包导入 PoE1 快照 ${dashboard.snapshot.snapshotId}（角色：${dashboard.snapshot.character.name} Lv${dashboard.snapshot.character.level} / ${dashboard.snapshot.character.league ?? '?'}）。`,
          { imported, dashboard }
        );
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // 4. Trigger online snapshot capture + auto re-verify
  server.registerTool(
    'refresh_snapshot',
    {
      title: 'Capture fresh online snapshot',
      description:
        'Trigger poe-character-mcp fetch_snapshot (PoE1: 40-90s or faster with noStash=true; PoE2 WeGame: ~2-4s), ' +
        'then re-run diagnostics and auto-reverify linked TODO items.',
      inputSchema: {
        game: gameEnum,
        noStash: z.boolean().optional().describe('PoE1 only: skip stash tabs for faster refresh'),
        goalId: z.string().optional(),
        autoCloseResolved: z.boolean().optional().describe('Auto-mark TODOs done if their linked gap turns green')
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const capture = await runtime.upstream.fetchNewSnapshot(game, Boolean(args.noStash));
        const state = await runtime.buildDashboardState({
          game,
          goalId: args.goalId,
          includeUpstreamHealth: false
        });
        if (args.autoCloseResolved) {
          state.todos = runtime.todos.reverifyAgainstReport(state.report, true);
        }
        return okResult(
          `已抓取 ${game.toUpperCase()} 新快照 \`${state.snapshot.snapshotId}\` 并完成复验。\n\n${summarizeDashboardForModel(state)}`,
          { capture, dashboard: state }
        );
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // 5. Goals management
  server.registerTool(
    'list_goals',
    {
      title: 'List build goals',
      description: 'List all available build-goal.yaml specs (bundled + user overrides) for PoE1 and PoE2.',
      inputSchema: {
        game: gameEnum
      }
    },
    async (args) => {
      try {
        const goals = runtime.loadAllGoals().filter((g) => !args.game || g.game === args.game);
        const lines = goals.map(
          (g) => `- \`${g.id}\` [${g.game.toUpperCase()}] ${g.title}（角色：${g.characterName}，策略：${g.strategy.budgetTier}）`
        );
        return okResult(lines.length ? lines.join('\n') : '暂无 build-goal.yaml 配置。', {
          count: goals.length,
          goals
        });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'save_goal',
    {
      title: 'Save or update build-goal.yaml',
      description:
        'Validate and persist a build-goal.yaml (as YAML text or structured JSON) into the user goals directory.',
      inputSchema: {
        yamlText: z.string().optional().describe('Full YAML string for BuildGoalSpec'),
        goal: z.record(z.unknown()).optional().describe('Structured BuildGoalSpec JSON object')
      }
    },
    async (args) => {
      try {
        const spec = args.yamlText
          ? parseBuildGoalYaml(args.yamlText)
          : BuildGoalSpecSchema.parse(args.goal);
        const savedPath = saveGoalToDir(runtime.cfg.userGoalsDir, spec as BuildGoalSpec);
        return okResult(`已保存构筑目标 \`${spec.id}\` 至 ${savedPath}`, {
          ok: true,
          id: spec.id,
          path: savedPath,
          goal: spec
        });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // 6. Structured TODO management
  server.registerTool(
    'manage_todo',
    {
      title: 'Manage snapshot-bound TODOs',
      description: 'List, toggle, add, remove, or re-verify build TODO items bound to snapshot IDs.',
      inputSchema: {
        action: z.enum(['list', 'toggle', 'add', 'remove', 'reverify']),
        game: gameEnum,
        goalId: z.string().optional(),
        id: z.string().optional().describe('TODO item id for toggle/remove'),
        status: z.enum(['open', 'done']).optional(),
        title: z.string().optional().describe('Title for add'),
        detail: z.string().optional(),
        priority: z.enum(['P0', 'P1', 'P2']).optional(),
        category: z.string().optional(),
        gapCode: z.string().optional(),
        autoCloseResolved: z.boolean().optional()
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        if (args.action === 'list') {
          const items = runtime.todos.list(game, args.goalId);
          return okResult(
            items.map((t) => `- [${t.status === 'done' ? 'x' : ' '}] (${t.priority}) ${t.title} [${t.id}]`).join('\n') || '无待办项。',
            { count: items.length, todos: items }
          );
        }
        if (args.action === 'toggle') {
          if (!args.id) throw new Error('toggle 需要提供 id');
          const updated = runtime.todos.toggle(args.id, args.status);
          if (!updated) throw new Error(`未找到待办项：${args.id}`);
          return okResult(`已更新待办「${updated.title}」→ ${updated.status}`, { todo: updated });
        }
        if (args.action === 'add') {
          if (!args.title) throw new Error('add 需要提供 title');
          const snapshot = await runtime.upstream.getCharacterSnapshot(game);
          const goal = selectGoalForCharacter(runtime.loadAllGoals(), game, snapshot.character.name, args.goalId);
          const created = runtime.todos.add({
            game,
            goalId: goal.id,
            title: args.title,
            detail: args.detail,
            priority: args.priority,
            category: args.category,
            gapCode: args.gapCode,
            boundSnapshotId: snapshot.snapshotId
          });
          return okResult(`已新增待办「${created.title}」（绑定快照 ${snapshot.snapshotId}）`, { todo: created });
        }
        if (args.action === 'remove') {
          if (!args.id) throw new Error('remove 需要提供 id');
          const removed = runtime.todos.remove(args.id);
          return okResult(removed ? `已删除待办 ${args.id}` : `未找到待办 ${args.id}`, { removed, id: args.id });
        }
        // reverify
        const state = await runtime.buildDashboardState({
          game,
          goalId: args.goalId,
          includeUpstreamHealth: false
        });
        const todos = runtime.todos.reverifyAgainstReport(state.report, Boolean(args.autoCloseResolved));
        return okResult(`已基于快照 ${state.snapshot.snapshotId} 复验 ${todos.length} 条待办。`, {
          snapshotId: state.snapshot.snapshotId,
          todos
        });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // 7. Serial rate-limited trade search
  server.registerTool(
    'search_trade',
    {
      title: 'Search PoE1/PoE2 trade market (rate-limited)',
      description:
        'Search poe.game.qq.com trade via poe-trade-mcp through a strict single-flight serial queue ' +
        '(shared with poe_appraisal, respecting 3 req / 5s limit). Defaults status="securable" on CN.',
      inputSchema: tradeSearchSchema
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const effectiveLeague = args.league ?? runtime.activeContextByGame[game]?.league ?? undefined;
        const result = await runtime.upstream.searchTrade({ ...args, game, league: effectiveLeague });
        const statText = result.currencyStats
          .map((c) => `${c.currency}: ${c.count}件 (最低 ${c.min} / 中位 ${c.median} / 最高 ${c.max})`)
          .join('；');
        const freshTag = result.freshness
          ? result.freshness.source === 'cache'
            ? `[缓存 · ${Math.max(1, Math.round(result.freshness.ageSec / 60))}分钟前${result.freshness.stale ? ' · 已超期' : ''} · 历史${result.freshness.historyCount}条]`
            : `[实时查询 · 历史${result.freshness.historyCount}条]`
          : '';
        const summary = [
          `市集搜索 [${result.game.toUpperCase()} / ${result.league ?? '?'}] ${freshTag}：共匹配 ${result.total} 条，返回 ${result.returned} 条。`,
          statText ? `分币种行情：${statText}` : '暂无明确标价统计。'
        ].join('\n');
        return okResult(summary, result as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // 8. Item appraisal tools (poe_appraisal — shares serial market lock with trade!)
  server.registerTool(
    'list_appraisable_items',
    {
      title: 'List rare items available for appraisal (PoE1)',
      description:
        'List rare items from local snapshot (equipment or stash) available for market valuation via poe_appraisal. ' +
        'Currently PoE1 only (PoE2 appraisal planned).',
      inputSchema: {
        game: gameEnum,
        scope: z.enum(['equipment', 'stash', 'all']).optional(),
        base: z.string().optional(),
        limit: z.number().int().min(1).max(100).optional()
      }
    },
    async (args) => {
      try {
        const ctx = runtime.activeContextByGame[args.game ?? 'poe1'];
        const res = await runtime.upstream.listAppraisableItems({
          ...args,
          snapshot: ctx?.snapshotId
        });
        const summary = `可估价稀有物品 (${res.scope}, 快照 ${res.snapshotId ?? '?'})：共 ${res.count} 件，返回 ${res.items.length} 件。`;
        return okResult(summary, res as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'appraise_item',
    {
      title: 'Appraise equipped/stash item market value (PoE1)',
      description:
        'Estimate what one of your items is worth using poe_appraisal (stratified base pool + mod price drivers + snipe check). ' +
        'Shares the single-flight market rate-limit lock with search_trade. Currently PoE1 only.',
      inputSchema: {
        game: gameEnum,
        itemKey: z.string().optional(),
        slot: z.string().optional().describe('Equipment slot, e.g. Ring2 / Gloves / Boots / Helm'),
        name: z.string().optional(),
        selection: z.enum(['lift', 'probe']).optional().describe('lift (default, fast) or probe (deep per-mod probe, slower on cold base)'),
        mode: z.enum(['and', 'overlap']).optional(),
        depth: z.number().int().min(1).max(20).optional(),
        poolSize: z.number().int().min(20).max(200).optional(),
        sampleSize: z.number().int().min(1).max(10).optional(),
        refresh: z.boolean().optional()
      }
    },
    async (args) => {
      try {
        const res = await runtime.upstream.appraiseItem(args);
        const annotation = runtime.annotations.recordAppraisal(res, args.itemKey);
        const est = res.estimate;
        const priceHeadline =
          est.price != null ? `${est.price} ${est.currency ?? ''}`.trim() : '无法定阶';
        const label = est.label ? `（${est.label}）` : '';
        const summary = [
          `估价结果：${res.target.name || res.target.baseType || res.target.slot || '目标装备'} → **${priceHeadline}** ${label}`,
          `价格区间：${est.range[0] ?? '?'} ~ ${est.range[1] ?? '?'} ${est.currency ?? ''} | 同档 ${res.comparableCount} 件 / 宽松 ${res.looseCount} 件（池 ${res.pool.count}/${res.pool.total}${res.pool.cached ? ' 缓存命中' : ' 首次建池'}）`,
          annotation ? `已自动同步标注状态：${annotation.status} (${formatShortPrice(annotation.market) ?? priceHeadline})` : null,
          res.effectiveMods.length ? `生效词缀：${res.effectiveMods.join('；')}` : null,
          res.note ? `备注：${res.note}` : null
        ]
          .filter(Boolean)
          .join('\n');
        return okResult(summary, { ...res, annotation } as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // 8b. 1:1 Stash/Bag/Equipment Layout + 4-State Item Annotations
  const evalStatusEnum = z
    .enum(['high_price', 'useful', 'useless', 'unevaluated'])
    .describe('4-state evaluation tag: high_price(高价格) | useful(有用) | useless(无效) | unevaluated(未评估)');

  server.registerTool(
    'get_stash_layout',
    {
      title: 'Get 1:1 stash/bag/equipment layout with evaluation badges',
      description:
        'Fetch 1:1 in-game grid coordinates (x/y/w/h, icons, locationText) from poe-character-mcp stash_map ' +
        'for one stash tab + 12x5 bag + equipment, overlaid with 4-state item evaluation annotations.',
      inputSchema: {
        game: gameEnum,
        snapshot: z.string().optional(),
        tab: z.union([z.string(), z.number()]).optional().describe('Stash tab index or name substring'),
        includeEmpty: z.boolean().optional()
      }
    },
    async (args) => {
      try {
        const layout = await runtime.loadStashLayout(args);
        const tabLabel = layout.activeTab
          ? `仓库页「${layout.activeTab.name ?? `#${layout.activeTab.index}`}」(${layout.activeTab.itemCount} 件)`
          : '无仓库页';
        const ann = layout.counts.annotated;
        const summary = [
          `1:1 布局 [${layout.game.toUpperCase()} / 快照 ${layout.snapshotId}]：${tabLabel}，背包 ${layout.counts.inventoryItems} 件，装备 ${layout.counts.equipment} 件。`,
          `已评估标注汇总：高价格 ${ann.high_price} | 有用 ${ann.useful} | 无效 ${ann.useless}`
        ].join('\n');
        return okResult(summary, layout as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'annotate_item',
    {
      title: 'Annotate an item (high_price / useful / useless / unevaluated)',
      description:
        'Record 4-state evaluation status plus optional build reason or manual market valuation on an itemKey. ' +
        'Immediately reflected on the 1:1 stash/bag/equipment grid.',
      inputSchema: {
        itemKey: z.string().min(1),
        game: gameEnum,
        status: evalStatusEnum,
        reason: z.string().optional().describe('Why this item is useful / craft base / sell candidate'),
        role: z.enum(['core', 'craft_base', 'upgrade_candidate', 'keep_material', 'sell_candidate', 'junk']).optional(),
        goalId: z.string().optional(),
        price: z.number().optional().describe('Optional manual market price'),
        currency: z.string().optional().describe('Optional manual price currency (divine/chaos/...)')
      }
    },
    async (args) => {
      try {
        const now = new Date().toISOString();
        const saved = runtime.annotations.upsert({
          itemKey: args.itemKey,
          game: args.game ?? 'poe1',
          status: args.status as ItemEvalStatus,
          build:
            args.reason !== undefined || args.role !== undefined
              ? {
                  role: args.role,
                  goalId: args.goalId,
                  reason: args.reason ?? '',
                  updatedAt: now
                }
              : undefined,
          market:
            args.price !== undefined
              ? {
                  price: args.price,
                  currency: args.currency ?? 'divine',
                  appraisedAt: now,
                  source: 'manual'
                }
              : undefined
        });
        return okResult(`已标注物品 \`${saved.itemKey.slice(0, 10)}...\` → **${saved.status}**`, {
          annotation: saved
        });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'list_annotations',
    {
      title: 'List evaluated/annotated items',
      description: 'List items annotated as high_price, useful, or useless.',
      inputSchema: {
        game: gameEnum,
        status: evalStatusEnum.optional()
      }
    },
    async (args) => {
      try {
        const items = runtime.annotations.list({
          game: args.game,
          status: args.status as ItemEvalStatus | undefined
        });
        const summary =
          items.length === 0
            ? '暂无已标注物品。'
            : items
                .slice(0, 20)
                .map(
                  (a) =>
                    `- [${a.status}] \`${a.itemKey.slice(0, 10)}\` ${formatShortPrice(a.market) ? `(${formatShortPrice(a.market)})` : ''} ${a.build?.reason ?? ''}`.trim()
                )
                .join('\n');
        return okResult(summary, { count: items.length, annotations: items });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // 9. Upstream status tool
  server.registerTool(
    'upstream_status',
    {
      title: 'Check upstream MCP status',
      description: 'Inspect connectivity & status of poe-character-mcp, poe-trade-mcp, and poe_appraisal + shared market queue.',
      inputSchema: {}
    },
    async () => {
      try {
        const health = await runtime.upstream.getHealthSummary();
        const text = [
          `- poe-character-mcp: ${health.characterMcp.connected ? 'OK' : 'ERR'} (PoE1=${health.characterMcp.poe1Latest ?? 'none'}, PoE2=${health.characterMcp.poe2Latest ?? 'none'})`,
          `- poe-trade-mcp: ${health.tradeMcp.connected ? 'OK' : 'ERR'} (PoE1=${health.tradeMcp.poe1League ?? '?'}, PoE2=${health.tradeMcp.poe2League ?? '?'})`,
          `- poe-appraisal-mcp: ${health.appraisalMcp.connected ? 'OK' : 'ERR'} (PoE1 only, snapshot=${health.appraisalMcp.snapshotId ?? 'none'}, items=${health.appraisalMcp.itemCount ?? 0})`,
          `- pob-calc-mcp: ${health.pobCalcMcp?.connected ? 'OK' : 'ERR'} (PoB1=${health.pobCalcMcp?.poe1Available ? (health.pobCalcMcp.poe1Loaded ?? 'ready') : 'missing'}, PoB2=${health.pobCalcMcp?.poe2Available ? (health.pobCalcMcp.poe2Loaded ?? 'ready') : 'missing'})`
        ].join('\n');
        return okResult(text, health as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // 10. PoB real calculation: sync snapshot XML via character-mcp, item diff, mod sim, and combat supplements
  server.registerTool(
    'sync_pob_calc',
    {
      title: 'Export current snapshot to PoB XML and run real calculation',
      description:
        'Use poe-character-mcp pob_export on the latest (or specified) PoE1 snapshot and immediately calculate exact resistances, EHP, MaxHit, and DPS via pob-calc-mcp with any saved local combat supplements.',
      inputSchema: {
        game: gameEnum,
        snapshot: z.string().optional(),
        goalId: z.string().optional()
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        if (game !== 'poe1') {
          throw new Error('PoE2 暂未支持 poe-character-mcp pob_export（契约 C-02 排期中）');
        }
        const snap = await runtime.upstream.getCharacterSnapshot(game, args.snapshot);
        const xmlPath = await runtime.resolveSnapshotPobXml(game, snap.snapshotId, true, {
          characterName: snap.character.name,
          snapshotGeneratedAt: snap.generatedAt
        });
        if (!xmlPath) {
          throw new Error(`未能从 poe-character-mcp 导出快照 ${snap.snapshotId} 的 PoB XML`);
        }
        const dashboard = await runtime.buildDashboardState({
          game,
          goalId: args.goalId,
          snapshot: snap.snapshotId,
          includeUpstreamHealth: true
        });
        const pm = dashboard.report.pobCalc?.metrics;
        const summary = pm
          ? [
              `[PoB 实算已同步快照 ${snap.snapshotId}] XML=${xmlPath}`,
              `抗性(面板/总计)：火 ${pm.resistances.fire}(${pm.resistances.fireTotal ?? '?'}) / 冰 ${pm.resistances.cold}(${pm.resistances.coldTotal ?? '?'}) / 雷 ${pm.resistances.lightning}(${pm.resistances.lightningTotal ?? '?'}) / 混 ${pm.resistances.chaos}(${pm.resistances.chaosTotal ?? '?'})`,
              `血盾 ${pm.defence.life}/${pm.defence.energyShield} | EHP ${pm.defence.totalEhp.toLocaleString()} | 物承伤 ${pm.defence.physMaxHit.toLocaleString()} | DPS(${pm.primaryDpsSource}) ${pm.primaryDps.toLocaleString()}`
            ].join('\n')
          : `已导出 ${xmlPath}，但 pob-calc-mcp 未返回结果`;
        return okResult(summary, { xmlPath, dashboard });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'manage_pob_supplements',
    {
      title: 'Read or save local PoB combat supplements (spectres, AG, custom mods)',
      description:
        'Persist character-scoped non-API combat assumptions (spectres, Animate Guardian gear, Wicker/Mercenary buffs, PoB Custom Modifiers, and Config tab inputs) locally so snapshot refreshes never overwrite them.',
      inputSchema: {
        action: z.enum(['get', 'save']),
        game: gameEnum,
        characterName: z.string().min(1),
        customMods: z.array(z.string()).optional(),
        configInputs: z.record(z.union([z.boolean(), z.number(), z.string()])).optional(),
        entities: z
          .object({
            spectres: z
              .array(z.union([z.string(), z.object({ id: z.string(), name: z.string().nullable().optional() })]))
              .optional(),
            animateGuardian: z
              .array(
                z.union([
                  z.string(),
                  z.object({
                    slot: z.string(),
                    name: z.string().nullable().optional(),
                    itemText: z.string().nullable().optional()
                  })
                ])
              )
              .optional(),
            graftOrMerc: z
              .array(
                z.union([
                  z.string(),
                  z.object({
                    slot: z.enum(['Head', 'Torso', 'Upper Limb', 'Lower Limb']),
                    name: z.string(),
                    ilvl: z.number().nullable().optional(),
                    modSummary: z.string().nullable().optional(),
                    rawText: z.string().nullable().optional()
                  })
                ])
              )
              .optional(),
            pantheon: z.string().optional()
          })
          .optional()
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        if (args.action === 'get') {
          const upstream = await runtime.upstream.getCharacterSupplement(game, args.characterName);
          const item = upstream ?? runtime.pobSupplements.get(game, args.characterName);
          return okResult(
            item ? JSON.stringify(item, null, 2) : `尚未保存 ${game}:${args.characterName} 的角色补充配置。`,
            { supplement: item, source: upstream ? 'poe-character-mcp' : 'local_fallback' }
          );
        }
        const syncRes = await runtime.upstream.saveCharacterSupplement({
          game,
          characterName: args.characterName,
          customMods: args.customMods,
          configInputs: args.configInputs,
          entities: args.entities
        });
        const saved = runtime.pobSupplements.upsert({
          game,
          characterName: args.characterName,
          customMods: args.customMods,
          configInputs: args.configInputs,
          entities: args.entities
        });
        return okResult(
          `已保存 ${saved.key} 的角色补充配置（${syncRes.ok ? `已写入 poe-character-mcp 侧表${syncRes.file ? `: ${syncRes.file}` : ''}` : `仅本地缓存；character-mcp 写入失败: ${syncRes.error ?? '未知错误'}`}；${saved.customMods.length} 条自定义词缀，${Object.keys(saved.configInputs).length} 项 Config 开关）。`,
          { supplement: saved, syncedUpstream: syncRes.ok, upstreamFile: syncRes.file, upstreamError: syncRes.error }
        );
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'pob_diff_item',
    {
      title: 'Simulate equipping a candidate item in local PoB',
      description:
        'Run exact zero-mutation Path of Building (PoB1/PoB2) calculation via pob-calc-mcp on the current snapshot exported by poe-character-mcp.',
      inputSchema: {
        game: gameEnum,
        snapshot: z.string().optional(),
        xmlPath: z.string().optional(),
        slotName: z.string().optional(),
        itemText: z.string().min(5)
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        let xmlPath = args.xmlPath;
        if (!xmlPath) {
          const snap = await runtime.upstream.getCharacterSnapshot(game, args.snapshot);
          const resolved = await runtime.resolveSnapshotPobXml(game, snap.snapshotId, true, {
            characterName: snap.character.name,
            snapshotGeneratedAt: snap.generatedAt
          });
          if (!resolved) {
            throw new Error(`当前快照 ${snap.snapshotId} 无可用的 poe-character-mcp PoB XML`);
          }
          xmlPath = resolved;
        }
        const res = await runtime.upstream.diffPobItem({
          game,
          xmlPath,
          slotName: args.slotName,
          itemText: args.itemText
        });
        const d = res.delta;
        const summary = [
          `[PoB 替换实算 · ${res.slotName} · ${res.calcMs}ms] ${res.replacedItem?.name ?? '空'} -> ${res.candidateItem.name}`,
          `ΔDPS ${d.primaryDps >= 0 ? '+' : ''}${d.primaryDps} (${d.primaryDpsPct != null ? `${d.primaryDpsPct >= 0 ? '+' : ''}${d.primaryDpsPct}%` : 'n/a'}) | ΔEHP ${d.totalEhp >= 0 ? '+' : ''}${d.totalEhp} | ΔPhysMaxHit ${d.physMaxHit >= 0 ? '+' : ''}${d.physMaxHit} | ΔLife ${d.life >= 0 ? '+' : ''}${d.life}`,
          `替换后抗性：火 ${res.after.resistances.fire} / 冰 ${res.after.resistances.cold} / 雷 ${res.after.resistances.lightning} / 混 ${res.after.resistances.chaos}`
        ].join('\n');
        return okResult(summary, res as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'pob_simulate_mod',
    {
      title: 'Simulate adding/replacing a mod or quality in local PoB',
      description:
        'Run exact local PoB calculation on the current snapshot exported by poe-character-mcp, simulating adding/replacing English mod lines or quality on an equipped slot.',
      inputSchema: {
        game: gameEnum,
        snapshot: z.string().optional(),
        xmlPath: z.string().optional(),
        slotName: z.string().min(1),
        addMods: z.array(z.string()).optional(),
        replaceMods: z.array(z.object({ match: z.string(), with: z.string() })).optional(),
        quality: z.number().int().min(0).max(30).optional()
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        let xmlPath = args.xmlPath;
        if (!xmlPath) {
          const snap = await runtime.upstream.getCharacterSnapshot(game, args.snapshot);
          const resolved = await runtime.resolveSnapshotPobXml(game, snap.snapshotId, true, {
            characterName: snap.character.name,
            snapshotGeneratedAt: snap.generatedAt
          });
          if (!resolved) {
            throw new Error(`当前快照 ${snap.snapshotId} 无可用的 poe-character-mcp PoB XML`);
          }
          xmlPath = resolved;
        }
        const res = await runtime.upstream.simulatePobMod({
          game,
          xmlPath,
          slotName: args.slotName,
          addMods: args.addMods,
          replaceMods: args.replaceMods,
          quality: args.quality
        });
        const d = res.delta;
        const summary = [
          `[PoB 改词实算 · ${res.slotName} · ${res.calcMs}ms] ${res.originalItem.name}`,
          `ΔDPS ${d.primaryDps >= 0 ? '+' : ''}${d.primaryDps} | ΔEHP ${d.totalEhp >= 0 ? '+' : ''}${d.totalEhp} | ΔLife ${d.life >= 0 ? '+' : ''}${d.life} | Δ总抗 火${d.fireResistTotal >= 0 ? '+' : ''}${d.fireResistTotal} 冰${d.coldResistTotal >= 0 ? '+' : ''}${d.coldResistTotal} 雷${d.lightningResistTotal >= 0 ? '+' : ''}${d.lightningResistTotal} 混${d.chaosResistTotal >= 0 ? '+' : ''}${d.chaosResistTotal}`
        ].join('\n');
        return okResult(summary, res as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // -------------------------------------------------------------------------
  // App-only zero-token tools (hidden from model, callable only via app.callServerTool)
  // -------------------------------------------------------------------------
  server.registerTool(
    'app_load_state',
    {
      title: 'App internal state reload',
      description: 'Zero-token dashboard state reload for the MCP App UI.',
      inputSchema: {
        game: gameEnum,
        goalId: z.string().optional(),
        snapshot: z.string().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const state = await runtime.buildDashboardState({
          game: args.game,
          goalId: args.goalId,
          snapshot: args.snapshot,
          includeUpstreamHealth: true
        });
        return okResult('ok', state as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'app_toggle_todo',
    {
      title: 'App toggle TODO',
      description: 'Zero-token TODO checkbox persistence.',
      inputSchema: {
        id: z.string(),
        status: z.enum(['open', 'done']).optional(),
        snapshotId: z.string().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const updated = runtime.todos.toggle(args.id, args.status, args.snapshotId);
        if (!updated) throw new Error(`TODO not found: ${args.id}`);
        return okResult('ok', { todo: updated });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'app_add_todo',
    {
      title: 'App add TODO',
      description: 'Zero-token TODO creation from UI.',
      inputSchema: {
        game: z.enum(['poe1', 'poe2']),
        goalId: z.string(),
        title: z.string().min(1),
        detail: z.string().optional(),
        priority: z.enum(['P0', 'P1', 'P2']).optional(),
        category: z.string().optional(),
        gapCode: z.string().optional(),
        boundSnapshotId: z.string()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const created = runtime.todos.add(args);
        return okResult('ok', { todo: created });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'app_delete_todo',
    {
      title: 'App delete TODO',
      description: 'Zero-token TODO deletion from UI.',
      inputSchema: { id: z.string() },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const removed = runtime.todos.remove(args.id);
        return okResult('ok', { removed, id: args.id });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'app_search_trade',
    {
      title: 'App serial trade search',
      description: 'Zero-token rate-limited trade search triggered from UI.',
      inputSchema: tradeSearchSchema,
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const effectiveLeague = args.league ?? runtime.activeContextByGame[game]?.league ?? undefined;
        const result = await runtime.upstream.searchTrade({ ...args, game, league: effectiveLeague });
        return okResult('ok', result as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'app_list_appraisable',
    {
      title: 'App list appraisable items',
      description: 'Zero-token list of rare equipment/stash items for PoE1 appraisal.',
      inputSchema: {
        game: gameEnum,
        scope: z.enum(['equipment', 'stash', 'all']).optional(),
        base: z.string().optional(),
        limit: z.number().int().min(1).max(100).optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const result = await runtime.upstream.listAppraisableItems(args);
        return okResult('ok', result as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'app_appraise_item',
    {
      title: 'App appraise item',
      description: 'Zero-token item appraisal via poe_appraisal sharing the serial market queue.',
      inputSchema: {
        game: gameEnum,
        itemKey: z.string().optional(),
        slot: z.string().optional(),
        name: z.string().optional(),
        selection: z.enum(['lift', 'probe']).optional(),
        refresh: z.boolean().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const ctx = runtime.activeContextByGame[args.game ?? 'poe1'];
        const result = await runtime.upstream.appraiseItem({
          ...args,
          snapshot: ctx?.snapshotId,
          league: ctx?.league ?? undefined
        });
        const annotation = runtime.annotations.recordAppraisal(result, args.itemKey);
        return okResult('ok', { ...result, annotation } as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'app_start_appraisal',
    {
      title: 'App start async appraisal job',
      description:
        'Start an asynchronous item appraisal job through the shared serial market queue so cold-cache ' +
        'base pools never hit host RPC timeouts (40001). Poll with app_poll_appraisal.',
      inputSchema: {
        game: gameEnum,
        itemKey: z.string().optional(),
        slot: z.string().optional(),
        name: z.string().optional(),
        selection: z.enum(['lift', 'probe']).optional(),
        poolSize: z.number().int().min(20).max(200).optional(),
        refresh: z.boolean().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        if ((args.game ?? 'poe1') === 'poe2') {
          throw new UpstreamToolError({
            code: 'UNSUPPORTED_BY_GAME',
            message: '物品估价 MCP (poe_appraisal) 当前仅支持 PoE1，PoE2 估价后续追加。',
            retryable: false
          });
        }
        const job = runtime.startAppraisalJob(args);
        return okResult('started', {
          jobId: job.jobId,
          status: job.status,
          selection: job.selection,
          elapsedMs: 0
        });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'app_poll_appraisal',
    {
      title: 'App poll async appraisal job',
      description: 'Poll an in-flight appraisal job started by app_start_appraisal.',
      inputSchema: {
        jobId: z.string().min(1)
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      const job = runtime.appraisalJobs.get(args.jobId);
      if (!job) {
        return errResult(new Error(`Appraisal job not found: ${args.jobId}`));
      }
      const elapsedMs = (job.finishedAtMs ?? Date.now()) - job.startedAtMs;
      return okResult(job.status, {
        jobId: job.jobId,
        status: job.status,
        selection: job.selection,
        elapsedMs,
        result: job.result ?? null,
        annotation: job.annotation ?? null,
        error: job.error ?? null
      });
    }
  );

  server.registerTool(
    'app_start_refresh',
    {
      title: 'App start async snapshot refresh',
      description:
        'Start an asynchronous character/stash snapshot fetch so 40-90s PoE1 captures never hit host RPC timeouts (40001). Poll with app_poll_refresh.',
      inputSchema: {
        game: gameEnum,
        noStash: z.boolean().optional(),
        goalId: z.string().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const job = runtime.startRefreshJob(args);
        return okResult('started', {
          jobId: job.jobId,
          game: job.game,
          status: job.status,
          elapsedMs: 0
        });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'app_poll_refresh',
    {
      title: 'App poll async snapshot refresh',
      description: 'Poll an in-flight snapshot refresh job started by app_start_refresh.',
      inputSchema: {
        jobId: z.string().min(1)
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      const job = runtime.refreshJobs.get(args.jobId);
      if (!job) {
        return errResult(new Error(`Refresh job not found: ${args.jobId}`));
      }
      const elapsedMs = (job.finishedAtMs ?? Date.now()) - job.startedAtMs;
      return okResult(job.status, {
        jobId: job.jobId,
        game: job.game,
        status: job.status,
        elapsedMs,
        dashboard: job.dashboard ?? null,
        error: job.error ?? null
      });
    }
  );

  server.registerTool(
    'app_load_stash_layout',
    {
      title: 'App load 1:1 stash/bag/equipment layout',
      description: 'Zero-token 1:1 stash tab + bag + equipment layout with 4-state evaluation annotations.',
      inputSchema: {
        game: gameEnum,
        snapshot: z.string().optional(),
        tab: z.union([z.string(), z.number()]).optional(),
        includeEmpty: z.boolean().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const layout = await runtime.loadStashLayout(args);
        return okResult('ok', layout as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'app_annotate_item',
    {
      title: 'App annotate item 4-state status',
      description: 'Zero-token 4-state item annotation update from the 1:1 layout UI.',
      inputSchema: {
        itemKey: z.string().min(1),
        game: z.enum(['poe1', 'poe2']),
        status: z.enum(['high_price', 'useful', 'useless', 'unevaluated']),
        reason: z.string().optional(),
        role: z.enum(['core', 'craft_base', 'upgrade_candidate', 'keep_material', 'sell_candidate', 'junk']).optional(),
        goalId: z.string().optional(),
        price: z.number().optional(),
        currency: z.string().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const now = new Date().toISOString();
        const saved = runtime.annotations.upsert({
          itemKey: args.itemKey,
          game: args.game,
          status: args.status,
          build:
            args.reason !== undefined || args.role !== undefined
              ? {
                  role: args.role,
                  goalId: args.goalId,
                  reason: args.reason ?? '',
                  updatedAt: now
                }
              : undefined,
          market:
            args.price !== undefined
              ? {
                  price: args.price,
                  currency: args.currency ?? 'divine',
                  appraisedAt: now,
                  source: 'manual'
                }
              : undefined
        });
        return okResult('ok', { annotation: saved });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'pob_scan_tree',
    {
      title: 'Scan nearby passive tree nodes & low-value stubs via PoB (official zh-rCN)',
      description:
        'Run PoB native passive-node power scan around the current allocated path (1-6 pts), returning top nearby Notables/Keystones/Masteries/Jewel Sockets and safe removable dead-end stubs with official Simplified Chinese names (PoeCharm zh-rCN) and exact ΔDPS/ΔEHP/ΔPhysMaxHit/ΔLife.',
      inputSchema: {
        game: gameEnum,
        snapshot: z.string().optional(),
        xmlPath: z.string().optional(),
        maxDist: z.number().int().min(1).max(6).default(4),
        sortBy: z.enum(['balanced', 'dps', 'ehp', 'survival', 'physMaxHit', 'life']).default('survival'),
        topK: z.number().int().min(3).max(25).default(10),
        includeSmall: z.boolean().default(false)
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const snap = await runtime.upstream.getCharacterSnapshot(game, args.snapshot);
        let xmlPath = args.xmlPath;
        if (!xmlPath) {
          const resolved = await runtime.resolveSnapshotPobXml(game, snap.snapshotId, true, {
            characterName: snap.character.name,
            snapshotGeneratedAt: snap.generatedAt
          });
          if (!resolved) {
            throw new Error(`当前快照 ${snap.snapshotId} 无可用的 poe-character-mcp PoB XML`);
          }
          xmlPath = resolved;
        }
        const supp =
          (await runtime.upstream.getCharacterSupplement(game, snap.character.name, snap.snapshotId)) ??
          runtime.pobSupplements.get(game, snap.character.name);
        const scan = await runtime.upstream.scanPobTree({
          game,
          xmlPath,
          configInputs: supp?.configInputs,
          customMods: supp?.customMods,
          maxDist: args.maxDist,
          sortBy: args.sortBy as PobTreeScanSortBy,
          topK: args.topK,
          includeSmall: args.includeSmall
        });
        const xmlSig = extractXmlTreeSignature(xmlPath) ?? scan.treeMeta.treeSignature;
        const cachedEntry = runtime.treeScans.save({
          game,
          characterName: snap.character.name,
          snapshotId: snap.snapshotId,
          characterLevel: snap.character.level,
          treeSignature: xmlSig,
          sortBy: args.sortBy as PobTreeScanSortBy,
          maxDist: args.maxDist,
          triggerReason: 'manual',
          scan
        });
        const lines: string[] = [
          `[PoB ${game.toUpperCase()} 天赋扫描 · ${snap.character.name} Lv${snap.character.level} · ${scan.calcMs}ms] 排序=${scan.sortBy} 步数≤${scan.maxDist} 译名=${scan.translationSource ?? 'en'}`
        ];
        if (scan.topAddNodes.length > 0) {
          lines.push('\n## 附近推荐加点（官方简中）');
          for (const [i, n] of scan.topAddNodes.slice(0, 8).entries()) {
            const pathStr = n.path.map((p) => p.nameCn).join(' → ');
            lines.push(
              `${i + 1}. 【${n.nameCn}】(${n.nameEn} | ${n.points}点 | ${pathStr})：ΔEHP ${n.delta.totalEhp >= 0 ? '+' : ''}${n.delta.totalEhp} (${n.delta.totalEhpPct != null ? `${n.delta.totalEhpPct >= 0 ? '+' : ''}${n.delta.totalEhpPct}%` : '0%'}) | ΔDPS ${n.delta.primaryDpsPct != null ? `${n.delta.primaryDpsPct >= 0 ? '+' : ''}${n.delta.primaryDpsPct}%` : '0%'} | Δ物承伤 ${n.delta.physMaxHit >= 0 ? '+' : ''}${n.delta.physMaxHit} | Δ血量 ${n.delta.life >= 0 ? '+' : ''}${n.delta.life}`
            );
          }
        }
        if (scan.lowValueAllocated.length > 0) {
          lines.push('\n## 可退低效 / 死胡同节点');
          for (const [i, r] of scan.lowValueAllocated.slice(0, 6).entries()) {
            const warn = [r.breaksAttrReq ? '⚠断属性' : null, r.breaksResCap ? '⚠掉抗上限' : null]
              .filter(Boolean)
              .join(' ');
            lines.push(
              `${i + 1}. ${r.isDeadEndStub ? '[死胡同]' : '[叶子点]'} ${r.nodes.map((x) => x.nameCn).join(' + ')} (可退 ${r.refundPoints} 点)${warn ? ` ${warn}` : ''}：ΔEHP ${r.delta.totalEhp} | ΔDPS ${r.delta.primaryDpsPct ?? 0}% | Δ血量 ${r.delta.life}`
            );
          }
        }
        if (scan.utilityMasteries.length > 0) {
          lines.push('\n## 附近机制专精');
          for (const m of scan.utilityMasteries.slice(0, 4)) {
            lines.push(`- ${m.nameCn} (${m.points}点)：${(m.statsCn[0] ?? m.statsEn[0] ?? '').replace(/\n/g, ' / ')}`);
          }
        }
        if (scan.nearbySockets.length > 0) {
          lines.push('\n## 附近未点珠宝槽');
          for (const s of scan.nearbySockets.slice(0, 4)) {
            lines.push(`- ${s.nameCn} (${s.points}点)：${s.path.map((p) => p.nameCn).join(' → ')}`);
          }
        }
        return okResult(lines.join('\n'), cachedEntry as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'app_pob_diff_item',
    {
      title: 'App PoB item diff',
      description: 'Zero-token PoB item hot-swap simulation from UI.',
      inputSchema: {
        game: gameEnum,
        xmlPath: z.string().optional(),
        slotName: z.string().optional(),
        itemText: z.string().min(5)
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const res = await runtime.upstream.diffPobItem({
          game: args.game ?? 'poe1',
          xmlPath: args.xmlPath,
          slotName: args.slotName,
          itemText: args.itemText
        });
        return okResult('ok', res as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'app_pob_simulate_mod',
    {
      title: 'App PoB mod simulation',
      description: 'Zero-token PoB mod addition/replacement simulation from UI.',
      inputSchema: {
        game: gameEnum,
        xmlPath: z.string().optional(),
        slotName: z.string().min(1),
        addMods: z.array(z.string()).optional(),
        replaceMods: z.array(z.object({ match: z.string(), with: z.string() })).optional(),
        quality: z.number().int().min(0).max(30).optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const res = await runtime.upstream.simulatePobMod({
          game: args.game ?? 'poe1',
          xmlPath: args.xmlPath,
          slotName: args.slotName,
          addMods: args.addMods,
          replaceMods: args.replaceMods,
          quality: args.quality
        });
        return okResult('ok', res as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'app_start_pob_export',
    {
      title: 'App start async PoB XML export for current snapshot',
      description: 'Export current PoE1 snapshot via poe-character-mcp pob_export asynchronously and compute PoB metrics.',
      inputSchema: {
        game: gameEnum,
        snapshotId: z.string().min(1),
        goalId: z.string().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const job = runtime.startPobExportJob(args);
        return okResult('started', { jobId: job.jobId, status: job.status, elapsedMs: 0 });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'app_poll_pob_export',
    {
      title: 'App poll async PoB XML export job',
      description: 'Poll an in-flight pob_export job started by app_start_pob_export.',
      inputSchema: { jobId: z.string().min(1) },
      _meta: APP_ONLY_META
    },
    async (args) => {
      const job = runtime.pobExportJobs.get(args.jobId);
      if (!job) return errResult(new Error(`PoB export job not found: ${args.jobId}`));
      return okResult(job.status, {
        jobId: job.jobId,
        status: job.status,
        elapsedMs: (job.finishedAtMs ?? Date.now()) - job.startedAtMs,
        xmlPath: job.xmlPath ?? null,
        translatedPct: job.translatedPct ?? null,
        dashboard: job.dashboard ?? null,
        error: job.error ?? null
      });
    }
  );

  server.registerTool(
    'app_save_pob_supplement',
    {
      title: 'App save local PoB combat supplements and recalculate',
      description: 'Save per-character local combat assumptions (spectres/AG/customMods/configInputs) and return updated dashboard.',
      inputSchema: {
        game: z.enum(['poe1', 'poe2']),
        characterName: z.string().min(1),
        snapshotId: z.string().optional(),
        goalId: z.string().optional(),
        customMods: z.array(z.string()).optional(),
        configInputs: z.record(z.union([z.boolean(), z.number(), z.string()])).optional(),
        entities: z
          .object({
            spectres: z
              .array(z.union([z.string(), z.object({ id: z.string(), name: z.string().nullable().optional() })]))
              .optional(),
            animateGuardian: z
              .array(
                z.union([
                  z.string(),
                  z.object({
                    slot: z.string(),
                    name: z.string().nullable().optional(),
                    itemText: z.string().nullable().optional()
                  })
                ])
              )
              .optional(),
            graftOrMerc: z
              .array(
                z.union([
                  z.string(),
                  z.object({
                    slot: z.enum(['Head', 'Torso', 'Upper Limb', 'Lower Limb']),
                    name: z.string(),
                    ilvl: z.number().nullable().optional(),
                    modSummary: z.string().nullable().optional(),
                    rawText: z.string().nullable().optional()
                  })
                ])
              )
              .optional(),
            pantheon: z.string().optional()
          })
          .optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const syncRes = await runtime.upstream.saveCharacterSupplement({
          game: args.game,
          characterName: args.characterName,
          snapshot: args.snapshotId,
          customMods: args.customMods,
          configInputs: args.configInputs,
          entities: args.entities
        });
        const saved = runtime.pobSupplements.upsert({
          game: args.game,
          characterName: args.characterName,
          customMods: args.customMods,
          configInputs: args.configInputs,
          entities: args.entities
        });
        const dashboard = await runtime.buildDashboardState({
          game: args.game,
          goalId: args.goalId,
          snapshot: args.snapshotId,
          includeUpstreamHealth: true
        });
        return okResult('ok', {
          supplement: saved,
          syncedUpstream: syncRes.ok,
          upstreamFile: syncRes.file,
          upstreamError: syncRes.error,
          dashboard
        });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'app_pob_scan_tree',
    {
      title: 'App PoB passive tree optimization scan',
      description: 'Zero-token PoB passive tree node-power scan from UI with official zh-rCN translations.',
      inputSchema: {
        game: gameEnum,
        snapshotId: z.string().optional(),
        xmlPath: z.string().optional(),
        maxDist: z.number().int().min(1).max(6).optional(),
        sortBy: z.enum(['balanced', 'dps', 'ehp', 'survival', 'physMaxHit', 'life']).optional(),
        topK: z.number().int().min(3).max(25).optional(),
        includeSmall: z.boolean().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const snap = await runtime.upstream.getCharacterSnapshot(game, args.snapshotId);
        let xmlPath = args.xmlPath;
        if (!xmlPath) {
          const resolved = await runtime.resolveSnapshotPobXml(game, snap.snapshotId, false, {
            characterName: snap.character.name,
            snapshotGeneratedAt: snap.generatedAt
          });
          if (!resolved) {
            throw new Error(`当前快照 ${snap.snapshotId} 尚未导出 PoB XML，请先点「生成当前快照 PoB 实算」`);
          }
          xmlPath = resolved;
        }
        const supp =
          (await runtime.upstream.getCharacterSupplement(game, snap.character.name, snap.snapshotId)) ??
          runtime.pobSupplements.get(game, snap.character.name);
        const maxDist = args.maxDist ?? 4;
        const sortBy = (args.sortBy ?? 'survival') as PobTreeScanSortBy;
        const scan = await runtime.upstream.scanPobTree({
          game,
          xmlPath,
          configInputs: supp?.configInputs,
          customMods: supp?.customMods,
          maxDist,
          sortBy,
          topK: args.topK ?? 10,
          includeSmall: Boolean(args.includeSmall)
        });
        const xmlSig = extractXmlTreeSignature(xmlPath) ?? scan.treeMeta.treeSignature;
        const entry = runtime.treeScans.save({
          game,
          characterName: snap.character.name,
          snapshotId: snap.snapshotId,
          characterLevel: snap.character.level,
          treeSignature: xmlSig,
          sortBy,
          maxDist,
          triggerReason: 'manual',
          scan
        });
        return okResult('ok', entry as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'app_get_pob_catalog',
    {
      title: 'App get verified PoB Spectre & Animate Guardian catalog',
      description: 'Zero-token lookup of PoB1 verified Spectre IDs (parsed from Data/Spectres.lua), AG unique presets with full itemText, and Chinese quick-mod simulation templates.',
      inputSchema: {
        query: z.string().optional(),
        limit: z.number().int().min(10).max(200).optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const catalog = getPobCatalog(args.query, args.limit ?? 60);
        return okResult('ok', catalog as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // ---- Phase 3: Meta Benchmark (poe-ninja-mcp 5th upstream) ----
  const tierEnum = z.enum(['leveling', 'early', 'mid', 'late', 'endgame', 'ag', 'other']);

  server.registerTool(
    'meta_overview',
    {
      title: 'Fetch poe.ninja public meta overview',
      description:
        'Query poe-ninja-mcp for live PoE1/PoE2 SC/HC/SSF ascendancy and main-skill popularity & trends from poe.ninja public JSON endpoints.',
      inputSchema: {
        game: gameEnum,
        league: z.string().optional(),
        ascendancy: z.string().optional(),
        includeHardcoreAndSsf: z.boolean().optional(),
        forceRefresh: z.boolean().optional()
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const overviews = await runtime.upstream.getNinjaMetaOverview({
          game,
          league: args.league,
          ascendancy: args.ascendancy,
          includeHardcoreAndSsf: args.includeHardcoreAndSsf ?? true,
          forceRefresh: args.forceRefresh
        });
        const text = overviews
          .map(
            (o) =>
              `[${o.leagueName} · ${o.totalBuilds}人] ${o.statistics
                .slice(0, 5)
                .map((s) => `${s.ascendancy}${s.skill ? `/${s.skill}` : ''} ${s.percentage}%`)
                .join(' | ')}`
          )
          .join('\n');
        return okResult(text || '未找到对应大盘数据', { game, overviews });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'benchmark_import',
    {
      title: 'Import reference PoB benchmark build',
      description:
        'Import an authoritative reference build into poe-ninja-mcp from a local multi-stage PoB XML (e.g. sleepycat.xml), a pobb.in URL, a raw PoB export code, or browser-exported JSON.',
      inputSchema: {
        game: gameEnum,
        xmlPath: z.string().optional(),
        pobbInUrl: z.string().optional(),
        pobCode: z.string().optional(),
        browserBundleJson: z.string().optional(),
        title: z.string().optional(),
        tags: z.array(z.string()).optional(),
        notes: z.string().optional()
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const imported = await runtime.upstream.importBenchmark({
          game,
          xmlPath: args.xmlPath,
          pobbInUrl: args.pobbInUrl,
          pobCode: args.pobCode,
          browserBundleJson: args.browserBundleJson,
          title: args.title,
          tags: args.tags,
          notes: args.notes
        });
        const first = imported[0];
        return okResult(
          first
            ? `已导入 ${imported.length} 份参考标杆：${first.title}（${first.ascendancyName} · ${first.mainSkillName ?? '?'}，${first.stages.length} 阶段）`
            : '未导入任何标杆',
          { imported }
        );
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'benchmark_diff',
    {
      title: '4-dimension structured diff against reference benchmark',
      description:
        'Compare the active character PoB XML against a saved reference benchmark (gear slots, 6L skills & auras, passive tree with official CN names, spectres).',
      inputSchema: {
        game: gameEnum,
        snapshot: z.string().optional(),
        playerXmlPath: z.string().optional(),
        benchmarkId: z.string().min(1),
        itemSetId: z.string().optional(),
        skillSetId: z.string().optional(),
        treeSpecIndex: z.number().int().min(1).optional(),
        tier: tierEnum.optional(),
        excludeMageblood: z.boolean().optional()
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        let xmlPath = args.playerXmlPath;
        if (!xmlPath) {
          const snap = await runtime.upstream.getCharacterSnapshot(game, args.snapshot);
          const resolved = await runtime.resolveSnapshotPobXml(game, snap.snapshotId, false, {
            characterName: snap.character.name,
            snapshotGeneratedAt: snap.generatedAt
          });
          if (!resolved) {
            throw new Error(`当前快照 ${snap.snapshotId} 尚未导出 PoB XML，请先运行 sync_pob_calc`);
          }
          xmlPath = resolved;
        }
        const diff = await runtime.upstream.diffBenchmark({
          game,
          playerXmlPath: xmlPath,
          benchmarkId: args.benchmarkId,
          itemSetId: args.itemSetId,
          skillSetId: args.skillSetId,
          treeSpecIndex: args.treeSpecIndex,
          tier: args.tier,
          excludeMageblood: args.excludeMageblood
        });
        return okResult(
          [`[四维对标] ${diff.player.ascendancyName} Lv${diff.player.level} vs ${diff.benchmark.title} (${diff.benchmark.itemSetTitle})`, ...diff.highlights.map((h) => `• ${h}`)].join('\n'),
          { diff }
        );
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'app_meta_overview',
    {
      title: 'App fetch poe.ninja public meta overview',
      description: 'Zero-token UI lookup of poe.ninja SC/HC/SSF meta overviews.',
      inputSchema: {
        game: gameEnum,
        league: z.string().optional(),
        ascendancy: z.string().optional(),
        forceRefresh: z.boolean().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const overviews = await runtime.upstream.getNinjaMetaOverview({
          game: args.game ?? 'poe1',
          league: args.league,
          ascendancy: args.ascendancy,
          includeHardcoreAndSsf: true,
          forceRefresh: args.forceRefresh
        });
        return okResult('ok', { overviews });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'app_benchmark_list',
    {
      title: 'App list reference benchmarks',
      description: 'Zero-token UI list of imported reference benchmarks.',
      inputSchema: {
        game: z.enum(['poe1', 'poe2']).optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const benchmarks = await runtime.upstream.listBenchmarks(args.game);
        return okResult('ok', { benchmarks });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'app_benchmark_import',
    {
      title: 'App import reference benchmark',
      description: 'Zero-token UI import of a reference benchmark from xmlPath / pobbInUrl / pobCode.',
      inputSchema: {
        game: gameEnum,
        xmlPath: z.string().optional(),
        pobbInUrl: z.string().optional(),
        pobCode: z.string().optional(),
        title: z.string().optional(),
        tags: z.array(z.string()).optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const imported = await runtime.upstream.importBenchmark({
          game: args.game ?? 'poe1',
          xmlPath: args.xmlPath,
          pobbInUrl: args.pobbInUrl,
          pobCode: args.pobCode,
          title: args.title,
          tags: args.tags
        });
        const benchmarks = await runtime.upstream.listBenchmarks(args.game ?? 'poe1');
        return okResult('ok', { imported, benchmarks });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'app_benchmark_diff',
    {
      title: 'App run 4-dimension benchmark diff',
      description: 'Zero-token UI 4-dimension diff between current snapshot PoB XML and a reference benchmark stage.',
      inputSchema: {
        game: gameEnum,
        playerXmlPath: z.string().optional(),
        snapshotId: z.string().optional(),
        benchmarkId: z.string().min(1),
        itemSetId: z.string().optional(),
        tier: tierEnum.optional(),
        excludeMageblood: z.boolean().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        let xmlPath = args.playerXmlPath;
        if (!xmlPath) {
          const snap = await runtime.upstream.getCharacterSnapshot(game, args.snapshotId);
          const resolved = await runtime.resolveSnapshotPobXml(game, snap.snapshotId, false, {
            characterName: snap.character.name,
            snapshotGeneratedAt: snap.generatedAt
          });
          if (!resolved) {
            throw new Error(`当前快照 ${snap.snapshotId} 尚未导出 PoB XML，请先在「缺口诊断」点生成 PoB 实算`);
          }
          xmlPath = resolved;
        }
        const diff = await runtime.upstream.diffBenchmark({
          game,
          playerXmlPath: xmlPath,
          benchmarkId: args.benchmarkId,
          itemSetId: args.itemSetId,
          tier: args.tier,
          excludeMageblood: args.excludeMageblood
        });
        return okResult('ok', { diff });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'benchmark_discover',
    {
      title: 'Discover live top-creator builds & pobb.in links online',
      description:
        'Search online community guides (poebuilds.cc + live pobb.in /raw) for the current ascendancy & skill, optionally auto-importing Top N builds directly into the benchmark library.',
      inputSchema: {
        game: gameEnum,
        ascendancy: z.string().optional(),
        skillQuery: z.string().optional(),
        onlyWithPobbIn: z.boolean().optional(),
        limit: z.number().int().min(1).max(30).optional(),
        autoImportTop: z.number().int().min(0).max(5).optional(),
        forceRefresh: z.boolean().optional()
      }
    },
    async (args) => {
      try {
        const res = await runtime.upstream.discoverBenchmarks({
          game: args.game ?? 'poe1',
          ascendancy: args.ascendancy,
          skillQuery: args.skillQuery,
          onlyWithPobbIn: args.onlyWithPobbIn ?? true,
          limit: args.limit ?? 12,
          autoImportTop: args.autoImportTop ?? 0,
          forceRefresh: args.forceRefresh
        });
        const lines = res.guides
          .slice(0, 8)
          .map(
            (g, i) =>
              `${i + 1}. [${g.version ?? '?'}] ${g.author ?? '?'} (${g.popularity ?? '?'}) — ${g.title} ${g.pobbInUrl ? `| ${g.pobbInUrl}` : ''}`
          );
        return okResult(
          [`在线发现 ${res.guides.length} 条大佬 BD${res.imported.length ? `，已自动拉取入库 ${res.imported.length} 份` : ''}`, ...lines].join('\n'),
          res as unknown as Record<string, unknown>
        );
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'benchmark_refresh',
    {
      title: 'Check and refresh online pobb.in benchmarks',
      description:
        'Re-fetch live /raw payloads for saved pobb.in benchmarks, compare contentHash, and update local cached builds automatically when authors publish updates.',
      inputSchema: {
        game: z.enum(['poe1', 'poe2']).optional(),
        benchmarkId: z.string().optional()
      }
    },
    async (args) => {
      try {
        const res = await runtime.upstream.refreshBenchmarks({
          game: args.game,
          benchmarkId: args.benchmarkId
        });
        return okResult(
          `在线刷新完成（检查 ${res.checked} 份 pobb.in）：有更新 ${res.updated.length} / 已是最新 ${res.unchanged.length} / 失败 ${res.failed.length}`,
          res as unknown as Record<string, unknown>
        );
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'app_benchmark_discover',
    {
      title: 'App discover live community builds & pobb.in links',
      description: 'Zero-token UI live discovery of top creator pobb.in builds.',
      inputSchema: {
        game: gameEnum,
        ascendancy: z.string().optional(),
        skillQuery: z.string().optional(),
        autoImportTop: z.number().int().min(0).max(5).optional(),
        forceRefresh: z.boolean().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const res = await runtime.upstream.discoverBenchmarks({
          game: args.game ?? 'poe1',
          ascendancy: args.ascendancy,
          skillQuery: args.skillQuery,
          onlyWithPobbIn: true,
          limit: 12,
          autoImportTop: args.autoImportTop ?? 0,
          forceRefresh: args.forceRefresh
        });
        const benchmarks = await runtime.upstream.listBenchmarks(args.game ?? 'poe1');
        return okResult('ok', { ...res, benchmarks });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'app_benchmark_refresh',
    {
      title: 'App refresh online pobb.in benchmarks',
      description: 'Zero-token UI check & sync for online pobb.in benchmark updates.',
      inputSchema: {
        game: z.enum(['poe1', 'poe2']).optional(),
        benchmarkId: z.string().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const res = await runtime.upstream.refreshBenchmarks({
          game: args.game,
          benchmarkId: args.benchmarkId
        });
        const benchmarks = await runtime.upstream.listBenchmarks(args.game);
        return okResult('ok', { ...res, benchmarks });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  // 26. Liquid wealth & personal market stall (C-13 / C-14) + pinned benchmark decision
  server.registerTool(
    'get_wealth',
    {
      title: 'Get liquid currency wealth (unbound vs bound)',
      description:
        'Compute exact tradable unbound Divine/Chaos/currency counts separated from lockedToAccount bound currency ' +
        'from the newest stash-bearing PoE1 local snapshot (zero network calls).',
      inputSchema: {
        game: gameEnum,
        snapshot: z.string().optional().describe('Optional snapshot ID; defaults to latest with stash fallback')
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const wealth = await runtime.upstream.getWealthSummary(game, args.snapshot);
        if (!wealth) {
          return okResult('当前游戏或快照暂不支持自动身家统计（目前仅 PoE1 仓库快照支持）。', { wealth: null });
        }
        const u = wealth.liquidUnbound;
        const b = wealth.accountBound;
        const summary = [
          `流动身家（非绑定可交易 · 快照 ${wealth.snapshotId}${wealth.fallbackUsed ? ' 自动回退含仓快照' : ''}）：`,
          `- 神圣石 ${u.divine}D | 混沌石 ${u.chaos}C | 崇高 ${u.exalted} | 剥离 ${u.annul} | 棱光催化剂 ${u.prismaticCatalyst} | GCP ${u.gcp}`,
          b.divine || b.chaos ? `- 账号绑定不可交易：神圣石 ${b.divine}D | 混沌石 ${b.chaos}C` : '- 无账号绑定神圣/混沌石',
          `- 仓库待售标价物品数：${wealth.pricedStashCount} 件`
        ].join('\n');
        return okResult(summary, { wealth });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'my_market',
    {
      title: 'Inspect personal market stall listings & completed sales',
      description:
        'Query your active Tencent CN PoE market stall listings, stagnant items (>48h), recent completed sales, ' +
        'and sales occurring after your latest stash snapshot (possibly unclaimed revenue). Disk-cached with freshness.',
      inputSchema: {
        game: gameEnum,
        league: z.string().optional(),
        accountName: z.string().optional().describe('Defaults to active character accountName (e.g. 布萊恩#5012)'),
        mode: z.enum(['both', 'listings', 'history']).optional(),
        limit: z.number().int().min(1).max(40).optional(),
        stagnantHours: z.number().int().min(1).max(720).optional(),
        cacheMode: z.enum(['prefer_cache', 'live', 'cache_only']).optional(),
        maxAgeSec: z.number().int().min(0).optional()
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const ctx = runtime.activeContextByGame[game];
        const snap = ctx ? null : await runtime.upstream.getCharacterSnapshot(game);
        const wealth = await runtime.upstream.getWealthSummary(game, ctx?.snapshotId ?? snap?.snapshotId);
        const accountName = args.accountName ?? ctx?.accountName ?? snap?.accountName ?? undefined;
        const league = args.league ?? ctx?.league ?? snap?.character.league ?? undefined;
        const payload = await runtime.upstream.getMyMarket({
          game,
          league,
          accountName,
          mode: args.mode ?? 'both',
          limit: args.limit ?? 20,
          stagnantHours: args.stagnantHours ?? 48,
          sinceTimestamp: wealth?.generatedAt ?? snap?.generatedAt ?? null,
          cacheMode: args.cacheMode,
          maxAgeSec: args.maxAgeSec
        });
        const fmtTotals = (arr?: Array<{ currencyText: string | null; currency: string; total: number; count: number }>) =>
          (arr ?? []).map((t) => `${t.total} ${t.currencyText ?? t.currency} (${t.count}笔)`).join(' / ') || '无';
        const lines = [
          `个人市集 [${payload.league ?? '?'}]（账号 ${payload.accountName ?? '当前登录'} · ${payload.freshness?.source === 'cache' ? `缓存 ${Math.max(1, Math.round((payload.freshness.ageSec || 0) / 60))}分钟前` : '实时'}）：`,
          payload.listings
            ? `- 活跃摊位：共 ${payload.listings.total} 件（展示前 ${payload.listings.returned} 件；滞销≥${payload.listings.stagnantHours}h：${payload.listings.stagnantCount} 件；标价合计：${fmtTotals(payload.listings.listingsByCurrency)}）`
            : null,
          payload.history
            ? `- 成交记录（官方近 ${payload.history.totalRecorded} 笔）：近24h ${fmtTotals(payload.history.last24hByCurrency)} | 近7天 ${fmtTotals(payload.history.last7dByCurrency)}`
            : null,
          payload.history?.salesSinceSnapshotCount
            ? `- ⚠ 最近仓库快照之后新增成交 ${payload.history.salesSinceSnapshotCount} 笔（可能尚未取回入库）：${fmtTotals(payload.history.possiblyUnclaimedByCurrency)}`
            : null
        ].filter(Boolean);
        return okResult(lines.join('\n'), payload as unknown as Record<string, unknown>);
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'app_my_market',
    {
      title: 'App inspect personal market stall & sales history',
      description: 'Zero-token UI lookup for active stall listings and recent completed sales.',
      inputSchema: {
        game: gameEnum,
        league: z.string().optional(),
        accountName: z.string().optional(),
        mode: z.enum(['both', 'listings', 'history']).optional(),
        limit: z.number().int().min(1).max(40).optional(),
        stagnantHours: z.number().int().min(1).max(720).optional(),
        cacheMode: z.enum(['prefer_cache', 'live', 'cache_only']).optional(),
        maxAgeSec: z.number().int().min(0).optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const ctx = runtime.activeContextByGame[game];
        const wealth = await runtime.upstream.getWealthSummary(game, ctx?.snapshotId);
        const payload = await runtime.upstream.getMyMarket({
          game,
          league: args.league ?? ctx?.league ?? undefined,
          accountName: args.accountName ?? ctx?.accountName ?? undefined,
          mode: args.mode ?? 'both',
          limit: args.limit ?? 20,
          stagnantHours: args.stagnantHours ?? 48,
          sinceTimestamp: wealth?.generatedAt ?? null,
          cacheMode: args.cacheMode ?? 'prefer_cache',
          maxAgeSec: args.maxAgeSec ?? 900
        });
        return okResult('ok', { myMarket: payload });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  server.registerTool(
    'app_pin_benchmark',
    {
      title: 'App pin or unpin primary benchmark route',
      description: 'Zero-token UI persistence for pinning the chosen primary reference benchmark for the active character.',
      inputSchema: {
        action: z.enum(['pin', 'unpin']),
        game: gameEnum,
        characterName: z.string().optional(),
        benchmarkId: z.string().optional(),
        benchmarkTitle: z.string().optional(),
        itemSetId: z.string().optional(),
        itemSetTitle: z.string().optional(),
        tier: tierEnum.optional(),
        reason: z.string().optional()
      },
      _meta: APP_ONLY_META
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const charName = args.characterName ?? runtime.activeContextByGame[game]?.characterName;
        if (!charName) throw new Error('缺少 characterName，无法绑定主参考路线');
        if (args.action === 'unpin') {
          runtime.pinnedBenchmarks.unpin(game, charName);
          return okResult('ok', { pinnedBenchmark: null });
        }
        if (!args.benchmarkId || !args.benchmarkTitle) {
          throw new Error('pin 需要 benchmarkId 与 benchmarkTitle');
        }
        const pinned = runtime.pinnedBenchmarks.pin({
          game,
          characterName: charName,
          benchmarkId: args.benchmarkId,
          benchmarkTitle: args.benchmarkTitle,
          itemSetId: args.itemSetId ?? null,
          itemSetTitle: args.itemSetTitle ?? null,
          tier: args.tier ?? null,
          reason: args.reason ?? null
        });
        return okResult('ok', { pinnedBenchmark: pinned });
      } catch (error) {
        return errResult(error);
      }
    }
  );

  return server;
}

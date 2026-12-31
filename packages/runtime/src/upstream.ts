import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  cleanPoeMarkup,
  extractMcpPayload,
  normalizeAppraisalResult,
  normalizeCharacterSnapshot,
  normalizeTradeSearchResult,
  type AppraisalCandidate,
  type AppraisalResult,
  type AvailableCharacterSummary,
  type BenchmarkDiffReport,
  type BenchmarkSummary,
  type BenchmarkTier,
  type CharacterSnapshot,
  type DiscoveredBuildGuide,
  type GameId,
  type MyMarketPayload,
  type NinjaLeagueMetaOverview,
  type PobAgGearEntry,
  type PobBundleDiffResult,
  type PobCalcSnapshotSummary,
  type PobCharacterSupplement,
  type PobGemSimulateResult,
  type PobItemDiffResult,
  type PobModSimulateResult,
  type PobSpectreEntry,
  type PobTreeScanResult,
  type PobTreeScanSortBy,
  type PobVisceraEntry,
  type PobVisceraSlot,
  type StashLayoutItem,
  type StashLayoutPayload,
  type StashTabGrid,
  type StashTabMeta,
  type TradeCacheMode,
  type TradeQueryHint,
  type TradeSearchResult,
  type UpstreamErrorDetail,
  type UpstreamHealthSummary,
  type WealthSummary,
  type PassiveTreeMapPayload,
} from '@poe-copilot/core';
import type { ServerConfig } from './config.js';
import { SerialMarketQueue } from './rate-limit.js';
import {
  loadPoe2StashCache,
  mergePoe2ReaderResultIntoCache,
  readPoe2Items,
  savePoe2StashCache,
  sortPoe2CachedPages,
  type Poe2ReaderItem,
  type Poe2ReaderResult,
  type Poe2StashScanMode,
  type ReadPoe2ItemsOpts
} from './poe2-reader.js';

export class UpstreamToolError extends Error {
  readonly detail: UpstreamErrorDetail;

  constructor(detail: UpstreamErrorDetail) {
    super(`[${detail.code}] ${detail.message}`);
    this.name = 'UpstreamToolError';
    this.detail = detail;
  }
}

interface ManagedUpstream {
  name: string;
  entryPath: string;
  client: Client | null;
  transport: StdioClientTransport | null;
  connecting: Promise<Client> | null;
}

function buildChildEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === 'string') env[k] = v;
  }
  return env;
}

export class UpstreamMcpHub {
  private readonly cfg: ServerConfig;
  readonly marketQueue: SerialMarketQueue;
  private readonly character: ManagedUpstream;
  private readonly trade: ManagedUpstream;
  private readonly appraisal: ManagedUpstream;
  private readonly pobCalc: ManagedUpstream;
  private readonly ninja: ManagedUpstream;
  private readonly exportedXmlBySnapshot = new Map<string, string>();

  constructor(cfg: ServerConfig) {
    this.cfg = cfg;
    this.marketQueue = new SerialMarketQueue(cfg.tradeMinIntervalMs);
    this.character = {
      name: 'poe-character-mcp',
      entryPath: cfg.characterMcpEntry,
      client: null,
      transport: null,
      connecting: null
    };
    this.trade = {
      name: 'poe-trade-mcp',
      entryPath: cfg.tradeMcpEntry,
      client: null,
      transport: null,
      connecting: null
    };
    this.appraisal = {
      name: 'poe-appraisal-mcp',
      entryPath: cfg.appraisalMcpEntry,
      client: null,
      transport: null,
      connecting: null
    };
    this.pobCalc = {
      name: 'pob-calc-mcp',
      entryPath: cfg.pobCalcMcpEntry,
      client: null,
      transport: null,
      connecting: null
    };
    this.ninja = {
      name: 'poe-ninja-mcp',
      entryPath: cfg.ninjaMcpEntry,
      client: null,
      transport: null,
      connecting: null
    };
  }

  private async ensureConnected(slot: ManagedUpstream): Promise<Client> {
    if (slot.client) return slot.client;
    if (slot.connecting) return slot.connecting;

    slot.connecting = (async () => {
      if (!fs.existsSync(slot.entryPath)) {
        throw new UpstreamToolError({
          code: 'UPSTREAM_UNAVAILABLE',
          message: `Upstream entry script not found: ${slot.entryPath}`,
          retryable: false
        });
      }

      const transport = new StdioClientTransport({
        command: this.cfg.nodeExecutable,
        args: ['--no-warnings', slot.entryPath],
        cwd: path.dirname(slot.entryPath),
        env: buildChildEnv(),
        stderr: 'pipe'
      });

      const client = new Client(
        { name: 'poe-copilot-orchestrator', version: '0.1.0' },
        { capabilities: {} }
      );

      transport.onclose = () => {
        if (slot.transport === transport) {
          slot.client = null;
          slot.transport = null;
        }
      };

      await client.connect(transport);
      slot.client = client;
      slot.transport = transport;
      return client;
    })();

    try {
      return await slot.connecting;
    } finally {
      slot.connecting = null;
    }
  }

  private async callRaw<T = Record<string, unknown>>(
    slot: ManagedUpstream,
    toolName: string,
    args: Record<string, unknown> = {},
    timeoutMs?: number
  ): Promise<T> {
    const client = await this.ensureConnected(slot);
    const rawResult = await client.callTool(
      { name: toolName, arguments: args },
      undefined,
      { timeout: timeoutMs ?? this.cfg.upstreamTimeoutMs }
    );
    const extracted = extractMcpPayload<T>(rawResult as Parameters<typeof extractMcpPayload>[0]);
    if (!extracted.ok || extracted.data === undefined) {
      const err = extracted.error ?? {
        code: 'UPSTREAM_ERROR',
        message: `${slot.name}.${toolName} failed`,
        retryable: false
      };
      if (err.code === 'RATE_LIMITED') {
        this.marketQueue.recordCooldown(err.retryAfterMs ?? 5000, err.message);
      }
      throw new UpstreamToolError(err);
    }
    return extracted.data;
  }

  async listCharacters(game: GameId): Promise<AvailableCharacterSummary[]> {
    try {
      const raw = await this.callRaw<Record<string, unknown>>(
        this.character,
        'characters_list',
        { game },
        15000
      );
      const list = Array.isArray(raw.characters) ? (raw.characters as Array<Record<string, unknown>>) : [];
      const fallbackAccount = typeof raw.accountName === 'string' ? raw.accountName : null;
      return list
        .filter((c) => c && typeof c.name === 'string' && c.name.trim())
        .map((c) => ({
          name: String(c.name).trim(),
          game,
          level: typeof c.level === 'number' && Number.isFinite(c.level) ? c.level : null,
          className:
            typeof c.class === 'string'
              ? c.class
              : typeof c.className === 'string'
                ? c.className
                : null,
          league: typeof c.league === 'string' ? c.league : null,
          accountName: typeof c.accountName === 'string' ? c.accountName : fallbackAccount,
          latestSnapshotId: typeof c.latestSnapshotId === 'string' ? c.latestSnapshotId : null,
          hasSnapshot: Boolean(c.hasSnapshot && c.latestSnapshotId)
        }))
        .sort((a, b) => {
          if (a.hasSnapshot !== b.hasSnapshot) return a.hasSnapshot ? -1 : 1;
          const sa = a.latestSnapshotId ?? '';
          const sb = b.latestSnapshotId ?? '';
          if (sa !== sb) return sb.localeCompare(sa);
          return a.name.localeCompare(b.name);
        });
    } catch {
      return [];
    }
  }

  /**
   * PoE2: register a new role from a WeGame companion share link (or bare share
   * code) and optionally fetch its first snapshot. character-mcp persists it in
   * <poe2.root>/data/share_codes/roles.json, so characters_list picks it up.
   */
  async addPoe2Character(params: {
    /** Optional override; normally detected from GetRoleInfo. */
    characterName?: string;
    shareLink: string;
    fetch?: boolean;
    accountName?: string;
    league?: string;
  }): Promise<Record<string, unknown>> {
    return this.callRaw<Record<string, unknown>>(this.character, 'poe2_add_character', { ...params }, 180000);
  }

  /** PoE2: remove a runtime-registered role (config-defined roles are untouched). */
  async removePoe2Character(characterName: string): Promise<Record<string, unknown>> {
    return this.callRaw<Record<string, unknown>>(this.character, 'poe2_remove_character', { characterName }, 30000);
  }

  /** PoE2: official helper "key stats" block for one role (snapshot or live). */
  async getPoe2KeyData(params: { characterName?: string | null; snapshot?: string | null; live?: boolean } = {}): Promise<Record<string, unknown>> {
    const args: Record<string, unknown> = {};
    if (params.characterName) args.characterName = params.characterName;
    if (params.snapshot) args.snapshot = params.snapshot;
    if (params.live) args.live = true;
    return this.callRaw<Record<string, unknown>>(this.character, 'poe2_key_data', args, params.live ? 60000 : 30000);
  }

  /**
   * PoE2 season currency (divine/exalted orbs). PoE2 has no stash API, so this is
   * the closest equivalent to PoE1 liquid wealth: totals the WeGame helper page
   * shows per role. Reads the newest snapshot unless `live` asks the API now.
   */
  async getPoe2Wealth(params: { characterName?: string | null; snapshot?: string | null; live?: boolean } = {}): Promise<Record<string, unknown>> {
    const args: Record<string, unknown> = {};
    if (params.characterName) args.characterName = params.characterName;
    if (params.snapshot) args.snapshot = params.snapshot;
    if (params.live) args.live = true;
    return this.callRaw<Record<string, unknown>>(this.character, 'poe2_wealth', args, params.live ? 60000 : 30000);
  }

  async getCharacterSnapshot(game: GameId, snapshot?: string): Promise<CharacterSnapshot> {
    const charArgs: Record<string, unknown> = { game, includeItems: true };
    if (snapshot) charArgs.snapshot = snapshot;

    const rawChar = await this.callRaw<Record<string, unknown>>(this.character, 'character', charArgs);

    let passivesExtra: Record<string, unknown> | null = null;
    if (game === 'poe1') {
      try {
        const pArgs: Record<string, unknown> = { game: 'poe1', resolveNames: false };
        if (snapshot) pArgs.snapshot = snapshot;
        passivesExtra = await this.callRaw<Record<string, unknown>>(this.character, 'passives', pArgs);
      } catch {
        passivesExtra = null;
      }
    }

    return normalizeCharacterSnapshot(rawChar, game, passivesExtra);
  }

  /** Local PoB passive-tree geometry (positions + adjacency) for the panel's tree view. */
  async getPassiveTreeMap(game: GameId, snapshot?: string): Promise<PassiveTreeMapPayload> {
    const args: Record<string, unknown> = { game };
    if (snapshot) args.snapshot = snapshot;
    return this.callRaw<PassiveTreeMapPayload>(this.character, 'passive_tree_map', args, 60000);
  }

  /** PoE2: live screen-read of stash page(s) + 12x5 inventory (PoE2ItemReader.ps1). */
  async readPoe2Items(opts: ReadPoe2ItemsOpts = {}): Promise<Poe2ReaderResult> {
    const scriptPath = opts.scriptPath ?? this.cfg.poe2ReaderScript;
    const res = await readPoe2Items({ ...opts, scriptPath });
    // Persist real (non-dryRun, non-offline-image) scans to local cache so UI opens instantaneously
    if (res.ok && !opts.dryRun && !opts.image && !opts.listPages && !opts.listSubpages) {
      const hasContent =
        (Array.isArray(res.pages) && res.pages.some((p) => !p.skipped && !p.error)) ||
        Boolean(res.stash && !res.stash.error) ||
        Boolean(res.inventory && !res.inventory.error);
      if (hasContent) {
        const prev = loadPoe2StashCache(this.cfg.dataDir, scriptPath);
        const merged = mergePoe2ReaderResultIntoCache(prev, res, opts.allPages ? 'all_pages' : 'current');
        savePoe2StashCache(this.cfg.dataDir, merged);
      }
    }
    return res;
  }

  async getStashLayout(opts: {
    game?: GameId;
    snapshot?: string;
    tab?: string | number;
    includeEmpty?: boolean;
    allTabs?: boolean;
    scanMode?: Poe2StashScanMode;
  } = {}): Promise<StashLayoutPayload> {
    const game: GameId = opts.game ?? 'poe1';

    if (game === 'poe2') {
      const snap = await this.getCharacterSnapshot('poe2', opts.snapshot);
      const equipment: StashLayoutItem[] = snap.equipment.map((it) => ({
        itemKey: it.itemKey,
        locationKind: 'equipment',
        slot: it.slot,
        tabIndex: null,
        tabName: null,
        x: 0,
        y: 0,
        w: 1,
        h: 1,
        icon: it.icon,
        rarity: it.rarity,
        name: it.name,
        typeLine: it.typeLine,
        ilvl: it.ilvl,
        corrupted: it.corrupted,
        links: it.links,
        sockets: it.sockets,
        stackSize: 1,
        modsText: it.modsText,
        locationText: `装备栏位 ${it.slot ?? '?'}`
      }));

      // ── PoE2 仓库/背包：支持多页本地缓存（默认秒开不抢鼠标）+ 按需实时单页/全量扫多页 ──
      const scanMode: Poe2StashScanMode = opts.scanMode ?? 'cached';
      const warnings: string[] = [];
      let liveError: string | null = null;
      let justScannedLabel: string | null = null;

      if (scanMode === 'current') {
        const reader = await this.readPoe2Items({
          target: 'both',
          page: typeof opts.tab === 'string' && opts.tab.trim() ? opts.tab.trim() : undefined
        });
        if (!reader.ok) {
          liveError = (reader.errors ?? []).join('; ') || '未知错误';
        } else {
          justScannedLabel = `实时单页读取完成（${Math.round((reader.elapsedMs ?? 0) / 1000)}s）`;
        }
      } else if (scanMode === 'all_pages') {
        const reader = await this.readPoe2Items({
          target: 'stash',
          allPages: true,
          timeoutMs: 900000
        });
        if (!reader.ok) {
          liveError = (reader.errors ?? []).join('; ') || '未知错误';
        } else {
          const okCount = (reader.pages ?? []).filter((p) => !p.skipped && !p.error).length;
          justScannedLabel = `全量多页扫描完成（${okCount} 页，${Math.round((reader.elapsedMs ?? 0) / 1000)}s）`;
          // If inventory has never been cached yet, grab a quick 12x5 inventory read once
          const afterAll = loadPoe2StashCache(this.cfg.dataDir, this.cfg.poe2ReaderScript);
          if (!afterAll?.inventory) {
            await this.readPoe2Items({ target: 'inventory', timeoutMs: 120000 }).catch(() => null);
          }
        }
      }

      const cache = loadPoe2StashCache(this.cfg.dataDir, this.cfg.poe2ReaderScript);
      const rarityEn = (r: string | undefined): string => {
        const t = String(r ?? '').trim();
        if (!t) return 'normal';
        if (/传奇|暗金|unique/i.test(t)) return 'unique';
        if (/稀有|rare/i.test(t)) return 'rare';
        if (/魔法|magic/i.test(t)) return 'magic';
        return 'normal';
      };
      const toLayoutItem = (
        it: Poe2ReaderItem,
        kind: 'stash' | 'inventory',
        tabName: string | null,
        tabIndex: number | null
      ): StashLayoutItem => {
        // 名字里可能带插件追加的行情标注（如「瓦尔虹吸者[0.27E]」）→ 清掉再展示
        const cleanName = (s: string): string => s.replace(/\s*\[[^\]]*\]\s*$/u, '').trim();
        const name = cleanName(String(it.name ?? ''));
        const base = cleanName(String(it.base ?? '')) || name;
        const mods = Array.isArray(it.mods) ? it.mods.filter((m) => typeof m === 'string' && m.length > 0) : [];
        const itemKey = `poe2live|${kind}|${tabName ?? ''}|${it.row},${it.col}|${name}|${base}|${it.ilvl ?? 0}|${mods.join(';').slice(0, 120)}`;
        return {
          itemKey,
          locationKind: kind,
          slot: null,
          tabIndex,
          tabName,
          x: it.col,
          y: it.row,
          w: 1,
          h: 1,
          icon: null,
          rarity: rarityEn(it.rarity),
          name: name || base,
          typeLine: base || name,
          ilvl: it.ilvl ?? null,
          corrupted: false,
          links: null,
          sockets: null,
          stackSize: 1,
          modsText: mods,
          locationText:
            kind === 'stash'
              ? `仓库「${tabName ?? '?'}」 行${it.row + 1} 列${it.col + 1}`
              : `背包 行${it.row + 1} 列${it.col + 1}`
        };
      };

      // 多格物品：同一件物品在它占用的每个格子里会复制到同一段文本 → 按「文本相同 + 四邻接」合并成带 w/h 的整件物品
      const mergeCellItems = (items: StashLayoutItem[]): StashLayoutItem[] => {
        const keyOf = (it: StashLayoutItem): string =>
          `${it.rarity}|${it.name}|${it.typeLine}|${it.modsText.join('\u0001')}`;
        const groups = new Map<string, Set<StashLayoutItem>>();
        for (const it of items) {
          const k = keyOf(it);
          const set = groups.get(k);
          if (set) set.add(it);
          else groups.set(k, new Set([it]));
        }
        const out: StashLayoutItem[] = [];
        for (const set of groups.values()) {
          while (set.size > 0) {
            const first = set.values().next().value as StashLayoutItem;
            set.delete(first);
            const comp: StashLayoutItem[] = [first];
            const stack: StashLayoutItem[] = [first];
            while (stack.length > 0) {
              const cur = stack.pop() as StashLayoutItem;
              for (const other of Array.from(set)) {
                if (Math.abs(other.x - cur.x) + Math.abs(other.y - cur.y) === 1) {
                  set.delete(other);
                  comp.push(other);
                  stack.push(other);
                }
              }
            }
            const minX = Math.min(...comp.map((c) => c.x));
            const minY = Math.min(...comp.map((c) => c.y));
            const maxX = Math.max(...comp.map((c) => c.x));
            const maxY = Math.max(...comp.map((c) => c.y));
            const anchor = comp.find((c) => c.x === minX && c.y === minY) ?? comp[0];
            out.push({ ...anchor, x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 });
          }
        }
        return out;
      };

      const sortedPages = cache ? sortPoe2CachedPages(Object.values(cache.pages)) : [];
      const allTabs: StashTabGrid[] = sortedPages.map((pg, idx) => {
        const items = mergeCellItems(pg.items.map((it) => toLayoutItem(it, 'stash', pg.name, idx)));
        const tabRows = Math.max(1, pg.rows || 12);
        const tabCols = Math.max(1, pg.cols || 12);
        return {
          index: idx,
          name: pg.name,
          type: pg.kind,
          colourHex: null,
          quad: tabCols > 12 || tabRows > 12,
          rows: tabRows,
          cols: tabCols,
          layoutType: 'grid',
          itemCount: items.length,
          bounds: { rows: tabRows, cols: tabCols },
          items
        };
      });
      const tabsMeta: StashTabMeta[] = allTabs.map(({ bounds: _b, items: _i, ...meta }) => meta);

      let activeTab: StashTabGrid | null = null;
      if (allTabs.length > 0) {
        if (typeof opts.tab === 'number') {
          activeTab = allTabs.find((t) => t.index === opts.tab) ?? allTabs[0];
        } else if (typeof opts.tab === 'string' && opts.tab.trim()) {
          const q = opts.tab.trim().toLowerCase();
          activeTab =
            allTabs.find((t) => (t.name ?? '').toLowerCase() === q) ??
            allTabs.find((t) => (t.name ?? '').toLowerCase().includes(q)) ??
            allTabs[0];
        } else {
          activeTab = allTabs.find((t) => t.itemCount > 0) ?? allTabs[0];
        }
      }

      const invItems: StashLayoutItem[] = mergeCellItems(
        (cache?.inventory?.items ?? []).map((it) => toLayoutItem(it, 'inventory', null, null))
      );
      const totalStashItems = allTabs.reduce((acc, g) => acc + g.items.length, 0);

      if (liveError) {
        warnings.push(`PoE2 实时读取失败：${liveError}`);
      }
      if (justScannedLabel) {
        warnings.push(justScannedLabel);
      }
      if (cache && (allTabs.length > 0 || invItems.length > 0)) {
        const profLabel = cache.profile?.name ? `界面模式：${cache.profile.name} · ` : '';
        const tsShort = cache.updatedAt ? cache.updatedAt.replace('T', ' ').slice(0, 19) : '未知时间';
        const skipNote =
          cache.skippedPages.length > 0 ? `（另跳过 ${cache.skippedPages.length} 个特殊/文件夹页）` : '';
        warnings.push(
          `PoE2 实时仓本地缓存：${profLabel}已缓存 ${allTabs.length} 页共 ${totalStashItems} 件 + 背包 ${invItems.length} 件，更新于 ${tsShort}${skipNote}。点顶部「读当前页」或「全量扫多页」可主动刷新。`
        );
      } else if (!liveError) {
        warnings.push(
          '尚无 PoE2 仓库缓存：请先在游戏内打开仓库，点顶部「📷 读当前页」或「📚 全量扫多页」实时抓取（默认不自动抢鼠标）。'
        );
      }

      return {
        game: 'poe2',
        snapshotId: snap.snapshotId,
        generatedAt: cache?.updatedAt ?? snap.generatedAt,
        tabsMeta,
        activeTab,
        ...(opts.allTabs ? { allTabs } : {}),
        inventory: { rows: 5, cols: 12, gold: null, items: invItems },
        equipment,
        annotations: {},
        counts: {
          tabs: tabsMeta.length,
          stashItems: totalStashItems,
          inventoryItems: invItems.length,
          equipment: equipment.length,
          annotated: { high_price: 0, useful: 0, useless: 0 }
        },
        warnings
      };
    }

    // 1. Fetch lightweight tab index list
    const tabsArgs: Record<string, unknown> = { game: 'poe1' };
    if (opts.snapshot) tabsArgs.snapshot = opts.snapshot;
    let rawTabsResp = await this.callRaw<Record<string, unknown>>(this.character, 'stash_tabs', tabsArgs, 20000);
    let rawTabs = Array.isArray(rawTabsResp.tabs) ? (rawTabsResp.tabs as Array<Record<string, unknown>>) : [];
    const primarySnapshotId = String(rawTabsResp.snapshotId ?? opts.snapshot ?? 'unknown');
    let stashSourceSnapshot: string | undefined = opts.snapshot;
    const extraWarnings: string[] = [];

    // If the active snapshot was captured with -NoStash (0 stash tabs), fall back to the most recent
    // SAME-ACCOUNT snapshot that DOES contain stash tabs so the 1:1 stash grid never goes mysteriously blank
    // and never leaks another account's stash!
    if (rawTabs.length === 0) {
      try {
        const currentChar = await this.getCharacterSnapshot('poe1', opts.snapshot).catch(() => null);
        const targetAccount = currentChar?.accountName ?? null;
        const targetLeague = currentChar?.character?.league ?? null;
        const listResp = await this.callRaw<Record<string, unknown>>(
          this.character,
          'snapshots_list',
          { game: 'poe1', limit: 20 },
          15000
        );
        const snaps = Array.isArray(listResp.snapshots)
          ? (listResp.snapshots as Array<Record<string, unknown>>)
          : [];
        const withStash = snaps.find((s) => {
          const id = typeof s.snapshotId === 'string' ? s.snapshotId : '';
          const counts = (s.counts && typeof s.counts === 'object' ? s.counts : {}) as Record<string, unknown>;
          const snapAccount = typeof s.accountName === 'string' ? s.accountName : null;
          const snapLeague = typeof s.league === 'string' ? s.league : null;
          if (targetAccount && snapAccount !== targetAccount) return false;
          if (targetLeague && snapLeague && snapLeague !== targetLeague) return false;
          return (
            id &&
            id !== primarySnapshotId &&
            s.ok !== false &&
            (Number(counts.stashTabs) > 0 || Number(counts.stashItems) > 0)
          );
        });
        if (withStash && typeof withStash.snapshotId === 'string') {
          const fallbackResp = await this.callRaw<Record<string, unknown>>(
            this.character,
            'stash_tabs',
            { game: 'poe1', snapshot: withStash.snapshotId },
            20000
          );
          const fallbackTabs = Array.isArray(fallbackResp.tabs)
            ? (fallbackResp.tabs as Array<Record<string, unknown>>)
            : [];
          if (fallbackTabs.length > 0) {
            rawTabsResp = fallbackResp;
            rawTabs = fallbackTabs;
            stashSourceSnapshot = withStash.snapshotId;
            extraWarnings.push(
              `最新快照 ${primarySnapshotId} 为跳过仓库的快速快照；仓库页已自动回退展示最近含仓快照 ${withStash.snapshotId}（点「抓新快照」可拉取最新全量仓库）。`
            );
          }
        }
      } catch {
        // keep empty gracefully
      }
    }

    const tabsMeta: StashTabMeta[] = rawTabs.map((t) => {
      const type = t.type != null ? String(t.type) : null;
      const quad = Boolean(t.quad) || /quad/i.test(type ?? '');
      const isGrid = !type || /^(?:normal|premium|quad)stash$/i.test(type);
      const rawColour = typeof t.colour === 'string' ? t.colour : null;
      const colourHex = rawColour
        ? rawColour.startsWith('#')
          ? rawColour
          : /^[0-9a-f]{6}$/i.test(rawColour)
            ? `#${rawColour}`
            : null
        : null;
      return {
        index: Number(t.index) || 0,
        name: t.name != null ? String(t.name) : null,
        type,
        colourHex,
        quad,
        rows: quad ? 24 : 12,
        cols: quad ? 24 : 12,
        layoutType: isGrid ? 'grid' : 'special',
        itemCount: Number(t.itemCount) || 0
      };
    });

    // Pick requested tab, or default to first non-empty grid tab, or first non-empty tab
    let selectedTabQuery: string | number | undefined = opts.tab;
    if (selectedTabQuery == null || selectedTabQuery === '') {
      const preferred =
        tabsMeta.find((t) => t.layoutType === 'grid' && t.itemCount > 0) ??
        tabsMeta.find((t) => t.itemCount > 0) ??
        tabsMeta[0];
      if (preferred) selectedTabQuery = preferred.index;
    }

    const mapArgs: Record<string, unknown> = {
      game: 'poe1',
      includeEmpty: opts.includeEmpty ?? true
    };
    if (stashSourceSnapshot) mapArgs.snapshot = stashSourceSnapshot;
    // allTabs: ask stash_map without a tab filter so it returns every tab's items;
    // the selected tab is then picked out of that array (enables cross-tab lists).
    if (!opts.allTabs && selectedTabQuery != null) mapArgs.tab = selectedTabQuery;

    const rawMap = await this.callRaw<Record<string, unknown>>(this.character, 'stash_map', mapArgs, 30000);

    const normalizeGridItem = (
      raw: Record<string, unknown>,
      kind: 'stash' | 'inventory' | 'equipment'
    ): StashLayoutItem => ({
      itemKey: String(raw.itemKey ?? ''),
      locationKind: kind,
      slot: raw.slot != null ? String(raw.slot) : null,
      tabIndex: raw.tabIndex != null ? Number(raw.tabIndex) : null,
      tabName: raw.tabName != null ? String(raw.tabName) : null,
      x: Number(raw.x) || 0,
      y: Number(raw.y) || 0,
      w: Math.max(1, Number(raw.w) || 1),
      h: Math.max(1, Number(raw.h) || 1),
      icon: typeof raw.icon === 'string' && raw.icon ? raw.icon : null,
      rarity: String(raw.rarity ?? 'normal').toLowerCase(),
      name: String(raw.name ?? ''),
      typeLine: String(raw.typeLine ?? ''),
      ilvl: raw.ilvl != null ? Number(raw.ilvl) : null,
      corrupted: Boolean(raw.corrupted),
      links: raw.links != null ? Number(raw.links) : null,
      sockets: raw.sockets != null ? String(raw.sockets) : null,
      stackSize: Math.max(1, Number(raw.stackSize) || 1),
      modsText: Array.isArray(raw.modsText) ? raw.modsText.map((m) => cleanPoeMarkup(String(m))) : [],
      locationText: String(raw.locationText ?? '')
    });

    const mapTabs = Array.isArray(rawMap.tabs) ? (rawMap.tabs as Array<Record<string, unknown>>) : [];

    const buildGrid = (raw: Record<string, unknown>): StashTabGrid => {
      const boundsObj = (raw.bounds && typeof raw.bounds === 'object' ? raw.bounds : {}) as Record<string, unknown>;
      const layoutType = raw.layoutType === 'special' ? 'special' : 'grid';
      const quad = Boolean(raw.quad);
      const rows = Number(raw.rows) || (quad ? 24 : 12);
      const cols = Number(raw.cols) || (quad ? 24 : 12);
      const items = Array.isArray(raw.items)
        ? (raw.items as Array<Record<string, unknown>>).map((it) => normalizeGridItem(it, 'stash'))
        : [];
      return {
        index: Number(raw.index) || 0,
        name: raw.name != null ? String(raw.name) : null,
        type: raw.type != null ? String(raw.type) : null,
        colourHex: typeof raw.colourHex === 'string' ? raw.colourHex : null,
        quad,
        rows,
        cols,
        layoutType,
        bounds: {
          rows: Number(boundsObj.rows) || rows,
          cols: Number(boundsObj.cols) || cols
        },
        itemCount: items.length,
        items
      };
    };

    const grids = mapTabs.map(buildGrid);
    const allTabs = opts.allTabs ? grids : undefined;
    let activeTab: StashTabGrid | null = null;
    if (grids.length > 0) {
      activeTab =
        (opts.allTabs && selectedTabQuery != null
          ? grids.find((grid) => grid.index === Number(selectedTabQuery))
          : undefined) ?? grids[0];
    }

    const rawInv = (rawMap.inventory && typeof rawMap.inventory === 'object'
      ? rawMap.inventory
      : {}) as Record<string, unknown>;
    const invItems = Array.isArray(rawInv.items)
      ? (rawInv.items as Array<Record<string, unknown>>).map((it) => normalizeGridItem(it, 'inventory'))
      : [];

    const eqItems = Array.isArray(rawMap.equipment)
      ? (rawMap.equipment as Array<Record<string, unknown>>).map((it) => normalizeGridItem(it, 'equipment'))
      : [];

    const countsObj = (rawMap.counts && typeof rawMap.counts === 'object'
      ? rawMap.counts
      : {}) as Record<string, unknown>;

    return {
      game: 'poe1',
      snapshotId: String(rawMap.snapshotId ?? rawTabsResp.snapshotId ?? 'unknown'),
      generatedAt: rawMap.generatedAt != null ? String(rawMap.generatedAt) : null,
      tabsMeta,
      activeTab,
      ...(allTabs ? { allTabs } : {}),
      inventory: {
        rows: Number(rawInv.rows) || 5,
        cols: Number(rawInv.cols) || 12,
        gold: rawInv.gold != null ? Number(rawInv.gold) : null,
        items: invItems
      },
      equipment: eqItems,
      annotations: {},
      counts: {
        tabs: Number(countsObj.tabs ?? tabsMeta.length) || tabsMeta.length,
        stashItems: Number(countsObj.stashItems ?? rawTabsResp.stashItems) || 0,
        inventoryItems: invItems.length,
        equipment: eqItems.length,
        annotated: { high_price: 0, useful: 0, useless: 0 }
      },
      warnings: [...extraWarnings, ...(Array.isArray(rawMap.warnings) ? rawMap.warnings.map(String) : [])]
    };
  }

  async fetchNewSnapshot(game: GameId, noStash = false, characterName?: string): Promise<Record<string, unknown>> {
    const args: Record<string, unknown> = { game };
    if (game === 'poe1' && noStash) args.noStash = true;
    if (characterName) args.characterName = characterName;
    // PoE1 full fetch with stash can take 40-90s; allow up to 180s
    return this.callRaw<Record<string, unknown>>(this.character, 'fetch_snapshot', args, 180000);
  }

  async importBrowserBundle(bundlePath: string): Promise<Record<string, unknown>> {
    // Bookmarklet-based PoE1 acquisition path (no POESESSID required, PoBZh-style browser export JSON)
    return this.callRaw<Record<string, unknown>>(
      this.character,
      'import_bundle',
      { path: bundlePath },
      120000
    );
  }

  async searchTrade(
    params: Omit<TradeQueryHint, 'label'> & {
      game?: GameId;
      league?: string;
      includeMods?: boolean;
      cacheMode?: TradeCacheMode;
      maxAgeSec?: number;
    }
  ): Promise<TradeSearchResult> {
    const game: GameId = params.game ?? 'poe1';
    const upstreamArgs: Record<string, unknown> = {
      game,
      // Tencent CN trade quirk: 'online' silently returns 0; default to 'securable'
      status: params.status ?? 'securable',
      limit: Math.min(Math.max(params.limit ?? 10, 1), 20),
      includeMods: params.includeMods ?? true
    };
    if (params.league) upstreamArgs.league = params.league;
    if (params.name) upstreamArgs.name = params.name;
    if (params.type) upstreamArgs.type = params.type;
    if (params.term) upstreamArgs.term = params.term;
    if (params.category) upstreamArgs.category = params.category;
    if (params.rarity) upstreamArgs.rarity = params.rarity;
    if (params.stats && params.stats.length > 0) upstreamArgs.stats = params.stats;
    if (params.price) upstreamArgs.price = params.price;
    if (params.ilvl) upstreamArgs.ilvl = params.ilvl;
    if (typeof params.corrupted === 'boolean') upstreamArgs.corrupted = params.corrupted;
    if (typeof params.links === 'number') upstreamArgs.links = params.links;
    if (params.cacheMode) upstreamArgs.cacheMode = params.cacheMode;
    if (typeof params.maxAgeSec === 'number') upstreamArgs.maxAgeSec = params.maxAgeSec;

    // Cache-only lookups don't hit CN trade API, but still keep search calls cleanly serialized
    const raw = await this.marketQueue.run(
      () => this.callRaw<Record<string, unknown>>(this.trade, 'search', upstreamArgs, 45000),
      1
    );
    return normalizeTradeSearchResult(raw, game, this.marketQueue.getSnapshot());
  }

  async getWealthSummary(game: GameId = 'poe1', snapshot?: string): Promise<WealthSummary | null> {
    if (game !== 'poe1') return null;
    try {
      const args: Record<string, unknown> = { game };
      if (snapshot) args.snapshot = snapshot;
      const raw = await this.callRaw<Record<string, unknown>>(this.character, 'wealth', args, 15000);
      if (!raw || raw.error || !raw.liquidUnbound) return null;
      return raw as unknown as WealthSummary;
    } catch {
      return null;
    }
  }

  async getMyMarket(params: {
    game?: GameId;
    league?: string;
    accountName?: string | null;
    mode?: 'both' | 'listings' | 'history';
    limit?: number;
    stagnantHours?: number;
    sinceTimestamp?: string | null;
    cacheMode?: TradeCacheMode;
    maxAgeSec?: number;
  }): Promise<MyMarketPayload> {
    const game: GameId = params.game ?? 'poe1';
    const args: Record<string, unknown> = {
      game,
      mode: params.mode ?? 'both',
      limit: Math.min(Math.max(params.limit ?? 20, 1), 40)
    };
    if (params.league) args.league = params.league;
    if (params.accountName) args.accountName = params.accountName;
    if (typeof params.stagnantHours === 'number') args.stagnantHours = params.stagnantHours;
    if (params.sinceTimestamp) args.sinceTimestamp = params.sinceTimestamp;
    if (params.cacheMode) args.cacheMode = params.cacheMode;
    if (typeof params.maxAgeSec === 'number') args.maxAgeSec = params.maxAgeSec;

    const raw = await this.marketQueue.run(
      () => this.callRaw<Record<string, unknown>>(this.trade, 'my_market', args, 60000),
      1
    );
    return raw as unknown as MyMarketPayload;
  }

  async listAppraisableItems(params: {
    game?: GameId;
    scope?: 'equipment' | 'stash' | 'all';
    base?: string;
    snapshot?: string;
    limit?: number;
  }): Promise<{ game: GameId; snapshotId: string | null; scope: string; count: number; items: AppraisalCandidate[] }> {
    const game: GameId = params.game ?? 'poe1';
    if (game === 'poe2') {
      throw new UpstreamToolError({
        code: 'UNSUPPORTED_BY_GAME',
        message: '物品估价 MCP (poe_appraisal) 当前仅支持 PoE1，PoE2 估价在后续规划中；PoE2 查价请直接使用市集搜索。',
        retryable: false
      });
    }
    const args: Record<string, unknown> = {
      scope: params.scope ?? 'equipment',
      limit: Math.min(Math.max(params.limit ?? 30, 1), 100)
    };
    if (params.base) args.base = params.base;
    if (params.snapshot) args.snapshot = params.snapshot;
    // list_items is purely local snapshot read — does not consume market rate limit
    const raw = await this.callRaw<Record<string, unknown>>(this.appraisal, 'list_items', args, 20000);
    const items = Array.isArray(raw.items) ? (raw.items as AppraisalCandidate[]) : [];
    return {
      game,
      snapshotId: typeof raw.snapshotId === 'string' ? raw.snapshotId : null,
      scope: typeof raw.scope === 'string' ? raw.scope : (params.scope ?? 'equipment'),
      count: Number(raw.count ?? items.length) || items.length,
      items
    };
  }

  async appraiseItem(params: {
    game?: GameId;
    itemKey?: string;
    slot?: string;
    name?: string;
    snapshot?: string;
    league?: string;
    selection?: 'lift' | 'probe';
    mode?: 'and' | 'overlap';
    depth?: number;
    poolSize?: number;
    sampleSize?: number;
    refresh?: boolean;
  }): Promise<AppraisalResult> {
    const game: GameId = params.game ?? 'poe1';
    if (game === 'poe2') {
      throw new UpstreamToolError({
        code: 'UNSUPPORTED_BY_GAME',
        message: '物品估价 MCP (poe_appraisal) 当前仅支持 PoE1，PoE2 估价后续追加；PoE2 请先用市集搜索查价。',
        retryable: false
      });
    }
    if (!params.itemKey && !params.slot && !params.name) {
      throw new UpstreamToolError({
        code: 'NOT_FOUND',
        message: '估价需要提供 itemKey、slot 或 name 之一。',
        retryable: false
      });
    }
    const args: Record<string, unknown> = {
      // Default to 'lift' + poolSize 80 for faster cold-base pooling; 6h cache makes repeat checks fast
      selection: params.selection ?? 'lift',
      poolSize: params.poolSize ?? 80
    };
    if (params.itemKey) args.itemKey = params.itemKey;
    if (params.slot) args.slot = params.slot;
    if (params.name) args.name = params.name;
    if (params.snapshot) args.snapshot = params.snapshot;
    if (params.league) args.league = params.league;
    if (params.mode) args.mode = params.mode;
    if (params.depth != null) args.depth = params.depth;
    if (params.sampleSize != null) args.sampleSize = params.sampleSize;
    if (params.refresh != null) args.refresh = params.refresh;

    // Appraisal hits poe.game.qq.com trade API when building/refreshing base pools —
    // MUST share the single-flight SerialMarketQueue with poe-trade-mcp!
    // Allow up to 240s so cold base pool + deep probe never prematurely aborts.
    const raw = await this.marketQueue.run(
      () => this.callRaw<Record<string, unknown>>(this.appraisal, 'appraise', args, 240000),
      2
    );
    return normalizeAppraisalResult(raw, this.marketQueue.getSnapshot(), game);
  }

  async findExportedPobXml(
    snapshotId: string,
    opts?: { game?: GameId; characterName?: string | null; snapshotGeneratedAt?: string | null }
  ): Promise<string | null> {
    const game: GameId = opts?.game ?? 'poe1';
    const cacheKey = `${game}:${snapshotId}`;
    const cached = this.exportedXmlBySnapshot.get(cacheKey);
    if (cached && fs.existsSync(cached)) return cached;

    if (game === 'poe2') {
      try {
        const poe2Root = path.resolve(path.dirname(this.cfg.characterMcpEntry), '..', '..', 'poe2_cn');
        const snapPobDir = path.join(poe2Root, 'data', 'snapshots', snapshotId, 'pob');
        if (fs.existsSync(snapPobDir)) {
          const files = fs.readdirSync(snapPobDir).filter((f) => /\.xml$/i.test(f));
          const charName = opts?.characterName?.trim();
          const preferred =
            (charName && files.find((f) => f.toLowerCase() === `${charName}.xml`.toLowerCase())) || files[0];
          if (preferred) {
            const fullPath = path.join(snapPobDir, preferred);
            this.exportedXmlBySnapshot.set(cacheKey, fullPath);
            return fullPath;
          }
        }
      } catch {
        // ignore lookup failures
      }
      return null;
    }

    try {
      const st = await this.callRaw<Record<string, unknown>>(this.character, 'status', {}, 15000);
      const pob = st.pob as { files?: Array<{ name?: string; file?: string; mtimeMs?: number }> } | undefined;
      if (pob && Array.isArray(pob.files)) {
        // 1. Exact snapshotId match in filename (preferred, C-03 convention)
        const exactMatches = pob.files
          .filter((f) => typeof f.name === 'string' && f.name.includes(snapshotId) && typeof f.file === 'string')
          .sort((a, b) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0));
        if (exactMatches[0]?.file) {
          this.exportedXmlBySnapshot.set(cacheKey, exactMatches[0].file);
          return exactMatches[0].file;
        }

        // 2. Character-named XML (<characterName>.xml) ONLY when mtime >= snapshot generatedAt
        //    (strict freshness guard: never substitute an older export for a newer snapshot!)
        const snapMs = opts?.snapshotGeneratedAt ? Date.parse(opts.snapshotGeneratedAt) : NaN;
        const charName = opts?.characterName?.trim();
        if (charName && Number.isFinite(snapMs)) {
          const expected = `${charName}.xml`.toLowerCase();
          const freshCharMatch = pob.files.find(
            (f) =>
              typeof f.name === 'string' &&
              f.name.toLowerCase() === expected &&
              typeof f.file === 'string' &&
              typeof f.mtimeMs === 'number' &&
              f.mtimeMs >= snapMs - 5000
          );
          if (freshCharMatch?.file) {
            this.exportedXmlBySnapshot.set(cacheKey, freshCharMatch.file);
            return freshCharMatch.file;
          }
        }
      }
    } catch {
      // ignore lookup failures
    }
    return null;
  }

  async exportCharacterPobXml(
    snapshotId?: string,
    game: GameId = 'poe1',
    characterName?: string | null,
    mainSkill?: string | null
  ): Promise<{
    ok: boolean;
    path: string | null;
    translatedPct: number | null;
    publishedTo: string | null;
    warnings: string[];
    mainSkill: string | null;
    mainSkillRequested: string | null;
    mainSkillSource: string | null;
  }> {
    const args: Record<string, unknown> = { game, format: 'xml', open: false };
    if (snapshotId) args.snapshot = snapshotId;
    if (characterName) args.characterName = characterName;
    if (mainSkill) args.mainSkill = mainSkill;
    const raw = await this.callRaw<Record<string, unknown>>(this.character, 'pob_export', args, 120000);
    const outPath = typeof raw.path === 'string' && raw.path ? raw.path : null;
    if (outPath && snapshotId) {
      this.exportedXmlBySnapshot.set(`${game}:${snapshotId}`, outPath);
    }
    return {
      ok: Boolean(raw.ok) && Boolean(outPath),
      path: outPath,
      translatedPct: typeof raw.translatedPct === 'number' ? raw.translatedPct : null,
      publishedTo: typeof raw.publishedTo === 'string' ? raw.publishedTo : null,
      warnings: Array.isArray(raw.warnings) ? raw.warnings.map(String) : [],
      mainSkill: typeof raw.mainSkill === 'string' ? raw.mainSkill : null,
      mainSkillRequested: typeof raw.mainSkillRequested === 'string' ? raw.mainSkillRequested : null,
      mainSkillSource: typeof raw.mainSkillSource === 'string' ? raw.mainSkillSource : null
    };
  }

  async getCharacterSupplement(
    game: GameId,
    characterName: string,
    snapshot?: string
  ): Promise<PobCharacterSupplement | null> {
    try {
      const args: Record<string, unknown> = { game, characterName };
      if (snapshot) args.snapshot = snapshot;
      const raw = await this.callRaw<Record<string, unknown>>(this.character, 'character_supplement_get', args, 15000);
      if (raw.empty) return null;
      const entitiesRaw = (raw.entities && typeof raw.entities === 'object' ? raw.entities : {}) as Record<string, unknown>;
      const spectres: PobSpectreEntry[] = Array.isArray(entitiesRaw.spectres)
        ? (entitiesRaw.spectres as Array<string | { id?: string; name?: string | null }>)
            .map((s) =>
              typeof s === 'string'
                ? { id: s.trim(), name: null }
                : { id: String(s.id ?? '').trim(), name: typeof s.name === 'string' ? s.name : null }
            )
            .filter((s) => Boolean(s.id))
        : [];
      const animateGuardian: PobAgGearEntry[] = Array.isArray(entitiesRaw.animateGuardian)
        ? (entitiesRaw.animateGuardian as Array<{ slot?: string | null; name?: string | null; itemText?: string | null }>)
            .map((a) => ({
              slot: typeof a.slot === 'string' && a.slot.trim() ? a.slot.trim() : 'Body Armour',
              name: typeof a.name === 'string' ? a.name.trim() : null,
              itemText: typeof a.itemText === 'string' ? a.itemText.trim() : null
            }))
            .filter((a) => Boolean(a.name || a.itemText))
        : [];
      const graftOrMerc: Array<string | PobVisceraEntry> = [];
      const validSlots = new Set<PobVisceraSlot>(['Head', 'Torso', 'Upper Limb', 'Lower Limb']);
      if (Array.isArray(entitiesRaw.grafts)) {
        for (const g of entitiesRaw.grafts) {
          if (typeof g === 'string') {
            if (g.trim()) graftOrMerc.push(g.trim());
          } else if (g && typeof g === 'object') {
            const obj = g as {
              slot?: unknown;
              name?: unknown;
              ilvl?: unknown;
              modSummary?: unknown;
              rawText?: unknown;
            };
            if (typeof obj.slot === 'string' && validSlots.has(obj.slot as PobVisceraSlot)) {
              graftOrMerc.push({
                slot: obj.slot as PobVisceraSlot,
                name: typeof obj.name === 'string' ? obj.name.trim() : '自定义脏器',
                ...(typeof obj.ilvl === 'number' ? { ilvl: obj.ilvl } : {}),
                ...(typeof obj.modSummary === 'string' && obj.modSummary.trim()
                  ? { modSummary: obj.modSummary.trim() }
                  : {}),
                ...(typeof obj.rawText === 'string' && obj.rawText.trim()
                  ? { rawText: obj.rawText.trim() }
                  : {})
              });
            } else {
              graftOrMerc.push(JSON.stringify(g));
            }
          }
        }
      }
      if (entitiesRaw.mercenary) {
        graftOrMerc.push(
          typeof entitiesRaw.mercenary === 'string' ? entitiesRaw.mercenary : JSON.stringify(entitiesRaw.mercenary)
        );
      }
      const customModsText = typeof raw.customMods === 'string' ? raw.customMods : '';
      const customMods = customModsText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      const configInputs = (
        raw.configInputs && typeof raw.configInputs === 'object' ? raw.configInputs : {}
      ) as Record<string, boolean | number | string>;
      const extraTreeNodes = Array.isArray(raw.extraTreeNodes)
        ? (raw.extraTreeNodes as unknown[]).map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0)
        : [];

      const weaponSetNotes =
        typeof entitiesRaw.weaponSetNotes === 'string' && entitiesRaw.weaponSetNotes.trim()
          ? entitiesRaw.weaponSetNotes.trim()
          : undefined;
      const spiritNotes =
        typeof entitiesRaw.spiritNotes === 'string' && entitiesRaw.spiritNotes.trim()
          ? entitiesRaw.spiritNotes.trim()
          : undefined;

      return {
        key: `${game}:${characterName.trim()}`,
        game,
        characterName: String(raw.characterName ?? characterName),
        customMods,
        configInputs,
        extraTreeNodes,
        entities: {
          spectres,
          animateGuardian,
          graftOrMerc,
          ...(weaponSetNotes ? { weaponSetNotes } : {}),
          ...(spiritNotes ? { spiritNotes } : {})
        },
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString()
      };
    } catch {
      return null;
    }
  }

  async saveCharacterSupplement(input: {
    game: GameId;
    characterName: string;
    snapshot?: string;
    customMods?: string[];
    configInputs?: Record<string, boolean | number | string>;
    extraTreeNodes?: number[];
    entities?: {
      spectres?: Array<string | PobSpectreEntry>;
      animateGuardian?: Array<string | PobAgGearEntry>;
      graftOrMerc?: Array<string | PobVisceraEntry>;
      pantheon?: string;
      weaponSetNotes?: string;
      spiritNotes?: string;
    };
  }): Promise<{ ok: boolean; file: string | null; error: string | null }> {
    try {
      const args: Record<string, unknown> = {
        game: input.game,
        characterName: input.characterName
      };
      if (input.snapshot) args.snapshot = input.snapshot;
      if (input.customMods !== undefined) {
        args.customMods = input.customMods.join('\n');
      }
      if (input.configInputs !== undefined) {
        args.configInputs = input.configInputs;
      }
      if (input.extraTreeNodes !== undefined) {
        args.extraTreeNodes = input.extraTreeNodes;
      }
      if (input.entities !== undefined) {
        const spectres = (input.entities.spectres ?? [])
          .map((entry) => {
            if (typeof entry === 'string') {
              const m = entry.match(/^(\S+)\s*\((.+)\)$/);
              return m ? { id: m[1], name: m[2] } : { id: entry.trim() };
            }
            return { id: entry.id.trim(), ...(entry.name ? { name: entry.name } : {}) };
          })
          .filter((e) => Boolean(e.id));
        const animateGuardian = (input.entities.animateGuardian ?? [])
          .map((entry) => {
            if (typeof entry === 'string') {
              const idx = entry.indexOf(':');
              return idx > 0
                ? { slot: entry.slice(0, idx).trim(), name: entry.slice(idx + 1).trim() }
                : { slot: 'Body Armour', name: entry.trim() };
            }
            return {
              slot: entry.slot,
              ...(entry.name ? { name: entry.name } : {}),
              ...(entry.itemText ? { itemText: entry.itemText } : {})
            };
          })
          .filter((e) => Boolean(e.name || e.itemText));
        args.entities = {
          spectres,
          animateGuardian,
          grafts: input.entities.graftOrMerc ?? [],
          ...(input.entities.weaponSetNotes !== undefined
            ? { weaponSetNotes: input.entities.weaponSetNotes.trim() || null }
            : {}),
          ...(input.entities.spiritNotes !== undefined
            ? { spiritNotes: input.entities.spiritNotes.trim() || null }
            : {})
        };
      }
      const res = await this.callRaw<Record<string, unknown>>(this.character, 'character_supplement_set', args, 15000);
      return {
        ok: true,
        file: typeof res.file === 'string' ? res.file : null,
        error: null
      };
    } catch (err) {
      return {
        ok: false,
        file: null,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }

  async loadPobBuild(opts: {
    game: GameId;
    xmlPath?: string;
    xmlText?: string;
    name?: string;
    configInputs?: Record<string, boolean | number | string>;
    customMods?: string[];
    forceReload?: boolean;
  }): Promise<PobCalcSnapshotSummary> {
    const args: Record<string, unknown> = { game: opts.game };
    if (opts.xmlPath) args.xmlPath = opts.xmlPath;
    if (opts.xmlText) args.xmlText = opts.xmlText;
    if (opts.name) args.name = opts.name;
    if (opts.configInputs && Object.keys(opts.configInputs).length > 0) args.configInputs = opts.configInputs;
    if (opts.customMods && opts.customMods.length > 0) args.customMods = opts.customMods;
    if (opts.forceReload != null) args.forceReload = opts.forceReload;
    // Cold PoB1/PoB2 LuaJIT boot takes ~5-10s; subsequent cached calls take <25ms
    return this.callRaw<PobCalcSnapshotSummary>(this.pobCalc, 'pob_load_build', args, 45000);
  }

  /** Cache a PoB calculation sample for one snapshot (warehouse `metrics` table). */
  async recordPobMetrics(input: {
    snapshot: string;
    characterName?: string;
    source?: string;
    pobVersion?: string;
    xmlHash?: string;
    metrics: {
      dps?: number;
      dpsSource?: string;
      ehp?: number;
      life?: number;
      energyShield?: number;
      physMaxHit?: number;
      resistances?: { fire?: number; cold?: number; lightning?: number; chaos?: number };
    };
  }): Promise<{ ok: boolean }> {
    const args: Record<string, unknown> = {
      snapshot: input.snapshot,
      metrics: input.metrics
    };
    if (input.characterName) args.characterName = input.characterName;
    if (input.source) args.source = input.source;
    if (input.pobVersion) args.pobVersion = input.pobVersion;
    if (input.xmlHash) args.xmlHash = input.xmlHash;
    return this.callRaw(this.character, 'pob_metrics_record', args, 60000);
  }

  /** Snapshot timeline (PoE1 warehouse SQL / PoE2 JSONL) — character-mcp owns it. */
  async getCharacterTimeline(opts: {
    game?: GameId;
    characterName?: string;
    limit?: number;
  }): Promise<Record<string, unknown> & { text?: string }> {
    const args: Record<string, unknown> = {};
    if (opts.game) args.game = opts.game;
    if (opts.characterName) args.characterName = opts.characterName;
    if (opts.limit) args.limit = opts.limit;
    return this.callRaw(this.character, 'character_timeline', args, 30000);
  }

  /** Snapshot diff (gear/passives/gems/currency) — character-mcp owns it. */
  async getCharacterDiff(opts: {
    game?: GameId;
    characterName?: string;
    from?: string;
    to?: string;
  }): Promise<Record<string, unknown> & { text?: string }> {
    const args: Record<string, unknown> = {};
    if (opts.game) args.game = opts.game;
    if (opts.characterName) args.characterName = opts.characterName;
    if (opts.from) args.from = opts.from;
    if (opts.to) args.to = opts.to;
    return this.callRaw(this.character, 'character_diff', args, 30000);
  }

  /** Raw get-passive-skills payload (hashes_ex + jewel_data) for PoE1. */
  async getRawPassives(snapshot?: string): Promise<{
    snapshotId: string | null;
    path: string | null;
    json: string;
    hashesEx: number[];
    jewelSocketCount: number;
  }> {
    const args: Record<string, unknown> = {};
    if (snapshot) args.snapshot = snapshot;
    const raw = await this.callRaw<Record<string, unknown>>(this.character, 'passives_raw', args, 20000);
    return {
      snapshotId: typeof raw.snapshotId === 'string' ? raw.snapshotId : null,
      path: typeof raw.path === 'string' ? raw.path : null,
      json: typeof raw.json === 'string' ? raw.json : '',
      hashesEx: Array.isArray(raw.hashesEx) ? (raw.hashesEx as unknown[]).map(Number) : [],
      jewelSocketCount: typeof raw.jewelSocketCount === 'number' ? raw.jewelSocketCount : 0
    };
  }

  /**
   * Ask PoB to rebuild the socketed cluster-jewel subgraphs and return the
   * dynamic node ids it assigns (`65536 + per-instance hash`).
   *
   * A hand-built XML cannot express those ids, so an export that only lists
   * normal tree nodes silently loses every cluster notable; PoB computes them
   * itself once the cluster jewels are socketed.
   *
   * Pass `passivesJson` to run PoB's own ImportPassiveTreeAndJewels first — the
   * only code path that maps the API's relative cluster ids to those dynamic
   * node ids, which is what makes a from-scratch derivation possible.
   */
  async derivePobClusterNodes(opts: {
    game: GameId;
    xmlPath?: string;
    xmlText?: string;
    hashesEx?: number[];
    passivesJson?: string;
    className?: string;
    league?: string;
    level?: number;
  }): Promise<{
    subgraphSockets: Array<{ socketId: number; nodes: Array<{ id: number; name?: string; alloc?: boolean }> }>;
    nodeIds: number[];
    allocatedIds: number[];
    importInfo?: { ok: boolean; error?: string | null; className?: string } | null;
    deriveMs: number;
  }> {
    const args: Record<string, unknown> = { game: opts.game };
    if (opts.xmlPath) args.xmlPath = opts.xmlPath;
    if (opts.xmlText) args.xmlText = opts.xmlText;
    if (opts.hashesEx && opts.hashesEx.length > 0) args.hashesEx = opts.hashesEx;
    if (opts.passivesJson) args.passivesJson = opts.passivesJson;
    if (opts.className) args.className = opts.className;
    if (opts.league) args.league = opts.league;
    if (opts.level != null) args.level = opts.level;
    return this.callRaw(this.pobCalc, 'pob_derive_cluster_nodes', args, 60000);
  }

  /** Backfill skills/passives/wealth rows for snapshots that lack them. */
  async ingestHistory(snapshots?: string[]): Promise<Record<string, unknown>> {
    const args: Record<string, unknown> = {};
    if (snapshots && snapshots.length > 0) args.snapshots = snapshots;
    return this.callRaw<Record<string, unknown>>(this.character, 'history_ingest', args, 180000);
  }

  async diffPobItem(opts: {
    game: GameId;
    xmlPath?: string;
    xmlText?: string;
    slotName?: string;
    itemText: string;
  }): Promise<PobItemDiffResult> {
    const args: Record<string, unknown> = {
      game: opts.game,
      itemText: opts.itemText
    };
    if (opts.xmlPath) args.xmlPath = opts.xmlPath;
    if (opts.xmlText) args.xmlText = opts.xmlText;
    if (opts.slotName) args.slotName = opts.slotName;
    return this.callRaw<PobItemDiffResult>(this.pobCalc, 'pob_diff_item', args, 45000);
  }

  /**
   * Whole-build variant diff (F-014): every variant swaps one or several slots at
   * once on the same baseline build via `pob_diff_bundles`. Unlike diffPobItem
   * this can express bundles (weapon + offhand, both rings, a full set).
   */
  async diffPobBundles(opts: {
    game: GameId;
    xmlPath?: string;
    xmlText?: string;
    configInputs?: Record<string, string | number | boolean>;
    customMods?: string[];
    variants: Array<{
      id?: string;
      label?: string;
      changes: Array<{ slotName?: string; itemText: string }>;
      price?: number | null;
      currency?: string | null;
    }>;
  }): Promise<PobBundleDiffResult> {
    const args: Record<string, unknown> = {
      game: opts.game,
      variants: opts.variants
    };
    if (opts.xmlPath) args.xmlPath = opts.xmlPath;
    if (opts.xmlText) args.xmlText = opts.xmlText;
    if (opts.configInputs && Object.keys(opts.configInputs).length > 0) args.configInputs = opts.configInputs;
    if (opts.customMods && opts.customMods.length > 0) args.customMods = opts.customMods;
    return this.callRaw<PobBundleDiffResult>(this.pobCalc, 'pob_diff_bundles', args, 120000);
  }

  /**
   * F-014: convert a CN trade listing item (as normalized by poe-trade-mcp) into
   * English PoB2 item text using character-mcp's PoE2 translator, so market
   * candidates can be simulated exactly in the whole-build diff.
   */
  async poe2TradeItemPobText(item: Record<string, unknown>): Promise<{
    itemText: string;
    baseEn?: string | null;
    translatedMods?: string[];
    untranslatedMods?: string[];
    warnings?: string[];
  }> {
    return this.callRaw(this.character, 'poe2_trade_item_pob_text', { item }, 60000);
  }

  async simulatePobMod(opts: {
    game: GameId;
    xmlPath?: string;
    xmlText?: string;
    slotName: string;
    addMods?: string[];
    replaceMods?: Array<{ match: string; with: string }>;
    quality?: number;
  }): Promise<PobModSimulateResult> {
    const args: Record<string, unknown> = {
      game: opts.game,
      slotName: opts.slotName
    };
    if (opts.xmlPath) args.xmlPath = opts.xmlPath;
    if (opts.xmlText) args.xmlText = opts.xmlText;
    if (opts.addMods) args.addMods = opts.addMods;
    if (opts.replaceMods) args.replaceMods = opts.replaceMods;
    if (opts.quality != null) args.quality = opts.quality;
    return this.callRaw<PobModSimulateResult>(this.pobCalc, 'pob_simulate_mod', args, 45000);
  }

  async simulatePobGem(opts: {
    game: GameId;
    xmlPath?: string;
    xmlText?: string;
    gemIndex: number;
    level?: number;
    quality?: number;
    enabled?: boolean;
    replaceWithName?: string;
  }): Promise<PobGemSimulateResult> {
    const args: Record<string, unknown> = {
      game: opts.game,
      gemIndex: opts.gemIndex
    };
    if (opts.xmlPath) args.xmlPath = opts.xmlPath;
    if (opts.xmlText) args.xmlText = opts.xmlText;
    if (opts.level != null) args.level = opts.level;
    if (opts.quality != null) args.quality = opts.quality;
    if (opts.enabled != null) args.enabled = opts.enabled;
    if (opts.replaceWithName) args.replaceWithName = opts.replaceWithName;
    return this.callRaw<PobGemSimulateResult>(this.pobCalc, 'pob_simulate_gem', args, 45000);
  }

  async scanPobTree(opts: {
    game: GameId;
    xmlPath?: string;
    xmlText?: string;
    configInputs?: Record<string, boolean | number | string>;
    customMods?: string[];
    maxDist?: number;
    sortBy?: PobTreeScanSortBy;
    topK?: number;
    includeSmall?: boolean;
    includeLowValueAllocated?: boolean;
  }): Promise<PobTreeScanResult> {
    const args: Record<string, unknown> = {
      game: opts.game,
      maxDist: opts.maxDist ?? 4,
      sortBy: opts.sortBy ?? 'balanced',
      topK: opts.topK ?? 12,
      includeSmall: Boolean(opts.includeSmall),
      includeLowValueAllocated: opts.includeLowValueAllocated !== false
    };
    if (opts.xmlPath) args.xmlPath = opts.xmlPath;
    if (opts.xmlText) args.xmlText = opts.xmlText;
    if (opts.configInputs && Object.keys(opts.configInputs).length > 0) args.configInputs = opts.configInputs;
    if (opts.customMods && opts.customMods.length > 0) args.customMods = opts.customMods;
    return this.callRaw<PobTreeScanResult>(this.pobCalc, 'pob_scan_tree', args, 60000);
  }

  async getHealthSummary(): Promise<UpstreamHealthSummary> {
    const summary: UpstreamHealthSummary = {
      characterMcp: { connected: false, poe1Latest: null, poe2Latest: null, error: null },
      tradeMcp: {
        connected: false,
        poe1League: null,
        poe2League: null,
        sessionPresent: null,
        rateLimit: this.marketQueue.getSnapshot(),
        error: null
      },
      appraisalMcp: {
        connected: false,
        poe1Only: true,
        snapshotId: null,
        league: null,
        itemCount: null,
        error: null
      },
      pobCalcMcp: {
        connected: false,
        poe1Available: false,
        poe2Available: false,
        poe1Loaded: null,
        poe2Loaded: null,
        error: null
      },
      ninjaMcp: {
        connected: false,
        poe1League: null,
        poe2League: null,
        benchmarkCount: 0,
        error: null
      }
    };

    try {
      const st = await this.callRaw<Record<string, unknown>>(this.character, 'status', {}, 15000);
      const latest = st.latest as Record<string, unknown> | null | undefined;
      const poe2 = st.poe2 as Record<string, unknown> | null | undefined;
      const poe2Latest = poe2?.latest as Record<string, unknown> | null | undefined;
      summary.characterMcp = {
        connected: true,
        poe1Latest: typeof latest?.snapshotId === 'string' ? latest.snapshotId : null,
        poe2Latest: typeof poe2Latest?.snapshotId === 'string' ? poe2Latest.snapshotId : null,
        error: null
      };
    } catch (err) {
      summary.characterMcp.error = err instanceof Error ? err.message : String(err);
    }

    try {
      const st1 = await this.callRaw<Record<string, unknown>>(
        this.trade,
        'status',
        { game: 'poe1', action: 'show' },
        15000
      );
      let poe2League: string | null = null;
      try {
        const st2 = await this.callRaw<Record<string, unknown>>(
          this.trade,
          'status',
          { game: 'poe2', action: 'show' },
          15000
        );
        poe2League = typeof st2.league === 'string' ? st2.league : null;
      } catch {
        poe2League = null;
      }
      const sess = st1.session as Record<string, unknown> | undefined;
      summary.tradeMcp = {
        connected: true,
        poe1League: typeof st1.league === 'string' ? st1.league : null,
        poe2League,
        sessionPresent: typeof sess?.present === 'boolean' ? sess.present : null,
        rateLimit: this.marketQueue.getSnapshot(),
        error: null
      };
    } catch (err) {
      summary.tradeMcp.error = err instanceof Error ? err.message : String(err);
    }

    try {
      const stA = await this.callRaw<Record<string, unknown>>(this.appraisal, 'status', {}, 15000);
      summary.appraisalMcp = {
        connected: true,
        poe1Only: true,
        snapshotId: typeof stA.snapshotId === 'string' ? stA.snapshotId : null,
        league: typeof stA.league === 'string' ? stA.league : null,
        itemCount: typeof stA.items === 'number' ? stA.items : null,
        error: null
      };
    } catch (err) {
      summary.appraisalMcp.error = err instanceof Error ? err.message : String(err);
    }

    try {
      const stP = await this.callRaw<Record<string, unknown>>(this.pobCalc, 'pob_status', {}, 15000);
      const poe1 = stP.poe1 as Record<string, unknown> | undefined;
      const poe2 = stP.poe2 as Record<string, unknown> | undefined;
      summary.pobCalcMcp = {
        connected: true,
        poe1Available: Boolean(poe1?.available),
        poe2Available: Boolean(poe2?.available),
        poe1Loaded: typeof poe1?.loadedBuild === 'string' ? poe1.loadedBuild : null,
        poe2Loaded: typeof poe2?.loadedBuild === 'string' ? poe2.loadedBuild : null,
        error: null
      };
    } catch (err) {
      if (summary.pobCalcMcp) {
        summary.pobCalcMcp.error = err instanceof Error ? err.message : String(err);
      }
    }

    try {
      const stN = await this.callRaw<Record<string, unknown>>(this.ninja, 'ninja_status', {}, 15000);
      const n1 = stN.poe1 as Record<string, unknown> | undefined;
      const n2 = stN.poe2 as Record<string, unknown> | undefined;
      summary.ninjaMcp = {
        connected: true,
        poe1League: typeof n1?.primaryLeague === 'string' ? n1.primaryLeague : null,
        poe2League: typeof n2?.primaryLeague === 'string' ? n2.primaryLeague : null,
        benchmarkCount: typeof stN.benchmarkCount === 'number' ? stN.benchmarkCount : 0,
        error: null
      };
    } catch (err) {
      if (summary.ninjaMcp) {
        summary.ninjaMcp.error = err instanceof Error ? err.message : String(err);
      }
    }

    return summary;
  }

  async getNinjaMetaOverview(opts: {
    game: GameId;
    league?: string;
    ascendancy?: string;
    includeHardcoreAndSsf?: boolean;
    forceRefresh?: boolean;
  }): Promise<NinjaLeagueMetaOverview[]> {
    const res = await this.callRaw<{ overviews?: NinjaLeagueMetaOverview[] }>(
      this.ninja,
      'ninja_meta_overview',
      {
        game: opts.game,
        ...(opts.league ? { league: opts.league } : {}),
        ...(opts.ascendancy ? { ascendancy: opts.ascendancy } : {}),
        includeHardcoreAndSsf: opts.includeHardcoreAndSsf ?? true,
        ...(opts.forceRefresh ? { forceRefresh: true } : {})
      },
      20000
    );
    return res.overviews ?? [];
  }

  async listBenchmarks(game?: GameId): Promise<BenchmarkSummary[]> {
    const res = await this.callRaw<{ benchmarks?: BenchmarkSummary[] }>(
      this.ninja,
      'benchmark_list',
      game ? { game } : {},
      15000
    );
    return res.benchmarks ?? [];
  }

  async importBenchmark(opts: {
    game: GameId;
    xmlPath?: string;
    pobbInUrl?: string;
    pobCode?: string;
    browserBundleJson?: string;
    title?: string;
    tags?: string[];
    notes?: string;
  }): Promise<BenchmarkSummary[]> {
    const res = await this.callRaw<{ imported?: BenchmarkSummary[] }>(
      this.ninja,
      'benchmark_import',
      opts as unknown as Record<string, unknown>,
      30000
    );
    return res.imported ?? [];
  }

  async diffBenchmark(opts: {
    game: GameId;
    playerXmlPath: string;
    benchmarkId: string;
    itemSetId?: string;
    skillSetId?: string;
    treeSpecIndex?: number;
    tier?: BenchmarkTier;
    excludeMageblood?: boolean;
  }): Promise<BenchmarkDiffReport> {
    const res = await this.callRaw<{ diff: BenchmarkDiffReport }>(
      this.ninja,
      'benchmark_diff',
      opts as unknown as Record<string, unknown>,
      30000
    );
    return res.diff;
  }

  async discoverBenchmarks(opts: {
    game: GameId;
    ascendancy?: string;
    skillQuery?: string;
    exclude?: string[];
    preset?: 'sleeper' | 'league_start' | 'boss_killer' | 'hc_tank';
    onlyWithPobbIn?: boolean;
    limit?: number;
    autoImportTop?: number;
    forceRefresh?: boolean;
  }): Promise<{
    url: string;
    fromCache: boolean;
    fetchedAt: string;
    appliedExclude?: string[];
    appliedPreset?: 'sleeper' | 'league_start' | 'boss_killer' | 'hc_tank' | null;
    guides: DiscoveredBuildGuide[];
    imported: BenchmarkSummary[];
    importErrors: Array<{ url: string; error: string }>;
  }> {
    return this.callRaw(
      this.ninja,
      'benchmark_discover',
      opts as unknown as Record<string, unknown>,
      45000
    );
  }

  async refreshBenchmarks(opts: {
    game?: GameId;
    benchmarkId?: string;
  }): Promise<{
    checked: number;
    updated: Array<{ id: string; title: string; oldHash: string | null; newHash: string | null }>;
    unchanged: Array<{ id: string; title: string }>;
    failed: Array<{ id: string; title: string; error: string }>;
  }> {
    return this.callRaw(
      this.ninja,
      'benchmark_refresh',
      opts as unknown as Record<string, unknown>,
      45000
    );
  }

  async restartPobCalc(): Promise<void> {
    const slot = this.pobCalc;
    try {
      if (slot.client) await slot.client.close();
    } catch {
      // ignore
    }
    try {
      if (slot.transport) await slot.transport.close();
    } catch {
      // ignore
    }
    slot.client = null;
    slot.transport = null;
    slot.connecting = null;
  }

  async closeAll(): Promise<void> {
    for (const slot of [this.character, this.trade, this.appraisal, this.pobCalc, this.ninja]) {
      try {
        if (slot.client) await slot.client.close();
      } catch {
        // ignore
      }
      try {
        if (slot.transport) await slot.transport.close();
      } catch {
        // ignore
      }
      slot.client = null;
      slot.transport = null;
    }
  }
}

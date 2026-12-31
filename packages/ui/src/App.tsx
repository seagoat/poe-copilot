import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createTransport, type CopilotHostCapabilities, type CopilotTransport } from './transport';
import type {
  AppraisalCandidate,
  AppraisalResult,
  CopilotDashboardState,
  DiagnosticGap,
  GameId,
  ItemAnnotation,
  ItemEvalStatus,
  MyMarketPayload,
  PinnedBenchmark,
  PobAgGearEntry,
  PobSpectreEntry,
  PobVisceraEntry,
  ShoppingListItem,
  StashLayoutItem,
  StashLayoutPayload,
  TodoItem,
  TradeCacheMode,
  TradeQueryHint,
  TradeSearchResult
} from '@poe-copilot/core';
import { formatShortPrice } from './formatPrice';
import { BenchmarkView } from './BenchmarkView';
import { LayoutView } from './LayoutView';
import { PobWorkbench } from './PobWorkbench';
import { PobEnginePanel, type PobEnvStatusPayload } from './PobEnginePanel';
import { HistoryPanel } from './HistoryView';
import { SlotUpgradeAdvisor } from './SlotUpgradeAdvisor';
import { ToolkitView } from './ToolkitView';

type TabKey = 'character' | 'benchmark' | 'diagnostics' | 'todos' | 'gear' | 'trade' | 'toolkit';

const TAB_KEYS: TabKey[] = ['character', 'benchmark', 'diagnostics', 'todos', 'gear', 'trade', 'toolkit'];

type SkillRow = CopilotDashboardState['snapshot']['skills'][number];

const SOCKET_COLOURS: Record<string, string> = { W: '#e9eef5', B: '#5b8def', R: '#e05252', G: '#3fb950' };

/** PoE1: gems only affect gems inside the same link group, ordered by socket index. */
function groupSkillsByParent(skills: SkillRow[]): Map<string, SkillRow[]> {
  const groups = new Map<string, SkillRow[]>();
  for (const skill of skills) {
    const key = skill.groupId ?? `${skill.slot ?? '?'}:0`;
    const list = groups.get(key) ?? [];
    list.push(skill);
    groups.set(key, list);
  }
  return new Map(
    [...groups.entries()].map(([key, list]) => [
      key,
      [...list].sort((a, b) => (a.socketIndex ?? 0) - (b.socketIndex ?? 0))
    ])
  );
}

/** Coloured socket dots: W/B/R/G are the in-game socket colours. */
function socketDots(colours: string[] | null | undefined) {
  if (!colours || colours.length === 0) return null;
  return colours.map((colour, index) => (
    <span
      key={`${colour}-${index}`}
      title={colour}
      style={{ width: 8, height: 8, borderRadius: '50%', display: 'inline-block', background: SOCKET_COLOURS[colour] ?? '#666', boxShadow: 'inset 0 0 0 1px rgba(0,0,0,0.35)' }}
    />
  ));
}

function extractStructured<T>(result: { structuredContent?: unknown; content?: Array<{ type?: string; text?: string }>; isError?: boolean } | null | undefined): { ok: boolean; data?: T; errorText?: string } {
  if (!result) return { ok: false, errorText: '空响应' };
  const text = Array.isArray(result.content)
    ? result.content.find((c) => c?.type === 'text' && typeof c.text === 'string')?.text ?? ''
    : '';
  if (result.isError) {
    return { ok: false, errorText: text || '工具调用失败' };
  }
  if (result.structuredContent && typeof result.structuredContent === 'object') {
    return { ok: true, data: result.structuredContent as T };
  }
  if (text) {
    try {
      return { ok: true, data: JSON.parse(text) as T };
    } catch {
      return { ok: false, errorText: text };
    }
  }
  return { ok: false, errorText: '未收到结构化数据' };
}

interface SessionStatusPayload {
  present: boolean;
  expired: boolean;
  savedAt: string | null;
  sessionFile: string | null;
  pipelineRoot: string | null;
  targetCharacter: string | null;
  accountName: string | null;
  league: string | null;
  hint: string;
  lastFailure: { snapshotId?: string; at?: string | null; error?: string | null } | null;
}

interface SessionCheckPayload {
  status: SessionStatusPayload | null;
  probe?: { ok?: boolean; message?: string } | null;
}

function isDashboardState(val: unknown): val is CopilotDashboardState {  return Boolean(
    val &&
      typeof val === 'object' &&
      'snapshot' in val &&
      'report' in val &&
      'activeGoal' in val
  );
}

export function AppView() {
  const transportRef = useRef<CopilotTransport | null>(null);
  /** Set once the saved UI state has been applied, so restoring never writes back first. */
  const uiSaveReady = useRef(false);
  const [connected, setConnected] = useState(false);
  const [caps, setCaps] = useState<CopilotHostCapabilities | null>(null);
  const [transportKind, setTransportKind] = useState<CopilotTransport['kind'] | null>(null);
  const [state, setState] = useState<CopilotDashboardState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  // Last dashboard state that reached React; the boot path uses it to detect a stale
  // restored snapshot without waiting for the next render.
  const lastLoadedStateRef = useRef<CopilotDashboardState | null>(null);
  const [tab, setTab] = useState<TabKey>('character');
  const [contextAttached, setContextAttached] = useState<string | null>(null);

  // TODO quick add
  const [newTodoTitle, setNewTodoTitle] = useState('');
  const [newTodoDetail, setNewTodoDetail] = useState('');
  const [newTodoPriority, setNewTodoPriority] = useState<'P0' | 'P1' | 'P2'>('P1');

  // Gear / Appraisal / 1:1 Layout state
  const [gearListFilter, setGearListFilter] = useState<'all' | 'equipment' | 'inventory' | 'stash' | 'market' | 'upgrades'>('all');
  const [gearSearch, setGearSearch] = useState('');
  const [selectedItemKey, setSelectedItemKey] = useState<string | null>(null);
  const [sessionStatus, setSessionStatus] = useState<SessionStatusPayload | null>(null);
  const [sessionProbe, setSessionProbe] = useState<{ ok: boolean; message: string } | null>(null);
  const [sessionBusy, setSessionBusy] = useState(false);
  const [showSessionEditor, setShowSessionEditor] = useState(false);
  const [sessionCookieDraft, setSessionCookieDraft] = useState('');
  const [sessionSaveBusy, setSessionSaveBusy] = useState(false);
  const [accountDraft, setAccountDraft] = useState('');
  const [characterDraft, setCharacterDraft] = useState('');
  const [leagueDraft, setLeagueDraft] = useState('');
  const [accountBusy, setAccountBusy] = useState(false);
  const [poe2CharacterDraft, setPoe2CharacterDraft] = useState('');
  const [poe2ShareDraft, setPoe2ShareDraft] = useState('');
  const [poe2AddBusy, setPoe2AddBusy] = useState(false);
  const [stashCandidates, setStashCandidates] = useState<AppraisalCandidate[]>([]);
  const [appraisals, setAppraisals] = useState<Record<string, AppraisalResult>>({});
  const [appraisingKey, setAppraisingKey] = useState<string | null>(null);
  const [appraisingSeconds, setAppraisingSeconds] = useState(0);
  const [stashLayout, setStashLayout] = useState<StashLayoutPayload | null>(null);
  const [layoutLoading, setLayoutLoading] = useState(false);
  const [poe2ScanBusy, setPoe2ScanBusy] = useState<'current' | 'all_pages' | null>(null);
  const [activeStashTab, setActiveStashTab] = useState<number | undefined>(undefined);
  const [annotations, setAnnotations] = useState<Record<string, ItemAnnotation>>({});

  // Trade state
  const [tradeTerm, setTradeTerm] = useState('');
  const [tradeName, setTradeName] = useState('');
  const [tradeType, setTradeType] = useState('');
  const [tradeMaxPrice, setTradeMaxPrice] = useState('');
  const [tradeCurrency, setTradeCurrency] = useState('divine');
  const [tradeCachePreset, setTradeCachePreset] = useState<'cache_6h' | 'cache_24h' | 'live' | 'cache_only'>('cache_6h');
  const [tradeResult, setTradeResult] = useState<TradeSearchResult | null>(null);
  const [tradeBusy, setTradeBusy] = useState(false);

  // Personal market stall & completed sales (C-14)
  const [myMarket, setMyMarket] = useState<MyMarketPayload | null>(null);
  const [myMarketBusy, setMyMarketBusy] = useState(false);
  const [myMarketSubTab, setMyMarketSubTab] = useState<'listings' | 'sales'>('listings');

  // Persistent Trade Shopping List
  const [scanningShopId, setScanningShopId] = useState<string | null>(null);
  const [showBoughtShop, setShowBoughtShop] = useState(false);

  // Compact collapsible Character Dossier ledger
  const [dossierExpanded, setDossierExpanded] = useState(false);
  const [dossierFilter, setDossierFilter] = useState<'all' | 'blocked' | 'active'>('all');

  // PoB export job flag (simulator & structured supplement UI live in PobWorkbench)
  const [pobExportBusy, setPobExportBusy] = useState(false);
  // PoB1 / PoB2 engine management drawer state
  const [showPobEnginePanel, setShowPobEnginePanel] = useState(false);
  const [pobEnvStatus, setPobEnvStatus] = useState<PobEnvStatusPayload | null>(null);
  // Persisted per-game character snapshot selection (for Character Switcher)
  const savedSnapshotsByGameRef = useRef<Partial<Record<GameId, string>>>({});
  /** Which game the panel was last on; restored from shared ui-state so opening
   * the panel resumes PoE2 instead of always booting PoE1. */
  const bootGameRef = useRef<GameId>('poe1');
  /** true once the shared ui-state has been read; the boot load waits for it. */
  const [uiRestored, setUiRestored] = useState(false);
  const [exportShareBusy, setExportShareBusy] = useState(false);

  const canMessage = Boolean(caps?.message);
  const canUpdateContext = Boolean(caps?.updateModelContext);
  const canCallServer = Boolean(caps?.serverTools);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => {
      setToastMsg((prev) => (prev === msg ? null : prev));
    }, 3500);
  }, []);

  const openExternalUrl = useCallback(
    async (url: string) => {
      if (!url) return;
      try {
        const opened = await transportRef.current?.openLink?.(url);
        if (opened) return;
      } catch {
        // fall through to window.open / clipboard
      }
      try {
        const win = window.open(url, '_blank', 'noopener,noreferrer');
        if (win) return;
      } catch {
        // blocked by sandboxed iframe
      }
      try {
        await navigator.clipboard.writeText(url);
        showToast('宿主拦截了外链弹窗，已复制市集链接到剪贴板，请直接粘贴到浏览器打开');
      } catch {
        setErrorMsg(`无法自动打开外链，请手动复制：${url}`);
      }
    },
    [showToast]
  );

  useEffect(() => {
    if (!connected || !canCallServer) return;
    const transport = transportRef.current;
    if (!transport) return;
    void transport
      .callTool('app_pob_env_status', { checkRemote: false })
      .then((raw) => {
        const parsed = extractStructured<PobEnvStatusPayload>(raw as Parameters<typeof extractStructured>[0]);
        if (parsed.ok && parsed.data) setPobEnvStatus(parsed.data);
      })
      .catch(() => {
        // non-blocking initial probe
      });
  }, [connected, canCallServer]);

  const callServer = useCallback(
    async <T,>(name: string, args: Record<string, unknown> = {}): Promise<T> => {
      const transport = transportRef.current;
      if (!transport) throw new Error('尚未连接宿主');
      const raw = await transport.callTool(name, args);
      const parsed = extractStructured<T>(raw as Parameters<typeof extractStructured>[0]);
      if (!parsed.ok || parsed.data === undefined) {
        throw new Error(parsed.errorText || `调用 ${name} 失败`);
      }
      return parsed.data;
    },
    []
  );

  const loadState = useCallback(
    async (opts: { game?: GameId; goalId?: string; snapshot?: string } = {}): Promise<boolean> => {
      setErrorMsg(null);
      setBusyLabel(`加载 ${opts.game ? opts.game.toUpperCase() : ''} 数据中...`);
      try {
        const next = await callServer<CopilotDashboardState>('app_load_state', opts);
        lastLoadedStateRef.current = next;
        setState(next);
        setAnnotations(next.annotations ?? {});
        setStashLayout(null);
        setActiveStashTab(undefined);
        setTradeResult(null);
        setMyMarket(null);
        setStashCandidates([]);
        // Resume on this game next time the panel opens.
        savedSnapshotsByGameRef.current = {
          ...savedSnapshotsByGameRef.current,
          [next.game]: next.snapshot.snapshotId
        };
        const activeGame = next.game;
        void transportRef.current?.saveUiState?.({
          activeGame,
          activeSnapshotByGame: savedSnapshotsByGameRef.current
        });
        return true;
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
        return false;
      } finally {
        setLoading(false);
        setBusyLabel(null);
      }
    },
    [callServer]
  );

  useEffect(() => {
    const transport = createTransport();
    transportRef.current = transport;

    // Register ALL handlers BEFORE connect() so no host notification is missed
    transport.onToolInput(() => {
      setLoading(true);
    });

    transport.onToolResult((result) => {
      const parsed = extractStructured<Record<string, unknown>>(
        result as Parameters<typeof extractStructured>[0]
      );
      if (parsed.ok && parsed.data) {
        if (isDashboardState(parsed.data)) {
          setState(parsed.data);
          setAnnotations(parsed.data.annotations ?? {});
          savedSnapshotsByGameRef.current = {
            ...savedSnapshotsByGameRef.current,
            [parsed.data.game]: parsed.data.snapshot.snapshotId
          };
          // Never clobber ui-state.json before initial loadUiState() has completed.
          if (uiSaveReady.current) {
            void transport.saveUiState?.({
              activeGame: parsed.data.game,
              activeSnapshotByGame: savedSnapshotsByGameRef.current
            });
          }
          setErrorMsg(null);
        } else if (parsed.data.dashboard && isDashboardState(parsed.data.dashboard)) {
          setState(parsed.data.dashboard);
          setAnnotations(parsed.data.dashboard.annotations ?? {});
          setErrorMsg(null);
        }
      } else if (parsed.errorText) {
        setErrorMsg(parsed.errorText);
      }
      setLoading(false);
    });

    transport.onToolCancelled(() => {
      setLoading(false);
      setBusyLabel(null);
    });

    (async () => {
      try {
        const hostCaps = await transport.connect();
        setConnected(true);
        setCaps(hostCaps);
        setTransportKind(transport.kind);
        // Resume the panel the other harness left off on (shared ui-state.json).
        try {
          const saved = await transport.loadUiState?.();
          const restored = saved?.ui?.activeTab;
          if (typeof restored === 'string' && TAB_KEYS.includes(restored as TabKey)) {
            setTab(restored as TabKey);
          }
          const savedSnaps = saved?.ui?.activeSnapshotByGame;
          if (savedSnaps && typeof savedSnaps === 'object') {
            savedSnapshotsByGameRef.current = {
              ...(savedSnaps as Partial<Record<GameId, string>>),
              ...savedSnapshotsByGameRef.current
            };
          }
          const savedGame = saved?.ui?.activeGame;
          if (savedGame === 'poe1' || savedGame === 'poe2') {
            bootGameRef.current = savedGame;
          }
        } catch {
          // UI state is a convenience; never block the panel on it.
        }
        uiSaveReady.current = true;
        setUiRestored(true);
      } catch (err) {
        setErrorMsg(
          `无法连接 ${transport.kind === 'dsh' ? 'DSH' : 'Antigravity'} 宿主：${err instanceof Error ? err.message : String(err)}`
        );
        setLoading(false);
      }
    })();
  }, []);

  // Persist the active panel so the other harness opens on the same page.
  useEffect(() => {
    if (!connected || !uiSaveReady.current) return;
    const transport = transportRef.current;
    if (!transport?.saveUiState) return;
    const timer = window.setTimeout(() => {
      void transport.saveUiState?.({ activeTab: tab });
    }, 800);
    return () => window.clearTimeout(timer);
  }, [tab, connected]);

  // Fallback load if connected on a surface without initial ontoolresult
  useEffect(() => {
    if (!connected || !uiRestored || state || !canCallServer) return;
    const timer = setTimeout(() => {
      if (state) return;
      const bootGame = bootGameRef.current;
      const savedSnap = savedSnapshotsByGameRef.current[bootGame];
      void (async () => {
        const ok = await loadState({ game: bootGame, ...(savedSnap ? { snapshot: savedSnap } : {}) });
        if (ok) {
          // The saved snapshot can be days old: history knows the latest one. Follow it
          // on boot so the panel and the evaluation do not silently use stale data.
          const loaded = lastLoadedStateRef.current;
          const latest = loaded?.history?.latestSnapshotId;
          if (loaded?.history?.outdated && latest && latest !== loaded.snapshot.snapshotId) {
            const switched = await loadState({ game: loaded.game, snapshot: latest });
            if (switched) {
              showToast(`已自动切到最新快照 ${latest}（保存的 ${loaded.snapshot.snapshotId} 已落后）`);
            }
          }
        }
        if (!ok && bootGame !== 'poe1') {
          // PoE2 may have no configured share code / snapshot on this machine.
          const fallbackSnap = savedSnapshotsByGameRef.current.poe1;
          await loadState({ game: 'poe1', ...(fallbackSnap ? { snapshot: fallbackSnap } : {}) });
        }
      })();
    }, 600);
    return () => clearTimeout(timer);
  }, [connected, uiRestored, state, canCallServer, loadState]);

  const handleSelectCharacter = useCallback(
    async (snapshotId: string) => {
      if (!state || !snapshotId || snapshotId === state.snapshot.snapshotId) return;
      // The pipeline target (account + character) is config, not the cookie: align it
      // with whichever character the user just picked, otherwise the next fetch uses
      // the old account and dies with 401.
      const target = state.availableCharacters?.find((c) => c.latestSnapshotId === snapshotId);
      if (state.game === 'poe1' && target?.accountName && target.accountName !== state.snapshot.accountName) {
        try {
          await callServer('switch_account', {
            accountName: target.accountName,
            characterName: target.name
          });
          showToast(`已切到账号 ${target.accountName} / 角色 ${target.name}`);
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : String(err));
        }
      }
      savedSnapshotsByGameRef.current = {
        ...savedSnapshotsByGameRef.current,
        [state.game]: snapshotId
      };
      void transportRef.current?.saveUiState?.({
        activeSnapshotByGame: savedSnapshotsByGameRef.current
      });
      await loadState({ game: state.game, snapshot: snapshotId });
    },
    [state, loadState, callServer, showToast]
  );

  const handleExportShareHtml = useCallback(async () => {
    if (!state) return;
    setExportShareBusy(true);
    setErrorMsg(null);
    try {
      const res = await callServer<{
        path: string;
        fileName: string;
        bytes: number;
        html: string;
      }>('app_export_share_html', {
        game: state.game,
        goalId: state.activeGoal.id,
        snapshot: state.snapshot.snapshotId
      });
      // Trigger browser file download when supported, and always show saved disk path
      try {
        const blob = new Blob([res.html], { type: 'text/html;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = res.fileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      } catch {
        // sandboxed iframe may disallow anchor downloads; file is already saved on disk
      }
      showToast(`已导出分享页 (${(res.bytes / 1024).toFixed(1)}KB)：${res.path}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setExportShareBusy(false);
    }
  }, [state, callServer, showToast]);

  // Latest dashboard, readable from interval callbacks without re-arming them.
  const stateRef = useRef<CopilotDashboardState | null>(null);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  /** Reload the dashboard in place, keeping whatever character & sub-view the user is on. */
  const refreshInBackground = useCallback(async () => {
    const current = stateRef.current;
    if (!current) return;
    try {
      const next = await callServer<CopilotDashboardState>('app_load_state', {
        game: current.game,
        goalId: current.activeGoal.id,
        snapshot: current.snapshot.snapshotId
      });
      setState(next);
      setAnnotations(next.annotations ?? {});
    } catch {
      // A stale panel is better than an error banner for a background refresh.
    }
  }, [callServer]);

  // Cross-harness & chat-to-sidebar live sync: whenever chat tools or the other
  // harness write todos / annotations / pinned / dossiers to the shared data dir,
  // BOTH Antigravity and DSH panels pick up the change automatically (on window
  // focus, tab visibility restore, and every 15s) without requiring manual reload.
  useEffect(() => {
    const transport = transportRef.current;
    if (!connected || !transport?.stamp) return;
    let timer: number | undefined;
    let last = '';
    let inFlight = false;
    const tick = async (forceRefreshOnFirst = false): Promise<void> => {
      if (inFlight) return;
      inFlight = true;
      try {
        const stamp = await transport.stamp!();
        const key = JSON.stringify(stamp);
        if ((last && key !== last) || (forceRefreshOnFirst && !last && stateRef.current)) {
          void refreshInBackground();
        }
        last = key;
      } catch {
        // ignore transient failures; the next tick retries
      } finally {
        inFlight = false;
      }
    };
    // Immediately check on mount (recovers stale host-replayed ontoolresult!)
    const bootTimer = window.setTimeout(() => void tick(transportKind === 'antigravity'), 500);
    timer = window.setInterval(() => void tick(false), 15000);
    const onWake = () => {
      if (document.visibilityState !== 'hidden') void tick(false);
    };
    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onWake);
    return () => {
      window.clearTimeout(bootTimer);
      if (timer !== undefined) window.clearInterval(timer);
      window.removeEventListener('focus', onWake);
      document.removeEventListener('visibilitychange', onWake);
    };
  }, [connected, transportKind, refreshInBackground]);

  const sendChatPrompt = useCallback(
    async (text: string) => {
      const transport = transportRef.current;
      if (!transport?.sendMessage || !canMessage) return;
      try {
        await transport.sendMessage(text);
        showToast('已发送至对话');
      } catch (err) {
        setErrorMsg(`发送对话失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [canMessage, showToast]
  );

  const attachContext = useCallback(
    async (label: string, text: string) => {
      const transport = transportRef.current;
      if (!transport?.updateModelContext || !canUpdateContext) return;
      try {
        await transport.updateModelContext(text);
        setContextAttached(label);
        showToast(`已挂入上下文：${label}`);
      } catch (err) {
        setErrorMsg(`挂入上下文失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [canUpdateContext, showToast]
  );

  const clearContext = useCallback(async () => {
    const transport = transportRef.current;
    if (!transport?.clearModelContext || !canUpdateContext) return;
    await transport.clearModelContext();
    setContextAttached(null);
    showToast('已清空挂起上下文');
  }, [canUpdateContext, showToast]);

  const handleToggleTodo = async (todo: TodoItem) => {
    if (!state) return;
    const nextStatus = todo.status === 'done' ? 'open' : 'done';
    setState({
      ...state,
      todos: state.todos.map((t) => (t.id === todo.id ? { ...t, status: nextStatus } : t))
    });
    try {
      const res = await callServer<{ todo: TodoItem }>('app_toggle_todo', {
        id: todo.id,
        status: nextStatus,
        snapshotId: state.snapshot.snapshotId
      });
      setState((prev) =>
        prev
          ? { ...prev, todos: prev.todos.map((t) => (t.id === todo.id ? res.todo : t)) }
          : prev
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      void loadState({ game: state.game, goalId: state.activeGoal.id });
    }
  };

  const handleAddTodo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!state || !newTodoTitle.trim()) return;
    try {
      const res = await callServer<{ todo: TodoItem }>('app_add_todo', {
        game: state.game,
        goalId: state.activeGoal.id,
        title: newTodoTitle.trim(),
        detail: newTodoDetail.trim(),
        priority: newTodoPriority,
        boundSnapshotId: state.snapshot.snapshotId
      });
      setState({ ...state, todos: [...state.todos, res.todo] });
      setNewTodoTitle('');
      setNewTodoDetail('');
      showToast('已添加待办');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteTodo = async (id: string) => {
    if (!state) return;
    try {
      await callServer('app_delete_todo', { id });
      setState({ ...state, todos: state.todos.filter((t) => t.id !== id) });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const runTradeSearch = useCallback(
    async (hint: Partial<TradeQueryHint>) => {
      if (!state) return;
      // Sync search bar inputs so the user can see & refine the query right away
      setTradeTerm(hint.term ?? '');
      setTradeName(hint.name ?? '');
      setTradeType(hint.type ?? '');
      setTab('trade');
      setTradeBusy(true);
      setErrorMsg(null);
      try {
        const targetGame = hint.game ?? state.game;
        const contextLeague =
          targetGame === state.game ? state.context?.league ?? state.snapshot.character.league ?? undefined : undefined;
        const cacheMode: TradeCacheMode =
          tradeCachePreset === 'live'
            ? 'live'
            : tradeCachePreset === 'cache_only'
              ? 'cache_only'
              : 'prefer_cache';
        const maxAgeSec =
          tradeCachePreset === 'live'
            ? 0
            : tradeCachePreset === 'cache_24h'
              ? 86400
              : 21600;
        const res = await callServer<TradeSearchResult>('app_search_trade', {
          game: targetGame,
          league: contextLeague,
          name: hint.name,
          type: hint.type,
          term: hint.term,
          category: hint.category,
          rarity: hint.rarity,
          status: hint.status ?? 'securable',
          stats: hint.stats,
          price: hint.price,
          ilvl: hint.ilvl,
          corrupted: hint.corrupted,
          links: hint.links,
          limit: hint.limit ?? 10,
          cacheMode,
          maxAgeSec
        });
        setTradeResult(res);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setTradeBusy(false);
      }
    },
    [callServer, state, tradeCachePreset]
  );

  const loadMyMarket = useCallback(
    async (forceLive = false) => {
      if (!state) return;
      setMyMarketBusy(true);
      setErrorMsg(null);
      try {
        const res = await callServer<{ myMarket: MyMarketPayload }>('app_my_market', {
          game: state.game,
          league: state.context?.league ?? state.snapshot.character.league ?? undefined,
          accountName: state.context?.accountName ?? state.snapshot.accountName ?? undefined,
          mode: 'both',
          limit: 25,
          stagnantHours: 48,
          cacheMode: forceLive ? 'live' : 'prefer_cache',
          maxAgeSec: forceLive ? 0 : 900
        });
        setMyMarket(res.myMarket);
        showToast(
          res.myMarket.freshness?.source === 'cache'
            ? `已读取本地缓存的个人市集（${Math.max(1, Math.round((res.myMarket.freshness.ageSec || 0) / 60))} 分钟前）`
            : '已实时同步个人市集摊位与成交记录'
        );
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setMyMarketBusy(false);
      }
    },
    [callServer, showToast, state]
  );

  const handleScanShoppingItem = useCallback(
    async (item: ShoppingListItem, forceLive = false) => {
      if (!state) return;
      setScanningShopId(item.id);
      setErrorMsg(null);
      try {
        const res = await callServer<{
          item: ShoppingListItem;
          tradeResult: TradeSearchResult;
          items: ShoppingListItem[];
        }>('app_shopping_list', {
          action: 'scan',
          game: state.game,
          characterName: state.snapshot.character.name,
          id: item.id,
          cacheMode: forceLive ? 'live' : 'prefer_cache',
          maxAgeSec: forceLive ? 0 : 21600
        });
        setState((prev) => (prev ? { ...prev, shoppingList: res.items ?? prev.shoppingList } : prev));
        setTradeResult(res.tradeResult);
        showToast(
          `「${item.title}」扫盘完成：${res.item.lastQuote?.summaryText ?? '已更新'}（共 ${res.tradeResult.total} 件）`
        );
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setScanningShopId(null);
      }
    },
    [callServer, showToast, state]
  );

  const handleToggleShoppingItem = useCallback(
    async (item: ShoppingListItem) => {
      if (!state) return;
      try {
        const res = await callServer<{ items: ShoppingListItem[] }>('app_shopping_list', {
          action: 'toggle',
          game: state.game,
          characterName: state.snapshot.character.name,
          id: item.id
        });
        setState((prev) => (prev ? { ...prev, shoppingList: res.items ?? prev.shoppingList } : prev));
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    },
    [callServer, state]
  );

  const handleRemoveShoppingItem = useCallback(
    async (item: ShoppingListItem) => {
      if (!state) return;
      try {
        const res = await callServer<{ items: ShoppingListItem[] }>('app_shopping_list', {
          action: 'remove',
          game: state.game,
          characterName: state.snapshot.character.name,
          id: item.id
        });
        setState((prev) => (prev ? { ...prev, shoppingList: res.items ?? prev.shoppingList } : prev));
        showToast(`已移除采购项「${item.title}」`);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    },
    [callServer, showToast, state]
  );

  const handleSaveCurrentSearchToShopping = useCallback(async () => {
    if (!state || (!tradeTerm.trim() && !tradeName.trim() && !tradeType.trim())) return;
    const title = [tradeName.trim(), tradeType.trim(), tradeTerm.trim()].filter(Boolean).join(' · ');
    const maxNum = Number(tradeMaxPrice);
    try {
      const res = await callServer<{ items: ShoppingListItem[] }>('app_shopping_list', {
        action: 'upsert',
        game: state.game,
        characterName: state.snapshot.character.name,
        title,
        priority: 'P1',
        targetBudget: Number.isFinite(maxNum) && maxNum > 0 ? `≤${maxNum} ${tradeCurrency}` : undefined,
        query: {
          game: state.game,
          name: tradeName.trim() || undefined,
          type: tradeType.trim() || undefined,
          term: tradeTerm.trim() || undefined,
          status: 'securable',
          price: Number.isFinite(maxNum) && maxNum > 0 ? { max: maxNum, currency: tradeCurrency } : undefined
        },
        tradeUrl: tradeResult?.tradeUrl ?? undefined
      });
      setState((prev) => (prev ? { ...prev, shoppingList: res.items ?? prev.shoppingList } : prev));
      showToast(`已存入采购清单：${title}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }, [callServer, showToast, state, tradeCurrency, tradeMaxPrice, tradeName, tradeResult, tradeTerm, tradeType]);

  const handleManualTradeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!tradeTerm.trim() && !tradeName.trim() && !tradeType.trim()) return;
    const maxNum = Number(tradeMaxPrice);
    void runTradeSearch({
      term: tradeTerm.trim() || undefined,
      name: tradeName.trim() || undefined,
      type: tradeType.trim() || undefined,
      price: Number.isFinite(maxNum) && maxNum > 0 ? { max: maxNum, currency: tradeCurrency } : undefined
    });
  };

  const loadStashLayout = useCallback(
    async (
      game: GameId,
      tabIndex?: number,
      snapshotId?: string,
      scanMode?: 'cached' | 'current' | 'all_pages'
    ) => {
      setLayoutLoading(true);
      if (game === 'poe2' && (scanMode === 'current' || scanMode === 'all_pages')) {
        setPoe2ScanBusy(scanMode);
      }
      setErrorMsg(null);
      try {
        const snap = snapshotId ?? stateRef.current?.snapshot.snapshotId;
        const args: Record<string, unknown> = { game, allTabs: true };
        if (snap) args.snapshot = snap;
        if (tabIndex !== undefined) args.tab = tabIndex;
        if (game === 'poe2') {
          args.scanMode = scanMode ?? 'cached';
        }
        const res = await callServer<StashLayoutPayload>('app_load_stash_layout', args);
        setStashLayout(res);
        setAnnotations((prev) => ({ ...prev, ...(res.annotations ?? {}) }));
        if (res.activeTab) setActiveStashTab(res.activeTab.index);
        if (game === 'poe2' && scanMode === 'all_pages') {
          showToast(
            `PoE2 全量扫多页完成：共 ${res.counts.tabs} 页 / ${res.counts.stashItems} 件 + 背包 ${res.counts.inventoryItems} 件`
          );
        } else if (game === 'poe2' && scanMode === 'current') {
          showToast(
            `PoE2 当前页读取完成：已缓存 ${res.counts.tabs} 页 / ${res.counts.stashItems} 件 + 背包 ${res.counts.inventoryItems} 件`
          );
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setLayoutLoading(false);
        setPoe2ScanBusy(null);
      }
    },
    [callServer, showToast]
  );

  // 左侧 1:1 布局常驻在「装备与布局」tab，所以该 tab 一出现就要有布局数据
  // （包括从 ui-state 恢复到这个 tab 的情况，不依赖点击）。
  useEffect(() => {
    if (tab !== 'gear' || !state) return;
    if (
      stashLayout &&
      stashLayout.game === state.game &&
      stashLayout.snapshotId === state.snapshot.snapshotId
    ) {
      return;
    }
    void loadStashLayout(state.game, activeStashTab, state.snapshot.snapshotId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, state?.game, state?.snapshot.snapshotId]);

  // 右侧统一物品列表：人物 / 背包 / 全部仓库页（allTabs）三类来源
  const gearItems = useMemo<Array<{ item: StashLayoutItem; kind: 'equipment' | 'inventory' | 'stash' }>>(() => {
    if (!stashLayout) return [];
    const stashGrids = stashLayout.allTabs ?? (stashLayout.activeTab ? [stashLayout.activeTab] : []);
    return [
      ...stashLayout.equipment.map((item) => ({ item, kind: 'equipment' as const })),
      ...stashLayout.inventory.items.map((item) => ({ item, kind: 'inventory' as const })),
      ...stashGrids.flatMap((grid) => grid.items.map((item) => ({ item, kind: 'stash' as const })))
    ];
  }, [stashLayout]);

  // 左栏点选后，让右侧列表滚到对应行（否则选中了但看不到）
  useEffect(() => {
    if (!selectedItemKey) return;
    const node = document.querySelector(`[data-gear-key="${selectedItemKey}"]`);
    node?.scrollIntoView({ block: 'nearest' });
  }, [selectedItemKey]);

  // 登录态（POESESSID）：读取本机 session.txt 状态；probe=true 时做一次真实网络校验
  const loadSession = useCallback(
    async (probe: boolean) => {
      setSessionBusy(true);
      setErrorMsg(null);
      try {
        const res = await callServer<SessionCheckPayload>('session_check', { probe });
        setSessionStatus(res.status ?? null);
        setSessionProbe(res.probe ? { ok: Boolean(res.probe.ok), message: String(res.probe.message ?? '') } : null);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setSessionBusy(false);
      }
    },
    [callServer]
  );

  useEffect(() => {
    if (tab === 'character' && !sessionStatus) void loadSession(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  // 预填账号切换表单
  useEffect(() => {
    if (!sessionStatus) return;
    setAccountDraft((prev) => prev || sessionStatus.accountName || '');
    setCharacterDraft((prev) => prev || sessionStatus.targetCharacter || '');
    setLeagueDraft((prev) => prev || sessionStatus.league || '');
  }, [sessionStatus]);

  const applyAccountSwitch = async () => {
    if (!accountDraft.trim()) {
      setErrorMsg('请填账号名（如 PowerOWM#0380）');
      return;
    }
    setAccountBusy(true);
    setErrorMsg(null);
    try {
      await callServer('switch_account', {
        accountName: accountDraft.trim(),
        ...(characterDraft.trim() ? { characterName: characterDraft.trim() } : {}),
        ...(leagueDraft.trim() ? { league: leagueDraft.trim() } : {})
      });
      showToast(`已切换账号配置：${accountDraft.trim()}`);
      await loadSession(false);
      await loadState({ game: state?.game ?? 'poe1' });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setAccountBusy(false);
    }
  };

  // Add another PoE2 character channel from a WeGame share link. The share link
  // only carries the share_code token — the role name comes back from GetRoleInfo,
  // so the name field is an optional override. character-mcp persists the role in
  // data/share_codes/roles.json and it shows up in the character switcher.
  const applyAddPoe2Character = async () => {
    const shareLink = poe2ShareDraft.trim();
    const name = poe2CharacterDraft.trim();
    if (!shareLink) {
      setErrorMsg('请粘贴 WeGame 分享链接（或 share_code）');
      return;
    }
    setPoe2AddBusy(true);
    setErrorMsg(null);
    try {
      const res = await callServer<{
        fetched?: boolean;
        snapshotId?: string;
        characterName?: string;
        detectedName?: string | null;
        level?: number | null;
        className?: string | null;
        character?: { name?: string | null; level?: number | null; className?: string | null } | null;
      }>('app_add_poe2_character', {
        shareLink,
        ...(name ? { characterName: name } : {}),
        fetch: true
      });
      const who = res.character?.name ?? res.characterName ?? res.detectedName ?? name ?? '角色';
      const level = res.character?.level ?? res.level ?? null;
      const className = res.character?.className ?? res.className ?? null;
      const bits = [
        level ? `Lv${level}` : null,
        className ?? null,
        res.snapshotId ? `快照 ${res.snapshotId}` : null
      ].filter(Boolean);
      showToast(`已接入 PoE2 角色 ${who}${bits.length ? `（${bits.join(' · ')}）` : ''}`);
      setPoe2CharacterDraft('');
      setPoe2ShareDraft('');
      await loadState({ game: 'poe2', ...(res.snapshotId ? { snapshot: res.snapshotId } : {}) });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setPoe2AddBusy(false);
    }
  };

  // Antigravity 原地更新登录态：走 APP_ONLY 工具直接从侧边栏写本地 session.txt，永不进对话/模型上下文
  const handleSaveSessionCookie = async () => {
    const raw = sessionCookieDraft.trim();
    if (!raw) {
      setErrorMsg('请粘贴 32 位 POESESSID 或整段 Cookie');
      return;
    }
    setSessionSaveBusy(true);
    setErrorMsg(null);
    try {
      const res = await callServer<{
        ok: boolean;
        status?: SessionStatusPayload | null;
        probe?: { ok?: boolean; message?: string } | null;
      }>('app_update_session', { cookie: raw, probe: true });
      setSessionCookieDraft('');
      if (res.status) setSessionStatus(res.status);
      if (res.probe) {
        setSessionProbe({ ok: Boolean(res.probe.ok), message: String(res.probe.message ?? '') });
      }
      if (res.probe?.ok) {
        setShowSessionEditor(false);
        showToast('登录态已写入本地 session.txt 并校验通过');
        await loadState({
          game: state?.game ?? 'poe1',
          ...(state?.snapshot?.snapshotId ? { snapshot: state.snapshot.snapshotId } : {})
        });
      } else {
        showToast('已写入 session.txt，但网络校验未通过，请查看下方提示');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSessionSaveBusy(false);
    }
  };

  // 选中物品；若它在另一个仓库页，顺便切过去让 1:1 网格显示出它的位置
  const selectGearItem = (item: StashLayoutItem, kind: 'equipment' | 'inventory' | 'stash') => {
    setSelectedItemKey(item.itemKey);
    if (kind === 'stash' && item.tabIndex != null && item.tabIndex !== activeStashTab && state) {
      setActiveStashTab(item.tabIndex);
      void loadStashLayout(state.game, item.tabIndex);
    }
  };

  const handleAnnotateItem = useCallback(
    async (input: {
      itemKey: string;
      status: ItemEvalStatus;
      reason?: string;
      price?: number;
      currency?: string;
    }) => {
      if (!state) return;
      try {
        const res = await callServer<{ annotation: ItemAnnotation }>('app_annotate_item', {
          itemKey: input.itemKey,
          game: state.game,
          status: input.status,
          reason: input.reason,
          goalId: state.activeGoal.id,
          price: input.price,
          currency: input.currency
        });
        setAnnotations((prev) => {
          const next = { ...prev };
          if (res.annotation.status === 'unevaluated' && !res.annotation.market && !res.annotation.build) {
            delete next[input.itemKey];
          } else {
            next[input.itemKey] = res.annotation;
          }
          return next;
        });
        showToast('已更新物品评估标注');
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    },
    [callServer, showToast, state]
  );

  const handleAppraiseItem = async (
    itemKey: string,
    slot?: string | null,
    selection: 'lift' | 'probe' = 'lift'
  ) => {
    if (!state) return;
    if (state.game === 'poe2') {
      showToast('PoE2 物品估价规划中，当前仅支持 PoE1');
      return;
    }
    setAppraisingKey(itemKey);
    setAppraisingSeconds(0);
    setErrorMsg(null);
    const t0 = Date.now();
    const tick = setInterval(() => {
      setAppraisingSeconds(Math.floor((Date.now() - t0) / 1000));
    }, 1000);

    try {
      // Async start + poll avoids Antigravity host callServerTool timeout (40001) on cold base pools!
      const started = await callServer<{ jobId: string }>('app_start_appraisal', {
        game: state.game,
        itemKey,
        slot: slot ?? undefined,
        selection
      });

      const deadline = Date.now() + 240_000;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 1500));
        const poll = await callServer<{
          status: 'running' | 'done' | 'error';
          result?: AppraisalResult | null;
          annotation?: ItemAnnotation | null;
          error?: string | null;
        }>('app_poll_appraisal', { jobId: started.jobId });

        if (poll.status === 'done' && poll.result) {
          setAppraisals((prev) => ({ ...prev, [itemKey]: poll.result! }));
          if (poll.annotation) {
            setAnnotations((prev) => ({ ...prev, [itemKey]: poll.annotation! }));
          }
          showToast('估价完成并已同步贴标');
          return;
        }
        if (poll.status === 'error') {
          throw new Error(poll.error || '估价失败');
        }
      }
      throw new Error('估价任务超过 240 秒仍未返回，请稍后刷新查看缓存结果');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      clearInterval(tick);
      setAppraisingKey(null);
      setAppraisingSeconds(0);
    }
  };

  const handleLoadStashCandidates = async () => {
    if (!state || state.game !== 'poe1') return;
    setBusyLabel('读取仓库可估价稀有件...');
    setErrorMsg(null);
    try {
      const res = await callServer<{ items: AppraisalCandidate[] }>('app_list_appraisable', {
        game: 'poe1',
        scope: 'stash',
        limit: 40
      });
      setStashCandidates(res.items || []);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
    }
  };

  const handleCaptureFreshSnapshot = async (noStash = false, characterName?: string, accountName?: string) => {
    if (!state) return;
    const who = characterName ? `（${characterName}）` : '';
    const baseLabel =
      state.game === 'poe1'
        ? noStash
          ? `正在抓取 PoE1 角色快照${who}（跳过仓库）`
          : `正在抓取 PoE1 完整快照${who}（约 40-90 秒）`
        : '正在抓取 PoE2 WeGame 快照（约 2-4 秒）';
    const t0 = Date.now();
    setBusyLabel(`${baseLabel}... 0s`);
    setErrorMsg(null);
    const tick = setInterval(() => {
      setBusyLabel(`${baseLabel}... ${Math.floor((Date.now() - t0) / 1000)}s`);
    }, 1000);

    try {
      const started = await callServer<{ jobId: string }>('app_start_refresh', {
        game: state.game,
        noStash,
        goalId: state.activeGoal.id,
        ...(characterName ? { characterName } : {}),
        ...(accountName ? { accountName } : {})
      });
      const deadline = Date.now() + 200_000;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 1500));
        const poll = await callServer<{
          status: 'running' | 'done' | 'error';
          dashboard?: CopilotDashboardState | null;
          error?: string | null;
        }>('app_poll_refresh', { jobId: started.jobId });

        if (poll.status === 'done' && poll.dashboard) {
          setState(poll.dashboard);
          setAnnotations(poll.dashboard.annotations ?? {});
          setStashLayout(null);
          if (tab === 'gear') {
            void loadStashLayout(poll.dashboard.game, activeStashTab);
          }
          showToast(`新快照 ${poll.dashboard.snapshot.snapshotId} 已验收`);
          return;
        }
        if (poll.status === 'error') {
          throw new Error(poll.error || '快照抓取失败');
        }
      }
      throw new Error('快照抓取超过 200 秒仍未返回，请稍后点刷新检查');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      clearInterval(tick);
      setBusyLabel(null);
    }
  };

  const handleExportSnapshotPob = async (overrideMainSkill?: string) => {
    if (!state) return;
    const effectiveMainSkill = overrideMainSkill ?? state.activeGoal.mainSkill ?? undefined;
    setPobExportBusy(true);
    setErrorMsg(null);
    const t0 = Date.now();
    const skillTag = effectiveMainSkill ? `（主技能：${effectiveMainSkill}）` : '';
    setBusyLabel(`正在由 poe-character-mcp 导出快照 ${state.snapshot.snapshotId} 的 PoB XML${skillTag}... 0s`);
    const tick = setInterval(() => {
      setBusyLabel(
        `正在由 poe-character-mcp 导出快照 ${state.snapshot.snapshotId} 的 PoB XML${skillTag}... ${Math.floor((Date.now() - t0) / 1000)}s`
      );
    }, 1000);
    try {
      const started = await callServer<{ jobId: string }>('app_start_pob_export', {
        game: state.game,
        snapshotId: state.snapshot.snapshotId,
        goalId: state.activeGoal.id,
        ...(effectiveMainSkill ? { mainSkill: effectiveMainSkill } : {})
      });
      const deadline = Date.now() + 140_000;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 1500));
        const poll = await callServer<{
          status: 'running' | 'done' | 'error';
          dashboard?: CopilotDashboardState | null;
          translatedPct?: number | null;
          error?: string | null;
        }>('app_poll_pob_export', { jobId: started.jobId });
        if (poll.status === 'done' && poll.dashboard) {
          setState(poll.dashboard);
          showToast(
            `PoB 实算已同步快照 ${state.snapshot.snapshotId}${poll.translatedPct != null ? ` (词缀翻译 ${poll.translatedPct}%)` : ''}`
          );
          return;
        }
        if (poll.status === 'error') {
          throw new Error(poll.error || 'PoB XML 导出失败');
        }
      }
      throw new Error('PoB 导出超时（>140s），请稍后刷新重试');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      clearInterval(tick);
      setBusyLabel(null);
      setPobExportBusy(false);
    }
  };

  const handleSavePobSupplement = async (payload: {
    spectres: PobSpectreEntry[];
    animateGuardian: PobAgGearEntry[];
    graftOrMerc: Array<string | PobVisceraEntry>;
    customMods: string[];
    weaponSetNotes?: string;
    spiritNotes?: string;
  }) => {
    if (!state) return;
    setErrorMsg(null);
    try {
      const res = await callServer<{
        dashboard: CopilotDashboardState;
        syncedUpstream?: boolean;
        upstreamFile?: string | null;
        upstreamError?: string | null;
      }>('app_save_pob_supplement', {
        game: state.game,
        characterName: state.snapshot.character.name,
        snapshotId: state.snapshot.snapshotId,
        goalId: state.activeGoal.id,
        customMods: payload.customMods,
        entities: {
          spectres: payload.spectres,
          animateGuardian: payload.animateGuardian,
          graftOrMerc: payload.graftOrMerc,
          ...(payload.weaponSetNotes !== undefined ? { weaponSetNotes: payload.weaponSetNotes } : {}),
          ...(payload.spiritNotes !== undefined ? { spiritNotes: payload.spiritNotes } : {})
        }
      });
      if (res.dashboard) {
        setState(res.dashboard);
      }
      if (res.syncedUpstream) {
        const fileName = res.upstreamFile ? res.upstreamFile.split(/[\\/]/).pop() : null;
        showToast(
          `已持久化写入 character-mcp 侧表${fileName ? `（${fileName}）` : ''}，抓新快照不覆盖`
        );
      } else {
        setErrorMsg(
          `仅保存了本地缓存，未能写入 poe-character-mcp：${res.upstreamError || '未知原因'}`
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const presetHints = useMemo<TradeQueryHint[]>(() => {
    if (!state) return [];
    const out: TradeQueryHint[] = [];
    const seen = new Set<string>();
    for (const g of state.report.gaps) {
      if (g.tradeHint && !seen.has(g.tradeHint.label)) {
        seen.add(g.tradeHint.label);
        out.push(g.tradeHint);
      }
    }
    for (const r of state.report.roadmap) {
      if (r.tradeHint && !seen.has(r.tradeHint.label)) {
        seen.add(r.tradeHint.label);
        out.push(r.tradeHint);
      }
    }
    return out;
  }, [state]);

  const copyText = (text: string) => {
    navigator.clipboard?.writeText(text).then(
      () => showToast('已复制密语'),
      () => showToast('复制失败，请手动选中')
    );
  };

  const renderAppraisalCard = (res: AppraisalResult) => {
    const est = res.estimate;
    const priceText =
      est.price != null ? `${est.price} ${est.currency ?? ''}`.trim() : '样本不足';
    const formatSamplePrice = (p: unknown) => {
      if (p && typeof p === 'object') {
        const po = p as { amount?: number; currency?: string };
        return po.amount != null ? `${po.amount} ${po.currency ?? ''}`.trim() : '?';
      }
      return p != null ? String(p) : '?';
    };
    return (
      <div className="appraisal-box">
        <div className="card-header">
          <div>
            <strong className="appraisal-price-title">行情估价：{priceText}</strong>{' '}
            {est.label && <span className="badge badge-info">{est.label}</span>}{' '}
            {est.snipe && <span className="badge badge-magenta">疑似低价捡漏</span>}
          </div>
          {canMessage && (
            <button
              className="btn btn-xs btn-primary"
              onClick={() =>
                sendChatPrompt(
                  `这是我身上 ${res.target.slot ?? ''}「${res.target.name || res.target.baseType}」的估价结果：${priceText}（${est.label ?? ''}，区间 ${est.range[0] ?? '?'}~${est.range[1] ?? '?'} ${est.currency ?? ''}，同档 ${res.comparableCount} 件，生效词缀：${res.effectiveMods.join('；')}）。帮我评估是留用、微调还是卖掉换升级件？`
                )
              }
            >
              发对话算净成本
            </button>
          )}
        </div>
        <div className="muted">
          区间：{est.range[0] ?? '?'} ~ {est.range[1] ?? '?'} {est.currency ?? ''} · 同档 {res.comparableCount} 件 / 宽松 {res.looseCount} 件 · 池 {res.pool.count}/{res.pool.total}
          {res.pool.cached ? '（缓存命中）' : '（新建池）'}
        </div>
        {res.effectiveMods.length > 0 && (
          <div style={{ fontSize: 11.5 }}>
            <strong>生效词缀：</strong>
            {res.effectiveMods.join(' ｜ ')}
          </div>
        )}
        {res.samples.length > 0 && (
          <div className="mod-list">
            {res.samples.slice(0, 3).map((s, idx) => (
              <div key={idx} style={{ fontSize: 11 }}>
                • <strong>{formatSamplePrice(s.price)}</strong>
                {s.ilvl ? ` (ilvl ${s.ilvl})` : ''}
                {s.missing.length ? ` · 缺：${s.missing.slice(0, 2).join('、')}` : ''}
                {s.extra.length ? ` · 多：${s.extra.slice(0, 2).join('、')}` : ''}
              </div>
            ))}
          </div>
        )}
        {res.note && <div className="muted">{res.note}</div>}
      </div>
    );
  };

  if (loading && !state) {
    return (
      <div className="shell">
        <div className="main">
          <div className="card">
            <strong>正在加载 PoE Build Copilot...</strong>
            <div className="muted">连接上游 `poe-character-mcp` / `poe-trade-mcp` / `poe_appraisal` 并运行硬规则诊断</div>
          </div>
        </div>
      </div>
    );
  }

  if (!state) {
    return (
      <div className="shell">
        <div className="main">
          {errorMsg && <div className="banner error">{errorMsg}</div>}
          <div className="card">
            <strong>未加载到角色快照</strong>
            <div className="actions-row">
              <button className="btn btn-primary" onClick={() => loadState({ game: 'poe1' })}>
                加载 PoE1
              </button>
              <button className="btn" onClick={() => loadState({ game: 'poe2' })}>
                加载 PoE2
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const { report, snapshot, todos, activeGoal, upstream } = state;
  const openTodoCount = todos.filter((t) => t.status === 'open').length;

  return (
    <div className="shell">
      {/* Top Bar */}
      <header className="topbar">
        <div className="topbar-row">
          <div className="brand">
            <div className="game-switch">
              <button
                className={`game-btn ${state.game === 'poe1' ? 'active' : ''}`}
                disabled={Boolean(busyLabel)}
                onClick={() => {
                  const savedSnap = savedSnapshotsByGameRef.current.poe1;
                  void loadState({ game: 'poe1', ...(savedSnap ? { snapshot: savedSnap } : {}) });
                }}
              >
                PoE1
              </button>
              <button
                className={`game-btn ${state.game === 'poe2' ? 'active' : ''}`}
                disabled={Boolean(busyLabel)}
                onClick={() => {
                  const savedSnap = savedSnapshotsByGameRef.current.poe2;
                  void loadState({ game: 'poe2', ...(savedSnap ? { snapshot: savedSnap } : {}) });
                }}
              >
                PoE2
              </button>
            </div>
            <div style={{ minWidth: 0 }}>
              <div className="char-title-row">
                {state.availableCharacters && state.availableCharacters.filter((c) => c.hasSnapshot).length > 1 ? (
                  <select
                    className="char-select"
                    aria-label="切换本地角色"
                    disabled={Boolean(busyLabel)}
                    value={snapshot.snapshotId}
                    onChange={(e) => void handleSelectCharacter(e.target.value)}
                  >
                    {!state.availableCharacters.some((c) => c.latestSnapshotId === snapshot.snapshotId) && (
                      <option value={snapshot.snapshotId}>
                        {snapshot.character.name} · Lv{snapshot.character.level} {snapshot.character.className} ({snapshot.snapshotId})
                      </option>
                    )}
                    {state.availableCharacters.map((c) => {
                      const label = `${c.name}${c.level ? ` · Lv${c.level}` : ''}${c.className ? ` ${c.className}` : ''}${c.accountName ? ` (${c.accountName})` : ''}${!c.hasSnapshot ? ' [未抓快照]' : ''}`;
                      return (
                        <option
                          key={`${c.name}:${c.latestSnapshotId ?? 'none'}`}
                          value={c.latestSnapshotId ?? ''}
                          disabled={!c.hasSnapshot || !c.latestSnapshotId}
                        >
                          {label}
                        </option>
                      );
                    })}
                  </select>
                ) : (
                  <div className="char-title">
                    {snapshot.character.name} · Lv{snapshot.character.level} {snapshot.character.className}
                  </div>
                )}
              </div>
              <div className="char-sub">
                {state.context?.league ?? snapshot.character.league ?? '未标注赛季'} · 快照 {snapshot.snapshotId}
                {state.context?.accountName ? ` · ${state.context.accountName}` : ''}
                {state.contextWarnings && state.contextWarnings.length > 0 ? ` · ⚠ ${state.contextWarnings.length}项同步告警` : ' · 上下文已对齐'}
              </div>
            </div>
          </div>

          <div className="actions-row">
            {state.wealth && (
              <button
                className="btn btn-xs"
                onClick={() => setTab('trade')}
                title={`流动可交易身家（快照 ${state.wealth.snapshotId}${state.wealth.fallbackUsed ? ' 自动回退含仓快照' : ''}）：神圣 ${state.wealth.liquidUnbound.divine}D / 混沌 ${state.wealth.liquidUnbound.chaos}C / 崇高 ${state.wealth.liquidUnbound.exalted} / 剥离 ${state.wealth.liquidUnbound.annul} / 棱光 ${state.wealth.liquidUnbound.prismaticCatalyst}${state.wealth.accountBound.divine || state.wealth.accountBound.chaos ? `；账号绑定不可交易：${state.wealth.accountBound.divine}D + ${state.wealth.accountBound.chaos}C` : ''}`}
                style={{ fontWeight: 600 }}
              >
                💰 {state.wealth.liquidUnbound.divine}D · {state.wealth.liquidUnbound.chaos}C
                {state.wealth.accountBound.divine > 0 && (
                  <span className="muted" style={{ marginLeft: 4, fontWeight: 400 }}>
                    (+{state.wealth.accountBound.divine}D绑)
                  </span>
                )}
              </button>
            )}
            {state.poe2Wealth && (
              <span
                className="badge badge-info"
                title={
                  `PoE2 赛季通货（快照 ${state.poe2Wealth.snapshotId ?? snapshot.snapshotId}）：神圣石 ${state.poe2Wealth.divine ?? '?'}D / 崇高石 ${state.poe2Wealth.exalted ?? '?'}` +
                  '。PoE2 没有公开仓库/背包 API，这是 WeGame 助手展示的赛季累计值，不是可交易身家的精确口径。'
                }
                style={{ alignSelf: 'center' }}
              >
                💰 {state.poe2Wealth.divine ?? '?'}D · {state.poe2Wealth.exalted ?? '?'}崇高
              </span>
            )}
            <button
              className={`btn btn-xs ${showPobEnginePanel ? 'btn-primary' : ''}`}
              disabled={!canCallServer}
              onClick={() => {
                const next = !showPobEnginePanel;
                setShowPobEnginePanel(next);
                if (next && !pobEnvStatus) {
                  void callServer<PobEnvStatusPayload>('app_pob_env_status', { checkRemote: false })
                    .then((res) => setPobEnvStatus(res))
                    .catch(() => {});
                }
              }}
              title={
                pobEnvStatus
                  ? `PoB1: ${pobEnvStatus.poe1.detail}${pobEnvStatus.poe1.root ? ` (${pobEnvStatus.poe1.root})` : ''}\nPoB2: ${pobEnvStatus.poe2.detail}${pobEnvStatus.poe2.root ? ` (${pobEnvStatus.poe2.root})` : ''}\n点击管理路径、检查更新或热重启计算引擎`
                  : '管理本地 PoB1 / PoB2 引擎路径、一键下载与检查更新'
              }
            >
              {(() => {
                const cur = pobEnvStatus ? pobEnvStatus[state.game] : null;
                const dot = !cur
                  ? '⚪'
                  : cur.status !== 'ready'
                    ? '🔴'
                    : cur.hasUpdate
                      ? '🟡'
                      : '🟢';
                return `${dot} PoB`;
              })()}
            </button>
            <button
              className="btn btn-xs"
              disabled={Boolean(busyLabel) || exportShareBusy}
              onClick={() => void handleExportShareHtml()}
              title="导出当前角色独立单文件 HTML（含面板/PoB实算/诊断/天赋建议/装备技能，不含登录凭证与仓库，可直接发给朋友）"
            >
              {exportShareBusy ? '导出中...' : '导出分享页'}
            </button>
            <button
              className="btn btn-xs"
              disabled={Boolean(busyLabel)}
              onClick={() => loadState({ game: state.game, goalId: activeGoal.id, snapshot: snapshot.snapshotId })}
              title="0 token 本地重算"
            >
              刷新
            </button>
            <button
              className="btn btn-xs btn-primary"
              disabled={Boolean(busyLabel)}
              onClick={() =>
                void handleCaptureFreshSnapshot(
                  false,
                  snapshot.character.name,
                  state.snapshot.accountName ?? undefined
                )
              }
              title={
                state.game === 'poe1'
                  ? '异步抓取当前角色的完整快照（先把流水线账号/角色切到面板里这个角色，约 40-90 秒）'
                  : '抓取 WeGame 最新 PoE2 快照'
              }
            >
              抓新快照
            </button>
            {state.game === 'poe1' && (
              <button
                className="btn btn-xs"
                disabled={Boolean(busyLabel)}
                onClick={() =>
                  void handleCaptureFreshSnapshot(
                    true,
                    snapshot.character.name,
                    state.snapshot.accountName ?? undefined
                  )
                }
                title="快速抓拍（仅角色与背包，跳过仓库页）"
              >
                仅抓角色
              </button>
            )}
          </div>
        </div>

        <nav className="tabs">
          <button className={`tab ${tab === 'character' ? 'active' : ''}`} onClick={() => setTab('character')}>
            角色
          </button>
          <button className={`tab ${tab === 'benchmark' ? 'active' : ''}`} onClick={() => setTab('benchmark')}>
            参考系
          </button>
          <button className={`tab ${tab === 'diagnostics' ? 'active' : ''}`} onClick={() => setTab('diagnostics')}>
            诊断缺口 ({report.summary.red}红/{report.summary.yellow}黄)
          </button>
          <button className={`tab ${tab === 'todos' ? 'active' : ''}`} onClick={() => setTab('todos')}>
            待办 ({openTodoCount})
          </button>
          <button
            className={`tab ${tab === 'gear' ? 'active' : ''}`}
            onClick={() => {
              setTab('gear');
              // 左侧 1:1 布局常驻，所以进 tab 就确保布局数据在手
              if (!stashLayout || stashLayout.game !== state.game) {
                void loadStashLayout(state.game, activeStashTab);
              }
            }}
          >
            装备与布局
          </button>
          <button className={`tab ${tab === 'trade' ? 'active' : ''}`} onClick={() => setTab('trade')}>
            市集速查
          </button>
          <button className={`tab ${tab === 'toolkit' ? 'active' : ''}`} onClick={() => setTab('toolkit')}>
            🧰 工具箱
          </button>
        </nav>
      </header>

      <main className="main">
        {busyLabel && <div className="banner info">{busyLabel}</div>}
        {toastMsg && <div className="banner info">{toastMsg}</div>}
        {showPobEnginePanel && (
          <PobEnginePanel
            activeGame={state.game}
            envStatus={pobEnvStatus}
            onStatusChange={setPobEnvStatus}
            onCallServer={callServer}
            onToast={showToast}
            onError={setErrorMsg}
            onEngineReadyRefresh={() => {
              void loadState({ game: state.game, goalId: activeGoal.id, snapshot: snapshot.snapshotId });
            }}
            onClose={() => setShowPobEnginePanel(false)}
          />
        )}
        {(tab === 'benchmark' || tab === 'todos') && state.dossier && (state.dossier.direction || state.dossier.decisions.length > 0) && (() => {
          const allDecisions = state.dossier.decisions;
          const blockedCount = allDecisions.filter((d) => d.verdict === 'rejected' || d.verdict === 'deferred').length;
          const activeCount = allDecisions.length - blockedCount;
          const visibleDecisions = allDecisions.filter((d) => {
            if (dossierFilter === 'blocked') return d.verdict === 'rejected' || d.verdict === 'deferred';
            if (dossierFilter === 'active') return d.verdict !== 'rejected' && d.verdict !== 'deferred';
            return true;
          });
          return (
            <div className="card" style={{ borderLeft: '3px solid var(--accent, #60a5fa)', padding: '8px 10px' }}>
              <div className="card-header" style={{ alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <strong>📌 角色方向</strong>
                  {state.pinnedBenchmark && (
                    <span className="badge badge-green" style={{ fontSize: 10 }}>
                      主路线：{state.pinnedBenchmark.itemSetTitle ?? state.pinnedBenchmark.benchmarkTitle}
                    </span>
                  )}
                  {allDecisions.length > 0 && (
                    <>
                      {activeCount > 0 && (
                        <span className="badge badge-info" style={{ fontSize: 10 }}>
                          ✅ 已采纳/完成 {activeCount}
                        </span>
                      )}
                      {blockedCount > 0 && (
                        <span className="badge badge-yellow" style={{ fontSize: 10 }}>
                          ⛔ 已否决/搁置 {blockedCount}
                        </span>
                      )}
                    </>
                  )}
                </div>
                {allDecisions.length > 0 && (
                  <button
                    className="btn btn-xs"
                    onClick={() => setDossierExpanded((v) => !v)}
                  >
                    {dossierExpanded ? '收起账本明细 ▲' : `展开方案评估账本 (${allDecisions.length}) ▼`}
                  </button>
                )}
              </div>
              {state.dossier.direction && (
                <div style={{ fontSize: 11.5, marginTop: 4, lineHeight: 1.45 }}>
                  <strong>当前主线：</strong>
                  {state.dossier.direction}
                </div>
              )}
              {state.dossier.stageNote && (
                <div className="muted" style={{ fontSize: 11, marginTop: 2, lineHeight: 1.4 }}>
                  <strong>当前阶段：</strong>
                  {state.dossier.stageNote}
                </div>
              )}
              {dossierExpanded && allDecisions.length > 0 && (
                <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--border, rgba(128,128,128,0.18))' }}>
                  <div className="actions-row" style={{ gap: 4, marginBottom: 6, flexWrap: 'wrap' }}>
                    <button
                      className={`btn btn-xs ${dossierFilter === 'all' ? 'btn-primary' : ''}`}
                      onClick={() => setDossierFilter('all')}
                    >
                      全部 ({allDecisions.length})
                    </button>
                    <button
                      className={`btn btn-xs ${dossierFilter === 'blocked' ? 'btn-primary' : ''}`}
                      onClick={() => setDossierFilter('blocked')}
                    >
                      ⛔ 已否决/搁置 ({blockedCount})
                    </button>
                    <button
                      className={`btn btn-xs ${dossierFilter === 'active' ? 'btn-primary' : ''}`}
                      onClick={() => setDossierFilter('active')}
                    >
                      ✅ 已采纳/备忘 ({activeCount})
                    </button>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {visibleDecisions.map((d) => {
                      const verdictBadge =
                        d.verdict === 'rejected'
                          ? { label: '❌ 已否决', cls: 'badge-red' }
                          : d.verdict === 'deferred'
                            ? { label: '⏸ 已搁置', cls: 'badge-yellow' }
                            : d.verdict === 'adopted'
                              ? { label: '✅ 已采纳', cls: 'badge-green' }
                              : d.verdict === 'done'
                                ? { label: '🏁 已完成', cls: 'badge-green' }
                                : { label: '📝 备忘', cls: 'badge-info' };
                      const dateStr = (d.updatedAt || d.createdAt || '').slice(0, 10);
                      const hasStructured = Boolean(d.problem || d.proposal || d.benefit || d.cost || d.reason || d.revisitWhen);
                      return (
                        <div
                          key={d.id}
                          style={{
                            fontSize: 11.5,
                            padding: '5px 8px',
                            borderRadius: 6,
                            background: 'rgba(128,128,128,0.06)',
                            border: '1px solid var(--border, rgba(128,128,128,0.18))'
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span className={`badge ${verdictBadge.cls}`} style={{ fontSize: 10 }}>
                              {verdictBadge.label}
                            </span>
                            <strong>{d.topic}</strong>
                            {dateStr && <span className="muted" style={{ fontSize: 10.5 }}>{dateStr}</span>}
                          </div>
                          {hasStructured ? (
                            <div style={{ marginTop: 3, display: 'flex', flexDirection: 'column', gap: 2 }}>
                              {d.problem && <div><span className="muted">问题：</span>{d.problem}</div>}
                              {d.proposal && <div><span className="muted">方案：</span>{d.proposal}</div>}
                              {(d.benefit || d.cost) && (
                                <div>
                                  {d.benefit && <><span className="muted">PoB收益：</span>{d.benefit}</>}
                                  {d.benefit && d.cost && ' ｜ '}
                                  {d.cost && <><span className="muted">市集成本：</span>{d.cost}</>}
                                </div>
                              )}
                              {d.reason && <div><span className="muted">结论原因：</span>{d.reason}</div>}
                              {d.revisitWhen && <div className="muted" style={{ fontSize: 11 }}>重评条件：{d.revisitWhen}</div>}
                            </div>
                          ) : (
                            <div style={{ marginTop: 3 }}>{d.summary}</div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          );
        })()}
        {state.contextWarnings && state.contextWarnings.length > 0 && (
          <div className="banner" style={{ borderColor: 'var(--warn, #d97706)', background: 'rgba(217, 119, 6, 0.12)', flexDirection: 'column', alignItems: 'flex-start' }}>
            <strong>跨 MCP 上下文同步告警（{state.contextWarnings.length}）：</strong>
            {state.contextWarnings.map((w, i) => (
              <div key={`${w.code}-${i}`} style={{ fontSize: 11.5, marginTop: 2 }}>
                • [{w.mcp}] {w.message}
              </div>
            ))}
            <div className="actions-row" style={{ marginTop: 6, flexWrap: 'wrap', gap: 6 }}>
              {(() => {
                const outdated = state.contextWarnings.find((w) => w.code === 'SNAPSHOT_OUTDATED');
                if (!outdated) return null;
                const targetSnap = outdated.expected || state.history?.latestSnapshotId || undefined;
                return (
                  <button
                    className="btn btn-xs btn-primary"
                    disabled={Boolean(busyLabel)}
                    onClick={() =>
                      void loadState({
                        game: state.game,
                        goalId: state.activeGoal.id,
                        snapshot: targetSnap
                      })
                    }
                    title="立刻切换到该角色最新的本地快照"
                  >
                    切到最新快照{targetSnap ? ` (${targetSnap})` : ''}
                  </button>
                );
              })()}
              {(() => {
                const skillDrift = state.contextWarnings.find((w) => w.code === 'GOAL_MAINSKILL_DRIFT');
                if (!skillDrift) return null;
                const wanted = skillDrift.expected || state.activeGoal.mainSkill || undefined;
                return (
                  <button
                    className="btn btn-xs btn-primary"
                    disabled={Boolean(busyLabel) || pobExportBusy}
                    onClick={() => void handleExportSnapshotPob(wanted)}
                    title="按参照目标主技能重新导出当前快照的 PoB XML 并刷新实算"
                  >
                    {pobExportBusy ? '重导出中...' : `按「${wanted ?? '参照主技能'}」重导出 PoB`}
                  </button>
                );
              })()}
              {state.contextWarnings.some((w) => w.code === 'BUILD_DRIFT') && canMessage && (
                <button
                  className="btn btn-xs btn-primary"
                  onClick={() =>
                    sendChatPrompt(
                      `检测到流派漂移（BUILD_DRIFT）：角色 ${state.snapshot.character.name}（快照 ${state.snapshot.snapshotId}）当前主技能/武器与目标「${state.activeGoal.title}」不一致。请执行四表同步：更新 build-goal.yaml、清理旧阶段待办、刷新 dossier 并对齐转型里程碑。`
                    )
                  }
                  title="一键让 Copilot 同步更新 Goal、待办、Dossier 与里程碑"
                >
                  同步流派目标与待办（四表对齐）
                </button>
              )}
              {state.contextWarnings.some((w) => w.code === 'POB_SNAPSHOT_MISSING') && (
                <button
                  className="btn btn-xs btn-primary"
                  disabled={Boolean(busyLabel) || pobExportBusy}
                  onClick={() => void handleExportSnapshotPob()}
                >
                  {pobExportBusy ? '导出中...' : '导出当前快照 PoB'}
                </button>
              )}
              {state.contextWarnings.some((w) => w.code === 'APPRAISAL_SNAPSHOT_DRIFT') && (
                <button
                  className="btn btn-xs"
                  disabled={Boolean(busyLabel)}
                  onClick={() => void loadState({ game: state.game })}
                  title="主视图停在旧快照时，重载最新快照让估价 MCP 的默认快照与主视图一致"
                >
                  切到最新快照（对齐估价 MCP）
                </button>
              )}
              {state.contextWarnings.some(
                (w) => w.code === 'TRADE_SESSION_MISSING' || w.code === 'TRADE_LEAGUE_DRIFT'
              ) && (
                <>
                  <button className="btn btn-xs" onClick={() => void loadSession(true)}>
                    检查登录态
                  </button>
                  {transportKind === 'dsh' ? (
                    <a className="btn btn-xs btn-primary" href="/poe/session" target="_blank" rel="noreferrer">
                      更新登录态
                    </a>
                  ) : transportKind === 'standalone' ? (
                    <a className="btn btn-xs btn-primary" href="/session" target="_blank" rel="noreferrer">
                      更新登录态
                    </a>
                  ) : (
                    <button
                      className="btn btn-xs btn-primary"
                      onClick={() => {
                        setTab('character');
                        setShowSessionEditor(true);
                      }}
                    >
                      更新登录态
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        )}
        {errorMsg && (
          <div className="banner error">
            <span>{errorMsg}</span>
            <button className="btn btn-xs" onClick={() => setErrorMsg(null)}>
              关闭
            </button>
          </div>
        )}

        {/* TAB 1: CHARACTER */}
        {tab === 'character' && (
          <>
            <div className="card">
              <div className="card-header">
                <div>
                  <span
                    className={`session-dot ${
                      !sessionStatus?.present ? 'warn' : sessionStatus.expired ? 'bad' : 'ok'
                    }`}
                  />
                  <strong>
                    {state.game === 'poe2' ? '国服市集登录态（与 PoE1 共用）' : '登录态'}{' '}
                    {!sessionStatus ? '读取中…' : !sessionStatus.present ? '未配置' : sessionStatus.expired ? '已过期' : '正常'}
                  </strong>
                  <span className="muted" title={sessionStatus?.sessionFile ?? undefined}>
                    {sessionStatus?.savedAt
                      ? ` · session.txt 写入于 ${new Date(sessionStatus.savedAt).toLocaleString()}`
                      : sessionStatus && !sessionStatus.present
                        ? ` · 未检测到 session.txt${sessionStatus.sessionFile ? `（将写入 ${sessionStatus.sessionFile}）` : ''}`
                        : ''}
                    {state.game === 'poe1' && sessionStatus?.targetCharacter
                      ? ` · 配置目标 ${sessionStatus.targetCharacter}`
                      : ''}
                    {state.game === 'poe1' && sessionStatus?.accountName
                      ? ` · 账号 ${sessionStatus.accountName}${sessionStatus.league ? ` / ${sessionStatus.league}` : ''}`
                      : ''}
                    {state.game === 'poe2'
                      ? ` · 角色数据源：WeGame 分享码（免 Cookie 自动轮换） · 当前 ${snapshot.character.name}${snapshot.character.league ? ` / ${snapshot.character.league}` : ''}`
                      : ''}
                  </span>
                </div>
                <div className="actions-row">
                  <button className="btn btn-xs" onClick={() => void loadSession(true)} disabled={sessionBusy}>
                    {sessionBusy ? '检查中…' : '检查登录态'}
                  </button>
                  {transportKind === 'dsh' && (
                    <a className="btn btn-xs btn-primary" href="/poe/session" target="_blank" rel="noreferrer">
                      {state.game === 'poe2' ? '更新市集 Cookie' : '更新登录态'}
                    </a>
                  )}
                  {transportKind === 'standalone' && (
                    <a className="btn btn-xs btn-primary" href="/session" target="_blank" rel="noreferrer">
                      {state.game === 'poe2' ? '更新市集 Cookie' : '更新登录态'}
                    </a>
                  )}
                  {transportKind !== 'dsh' && transportKind !== 'standalone' && (
                    <button
                      className="btn btn-xs btn-primary"
                      onClick={() => setShowSessionEditor((v) => !v)}
                      disabled={sessionSaveBusy}
                    >
                      {showSessionEditor ? '收起更新框' : state.game === 'poe2' ? '更新市集 Cookie' : '更新登录态'}
                    </button>
                  )}
                </div>
              </div>
              {showSessionEditor && transportKind !== 'dsh' && transportKind !== 'standalone' && (
                <div className="sub-card" style={{ marginTop: 8, padding: 10, border: '1px solid var(--border-2)', borderRadius: 6, background: 'var(--bg-2)' }}>
                  <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                    本地直写 session.txt（仅在侧边栏与本地 MCP 间传递，不经过对话/模型）
                  </div>
                  <div className="muted" style={{ fontSize: 11.5, marginBottom: 6 }}>
                    {state.game === 'poe2' ? (
                      <>
                        说明：国服 PoE2 网页市集（<a href="https://poe.game.qq.com/trade2/search/poe2/" target="_blank" rel="noreferrer">poe.game.qq.com/trade2</a>）与 PoE1 同域共用 <code>POESESSID</code>；抓 PoE2 角色走 WeGame 分享码，不需要 Cookie。步骤：浏览器登录上述地址 → F12 → Application/应用 → Cookies → 复制 <code>POESESSID</code> 粘贴到下方。
                      </>
                    ) : (
                      <>
                        步骤：浏览器登录 <a href="https://poe.game.qq.com/" target="_blank" rel="noreferrer">poe.game.qq.com</a> → F12 → Application/应用 → Cookies → 复制 <code>POESESSID</code> 的 32 位值（或整段 Cookie）粘贴到下方。
                      </>
                    )}
                  </div>
                  <div className="form-row">
                    <input
                      type="password"
                      autoComplete="off"
                      className="input"
                      style={{ flex: 1, minWidth: 220 }}
                      placeholder="粘贴 32 位 POESESSID 或整段 Cookie…"
                      value={sessionCookieDraft}
                      disabled={sessionSaveBusy}
                      onChange={(e) => setSessionCookieDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleSaveSessionCookie();
                      }}
                    />
                    <button
                      className="btn btn-xs btn-primary"
                      disabled={sessionSaveBusy || !sessionCookieDraft.trim()}
                      onClick={() => void handleSaveSessionCookie()}
                    >
                      {sessionSaveBusy ? '保存并校验中…' : '保存并校验'}
                    </button>
                    <button
                      className="btn btn-xs"
                      disabled={sessionSaveBusy}
                      onClick={() => {
                        setShowSessionEditor(false);
                        setSessionCookieDraft('');
                      }}
                    >
                      取消
                    </button>
                  </div>
                  <div className="muted" style={{ fontSize: 11, marginTop: 5 }}>
                    注：保存后输入框会立即清空；若想用免 Cookie 书签页也可访问 DSH 的 <code>http://127.0.0.1:3080/poe/session</code>。
                  </div>
                </div>
              )}
              {state.game === 'poe1' && sessionStatus?.targetCharacter && sessionStatus.targetCharacter !== snapshot.character.name && (
                <div className="banner info" style={{ color: '#d29922' }}>
                  配置目标角色是「{sessionStatus.targetCharacter}」，但当前快照是「{snapshot.character.name}」——POESESSID 是账号级的，
                  换角色只换 cookie 不会换目标；抓一个新快照（或在流水线配置里改 characterName）才会切过去。
                </div>
              )}
              {sessionStatus && (sessionStatus.expired || !sessionStatus.present) && (
                <div className="banner info" style={{ color: sessionStatus.expired ? '#f08a8a' : '#d29922' }}>
                  {state.game === 'poe2'
                    ? sessionStatus.expired
                      ? '市集 Cookie 已过期：PoE2 网页市集查价会 401（不影响 WeGame 抓角色快照）。更新 POESESSID 后点「检查登录态」。'
                      : '尚未配置市集 Cookie：PoE2 网页市集查价不可用，WeGame 抓角色和本地 PoB2 计算不受影响。'
                    : sessionStatus.expired
                      ? '登录态已过期：市集/官方接口会 401。更新 POESESSID 后点「检查登录态」确认。'
                      : '还没有登录态：市集与官方数据接口不可用，快照/仓库不受影响（读本地）。'}
                  {transportKind === 'antigravity' && ' 点击上方按钮可直接原地写入 session.txt（无需切回 DSH）。'}
                  {sessionStatus.lastFailure?.error && (
                    <span className="muted"> · 最近失败：{sessionStatus.lastFailure.error}</span>
                  )}
                </div>
              )}
              {sessionProbe && (
                <div className="muted" style={{ marginTop: 4 }}>
                  网络校验：{sessionProbe.ok ? '通过' : '失败'} · {sessionProbe.message}
                </div>
              )}
              {state.game === 'poe1' ? (
                <details style={{ marginTop: 6 }}>
                  <summary className="muted" style={{ cursor: 'pointer' }}>
                    切换账号 / 角色（换账号后 cookie 也要换；角色列表接口不校验账号归属，目标是配置决定的）
                  </summary>
                  <div className="form-row" style={{ marginTop: 6 }}>
                    <input
                      className="input"
                      style={{ minWidth: 150 }}
                      placeholder="账号，如 PowerOWM#0380"
                      value={accountDraft}
                      onChange={(event) => setAccountDraft(event.target.value)}
                    />
                    <input
                      className="input"
                      style={{ minWidth: 130 }}
                      placeholder="角色（可选）"
                      value={characterDraft}
                      onChange={(event) => setCharacterDraft(event.target.value)}
                    />
                    <input
                      className="input"
                      style={{ minWidth: 100 }}
                      placeholder="赛季（可选）"
                      value={leagueDraft}
                      onChange={(event) => setLeagueDraft(event.target.value)}
                    />
                    <button className="btn btn-xs btn-primary" disabled={accountBusy} onClick={() => void applyAccountSwitch()}>
                      {accountBusy ? '应用中…' : '应用'}
                    </button>
                  </div>
                </details>
              ) : (
                <details style={{ marginTop: 6 }}>
                  <summary className="muted" style={{ cursor: 'pointer' }}>
                    添加 PoE2 角色（WeGame 分享链接；角色/装备/技能/天赋自动轮换续期，无需 Cookie）
                  </summary>
                  <div className="form-row" style={{ marginTop: 6 }}>
                    <input
                      className="input"
                      style={{ minWidth: 300, flex: 1 }}
                      placeholder="WeGame 分享链接（.../#/share/... 或 ?share_code=...）或直接粘贴 share_code"
                      value={poe2ShareDraft}
                      onChange={(event) => setPoe2ShareDraft(event.target.value)}
                    />
                    <input
                      className="input"
                      style={{ minWidth: 150 }}
                      placeholder="角色名（可选，留空自动识别）"
                      value={poe2CharacterDraft}
                      onChange={(event) => setPoe2CharacterDraft(event.target.value)}
                    />
                    <button
                      className="btn btn-xs btn-primary"
                      disabled={poe2AddBusy}
                      onClick={() => void applyAddPoe2Character()}
                    >
                      {poe2AddBusy ? '识别并抓取…' : '添加并抓取'}
                    </button>
                  </div>
                  <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>
                    分享链接里只有 share_code，角色名由 WeGame 接口返回（GetRoleInfo）自动识别，所以一般不用填。
                    分享码只保存在本机 <code>poe2_cn/data/share_codes/</code>，不回显完整值。
                  </div>
                </details>
              )}
            </div>

            <div className="card">
              <div className="card-header">
                <div>
                  <strong>
                    {snapshot.character.name} · Lv{snapshot.character.level} {snapshot.character.className}
                  </strong>
                  <div className="muted">
                    快照 {snapshot.snapshotId} · {state.game.toUpperCase()} · 目标「{activeGoal.title}」
                  </div>
                  {state.referenceStatus && (
                    <div className="muted" style={{ marginTop: 2, fontSize: 11 }}>
                      参照：{state.referenceStatus.goalTitle}
                      {' · '}赛季{state.referenceStatus.leagueMatch === true ? '✅' : state.referenceStatus.leagueMatch === false ? '⚠不一致' : '❓'}
                      {' · '}主技能
                      {state.referenceStatus.mainSkillMatch === true
                        ? `✅ ${state.referenceStatus.buildMainSkill ?? ''}`
                        : state.referenceStatus.mainSkillMatch === false
                          ? `⚠ 参照 ${state.referenceStatus.goalMainSkill ?? '?'} / 实算 ${state.referenceStatus.buildMainSkill ?? '?'}`
                          : '❓未标注'}
                      {state.referenceStatus.pinnedBenchmarkTitle
                        ? ` · 固定参照「${state.referenceStatus.pinnedBenchmarkTitle}」`
                        : ' · 未固定参考 BD'}
                    </div>
                  )}
                </div>
                {canMessage && (
                  <button
                    className="btn btn-xs btn-primary"
                    onClick={() =>
                      sendChatPrompt(
                        `按参照体检（${state.game.toUpperCase()} ${snapshot.character.name} · 快照 ${snapshot.snapshotId}）：
1) 先确认参照系：goal「${activeGoal.title}」的赛季（${state.referenceStatus?.goalLeague ?? '未标注'}）vs 角色赛季（${state.referenceStatus?.characterLeague ?? snapshot.character.league ?? '未知'}）、参照主技能（${state.referenceStatus?.goalMainSkill ?? '未标注'}）vs PoB 实算主技能（${state.referenceStatus?.buildMainSkill ?? '未计算'}）。若不一致或没有有效参照：先给出找参照方案（同赛季 / 同升华 / 同主技能，poe.ninja 或 pobb.in），不要直接给换装建议。
2) 参照确认后，用 PoB 客观值（DPS/EHP/物理承伤/四抗/关键阈值）对照参照维度，列出真实缺口。
3) 按 Δ收益/投入成本排序，给出 3-5 条可执行建议，并写进 manage_todo（含成本/预期收益/验证方式）。${state.history ? `
4) 快照历史（character-mcp 时间线，先判断旧诊断/待办是否过时再给建议）：
- 当前快照 ${state.history.currentSnapshotId}${state.history.outdated ? ` 落后于最新 ${state.history.latestSnapshotId}` : '（已是最新）'}${state.history.changes.length ? `；当前→最新变更：${state.history.changes.join(' | ')}` : ''}
- 最近快照：${state.history.snapshots.slice(0, 3).map((row) => `${row.snapshotId}${row.delta ? `（${row.delta}）` : ''}`).join('；')}
- 待复核待办：${state.history.staleTodos.length ? state.history.staleTodos.map((todo) => todo.title).join('；') : '无'}` : ''}`
                      )
                    }
                  >
                    按参照体检
                  </button>
                )}
              </div>
              <div className="grid-4">
                {report.resistances.map((r) => (
                  <div key={r.element} className={`res-card sev-${r.severity}`}>
                    <div className="res-meta">
                      {r.label} ({r.source === 'pob_calc' ? 'PoB实算' : r.source === 'verified_snapshot' ? '实测' : '估算'})
                    </div>
                    <div className="res-val">
                      {r.current}% <span className="muted">/ {r.cap}%</span>
                    </div>
                    <div className="res-meta">{r.delta < 0 ? `差 ${r.delta}%` : `溢出 +${r.delta}%`}</div>
                  </div>
                ))}
              </div>
              <div className="grid-4">
                {report.metrics.map((m) => (
                  <div key={m.key} className="res-card">
                    <div className="res-meta">{m.label}</div>
                    <div style={{ fontWeight: 700 }}>{m.value}</div>
                    {m.target && <div className="res-meta">{m.source === 'pob_calc' ? m.target : `目标 ${m.target}`}</div>}
                  </div>
                ))}
              </div>
            </div>

            {state.game === 'poe2' && state.poe2KeyData && (
              <div className="card">
                <div className="card-header">
                  <div>
                    <strong>官方面板数值（WeGame 关键数据）</strong>
                    <div className="muted">
                      快照 {state.poe2KeyData.snapshotId ?? snapshot.snapshotId} · 官方“关键数据”面板；可能与本地 PoB 实算不一致（抓取时间点 / 是否有增益不同）
                    </div>
                  </div>
                </div>
                <div className="chips" style={{ marginTop: 4 }}>
                  <span className="badge">生命 {state.poe2KeyData.life ?? '?'}</span>
                  <span className="badge">法力 {state.poe2KeyData.mana ?? '?'}</span>
                  <span className="badge">
                    闪避 {state.poe2KeyData.evasion ?? '?'}
                    {state.poe2KeyData.evasionRate != null ? `（${state.poe2KeyData.evasionRate}%）` : ''}
                  </span>
                  <span className="badge">精魂 {state.poe2KeyData.spirit ?? '?'}</span>
                  <span className="badge">稀有度 {state.poe2KeyData.rarity ?? '?'}%</span>
                  <span className="badge">移速 {state.poe2KeyData.movementVelocity ?? '?'}%</span>
                </div>
                <div className="chips" style={{ marginTop: 4 }}>
                  <span className="badge badge-info">火 {state.poe2KeyData.resistances.fire ?? '?'}%</span>
                  <span className="badge badge-info">冰 {state.poe2KeyData.resistances.cold ?? '?'}%</span>
                  <span className="badge badge-info">雷 {state.poe2KeyData.resistances.lightning ?? '?'}%</span>
                  <span className="badge badge-info">混 {state.poe2KeyData.resistances.chaos ?? '?'}%</span>
                  <span className="badge">
                    力 {state.poe2KeyData.attributes.strength ?? '?'} / 敏 {state.poe2KeyData.attributes.dexterity ?? '?'} / 智{' '}
                    {state.poe2KeyData.attributes.intelligence ?? '?'}
                  </span>
                  {(state.poe2KeyData.skills || []).map((s) => (
                    <span key={s.name ?? 'skill'} className="badge">
                      {s.name ?? '?'} {s.totalDps != null ? Math.round(s.totalDps) : '?'} DPS
                    </span>
                  ))}
                </div>
              </div>
            )}

            {state.availableCharacters && state.availableCharacters.some((c) => !c.hasSnapshot) && (
              <div className="card">
                <div className="card-header">
                  <div>
                    <strong>其他角色</strong>
                    <div className="muted">
                      这些角色还没有本地快照。抓一次快照后，流水线目标角色会一并切过去（POESESSID 是账号级的，切换角色靠抓取）。
                    </div>
                  </div>
                </div>
                <div className="actions-row">
                  {state.availableCharacters
                    .filter((c) => !c.hasSnapshot)
                    .map((c) => (
                      <button
                        key={c.name}
                        className="btn btn-xs"
                        disabled={Boolean(busyLabel)}
                        onClick={() => void handleCaptureFreshSnapshot(false, c.name, c.accountName ?? undefined)}
                      >
                        抓快照：{c.name}
                        {c.level ? ` Lv${c.level}` : ''}
                        {c.className ? ` ${c.className}` : ''}
                      </button>
                    ))}
                </div>
              </div>
            )}

            <PobWorkbench
              mode="supplements"
              game={state.game}
              snapshot={snapshot}
              pobCalc={report.pobCalc ?? null}
              supplement={state.pobSupplement}
              treeScan={state.treeScan ?? null}
              defaultTreeSortBy={
                activeGoal.strategy.survivalVsDps === 'survival-first'
                  ? 'survival'
                  : activeGoal.strategy.survivalVsDps === 'dps-first'
                    ? 'dps'
                    : 'balanced'
              }
              canCallServer={canCallServer}
              canMessage={canMessage}
              pobExportBusy={pobExportBusy}
              onExportPob={handleExportSnapshotPob}
              onSaveSupplement={handleSavePobSupplement}
              onCallServer={callServer}
              onSendChat={sendChatPrompt}
              onToast={showToast}
              onError={setErrorMsg}
            />

            <div className="card">
              <div className="card-header">
                <strong>身上装备（{snapshot.equipment.length}）</strong>
                <span className="muted">点「装备与布局」看单件详情/估价</span>
              </div>
              {snapshot.equipment.map((item) => (
                <div
                  key={item.itemKey}
                  className="muted"
                  style={{
                    padding: '3px 0',
                    borderBottom: '1px solid rgba(255,255,255,0.04)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8
                  }}
                >
                  {item.icon ? (
                    <img src={item.icon} alt="" width={26} height={26} style={{ objectFit: 'contain' }} />
                  ) : (
                    <span style={{ width: 26, height: 26, flex: '0 0 26px' }} />
                  )}
                  <span className="badge badge-muted" style={{ marginRight: 6, minWidth: 64, display: 'inline-block' }}>
                    {item.slot ?? '?'}
                  </span>
                  <span style={{ color: 'inherit' }}>
                    {item.name ? `${item.name} · ` : ''}
                    {item.typeLine}
                  </span>
                  {item.rarity === 'rare' ? <span className="muted"> · 稀有</span> : null}
                </div>
              ))}
            </div>

            <div className="card">
              <div className="card-header">
                <strong>技能宝石（{snapshot.skills.length}）</strong>
                <span className="muted">槽位 / 等级 / 品质</span>
              </div>
              {snapshot.skills.length === 0 && <div className="muted">该快照没有镶孔技能宝石。</div>}
              {snapshot.game === 'poe1'
                ? [...groupSkillsByParent(snapshot.skills)].map(([groupKey, group]) => (
                    <div
                      key={groupKey}
                      style={{ padding: '6px 0', borderBottom: '1px solid rgba(255,255,255,0.04)' }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 2 }}>
                        <span className="badge badge-muted" style={{ minWidth: 64, display: 'inline-block' }}>
                          {group[0].slot ?? '?'}
                        </span>
                        <strong>
                          {group[0].linkSize ? `${group[0].linkSize}L` : `${group.length} 孔`}
                        </strong>
                        <span style={{ display: 'inline-flex', gap: 3 }}>
                          {socketDots(group[0].groupColours)}
                        </span>
                        <span className="muted" style={{ fontSize: 11 }}>
                          同组宝石互相影响 · 按孔位排序
                        </span>
                      </div>
                      {group.map((skill) => (
                        <div
                          key={skill.itemKey ?? skill.name}
                          className="muted"
                          style={{ padding: '2px 0 2px 24px', display: 'flex', alignItems: 'center', gap: 8 }}
                        >
                          {skill.icon ? (
                            <img src={skill.icon} alt="" width={22} height={22} style={{ objectFit: 'contain' }} />
                          ) : (
                            <span style={{ width: 22, height: 22, flex: '0 0 22px' }} />
                          )}
                          <span style={{ minWidth: 18, color: '#8b97a6', fontSize: 11 }}>
                            {skill.socketIndex != null ? skill.socketIndex : ''}
                          </span>
                          <span style={{ color: 'inherit' }}>
                            {skill.name || skill.typeLine}
                            {skill.support ? '（辅助）' : ''}
                          </span>
                          <span className="muted">
                            Lv{skill.level ?? '?'}
                            {skill.quality != null && skill.quality > 0 ? ` · Q${skill.quality}%` : ''}
                          </span>
                        </div>
                      ))}
                    </div>
                  ))
                : snapshot.skills.map((skill, index) => (
                    <div
                      key={skill.itemKey ?? `${skill.name}-${index}`}
                      style={{ padding: '6px 0', borderBottom: '1px solid rgba(255,255,255,0.04)' }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        {skill.icon ? (
                          <img src={skill.icon} alt="" width={26} height={26} style={{ objectFit: 'contain' }} />
                        ) : (
                          <span style={{ width: 26, height: 26, flex: '0 0 26px' }} />
                        )}
                        <span style={{ color: 'inherit' }}>{skill.name || skill.typeLine}</span>
                        <span className="muted">
                          Lv{skill.level ?? '?'}
                          {skill.quality != null && skill.quality > 0 ? ` · Q${skill.quality}%` : ''}
                        </span>
                        <span style={{ display: 'inline-flex', gap: 3, marginLeft: 4 }}>
                          {socketDots(skill.groupColours)}
                        </span>
                        {(skill.supports || []).length ? (
                          <span className="muted" style={{ fontSize: 11 }}>
                            +{skill.supports.length} 辅助宝石
                          </span>
                        ) : null}
                      </div>
                      {(skill.supports || []).map((support) => (
                        <div
                          key={`${skill.itemKey ?? skill.name}:${support.name}`}
                          className="muted"
                          style={{ padding: '2px 0 2px 34px', display: 'flex', alignItems: 'center', gap: 8 }}
                        >
                          {support.icon ? (
                            <img src={support.icon} alt="" width={20} height={20} style={{ objectFit: 'contain' }} />
                          ) : (
                            <span style={{ width: 20, height: 20, flex: '0 0 20px' }} />
                          )}
                          <span>{support.name || support.typeLine}</span>
                          <span className="muted">（辅助{support.quality ? ` · Q${support.quality}%` : ''}）</span>
                        </div>
                      ))}
                    </div>
                  ))}
            </div>

            {snapshot.game !== 'poe1' || snapshot.jewels.length > 0 ? (
              <div className="card">
                <div className="card-header">
                  <strong>天赋珠宝（{snapshot.jewels.length}）</strong>
                  <span className="muted">
                    {snapshot.game === 'poe2' ? 'GetJewels · 天赋树插槽' : '天赋树珠宝 · 词缀摘要'}
                  </span>
                </div>
                {snapshot.jewels.length === 0 && <div className="muted">该快照没有天赋树珠宝。</div>}
                {snapshot.jewels.map((jewel, index) => (
                  <div
                    key={jewel.itemKey ?? `${jewel.socketId ?? 'jewel'}-${index}`}
                    className="muted"
                    style={{
                      padding: '4px 0',
                      borderBottom: '1px solid rgba(255,255,255,0.04)',
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 8
                    }}
                  >
                    {jewel.icon ? (
                      <img src={jewel.icon} alt="" width={30} height={30} style={{ objectFit: 'contain' }} />
                    ) : (
                      <span style={{ width: 30, height: 30, flex: '0 0 30px' }} />
                    )}
                    <div style={{ minWidth: 0 }}>
                      <div style={{ color: 'inherit' }}>
                        {jewel.name || jewel.typeLine}
                        {jewel.rarity ? ` · ${jewel.rarity}` : ''}
                        {jewel.socketId ? <span className="muted">（{jewel.socketId}）</span> : null}
                      </div>
                      <div className="muted" style={{ fontSize: 11 }}>
                        {(jewel.modsText || []).slice(0, 3).join(' / ')}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : null}

            <HistoryPanel
              game={state.game}
              characterName={snapshot.character.name}
              snapshotId={snapshot.snapshotId}
              goalId={activeGoal.id}
              milestoneTracking={state.milestoneTracking ?? null}
              canMessage={canMessage}
              onSendPrompt={sendChatPrompt}
              callServer={callServer}
              collapsible
            />
          </>
        )}

        {tab === 'diagnostics' && (
          <>
            <div className="card">
              <div className="card-header">
                <div>
                  <strong>{activeGoal.title}</strong>
                  <div className="muted">
                    {activeGoal.archetype} · 策略：{activeGoal.strategy.budgetTier} / {activeGoal.strategy.contentTarget}
                  </div>
                </div>
                {canMessage && (
                  <button
                    className="btn btn-xs btn-primary"
                    onClick={() =>
                      sendChatPrompt(
                        `基于最新快照 ${snapshot.snapshotId}（${state.game.toUpperCase()} ${snapshot.character.name}）的诊断结果（红灯 ${report.summary.red} 项 / 黄灯 ${report.summary.yellow} 项），请帮我按投入产出比排序接下来最值得先修的 3 件事。`
                      )
                    }
                  >
                    让 Copilot 排优先级
                  </button>
                )}
              </div>
            </div>

            <PobWorkbench
              mode="calc"
              game={state.game}
              snapshot={snapshot}
              pobCalc={report.pobCalc ?? null}
              supplement={state.pobSupplement}
              treeScan={state.treeScan ?? null}
              defaultTreeSortBy={
                activeGoal.strategy.survivalVsDps === 'survival-first'
                  ? 'survival'
                  : activeGoal.strategy.survivalVsDps === 'dps-first'
                    ? 'dps'
                    : 'balanced'
              }
              canCallServer={canCallServer}
              canMessage={canMessage}
              pobExportBusy={pobExportBusy}
              onExportPob={handleExportSnapshotPob}
              onSaveSupplement={handleSavePobSupplement}
              onCallServer={callServer}
              onSendChat={sendChatPrompt}
              onToast={showToast}
              onError={setErrorMsg}
            />

            {snapshot.profile?.buildSummary && (
              <div className="card">
                <div className="section-title">WeGame 构筑画像 ({snapshot.profile.buildTitle ?? 'PoE2'})</div>
                <div className="muted">{snapshot.profile.buildSummary}</div>
              </div>
            )}

            <div className="section-title">
              <span>硬规则缺口清单</span>
              <span className="muted">
                🔴 {report.summary.red} · 🟡 {report.summary.yellow} · 🟢 {report.summary.green}
              </span>
            </div>

            {report.gaps.map((gap: DiagnosticGap) => (
              <div key={gap.code} className={`gap-card sev-${gap.severity}`}>
                <div className="card-header">
                  <div className="gap-title">
                    <span className={`badge badge-${gap.severity}`} style={{ marginRight: 6 }}>
                      {gap.severity === 'red' ? '必补' : gap.severity === 'yellow' ? '优化' : '达标'}
                    </span>
                    {gap.title}
                  </div>
                  <span className="badge badge-muted">{gap.category}</span>
                </div>
                <div className="muted">{gap.summary}</div>
                {gap.evidence.length > 0 && (
                  <ul className="evidence">
                    {gap.evidence.map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                )}
                <div>
                  <strong>建议：</strong>
                  {gap.suggestedAction}
                </div>
                {gap.severity !== 'green' && (
                  <div className="actions-row">
                    {gap.tradeHint && (
                      <button className="btn btn-xs" onClick={() => runTradeSearch(gap.tradeHint!)}>
                        {gap.tradeHint.label}
                      </button>
                    )}
                    {canMessage && (
                      <button
                        className="btn btn-xs btn-primary"
                        onClick={() =>
                          sendChatPrompt(
                            `针对缺口 [${gap.code}]「${gap.title}」（证据：${gap.evidence.join('；')}），给我一个具体的低成本执行方案与市集/工艺注意坑位。`
                          )
                        }
                      >
                        问方案
                      </button>
                    )}
                    {canUpdateContext && (
                      <button
                        className="btn btn-xs"
                        onClick={() =>
                          attachContext(
                            gap.title,
                            `[PoE Copilot 缺口上下文] game=${state.game}, snapshot=${snapshot.snapshotId}, code=${gap.code}\n标题：${gap.title}\n证据：${gap.evidence.join('；')}\n建议：${gap.suggestedAction}`
                          )
                        }
                      >
                        挂入上下文
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </>
        )}

        {/* TAB 2: TODOS */}
        {tab === 'todos' && (
          <>
            {report.roadmap.length > 0 && (
              <div className="card">
                <div className="card-header">
                  <div>
                    <strong>大件路线（未来装备 · {report.roadmap.length} 步）</strong>
                    <div className="muted">还没买/还没做的大件，和普通待办一起推进</div>
                  </div>
                </div>
                {report.roadmap.map((step) => (
                  <div key={step.id} style={{ padding: '6px 0', borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                    <div className="card-header" style={{ padding: 0 }}>
                      <div>
                        <span className="badge badge-info" style={{ marginRight: 6 }}>
                          #{step.order} · {step.priority}
                        </span>
                        <strong>{step.title}</strong>
                        <span className="badge badge-muted" style={{ marginLeft: 8 }}>
                          {step.craftOrBuy} · {step.estimatedCost}
                        </span>
                      </div>
                      <div className="actions-row">
                        {step.tradeHint && (
                          <button className="btn btn-xs btn-primary" onClick={() => runTradeSearch(step.tradeHint!)}>
                            {step.tradeHint.label}
                          </button>
                        )}
                        {canMessage && (
                          <button
                            className="btn btn-xs"
                            onClick={() =>
                              sendChatPrompt(
                                `准备推进大件 #${step.order}「${step.title}」（预算 ${step.estimatedCost}，方式 ${step.craftOrBuy}）。请给我细化采购/自制步骤与防踩坑清单。`
                              )
                            }
                          >
                            聊推进方案
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="muted">{step.rationale}</div>
                  </div>
                ))}
                {report.mechanicsNotes.length > 0 && (
                  <>
                    <div className="section-title">已验证机制防踩坑备忘</div>
                    <ul className="evidence">
                      {report.mechanicsNotes.map((note, index) => (
                        <li key={index}>{note}</li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            )}

            <div className="card" style={{ padding: '8px 12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <div className="muted" style={{ fontSize: 11.5 }}>
                🧮 <strong>买 vs 做 EV 排雷</strong> · 🎯 <strong>里程碑掉落过滤器生成/校验</strong> · 📚 <strong>离线知识库</strong> 已升级为独立顶栏工作区
              </div>
              <button
                type="button"
                className="btn btn-xs btn-primary"
                onClick={() => setTab('toolkit')}
              >
                打开 🧰 工具箱 →
              </button>
            </div>

            <form className="card" onSubmit={handleAddTodo}>
              <div className="section-title">新增待办（自动绑定快照 {snapshot.snapshotId}）</div>
              <div className="form-row">
                <input
                  className="input"
                  style={{ flex: 1, minWidth: 160 }}
                  placeholder="待办标题，如：鞋子混沌抗洗到 +14%"
                  value={newTodoTitle}
                  onChange={(e) => setNewTodoTitle(e.target.value)}
                />
                <select
                  className="select"
                  value={newTodoPriority}
                  onChange={(e) => setNewTodoPriority(e.target.value as 'P0' | 'P1' | 'P2')}
                >
                  <option value="P0">P0</option>
                  <option value="P1">P1</option>
                  <option value="P2">P2</option>
                </select>
                <button className="btn btn-primary" type="submit">
                  添加
                </button>
              </div>
              <input
                className="input"
                placeholder="补充细节/坐标/预算（可选）"
                value={newTodoDetail}
                onChange={(e) => setNewTodoDetail(e.target.value)}
              />
            </form>

            <div className="section-title">
              <span>结构化待办 ({openTodoCount} 未完成 / 共 {todos.length})</span>
              {canMessage && (
                <button
                  className="btn btn-xs"
                  onClick={() =>
                    sendChatPrompt(
                      `我当前未完成待办有：\n${todos
                        .filter((t) => t.status === 'open')
                        .map((t) => `- (${t.priority}) ${t.title}`)
                        .join('\n')}\n请结合我最新快照 ${snapshot.snapshotId} 确认下一步先做哪一项？`
                    )
                  }
                >
                  对话复核
                </button>
              )}
            </div>

            {todos.map((todo) => (
              <div key={todo.id} className={`todo-item ${todo.status === 'done' ? 'done' : ''}`}>
                <input
                  type="checkbox"
                  checked={todo.status === 'done'}
                  onChange={() => handleToggleTodo(todo)}
                  style={{ marginTop: 3, cursor: 'pointer' }}
                />
                <div className="todo-body">
                  <div className="todo-title">
                    <span
                      className={`badge ${
                        todo.priority === 'P0'
                          ? 'badge-red'
                          : todo.priority === 'P1'
                            ? 'badge-yellow'
                            : 'badge-muted'
                      }`}
                      style={{ marginRight: 6 }}
                    >
                      {todo.priority}
                    </span>
                    {todo.title}
                  </div>
                  {todo.detail && (
                    <div
                      className="muted"
                      style={{ whiteSpace: 'pre-wrap', lineHeight: 1.55, marginTop: 4, fontSize: 11.5 }}
                    >
                      {todo.detail}
                    </div>
                  )}
                  <div className="actions-row" style={{ marginTop: 4 }}>
                    <span className="badge badge-muted">快照 {todo.boundSnapshotId}</span>
                    {todo.autoStatus === 'gap_resolved' && (
                      <span className="badge badge-green">最新快照已自动达标</span>
                    )}
                    {todo.autoStatus === 'gap_still_open' && (
                      <span className="badge badge-yellow">规则缺口未消</span>
                    )}
                    <button
                      className="btn btn-xs"
                      onClick={() => handleDeleteTodo(todo.id)}
                      style={{ marginLeft: 'auto' }}
                    >
                      删除
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </>
        )}

        {/* TAB 3: GEAR, APPRAISAL & ROADMAP */}
        {tab === 'gear' && (
          <div className="gear-split">
            <div className="gear-split-left">
              <LayoutView
                game={state.game}
                goalId={activeGoal.id}
                layout={stashLayout}
                loading={layoutLoading}
                annotations={annotations}
                appraisals={appraisals}
                appraisingKey={appraisingKey}
                appraisingSeconds={appraisingSeconds}
                canMessage={canMessage}
                canUpdateContext={canUpdateContext}
                onSelectTab={(tabIndex) => {
                  setActiveStashTab(tabIndex);
                  void loadStashLayout(state.game, tabIndex);
                }}
                onReloadLayout={() => void loadStashLayout(state.game, activeStashTab)}
                onScanPoe2={(mode) => void loadStashLayout('poe2', activeStashTab, undefined, mode)}
                poe2ScanBusy={poe2ScanBusy}
                onAnnotate={handleAnnotateItem}
                onAppraise={handleAppraiseItem}
                onSearchTrade={(hint) => void runTradeSearch(hint)}
                onAttachContext={(label, text) => void attachContext(label, text)}
                onSendMessage={(text) => void sendChatPrompt(text)}
                selectedItemKey={selectedItemKey}
                onSelectItem={(item) => setSelectedItemKey(item?.itemKey ?? null)}
              />
            </div>

            <div className="gear-split-right">
            <div className="actions-row">
              {(
                [
                  ['all', `全部 ${gearItems.length}`],
                  ['equipment', `人物 ${gearItems.filter((x) => x.kind === 'equipment').length}`],
                  ['inventory', `背包 ${gearItems.filter((x) => x.kind === 'inventory').length}`],
                  ['stash', `仓库 ${gearItems.filter((x) => x.kind === 'stash').length}`],
                  ['market', myMarket?.listings ? `市集在售 ${myMarket.listings.returned}` : '市集在售'],
                  [
                    'upgrades',
                    `🎯 提升词缀${
                      (state.slotUpgrades ?? []).filter((s) => s.priority === 'P0' || s.priority === 'P1').length > 0
                        ? ` (${(state.slotUpgrades ?? []).filter((s) => s.priority === 'P0' || s.priority === 'P1').length})`
                        : ''
                    }`
                  ]
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  className={`btn btn-xs ${gearListFilter === key ? 'btn-primary' : ''}`}
                  onClick={() => {
                    setGearListFilter(key);
                    if (key === 'market' && !myMarket && !myMarketBusy) void loadMyMarket(false);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="actions-row">
              <input
                className="input"
                style={{ flex: 1, minWidth: 120 }}
                placeholder="搜索名称 / 底子 / 词缀"
                value={gearSearch}
                onChange={(event) => setGearSearch(event.target.value)}
              />
              <button className="btn btn-xs" onClick={() => void handleLoadStashCandidates()}>
                扫描仓库稀有件
              </button>
            </div>
            <div className="muted" style={{ marginBottom: 6 }}>
              左栏点选物品会同步到这里（高亮同一件）
              {state.game === 'poe2' ? ' · PoE2 估价暂不可用' : ' · 估价走共享串行市集锁'}
            </div>

            {gearItems
              .filter((entry) =>
                gearListFilter === 'market' || gearListFilter === 'upgrades'
                  ? false
                  : gearListFilter === 'all'
                    ? true
                    : entry.kind === gearListFilter
              )
              .filter((entry) => {
                const query = gearSearch.trim().toLowerCase();
                if (!query) return true;
                const hay = [entry.item.name, entry.item.typeLine, entry.item.slot ?? '', ...(entry.item.modsText ?? [])]
                  .join('\n')
                  .toLowerCase();
                return hay.includes(query);
              })
              .map(({ item, kind }) => {
                const ann = annotations[item.itemKey];
                const appRes = appraisals[item.itemKey];
                const annPrice = formatShortPrice(ann?.market ?? null);
                const isSelected = selectedItemKey === item.itemKey;
                return (
                  <div
                    key={item.itemKey}
                    data-gear-key={item.itemKey}
                    className={`item-card rarity-${item.rarity}`}
                    style={isSelected ? { borderColor: 'var(--accent, #60a5fa)', boxShadow: '0 0 0 1px var(--accent, #60a5fa)' } : undefined}
                  >
                    <div
                      className="card-header"
                      style={{ cursor: 'pointer' }}
                      onClick={() => {
                        if (isSelected) {
                          setSelectedItemKey(null);
                        } else {
                          selectGearItem(item, kind);
                        }
                      }}
                    >
                      <div>
                        <span className="badge badge-muted" style={{ marginRight: 6 }}>
                          {kind === 'equipment'
                            ? item.slot ?? '人物'
                            : kind === 'inventory'
                              ? '背包'
                              : item.tabName ?? '仓库'}
                        </span>
                        <strong>
                          {item.name ? `${item.name} · ` : ''}
                          {item.typeLine}
                        </strong>
                        {ann && ann.status !== 'unevaluated' && (
                          <span
                            className={`badge ${
                              ann.status === 'high_price'
                                ? 'badge-gold'
                                : ann.status === 'useful'
                                  ? 'badge-green'
                                  : 'badge-muted'
                            }`}
                            style={{ marginLeft: 6 }}
                          >
                            {ann.status === 'high_price' ? '💰 高价格' : ann.status === 'useful' ? '★ 有用' : '✕ 可清仓'}
                            {annPrice ? ` · ${annPrice}` : ''}
                          </span>
                        )}
                        <span className="muted">
                          {' '}
                          (ilvl {item.ilvl ?? '?'}
                          {item.links ? ` · ${item.links}L` : ''})
                        </span>
                      </div>
                      <div className="actions-row">
                        {state.game === 'poe1' && item.rarity === 'rare' && (
                          <button
                            className="btn btn-xs btn-primary"
                            disabled={appraisingKey !== null}
                            onClick={(event) => {
                              event.stopPropagation();
                              void handleAppraiseItem(item.itemKey, item.slot, 'lift');
                            }}
                          >
                            {appraisingKey === item.itemKey ? `估价中 ${appraisingSeconds}s...` : '估价'}
                          </button>
                        )}
                      </div>
                    </div>
                    {isSelected && (
                      <>
                        <div className="mod-list">
                          {(item.modsText ?? []).map((mod, index) => (
                            <div key={index}>{mod}</div>
                          ))}
                        </div>
                        <div className="actions-row">
                          <button className="btn btn-xs" onClick={() => void handleAnnotateItem({ itemKey: item.itemKey, status: 'useful' })}>
                            ★ 有用
                          </button>
                          <button className="btn btn-xs" onClick={() => void handleAnnotateItem({ itemKey: item.itemKey, status: 'high_price' })}>
                            💰 高价
                          </button>
                          <button className="btn btn-xs" onClick={() => void handleAnnotateItem({ itemKey: item.itemKey, status: 'useless' })}>
                            ✕ 可清仓
                          </button>
                          {canUpdateContext && (
                            <button
                              className="btn btn-xs"
                              onClick={() =>
                                attachContext(
                                  `${item.slot ?? kind}:${item.typeLine}`,
                                  `[${state.game.toUpperCase()} 物品] ${item.locationText} · ${item.name} ${item.typeLine} (ilvl ${item.ilvl})\n词缀：\n${(item.modsText ?? []).join('\n')}`
                                )
                              }
                            >
                              挂上下文
                            </button>
                          )}
                          {canMessage && (
                            <button
                              className="btn btn-xs"
                              onClick={() =>
                                sendChatPrompt(
                                  `帮我看这件物品：${item.name ? item.name + ' · ' : ''}${item.typeLine}（ilvl ${item.ilvl ?? '?'}，${item.locationText}）。词缀：${(item.modsText ?? []).join(' / ')}。值不值得留/换/卖？`
                                )
                              }
                            >
                              让 Copilot 看
                            </button>
                          )}
                        </div>
                        {appRes && renderAppraisalCard(appRes)}
                      </>
                    )}
                  </div>
                );
              })}

            {gearListFilter === 'upgrades' && (
              <SlotUpgradeAdvisor
                game={state.game}
                goalId={activeGoal.id}
                snapshotId={snapshot.snapshotId}
                characterName={snapshot.character.name}
                slots={state.slotUpgrades ?? []}
                canCallServer={canCallServer}
                canMessage={canMessage}
                callServer={callServer}
                onRunTradeSearch={(hint) => {
                  setTab('trade');
                  void runTradeSearch(hint);
                }}
                onOpenLink={(url) => void openExternalUrl(url)}
                onShoppingListUpdated={(items) =>
                  setState((prev) => (prev ? { ...prev, shoppingList: items } : prev))
                }
                onSendChat={(text) => void sendChatPrompt(text)}
                onToast={showToast}
                onError={setErrorMsg}
                compact
              />
            )}

            {gearListFilter === 'market' && (
              <>
                <div className="actions-row">
                  <button className="btn btn-xs" onClick={() => void loadMyMarket(false)} disabled={myMarketBusy}>
                    {myMarketBusy ? '查询中…' : '刷新市集在售'}
                  </button>
                  <span className="muted">来源：poe-trade-mcp `my_market`（官方市集 API，按账号抓在售摊位）</span>
                </div>
                {myMarket?.listings && myMarket.listings.listings.length === 0 && (
                  <div className="card muted">市集没有在售物品（或尚未配置账号 / 未登录）。</div>
                )}
                {myMarket?.listings?.listings.map((listing) => {
                  const match = gearItems.find(
                    ({ item }) =>
                      item.locationKind === 'stash' &&
                      listing.stash != null &&
                      item.tabName === listing.stash &&
                      listing.stashPos != null &&
                      item.x === listing.stashPos.x &&
                      item.y === listing.stashPos.y
                  );
                  return (
                    <div
                      key={listing.id ?? `${listing.name}-${listing.stash}-${listing.stashPos?.x}-${listing.stashPos?.y}`}
                      className="item-card"
                    >
                      <div className="card-header">
                        <div>
                          <strong>
                            {listing.name ? `${listing.name} · ` : ''}
                            {listing.type ?? listing.base ?? ''}
                          </strong>
                          <span className="muted">
                            {' '}
                            {listing.stash ? `· ${listing.stash}` : ''}
                            {listing.stashPos ? ` (${listing.stashPos.x},${listing.stashPos.y})` : ''}
                            {listing.indexedHours != null ? ` · ${listing.indexedHours}h` : ''}
                            {listing.stagnant ? ' · 滞留' : ''}
                          </span>
                        </div>
                        <div className="actions-row">
                          <span className="badge badge-gold">{listing.price ?? listing.currencyText ?? '无价'}</span>
                          {match && (
                            <button className="btn btn-xs" onClick={() => selectGearItem(match.item, match.kind)}>
                              在布局中定位
                            </button>
                          )}
                        </div>
                      </div>
                      {listing.mods && listing.mods.length > 0 && (
                        <div className="mod-list">
                          {listing.mods.slice(0, 6).map((mod, index) => (
                            <div key={index}>{mod}</div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </>
            )}

            {stashCandidates.length > 0 && (
              <details style={{ marginTop: 8 }}>
                <summary className="muted">仓库稀有候选（{stashCandidates.length}）</summary>
                {stashCandidates.map((candidate) => {
                  const appRes = appraisals[candidate.itemKey];
                  return (
                    <div key={candidate.itemKey} className="item-card rarity-rare">
                      <div className="card-header">
                        <div>
                          <strong>
                            {candidate.name ? `${candidate.name} · ` : ''}
                            {candidate.baseType}
                          </strong>
                          <span className="muted">
                            {' '}
                            (ilvl {candidate.ilvl ?? '?'} · {candidate.modCount} 条词缀 · {candidate.slot ?? '仓库'})
                          </span>
                        </div>
                        <button
                          className="btn btn-xs btn-primary"
                          disabled={appraisingKey !== null}
                          onClick={() => handleAppraiseItem(candidate.itemKey, undefined, 'lift')}
                        >
                          {appraisingKey === candidate.itemKey ? `估价中 ${appraisingSeconds}s...` : '快速估价'}
                        </button>
                      </div>
                      {appRes && renderAppraisalCard(appRes)}
                    </div>
                  );
                })}
              </details>
            )}
            </div>
          </div>
        )}

        {/* TAB 4: TRADE */}
        {tab === 'trade' && (
          <>
            {/* Persistent Trade Shopping List (0-token one-click scan + clickable URLs + price trend) */}
            {(() => {
              const allShop = state.shoppingList ?? [];
              const visibleShop = showBoughtShop
                ? allShop
                : allShop.filter((x) => x.status !== 'bought');
              const boughtCount = allShop.filter((x) => x.status === 'bought').length;
              const fmtQueryBadge = (q: ShoppingListItem['query']) => {
                const parts: string[] = [];
                if (q.name) parts.push(`名:${q.name}`);
                if (q.type) parts.push(`底:${q.type}`);
                if (q.term) parts.push(`词:${q.term}`);
                if (q.corrupted === false) parts.push('未腐化');
                if (q.corrupted === true) parts.push('腐化');
                if (q.links) parts.push(`${q.links}L`);
                if (q.stats?.length) parts.push(`${q.stats.length}条词缀`);
                if (q.price?.currency) {
                  parts.push(`${q.price.max ? `≤${q.price.max}` : ''}${q.price.currency}`);
                }
                return parts.join(' · ') || '自定义条件';
              };
              return (
                <div className="card">
                  <div className="card-header">
                    <div>
                      <strong>🛒 市集采购清单（过滤条件 + 官网直达 + 价格趋势）</strong>
                      <div className="muted" style={{ fontSize: 11 }}>
                        0 token 一键扫盘，无需模型重新拼条件；扫盘后自动保存官网链接并记录历史价格走势
                      </div>
                    </div>
                    {boughtCount > 0 && (
                      <button
                        className="btn btn-xs"
                        onClick={() => setShowBoughtShop((v) => !v)}
                      >
                        {showBoughtShop ? '隐藏已购' : `显示已购 (${boughtCount})`}
                      </button>
                    )}
                  </div>
                  {visibleShop.length === 0 ? (
                    <div className="muted" style={{ fontSize: 11.5, marginTop: 4 }}>
                      暂无关注中的采购项。可在下方搜完市集后点「+ 存进采购清单」，或在对话里让我帮你直接添加精准过滤条件。
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
                      {visibleShop.map((item) => {
                        const isScanning = scanningShopId === item.id;
                        const hist = item.priceHistory ?? [];
                        return (
                          <div
                            key={item.id}
                            className="appraisal-box"
                            style={{
                              padding: '6px 8px',
                              opacity: item.status === 'bought' ? 0.6 : 1
                            }}
                          >
                            <div className="card-header" style={{ flexWrap: 'wrap', gap: 6 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <span
                                  className={`badge ${
                                    item.status === 'bought'
                                      ? 'badge-green'
                                      : item.priority === 'P0'
                                        ? 'badge-red'
                                        : item.priority === 'P1'
                                          ? 'badge-yellow'
                                          : 'badge-info'
                                  }`}
                                  style={{ fontSize: 10 }}
                                >
                                  {item.status === 'bought' ? '已购入' : item.priority}
                                </span>
                                <strong style={{ fontSize: 12.5 }}>{item.title}</strong>
                                {item.targetBudget && (
                                  <span className="badge badge-info" style={{ fontSize: 10 }}>
                                    预算 {item.targetBudget}
                                  </span>
                                )}
                              </div>
                              <div className="actions-row" style={{ gap: 4 }}>
                                <button
                                  className="btn btn-xs btn-primary"
                                  disabled={Boolean(scanningShopId) || tradeBusy || !canCallServer}
                                  onClick={() => void handleScanShoppingItem(item, false)}
                                  title="按缓存优先(6h)直接扫盘并更新报价与直达链接"
                                >
                                  {isScanning ? '扫盘中...' : '一键扫盘'}
                                </button>
                                <button
                                  className="btn btn-xs"
                                  disabled={Boolean(scanningShopId) || tradeBusy || !canCallServer}
                                  onClick={() => void handleScanShoppingItem(item, true)}
                                  title="强制实时查询最新低价"
                                >
                                  实时刷价
                                </button>
                                {item.tradeUrl && (
                                  <button
                                    type="button"
                                    className="btn btn-xs"
                                    onClick={() => void openExternalUrl(item.tradeUrl!)}
                                    title={item.tradeUrl}
                                  >
                                    直达市集 ↗
                                  </button>
                                )}
                                <button
                                  className="btn btn-xs"
                                  onClick={() => void handleToggleShoppingItem(item)}
                                >
                                  {item.status === 'bought' ? '恢复' : '已买'}
                                </button>
                                <button
                                  className="btn btn-xs"
                                  onClick={() => void handleRemoveShoppingItem(item)}
                                  title="删除此采购项"
                                >
                                  ×
                                </button>
                              </div>
                            </div>
                            <div className="muted" style={{ fontSize: 11, marginTop: 3 }}>
                              条件：{fmtQueryBadge(item.query)}
                              {item.note ? ` ｜ ${item.note}` : ''}
                            </div>
                            {item.lastQuote && (
                              <div style={{ fontSize: 11, marginTop: 3, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                                <span>
                                  <strong>最新行情：</strong>
                                  {item.lastQuote.summaryText}（共 {item.lastQuote.total} 件 ·{' '}
                                  {item.lastQuote.source === 'cache' ? '缓存' : '实时'}）
                                </span>
                                {hist.length >= 2 && (
                                  <span className="muted">
                                    走势：
                                    {hist
                                      .slice(-3)
                                      .map((h) => `${h.fetchedAt.slice(5, 10)} ${h.summaryText}`)
                                      .join(' → ')}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })()}

            <SlotUpgradeAdvisor
              game={state.game}
              goalId={activeGoal.id}
              snapshotId={snapshot.snapshotId}
              characterName={snapshot.character.name}
              slots={state.slotUpgrades ?? []}
              canCallServer={canCallServer}
              canMessage={canMessage}
              callServer={callServer}
              onRunTradeSearch={(hint) => void runTradeSearch(hint)}
              onOpenLink={(url) => void openExternalUrl(url)}
              onShoppingListUpdated={(items) =>
                setState((prev) => (prev ? { ...prev, shoppingList: items } : prev))
              }
              onSendChat={(text) => void sendChatPrompt(text)}
              onToast={showToast}
              onError={setErrorMsg}
            />

            <form className="card" onSubmit={handleManualTradeSubmit}>
              <div className="section-title">
                <span>国服市集速查 ({state.game.toUpperCase()} · 默认 securable · 3 req/5s 串行保护)</span>
              </div>
              <div className="form-row">
                <input
                  className="input"
                  style={{ flex: 1, minWidth: 120 }}
                  placeholder="关键词 term（如 棱光催化剂）"
                  value={tradeTerm}
                  onChange={(e) => setTradeTerm(e.target.value)}
                />
                <input
                  className="input"
                  style={{ flex: 1, minWidth: 110 }}
                  placeholder="传奇名 name（如 无常法袍）"
                  value={tradeName}
                  onChange={(e) => setTradeName(e.target.value)}
                />
                <input
                  className="input"
                  style={{ flex: 1, minWidth: 100 }}
                  placeholder="基底 type（如 召集法杖）"
                  value={tradeType}
                  onChange={(e) => setTradeType(e.target.value)}
                />
              </div>
              <div className="form-row">
                <input
                  className="input"
                  style={{ width: 95 }}
                  placeholder="最高价"
                  value={tradeMaxPrice}
                  onChange={(e) => setTradeMaxPrice(e.target.value)}
                />
                <select
                  className="select"
                  value={tradeCurrency}
                  onChange={(e) => setTradeCurrency(e.target.value)}
                >
                  <option value="divine">神圣石 (divine)</option>
                  <option value="chaos">混沌石 (chaos)</option>
                  <option value="exalted">崇高石 (exalted)</option>
                </select>
                <select
                  className="select"
                  value={tradeCachePreset}
                  onChange={(e) =>
                    setTradeCachePreset(e.target.value as 'cache_6h' | 'cache_24h' | 'live' | 'cache_only')
                  }
                  title="价格缓存策略（由 poe-trade-mcp 统一落盘管理）"
                >
                  <option value="cache_6h">缓存优先 (6h)</option>
                  <option value="cache_24h">历史优先 (24h)</option>
                  <option value="live">强制实时查市集</option>
                  <option value="cache_only">仅查离线缓存</option>
                </select>
                <button className="btn btn-primary" type="submit" disabled={tradeBusy}>
                  {tradeBusy ? '串行查询中...' : '搜市集'}
                </button>
                <button
                  className="btn"
                  type="button"
                  disabled={!tradeTerm.trim() && !tradeName.trim() && !tradeType.trim()}
                  onClick={() => void handleSaveCurrentSearchToShopping()}
                  title="把当前输入的条件和直达链接保存到上方采购清单"
                >
                  + 存清单
                </button>
              </div>
              {presetHints.length > 0 && (
                <div className="chips">
                  {presetHints.map((hint) => (
                    <button
                      key={hint.label}
                      type="button"
                      className="chip"
                      disabled={tradeBusy}
                      onClick={() => runTradeSearch(hint)}
                    >
                      {hint.label}
                    </button>
                  ))}
                </div>
              )}
            </form>

            {/* Liquid Wealth + Personal Market Stall & Sales (C-13 / C-14) */}
            <div className="card">
              <div className="card-header">
                <div>
                  <strong>💰 流动身家 & 我的市集摊位</strong>
                  {state.wealth && (
                    <div className="muted" style={{ fontSize: 11 }}>
                      仓库快照 {state.wealth.snapshotId}
                      {state.wealth.fallbackUsed ? '（自动回退含仓快照）' : ''} · 待售标价仓库格 {state.wealth.pricedStashCount} 件
                    </div>
                  )}
                </div>
                <div className="actions-row" style={{ gap: 6 }}>
                  <button
                    className="btn btn-xs btn-primary"
                    disabled={myMarketBusy || !canCallServer}
                    onClick={() => void loadMyMarket(false)}
                  >
                    {myMarketBusy ? '查询中...' : myMarket ? '刷新摊位(缓存)' : '查我的摊位与成交'}
                  </button>
                  {myMarket && (
                    <button
                      className="btn btn-xs"
                      disabled={myMarketBusy || !canCallServer}
                      onClick={() => void loadMyMarket(true)}
                    >
                      实时重查
                    </button>
                  )}
                </div>
              </div>

              {state.poe2Wealth && (
                <div className="chips" style={{ marginTop: 4 }}>
                  <span className="badge badge-info">神圣石 {state.poe2Wealth.divine ?? '?'}D</span>
                  <span className="badge badge-info">崇高石 {state.poe2Wealth.exalted ?? '?'}</span>
                  {state.poe2Wealth.yesterdayDivine || state.poe2Wealth.yesterdayExalted ? (
                    <span className="badge badge-yellow">
                      昨日 +{state.poe2Wealth.yesterdayDivine ?? 0}D / +{state.poe2Wealth.yesterdayExalted ?? 0} 崇高
                    </span>
                  ) : null}
                  <span className="muted" style={{ fontSize: 11 }}>
                    PoE2 无仓库/背包 API：这是 WeGame 助手展示的赛季累计值（快照 {state.poe2Wealth.snapshotId ?? snapshot.snapshotId}），不是可交易身家的精确口径
                  </span>
                </div>
              )}

              {state.wealth ? (
                <div className="chips" style={{ marginTop: 4 }}>
                  <span className="badge badge-yellow">
                    可交易 神圣 {state.wealth.liquidUnbound.divine}D
                  </span>
                  <span className="badge badge-yellow">
                    可交易 混沌 {state.wealth.liquidUnbound.chaos}C
                  </span>
                  {state.wealth.liquidUnbound.exalted > 0 && (
                    <span className="badge badge-info">崇高 {state.wealth.liquidUnbound.exalted}</span>
                  )}
                  {state.wealth.liquidUnbound.annul > 0 && (
                    <span className="badge badge-info">剥离 {state.wealth.liquidUnbound.annul}</span>
                  )}
                  {state.wealth.liquidUnbound.prismaticCatalyst > 0 && (
                    <span className="badge badge-info">棱光 {state.wealth.liquidUnbound.prismaticCatalyst}</span>
                  )}
                  {state.wealth.liquidUnbound.gcp > 0 && (
                    <span className="badge badge-info">GCP {state.wealth.liquidUnbound.gcp}</span>
                  )}
                  {(state.wealth.accountBound.divine > 0 || state.wealth.accountBound.chaos > 0) && (
                    <span className="badge" title="lockedToAccount=true，无法用于市集交易">
                      账号绑定不可交易：{state.wealth.accountBound.divine}D / {state.wealth.accountBound.chaos}C
                    </span>
                  )}
                </div>
              ) : (
                <div className="muted" style={{ fontSize: 11.5 }}>
                  当前快照暂无仓库通货统计（PoE1 含仓快照会自动统计非绑定/绑定通货）。
                </div>
              )}

              {myMarket && (
                <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div className="card-header" style={{ flexWrap: 'wrap', gap: 6 }}>
                    <div className="chips">
                      {myMarket.freshness && (
                        <span className={`badge ${myMarket.freshness.source === 'live' ? 'badge-green' : 'badge-info'}`}>
                          {myMarket.freshness.source === 'live'
                            ? '实时'
                            : `缓存 · ${Math.max(1, Math.round(myMarket.freshness.ageSec / 60))}分钟前`}
                        </span>
                      )}
                      {myMarket.listings && (
                        <span className="badge badge-info">
                          在售 {myMarket.listings.total} 件
                          {myMarket.listings.stagnantCount > 0 ? ` · 滞销≥${myMarket.listings.stagnantHours}h: ${myMarket.listings.stagnantCount}件` : ''}
                        </span>
                      )}
                      {myMarket.history && (
                        <span className="badge badge-green">
                          近7天成交 {myMarket.history.last7dCount} 笔
                          {myMarket.history.last7dByCurrency.length > 0
                            ? ` (${myMarket.history.last7dByCurrency
                                .map((t) => `${t.total}${t.currencyText ?? t.currency}`)
                                .join(' + ')})`
                            : ''}
                        </span>
                      )}
                      {myMarket.history && myMarket.history.salesSinceSnapshotCount > 0 && (
                        <span className="badge badge-yellow">
                          ⚠ 快照后新增成交 {myMarket.history.salesSinceSnapshotCount} 笔（可能待取回：
                          {myMarket.history.possiblyUnclaimedByCurrency
                            .map((t) => `${t.total}${t.currencyText ?? t.currency}`)
                            .join(' + ')}
                          ）
                        </span>
                      )}
                    </div>
                    {canMessage && myMarket.listings && myMarket.listings.listings.length > 0 && (
                      <button
                        className="btn btn-xs btn-primary"
                        onClick={() =>
                          sendChatPrompt(
                            `请帮我审计一下我当前在售的市集摊位（共 ${myMarket.listings!.total} 件，其中滞销≥${myMarket.listings!.stagnantHours}h 共 ${myMarket.listings!.stagnantCount} 件）。按标价从高到低前 12 件如下：\n${myMarket.listings!.listings
                              .slice(0, 12)
                              .map(
                                (l, idx) =>
                                  `${idx + 1}. [${l.price ?? '无标价'}] ${l.name ? `${l.name}·` : ''}${l.type ?? '?'} (仓库${l.stash ?? '?'}, 挂单${l.indexed ?? '?'}${l.stagnant ? ', 滞销' : ''}) | ${l.mods.slice(0, 3).join(' / ')}`
                              )
                              .join('\n')}\n请告诉我哪些明显虚高需要降价、哪些没意义可以直接清仓、哪些值得留着或调高？`
                          )
                        }
                      >
                        让 Copilot 审计摊位定价
                      </button>
                    )}
                  </div>

                  <div className="actions-row" style={{ gap: 6 }}>
                    <button
                      className={`btn btn-xs ${myMarketSubTab === 'listings' ? 'btn-primary' : ''}`}
                      onClick={() => setMyMarketSubTab('listings')}
                    >
                      在售摊位 ({myMarket.listings?.returned ?? 0}/{myMarket.listings?.total ?? 0})
                    </button>
                    <button
                      className={`btn btn-xs ${myMarketSubTab === 'sales' ? 'btn-primary' : ''}`}
                      onClick={() => setMyMarketSubTab('sales')}
                    >
                      近期成交 ({myMarket.history?.recentSales.length ?? 0})
                    </button>
                  </div>

                  {myMarketSubTab === 'listings' && myMarket.listings && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 260, overflowY: 'auto' }}>
                      {myMarket.listings.listings.map((item, idx) => (
                        <div key={item.id ?? idx} className="appraisal-box" style={{ padding: '5px 8px' }}>
                          <div className="card-header">
                            <div style={{ fontSize: 12 }}>
                              <strong>
                                {item.name ? `${item.name} · ` : ''}
                                {item.type ?? '未知物品'}
                              </strong>
                              <span className="muted" style={{ marginLeft: 6, fontSize: 11 }}>
                                仓「{item.stash ?? '?'}」· {item.indexed ?? '?'}
                              </span>
                              {item.stagnant && (
                                <span className="badge badge-yellow" style={{ marginLeft: 6, fontSize: 10 }}>
                                  滞销
                                </span>
                              )}
                            </div>
                            <span className="badge badge-info">{item.price ?? '无标价'}</span>
                          </div>
                          {item.mods.length > 0 && (
                            <div className="muted" style={{ fontSize: 11 }}>
                              {item.mods.slice(0, 3).join(' ｜ ')}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {myMarketSubTab === 'sales' && myMarket.history && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 260, overflowY: 'auto' }}>
                      {myMarket.history.recentSales.map((sale, idx) => {
                        const isNewSinceSnap = Boolean(
                          myMarket.history?.sinceTimestamp &&
                            sale.time &&
                            Date.parse(sale.time) > Date.parse(myMarket.history.sinceTimestamp)
                        );
                        return (
                          <div key={sale.itemId ?? idx} className="appraisal-box" style={{ padding: '5px 8px' }}>
                            <div className="card-header">
                              <div style={{ fontSize: 12 }}>
                                <strong>
                                  {sale.name ? `${sale.name} · ` : ''}
                                  {sale.type ?? '未知物品'}
                                </strong>
                                <span className="muted" style={{ marginLeft: 6, fontSize: 11 }}>
                                  {sale.relativeTime ?? sale.time ?? '?'}
                                </span>
                                {isNewSinceSnap && (
                                  <span className="badge badge-yellow" style={{ marginLeft: 6, fontSize: 10 }}>
                                    快照后成交
                                  </span>
                                )}
                              </div>
                              <span className="badge badge-green">{sale.price ?? '?'}</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            {tradeResult && (
              <>
                <div className="card">
                  <div className="card-header">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <strong>
                        共 {tradeResult.total} 条在售（展示前 {tradeResult.returned} 条 · {tradeResult.league ?? '?'}）
                      </strong>
                      {tradeResult.freshness && (
                        <span
                          className={`badge ${
                            tradeResult.freshness.source === 'live'
                              ? 'badge-green'
                              : tradeResult.freshness.stale
                                ? 'badge-yellow'
                                : 'badge-info'
                          }`}
                          title={
                            tradeResult.freshness.fetchedAt
                              ? `抓取时间：${tradeResult.freshness.fetchedAt}`
                              : undefined
                          }
                        >
                          {tradeResult.freshness.source === 'live'
                            ? '实时查询'
                            : `缓存 · ${Math.max(1, Math.round(tradeResult.freshness.ageSec / 60))}分钟前${tradeResult.freshness.stale ? ' (已超期)' : ''}`}
                          {tradeResult.freshness.historyCount > 0
                            ? ` · 历史${tradeResult.freshness.historyCount}次`
                            : ''}
                        </span>
                      )}
                    </div>
                    <div className="actions-row" style={{ gap: 4 }}>
                      {tradeResult.tradeUrl && (
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={() => void openExternalUrl(tradeResult.tradeUrl!)}
                          title={tradeResult.tradeUrl}
                        >
                          直达市集 ↗
                        </button>
                      )}
                      {canMessage && tradeResult.listings.length > 0 && (
                      <button
                        className="btn btn-xs btn-primary"
                        onClick={() =>
                          sendChatPrompt(
                            `我刚查了 ${tradeResult.game.toUpperCase()} 市集（共 ${tradeResult.total} 条，分币种行情：${tradeResult.currencyStats
                              .map((c) => `${c.currency} 最低${c.min}/中位${c.median}`)
                              .join('，')}）。前 3 条：\n${tradeResult.listings
                              .slice(0, 3)
                              .map(
                                (l, i) =>
                                  `${i + 1}. ${l.item.name || l.item.typeLine} (${l.price?.amount ?? '?'} ${l.price?.currency ?? ''}): ${l.item.modsCn.slice(0, 4).join(' / ')}`
                              )
                              .join('\n')}\n帮我看看哪条性价比最高？`
                          )
                        }
                      >
                        让 Copilot 评性价比
                      </button>
                      )}
                    </div>
                  </div>
                  <div className="chips">
                    {tradeResult.currencyStats.map((c) => (
                      <span key={c.currency} className="badge badge-info">
                        {c.currency}: {c.count}件 · 最低 {c.min} / 中位 {c.median} / 最高 {c.max}
                      </span>
                    ))}
                  </div>
                </div>

                {tradeResult.listings.map((listing) => (
                  <div key={listing.listingId} className={`item-card rarity-${listing.item.rarity}`}>
                    <div className="card-header">
                      <div>
                        <strong>
                          {listing.item.name ? `${listing.item.name} · ` : ''}
                          {listing.item.typeLine}
                        </strong>
                        <span className="muted">
                          {' '}
                          (ilvl {listing.item.ilvl ?? '?'}
                          {listing.item.corrupted ? ' · 腐化' : ''})
                        </span>
                      </div>
                      <span className="badge badge-yellow">
                        {listing.price?.amount != null
                          ? `${listing.price.amount} ${listing.price.currency ?? ''}`
                          : '无标价'}
                      </span>
                    </div>
                    <div className="mod-list">
                      {listing.item.modsCn.slice(0, 6).map((m, idx) => (
                        <div key={idx}>{m}</div>
                      ))}
                    </div>
                    <div className="actions-row">
                      <span className="muted">
                        卖家：{listing.seller.account ?? '?'} ({listing.seller.status ?? (listing.seller.online ? 'online' : '?')})
                      </span>
                      {listing.whisper && (
                        <button
                          className="btn btn-xs"
                          style={{ marginLeft: 'auto' }}
                          onClick={() => copyText(listing.whisper!)}
                        >
                          复制密语
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </>
            )}
          </>
        )}

        {/* TAB 5: META BENCHMARK & 4-DIM DIFF */}
        {tab === 'benchmark' && (
          <BenchmarkView
            game={state.game}
            snapshot={snapshot}
            activeGoal={activeGoal}
            playerXmlPath={state.context?.pobXmlPath ?? report.pobCalc?.xmlPath ?? null}
            pinnedBenchmark={state.pinnedBenchmark ?? null}
            wealth={state.wealth ?? null}
            poe2Wealth={state.poe2Wealth ?? null}
            canCallServer={canCallServer}
            canMessage={canMessage}
            onCallServer={callServer}
            onSendChat={sendChatPrompt}
            onPinnedChange={(pinned: PinnedBenchmark | null) =>
              setState((prev) => (prev ? { ...prev, pinnedBenchmark: pinned } : prev))
            }
            onToast={showToast}
            onError={setErrorMsg}
          />
        )}
        {/* TAB 6: TOOLKIT (EV RANKER / LOOT FILTER / OFFLINE FTS5 GAMEDATA) */}
        {tab === 'toolkit' && (
          <ToolkitView
            game={state.game}
            characterName={snapshot.character.name}
            goalId={activeGoal.id}
            snapshotId={snapshot.snapshotId}
            currentLiquidDivine={
              state.game === 'poe2'
                ? (state.poe2Wealth?.divine ?? null)
                : (state.wealth?.liquidUnbound.divine ?? null)
            }
            canCallServer={canCallServer}
            canMessage={canMessage}
            onCallServer={callServer}
            onSendChat={sendChatPrompt}
            onToast={showToast}
            onError={setErrorMsg}
          />
        )}
      </main>

      {/* Footer */}
      <footer className="footer">
        <div>
          <span className={`dot ${upstream.characterMcp.connected ? 'dot-ok' : 'dot-err'}`} />
          character
          {' · '}
          <span className={`dot ${upstream.tradeMcp.connected ? 'dot-ok' : 'dot-err'}`} />
          trade
          {' · '}
          <span className={`dot ${upstream.appraisalMcp.connected ? 'dot-ok' : 'dot-err'}`} />
          appraisal(PoE1)
          {' · '}
          <span className={`dot ${upstream.pobCalcMcp?.connected ? 'dot-ok' : 'dot-err'}`} />
          pob-calc
          {' · '}
          <span className={`dot ${upstream.ninjaMcp?.connected ? 'dot-ok' : 'dot-err'}`} />
          ninja
        </div>
        <div className="actions-row">
          {contextAttached && (
            <>
              <span className="badge badge-info">已挂上下文：{contextAttached}</span>
              <button className="btn btn-xs" onClick={clearContext}>
                清除
              </button>
            </>
          )}
          <span>Phase 3 · PoE Build Copilot</span>
        </div>
      </footer>
    </div>
  );
}

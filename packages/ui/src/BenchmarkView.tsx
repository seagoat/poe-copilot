import React, { useEffect, useState } from 'react';
import type {
  BenchmarkDiffReport,
  BenchmarkSummary,
  CharacterSnapshot,
  DiscoveredBuildGuide,
  GameId,
  NinjaLeagueMetaOverview,
  PinnedBenchmark,
  WealthSummary
} from '@poe-copilot/core';

interface BenchmarkViewProps {
  game: GameId;
  snapshot: CharacterSnapshot;
  playerXmlPath: string | null;
  pinnedBenchmark: PinnedBenchmark | null;
  wealth: WealthSummary | null;
  canCallServer: boolean;
  canMessage: boolean;
  onCallServer: <T>(name: string, args?: Record<string, unknown>) => Promise<T>;
  onSendChat: (text: string) => void;
  onPinnedChange: (pinned: PinnedBenchmark | null) => void;
  onToast: (msg: string) => void;
  onError: (msg: string) => void;
}

const TIER_LABEL: Record<string, string> = {
  leveling: '开荒',
  early: '起步',
  mid: '中配',
  late: '后期',
  endgame: '毕业/顶配',
  ag: '守卫',
  other: '其他'
};

export function BenchmarkView(props: BenchmarkViewProps) {
  const {
    game,
    snapshot,
    playerXmlPath,
    pinnedBenchmark,
    wealth,
    canCallServer,
    canMessage,
    onCallServer,
    onSendChat,
    onPinnedChange,
    onToast,
    onError
  } = props;

  const [pinBusy, setPinBusy] = useState(false);

  const [metaOverviews, setMetaOverviews] = useState<NinjaLeagueMetaOverview[]>([]);
  const [metaLoading, setMetaLoading] = useState(false);
  const [ascFilterOnly, setAscFilterOnly] = useState(false);

  const [benchmarks, setBenchmarks] = useState<BenchmarkSummary[]>([]);
  const [selectedBenchId, setSelectedBenchId] = useState('');
  const [selectedItemSetId, setSelectedItemSetId] = useState('');

  const [importOpen, setImportOpen] = useState(false);
  const [importInput, setImportInput] = useState('');
  const [importTitle, setImportTitle] = useState('');
  const [importBusy, setImportBusy] = useState(false);

  const [discoverAsc, setDiscoverAsc] = useState(snapshot.character.className || '');
  const [discoverSkill, setDiscoverSkill] = useState('');
  const [discoveredGuides, setDiscoveredGuides] = useState<DiscoveredBuildGuide[]>([]);
  const [discoverFallbackNote, setDiscoverFallbackNote] = useState<string | null>(null);
  const [discoverBusy, setDiscoverBusy] = useState(false);
  const [refreshBusy, setRefreshBusy] = useState(false);

  const [diffReport, setDiffReport] = useState<BenchmarkDiffReport | null>(null);
  const [diffBusy, setDiffBusy] = useState(false);

  useEffect(() => {
    setDiscoverAsc(snapshot.character.className || '');
    setDiscoveredGuides([]);
    setDiscoverFallbackNote(null);
  }, [game, snapshot.character.className]);

  const loadInitial = async (forceRefreshMeta = false) => {
    if (!canCallServer) return;
    setMetaLoading(true);
    try {
      const [metaRes, benchRes] = await Promise.all([
        onCallServer<{ overviews: NinjaLeagueMetaOverview[] }>('app_meta_overview', {
          game,
          forceRefresh: forceRefreshMeta
        }),
        onCallServer<{ benchmarks: BenchmarkSummary[] }>('app_benchmark_list', { game })
      ]);
      setMetaOverviews(metaRes.overviews ?? []);
      const list = benchRes.benchmarks ?? [];
      setBenchmarks(list);
      const asc = (snapshot.character.className || '').trim();
      const hasMatchingAscBench =
        asc.length > 0 &&
        list.some((b) => (b.ascendancyName || '').toLowerCase().includes(asc.toLowerCase()));

      if (list.length > 0 && !list.some((b) => b.id === selectedBenchId)) {
        const pinnedMatch = pinnedBenchmark ? list.find((b) => b.id === pinnedBenchmark.benchmarkId) : null;
        const first = pinnedMatch ?? list[0];
        setSelectedBenchId(first.id);
        const preferredStage =
          (pinnedMatch && pinnedBenchmark?.itemSetId
            ? first.stages.find((s) => s.itemSetId === pinnedBenchmark.itemSetId)
            : null) ??
          first.stages.find((s) => s.tier === 'mid' && !s.hasMageblood) ??
          first.stages.find((s) => s.tier === 'late' && !s.hasMageblood) ??
          first.stages.find((s) => s.tier !== 'ag' && s.tier !== 'leveling') ??
          first.stages[0];
        setSelectedItemSetId(preferredStage?.itemSetId ?? '');
      } else if (list.length === 0) {
        setSelectedBenchId('');
        setSelectedItemSetId('');
      }

      // Auto-discover online popular benchmarks when local library is empty or has no guide for this ascendancy
      if (list.length === 0 || !hasMatchingAscBench) {
        setDiscoverBusy(true);
        try {
          const disc = await onCallServer<{
            guides: DiscoveredBuildGuide[];
            fallbackUsed?: string | null;
          }>('app_benchmark_discover', {
            game,
            ascendancy: asc || undefined,
            autoImportTop: 0
          });
          setDiscoveredGuides(disc.guides ?? []);
          if (disc.guides && disc.guides.length > 0) {
            setDiscoverFallbackNote(
              `已自动按「${asc || game.toUpperCase()}」人气排行拉取 ${disc.guides.length} 份当季带 pobb.in 活链的参考方案，点「一键拉取前 3 入库」或单条「拉取入库」即可开始对标。`
            );
          }
        } catch {
          // non-fatal auto-discover fallback
        } finally {
          setDiscoverBusy(false);
        }
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setMetaLoading(false);
    }
  };

  useEffect(() => {
    void loadInitial(false);
  }, [game, snapshot.character.className, canCallServer]);

  const activeBench = benchmarks.find((b) => b.id === selectedBenchId) ?? null;

  const handleSelectBench = (id: string) => {
    setSelectedBenchId(id);
    const b = benchmarks.find((x) => x.id === id);
    if (b) {
      const preferred =
        b.stages.find((s) => s.tier === 'mid' && !s.hasMageblood) ??
        b.stages.find((s) => s.tier !== 'ag' && s.tier !== 'leveling') ??
        b.stages[0];
      setSelectedItemSetId(preferred?.itemSetId ?? '');
    } else {
      setSelectedItemSetId('');
    }
  };

  const handleImport = async () => {
    const raw = importInput.trim();
    if (!raw) return;
    setImportBusy(true);
    try {
      const args: Record<string, unknown> = { game, title: importTitle.trim() || undefined };
      if (/pobb\.in\//i.test(raw)) {
        args.pobbInUrl = raw;
      } else if (/\.xml$/i.test(raw) || /^[A-Za-z]:[\\/]/.test(raw) || raw.startsWith('/')) {
        args.xmlPath = raw;
      } else {
        args.pobCode = raw;
      }
      const res = await onCallServer<{ imported: BenchmarkSummary[]; benchmarks: BenchmarkSummary[] }>(
        'app_benchmark_import',
        args
      );
      setBenchmarks(res.benchmarks ?? []);
      if (res.imported?.[0]) {
        handleSelectBench(res.imported[0].id);
        onToast(`已导入标杆：${res.imported[0].title}（${res.imported[0].stages.length} 阶段）`);
      }
      setImportInput('');
      setImportTitle('');
      setImportOpen(false);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setImportBusy(false);
    }
  };

  const handleDiscover = async (autoImportTop = 0) => {
    if (!canCallServer) return;
    setDiscoverBusy(true);
    try {
      const res = await onCallServer<{
        guides: DiscoveredBuildGuide[];
        imported: BenchmarkSummary[];
        benchmarks: BenchmarkSummary[];
      }>('app_benchmark_discover', {
        game,
        ascendancy: discoverAsc.trim() || undefined,
        skillQuery: discoverSkill.trim() || undefined,
        autoImportTop
      });
      setDiscoveredGuides(res.guides ?? []);
      if (res.benchmarks) setBenchmarks(res.benchmarks);
      if (res.imported?.length > 0) {
        handleSelectBench(res.imported[0].id);
        onToast(`已在线拉取并入库 ${res.imported.length} 份最新 pobb.in 标杆`);
      } else {
        onToast(`在线发现 ${(res.guides ?? []).length} 条带 pobb.in 活链的大佬攻略`);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setDiscoverBusy(false);
    }
  };

  const handleImportGuide = async (g: DiscoveredBuildGuide) => {
    if (!g.pobbInUrl || !canCallServer) return;
    setImportBusy(true);
    try {
      const title = [g.author, g.version, g.title.slice(0, 48)].filter(Boolean).join(' · ');
      const res = await onCallServer<{ imported: BenchmarkSummary[]; benchmarks: BenchmarkSummary[] }>(
        'app_benchmark_import',
        {
          game,
          pobbInUrl: g.pobbInUrl,
          title,
          tags: [...(g.version ? [g.version] : []), ...(g.author ? [g.author] : []), ...g.tags]
        }
      );
      setBenchmarks(res.benchmarks ?? []);
      if (res.imported?.[0]) {
        handleSelectBench(res.imported[0].id);
        onToast(`已从 pobb.in 拉取最新配置：${res.imported[0].title}`);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setImportBusy(false);
    }
  };

  const handleRefreshOnline = async () => {
    if (!canCallServer) return;
    setRefreshBusy(true);
    try {
      const res = await onCallServer<{
        checked: number;
        updated: Array<{ id: string; title: string }>;
        unchanged: Array<{ id: string; title: string }>;
        failed: Array<{ id: string; title: string; error: string }>;
        benchmarks: BenchmarkSummary[];
      }>('app_benchmark_refresh', { game });
      if (res.benchmarks) setBenchmarks(res.benchmarks);
      onToast(
        `远程更新检查完成（${res.checked} 份 pobb.in）：更新 ${res.updated.length} / 最新 ${res.unchanged.length}${res.failed.length ? ` / 失败 ${res.failed.length}` : ''}`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshBusy(false);
    }
  };

  const handleRunDiff = async () => {
    if (!selectedBenchId) return;
    setDiffBusy(true);
    try {
      const res = await onCallServer<{ diff: BenchmarkDiffReport }>('app_benchmark_diff', {
        game,
        playerXmlPath: playerXmlPath ?? undefined,
        snapshotId: snapshot.snapshotId,
        benchmarkId: selectedBenchId,
        itemSetId: selectedItemSetId || undefined,
        excludeMageblood: !selectedItemSetId
      });
      setDiffReport(res.diff);
      onToast(`四维对标完成：${res.diff.benchmark.itemSetTitle}`);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setDiffBusy(false);
    }
  };

  const handlePinBenchmark = async (bench: BenchmarkSummary, itemSetId?: string) => {
    if (!canCallServer) return;
    setPinBusy(true);
    try {
      const stage =
        bench.stages.find((s) => s.itemSetId === itemSetId) ??
        bench.stages.find((s) => s.tier === 'mid' && !s.hasMageblood) ??
        bench.stages[0];
      const res = await onCallServer<{ pinnedBenchmark: PinnedBenchmark | null }>('app_pin_benchmark', {
        action: 'pin',
        game,
        characterName: snapshot.character.name,
        benchmarkId: bench.id,
        benchmarkTitle: bench.title,
        itemSetId: stage?.itemSetId,
        itemSetTitle: stage?.title,
        tier: stage?.tier
      });
      onPinnedChange(res.pinnedBenchmark ?? null);
      onToast(`已锁定主参考路线：${bench.title}${stage ? ` · ${stage.title}` : ''}`);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setPinBusy(false);
    }
  };

  const handleUnpinBenchmark = async () => {
    if (!canCallServer) return;
    setPinBusy(true);
    try {
      await onCallServer('app_pin_benchmark', {
        action: 'unpin',
        game,
        characterName: snapshot.character.name
      });
      onPinnedChange(null);
      onToast('已解除主参考路线锁定');
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setPinBusy(false);
    }
  };

  const handleAskRouteDecision = () => {
    const wealthText = wealth
      ? `流动可交易身家 ${wealth.liquidUnbound.divine}D + ${wealth.liquidUnbound.chaos}C（绑定 ${wealth.accountBound.divine}D 不可交易）`
      : '身家未统计';
    const candidateLines = benchmarks
      .map((b, i) => {
        const nonMbStages = b.stages.filter((s) => !s.hasMageblood && s.tier !== 'ag').map((s) => s.title);
        return `${i + 1}. 【${b.title}】(${b.ascendancyName} · ${b.mainSkillName ?? '?'} · ${b.stages.length}阶段 · 灵体${b.spectreCount} · 来源${b.sourceKind}) | 非魔血阶段：${nonMbStages.slice(0, 3).join(' / ') || '无'}`;
      })
      .join('\n');
    onSendChat(
      `请结合我当前角色「${snapshot.character.name}」(Lv${snapshot.character.level} ${snapshot.character.className}，${wealthText}) 的现有短板，帮我在以下已入库的大佬方案里做一次选路判断：\n${candidateLines}\n${pinnedBenchmark ? `当前已锁定主路线：${pinnedBenchmark.benchmarkTitle}（${pinnedBenchmark.itemSetTitle ?? '?'}）。` : '当前尚未锁定主路线。'}\n请告诉我：1) 哪个方案最贴合我当前阶段和预算？2) 其他方案有哪些单点机制/装备思路值得偷师？3) 我应该锁定哪个方案作为主参考路线，还是维持现状只补局部短板？`
    );
  };

  return (
    <>
      {/* 0. Pinned Primary Route Banner + Multi-Route Decision Card */}
      <div className="card">
        <div className="card-header">
          <div>
            <div className="section-title" style={{ marginBottom: 2 }}>
              🎯 主参考路线与多大佬选路决策
            </div>
            <div className="muted" style={{ fontSize: 11 }}>
              锁定后的主路线会同步注入 Copilot 诊断上下文，避免多个大佬作业互相打架
            </div>
          </div>
          {canMessage && benchmarks.length > 0 && (
            <button className="btn btn-xs btn-primary" onClick={handleAskRouteDecision}>
              结合短板让 Copilot 帮我选路
            </button>
          )}
        </div>

        {pinnedBenchmark ? (
          <div
            className="appraisal-box"
            style={{ marginTop: 6, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}
          >
            <div>
              <span className="badge badge-green" style={{ marginRight: 6 }}>
                已锁定主路线
              </span>
              <strong>{pinnedBenchmark.benchmarkTitle}</strong>
              {pinnedBenchmark.itemSetTitle && (
                <span className="muted" style={{ marginLeft: 6, fontSize: 11 }}>
                  阶段：{pinnedBenchmark.itemSetTitle}
                </span>
              )}
              {pinnedBenchmark.reason && (
                <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>
                  锁定理由：{pinnedBenchmark.reason}
                </div>
              )}
            </div>
            <button
              className="btn btn-xs"
              disabled={pinBusy}
              onClick={() => void handleUnpinBenchmark()}
            >
              解除锁定
            </button>
          </div>
        ) : (
          <div className="muted" style={{ fontSize: 11.5, marginTop: 4 }}>
            尚未锁定主参考路线：下方可先横向对比各路大佬配置，或点右上角让 Copilot 结合你的短板和身家帮你做取舍后再锁定。
          </div>
        )}

        {benchmarks.length >= 2 && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 6, marginTop: 8 }}>
            {benchmarks.map((b) => {
              const isPinned = pinnedBenchmark?.benchmarkId === b.id;
              const isSelected = selectedBenchId === b.id;
              const nonMbCount = b.stages.filter((s) => !s.hasMageblood && s.tier !== 'ag').length;
              return (
                <div
                  key={b.id}
                  className="appraisal-box"
                  style={{
                    padding: '6px 8px',
                    borderColor: isPinned ? 'var(--green, #22c55e)' : isSelected ? 'var(--accent, #60a5fa)' : undefined
                  }}
                >
                  <div style={{ fontSize: 11.5, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                    {isPinned && <span className="badge badge-green" style={{ fontSize: 9.5 }}>主路线</span>}
                    <span title={b.title} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {b.title}
                    </span>
                  </div>
                  <div className="muted" style={{ fontSize: 10.5, marginTop: 3 }}>
                    {b.ascendancyName} · {b.mainSkillName ?? '未识别主技能'}
                  </div>
                  <div className="muted" style={{ fontSize: 10.5 }}>
                    {b.stages.length} 阶段（非魔血 {nonMbCount}）· 灵体 {b.spectreCount} ·{' '}
                    {b.sourceKind === 'pobb_in' ? 'pobb.in活链' : b.sourceKind}
                  </div>
                  <div className="actions-row" style={{ marginTop: 6, gap: 4 }}>
                    <button
                      className={`btn btn-xs ${isSelected ? 'btn-primary' : ''}`}
                      onClick={() => handleSelectBench(b.id)}
                    >
                      {isSelected ? '当前选中' : '切此对标'}
                    </button>
                    {!isPinned && (
                      <button
                        className="btn btn-xs"
                        disabled={pinBusy}
                        onClick={() => void handlePinBenchmark(b)}
                      >
                        锁定为主路线
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 1. poe.ninja Public Meta Overview */}
      <div className="card">
        <div className="card-header">
          <div>
            <div className="section-title" style={{ marginBottom: 2 }}>
              poe.ninja 实时天梯大盘（{game.toUpperCase()} · SC / HC / SSF）
            </div>
            <div className="muted" style={{ fontSize: 11 }}>
              直连 poe.ninja 公开 JSON 接口（6h 本地缓存）· 横向观察同升华与主流流派趋势
            </div>
          </div>
          <div className="actions-row" style={{ gap: 6 }}>
            <button
              className={`btn btn-xs ${ascFilterOnly ? 'btn-primary' : ''}`}
              onClick={() => setAscFilterOnly((v) => !v)}
            >
              {ascFilterOnly ? `仅看 ${snapshot.character.className}` : '全部热门'}
            </button>
            <button className="btn btn-xs" disabled={metaLoading} onClick={() => void loadInitial(true)}>
              {metaLoading ? '刷新中...' : '刷新大盘'}
            </button>
          </div>
        </div>

        {metaOverviews.length === 0 ? (
          <div className="muted" style={{ fontSize: 11, marginTop: 6 }}>
            {metaLoading ? '正在拉取 poe.ninja 公开大盘...' : '暂无大盘数据'}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
            {metaOverviews.map((ov) => {
              const filtered = ascFilterOnly
                ? ov.statistics.filter((s) =>
                    s.ascendancy.toLowerCase().includes(snapshot.character.className.toLowerCase())
                  )
                : ov.statistics.slice(0, 6);
              return (
                <div key={ov.leagueUrl} className="appraisal-box" style={{ padding: '6px 8px' }}>
                  <div className="card-header" style={{ marginBottom: 4 }}>
                    <strong style={{ fontSize: 11.5 }}>
                      {ov.leagueName}{' '}
                      {ov.hardcore && <span className="badge badge-red" style={{ fontSize: 9.5 }}>HC</span>}
                    </strong>
                    <span className="muted" style={{ fontSize: 10.5 }}>
                      样本 {ov.totalBuilds.toLocaleString()} 人 {ov.fromCache ? '· 缓存' : '· 实时'}
                    </span>
                  </div>
                  {filtered.length === 0 ? (
                    <div className="muted" style={{ fontSize: 10.5 }}>
                      当前升华未进入该区 Top 10 热门大盘
                    </div>
                  ) : (
                    <div className="chips">
                      {filtered.map((s, idx) => (
                        <span
                          key={`${s.ascendancy}-${s.skill ?? idx}`}
                          className={`badge ${
                            s.ascendancy.toLowerCase() === snapshot.character.className.toLowerCase()
                              ? 'badge-green'
                              : 'badge-info'
                          }`}
                          style={{ fontSize: 10.5 }}
                        >
                          {s.ascendancy}
                          {s.skill ? ` · ${s.skill}` : ''} {s.percentage}%
                          {s.trend > 0 ? ' ↑' : s.trend < 0 ? ' ↓' : ''}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 2. Online Live Guide Discovery (Step 1/2: Auto-matched by Game + Ascendancy + Skill) */}
      <div className="card">
        <div className="card-header">
          <div>
            <div className="section-title" style={{ marginBottom: 2 }}>
              ① 当季热门参考系自动发现（按 {game.toUpperCase()} 升华/技能人气排行拉取 pobb.in 活链）
            </div>
            <div className="muted" style={{ fontSize: 11 }}>
              优先按升华 + 主技能匹配；缺失时自动回退到同升华热门排行，一键入库即可对标（无需手动导 XML）
            </div>
          </div>
        </div>
        {discoverFallbackNote && (
          <div className="banner info" style={{ marginTop: 6, fontSize: 11 }}>
            {discoverFallbackNote}
          </div>
        )}
        <div className="actions-row" style={{ marginTop: 6, gap: 6, flexWrap: 'wrap' }}>
          <input
            className="input"
            style={{ width: 145, fontSize: 11 }}
            placeholder={game === 'poe2' ? '升华（如 Gemling Legionnaire）' : '升华（如 Necromancer）'}
            value={discoverAsc}
            onChange={(e) => setDiscoverAsc(e.target.value)}
          />
          <input
            className="input"
            style={{ flex: 1, minWidth: 150, fontSize: 11 }}
            placeholder={game === 'poe2' ? '技能关键词（可选，如 Grenade / Flameblast / Arc）' : '技能关键词（可选，如 Animate Weapon / Spectre）'}
            value={discoverSkill}
            onChange={(e) => setDiscoverSkill(e.target.value)}
          />
          <button
            className="btn btn-xs"
            disabled={discoverBusy || !canCallServer}
            onClick={() => void handleDiscover(0)}
          >
            {discoverBusy ? '检索中...' : '按升华/技能搜热门 BD'}
          </button>
          <button
            className="btn btn-xs btn-primary"
            disabled={discoverBusy || !canCallServer}
            onClick={() => void handleDiscover(3)}
          >
            一键拉取前 3 入库
          </button>
        </div>

        {discoveredGuides.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 8 }}>
            {discoveredGuides.slice(0, 8).map((g, idx) => (
              <div
                key={`${g.pobbInUrl ?? g.title}-${idx}`}
                className="appraisal-box"
                style={{ padding: '5px 8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 11.5, fontWeight: 600 }}>
                    {g.version && (
                      <span className="badge badge-info" style={{ marginRight: 5, fontSize: 9.5 }}>
                        {g.version}
                      </span>
                    )}
                    {g.author && <span style={{ marginRight: 6 }}>{g.author}</span>}
                    {g.popularity && <span className="muted" style={{ fontSize: 10.5 }}>({g.popularity})</span>}
                  </div>
                  <div className="muted" style={{ fontSize: 10.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={g.title}>
                    {g.title}
                  </div>
                </div>
                {g.pobbInUrl && (
                  <button
                    className="btn btn-xs btn-primary"
                    style={{ flexShrink: 0 }}
                    disabled={importBusy}
                    onClick={() => void handleImportGuide(g)}
                  >
                    拉取入库
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3. Authoritative PoB Benchmark Library + Diff Runner */}
      <div className="card">
        <div className="card-header">
          <div>
            <div className="section-title" style={{ marginBottom: 2 }}>
              ② 已入库参考系与多维对标（装备 / 技能 / 天赋简中{game === 'poe1' ? ' / 灵体' : ''}）
            </div>
            <div className="muted" style={{ fontSize: 11 }}>
              点「检查远程更新」自动同步 pobb.in 作者最新版；手动导入仅作底部兜底
            </div>
          </div>
          <div className="actions-row" style={{ gap: 6 }}>
            <button
              className="btn btn-xs"
              disabled={refreshBusy || !canCallServer}
              onClick={() => void handleRefreshOnline()}
            >
              {refreshBusy ? '检查中...' : '检查远程更新'}
            </button>
          </div>
        </div>

        <div className="actions-row" style={{ marginTop: 8, gap: 6, flexWrap: 'wrap' }}>
          <select
            className="select"
            style={{ flex: 1, minWidth: 190, fontSize: 11 }}
            value={selectedBenchId}
            onChange={(e) => handleSelectBench(e.target.value)}
          >
            {benchmarks.length === 0 ? (
              <option value="">
                当前 {game.toUpperCase()} 标杆库为空 — 请直接从上方「当季热门参考系」一键拉取入库
              </option>
            ) : (
              benchmarks.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.title} ({b.ascendancyName} · {b.stages.length} 阶段)
                </option>
              ))
            )}
          </select>

          {activeBench && activeBench.stages.length > 0 && (
            <select
              className="select"
              style={{ flex: 1, minWidth: 190, fontSize: 11 }}
              value={selectedItemSetId}
              onChange={(e) => setSelectedItemSetId(e.target.value)}
            >
              {activeBench.stages
                .filter((s) => s.tier !== 'ag')
                .map((s) => (
                  <option key={s.itemSetId} value={s.itemSetId}>
                    [{TIER_LABEL[s.tier] ?? s.tier}]{s.hasMageblood ? ' [含魔血]' : ''} {s.title}
                  </option>
                ))}
            </select>
          )}

          <button
            className="btn btn-xs btn-primary"
            disabled={diffBusy || !selectedBenchId || !canCallServer}
            onClick={() => void handleRunDiff()}
          >
            {diffBusy ? '四维比对中...' : '开始四维对标'}
          </button>
          {activeBench && (
            <button
              className="btn btn-xs"
              disabled={pinBusy || !canCallServer}
              onClick={() => void handlePinBenchmark(activeBench, selectedItemSetId)}
              title="将当前选中的大佬与阶段锁定为本角色的主参考路线"
            >
              {pinnedBenchmark?.benchmarkId === activeBench.id ? '更新锁定阶段' : '锁定此路线'}
            </button>
          )}
        </div>

        {diffReport && (
          <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {/* Highlights */}
            <div className="appraisal-box">
              <div className="card-header">
                <strong>
                  核心结论 · vs {diffReport.benchmark.itemSetTitle}
                  {diffReport.benchmark.hasMageblood && (
                    <span className="badge badge-yellow" style={{ marginLeft: 6, fontSize: 10 }}>含魔血顶配</span>
                  )}
                </strong>
                {canMessage && (
                  <button
                    className="btn btn-xs btn-primary"
                    onClick={() =>
                      onSendChat(
                        `我刚用参考系把「${snapshot.character.name}」跟标杆「${diffReport.benchmark.title} · ${diffReport.benchmark.itemSetTitle}」做了四维对标：\n` +
                          diffReport.highlights.map((h) => `- ${h}`).join('\n') +
                          `\n缺失关键天赋/专精：${diffReport.treeDiff.missingInPlayer
                            .slice(0, 6)
                            .map((n) => n.nameCn || n.nameEn)
                            .join('、')}` +
                          `\n请结合我当前预算和本地 PoB 引擎，帮我排一个最高性价比的改进顺序。`
                      )
                    }
                  >
                    让 Copilot 出改进方案
                  </button>
                )}
              </div>
              <ul className="evidence" style={{ marginTop: 4 }}>
                {diffReport.highlights.map((h, i) => (
                  <li key={i}>{h}</li>
                ))}
              </ul>
            </div>

            {/* Dim 1: Gear Diff */}
            <div className="appraisal-box">
              <strong>① 装备槽位差异</strong>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 5 }}>
                {diffReport.gearDiff
                  .filter((g) => g.status !== 'both_empty')
                  .map((g) => (
                    <div
                      key={g.slot}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 11,
                        borderBottom: '1px solid rgba(128,128,128,0.14)',
                        paddingBottom: 3
                      }}
                    >
                      <span>
                        <strong>{g.slotCn}</strong>：{g.note}
                      </span>
                      <span
                        className={`badge ${
                          g.status === 'match'
                            ? 'badge-green'
                            : g.status === 'missing_unique' || g.status === 'different_unique'
                              ? 'badge-red'
                              : 'badge-yellow'
                        }`}
                        style={{ fontSize: 9.5, flexShrink: 0 }}
                      >
                        {g.status === 'match'
                          ? '一致'
                          : g.status === 'missing_unique'
                            ? '缺暗金'
                            : g.status === 'different_unique'
                              ? '暗金不同'
                              : g.status === 'upgrade_rare'
                                ? '底材/黄装差'
                                : '多出'}
                      </span>
                    </div>
                  ))}
              </div>
            </div>

            {/* Dim 2: Skill Diff */}
            <div className="appraisal-box">
              <strong>
                ② 技能 6L 与功能技差异（{diffReport.skillDiff.mainSkillPlayer ?? '?'} vs{' '}
                {diffReport.skillDiff.mainSkillTarget ?? '?'}）
              </strong>
              <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>
                标杆缺少辅石：{diffReport.skillDiff.missingSupports.join('、') || '无'}
                {diffReport.skillDiff.extraPlayerSupports.length > 0
                  ? ` ｜ 你改带：${diffReport.skillDiff.extraPlayerSupports.join('、')}`
                  : ''}
              </div>
              {diffReport.skillDiff.levelOrQualityGaps.length > 0 && (
                <div className="chips" style={{ marginTop: 4 }}>
                  {diffReport.skillDiff.levelOrQualityGaps.map((g) => (
                    <span key={g.gem} className="badge badge-yellow" style={{ fontSize: 10 }}>
                      {g.gem}: {g.player} → {g.target}
                    </span>
                  ))}
                </div>
              )}
              {diffReport.skillDiff.missingUtilityGems.length > 0 && (
                <div className="muted" style={{ fontSize: 10.5, marginTop: 4 }}>
                  标杆多带功能技：{diffReport.skillDiff.missingUtilityGems.slice(0, 10).join('、')}
                </div>
              )}
            </div>

            {/* Dim 3: Passive Tree Diff */}
            <div className="appraisal-box">
              <strong>
                ③ 天赋树对比（重合度 {diffReport.treeDiff.overlapPct}% · 你 {diffReport.treeDiff.playerNodeCount} 点 vs 标杆{' '}
                {diffReport.treeDiff.targetNodeCount} 点）
              </strong>
              <div style={{ marginTop: 4 }}>
                <div className="muted" style={{ fontSize: 10.5 }}>标杆有 / 你未点的关键大点与专精：</div>
                <div className="chips" style={{ marginTop: 3 }}>
                  {diffReport.treeDiff.missingInPlayer.length === 0 ? (
                    <span className="badge badge-green" style={{ fontSize: 10 }}>关键大点全覆盖 ✓</span>
                  ) : (
                    diffReport.treeDiff.missingInPlayer.slice(0, 12).map((n) => (
                      <span key={n.id} className="badge badge-yellow" style={{ fontSize: 10 }} title={`#${n.id} ${n.nameEn ?? ''}`}>
                        {n.nameCn || n.nameEn || `#${n.id}`}
                      </span>
                    ))
                  )}
                </div>
              </div>
            </div>

            {/* Dim 4: Spectre Diff (PoE1 only) */}
            {game === 'poe1' && (
              <div className="appraisal-box">
                <strong>
                  ④ 灵体对比（你 {diffReport.spectreDiff.playerSpectres.length} 只 vs 标杆{' '}
                  {diffReport.spectreDiff.targetSpectres.length} 只）
                </strong>
                <div className="muted" style={{ fontSize: 10.5, marginTop: 3 }}>
                  标杆多带：{diffReport.spectreDiff.missingInPlayer.map((s) => s.split('/').pop()).join('、') || '无'}
                  {' ｜ '}
                  你多带：{diffReport.spectreDiff.extraInPlayer.map((s) => s.split('/').pop()).join('、') || '无'}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 4. Fallback Manual Import (Collapsed by default; secondary to online discovery) */}
      <details
        className="card"
        open={importOpen}
        onToggle={(e) => setImportOpen((e.currentTarget as HTMLDetailsElement).open)}
      >
        <summary style={{ cursor: 'pointer', fontSize: 12, fontWeight: 600 }}>
          ③ 后备兜底：手动提交本地 XML / PoB 导出码 / pobb.in 链接
        </summary>
        <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>
          当在线热门库未收录冷门小众构筑，或你想对标自己保存的本地 PoB 作业时使用
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
          <input
            className="input"
            style={{ fontSize: 11 }}
            placeholder="自定义标杆名称（可选，如：PoE2 自研榴弹火爆作业）"
            value={importTitle}
            onChange={(e) => setImportTitle(e.target.value)}
          />
          <textarea
            className="input"
            rows={3}
            style={{ fontSize: 11, fontFamily: 'monospace' }}
            placeholder="粘贴 pobb.in 链接、PoB 导出码，或本机 .xml 路径"
            value={importInput}
            onChange={(e) => setImportInput(e.target.value)}
          />
          <div className="actions-row" style={{ justifyContent: 'flex-end' }}>
            <button
              className="btn btn-xs btn-primary"
              disabled={importBusy || !importInput.trim()}
              onClick={() => void handleImport()}
            >
              {importBusy ? '解析导入中...' : '解析并加入标杆库'}
            </button>
          </div>
        </div>
      </details>
    </>
  );
}

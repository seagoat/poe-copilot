import { useEffect, useState } from 'react';
import type {
  GameId,
  GeneratedLootFilterResult,
  LootFilterValidationReport,
  UpgradeEvReport,
  UpgradeStrategyBias
} from '@poe-copilot/core';

type ToolkitSection = 'ev' | 'filter' | 'knowledge';

type GamedataKind = 'all' | 'mechanic' | 'gem' | 'base' | 'unique';

interface GamedataHit {
  id: string;
  game: GameId;
  kind: 'gem' | 'base' | 'unique' | 'mechanic';
  name: string;
  category: string;
  summary: string;
  details: string;
  tags: string;
  source: string;
}

interface GamedataSearchPayload {
  ok: boolean;
  game: GameId;
  pobVersion: string | null;
  backend: 'sqlite-fts5' | 'memory-fallback';
  dbPath: string | null;
  indexedCounts: Record<'gem' | 'base' | 'unique' | 'mechanic', number>;
  query: string;
  kind: GamedataKind;
  totalMatches: number;
  hits: GamedataHit[];
  warnings: string[];
}

interface EvCandidateDraft {
  id: string;
  title: string;
  buyD: string;
  baseD: string;
  attemptD: string;
  hitPct: string;
  brickPct: string;
  deltaDpsPct: string;
  deltaEhpPct: string;
}

interface ToolkitViewProps {
  game: GameId;
  characterName: string;
  goalId: string;
  snapshotId: string;
  currentLiquidDivine: number | null;
  canCallServer: boolean;
  canMessage: boolean;
  onCallServer: <T>(name: string, args?: Record<string, unknown>) => Promise<T>;
  onSendChat: (text: string) => void;
  onToast: (msg: string) => void;
  onError: (msg: string | null) => void;
}

const POE2_QUICK_QUERIES = [
  { label: '无工艺台/符文预兆', query: '工艺台', kind: 'mechanic' as GamedataKind },
  { label: '技能孔与精魂', query: '精魂', kind: 'mechanic' as GamedataKind },
  { label: '药水与护符', query: '护符', kind: 'mechanic' as GamedataKind },
  { label: '武器组与副手', query: '武器', kind: 'mechanic' as GamedataKind },
  { label: '过滤器1/2代差异', query: '过滤器', kind: 'mechanic' as GamedataKind },
  { label: '搜底材 Bow', query: 'Bow', kind: 'base' as GamedataKind },
  { label: '搜宝石 Grenade', query: 'Grenade', kind: 'gem' as GamedataKind }
];

const POE1_QUICK_QUERIES = [
  { label: 'GCP 20级配方红线', query: 'GCP', kind: 'mechanic' as GamedataKind },
  { label: '戒指双抗工艺上限', query: '双抗', kind: 'mechanic' as GamedataKind },
  { label: '药剂与石化药剂', query: '药剂', kind: 'mechanic' as GamedataKind },
  { label: '灵体与隐藏复活', query: '灵体', kind: 'mechanic' as GamedataKind },
  { label: '搜底材 Convoking Wand', query: 'Convoking Wand', kind: 'base' as GamedataKind },
  { label: '搜暗金 Mageblood', query: 'Mageblood', kind: 'unique' as GamedataKind }
];

const KIND_LABELS: Record<GamedataKind, string> = {
  all: '全部',
  mechanic: '机制红线',
  gem: '技能宝石',
  base: '装备底材',
  unique: '传奇暗金'
};

const KIND_BADGE: Record<'gem' | 'base' | 'unique' | 'mechanic', { label: string; cls: string }> = {
  mechanic: { label: '机制红线', cls: 'badge-yellow' },
  gem: { label: '技能宝石', cls: 'badge-info' },
  base: { label: '装备底材', cls: 'badge-muted' },
  unique: { label: '传奇暗金', cls: 'badge-green' }
};

function makeDraft(idx: number): EvCandidateDraft {
  if (idx === 1) {
    return {
      id: `ev-${idx}`,
      title: '目标大件升级 #1',
      buyD: '15',
      baseD: '2',
      attemptD: '0.5',
      hitPct: '8',
      brickPct: '0',
      deltaDpsPct: '12',
      deltaEhpPct: '5'
    };
  }
  return {
    id: `ev-${Date.now()}-${idx}`,
    title: `对比方案 #${idx}`,
    buyD: '',
    baseD: '',
    attemptD: '',
    hitPct: '',
    brickPct: '0',
    deltaDpsPct: '',
    deltaEhpPct: ''
  };
}

export function ToolkitView({
  game,
  characterName,
  goalId,
  snapshotId,
  currentLiquidDivine,
  canCallServer,
  canMessage,
  onCallServer,
  onSendChat,
  onToast,
  onError
}: ToolkitViewProps) {
  const [section, setSection] = useState<ToolkitSection>('ev');

  // ---- 1. Buy-vs-Craft EV & Multi-Candidate Ranker ----
  const [evStrategy, setEvStrategy] = useState<UpgradeStrategyBias>('balanced');
  const [evLiquidInput, setEvLiquidInput] = useState(
    currentLiquidDivine != null ? String(currentLiquidDivine) : ''
  );
  const [evDivPerHr, setEvDivPerHr] = useState('');
  const [evRows, setEvRows] = useState<EvCandidateDraft[]>(() => [makeDraft(1)]);
  const [evBusy, setEvBusy] = useState(false);
  const [evReport, setEvReport] = useState<UpgradeEvReport | null>(null);

  useEffect(() => {
    if (currentLiquidDivine != null) {
      setEvLiquidInput(String(currentLiquidDivine));
    }
  }, [currentLiquidDivine]);

  // ---- 2. Milestone Loot Filter Generator + Validator ----
  const [filterBusy, setFilterBusy] = useState(false);
  const [extraBases, setExtraBases] = useState('');
  const [filterResult, setFilterResult] = useState<
    (GeneratedLootFilterResult & { savedPath?: string | null }) | null
  >(null);
  const [validateInput, setValidateInput] = useState('');
  const [validateBusy, setValidateBusy] = useState(false);
  const [validateReport, setValidateReport] = useState<LootFilterValidationReport | null>(null);

  // ---- 3. Offline SQLite FTS5 Gamedata & Guardrails Search ----
  const [gdQuery, setGdQuery] = useState('');
  const [gdKind, setGdKind] = useState<GamedataKind>('all');
  const [gdBusy, setGdBusy] = useState(false);
  const [gdResult, setGdResult] = useState<GamedataSearchPayload | null>(null);

  const runGamedataSearch = async (queryText: string, kindVal: GamedataKind, forceRebuild = false) => {
    if (!canCallServer) return;
    setGdBusy(true);
    onError(null);
    try {
      const res = await onCallServer<GamedataSearchPayload>('app_search_gamedata', {
        game,
        query: queryText.trim() || (game === 'poe2' ? 'poe2' : 'poe1'),
        kind: kindVal,
        limit: 18,
        forceRebuild
      });
      setGdResult(res);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setGdBusy(false);
    }
  };

  // Auto-populate guardrails when entering Knowledge tab or switching game
  useEffect(() => {
    if (section !== 'knowledge' || !canCallServer) return;
    if (gdResult && gdResult.game === game) return;
    void runGamedataSearch(game === 'poe2' ? 'poe2' : 'poe1', 'mechanic');
    setGdKind('mechanic');
    setGdQuery('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, game, canCallServer]);

  // Reset per-game filter preview when switching PoE1 <-> PoE2
  useEffect(() => {
    setFilterResult(null);
    setValidateReport(null);
  }, [game, snapshotId]);

  const updateEvRow = (id: string, patch: Partial<EvCandidateDraft>) => {
    setEvRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const addEvRow = () => {
    setEvRows((prev) => [...prev, makeDraft(prev.length + 1)]);
  };

  const removeEvRow = (id: string) => {
    setEvRows((prev) => (prev.length <= 1 ? prev : prev.filter((r) => r.id !== id)));
  };

  const runEvCalc = async () => {
    if (!canCallServer) return;
    const candidates: Array<Record<string, unknown>> = [];
    for (const row of evRows) {
      const title = row.title.trim();
      const hasBuy = row.buyD.trim() !== '';
      const hasHit = row.hitPct.trim() !== '';
      if (!title && !hasBuy && !hasHit) continue;
      const buyVal = hasBuy ? Number(row.buyD) : null;
      if (buyVal != null && (!Number.isFinite(buyVal) || buyVal < 0)) {
        onError(`「${title || '方案'}」现买价格无效`);
        return;
      }
      let craftPlan: Record<string, unknown> | undefined;
      if (hasHit) {
        const hitPct = Number(row.hitPct);
        if (!Number.isFinite(hitPct) || hitPct <= 0 || hitPct > 100) {
          onError(`「${title || '方案'}」单次出货概率需在 (0, 100] 之间`);
          return;
        }
        const baseVal = Number(row.baseD) || 0;
        const attemptVal = Number(row.attemptD) || 0;
        const brickPct = Math.max(0, Math.min(99, Number(row.brickPct) || 0));
        craftPlan = {
          baseCostDivine: baseVal,
          attemptCostDivine: attemptVal,
          hitProbability: hitPct / 100,
          brickProbability: brickPct / 100
        };
      }
      const dpsPct = row.deltaDpsPct.trim() ? Number(row.deltaDpsPct) : null;
      const ehpPct = row.deltaEhpPct.trim() ? Number(row.deltaEhpPct) : null;
      candidates.push({
        id: row.id,
        title: title || `方案 ${candidates.length + 1}`,
        buyPriceDivine: buyVal,
        deltaDpsPct: dpsPct != null && Number.isFinite(dpsPct) ? dpsPct : null,
        deltaEhpPct: ehpPct != null && Number.isFinite(ehpPct) ? ehpPct : null,
        ...(craftPlan ? { craftPlan } : {})
      });
    }
    if (candidates.length === 0) {
      onError('请至少填写 1 个候选升级方案（现买价格或自制概率）');
      return;
    }

    setEvBusy(true);
    onError(null);
    try {
      const liquidVal = evLiquidInput.trim() ? Number(evLiquidInput) : undefined;
      const dph = evDivPerHr.trim() ? Number(evDivPerHr) : undefined;
      const res = await onCallServer<UpgradeEvReport>('app_evaluate_upgrade_ev', {
        game,
        strategy: evStrategy,
        ...(liquidVal != null && Number.isFinite(liquidVal) && liquidVal >= 0
          ? { currentLiquidDivine: liquidVal }
          : {}),
        ...(dph != null && Number.isFinite(dph) && dph > 0 ? { divPerHour: dph } : {}),
        useLiveRates: false,
        candidates
      });
      setEvReport(res);
      onToast(`已完成 ${res.ranked.length} 个方案的 EV 与性价比排序`);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setEvBusy(false);
    }
  };

  const runGenerateFilter = async (saveToGameDir: boolean) => {
    if (!canCallServer) return;
    setFilterBusy(true);
    onError(null);
    try {
      const extras = extraBases
        .split(/[,，\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await onCallServer<GeneratedLootFilterResult & { savedPath?: string | null }>(
        'app_generate_loot_filter',
        {
          game,
          goalId,
          snapshot: snapshotId,
          ...(extras.length > 0 ? { extraBaseTypes: extras } : {}),
          saveToGameDir
        }
      );
      setFilterResult(res);
      if (saveToGameDir && res.savedPath) {
        onToast(`已写入过滤器：${res.savedPath}`);
      } else {
        onToast(`已生成 ${res.targetCount} 组里程碑高亮规则（校验${res.validation.ok ? '通过' : '异常'}）`);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setFilterBusy(false);
    }
  };

  const runValidateFilter = async () => {
    if (!canCallServer) return;
    if (!validateInput.trim()) {
      onError('请先粘贴需要校验的 .filter 文本');
      return;
    }
    setValidateBusy(true);
    onError(null);
    try {
      const res = await onCallServer<LootFilterValidationReport>('app_validate_loot_filter', {
        game,
        filterText: validateInput
      });
      setValidateReport(res);
      onToast(
        res.ok
          ? `${game.toUpperCase()} 过滤器校验通过（${res.blockCount} 块，${res.warnings.length} 告警）`
          : `发现 ${res.errors.length} 处语法/跨代错误`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setValidateBusy(false);
    }
  };

  const handleCopyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onToast(`已复制${label}`);
    } catch {
      onToast('宿主拦截剪贴板，请手动选中文本框复制');
    }
  };

  const quickQueries = game === 'poe2' ? POE2_QUICK_QUERIES : POE1_QUICK_QUERIES;

  return (
    <>
      {/* Prominent 3-Card Mode Strip */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
          gap: 8
        }}
      >
        {[
          {
            id: 'ev' as ToolkitSection,
            icon: '🧮',
            title: '买现成 vs 自制 EV 排雷',
            desc: '多方案并排算期望、P80 防上头、每 D 提升与刷图回本时间'
          },
          {
            id: 'filter' as ToolkitSection,
            icon: '🎯',
            title: '里程碑过滤器 & 校验',
            desc: `按当前缺口生成 ${game.toUpperCase()} 高亮补丁，校验防 1/2 代语法炸档`
          },
          {
            id: 'knowledge' as ToolkitSection,
            icon: '📚',
            title: '离线游戏知识库 (FTS5)',
            desc: `直查本机 PoB ${game.toUpperCase()} 宝石/底材/暗金与防串台机制红线`
          }
        ].map((item) => {
          const active = section === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setSection(item.id)}
              style={{
                textAlign: 'left',
                cursor: 'pointer',
                padding: '10px 12px',
                borderRadius: 8,
                border: active ? '1.5px solid var(--info)' : '1px solid var(--border-1)',
                background: active ? 'var(--info-bg)' : 'var(--bg-2)',
                color: 'var(--fg-1)',
                display: 'flex',
                flexDirection: 'column',
                gap: 4
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <strong style={{ fontSize: 13 }}>
                  {item.icon} {item.title}
                </strong>
                {active && <span className="badge badge-info" style={{ fontSize: 10 }}>当前</span>}
              </div>
              <div className="muted" style={{ fontSize: 11, lineHeight: 1.4 }}>
                {item.desc}
              </div>
            </button>
          );
        })}
      </div>

      {/* PANEL 1: Buy-vs-Craft EV & Multi-Candidate Comparison */}
      {section === 'ev' && (
        <div className="card">
          <div className="card-header">
            <div>
              <div className="section-title" style={{ marginBottom: 2 }}>
                🧮 买现成 vs 自制 EV 计算与多方案性价比排序
              </div>
              <div className="muted" style={{ fontSize: 11 }}>
                支持同时对比多个大件/制作方案：不只算数学期望，还标出 P80（防脸黑）/ P90（极黑）保底预算，防止做装上头破产。
              </div>
            </div>
            <div className="actions-row" style={{ gap: 6 }}>
              <select
                className="select"
                style={{ fontSize: 11 }}
                value={evStrategy}
                onChange={(e) => setEvStrategy(e.target.value as UpgradeStrategyBias)}
              >
                <option value="balanced">攻防均衡权重</option>
                <option value="dps-first">输出优先权重</option>
                <option value="survival-first">生存优先权重</option>
              </select>
              <input
                className="input"
                style={{ width: 92, fontSize: 11 }}
                placeholder="现有流动D"
                title="手头可交易神圣石（D），用于判断能否立刻拿下"
                value={evLiquidInput}
                onChange={(e) => setEvLiquidInput(e.target.value)}
              />
              <input
                className="input"
                style={{ width: 92, fontSize: 11 }}
                placeholder="刷图 D/小时"
                title="可选：每小时刷图收益（D/h），用于算刷齐所需小时数"
                value={evDivPerHr}
                onChange={(e) => setEvDivPerHr(e.target.value)}
              />
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
            {evRows.map((row, idx) => (
              <div
                key={row.id}
                style={{
                  border: '1px solid var(--border-1)',
                  borderRadius: 6,
                  padding: 8,
                  background: 'var(--bg-1)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6
                }}
              >
                <div className="actions-row" style={{ gap: 6 }}>
                  <span className="badge badge-muted" style={{ fontSize: 10 }}>
                    方案 {idx + 1}
                  </span>
                  <input
                    className="input"
                    style={{ flex: 1, minWidth: 160, fontSize: 11.5 }}
                    placeholder="方案名（如：双+1召集法杖 / 换胸甲补混抗）"
                    value={row.title}
                    onChange={(e) => updateEvRow(row.id, { title: e.target.value })}
                  />
                  {evRows.length > 1 && (
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => removeEvRow(row.id)}
                    >
                      移除
                    </button>
                  )}
                </div>
                <div className="actions-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <input
                    className="input"
                    style={{ width: 88, fontSize: 11 }}
                    placeholder="现买价(D)"
                    title="市集直接买成品价格（神圣石 D）"
                    value={row.buyD}
                    onChange={(e) => updateEvRow(row.id, { buyD: e.target.value })}
                  />
                  <input
                    className="input"
                    style={{ width: 84, fontSize: 11 }}
                    placeholder="底材(D)"
                    title="自制起始底材成本（D）"
                    value={row.baseD}
                    onChange={(e) => updateEvRow(row.id, { baseD: e.target.value })}
                  />
                  <input
                    className="input"
                    style={{ width: 92, fontSize: 11 }}
                    placeholder="单次成本(D)"
                    title="每次点通货/锁词重铸花费（D）"
                    value={row.attemptD}
                    onChange={(e) => updateEvRow(row.id, { attemptD: e.target.value })}
                  />
                  <input
                    className="input"
                    style={{ width: 88, fontSize: 11 }}
                    placeholder="出货概率%"
                    title="单次成功概率（%），留空则仅按现买评估"
                    value={row.hitPct}
                    onChange={(e) => updateEvRow(row.id, { hitPct: e.target.value })}
                  />
                  <input
                    className="input"
                    style={{ width: 84, fontSize: 11 }}
                    placeholder="坏底概率%"
                    title="单次坏底需重买底材概率（%），默认 0"
                    value={row.brickPct}
                    onChange={(e) => updateEvRow(row.id, { brickPct: e.target.value })}
                  />
                  <input
                    className="input"
                    style={{ width: 80, fontSize: 11 }}
                    placeholder="ΔDPS%"
                    title="PoB 实算主技能 DPS 涨幅 %"
                    value={row.deltaDpsPct}
                    onChange={(e) => updateEvRow(row.id, { deltaDpsPct: e.target.value })}
                  />
                  <input
                    className="input"
                    style={{ width: 80, fontSize: 11 }}
                    placeholder="ΔEHP%"
                    title="PoB 实算总 EHP 涨幅 %"
                    value={row.deltaEhpPct}
                    onChange={(e) => updateEvRow(row.id, { deltaEhpPct: e.target.value })}
                  />
                </div>
              </div>
            ))}
          </div>

          <div className="actions-row" style={{ marginTop: 8, justifyContent: 'space-between' }}>
            <button
              type="button"
              className="btn btn-xs"
              disabled={evRows.length >= 8}
              onClick={addEvRow}
            >
              + 添加对比方案
            </button>
            <button
              type="button"
              className="btn btn-xs btn-primary"
              disabled={evBusy || !canCallServer}
              onClick={() => void runEvCalc()}
            >
              {evBusy ? '测算中...' : `开始测算与排序 (${evRows.length} 个方案)`}
            </button>
          </div>

          {evReport && evReport.ranked.length > 0 && (
            <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="card-header" style={{ padding: 0 }}>
                <strong style={{ fontSize: 12 }}>排序结论（按 {evReport.strategy} 综合性价比）</strong>
                {canMessage && (
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() =>
                      onSendChat(
                        `我刚在工具箱跑完 ${evReport.ranked.length} 个升级方案的 EV 对比：\n${evReport.ranked
                          .map(
                            (r) =>
                              `#${r.rank} ${r.title}：推荐=${r.buyVsCraft.recommendedPath ?? '待定'}，` +
                              `现买=${r.buyPriceDivine ?? '—'}D` +
                              `${r.craftEv ? `，自制期望=${r.craftEv.meanCostDivine}D / P80=${r.craftEv.p80CostDivine}D` : ''}` +
                              `${r.valueMetrics.dpsPctPerDivine != null ? `，+${r.valueMetrics.dpsPctPerDivine}%DPS/D` : ''}`
                          )
                          .join('\n')}\n结合我当前角色「${characterName}」帮我拍板先做哪一个？`
                      )
                    }
                  >
                    发给 Copilot 拍板
                  </button>
                )}
              </div>

              {evReport.ranked.map((r) => {
                const badgeCls =
                  r.buyVsCraft.verdict === 'craft'
                    ? 'badge-green'
                    : r.buyVsCraft.verdict === 'buy'
                      ? 'badge-info'
                      : 'badge-yellow';
                const pathText =
                  r.buyVsCraft.recommendedPath === 'craft'
                    ? '推荐自制'
                    : r.buyVsCraft.recommendedPath === 'buy'
                      ? '直接买现成'
                      : '差距不大/待定';
                return (
                  <div key={r.id} className="appraisal-box" style={{ padding: '8px 10px' }}>
                    <div className="card-header" style={{ padding: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span className="badge badge-info">#{r.rank}</span>
                        <strong>{r.title}</strong>
                        <span className={`badge ${badgeCls}`}>{pathText}</span>
                        {r.buyVsCraft.p80RiskExceedsBuy && (
                          <span className="badge badge-red">⚠ P80 脸黑高于现买</span>
                        )}
                      </div>
                      {r.funding.affordableNow != null && (
                        <span className={`badge ${r.funding.affordableNow ? 'badge-green' : 'badge-yellow'}`}>
                          {r.funding.affordableNow
                            ? '手头现款够买 ✓'
                            : `还差 ${r.funding.shortfallDivine}D${r.funding.hoursToFund != null ? ` (约 ${r.funding.hoursToFund}h)` : ''}`}
                        </span>
                      )}
                    </div>
                    <div className="chips" style={{ marginTop: 6 }}>
                      {r.buyPriceDivine != null && (
                        <span className="badge badge-muted">现买 {r.buyPriceDivine}D</span>
                      )}
                      {r.craftEv && (
                        <>
                          <span className="badge badge-muted">
                            自制期望 {r.craftEv.meanCostDivine}D ({r.craftEv.expectedAttempts}次)
                          </span>
                          <span className="badge badge-yellow">P80 保底 {r.craftEv.p80CostDivine}D</span>
                          <span className="badge badge-red">P90 极黑 {r.craftEv.p90CostDivine}D</span>
                        </>
                      )}
                      {r.valueMetrics.dpsPctPerDivine != null && (
                        <span className="badge badge-green">+{r.valueMetrics.dpsPctPerDivine}% DPS/D</span>
                      )}
                      {r.valueMetrics.ehpPctPerDivine != null && (
                        <span className="badge badge-info">+{r.valueMetrics.ehpPctPerDivine}% EHP/D</span>
                      )}
                    </div>
                    <div className="muted" style={{ fontSize: 11.5, marginTop: 5 }}>
                      {r.buyVsCraft.reason}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* PANEL 2: Milestone Loot Filter Generator + 1/2-Gen Validator */}
      {section === 'filter' && (
        <>
          <div className="card">
            <div className="card-header">
              <div>
                <div className="section-title" style={{ marginBottom: 2 }}>
                  🎯 里程碑差异化掉落过滤器（{game.toUpperCase()} · {characterName}）
                </div>
                <div className="muted" style={{ fontSize: 11 }}>
                  自动读取当前快照 + 采购清单 + 转型里程碑 + 抗性缺口，只高亮下一步急需的底材、暗金和制作材料；写入独立 <code>poe_copilot_*.filter</code>，绝不覆盖你的主力过滤器。
                </div>
              </div>
              {filterResult && (
                <span className={`badge ${filterResult.validation.ok ? 'badge-green' : 'badge-red'}`}>
                  {filterResult.validation.ok
                    ? `校验通过 · ${filterResult.validation.blockCount} 块`
                    : `错误 ${filterResult.validation.errors.length}`}
                </span>
              )}
            </div>

            <div className="form-row" style={{ marginTop: 8 }}>
              <input
                className="input"
                style={{ flex: 1, fontSize: 11.5 }}
                placeholder="额外追加底材（逗号分隔，可选，如 Gemini Bow, Convoking Wand, Heavy Belt）"
                value={extraBases}
                onChange={(e) => setExtraBases(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-xs btn-primary"
                disabled={filterBusy || !canCallServer}
                onClick={() => void runGenerateFilter(false)}
              >
                {filterBusy ? '生成中...' : '一键生成并校验'}
              </button>
              <button
                type="button"
                className="btn btn-xs"
                disabled={filterBusy || !canCallServer}
                onClick={() => void runGenerateFilter(true)}
                title="安全写入 Documents/My Games/Path of Exile [2]/poe_copilot_*.filter"
              >
                写入游戏过滤器目录
              </button>
            </div>

            {filterResult && (
              <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div className="chips">
                  {filterResult.targets.map((t, i) => (
                    <span key={i} className="badge badge-info" title={t.reason} style={{ fontSize: 10.5 }}>
                      {t.label}: {t.baseTypes.slice(0, 3).join(' / ')}
                      {t.baseTypes.length > 3 ? ` +${t.baseTypes.length - 3}` : ''}
                    </span>
                  ))}
                </div>
                {filterResult.savedPath && (
                  <div className="muted" style={{ fontSize: 11 }}>
                    已安全保存至：<code>{filterResult.savedPath}</code>
                  </div>
                )}
                <textarea
                  className="input"
                  readOnly
                  rows={10}
                  style={{ fontSize: 11, fontFamily: 'ui-monospace, Consolas, monospace', lineHeight: 1.45 }}
                  value={filterResult.filterText}
                />
                <div className="actions-row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => {
                      setValidateInput(filterResult.filterText);
                      onToast('已载入下方校验器');
                    }}
                  >
                    送到下方校验器
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs btn-primary"
                    onClick={() => void handleCopyText(filterResult.filterText, ' .filter 补丁文本')}
                  >
                    复制补丁文本
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="card">
            <div className="card-header">
              <div>
                <div className="section-title" style={{ marginBottom: 2 }}>
                  🛡️ 现有 .filter 语法 & 1/2 代防串台校验（{game.toUpperCase()} 规则）
                </div>
                <div className="muted" style={{ fontSize: 11 }}>
                  粘贴任意过滤器片段：自动拦截 PoE2 1.0 非法关键字（如 <code>LinkedSockets</code> / <code>ElderItem</code>）、RGB/字号越界，并核对本地 PoB 底材名是否存在。
                </div>
              </div>
              <button
                type="button"
                className="btn btn-xs btn-primary"
                disabled={validateBusy || !canCallServer}
                onClick={() => void runValidateFilter()}
              >
                {validateBusy ? '校验中...' : `执行 ${game.toUpperCase()} 校验`}
              </button>
            </div>
            <textarea
              className="input"
              rows={6}
              style={{
                width: '100%',
                marginTop: 6,
                fontSize: 11,
                fontFamily: 'ui-monospace, Consolas, monospace'
              }}
              placeholder={`粘贴要检查的 ${game.toUpperCase()} 过滤器代码，例如：\nShow\n    BaseType == "Gemini Bow"\n    ItemLevel >= 81\n    SetFontSize 42`}
              value={validateInput}
              onChange={(e) => setValidateInput(e.target.value)}
            />
            {validateReport && (
              <div className="appraisal-box" style={{ marginTop: 8 }}>
                <div className="chips">
                  <span className={`badge ${validateReport.ok ? 'badge-green' : 'badge-red'}`}>
                    {validateReport.ok ? '✅ 校验通过' : `❌ ${validateReport.errors.length} 处错误`}
                  </span>
                  <span className="badge badge-muted">{validateReport.blockCount} 个规则块</span>
                  <span className="badge badge-muted">{validateReport.lineCount} 行</span>
                  {validateReport.warnings.length > 0 && (
                    <span className="badge badge-yellow">⚠ {validateReport.warnings.length} 条告警</span>
                  )}
                </div>
                {validateReport.errors.length > 0 && (
                  <ul className="evidence" style={{ marginTop: 6, color: 'var(--red)' }}>
                    {validateReport.errors.map((e, i) => (
                      <li key={i}>
                        <strong>[第 {e.line} 行 · {e.code}]</strong> {e.message}
                      </li>
                    ))}
                  </ul>
                )}
                {validateReport.warnings.length > 0 && (
                  <ul className="evidence" style={{ marginTop: 6, color: 'var(--yellow)' }}>
                    {validateReport.warnings.map((w, i) => (
                      <li key={i}>
                        <strong>[第 {w.line} 行 · {w.code}]</strong> {w.message}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </>
      )}

      {/* PANEL 3: Offline SQLite FTS5 Gamedata & Guardrails Search */}
      {section === 'knowledge' && (
        <div className="card">
          <div className="card-header">
            <div>
              <div className="section-title" style={{ marginBottom: 2, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span>📚 本地离线游戏知识库 · {game.toUpperCase()}</span>
                {gdResult && (
                  <>
                    <span className="badge badge-green" style={{ fontSize: 10 }}>
                      PoB {gdResult.pobVersion ?? '未装'} · {gdResult.backend}
                    </span>
                    <span className="badge badge-muted" style={{ fontSize: 10 }}>
                      技能 {gdResult.indexedCounts.gem} · 底材 {gdResult.indexedCounts.base} · 暗金 {gdResult.indexedCounts.unique} · 红线 {gdResult.indexedCounts.mechanic}
                    </span>
                  </>
                )}
              </div>
              <div className="muted" style={{ fontSize: 11 }}>
                直接索引本机 PoB1 / PoB2 1.0 源码（<code>Gems / Bases / Uniques</code>）与 1/2 代机制防踩坑红线，0 联网、毫秒检索、彻底防串台。
              </div>
            </div>
            <button
              type="button"
              className="btn btn-xs"
              disabled={gdBusy || !canCallServer}
              onClick={() => void runGamedataSearch(gdQuery, gdKind, true)}
              title="PoB 版本更新后点此强制重建本地 SQLite FTS5 索引"
            >
              重建索引
            </button>
          </div>

          <form
            className="form-row"
            style={{ marginTop: 8 }}
            onSubmit={(e) => {
              e.preventDefault();
              void runGamedataSearch(gdQuery, gdKind);
            }}
          >
            <input
              className="input"
              style={{ flex: 1, minWidth: 180, fontSize: 12 }}
              placeholder={
                game === 'poe2'
                  ? '输入中/英文关键词：如 工艺台 / 精魂 / 预兆 / Oil Grenade / Gemini Bow'
                  : '输入中/英文关键词：如 GCP / 灵体 / 石化药剂 / Convoking Wand / Mageblood'
              }
              value={gdQuery}
              onChange={(e) => setGdQuery(e.target.value)}
            />
            <button
              type="submit"
              className="btn btn-xs btn-primary"
              disabled={gdBusy || !canCallServer}
            >
              {gdBusy ? '检索中...' : '离线检索'}
            </button>
          </form>

          <div className="actions-row" style={{ marginTop: 6, gap: 4 }}>
            {(['all', 'mechanic', 'gem', 'base', 'unique'] as GamedataKind[]).map((k) => (
              <button
                key={k}
                type="button"
                className={`btn btn-xs ${gdKind === k ? 'btn-primary' : ''}`}
                onClick={() => {
                  setGdKind(k);
                  void runGamedataSearch(gdQuery, k);
                }}
              >
                {KIND_LABELS[k]}
              </button>
            ))}
          </div>

          <div className="chips" style={{ marginTop: 6 }}>
            <span className="muted" style={{ fontSize: 11, alignSelf: 'center' }}>
              常用速查：
            </span>
            {quickQueries.map((q) => (
              <button
                key={q.label}
                type="button"
                className="chip"
                onClick={() => {
                  setGdQuery(q.query);
                  setGdKind(q.kind);
                  void runGamedataSearch(q.query, q.kind);
                }}
              >
                {q.label}
              </button>
            ))}
          </div>

          {gdResult && (
            <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
              {gdResult.warnings.map((w, i) => (
                <div key={i} className="banner info">
                  {w}
                </div>
              ))}
              {gdResult.hits.length === 0 ? (
                <div className="muted" style={{ fontSize: 12, padding: '8px 0' }}>
                  未命中「{gdResult.query}」，试试切换分类为「全部」或使用英文原名。
                </div>
              ) : (
                gdResult.hits.map((hit) => {
                  const kb = KIND_BADGE[hit.kind];
                  return (
                    <div key={hit.id} className="appraisal-box" style={{ padding: '8px 10px' }}>
                      <div className="card-header" style={{ padding: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span className={`badge ${kb.cls}`} style={{ fontSize: 10 }}>
                            {kb.label}
                          </span>
                          <strong>{hit.name}</strong>
                          <span className="badge badge-muted" style={{ fontSize: 10 }}>
                            {hit.category}
                          </span>
                        </div>
                        {canMessage && (
                          <button
                            type="button"
                            className="btn btn-xs"
                            onClick={() =>
                              onSendChat(
                                `结合离线知识库条目「${hit.name}」（${hit.summary}），帮我核对当前 ${game.toUpperCase()} 角色「${characterName}」有没有相关坑位或优化机会？`
                              )
                            }
                          >
                            问 Copilot
                          </button>
                        )}
                      </div>
                      <div style={{ fontSize: 12, marginTop: 4 }}>{hit.summary}</div>
                      {hit.details && hit.details !== hit.summary && (
                        <div className="muted" style={{ fontSize: 11, marginTop: 4, lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>
                          {hit.details}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}

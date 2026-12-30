import { useState } from 'react';
import type {
  GameId,
  GeneratedLootFilterResult,
  UpgradeEvReport
} from '@poe-copilot/core';

interface ToolkitCardsProps {
  game: GameId;
  goalId: string;
  snapshotId: string;
  currentLiquidDivine: number | null;
  canCallServer: boolean;
  onCallServer: <T>(name: string, args?: Record<string, unknown>) => Promise<T>;
  onToast: (msg: string) => void;
  onError: (msg: string | null) => void;
}

export function TodoToolkitCards({
  game,
  goalId,
  snapshotId,
  currentLiquidDivine,
  canCallServer,
  onCallServer,
  onToast,
  onError
}: ToolkitCardsProps) {
  // ---- Milestone Loot Filter state ----
  const [filterOpen, setFilterOpen] = useState(false);
  const [filterBusy, setFilterBusy] = useState(false);
  const [extraBases, setExtraBases] = useState('');
  const [filterResult, setFilterResult] = useState<(GeneratedLootFilterResult & { savedPath?: string | null }) | null>(
    null
  );

  // ---- Buy-vs-Craft EV Calculator state ----
  const [evOpen, setEvOpen] = useState(false);
  const [evBusy, setEvBusy] = useState(false);
  const [evTitle, setEvTitle] = useState('目标大件升级');
  const [evBuyD, setEvBuyD] = useState('15');
  const [evBaseD, setEvBaseD] = useState('2');
  const [evAttemptD, setEvAttemptD] = useState('0.5');
  const [evHitPct, setEvHitPct] = useState('8');
  const [evBrickPct, setEvBrickPct] = useState('0');
  const [evDeltaDpsPct, setEvDeltaDpsPct] = useState('12');
  const [evDeltaEhpPct, setEvDeltaEhpPct] = useState('5');
  const [evDivPerHr, setEvDivPerHr] = useState('');
  const [evReport, setEvReport] = useState<UpgradeEvReport | null>(null);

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

  const handleCopyFilter = async () => {
    if (!filterResult?.filterText) return;
    try {
      await navigator.clipboard.writeText(filterResult.filterText);
      onToast('已复制 .filter 补丁到剪贴板');
    } catch {
      onToast('请手动选中下方文本框复制');
    }
  };

  const runEvCalc = async () => {
    if (!canCallServer) return;
    const hitPct = Number(evHitPct);
    if (!Number.isFinite(hitPct) || hitPct <= 0 || hitPct > 100) {
      onError('单次出货概率需在 (0, 100] 之间');
      return;
    }
    setEvBusy(true);
    onError(null);
    try {
      const buyVal = Number(evBuyD);
      const baseVal = Number(evBaseD) || 0;
      const attemptVal = Number(evAttemptD) || 0;
      const brickPct = Math.max(0, Math.min(99, Number(evBrickPct) || 0));
      const dpsPct = evDeltaDpsPct.trim() ? Number(evDeltaDpsPct) : null;
      const ehpPct = evDeltaEhpPct.trim() ? Number(evDeltaEhpPct) : null;
      const dph = evDivPerHr.trim() ? Number(evDivPerHr) : undefined;

      const res = await onCallServer<UpgradeEvReport>('app_evaluate_upgrade_ev', {
        game,
        strategy: 'balanced',
        ...(currentLiquidDivine != null ? { currentLiquidDivine } : {}),
        ...(dph && Number.isFinite(dph) && dph > 0 ? { divPerHour: dph } : {}),
        useLiveRates: false,
        candidates: [
          {
            title: evTitle.trim() || '目标升级',
            buyPriceDivine: Number.isFinite(buyVal) && buyVal >= 0 ? buyVal : null,
            deltaDpsPct: dpsPct != null && Number.isFinite(dpsPct) ? dpsPct : null,
            deltaEhpPct: ehpPct != null && Number.isFinite(ehpPct) ? ehpPct : null,
            craftPlan: {
              baseCostDivine: baseVal,
              attemptCostDivine: attemptVal,
              hitProbability: hitPct / 100,
              brickProbability: brickPct / 100
            }
          }
        ]
      });
      setEvReport(res);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setEvBusy(false);
    }
  };

  return (
    <>
      {/* Milestone-Diff Loot Filter Card */}
      <div className="card" style={{ padding: '8px 12px' }}>
        <div className="card-header" style={{ padding: 0 }}>
          <button
            type="button"
            className="btn ghost"
            style={{ padding: 0, background: 'transparent', border: 0, color: 'inherit', fontWeight: 600, fontSize: 12.5, cursor: 'pointer' }}
            onClick={() => setFilterOpen((v) => !v)}
          >
            {filterOpen ? '▾' : '▸'} 🎯 里程碑差异化掉落过滤器（{game.toUpperCase()} .filter 补丁）
          </button>
          {filterResult && (
            <span className={`badge ${filterResult.validation.ok ? 'badge-green' : 'badge-red'}`} style={{ fontSize: 10 }}>
              {filterResult.validation.ok ? `校验通过 · ${filterResult.validation.blockCount} 块` : `错误 ${filterResult.validation.errors.length}`}
            </span>
          )}
        </div>
        {filterOpen && (
          <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div className="muted" style={{ fontSize: 11 }}>
              基于当前角色快照 + 采购清单 + 转型里程碑 + 抗性缺口，自动生成只高亮下一步急需底材/暗金/材料的 .filter 规则块（已内置 {game.toUpperCase()} 防错语法校验）。
            </div>
            <div className="form-row">
              <input
                className="input"
                style={{ flex: 1, fontSize: 11 }}
                placeholder="额外高亮底材（逗号分隔，可选，如 Gemini Bow, Convoking Wand）"
                value={extraBases}
                onChange={(e) => setExtraBases(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-xs btn-primary"
                disabled={filterBusy || !canCallServer}
                onClick={() => void runGenerateFilter(false)}
              >
                {filterBusy ? '生成中...' : '生成并校验'}
              </button>
              <button
                type="button"
                className="btn btn-xs"
                disabled={filterBusy || !canCallServer}
                onClick={() => void runGenerateFilter(true)}
                title="写入 Documents/My Games/Path of Exile [2]/poe_copilot_*.filter（不会覆盖你的主力过滤器）"
              >
                写入游戏目录
              </button>
            </div>
            {filterResult && (
              <>
                <div className="chips">
                  {filterResult.targets.map((t, i) => (
                    <span key={i} className="badge badge-info" title={t.reason} style={{ fontSize: 10.5 }}>
                      {t.label}: {t.baseTypes.slice(0, 3).join(' / ')}
                      {t.baseTypes.length > 3 ? ` +${t.baseTypes.length - 3}` : ''}
                    </span>
                  ))}
                </div>
                {filterResult.savedPath && (
                  <div className="muted" style={{ fontSize: 10.5 }}>
                    已保存至：<code>{filterResult.savedPath}</code>
                  </div>
                )}
                <textarea
                  className="input"
                  readOnly
                  rows={8}
                  style={{ fontSize: 10.5, fontFamily: 'ui-monospace, Consolas, monospace', lineHeight: 1.45 }}
                  value={filterResult.filterText}
                />
                <div className="actions-row" style={{ justifyContent: 'flex-end' }}>
                  <button type="button" className="btn btn-xs" onClick={() => void handleCopyFilter()}>
                    复制补丁文本
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* Buy-vs-Craft EV Calculator Card */}
      <div className="card" style={{ padding: '8px 12px' }}>
        <div className="card-header" style={{ padding: 0 }}>
          <button
            type="button"
            className="btn ghost"
            style={{ padding: 0, background: 'transparent', border: 0, color: 'inherit', fontWeight: 600, fontSize: 12.5, cursor: 'pointer' }}
            onClick={() => setEvOpen((v) => !v)}
          >
            {evOpen ? '▾' : '▸'} 🧮 买现成 vs 自制 EV 计算器（期望 / P80 防上头 / DPS每D）
          </button>
        </div>
        {evOpen && (
          <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div className="form-row" style={{ flexWrap: 'wrap', gap: 6 }}>
              <input
                className="input"
                style={{ flex: 1, minWidth: 130, fontSize: 11 }}
                placeholder="升级项名称"
                value={evTitle}
                onChange={(e) => setEvTitle(e.target.value)}
              />
              <input
                className="input"
                style={{ width: 82, fontSize: 11 }}
                placeholder="现买(D)"
                title="市集直接买现成价格（神圣石 D）"
                value={evBuyD}
                onChange={(e) => setEvBuyD(e.target.value)}
              />
              <input
                className="input"
                style={{ width: 78, fontSize: 11 }}
                placeholder="底材(D)"
                title="起始底材价格（D）"
                value={evBaseD}
                onChange={(e) => setEvBaseD(e.target.value)}
              />
              <input
                className="input"
                style={{ width: 82, fontSize: 11 }}
                placeholder="单次成本D"
                title="每次点通货/重铸的成本（D）"
                value={evAttemptD}
                onChange={(e) => setEvAttemptD(e.target.value)}
              />
            </div>
            <div className="form-row" style={{ flexWrap: 'wrap', gap: 6 }}>
              <input
                className="input"
                style={{ width: 84, fontSize: 11 }}
                placeholder="出货概率%"
                title="单次成功概率（%），例如 8 代表 8%"
                value={evHitPct}
                onChange={(e) => setEvHitPct(e.target.value)}
              />
              <input
                className="input"
                style={{ width: 80, fontSize: 11 }}
                placeholder="坏底概率%"
                title="每次尝试坏底需重买底材的概率（%），默认 0"
                value={evBrickPct}
                onChange={(e) => setEvBrickPct(e.target.value)}
              />
              <input
                className="input"
                style={{ width: 76, fontSize: 11 }}
                placeholder="ΔDPS%"
                title="PoB 实算 DPS 涨幅 %"
                value={evDeltaDpsPct}
                onChange={(e) => setEvDeltaDpsPct(e.target.value)}
              />
              <input
                className="input"
                style={{ width: 76, fontSize: 11 }}
                placeholder="ΔEHP%"
                title="PoB 实算 EHP 涨幅 %"
                value={evDeltaEhpPct}
                onChange={(e) => setEvDeltaEhpPct(e.target.value)}
              />
              <input
                className="input"
                style={{ width: 84, fontSize: 11 }}
                placeholder="刷图D/时"
                title="可选：每小时刷图收益（D/h），用于算回本小时数"
                value={evDivPerHr}
                onChange={(e) => setEvDivPerHr(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-xs btn-primary"
                disabled={evBusy || !canCallServer}
                onClick={() => void runEvCalc()}
              >
                {evBusy ? '计算中...' : '测算 EV'}
              </button>
            </div>
            {evReport?.ranked[0] && (() => {
              const r = evReport.ranked[0];
              const badgeCls =
                r.buyVsCraft.verdict === 'craft'
                  ? 'badge-green'
                  : r.buyVsCraft.verdict === 'buy'
                    ? 'badge-info'
                    : 'badge-yellow';
              return (
                <div className="appraisal-box" style={{ padding: '6px 8px', fontSize: 11 }}>
                  <div className="chips" style={{ marginBottom: 4 }}>
                    <span className={`badge ${badgeCls}`}>
                      推荐：{r.buyVsCraft.recommendedPath === 'craft' ? '自制' : r.buyVsCraft.recommendedPath === 'buy' ? '直接买' : '待定'}
                    </span>
                    {r.craftEv && (
                      <>
                        <span className="badge badge-muted">期望 {r.craftEv.meanCostDivine}D ({r.craftEv.expectedAttempts}次)</span>
                        <span className="badge badge-yellow">P80 防脸黑 {r.craftEv.p80CostDivine}D</span>
                        <span className="badge badge-red">P90 极黑 {r.craftEv.p90CostDivine}D</span>
                      </>
                    )}
                    {r.valueMetrics.dpsPctPerDivine != null && (
                      <span className="badge badge-green">+{r.valueMetrics.dpsPctPerDivine}% DPS/D</span>
                    )}
                    {r.valueMetrics.ehpPctPerDivine != null && (
                      <span className="badge badge-info">+{r.valueMetrics.ehpPctPerDivine}% EHP/D</span>
                    )}
                    {r.funding.hoursToFund != null && (
                      <span className="badge badge-muted">约 {r.funding.hoursToFund}h 刷齐</span>
                    )}
                  </div>
                  <div>{r.buyVsCraft.reason}</div>
                </div>
              );
            })()}
          </div>
        )}
      </div>
    </>
  );
}

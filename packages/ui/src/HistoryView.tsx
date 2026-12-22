import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GameId, MilestoneTrackingPayload } from '@poe-copilot/core';

/**
 * 历史维度视图（可折叠、一图多轴 + F-012 身家 vs 转型节点造价双曲线 & 捡漏雷达）。
 *
 * 数据来自 character-mcp 的 `character_timeline`（warehouse SQL，含 metrics 缓存）
 * 以及 poe-copilot 的 `milestone-history.json`（F-012 转型里程碑造价采样历史）。
 */

interface TimelineSnapshot {
  snapshotId: string;
  time: string | null;
  level: number | null;
  league?: string | null;
  passiveNodes: number | null;
  gems: number | null;
  divine: number | null;
  chaos: number | null;
  exalted?: number | null;
  metrics?: {
    dps?: number | null;
    dpsSource?: string | null;
    ehp?: number | null;
    life?: number | null;
    energyShield?: number | null;
    physMaxHit?: number | null;
    fireRes?: number | null;
    coldRes?: number | null;
    lightRes?: number | null;
    chaosRes?: number | null;
    pobVersion?: string | null;
    source?: string | null;
  } | null;
  delta?: {
    level?: number | null;
    nodes?: number | null;
    gems?: number | null;
    divine?: number | null;
    chaos?: number | null;
    exalted?: number | null;
    gearSlots?: string[];
  } | null;
}

interface TimelinePayload {
  ok?: boolean;
  characterName?: string;
  count?: number;
  snapshots?: TimelineSnapshot[];
  text?: string;
  error?: string;
}

interface DiffPayload {
  ok?: boolean;
  from?: string;
  to?: string;
  text?: string;
  error?: string;
}

export interface HistoryPanelProps {
  game: GameId;
  characterName?: string;
  snapshotId?: string;
  goalId?: string;
  milestoneTracking?: MilestoneTrackingPayload | null;
  canMessage?: boolean;
  onSendPrompt?: (text: string) => void;
  callServer: <T>(name: string, args?: Record<string, unknown>) => Promise<T>;
  /** 折叠到一行摘要（用于嵌进「角色」页）。 */
  collapsible?: boolean;
  defaultOpen?: boolean;
}

type Series = { label: string; color: string; points: Point[]; unit?: string; dashed?: boolean };
type Point = { time: string | null; value: number };

const MILESTONE_PALETTE = ['#f2c46d', '#c39bf0', '#6bb8ff', '#f08a8a', '#64d2c3'];

function fmt(value: number | null | undefined): string {
  if (value == null) return '—';
  return Number(value).toLocaleString('en-US', { maximumFractionDigits: 1 });
}

function shortTime(time: string | null | undefined): string {
  if (!time) return '?';
  const text = String(time);
  return text.length >= 16 ? text.slice(5, 16).replace('T', ' ') : text;
}

/** 单轴多线图：所有 series 共享纵轴；支持实线/虚线混排，单点虚线自动渲染为水平目标参考线。 */
function MultiLineChart(props: { series: Series[]; height?: number }) {
  const { series } = props;
  const height = props.height ?? 185;
  const width = 720;
  const pad = { left: 52, right: 14, top: 14, bottom: 24 };
  const all = series.flatMap((item) => item.points.map((point) => point.value));
  const geometry = useMemo(() => {
    if (all.length === 0) return null;
    const hasMultiPoint = series.some((s) => s.points.length >= 2);
    const hasRefLine = series.some((s) => s.dashed && s.points.length >= 1);
    if (!hasMultiPoint && !hasRefLine) return null;

    let min = Math.min(...all);
    let max = Math.max(...all);
    // Keep 0 baseline visible when comparing wealth vs cost
    if (min > 0 && series.some((s) => s.dashed)) {
      min = 0;
    }
    if (min === max) {
      min = Math.max(0, min - 1);
      max += 1;
    }
    const innerWidth = width - pad.left - pad.right;
    const innerHeight = height - pad.top - pad.bottom;
    const maxPoints = Math.max(...series.map((item) => item.points.length), 2);
    return {
      min,
      max,
      innerWidth,
      innerHeight,
      maxPoints,
      x: (index: number, count: number) =>
        count <= 1
          ? pad.left + innerWidth
          : pad.left + (innerWidth * index) / Math.max(1, count - 1),
      y: (value: number) => pad.top + innerHeight - ((value - min) / (max - min)) * innerHeight
    };
  }, [all.join(','), height, series]);

  if (!geometry) {
    return <div style={muted}>数据不足（需要至少两个快照，或先点击「采样节点造价」生成造价基准线）</div>;
  }

  const labelSeries = series.find((s) => s.points.length >= 2) ?? series.find((s) => s.points.length >= 1);

  return (
    <div>
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" style={{ width: '100%', height, display: 'block' }}>
        <line
          x1={pad.left}
          y1={pad.top + geometry.innerHeight}
          x2={width - pad.right}
          y2={pad.top + geometry.innerHeight}
          stroke="#2b313d"
          strokeWidth={1}
        />
        <line
          x1={pad.left}
          y1={pad.top + geometry.innerHeight / 2}
          x2={width - pad.right}
          y2={pad.top + geometry.innerHeight / 2}
          stroke="#202530"
          strokeWidth={1}
          strokeDasharray="3 4"
        />
        <text x={pad.left - 6} y={geometry.y(geometry.max) + 4} textAnchor="end" fontSize={10} fill="#7f8a99">
          {fmt(geometry.max)}
        </text>
        <text x={pad.left - 6} y={geometry.y((geometry.max + geometry.min) / 2) + 4} textAnchor="end" fontSize={10} fill="#5e6775">
          {fmt((geometry.max + geometry.min) / 2)}
        </text>
        <text x={pad.left - 6} y={geometry.y(geometry.min) + 4} textAnchor="end" fontSize={10} fill="#7f8a99">
          {fmt(geometry.min)}
        </text>
        {series.map((item) => {
          if (item.points.length === 0) return null;
          // Single-point dashed target line: render horizontally across chart so Day-1 scan is immediately readable
          if (item.points.length === 1 && item.dashed) {
            const pt = item.points[0];
            const yPos = geometry.y(pt.value);
            return (
              <g key={item.label}>
                <line
                  x1={pad.left}
                  y1={yPos}
                  x2={width - pad.right}
                  y2={yPos}
                  stroke={item.color}
                  strokeWidth={1.6}
                  strokeDasharray="6 4"
                  opacity={0.9}
                />
                <circle cx={width - pad.right} cy={yPos} r={3} fill={item.color}>
                  <title>{`${item.label} · ${shortTime(pt.time)}: ${fmt(pt.value)}${item.unit ?? ''}`}</title>
                </circle>
              </g>
            );
          }
          return (
            <g key={item.label}>
              {item.points.length >= 2 && (
                <polyline
                  points={item.points
                    .map((point, index) => `${geometry.x(index, item.points.length)},${geometry.y(point.value)}`)
                    .join(' ')}
                  fill="none"
                  stroke={item.color}
                  strokeWidth={item.dashed ? 1.8 : 2.3}
                  strokeDasharray={item.dashed ? '6 4' : undefined}
                />
              )}
              {item.points.map((point, index) => (
                <circle
                  key={`${item.label}-${index}`}
                  cx={geometry.x(index, item.points.length)}
                  cy={geometry.y(point.value)}
                  r={item.dashed ? 2.6 : 2.8}
                  fill={item.color}
                >
                  <title>{`${item.label} · ${shortTime(point.time)}: ${fmt(point.value)}${item.unit ?? ''}`}</title>
                </circle>
              ))}
            </g>
          );
        })}
        {labelSeries?.points.length ? (
          <>
            <text x={pad.left} y={height - 6} fontSize={10} fill="#7f8a99">
              {shortTime(labelSeries.points[0].time)}
            </text>
            <text x={width - pad.right} y={height - 6} fontSize={10} fill="#7f8a99" textAnchor="end">
              {shortTime(labelSeries.points[labelSeries.points.length - 1]?.time)}
            </text>
          </>
        ) : null}
      </svg>
      <div style={{ ...muted, display: 'flex', flexWrap: 'wrap', gap: '4px 12px' }}>
        {series.map((item) => (
          <span key={item.label} style={{ color: item.color }}>
            {item.dashed ? '┄' : '●'} {item.label}
            {item.points.length ? ` ${fmt(item.points[item.points.length - 1].value)}${item.unit ?? ''}` : ''}
          </span>
        ))}
      </div>
    </div>
  );
}

const chartTitle: React.CSSProperties = { fontSize: 13, fontWeight: 600, marginBottom: 6, color: '#cfd6e3' };
const muted: React.CSSProperties = { fontSize: 11, color: '#8a8f98', marginTop: 4 };
const card: React.CSSProperties = {
  background: '#171a21',
  border: '1px solid #262b35',
  borderRadius: 10,
  padding: '10px 12px',
  marginBottom: 10
};
const tableStyle: React.CSSProperties = { width: '100%', borderCollapse: 'collapse', fontSize: 12 };
const thStyle: React.CSSProperties = {
  padding: '5px 8px',
  borderBottom: '1px solid #222833',
  textAlign: 'left',
  color: '#8a8f98',
  fontWeight: 500,
  whiteSpace: 'nowrap'
};
const tdStyle: React.CSSProperties = { padding: '5px 8px', borderBottom: '1px solid #222833', whiteSpace: 'nowrap' };
const tdNum: React.CSSProperties = { ...tdStyle, textAlign: 'right', fontVariantNumeric: 'tabular-nums' };

const POE1_METRIC_OPTIONS = [
  { key: 'milestones', label: '身家 vs 转型节点造价（神圣石 D）' },
  { key: 'wealth', label: '身家（非绑定 D / C）' },
  { key: 'nodes', label: '天赋点数 / 宝石数' },
  { key: 'dps', label: '主技能 DPS' },
  { key: 'ehp', label: 'EHP / 物理一击线' },
  { key: 'life', label: '生命 + 护盾' },
  { key: 'resist', label: '四抗（面板 %）' }
] as const;

const POE2_METRIC_OPTIONS = [
  { key: 'milestones', label: '身家 vs 转型节点造价（神圣石 D）' },
  { key: 'wealth', label: '身家（赛季 神圣石 D / 崇高石）' },
  { key: 'nodes', label: '天赋点数 / 技能数' },
  { key: 'dps', label: '主技能 DPS' },
  { key: 'ehp', label: 'EHP / 物理一击线' },
  { key: 'life', label: '生命 + 护盾' },
  { key: 'resist', label: '四抗（面板 %）' }
] as const;

type MetricKey = (typeof POE1_METRIC_OPTIONS)[number]['key'];

export function HistoryPanel({
  game,
  characterName,
  snapshotId,
  goalId,
  milestoneTracking: initialMilestoneTracking,
  canMessage = false,
  onSendPrompt,
  callServer,
  collapsible = false,
  defaultOpen = true
}: HistoryPanelProps) {
  const [timeline, setTimeline] = useState<TimelinePayload | null>(null);
  const [diff, setDiff] = useState<DiffPayload | null>(null);
  const [milestones, setMilestones] = useState<MilestoneTrackingPayload | null>(initialMilestoneTracking ?? null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [scanningMilestones, setScanningMilestones] = useState(false);
  const [expandedMs, setExpandedMs] = useState<Record<string, boolean>>({});
  const hasMilestones = Boolean((milestones?.specs?.length ?? initialMilestoneTracking?.specs?.length ?? 0) > 0);
  const [metric, setMetric] = useState<MetricKey>(hasMilestones ? 'milestones' : game === 'poe2' ? 'nodes' : 'wealth');
  const [showTable, setShowTable] = useState(false);
  const [open, setOpen] = useState(defaultOpen);
  const reqSeqRef = useRef(0);

  const metricOptions = game === 'poe2' ? POE2_METRIC_OPTIONS : POE1_METRIC_OPTIONS;

  useEffect(() => {
    if (initialMilestoneTracking) {
      setMilestones(initialMilestoneTracking);
    }
  }, [initialMilestoneTracking]);

  // Clear stale character data immediately when switching game or character so old curves never flash.
  useEffect(() => {
    reqSeqRef.current += 1;
    setTimeline(null);
    setDiff(null);
    setError(null);
  }, [game, characterName]);

  const load = useCallback(async () => {
    const seq = (reqSeqRef.current += 1);
    setLoading(true);
    setError(null);
    try {
      const timelineArgs: Record<string, unknown> = { game, limit: 30 };
      const diffArgs: Record<string, unknown> = { game };
      const msArgs: Record<string, unknown> = { game };
      if (characterName) {
        timelineArgs.characterName = characterName;
        diffArgs.characterName = characterName;
      }
      if (goalId) msArgs.goalId = goalId;
      if (snapshotId) msArgs.snapshot = snapshotId;

      const [nextTimeline, nextDiff, nextMilestones] = await Promise.all([
        callServer<TimelinePayload>('character_timeline', timelineArgs),
        callServer<DiffPayload>('character_diff', diffArgs).catch(() => null),
        callServer<MilestoneTrackingPayload>('app_milestone_history', msArgs).catch(() => null)
      ]);
      if (seq !== reqSeqRef.current) return;
      setTimeline(nextTimeline);
      setDiff(nextDiff);
      if (nextMilestones) setMilestones(nextMilestones);
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  }, [callServer, game, characterName, goalId, snapshotId]);

  useEffect(() => {
    if (open) void load();
  }, [load, open, snapshotId]);

  const handleScanMilestones = useCallback(
    async (live: boolean) => {
      setScanningMilestones(true);
      setError(null);
      try {
        const res = await callServer<MilestoneTrackingPayload>('app_milestone_scan', {
          game,
          goalId,
          snapshot: snapshotId,
          cacheMode: live ? 'live' : 'prefer_cache'
        });
        setMilestones(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setScanningMilestones(false);
      }
    },
    [callServer, game, goalId, snapshotId]
  );

  const handleToggleOwned = useCallback(
    async (milestoneId: string, itemId: string, nextOwned: boolean) => {
      try {
        const res = await callServer<MilestoneTrackingPayload>('app_milestone_toggle_owned', {
          game,
          goalId,
          milestoneId,
          itemId,
          owned: nextOwned
        });
        setMilestones(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [callServer, game, goalId]
  );

  const rows = timeline?.snapshots ?? [];
  const ascending = useMemo(() => [...rows].reverse(), [rows]);
  const pick = useCallback(
    (getter: (row: TimelineSnapshot) => number | null | undefined): Point[] =>
      ascending
        .filter((row) => getter(row) != null)
        .map((row) => ({ time: row.time, value: Number(getter(row)) })),
    [ascending]
  );
  const metricOf = useCallback(
    (getter: (metrics: NonNullable<TimelineSnapshot['metrics']>) => number | null | undefined): Point[] =>
      ascending
        .filter((row) => row.metrics && getter(row.metrics) != null)
        .map((row) => ({ time: row.time, value: Number(getter(row.metrics as NonNullable<TimelineSnapshot['metrics']>)) })),
    [ascending]
  );

  const series: Series[] = useMemo(() => {
    const activeMetric = metric;
    switch (activeMetric) {
      case 'milestones': {
        const out: Series[] = [];
        const latestRates = milestones?.latest?.exchangeRates;
        const dToE = latestRates?.divineToExalted ?? null;
        const dToC = latestRates?.divineToChaos ?? null;

        // Solid green line: character wealth converted into Divine Orbs
        const wealthPts: Point[] = [];
        if (ascending.length > 0) {
          for (const row of ascending) {
            if (row.divine == null && row.chaos == null && row.exalted == null) continue;
            const d = Number(row.divine ?? 0);
            const extra =
              game === 'poe2'
                ? dToE && dToE > 0
                  ? Number(row.exalted ?? 0) / dToE
                  : 0
                : dToC && dToC > 0
                  ? Number(row.chaos ?? 0) / dToC
                  : 0;
            wealthPts.push({ time: row.time, value: Math.round((d + extra) * 100) / 100 });
          }
        }
        // Fallback to milestone-history wealth points if timeline has <2 wealth points
        if (wealthPts.length < 2 && milestones?.history?.length) {
          const histWealth = milestones.history
            .filter((p) => p.wealthDivine != null)
            .map((p) => ({ time: p.recordedAt, value: Number(p.wealthDivine) }));
          if (histWealth.length > wealthPts.length) {
            wealthPts.splice(0, wealthPts.length, ...histWealth);
          }
        }
        if (wealthPts.length > 0) {
          out.push({ label: '当前身家', color: '#7fd6a4', points: wealthPts, unit: 'D', dashed: false });
        }

        // Dashed lines: each milestone's remaining cost in Divine Orbs over time
        const specs = milestones?.specs ?? [];
        const hist = milestones?.history ?? [];
        specs.forEach((spec, idx) => {
          const color = spec.color || MILESTONE_PALETTE[idx % MILESTONE_PALETTE.length];
          const pts: Point[] = [];
          for (const h of hist) {
            const found = h.milestones.find((m) => m.milestoneId === spec.id);
            if (found) {
              pts.push({ time: h.recordedAt, value: found.remainingCostDivine });
            }
          }
          if (pts.length > 0) {
            out.push({ label: `${spec.title} (剩余)`, color, points: pts, unit: 'D', dashed: true });
          }
        });
        return out;
      }
      case 'wealth':
        return game === 'poe2'
          ? [
              { label: '神圣石 D', color: '#7fd6a4', points: pick((row) => row.divine), unit: 'D' },
              { label: '崇高石（赛季累计）', color: '#f2c46d', points: pick((row) => row.exalted ?? null) }
            ]
          : [
              { label: '神圣石 D', color: '#7fd6a4', points: pick((row) => row.divine), unit: 'D' },
              { label: '混沌石 C', color: '#f2c46d', points: pick((row) => row.chaos), unit: 'C' }
            ];
      case 'nodes':
        return [
          { label: '天赋点', color: '#8fb8e0', points: pick((row) => row.passiveNodes) },
          { label: game === 'poe2' ? '技能数' : '宝石数', color: '#c39bf0', points: pick((row) => row.gems) }
        ];
      case 'dps':
        return [{ label: '主技能 DPS', color: '#7fd6a4', points: metricOf((m) => m.dps) }];
      case 'ehp':
        return [
          { label: 'EHP', color: '#8fb8e0', points: metricOf((m) => m.ehp) },
          { label: '物理一击线', color: '#f2c46d', points: metricOf((m) => m.physMaxHit) }
        ];
      case 'life':
        return [{ label: '生命+护盾', color: '#e08fb8', points: metricOf((m) => (m.life ?? 0) + (m.energyShield ?? 0)) }];
      case 'resist':
      default:
        return [
          { label: '火抗', color: '#f08a8a', points: metricOf((m) => m.fireRes), unit: '%' },
          { label: '冰抗', color: '#8fb8e0', points: metricOf((m) => m.coldRes), unit: '%' },
          { label: '雷抗', color: '#f2c46d', points: metricOf((m) => m.lightRes), unit: '%' },
          { label: '混抗', color: '#c39bf0', points: metricOf((m) => m.chaosRes), unit: '%' }
        ];
    }
  }, [game, metric, pick, metricOf, ascending, milestones]);

  const cachedCount = rows.filter((row) => row.metrics).length;
  const displayCharName = timeline?.characterName ?? characterName ?? null;
  const effectiveMetric = metric;
  const latestMsPoint = milestones?.latest ?? null;
  const dipAlerts = milestones?.dipAlerts ?? [];

  const body = (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 13, color: '#cfd6e3' }}>
          {displayCharName ? `${displayCharName}（${game.toUpperCase()}） · ${rows.length} 个快照` : '历史维度'}
        </span>
        <select
          value={effectiveMetric}
          onChange={(event) => setMetric(event.target.value as MetricKey)}
          style={{ background: '#0f1115', color: '#e6e6e6', border: '1px solid #2b313d', borderRadius: 6, padding: '3px 8px' }}
        >
          {metricOptions.map((option) => (
            <option key={option.key} value={option.key}>
              {option.label}
            </option>
          ))}
        </select>
        <button className="btn ghost" onClick={() => void load()} disabled={loading}>
          {loading ? '加载中…' : '刷新'}
        </button>
        <button className="btn ghost" onClick={() => setShowTable((prev) => !prev)}>
          {showTable ? '收起明细' : '快照明细'}
        </button>
        <span style={muted}>
          {effectiveMetric === 'milestones'
            ? latestMsPoint?.exchangeRates?.divineToExalted
              ? `汇率 1D≈${latestMsPoint.exchangeRates.divineToExalted}E · 造价历史 ${milestones?.history.length ?? 0} 点`
              : latestMsPoint?.exchangeRates?.divineToChaos
                ? `汇率 1D≈${latestMsPoint.exchangeRates.divineToChaos}C · 造价历史 ${milestones?.history.length ?? 0} 点`
                : `转型节点 ${milestones?.specs.length ?? 0} 个`
            : game === 'poe2'
              ? 'PoE2 WeGame 历史（赛季累计 D / 崇高）'
              : `PoB 缓存样本 ${cachedCount} 个`}
        </span>
      </div>
      {error && <div className="banner info" style={{ color: '#f08a8a' }}>{error}</div>}
      <MultiLineChart series={series} />

      {/* F-012: Transition Milestones Cost & Bargain Radar */}
      {(effectiveMetric === 'milestones' || (milestones?.specs?.length ?? 0) > 0) && (
        <div style={{ ...card, marginTop: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 12.5, color: '#e6ebf2' }}>转型节点造价 &amp; 捡漏雷达</strong>
              {dipAlerts.length > 0 && (
                <span style={{ fontSize: 11, padding: '1px 6px', borderRadius: 999, background: 'rgba(63,185,80,0.18)', color: '#7fd6a4', border: '1px solid rgba(63,185,80,0.35)' }}>
                  🟢 {dipAlerts.length} 件低位可提前囤
                </span>
              )}
              {latestMsPoint && (
                <span style={{ fontSize: 11, color: '#8a8f98' }}>
                  上次采样 {shortTime(latestMsPoint.recordedAt)}
                </span>
              )}
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {(milestones?.specs?.length ?? 0) > 0 && (
                <>
                  <button
                    className="btn btn-xs btn-primary"
                    disabled={scanningMilestones}
                    onClick={() => void handleScanMilestones(false)}
                    title="使用 6 小时缓存优先采样所有未持有节点物品，并记录一个历史点"
                  >
                    {scanningMilestones ? '串行采样中…' : '采样节点造价'}
                  </button>
                  <button
                    className="btn btn-xs"
                    disabled={scanningMilestones}
                    onClick={() => void handleScanMilestones(true)}
                    title="强制实时拉取国服最新挂单价（受 3 req/5s 串行限流保护）"
                  >
                    强制实时
                  </button>
                </>
              )}
              {canMessage && onSendPrompt && (
                <button
                  className="btn btn-xs"
                  onClick={() =>
                    onSendPrompt(
                      `请结合 ${displayCharName ?? ''}（${game.toUpperCase()}）当前的转型节点造价曲线与身家进度，帮我评估下阶段最值得优先准备或逢低提前囤货的装备与材料。`
                    )
                  }
                >
                  问 Copilot 规划
                </button>
              )}
            </div>
          </div>

          {(milestones?.specs?.length ?? 0) === 0 ? (
            <div style={muted}>
              当前构筑目标尚未配置转型里程碑（<code>milestones[]</code>）。可在对话中让 Copilot 按 Midgame / Endgame / 备选方案写入目标装备篮子。
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {milestones!.specs.map((spec, idx) => {
                const color = spec.color || MILESTONE_PALETTE[idx % MILESTONE_PALETTE.length];
                const snapped = latestMsPoint?.milestones.find((m) => m.milestoneId === spec.id);
                const wealthD = latestMsPoint?.wealthDivine ?? null;
                const remD = snapped?.remainingCostDivine ?? null;
                const pct =
                  wealthD != null && remD != null
                    ? remD <= 0
                      ? 100
                      : Math.min(100, Math.round((wealthD / remD) * 100))
                    : null;
                const gapD = wealthD != null && remD != null ? Math.max(0, Math.round((remD - wealthD) * 100) / 100) : null;
                const isExpanded = Boolean(expandedMs[spec.id]);
                const ownedCount = snapped ? snapped.ownedCount : spec.items.filter((i) => i.owned).length;

                return (
                  <div
                    key={spec.id}
                    style={{
                      background: '#11141a',
                      border: '1px solid #252b36',
                      borderLeft: `3px solid ${color}`,
                      borderRadius: 8,
                      padding: '8px 10px'
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        className="btn ghost"
                        style={{ padding: 0, border: 0, background: 'transparent', color: '#e6ebf2', fontSize: 12.5, fontWeight: 600, cursor: 'pointer', textAlign: 'left' }}
                        onClick={() => setExpandedMs((prev) => ({ ...prev, [spec.id]: !prev[spec.id] }))}
                      >
                        {isExpanded ? '▾' : '▸'} {spec.title}
                        {spec.stage ? ` · ${spec.stage}` : ''}
                      </button>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5 }}>
                        <span style={{ color: '#9aa4b2' }}>
                          已备 {ownedCount}/{spec.items.length}
                        </span>
                        {remD != null ? (
                          <strong style={{ color }}>
                            剩余 {fmt(remD)}D
                            {gapD != null ? (gapD <= 0 ? ' ✅可切' : `（差 ${fmt(gapD)}D）`) : ''}
                          </strong>
                        ) : (
                          <span style={{ color: '#8a8f98' }}>待采样</span>
                        )}
                        {(snapped?.dipAlertCount ?? 0) > 0 && (
                          <span style={{ color: '#7fd6a4', fontWeight: 600 }}>🟢 {snapped!.dipAlertCount}件低位</span>
                        )}
                      </div>
                    </div>

                    {(spec.minLevel || (spec.requirements && spec.requirements.length > 0)) && (
                      <div style={{ fontSize: 11, color: '#8a8f98', marginTop: 3 }}>
                        门槛：
                        {[spec.minLevel ? `Lv${spec.minLevel}+` : null, ...(spec.requirements ?? [])]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                    )}

                    {pct != null && (
                      <div style={{ marginTop: 5, height: 5, borderRadius: 999, background: '#1e2430', overflow: 'hidden' }}>
                        <div style={{ width: `${pct}%`, height: '100%', background: pct >= 100 ? '#3fb950' : color }} />
                      </div>
                    )}

                    {isExpanded && (
                      <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 5 }}>
                        {spec.items.map((specItem) => {
                          const q = snapped?.items.find((x) => x.itemId === specItem.id);
                          const isOwned = Boolean(specItem.owned);
                          return (
                            <div
                              key={specItem.id}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 8,
                                fontSize: 11.5,
                                padding: '4px 6px',
                                borderRadius: 6,
                                background: q?.dipAlert && !isOwned ? 'rgba(63,185,80,0.09)' : 'rgba(255,255,255,0.02)',
                                border: q?.dipAlert && !isOwned ? '1px solid rgba(63,185,80,0.28)' : '1px solid transparent'
                              }}
                            >
                              <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', color: isOwned ? '#7a828f' : '#d8dee9', textDecoration: isOwned ? 'line-through' : 'none' }}>
                                <input
                                  type="checkbox"
                                  checked={isOwned}
                                  onChange={() => void handleToggleOwned(spec.id, specItem.id, !isOwned)}
                                />
                                <span>
                                  {specItem.name}
                                  {(specItem.quantity ?? 1) > 1 ? ` ×${specItem.quantity}` : ''}
                                  {specItem.alertMaxDivine != null ? ` (预警 ≤${specItem.alertMaxDivine}D)` : ''}
                                </span>
                              </label>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                                {q ? (
                                  <span style={{ color: isOwned ? '#6e7681' : q.dipAlert ? '#7fd6a4' : '#cfd6e3' }} title={q.dipReason ?? q.rawSummary}>
                                    {isOwned
                                      ? '已持有'
                                      : q.totalPriceDivine != null
                                        ? `${fmt(q.totalPriceDivine)}D`
                                        : q.rawSummary}
                                    {!isOwned && q.deltaVs7dPct != null ? ` (${q.deltaVs7dPct > 0 ? '+' : ''}${q.deltaVs7dPct}%)` : ''}
                                    {!isOwned && q.dipAlert ? ' 🟢低位' : ''}
                                  </span>
                                ) : (
                                  <span style={{ color: '#6e7681' }}>
                                    {specItem.fallbackPriceDivine != null ? `~${specItem.fallbackPriceDivine}D` : '未查'}
                                  </span>
                                )}
                                {q?.tradeUrl && (
                                  <a
                                    href={q.tradeUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    style={{ color: '#7aa7e0', textDecoration: 'none', fontSize: 11 }}
                                  >
                                    市集↗
                                  </a>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {showTable && (
        <div style={{ ...card, marginTop: 10, overflowX: 'auto' }}>
          <table style={tableStyle}>
            <thead>
              <tr>
                {(game === 'poe2'
                  ? ['时间', 'Lv', '天赋', '技能', 'D', '崇高', 'DPS', 'EHP', '与上一快照']
                  : ['时间', 'Lv', '天赋', '宝石', 'D', 'C', 'DPS', 'EHP', '与上一快照']
                ).map((label) => (
                  <th key={label} style={thStyle}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const delta = row.delta ?? {};
                const bits: string[] = [];
                if (delta.gearSlots?.length) bits.push(`装备 ${delta.gearSlots.join('/')}`);
                if (delta.nodes) bits.push(`天赋 ${delta.nodes > 0 ? '+' : ''}${delta.nodes}`);
                if (delta.gems) bits.push(`${game === 'poe2' ? '技能' : '宝石'} ${delta.gems > 0 ? '+' : ''}${delta.gems}`);
                if (delta.divine) bits.push(`D ${delta.divine > 0 ? '+' : ''}${delta.divine}`);
                if (game === 'poe1' && delta.chaos) bits.push(`C ${delta.chaos > 0 ? '+' : ''}${delta.chaos}`);
                if (game === 'poe2' && delta.exalted) bits.push(`崇高 ${delta.exalted > 0 ? '+' : ''}${delta.exalted}`);
                return (
                  <tr key={row.snapshotId}>
                    <td style={tdStyle}>{shortTime(row.time)}</td>
                    <td style={tdNum}>{row.level ?? '—'}</td>
                    <td style={tdNum}>{row.passiveNodes ?? '—'}</td>
                    <td style={tdNum}>{row.gems ?? '—'}</td>
                    {game === 'poe1' && <td style={tdNum}>{fmt(row.divine)}</td>}
                    {game === 'poe1' && <td style={tdNum}>{fmt(row.chaos)}</td>}
                    {game === 'poe2' && <td style={tdNum}>{fmt(row.divine)}</td>}
                    {game === 'poe2' && <td style={tdNum}>{fmt(row.exalted ?? null)}</td>}
                    <td style={tdNum}>{fmt(row.metrics?.dps ?? null)}</td>
                    <td style={tdNum}>{fmt(row.metrics?.ehp ?? null)}</td>
                    <td style={tdStyle}>{bits.length ? bits.join('，') : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {diff?.text && (
        <div style={{ ...card, marginTop: 10 }}>
          <div style={chartTitle}>
            最近一次变化（{diff.from ?? '?'} → {diff.to ?? '?'}）
          </div>
          <pre style={{ margin: 0, whiteSpace: 'pre-wrap', font: '12px/1.6 ui-monospace, Consolas, monospace', color: '#cfd6e3' }}>
            {diff.text}
          </pre>
        </div>
      )}
    </>
  );

  if (!collapsible) {
    return <div style={{ padding: '4px 2px' }}>{body}</div>;
  }

  return (
    <div className="card" style={{ padding: '8px 12px', marginBottom: 10 }}>
      <button
        className="btn ghost"
        onClick={() => setOpen((prev) => !prev)}
        style={{ padding: 0, background: 'transparent', border: 0, color: '#cfd6e3', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
      >
        {open ? '▾' : '▸'} 历史曲线 &amp; 转型节点造价
        {displayCharName ? ` · ${displayCharName}` : ''}
        {timeline ? ` · ${rows.length} 个快照` : ''}
        {dipAlerts.length > 0 ? ` · 🟢${dipAlerts.length}低位` : ''}
      </button>
      {open && <div style={{ marginTop: 10 }}>{body}</div>}
    </div>
  );
}

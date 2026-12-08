import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GameId } from '@poe-copilot/core';

/**
 * 历史维度视图（可折叠、一图多轴）。
 *
 * 数据来自 character-mcp 的 `character_timeline`（warehouse SQL，含 metrics 缓存）。
 * 单张图 + 纵轴切换：曲线维度多，但同一时间不应同时占满面板；表格默认折叠。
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
  callServer: <T>(name: string, args?: Record<string, unknown>) => Promise<T>;
  /** 折叠到一行摘要（用于嵌进「角色」页）。 */
  collapsible?: boolean;
  defaultOpen?: boolean;
}

type Series = { label: string; color: string; points: Point[]; unit?: string };
type Point = { time: string | null; value: number };

function fmt(value: number | null | undefined): string {
  if (value == null) return '—';
  return Number(value).toLocaleString('en-US', { maximumFractionDigits: 1 });
}

function shortTime(time: string | null | undefined): string {
  if (!time) return '?';
  const text = String(time);
  return text.length >= 16 ? text.slice(5, 16).replace('T', ' ') : text;
}

/** 单轴多线图：所有 series 共享纵轴，按需切换显示哪几条。 */
function MultiLineChart(props: { series: Series[]; height?: number }) {
  const { series } = props;
  const height = props.height ?? 170;
  const width = 720;
  const pad = { left: 48, right: 14, top: 14, bottom: 24 };
  const all = series.flatMap((item) => item.points.map((point) => point.value));
  const geometry = useMemo(() => {
    if (all.length < 2) return null;
    let min = Math.min(...all);
    let max = Math.max(...all);
    if (min === max) {
      min -= 1;
      max += 1;
    }
    const innerWidth = width - pad.left - pad.right;
    const innerHeight = height - pad.top - pad.bottom;
    const maxPoints = Math.max(...series.map((item) => item.points.length), 1);
    return {
      min,
      max,
      innerWidth,
      innerHeight,
      maxPoints,
      x: (index: number) => pad.left + (innerWidth * index) / Math.max(1, maxPoints - 1),
      y: (value: number) => pad.top + innerHeight - ((value - min) / (max - min)) * innerHeight
    };
  }, [all.join(','), height, series]);

  if (!geometry) {
    return <div style={muted}>数据不足（需要至少两个含该维度的快照）</div>;
  }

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
        <text x={pad.left - 6} y={geometry.y(geometry.max) + 4} textAnchor="end" fontSize={10} fill="#7f8a99">
          {fmt(geometry.max)}
        </text>
        <text x={pad.left - 6} y={geometry.y(geometry.min) + 4} textAnchor="end" fontSize={10} fill="#7f8a99">
          {fmt(geometry.min)}
        </text>
        {series.map((item) => (
          <g key={item.label}>
            <polyline
              points={item.points.map((point, index) => `${geometry.x(index)},${geometry.y(point.value)}`).join(' ')}
              fill="none"
              stroke={item.color}
              strokeWidth={2}
            />
            {item.points.map((point, index) => (
              <circle key={`${item.label}-${index}`} cx={geometry.x(index)} cy={geometry.y(point.value)} r={2.2} fill={item.color}>
                <title>{`${item.label} · ${shortTime(point.time)}: ${fmt(point.value)}${item.unit ?? ''}`}</title>
              </circle>
            ))}
          </g>
        ))}
        {series[0]?.points.length ? (
          <>
            <text x={pad.left} y={height - 6} fontSize={10} fill="#7f8a99">
              {shortTime(series[0].points[0].time)}
            </text>
            <text x={width - pad.right} y={height - 6} fontSize={10} fill="#7f8a99" textAnchor="end">
              {shortTime(series[0].points[series[0].points.length - 1]?.time)}
            </text>
          </>
        ) : null}
      </svg>
      <div style={muted}>
        {series.map((item) => (
          <span key={item.label} style={{ marginRight: 12, color: item.color }}>
            ● {item.label}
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
  { key: 'wealth', label: '身家（非绑定 D / C）' },
  { key: 'nodes', label: '天赋点数 / 宝石数' },
  { key: 'dps', label: '主技能 DPS' },
  { key: 'ehp', label: 'EHP / 物理一击线' },
  { key: 'life', label: '生命 + 护盾' },
  { key: 'resist', label: '四抗（面板 %）' }
] as const;

const POE2_METRIC_OPTIONS = [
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
  callServer,
  collapsible = false,
  defaultOpen = true
}: HistoryPanelProps) {
  const [timeline, setTimeline] = useState<TimelinePayload | null>(null);
  const [diff, setDiff] = useState<DiffPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [metric, setMetric] = useState<MetricKey>(game === 'poe2' ? 'nodes' : 'wealth');
  const [showTable, setShowTable] = useState(false);
  const [open, setOpen] = useState(defaultOpen);
  const reqSeqRef = useRef(0);

  const metricOptions = game === 'poe2' ? POE2_METRIC_OPTIONS : POE1_METRIC_OPTIONS;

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
      if (characterName) {
        timelineArgs.characterName = characterName;
        diffArgs.characterName = characterName;
      }
      const [nextTimeline, nextDiff] = await Promise.all([
        callServer<TimelinePayload>('character_timeline', timelineArgs),
        callServer<DiffPayload>('character_diff', diffArgs).catch(() => null)
      ]);
      if (seq !== reqSeqRef.current) return;
      setTimeline(nextTimeline);
      setDiff(nextDiff);
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  }, [callServer, game, characterName]);

  useEffect(() => {
    if (open) void load();
  }, [load, open, snapshotId]);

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
  }, [game, metric, pick, metricOf]);

  const cachedCount = rows.filter((row) => row.metrics).length;
  const displayCharName = timeline?.characterName ?? characterName ?? null;
  const effectiveMetric = metric;

  const body = (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8, flexWrap: 'wrap' }}>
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
          {game === 'poe2' ? 'PoE2 WeGame 历史（赛季累计 D / 崇高，无仓库接口）' : `PoB 缓存样本 ${cachedCount} 个`}
        </span>
      </div>
      {error && <div className="banner info" style={{ color: '#f08a8a' }}>{error}</div>}
      <MultiLineChart series={series} />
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
        {open ? '▾' : '▸'} 历史曲线
        {displayCharName ? ` · ${displayCharName}` : ''}
        {timeline ? ` · ${rows.length} 个快照` : ''}
      </button>
      {open && <div style={{ marginTop: 10 }}>{body}</div>}
    </div>
  );
}

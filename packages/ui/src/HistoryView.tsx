import { useCallback, useEffect, useMemo, useState } from 'react';

/**
 * 历史维度视图：身家曲线 + 天赋/宝石走势 + 快照明细 + 最近一次变化。
 *
 * 数据来自 character-mcp 的 `character_timeline` / `character_diff`（warehouse SQL），
 * 这里只负责取数与渲染——三个宿主（DSH / Antigravity / standalone 外壳）共用这个组件。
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
  /** Cached PoB sample (null when that snapshot was never calculated). */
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
  characterName?: string;
  from?: string;
  to?: string;
  text?: string;
  error?: string;
}

export interface HistoryPanelProps {
  callServer: <T>(name: string, args?: Record<string, unknown>) => Promise<T>;
}

function fmt(value: number | null | undefined): string {
  if (value == null) return '—';
  return Number(value).toLocaleString('en-US');
}

function shortTime(time: string | null | undefined): string {
  if (!time) return '?';
  const text = String(time);
  return text.length >= 16 ? text.slice(5, 16).replace('T', ' ') : text;
}

interface Point {
  time: string | null;
  value: number;
}

function Sparkline(props: { label: string; points: Point[]; color: string; unit?: string }) {
  const { label, points, color, unit } = props;
  const height = 150;
  const width = 640;
  const pad = { left: 40, right: 12, top: 12, bottom: 22 };
  const geometry = useMemo(() => {
    if (points.length < 2) return null;
    let min = Math.min(...points.map((p) => p.value));
    let max = Math.max(...points.map((p) => p.value));
    if (min === max) {
      min -= 1;
      max += 1;
    }
    const innerWidth = width - pad.left - pad.right;
    const innerHeight = height - pad.top - pad.bottom;
    const x = (index: number) => pad.left + (innerWidth * index) / (points.length - 1);
    const y = (value: number) => pad.top + innerHeight - ((value - min) / (max - min)) * innerHeight;
    return { min, max, x, y, innerWidth, innerHeight };
  }, [points]);

  if (!geometry) {
    return (
      <div style={{ flex: '1 1 320px', minWidth: 280 }}>
        <div style={chartTitle}>{label}</div>
        <div style={muted}>数据不足（需要至少两个含该维度的快照）</div>
      </div>
    );
  }

  return (
    <div style={{ flex: '1 1 320px', minWidth: 280 }}>
      <div style={chartTitle}>{label}</div>
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" style={{ width: '100%', height: 150, display: 'block' }}>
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
        <polyline
          points={points.map((p, i) => `${geometry.x(i)},${geometry.y(p.value)}`).join(' ')}
          fill="none"
          stroke={color}
          strokeWidth={2}
        />
        {points.map((p, i) => (
          <circle key={`${p.time ?? i}`} cx={geometry.x(i)} cy={geometry.y(p.value)} r={2.6} fill={color}>
            <title>{`${shortTime(p.time)}: ${fmt(p.value)}${unit ?? ''}`}</title>
          </circle>
        ))}
        <text x={pad.left} y={height - 6} fontSize={10} fill="#7f8a99">
          {shortTime(points[0].time)}
        </text>
        <text x={width - pad.right} y={height - 6} fontSize={10} fill="#7f8a99" textAnchor="end">
          {shortTime(points[points.length - 1].time)}
        </text>
      </svg>
      <div style={muted}>
        {shortTime(points[0].time)} → {shortTime(points[points.length - 1].time)} · {points.length} 个数据点
      </div>
    </div>
  );
}

interface Series {
  label: string;
  color: string;
  points: Point[];
}

/** Several series on one scale (e.g. the four resistances, all 0–90). */
function MultiSparkline(props: { title: string; series: Series[]; unit?: string }) {
  const { title, series, unit } = props;
  const height = 150;
  const width = 640;
  const pad = { left: 40, right: 12, top: 12, bottom: 22 };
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
    return {
      min,
      max,
      innerWidth,
      innerHeight,
      x: (index: number, count: number) => pad.left + (innerWidth * index) / Math.max(1, count - 1),
      y: (value: number) => pad.top + innerHeight - ((value - min) / (max - min)) * innerHeight
    };
  }, [all.join(',')]);

  if (!geometry) {
    return (
      <div style={{ flex: '1 1 320px', minWidth: 280 }}>
        <div style={chartTitle}>{title}</div>
        <div style={muted}>数据不足</div>
      </div>
    );
  }

  return (
    <div style={{ flex: '1 1 320px', minWidth: 280 }}>
      <div style={chartTitle}>{title}</div>
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" style={{ width: '100%', height: 150, display: 'block' }}>
        <line x1={pad.left} y1={pad.top + geometry.innerHeight} x2={width - pad.right} y2={pad.top + geometry.innerHeight} stroke="#2b313d" strokeWidth={1} />
        <text x={pad.left - 6} y={geometry.y(geometry.max) + 4} textAnchor="end" fontSize={10} fill="#7f8a99">
          {fmt(geometry.max)}
        </text>
        <text x={pad.left - 6} y={geometry.y(geometry.min) + 4} textAnchor="end" fontSize={10} fill="#7f8a99">
          {fmt(geometry.min)}
        </text>
        {series.map((item) => (
          <polyline
            key={item.label}
            points={item.points
              .map((point, index) => `${geometry.x(index, item.points.length)},${geometry.y(point.value)}`)
              .join(' ')}
            fill="none"
            stroke={item.color}
            strokeWidth={2}
          />
        ))}
      </svg>
      <div style={muted}>
        {series.map((item) => (
          <span key={item.label} style={{ marginRight: 10, color: item.color }}>
            ● {item.label}
            {item.points.length ? ` ${fmt(item.points[item.points.length - 1].value)}${unit ?? ''}` : ''}
          </span>
        ))}
      </div>
    </div>
  );
}

const chartTitle: React.CSSProperties = { fontSize: 13, fontWeight: 600, marginBottom: 6, color: '#cfd6e3' };const muted: React.CSSProperties = { fontSize: 11, color: '#8a8f98', marginTop: 4 };
const card: React.CSSProperties = {
  background: '#171a21',
  border: '1px solid #262b35',
  borderRadius: 10,
  padding: '12px 14px',
  marginBottom: 14
};
const tableStyle: React.CSSProperties = { width: '100%', borderCollapse: 'collapse', fontSize: 12 };
const thStyle: React.CSSProperties = { padding: '5px 8px', borderBottom: '1px solid #222833', textAlign: 'left', color: '#8a8f98', fontWeight: 500, whiteSpace: 'nowrap' };
const tdStyle: React.CSSProperties = { padding: '5px 8px', borderBottom: '1px solid #222833', whiteSpace: 'nowrap' };
const tdNum: React.CSSProperties = { ...tdStyle, textAlign: 'right', fontVariantNumeric: 'tabular-nums' };

export function HistoryPanel({ callServer }: HistoryPanelProps) {
  const [timeline, setTimeline] = useState<TimelinePayload | null>(null);
  const [diff, setDiff] = useState<DiffPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [nextTimeline, nextDiff] = await Promise.all([
        callServer<TimelinePayload>('character_timeline', { game: 'poe1', limit: 30 }),
        callServer<DiffPayload>('character_diff', { game: 'poe1' }).catch(() => null)
      ]);
      setTimeline(nextTimeline);
      setDiff(nextDiff);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [callServer]);

  useEffect(() => {
    void load();
  }, [load]);

  const rows = timeline?.snapshots ?? [];
  const ascending = useMemo(() => [...rows].reverse(), [rows]);
  const points = useCallback(
    (pick: (row: TimelineSnapshot) => number | null): Point[] =>
      ascending
        .filter((row) => pick(row) != null)
        .map((row) => ({ time: row.time, value: Number(pick(row)) })),
    [ascending]
  );
  const metricPoints = useCallback(
    (pick: (metrics: NonNullable<TimelineSnapshot['metrics']>) => number | null | undefined): Point[] =>
      ascending
        .filter((row) => row.metrics && pick(row.metrics) != null)
        .map((row) => ({
          time: row.time,
          value: Number(pick(row.metrics as NonNullable<TimelineSnapshot['metrics']>))
        })),
    [ascending]
  );
  const cachedCount = ascending.filter((row) => row.metrics).length;

  return (
    <div style={{ padding: '4px 2px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 10 }}>
        <div style={{ fontSize: 13, color: '#cfd6e3' }}>
          {timeline?.characterName ? `${timeline.characterName} · ${rows.length} 个快照` : '历史维度'}
        </div>
        <button className="btn ghost" onClick={() => void load()} disabled={loading} style={{ marginLeft: 'auto' }}>
          {loading ? '加载中…' : '刷新'}
        </button>
      </div>
      {error && <div className="banner info" style={{ color: '#f08a8a' }}>{error}</div>}

      <div style={card}>
        <div style={{ fontSize: 12, color: '#8a8f98', marginBottom: 8 }}>
          数据来自本地 warehouse（character-mcp）；D/C 只统计非绑定，未抓仓库的快照没有该点。
        </div>
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
          <Sparkline label="非绑定神圣石 (D)" points={points((row) => row.divine)} color="#7fd6a4" unit="D" />
          <Sparkline label="非绑定混沌石 (C)" points={points((row) => row.chaos)} color="#f2c46d" unit="C" />
        </div>
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 10 }}>
          <Sparkline label="天赋点数" points={points((row) => row.passiveNodes)} color="#8fb8e0" />
          <Sparkline label="身上宝石数" points={points((row) => row.gems)} color="#c39bf0" />
        </div>
      </div>

      <div style={card}>
        <div style={chartTitle}>
          PoB 实算（缓存）
          <span style={{ ...muted, marginLeft: 8, fontWeight: 400 }}>
            {cachedCount > 0
              ? `${cachedCount} 个快照有缓存样本；每次 sync_pob_calc 会自动落库`
              : '还没有缓存样本 —— 跑一次 PoB 实算（或对话里问「算一下现在 DPS」）就会开始记录'}
          </span>
        </div>
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
          <Sparkline label="召唤 DPS" points={metricPoints((m) => m.dps)} color="#7fd6a4" />
          <Sparkline label="总 EHP" points={metricPoints((m) => m.ehp)} color="#8fb8e0" />
        </div>
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 10 }}>
          <Sparkline label="物理一击线" points={metricPoints((m) => m.physMaxHit)} color="#f2c46d" />
          <Sparkline label="生命 / 护盾" points={metricPoints((m) => (m.life ?? 0) + (m.energyShield ?? 0))} color="#e08fb8" />
        </div>
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 10 }}>
          <MultiSparkline
            title="三抗 / 混沌抗（面板值 %）"
            unit="%"
            series={[
              { label: '火', color: '#f08a8a', points: metricPoints((m) => m.fireRes) },
              { label: '冰', color: '#8fb8e0', points: metricPoints((m) => m.coldRes) },
              { label: '雷', color: '#f2c46d', points: metricPoints((m) => m.lightRes) },
              { label: '混', color: '#c39bf0', points: metricPoints((m) => m.chaosRes) }
            ]}
          />
        </div>
      </div>

      <div style={card}>
        <div style={chartTitle}>快照明细</div>
        <div style={{ overflowX: 'auto' }}>
          <table style={tableStyle}>
            <thead>
              <tr>
                <th style={thStyle}>时间</th>
                <th style={thStyle}>Lv</th>
                <th style={thStyle}>天赋</th>
                <th style={thStyle}>宝石</th>
                <th style={thStyle}>D</th>
                <th style={thStyle}>C</th>
                <th style={thStyle}>DPS</th>
                <th style={thStyle}>EHP</th>
                <th style={thStyle}>与上一快照的变化</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const delta = row.delta ?? {};
                const bits: string[] = [];
                if (delta.gearSlots && delta.gearSlots.length) bits.push(`装备 ${delta.gearSlots.join('/')}`);
                if (delta.nodes) bits.push(`天赋 ${delta.nodes > 0 ? '+' : ''}${delta.nodes}`);
                if (delta.gems) bits.push(`宝石 ${delta.gems > 0 ? '+' : ''}${delta.gems}`);
                if (delta.divine) bits.push(`D ${delta.divine > 0 ? '+' : ''}${delta.divine}`);
                if (delta.chaos) bits.push(`C ${delta.chaos > 0 ? '+' : ''}${delta.chaos}`);
                return (
                  <tr key={row.snapshotId}>
                    <td style={tdStyle}>{shortTime(row.time)}</td>
                    <td style={tdNum}>{row.level ?? '—'}</td>
                    <td style={tdNum}>{row.passiveNodes ?? '—'}</td>
                    <td style={tdNum}>{row.gems ?? '—'}</td>
                    <td style={tdNum}>{fmt(row.divine)}</td>
                    <td style={tdNum}>{fmt(row.chaos)}</td>
                    <td style={tdNum}>{fmt(row.metrics?.dps ?? null)}</td>
                    <td style={tdNum}>{fmt(row.metrics?.ehp ?? null)}</td>
                    <td style={tdStyle}>{bits.length ? bits.join('，') : '—'}</td>
                  </tr>
                );
              })}
              {rows.length === 0 && !loading && (
                <tr>
                  <td style={tdStyle} colSpan={9}>
                    仓库里还没有这个角色的快照
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {diff?.text && (
        <div style={card}>
          <div style={chartTitle}>
            最近一次变化（{diff.from ?? '?'} → {diff.to ?? '?'}）
          </div>
          <pre style={{ margin: 0, whiteSpace: 'pre-wrap', font: '12px/1.6 ui-monospace, Consolas, monospace', color: '#cfd6e3' }}>
            {diff.text}
          </pre>
        </div>
      )}
    </div>
  );
}

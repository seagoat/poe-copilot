import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PassiveTreeMapPayload, PassiveTreeNode } from '@poe-copilot/core';

export interface PassiveTreeFocus {
  id: number;
  path: number[];
  label: string;
}

interface PassiveTreeViewProps {
  map: PassiveTreeMapPayload;
  focus?: PassiveTreeFocus | null;
  height?: number;
}

interface ViewBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

const KIND_STYLE: Record<PassiveTreeNode['kind'], { r: number; fill: string; stroke: string }> = {
  normal: { r: 70, fill: '#2b3948', stroke: '#5f7391' },
  notable: { r: 112, fill: '#5a4719', stroke: '#e2b45c' },
  keystone: { r: 132, fill: '#5a2626', stroke: '#ef7b7b' },
  jewel: { r: 98, fill: '#1b4a40', stroke: '#5fd2b2' },
  mastery: { r: 88, fill: '#3d3158', stroke: '#b394f5' },
  ascendancy: { r: 88, fill: '#482741', stroke: '#e086c4' }
};

const MIN_VIEW_WIDTH = 900;

function boundsOf(nodes: PassiveTreeNode[]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of nodes) {
    if (node.x < minX) minX = node.x;
    if (node.x > maxX) maxX = node.x;
    if (node.y < minY) minY = node.y;
    if (node.y > maxY) maxY = node.y;
  }
  if (!Number.isFinite(minX)) return { minX: -1000, minY: -1000, maxX: 1000, maxY: 1000 };
  return { minX, minY, maxX, maxY };
}

function viewFromBounds(
  bounds: { minX: number; minY: number; maxX: number; maxY: number },
  padRatio: number,
  minPad: number
): ViewBox {
  const w = Math.max(bounds.maxX - bounds.minX, 1);
  const h = Math.max(bounds.maxY - bounds.minY, 1);
  const pad = Math.max(minPad, Math.max(w, h) * padRatio);
  return {
    x: bounds.minX - pad,
    y: bounds.minY - pad,
    w: w + pad * 2,
    h: h + pad * 2
  };
}

/**
 * SVG mini-map of the passive tree drawn from PoB's local tree data (via
 * character-mcp). Whole tree by default, allocated nodes orange. Drag to pan, wheel or
 * buttons to zoom; a tree-scan recommendation focuses its node (gold) and path (violet)
 * and the inset shows where in the tree that area is.
 */
export function PassiveTreeView({ map, focus, height = 420 }: PassiveTreeViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; box: ViewBox } | null>(null);
  const [box, setBox] = useState<ViewBox>(() => viewFromBounds(boundsOf(map.nodes), 0.06, 400));
  const [dragging, setDragging] = useState(false);

  const allocated = useMemo(() => new Set(map.allocated), [map.allocated]);
  const nodeById = useMemo(() => {
    const byId = new Map<number, PassiveTreeNode>();
    for (const node of map.nodes) byId.set(node.id, node);
    return byId;
  }, [map.nodes]);
  const whole = useMemo(() => viewFromBounds(boundsOf(map.nodes), 0.06, 400), [map.nodes]);
  const allocatedView = useMemo(() => {
    const nodes = map.allocated.map((id) => nodeById.get(id)).filter((n): n is PassiveTreeNode => Boolean(n));
    return nodes.length >= 5 ? viewFromBounds(boundsOf(nodes), 0.4, 1200) : whole;
  }, [map.allocated, nodeById, whole]);

  const focusIds = useMemo(() => {
    if (!focus) return new Set<number>();
    return new Set([...focus.path, focus.id]);
  }, [focus]);
  const focusView = useMemo(() => {
    if (!focus) return null;
    const nodes = [...focusIds].map((id) => nodeById.get(id)).filter((n): n is PassiveTreeNode => Boolean(n));
    return nodes.length ? viewFromBounds(boundsOf(nodes), 0.45, 900) : null;
  }, [focus, focusIds, nodeById]);

  // Focus a recommendation by zooming to its path; the user can still pan/zoom after.
  useEffect(() => {
    if (focusView) setBox(focusView);
  }, [focusView]);

  const clampBox = useCallback(
    (next: ViewBox): ViewBox => {
      const w = Math.max(next.w, MIN_VIEW_WIDTH);
      const h = Math.max(next.h, (MIN_VIEW_WIDTH * next.h) / Math.max(next.w, 1));
      const maxW = whole.w * 1.5;
      const scale = Math.min(1, maxW / w);
      const finalW = w * scale;
      const finalH = h * scale;
      // Keep at least part of the tree in view.
      const minX = whole.x - whole.w * 0.3;
      const minY = whole.y - whole.h * 0.3;
      const maxX = whole.x + whole.w * 1.3 - finalW;
      const maxY = whole.y + whole.h * 1.3 - finalH;
      return {
        x: Math.min(Math.max(next.x, minX), Math.max(minX, maxX)),
        y: Math.min(Math.max(next.y, minY), Math.max(minY, maxY)),
        w: finalW,
        h: finalH
      };
    },
    [whole]
  );

  const clientToWorld = useCallback((clientX: number, clientY: number): { x: number; y: number } | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const point = svg.createSVGPoint();
    point.x = clientX;
    point.y = clientY;
    const matrix = svg.getScreenCTM();
    if (!matrix) return null;
    const world = point.matrixTransform(matrix.inverse());
    return { x: world.x, y: world.y };
  }, []);

  const zoomAt = useCallback(
    (factor: number, anchorClient?: { x: number; y: number }) => {
      setBox((current) => {
        const anchor = anchorClient ? clientToWorld(anchorClient.x, anchorClient.y) : null;
        const cx = anchor ? anchor.x : current.x + current.w / 2;
        const cy = anchor ? anchor.y : current.y + current.h / 2;
        const w = current.w * factor;
        const h = current.h * factor;
        return clampBox({ x: cx - ((cx - current.x) * factor), y: cy - ((cy - current.y) * factor), w, h });
      });
    },
    [clampBox, clientToWorld]
  );

  // Wheel zoom needs a non-passive listener to call preventDefault.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const factor = event.deltaY > 0 ? 1.18 : 0.85;
      zoomAt(factor, { x: event.clientX, y: event.clientY });
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  const onPointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0) return;
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, box };
    setDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    const svg = svgRef.current;
    if (!drag || !svg || drag.pointerId !== event.pointerId) return;
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dx = ((event.clientX - drag.startX) / rect.width) * drag.box.w;
    const dy = ((event.clientY - drag.startY) / rect.height) * drag.box.h;
    setBox(clampBox({ x: drag.box.x - dx, y: drag.box.y - dy, w: drag.box.w, h: drag.box.h }));
  };
  const endDrag = (event: React.PointerEvent<SVGSVGElement>) => {
    if (dragRef.current && dragRef.current.pointerId === event.pointerId) {
      dragRef.current = null;
      setDragging(false);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    }
  };

  // Overview inset: a few hundred dots is enough to recognise the silhouette.
  const overviewNodes = useMemo(() => {
    const step = Math.max(1, Math.floor(map.nodes.length / 700));
    return map.nodes.filter((_, index) => index % step === 0);
  }, [map.nodes]);

  const viewWidth = Math.max(box.w, 1);
  const viewHeight = Math.max(box.h, 1);
  const zoomPercent = Math.round((whole.w / viewWidth) * 100);

  const focusLabel = useMemo(() => {
    if (!focus) return null;
    const target = nodeById.get(focus.id);
    return target ? `${focus.label || target.name}（${Math.round(zoomPercent)}%）` : focus.label;
  }, [focus, nodeById, zoomPercent]);

  // The 3.5k-5k node/edge elements are memoised: panning and zooming only changes the
  // viewBox, and re-creating 11k React elements on every pointermove made dragging lag.
  const treeContent = useMemo(
    () => (
      <>
          <g stroke="#2c3c4d" strokeWidth={26} strokeLinecap="round" opacity={0.75}>
            {map.edges.map(([a, b]) => {
              if (allocated.has(a) && allocated.has(b)) return null;
              const from = nodeById.get(a);
              const to = nodeById.get(b);
              if (!from || !to) return null;
              return <line key={`${a}-${b}`} x1={from.x} y1={from.y} x2={to.x} y2={to.y} />;
            })}
          </g>
          <g stroke="#e8a33d" strokeWidth={44} strokeLinecap="round" opacity={0.9}>
            {map.edges.map(([a, b]) => {
              if (!(allocated.has(a) && allocated.has(b))) return null;
              const from = nodeById.get(a);
              const to = nodeById.get(b);
              if (!from || !to) return null;
              return <line key={`alloc-${a}-${b}`} x1={from.x} y1={from.y} x2={to.x} y2={to.y} />;
            })}
          </g>
          {focus && focus.path.length > 1 ? (
            <polyline
              fill="none"
              stroke="#a78bfa"
              strokeWidth={26}
              strokeLinecap="round"
              strokeLinejoin="round"
              points={[...focus.path, focus.id]
                .map((id) => nodeById.get(id))
                .filter((node): node is PassiveTreeNode => Boolean(node))
                .map((node) => `${node.x},${node.y}`)
                .join(' ')}
            />
          ) : null}
          {/* Unallocated nodes: dimmed context, drawn first so allocated ones stay on top. */}
          {map.nodes.map((node) => {
            if (allocated.has(node.id) || focusIds.has(node.id)) return null;
            const style = KIND_STYLE[node.kind] ?? KIND_STYLE.normal;
            return (
              <g key={node.id} opacity={0.42}>
                <title>
                  {node.name || `节点 ${node.id}`}
                  {node.kind !== 'normal' ? ` · ${node.kind}` : ''}
                </title>
                <circle cx={node.x} cy={node.y} r={style.r * 0.8} fill={style.fill} stroke={style.stroke} strokeWidth={18} />
              </g>
            );
          })}
          {/* The character's actually allocated passives: bright orange, bigger, on top. */}
          {map.nodes.map((node) => {
            if (!allocated.has(node.id) || focusIds.has(node.id)) return null;
            const style = KIND_STYLE[node.kind] ?? KIND_STYLE.normal;
            return (
              <g key={`alloc-${node.id}`}>
                <title>{node.name || `节点 ${node.id}`}（已点）{node.kind !== 'normal' ? ` · ${node.kind}` : ''}</title>
                <circle cx={node.x} cy={node.y} r={style.r * 1.55} fill="#ffb84d" stroke="#fff2cc" strokeWidth={34} />
              </g>
            );
          })}
          {/* Focused recommendation (path nodes violet, target gold on top of everything). */}
          {[...focusIds]
            .filter((id) => !(focus && id === focus.id))
            .map((id) => {
              const node = nodeById.get(id);
              if (!node) return null;
              const style = KIND_STYLE[node.kind] ?? KIND_STYLE.normal;
              return (
                <g key={`focus-${id}`}>
                  <title>{node.name || `节点 ${id}`} · 推荐路径</title>
                  <circle cx={node.x} cy={node.y} r={style.r * 1.5} fill="#7c5cd6" stroke="#c4b5fd" strokeWidth={32} />
                </g>
              );
            })}
          {focus
            ? (() => {
                const node = nodeById.get(focus.id);
                if (!node) return null;
                const style = KIND_STYLE[node.kind] ?? KIND_STYLE.normal;
                return (
                  <g key={`focus-target-${focus.id}`}>
                    <title>{focus.label || node.name}</title>
                    <circle cx={node.x} cy={node.y} r={style.r * 2.1} fill="#f5d061" stroke="#fff3c4" strokeWidth={60} />
                  </g>
                );
              })()
            : null}
      </>
    ),
    [map.nodes, map.edges, allocated, focusIds, focus, nodeById]
  );

  return (
    <div
      ref={containerRef}
      style={{
        position: 'relative',
        marginTop: 6,
        borderRadius: 8,
        border: '1px solid rgba(255,255,255,0.08)',
        background: 'radial-gradient(circle at 50% 45%, #111a24 0%, #0a0f15 70%)',
        overflow: 'hidden',
        userSelect: 'none'
      }}
    >
      <div
        style={{
          position: 'absolute',
          top: 6,
          left: 8,
          zIndex: 2,
          display: 'flex',
          gap: 4,
          alignItems: 'center'
        }}
      >
        <button type="button" className="btn btn-xs" onClick={() => setBox(whole)}>
          全树
        </button>
        <button type="button" className="btn btn-xs" onClick={() => setBox(allocatedView)}>
          已点区域
        </button>
        <button type="button" className="btn btn-xs" onClick={() => zoomAt(0.8)}>
          ＋
        </button>
        <button type="button" className="btn btn-xs" onClick={() => zoomAt(1.25)}>
          －
        </button>
        <span className="muted" style={{ fontSize: 10.5, marginLeft: 4 }}>
          {zoomPercent}% · 拖拽平移 / 滚轮缩放
          {focusLabel ? ` · 定位：${focusLabel}` : ''}
        </span>
      </div>

      <svg
        ref={svgRef}
        viewBox={`${box.x} ${box.y} ${viewWidth} ${viewHeight}`}
        preserveAspectRatio="xMidYMid meet"
        style={{ display: 'block', width: '100%', height, cursor: dragging ? 'grabbing' : 'grab', touchAction: 'none' }}
        role="img"
        aria-label={`天赋树（已点 ${map.allocated.length} 点，缩放 ${zoomPercent}%）`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        {treeContent}

        {/* Labels: allocated notables/keystones once zoomed in, plus the focus target's name. */}
        {map.nodes
          .filter(
            (node) =>
              (allocated.has(node.id) && (node.kind === 'notable' || node.kind === 'keystone' || node.kind === 'mastery')) ||
              (focus != null && node.id === focus.id)
          )
          .map((node) => {
            const isTarget = focus != null && node.id === focus.id;
            if (!isTarget && viewWidth > whole.w * 0.5) return null;
            const fontSize = Math.max(viewWidth / 42, 40);
            return (
              <text
                key={`label-${node.id}`}
                x={node.x}
                y={node.y - (KIND_STYLE[node.kind] ?? KIND_STYLE.normal).r * 2.4}
                textAnchor="middle"
                fill={isTarget ? '#fff3c4' : '#ffd894'}
                stroke="#0a0f15"
                strokeWidth={fontSize / 5}
                paintOrder="stroke"
                style={{ fontSize, fontWeight: 600, pointerEvents: 'none' }}
              >
                {isTarget && focus ? focus.label || node.name : node.name}
              </text>
            );
          })}
      </svg>

      <div
        style={{
          position: 'absolute',
          right: 8,
          bottom: 8,
          width: 148,
          height: 116,
          border: '1px solid rgba(255,255,255,0.16)',
          borderRadius: 6,
          background: 'rgba(8,12,17,0.85)',
          overflow: 'hidden',
          pointerEvents: 'none'
        }}
      >
        <svg viewBox={`${whole.x} ${whole.y} ${whole.w} ${whole.h}`} preserveAspectRatio="xMidYMid meet" style={{ width: '100%', height: '100%' }}>
          {overviewNodes.map((node) => (
            <circle
              key={node.id}
              cx={node.x}
              cy={node.y}
              r={90}
              fill={allocated.has(node.id) ? '#e8a33d' : '#3d4e63'}
            />
          ))}
          <rect
            x={box.x}
            y={box.y}
            width={viewWidth}
            height={viewHeight}
            fill="rgba(245,208,97,0.10)"
            stroke="#f5d061"
            strokeWidth={120}
          />
        </svg>
      </div>

      <div
        style={{
          position: 'absolute',
          left: 8,
          bottom: 6,
          display: 'flex',
          gap: 10,
          fontSize: 10.5,
          color: '#8b97a6',
          pointerEvents: 'none'
        }}
      >
        <span>
          <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: '#e8a33d', marginRight: 4 }} />
          已点
        </span>
        <span>
          <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: '#7c5cd6', marginRight: 4 }} />
          推荐路径
        </span>
        <span>
          <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: '#f5d061', marginRight: 4 }} />
          推荐节点
        </span>
      </div>
    </div>
  );
}

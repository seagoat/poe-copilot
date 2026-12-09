import React, { useMemo } from 'react';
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

interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const KIND_STYLE: Record<PassiveTreeNode['kind'], { r: number; fill: string; stroke: string }> = {
  normal: { r: 70, fill: '#2b3948', stroke: '#5f7391' },
  notable: { r: 112, fill: '#5a4719', stroke: '#e2b45c' },
  keystone: { r: 132, fill: '#5a2626', stroke: '#ef7b7b' },
  jewel: { r: 98, fill: '#1b4a40', stroke: '#5fd2b2' },
  mastery: { r: 88, fill: '#3d3158', stroke: '#b394f5' },
  ascendancy: { r: 88, fill: '#482741', stroke: '#e086c4' }
};

function boundsOf(nodes: PassiveTreeNode[]): Box {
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

function padBox(box: Box, padRatio: number, minPad: number): Box {
  const width = Math.max(box.maxX - box.minX, 1);
  const height = Math.max(box.maxY - box.minY, 1);
  const pad = Math.max(minPad, Math.max(width, height) * padRatio);
  return { minX: box.minX - pad, minY: box.minY - pad, maxX: box.maxX + pad, maxY: box.maxY + pad };
}

/**
 * SVG mini-map of the passive tree, drawn from PoB's local tree data (via
 * character-mcp). The allocated nodes are always visible; a tree-scan suggestion can
 * be focused, which zooms to its path and paints the path violet so the node is easy
 * to find in game.
 */
export function PassiveTreeView({ map, focus, height = 360 }: PassiveTreeViewProps) {
  const view = useMemo(() => {
    const nodeById = new Map<number, PassiveTreeNode>();
    for (const node of map.nodes) nodeById.set(node.id, node);
    const allocated = new Set(map.allocated);
    const focusIds = new Set<number>();
    let box: Box;
    if (focus) {
      const ids = [...focus.path, focus.id].filter((id) => nodeById.has(id));
      for (const id of ids) focusIds.add(id);
      const nodes = ids.map((id) => nodeById.get(id)!);
      box = padBox(nodes.length ? boundsOf(nodes) : boundsOf(map.nodes), 0.45, 900);
    } else {
      const allocatedNodes = [...allocated]
        .map((id) => nodeById.get(id))
        .filter((node): node is PassiveTreeNode => Boolean(node));
      box = padBox(allocatedNodes.length >= 5 ? boundsOf(allocatedNodes) : boundsOf(map.nodes), 0.28, 1400);
    }
    // Only materialise what is (almost) visible: a full PoE2 tree is 5k nodes.
    const marginX = (box.maxX - box.minX) * 0.08;
    const marginY = (box.maxY - box.minY) * 0.08;
    const visible = new Set<number>();
    const nodes = [];
    for (const node of map.nodes) {
      if (node.x < box.minX - marginX || node.x > box.maxX + marginX) continue;
      if (node.y < box.minY - marginY || node.y > box.maxY + marginY) continue;
      visible.add(node.id);
      nodes.push(node);
    }
    const edges = map.edges.filter(([a, b]) => visible.has(a) && visible.has(b));
    return { box, nodes, edges, allocated, focusIds, nodeById };
  }, [map, focus]);

  const width = Math.max(view.box.maxX - view.box.minX, 1);
  const heightUnits = Math.max(view.box.maxY - view.box.minY, 1);

  return (
    <div
      style={{
        position: 'relative',
        marginTop: 6,
        borderRadius: 8,
        border: '1px solid rgba(255,255,255,0.08)',
        background: 'radial-gradient(circle at 50% 45%, #111a24 0%, #0a0f15 70%)',
        overflow: 'hidden'
      }}
    >
      <svg
        viewBox={`${view.box.minX} ${view.box.minY} ${width} ${heightUnits}`}
        preserveAspectRatio="xMidYMid meet"
        style={{ display: 'block', width: '100%', height }}
        role="img"
        aria-label={`天赋树（${view.nodes.length} 节点可见）`}
      >
        <g stroke="#33465c" strokeWidth={30} strokeLinecap="round">
          {view.edges.map(([a, b]) => {
            const from = view.nodeById.get(a);
            const to = view.nodeById.get(b);
            if (!from || !to) return null;
            return <line key={`${a}-${b}`} x1={from.x} y1={from.y} x2={to.x} y2={to.y} />;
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
              .map((id) => view.nodeById.get(id))
              .filter((node): node is PassiveTreeNode => Boolean(node))
              .map((node) => `${node.x},${node.y}`)
              .join(' ')}
          />
        ) : null}
        {view.nodes.map((node) => {
          const style = KIND_STYLE[node.kind] ?? KIND_STYLE.normal;
          const isAllocated = view.allocated.has(node.id);
          const isFocus = view.focusIds.has(node.id);
          const isTarget = focus != null && node.id === focus.id;
          return (
            <g key={node.id}>
              <title>
                {node.name || `节点 ${node.id}`}
                {isAllocated ? '（已点）' : ''}
                {node.kind !== 'normal' ? ` · ${node.kind}` : ''}
              </title>
              <circle
                cx={node.x}
                cy={node.y}
                r={style.r * (isTarget ? 1.6 : 1)}
                fill={isFocus ? (isTarget ? '#f5d061' : '#7c5cd6') : isAllocated ? '#e8a33d' : style.fill}
                stroke={isTarget ? '#fff3c4' : isFocus ? '#c4b5fd' : isAllocated ? '#f7d9a8' : style.stroke}
                strokeWidth={isTarget ? 46 : 24}
              />
            </g>
          );
        })}
      </svg>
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
        <span>{focus ? '上图为推荐点所在区域' : '上图为当前已点区域'}</span>
      </div>
    </div>
  );
}

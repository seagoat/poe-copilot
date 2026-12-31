import React, { useMemo, useState } from 'react';
import type {
  AppraisalResult,
  GameId,
  ItemAnnotation,
  ItemEvalStatus,
  StashLayoutItem,
  StashLayoutPayload,
  TradeQueryHint
} from '@poe-copilot/core';
import { formatShortPrice } from './formatPrice';

export interface LayoutViewProps {
  game: GameId;
  goalId: string;
  layout: StashLayoutPayload | null;
  loading: boolean;
  annotations: Record<string, ItemAnnotation>;
  appraisals: Record<string, AppraisalResult>;
  appraisingKey: string | null;
  appraisingSeconds: number;
  canMessage: boolean;
  canUpdateContext: boolean;
  onSelectTab: (tabIndex: number) => void;
  onReloadLayout: () => void;
  /** PoE2 专属：主动触发实时屏幕扫描（current=单页+背包, all_pages=自动翻页全量普通页） */
  onScanPoe2?: (mode: 'current' | 'all_pages') => void;
  poe2ScanBusy?: 'current' | 'all_pages' | null;
  onAnnotate: (input: {
    itemKey: string;
    status: ItemEvalStatus;
    reason?: string;
    price?: number;
    currency?: string;
  }) => Promise<void>;
  onAppraise: (itemKey: string, slot?: string | null, selection?: 'lift' | 'probe') => Promise<void>;
  onSearchTrade: (hint: Partial<TradeQueryHint>) => void;
  onAttachContext: (label: string, text: string) => void;
  onSendMessage: (text: string) => void;
  /** 受控选中：外部点列表时高亮网格里的同一件物品 */
  selectedItemKey?: string | null;
  onSelectItem?: (item: StashLayoutItem | null) => void;
}

function stripSuperior(text: string): string {
  return text.replace(/^(?:精良的|裂隙的|腐化的|异常的|分歧的|魅影的)\s*/u, '').trim();
}

function extractMagicFlaskBase(typeLine: string): string {
  const cleaned = stripSuperior(typeLine);
  // PoE1/PoE2 CN magic flasks & charms: "鞭笞的犰狳之石英药剂" -> "石英药剂", "泛滥的 充足之 浸润咒符" -> "浸润咒符"
  const byZhi = cleaned.match(/之\s*([^\s之]+(?:药剂|咒符))$/u);
  if (byZhi) return byZhi[1].trim();
  const byDe = cleaned.match(/的\s*([^\s的]+(?:药剂|咒符))$/u);
  if (byDe) return byDe[1].trim();
  return cleaned;
}

function buildTradeHintForItem(item: StashLayoutItem, game: GameId): Partial<TradeQueryHint> {
  const rarity = item.rarity.toLowerCase();
  const cleanType = stripSuperior(item.typeLine || item.name);

  if (rarity === 'unique') {
    return {
      game,
      name: item.name || undefined,
      type: cleanType || undefined,
      rarity: 'unique',
      status: 'securable',
      limit: 10
    };
  }

  if (rarity === 'magic') {
    if (/(?:药剂|咒符)$/u.test(cleanType)) {
      return {
        game,
        type: extractMagicFlaskBase(cleanType),
        rarity: 'magic',
        status: 'securable',
        limit: 10
      };
    }
    return {
      game,
      term: cleanType,
      rarity: 'magic',
      status: 'securable',
      limit: 10
    };
  }

  if (rarity === 'rare') {
    return {
      game,
      type: cleanType,
      rarity: 'rare',
      ilvl: item.ilvl && item.ilvl >= 82 ? { min: Math.min(item.ilvl, 84) } : undefined,
      status: 'securable',
      limit: 10
    };
  }

  if (rarity === 'normal') {
    return {
      game,
      type: cleanType,
      ilvl: item.ilvl && item.ilvl >= 82 ? { min: item.ilvl } : undefined,
      status: 'securable',
      limit: 10
    };
  }

  // gem, divinationcard, currency (including frameType=5 itemized spectres), viscera, etc.
  return {
    game,
    type: cleanType || undefined,
    term: cleanType ? undefined : item.name || undefined,
    status: 'securable',
    limit: 10
  };
}

type SubSurface = 'stash' | 'inventory' | 'equipment';
type StatusFilter = 'all' | ItemEvalStatus;
type ViewMode = 'overlay' | 'heatmap';
type BrushMode = 'inspect' | ItemEvalStatus;

const STATUS_META: Record<
  ItemEvalStatus,
  { label: string; symbol: string; badgeClass: string }
> = {
  high_price: { label: '高价格', symbol: '$', badgeClass: 'badge-magenta' },
  useful: { label: '有用', symbol: '★', badgeClass: 'badge-green' },
  useless: { label: '可清仓', symbol: '✕', badgeClass: 'badge-muted' },
  unevaluated: { label: '未评估', symbol: '?', badgeClass: 'badge-info' }
};

const SLOT_LABELS: Record<string, string> = {
  Weapon: '主手',
  Offhand: '副手',
  Weapon2: '切武主手',
  Offhand2: '切武副手',
  Helm: '头盔',
  BodyArmour: '胸甲',
  Gloves: '手套',
  Boots: '鞋子',
  Belt: '腰带',
  Amulet: '项链',
  Ring: '左戒',
  Ring2: '右戒',
  Flask: '药剂'
};

// Classic PoE 1:1 Paperdoll proportions on a 10-col x 6-row grid
const PAPERDOLL_SLOTS: Array<{
  slot: string;
  col: number;
  row: number;
  w: number;
  h: number;
}> = [
  { slot: 'Weapon', col: 1, row: 1, w: 2, h: 4 },
  { slot: 'Helm', col: 5, row: 1, w: 2, h: 2 },
  { slot: 'Amulet', col: 7, row: 2, w: 1, h: 1 },
  { slot: 'Offhand', col: 9, row: 1, w: 2, h: 4 },
  { slot: 'Ring', col: 4, row: 4, w: 1, h: 1 },
  { slot: 'BodyArmour', col: 5, row: 3, w: 2, h: 3 },
  { slot: 'Ring2', col: 7, row: 4, w: 1, h: 1 },
  { slot: 'Gloves', col: 2, row: 5, w: 2, h: 2 },
  { slot: 'Belt', col: 5, row: 6, w: 2, h: 1 },
  { slot: 'Boots', col: 8, row: 5, w: 2, h: 2 }
];

function resolveEffectiveStatus(ann: ItemAnnotation | null | undefined): ItemEvalStatus {
  if (!ann) return 'unevaluated';
  if (ann.status === 'unevaluated' && ann.market?.price != null) {
    const cur = (ann.market.currency ?? '').toLowerCase();
    const p = ann.market.price;
    if (ann.market.snipe) return 'high_price';
    if (cur.includes('divine') || cur.includes('mirror') || cur.includes('神圣')) return p >= 1 ? 'high_price' : 'useful';
    if (cur.includes('chaos') || cur.includes('混沌')) return p >= 30 ? 'high_price' : p >= 15 ? 'useful' : 'useless';
    return 'useful';
  }
  return ann.status;
}

function getItemStatus(item: StashLayoutItem, annotations: Record<string, ItemAnnotation>): ItemEvalStatus {
  return resolveEffectiveStatus(annotations[item.itemKey] ?? item.annotation);
}

function getItemAnnotation(item: StashLayoutItem, annotations: Record<string, ItemAnnotation>): ItemAnnotation | null {
  return annotations[item.itemKey] ?? item.annotation ?? null;
}

function rarityClass(rarity: string): string {
  const r = rarity.toLowerCase();
  if (['unique', 'rare', 'magic', 'gem', 'currency', 'divinationcard', 'normal'].includes(r)) {
    return r === 'divinationcard' ? 'divination' : r;
  }
  return 'normal';
}

function buildTileTooltip(item: StashLayoutItem, ann: ItemAnnotation | null): string {
  const status = resolveEffectiveStatus(ann);
  const meta = STATUS_META[status];
  const shortPrice = formatShortPrice(ann?.market ?? null);
  const statusLine = `【${meta.symbol} ${meta.label}${shortPrice ? ` · ${shortPrice}` : ''}${ann?.build?.reason ? ` · ${ann.build.reason}` : ''}】`;
  return [
    statusLine,
    `${item.name ? `${item.name} · ` : ''}${item.typeLine}`,
    item.locationText,
    item.modsText.slice(0, 4).join('\n')
  ]
    .filter(Boolean)
    .join('\n');
}

export function LayoutView(props: LayoutViewProps) {
  const {
    game,
    layout,
    loading,
    annotations,
    appraisals,
    appraisingKey,
    appraisingSeconds,
    canMessage,
    canUpdateContext,
    onSelectTab,
    onReloadLayout,
    onScanPoe2,
    poe2ScanBusy,
    onAnnotate,
    onAppraise,
    onSearchTrade,
    onAttachContext,
    onSendMessage
  } = props;

  const [surface, setSurface] = useState<SubSurface>('stash');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [viewMode, setViewMode] = useState<ViewMode>('overlay');
  const [brush, setBrush] = useState<BrushMode>('inspect');
  const [showUnevalCorner, setShowUnevalCorner] = useState(true);
  const [search, setSearch] = useState('');
  const [compactSpecial, setCompactSpecial] = useState(true);
  const [internalSelected, setInternalSelected] = useState<StashLayoutItem | null>(null);
  const [reasonDraft, setReasonDraft] = useState('');
  const [savingTag, setSavingTag] = useState(false);

  // 选中状态可以受控（左右分栏联动）：外部传 selectedItemKey 时以外部为准，
  // 否则退回组件内部状态（独立使用 LayoutView 的场景）。
  const selected = useMemo<StashLayoutItem | null>(() => {
    if (props.selectedItemKey === undefined) return internalSelected;
    if (!props.selectedItemKey) return null;
    const pool = [
      ...(layout?.equipment ?? []),
      ...(layout?.inventory.items ?? []),
      ...(layout?.activeTab?.items ?? [])
    ];
    return pool.find((item) => item.itemKey === props.selectedItemKey) ?? null;
  }, [props.selectedItemKey, internalSelected, layout]);

  const selectItem = (item: StashLayoutItem | null) => {
    setInternalSelected(item);
    props.onSelectItem?.(item);
  };

  // PoE2 现在也有实时读取的仓库页/背包（PoE2ItemReader），只有没读到仓库页时才回退到人物装备。
  const effectiveSurface: SubSurface =
    game === 'poe2' && surface === 'stash' && layout && !layout.activeTab ? 'equipment' : surface;

  const currentItems = useMemo<StashLayoutItem[]>(() => {
    if (!layout) return [];
    if (effectiveSurface === 'stash') return layout.activeTab?.items ?? [];
    if (effectiveSurface === 'inventory') return layout.inventory.items;
    return layout.equipment;
  }, [layout, effectiveSurface]);

  const statusCounts = useMemo(() => {
    const counts = { all: currentItems.length, high_price: 0, useful: 0, useless: 0, unevaluated: 0 };
    for (const item of currentItems) {
      counts[getItemStatus(item, annotations)] += 1;
    }
    return counts;
  }, [currentItems, annotations]);

  const normalizedSearch = search.trim().toLowerCase();

  const isHighlighted = (item: StashLayoutItem): boolean => {
    const st = getItemStatus(item, annotations);
    if (statusFilter !== 'all' && st !== statusFilter) return false;
    if (!normalizedSearch) return true;
    const ann = getItemAnnotation(item, annotations);
    const hay = [
      item.name,
      item.typeLine,
      item.locationText,
      item.slot ?? '',
      ann?.build?.reason ?? '',
      ann?.market?.label ?? '',
      ...item.modsText
    ]
      .join(' ')
      .toLowerCase();
    return hay.includes(normalizedSearch);
  };

  const highlightedCount = useMemo(
    () => currentItems.filter((item) => isHighlighted(item)).length,
    [currentItems, annotations, statusFilter, normalizedSearch]
  );
  const hasActiveFilter = Boolean(normalizedSearch) || statusFilter !== 'all';

  const handleTileClick = async (item: StashLayoutItem) => {
    // Quick-paint brush mode: one click stamps status directly without opening details!
    if (brush !== 'inspect') {
      const existing = getItemAnnotation(item, annotations);
      await onAnnotate({
        itemKey: item.itemKey,
        status: brush,
        reason: existing?.build?.reason || undefined
      });
      if (selected?.itemKey === item.itemKey) {
        setReasonDraft(existing?.build?.reason ?? '');
      }
      return;
    }
    selectItem(item);
    const ann = getItemAnnotation(item, annotations);
    setReasonDraft(ann?.build?.reason ?? '');
  };

  const handleApplyStatus = async (status: ItemEvalStatus) => {
    if (!selected) return;
    setSavingTag(true);
    try {
      await onAnnotate({
        itemKey: selected.itemKey,
        status,
        reason: reasonDraft.trim() || undefined
      });
    } finally {
      setSavingTag(false);
    }
  };

  /**
   * 4-Corner Visual Architecture (non-colliding with PoE rarity colors):
   * - Top-Right: Evaluation Status Symbol ($ magenta / ★ emerald / ✕ strike / ? ice-blue)
   * - Top-Left:  Market Price Pill (e.g. 3D / 80c) whenever appraised/priced
   * - Bottom-Left: Note dot (✎) when a custom build reason exists (non-paperdoll)
   * - Bottom-Right: Stack size (standard PoE position)
   */
  const renderTileInner = (item: StashLayoutItem, isQuad = false, isPaperdoll = false) => {
    const ann = getItemAnnotation(item, annotations);
    const status = getItemStatus(item, annotations);
    const shortPrice = formatShortPrice(ann?.market ?? null);
    const meta = STATUS_META[status];
    const hasReason = Boolean(ann?.build?.reason && ann.build.reason.trim().length > 0);
    const showCornerSymbol = status !== 'unevaluated' || (showUnevalCorner && !shortPrice);

    return (
      <>
        {item.icon ? (
          <img
            src={item.icon}
            alt={item.name || item.typeLine}
            loading="lazy"
            onError={(e) => {
              e.currentTarget.style.display = 'none';
            }}
          />
        ) : (
          <span className="tile-ph">{(item.name || item.typeLine || '?').slice(0, 3)}</span>
        )}

        {/* Useless diagonal strike overlay */}
        {status === 'useless' && <span className="tile-useless-slash" aria-hidden="true" />}

        {/* Top-Right: High-contrast evaluation status symbol */}
        {showCornerSymbol && (
          <span
            className={`corner-tr status-sym-${status} ${isQuad ? 'quad-sym' : ''}`}
            aria-label={meta.label}
          >
            {meta.symbol}
          </span>
        )}

        {/* Top-Left: Reason indicator when custom build note exists */}
        {hasReason && !isQuad && (
          <span className="corner-note" title={ann?.build?.reason}>
            ✎
          </span>
        )}

        {/* Bottom strip: Full-width compact price pill (fits 48c / 3D / 437c cleanly even on 1x1!) */}
        {shortPrice && !isQuad && !isPaperdoll && (
          <span className={`tile-price-bar ${status === 'high_price' ? 'price-hot' : ''}`}>
            {shortPrice}
          </span>
        )}
        {shortPrice && isPaperdoll && (
          <span className={`corner-tl ${status === 'high_price' ? 'price-hot' : ''}`}>
            {shortPrice}
          </span>
        )}

        {/* Bottom-Right: Stack size (shifted above price bar if both exist) */}
        {item.stackSize > 1 && (
          <span className={`tile-stack ${shortPrice && !isQuad ? 'above-price' : ''}`}>
            {item.stackSize}
          </span>
        )}
      </>
    );
  };

  if (loading && !layout) {
    return (
      <div className="card">
        <strong>正在加载 1:1 真实布局坐标...</strong>
        <div className="muted">从 `poe-character-mcp` 读取精确 `x/y/w/h` 与图标并叠加四态评估角标</div>
      </div>
    );
  }

  if (!layout) {
    return (
      <div className="card">
        <strong>暂未加载布局数据</strong>
        <button className="btn btn-primary btn-xs" onClick={onReloadLayout}>
          加载 1:1 布局
        </button>
      </div>
    );
  }

  const activeTab = layout.activeTab;
  const isSpecialTab = activeTab?.layoutType === 'special';
  const gridCols = isSpecialTab ? activeTab.bounds.cols : (activeTab?.cols ?? 12);
  const gridRows = isSpecialTab ? activeTab.bounds.rows : (activeTab?.rows ?? 12);
  const cellSize = effectiveSurface === 'stash'
    ? activeTab?.quad
      ? 18
      : isSpecialTab
        ? 22
        : 28
    : 28;

  const selectedAnn = selected ? getItemAnnotation(selected, annotations) : null;
  const selectedStatus = selected ? getItemStatus(selected, annotations) : 'unevaluated';
  const selectedAppraisal = selected ? appraisals[selected.itemKey] : null;

  const eqBySlot = new Map<string, StashLayoutItem>();
  const flasks: StashLayoutItem[] = [];
  const secondaryWeapons: StashLayoutItem[] = [];
  for (const eq of layout.equipment) {
    if (eq.slot === 'Flask') {
      flasks.push(eq);
    } else if (eq.slot === 'Weapon2' || eq.slot === 'Offhand2') {
      secondaryWeapons.push(eq);
    } else if (eq.slot && !eqBySlot.has(eq.slot)) {
      eqBySlot.set(eq.slot, eq);
    }
  }

  const modeClass = viewMode === 'heatmap' ? 'mode-heatmap' : 'mode-overlay';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {/* Controls Card */}
      <div className="card">
        <div className="card-header">
          <div className="actions-row">
            <button
              className={`btn btn-xs ${effectiveSurface === 'stash' ? 'btn-primary' : ''}`}
              onClick={() => setSurface('stash')}
              title={
                game === 'poe2'
                  ? 'PoE2 多页实时仓本地缓存（支持左侧切页与跨页搜索）'
                  : '角色仓库页'
              }
            >
              仓库 ({layout.counts.stashItems})
            </button>
            <button
              className={`btn btn-xs ${effectiveSurface === 'inventory' ? 'btn-primary' : ''}`}
              onClick={() => setSurface('inventory')}
            >
              背包 12×5 ({layout.counts.inventoryItems})
            </button>
            <button
              className={`btn btn-xs ${effectiveSurface === 'equipment' ? 'btn-primary' : ''}`}
              onClick={() => setSurface('equipment')}
            >
              人物装备 ({layout.counts.equipment})
            </button>
          </div>
          <div className="actions-row">
            {game === 'poe2' && onScanPoe2 && (
              <>
                <button
                  type="button"
                  className="btn btn-xs"
                  disabled={loading || Boolean(poe2ScanBusy)}
                  onClick={() => onScanPoe2('current')}
                  title="实时屏幕读取游戏当前打开的仓库页 + 12×5 背包（约 10–15 秒，需游戏在前台且勿移动鼠标）"
                >
                  {poe2ScanBusy === 'current' ? '读取中...' : '📷 读当前页'}
                </button>
                <button
                  type="button"
                  className="btn btn-xs btn-primary"
                  disabled={loading || Boolean(poe2ScanBusy)}
                  onClick={() => onScanPoe2('all_pages')}
                  title="自动翻页读取全部普通 12×12 仓库页并写入本地多页缓存（键鼠/手柄双模式自动适配，约 30–60 秒）"
                >
                  {poe2ScanBusy === 'all_pages' ? '全量扫描中...' : '📚 全量扫多页'}
                </button>
              </>
            )}
            <button
              className={`btn btn-xs ${viewMode === 'heatmap' ? 'btn-primary' : ''}`}
              onClick={() => setViewMode((m) => (m === 'overlay' ? 'heatmap' : 'overlay'))}
              title="切换纯状态热力图，屏蔽稀有度颜色干扰"
            >
              {viewMode === 'heatmap' ? '🔥 热力图开' : '热力图'}
            </button>
            <button
              className={`btn btn-xs ${showUnevalCorner ? 'btn-primary' : ''}`}
              onClick={() => setShowUnevalCorner((v) => !v)}
              title="控制未评估物品右上角是否显示 ? 角标"
            >
              {showUnevalCorner ? '? 标显' : '? 标隐'}
            </button>
            <button
              className="btn btn-xs"
              disabled={loading || Boolean(poe2ScanBusy)}
              onClick={onReloadLayout}
              title={game === 'poe2' ? '重新读取本地多页缓存（不抢鼠标）' : '重新加载布局'}
            >
              {loading && !poe2ScanBusy ? '...' : '刷新'}
            </button>
          </div>
        </div>

        {game === 'poe2' && poe2ScanBusy && (
          <div className="banner info" style={{ marginTop: 6 }}>
            {poe2ScanBusy === 'all_pages'
              ? '⏳ 正在自动翻页扫描 PoE2 全部普通仓库页（约 30–60 秒），请保持游戏窗口前台且暂时勿动鼠标...'
              : '⏳ 正在实时读取 PoE2 当前仓库页与 12×5 背包（约 10–15 秒），请保持游戏窗口前台且暂时勿动鼠标...'}
          </div>
        )}

        {/* 4-State Filter & Symbol Legend */}
        <div className="form-row" style={{ alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 160 }}>
            <input
              className="input"
              style={{
                flex: 1,
                minWidth: 110,
                ...(normalizedSearch
                  ? { borderColor: '#d97706', background: 'rgba(217, 119, 6, 0.12)', fontWeight: 600 }
                  : {})
              }}
              placeholder="搜名称 / 词缀 / 备注..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && search) setSearch('');
              }}
            />
            {hasActiveFilter && (
              <>
                <span
                  className="badge badge-yellow"
                  style={{ whiteSpace: 'nowrap' }}
                  title="当前处于筛选高亮状态，未命中项已压暗"
                >
                  筛选中 {highlightedCount}/{currentItems.length}
                </span>
                <button
                  type="button"
                  className="btn btn-xs"
                  style={{ whiteSpace: 'nowrap', borderColor: '#d97706', color: '#b45309' }}
                  onClick={() => {
                    setSearch('');
                    setStatusFilter('all');
                  }}
                >
                  ✕ 清除
                </button>
              </>
            )}
          </div>
          <div className="chips">
            <button
              type="button"
              className={`chip ${statusFilter === 'all' ? 'chip-active' : ''}`}
              onClick={() => setStatusFilter('all')}
            >
              全部 {statusCounts.all}
            </button>
            <button
              type="button"
              className={`chip chip-magenta ${statusFilter === 'high_price' ? 'chip-active' : ''}`}
              onClick={() => setStatusFilter('high_price')}
            >
              <span className="legend-dot sym-high_price">$</span> 高价 {statusCounts.high_price}
            </button>
            <button
              type="button"
              className={`chip chip-green ${statusFilter === 'useful' ? 'chip-active' : ''}`}
              onClick={() => setStatusFilter('useful')}
            >
              <span className="legend-dot sym-useful">★</span> 有用 {statusCounts.useful}
            </button>
            <button
              type="button"
              className={`chip chip-muted ${statusFilter === 'useless' ? 'chip-active' : ''}`}
              onClick={() => setStatusFilter('useless')}
            >
              <span className="legend-dot sym-useless">✕</span> 可清 {statusCounts.useless}
            </button>
            <button
              type="button"
              className={`chip ${statusFilter === 'unevaluated' ? 'chip-active' : ''}`}
              onClick={() => setStatusFilter('unevaluated')}
            >
              <span className="legend-dot sym-unevaluated">?</span> 未评 {statusCounts.unevaluated}
            </button>
          </div>
        </div>

        {/* Quick-Paint Brush Bar */}
        <div className="brush-bar">
          <span className="muted" style={{ fontSize: 11 }}>点击模式：</span>
          <button
            type="button"
            className={`btn btn-xs ${brush === 'inspect' ? 'btn-primary' : ''}`}
            onClick={() => setBrush('inspect')}
          >
            查详情
          </button>
          <button
            type="button"
            className={`btn btn-xs ${brush === 'high_price' ? 'btn-magenta' : ''}`}
            onClick={() => setBrush(brush === 'high_price' ? 'inspect' : 'high_price')}
          >
            🖌 刷高价($)
          </button>
          <button
            type="button"
            className={`btn btn-xs ${brush === 'useful' ? 'btn-emerald' : ''}`}
            onClick={() => setBrush(brush === 'useful' ? 'inspect' : 'useful')}
          >
            🖌 刷有用(★)
          </button>
          <button
            type="button"
            className={`btn btn-xs ${brush === 'useless' ? 'btn-primary' : ''}`}
            onClick={() => setBrush(brush === 'useless' ? 'inspect' : 'useless')}
          >
            🖌 刷可清(✕)
          </button>
          <button
            type="button"
            className={`btn btn-xs ${brush === 'unevaluated' ? 'btn-primary' : ''}`}
            onClick={() => setBrush(brush === 'unevaluated' ? 'inspect' : 'unevaluated')}
          >
            🖌 复位(?)
          </button>
        </div>

        {/* Stash Tab Bar */}
        {effectiveSurface === 'stash' && layout.tabsMeta.length > 0 && (
          <div className="stash-tabs">
            {layout.tabsMeta.map((tab) => {
              const isAct = activeTab?.index === tab.index;
              return (
                <button
                  key={tab.index}
                  className={`stash-tab-btn ${isAct ? 'active' : ''}`}
                  onClick={() => onSelectTab(tab.index)}
                  title={`${tab.name ?? `页 ${tab.index + 1}`} (${tab.type ?? 'NormalStash'})`}
                >
                  <span
                    className="stash-dot"
                    style={{ background: tab.colourHex ?? '#64748b' }}
                  />
                  <span>{tab.name ?? `#${tab.index + 1}`}</span>
                  <span className="muted" style={{ fontSize: 10 }}>
                    {tab.itemCount}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* SURFACE 1: STASH 1:1 GRID */}
      {effectiveSurface === 'stash' && activeTab && (
        <div className={`card ${modeClass}`}>
          <div className="card-header">
            <div className="section-title">
              <span>
                仓库页「{activeTab.name ?? `#${activeTab.index + 1}`}」·{' '}
                {activeTab.layoutType === 'special'
                  ? `特殊布局 (${activeTab.type})`
                  : activeTab.quad
                    ? '24×24 四倍仓'
                    : '12×12 标准仓'}{' '}
                · {activeTab.itemCount} 件
              </span>
            </div>
            {isSpecialTab && (
              <button
                className="btn btn-xs"
                onClick={() => setCompactSpecial((v) => !v)}
              >
                {compactSpecial ? '切原始坐标网格' : '切紧凑格位视图'}
              </button>
            )}
          </div>

          {isSpecialTab && compactSpecial ? (
            <div className="special-compact-grid">
              {activeTab.items.map((item) => {
                const ann = getItemAnnotation(item, annotations);
                const st = resolveEffectiveStatus(ann);
                const hit = isHighlighted(item);
                const isSel = selected?.itemKey === item.itemKey;
                return (
                  <button
                    key={item.itemKey}
                    className={`poe-tile rarity-${rarityClass(item.rarity)} eval-state-${st} ${isSel ? 'selected' : ''} ${!hit ? 'dimmed' : ''}`}
                    style={{ width: Math.min(item.w, 2) * 34, height: Math.min(item.h, 2) * 34 }}
                    title={buildTileTooltip(item, ann)}
                    onClick={() => void handleTileClick(item)}
                  >
                    {renderTileInner(item, false, false)}
                  </button>
                );
              })}
              {activeTab.items.length === 0 && <div className="muted">该仓库页为空。</div>}
            </div>
          ) : (
            <div className="grid-scroll">
              <div className="grid-ruler-top" style={{ paddingLeft: 22 }}>
                {Array.from({ length: gridCols }, (_, i) => (
                  <span key={i} style={{ width: cellSize }}>
                    {i + 1}
                  </span>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 2 }}>
                <div className="grid-ruler-left">
                  {Array.from({ length: gridRows }, (_, i) => (
                    <span key={i} style={{ height: cellSize }}>
                      {i + 1}
                    </span>
                  ))}
                </div>
                <div
                  className="poe-grid"
                  style={{
                    gridTemplateColumns: `repeat(${gridCols}, ${cellSize}px)`,
                    gridTemplateRows: `repeat(${gridRows}, ${cellSize}px)`,
                    width: gridCols * cellSize + (gridCols - 1) * 2,
                    height: gridRows * cellSize + (gridRows - 1) * 2
                  }}
                >
                  {Array.from({ length: gridRows * gridCols }, (_, idx) => (
                    <div key={idx} className="poe-cell" />
                  ))}
                  <div
                    className="poe-grid-overlay"
                    style={{
                      gridTemplateColumns: `repeat(${gridCols}, ${cellSize}px)`,
                      gridTemplateRows: `repeat(${gridRows}, ${cellSize}px)`
                    }}
                  >
                    {activeTab.items.map((item) => {
                      const ann = getItemAnnotation(item, annotations);
                      const st = resolveEffectiveStatus(ann);
                      const hit = isHighlighted(item);
                      const isSel = selected?.itemKey === item.itemKey;
                      return (
                        <button
                          key={item.itemKey}
                          className={`poe-tile rarity-${rarityClass(item.rarity)} eval-state-${st} ${isSel ? 'selected' : ''} ${!hit ? 'dimmed' : ''}`}
                          style={{
                            gridColumn: `${item.x + 1} / span ${item.w}`,
                            gridRow: `${item.y + 1} / span ${item.h}`
                          }}
                          title={buildTileTooltip(item, ann)}
                          onClick={() => void handleTileClick(item)}
                        >
                          {renderTileInner(item, activeTab.quad, false)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* SURFACE 2: 12x5 BAG 1:1 GRID */}
      {effectiveSurface === 'inventory' && (
        <div className={`card ${modeClass}`}>
          <div className="section-title">
            <span>
              角色背包 {layout.inventory.cols}×{layout.inventory.rows} 1:1 网格 ({layout.inventory.items.length} 件)
            </span>
            {layout.inventory.gold != null && (
              <span className="badge badge-gold">金币 {layout.inventory.gold.toLocaleString()}</span>
            )}
          </div>
          <div className="grid-scroll">
            <div className="grid-ruler-top" style={{ paddingLeft: 22 }}>
              {Array.from({ length: layout.inventory.cols }, (_, i) => (
                <span key={i} style={{ width: 28 }}>
                  {i + 1}
                </span>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 2 }}>
              <div className="grid-ruler-left">
                {Array.from({ length: layout.inventory.rows }, (_, i) => (
                  <span key={i} style={{ height: 28 }}>
                    {i + 1}
                  </span>
                ))}
              </div>
              <div
                className="poe-grid"
                style={{
                  gridTemplateColumns: `repeat(${layout.inventory.cols}, 28px)`,
                  gridTemplateRows: `repeat(${layout.inventory.rows}, 28px)`,
                  width: layout.inventory.cols * 28 + (layout.inventory.cols - 1) * 2,
                  height: layout.inventory.rows * 28 + (layout.inventory.rows - 1) * 2
                }}
              >
                {Array.from({ length: layout.inventory.rows * layout.inventory.cols }, (_, idx) => (
                  <div key={idx} className="poe-cell" />
                ))}
                <div
                  className="poe-grid-overlay"
                  style={{
                    gridTemplateColumns: `repeat(${layout.inventory.cols}, 28px)`,
                    gridTemplateRows: `repeat(${layout.inventory.rows}, 28px)`
                  }}
                >
                  {layout.inventory.items.map((item) => {
                    const ann = getItemAnnotation(item, annotations);
                    const st = resolveEffectiveStatus(ann);
                    const hit = isHighlighted(item);
                    const isSel = selected?.itemKey === item.itemKey;
                    return (
                      <button
                        key={item.itemKey}
                        className={`poe-tile rarity-${rarityClass(item.rarity)} eval-state-${st} ${isSel ? 'selected' : ''} ${!hit ? 'dimmed' : ''}`}
                        style={{
                          gridColumn: `${item.x + 1} / span ${item.w}`,
                          gridRow: `${item.y + 1} / span ${item.h}`
                        }}
                        title={buildTileTooltip(item, ann)}
                        onClick={() => void handleTileClick(item)}
                      >
                        {renderTileInner(item, false, false)}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SURFACE 3: 1:1 PAPERDOLL EQUIPMENT */}
      {effectiveSurface === 'equipment' && (
        <div className={`card ${modeClass}`}>
          <div className="section-title">
            <span>人物装备 1:1 真实格位比例（右上角四态标，左上角估价）</span>
          </div>
          <div className="paperdoll-wrap">
            <div className="paperdoll-grid">
              {PAPERDOLL_SLOTS.map((cfg) => {
                const item = eqBySlot.get(cfg.slot);
                const ann = item ? getItemAnnotation(item, annotations) : null;
                const st = resolveEffectiveStatus(ann);
                const hit = item ? isHighlighted(item) : statusFilter === 'all';
                const isSel = item && selected?.itemKey === item.itemKey;
                return (
                  <button
                    key={cfg.slot}
                    className={`poe-tile paperdoll-slot ${item ? `rarity-${rarityClass(item.rarity)} eval-state-${st}` : 'empty-slot'} ${isSel ? 'selected' : ''} ${!hit ? 'dimmed' : ''}`}
                    style={{
                      gridColumn: `${cfg.col} / span ${cfg.w}`,
                      gridRow: `${cfg.row} / span ${cfg.h}`
                    }}
                    disabled={!item}
                    title={item ? buildTileTooltip(item, ann) : SLOT_LABELS[cfg.slot] ?? cfg.slot}
                    onClick={() => item && void handleTileClick(item)}
                  >
                    <span className="paperdoll-label">{SLOT_LABELS[cfg.slot] ?? cfg.slot}</span>
                    {item ? renderTileInner(item, false, true) : <span className="tile-ph">空</span>}
                  </button>
                );
              })}
            </div>

            {flasks.length > 0 && (
              <div className="flask-strip">
                {flasks.map((f) => {
                  const ann = getItemAnnotation(f, annotations);
                  const st = resolveEffectiveStatus(ann);
                  const hit = isHighlighted(f);
                  const isSel = selected?.itemKey === f.itemKey;
                  return (
                    <button
                      key={f.itemKey}
                      className={`poe-tile flask-tile rarity-${rarityClass(f.rarity)} eval-state-${st} ${isSel ? 'selected' : ''} ${!hit ? 'dimmed' : ''}`}
                      title={buildTileTooltip(f, ann)}
                      onClick={() => void handleTileClick(f)}
                    >
                      {renderTileInner(f, false, false)}
                    </button>
                  );
                })}
              </div>
            )}

            {secondaryWeapons.length > 0 && (
              <div className="actions-row" style={{ marginTop: 6 }}>
                <span className="muted">副手切换栏：</span>
                {secondaryWeapons.map((sw) => {
                  const st = getItemStatus(sw, annotations);
                  return (
                    <button
                      key={sw.itemKey}
                      className={`btn btn-xs ${selected?.itemKey === sw.itemKey ? 'btn-primary' : ''}`}
                      onClick={() => void handleTileClick(sw)}
                    >
                      [{STATUS_META[st].symbol}] {SLOT_LABELS[sw.slot ?? ''] ?? sw.slot}：{sw.name || sw.typeLine}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* SELECTED ITEM INSPECTOR + 4-STATE TAGGING BAR */}
      {selected ? (
        <div className={`card inspector-card eval-state-${selectedStatus}`}>
          <div className="card-header">
            <div>
              <strong>
                {selected.name ? `${selected.name} · ` : ''}
                {selected.typeLine}
              </strong>{' '}
              <span className={`badge ${STATUS_META[selectedStatus].badgeClass}`}>
                {STATUS_META[selectedStatus].symbol} {STATUS_META[selectedStatus].label}
              </span>
              {selectedAnn?.market && (
                <span
                  className={`badge ${selectedStatus === 'high_price' ? 'badge-magenta' : 'badge-muted'}`}
                  style={{ marginLeft: 4 }}
                >
                  估价 {formatShortPrice(selectedAnn.market) ?? selectedAnn.market.label}
                </span>
              )}
              <div className="muted">
                {selected.locationText || `${selected.locationKind} (${selected.w}×${selected.h})`}
                {selected.ilvl != null ? ` · ilvl ${selected.ilvl}` : ''}
                {selected.links ? ` · ${selected.links}L` : ''}
                {selected.corrupted ? ' · 已腐化' : ''}
              </div>
            </div>
            <button className="btn btn-xs" onClick={() => selectItem(null)}>
              关闭
            </button>
          </div>

          <div className="form-row" style={{ alignItems: 'center' }}>
            {(['high_price', 'useful', 'useless', 'unevaluated'] as ItemEvalStatus[]).map((st) => (
              <button
                key={st}
                className={`btn btn-xs ${
                  selectedStatus === st
                    ? st === 'high_price'
                      ? 'btn-magenta'
                      : st === 'useful'
                        ? 'btn-emerald'
                        : 'btn-primary'
                    : ''
                }`}
                disabled={savingTag}
                onClick={() => handleApplyStatus(st)}
              >
                {STATUS_META[st].symbol} {STATUS_META[st].label}
              </button>
            ))}
          </div>

          <div className="form-row">
            <input
              className="input"
              style={{ flex: 1, minWidth: 160 }}
              placeholder="标注说明（如：82 召集底子别卖 / 可挂 3D 变现）"
              value={reasonDraft}
              onChange={(e) => setReasonDraft(e.target.value)}
            />
            <button
              className="btn btn-xs"
              disabled={savingTag}
              onClick={() => handleApplyStatus(selectedStatus)}
            >
              保存备注
            </button>
          </div>

          {selected.modsText.length > 0 && (
            <div className="mod-list">
              {selected.modsText.map((m, i) => (
                <div key={i}>{m}</div>
              ))}
            </div>
          )}

          <div className="actions-row">
            {game === 'poe1' && (
              <>
                <button
                  className="btn btn-xs btn-primary"
                  disabled={appraisingKey !== null}
                  onClick={() => onAppraise(selected.itemKey, selected.slot, 'lift')}
                  title="支持全品类估价（通货/灵柩/宝石/命运卡/药剂/赛季件/暗金/稀有，后台异步轮询不超时）"
                >
                  {appraisingKey === selected.itemKey
                    ? `估价中 ${appraisingSeconds}s...`
                    : '快速估价'}
                </button>
                {selected.rarity.toLowerCase() === 'rare' && (
                  <button
                    className="btn btn-xs"
                    disabled={appraisingKey !== null}
                    onClick={() => onAppraise(selected.itemKey, selected.slot, 'probe')}
                    title="深度单词缀探针估价（冷基底较慢，后台异步轮询不超时）"
                  >
                    深度探词
                  </button>
                )}
              </>
            )}
            <button
              className={`btn btn-xs ${game === 'poe2' ? 'btn-primary' : ''}`}
              onClick={() => onSearchTrade(buildTradeHintForItem(selected, game))}
              title="直接调用 poe-trade-mcp 搜索国服市集同款在售（支持药剂 / 宝石 / 命运卡 / 灵体 / 暗金 / 底子）"
            >
              搜市集同款
            </button>
            {canUpdateContext && (
              <button
                className="btn btn-xs"
                onClick={() =>
                  onAttachContext(
                    `${selected.name || selected.typeLine} (${STATUS_META[selectedStatus].label})`,
                    `[${game.toUpperCase()} 1:1 定位物品] ${selected.name} ${selected.typeLine}\n位置：${selected.locationText}\n当前评估状态：${STATUS_META[selectedStatus].label}${selectedAnn?.market ? `（行情 ${formatShortPrice(selectedAnn.market)}）` : ''}${selectedAnn?.build?.reason ? `\n备注：${selectedAnn.build.reason}` : ''}\n词缀：\n${selected.modsText.join('\n')}`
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
                  onSendMessage(
                    `帮我评估这件位于「${selected.locationText || selected.slot}」的装备「${selected.name ? `${selected.name} · ` : ''}${selected.typeLine}」（ilvl ${selected.ilvl ?? '?'}，当前标记：${STATUS_META[selectedStatus].label}）：\n${selected.modsText.join('\n')}\n该标成高价格、有用、还是可清仓？`
                  )
                }
              >
                让 Copilot 评估
              </button>
            )}
          </div>

          {appraisingKey === selected.itemKey && (
            <div className="muted" style={{ fontSize: 11 }}>
              ⏳ 正在后台估价（已耗时 {appraisingSeconds}s）：新基底首次建池受国服 3 req/5s 限流约需 40~60s；同基底 6 小时内缓存复用仅需 5~10s。
            </div>
          )}

          {selectedAppraisal && (() => {
            const est = selectedAppraisal.estimate;
            const priceText =
              est.price != null ? `${est.price} ${est.currency ?? ''}`.trim() : '样本不足 / 无法定阶';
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
                    <strong className="appraisal-price-title">
                      最新估价：{priceText}
                    </strong>{' '}
                    {est.label && <span className="badge badge-info">{est.label}</span>}{' '}
                    {est.snipe && <span className="badge badge-magenta">低价捡漏</span>}
                  </div>
                  <span className="badge badge-muted">
                    {selectedAppraisal.pool.cached ? '基底池缓存命中' : '新建基底池(缓存6h)'}
                  </span>
                </div>
                <div className="muted">
                  区间：{est.range[0] ?? '?'} ~ {est.range[1] ?? '?'} {est.currency ?? ''} · 同档 {selectedAppraisal.comparableCount} 件 / 宽松 {selectedAppraisal.looseCount} 件 · 池 {selectedAppraisal.pool.count}/{selectedAppraisal.pool.total}
                  {est.looseFloor ? ` · 宽松底价 ${est.looseFloor}` : ''}
                </div>
                {selectedAppraisal.effectiveMods.length > 0 && (
                  <div style={{ fontSize: 11.5 }}>
                    <strong>生效词缀：</strong>
                    {selectedAppraisal.effectiveMods.join(' ｜ ')}
                  </div>
                )}
                {selectedAppraisal.drivers.length > 0 && (
                  <div className="muted" style={{ fontSize: 11.5 }}>
                    <strong>基底溢价词缀：</strong>
                    {selectedAppraisal.drivers
                      .slice(0, 4)
                      .map((d) => {
                        const txt = String(d.text ?? d.id ?? '');
                        const lift = typeof d.lift === 'number' ? `(${d.lift.toFixed(1)}x)` : '';
                        return `${txt}${lift}`;
                      })
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                )}
                {selectedAppraisal.samples.length > 0 && (
                  <div className="mod-list" style={{ marginTop: 2 }}>
                    <strong style={{ fontSize: 11, color: 'var(--fg-1)' }}>同档在售参考：</strong>
                    {selectedAppraisal.samples.slice(0, 4).map((s, idx) => (
                      <div key={idx} style={{ fontSize: 11 }}>
                        • <strong>{formatSamplePrice(s.price)}</strong>
                        {s.ilvl ? ` (ilvl ${s.ilvl})` : ''}
                        {s.missing.length ? ` · 缺：${s.missing.slice(0, 2).join('、')}` : ''}
                        {s.extra.length ? ` · 多：${s.extra.slice(0, 2).join('、')}` : ''}
                      </div>
                    ))}
                  </div>
                )}
                {selectedAppraisal.note && (
                  <div className="muted" style={{ fontSize: 11.5 }}>
                    <strong>结论：</strong>
                    {selectedAppraisal.note}
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      ) : (
        <div className="muted" style={{ textAlign: 'center', padding: '2px 0', fontSize: 11.5 }}>
          图例：右上角 <strong style={{ color: '#fb7185' }}>$</strong> 高价 ·{' '}
          <strong style={{ color: '#34d399' }}>★</strong> 有用 ·{' '}
          <strong>✕</strong> 可清仓（斜线暗化） ·{' '}
          <strong style={{ color: '#93c5fd' }}>?</strong> 未评估 ｜ 底边为估价标签 ｜ 左上角 ✎ 为备注
        </div>
      )}

      {layout.warnings.length > 0 && (
        <div className="muted" style={{ fontSize: 11 }}>
          提示：{layout.warnings[0]}
        </div>
      )}
    </div>
  );
}

import React, { useMemo, useState } from 'react';
import type {
  GameId,
  ShoppingListItem,
  SlotScoutResult,
  SlotUpgradeAdvice,
  TradeCacheMode,
  TradeQueryHint
} from '@poe-copilot/core';

interface SlotUpgradeAdvisorProps {
  game: GameId;
  goalId: string;
  snapshotId: string;
  characterName: string;
  slots: SlotUpgradeAdvice[];
  canCallServer: boolean;
  canMessage: boolean;
  callServer: <T,>(name: string, args?: Record<string, unknown>) => Promise<T>;
  onRunTradeSearch: (hint: TradeQueryHint) => void;
  onOpenLink: (url: string) => void;
  onShoppingListUpdated: (items: ShoppingListItem[]) => void;
  onSendChat: (text: string) => void;
  onToast: (msg: string) => void;
  onError: (msg: string | null) => void;
  compact?: boolean;
}

export function SlotUpgradeAdvisor({
  game,
  goalId,
  snapshotId,
  characterName,
  slots,
  canCallServer,
  canMessage,
  callServer,
  onRunTradeSearch,
  onOpenLink,
  onShoppingListUpdated,
  onSendChat,
  onToast,
  onError,
  compact = false
}: SlotUpgradeAdvisorProps) {
  const [filterMode, setFilterMode] = useState<'urgent' | 'all' | 'keep'>('all');
  const [strategyBySlot, setStrategyBySlot] = useState<Record<string, number>>({});
  const [maxPriceBySlot, setMaxPriceBySlot] = useState<Record<string, string>>({});
  const [scoutingSlot, setScoutingSlot] = useState<string | null>(null);
  const [scoutResults, setScoutResults] = useState<Record<string, SlotScoutResult>>({});
  const [expandedSlot, setExpandedSlot] = useState<string | null>(null);

  const urgentCount = useMemo(
    () => slots.filter((s) => s.priority === 'P0' || s.priority === 'P1').length,
    [slots]
  );

  const visibleSlots = useMemo(() => {
    if (filterMode === 'urgent') {
      return slots.filter((s) => s.priority === 'P0' || s.priority === 'P1');
    }
    if (filterMode === 'keep') {
      return slots.filter((s) => s.priority === 'keep' || s.priority === 'P2');
    }
    return slots;
  }, [slots, filterMode]);

  const getStrategies = (advice: SlotUpgradeAdvice): TradeQueryHint[] => [
    advice.tradeQuery,
    ...(advice.altTradeQueries ?? [])
  ];

  const getActiveQuery = (advice: SlotUpgradeAdvice): { query: TradeQueryHint; index: number } => {
    const list = getStrategies(advice);
    const index = Math.max(0, Math.min(list.length - 1, strategyBySlot[advice.slot] ?? 0));
    const base = list[index];
    const draftMax = maxPriceBySlot[advice.slot]?.trim();
    const parsedMax = draftMax ? Number(draftMax) : NaN;
    if (Number.isFinite(parsedMax) && parsedMax > 0) {
      return {
        index,
        query: {
          ...base,
          price: { ...(base.price ?? {}), max: parsedMax }
        }
      };
    }
    return { index, query: base };
  };

  const handleScoutSlot = async (
    advice: SlotUpgradeAdvice,
    opts: { cacheMode?: TradeCacheMode; saveToShoppingList?: boolean } = {}
  ) => {
    if (!canCallServer || scoutingSlot) return;
    const { index, query } = getActiveQuery(advice);
    setScoutingSlot(advice.slot);
    setExpandedSlot(advice.slot);
    onError(null);
    try {
      const res = await callServer<{
        advice: SlotUpgradeAdvice;
        scout: SlotScoutResult;
        shoppingList?: ShoppingListItem[];
      }>('app_scout_slot_upgrade', {
        game,
        slot: advice.slot,
        goalId,
        snapshot: snapshotId,
        strategyIndex: index,
        ...(query.price?.max != null ? { maxPrice: query.price.max } : {}),
        ...(query.price?.currency ? { currency: query.price.currency } : {}),
        cacheMode: opts.cacheMode ?? 'prefer_cache',
        topK: 3,
        saveToShoppingList: Boolean(opts.saveToShoppingList)
      });
      setScoutResults((prev) => ({ ...prev, [advice.slot]: res.scout }));
      if (res.shoppingList) {
        onShoppingListUpdated(res.shoppingList);
      }
      onToast(
        opts.saveToShoppingList
          ? `${advice.slotCn} 扫货完成并已存入采购清单（Top ${res.scout.topCandidates.length}）`
          : `${advice.slotCn} 扫货完成：匹配 ${res.scout.totalMatched} 件，已筛出 Top ${res.scout.topCandidates.length}`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setScoutingSlot(null);
    }
  };

  const handleQuickSaveShopping = async (advice: SlotUpgradeAdvice) => {
    if (!canCallServer) return;
    const { index, query } = getActiveQuery(advice);
    const { label: _label, ...queryBody } = query;
    const existingScout = scoutResults[advice.slot];
    onError(null);
    try {
      const res = await callServer<{ items?: ShoppingListItem[] }>('app_shopping_list', {
        action: 'upsert',
        game,
        characterName,
        id: `slot-${game}-${characterName}-${advice.slot.toLowerCase()}-${index}`,
        title: `[${advice.priority === 'keep' ? 'P2' : advice.priority} ${advice.slotCn}] ${query.label}`,
        priority: advice.priority === 'P0' ? 'P0' : advice.priority === 'P1' ? 'P1' : 'P2',
        targetBudget: advice.estimatedBudget,
        note: advice.mustAffixes.map((a) => a.label).join(' / '),
        query: queryBody,
        ...(existingScout?.tradeUrl ? { tradeUrl: existingScout.tradeUrl } : {})
      });
      if (res.items) {
        onShoppingListUpdated(res.items);
      }
      onToast(`已将「${advice.slotCn}」条件加入采购清单`);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  const badgeClassFor = (p: SlotUpgradeAdvice['priority']) => {
    if (p === 'P0') return 'badge-red';
    if (p === 'P1') return 'badge-yellow';
    if (p === 'P2') return 'badge-info';
    return 'badge-green';
  };

  if (slots.length === 0) {
    return (
      <div className="card muted" style={{ fontSize: 12 }}>
        暂无可分析的已穿戴装备槽位，请先刷新角色快照。
      </div>
    );
  }

  return (
    <div className="card" style={compact ? { padding: '8px 10px' } : undefined}>
      <div className="card-header" style={{ flexWrap: 'wrap', gap: 6 }}>
        <div>
          <strong>🎯 逐部位装备提升词缀指南 & 自动扫货</strong>
          <div className="muted" style={{ fontSize: 11 }}>
            按当前快照缺口与身家自动给出每个部位的必选/加分词缀；支持一键手搜或自动串行排坑出性价比 Top-3
          </div>
        </div>
        <div className="actions-row" style={{ gap: 4 }}>
          {(
            [
              ['all', `全部 ${slots.length}`],
              ['urgent', `优先换装 ${urgentCount}`],
              ['keep', `可优化/暂留 ${slots.length - urgentCount}`]
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              className={`btn btn-xs ${filterMode === mode ? 'btn-primary' : ''}`}
              onClick={() => setFilterMode(mode)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
        {visibleSlots.map((advice) => {
          const strategies = getStrategies(advice);
          const { index: activeIdx, query: activeQuery } = getActiveQuery(advice);
          const scout = scoutResults[advice.slot];
          const isScouting = scoutingSlot === advice.slot;
          const isDetailOpen =
            expandedSlot === advice.slot ||
            advice.priority === 'P0' ||
            advice.priority === 'P1' ||
            Boolean(scout);

          return (
            <div
              key={advice.slot}
              className="appraisal-box"
              style={{
                padding: '8px 10px',
                borderLeft:
                  advice.priority === 'P0'
                    ? '3px solid var(--red, #e05252)'
                    : advice.priority === 'P1'
                      ? '3px solid var(--yellow, #d99b26)'
                      : advice.priority === 'P2'
                        ? '3px solid var(--accent, #60a5fa)'
                        : '3px solid var(--green, #3fb950)'
              }}
            >
              <div
                className="card-header"
                style={{ flexWrap: 'wrap', gap: 6, cursor: 'pointer' }}
                onClick={() => setExpandedSlot((prev) => (prev === advice.slot ? null : advice.slot))}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span className={`badge ${badgeClassFor(advice.priority)}`} style={{ fontSize: 10 }}>
                    {advice.priority === 'keep' ? '暂留' : `${advice.priority} ${advice.verdict}`}
                  </span>
                  <strong style={{ fontSize: 12.5 }}>{advice.slotCn}</strong>
                  <span className="muted" style={{ fontSize: 11.5 }}>
                    {advice.currentItem
                      ? `${advice.currentItem.name ? `${advice.currentItem.name} · ` : ''}${advice.currentItem.typeLine} (iLvl ${advice.currentItem.ilvl ?? '?'})`
                      : '当前为空'}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span className="badge badge-muted" style={{ fontSize: 10 }}>
                    预算 {advice.estimatedBudget}
                  </span>
                  <span className="muted" style={{ fontSize: 11 }}>
                    {isDetailOpen ? '▾' : '▸'}
                  </span>
                </div>
              </div>

              {advice.currentItem && advice.currentItem.keyStats.length > 0 && (
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
                  <span className="muted" style={{ fontSize: 10.5 }}>
                    当前：
                  </span>
                  {advice.currentItem.keyStats.map((st, idx) => (
                    <span key={idx} className="badge badge-muted" style={{ fontSize: 10 }}>
                      {st}
                    </span>
                  ))}
                </div>
              )}

              {advice.issues.length > 0 && (
                <div style={{ fontSize: 11.5, marginTop: 4, color: 'var(--yellow, #f0b429)' }}>
                  ⚠ {advice.issues.join(' ； ')}
                </div>
              )}

              {isDetailOpen && (
                <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {advice.recommendedBases.length > 0 && (
                    <div style={{ fontSize: 11.5 }}>
                      <strong style={{ fontSize: 11 }}>推荐基底：</strong>
                      <span className="muted">{advice.recommendedBases.join(' / ')}</span>
                    </div>
                  )}

                  {advice.mustAffixes.length > 0 && (
                    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
                      <strong style={{ fontSize: 11 }}>必选词缀：</strong>
                      {advice.mustAffixes.map((aff, idx) => (
                        <span
                          key={idx}
                          className="badge badge-info"
                          style={{ fontSize: 10.5 }}
                          title={aff.reason ?? aff.label}
                        >
                          {aff.label}
                        </span>
                      ))}
                    </div>
                  )}

                  {advice.bonusAffixes.length > 0 && (
                    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
                      <strong style={{ fontSize: 11 }}>加分词缀：</strong>
                      {advice.bonusAffixes.map((aff, idx) => (
                        <span key={idx} className="badge badge-muted" style={{ fontSize: 10.5 }}>
                          {aff.label}
                        </span>
                      ))}
                    </div>
                  )}

                  {advice.avoidNotes.length > 0 && (
                    <div className="muted" style={{ fontSize: 11 }}>
                      避坑：{advice.avoidNotes.join('；')}
                    </div>
                  )}

                  <div className="actions-row" style={{ marginTop: 4, flexWrap: 'wrap', gap: 5 }}>
                    {strategies.length > 1 && (
                      <select
                        className="select"
                        style={{ fontSize: 11, padding: '2px 6px' }}
                        value={activeIdx}
                        onChange={(e) =>
                          setStrategyBySlot((prev) => ({ ...prev, [advice.slot]: Number(e.target.value) }))
                        }
                      >
                        {strategies.map((q, idx) => (
                          <option key={idx} value={idx}>
                            方案 {idx + 1}：{q.label}
                          </option>
                        ))}
                      </select>
                    )}

                    <input
                      className="input"
                      style={{ width: 78, fontSize: 11, padding: '2px 6px' }}
                      placeholder={`≤${activeQuery.price?.max ?? ''}${activeQuery.price?.currency === 'divine' ? 'D' : activeQuery.price?.currency === 'exalted' ? 'E' : 'C'}`}
                      value={maxPriceBySlot[advice.slot] ?? ''}
                      onChange={(e) =>
                        setMaxPriceBySlot((prev) => ({ ...prev, [advice.slot]: e.target.value }))
                      }
                      title="可选：自定义最高预算上限（留空按当前身家自动估算）"
                    />

                    <button
                      className="btn btn-xs btn-primary"
                      disabled={!canCallServer || Boolean(scoutingSlot)}
                      onClick={() => void handleScoutSlot(advice, { cacheMode: 'prefer_cache' })}
                      title="0 token 串口检索国服市集，本地剔除腐化/坑货并按性价比排 Top-3"
                    >
                      {isScouting ? '扫货中...' : '⚡ 自动扫性价比 Top-3'}
                    </button>

                    <button
                      className="btn btn-xs"
                      disabled={!canCallServer || Boolean(scoutingSlot)}
                      onClick={() => onRunTradeSearch(activeQuery)}
                      title="把该部位的预填词缀直接丢进市集速查，方便手动微调或点官网直达"
                    >
                      🔍 市集手搜
                    </button>

                    <button
                      className="btn btn-xs"
                      disabled={!canCallServer || Boolean(scoutingSlot)}
                      onClick={() => void handleQuickSaveShopping(advice)}
                      title="将当前部位过滤条件保存进采购清单，后续一键复查"
                    >
                      + 采购清单
                    </button>

                    {canMessage && (
                      <button
                        className="btn btn-xs"
                        onClick={() =>
                          onSendChat(
                            `针对 ${game.toUpperCase()} 角色 ${characterName} 的「${advice.slotCn}」（当前：${advice.currentItem ? `${advice.currentItem.typeLine} iLvl${advice.currentItem.ilvl ?? '?'}` : '空'}；推荐词缀：${advice.mustAffixes.map((a) => a.label).join(' + ')}；预算 ${advice.estimatedBudget}），帮我评估最优换装或自制方案并给市集实货。`
                          )
                        }
                      >
                        问 Copilot
                      </button>
                    )}
                  </div>

                  {scout && (
                    <div
                      style={{
                        marginTop: 6,
                        padding: '6px 8px',
                        borderRadius: 6,
                        background: 'rgba(255,255,255,0.03)',
                        border: '1px solid rgba(255,255,255,0.08)'
                      }}
                    >
                      <div className="card-header" style={{ flexWrap: 'wrap', gap: 6, marginBottom: 4 }}>
                        <div style={{ fontSize: 11.5 }}>
                          <strong>扫货结果</strong>（{scout.strategyLabel} · 匹配 {scout.totalMatched} 件 ·{' '}
                          {scout.freshness?.source === 'cache'
                            ? `缓存 ${Math.round((scout.freshness.ageSec ?? 0) / 60)}m前`
                            : '实时'}
                          ）
                        </div>
                        <div className="actions-row" style={{ gap: 4 }}>
                          <button
                            className="btn btn-xs"
                            disabled={!canCallServer || Boolean(scoutingSlot)}
                            onClick={() => void handleScoutSlot(advice, { cacheMode: 'live' })}
                            title="忽略缓存，强制实时拉最新挂单"
                          >
                            实时刷
                          </button>
                          <button
                            className="btn btn-xs"
                            disabled={!canCallServer || Boolean(scoutingSlot)}
                            onClick={() => void handleScoutSlot(advice, { cacheMode: 'prefer_cache', saveToShoppingList: true })}
                            title="把本次扫货过滤条件与官网直达链接一并存进采购清单"
                          >
                            存进清单
                          </button>
                          {scout.tradeUrl && (
                            <button
                              type="button"
                              className="btn btn-xs btn-primary"
                              onClick={() => onOpenLink(scout.tradeUrl!)}
                              title={scout.tradeUrl}
                            >
                              直达市集 ↗
                            </button>
                          )}
                        </div>
                      </div>

                      {scout.notes.map((n, idx) => (
                        <div key={idx} className="muted" style={{ fontSize: 11, marginBottom: 4 }}>
                          {n}
                        </div>
                      ))}

                      {scout.topCandidates.length > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                          {scout.topCandidates.map((cand) => {
                            const itemTitle =
                              cand.listing.item.name && cand.listing.item.name !== cand.listing.item.typeLine
                                ? `${cand.listing.item.name}（${cand.listing.item.typeLine}）`
                                : cand.listing.item.typeLine || cand.listing.item.baseType;
                            return (
                              <div
                                key={cand.listing.listingId}
                                style={{
                                  padding: '5px 7px',
                                  borderRadius: 5,
                                  background: 'rgba(255,255,255,0.025)',
                                  border: '1px solid rgba(255,255,255,0.06)'
                                }}
                              >
                                <div className="card-header" style={{ flexWrap: 'wrap', gap: 4 }}>
                                  <div style={{ fontSize: 12 }}>
                                    <span className="badge badge-gold" style={{ marginRight: 5, fontSize: 10 }}>
                                      #{cand.rank} · {cand.priceText}
                                    </span>
                                    <strong>{itemTitle}</strong>
                                    <span className="muted" style={{ fontSize: 11 }}>
                                      {' '}
                                      · iLvl {cand.listing.item.ilvl ?? '?'}
                                      {cand.listing.seller.account ? ` · @${cand.listing.seller.account}` : ''}
                                    </span>
                                  </div>
                                  <span className="badge badge-green" style={{ fontSize: 10 }}>
                                    词缀 {cand.score} / 性价比 {cand.valueScore}
                                  </span>
                                </div>
                                <div style={{ fontSize: 11, marginTop: 3 }}>{cand.reason}</div>
                                {cand.warnings.length > 0 && (
                                  <div style={{ fontSize: 10.5, color: 'var(--yellow, #f0b429)', marginTop: 2 }}>
                                    注意：{cand.warnings.join('；')}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {scout.eliminated.length > 0 && (
                        <details style={{ marginTop: 5 }}>
                          <summary className="muted" style={{ fontSize: 11, cursor: 'pointer' }}>
                            已筛除 / 落选参考（{scout.eliminated.length} 件）
                          </summary>
                          <div style={{ fontSize: 11, marginTop: 3, display: 'flex', flexDirection: 'column', gap: 2 }}>
                            {scout.eliminated.map((el, idx) => (
                              <div key={idx} className="muted">
                                - [{el.priceText}] {el.title}：{el.reason}
                              </div>
                            ))}
                          </div>
                        </details>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

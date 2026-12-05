import type { ItemAnnotation } from '@poe-copilot/core';

export function formatShortPrice(market: ItemAnnotation['market'] | null | undefined): string | null {
  if (!market) return null;
  if (market.price != null && market.currency) {
    const cur = market.currency.toLowerCase();
    const unit =
      cur === 'divine' || cur.includes('神圣')
        ? 'D'
        : cur === 'chaos' || cur.includes('混沌')
          ? 'c'
          : cur === 'exalted' || cur.includes('崇高')
            ? 'E'
            : cur === 'mirror' || cur.includes('卡兰德')
              ? 'Mir'
              : market.currency;
    return `${market.price}${unit}`;
  }
  return market.label ?? null;
}

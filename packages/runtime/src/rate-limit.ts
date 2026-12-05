import type { TradeRateLimitSnapshot } from '@poe-copilot/core';

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Shared single-flight FIFO queue protecting Tencent CN poe.game.qq.com account-level
 * rate limits (3 req / 5s). Shared by BOTH poe-trade-mcp and poe-appraisal-mcp so
 * trade searches and item appraisals never run concurrently or trip 429 bans.
 */
export class SerialMarketQueue {
  private readonly minIntervalMs: number;
  private tail: Promise<void> = Promise.resolve();
  private inFlight = false;
  private queueLength = 0;
  private nextAllowedAtMs = 0;
  private lastError: string | null = null;

  constructor(minIntervalMs = 1800) {
    this.minIntervalMs = Math.max(0, minIntervalMs);
  }

  getSnapshot(): TradeRateLimitSnapshot {
    const now = Date.now();
    const cooldownRemainingMs = Math.max(0, this.nextAllowedAtMs - now);
    return {
      inFlight: this.inFlight,
      queueLength: this.queueLength,
      minIntervalMs: this.minIntervalMs,
      nextAvailableAt: cooldownRemainingMs > 0 ? new Date(this.nextAllowedAtMs).toISOString() : null,
      cooldownRemainingMs,
      lastError: this.lastError
    };
  }

  recordCooldown(retryAfterMs: number, reason?: string): void {
    const target = Date.now() + Math.max(retryAfterMs, this.minIntervalMs);
    if (target > this.nextAllowedAtMs) {
      this.nextAllowedAtMs = target;
    }
    if (reason) {
      this.lastError = reason;
    }
  }

  async run<T>(task: () => Promise<T>, cooldownWeight = 1): Promise<T> {
    this.queueLength += 1;
    const prev = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });

    try {
      await prev;
      const waitMs = Math.max(0, this.nextAllowedAtMs - Date.now());
      if (waitMs > 0) {
        await sleep(waitMs);
      }
      this.inFlight = true;
      try {
        const result = await task();
        this.lastError = null;
        return result;
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        this.lastError = msg;
        throw error;
      } finally {
        this.inFlight = false;
        const spacing = this.minIntervalMs * Math.max(1, cooldownWeight);
        const candidate = Date.now() + spacing;
        if (candidate > this.nextAllowedAtMs) {
          this.nextAllowedAtMs = candidate;
        }
      }
    } finally {
      this.queueLength = Math.max(0, this.queueLength - 1);
      release();
    }
  }
}

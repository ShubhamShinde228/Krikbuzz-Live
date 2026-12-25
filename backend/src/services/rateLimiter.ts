export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * Abstract rate-limiter interface so this in-memory sliding window can be replaced
 * with a Redis-backed implementation when scaling horizontally across multiple instances.
 */
export interface RateLimiter {
  consume(key: string): RateLimitResult | Promise<RateLimitResult>;
}

export interface SlidingWindowRateLimiterOptions {
  maxRequests?: number;
  windowMs?: number;
  maxTrackedKeys?: number;
  now?: () => number;
}

/**
 * Single-instance sliding-window rate limiter (default: 5 messages per 10 seconds per user).
 * Synchronous execution ensures concurrent requests in the same event loop cannot bypass the limit.
 */
export class SlidingWindowRateLimiter implements RateLimiter {
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly maxTrackedKeys: number;
  private readonly now: () => number;
  private readonly buckets = new Map<string, number[]>();

  constructor(options: SlidingWindowRateLimiterOptions = {}) {
    this.maxRequests = Math.max(1, options.maxRequests ?? 5);
    this.windowMs = Math.max(100, options.windowMs ?? 10_000);
    this.maxTrackedKeys = Math.max(100, options.maxTrackedKeys ?? 10_000);
    this.now = options.now ?? (() => Date.now());
  }

  public consume(key: string): RateLimitResult {
    const currentTime = this.now();
    const windowStart = currentTime - this.windowMs;

    if (this.buckets.size > this.maxTrackedKeys) {
      this.prune(windowStart);
    }

    const existing = this.buckets.get(key) ?? [];
    // Remove expired timestamps outside the sliding window.
    let firstValidIdx = 0;
    while (firstValidIdx < existing.length && existing[firstValidIdx]! <= windowStart) {
      firstValidIdx += 1;
    }
    const active = firstValidIdx > 0 ? existing.slice(firstValidIdx) : existing;

    if (active.length >= this.maxRequests) {
      const oldest = active[0]!;
      const retryAfterMs = Math.max(1, oldest + this.windowMs - currentTime);
      this.buckets.set(key, active);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000)
      };
    }

    active.push(currentTime);
    this.buckets.set(key, active);

    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - active.length),
      retryAfterSeconds: 0
    };
  }

  public getTrackedKeyCount(): number {
    return this.buckets.size;
  }

  private prune(windowStart: number): void {
    for (const [key, timestamps] of this.buckets.entries()) {
      const newest = timestamps[timestamps.length - 1];
      if (newest === undefined || newest <= windowStart) {
        this.buckets.delete(key);
      }
    }
  }
}

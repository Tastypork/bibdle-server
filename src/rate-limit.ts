type Bucket = { count: number; resetAt: number };

export class RateLimiter {
  private buckets = new Map<string, Bucket>();

  constructor(
    private limit: number,
    private windowMs: number,
  ) {}

  /** Returns true when the caller is over the limit. */
  hit(key: string, now = Date.now()): boolean {
    const current = this.buckets.get(key);
    if (!current || current.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
      return false;
    }
    current.count += 1;
    return current.count > this.limit;
  }
}

export const guessLimiter = new RateLimiter(60, 60_000);

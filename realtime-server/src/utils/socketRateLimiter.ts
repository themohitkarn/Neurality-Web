export class SocketRateLimiter {
  private buckets = new Map<string, number[]>();

  /**
   * Sliding-window per-socket/event limiter. Returns true if allowed, false if exceeded.
   */
  consume(socketId: string, event: string, maxEvents: number, windowMs: number, now = Date.now()): boolean {
    const key = `${socketId}:${event}`;
    const cutoff = now - windowMs;
    const recent = (this.buckets.get(key) || []).filter((ts) => ts > cutoff);

    if (recent.length >= maxEvents) {
      this.buckets.set(key, recent);
      return false;
    }

    recent.push(now);
    this.buckets.set(key, recent);
    return true;
  }

  clearSocket(socketId: string): void {
    const prefix = `${socketId}:`;
    for (const key of this.buckets.keys()) {
      if (key.startsWith(prefix)) {
        this.buckets.delete(key);
      }
    }
  }
}

export const defaultSocketRateLimiter = new SocketRateLimiter();

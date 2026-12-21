/**
 * Pluggable rate-limiting and progressive PIN lockout primitives for TataFit.
 *
 * PRODUCTION LIMITATION NOTE (Cjelina 1):
 * `InMemoryRateLimitStore` keeps counters in process memory. On Cloud Run:
 * - Counters reset on container restart / cold start.
 * - Counters are not shared across horizontally scaled instances.
 *
 * UPGRADE PATH:
 * Implement the `RateLimitStore` interface backed by a shared store
 * (e.g., Memorystore / Redis or a dedicated server-side Firestore collection)
 * and pass it into `createApp({ rateLimitStore })` with zero route changes.
 */

export interface RateLimitStoreEntry {
  value: unknown;
  expiresAtMs: number;
}

export interface RateLimitStore {
  get<T>(key: string, nowMs?: number): T | undefined;
  set<T>(key: string, value: T, ttlMs: number, nowMs?: number): void;
  delete(key: string): void;
  clear(): void;
}

export class InMemoryRateLimitStore implements RateLimitStore {
  private readonly map = new Map<string, RateLimitStoreEntry>();
  private lastPruneMs = 0;
  private readonly pruneIntervalMs: number;

  constructor(pruneIntervalMs = 60_000) {
    this.pruneIntervalMs = pruneIntervalMs;
  }

  private maybePrune(nowMs: number): void {
    if (nowMs - this.lastPruneMs < this.pruneIntervalMs) return;
    this.lastPruneMs = nowMs;
    for (const [k, entry] of this.map.entries()) {
      if (entry.expiresAtMs <= nowMs) {
        this.map.delete(k);
      }
    }
  }

  get<T>(key: string, nowMs: number = Date.now()): T | undefined {
    this.maybePrune(nowMs);
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (entry.expiresAtMs <= nowMs) {
      this.map.delete(key);
      return undefined;
    }
    return entry.value as T;
  }

  set<T>(key: string, value: T, ttlMs: number, nowMs: number = Date.now()): void {
    this.maybePrune(nowMs);
    const safeTtl = Math.max(1, ttlMs);
    this.map.set(key, {
      value,
      expiresAtMs: nowMs + safeTtl,
    });
  }

  delete(key: string): void {
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }
}

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

export class SlidingWindowRateLimiter {
  private readonly store: RateLimitStore;
  private readonly prefix: string;
  private readonly maxRequests: number;
  private readonly windowMs: number;

  constructor(options: {
    store: RateLimitStore;
    prefix: string;
    maxRequests: number;
    windowMs: number;
  }) {
    this.store = options.store;
    this.prefix = options.prefix;
    this.maxRequests = options.maxRequests;
    this.windowMs = options.windowMs;
  }

  consume(key: string, nowMs: number = Date.now()): RateLimitDecision {
    const storageKey = `${this.prefix}:${key}`;
    const existing = this.store.get<number[]>(storageKey, nowMs) || [];
    const cutoff = nowMs - this.windowMs;
    const active = existing.filter(ts => ts > cutoff);

    if (active.length >= this.maxRequests) {
      const oldestActive = active[0] ?? nowMs;
      const retryAfterMs = Math.max(1000, oldestActive + this.windowMs - nowMs);
      this.store.set(storageKey, active, this.windowMs, nowMs);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.ceil(retryAfterMs / 1000),
      };
    }

    active.push(nowMs);
    this.store.set(storageKey, active, this.windowMs, nowMs);
    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - active.length),
      retryAfterSec: 0,
    };
  }
}

interface LockoutState {
  failedAttempts: number;
  lockedUntilMs: number;
}

export interface LockoutStatus {
  locked: boolean;
  failedAttempts: number;
  retryAfterSec: number;
}

/**
 * Progressive lockout schedule for PIN verification & PIN modification:
 * - 1..4 failures: no lockout
 * - 5..7 failures: 60s lockout
 * - 8..9 failures: 300s (5 min) lockout
 * - 10..14 failures: 900s (15 min) lockout
 * - 15+ failures: 3600s (60 min) lockout
 */
export function computeProgressiveLockoutDurationMs(failedAttempts: number): number {
  if (failedAttempts < 5) return 0;
  if (failedAttempts < 8) return 60 * 1000;
  if (failedAttempts < 10) return 5 * 60 * 1000;
  if (failedAttempts < 15) return 15 * 60 * 1000;
  return 60 * 60 * 1000;
}

export class ProgressivePinLockout {
  private readonly store: RateLimitStore;
  private readonly prefix: string;
  private readonly stateTtlMs: number;

  constructor(store: RateLimitStore, prefix = 'pin_lockout', stateTtlMs = 24 * 60 * 60 * 1000) {
    this.store = store;
    this.prefix = prefix;
    this.stateTtlMs = stateTtlMs;
  }

  check(key: string, nowMs: number = Date.now()): LockoutStatus {
    const state = this.store.get<LockoutState>(`${this.prefix}:${key}`, nowMs);
    if (!state) {
      return { locked: false, failedAttempts: 0, retryAfterSec: 0 };
    }
    if (state.lockedUntilMs > nowMs) {
      return {
        locked: true,
        failedAttempts: state.failedAttempts,
        retryAfterSec: Math.ceil((state.lockedUntilMs - nowMs) / 1000),
      };
    }
    return {
      locked: false,
      failedAttempts: state.failedAttempts,
      retryAfterSec: 0,
    };
  }

  recordFailure(key: string, nowMs: number = Date.now()): LockoutStatus {
    const storageKey = `${this.prefix}:${key}`;
    const prev = this.store.get<LockoutState>(storageKey, nowMs) || {
      failedAttempts: 0,
      lockedUntilMs: 0,
    };
    const nextFailed = prev.failedAttempts + 1;
    const lockDurationMs = computeProgressiveLockoutDurationMs(nextFailed);
    const lockedUntilMs = lockDurationMs > 0 ? nowMs + lockDurationMs : 0;

    this.store.set<LockoutState>(
      storageKey,
      { failedAttempts: nextFailed, lockedUntilMs },
      Math.max(this.stateTtlMs, lockDurationMs),
      nowMs
    );

    return {
      locked: lockedUntilMs > nowMs,
      failedAttempts: nextFailed,
      retryAfterSec: lockDurationMs > 0 ? Math.ceil(lockDurationMs / 1000) : 0,
    };
  }

  reset(key: string): void {
    this.store.delete(`${this.prefix}:${key}`);
  }
}

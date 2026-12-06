export interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

/**
 * Runtime only caches normalized views, and never longer than the source declared.
 * Media/playback results are intentionally NOT stored here (URLs expire).
 */
export class ViewCache {
  private readonly entries = new Map<string, CacheEntry<unknown>>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  get<T>(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value as T;
  }

  set<T>(key: string, value: T, ttlSec: number): void {
    if (!(ttlSec > 0)) return;
    this.entries.set(key, { value, expiresAt: this.now() + ttlSec * 1000 });
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}

/**
 * Runtime 默认的归一化视图 TTL（秒），按能力分档（PPP spec §6.4）。
 * 实例级 `cacheTtlSec` 一旦显式传入，就覆盖这里所有档位。
 */
export const DEFAULT_VIEW_TTL_SEC: Record<string, number> = {
  home: 60,
  feed: 60,
  catalog: 60,
  categories: 600,
  detail: 300,
  comments: 60,
  search: 60,
};

/**
 * TTL = min(runtimeDefault[capability], peer 自声明 viewTtlSec)。
 * 自声明值优先于默认值压短；声明为 0 表示该能力不缓存。
 */
export function effectiveTtl(capability: string, runtimeTtlSec?: number, declaredTtlSec?: number): number {
  const runtime = runtimeTtlSec ?? DEFAULT_VIEW_TTL_SEC[capability] ?? 60;
  if (typeof declaredTtlSec === 'number' && Number.isFinite(declaredTtlSec) && declaredTtlSec >= 0) {
    return Math.min(runtime, declaredTtlSec);
  }
  return runtime;
}

export interface CacheEntry<T> {
    value: T;
    expiresAt: number;
}
/**
 * Runtime only caches normalized views, and never longer than the source declared.
 * Media/playback results are intentionally NOT stored here (URLs expire).
 */
export declare class ViewCache {
    private readonly now;
    private readonly entries;
    constructor(now?: () => number);
    get<T>(key: string): T | undefined;
    set<T>(key: string, value: T, ttlSec: number): void;
    delete(key: string): void;
    clear(): void;
    get size(): number;
}
/**
 * Runtime 默认的归一化视图 TTL（秒），按能力分档（PPP spec §6.4）。
 * 实例级 `cacheTtlSec` 一旦显式传入，就覆盖这里所有档位。
 */
export declare const DEFAULT_VIEW_TTL_SEC: Record<string, number>;
/**
 * TTL = min(runtimeDefault[capability], peer 自声明 viewTtlSec)。
 * 自声明值优先于默认值压短；声明为 0 表示该能力不缓存。
 */
export declare function effectiveTtl(capability: string, runtimeTtlSec?: number, declaredTtlSec?: number): number;
//# sourceMappingURL=cache.d.ts.map
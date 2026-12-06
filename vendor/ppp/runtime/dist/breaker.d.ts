export interface BreakerOptions {
    /** consecutive failures that open the circuit (default 5) */
    threshold?: number;
    /** first cooldown (default 60s) */
    cooldownMs?: number;
    /** cooldown cap (default 10min) */
    maxCooldownMs?: number;
    now?: () => number;
}
export type BreakerState = 'closed' | 'open' | 'half-open';
/**
 * 5 consecutive failures → open 60s. When the cooldown elapses one trial request is
 * allowed; if it fails the cooldown doubles (max 10min), if it succeeds everything resets.
 */
export declare class CircuitBreaker {
    private readonly threshold;
    private readonly baseCooldownMs;
    private readonly maxCooldownMs;
    private readonly now;
    private failures;
    private currentCooldownMs;
    private openedAt;
    private trialInFlight;
    private stateValue;
    constructor(options?: BreakerOptions);
    get state(): BreakerState;
    get consecutiveFailures(): number;
    get cooldownMs(): number;
    private refresh;
    /** false ⇒ skip this peer without touching the network */
    canRequest(): boolean;
    onSuccess(): void;
    onFailure(): void;
    reset(): void;
    snapshot(): {
        state: BreakerState;
        failures: number;
        cooldownMs: number;
        retryAt: number | null;
    };
}
//# sourceMappingURL=breaker.d.ts.map
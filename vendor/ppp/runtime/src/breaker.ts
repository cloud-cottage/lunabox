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
export class CircuitBreaker {
  private readonly threshold: number;
  private readonly baseCooldownMs: number;
  private readonly maxCooldownMs: number;
  private readonly now: () => number;
  private failures = 0;
  private currentCooldownMs: number;
  private openedAt = 0;
  private trialInFlight = false;
  private stateValue: BreakerState = 'closed';

  constructor(options: BreakerOptions = {}) {
    this.threshold = options.threshold ?? 5;
    this.baseCooldownMs = options.cooldownMs ?? 60_000;
    this.maxCooldownMs = options.maxCooldownMs ?? 600_000;
    this.now = options.now ?? (() => Date.now());
    this.currentCooldownMs = this.baseCooldownMs;
  }

  get state(): BreakerState {
    this.refresh();
    return this.stateValue;
  }

  get consecutiveFailures(): number {
    return this.failures;
  }

  get cooldownMs(): number {
    return this.currentCooldownMs;
  }

  private refresh(): void {
    if (this.stateValue === 'open' && this.now() >= this.openedAt + this.currentCooldownMs) {
      this.stateValue = 'half-open';
      this.trialInFlight = false;
    }
  }

  /** false ⇒ skip this peer without touching the network */
  canRequest(): boolean {
    this.refresh();
    if (this.stateValue === 'closed') return true;
    if (this.stateValue === 'open') return false;
    if (this.trialInFlight) return false;
    this.trialInFlight = true;
    return true;
  }

  onSuccess(): void {
    this.failures = 0;
    this.stateValue = 'closed';
    this.trialInFlight = false;
    this.currentCooldownMs = this.baseCooldownMs;
  }

  onFailure(): void {
    this.failures++;
    if (this.stateValue === 'half-open') {
      this.currentCooldownMs = Math.min(this.currentCooldownMs * 2, this.maxCooldownMs);
      this.stateValue = 'open';
      this.openedAt = this.now();
      this.trialInFlight = false;
      return;
    }
    if (this.stateValue === 'closed' && this.failures >= this.threshold) {
      this.stateValue = 'open';
      this.openedAt = this.now();
      this.currentCooldownMs = this.baseCooldownMs;
      this.trialInFlight = false;
    }
  }

  reset(): void {
    this.failures = 0;
    this.stateValue = 'closed';
    this.trialInFlight = false;
    this.currentCooldownMs = this.baseCooldownMs;
  }

  snapshot(): { state: BreakerState; failures: number; cooldownMs: number; retryAt: number | null } {
    this.refresh();
    return {
      state: this.stateValue,
      failures: this.failures,
      cooldownMs: this.currentCooldownMs,
      retryAt: this.stateValue === 'open' ? this.openedAt + this.currentCooldownMs : null,
    };
  }
}

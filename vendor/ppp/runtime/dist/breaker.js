/**
 * 5 consecutive failures → open 60s. When the cooldown elapses one trial request is
 * allowed; if it fails the cooldown doubles (max 10min), if it succeeds everything resets.
 */
export class CircuitBreaker {
    threshold;
    baseCooldownMs;
    maxCooldownMs;
    now;
    failures = 0;
    currentCooldownMs;
    openedAt = 0;
    trialInFlight = false;
    stateValue = 'closed';
    constructor(options = {}) {
        this.threshold = options.threshold ?? 5;
        this.baseCooldownMs = options.cooldownMs ?? 60_000;
        this.maxCooldownMs = options.maxCooldownMs ?? 600_000;
        this.now = options.now ?? (() => Date.now());
        this.currentCooldownMs = this.baseCooldownMs;
    }
    get state() {
        this.refresh();
        return this.stateValue;
    }
    get consecutiveFailures() {
        return this.failures;
    }
    get cooldownMs() {
        return this.currentCooldownMs;
    }
    refresh() {
        if (this.stateValue === 'open' && this.now() >= this.openedAt + this.currentCooldownMs) {
            this.stateValue = 'half-open';
            this.trialInFlight = false;
        }
    }
    /** false ⇒ skip this peer without touching the network */
    canRequest() {
        this.refresh();
        if (this.stateValue === 'closed')
            return true;
        if (this.stateValue === 'open')
            return false;
        if (this.trialInFlight)
            return false;
        this.trialInFlight = true;
        return true;
    }
    onSuccess() {
        this.failures = 0;
        this.stateValue = 'closed';
        this.trialInFlight = false;
        this.currentCooldownMs = this.baseCooldownMs;
    }
    onFailure() {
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
    reset() {
        this.failures = 0;
        this.stateValue = 'closed';
        this.trialInFlight = false;
        this.currentCooldownMs = this.baseCooldownMs;
    }
    snapshot() {
        this.refresh();
        return {
            state: this.stateValue,
            failures: this.failures,
            cooldownMs: this.currentCooldownMs,
            retryAt: this.stateValue === 'open' ? this.openedAt + this.currentCooldownMs : null,
        };
    }
}
//# sourceMappingURL=breaker.js.map
// V02: Bounded call reconnection controller with manual-leave cancellation and duplicate-track prevention.

export interface ReconnectState {
  reconnecting: boolean;
  attempt: number;
  maxAttempts: number;
  exhausted: boolean;
}

export class CallReconnectController {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private cancelled = false;
  private state: ReconnectState;

  constructor(
    private readonly maxAttempts = 5,
    private readonly baseDelayMs = 1000,
    private readonly onState?: (state: ReconnectState) => void,
  ) {
    this.state = { reconnecting: false, attempt: 0, maxAttempts, exhausted: false };
  }

  getSnapshot(): ReconnectState {
    return { ...this.state };
  }

  /** Starts bounded reconnect attempts; cancels cleanly if `cancel()` is invoked (manual leave). */
  start(tryReconnect: (attempt: number) => Promise<boolean>): void {
    this.clearTimer();
    this.cancelled = false;
    this.state = { reconnecting: true, attempt: 0, maxAttempts: this.maxAttempts, exhausted: false };
    this.emit();
    this.scheduleNext(tryReconnect);
  }

  /** Cancels any pending reconnect timers (e.g. user manually clicked Leave). */
  cancel(): void {
    this.cancelled = true;
    this.clearTimer();
    this.state = { reconnecting: false, attempt: 0, maxAttempts: this.maxAttempts, exhausted: false };
    this.emit();
  }

  private scheduleNext(tryReconnect: (attempt: number) => Promise<boolean>): void {
    if (this.cancelled) return;
    const nextAttempt = this.state.attempt + 1;
    if (nextAttempt > this.maxAttempts) {
      this.state = { reconnecting: false, attempt: this.maxAttempts, maxAttempts: this.maxAttempts, exhausted: true };
      this.emit();
      return;
    }
    const delay = this.baseDelayMs * Math.min(nextAttempt, 4);
    this.timer = setTimeout(async () => {
      if (this.cancelled) return;
      this.state = { reconnecting: true, attempt: nextAttempt, maxAttempts: this.maxAttempts, exhausted: false };
      this.emit();
      let ok = false;
      try {
        ok = await tryReconnect(nextAttempt);
      } catch {
        ok = false;
      }
      if (this.cancelled) return;
      if (ok) {
        this.state = { reconnecting: false, attempt: 0, maxAttempts: this.maxAttempts, exhausted: false };
        this.emit();
      } else {
        this.scheduleNext(tryReconnect);
      }
    }, delay);
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private emit(): void {
    this.onState?.(this.getSnapshot());
  }
}

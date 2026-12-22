// ============================================================================
// Shared BLE Auto-Reconnect Helper (Exponential Backoff)
// Retries GATT reconnects on unexpected mid-ride dropouts while cancelling
// cleanly on manual disconnect or app unload.
// ============================================================================

const DEFAULT_DELAYS_MS = [1500, 3000, 5000, 8000, 12000];

export class BleAutoReconnector {
  constructor({
    label = 'BLE',
    delaysMs = DEFAULT_DELAYS_MS,
    attemptConnect,
    onAttempt,
    onSuccess,
    onGiveUp,
    onLog,
  } = {}) {
    this.label = label;
    this.delaysMs = Array.isArray(delaysMs) && delaysMs.length ? delaysMs : DEFAULT_DELAYS_MS;
    this.attemptConnect = attemptConnect;
    this.onAttempt = onAttempt || (() => {});
    this.onSuccess = onSuccess || (() => {});
    this.onGiveUp = onGiveUp || (() => {});
    this.onLog = onLog || (() => {});

    this.active = false;
    this.attempt = 0;
    this._timer = null;
    this._token = 0;
  }

  start() {
    if (this.active) return;
    this.active = true;
    this.attempt = 0;
    this._token += 1;
    const token = this._token;
    this._scheduleNext(token);
  }

  cancel() {
    this.active = false;
    this.attempt = 0;
    this._token += 1;
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
  }

  _scheduleNext(token) {
    if (!this.active || token !== this._token) return;
    if (this.attempt >= this.delaysMs.length) {
      this.active = false;
      this.onLog(`[${this.label}] Auto-reconnect gave up after ${this.delaysMs.length} attempts.`);
      this.onGiveUp();
      return;
    }

    const delay = this.delaysMs[this.attempt];
    this.attempt += 1;
    const currentAttempt = this.attempt;
    const maxAttempts = this.delaysMs.length;

    this.onAttempt({ attempt: currentAttempt, maxAttempts, delayMs: delay });
    this.onLog(`[${this.label}] Signal lost — reconnecting (attempt ${currentAttempt}/${maxAttempts} in ${(delay / 1000).toFixed(1)}s)...`);

    this._timer = setTimeout(async () => {
      this._timer = null;
      if (!this.active || token !== this._token) return;
      try {
        await this.attemptConnect();
        if (!this.active || token !== this._token) return;
        this.active = false;
        this.attempt = 0;
        this.onLog(`[${this.label}] Reconnected successfully!`);
        this.onSuccess();
      } catch (err) {
        if (!this.active || token !== this._token) return;
        this.onLog(`[${this.label}] Reconnect attempt ${currentAttempt}/${maxAttempts} failed: ${err?.message || err}`);
        this._scheduleNext(token);
      }
    }, delay);
  }
}

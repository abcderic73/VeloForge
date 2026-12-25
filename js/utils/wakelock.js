// ============================================================================
// Screen Wake Lock Manager (keeps screen awake during active rides)
// ============================================================================

class WakeLockManager {
  constructor() {
    this.sentinel = null;
    this.desired = false;
    this.supported = 'wakeLock' in navigator;

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.desired) {
        this.acquire();
      }
    });
  }

  async acquire() {
    this.desired = true;
    try { window.veloforgeDesktop?.setWakeLock?.(true); } catch {}
    try { window.veloforgeMobile?.setWakeLock?.(true); } catch {}
    if (!this.supported) return Boolean(window.veloforgeDesktop?.setWakeLock || window.veloforgeMobile?.setWakeLock);
    try {
      this.sentinel = await navigator.wakeLock.request('screen');
      this.sentinel.addEventListener('release', () => {
        this.sentinel = null;
      });
      return true;
    } catch {
      return false;
    }
  }

  async release() {
    this.desired = false;
    try { window.veloforgeDesktop?.setWakeLock?.(false); } catch {}
    try { window.veloforgeMobile?.setWakeLock?.(false); } catch {}
    if (this.sentinel) {
      try {
        await this.sentinel.release();
      } catch {
        // ignore
      }
      this.sentinel = null;
    }
  }
}

export const wakeLock = new WakeLockManager();

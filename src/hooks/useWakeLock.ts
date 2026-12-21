import { useEffect } from 'react';

/** Without a touch for this long the recipe was probably just left open — let the phone sleep. */
const IDLE_MS = 60 * 60_000;

/**
 * Keeps the screen on while the component is mounted (recipe view: hands full of dough). The browser
 * drops the lock whenever the tab is hidden, so it is taken again on return; a refused request
 * (battery saver, no tap yet) is repeated with the next touch. Unsupported browsers: no effect.
 */
export function useWakeLock(): void {
  useEffect(() => {
    if (!('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let pending = false;
    let ended = false;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;

    const release = () => { void lock?.release().catch(() => {}); lock = null; };
    const acquire = async () => {
      if (ended || pending || document.visibilityState !== 'visible' || (lock && !lock.released)) return;
      pending = true;
      try {
        const next = await navigator.wakeLock.request('screen');
        if (ended) void next.release().catch(() => {});
        else lock = next;
      } catch { /* refused — the next touch tries again */ } finally { pending = false; }
    };
    const stayAwake = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(release, IDLE_MS);
      void acquire();
    };
    const onVisibility = () => { if (document.visibilityState === 'visible') stayAwake(); };

    stayAwake();
    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('pointerup', stayAwake);
    window.addEventListener('scroll', stayAwake, { capture: true, passive: true });
    return () => {
      ended = true;
      clearTimeout(idleTimer);
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('pointerup', stayAwake);
      window.removeEventListener('scroll', stayAwake, { capture: true });
      release();
    };
  }, []);
}

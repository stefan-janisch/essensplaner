import { useLayoutEffect } from 'react';
import type { RefObject } from 'react';

/**
 * Keeps `--side-top` on `target` at the distance from the top of the window to `anchor` (never below 0), so
 * CSS can let a sticky box end at the lower edge of the window while the page scrolls under it.
 */
export function useTopInWindow(anchor: RefObject<HTMLElement | null>, target: RefObject<HTMLElement | null>, enabled: boolean) {
  useLayoutEffect(() => {
    const from = anchor.current, to = target.current;
    if (!enabled || !from || !to) return;
    let last = -1;
    const update = () => {
      const top = Math.max(0, Math.round(from.getBoundingClientRect().top));
      if (top !== last) to.style.setProperty('--side-top', `${top}px`);
      last = top;
    };
    update();
    // The head above wraps, a hint appears: the anchor moves without scrolling.
    const observer = new ResizeObserver(update);
    observer.observe(from.parentElement ?? from);
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [anchor, target, enabled]);
}

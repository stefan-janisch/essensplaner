import { useSyncExternalStore } from 'react';

function subscribe(breakpoint: number, callback: () => void) {
  const mql = window.matchMedia(`(max-width: ${breakpoint}px)`);
  mql.addEventListener('change', callback);
  return () => mql.removeEventListener('change', callback);
}

/**
 * While printing, width queries see the paper (A4 with margins is narrower than 768 px). The layout
 * must not switch then: it would remount the page and close the dialog that is being printed.
 */
const onScreen = new Map<number, boolean>();
function isNarrow(breakpoint: number): boolean {
  const known = onScreen.get(breakpoint);
  if (known !== undefined && window.matchMedia('print').matches) return known;
  const narrow = window.matchMedia(`(max-width: ${breakpoint}px)`).matches;
  onScreen.set(breakpoint, narrow);
  return narrow;
}

export function useIsMobile(breakpoint = 768): boolean {
  return useSyncExternalStore(
    (callback) => subscribe(breakpoint, callback),
    () => isNarrow(breakpoint),
    () => false,
  );
}

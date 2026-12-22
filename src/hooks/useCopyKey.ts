import { useCallback, useEffect, useRef, useState } from 'react';

const isHeld = (e: Event | null) => !!e && 'metaKey' in e && (!!e.metaKey || ('ctrlKey' in e && !!e.ctrlKey));

/**
 * ⌘ or Ctrl during a drag, like in the Finder: it can be pressed and released on the way, what counts
 * is the moment of the drop (`heldRef`). `held` is for the display and keeps its last value after the
 * drop, so the overlay still knows how to leave. Mouse moves are read too: after ⌘-Tab no keyup arrives.
 */
export function useCopyKey(dragging: boolean) {
  const [held, setHeld] = useState(false);
  const heldRef = useRef(false);
  const read = useCallback((e: Event | null) => {
    heldRef.current = isHeld(e);
    setHeld(heldRef.current);
  }, []);
  useEffect(() => {
    if (!dragging) return;
    const events = ['keydown', 'keyup', 'mousemove', 'mouseup'] as const;
    // Capture on the window: runs before the drop is handled.
    events.forEach(type => window.addEventListener(type, read, true));
    return () => events.forEach(type => window.removeEventListener(type, read, true));
  }, [dragging, read]);
  return { held, heldRef, start: read };
}

import { useLayoutEffect } from 'react';
import type { RefObject } from 'react';

/**
 * Keeps `--room` on the box at the pixels between its top and the lower edge of the window, so CSS can
 * let it end there while the page scrolls. Plain pixels in an unregistered property: Safari 26.0 applies
 * its page zoom twice to lengths registered with @property.
 * The height of the box must not move its own top.
 */
export function useRoomBelow(box: RefObject<HTMLElement | null>, enabled: boolean) {
  useLayoutEffect(() => {
    const el = box.current;
    if (!enabled || !el) return;
    let last = -1;
    const update = () => {
      const room = Math.floor(window.innerHeight - Math.max(0, el.getBoundingClientRect().top));
      if (room !== last) el.style.setProperty('--room', `${room}px`);
      last = room;
    };
    update();
    // The head above wraps, a hint appears: the box moves without scrolling. Next frame, because the
    // new height must not count as a change of the page within the same observation.
    let frame = 0;
    const later = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(update); };
    const observer = new ResizeObserver(later);
    // Every ancestor and what stands before it: a page that fits the window can shift inside without growing.
    for (let node: Element | null = el; node && node !== document.documentElement; node = node.parentElement) {
      if (node !== el) observer.observe(node);
      for (let above = node.previousElementSibling; above; above = above.previousElementSibling) observer.observe(above);
    }
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', later);
    window.addEventListener('pageshow', later);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', later);
      window.removeEventListener('pageshow', later);
    };
  }, [box, enabled]);
}

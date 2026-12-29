import { useCallback, useState } from 'react';

// Widths of the shopping list from which two and three columns fit (as .shop-list in App.css).
const columnsFor = (width: number) => (width >= 896 ? 3 : width >= 576 ? 2 : 1);

/** How many columns of the shopping list fit into the element that gets the ref. */
export function useColumnCount(): [(el: HTMLElement | null) => (() => void) | undefined, number] {
  const [count, setCount] = useState(1);
  const ref = useCallback((el: HTMLElement | null) => {
    if (!el) return undefined;
    setCount(columnsFor(el.clientWidth));
    const observer = new ResizeObserver(([entry]) => setCount(columnsFor(entry.contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, count];
}

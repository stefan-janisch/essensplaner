import { useState } from 'react';

/**
 * Ticked items of a recipe (steps, ingredients), by index. They survive closing the recipe and a
 * reload (phones drop background tabs), but not until the next time it is cooked.
 */
const TTL_MS = 6 * 3600_000;
const STORAGE_KEY = 'essensplaner.ticks';

type Entry = [key: string, value: { at: number; items: number[] }];

function load(): Map<string, { at: number; items: number[] }> {
  try {
    const entries = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '[]') as Entry[];
    return new Map(entries.filter(([, v]) => Array.isArray(v.items) && typeof v.at === 'number'));
  } catch {
    return new Map();
  }
}

const memory = load();

const isFresh = (at: number) => Date.now() - at < TTL_MS;

function recall(key: string): ReadonlySet<number> {
  const entry = memory.get(key);
  return new Set(entry && isFresh(entry.at) ? entry.items : []);
}

function remember(key: string, items: ReadonlySet<number>): void {
  memory.set(key, { at: Date.now(), items: [...items] });
  for (const [k, v] of memory) if (!v.items.length || !isFresh(v.at)) memory.delete(k);
  try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify([...memory])); } catch { /* memory only */ }
}

/** `key` names the list; a key that changes with the list's content starts without ticks. */
export function useTicks(key: string): { ticked: ReadonlySet<number>; toggle: (index: number) => void } {
  const [state, setState] = useState(() => ({ key, items: recall(key) }));
  const current = state.key === key ? state : { key, items: recall(key) };
  if (current !== state) setState(current);
  const toggle = (index: number) => {
    const items = new Set(current.items);
    if (!items.delete(index)) items.add(index);
    remember(key, items);
    setState({ key, items });
  };
  return { ticked: current.items, toggle };
}

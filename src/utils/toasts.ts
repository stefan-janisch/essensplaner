import { useSyncExternalStore } from 'react';

/** Short message at the bottom of the screen, optionally with one action („Rückgängig“). */
export interface Toast {
  id: number;
  text: string;
  /** Second, quieter line. */
  detail?: string;
  action?: { label: string; onClick: () => void };
}

const DEFAULT_MS = 4000;

let toasts: Toast[] = [];
let nextId = 1;
const timers = new Map<number, number>();
const listeners = new Set<() => void>();

function set(next: Toast[]) {
  toasts = next;
  listeners.forEach(l => l());
}

export function dismissToast(id: number) {
  window.clearTimeout(timers.get(id));
  timers.delete(id);
  if (toasts.some(t => t.id === id)) set(toasts.filter(t => t.id !== id));
}

export function showToast(toast: Omit<Toast, 'id'>, ms = DEFAULT_MS): number {
  const id = nextId++;
  // Three at most: older ones have been on screen the longest.
  set([...toasts.slice(-2), { ...toast, id }]);
  timers.set(id, window.setTimeout(() => dismissToast(id), ms));
  return id;
}

export function useToasts(): Toast[] {
  return useSyncExternalStore(
    cb => { listeners.add(cb); return () => listeners.delete(cb); },
    () => toasts,
    () => toasts,
  );
}

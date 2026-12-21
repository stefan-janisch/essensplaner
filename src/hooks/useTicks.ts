import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { api } from '../api/client';

/**
 * Ticked items of a recipe (ingredients, steps), by position.
 * - With a plan: stored on the server per user, plan and recipe (`/api/plans/:id/ticks/:mealId`),
 *   so they stay until reset or the plan is gone, on every device. Loaded when the recipe opens,
 *   every tap is saved at once (the whole list, so a lost save is repaired by the next tap).
 * - Without one (🥢 wok draft, shared recipe page, no plan yet): sessionStorage for 6 h.
 * `content` is what the positions refer to (ingredient names, step text): a list whose content
 * changed starts without ticks.
 */
export type TickList = 'ingredients' | 'steps';
export type Ticks = { ticked: ReadonlySet<number>; toggle: (index: number) => void; clear: () => void };

type Stored = { signature: string; items: readonly number[]; at?: number };

const TICK_LISTS: TickList[] = ['ingredients', 'steps'];
const SESSION_TTL_MS = 6 * 3600_000;
const SESSION_STORAGE_KEY = 'essensplaner.ticks.v2';

/** Short hash of a list's content (FNV-1a) — the server only compares it. */
function contentSignature(content: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < content.length; i++) {
    hash ^= content.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${content.length.toString(36)}-${(hash >>> 0).toString(36)}`;
}

// One store for both kinds; keys `plan|<planId>|<mealId>|<list>` and `session|<recipeId>|<list>`.
const store = new Map<string, Stored>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(listener => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

const planKey = (planId: number, mealId: string, list: TickList) => `plan|${planId}|${mealId}|${list}`;
const ticksPath = (planId: number, mealId: string) => `/api/plans/${planId}/ticks/${encodeURIComponent(mealId)}`;

// --- Session (no plan) ---

const isFresh = (at: number | undefined) => at != null && Date.now() - at < SESSION_TTL_MS;

(function loadSession() {
  try {
    const entries = JSON.parse(sessionStorage.getItem(SESSION_STORAGE_KEY) ?? '[]') as [string, Stored][];
    for (const [key, value] of entries) {
      if (key.startsWith('session|') && Array.isArray(value.items) && isFresh(value.at)) store.set(key, value);
    }
  } catch { /* nothing kept */ }
})();

function persistSession(): void {
  const entries = [...store].filter(([key, v]) => key.startsWith('session|') && v.items.length && isFresh(v.at));
  try { sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(entries)); } catch { /* memory only */ }
}

// --- Plan (server) ---

const versions = new Map<string, number>();       // bumped by every local change
const saving = new Map<string, { next: Stored | null }>(); // running PUT + the state to send after it
const unsynced = new Set<string>();                // last save failed: local state wins over the server's
const loading = new Map<string, Promise<void>>();  // `<planId>|<mealId>` → running GET (both lists)

function save(planId: number, mealId: string, list: TickList, stored: Stored): void {
  const key = planKey(planId, mealId, list);
  const running = saving.get(key);
  if (running) { running.next = stored; return; }
  const job = { next: null as Stored | null };
  saving.set(key, job);
  const send = (state: Stored): Promise<void> =>
    api.put(ticksPath(planId, mealId), { list, signature: state.signature, items: state.items })
      .then(() => { unsynced.delete(key); }, () => { unsynced.add(key); })
      .then(() => {
        const next = job.next;
        job.next = null;
        if (next) return send(next);
        saving.delete(key);
      });
  void send(stored);
}

function loadPlanTicks(planId: number, mealId: string): void {
  const id = `${planId}|${mealId}`;
  if (loading.has(id)) return;
  const before = new Map(TICK_LISTS.map(list => [list, versions.get(planKey(planId, mealId, list)) ?? 0]));
  const request = api.get<{ ticks: Partial<Record<TickList, Stored>> }>(ticksPath(planId, mealId))
    .then(({ ticks }) => {
      for (const list of TICK_LISTS) {
        const key = planKey(planId, mealId, list);
        // Tapped meanwhile or still saving: this page's state is newer than the answer.
        if ((versions.get(key) ?? 0) !== before.get(list) || saving.has(key)) continue;
        const local = store.get(key);
        if (unsynced.has(key) && local) { save(planId, mealId, list, local); continue; }
        const remote = ticks?.[list];
        if (remote && typeof remote.signature === 'string' && Array.isArray(remote.items)) {
          store.set(key, { signature: remote.signature, items: remote.items });
        } else {
          store.delete(key);
        }
      }
      emit();
    })
    .catch(() => { /* offline or no access: keep what this page knows */ })
    .finally(() => { loading.delete(id); });
  loading.set(id, request);
}

/**
 * `recipeId` + `list` name the list, `content` what its positions refer to; with `planId` the
 * ticks belong to that plan (the caller makes sure the recipe may be read in it).
 */
export function useTicks(list: TickList, recipeId: string, content: string, planId?: number | null): Ticks {
  const signature = useMemo(() => contentSignature(content), [content]);
  const plan = planId != null && recipeId ? planId : null;
  const key = plan != null ? planKey(plan, recipeId, list) : `session|${recipeId}|${list}`;
  const stored = useSyncExternalStore(subscribe, () => store.get(key));

  useEffect(() => {
    if (plan != null) loadPlanTicks(plan, recipeId);
  }, [plan, recipeId]);

  const items = stored && stored.signature === signature && (plan != null || isFresh(stored.at)) ? stored.items : null;
  const ticked = useMemo<ReadonlySet<number>>(() => new Set(items ?? []), [items]);

  const write = (next: number[]) => {
    const state: Stored = plan != null ? { signature, items: next } : { signature, items: next, at: Date.now() };
    store.set(key, state);
    versions.set(key, (versions.get(key) ?? 0) + 1);
    if (plan != null) save(plan, recipeId, list, state);
    else persistSession();
    emit();
  };

  return {
    ticked,
    toggle: (index: number) => {
      const next = new Set(ticked);
      if (!next.delete(index)) next.add(index);
      write([...next].sort((a, b) => a - b));
    },
    clear: () => write([]),
  };
}

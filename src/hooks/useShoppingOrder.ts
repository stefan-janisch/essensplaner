import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { categoryLookup, standardGroups } from '../utils/shoppingCategories';
import type { CategoryMove, ShopGroup, ShopPreset } from '../utils/shoppingCategories';

/** 'az' = by name, 'standard' = built-in order of the categories, else the id of a preset. */
export type ShopSort = string;

interface OrderData { sort: ShopSort; presets: ShopPreset[]; moves: CategoryMove[] }
type Categories = Record<string, string>;

// Kept while the app is open, so the list doesn't build up anew on every visit of the page.
let cache: { userId: number; data: OrderData | null; automatic: Categories } | null = null;

const COLLAPSED_KEY = 'essensplaner_shop_collapsed';
function readCollapsed(): Set<string> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) || '[]');
    return new Set(Array.isArray(stored) ? stored.filter((k): k is string => typeof k === 'string') : []);
  } catch {
    return new Set();
  }
}

const nameKey = (name: string) => name.replace(/\s+/g, ' ').trim().slice(0, 200).toLowerCase();

/**
 * 🏬 Order of the shopping list: the presets of the user and of everyone they share a plan with,
 * the chosen one, and the category of every line in `names` (new ones are categorized by the AI
 * and stand under „Sonstiges“ until then). `active`: the list is open.
 */
export function useShoppingOrder(names: string[], active: boolean, planId: number | undefined) {
  const userId = useAuth().user?.id ?? 0;
  const known = cache?.userId === userId ? cache : null;
  const [data, setDataState] = useState<OrderData | null>(known?.data ?? null);
  const [automatic, setAutomaticState] = useState<Categories>(known?.automatic ?? {});
  const [failed, setFailed] = useState(false);
  /** The names of the last list whose known categories have arrived. */
  const [lookedUp, setLookedUp] = useState<string | null>(null);
  const [isSorting, setIsSorting] = useState(false);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  // Names the AI had no answer for: not asked again before the page is reloaded.
  const asked = useRef(new Set<string>());

  const setData = useCallback((next: OrderData) => {
    cache = { userId, data: next, automatic: cache?.userId === userId ? cache.automatic : {} };
    setDataState(next);
  }, [userId]);
  const addAutomatic = useCallback((found: Categories) => {
    const merged = { ...(cache?.userId === userId ? cache.automatic : {}), ...found };
    cache = { userId, data: cache?.userId === userId ? cache.data : null, automatic: merged };
    setAutomaticState(merged);
  }, [userId]);

  // Loaded on every opening and plan change: someone else may have changed a preset.
  useEffect(() => {
    if (!active) return;
    let current = true;
    api.get<OrderData>('/api/shopping')
      .then(d => { if (current) { setData(d); setFailed(false); } })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [active, planId, setData]);

  const sort = data?.sort ?? 'az';
  const byCategory = data !== null && sort !== 'az';
  const listNames = useMemo(() => [...new Set(names.map(nameKey))].sort(), [names]);
  const listKey = listNames.join('\n');

  useEffect(() => {
    if (!active || !byCategory) return;
    const wanted = listKey.split('\n').filter(n => n && !(cache?.userId === userId && cache.automatic[n]));
    if (wanted.length === 0) { setLookedUp(listKey); return; }
    let current = true;
    (async () => {
      try {
        const { categories, missing } = await api.post<{ categories: Categories; missing: string[] }>('/api/shopping/categories', { names: wanted.slice(0, 500) });
        if (!current) return;
        addAutomatic(categories);
        setLookedUp(listKey);
        const fresh = missing.filter(n => !asked.current.has(n)).slice(0, 300);
        if (fresh.length === 0) return;
        fresh.forEach(n => asked.current.add(n));
        setIsSorting(true);
        // Also kept when the list has changed meanwhile: the answer holds for every list.
        addAutomatic((await api.post<{ categories: Categories }>('/api/shopping/categorize', { names: fresh })).categories);
      } catch {
        if (current) setLookedUp(listKey); // the rest stays under „Sonstiges“
      } finally {
        setIsSorting(false);
      }
    })();
    return () => { current = false; };
  }, [active, byCategory, listKey, userId, addAutomatic]);

  const preset = data?.presets.find(p => String(p.id) === sort) ?? null;
  const groups: ShopGroup[] = useMemo(() => (preset && preset.groups.length > 0 ? preset.groups : standardGroups()), [preset]);
  const moves = data?.moves;
  const categoryOf = useMemo(() => categoryLookup(moves ?? [], automatic), [moves, automatic]);

  /** Someone moved the product; its category is not the automatic one. */
  const isMoved = useMemo(() => {
    const moved = categoryLookup(moves ?? [], {});
    return (name: string) => moved(name) !== null;
  }, [moves]);

  // Shown at once, taken back when the server refuses. Reads the cache, not a render's data: the
  // „Rückgängig“ of a message runs long after the render it was made in.
  const optimistic = useCallback(async (edit: (d: OrderData) => OrderData, send: () => Promise<unknown>) => {
    const before = cache?.userId === userId ? cache.data : null;
    if (!before) return;
    setData(edit(before));
    try {
      await send();
    } catch (err) {
      setData(before);
      throw err;
    }
  }, [userId, setData]);

  const chooseSort = useCallback((next: ShopSort) => optimistic(
    d => ({ ...d, sort: next }),
    () => api.put('/api/shopping/sort', { sort: next }),
  ), [optimistic]);

  /** For good, and for everyone the user shares a plan with. */
  const moveTo = useCallback((name: string, category: string) => optimistic(
    d => ({ ...d, moves: [...d.moves, { name: nameKey(name), category }] }),
    () => api.put('/api/shopping/category', { name, category }),
  ), [optimistic]);

  const savePreset = useCallback(async (id: number | null, name: string, next: ShopGroup[]) => {
    const body = { name, groups: next };
    setData(await (id === null ? api.post<OrderData>('/api/shopping/presets', body) : api.put<OrderData>(`/api/shopping/presets/${id}`, body)));
  }, [setData]);

  const deletePreset = useCallback(async (id: number) => {
    setData(await api.delete<OrderData>(`/api/shopping/presets/${id}`));
  }, [setData]);

  const toggleCollapsed = useCallback((key: string) => {
    setCollapsed(prev => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next].slice(-200))); } catch { /* this visit only */ }
      return next;
    });
  }, []);

  return {
    /** False for the short moment before the order is known; the list by name if it can't be loaded. */
    ready: failed || (data !== null && (!byCategory || lookedUp !== null)),
    /** Presets and moves can be changed. */
    available: data !== null,
    presets: data?.presets ?? [],
    sort, preset, byCategory, groups, categoryOf, isMoved, isSorting, collapsed,
    chooseSort, moveTo, savePreset, deletePreset, toggleCollapsed,
  };
}

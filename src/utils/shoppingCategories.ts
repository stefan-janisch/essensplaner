import { OTHER_CATEGORY, SHOP_CATEGORIES } from '../constants/shoppingCategories';
import { shoppingNameKey } from './shoppingListAggregator';

/**
 * 🏬 The shopping list in the order of a shop: which category a line belongs to, the sections of a
 * preset, their columns on wide screens, and the edits of a preset (ShopPresetDialog.tsx). Pure
 * functions, checked in scripts/test-shopping-list.js.
 */

/** Categories that lie together in the shop; `label` null = named after its categories. */
export interface ShopGroup { label: string | null; ids: string[] }

export interface ShopPreset {
  id: number;
  name: string;
  groups: ShopGroup[];
  isOwn: boolean;
  /** Set for presets of someone the user shares a plan with. */
  ownerEmail: string | null;
}

export type CategoryMove = { name: string; category: string };

const BY_ID = new Map([...SHOP_CATEGORIES, OTHER_CATEGORY].map(c => [c.id, c]));

export const categoryLabel = (id: string) => (BY_ID.get(id) ?? OTHER_CATEGORY).label;

/** Every category on its own, in the built-in order. */
export const standardGroups = (): ShopGroup[] => SHOP_CATEGORIES.map(c => ({ label: null, ids: [c.id] }));

/** „Käse“, „Milch & Eier“, „Obst, Gemüse & Kräuter“ — or the name the user gave the group. */
export function groupLabel(group: ShopGroup): string {
  if (group.label) return group.label;
  if (group.ids.length === 1) return categoryLabel(group.ids[0]);
  const names = group.ids.map(id => (BY_ID.get(id) ?? OTHER_CATEGORY).short);
  return `${names.slice(0, -1).join(', ')} & ${names[names.length - 1]}`;
}

/** Stays the same while the group holds the same categories, wherever it stands. */
export const groupKey = (group: ShopGroup) => [...group.ids].sort().join('+');

/**
 * Line name → category id: what someone moved the product to (`moves`, oldest first: the newest
 * wins), else the automatic one, else null (not categorized yet). Both match by shopping key, so
 * „majoran (getrocknet)“ also covers „Majoran getrocknet“.
 */
export function categoryLookup(moves: CategoryMove[], automatic: Record<string, string>): (name: string) => string | null {
  const byKey = new Map<string, string>();
  const known = (id: string) => BY_ID.has(id);
  for (const [name, id] of Object.entries(automatic)) if (known(id)) byKey.set(shoppingNameKey(name), id);
  for (const { name, category } of moves) if (known(category)) byKey.set(shoppingNameKey(name), category);
  return name => byKey.get(shoppingNameKey(name)) ?? null;
}

export interface ShopSection<T> { key: string; label: string; items: T[] }

/**
 * The lines in the order of the shop: one section per group that has any, „Sonstiges“ (also what
 * is not categorized yet) last. Inside a combined group the lines of one category stay together,
 * in the order the heading names them.
 */
export function shopSections<T extends { name: string }>(items: T[], groups: ShopGroup[], categoryOf: (name: string) => string | null): ShopSection<T>[] {
  const place = new Map(groups.flatMap((g, at) => g.ids.map((id, rank) => [id, { at, rank }] as const)));
  const buckets = new Map<number, { item: T; rank: number }[]>();
  for (const item of items) {
    const id = categoryOf(item.name);
    const { at, rank } = (id !== null ? place.get(id) : undefined) ?? { at: groups.length, rank: 0 };
    const bucket = buckets.get(at) ?? [];
    bucket.push({ item, rank });
    buckets.set(at, bucket);
  }
  return [...buckets].sort(([a], [b]) => a - b).map(([at, bucket]) => ({
    key: at < groups.length ? groupKey(groups[at]) : OTHER_CATEGORY.id,
    label: at < groups.length ? groupLabel(groups[at]) : OTHER_CATEGORY.label,
    items: bucket.sort((a, b) => a.rank - b.rank || a.item.name.localeCompare(b.item.name, 'de')).map(b => b.item),
  }));
}

/** A heading takes about this many lines. */
const HEAD_LINES = 1.6;

/**
 * Sections in `count` columns, read top to bottom and then to the right, none split; the split
 * with the shortest longest column. Counts every line, also of folded sections, so folding one
 * never moves the others to another column.
 */
export function sectionColumns<T>(sections: ShopSection<T>[], count: number): ShopSection<T>[][] {
  const size = sections.map(s => s.items.length + HEAD_LINES);
  // Smallest height that fits everything into `count` columns.
  const fits = (height: number) => {
    let columns = 1;
    let filled = 0;
    for (const h of size) {
      if (filled > 0 && filled + h > height) { columns++; filled = 0; }
      filled += h;
    }
    return columns <= count;
  };
  let low = Math.max(0, ...size);
  let high = size.reduce((a, b) => a + b, 0);
  while (high - low > 0.05) {
    const mid = (low + high) / 2;
    if (fits(mid)) high = mid; else low = mid;
  }
  const columns: ShopSection<T>[][] = [[]];
  let filled = 0;
  sections.forEach((s, i) => {
    if (filled > 0 && filled + size[i] > high + 0.05) { columns.push([]); filled = 0; }
    columns[columns.length - 1].push(s);
    filled += size[i];
  });
  return columns;
}

// --- Editing a preset ---

/** Puts the group `from` into the group `into`, which keeps its place and its own name. */
export function mergeGroups(groups: ShopGroup[], from: string, into: string): ShopGroup[] {
  const source = groups.find(g => groupKey(g) === from);
  if (!source || from === into) return groups;
  return groups.filter(g => g !== source).map(g => (groupKey(g) === into ? { ...g, ids: [...g.ids, ...source.ids] } : g));
}

/** Takes one category out of a combined group; it stands on its own right after it. */
export function splitGroup(groups: ShopGroup[], key: string, id: string): ShopGroup[] {
  return groups.flatMap(g => {
    if (groupKey(g) !== key || g.ids.length < 2 || !g.ids.includes(id)) return [g];
    const rest = g.ids.filter(x => x !== id);
    return [{ label: rest.length > 1 ? g.label : null, ids: rest }, { label: null, ids: [id] }];
  });
}

/** Renames a group; empty or the automatic name → automatic again. */
export function renameGroup(groups: ShopGroup[], key: string, label: string): ShopGroup[] {
  const name = label.replace(/\s+/g, ' ').trim().slice(0, 60);
  return groups.map(g => (groupKey(g) === key ? { ...g, label: name && name !== groupLabel({ ...g, label: null }) ? name : null } : g));
}

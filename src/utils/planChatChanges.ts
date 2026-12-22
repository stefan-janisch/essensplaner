import type { ExtraItem, Ingredient, Meal, MealPlan, MealPlanEntry, MealType, NutritionInfo } from '../types/index.js';
import { personsForDate } from './dayPersons';
import { formatValue } from './displayFormat';
import { dayLabel, dayNutrition, ingredientLine, planShopping, planSlots, slotLabel } from './planChatContext';
import type { PlanRefs, PlanSnapshot } from './planChatContext';
import { formatIngredientAmount } from './recipeQuantities';
import { formatAmounts, shoppingNameKey } from './shoppingListAggregator';

/**
 * 💬 Changes the plan chat proposes: the AI's list (tools of server/planChat.js) with its references
 * resolved, tried out on a copy of the plan (`applyToPlan`) to see what they do to the shopping list
 * and the days (`changeEffect`), and handed to the server as operations (server/planChanges.js).
 * Pure functions. Checks: scripts/test-plan-chat.js.
 */

// --- As the AI sends them ---

export type RawChange = {
  action: string;
  entry: string | null;
  recipe: string | null;
  date: string | null;
  meal: string | null;
  servings: number | null;
  persons: number | null;
  lines: string[] | null;
  text: string | null;
  amount: number | null;
  unit: string | null;
};
export type RawDraft = {
  key: string;
  based_on: string | null;
  name: string;
  servings: number;
  shopping: { amount: number; unit: string; name: string }[];
  kcal: number;
  protein: number;
  // Only in proposals, not when checking:
  category?: string;
  ingredients?: string[];
  recipeText?: string;
  prepTime?: number | null;
  totalTime?: number | null;
  changes?: string[];
};
export type RawProposal = { title: string; changes: RawChange[]; recipes: RawDraft[] };

// --- Resolved ---

/** Operations of POST /api/plans/:id/changes. `mealId` may still be the key of a draft („N1“). */
export type PlanOp =
  | { type: 'add'; date: string; mealType: MealType; mealId: string; servings: number }
  | { type: 'update'; entryId: number; mealId?: string; servings?: number; date?: string; mealType?: MealType }
  | { type: 'remove'; entryId: number }
  | { type: 'persons'; date: string; persons: number | null }
  | { type: 'note'; date: string; mealType: MealType; note: string }
  | { type: 'disable'; date: string; mealType: MealType; disabled: boolean }
  | { type: 'exclude'; name: string; excluded: boolean }
  | { type: 'extra'; category: ExtraItem['category']; name: string; amount: number; unit: string; courseId?: number }
  | { type: 'rename'; oldNames: string[]; newName: string };
/** What the server answers with to take changes back; sent back as it came. */
export type UndoOp = { type: string } & Record<string, unknown>;

export type PlanChange = {
  /** Where it happens („Di 5.1., Abendessen“); '' for the shopping list. */
  where: string;
  /** What happens, in one line. */
  text: string;
  ops: PlanOp[];
  /** Keys of the drafts it needs. */
  drafts: string[];
  /** The saved recipe it brings into the plan, to have a look at. */
  recipeId?: string;
};

/** A recipe written by the AI: an adapted version of `basedOn` or a new one. */
export type PlanDraft = {
  key: string;
  basedOn: string | null;
  basedOnName: string | null;
  /** The original is the user's own, so it can be changed itself. */
  canReplace: boolean;
  name: string;
  servings: number;
  category?: string;
  ingredients: string[];
  shopping: Ingredient[];
  recipeText: string;
  prepTime: number | null;
  totalTime: number | null;
  changes: string[];
  kcal: number;
  protein: number;
};

export type PlanProposal = {
  title: string;
  changes: PlanChange[];
  drafts: PlanDraft[];
  /** Changes that do not fit the plan (unknown reference, already cooked …). */
  problems: string[];
};

const WEEK_MEALS = new Set<string>(['breakfast', 'lunch', 'dinner', 'snacks', 'drinks']);
const COURSE_MEALS = new Set<string>(['food', 'drinks']);
const quote = (name: string) => `„${name}“`;
const portions = (n: number) => `${formatValue(n)} ${n === 1 ? 'Portion' : 'Portionen'}`;

function toDraft(raw: RawDraft, refs: PlanRefs, ownIds: Set<string>): PlanDraft | null {
  if (!/^N\d+$/.test(raw?.key ?? '') || !raw.name?.trim()) return null;
  const base = raw.based_on ? refs.meals.get(raw.based_on) : undefined;
  return {
    key: raw.key,
    basedOn: base?.id ?? null,
    basedOnName: base?.name ?? null,
    canReplace: !!base && ownIds.has(base.id),
    name: raw.name.trim().slice(0, 200),
    servings: Math.max(1, Math.round(Number(raw.servings) || 1)),
    category: raw.category,
    ingredients: (raw.ingredients ?? []).map(l => String(l).trim()).filter(Boolean),
    shopping: (raw.shopping ?? []).filter(s => s?.name?.trim()).map(s => ({ name: s.name.trim(), amount: Math.max(0, Number(s.amount) || 0), unit: s.unit })),
    recipeText: raw.recipeText?.trim() ?? '',
    prepTime: raw.prepTime ? Math.round(raw.prepTime) : null,
    totalTime: raw.totalTime ? Math.round(raw.totalTime) : null,
    changes: (raw.changes ?? []).map(c => String(c).trim()).filter(Boolean),
    kcal: Math.max(0, Math.round(Number(raw.kcal) || 0)),
    protein: Math.max(0, Math.round(Number(raw.protein) || 0)),
  };
}

/** The draft as a recipe of the tried-out plan: its shopping list and nutrition count, nothing else. */
function draftMeal(draft: PlanDraft, meals: Meal[]): Meal {
  const base = draft.basedOn ? meals.find(m => m.id === draft.basedOn) : undefined;
  const nutrition: NutritionInfo = { kcal: draft.kcal, protein: draft.protein, carbs: 0, fat: 0, fiber: 0, sugar: 0 };
  return {
    id: draft.key, name: draft.name, ingredients: draft.shopping, shoppingIngredients: draft.shopping, defaultServings: draft.servings,
    starred: false, subRecipes: base?.subRecipes, nutritionPerServing: draft.kcal > 0 ? nutrition : undefined,
  };
}

/** Resolves the AI's references against the state it was shown. What does not fit becomes a problem. */
export function resolveProposal(raw: RawProposal, snapshot: PlanSnapshot, refs: PlanRefs): PlanProposal {
  const { plan, meals, ownIds, defaultPersons } = snapshot;
  const isMenu = plan.planType === 'menu';
  const slots = new Set(planSlots(plan));
  const mealTypes = isMenu ? COURSE_MEALS : WEEK_MEALS;
  const mealById = new Map(meals.map(m => [m.id, m]));
  const drafts = (raw.recipes ?? []).flatMap(r => toDraft(r, refs, ownIds) ?? []);
  const draftByKey = new Map(drafts.map(d => [d.key, d]));
  const shopping = planShopping(snapshot);
  const allLines = [...shopping.buy, ...shopping.stock, ...shopping.excluded];
  // A new person count of the same proposal is the default portion count of that day.
  const newPersons = new Map((raw.changes ?? []).filter(c => c.action === 'persons' && c.date && c.persons).map(c => [c.date!, c.persons!]));
  const personsOn = (date: string) => newPersons.get(date) ?? personsForDate(plan, date, defaultPersons);

  const changes: PlanChange[] = [];
  const problems: string[] = [];
  /** Entries taken out so far: nothing else may happen to them. */
  const removed = new Set<number>();

  class Problem extends Error {}
  const fail = (message: string): never => { throw new Problem(message); };

  const entryOf = (c: RawChange): MealPlanEntry => {
    const entry = c.entry ? refs.entries.get(c.entry) : undefined;
    if (!entry || removed.has(entry.id)) return fail(`Der Eintrag ${c.entry ?? '(keiner)'} ist nicht im Plan.`);
    if (!entry.enabled) return fail(`${quote(mealById.get(entry.mealId)?.name ?? 'Das Gericht')} ist schon gekocht.`);
    return entry;
  };
  const recipeOf = (c: RawChange): { id: string; name: string; drafts: string[]; meal?: Meal } => {
    const draft = c.recipe ? draftByKey.get(c.recipe) : undefined;
    if (draft) return { id: draft.key, name: draft.name, drafts: [draft.key] };
    const meal = c.recipe ? refs.meals.get(c.recipe) : undefined;
    return meal ? { id: meal.id, name: meal.name, drafts: [], meal } : fail(`Das Rezept ${c.recipe ?? '(keines)'} gibt es nicht.`);
  };
  const slotOf = (c: RawChange): { date: string; mealType: MealType } => {
    if (!c.date || !slots.has(c.date)) return fail(`Der Tag ${c.date ?? '(keiner)'} gehört nicht zum Plan.`);
    if (!c.meal || !mealTypes.has(c.meal)) return fail(`Die Mahlzeit ${c.meal ?? '(keine)'} gibt es in diesem Plan nicht.`);
    return { date: c.date, mealType: c.meal as MealType };
  };
  const servingsOf = (value: number | null): number | undefined => {
    if (value === null || value === undefined) return undefined;
    return value > 0 && value <= 200 ? Math.round(value * 100) / 100 : fail(`${value} Portionen sind nicht möglich.`);
  };
  const linesOf = (c: RawChange) => {
    const keys = new Set((c.lines ?? []).map(shoppingNameKey));
    const found = allLines.filter(l => keys.has(l.key));
    return found.length ? found : fail(`${(c.lines ?? []).map(quote).join(', ') || 'Die Zutat'} steht nicht auf der Einkaufsliste.`);
  };
  const whereOf = (e: Pick<MealPlanEntry, 'date' | 'mealType'>) => slotLabel(plan, e.date, e.mealType);
  const nameOf = (e: MealPlanEntry) => mealById.get(e.mealId)?.name ?? 'Gericht';

  const resolve = (c: RawChange): PlanChange | null => {
    switch (c.action) {
      case 'replace': {
        const entry = entryOf(c), recipe = recipeOf(c);
        const before = mealById.get(entry.mealId);
        // A single ingredient counts in pieces or 100 g, not in portions.
        const otherKind = !!before?.isIngredient !== !!recipe.meal?.isIngredient;
        const servings = servingsOf(c.servings) ?? (otherKind ? personsOn(entry.date) : undefined);
        if (recipe.id === entry.mealId && (servings === undefined || servings === entry.servings)) return null;
        const count = servings !== undefined && servings !== entry.servings ? ` (${portions(servings)})` : '';
        return {
          where: whereOf(entry), text: `${nameOf(entry)} → ${recipe.name}${count}`, drafts: recipe.drafts, recipeId: recipe.meal?.id,
          ops: [{ type: 'update', entryId: entry.id, mealId: recipe.id, ...(servings !== undefined ? { servings } : {}) }],
        };
      }
      case 'add': {
        const slot = slotOf(c), recipe = recipeOf(c);
        const servings = servingsOf(c.servings) ?? personsOn(slot.date);
        return {
          where: whereOf(slot), text: `${recipe.name} dazu, ${portions(servings)}`, drafts: recipe.drafts, recipeId: recipe.meal?.id,
          ops: [{ type: 'add', ...slot, mealId: recipe.id, servings }],
        };
      }
      case 'remove': {
        const entry = entryOf(c);
        removed.add(entry.id);
        return { where: whereOf(entry), text: `${nameOf(entry)} aus dem Plan nehmen`, drafts: [], ops: [{ type: 'remove', entryId: entry.id }] };
      }
      case 'servings': {
        const entry = entryOf(c);
        const servings = servingsOf(c.servings) ?? fail('Die Portionen fehlen.');
        if (servings === entry.servings) return null;
        return { where: whereOf(entry), text: `${nameOf(entry)}: ${formatValue(entry.servings)} → ${portions(servings)}`, drafts: [], ops: [{ type: 'update', entryId: entry.id, servings }] };
      }
      case 'move': {
        const entry = entryOf(c), slot = slotOf(c);
        if (slot.date === entry.date && slot.mealType === entry.mealType) return null;
        const servings = servingsOf(c.servings);
        const count = servings !== undefined && servings !== entry.servings ? ` (${portions(servings)})` : '';
        return {
          where: whereOf(entry), text: `${nameOf(entry)} auf ${whereOf(slot)}${count}`, drafts: [],
          ops: [{ type: 'update', entryId: entry.id, date: slot.date, mealType: slot.mealType, ...(servings !== undefined ? { servings } : {}) }],
        };
      }
      case 'persons': {
        if (isMenu || !c.date || !slots.has(c.date)) return fail(`Für ${c.date ?? '(keinen Tag)'} kann keine Personenzahl gesetzt werden.`);
        const persons = Math.round(Number(c.persons));
        if (!(persons >= 1 && persons <= 50)) return fail('Die Personenzahl fehlt.');
        const before = personsForDate(plan, c.date, defaultPersons);
        if (before === persons) return null;
        return { where: dayLabel(plan, c.date), text: `${before} → ${persons} ${persons === 1 ? 'Person' : 'Personen'}`, drafts: [], ops: [{ type: 'persons', date: c.date, persons }] };
      }
      case 'skip': {
        const slot = slotOf(c);
        const entries = plan.entries.filter(e => e.date === slot.date && e.mealType === slot.mealType && e.enabled && !removed.has(e.id));
        entries.forEach(e => removed.add(e.id));
        return {
          where: whereOf(slot), text: `fällt aus${entries.length ? ` (${entries.map(nameOf).join(', ')} entfällt)` : ''}`, drafts: [],
          ops: [...entries.map(e => ({ type: 'remove' as const, entryId: e.id })), { type: 'disable', ...slot, disabled: true }],
        };
      }
      case 'note': {
        const slot = slotOf(c);
        const note = c.text?.trim() ?? '';
        const before = plan.slotNotes?.find(n => n.date === slot.date && n.mealType === slot.mealType)?.note ?? '';
        if (note === before) return null;
        return { where: whereOf(slot), text: note ? `Notiz: ${note}${before ? ` (statt „${before}“)` : ''}` : `Notiz löschen: ${before}`, drafts: [], ops: [{ type: 'note', ...slot, note }] };
      }
      case 'at_home': {
        const done = new Set((plan.excludedIngredients ?? []).map(shoppingNameKey));
        const lines = linesOf(c).filter(l => !done.has(l.key) && !shopping.stock.includes(l));
        if (!lines.length) return null;
        return { where: '', text: `Schon da, nicht kaufen: ${lines.map(l => l.name).join(', ')}`, drafts: [], ops: lines.map(l => ({ type: 'exclude', name: l.name, excluded: true })) };
      }
      case 'buy': {
        const name = c.text?.trim() || fail('Das Produkt fehlt.');
        const amount = Number(c.amount) > 0 ? Number(c.amount) : 1;
        const unit = c.unit || 'Stück';
        // A menu shows its extras with a course.
        const course = isMenu ? plan.courses?.find(x => `course_${x.id}` === c.date) ?? plan.courses?.[0] : undefined;
        return {
          where: course ? dayLabel(plan, `course_${course.id}`) : '', text: `Zusätzlich kaufen: ${formatIngredientAmount(amount, null, unit)} ${name}`, drafts: [],
          ops: [{ type: 'extra', category: course ? 'food' : 'misc', name, amount, unit, ...(course ? { courseId: course.id } : {}) }],
        };
      }
      case 'merge': {
        const newName = c.text?.trim() || fail('Der gemeinsame Name fehlt.');
        const lines = linesOf(c);
        const oldNames = [...new Set(lines.flatMap(l => l.rawNames))].filter(n => n !== newName);
        if (!oldNames.length) return null;
        const others = lines.map(l => l.name).filter(n => n !== newName);
        return { where: '', text: `${others.length ? others.map(quote).join(', ') : quote(oldNames[0])} heißt in allen Rezepten ${quote(newName)}`, drafts: [], ops: [{ type: 'rename', oldNames, newName }] };
      }
      default:
        return fail(`Unbekannte Änderung ${c.action}.`);
    }
  };

  for (const change of raw.changes ?? []) {
    try {
      const resolved = resolve(change);
      if (resolved) changes.push(resolved);
    } catch (e) {
      if (!(e instanceof Problem)) throw e;
      problems.push(e.message);
    }
  }
  const used = new Set(changes.flatMap(c => c.drafts));
  return { title: raw.title?.trim() || 'Vorschlag', changes, drafts: drafts.filter(d => used.has(d.key)), problems };
}

/** The operations of the chosen changes. Changes of an entry another one takes out are dropped. */
export function proposalOps(changes: PlanChange[]): PlanOp[] {
  const removed = new Set<number>();
  return changes.flatMap(c => c.ops).filter(op => {
    if (op.type !== 'update' && op.type !== 'remove') return true;
    if (removed.has(op.entryId)) return false;
    if (op.type === 'remove') removed.add(op.entryId);
    return true;
  });
}

// --- Trying out ---

/** The snapshot after the operations, computed like the server does it. */
export function applyToPlan(snapshot: PlanSnapshot, ops: PlanOp[], drafts: PlanDraft[]): PlanSnapshot {
  let meals = [...snapshot.meals, ...drafts.map(d => draftMeal(d, snapshot.meals))];
  const plan: MealPlan = {
    ...snapshot.plan, entries: [...snapshot.plan.entries], extras: [...(snapshot.plan.extras ?? [])], dayPersons: [...(snapshot.plan.dayPersons ?? [])],
    slotNotes: [...(snapshot.plan.slotNotes ?? [])], disabledSlots: [...(snapshot.plan.disabledSlots ?? [])], excludedIngredients: [...(snapshot.plan.excludedIngredients ?? [])],
  };
  const inSlot = (a: { date: string; mealType: MealType }) => (b: { date: string; mealType: MealType }) => a.date === b.date && a.mealType === b.mealType;
  let nextId = -1;
  for (const op of ops) {
    switch (op.type) {
      case 'add':
        plan.entries.push({ id: nextId--, date: op.date, mealType: op.mealType, mealId: op.mealId, servings: op.servings, enabled: true });
        plan.disabledSlots = plan.disabledSlots!.filter(s => !inSlot(op)(s));
        break;
      case 'update':
        plan.entries = plan.entries.map(e => (e.id === op.entryId
          ? { ...e, mealId: op.mealId ?? e.mealId, servings: op.servings ?? e.servings, date: op.date ?? e.date, mealType: op.mealType ?? e.mealType }
          : e));
        break;
      case 'remove':
        plan.entries = plan.entries.filter(e => e.id !== op.entryId);
        break;
      case 'persons':
        plan.dayPersons = plan.dayPersons!.filter(d => d.date !== op.date);
        if (op.persons !== null) plan.dayPersons.push({ date: op.date, persons: op.persons });
        break;
      case 'note':
        plan.slotNotes = plan.slotNotes!.filter(n => !inSlot(op)(n));
        if (op.note) plan.slotNotes.push({ date: op.date, mealType: op.mealType, note: op.note });
        break;
      case 'disable':
        plan.disabledSlots = plan.disabledSlots!.filter(s => !inSlot(op)(s));
        if (op.disabled) plan.disabledSlots.push({ date: op.date, mealType: op.mealType });
        break;
      case 'exclude':
        plan.excludedIngredients = plan.excludedIngredients!.filter(n => shoppingNameKey(n) !== shoppingNameKey(op.name));
        if (op.excluded) plan.excludedIngredients.push(op.name);
        break;
      case 'extra':
        plan.extras.push({ id: nextId--, category: op.category, name: op.name, amount: op.amount, unit: op.unit, enabled: true, courseId: op.courseId });
        break;
      case 'rename': {
        const names = new Set(op.oldNames);
        const renamed = (list: Ingredient[]) => list.map(i => (names.has(i.name) ? { ...i, name: op.newName } : i));
        meals = meals.map(m => (snapshot.ownIds.has(m.id) || /^N\d+$/.test(m.id)
          ? { ...m, ingredients: renamed(m.ingredients), shoppingIngredients: m.shoppingIngredients && renamed(m.shoppingIngredients) }
          : m));
        break;
      }
    }
  }
  return { ...snapshot, plan, meals };
}

export type PlanEffect = {
  /** Lines to buy. */
  before: number;
  after: number;
  /** Names no longer to buy, and new ones with their amount. */
  dropped: string[];
  added: string[];
  /** Lines that stay with another amount: „Milch: 1 l → 500 ml“. */
  amounts: string[];
  /** Days whose calories or protein change noticeably. */
  days: { date: string; label: string; before: { kcal: number; protein: number } | null; after: { kcal: number; protein: number } | null; target: { kcal: number; protein: number } }[];
};

const NOTICEABLE_KCAL = 25;
const NOTICEABLE_PROTEIN = 3;

export function changeEffect(snapshot: PlanSnapshot, changes: PlanChange[], drafts: PlanDraft[]): PlanEffect {
  const next = applyToPlan(snapshot, proposalOps(changes), drafts);
  const listBefore = planShopping(snapshot).buy, listAfter = planShopping(next).buy;
  const before = new Map(listBefore.map(i => [i.key, i])), after = new Map(listAfter.map(i => [i.key, i]));
  // „135 g + 2 Stück“ and „2 Stück + 135 g“ are the same.
  const amountsOf = (i: (typeof listAfter)[number]) => formatAmounts({ ...i, amounts: [...i.amounts].sort((a, b) => a.unit.localeCompare(b.unit)) });
  const withAmount = (i: (typeof listAfter)[number]) => [i.name, formatAmounts(i)].filter(Boolean).join(': ');
  const days = (snapshot.plan.planType === 'menu' ? [] : planSlots(next.plan)).flatMap(date => {
    const a = dayNutrition(snapshot, date), b = dayNutrition(next, date);
    const changed = Math.abs((a?.kcal ?? 0) - (b?.kcal ?? 0)) >= NOTICEABLE_KCAL || Math.abs((a?.protein ?? 0) - (b?.protein ?? 0)) >= NOTICEABLE_PROTEIN;
    if (!changed) return [];
    const target = snapshot.targetsForDate(date);
    return [{ date, label: dayLabel(snapshot.plan, date), before: a, after: b, target: { kcal: Math.round(target.kcal), protein: Math.round(target.protein) } }];
  });
  return {
    before: listBefore.length,
    after: listAfter.length,
    dropped: listBefore.filter(i => !after.has(i.key)).map(i => i.name),
    added: listAfter.filter(i => !before.has(i.key)).map(withAmount),
    amounts: listAfter.flatMap(i => {
      const old = before.get(i.key);
      return old && amountsOf(old) !== amountsOf(i) ? [`${i.name}: ${amountsOf(old) || '–'} → ${amountsOf(i) || '–'}`] : [];
    }),
    days,
  };
}

const dayValues = (n: { kcal: number; protein: number } | null) => (n ? `${n.kcal} kcal, ${n.protein} g Protein` : 'nichts');

/** Answer to the check_changes tool: every option with its effect, computed one by one. */
export function checkResult(options: { label: string; changes: RawChange[]; recipes: RawDraft[] }[], snapshot: PlanSnapshot, refs: PlanRefs): string {
  return options.map(option => {
    const { changes, drafts, problems } = resolveProposal({ title: option.label, changes: option.changes, recipes: option.recipes }, snapshot, refs);
    const effect = changeEffect(snapshot, changes, drafts);
    const max = 25;
    const list = (items: string[]) => (items.length > max ? `${items.slice(0, max).join('; ')} … (${items.length})` : items.join('; ') || '–');
    return [
      `### ${option.label}`,
      ...problems.map(p => `Nicht möglich: ${p}`),
      changes.length === 0 ? 'Keine wirksame Änderung.' : [
        `Einkaufsliste: ${effect.before} → ${effect.after} Zeilen`,
        `Fällt weg: ${list(effect.dropped)}`,
        `Kommt dazu: ${list(effect.added)}`,
        effect.amounts.length ? `Andere Mengen: ${list(effect.amounts)}` : '',
        ...effect.days.map(d => `${d.label} pro Person: ${dayValues(d.before)} → ${dayValues(d.after)} (Ziel ${d.target.kcal} kcal, ${d.target.protein} g)`),
      ].filter(Boolean).join('\n'),
    ].join('\n');
  }).join('\n\n');
}

/** A proposal that is still open, for the prompt: follow-up wishes build on it. */
export function pendingText(p: PlanProposal, refs: PlanRefs): string {
  const drafts = p.drafts.map(d => [
    `### ${d.key} ${d.name}${d.basedOn ? ` (angepasste Fassung von ${refs.mealRef(d.basedOn) ?? d.basedOnName})` : ' (neues Rezept)'}, ${portions(d.servings)}, pro Portion ${d.kcal} kcal, ${d.protein} g Protein`,
    `Zutaten: ${d.ingredients.join('; ')}`,
    `Einkauf: ${d.shopping.map(ingredientLine).join('; ')}`,
    `Zubereitung:\n${d.recipeText}`,
  ].join('\n'));
  return [`Titel: ${p.title}`, ...p.changes.map(c => `- ${[c.where, c.text].filter(Boolean).join(': ')}`), ...drafts].join('\n');
}

/** Names behind the references of a request, for cleaning the AI's text (`withoutRefs`). */
export function refNames(refs: PlanRefs, drafts: Pick<PlanDraft, 'key' | 'name'>[] = []): Record<string, string> {
  const names: Record<string, string> = {};
  refs.meals.forEach((meal, ref) => { names[ref] = meal.name; });
  refs.entries.forEach((entry, ref) => {
    const mealRef = refs.mealRef(entry.mealId);
    if (mealRef) names[ref] = names[mealRef];
  });
  drafts.forEach(d => { names[d.key] = d.name; });
  return names;
}


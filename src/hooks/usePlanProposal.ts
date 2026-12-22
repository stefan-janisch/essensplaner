import { useMemo } from 'react';
import { api } from '../api/client';
import { RECIPE_ENGINE_VERSION } from '../constants/recipeEngine';
import { useMealPlan } from '../context/MealPlanContext';
import type { Ingredient, Meal } from '../types/index.js';
import { basePlan } from '../utils/planChatContext';
import type { PlanSnapshot } from '../utils/planChatContext';
import { proposalOps } from '../utils/planChatChanges';
import type { PlanDraft, PlanEffect, PlanProposal, UndoOp } from '../utils/planChatChanges';

/**
 * What happens with a recipe the AI wrote: only for this plan (a recipe hidden from the recipe
 * views), or for good — the original is changed, a new recipe is listed.
 */
export type DraftScope = 'plan' | 'recipes';
type ChangedFields = Pick<Meal, 'name' | 'ingredients' | 'shoppingIngredients' | 'recipeText' | 'defaultServings' | 'prepTime' | 'totalTime'>;

/** A proposal in the conversation, with the user's choices and what is needed to take it back. */
export type ChatProposal = PlanProposal & {
  /** Indexes of the changes the user switched off. */
  off: number[];
  scopes: Record<string, DraftScope>;
  applied?: { undo: UndoOp[]; created: { id: string; listed: boolean }[]; changed: { id: string; before: ChangedFields }[]; effect: PlanEffect };
};

/** The active plan as the chat works on it; null while it is loading. */
export function usePlanSnapshot(): PlanSnapshot | null {
  const { activePlan, allMealsForActivePlan, ownRecipes, quickMeals, today, defaultServings, pantryStaples, targetsForDate } = useMealPlan();
  return useMemo(() => (activePlan?.entries ? {
    plan: basePlan(activePlan), meals: allMealsForActivePlan, ownIds: new Set([...ownRecipes, ...quickMeals].map(m => m.id)),
    today, defaultPersons: defaultServings, pantryStaples, targetsForDate,
  } : null), [activePlan, allMealsForActivePlan, ownRecipes, quickMeals, today, defaultServings, pantryStaples, targetsForDate]);
}

/** Applies a proposal of the plan chat and takes it back. */
export function usePlanProposal() {
  const { addMeal, duplicateMeal, updateMeal, deleteMeal, applyPlanChanges, allMealsForActivePlan, ownRecipes } = useMealPlan();

  const parse = async (draft: PlanDraft): Promise<Ingredient[]> => {
    const parsed = await api.post<{ ingredients: Ingredient[] }>('/api/parse-ingredients', { ingredientText: draft.ingredients.join('\n') });
    if (!parsed.ingredients?.length) throw new Error(`Die Zutaten von „${draft.name}“ konnten nicht gelesen werden.`);
    return parsed.ingredients;
  };

  const create = async (draft: PlanDraft, ingredients: Ingredient[], scope: DraftScope): Promise<Meal> => {
    const base = draft.basedOn ? allMealsForActivePlan.find(m => m.id === draft.basedOn) : undefined;
    const fields = {
      name: draft.name, ingredients, shoppingIngredients: draft.shopping, recipeText: draft.recipeText || base?.recipeText, defaultServings: draft.servings,
      prepTime: draft.prepTime ?? base?.prepTime, totalTime: draft.totalTime ?? base?.totalTime, hiddenFromRecipes: scope === 'plan' ? true : undefined,
    };
    const meal = base && draft.canReplace
      ? await duplicateMeal(base.id, { ...fields, starred: false, rating: undefined }, { source: 'chat' })
      : await addMeal({ ...fields, starred: false, category: draft.category ?? base?.category, tags: base?.tags, engineVersion: RECIPE_ENGINE_VERSION }, { source: base ? 'chat' : 'ai-generate' });
    if (!meal) throw new Error(`„${draft.name}“ konnte nicht gespeichert werden.`);
    return meal;
  };

  const restore = (id: string, before: ChangedFields) => updateMeal(id, { ...before, shoppingIngredients: before.shoppingIngredients ?? [] }, { source: 'edit' });

  /** All or nothing: whatever was created goes again when the plan cannot be changed. */
  const apply = async (p: ChatProposal, effect: PlanEffect): Promise<NonNullable<ChatProposal['applied']>> => {
    const changes = p.changes.filter((_, i) => !p.off.includes(i));
    const keys = new Set(changes.flatMap(c => c.drafts));
    const drafts = p.drafts.filter(d => keys.has(d.key));
    const parsed = await Promise.all(drafts.map(parse));

    const mealIds = new Map<string, string>();
    const created: { id: string; listed: boolean }[] = [];
    const changed: { id: string; before: ChangedFields }[] = [];
    let undo: UndoOp[] = [];
    const replaced: { id: string; draft: PlanDraft; ingredients: Ingredient[]; before: ChangedFields }[] = [];
    try {
      for (const [i, draft] of drafts.entries()) {
        const scope = p.scopes[draft.key] ?? 'plan';
        const original = scope === 'recipes' && draft.canReplace ? ownRecipes.find(m => m.id === draft.basedOn) : undefined;
        if (original) {
          const { name, ingredients, shoppingIngredients, recipeText, defaultServings, prepTime, totalTime } = original;
          replaced.push({ id: original.id, draft, ingredients: parsed[i], before: { name, ingredients, shoppingIngredients, recipeText, defaultServings, prepTime, totalTime } });
          mealIds.set(draft.key, original.id);
        } else {
          const meal = await create(draft, parsed[i], scope);
          created.push({ id: meal.id, listed: scope === 'recipes' });
          mealIds.set(draft.key, meal.id);
        }
      }
      undo = await applyPlanChanges(proposalOps(changes).map(op => (
        'mealId' in op && op.mealId && mealIds.has(op.mealId) ? { ...op, mealId: mealIds.get(op.mealId)! } : op
      )));
      for (const { id, draft, ingredients, before } of replaced) {
        const saved = await updateMeal(id, {
          name: before.name, ingredients, shoppingIngredients: draft.shopping, recipeText: draft.recipeText || before.recipeText,
          defaultServings: draft.servings, prepTime: draft.prepTime ?? before.prepTime, totalTime: draft.totalTime ?? before.totalTime,
        }, { source: 'chat' });
        if (!saved) throw new Error(`„${before.name}“ konnte nicht gespeichert werden.`);
        changed.push({ id, before });
      }
      return { undo, created, changed, effect };
    } catch (e) {
      if (undo.length) await applyPlanChanges(undo, true).catch(() => { /* the message below says it */ });
      for (const { id, before } of changed) await restore(id, before);
      await Promise.all(created.map(({ id }) => deleteMeal(id, true).catch(() => { /* stays hidden */ })));
      throw e;
    }
  };

  const undo = async ({ undo: ops, created, changed }: NonNullable<ChatProposal['applied']>) => {
    if (ops.length) await applyPlanChanges(ops, true);
    for (const { id, before } of changed) {
      if (ownRecipes.some(m => m.id === id) && !await restore(id, before)) throw new Error(`„${before.name}“ konnte nicht zurückgesetzt werden.`);
    }
    // Recipes made for the proposal go — unless the user has listed them since or planned them elsewhere.
    for (const { id, listed } of created) {
      const meal = ownRecipes.find(m => m.id === id);
      if (meal && (listed || meal.hiddenFromRecipes)) await deleteMeal(id, true);
    }
  };

  return { apply, undo };
}

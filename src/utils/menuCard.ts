import type { Meal, MealPlan } from '../types/index.js';

/** One line of the printed menu card. `key` stays the same while the menu changes around it. */
export interface MenuCardLine {
  key: string;
  kind: 'dish' | 'side' | 'drink';
  /** As in the plan; the card may say it differently. */
  text: string;
}
export interface MenuCardCourse {
  id: number;
  label: string;
  lines: MenuCardLine[];
}

/** What the user made of the card: own words, and what it shows. Kept on this device per plan. */
export interface MenuCardSettings {
  title: string;
  subtitle: string;
  /** Line key → own text; empty = leave the line out. */
  texts: Record<string, string>;
  showLabels: boolean;
  showDrinks: boolean;
}

/** „Klare Rindsuppe (Druckkochtopf 6 L)“ → „Klare Rindsuppe“: such notes are for the cook. */
export const dishName = (name: string) => name.replace(/\s*\([^()]*\)\s*$/, '').trim() || name;

/** The courses of a menu plan in order, each with its dishes, sides and drinks (no amounts). */
export function menuCardCourses(plan: MealPlan, meals: Meal[]): MenuCardCourse[] {
  const names = new Map(meals.map(m => [m.id, m.name]));
  return [...(plan.courses || [])].sort((a, b) => a.sortOrder - b.sortOrder).map(course => {
    const entries = (plan.entries || []).filter(e => e.date === `course_${course.id}` && names.has(e.mealId));
    const extras = (plan.extras || []).filter(e => e.courseId === course.id);
    const recipe = (kind: MenuCardLine['kind']) => (e: typeof entries[number]): MenuCardLine => ({ key: `e${e.id}`, kind, text: dishName(names.get(e.mealId)!) });
    const extra = (kind: MenuCardLine['kind']) => (e: typeof extras[number]): MenuCardLine => ({ key: `x${e.id}`, kind, text: e.name });
    return {
      id: course.id,
      label: course.label,
      lines: [
        ...entries.filter(e => e.mealType !== 'drinks').map(recipe('dish')),
        ...extras.filter(e => e.category !== 'drinks').map(extra('side')),
        ...entries.filter(e => e.mealType === 'drinks').map(recipe('drink')),
        ...extras.filter(e => e.category === 'drinks').map(extra('drink')),
      ],
    };
  });
}

/** The courses as they are printed: own words in, empty lines and empty courses out. */
export function printedCourses(courses: MenuCardCourse[], settings: MenuCardSettings): MenuCardCourse[] {
  return courses
    .map(c => ({
      ...c,
      lines: c.lines
        .map(l => ({ ...l, text: (settings.texts[l.key] ?? l.text).trim() }))
        .filter(l => l.text && (settings.showDrinks || l.kind !== 'drink')),
    }))
    .filter(c => c.lines.length > 0);
}

const storageKey = (planId: number) => `menu-card:${planId}`;

export function loadMenuCard(plan: MealPlan): MenuCardSettings {
  const fresh: MenuCardSettings = { title: plan.name, subtitle: '', texts: {}, showLabels: true, showDrinks: true };
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey(plan.id)) ?? 'null') as Partial<MenuCardSettings> | null;
    return saved && typeof saved === 'object' ? { ...fresh, ...saved, texts: { ...saved.texts } } : fresh;
  } catch {
    return fresh;
  }
}

export function saveMenuCard(planId: number, settings: MenuCardSettings) {
  try {
    localStorage.setItem(storageKey(planId), JSON.stringify(settings));
  } catch {
    // Private mode or full storage: the card still prints, it is just not remembered.
  }
}

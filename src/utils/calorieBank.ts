import type { FitnessGoal, NutritionTargets } from '../types/index.js';
import type { NutritionLogEntry } from './monthlyReport';

/**
 * Calorie bank — evens out cheat days: completed days that missed the day target in the "wrong"
 * direction (over it when cutting/maintaining, under it when bulking) build up a balance, which
 * the next days work off with a small, capped correction of their kcal target.
 *
 * - Window: only the last `windowDays` completed days (before today, after a reset) count;
 *   what is older is let go.
 * - No credit: the balance never goes below 0, so days on the "good" side only work off an
 *   existing balance — they do not build a buffer for later.
 * - Days are measured against their NORMAL target (never the corrected one), so working off
 *   really lowers the balance and past scores never change.
 * - Spread over `spreadDays` after the last day that added to it, capped per day.
 * - Recomputed every day from the log; nothing is scheduled or stored.
 */
export type CalorieBankSettings = {
  enabled: boolean;
  windowDays: 14 | 28;
  spreadDays: 3 | 5 | 7 | 14;
  maxPerDay: 200 | 300 | 400;
  /** Days before this date are ignored ("Konto zurücksetzen"). */
  resetAt: string | null;
};

export const DEFAULT_CALORIE_BANK: CalorieBankSettings = {
  enabled: false, windowDays: 14, spreadDays: 7, maxPerDay: 300, resetAt: null,
};

/** A day counts only when it looks fully logged: ≥ 2 meals (drinks aside) and ≥ 50 % of the target. */
const MIN_MEALS = 2;
const MIN_SHARE = 0.5;
/** Corrections never push the target below this share of the BMR. */
const BMR_FLOOR = 0.9;
/** Minimum carbs (g) and fat (g/kg) when a correction lowers the target. */
const MIN_CARBS_G = 50;
const MIN_FAT_G_PER_KG = 0.7;

/** One day of the projected plan (assuming every corrected target is met). */
export type CalorieBankDay = {
  date: string;
  /** Normal kcal target of the day. */
  baseKcal: number;
  /** Target after the correction. */
  targetKcal: number;
  /** Correction the spread asks for / what the target actually changes (unsigned kcal). */
  planned: number;
  applied: number;
  /** The floor (90 % BMR) or macro minimums cut the correction short. */
  limited: boolean;
  /** Open balance at the start of the day and after it. */
  balanceBefore: number;
  balanceAfter: number;
  /** kcal let go this day because an old day left the window. */
  expired: number;
};

export type CalorieBank = {
  /** kcal still to work off (≥ 0). */
  balance: number;
  /** −1: targets go down (cut/maintain), +1: up (bulk). */
  direction: -1 | 1;
  /** First counted day that added to the current balance, for "seit …". */
  since: string | null;
  /** Floor for lowered targets (90 % BMR), null without profile or when bulking. */
  floorKcal: number | null;
  /** Signed kcal change of a day's target (0 for past days or when nothing is open). */
  correctionFor: (date: string) => number;
  /**
   * The day's correction in detail: `planned` = what the spread asks for, `applied` = what the
   * target actually changes (both unsigned); `limited` when the floor (90 % BMR) or the macro
   * minimums cut it short — the difference stays open on the account.
   */
  detailFor: (date: string) => { planned: number; applied: number; limited: boolean; floorKcal: number | null };
  /** The day's targets with the correction applied (unchanged when there is none). */
  adjust: (date: string, targets: NutritionTargets) => NutritionTargets;
  /**
   * Day-by-day projection from today, assuming every corrected target is met — the same
   * computation the app runs each morning. `exampleExtra` adds a hypothetical cheat day of that
   * many kcal yesterday (to show what the settings would do when nothing is open).
   */
  plan: (days: number, exampleExtra?: number, override?: Partial<CalorieBankSettings>) => CalorieBankDay[];
};

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  return Math.round((new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86400000);
}

type DayIntake = { kcal: number; meals: number };

/** How many days ahead targets follow the projection (beyond that: no correction). */
const PROJECTION_DAYS = 60;

export function buildCalorieBank({ logs, today, settings, goal, baseTargetsFor, bmr, weightKg }: {
  logs: NutritionLogEntry[];
  today: string;
  settings: CalorieBankSettings;
  goal: FitnessGoal;
  /** Normal day target (without any correction). */
  baseTargetsFor: (date: string) => NutritionTargets;
  bmr: number | null;
  weightKg: number | null;
}): CalorieBank {
  const direction: -1 | 1 = goal === 'bulk' ? 1 : -1;
  const floorKcal = direction === -1 && bmr ? Math.round(bmr * BMR_FLOOR) : null;

  const baseCache = new Map<string, NutritionTargets>();
  const base = (date: string) => {
    let t = baseCache.get(date);
    if (!t) { t = baseTargetsFor(date); baseCache.set(date, t); }
    return t;
  };

  // Per-person intake and meal count per day (drinks are not meals).
  const loggedDays = new Map<string, DayIntake>();
  for (const row of logs) {
    if (row.date >= today || !row.nutritionPerServing) continue;
    const day = loggedDays.get(row.date) ?? { kcal: 0, meals: 0 };
    day.kcal += (row.nutritionPerServing.kcal * row.servings) / Math.max(1, row.persons);
    if (row.mealType !== 'drinks') day.meals++;
    loggedDays.set(row.date, day);
  }

  /** Balance at the start of `date`: running sum over the window before it, floored at 0. */
  const balanceAt = (days: Map<string, DayIntake>, date: string, cfg: CalorieBankSettings = settings) => {
    let start = addDays(date, -cfg.windowDays);
    if (cfg.resetAt && cfg.resetAt > start) start = cfg.resetAt;
    let balance = 0;
    let since: string | null = null;
    let lastIncrease: string | null = null;
    for (const d of [...days.keys()].filter(d => d >= start && d < date).sort()) {
      const day = days.get(d)!;
      const target = base(d).kcal;
      if (day.meals < MIN_MEALS || day.kcal < target * MIN_SHARE) continue;
      // Positive = in the wrong direction (over when cutting, under when bulking).
      const miss = goal === 'bulk' ? target - day.kcal : day.kcal - target;
      const next = Math.max(0, balance + miss);
      if (balance === 0 && next > 0) since = d;
      if (next > balance) lastIncrease = d;
      if (next === 0) since = null;
      balance = next;
    }
    return { balance, since, lastIncrease };
  };

  /** Apply a correction of `delta` kcal to the targets (floor and macro minimums respected). */
  const applyDelta = (targets: NutritionTargets, delta: number): NutritionTargets => {
    if (delta <= 0) return targets;
    if (direction === -1) {
      if (floorKcal) delta = Math.min(delta, Math.max(0, targets.kcal - floorKcal));
      // Protein stays; carbs first, then fat.
      const carbsCut = Math.min(delta, Math.max(0, (targets.carbs - MIN_CARBS_G) * 4));
      const fatMin = weightKg ? weightKg * MIN_FAT_G_PER_KG : targets.fat * 0.8;
      const fatCut = Math.min(delta - carbsCut, Math.max(0, (targets.fat - fatMin) * 9));
      const applied = Math.round(carbsCut + fatCut);
      if (applied <= 0) return targets;
      return {
        ...targets,
        kcal: targets.kcal - applied,
        carbs: Math.round(targets.carbs - carbsCut / 4),
        fat: Math.round(targets.fat - fatCut / 9),
      };
    }
    const applied = Math.round(delta);
    return { ...targets, kcal: targets.kcal + applied, carbs: Math.round(targets.carbs + applied / 4) };
  };

  // Day by day: compute the balance as the app would that morning, apply the correction, and
  // assume the corrected target is eaten (a fully logged day) — exactly the daily recomputation.
  // `cfg` lets the settings UI preview other option values ("what would 14 days do?").
  const simulate = (n: number, exampleExtra = 0, cfg: CalorieBankSettings = settings): CalorieBankDay[] => {
    const days = new Map(loggedDays);
    if (exampleExtra > 0) {
      const y = addDays(today, -1);
      const t = base(y).kcal;
      days.set(y, { kcal: goal === 'bulk' ? t - exampleExtra : t + exampleExtra, meals: MIN_MEALS });
    }
    const rows: CalorieBankDay[] = [];
    let prevAfter: number | null = null;
    for (let k = 0; k < n; k++) {
      const date = addDays(today, k);
      const { balance, lastIncrease } = balanceAt(days, date, cfg);
      const paidDays = lastIncrease ? Math.max(0, daysBetween(lastIncrease, date) - 1) : 0;
      const remainingDays = Math.max(1, cfg.spreadDays - paidDays);
      const planned = balance > 0 ? Math.min(cfg.maxPerDay, balance / remainingDays) : 0;
      const b = base(date);
      const adjusted = applyDelta(b, planned);
      const applied = Math.abs(adjusted.kcal - b.kcal);
      const expired = prevAfter !== null ? Math.max(0, Math.round(prevAfter - balance)) : 0;
      rows.push({
        date, baseKcal: b.kcal, targetKcal: adjusted.kcal, planned: Math.round(planned), applied,
        limited: applied < Math.round(planned) - 1,
        balanceBefore: Math.round(balance), balanceAfter: Math.max(0, Math.round(balance - applied)), expired,
      });
      prevAfter = Math.max(0, balance - applied);
      days.set(date, { kcal: adjusted.kcal, meals: MIN_MEALS });
    }
    return rows;
  };

  const now = balanceAt(loggedDays, today);
  let projection: CalorieBankDay[] | null = null;
  const projected = (date: string): CalorieBankDay | null => {
    if (now.balance <= 0 || date < today) return null;
    projection ??= simulate(PROJECTION_DAYS);
    return projection[daysBetween(today, date)] ?? null;
  };

  const adjust = (date: string, targets: NutritionTargets): NutritionTargets => {
    const day = projected(date);
    return day ? applyDelta(targets, day.planned) : targets;
  };

  return {
    balance: Math.round(now.balance),
    direction,
    since: now.since,
    floorKcal,
    correctionFor: (date: string) => {
      if (date < today) return 0;
      const b = base(date);
      return adjust(date, b).kcal - b.kcal;
    },
    detailFor: (date: string) => {
      const day = projected(date);
      if (!day || day.planned <= 0) return { planned: 0, applied: 0, limited: false, floorKcal };
      return { planned: day.planned, applied: day.applied, limited: day.limited, floorKcal };
    },
    adjust,
    plan: (days: number, exampleExtra?: number, override?: Partial<CalorieBankSettings>) =>
      simulate(days, exampleExtra, override ? { ...settings, ...override } : settings),
  };
}

import React, { createContext, useContext, useState, useEffect, useCallback, ReactNode } from 'react';
import { format } from 'date-fns';
import { api } from '../api/client.js';
import type { Meal, MealPlan, MealPlanEntry, MealPlanState, MealType, ExtraItem, MenuCourse, PlanType, NutritionTargets, NutritionInfo, NutritionProfile, DisabledSlot, SlotNote, QuickMealData, DayPersons, ActivityDay, CoffeeHabitItem, Training, WokSaveData, MealRevisionInput } from '../types/index.js';
import { calculateOptimalMultiplier, getPerMealTargets } from '../utils/nutritionColors';
import { recipesUsing } from '../utils/subRecipes';
import { shoppingNameKey } from '../utils/shoppingListAggregator';
import { personsForDate } from '../utils/dayPersons';
import { plannedAmount, servingsForAmount, toIngredientAmount } from '../utils/planIngredient';
import { currentPlan } from '../utils/planDates';
import { planPortionFactor, scalePlan, toBaseServings } from '../utils/planPortions';
import { deferWithUndo } from '../utils/deferredDelete';
import { showToast } from '../utils/toasts';
import { DEFAULT_SORT_BY } from '../utils/mealFilters';
import type { SortBy } from '../utils/mealFilters';
import { buildActivityModel } from '../utils/activityModel';
import { resolveDayTargets, calculateNutrition } from '../utils/nutritionCalculator';
import { buildCalorieBank, DEFAULT_CALORIE_BANK } from '../utils/calorieBank';
import type { CalorieBank, CalorieBankSettings } from '../utils/calorieBank';
import type { NutritionLogEntry } from '../utils/monthlyReport';
import type { ActivityModel } from '../utils/activityModel';
import { buildSportModel } from '../utils/sportModel';
import type { SportModel } from '../utils/sportModel';
import type { PlanOp, UndoOp } from '../utils/planChatChanges';

interface MealPlanContextType {
  /** `state.meals` = what the recipe views list: own recipes without the hidden ones (🥢 woks, versions made for one plan). */
  state: MealPlanState;
  activePlan: MealPlan | null;
  allMealsForActivePlan: Meal[];
  /**
   * All own recipes incl. those hidden from the recipe views — for lookups by id (plan entries,
   * scores) and ownership checks. Recipe lists use state.meals.
   */
  ownRecipes: Meal[];
  /** QuickMeals: eaten without recipe (newest first). Kept apart from state.meals, which are recipes only. */
  quickMeals: Meal[];
  saveQuickMeal: (data: QuickMealData, photo: File | null, mealId?: string) => Promise<Meal>;
  /** Turn a recipe into a quick meal (true) or back (false); ingredients, tags etc. are kept. */
  setMealQuick: (mealId: string, isQuick: boolean) => Promise<Meal>;

  // 🥢 Woks: normal recipes (category 'wok') built in the wok window, hidden from the recipe views
  /** Own woks, hidden or listed, newest first. */
  woks: Meal[];
  /** Save a computed wok as a recipe for one portion (hidden from the recipe views). */
  saveWok: (data: WokSaveData) => Promise<Meal>;
  /** Hide a recipe from the recipe views (true) or list it there again (false). */
  setMealHidden: (mealId: string, hidden: boolean) => Promise<Meal>;

  // ☕ Coffee: drinks are QuickMeals with isDrink; cups are personal entries per day
  /** The user's drink templates (part of quickMeals). */
  drinks: Meal[];
  /** Cups per day that are pre-planned on every day from today on. */
  coffeeHabit: CoffeeHabitItem[];
  setCoffeeHabit: (habit: CoffeeHabitItem[]) => Promise<void>;
  /** Set how many cups of a drink the user has on a day of the active plan (0 removes it). */
  setCoffeeCount: (date: string, mealId: string, count: number) => void;
  isLoading: boolean;
  error: string | null;
  defaultServings: number;
  setDefaultServings: (servings: number) => void;
  nutritionTargets: NutritionTargets | null;
  setNutritionTargets: (targets: NutritionTargets | null) => Promise<void>;
  mealsPerDay: number;
  setMealsPerDay: (n: number) => Promise<void>;
  nutritionProfile: NutritionProfile | null;
  setNutritionProfile: (profile: NutritionProfile | null) => Promise<void>;
  useOptimalPortions: boolean;
  setUseOptimalPortions: (v: boolean) => Promise<void>;
  nutritionLogEnabled: boolean;
  setNutritionLogEnabled: (v: boolean) => Promise<void>;
  /** User's default sort order for recipe lists (Einstellungen). */
  defaultRecipeSort: SortBy;
  setDefaultRecipeSort: (v: SortBy) => Promise<void>;
  pantryStaples: string[];
  setPantryStaples: (items: string[]) => Promise<void>;
  freshIngredients: string[];
  setFreshIngredients: (items: string[]) => Promise<void>;

  // Apple Health (active energy pushed by an iOS Shortcut)
  healthEnabled: boolean;
  setHealthEnabled: (v: boolean) => Promise<void>;
  /** Share of the measured active kcal that counts toward the day's expenditure (0.5–1). */
  healthActiveFactor: number;
  setHealthActiveFactor: (v: number) => Promise<void>;
  healthTokenSet: boolean;
  /** Creates a new ingest token (the old one stops working) and returns it — it is only shown once. */
  createHealthToken: () => Promise<string>;
  revokeHealthToken: () => Promise<void>;
  activityDays: ActivityDay[];
  /** ISO timestamp of the last push from the Shortcut, null if none. */
  activityLastReceivedAt: string | null;
  clearActivity: () => Promise<void>;
  /** Measured activity for day targets; null when Apple Health is off. */
  activity: ActivityModel | null;

  // Flexible sport mode: trainings logged per day replace the weekly training schedule
  flexibleSportEnabled: boolean;
  setFlexibleSportEnabled: (v: boolean) => Promise<void>;
  trainings: Training[];
  addTraining: (training: Omit<Training, 'id'>) => Promise<void>;
  deleteTraining: (id: number) => Promise<void>;
  /** Logged trainings by date for day targets; null when the mode is off. */
  sport: SportModel | null;

  // Calorie bank: evens out cheat days by lowering (bulk: raising) the next days' targets
  calorieBankSettings: CalorieBankSettings;
  setCalorieBankSettings: (patch: Partial<CalorieBankSettings>) => Promise<void>;
  /** Current balance and per-day corrections; null when off. Already applied in targetsForDate. */
  calorieBank: CalorieBank | null;
  /** The day's nutrition targets (profile per weekday + Apple Health, else the manual ones). */
  targetsForDate: (date: string) => NutritionTargets;
  /** targetsForDate(today) — for views without a date, like recipe lists. */
  todayTargets: NutritionTargets;
  /** Local date (YYYY-MM-DD) the day targets treat as today; rolls over at midnight. */
  today: string;

  // Plan management
  createPlan: (name: string, startDate: Date | null, endDate: Date | null, planType?: PlanType) => Promise<number>;
  selectPlan: (planId: number) => void;
  deletePlan: (planId: number) => Promise<void>;
  renamePlan: (planId: number, name: string) => Promise<void>;
  updatePlanServings: (planId: number, servings: number) => Promise<void>;
  /** „Für große Esser“: factor on every recipe and single ingredient of the plan (utils/planPortions.ts). */
  updatePlanPortionFactor: (planId: number, factor: number) => Promise<void>;
  archivePlan: (planId: number, archived: boolean) => Promise<void>;
  resetMealPlan: () => Promise<void>;
  joinSharedPlan: (token: string) => Promise<number>;
  leavePlan: (planId: number) => Promise<void>;
  refreshPlans: () => Promise<void>;
  loadPlanDetails: (planIds: number[]) => Promise<void>;

  // Meal CRUD
  addMeal: (meal: Omit<Meal, 'id'>, revision?: MealRevisionInput) => Promise<Meal | null>;
  /** Fields left out stay as they are. Sending `ingredients` drops the nutrition and re-estimates it. */
  /** False when it could not be saved (the recipe is shown as it was). */
  updateMeal: (mealId: string, updatedMeal: Partial<Omit<Meal, 'id'>>, revision?: MealRevisionInput) => Promise<boolean>;
  /** `onlyUnplanned`: a recipe that is part of any plan stays. */
  deleteMeal: (mealId: string, onlyUnplanned?: boolean) => Promise<void>;
  /** Without a question first: the recipe disappears at once, a toast offers „Rückgängig“. */
  deleteMealWithUndo: (mealId: string) => void;
  toggleMealStar: (mealId: string) => void;
  /** (Re-)estimate nutrition + portion weight of a recipe; updates state. Throws on failure. */
  estimateNutrition: (mealId: string, force?: boolean) => Promise<void>;
  /** Recipes whose estimate is running (after an edit it runs in the background). */
  estimatingMealIds: Set<string>;

  // Import/Export
  importMeals: (recipes: Omit<Meal, 'id'>[]) => Promise<{ imported: Meal[]; skipped: string[] }>;
  importSharedMeal: (token: string) => Promise<Meal>;
  /** Copy a recipe (photo included); `overrides` replace fields, e.g. for a protein-upgrade variant. */
  duplicateMeal: (mealId: string, overrides?: Partial<Omit<Meal, 'id'>>, revision?: MealRevisionInput) => Promise<Meal | null>;

  // Photo management
  uploadMealPhoto: (mealId: string, file: File) => Promise<string>;
  deleteMealPhoto: (mealId: string) => Promise<void>;
  downloadMealPhotoFromUrl: (mealId: string, url: string) => Promise<void>;

  // Entry operations (multi-meal slots)
  /**
   * `servingsOverride` (total servings for the plan's persons, before the plan's `portionFactor`)
   * replaces the default/🎯 portion.
   */
  addMealToSlot: (date: string, mealType: MealType, mealId: string, servingsOverride?: number) => void;
  /**
   * A single ingredient („Semmelknödel“, 6 Stück) for a slot; with `entry` it replaces that planned
   * ingredient. The amount is the plain one, before the plan's `portionFactor`. Nutrition is
   * estimated in the background. Throws when it could not be stored.
   */
  savePlanIngredient: (date: string, mealType: MealType, item: { name: string; amount: number; unit: string }, entry?: MealPlanEntry) => Promise<void>;
  removeEntry: (entryId: number) => void;
  toggleEntryEnabled: (entryId: number) => void;
  /** `servings` as shown, i.e. with the plan's `portionFactor`. */
  updateEntryServings: (entryId: number, servings: number) => void;
  moveEntry: (entryId: number, toDate: string, toMealType: MealType) => void;
  toggleSlotDisabled: (date: string, mealType: MealType) => void;
  /**
   * Several changes of the active plan at once, all or none (💬 plan chat, server/planChanges.js);
   * returns the operations that take them back. `undo`: `ops` are such operations.
   */
  applyPlanChanges: (ops: PlanOp[] | UndoOp[], undo?: boolean) => Promise<UndoOp[]>;
  setSlotNote: (date: string, mealType: MealType, note: string) => void;
  /** Person count for one day; null clears it and the plan's count applies again. */
  setDayPersons: (date: string, persons: number | null) => void;
  toggleIngredientExcluded: (name: string) => void;
  /** 🥫 A line the Vorratskammer covers is bought this time anyway (or no longer). */
  togglePantryBuy: (name: string) => void;
  /** Every spelling in `oldNames` („Sahne“, „Schlagobers“) becomes `newName` in all own recipes. */
  renameIngredientInAllMeals: (oldNames: string[], newName: string) => void;

  // Extras (free-form items)
  addExtra: (category: ExtraItem['category'], name: string, amount: number, unit: string, courseId?: number) => void;
  updateExtra: (extraId: number, updates: Partial<Pick<ExtraItem, 'name' | 'amount' | 'unit' | 'enabled'>>) => void;
  removeExtra: (extraId: number) => void;

  // Menu courses
  addCourse: () => void;
  updateCourse: (courseId: number, updates: Partial<Pick<MenuCourse, 'label' | 'comment'>>) => void;
  removeCourse: (courseId: number) => void;
}

const MealPlanContext = createContext<MealPlanContextType | undefined>(undefined);

/** Per-plan name lists of the shopping list. */
type ShoppingNameList = 'excludedIngredients' | 'pantryBuys';

/** Plan with entries. `today` lets the server pre-fill the ☕ habit from the user's today on. */
const planUrl = (planId: number, today: string) => `/api/plans/${planId}?today=${today}`;
const COFFEE_SAVE_DELAY_MS = 400;
/** Longest calorie bank window offered in the settings. */
const BANK_MAX_WINDOW_DAYS = 28;

/** Settings save at once and without a word — so a save that failed must not stay unnoticed. */
const settingNotSaved = () => showToast({ text: 'Einstellung nicht gespeichert', detail: 'Bitte prüfe die Verbindung und ändere sie noch einmal.' }, 7000);

export const MealPlanProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [state, setState] = useState<MealPlanState>({
    plans: [],
    activePlanId: null,
    meals: [],
  });
  const [quickMeals, setQuickMeals] = useState<Meal[]>([]);
  const [defaultServings, setDefaultServingsLocal] = useState(2);
  const [nutritionTargets, setNutritionTargetsLocal] = useState<NutritionTargets | null>(null);
  const [mealsPerDay, setMealsPerDayLocal] = useState(3);
  const [nutritionProfile, setNutritionProfileLocal] = useState<NutritionProfile | null>(null);
  const [useOptimalPortions, setUseOptimalPortionsLocal] = useState(false);
  const [nutritionLogEnabled, setNutritionLogEnabledLocal] = useState(false);
  const [defaultRecipeSort, setDefaultRecipeSortLocal] = useState<SortBy>(DEFAULT_SORT_BY);
  const [pantryStaples, setPantryStaplesLocal] = useState<string[]>([]);
  const [freshIngredients, setFreshIngredientsLocal] = useState<string[]>([]);
  const [healthEnabled, setHealthEnabledLocal] = useState(false);
  const [healthActiveFactor, setHealthActiveFactorLocal] = useState(0.8);
  const [healthTokenSet, setHealthTokenSet] = useState(false);
  const [coffeeHabit, setCoffeeHabitLocal] = useState<CoffeeHabitItem[]>([]);
  const [flexibleSportEnabled, setFlexibleSportEnabledLocal] = useState(false);
  const [calorieBankSettings, setCalorieBankSettingsLocal] = useState<CalorieBankSettings>(DEFAULT_CALORIE_BANK);
  const [bankLogs, setBankLogs] = useState<NutritionLogEntry[]>([]);
  const [trainings, setTrainings] = useState<Training[]>([]);
  const [activityDays, setActivityDays] = useState<ActivityDay[]>([]);
  const [activityLastReceivedAt, setActivityLastReceivedAt] = useState<string | null>(null);
  const [today, setToday] = useState(() => format(new Date(), 'yyyy-MM-dd'));
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Fetch initial data
  useEffect(() => {
    const load = async () => {
      try {
        const [meals, plans, settings] = await Promise.all([
          api.get<Meal[]>('/api/meals'),
          api.get<MealPlan[]>('/api/plans'),
          api.get<{ defaultServings: number; nutritionTargets: NutritionTargets | null; mealsPerDay: number; nutritionProfile: NutritionProfile | null; useOptimalPortions: boolean; pantryStaples?: string[]; freshIngredients?: string[]; nutritionLogEnabled?: boolean; defaultRecipeSort?: SortBy; healthEnabled?: boolean; healthActiveFactor?: number; healthTokenSet?: boolean; coffeeHabit?: CoffeeHabitItem[]; flexibleSportEnabled?: boolean; calorieBank?: CalorieBankSettings }>('/api/settings'),
        ]);
        setDefaultServingsLocal(settings.defaultServings);
        setNutritionTargetsLocal(settings.nutritionTargets);
        if (settings.mealsPerDay) setMealsPerDayLocal(settings.mealsPerDay);
        if (settings.nutritionProfile) setNutritionProfileLocal(settings.nutritionProfile);
        setUseOptimalPortionsLocal(!!settings.useOptimalPortions);
        setNutritionLogEnabledLocal(!!settings.nutritionLogEnabled);
        if (settings.defaultRecipeSort) setDefaultRecipeSortLocal(settings.defaultRecipeSort);
        if (settings.pantryStaples) setPantryStaplesLocal(settings.pantryStaples);
        if (settings.freshIngredients) setFreshIngredientsLocal(settings.freshIngredients);
        setHealthEnabledLocal(!!settings.healthEnabled);
        if (settings.healthActiveFactor) setHealthActiveFactorLocal(settings.healthActiveFactor);
        setHealthTokenSet(!!settings.healthTokenSet);
        setCoffeeHabitLocal(settings.coffeeHabit ?? []);
        setFlexibleSportEnabledLocal(!!settings.flexibleSportEnabled);
        if (settings.calorieBank) setCalorieBankSettingsLocal(settings.calorieBank);

        // Check URL hash for a specific plan ID
        const hashMatch = window.location.hash.match(/^#(?:planer|menuplan|einkauf)\/(\d+)/);
        const hashPlanId = hashMatch ? parseInt(hashMatch[1]) : null;
        const initialPlanId = (hashPlanId && plans.some(p => p.id === hashPlanId))
          ? hashPlanId
          : (currentPlan(plans, format(new Date(), 'yyyy-MM-dd')) ?? plans[0])?.id ?? null;

        setQuickMeals(meals.filter(m => m.isQuick).sort((a, b) => (b.id > a.id ? 1 : -1)));
        setState({
          meals: meals.filter(m => !m.isQuick),
          plans,
          activePlanId: initialPlanId,
        });

        // Load entries for the active plan
        if (initialPlanId) {
          const planWithEntries = await api.get<MealPlan>(planUrl(initialPlanId, format(new Date(), 'yyyy-MM-dd')));
          setState(prev => ({
            ...prev,
            plans: prev.plans.map(p => p.id === initialPlanId ? planWithEntries : p),
          }));
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Fehler beim Laden der Daten');
      } finally {
        setIsLoading(false);
      }
    };
    load();
  }, []);

  // In here plans carry the stored portions; components get `shownPlans` / `shownPlan`, whose
  // entries include „Für große Esser“ (utils/planPortions.ts).
  const activePlan = state.plans.find(p => p.id === state.activePlanId) ?? null;
  const scaledPlans = React.useMemo(() => {
    const quick = new Map(quickMeals.map(m => [m.id, m]));
    const cache = new WeakMap<MealPlan, MealPlan>();
    return (plan: MealPlan) => {
      let scaled = cache.get(plan);
      if (!scaled) {
        scaled = scalePlan(plan, id => quick.get(id) ?? plan.sharedMeals?.find(m => m.id === id));
        cache.set(plan, scaled);
      }
      return scaled;
    };
  }, [quickMeals]);
  const shownPlans = React.useMemo(() => state.plans.map(scaledPlans), [state.plans, scaledPlans]);
  const shownPlan = shownPlans.find(p => p.id === state.activePlanId) ?? null;

  // Merge user's own meals with shared meals from active plan for lookups
  const allMealsForActivePlan = React.useMemo(() => {
    const own = quickMeals.length > 0 ? [...state.meals, ...quickMeals] : state.meals;
    const shared = activePlan?.sharedMeals || [];
    if (shared.length === 0) return own;
    const ownIds = new Set(own.map(m => m.id));
    return [...own, ...shared.filter(m => !ownIds.has(m.id))];
  }, [state.meals, quickMeals, activePlan?.sharedMeals]);

  // Create (no mealId) or update a quick meal; the plate photo is optional.
  const saveQuickMeal = useCallback(async (data: QuickMealData, photo: File | null, mealId?: string) => {
    const formData = new FormData();
    formData.append('data', JSON.stringify(data));
    if (photo) formData.append('photo', photo);
    const meal = mealId
      ? await api.upload<Meal>(`/api/meals/quick/${mealId}`, formData, 'PUT')
      : await api.upload<Meal>('/api/meals/quick', formData);
    setQuickMeals(prev => [meal, ...prev.filter(m => m.id !== meal.id)]);
    return meal;
  }, []);

  // Move a meal between the recipe list and the quick meals (nothing else about it changes).
  const setMealQuick = useCallback(async (mealId: string, isQuick: boolean) => {
    const meal = await api.patch<Meal>(`/api/meals/${mealId}/quick`, { isQuick });
    setState(prev => ({
      ...prev,
      meals: isQuick ? prev.meals.filter(m => m.id !== mealId) : [...prev.meals.filter(m => m.id !== mealId), meal],
    }));
    setQuickMeals(prev => isQuick ? [meal, ...prev.filter(m => m.id !== mealId)] : prev.filter(m => m.id !== mealId));
    return meal;
  }, []);

  const setDefaultServings = useCallback(async (servings: number) => {
    setDefaultServingsLocal(servings);
    try {
      await api.put('/api/settings', { defaultServings: servings });
    } catch {
      settingNotSaved();
    }
  }, []);

  const setNutritionTargets = useCallback(async (targets: NutritionTargets | null) => {
    setNutritionTargetsLocal(targets);
    try {
      await api.put('/api/settings', { nutritionTargets: targets });
    } catch {
      settingNotSaved();
    }
  }, []);

  const setMealsPerDay = useCallback(async (n: number) => {
    setMealsPerDayLocal(n);
    try {
      await api.put('/api/settings', { mealsPerDay: n });
    } catch {
      settingNotSaved();
    }
  }, []);

  const setNutritionProfile = useCallback(async (profile: NutritionProfile | null) => {
    setNutritionProfileLocal(profile);
    try {
      await api.put('/api/settings', { nutritionProfile: profile });
    } catch {
      settingNotSaved();
    }
  }, []);

  const setUseOptimalPortions = useCallback(async (v: boolean) => {
    setUseOptimalPortionsLocal(v);
    try {
      await api.put('/api/settings', { useOptimalPortions: v });
    } catch {
      settingNotSaved();
    }
  }, []);

  const setNutritionLogEnabled = useCallback(async (v: boolean) => {
    setNutritionLogEnabledLocal(v);
    try {
      await api.put('/api/settings', { nutritionLogEnabled: v });
    } catch {
      settingNotSaved();
    }
  }, []);

  const setHealthEnabled = useCallback(async (v: boolean) => {
    setHealthEnabledLocal(v);
    try {
      await api.put('/api/settings', { healthEnabled: v });
    } catch {
      settingNotSaved();
    }
  }, []);

  const setHealthActiveFactor = useCallback(async (v: number) => {
    setHealthActiveFactorLocal(v);
    try {
      await api.put('/api/settings', { healthActiveFactor: v });
    } catch {
      settingNotSaved();
    }
  }, []);

  const createHealthToken = useCallback(async () => {
    const { token } = await api.post<{ token: string }>('/api/activity/token', {});
    setHealthTokenSet(true);
    return token;
  }, []);

  const revokeHealthToken = useCallback(async () => {
    await api.delete('/api/activity/token');
    setHealthTokenSet(false);
  }, []);

  const reloadActivity = useCallback(async () => {
    try {
      const data = await api.get<{ days: ActivityDay[]; lastReceivedAt: string | null }>('/api/activity');
      setActivityDays(data.days);
      setActivityLastReceivedAt(data.lastReceivedAt);
    } catch {
      console.error('Failed to load activity data');
    }
  }, []);

  const clearActivity = useCallback(async () => {
    await api.delete('/api/activity');
    setActivityDays([]);
    setActivityLastReceivedAt(null);
  }, []);

  // Day targets depend on the weekday: move "today" forward at midnight, also when the tab stays
  // open (minute check) or was in the background (on becoming visible). Same value = no re-render.
  useEffect(() => {
    const tick = () => setToday(format(new Date(), 'yyyy-MM-dd'));
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick();
    };
    const timer = setInterval(tick, 60_000);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  // Activity arrives from the phone in the background: refetch whenever the app comes back into view.
  useEffect(() => {
    if (!healthEnabled) return;
    reloadActivity();
    const onVisible = () => {
      if (document.visibilityState === 'visible') reloadActivity();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [healthEnabled, reloadActivity]);

  const activity = React.useMemo(
    () => (healthEnabled ? buildActivityModel(activityDays, healthActiveFactor, today) : null),
    [healthEnabled, activityDays, healthActiveFactor, today],
  );

  // --- Flexible sport mode ---

  useEffect(() => {
    if (!flexibleSportEnabled) return;
    api.get<Training[]>('/api/trainings').then(setTrainings).catch(() => setTrainings([]));
  }, [flexibleSportEnabled]);

  const setFlexibleSportEnabled = useCallback(async (v: boolean) => {
    setFlexibleSportEnabledLocal(v);
    try {
      await api.put('/api/settings', { flexibleSportEnabled: v });
    } catch {
      setFlexibleSportEnabledLocal(!v);
      settingNotSaved();
    }
  }, []);

  const addTraining = useCallback(async (training: Omit<Training, 'id'>) => {
    const saved = await api.post<Training>('/api/trainings', training);
    setTrainings(prev => [...prev, saved]);
  }, []);

  const deleteTraining = useCallback(async (id: number) => {
    setTrainings(prev => prev.filter(t => t.id !== id));
    try {
      await api.delete(`/api/trainings/${id}`);
    } catch {
      api.get<Training[]>('/api/trainings').then(setTrainings).catch(() => {});
    }
  }, []);

  const sport = React.useMemo(
    () => (flexibleSportEnabled ? buildSportModel(trainings) : null),
    [flexibleSportEnabled, trainings],
  );

  // --- Calorie bank ---

  const setCalorieBankSettings = useCallback(async (patch: Partial<CalorieBankSettings>) => {
    setCalorieBankSettingsLocal(prev => ({ ...prev, ...patch }));
    try {
      const saved = await api.put<{ calorieBank?: CalorieBankSettings }>('/api/settings', { calorieBank: patch });
      if (saved.calorieBank) setCalorieBankSettingsLocal(saved.calorieBank);
    } catch {
      settingNotSaved();
    }
  }, []);

  // The bank reads the nutrition log of its window. Past days change when meals are entered or
  // edited afterwards, so the log is refetched (debounced) whenever the active plan's entries or
  // the size of its portions change.
  const bankEntriesKey = activePlan?.entries;
  const bankPortionFactor = planPortionFactor(activePlan);
  useEffect(() => {
    if (!calorieBankSettings.enabled || !nutritionLogEnabled) { setBankLogs([]); return; }
    // Always the longest window, so the settings can preview the other option too.
    const since = format(new Date(Date.parse(`${today}T00:00:00Z`) - BANK_MAX_WINDOW_DAYS * 86400000), 'yyyy-MM-dd');
    const timer = setTimeout(() => {
      api.get<NutritionLogEntry[]>(`/api/nutrition-logs?since=${since}`).then(setBankLogs).catch(() => setBankLogs([]));
    }, 1200);
    return () => clearTimeout(timer);
  }, [calorieBankSettings.enabled, nutritionLogEnabled, today, bankEntriesKey, bankPortionFactor]);

  const baseTargetsFor = useCallback(
    (date: string) => resolveDayTargets(/^\d{4}-\d{2}-\d{2}$/.test(date) ? date : today, nutritionProfile, nutritionTargets, activity, sport),
    [today, nutritionProfile, nutritionTargets, activity, sport],
  );

  const calorieBank = React.useMemo(() => {
    if (!calorieBankSettings.enabled || !nutritionLogEnabled) return null;
    return buildCalorieBank({
      logs: bankLogs,
      today,
      settings: calorieBankSettings,
      goal: nutritionProfile?.goal ?? 'maintain',
      baseTargetsFor,
      bmr: nutritionProfile ? calculateNutrition(nutritionProfile).bmr : null,
      weightKg: nutritionProfile?.weightKg ?? null,
    });
  }, [calorieBankSettings, nutritionLogEnabled, bankLogs, today, nutritionProfile, baseTargetsFor]);

  // Menu plans use pseudo dates ("course_3") — those get today's targets. The calorie bank only
  // changes today and the coming days; past days keep their normal target.
  const targetsForDate = useCallback(
    (date: string) => {
      const base = baseTargetsFor(date);
      return calorieBank && /^\d{4}-\d{2}-\d{2}$/.test(date) ? calorieBank.adjust(date, base) : base;
    },
    [baseTargetsFor, calorieBank],
  );
  const todayTargets = React.useMemo(() => targetsForDate(today), [targetsForDate, today]);

  const setDefaultRecipeSort = useCallback(async (v: SortBy) => {
    setDefaultRecipeSortLocal(v);
    try {
      await api.put('/api/settings', { defaultRecipeSort: v });
    } catch {
      settingNotSaved();
    }
  }, []);

  const setPantryStaples = useCallback(async (items: string[]) => {
    setPantryStaplesLocal(items);
    try {
      await api.put('/api/settings', { pantryStaples: items });
    } catch {
      settingNotSaved();
    }
  }, []);

  const setFreshIngredients = useCallback(async (items: string[]) => {
    setFreshIngredientsLocal(items);
    try {
      await api.put('/api/settings', { freshIngredients: items });
    } catch {
      settingNotSaved();
    }
  }, []);

  // --- Plan management ---

  const createPlan = useCallback(async (name: string, startDate: Date | null, endDate: Date | null, planType?: PlanType) => {
    const body: Record<string, unknown> = { name };
    if (planType) body.planType = planType;
    if (startDate) body.startDate = format(startDate, 'yyyy-MM-dd');
    if (endDate) body.endDate = format(endDate, 'yyyy-MM-dd');

    const plan = await api.post<MealPlan>('/api/plans', body);

    // Load it like any other plan — that also pre-fills the ☕ habit.
    const loaded = planType === 'menu' ? null : await api.get<MealPlan>(planUrl(plan.id, today)).catch(() => null);
    const fullPlan: MealPlan = loaded ?? { ...plan, entries: [], extras: [], courses: plan.courses || [] };
    setState(prev => ({
      ...prev,
      plans: [fullPlan, ...prev.plans],
      activePlanId: plan.id,
    }));
    return plan.id;
  }, [today]);

  const selectPlan = useCallback(async (planId: number) => {
    setState(prev => ({ ...prev, activePlanId: planId }));

    // Load entries if not already loaded
    const plan = state.plans.find(p => p.id === planId);
    if (plan && !plan.entries) {
      try {
        const planWithEntries = await api.get<MealPlan>(planUrl(planId, today));
        setState(prev => ({
          ...prev,
          plans: prev.plans.map(p => p.id === planId ? planWithEntries : p),
        }));
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Fehler beim Laden des Plans');
      }
    }
  }, [state.plans, today]);

  const deletePlan = useCallback(async (planId: number) => {
    await api.delete(`/api/plans/${planId}`);
    setState(prev => {
      const remaining = prev.plans.filter(p => p.id !== planId);
      return {
        ...prev,
        plans: remaining,
        activePlanId: prev.activePlanId === planId
          ? (remaining.length > 0 ? remaining[0].id : null)
          : prev.activePlanId,
      };
    });
  }, []);

  const renamePlan = useCallback(async (planId: number, name: string) => {
    const updated = await api.put<MealPlan>(`/api/plans/${planId}`, { name });
    setState(prev => ({
      ...prev,
      plans: prev.plans.map(p => p.id === planId ? { ...p, name: updated.name } : p),
    }));
  }, []);

  const updatePlanServings = useCallback(async (planId: number, servings: number) => {
    await api.put<MealPlan>(`/api/plans/${planId}`, { defaultServings: servings });
    setState(prev => ({
      ...prev,
      plans: prev.plans.map(p => p.id === planId ? { ...p, defaultServings: servings } : p),
    }));
  }, []);

  const updatePlanPortionFactor = useCallback(async (planId: number, factor: number) => {
    const set = (portionFactor: number) => setState(prev => ({
      ...prev,
      plans: prev.plans.map(p => p.id === planId ? { ...p, portionFactor } : p),
    }));
    const before = planPortionFactor(state.plans.find(p => p.id === planId));
    set(factor);
    try {
      await api.put<MealPlan>(`/api/plans/${planId}`, { portionFactor: factor });
    } catch {
      set(before);
      settingNotSaved();
    }
  }, [state.plans]);

  const archivePlan = useCallback(async (planId: number, archived: boolean) => {
    await api.put<MealPlan>(`/api/plans/${planId}`, { archived });
    setState(prev => ({
      ...prev,
      plans: prev.plans.map(p => p.id === planId ? { ...p, archived } : p),
      activePlanId: prev.activePlanId === planId && archived ? null : prev.activePlanId,
    }));
  }, []);

  const resetMealPlan = useCallback(async () => {
    if (!state.activePlanId) return;
    await api.delete(`/api/plans/${state.activePlanId}`);
    setState(prev => ({
      ...prev,
      plans: prev.plans.filter(p => p.id !== prev.activePlanId),
      activePlanId: null,
    }));
  }, [state.activePlanId]);

  const joinSharedPlan = useCallback(async (token: string): Promise<number> => {
    const result = await api.post<{ planId: number; planName: string }>(`/api/share/${token}/join`);
    const plans = await api.get<MealPlan[]>('/api/plans');
    const planWithEntries = await api.get<MealPlan>(planUrl(result.planId, today));
    setState(prev => ({
      ...prev,
      plans: plans.map(p => p.id === result.planId ? planWithEntries : p),
      activePlanId: result.planId,
    }));
    return result.planId;
  }, [today]);

  const importSharedMeal = useCallback(async (token: string): Promise<Meal> => {
    const { linkedMeals, ...meal } = await api.post<Meal & { linkedMeals?: Meal[] }>(`/api/meals/public/${token}/import`);
    setState(prev => ({ ...prev, meals: [...prev.meals, ...(linkedMeals ?? []), meal] }));
    return meal;
  }, []);

  const leavePlan = useCallback(async (planId: number) => {
    await api.delete(`/api/plans/${planId}`);
    setState(prev => {
      const remaining = prev.plans.filter(p => p.id !== planId);
      return {
        ...prev,
        plans: remaining,
        activePlanId: prev.activePlanId === planId
          ? (remaining.length > 0 ? remaining[0].id : null)
          : prev.activePlanId,
      };
    });
  }, []);

  const refreshPlans = useCallback(async () => {
    const plans = await api.get<MealPlan[]>('/api/plans');
    setState(prev => ({
      ...prev,
      plans: plans.map(p => {
        const existing = prev.plans.find(ep => ep.id === p.id);
        return existing ? { ...p, entries: existing.entries, sharedMeals: existing.sharedMeals, collaborators: existing.collaborators } : p;
      }),
    }));
  }, []);

  // Load entries (+ shared meals) for plans that don't have them yet, e.g. for plan scores in the overview.
  const loadingPlanIds = React.useRef(new Set<number>());
  const loadPlanDetails = useCallback(async (planIds: number[]) => {
    const missing = planIds.filter(id => !loadingPlanIds.current.has(id) && !state.plans.find(p => p.id === id)?.entries);
    if (missing.length === 0) return;
    missing.forEach(id => loadingPlanIds.current.add(id));
    const loaded = await Promise.all(missing.map(id => api.get<MealPlan>(planUrl(id, today)).catch(() => null)));
    missing.forEach(id => loadingPlanIds.current.delete(id));
    const byId = new Map(loaded.filter((p): p is MealPlan => !!p).map(p => [p.id, p]));
    setState(prev => ({
      ...prev,
      plans: prev.plans.map(p => (!p.entries && byId.has(p.id) ? byId.get(p.id)! : p)),
    }));
  }, [state.plans, today]);

  // --- Helper to update entries in active plan ---

  const updateActivePlanEntries = useCallback((updater: (entries: MealPlanEntry[]) => MealPlanEntry[]) => {
    setState(prev => ({
      ...prev,
      plans: prev.plans.map(p =>
        p.id === prev.activePlanId
          ? { ...p, entries: updater(p.entries || []) }
          : p
      ),
    }));
  }, []);

  const updateActivePlanExtras = useCallback((updater: (extras: ExtraItem[]) => ExtraItem[]) => {
    setState(prev => ({
      ...prev,
      plans: prev.plans.map(p =>
        p.id === prev.activePlanId
          ? { ...p, extras: updater(p.extras || []) }
          : p
      ),
    }));
  }, []);

  const updateActivePlanDisabledSlots = useCallback((updater: (slots: DisabledSlot[]) => DisabledSlot[]) => {
    setState(prev => ({
      ...prev,
      plans: prev.plans.map(p =>
        p.id === prev.activePlanId
          ? { ...p, disabledSlots: updater(p.disabledSlots || []) }
          : p
      ),
    }));
  }, []);

  const updateActivePlanSlotNotes = useCallback((updater: (notes: SlotNote[]) => SlotNote[]) => {
    setState(prev => ({
      ...prev,
      plans: prev.plans.map(p =>
        p.id === prev.activePlanId
          ? { ...p, slotNotes: updater(p.slotNotes || []) }
          : p
      ),
    }));
  }, []);

  const updateActivePlanDayPersons = useCallback((updater: (days: DayPersons[]) => DayPersons[]) => {
    setState(prev => ({
      ...prev,
      plans: prev.plans.map(p =>
        p.id === prev.activePlanId
          ? { ...p, dayPersons: updater(p.dayPersons || []) }
          : p
      ),
    }));
  }, []);

  const updateActivePlanNames = useCallback((field: ShoppingNameList, updater: (names: string[]) => string[]) => {
    setState(prev => ({
      ...prev,
      plans: prev.plans.map(p =>
        p.id === prev.activePlanId
          ? { ...p, [field]: updater(p[field] || []) }
          : p
      ),
    }));
  }, []);

  // --- Meal CRUD ---

  // Fire-and-forget nutrition estimation, updates meal in state when done
  // Nutrition + portion weight estimate; the result goes straight into state, so every view of
  // the meal (recipe view, plan cards) shows it. `estimatingMealIds` lets views show "wird geschätzt".
  const [estimatingMealIds, setEstimatingMealIds] = useState<Set<string>>(() => new Set());
  const estimateNutrition = useCallback(async (mealId: string, force?: boolean) => {
    setEstimatingMealIds(prev => new Set(prev).add(mealId));
    try {
      const result = await api.post<{ nutritionPerServing: NutritionInfo; portionWeight?: number; tagsUpdated: string[] | null }>(
        '/api/estimate-nutrition', { mealId, force },
      );
      const withEstimate = (meals: Meal[]) => meals.map(m => m.id === mealId ? {
        ...m,
        nutritionPerServing: result.nutritionPerServing,
        portionWeight: result.portionWeight,
        ...(result.tagsUpdated ? { tags: result.tagsUpdated } : {}),
      } : m);
      setState(prev => ({ ...prev, meals: withEstimate(prev.meals) }));
      setQuickMeals(withEstimate); // ingredients planned on their own
    } finally {
      setEstimatingMealIds(prev => {
        const next = new Set(prev);
        next.delete(mealId);
        return next;
      });
    }
  }, []);

  const estimateNutritionInBackground = useCallback((mealId: string, force?: boolean) => {
    estimateNutrition(mealId, force).catch(() => { /* silent — user can trigger manually */ });
  }, [estimateNutrition]);

  // `revision`: origin for the recipe history (server/mealRevisions.js) — import, chat, copy …
  const addMeal = useCallback(async (meal: Omit<Meal, 'id'>, revision?: MealRevisionInput): Promise<Meal | null> => {
    try {
      const newMeal = await api.post<Meal>('/api/meals', revision ? { ...meal, revision } : meal);
      setState(prev => ({
        ...prev,
        meals: [...prev.meals, newMeal],
      }));
      // Auto-estimate nutrition if meal has ingredients
      if (newMeal.ingredients?.length > 0) {
        estimateNutritionInBackground(newMeal.id);
      }
      return newMeal;
    } catch (err) {
      console.error('Add meal failed:', err);
      return null;
    }
  }, [estimateNutritionInBackground]);

  const importMeals = useCallback(async (recipes: Omit<Meal, 'id'>[]): Promise<{ imported: Meal[]; skipped: string[] }> => {
    const result = await api.post<{ imported: Meal[]; skipped: string[] }>('/api/meals/import', { recipes });
    if (result.imported.length > 0) {
      setState(prev => ({
        ...prev,
        meals: [...prev.meals, ...result.imported],
      }));
    }
    return result;
  }, []);

  const updateMeal = useCallback(async (mealId: string, updatedMeal: Partial<Omit<Meal, 'id'>>, revision?: MealRevisionInput) => {
    const prev = state.meals;
    const hadIngredientChange = updatedMeal.ingredients !== undefined;
    // Optimistic update — merge with existing meal, stripping undefined values
    // to preserve fields not in the form (e.g. photoUrl)
    const defined = Object.fromEntries(
      Object.entries(updatedMeal).filter(([, v]) => v !== undefined)
    );
    setState(s => ({
      ...s,
      meals: s.meals.map(m => m.id === mealId ? {
        ...m, ...defined, id: mealId,
        ...(hadIngredientChange ? { nutritionPerServing: undefined, portionWeight: undefined } : {}),
        // Mirrors PUT /api/meals/:id: a recipe that is no longer a wok is listed again.
        ...(m.category === 'wok' && defined.category !== undefined && defined.category !== 'wok' ? { hiddenFromRecipes: undefined } : {}),
      } : m),
    }));
    try {
      const saved = await api.put<Meal>(`/api/meals/${mealId}`, revision ? { ...updatedMeal, revision } : updatedMeal);
      // A re-parse or going back to an earlier version sets the engine version on the server.
      if (saved) {
        setState(s => ({ ...s, meals: s.meals.map(m => m.id === mealId ? { ...m, engineVersion: saved.engineVersion } : m) }));
      }
      // Re-estimate nutrition if ingredients changed
      if (hadIngredientChange && updatedMeal.ingredients && updatedMeal.ingredients.length > 0) {
        estimateNutritionInBackground(mealId, true);
        // 🧩 Recipes this one is linked in count its ingredients too (the form always
        // sends the ingredient list, hence the comparison).
        const before = prev.find(m => m.id === mealId);
        if (before && (JSON.stringify(before.ingredients) !== JSON.stringify(updatedMeal.ingredients)
          || (updatedMeal.defaultServings ?? before.defaultServings) !== before.defaultServings)) {
          recipesUsing(mealId, prev).forEach(m => estimateNutritionInBackground(m.id, true));
        }
      }
      return true;
    } catch {
      setState(s => ({ ...s, meals: s.meals.map(m => (m.id === mealId ? prev.find(p => p.id === mealId) ?? m : m)) }));
      return false;
    }
  }, [state.meals, estimateNutritionInBackground]);

  // The DB cascades deletes, so the plan entries of the meal go with it.
  const dropMealFromState = useCallback((mealId: string) => {
    setQuickMeals(prev => prev.filter(m => m.id !== mealId));
    setState(prev => ({
      ...prev,
      meals: prev.meals.filter(m => m.id !== mealId),
      plans: prev.plans.map(p => ({
        ...p,
        entries: (p.entries || []).filter(e => e.mealId !== mealId),
      })),
    }));
  }, []);

  const deleteMeal = useCallback(async (mealId: string, onlyUnplanned = false) => {
    const { kept } = await api.delete<{ kept?: boolean }>(`/api/meals/${mealId}${onlyUnplanned ? '?unplanned=1' : ''}`);
    if (!kept) dropMealFromState(mealId);
  }, [dropMealFromState]);

  const deleteMealWithUndo = useCallback((mealId: string) => {
    const meal = state.meals.find(m => m.id === mealId);
    if (!meal) return;
    const entries = new Map(state.plans.map(p => [p.id, (p.entries || []).filter(e => e.mealId === mealId)]));
    const planned = [...entries.values()].some(list => list.length > 0);
    const users = recipesUsing(mealId, state.meals).map(m => `„${m.name}“`);

    const restore = () => setState(prev => ({
      ...prev,
      meals: prev.meals.some(m => m.id === mealId) ? prev.meals : [...prev.meals, meal],
      plans: prev.plans.map(p => {
        const known = new Set((p.entries || []).map(e => e.id));
        const back = (entries.get(p.id) ?? []).filter(e => !known.has(e.id));
        return back.length > 0 ? { ...p, entries: [...(p.entries || []), ...back] } : p;
      }),
    }));

    dropMealFromState(mealId);
    deferWithUndo({
      text: `„${meal.name}“ gelöscht`,
      detail: users.length > 0
        ? `War in ${users.join(', ')} verlinkt – dort fehlen jetzt seine Zutaten.`
        : planned ? 'Auch aus deinen Plänen genommen.' : undefined,
      commit: () => {
        api.delete(`/api/meals/${mealId}`, { keepalive: true })
          // A plan loaded in the meantime still brought the entries along.
          .then(() => dropMealFromState(mealId))
          .catch(() => {
            restore();
            showToast({ text: `„${meal.name}“ konnte nicht gelöscht werden.` });
          });
      },
      undo: restore,
    });
  }, [state.meals, state.plans, dropMealFromState]);

  const toggleMealStar = useCallback((mealId: string) => {
    const flip = (meals: Meal[]) => meals.map(m => m.id === mealId ? { ...m, starred: !m.starred } : m);
    setState(prev => ({ ...prev, meals: flip(prev.meals) }));
    setQuickMeals(flip);
    api.patch(`/api/meals/${mealId}/star`).catch(() => {
      // Revert
      setState(prev => ({ ...prev, meals: flip(prev.meals) }));
      setQuickMeals(flip);
    });
  }, []);

  // --- 🥢 Woks ---

  // Internal state.meals keeps every own recipe; hidden ones (woks, versions the plan chat made for
  // one plan) are only filtered out of the exposed state.meals (recipe views). Plan, shopping list,
  // scores and edits use the full list.
  const visibleMeals = React.useMemo(
    () => state.meals.filter(m => !m.hiddenFromRecipes),
    [state.meals],
  );
  const woks = React.useMemo(
    () => state.meals.filter(m => m.category === 'wok').sort((a, b) => (b.id > a.id ? 1 : -1)),
    [state.meals],
  );

  const saveWok = useCallback(async (data: WokSaveData) => {
    const meal = await api.post<Meal>('/api/meals/wok', data);
    setState(prev => ({ ...prev, meals: [...prev.meals.filter(m => m.id !== meal.id), meal] }));
    // The wok comes with its nutrition (cached, so no new estimate) — this only adds the portion weight.
    estimateNutritionInBackground(meal.id);
    return meal;
  }, [estimateNutritionInBackground]);

  const setMealHidden = useCallback(async (mealId: string, hidden: boolean) => {
    const meal = await api.patch<Meal>(`/api/meals/${mealId}/hidden`, { hidden });
    setState(prev => ({ ...prev, meals: prev.meals.map(m => m.id === mealId ? meal : m) }));
    return meal;
  }, []);

  // --- Photo management ---

  const updateMealPhotoInState = useCallback((mealId: string, photoUrl: string | undefined) => {
    // Use a short delay to ensure addMeal's setState has flushed first
    // (React 18 batches setState calls in async functions)
    setTimeout(() => {
      setState(prev => ({
        ...prev,
        meals: prev.meals.map(m => m.id === mealId ? { ...m, photoUrl } : m),
      }));
    }, 0);
  }, []);

  const uploadMealPhoto = useCallback(async (mealId: string, file: File): Promise<string> => {
    const formData = new FormData();
    formData.append('photo', file);
    const result = await api.upload<{ photoUrl: string }>(`/api/meals/${mealId}/photo`, formData);
    updateMealPhotoInState(mealId, result.photoUrl);
    return result.photoUrl;
  }, [updateMealPhotoInState]);

  const deleteMealPhoto = useCallback(async (mealId: string): Promise<void> => {
    await api.delete(`/api/meals/${mealId}/photo`);
    setState(prev => ({
      ...prev,
      meals: prev.meals.map(m => m.id === mealId ? { ...m, photoUrl: undefined } : m),
    }));
  }, []);

  const downloadMealPhotoFromUrl = useCallback(async (mealId: string, url: string): Promise<void> => {
    try {
      const result = await api.post<{ photoUrl: string }>(`/api/meals/${mealId}/photo-from-url`, { url });
      updateMealPhotoInState(mealId, result.photoUrl);
    } catch (err) {
      console.error('Download photo from URL failed:', err);
    }
  }, [updateMealPhotoInState]);

  const duplicateMeal = useCallback(async (mealId: string, overrides?: Partial<Omit<Meal, 'id'>>, revision?: MealRevisionInput): Promise<Meal | null> => {
    const meal = state.meals.find(m => m.id === mealId);
    if (!meal) return null;
    const { id: _, photoUrl, ...rest } = meal;
    const copy = { ...rest, name: `${meal.name} (Kopie)`, ...overrides };
    // The copy inherits the original's history (and engine version) on the server.
    const newMeal = await addMeal(copy, { source: 'variant', ...revision, copyOf: mealId });
    if (newMeal && photoUrl) {
      const fullUrl = `${window.location.origin}${photoUrl}`;
      await downloadMealPhotoFromUrl(newMeal.id, fullUrl);
    }
    return newMeal;
  }, [state.meals, addMeal, downloadMealPhotoFromUrl]);

  // --- Entry operations (multi-meal slots) ---

  const addMealToSlot = useCallback((date: string, mealType: MealType, mealId: string, servingsOverride?: number) => {
    if (!state.activePlanId) return;

    // Default portions = the people eating on THAT day (plan count, or the day's own).
    const plan = state.plans.find(p => p.id === state.activePlanId);
    let servings = servingsOverride ?? personsForDate(plan, date, defaultServings);

    // Apply optimal multiplier if enabled. Not for snacks: the per-meal target is a full main
    // meal (daily / mealsPerDay), which would blow a snack up to lunch size.
    if (servingsOverride === undefined && useOptimalPortions && mealType !== 'snacks') {
      const meal = state.meals.find(m => m.id === mealId);
      if (meal?.nutritionPerServing) {
        const perMeal = getPerMealTargets(targetsForDate(date), mealsPerDay);
        const M = calculateOptimalMultiplier(meal.nutritionPerServing, perMeal);
        servings = Math.round(servings * M * 10) / 10;
      }
    }

    // Clear disabled slot if present
    const isDisabled = plan?.disabledSlots?.some(s => s.date === date && s.mealType === mealType);
    if (isDisabled) {
      updateActivePlanDisabledSlots(sl => sl.filter(s => !(s.date === date && s.mealType === mealType)));
      api.post(`/api/plans/${state.activePlanId}/disabled-slots`, { date, mealType }).catch(() => {});
    }

    // Optimistic: create temporary entry with negative id
    const tempId = -Date.now();
    const newEntry: MealPlanEntry = {
      id: tempId,
      date,
      mealType,
      mealId,
      servings,
      enabled: true,
    };
    updateActivePlanEntries(entries => [...entries, newEntry]);

    api.post<MealPlanEntry>(`/api/plans/${state.activePlanId}/entries`, {
      date, mealType, mealId, servings,
    }).then(serverEntry => {
      // Replace temp entry with server entry (which has real id)
      updateActivePlanEntries(entries =>
        entries.map(e => e.id === tempId ? serverEntry : e)
      );
    }).catch(err => {
      console.error('Add meal to slot failed:', err);
      updateActivePlanEntries(entries => entries.filter(e => e.id !== tempId));
    });
  }, [state.activePlanId, state.plans, state.meals, defaultServings, useOptimalPortions, targetsForDate, mealsPerDay, updateActivePlanEntries]);

  const removeEntry = useCallback((entryId: number) => {
    if (!state.activePlanId) return;
    // Optimistic
    updateActivePlanEntries(entries => entries.filter(e => e.id !== entryId));
    api.delete(`/api/plans/${state.activePlanId}/entries/${entryId}`).catch(err => {
      console.error('Remove entry failed:', err);
    });
  }, [state.activePlanId, updateActivePlanEntries]);

  const toggleEntryEnabled = useCallback((entryId: number) => {
    if (!state.activePlanId) return;
    const entry = activePlan?.entries?.find(e => e.id === entryId);
    if (!entry) return;
    const newEnabled = !entry.enabled;
    // Optimistic
    updateActivePlanEntries(entries =>
      entries.map(e => e.id === entryId ? { ...e, enabled: newEnabled } : e)
    );
    api.put(`/api/plans/${state.activePlanId}/entries/${entryId}`, { enabled: newEnabled }).catch(err => {
      console.error('Toggle entry enabled failed:', err);
    });
  }, [state.activePlanId, activePlan, updateActivePlanEntries]);

  /** `stored`: portions before the plan's `portionFactor`. */
  const storeEntryServings = useCallback((entryId: number, stored: number) => {
    if (!state.activePlanId) return;
    // Optimistic
    updateActivePlanEntries(entries =>
      entries.map(e => e.id === entryId ? { ...e, servings: stored } : e)
    );
    api.put(`/api/plans/${state.activePlanId}/entries/${entryId}`, { servings: stored }).catch(err => {
      console.error('Update entry servings failed:', err);
    });
  }, [state.activePlanId, updateActivePlanEntries]);

  const updateEntryServings = useCallback((entryId: number, servings: number) => {
    const isScaled = shownPlan?.entries?.find(e => e.id === entryId)?.baseServings !== undefined;
    storeEntryServings(entryId, toBaseServings(servings, isScaled ? planPortionFactor(shownPlan) : 1));
  }, [shownPlan, storeEntryServings]);

  const savePlanIngredient = useCallback(async (date: string, mealType: MealType, item: { name: string; amount: number; unit: string }, entry?: MealPlanEntry) => {
    const { amount, unit } = toIngredientAmount(item.amount, item.unit);
    // Only another amount: the entry says it all (also for an ingredient a plan member entered).
    const current = entry && allMealsForActivePlan.find(m => m.id === entry.mealId);
    if (entry && current && current.name === item.name && plannedAmount(current, 1).unit === unit) {
      storeEntryServings(entry.id, servingsForAmount(current, amount));
      return;
    }
    const meal = await api.post<Meal>('/api/meals/ingredient', { name: item.name, unit });
    setQuickMeals(prev => [meal, ...prev.filter(m => m.id !== meal.id)]);
    if (!meal.nutritionPerServing) estimateNutritionInBackground(meal.id);
    if (entry) removeEntry(entry.id);
    addMealToSlot(date, mealType, meal.id, servingsForAmount(meal, amount));
  }, [allMealsForActivePlan, storeEntryServings, estimateNutritionInBackground, removeEntry, addMealToSlot]);

  // --- ☕ Coffee ---

  const drinks = React.useMemo(() => quickMeals.filter(m => m.isDrink), [quickMeals]);

  // Taps show at once; saving waits until the user pauses (one request per day + drink).
  const coffeeTimers = React.useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const coffeeSeq = React.useRef(new Map<string, number>());
  const setCoffeeCount = useCallback((date: string, mealId: string, count: number) => {
    const planId = state.activePlanId;
    if (!planId) return;
    const cups = Math.max(0, Math.min(20, Math.round(count)));
    const isCup = (e: MealPlanEntry) => !!e.personal && e.mealType === 'drinks' && e.date === date && e.mealId === mealId;

    updateActivePlanEntries(entries => {
      const existing = entries.find(isCup);
      const rest = entries.filter(e => !isCup(e));
      if (cups === 0) return rest;
      return [...rest, existing
        ? { ...existing, servings: cups }
        : { id: -Date.now(), date, mealType: 'drinks', mealId, servings: cups, enabled: true, personal: true }];
    });

    const key = `${planId}|${date}|${mealId}`;
    clearTimeout(coffeeTimers.current.get(key));
    coffeeTimers.current.set(key, setTimeout(() => {
      coffeeTimers.current.delete(key);
      const seq = (coffeeSeq.current.get(key) ?? 0) + 1;
      coffeeSeq.current.set(key, seq);
      api.put<{ entry: MealPlanEntry | null }>(`/api/plans/${planId}/coffee`, { date, mealId, count: cups })
        .then(({ entry }) => {
          // A newer tap is waiting or in flight — its response settles the state.
          if (coffeeSeq.current.get(key) !== seq || coffeeTimers.current.has(key)) return;
          setState(prev => ({
            ...prev,
            plans: prev.plans.map(p => p.id !== planId ? p : {
              ...p,
              entries: [...(p.entries || []).filter(e => !isCup(e)), ...(entry ? [entry] : [])],
            }),
          }));
        })
        .catch(err => console.error('Set coffee failed:', err));
    }, COFFEE_SAVE_DELAY_MS));
  }, [state.activePlanId, updateActivePlanEntries]);

  const setCoffeeHabit = useCallback(async (habit: CoffeeHabitItem[]) => {
    const settings = await api.put<{ coffeeHabit?: CoffeeHabitItem[] }>('/api/settings', { coffeeHabit: habit, today });
    setCoffeeHabitLocal(settings.coffeeHabit ?? []);
    // The server replaced the untouched future habit cups — reload every plan that has entries.
    const loadedIds = state.plans.filter(p => p.entries).map(p => p.id);
    const reloaded = await Promise.all(loadedIds.map(id => api.get<MealPlan>(planUrl(id, today)).catch(() => null)));
    const byId = new Map(reloaded.filter((p): p is MealPlan => !!p).map(p => [p.id, p]));
    setState(prev => ({ ...prev, plans: prev.plans.map(p => byId.get(p.id) ?? p) }));
  }, [today, state.plans]);

  const moveEntry = useCallback((entryId: number, toDate: string, toMealType: MealType) => {
    if (!state.activePlanId) return;
    // Optimistic
    updateActivePlanEntries(entries =>
      entries.map(e => e.id === entryId ? { ...e, date: toDate, mealType: toMealType } : e)
    );
    api.put(`/api/plans/${state.activePlanId}/entries/${entryId}/move`, { toDate, toMealType }).catch(err => {
      console.error('Move entry failed:', err);
    });
  }, [state.activePlanId, updateActivePlanEntries]);

  // --- Disabled slots (empty slot toggle) ---

  const toggleSlotDisabled = useCallback((date: string, mealType: MealType) => {
    if (!state.activePlanId) return;
    const slots = activePlan?.disabledSlots || [];
    const isCurrentlyDisabled = slots.some(s => s.date === date && s.mealType === mealType);

    // Optimistic toggle
    if (isCurrentlyDisabled) {
      updateActivePlanDisabledSlots(sl => sl.filter(s => !(s.date === date && s.mealType === mealType)));
    } else {
      updateActivePlanDisabledSlots(sl => [...sl, { date, mealType }]);
    }

    api.post(`/api/plans/${state.activePlanId}/disabled-slots`, { date, mealType }).catch(err => {
      console.error('Toggle disabled slot failed:', err);
    });
  }, [state.activePlanId, activePlan, updateActivePlanDisabledSlots]);

  // --- Slot notes (per date + mealType comment) ---

  const setSlotNote = useCallback((date: string, mealType: MealType, note: string) => {
    if (!state.activePlanId) return;
    const trimmed = note.trim();

    // Optimistic update: set/replace or remove when empty
    if (!trimmed) {
      updateActivePlanSlotNotes(notes => notes.filter(n => !(n.date === date && n.mealType === mealType)));
    } else {
      updateActivePlanSlotNotes(notes => {
        const others = notes.filter(n => !(n.date === date && n.mealType === mealType));
        return [...others, { date, mealType, note: trimmed }];
      });
    }

    api.post(`/api/plans/${state.activePlanId}/slot-notes`, { date, mealType, note: trimmed }).catch(err => {
      console.error('Set slot note failed:', err);
    });
  }, [state.activePlanId, updateActivePlanSlotNotes]);

  const setDayPersons = useCallback((date: string, persons: number | null) => {
    if (!state.activePlanId) return;
    const value = persons && persons >= 1 ? Math.min(50, Math.round(persons)) : null;

    updateActivePlanDayPersons(days => {
      const others = days.filter(d => d.date !== date);
      return value === null ? others : [...others, { date, persons: value }];
    });

    api.post(`/api/plans/${state.activePlanId}/day-persons`, { date, persons: value }).catch(err => {
      console.error('Set day persons failed:', err);
    });
  }, [state.activePlanId, updateActivePlanDayPersons]);

  // --- Several changes at once (💬 plan chat) ---

  const applyPlanChanges = useCallback(async (ops: PlanOp[] | UndoOp[], undo = false): Promise<UndoOp[]> => {
    if (!state.activePlanId) throw new Error('Kein Plan geöffnet');
    const result = await api.post<{ plan: MealPlan; undo: UndoOp[]; renamedMeals: Meal[] }>(`/api/plans/${state.activePlanId}/changes`, { ops, undo });
    const renamed = new Map(result.renamedMeals.map(m => [m.id, m]));
    const merge = (meals: Meal[]) => (renamed.size ? meals.map(m => renamed.get(m.id) ?? m) : meals);
    setState(prev => ({ ...prev, meals: merge(prev.meals), plans: prev.plans.map(p => (p.id === result.plan.id ? { ...p, ...result.plan } : p)) }));
    setQuickMeals(merge);
    return result.undo;
  }, [state.activePlanId]);

  // --- Excluded shopping ingredients (per-plan) ---

  // The shopping list's name lists (🚫 excluded, 🥫 bought anyway) match by shopping key: an
  // excluded „majoran (getrocknet)“ also hides „Majoran getrocknet“. Switching off removes every
  // stored spelling of the line (the server toggles one exact name per call); switching on stores
  // the shown name.
  const toggleShoppingName = useCallback((field: ShoppingNameList, path: string, name: string) => {
    if (!state.activePlanId) return;
    const normalized = name.toLowerCase().trim();
    if (!normalized) return;

    const key = shoppingNameKey(normalized);
    const stored = (activePlan?.[field] || []).filter(n => shoppingNameKey(n) === key);
    const names = stored.length > 0 ? stored : [normalized];
    const removing = stored.length > 0;

    updateActivePlanNames(field, list =>
      removing ? list.filter(n => !names.includes(n)) : [...list, ...names.filter(n => !list.includes(n))]
    );

    for (const n of names) {
      api.post(`/api/plans/${state.activePlanId}/${path}`, { name: n }).catch(err => {
        console.error(`Toggle ${path} failed:`, err);
        // Revert
        updateActivePlanNames(field, list => (removing ? [...list, n] : list.filter(x => x !== n)));
      });
    }
  }, [state.activePlanId, activePlan, updateActivePlanNames]);

  const toggleIngredientExcluded = useCallback(
    (name: string) => toggleShoppingName('excludedIngredients', 'excluded-ingredients', name),
    [toggleShoppingName]
  );
  const togglePantryBuy = useCallback(
    (name: string) => toggleShoppingName('pantryBuys', 'pantry-buys', name),
    [toggleShoppingName]
  );

  // --- Extras (free-form items) ---

  const addExtra = useCallback((category: ExtraItem['category'], name: string, amount: number, unit: string, courseId?: number) => {
    if (!state.activePlanId) return;

    const tempId = -Date.now();
    const newExtra: ExtraItem = { id: tempId, category, name, amount, unit, enabled: true, courseId };
    updateActivePlanExtras(extras => [...extras, newExtra]);

    api.post<ExtraItem>(`/api/plans/${state.activePlanId}/extras`, { category, name, amount, unit, courseId })
      .then(serverExtra => {
        updateActivePlanExtras(extras => extras.map(e => e.id === tempId ? serverExtra : e));
      })
      .catch(err => {
        console.error('Add extra failed:', err);
        updateActivePlanExtras(extras => extras.filter(e => e.id !== tempId));
      });
  }, [state.activePlanId, updateActivePlanExtras]);

  const updateExtra = useCallback((extraId: number, updates: Partial<Pick<ExtraItem, 'name' | 'amount' | 'unit' | 'enabled'>>) => {
    if (!state.activePlanId) return;
    updateActivePlanExtras(extras => extras.map(e => e.id === extraId ? { ...e, ...updates } : e));
    api.put(`/api/plans/${state.activePlanId}/extras/${extraId}`, updates).catch(err => {
      console.error('Update extra failed:', err);
    });
  }, [state.activePlanId, updateActivePlanExtras]);

  const removeExtra = useCallback((extraId: number) => {
    if (!state.activePlanId) return;
    updateActivePlanExtras(extras => extras.filter(e => e.id !== extraId));
    api.delete(`/api/plans/${state.activePlanId}/extras/${extraId}`).catch(err => {
      console.error('Remove extra failed:', err);
    });
  }, [state.activePlanId, updateActivePlanExtras]);

  // --- Menu courses ---

  const updateActivePlanCourses = useCallback((updater: (courses: MenuCourse[]) => MenuCourse[]) => {
    setState(prev => ({
      ...prev,
      plans: prev.plans.map(p =>
        p.id === prev.activePlanId
          ? { ...p, courses: updater(p.courses || []) }
          : p
      ),
    }));
  }, []);

  const addCourse = useCallback(() => {
    if (!state.activePlanId) return;

    const tempId = -Date.now();
    const currentCourses = activePlan?.courses || [];
    const nextOrder = currentCourses.length > 0 ? Math.max(...currentCourses.map(c => c.sortOrder)) + 1 : 1;
    const newCourse: MenuCourse = { id: tempId, sortOrder: nextOrder, label: `Gang ${nextOrder}`, comment: '' };
    updateActivePlanCourses(courses => [...courses, newCourse]);

    api.post<MenuCourse>(`/api/plans/${state.activePlanId}/courses`, {})
      .then(serverCourse => {
        updateActivePlanCourses(courses => courses.map(c => c.id === tempId ? serverCourse : c));
      })
      .catch(err => {
        console.error('Add course failed:', err);
        updateActivePlanCourses(courses => courses.filter(c => c.id !== tempId));
      });
  }, [state.activePlanId, activePlan, updateActivePlanCourses]);

  const updateCourse = useCallback((courseId: number, updates: Partial<Pick<MenuCourse, 'label' | 'comment'>>) => {
    if (!state.activePlanId) return;
    updateActivePlanCourses(courses => courses.map(c => c.id === courseId ? { ...c, ...updates } : c));
    api.put(`/api/plans/${state.activePlanId}/courses/${courseId}`, updates).catch(err => {
      console.error('Update course failed:', err);
    });
  }, [state.activePlanId, updateActivePlanCourses]);

  /** Gone from the plan at once, from the server when the „Rückgängig“ time is over. */
  const removeCourse = useCallback((courseId: number) => {
    const plan = activePlan;
    const course = plan?.courses?.find(c => c.id === courseId);
    if (!plan || !course) return;
    const ofCourse = {
      entries: (plan.entries || []).filter(e => e.date === `course_${courseId}`),
      extras: (plan.extras || []).filter(e => e.courseId === courseId),
    };
    const update = (change: (p: MealPlan) => MealPlan) =>
      setState(prev => ({ ...prev, plans: prev.plans.map(p => (p.id === plan.id ? change(p) : p)) }));
    const drop = () => update(p => ({
      ...p,
      courses: (p.courses || []).filter(c => c.id !== courseId),
      entries: (p.entries || []).filter(e => e.date !== `course_${courseId}`),
      extras: (p.extras || []).filter(e => e.courseId !== courseId),
    }));
    // A plan loaded again in the meantime already brought the course back.
    const restore = () => update(p => (p.courses || []).some(c => c.id === courseId) ? p : ({
      ...p,
      courses: [...(p.courses || []), course],
      entries: [...(p.entries || []), ...ofCourse.entries],
      extras: [...(p.extras || []), ...ofCourse.extras],
    }));

    drop();
    deferWithUndo({
      text: `„${course.label}“ entfernt`,
      commit: () => {
        api.delete(`/api/plans/${plan.id}/courses/${courseId}`, { keepalive: true }).then(drop).catch(() => {
          restore();
          showToast({ text: `„${course.label}“ konnte nicht entfernt werden.` });
        });
      },
      undo: restore,
    });
  }, [activePlan]);

  const renameIngredientInAllMeals = useCallback((oldNames: string[], newName: string) => {
    const names = new Set(oldNames.filter(n => n.trim() && n !== newName));
    if (!newName.trim() || names.size === 0) return;
    const renamed = <T extends { name: string }>(ing: T): T => (names.has(ing.name) ? { ...ing, name: newName } : ing);

    // Optimistic
    setState(prev => ({
      ...prev,
      meals: prev.meals.map(meal => ({
        ...meal,
        ingredients: meal.ingredients.map(renamed),
        shoppingIngredients: meal.shoppingIngredients?.map(renamed),
      })),
    }));

    api.put<Meal[]>('/api/meals/rename-ingredient', { oldNames: [...names], newName })
      .then(updatedMeals => {
        // The server returns ALL meals — split them like on load, or QuickMeals land in the recipe views.
        setState(prev => ({ ...prev, meals: updatedMeals.filter(m => !m.isQuick) }));
        setQuickMeals(updatedMeals.filter(m => m.isQuick).sort((a, b) => (b.id > a.id ? 1 : -1)));
      })
      .catch(err => {
        console.error('Rename failed:', err);
      });
  }, []);

  // Build a compatibility layer: the old state shape for components that read state.entries etc.
  // Its meals are what the recipe views list — hidden woks stay out (ownRecipes has them).
  const compatState: MealPlanState = React.useMemo(() => ({
    plans: shownPlans,
    activePlanId: state.activePlanId,
    meals: visibleMeals,
  }), [shownPlans, state.activePlanId, visibleMeals]);

  return (
    <MealPlanContext.Provider
      value={{
        state: compatState,
        activePlan: shownPlan,
        allMealsForActivePlan,
        ownRecipes: state.meals,
        quickMeals,
        saveQuickMeal,
        setMealQuick,
        woks,
        saveWok,
        setMealHidden,
        drinks,
        coffeeHabit,
        setCoffeeHabit,
        setCoffeeCount,
        loadPlanDetails,
        isLoading,
        error,
        defaultServings,
        setDefaultServings,
        nutritionTargets,
        setNutritionTargets,
        mealsPerDay,
        setMealsPerDay,
        nutritionProfile,
        setNutritionProfile,
        useOptimalPortions,
        setUseOptimalPortions,
        nutritionLogEnabled,
        setNutritionLogEnabled,
        defaultRecipeSort,
        setDefaultRecipeSort,
        pantryStaples,
        setPantryStaples,
        freshIngredients,
        setFreshIngredients,
        healthEnabled,
        setHealthEnabled,
        healthActiveFactor,
        setHealthActiveFactor,
        healthTokenSet,
        createHealthToken,
        revokeHealthToken,
        activityDays,
        activityLastReceivedAt,
        clearActivity,
        activity,
        flexibleSportEnabled,
        setFlexibleSportEnabled,
        trainings,
        addTraining,
        deleteTraining,
        sport,
        calorieBankSettings,
        setCalorieBankSettings,
        calorieBank,
        targetsForDate,
        todayTargets,
        today,
        createPlan,
        selectPlan,
        deletePlan,
        renamePlan,
        updatePlanServings,
        updatePlanPortionFactor,
        archivePlan,
        resetMealPlan,
        joinSharedPlan,
        leavePlan,
        refreshPlans,
        addMeal,
        importMeals,
        importSharedMeal,
        duplicateMeal,
        updateMeal,
        deleteMeal,
        deleteMealWithUndo,
        toggleMealStar,
        estimateNutrition,
        estimatingMealIds,
        uploadMealPhoto,
        deleteMealPhoto,
        downloadMealPhotoFromUrl,
        addMealToSlot,
        applyPlanChanges,
        savePlanIngredient,
        removeEntry,
        toggleEntryEnabled,
        updateEntryServings,
        moveEntry,
        toggleSlotDisabled,
        setSlotNote,
        setDayPersons,
        toggleIngredientExcluded,
        togglePantryBuy,
        renameIngredientInAllMeals,
        addExtra,
        updateExtra,
        removeExtra,
        addCourse,
        updateCourse,
        removeCourse,
      }}
    >
      {children}
    </MealPlanContext.Provider>
  );
};

export const useMealPlan = () => {
  const context = useContext(MealPlanContext);
  if (!context) {
    throw new Error('useMealPlan must be used within MealPlanProvider');
  }
  return context;
};

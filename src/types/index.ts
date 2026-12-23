export type NutritionInfo = {
  kcal: number;
  protein: number;
  carbs: number;
  fat: number;
  fiber: number;
  sugar: number;
}

// Background-only micronutrients (vitamins + trace elements). Kept SEPARATE from
// NutritionInfo on purpose: the UI iterates over `keyof NutritionInfo` (DISPLAY_KEYS,
// NUTRITION_KEYS, NUTRITION_LABELS), so keeping these out of that type ensures they
// are logged but never rendered. All optional — meals estimated before this feature,
// or fields the AI couldn't estimate, simply lack them. Units encoded in the key
// suffix (_ug = µg, _mg = mg, _g = g); vitaminD_ug is µg (not IU).
export type MicroNutrients = {
  vitaminA_ug: number;
  vitaminC_mg: number;
  vitaminD_ug: number;
  vitaminE_mg: number;
  vitaminB12_ug: number;
  folate_ug: number;
  calcium_mg: number;
  magnesium_mg: number;
  iron_mg: number;
  zinc_mg: number;
  selenium_ug: number;
  potassium_mg: number;
  omega3_g: number;
}

export type NutritionTargets = {
  kcal: number;
  protein: number;
  carbs: number;
  fat: number;
  fiber: number;
  sugar: number;
}

export const DEFAULT_NUTRITION_TARGETS: NutritionTargets = {
  kcal: 2000,
  protein: 50,
  carbs: 260,
  fat: 65,
  fiber: 30,
  sugar: 25,
};

export type ActivityLevel = 'sedentary' | 'lightly_active' | 'moderate' | 'very_active';
export type TrainingIntensity = 'light' | 'moderate' | 'intense';
export type FitnessGoal = 'bulk' | 'maintain' | 'cut';
export type DayType = 'strength' | 'cardio' | 'rest';

export type WeekDayTypes = {
  mon: DayType; tue: DayType; wed: DayType; thu: DayType;
  fri: DayType; sat: DayType; sun: DayType;
};

export type NutritionProfile = {
  age: number;
  gender: 'm' | 'f';
  heightCm: number;
  weightKg: number;
  bodyFatPercent?: number;
  activityLevel: ActivityLevel;
  strengthIntensity: TrainingIntensity;
  cardioIntensity: TrainingIntensity;
  goal: FitnessGoal;
  aggressiveness: number; // 0-100
  weekDayTypes: WeekDayTypes;
  /** Micros covered by supplements (keys of MicroNutrients); older profiles may still hold
   *  calculator keys like 'vitaminDIu' — read via normalizeSupplementedMicros(). */
  supplementedMicros?: string[];
};

export const DEFAULT_NUTRITION_PROFILE: NutritionProfile = {
  age: 30,
  gender: 'm',
  heightCm: 178,
  weightKg: 80,
  activityLevel: 'lightly_active',
  strengthIntensity: 'moderate',
  cardioIntensity: 'moderate',
  goal: 'maintain',
  aggressiveness: 50,
  weekDayTypes: { mon: 'strength', tue: 'rest', wed: 'strength', thu: 'cardio', fri: 'strength', sat: 'rest', sun: 'rest' },
};

/** Flexible sport mode: a training logged for one day in the plan. */
export type TrainingType = 'cardio' | 'strength' | 'walk' | 'sport' | 'mobility';
export type Training = {
  id: number;
  date: string;
  type: TrainingType;
  intensity: TrainingIntensity;
  minutes: number;
};

/** One day of Apple Health "Active Energy" (kcal), pushed by the iOS Shortcut. */
export type ActivityDay = {
  date: string;
  activeKcal: number;
};

export type WeightEntry = {
  id: number;
  date: string;
  weight: number;
  bodyFat?: number;
};

export type CalculatedNutrition = {
  bmr: number;
  tdee: number;
  targetKcal: number;
  proteinG: number;
  proteinKcal: number;
  fatG: number;
  fatKcal: number;
  carbsG: number;
  carbsKcal: number;
  fiberG: number;
  waterL: number;
};

export type Ingredient = {
  name: string;
  amount: number;
  amountMax?: number;
  unit: string;
  /**
   * Subheading of the recipe view („Für den Teig“, „Espresso-Gel-Schicht“) — consecutive
   * ingredients with the same section form one group. Recipe ingredients only; shopping
   * ingredients are one flat list and never carry it.
   */
  section?: string;
}

export type Meal = {
  id: string;
  name: string;
  ingredients: Ingredient[];
  shoppingIngredients?: Ingredient[];
  defaultServings: number;
  starred: boolean;
  rating?: number;
  category?: string;
  tags?: string[];
  photoUrl?: string;
  recipeUrl?: string;
  comment?: string;
  recipeText?: string;
  prepTime?: number;
  totalTime?: number;
  nutritionPerServing?: NutritionInfo & Partial<MicroNutrients>;
  /**
   * AI-estimated weight of ONE ready-to-eat serving in grams — ingredients plus the water
   * a dish soaks up or boils off (server/portionWeight.js). Makes fractional portion counts
   * ("1,3 Portionen") judgeable. Undefined until estimated.
   */
  portionWeight?: number;
  /** Meal eaten without recipe (canteen etc.): nutrition only, hidden from recipe lists. */
  isQuick?: boolean;
  /** ☕ Drink template (a QuickMeal) for the per-day coffee counter — not in the QuickMeal picker. */
  isDrink?: boolean;
  /**
   * Single ingredient planned with a meal (a QuickMeal, not in its picker): one serving = its only
   * ingredient's base amount (1 Stück, 100 g), see utils/planIngredient.ts.
   */
  isIngredient?: boolean;
  /**
   * Not listed in the recipe views: woks start hidden, and so do versions the plan chat made for one
   * plan only; „In Rezepte übernehmen“ lists them. Everything else stays: plan entries, shopping
   * list, scores, the 🥢 Wok window.
   */
  hiddenFromRecipes?: boolean;
  /** 🥢 What a wok was built from (sauce, base, ingredients) — for the history and „Abwandeln“. */
  wokCombo?: WokCombo;
  /**
   * Recipe engine (prompts + rules + model, server/recipeStyle.js) that built the recipe or last
   * re-parsed it. Older ones get „Auf vN umsteigen“ in the recipe view. Undefined: no engine
   * (QuickMeals, woks) or unknown.
   */
  engineVersion?: number;
  /** 🧩 Other recipes this one contains (utils/subRecipes.ts); shopping list and nutrition include them. */
  subRecipes?: SubRecipe[];
  createdAt?: string;
}

/** Link to a recipe that goes into another one: `servings` of it per `defaultServings` of the dish. */
export type SubRecipe = {
  mealId: string;
  /** Snapshot of the name, shown when the linked recipe no longer exists. */
  name: string;
  servings: number;
};

/** Where a saved recipe version came from (server/mealRevisions.js REVISION_SOURCES). */
export type RevisionSource =
  | 'baseline' | 'manual' | 'edit' | 'import-url' | 'import-text' | 'import-photo' | 'ai-generate'
  | 'reparse' | 'restore' | 'chat' | 'protein-upgrade' | 'variant' | 'wok' | 'restyle' | 'markers' | 'reorder' | 'normalize' | 'upgrade' | 'other';

/** What an import, re-parse or restore put into the recipe form, before the user changed it further. */
export type EngineSnapshot = {
  source: RevisionSource;
  /** 'restore': the version it went back to. */
  revisionId?: number;
  name: string;
  ingredients: Ingredient[];
  defaultServings: number;
  recipeText: string;
};

/** Sent with a save so the history knows the origin (`copyOf`: a variant inherits that history). */
export type MealRevisionInput = { source?: RevisionSource; engine?: EngineSnapshot; copyOf?: string };

/** One entry of GET /api/meals/:id/revisions. */
export type MealRevisionInfo = {
  id: number;
  source: RevisionSource;
  byUser: boolean;
  createdAt: string;
  engineVersion: number | null;
  engineLabel: string | null;
  summary: string[];
  /** Same content as the saved recipe. */
  current: boolean;
};

/** GET /api/meals/:id/revisions/:revisionId — one version with its content. */
export type MealRevisionDetail = {
  id: number;
  createdAt: string;
  name: string;
  ingredients: Ingredient[];
  defaultServings: number | null;
  recipeText: string;
  /** null = not recorded for this version. */
  shoppingIngredients: Ingredient[] | null;
  /** The ingredients as lines for /api/parse-ingredients. */
  ingredientText: string;
  /** What going back changes compared with the saved recipe. */
  changes: string[];
};

/** 🥢 Rice/noodle bases of the wok builder; labels and default grams in constants/wok.ts. */
export type WokBaseKey = 'basmati' | 'jasmin' | 'vollkornreis' | 'udon' | 'reisnudeln' | 'glasnudeln' | 'mie' | 'soba';

/** 🥢 The selection a wok was built from, stored with the wok (a normal recipe, category 'wok'). */
export type WokCombo = {
  /** Recipe id of the wok sauce at build time (may be deleted later). */
  sauceId: string | null;
  /** Snapshot of the sauce name. */
  sauceName: string | null;
  /** Sauce portions per wok portion (0.25–3; the builder offers 0.75 / 1 / 1.25). */
  sauceFactor: number;
  /** null = ohne Beilage. Grams per portion — raw/dry unless the label says vorgegart. */
  base: { key: WokBaseKey; label: string; grams: number } | null;
  /** Ingredient chips as entered, e.g. "Hähnchenbrust 150 g", "Brokkoli". */
  ingredients: string[];
  /** Optional free text, e.g. "scharf, mit Ei". */
  wish: string | null;
};

/** 🥢 A computed wok for ONE portion (POST /api/wok/generate). */
export type WokResult = {
  name: string;
  /** Recipe ingredients: the scaled sauce, the base and the AI's items. */
  ingredients: Ingredient[];
  /** Same for the shopping list (the sauce's shopping ingredients, garlic cloves as bulbs …). */
  shoppingIngredients: Ingredient[];
  /** The AI's own items without sauce and base — sent back as `previous` with corrections. */
  items: Ingredient[];
  /** Markdown steps: order and frying times. */
  recipeText: string;
  /** One line per component: "- Bestandteil (Menge): ca. X kcal, Y g Protein". */
  breakdown: string;
  prepTime: number | null;
  totalTime: number | null;
  nutritionPerServing: NutritionInfo & Partial<MicroNutrients>;
  tags: string[];
  /** Normalized echo of the request (sauce name and base label filled in). */
  combo: WokCombo;
};

/** 🥢 Payload of POST /api/meals/wok: a computed wok saved as a (hidden) recipe for one portion. */
export type WokSaveData = {
  name: string;
  ingredients: Ingredient[];
  shoppingIngredients: Ingredient[];
  recipeText: string;
  /** Appended to the recipe text as „Nährwerte pro Portion“. */
  breakdown?: string;
  prepTime?: number;
  totalTime?: number;
  nutritionPerServing: NutritionInfo & Partial<MicroNutrients>;
  tags?: string[];
  wokCombo: WokCombo;
}

/** Payload for creating/updating a quick meal. */
export type QuickMealData = {
  name: string;
  description?: string;
  breakdown?: string;
  nutritionPerServing: NutritionInfo & Partial<MicroNutrients>;
  removePhoto?: boolean;
  /** Create a ☕ drink instead of a QuickMeal (only read on create). */
  isDrink?: boolean;
}

/** ☕ Daily coffee habit: these drinks are pre-planned on every day from today on. */
export type CoffeeHabitItem = {
  mealId: string;
  count: number;
}

export type MealType = 'breakfast' | 'lunch' | 'dinner' | 'snacks' | 'drinks' | 'misc' | 'food';

export type PlanType = 'weekly' | 'menu';

export type MenuCourse = {
  id: number;
  sortOrder: number;
  label: string;
  comment: string;
}

export type MealPlanEntry = {
  id: number;
  date: string; // ISO format YYYY-MM-DD
  mealType: MealType;
  mealId: string;
  /** Portions cooked — from the context already with the plan's `portionFactor`. */
  servings: number;
  /** Stored portions of an entry scaled by `portionFactor` (utils/planPortions.ts); unset otherwise. */
  baseServings?: number;
  enabled: boolean;
  /**
   * ☕ Personal entry (coffee, meal type 'drinks' on a plan day): only visible to its user and
   * counted fully for them — not divided by the day's persons. `servings` = cups.
   */
  personal?: boolean;
}

export type Collaborator = {
  id: number;
  email: string;
}

export type ExtraItem = {
  id: number;
  category: 'snacks' | 'drinks' | 'misc' | 'food';
  name: string;
  amount: number;
  unit: string;
  enabled: boolean;
  courseId?: number;
}

export type DisabledSlot = {
  date: string;
  mealType: MealType;
}

export type SlotNote = {
  date: string;
  mealType: MealType;
  note: string;
}

/**
 * Person count for one day of a plan. Overrides `MealPlan.defaultServings` for that day:
 * it is what the day's totals are divided by for per-person values, and the default portion
 * count when a meal is added to that day. No entry = the plan's count applies.
 */
export type DayPersons = {
  date: string;
  persons: number;
}

export type MealPlan = {
  id: number;
  name: string;
  planType?: PlanType;
  startDate: string | null;
  endDate: string | null;
  archived?: boolean;
  defaultServings?: number;
  /** „Für große Esser“: this much more of every recipe and single ingredient (1, 1.25, 1.5). */
  portionFactor?: number;
  entries: MealPlanEntry[];
  extras: ExtraItem[];
  disabledSlots?: DisabledSlot[];
  slotNotes?: SlotNote[];
  dayPersons?: DayPersons[];
  excludedIngredients?: string[];
  /** 🥫 Lines the Vorratskammer covers that are bought this time anyway (lowercased names). */
  pantryBuys?: string[];
  courses?: MenuCourse[];
  createdAt?: string;
  isOwner?: boolean;
  ownerEmail?: string | null;
  collaborators?: Collaborator[];
  sharedMeals?: Meal[];
  entryCount?: number;
}

export type MealPlanState = {
  plans: MealPlan[];
  activePlanId: number | null;
  meals: Meal[];
}

export type User = {
  id: number;
  email: string;
  defaultServings: number;
  isAdmin?: boolean;
  /** Personal feature: NAPO campus lunch menu in the quick meal dialog. */
  napoMenu?: boolean;
  /** Personal feature: Mensa Inffeldgasse menu in the quick meal dialog. */
  mensaMenu?: boolean;
  nutritionTargets?: NutritionTargets;
  mealsPerDay?: number;
}

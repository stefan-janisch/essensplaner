import type { WokBaseKey } from '../types/index.js';

/**
 * 🥢 Bases of the wok builder. Keys, labels and default grams must match WOK_BASES in
 * server/wok.js: the label goes into the AI prompt and becomes the ingredient name. Grams are
 * per portion — raw/dry weight unless the label says vorgegart. `short` is the pill text,
 * `note` the suffix of the grams field („75 g roh“).
 */
export const WOK_BASES: { key: WokBaseKey; label: string; short: string; defaultGrams: number; note: string }[] = [
  { key: 'basmati', label: 'Basmatireis', short: 'Basmati', defaultGrams: 75, note: 'roh' },
  { key: 'jasmin', label: 'Jasminreis', short: 'Jasmin', defaultGrams: 75, note: 'roh' },
  { key: 'vollkornreis', label: 'Vollkornreis', short: 'Vollkorn', defaultGrams: 75, note: 'roh' },
  { key: 'udon', label: 'Udon-Nudeln (vorgegart)', short: 'Udon', defaultGrams: 200, note: 'vorgegart' },
  { key: 'reisnudeln', label: 'Reisnudeln', short: 'Reisnudeln', defaultGrams: 75, note: 'getrocknet' },
  { key: 'glasnudeln', label: 'Glasnudeln', short: 'Glasnudeln', defaultGrams: 60, note: 'getrocknet' },
  { key: 'mie', label: 'Mie-Nudeln', short: 'Mie', defaultGrams: 80, note: 'getrocknet' },
  { key: 'soba', label: 'Soba-Nudeln', short: 'Soba', defaultGrams: 80, note: 'getrocknet' },
];

/**
 * Sauce portions per wok portion. A wok sauce's servings ARE wok portions (≈ 60–80 ml finished
 * sauce each), so the user only picks weniger / normal / mehr.
 */
export const SAUCE_AMOUNTS = [
  { value: 0.75, label: 'weniger' },
  { value: 1, label: 'normal' },
  { value: 1.25, label: 'mehr' },
];

/** Portion sizes per person offered before a wok is entered into the plan. */
export const WOK_SIZES = [0.75, 1, 1.25, 1.5];

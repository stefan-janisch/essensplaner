import { componentHeadings, fromFormRows, hasSections, toFormRows, withSections } from '../utils/ingredientSections';
import React, { useState, useRef, useMemo, useEffect } from 'react';
import { RECIPE_CATEGORIES } from '../constants/categories';
import { TAG_GROUPS, parseTag, formatTag } from '../constants/tags';
import type { Meal, Ingredient, EngineSnapshot, MealRevisionInput, MealRevisionInfo, RevisionSource } from '../types/index.js';
import { sortByOrderOfUse } from '../utils/ingredientOrder';
import { api } from '../api/client';
import { RECIPE_ENGINE_VERSION, REVISION_SOURCE_LABELS } from '../constants/recipeEngine';
import { compressImage } from '../utils/image';
import { browserImportText } from '../utils/browserImport';
import type { BrowserImport } from '../utils/browserImport';
import { useMealPlan } from '../context/MealPlanContext';
import { findByRecipeUrl, initialLinkServings, isLinked } from '../utils/subRecipes';
import type { SubRecipeDraft, SubRecipeRow } from '../utils/subRecipes';
import { SubRecipesField } from './SubRecipesField';
import { ImageSearchDialog } from './ImageSearchDialog';
import { imageSearchQuery } from '../utils/imageSearch';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';

// Recipe-ingredient amounts may be ranges ("150-200"); we keep the raw text while editing
// and split it into amount/amountMax on submit.
// Heading rows (`isHeading`, text in `name`) exist only in the form — on save they become the
// `section` of the ingredients below them (utils/ingredientSections).
type FormIngredient = Ingredient & { amountText?: string; isHeading?: boolean };

const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } };

const headingRow = (name: string): FormIngredient => ({ name, amount: 0, unit: '', amountText: '' });
const toEditorRows = (list: Ingredient[]): FormIngredient[] =>
  toFormRows<FormIngredient>(list.map(ing => ({ ...ing, amountText: formatAmountRange(ing.amount, ing.amountMax) })), headingRow);

// "150-200" -> { amount: 150, amountMax: 200 }; "150" -> { amount: 150 }. Tolerates commas.
function parseAmountRange(text: string): { amount: number; amountMax?: number } {
  const parts = String(text ?? '')
    .replace(/,/g, '.')
    .split('-')
    .map(p => parseFloat(p.trim()))
    .filter(n => !isNaN(n));
  const amount = parts[0] || 0;
  const max = parts[1];
  if (max != null && max > amount) return { amount, amountMax: max };
  return { amount };
}

function formatAmountRange(amount: number, amountMax?: number): string {
  if (amountMax != null) return `${amount}-${amountMax}`;
  return amount ? String(amount) : '';
}

/** Form rows → ingredients: heading rows become the `section` of the rows below them. */
function rowsToIngredients(rows: FormIngredient[]): Ingredient[] {
  return fromFormRows(rows)
    .filter(ing => ing.name.trim())
    .map(ing => {
      const { amount, amountMax } = parseAmountRange(ing.amountText ?? String(ing.amount || ''));
      const out: Ingredient = { name: ing.name, amount, unit: ing.unit };
      if (amountMax != null) out.amountMax = amountMax;
      if (ing.section) out.section = ing.section;
      return out;
    })
    .filter(ing => ing.amount >= 0);
}

/** POST /api/meals/:id/reparse (server/recipeReparse.js), streamed as NDJSON. */
type ReparseResult = {
  name: string; servings: number; ingredientText: string; recipeText: string;
  prepTime: number | null; totalTime: number | null; changes: string[];
  engineVersion: number; usedSource: boolean; sourceError: string | null; usedHistory: boolean;
  seconds: number; costUsd: number | null;
};
type ReparseEvent =
  | { type: 'status'; phase: 'source' | 'thinking' }
  | { type: 'ping' }
  | { type: 'done'; result: ReparseResult }
  | { type: 'error'; error: string };
type ReparsePhase = 'source' | 'thinking' | 'ingredients';
const REPARSE_PHASE_LABELS: Record<ReparsePhase, string> = {
  source: '🌐 Lädt die Quelle…',
  thinking: '🤖 Überarbeitet das Rezept…',
  ingredients: '🧾 Liest die Zutaten…',
};
type RevisionHistory = {
  revisions: MealRevisionInfo[]; engineVersion: number | null; currentEngineVersion: number;
  engineVersions: Record<string, string>;
};

type ParsedRecipe = {
  name: string; ingredientText: string; recipeText: string; servings: number;
  photoUrl?: string | null; category?: string | null; tags?: string[]; prepTime?: number | null; totalTime?: number | null;
  /** Address of the imported page after redirects (URL import). */
  pageUrl?: string;
  /** Other recipes this one needs (server/subRecipes.js). */
  subRecipes?: { name: string; url: string | null; required: boolean; ingredientLine: string | null }[];
};

// `categoryHint` 'wok_sauce': the user is creating a wok sauce — the server then sets that
// category and counts servings as wok portions instead of the source's servings.
async function parseRecipeFromURL(url: string, existingTags: string[], categoryHint?: string): Promise<ParsedRecipe> {
  const response = await fetch(`${API_URL}/api/parse-recipe-url`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, existingTags, categoryHint }),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || 'Fehler beim Parsen der URL');
  }
  return response.json();
}

async function parseRecipeFromText(text: string, existingTags: string[], categoryHint?: string): Promise<ParsedRecipe> {
  const response = await fetch(`${API_URL}/api/parse-recipe-text`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, existingTags, categoryHint }),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: 'Fehler beim Parsen des Textes' }));
    throw new Error(error.error || 'Fehler beim Parsen des Textes');
  }
  return response.json();
}

async function parseRecipeFromImages(files: File[], existingTags: string[], categoryHint?: string): Promise<ParsedRecipe> {
  const formData = new FormData();
  for (const f of files) formData.append('photos', f);
  formData.append('existingTags', JSON.stringify(existingTags));
  if (categoryHint) formData.append('categoryHint', categoryHint);
  const response = await fetch(`${API_URL}/api/parse-recipe-image`, {
    method: 'POST',
    credentials: 'include',
    body: formData,
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: 'Fehler beim Parsen des Fotos' }));
    throw new Error(error.error || 'Fehler beim Parsen des Fotos');
  }
  return response.json();
}

async function generateRecipeFromDescription(description: string, existingTags: string[], categoryHint?: string): Promise<ParsedRecipe> {
  const response = await fetch(`${API_URL}/api/generate-recipe`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ description, existingTags, categoryHint }),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: 'Fehler beim Erstellen des Rezepts' }));
    throw new Error(error.error || 'Fehler beim Erstellen des Rezepts');
  }
  return response.json();
}

// Re-encode an image to JPEG with a long-edge cap. Cuts upload size and Vision API tokens.
// Rewrites the „Zubereitung“ by the app's recipe style (server/recipeStyle.js). The ingredient
// list goes along so the steps can name ingredients like the list and drop amounts it carries.
async function cleanRecipeText(
  recipeText: string, ingredientText = '', servings?: number, linkedRecipes: { name: string; servings?: number }[] = [],
): Promise<string> {
  const response = await fetch(`${API_URL}/api/clean-recipe-text`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ recipeText, ingredientText, servings, linkedRecipes }),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || 'Fehler beim Bereinigen');
  }
  const data = await response.json();
  return data.cleanedText;
}

async function parseIngredientsWithAI(ingredientText: string): Promise<{ ingredients: Ingredient[]; shoppingIngredients: Ingredient[]; servings: number | null }> {
  const response = await fetch(`${API_URL}/api/parse-ingredients`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ingredientText }),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || 'Fehler beim Parsen');
  }
  return response.json();
}

/**
 * An imported list for its final text: grouped under the text's components („### Teig“) when the
 * source gave one flat list (POST /api/ingredient-sections), then in order of use. `changed` =
 * the list differs from the parsed one. A failed call keeps the list flat.
 */
async function organizeImportedIngredients(list: Ingredient[], recipeText: string): Promise<{ ingredients: Ingredient[]; changed: boolean }> {
  let ingredients = list;
  let grouped = false;
  const headings = componentHeadings(recipeText);
  if (headings.length >= 2 && list.length >= 2 && !hasSections(list)) {
    try {
      const { sections } = await api.post<{ sections: string[] | null }>('/api/ingredient-sections', {
        ingredients: list.map(({ name, amount, unit }) => ({ name, amount, unit })), recipeText,
      });
      if (sections?.length === list.length) { ingredients = withSections(list, sections, headings); grouped = true; }
    } catch { /* stays one list */ }
  }
  const sorted = sortByOrderOfUse(ingredients, recipeText);
  return { ingredients: sorted.ingredients, changed: grouped || sorted.changed };
}

/**
 * 🧩 An imported page → a complete recipe for a link, with the same steps as the form's own import
 * (clean-up and ingredient parsing side by side, then order of use).
 */
async function buildSubRecipeDraft(parsed: ParsedRecipe, url: string): Promise<SubRecipeDraft> {
  const [recipeText, parsedIngs] = await Promise.all([
    parsed.recipeText.trim()
      ? cleanRecipeText(parsed.recipeText, parsed.ingredientText, parsed.servings).catch(() => parsed.recipeText)
      : '',
    parseIngredientsWithAI(parsed.ingredientText),
  ]);
  if (parsedIngs.ingredients.length === 0) throw new Error('Keine Zutaten gefunden');
  const { ingredients } = await organizeImportedIngredients(parsedIngs.ingredients, recipeText);
  return {
    meal: {
      name: parsed.name, ingredients, shoppingIngredients: parsedIngs.shoppingIngredients, defaultServings: parsed.servings,
      starred: false, recipeUrl: url, recipeText: recipeText || undefined, category: parsed.category || undefined,
      tags: parsed.tags?.length ? parsed.tags : undefined,
      prepTime: parsed.prepTime || undefined, totalTime: parsed.totalTime || undefined,
    },
    photoUrl: parsed.photoUrl,
    revision: { engine: { source: 'import-url', name: parsed.name, ingredients, defaultServings: parsed.servings, recipeText } },
  };
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : 'Unbekannter Fehler');

export interface RecipeFormData {
  meal: Omit<Meal, 'id'>;
  photoFile?: File | null;
  deletePhoto?: boolean;
  remotePhotoUrl?: string;
  /** What an import / re-parse produced, for the recipe history (pass on to addMeal/updateMeal). */
  revision?: MealRevisionInput;
}

interface RecipeFormProps {
  initialData?: Partial<Meal>;
  /** Category of a new recipe (no initialData), e.g. 'wok_sauce' from the wok builder. */
  defaultCategory?: string;
  allUserTags?: string[];
  formId?: string;
  onSubmit: (data: RecipeFormData) => void;
  onCancel?: () => void;
  submitLabel?: string;
  showUrlParsing?: boolean;
  /** Page data from the 🔖 browser import: starts in the 📝 Text import with text, source and photo filled in. */
  initialImport?: BrowserImport;
  /** Existing recipe: start 🔄 „Mit aktueller Engine neu parsen“ right away (recipe view → „Auf vN umsteigen“). */
  autoReparse?: boolean;
}

// --- Tag Group Selector with autocomplete ---
function TagGroupSelector({
  groupKey,
  label,
  predefinedValues,
  selectedTags,
  allKnownValues,
  onToggle,
  onAdd,
  onRemove,
}: {
  groupKey: string;
  label: string;
  predefinedValues: string[];
  selectedTags: string[];
  allKnownValues: string[];
  onToggle: (tag: string) => void;
  onAdd: (tag: string) => void;
  onRemove: (tag: string) => void;
}) {
  const [input, setInput] = useState('');
  const [showSuggestions, setShowSuggestions] = useState(false);

  const selectedValues = selectedTags
    .map(t => parseTag(t))
    .filter(p => p && p.key === groupKey)
    .map(p => p!.value);

  // Merge predefined + custom values from user's existing recipes
  const allValues = useMemo(() => {
    const set = new Set([...predefinedValues, ...allKnownValues]);
    return [...set].sort();
  }, [predefinedValues, allKnownValues]);

  const filteredSuggestions = input.trim()
    ? allValues.filter(v => v.toLowerCase().includes(input.toLowerCase()) && !selectedValues.includes(v))
    : allValues.filter(v => !selectedValues.includes(v));

  const handleAddCustom = (value: string) => {
    const v = value.trim().toLowerCase();
    if (v && !selectedValues.includes(v)) {
      onAdd(formatTag(groupKey, v));
    }
    setInput('');
    setShowSuggestions(false);
  };

  return (
    <div style={{ marginBottom: '10px' }}>
      <label style={{ display: 'block', marginBottom: '4px', fontSize: '13px', fontWeight: 500, color: 'var(--text-h)' }}>{label}:</label>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginBottom: '4px' }}>
        {predefinedValues.map(value => {
          const tag = formatTag(groupKey, value);
          const isSelected = selectedTags.includes(tag);
          return (
            <button
              key={value}
              type="button"
              className={`pill ${isSelected ? 'pill-active' : ''}`}
              onClick={() => onToggle(tag)}
              style={{ fontSize: '12px', padding: '2px 8px' }}
            >
              {value}
            </button>
          );
        })}
        {/* Custom selected values not in predefined */}
        {selectedValues.filter(v => !predefinedValues.includes(v)).map(value => {
          const tag = formatTag(groupKey, value);
          return (
            <button
              key={value}
              type="button"
              className="pill pill-active"
              onClick={() => onRemove(tag)}
              style={{ fontSize: '12px', padding: '2px 8px' }}
            >
              {value} ✗
            </button>
          );
        })}
      </div>
      <div style={{ position: 'relative' }}>
        <input
          className="input"
          type="text"
          value={input}
          onChange={(e) => { setInput(e.target.value); setShowSuggestions(true); }}
          onFocus={() => setShowSuggestions(true)}
          onBlur={() => setTimeout(() => setShowSuggestions(false), 200)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (input.trim()) handleAddCustom(input);
            }
          }}
          placeholder={`${label} hinzufügen...`}
          style={{ width: '100%', fontSize: '12px', padding: '4px 8px' }}
        />
        {showSuggestions && filteredSuggestions.length > 0 && (
          <div style={{
            position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 10,
            background: 'var(--surface-0)', border: '1px solid var(--border-light)',
            borderRadius: 'var(--radius-sm)', boxShadow: 'var(--shadow-md)',
            maxHeight: '150px', overflowY: 'auto',
          }}>
            {filteredSuggestions.map(v => (
              <div
                key={v}
                onMouseDown={(e) => { e.preventDefault(); handleAddCustom(v); }}
                style={{ padding: '6px 10px', cursor: 'pointer', fontSize: '13px', color: 'var(--text-h)' }}
                onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--surface-2)')}
                onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
              >
                {v}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export const RecipeForm: React.FC<RecipeFormProps> = ({
  initialData,
  defaultCategory,
  allUserTags = [],
  formId,
  onSubmit,
  onCancel,
  submitLabel = 'Speichern',
  showUrlParsing = true,
  initialImport,
  autoReparse = false,
}) => {
  const [recipeUrl, setRecipeUrl] = useState(initialData?.recipeUrl || initialImport?.url || '');
  const [ingredientText, setIngredientText] = useState('');
  const [isParsing, setIsParsing] = useState(false);
  const [isCleaning, setIsCleaning] = useState(false);
  const [importMode, setImportMode] = useState<'url' | 'image' | 'text' | 'ai'>(initialImport ? 'text' : 'url');
  const [aiDescription, setAiDescription] = useState('');
  const [aiStep, setAiStep] = useState<null | 'recipe' | 'ingredients'>(null);
  const [importImages, setImportImages] = useState<File[]>([]);
  const [importImagePreviews, setImportImagePreviews] = useState<string[]>([]);
  const imageImportInputRef = useRef<HTMLInputElement>(null);
  const [importText, setImportText] = useState(() => (initialImport ? browserImportText(initialImport) : ''));

  const [name, setName] = useState(initialData?.name || '');
  const [servings, setServings] = useState(initialData?.defaultServings || 2);
  const [comment, setComment] = useState(initialData?.comment || '');
  const [recipeText, setRecipeText] = useState(initialData?.recipeText || '');
  const [ingredients, setIngredients] = useState<FormIngredient[]>(
    initialData?.ingredients?.length
      ? toEditorRows(initialData.ingredients)
      : [{ name: '', amount: 0, unit: '', amountText: '' }]
  );
  const [shoppingIngredients, setShoppingIngredients] = useState<Ingredient[]>(
    initialData?.shoppingIngredients?.length ? initialData.shoppingIngredients : []
  );

  const [category, setCategory] = useState((initialData ? initialData.category : defaultCategory) || '');
  const isWokSauce = category === 'wok_sauce';
  // Imports of a wok sauce count servings in wok portions (server-side, see categoryHint). The
  // hint follows what the USER chose (wok builder preset, category select) — not a category an
  // earlier import result set, or one ✨ result would turn every later generation into a sauce.
  const [hintCategory, setHintCategory] = useState((initialData ? initialData.category : defaultCategory) || '');
  const wantsWokSauce = hintCategory === 'wok_sauce';
  const categoryHint = wantsWokSauce ? 'wok_sauce' : undefined;
  const [tags, setTags] = useState<string[]>(initialData?.tags || []);
  const [rating, setRating] = useState<number>(initialData?.rating || 0);
  const [prepTime, setPrepTime] = useState<number | ''>(initialData?.prepTime || '');
  const [totalTime, setTotalTime] = useState<number | ''>(initialData?.totalTime || '');

  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(
    initialData?.photoUrl ? `${API_URL}${initialData.photoUrl}` : initialImport?.image ?? null
  );
  const [deletePhoto, setDeletePhoto] = useState(false);
  // A page photo (import) — the server downloads it when the recipe is saved.
  const [remotePhotoUrl, setRemotePhotoUrl] = useState<string | undefined>(initialImport?.image ?? undefined);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // 🔍 Bildersuche: the picked image becomes photoFile, like one from the device.
  const [showImageSearch, setShowImageSearch] = useState(false);
  const [photoNote, setPhotoNote] = useState<string | null>(null);

  // Recipe history (server/mealRevisions.js): what the last import / re-parse put into the form,
  // so the history can tell it from the user's own changes made before saving.
  const [engineSnapshot, setEngineSnapshot] = useState<EngineSnapshot | null>(null);
  const [reparsePhase, setReparsePhase] = useState<ReparsePhase | null>(null);
  const [reparseResult, setReparseResult] = useState<(ReparseResult & { undo: () => void }) | null>(null);
  const [history, setHistory] = useState<RevisionHistory | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [orderNotice, setOrderNotice] = useState<string | null>(null);
  // 🧩 Recipes that go into this one: own ones, new ones (saved with this recipe), and components
  // an import found that still need a recipe.
  const { ownRecipes, addMeal, downloadMealPhotoFromUrl } = useMealPlan();
  const [subRows, setSubRows] = useState<SubRecipeRow[]>(() => (initialData?.subRecipes ?? []).map(link => ({
    key: link.mealId, mealId: link.mealId, servings: link.servings,
    name: ownRecipes.find(m => m.id === link.mealId)?.name ?? link.name,
  })));
  const [saving, setSaving] = useState(false);
  const subRecipesLoading = subRows.some(r => r.loading);
  const linkableRecipes = useMemo(
    () => ownRecipes.filter(m => m.id !== initialData?.id && m.category !== 'wok'),
    [ownRecipes, initialData?.id],
  );
  const patchSubRow = (key: string, change: Partial<SubRecipeRow>) =>
    setSubRows(prev => prev.map(r => (r.key === key ? { ...r, ...change } : r)));
  const canReparse = Boolean(initialData?.id) && !initialData?.isQuick && initialData?.category !== 'wok';

  // Collect known custom values per tag group from all user tags
  const knownValuesByGroup = useMemo(() => {
    const map: Record<string, string[]> = {};
    for (const tag of allUserTags) {
      const parsed = parseTag(tag);
      if (parsed) {
        if (!map[parsed.key]) map[parsed.key] = [];
        if (!map[parsed.key].includes(parsed.value)) map[parsed.key].push(parsed.value);
      }
    }
    return map;
  }, [allUserTags]);

  // Unstructured tags (backward compat)
  const unstructuredTags = tags.filter(t => !parseTag(t));

  /**
   * Fill the form from an imported/generated recipe. Imports only fill empty fields;
   * `overwrite` (AI recipe) replaces them, so generating again replaces the previous result.
   * `skipClean`: the text is already in the app's format (AI recipe), no clean-up call needed.
   * Imports end with the ingredient list sorted by order of use (utils/ingredientOrder) and the
   * result remembered as the engine version of the recipe (`source`, for the history).
   */
  const applyParsedRecipe = async (parsed: ParsedRecipe, opts: {
    overwrite?: boolean; skipClean?: boolean; source: RevisionSource; linked?: { name: string; servings: number }[];
  }) => {
    const { overwrite = false, skipClean = false, source, linked } = opts;
    // A wok sauce's servings are wok portions from the import — the ingredient parser below
    // would put the source's servings back.
    const keepServings = parsed.category === 'wok_sauce' || wantsWokSauce;
    // Own preparation text is kept — also from the clean-up below.
    const fillText = overwrite || !recipeText.trim();
    const finalName = overwrite || !name.trim() ? parsed.name : name;
    let finalServings = overwrite || servings === 2 || !servings ? parsed.servings : servings;
    let finalText = fillText ? parsed.recipeText : recipeText;
    let parsedList: Ingredient[] | null = null;
    let parsedRows: FormIngredient[] | null = null;
    if (overwrite || !name.trim()) setName(parsed.name);
    if (overwrite || servings === 2 || !servings) setServings(parsed.servings);
    setIngredientText(parsed.ingredientText);
    if (fillText) setRecipeText(parsed.recipeText);
    // A wok sauce result always takes its category: its servings are already wok portions.
    if ((overwrite || !category || parsed.category === 'wok_sauce') && parsed.category) setCategory(parsed.category);
    if ((overwrite || tags.length === 0) && parsed.tags?.length) setTags(parsed.tags);
    // Whole minutes — the AI sometimes estimates e.g. 12.5.
    if ((overwrite || !prepTime) && parsed.prepTime) setPrepTime(Math.round(parsed.prepTime));
    if ((overwrite || !totalTime) && parsed.totalTime) setTotalTime(Math.round(parsed.totalTime));
    if (!photoPreview && parsed.photoUrl) {
      setRemotePhotoUrl(parsed.photoUrl);
      setPhotoPreview(parsed.photoUrl);
      setPhotoFile(null);
      setDeletePhoto(false);
    }
    // Clean-up and ingredient parsing do not depend on each other — run them side by side.
    const cleanTask = fillText && !skipClean && parsed.recipeText?.trim()
      ? cleanRecipeText(parsed.recipeText, parsed.ingredientText, parsed.servings, linked)
          // Only while the field still holds the raw import (not edited in the meantime).
          .then(cleaned => {
            finalText = cleaned;
            setRecipeText(prev => (prev === parsed.recipeText ? cleaned : prev));
          })
          .catch(() => { /* keep raw text */ })
      : Promise.resolve();
    const ingredientTask = parseIngredientsWithAI(parsed.ingredientText)
      .then(parsedIngs => {
        if (parsedIngs.ingredients.length === 0) return;
        parsedList = parsedIngs.ingredients;
        parsedRows = toEditorRows(parsedIngs.ingredients);
        setIngredients(parsedRows);
        setShoppingIngredients(parsedIngs.shoppingIngredients || []);
        // Only fills a servings count that is still the default — against the CURRENT value,
        // so the import's own count (e.g. the page's yield) is not replaced.
        const fromIngredients = parsedIngs.servings;
        if (fromIngredients && !overwrite && !keepServings) {
          if (finalServings === 2 || !finalServings) finalServings = fromIngredients;
          setServings(prev => (prev === 2 || !prev ? fromIngredients : prev));
        }
      })
      .catch(() => { /* user can still parse manually */ });
    await Promise.all([cleanTask, ingredientTask]);

    // Components and order of use, by the final text. AI recipes are written that way already.
    let finalIngredients: Ingredient[] = parsedList ?? rowsToIngredients(ingredients);
    if (parsedList && !skipClean) {
      const sorted = await organizeImportedIngredients(parsedList, finalText);
      if (sorted.changed) {
        finalIngredients = sorted.ingredients;
        const sortedRows = toEditorRows(sorted.ingredients);
        const shownRows = parsedRows;
        setIngredients(prev => (prev === shownRows ? sortedRows : prev));
      }
    }
    setEngineSnapshot({ source, name: finalName, ingredients: finalIngredients, defaultServings: finalServings, recipeText: finalText });
  };

  /** The page of a linked recipe: the user's own recipe if it was imported before, else its raw import. */
  const loadSubRecipe = async (url: string): Promise<{ own?: Meal; parsed?: ParsedRecipe; error?: string }> => {
    try {
      let own = findByRecipeUrl(linkableRecipes, url);
      if (own) return { own };
      const parsed = await parseRecipeFromURL(url, allUserTags);
      own = findByRecipeUrl(linkableRecipes, parsed.pageUrl);
      if (own) return { own };
      return parsed.ingredientText.trim() ? { parsed } : { error: 'Keine Zutaten gefunden' };
    } catch (error) {
      return { error: errorText(error) };
    }
  };

  /** Turns the raw import of a linked recipe into the draft that is saved with this recipe. */
  const finishSubRecipe = async (key: string, parsed: ParsedRecipe, url: string) => {
    try {
      const draft = await buildSubRecipeDraft(parsed, parsed.pageUrl ?? url);
      patchSubRow(key, { draft, loading: false });
    } catch (error) {
      patchSubRow(key, { loading: false, error: errorText(error) });
    }
  };

  /** „Importieren“ in a row of 🧩 Verlinkte Rezepte. */
  const handleImportSubRecipe = async (row: SubRecipeRow, url: string) => {
    patchSubRow(row.key, { loading: true, error: undefined, url });
    const { own, parsed, error } = await loadSubRecipe(url);
    const source = own ? { name: own.name, servings: own.defaultServings } : parsed;
    if (!source) { patchSubRow(row.key, { loading: false, error }); return; }
    patchSubRow(row.key, {
      name: source.name, servings: initialLinkServings(source.servings, servings, row.sourceLine),
      ...(own ? { mealId: own.id, loading: false } : {}),
    });
    if (parsed) await finishSubRecipe(row.key, parsed, url);
  };

  /**
   * Fills the form from an import. Other recipes it needs are fetched FIRST: once linked, their
   * line must not also be an ingredient, and the clean-up has to know their names.
   */
  const importParsedRecipe = async (parsed: ParsedRecipe, source: RevisionSource) => {
    const refs = parsed.subRecipes ?? [];
    const loaded = await Promise.all(refs.map(ref => (ref.required && ref.url ? loadSubRecipe(ref.url) : null)));
    const stamp = Date.now();
    const rows = refs.map((ref, i): SubRecipeRow => {
      const { own, parsed: sub, error } = loaded[i] ?? {};
      const found = own ? { name: own.name, servings: own.defaultServings } : sub;
      return {
        key: `import-${stamp}-${i}`, name: found?.name ?? ref.name, url: ref.url, sourceLine: ref.ingredientLine, error,
        servings: found ? initialLinkServings(found.servings, parsed.servings, ref.ingredientLine) : parsed.servings,
        mealId: own?.id, loading: Boolean(sub), lineRemoved: Boolean(found),
      };
    });
    setSubRows(prev => {
      const kept = prev.filter(isLinked);
      return [...kept, ...rows.filter(r => !r.mealId || !kept.some(k => k.mealId === r.mealId))];
    });
    const removed = new Set(rows.filter(r => r.lineRemoved && r.sourceLine).map(r => r.sourceLine!.trim()));
    const ingredientText = parsed.ingredientText.split('\n').filter(line => !removed.has(line.trim())).join('\n');
    await Promise.all([
      applyParsedRecipe({ ...parsed, ingredientText: ingredientText.trim() ? ingredientText : parsed.ingredientText }, {
        source, linked: rows.filter(r => r.lineRemoved),
      }),
      ...rows.map((row, i) => {
        const sub = loaded[i]?.parsed;
        return sub ? finishSubRecipe(row.key, sub, row.url!) : null;
      }),
    ]);
  };

  /**
   * 🔄 Re-parse the saved recipe with the current engine: the server sends recipe, history and
   * source to the AI (server/recipeReparse.js); the form is filled in, nothing is saved yet.
   */
  const handleReparse = async () => {
    const mealId = initialData?.id;
    if (!mealId || reparsePhase) return;
    const before = { name, servings, ingredients, shoppingIngredients, recipeText, prepTime, totalTime, engineSnapshot };
    setReparseResult(null);
    setReparsePhase('thinking');
    try {
      const got: { result?: ReparseResult; error?: string } = {};
      await api.stream<ReparseEvent>(`/api/meals/${mealId}/reparse`, {}, ev => {
        if (ev.type === 'status') setReparsePhase(ev.phase);
        else if (ev.type === 'done') got.result = ev.result;
        else if (ev.type === 'error') got.error = ev.error;
      });
      const result = got.result;
      if (!result) throw new Error(got.error || 'Keine Antwort vom Server');
      setReparsePhase('ingredients');
      const parsedIngs = await parseIngredientsWithAI(result.ingredientText);
      if (parsedIngs.ingredients.length === 0) throw new Error('Die neue Zutatenliste ließ sich nicht lesen');
      setName(result.name);
      setServings(result.servings);
      setRecipeText(result.recipeText);
      setIngredientText(result.ingredientText);
      setIngredients(toEditorRows(parsedIngs.ingredients));
      setShoppingIngredients(parsedIngs.shoppingIngredients || []);
      if (result.prepTime) setPrepTime(result.prepTime);
      if (result.totalTime) setTotalTime(result.totalTime);
      setEngineSnapshot({
        source: 'reparse', name: result.name, ingredients: parsedIngs.ingredients,
        defaultServings: result.servings, recipeText: result.recipeText,
      });
      setReparseResult({
        ...result,
        undo: () => {
          setName(before.name);
          setServings(before.servings);
          setIngredients(before.ingredients);
          setShoppingIngredients(before.shoppingIngredients);
          setRecipeText(before.recipeText);
          setPrepTime(before.prepTime);
          setTotalTime(before.totalTime);
          setEngineSnapshot(before.engineSnapshot);
          setReparseResult(null);
        },
      });
    } catch (error) {
      alert('Fehler beim Neu-Parsen: ' + (error instanceof Error ? error.message : 'Unbekannter Fehler'));
    } finally {
      setReparsePhase(null);
    }
  };

  // „Auf vN umsteigen“ in the recipe view opens the form with the re-parse already running.
  const autoReparseStarted = useRef(false);
  useEffect(() => {
    if (!autoReparse || !canReparse || autoReparseStarted.current) return;
    autoReparseStarted.current = true;
    handleReparse();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoReparse, canReparse]);

  const toggleHistory = async () => {
    const next = !showHistory;
    setShowHistory(next);
    if (next && initialData?.id) {
      try {
        setHistory(await api.get<RevisionHistory>(`/api/meals/${initialData.id}/revisions`));
      } catch {
        setHistory(null);
      }
    }
  };

  const handleSortByUse = () => {
    const sorted = sortByOrderOfUse(rowsToIngredients(ingredients), recipeText);
    if (sorted.changed) {
      setIngredients(toEditorRows(sorted.ingredients));
      setOrderNotice('Nach Verwendung in der Zubereitung sortiert.');
    } else {
      setOrderNotice('Nichts verschoben – die Reihenfolge passt schon, oder die Zubereitung nennt zu wenige Zutaten (dann hilft 🔄 Neu parsen).');
    }
  };

  const handleGenerateRecipe = async () => {
    if (!aiDescription.trim()) return;
    try {
      setIsParsing(true);
      setAiStep('recipe');
      const generated = await generateRecipeFromDescription(aiDescription, allUserTags, categoryHint);
      setAiStep('ingredients');
      await applyParsedRecipe(generated, { overwrite: true, skipClean: true, source: 'ai-generate' });
    } catch (error) {
      alert('Fehler beim Erstellen: ' + (error instanceof Error ? error.message : 'Unbekannter Fehler'));
    } finally {
      setIsParsing(false);
      setAiStep(null);
    }
  };

  const handleParseFromURL = async () => {
    if (!recipeUrl.trim()) return;
    try {
      setIsParsing(true);
      const parsed = await parseRecipeFromURL(recipeUrl, allUserTags, categoryHint);
      if (parsed.ingredientText.trim()) {
        await importParsedRecipe(parsed, 'import-url');
      } else {
        alert('Keine Zutaten gefunden. Bitte überprüfen Sie die URL.');
      }
    } catch (error) {
      alert('Fehler beim Parsen der URL: ' + (error instanceof Error ? error.message : 'Unbekannter Fehler'));
    } finally {
      setIsParsing(false);
    }
  };

  const handleImageImportSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(e.target.files || []);
    if (selected.length === 0) return;
    e.target.value = '';
    const remainingSlots = 3 - importImages.length;
    if (remainingSlots <= 0) {
      alert('Maximal 3 Fotos.');
      return;
    }
    const toAdd = selected.slice(0, remainingSlots);
    try {
      const compressed = await Promise.all(toAdd.map(f => compressImage(f)));
      const previews = await Promise.all(compressed.map(f => new Promise<string>((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(fr.result as string);
        fr.onerror = () => reject(new Error('Preview-Fehler'));
        fr.readAsDataURL(f);
      })));
      setImportImages(prev => [...prev, ...compressed]);
      setImportImagePreviews(prev => [...prev, ...previews]);
    } catch (err) {
      alert('Bild konnte nicht verarbeitet werden: ' + (err instanceof Error ? err.message : 'Unbekannter Fehler'));
    }
  };

  const handleImageImportRemove = (index: number) => {
    setImportImages(prev => prev.filter((_, i) => i !== index));
    setImportImagePreviews(prev => prev.filter((_, i) => i !== index));
  };

  const handleParseFromImages = async () => {
    if (importImages.length === 0) return;
    try {
      setIsParsing(true);
      const parsed = await parseRecipeFromImages(importImages, allUserTags, categoryHint);
      if (parsed.ingredientText?.trim()) {
        await importParsedRecipe(parsed, 'import-photo');
        setImportImages([]);
        setImportImagePreviews([]);
      } else {
        alert('Keine Zutaten auf den Fotos erkennbar.');
      }
    } catch (error) {
      alert('Fehler beim Parsen der Fotos: ' + (error instanceof Error ? error.message : 'Unbekannter Fehler'));
    } finally {
      setIsParsing(false);
    }
  };

  const handleParseFromText = async () => {
    if (!importText.trim()) return;
    try {
      setIsParsing(true);
      const parsed = await parseRecipeFromText(importText, allUserTags, categoryHint);
      if (parsed.ingredientText?.trim()) {
        await importParsedRecipe(parsed, 'import-text');
        setImportText('');
      } else {
        alert('Keine Zutaten im Text erkennbar.');
      }
    } catch (error) {
      alert('Fehler beim Parsen des Textes: ' + (error instanceof Error ? error.message : 'Unbekannter Fehler'));
    } finally {
      setIsParsing(false);
    }
  };

  const handleParseIngredients = async () => {
    if (!ingredientText.trim()) return;
    try {
      setIsParsing(true);
      const parsed = await parseIngredientsWithAI(ingredientText);
      if (parsed.ingredients.length > 0) {
        setIngredients(toEditorRows(parsed.ingredients));
        setShoppingIngredients(parsed.shoppingIngredients || []);
        // Wok sauce: servings are wok portions, not what the pasted list says.
        if (parsed.servings && !isWokSauce) setServings(parsed.servings);
      } else {
        alert('Keine Zutaten gefunden. Bitte überprüfen Sie den Text.');
      }
    } catch (error) {
      alert('Fehler beim Parsen der Zutaten: ' + (error instanceof Error ? error.message : 'Unbekannter Fehler'));
    } finally {
      setIsParsing(false);
    }
  };

  const handleCleanRecipeText = async () => {
    if (!recipeText.trim()) return;
    try {
      setIsCleaning(true);
      // The form's rows as text lines; headings as "Name:" like an imported list.
      const ingredientLines = ingredients
        .filter(ing => ing.name.trim())
        .map(ing => ing.isHeading
          ? `${ing.name.trim()}:`
          : [ing.unit === 'NB' ? '' : (ing.amountText || (ing.amount ? String(ing.amount) : '')), ing.unit === 'NB' || ing.unit === 'Stück' ? '' : ing.unit, ing.name]
            .filter(Boolean).join(' '))
        .join('\n');
      const cleaned = await cleanRecipeText(recipeText, ingredientLines, servings, subRows.filter(isLinked).map(({ name, servings }) => ({ name, servings })));
      setRecipeText(cleaned);
    } catch (error) {
      alert('Fehler beim Bereinigen: ' + (error instanceof Error ? error.message : 'Unbekannter Fehler'));
    } finally {
      setIsCleaning(false);
    }
  };

  const handleAddIngredient = () => setIngredients([...ingredients, { name: '', amount: 0, unit: '', amountText: '' }]);
  const handleAddHeading = () => setIngredients([...ingredients, { ...headingRow(''), isHeading: true }]);
  // Moving a heading row is how a section starts in the middle of an existing list.
  const handleMoveRow = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= ingredients.length) return;
    const updated = [...ingredients];
    [updated[index], updated[target]] = [updated[target], updated[index]];
    setIngredients(updated);
  };
  const ingredientRowCount = ingredients.filter(ing => !ing.isHeading).length;
  const handleRemoveIngredient = (index: number) => setIngredients(ingredients.filter((_, i) => i !== index));
  const handleIngredientChange = (index: number, field: keyof FormIngredient, value: string | number) => {
    const updated = [...ingredients];
    updated[index] = { ...updated[index], [field]: value };
    setIngredients(updated);
  };

  const handleAddShoppingIngredient = () => setShoppingIngredients([...shoppingIngredients, { name: '', amount: 0, unit: '' }]);
  const handleRemoveShoppingIngredient = (index: number) => setShoppingIngredients(shoppingIngredients.filter((_, i) => i !== index));
  const handleShoppingIngredientChange = (index: number, field: keyof Ingredient, value: string | number) => {
    const updated = [...shoppingIngredients];
    updated[index] = { ...updated[index], [field]: value };
    setShoppingIngredients(updated);
  };

  const handlePhotoSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) { setPhotoFile(file); setPhotoPreview(URL.createObjectURL(file)); setDeletePhoto(false); setRemotePhotoUrl(undefined); setPhotoNote(null); }
  };
  const handlePhotoRemove = () => {
    setPhotoFile(null); setPhotoPreview(null); setDeletePhoto(true); setRemotePhotoUrl(undefined); setPhotoNote(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };
  const handleImageSearchPick = (file: File, { lowRes }: { lowRes: boolean }) => {
    setPhotoFile(file); setPhotoPreview(URL.createObjectURL(file)); setDeletePhoto(false); setRemotePhotoUrl(undefined);
    setPhotoNote(lowRes ? 'Die Seite gibt das große Bild nicht heraus – übernommen wird die kleinere Vorschau.' : null);
    if (fileInputRef.current) fileInputRef.current.value = '';
    setShowImageSearch(false);
  };

  const toggleTag = (tag: string) => {
    setTags(prev => prev.includes(tag) ? prev.filter(t => t !== tag) : [...prev, tag]);
  };
  const addTag = (tag: string) => {
    if (!tags.includes(tag)) setTags(prev => [...prev, tag]);
  };
  const removeTag = (tag: string) => setTags(prev => prev.filter(t => t !== tag));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (!name.trim()) { alert('Bitte geben Sie einen Namen ein'); return; }
    // Heading rows become the `section` of the ingredients below them.
    const validIngredients = rowsToIngredients(ingredients);
    if (validIngredients.length === 0) { alert('Bitte fügen Sie mindestens eine Zutat hinzu'); return; }
    const validShoppingIngredients = shoppingIngredients.filter(ing => ing.name.trim() && ing.amount >= 0);
    if (subRecipesLoading) { alert('Ein verlinktes Rezept wird noch importiert – bitte kurz warten.'); return; }

    // 🧩 New linked recipes first: this recipe needs their ids. A row keeps its id, so a second
    // try after an error does not create the recipe twice.
    const linkedRows = subRows.filter(r => isLinked(r) && r.servings > 0);
    const subRecipes: NonNullable<Meal['subRecipes']> = [];
    setSaving(true);
    try {
      for (const row of linkedRows) {
        let mealId = row.mealId;
        if (!mealId && row.draft) {
          const created = await addMeal(row.draft.meal, row.draft.revision);
          if (!created) { alert(`Das verlinkte Rezept „${row.name}“ konnte nicht gespeichert werden.`); return; }
          mealId = created.id;
          patchSubRow(row.key, { mealId, draft: undefined });
          if (row.draft.photoUrl) void downloadMealPhotoFromUrl(mealId, row.draft.photoUrl);
        }
        if (mealId) subRecipes.push({ mealId, name: row.name, servings: row.servings });
      }
    } finally {
      setSaving(false);
    }

    onSubmit({
      meal: {
        name: name.trim(),
        ingredients: validIngredients,
        shoppingIngredients: validShoppingIngredients.length > 0 ? validShoppingIngredients : undefined,
        defaultServings: servings,
        starred: initialData?.starred ?? false,
        recipeUrl: recipeUrl || undefined,
        comment: comment.trim() || undefined,
        recipeText: recipeText.trim() || undefined,
        category: category || undefined,
        tags: tags.length > 0 ? tags : undefined,
        rating: rating > 0 ? rating : undefined,
        prepTime: prepTime ? Number(prepTime) : undefined,
        totalTime: totalTime ? Number(totalTime) : undefined,
        subRecipes,
      },
      photoFile, deletePhoto, remotePhotoUrl,
      revision: engineSnapshot ? { engine: engineSnapshot } : undefined,
    });
  };

  const engineVersion = initialData?.engineVersion;
  const engineBox = canReparse && (
    <div className="recipe-engine-box">
      <div className="recipe-engine-row">
        <span className={`recipe-engine-version${engineVersion != null && engineVersion < RECIPE_ENGINE_VERSION ? ' is-old' : ''}`}
          title="Version der Rezept-Engine (Prompts, Regeln, Modell), mit der das Rezept zuletzt erstellt oder neu geparst wurde">
          {engineVersion != null ? `Engine v${engineVersion}` : 'Engine unbekannt'}
        </span>
        <button type="button" className="btn btn-warning btn-sm" onClick={handleReparse} disabled={Boolean(reparsePhase) || isParsing}>
          {reparsePhase ? REPARSE_PHASE_LABELS[reparsePhase] : `🔄 Mit aktueller Engine (v${RECIPE_ENGINE_VERSION}) neu parsen`}
        </button>
        <button type="button" className="btn btn-muted btn-sm" onClick={toggleHistory} aria-expanded={showHistory}>
          {showHistory ? 'Verlauf ▲' : 'Verlauf ▼'}
        </button>
      </div>
      <p className="recipe-engine-hint">
        Schickt Rezept, Verlauf{recipeUrl ? ' und die Quelle' : ''} an die KI und schreibt es nach den aktuellen Regeln neu. Deine eigenen Änderungen bleiben erhalten; gespeichert wird erst mit 💾.
      </p>
      {reparseResult && (
        <div className="recipe-engine-result">
          <div className="recipe-engine-result-head">
            <strong>Neu geparst mit Engine v{reparseResult.engineVersion}</strong>
            <span>
              {reparseResult.seconds} s{reparseResult.usedHistory ? ' · mit Verlauf' : ''}{reparseResult.usedSource ? ' · mit Quelle' : ''}
            </span>
            <button type="button" className="btn btn-muted btn-sm" onClick={reparseResult.undo}>↩ Rückgängig</button>
          </div>
          {reparseResult.changes.length > 0 && (
            <ul>{reparseResult.changes.map((c, i) => <li key={i}>{c}</li>)}</ul>
          )}
          {reparseResult.sourceError && <p className="recipe-engine-hint">Quelle nicht verfügbar ({reparseResult.sourceError}) – nur Rezept und Verlauf verwendet.</p>}
          <p className="recipe-engine-hint">Bitte prüfen und dann speichern.</p>
        </div>
      )}
      {showHistory && (
        history ? (
          history.revisions.length > 0 ? (
            <ol className="recipe-history">
              {history.revisions.map(r => (
                <li key={r.id} className={r.byUser ? 'by-user' : undefined}>
                  <span className="recipe-history-when">{new Date(`${r.createdAt.replace(' ', 'T')}Z`).toLocaleString('de-AT', { dateStyle: 'short', timeStyle: 'short' })}</span>
                  <span className="recipe-history-source">{REVISION_SOURCE_LABELS[r.source] ?? r.source}</span>
                  {r.engineVersion != null && !r.byUser && <span className="recipe-history-engine" title={r.engineLabel ?? undefined}>v{r.engineVersion}</span>}
                  {r.summary.length > 0 && <span className="recipe-history-summary">{r.summary.join(' · ')}</span>}
                </li>
              ))}
            </ol>
          ) : <p className="recipe-engine-hint">Noch kein Verlauf – er beginnt mit der nächsten Änderung.</p>
        ) : <p className="recipe-engine-hint">Lädt…</p>
      )}
    </div>
  );

  return (
    <form id={formId} onSubmit={handleSubmit}>
      {engineBox}
      {showUrlParsing && (
        <div style={{ marginBottom: '15px' }}>
          <div style={{ display: 'flex', gap: '6px', marginBottom: '10px' }}>
            <button
              type="button"
              className={`pill ${importMode === 'url' ? 'pill-active' : ''}`}
              onClick={() => setImportMode('url')}
              style={{ fontSize: '13px', padding: '4px 12px' }}
            >🌐 URL</button>
            <button
              type="button"
              className={`pill ${importMode === 'image' ? 'pill-active' : ''}`}
              onClick={() => setImportMode('image')}
              style={{ fontSize: '13px', padding: '4px 12px' }}
            >📷 Foto</button>
            <button
              type="button"
              className={`pill ${importMode === 'text' ? 'pill-active' : ''}`}
              onClick={() => setImportMode('text')}
              style={{ fontSize: '13px', padding: '4px 12px' }}
            >📝 Text</button>
            {/* Only for new recipes — on an existing one it would replace its content. */}
            {!initialData && (
              <button
                type="button"
                className={`pill ${importMode === 'ai' ? 'pill-active' : ''}`}
                onClick={() => setImportMode('ai')}
                style={{ fontSize: '13px', padding: '4px 12px' }}
              >✨ KI</button>
            )}
          </div>

          {importMode === 'ai' ? (
            <div>
              <label style={{ display: 'block', marginBottom: '5px' }}>{wantsWokSauce ? 'Woksauce beschreiben:' : 'Gericht beschreiben:'}</label>
              <textarea
                className="textarea"
                value={aiDescription}
                onChange={(e) => setAiDescription(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) handleGenerateRecipe(); }}
                placeholder={wantsWokSauce
                  ? 'z.B. „Süß-scharfe Gochujang-Sauce mit Honig“\noder „Erdnusssauce wie beim Thai-Imbiss, nicht zu süß“'
                  : 'z.B. „Proteinreiche Linsen-Bolognese für 4 Personen, max. 30 Minuten“\noder „Asiatisches Hähnchen mit Gemüse, ohne Pilze, Meal-Prep-tauglich“'}
                rows={4}
                maxLength={2000}
                style={{ width: '100%', fontSize: '13px' }}
              />
              <p style={{ fontSize: '12px', color: 'var(--text)', margin: '4px 0 0' }}>
                Die KI erstellt Name, Zutaten, Zubereitung, Zeiten und Tags. Alles lässt sich danach unten anpassen;
                erneutes Erstellen ersetzt das Ergebnis.
              </p>
              <button
                type="button"
                className="btn btn-warning"
                onClick={handleGenerateRecipe}
                disabled={!aiDescription.trim() || isParsing}
                style={{ marginTop: '8px', display: 'block', marginLeft: 'auto', marginRight: 'auto' }}
              >
                {aiStep === 'recipe' ? '✨ KI kocht…' : aiStep === 'ingredients' ? '✨ Zutaten werden aufbereitet…' : name.trim() && ingredients.some(i => i.name.trim()) ? '✨ Neu erstellen' : '✨ Rezept erstellen'}
              </button>
            </div>
          ) : importMode === 'url' ? (
            <div>
              <label style={{ display: 'block', marginBottom: '5px' }}>Rezept-URL:</label>
              <input className="input" type="url" value={recipeUrl} onChange={(e) => setRecipeUrl(e.target.value)} placeholder="https://..." style={{ width: '100%' }} />
              <button type="button" className="btn btn-warning" onClick={handleParseFromURL} disabled={!recipeUrl.trim() || isParsing} style={{ marginTop: '8px', display: 'block', marginLeft: 'auto', marginRight: 'auto' }}>
                {isParsing ? '🤖 Parst...' : '🌐 Rezept von URL parsen'}
              </button>
            </div>
          ) : importMode === 'text' ? (
            <div>
              {initialImport && (
                <p className="browser-import-banner">
                  🔖 Aus dem Browser übernommen: <strong>{initialImport.title || 'Rezeptseite'}</strong>
                  {' '}({hostOf(initialImport.url)}). Kurz prüfen, dann „📝 Rezept aus Text parsen“ tippen.
                </p>
              )}
              <label style={{ display: 'block', marginBottom: '5px' }}>Rezept-Text (eingefügt):</label>
              <textarea
                className="textarea"
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                placeholder="Hier den Rezepttext einfügen (z.B. aus einer Website mit Paywall)..."
                rows={10}
                style={{ width: '100%', fontSize: '13px' }}
              />
              <label style={{ display: 'block', marginTop: '8px', marginBottom: '5px', fontSize: '13px' }}>Quelle-URL (optional, wird nur gespeichert):</label>
              <input
                className="input"
                type="url"
                value={recipeUrl}
                onChange={(e) => setRecipeUrl(e.target.value)}
                placeholder="https://..."
                style={{ width: '100%' }}
              />
              <button
                type="button"
                className="btn btn-warning"
                onClick={handleParseFromText}
                disabled={!importText.trim() || isParsing}
                style={{ marginTop: '8px', display: 'block', marginLeft: 'auto', marginRight: 'auto' }}
              >
                {isParsing ? '🤖 Parst...' : '📝 Rezept aus Text parsen'}
              </button>
              {!initialImport && (
                <p style={{ fontSize: '12px', color: 'var(--text-muted)', margin: '8px 0 0', textAlign: 'center' }}>
                  Rezept hinter Login oder Abo? Mit dem Lesezeichen <b>🔖 → Essensplaner</b> geht es ohne Kopieren –{' '}
                  <a href="/#einstellungen" target="_blank" rel="noopener">einrichten</a>.
                </p>
              )}
            </div>
          ) : (
            <div>
              <label style={{ display: 'block', marginBottom: '5px' }}>Kochbuch-Foto(s): <span style={{ fontSize: '12px', color: 'var(--text)' }}>max. 3</span></label>
              {importImagePreviews.length > 0 && (
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '8px' }}>
                  {importImagePreviews.map((src, i) => (
                    <div key={i} style={{ position: 'relative' }}>
                      <img src={src} alt={`Foto ${i + 1}`} style={{ width: '120px', height: '120px', objectFit: 'cover', borderRadius: 'var(--radius-sm)' }} />
                      <button type="button" className="btn btn-danger btn-sm" onClick={() => handleImageImportRemove(i)} style={{ position: 'absolute', top: '4px', right: '4px' }}>✗</button>
                    </div>
                  ))}
                </div>
              )}
              <input
                ref={imageImportInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                multiple
                onChange={handleImageImportSelect}
                style={{ display: 'none' }}
              />
              <div style={{ display: 'flex', gap: '8px', justifyContent: 'center', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-muted"
                  onClick={() => imageImportInputRef.current?.click()}
                  disabled={importImages.length >= 3 || isParsing}
                >
                  {importImages.length === 0 ? '📷 Foto wählen' : '+ Weiteres Foto'}
                </button>
                <button
                  type="button"
                  className="btn btn-warning"
                  onClick={handleParseFromImages}
                  disabled={importImages.length === 0 || isParsing}
                >
                  {isParsing ? '🤖 Parst...' : `📷 Rezept aus ${importImages.length || ''} Foto${importImages.length === 1 ? '' : 's'} parsen`}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {subRows.some(r => r.key.startsWith('import-')) && (
        <p className="browser-import-banner">
          🧩 Dieses Rezept baut auf anderen Rezepten auf: {subRows.filter(r => r.key.startsWith('import-')).map(r => (
            `${r.name} (${r.loading ? 'wird importiert…' : r.draft ? 'neu, verlinkt' : r.mealId ? 'aus deinen Rezepten, verlinkt' : 'noch offen'})`
          )).join(', ')}. Details unten bei „Verlinkte Rezepte“.
        </p>
      )}

      {/* Photo */}
      <div style={{ marginBottom: '15px' }}>
        <label style={{ display: 'block', marginBottom: '5px' }}>Foto:</label>
        {photoPreview && (
          <div style={{ marginBottom: '8px', position: 'relative', display: 'inline-block' }}>
            <img src={photoPreview} alt="Rezeptfoto" style={{ maxWidth: '200px', maxHeight: '150px', borderRadius: 'var(--radius-sm)', objectFit: 'cover' }} />
            <button type="button" className="btn btn-danger btn-sm" onClick={handlePhotoRemove} style={{ position: 'absolute', top: '4px', right: '4px' }}>✗</button>
          </div>
        )}
        {photoNote && <p className="photo-note">{photoNote}</p>}
        <div className="photo-actions">
          <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp" onChange={handlePhotoSelect} style={{ display: 'none' }} />
          <button type="button" className="btn btn-muted" onClick={() => fileInputRef.current?.click()}>{photoPreview ? 'Foto ändern' : 'Foto hochladen'}</button>
          <button type="button" className="btn btn-muted" onClick={() => setShowImageSearch(true)} title="Im Web nach einem Foto des Gerichts suchen">🔍 Bild suchen</button>
        </div>
        {showImageSearch && (
          <ImageSearchDialog
            initialQuery={imageSearchQuery(name)}
            onPick={handleImageSearchPick}
            onClose={() => setShowImageSearch(false)}
          />
        )}
      </div>

      {/* Name */}
      <div style={{ marginBottom: '15px' }}>
        <label style={{ display: 'block', marginBottom: '5px' }}>Name:*</label>
        <input className="input" type="text" value={name} onChange={(e) => setName(e.target.value)} required style={{ width: '100%' }} />
      </div>

      {/* Category */}
      <div style={{ marginBottom: '15px' }}>
        <label style={{ display: 'block', marginBottom: '5px' }}>Kategorie:</label>
        <select className="input" value={category} onChange={(e) => { setCategory(e.target.value); setHintCategory(e.target.value); }} style={{ width: '100%' }}>
          <option value="">Keine Kategorie</option>
          {RECIPE_CATEGORIES.map(cat => (<option key={cat.value} value={cat.value}>{cat.label}</option>))}
        </select>
      </div>

      {/* Structured Tags */}
      <div style={{ marginBottom: '15px' }}>
        <label style={{ display: 'block', marginBottom: '5px' }}>Tags:</label>
        {TAG_GROUPS.map(group => (
          <TagGroupSelector
            key={group.key}
            groupKey={group.key}
            label={group.label}
            predefinedValues={group.values as unknown as string[]}
            selectedTags={tags}
            allKnownValues={knownValuesByGroup[group.key] || []}
            onToggle={toggleTag}
            onAdd={addTag}
            onRemove={removeTag}
          />
        ))}
        {unstructuredTags.length > 0 && (
          <div style={{ marginTop: '6px' }}>
            <span style={{ fontSize: '12px', color: 'var(--text)' }}>Sonstige: </span>
            {unstructuredTags.map(tag => (
              <button
                key={tag}
                type="button"
                className="pill pill-active"
                onClick={() => removeTag(tag)}
                style={{ fontSize: '12px', padding: '2px 8px' }}
              >
                {tag} ✗
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Servings + Times + Rating */}
      <div style={{ display: 'flex', gap: '20px', flexWrap: 'wrap', marginBottom: '15px' }}>
        <div>
          <label style={{ display: 'block', marginBottom: '5px' }}>Portionen:*</label>
          <input className="input" type="number" min="1" value={servings} onChange={(e) => setServings(parseInt(e.target.value) || 0)} onBlur={() => { if (!servings) setServings(1); }} required style={{ width: '80px' }} />
          {isWokSauce && (
            <div style={{ fontSize: '11px', color: 'var(--text)', marginTop: '4px', maxWidth: '220px', lineHeight: 1.35 }}>
              Woksauce: 1 Portion = Sauce für 1 Wok-Portion (≈ 60–80 ml).
            </div>
          )}
        </div>
        <div>
          <label style={{ display: 'block', marginBottom: '5px' }}>Aktive Zeit:</label>
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <input className="input" type="number" min="0" step="1" value={prepTime} onChange={(e) => setPrepTime(e.target.value ? parseInt(e.target.value) : '')} style={{ width: '70px' }} placeholder="—" />
            <span style={{ fontSize: '12px', color: 'var(--text)' }}>Min.</span>
          </div>
        </div>
        <div>
          <label style={{ display: 'block', marginBottom: '5px' }}>Gesamtzeit:</label>
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <input className="input" type="number" min="0" step="1" value={totalTime} onChange={(e) => setTotalTime(e.target.value ? parseInt(e.target.value) : '')} style={{ width: '70px' }} placeholder="—" />
            <span style={{ fontSize: '12px', color: 'var(--text)' }}>Min.</span>
          </div>
        </div>
        <div>
          <label style={{ display: 'block', marginBottom: '5px' }}>Bewertung:</label>
          <div className="rating-stars rating-stars-interactive">
            {[1, 2, 3, 4, 5].map(star => (
              <span key={star} onClick={() => setRating(rating === star ? 0 : star)} style={{ cursor: 'pointer', fontSize: '22px' }}>
                {star <= rating ? '★' : '☆'}
              </span>
            ))}
          </div>
        </div>
      </div>

      {/* Comment */}
      <div style={{ marginBottom: '15px' }}>
        <label style={{ display: 'block', marginBottom: '5px' }}>Kommentar:</label>
        <textarea className="textarea" value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Optionale Notizen zum Rezept..." rows={3} style={{ width: '100%' }} />
      </div>

      {/* Recipe text */}
      <div style={{ marginBottom: '15px' }}>
        <label style={{ display: 'block', marginBottom: '5px' }}>Zubereitung:</label>
        <textarea className="textarea" value={recipeText} onChange={(e) => setRecipeText(e.target.value)} placeholder="Optionale Zubereitungsschritte..." rows={6} style={{ width: '100%' }} />
        {/{[^{}\n]{1,24}}/.test(recipeText) && (
          <p style={{ margin: '4px 0 0', fontSize: '12px', color: 'var(--text-muted)' }}>
            Mengen in geschweiften Klammern wie {'{200 g}'} rechnet die Rezeptansicht mit den Portionen um.
          </p>
        )}
        <button type="button" className="btn btn-warning" onClick={handleCleanRecipeText} disabled={!recipeText.trim() || isCleaning} style={{ marginTop: '8px', display: 'block', marginLeft: 'auto', marginRight: 'auto' }}>
          {isCleaning ? '🤖 Räumt auf...' : '✨ Aufräumen'}
        </button>
      </div>

      {/* Ingredient text parsing */}
      <div style={{ marginBottom: '15px' }}>
        <label style={{ display: 'block', marginBottom: '5px' }}>ODER Zutatenliste einfügen:</label>
        <textarea className="textarea" value={ingredientText} onChange={(e) => setIngredientText(e.target.value)} placeholder={"Z.B.:\n2 Zwiebeln\n500g Tomaten\n3 Zehen Knoblauch\n2 EL Olivenöl"} rows={6} style={{ width: '100%' }} />
        <button type="button" className="btn btn-accent" onClick={handleParseIngredients} disabled={!ingredientText.trim() || isParsing} style={{ marginTop: '8px', display: 'block', marginLeft: 'auto', marginRight: 'auto' }}>
          {isParsing ? '🤖 Parst...' : '📝 Zutaten parsen'}
        </button>
      </div>

      <SubRecipesField rows={subRows} recipes={linkableRecipes} dishServings={servings} disabled={isParsing || saving}
        onChange={setSubRows} onImport={handleImportSubRecipe} />

      {/* Ingredients — side by side: display + shopping */}
      <div className="ingredient-columns" style={{ marginBottom: '15px', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '15px' }}>
        {/* Display ingredients (verbatim from recipe) */}
        <div>
          <label style={{ display: 'block', marginBottom: '5px' }}>Rezept-Zutaten:*</label>
          {ingredients.map((ing, index) => ing.isHeading ? (
            <div key={index} className="ingredient-heading-row">
              <input className="input" type="text" placeholder="Überschrift, z.B. Für den Teig" value={ing.name}
                onChange={(e) => handleIngredientChange(index, 'name', e.target.value)} aria-label="Zwischenüberschrift" />
              <button type="button" className="btn btn-muted btn-sm" onClick={() => handleMoveRow(index, -1)} disabled={index === 0}
                title="Überschrift eine Zeile nach oben" aria-label="Überschrift nach oben">▲</button>
              <button type="button" className="btn btn-muted btn-sm" onClick={() => handleMoveRow(index, 1)} disabled={index === ingredients.length - 1}
                title="Überschrift eine Zeile nach unten" aria-label="Überschrift nach unten">▼</button>
              <button type="button" className="btn btn-danger btn-sm" onClick={() => handleRemoveIngredient(index)} style={{ padding: '2px 6px' }}
                aria-label="Überschrift entfernen">✗</button>
            </div>
          ) : (
            <div key={index} style={{ display: 'flex', gap: '3px', marginBottom: '4px' }}>
              <input className="input" type="text" placeholder="Zutat" value={ing.name} onChange={(e) => handleIngredientChange(index, 'name', e.target.value)}
                style={{ flex: 2, ...(ing.unit === 'NB' || ing.unit === 'Nach Belieben' ? { backgroundColor: 'var(--color-danger-light)', borderColor: 'var(--color-danger)', color: 'var(--color-danger)' } : {}) }} />
              <input className="input ing-amount" type="text" inputMode="decimal" placeholder="Menge / 150-200" value={ing.amountText ?? ''} onChange={(e) => handleIngredientChange(index, 'amountText', e.target.value)}
                style={{ flex: 0, width: '65px', minWidth: '65px', ...(ing.unit === 'NB' || ing.unit === 'Nach Belieben' ? { backgroundColor: 'var(--color-danger-light)', borderColor: 'var(--color-danger)', color: 'var(--color-danger)' } : {}) }} />
              <input className="input ing-unit" type="text" placeholder="Einh." value={ing.unit} onChange={(e) => handleIngredientChange(index, 'unit', e.target.value)}
                onFocus={(e) => { const el = e.target; setTimeout(() => el.select()); }}
                style={{ flex: 0, width: '55px', minWidth: '55px', ...(ing.unit === 'NB' || ing.unit === 'Nach Belieben' ? { backgroundColor: 'var(--color-danger-light)', borderColor: 'var(--color-danger)', color: 'var(--color-danger)', fontWeight: 'bold' } : {}) }} />
              {ingredientRowCount > 1 && (
                <button type="button" className="btn btn-danger btn-sm" onClick={() => handleRemoveIngredient(index)} style={{ padding: '2px 6px' }}>✗</button>
              )}
            </div>
          ))}
          <div style={{ display: 'flex', gap: '6px', marginTop: '5px', flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-muted btn-sm" onClick={handleAddIngredient}>+ Zutat</button>
            <button type="button" className="btn btn-muted btn-sm" onClick={handleAddHeading}
              title="Zwischenüberschrift, z.B. „Für den Teig“ – mit ▲ an die richtige Stelle schieben">+ Überschrift</button>
            <button type="button" className="btn btn-muted btn-sm" onClick={handleSortByUse} disabled={!recipeText.trim()}
              title="Zutaten in der Reihenfolge, in der die Zubereitung sie zum ersten Mal nennt (innerhalb jeder Überschrift)">↕ Nach Verwendung</button>
          </div>
          {orderNotice && <p className="recipe-engine-hint" style={{ marginTop: '4px' }}>{orderNotice}</p>}
        </div>

        {/* Shopping ingredients (normalized for shopping list) */}
        <div>
          <label style={{ display: 'block', marginBottom: '5px' }}>Einkaufslisten-Zutaten:</label>
          {(shoppingIngredients.length > 0 ? shoppingIngredients : [{ name: '', amount: 0, unit: '' }]).map((ing, index) => (
            <div key={index} style={{ display: 'flex', gap: '3px', marginBottom: '4px' }}>
              <input className="input" type="text" placeholder="Zutat" value={ing.name} onChange={(e) => {
                if (shoppingIngredients.length === 0) setShoppingIngredients([{ name: e.target.value, amount: 0, unit: '' }]);
                else handleShoppingIngredientChange(index, 'name', e.target.value);
              }}
                style={{ flex: 2, ...(ing.unit === 'NB' || ing.unit === 'Nach Belieben' ? { backgroundColor: 'var(--color-danger-light)', borderColor: 'var(--color-danger)', color: 'var(--color-danger)' } : {}) }} />
              <input className="input ing-amount" type="number" placeholder="Menge" value={ing.amount || ''} onChange={(e) => {
                if (shoppingIngredients.length === 0) setShoppingIngredients([{ name: '', amount: parseFloat(e.target.value) || 0, unit: '' }]);
                else handleShoppingIngredientChange(index, 'amount', parseFloat(e.target.value) || 0);
              }}
                style={{ flex: 0, width: '65px', minWidth: '65px', ...(ing.unit === 'NB' || ing.unit === 'Nach Belieben' ? { backgroundColor: 'var(--color-danger-light)', borderColor: 'var(--color-danger)', color: 'var(--color-danger)' } : {}) }} />
              <input className="input ing-unit" type="text" placeholder="Einh." value={ing.unit} onChange={(e) => {
                if (shoppingIngredients.length === 0) setShoppingIngredients([{ name: '', amount: 0, unit: e.target.value }]);
                else handleShoppingIngredientChange(index, 'unit', e.target.value);
              }}
                onFocus={(e) => { const el = e.target; setTimeout(() => el.select()); }}
                style={{ flex: 0, width: '55px', minWidth: '55px', ...(ing.unit === 'NB' || ing.unit === 'Nach Belieben' ? { backgroundColor: 'var(--color-danger-light)', borderColor: 'var(--color-danger)', color: 'var(--color-danger)', fontWeight: 'bold' } : {}) }} />
              {shoppingIngredients.length > 1 && (
                <button type="button" className="btn btn-danger btn-sm" onClick={() => handleRemoveShoppingIngredient(index)} style={{ padding: '2px 6px' }}>✗</button>
              )}
            </div>
          ))}
          <button type="button" className="btn btn-muted btn-sm" onClick={handleAddShoppingIngredient} style={{ marginTop: '5px' }}>+ Zutat</button>
        </div>
      </div>

      {/* Actions */}
      <div style={{ display: 'flex', gap: '10px', justifyContent: 'center' }}>
        <button type="submit" className="btn btn-primary" disabled={saving || subRecipesLoading}>{saving ? 'Speichert…' : submitLabel}</button>
        {onCancel && (<button type="button" className="btn btn-muted" onClick={onCancel}>Abbrechen</button>)}
      </div>
    </form>
  );
};

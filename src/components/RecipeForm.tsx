import { componentHeadings, fromFormRows, hasSections, toFormRows, withSections } from '../utils/ingredientSections';
import React, { useState, useRef, useMemo, useEffect, useId, useCallback } from 'react';
import type { ReactNode } from 'react';
import {
  Camera, ChevronDown, CircleAlert, ClipboardPaste, ExternalLink, FileText, History, Link2, ArrowDownUp,
  RefreshCw, RotateCcw, ShoppingCart, Sparkles, Undo2, X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { RECIPE_CATEGORIES } from '../constants/categories';
import { TAG_GROUPS, parseTag } from '../constants/tags';
import type { Meal, Ingredient, EngineSnapshot, MealRevisionInput, MealRevisionInfo, MealRevisionDetail, RevisionSource } from '../types/index.js';
import { sortByOrderOfUse } from '../utils/ingredientOrder';
import { withWaterFromSteps } from '../utils/plainWater';
import { api } from '../api/client';
import { RECIPE_ENGINE_VERSION, REVISION_SOURCE_LABELS, engineUpgradeText } from '../constants/recipeEngine';
import { compressImage } from '../utils/image';
import { browserImportText } from '../utils/browserImport';
import type { BrowserImport } from '../utils/browserImport';
import { useMealPlan } from '../context/MealPlanContext';
import { findByRecipeUrl, initialLinkServings, isLinked } from '../utils/subRecipes';
import type { SubRecipeDraft, SubRecipeRow } from '../utils/subRecipes';
import { SubRecipesField } from './SubRecipesField';
import { ImageSearchDialog } from './ImageSearchDialog';
import { imageSearchQuery } from '../utils/imageSearch';
import {
  FormSectionBlock, IngredientSheet, PhotoTile, RatingInput, SectionNav, ServingsStepper, ShoppingSheet, TagGroupRow,
} from './RecipeFormParts';
import type { FormIngredient, FormSection } from './RecipeFormParts';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';

const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } };

// Client-only row ids (drag and drop, focus) — never saved.
let rowSeq = 0;
const newRowKey = () => `row-${++rowSeq}`;
const emptyRow = (): FormIngredient => ({ name: '', amount: 0, unit: '', amountText: '', rowKey: newRowKey() });
const headingRow = (name: string): FormIngredient => ({ name, amount: 0, unit: '', amountText: '', rowKey: newRowKey() });
const toEditorRows = (list: Ingredient[]): FormIngredient[] =>
  toFormRows<FormIngredient>(list.map(ing => ({ ...ing, amountText: formatAmountRange(ing.amount, ing.amountMax), rowKey: newRowKey() })), headingRow);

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
  source: 'Lädt die Quelle…',
  thinking: 'Überarbeitet das Rezept…',
  ingredients: 'Liest die Zutaten…',
};
type RevisionHistory = {
  revisions: MealRevisionInfo[]; engineVersion: number | null; currentEngineVersion: number;
  engineVersions: Record<string, string>;
};
/** „19.12.26, 14:30“ from the server's UTC time. */
const revisionDate = (createdAt: string) =>
  new Date(`${createdAt.replace(' ', 'T')}Z`).toLocaleString('de-AT', { dateStyle: 'short', timeStyle: 'short' });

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
 * source gave one flat list (POST /api/ingredient-sections), plus the water the steps use when the
 * source listed none (never bought: plainWater.ts), then in order of use. `changed` = the list
 * differs from the parsed one. A failed call keeps the list flat.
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
  const water = withWaterFromSteps(ingredients, recipeText);
  const sorted = sortByOrderOfUse(water.ingredients, recipeText);
  return { ingredients: sorted.ingredients, changed: grouped || water.added || sorted.changed };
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
  /**
   * Dialog title. With it the form lays itself out as a dialog: fixed head with section links,
   * scrolling body, fixed footer with „Speichern“ (EditRecipeModal, CreateRecipeModal).
   */
  title?: string;
  /** Awaited: the save button shows „Speichert…“ until it is done. */
  onSubmit: (data: RecipeFormData) => void | Promise<void>;
  onCancel?: () => void;
  submitLabel?: string;
  showUrlParsing?: boolean;
  /** Page data from the 🔖 browser import: starts in the 📝 Text import with text, source and photo filled in. */
  initialImport?: BrowserImport;
  /** Existing recipe: start 🔄 „Mit aktueller Engine neu parsen“ right away (recipe view → „Auf vN umsteigen“). */
  autoReparse?: boolean;
}

type ImportMode = 'url' | 'image' | 'text' | 'ai';
const IMPORT_MODES: { id: ImportMode; label: string; icon: LucideIcon; newOnly?: boolean }[] = [
  { id: 'url', label: 'Link', icon: Link2 },
  { id: 'image', label: 'Foto', icon: Camera },
  { id: 'text', label: 'Text', icon: FileText },
  // Only for new recipes — on an existing one it would replace its content.
  { id: 'ai', label: 'KI', icon: Sparkles, newOnly: true },
];

const prefersReducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

function Spinner() {
  return <span className="rf-spinner" aria-hidden />;
}

function InlineError({ id, children }: { id?: string; children: ReactNode }) {
  return <p className="rf-error" id={id} role="alert"><CircleAlert size={15} aria-hidden /> <span>{children}</span></p>;
}

export const RecipeForm: React.FC<RecipeFormProps> = ({
  initialData,
  defaultCategory,
  allUserTags = [],
  formId,
  title,
  onSubmit,
  onCancel,
  submitLabel = 'Speichern',
  showUrlParsing = true,
  initialImport,
  autoReparse = false,
}) => {
  const isModal = title != null;
  const isNew = !initialData;
  const uid = useId();
  const fieldId = (field: string) => `${uid}-${field}`;

  const [recipeUrl, setRecipeUrl] = useState(initialData?.recipeUrl || initialImport?.url || '');
  const [ingredientText, setIngredientText] = useState('');
  const [isParsing, setIsParsing] = useState(false);
  const [isCleaning, setIsCleaning] = useState(false);
  const [importMode, setImportMode] = useState<ImportMode>(initialImport ? 'text' : 'url');
  // Existing recipes: the import sits folded away behind „Import“.
  const [importOpen, setImportOpen] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importDone, setImportDone] = useState<string | null>(null);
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
    initialData?.ingredients?.length ? toEditorRows(initialData.ingredients) : [emptyRow()]
  );
  const [shoppingIngredients, setShoppingIngredients] = useState<Ingredient[]>(
    initialData?.shoppingIngredients?.length ? initialData.shoppingIngredients : []
  );
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteError, setPasteError] = useState<string | null>(null);
  const [shoppingOpen, setShoppingOpen] = useState(false);
  const [stepsError, setStepsError] = useState<string | null>(null);
  const [errors, setErrors] = useState<{ name?: string; ingredients?: string; submit?: string }>({});
  const nameInputRef = useRef<HTMLInputElement>(null);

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
  const [reparseError, setReparseError] = useState<string | null>(null);
  const [history, setHistory] = useState<RevisionHistory | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  // An earlier version loaded into the form from the history (not saved yet).
  const [restored, setRestored] = useState<{ id: number; when: string; changes: string[]; shoppingFailed: boolean; undo: () => void } | null>(null);
  const [restoringId, setRestoringId] = useState<number | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [ingredientsNotice, setIngredientsNotice] = useState<string | null>(null);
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

  // --- Unsaved changes: everything the user could lose by closing the dialog ---
  const snapshot = JSON.stringify([
    name, servings, comment, recipeText, category, tags, rating, prepTime, totalTime, recipeUrl, photoPreview, deletePhoto,
    ingredients.map(r => [r.name, r.amountText, r.unit, r.isHeading ? 1 : 0]),
    shoppingIngredients.map(r => [r.name, r.amount, r.unit]),
    subRows.map(r => [r.mealId, r.name, r.servings, Boolean(r.draft)]),
    importText, aiDescription, ingredientText.length > 0 && pasteOpen,
  ]);
  const [initialSnapshot] = useState(snapshot);
  const dirty = snapshot !== initialSnapshot;

  const requestClose = () => {
    if (!onCancel) return;
    if (dirty && !window.confirm('Änderungen verwerfen? Sie sind noch nicht gespeichert.')) return;
    onCancel();
  };
  // Escape closes the dialog (asks first when something changed) — not while the image search is open.
  const requestCloseRef = useRef(requestClose);
  useEffect(() => { requestCloseRef.current = requestClose; });
  useEffect(() => {
    if (!isModal || showImageSearch) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) requestCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isModal, showImageSearch]);

  // --- Sections: jump links in the head, the one being read is marked ---
  const ingredientCount = ingredients.filter(r => !r.isHeading && r.name.trim()).length;
  const navSections: FormSection[] = [
    ...(isNew && showUrlParsing ? [{ id: 'import', label: 'Import' }] : []),
    { id: 'basics', label: 'Allgemein' },
    { id: 'ingredients', label: 'Zutaten', count: ingredientCount },
    { id: 'steps', label: 'Zubereitung' },
    { id: 'more', label: 'Tags & Notizen' },
  ];
  const navIds = navSections.map(s => s.id);
  const [activeSection, setActiveSection] = useState(navIds[0]);
  const bodyRef = useRef<HTMLDivElement>(null);
  const sectionEls = useRef(new Map<string, HTMLElement>());
  const sectionRef = useCallback((id: string) => (el: HTMLElement | null) => {
    if (el) sectionEls.current.set(id, el); else sectionEls.current.delete(id);
  }, []);
  const scrollFrame = useRef(0);
  const jumpLockUntil = useRef(0);
  const handleBodyScroll = () => {
    if (Date.now() < jumpLockUntil.current) return;
    cancelAnimationFrame(scrollFrame.current);
    scrollFrame.current = requestAnimationFrame(() => {
      const body = bodyRef.current;
      if (!body) return;
      let current = navIds[0];
      for (const id of navIds) {
        const el = sectionEls.current.get(id);
        // Counts as read once it reaches the upper quarter.
        if (el && el.offsetTop - body.clientHeight / 4 <= body.scrollTop) current = id;
      }
      if (body.scrollTop > 0 && body.scrollTop + body.clientHeight >= body.scrollHeight - 4) current = navIds[navIds.length - 1];
      setActiveSection(current);
    });
  };
  const jumpTo = (id: string) => {
    const el = sectionEls.current.get(id);
    const body = bodyRef.current;
    if (!el) return;
    const behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth';
    if (isModal && body) {
      jumpLockUntil.current = Date.now() + 800;
      body.scrollTo({ top: Math.max(0, el.offsetTop - 12), behavior });
    } else {
      el.scrollIntoView({ block: 'start', behavior });
    }
    setActiveSection(id);
  };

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
    setErrors({});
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

  /** Remembers the recipe's content in the form; the returned function puts it back. */
  const rememberContent = () => {
    const before = { name, servings, ingredients, shoppingIngredients, recipeText, prepTime, totalTime, engineSnapshot };
    return () => {
      setName(before.name);
      setServings(before.servings);
      setIngredients(before.ingredients);
      setShoppingIngredients(before.shoppingIngredients);
      setRecipeText(before.recipeText);
      setPrepTime(before.prepTime);
      setTotalTime(before.totalTime);
      setEngineSnapshot(before.engineSnapshot);
      setReparseResult(null);
      setRestored(null);
    };
  };

  /**
   * 🔄 Re-parse the saved recipe with the current engine: the server sends recipe, history and
   * source to the AI (server/recipeReparse.js); the form is filled in, nothing is saved yet.
   */
  const handleReparse = async () => {
    const mealId = initialData?.id;
    if (!mealId || reparsePhase) return;
    const undo = rememberContent();
    setReparseResult(null);
    setReparseError(null);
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
      setRestored(null);
      setReparseResult({ ...result, undo });
    } catch (error) {
      setReparseError(`Neu parsen hat nicht geklappt: ${errorText(error)}`);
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

  /**
   * Back to an earlier version: fills the form with it, nothing is saved yet. Trying several
   * versions in a row, „Rückgängig“ still leads to what was there before the first one.
   */
  const handleRestore = async (revision: MealRevisionInfo) => {
    const mealId = initialData?.id;
    if (!mealId || restoringId !== null) return;
    const undo = restored?.undo ?? rememberContent();
    setRestoreError(null);
    setRestoringId(revision.id);
    try {
      const version = await api.get<MealRevisionDetail>(`/api/meals/${mealId}/revisions/${revision.id}`);
      let shopping = version.shoppingIngredients;
      let shoppingFailed = false;
      if (!shopping) {
        // Not recorded for this version: made from its ingredients. Without it the shopping list
        // takes the recipe's own ingredients — never the list of the newer version.
        try {
          shopping = (await parseIngredientsWithAI(version.ingredientText)).shoppingIngredients || [];
        } catch {
          shopping = [];
          shoppingFailed = true;
        }
      }
      setName(version.name);
      if (version.defaultServings) setServings(version.defaultServings);
      setIngredients(version.ingredients.length > 0 ? toEditorRows(version.ingredients) : [emptyRow()]);
      setShoppingIngredients(shopping);
      setRecipeText(version.recipeText);
      setEngineSnapshot({
        source: 'restore', revisionId: version.id, name: version.name, ingredients: version.ingredients,
        defaultServings: version.defaultServings ?? servings, recipeText: version.recipeText,
      });
      setErrors({});
      setIngredientsNotice(null);
      setReparseResult(null);
      setRestored({ id: version.id, when: revisionDate(version.createdAt), changes: version.changes, shoppingFailed, undo });
    } catch (error) {
      setRestoreError(`Wiederherstellen hat nicht geklappt: ${errorText(error)}`);
    } finally {
      setRestoringId(null);
    }
  };

  const handleSortByUse = () => {
    const sorted = sortByOrderOfUse(rowsToIngredients(ingredients), recipeText);
    if (sorted.changed) {
      setIngredients(toEditorRows(sorted.ingredients));
      setIngredientsNotice('Nach Verwendung in der Zubereitung sortiert.');
    } else {
      setIngredientsNotice(canReparse
        ? 'Nichts verschoben – die Reihenfolge passt schon, oder die Zubereitung nennt zu wenige Zutaten (dann hilft „Neu parsen“ oben).'
        : 'Nichts verschoben – die Reihenfolge passt schon, oder die Zubereitung nennt zu wenige Zutaten.');
    }
  };

  /** Runs one import; errors and „nothing found“ show in the import panel. */
  const runImport = async (work: () => Promise<boolean>, failPrefix: string) => {
    setImportError(null);
    setImportDone(null);
    setIsParsing(true);
    try {
      if (await work()) setImportDone('Übernommen – bitte unten prüfen und dann speichern.');
    } catch (error) {
      setImportError(`${failPrefix}: ${errorText(error)}`);
    } finally {
      setIsParsing(false);
    }
  };

  const handleGenerateRecipe = async () => {
    if (!aiDescription.trim() || isParsing) return;
    await runImport(async () => {
      setAiStep('recipe');
      try {
        const generated = await generateRecipeFromDescription(aiDescription, allUserTags, categoryHint);
        setAiStep('ingredients');
        await applyParsedRecipe(generated, { overwrite: true, skipClean: true, source: 'ai-generate' });
        return true;
      } finally {
        setAiStep(null);
      }
    }, 'Das Rezept ließ sich nicht erstellen');
  };

  const handleParseFromURL = async () => {
    if (!recipeUrl.trim() || isParsing) return;
    await runImport(async () => {
      const parsed = await parseRecipeFromURL(recipeUrl, allUserTags, categoryHint);
      if (!parsed.ingredientText.trim()) {
        setImportError('Auf dieser Seite wurden keine Zutaten gefunden. Prüfe den Link oder kopiere das Rezept in den Text-Import.');
        return false;
      }
      await importParsedRecipe(parsed, 'import-url');
      return true;
    }, 'Import fehlgeschlagen');
  };

  const handleImageImportSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(e.target.files || []);
    if (selected.length === 0) return;
    e.target.value = '';
    setImportError(null);
    const remainingSlots = 3 - importImages.length;
    if (remainingSlots <= 0) {
      setImportError('Höchstens 3 Fotos pro Rezept.');
      return;
    }
    const toAdd = selected.slice(0, remainingSlots);
    try {
      const compressed = await Promise.all(toAdd.map(f => compressImage(f)));
      const previews = await Promise.all(compressed.map(f => new Promise<string>((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(fr.result as string);
        fr.onerror = () => reject(new Error('Vorschau fehlgeschlagen'));
        fr.readAsDataURL(f);
      })));
      setImportImages(prev => [...prev, ...compressed]);
      setImportImagePreviews(prev => [...prev, ...previews]);
    } catch (err) {
      setImportError(`Das Bild ließ sich nicht verarbeiten: ${errorText(err)}`);
    }
  };

  const handleImageImportRemove = (index: number) => {
    setImportImages(prev => prev.filter((_, i) => i !== index));
    setImportImagePreviews(prev => prev.filter((_, i) => i !== index));
  };

  const handleParseFromImages = async () => {
    if (importImages.length === 0 || isParsing) return;
    await runImport(async () => {
      const parsed = await parseRecipeFromImages(importImages, allUserTags, categoryHint);
      if (!parsed.ingredientText?.trim()) {
        setImportError('Auf den Fotos sind keine Zutaten erkennbar. Am besten die Zutatenliste gerade und scharf fotografieren.');
        return false;
      }
      await importParsedRecipe(parsed, 'import-photo');
      setImportImages([]);
      setImportImagePreviews([]);
      return true;
    }, 'Die Fotos ließen sich nicht lesen');
  };

  const handleParseFromText = async () => {
    if (!importText.trim() || isParsing) return;
    await runImport(async () => {
      const parsed = await parseRecipeFromText(importText, allUserTags, categoryHint);
      if (!parsed.ingredientText?.trim()) {
        setImportError('Im Text sind keine Zutaten erkennbar. Er sollte die Zutatenliste enthalten.');
        return false;
      }
      await importParsedRecipe(parsed, 'import-text');
      setImportText('');
      return true;
    }, 'Der Text ließ sich nicht lesen');
  };

  const handleParseIngredients = async () => {
    if (!ingredientText.trim() || isParsing) return;
    setPasteError(null);
    try {
      setIsParsing(true);
      const parsed = await parseIngredientsWithAI(ingredientText);
      if (parsed.ingredients.length > 0) {
        setIngredients(toEditorRows(parsed.ingredients));
        setShoppingIngredients(parsed.shoppingIngredients || []);
        // Wok sauce: servings are wok portions, not what the pasted list says.
        if (parsed.servings && !isWokSauce) setServings(parsed.servings);
        setErrors(prev => ({ ...prev, ingredients: undefined }));
        setPasteOpen(false);
        setIngredientsNotice(`${parsed.ingredients.length} Zutaten erkannt, Einkaufsliste neu erstellt.`);
      } else {
        setPasteError('Keine Zutaten erkannt. Am besten eine Zutat pro Zeile, z.B. „500 g Tomaten“.');
      }
    } catch (error) {
      setPasteError(`Die Zutaten ließen sich nicht lesen: ${errorText(error)}`);
    } finally {
      setIsParsing(false);
    }
  };

  const handleCleanRecipeText = async () => {
    if (!recipeText.trim()) return;
    setStepsError(null);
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
      setStepsError(`Aufräumen hat nicht geklappt: ${errorText(error)}`);
    } finally {
      setIsCleaning(false);
    }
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
    // Heading rows become the `section` of the ingredients below them.
    const validIngredients = rowsToIngredients(ingredients);
    const problems = {
      name: name.trim() ? undefined : 'Bitte gib dem Rezept einen Namen.',
      ingredients: validIngredients.length > 0 ? undefined : 'Bitte mindestens eine Zutat eintragen.',
    };
    setErrors(problems);
    if (problems.name) { jumpTo('basics'); nameInputRef.current?.focus({ preventScroll: true }); return; }
    if (problems.ingredients) { jumpTo('ingredients'); return; }
    if (subRecipesLoading) { setErrors({ submit: 'Ein verlinktes Rezept wird noch importiert – gleich nochmal versuchen.' }); return; }
    const validShoppingIngredients = shoppingIngredients.filter(ing => ing.name.trim() && ing.amount >= 0);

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
          if (!created) { setErrors({ submit: `Das verlinkte Rezept „${row.name}“ ließ sich nicht speichern.` }); return; }
          mealId = created.id;
          patchSubRow(row.key, { mealId, draft: undefined });
          if (row.draft.photoUrl) void downloadMealPhotoFromUrl(mealId, row.draft.photoUrl);
        }
        if (mealId) subRecipes.push({ mealId, name: row.name, servings: row.servings });
      }

      await onSubmit({
        meal: {
          name: name.trim(),
          ingredients: validIngredients,
          // Emptied fields must be sent for an existing recipe — a missing one keeps the old value.
          shoppingIngredients: validShoppingIngredients.length > 0 || initialData?.shoppingIngredients?.length ? validShoppingIngredients : undefined,
          defaultServings: servings || 1,
          starred: initialData?.starred ?? false,
          recipeUrl: recipeUrl || undefined,
          comment: comment.trim() || undefined,
          recipeText: recipeText.trim() || (initialData?.recipeText ? '' : undefined),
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
    } catch (error) {
      setErrors({ submit: `Speichern fehlgeschlagen: ${errorText(error)}` });
    } finally {
      setSaving(false);
    }
  };

  // Enter in a one-line field must not save the whole recipe; Ctrl/⌘ + Enter does.
  const handleFormKeyDown = (e: React.KeyboardEvent<HTMLFormElement>) => {
    if (e.key !== 'Enter' || e.isDefaultPrevented() || e.nativeEvent.isComposing) return;
    if (e.metaKey || e.ctrlKey) { e.preventDefault(); e.currentTarget.requestSubmit(); return; }
    const target = e.target as HTMLElement;
    if (target instanceof HTMLInputElement && target.type !== 'submit' && target.type !== 'button') e.preventDefault();
  };

  // ------------------------------------------------------------------------------------------
  // Parts
  // ------------------------------------------------------------------------------------------

  const busyLabel = (text: string) => <><Spinner /> {text}</>;
  const importModes = IMPORT_MODES.filter(m => !m.newOnly || isNew);
  const importPanel = (
    <div className="rf-import">
      <div className="rf-segmented" role="tablist" aria-label="Woher kommt das Rezept?">
        {importModes.map(m => {
          const Icon = m.icon;
          const on = importMode === m.id;
          return (
            <button key={m.id} type="button" role="tab" aria-selected={on} className={on ? 'is-active' : undefined}
              onClick={() => { setImportMode(m.id); setImportError(null); setImportDone(null); }}>
              <Icon size={15} aria-hidden /> {m.label}
            </button>
          );
        })}
      </div>

      <div className="rf-import-body" role="tabpanel">
        {importMode === 'url' && (
          <>
            <label className="rf-label" htmlFor={fieldId('url')}>Link zur Rezeptseite</label>
            <div className="rf-inline">
              <input id={fieldId('url')} className="rf-input" type="url" inputMode="url" value={recipeUrl} placeholder="https://…"
                onChange={(e) => setRecipeUrl(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); void handleParseFromURL(); } }} />
              <button type="button" className="rf-btn is-ai is-solid" onClick={handleParseFromURL} disabled={!recipeUrl.trim() || isParsing}>
                {isParsing ? busyLabel('Importiert…') : 'Importieren'}
              </button>
            </div>
          </>
        )}

        {importMode === 'text' && (
          <>
            {initialImport && (
              <p className="rf-note">
                Aus dem Browser übernommen: <strong>{initialImport.title || 'Rezeptseite'}</strong> ({hostOf(initialImport.url)}).
                Kurz prüfen, dann „Rezept erkennen“ tippen.
              </p>
            )}
            <label className="rf-label" htmlFor={fieldId('import-text')}>Rezepttext</label>
            <textarea id={fieldId('import-text')} className="rf-input" value={importText} rows={8}
              onChange={(e) => setImportText(e.target.value)}
              placeholder="Rezept hier einfügen – Zutaten und Zubereitung, z.B. von einer Seite mit Abo" />
            <label className="rf-label" htmlFor={fieldId('import-source')}>Quelle <span className="rf-optional">optional, wird nur gespeichert</span></label>
            <div className="rf-inline">
              <input id={fieldId('import-source')} className="rf-input" type="url" inputMode="url" value={recipeUrl} placeholder="https://…"
                onChange={(e) => setRecipeUrl(e.target.value)} />
              <button type="button" className="rf-btn is-ai is-solid" onClick={handleParseFromText} disabled={!importText.trim() || isParsing}>
                {isParsing ? busyLabel('Liest…') : 'Rezept erkennen'}
              </button>
            </div>
            {!initialImport && (
              <p className="rf-hint">
                Rezept hinter Login oder Abo? Mit dem Lesezeichen „🔖 → Essensplaner“ geht es ohne Kopieren –{' '}
                <a href="/#einstellungen" target="_blank" rel="noopener">einrichten</a>.
              </p>
            )}
          </>
        )}

        {importMode === 'image' && (
          <>
            <span className="rf-label">Fotos aus dem Kochbuch <span className="rf-optional">bis zu 3</span></span>
            <div className="rf-import-photos">
              {importImagePreviews.map((src, i) => (
                <div key={i} className="rf-import-thumb">
                  <img src={src} alt={`Foto ${i + 1}`} />
                  <button type="button" onClick={() => handleImageImportRemove(i)} aria-label={`Foto ${i + 1} entfernen`}><X size={14} aria-hidden /></button>
                </div>
              ))}
              {importImages.length < 3 && (
                <button type="button" className="rf-import-thumb is-add" onClick={() => imageImportInputRef.current?.click()} disabled={isParsing}>
                  <Camera size={22} aria-hidden />
                  <span>{importImages.length === 0 ? 'Foto wählen' : 'Weiteres Foto'}</span>
                </button>
              )}
            </div>
            <input ref={imageImportInputRef} type="file" accept="image/*" multiple hidden onChange={handleImageImportSelect} />
            <div className="rf-actions-end">
              <button type="button" className="rf-btn is-ai is-solid" onClick={handleParseFromImages} disabled={importImages.length === 0 || isParsing}>
                {isParsing ? busyLabel('Liest…') : importImages.length > 1 ? `Rezept aus ${importImages.length} Fotos erkennen` : 'Rezept erkennen'}
              </button>
            </div>
          </>
        )}

        {importMode === 'ai' && (
          <>
            <label className="rf-label" htmlFor={fieldId('ai')}>{wantsWokSauce ? 'Woksauce beschreiben' : 'Gericht beschreiben'}</label>
            <textarea id={fieldId('ai')} className="rf-input" value={aiDescription} rows={3} maxLength={2000}
              onChange={(e) => setAiDescription(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void handleGenerateRecipe(); }
              }}
              placeholder={wantsWokSauce
                ? 'z.B. „Süß-scharfe Gochujang-Sauce mit Honig“ oder „Erdnusssauce wie beim Thai-Imbiss, nicht zu süß“'
                : 'z.B. „Proteinreiche Linsen-Bolognese für 4 Personen, max. 30 Minuten“ oder „Asiatisches Hähnchen mit Gemüse, ohne Pilze“'} />
            <div className="rf-split">
              <p className="rf-hint">Die KI schreibt Name, Zutaten, Zubereitung, Zeiten und Tags. Nochmal erstellen ersetzt das Ergebnis.</p>
              <button type="button" className="rf-btn is-ai is-solid" onClick={handleGenerateRecipe} disabled={!aiDescription.trim() || isParsing}>
                {aiStep === 'recipe' ? busyLabel('KI kocht…')
                  : aiStep === 'ingredients' ? busyLabel('Bereitet Zutaten auf…')
                  : <><Sparkles size={15} aria-hidden /> {name.trim() && ingredients.some(i => i.name.trim()) ? 'Neu erstellen' : 'Rezept erstellen'}</>}
              </button>
            </div>
          </>
        )}
      </div>

      {importError && <InlineError>{importError}</InlineError>}
      {importDone && !importError && <p className="rf-success" role="status">{importDone}</p>}
    </div>
  );

  const engineVersion = initialData?.engineVersion;
  const engineOld = engineVersion == null || engineVersion < RECIPE_ENGINE_VERSION;
  const showEditTools = !isNew && (canReparse || showUrlParsing);
  const editTools = showEditTools && (
    <div className={`rf-engine${canReparse && engineOld ? ' is-old' : ''}`}>
      <div className="rf-engine-row">
        {canReparse && (
          <span className="rf-engine-text" title="Version der Rezept-Engine (Prompts, Regeln, Modell), mit der das Rezept zuletzt erstellt oder neu geparst wurde">
            <RefreshCw size={16} aria-hidden />
            {engineVersion == null
              ? 'Rezept-Engine unbekannt'
              : engineOld ? `Erstellt mit Engine v${engineVersion} – aktuell ist v${RECIPE_ENGINE_VERSION}` : `Engine v${engineVersion}, aktuell`}
          </span>
        )}
        <div className="rf-engine-actions">
          {canReparse && (
            <button type="button" className="rf-btn is-ai" onClick={handleReparse} disabled={Boolean(reparsePhase) || isParsing || restoringId !== null}
              title={`Schickt Rezept, Verlauf${recipeUrl ? ' und Quelle' : ''} an die KI und schreibt es nach den aktuellen Regeln neu. Deine eigenen Änderungen bleiben erhalten.`}>
              {reparsePhase ? busyLabel(REPARSE_PHASE_LABELS[reparsePhase])
                : <><RefreshCw size={15} aria-hidden /> {engineOld ? `Auf v${RECIPE_ENGINE_VERSION} umsteigen` : 'Neu parsen'}</>}
            </button>
          )}
          {showUrlParsing && (
            <button type="button" className="rf-btn is-quiet" aria-expanded={importOpen} onClick={() => setImportOpen(o => !o)}
              title="Rezept nochmal aus Link, Foto oder Text einlesen">
              <ClipboardPaste size={15} aria-hidden /> Import <ChevronDown size={15} className="rf-chevron" aria-hidden />
            </button>
          )}
          {canReparse && (
            <button type="button" className="rf-btn is-quiet" aria-expanded={showHistory} onClick={toggleHistory}>
              <History size={15} aria-hidden /> Verlauf <ChevronDown size={15} className="rf-chevron" aria-hidden />
            </button>
          )}
        </div>
      </div>
      {canReparse && engineOld && engineVersion != null && !reparsePhase && !reparseResult && (
        <p className="rf-hint">
          v{RECIPE_ENGINE_VERSION} {engineUpgradeText(engineVersion)}. Deine eigenen Änderungen bleiben erhalten.
        </p>
      )}
      {reparsePhase && <p className="rf-hint" role="status">Die KI arbeitet – gespeichert wird erst mit „{submitLabel}“.</p>}
      {reparseError && <InlineError>{reparseError}</InlineError>}
      {reparseResult && (
        <div className="rf-engine-result">
          <div className="rf-engine-result-head">
            <strong>Neu geparst mit Engine v{reparseResult.engineVersion}</strong>
            <span>
              in {reparseResult.seconds} s{reparseResult.usedHistory ? ', mit Verlauf' : ''}{reparseResult.usedSource ? ', mit Quelle' : ''}
            </span>
            <button type="button" className="rf-btn is-quiet" onClick={reparseResult.undo}><Undo2 size={15} aria-hidden /> Rückgängig</button>
          </div>
          {reparseResult.changes.length > 0 && (
            <ul>{reparseResult.changes.map((c, i) => <li key={i}>{c}</li>)}</ul>
          )}
          {reparseResult.sourceError && <p className="rf-hint">Quelle nicht verfügbar ({reparseResult.sourceError}) – nur Rezept und Verlauf verwendet.</p>}
          <p className="rf-hint">Bitte prüfen und dann speichern.</p>
        </div>
      )}
      {restoreError && <InlineError>{restoreError}</InlineError>}
      {restored && (
        <div className="rf-engine-result" role="status">
          <div className="rf-engine-result-head">
            <strong>Stand vom {restored.when} geladen</strong>
            <button type="button" className="rf-btn is-quiet" onClick={restored.undo}><Undo2 size={15} aria-hidden /> Rückgängig</button>
          </div>
          {restored.changes.length > 0 && <ul>{restored.changes.map((c, i) => <li key={i}>{c}</li>)}</ul>}
          {restored.shoppingFailed && <p className="rf-hint">Die Einkaufsliste dazu ließ sich nicht erstellen. Eingekauft wird nach der Zutatenliste.</p>}
          <p className="rf-hint">Foto, Tags, Zeiten, Notizen und verlinkte Rezepte bleiben, wie sie sind. Bitte prüfen und dann speichern.</p>
        </div>
      )}
      {importOpen && (
        <div className="rf-engine-panel">
          <p className="rf-hint">Füllt leere Felder aus der Quelle; die Zutatenliste wird ersetzt.</p>
          {importPanel}
        </div>
      )}
      {showHistory && (
        <div className="rf-engine-panel">
          {history ? (
            history.revisions.length > 0 ? (
              <ol className="recipe-history">
                {history.revisions.map(r => (
                  <li key={r.id} className={r.byUser ? 'by-user' : undefined}>
                    <div className="recipe-history-text">
                      <span className="recipe-history-when">{revisionDate(r.createdAt)}</span>
                      <span className="recipe-history-source">{REVISION_SOURCE_LABELS[r.source] ?? r.source}</span>
                      {r.engineVersion != null && !r.byUser && <span className="recipe-history-engine" title={r.engineLabel ?? undefined}>v{r.engineVersion}</span>}
                      {r.summary.length > 0 && <span className="recipe-history-summary">{r.summary.join(' · ')}</span>}
                    </div>
                    {restored?.id === r.id ? <span className="recipe-history-state">geladen</span>
                      : r.current ? <span className="recipe-history-state">wie gespeichert</span>
                      : (
                        <button type="button" className="rf-btn" onClick={() => handleRestore(r)} disabled={restoringId !== null || Boolean(reparsePhase) || isParsing}
                          aria-label={`Stand vom ${revisionDate(r.createdAt)} wiederherstellen`}>
                          {restoringId === r.id ? busyLabel('Lädt…') : <><RotateCcw size={14} aria-hidden /> Wiederherstellen</>}
                        </button>
                      )}
                  </li>
                ))}
              </ol>
            ) : <p className="rf-hint">Noch kein Verlauf – er beginnt mit der nächsten Änderung.</p>
          ) : <p className="rf-hint">Lädt…</p>}
        </div>
      )}
    </div>
  );

  const importedSubRows = subRows.filter(r => r.key.startsWith('import-'));
  const hasMarkers = /{[^{}\n]{1,24}}/.test(recipeText);

  return (
    <form id={formId} className={`recipe-form${isModal ? ' is-modal' : ''}`} onSubmit={handleSubmit} onKeyDown={handleFormKeyDown} noValidate>
      {isModal && (
        <header className="rf-head">
          <div className="rf-head-row">
            <h3 className="rf-title">{title}</h3>
            {onCancel && (
              <button type="button" className="rf-icon-btn rf-close" onClick={requestClose} aria-label="Schließen" title="Schließen (Esc)">
                <X size={20} aria-hidden />
              </button>
            )}
          </div>
          <SectionNav sections={navSections} active={activeSection} onJump={jumpTo} />
        </header>
      )}

      <div className="rf-body" ref={bodyRef} onScroll={isModal ? handleBodyScroll : undefined}>
        {editTools}

        {isNew && showUrlParsing && (
          <FormSectionBlock id="import" title="Importieren" sectionRef={sectionRef('import')}>
            <p className="rf-section-intro">Aus einem Link, Foto oder Text ausfüllen lassen – oder unten selbst eintragen.</p>
            {importPanel}
          </FormSectionBlock>
        )}

        {importedSubRows.length > 0 && (
          <p className="rf-note">
            Dieses Rezept baut auf anderen Rezepten auf: {importedSubRows.map(r => (
              `${r.name} (${r.loading ? 'wird importiert…' : r.draft ? 'neu, verlinkt' : r.mealId ? 'aus deinen Rezepten, verlinkt' : 'noch offen'})`
            )).join(', ')}. Details unter Zutaten bei „Verlinkte Rezepte“.
          </p>
        )}

        <FormSectionBlock id="basics" title="Allgemein" sectionRef={sectionRef('basics')}>
          <div className="rf-basics">
            <PhotoTile src={photoPreview} note={photoNote}
              onUpload={() => fileInputRef.current?.click()} onSearch={() => setShowImageSearch(true)} onRemove={handlePhotoRemove} />
            <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp" onChange={handlePhotoSelect} hidden />
            <div className="rf-basics-fields">
              <div className="rf-field">
                <label className="rf-label" htmlFor={fieldId('name')}>Name</label>
                <input ref={nameInputRef} id={fieldId('name')} className={`rf-input rf-input-name${errors.name ? ' is-invalid' : ''}`} type="text"
                  value={name} placeholder="z.B. Butter Chicken" aria-invalid={Boolean(errors.name)}
                  aria-describedby={errors.name ? fieldId('name-error') : undefined}
                  onChange={(e) => { setName(e.target.value); if (errors.name) setErrors(prev => ({ ...prev, name: undefined })); }} />
                {errors.name && <InlineError id={fieldId('name-error')}>{errors.name}</InlineError>}
              </div>
              <div className="rf-grid rf-grid-2">
                <div className="rf-field">
                  <label className="rf-label" htmlFor={fieldId('category')}>Kategorie</label>
                  <select id={fieldId('category')} className="rf-input" value={category}
                    onChange={(e) => { setCategory(e.target.value); setHintCategory(e.target.value); }}>
                    <option value="">Keine Kategorie</option>
                    {RECIPE_CATEGORIES.map(cat => (<option key={cat.value} value={cat.value}>{cat.label}</option>))}
                  </select>
                </div>
                <div className="rf-field">
                  <span className="rf-label" id={fieldId('rating')}>Bewertung</span>
                  <RatingInput value={rating} onChange={setRating} labelId={fieldId('rating')} />
                </div>
              </div>
              <div className="rf-grid rf-grid-3">
                <div className="rf-field">
                  <label className="rf-label" htmlFor={fieldId('servings')}>Portionen</label>
                  <ServingsStepper id={fieldId('servings')} value={servings} onChange={setServings} />
                </div>
                <div className="rf-field">
                  <label className="rf-label" htmlFor={fieldId('prep')}>Aktive Zeit</label>
                  <div className="rf-suffix">
                    <input id={fieldId('prep')} className="rf-input" type="number" min="0" step="1" inputMode="numeric" value={prepTime} placeholder="–"
                      onChange={(e) => setPrepTime(e.target.value ? parseInt(e.target.value) : '')} />
                    <span aria-hidden>min</span>
                  </div>
                </div>
                <div className="rf-field">
                  <label className="rf-label" htmlFor={fieldId('total')}>Gesamtzeit</label>
                  <div className="rf-suffix">
                    <input id={fieldId('total')} className="rf-input" type="number" min="0" step="1" inputMode="numeric" value={totalTime} placeholder="–"
                      onChange={(e) => setTotalTime(e.target.value ? parseInt(e.target.value) : '')} />
                    <span aria-hidden>min</span>
                  </div>
                </div>
              </div>
              {isWokSauce && <p className="rf-hint">Woksauce: 1 Portion = Sauce für 1 Wok-Portion (≈ 60–80 ml).</p>}
            </div>
          </div>
          {showImageSearch && (
            <ImageSearchDialog
              initialQuery={imageSearchQuery(name)}
              onPick={handleImageSearchPick}
              onClose={() => setShowImageSearch(false)}
            />
          )}
        </FormSectionBlock>

        <FormSectionBlock id="ingredients" title="Zutaten" sectionRef={sectionRef('ingredients')} actions={<>
          <button type="button" className="rf-btn is-quiet" onClick={handleSortByUse} disabled={!recipeText.trim()}
            title="Zutaten in der Reihenfolge, in der die Zubereitung sie zum ersten Mal nennt (innerhalb jedes Abschnitts)">
            <ArrowDownUp size={15} aria-hidden /> Nach Verwendung
          </button>
          <button type="button" className="rf-btn is-quiet" aria-expanded={pasteOpen} onClick={() => { setPasteOpen(o => !o); setPasteError(null); }}>
            <ClipboardPaste size={15} aria-hidden /> Als Text einfügen
          </button>
        </>}>
          {pasteOpen && (
            <div className="rf-paste">
              <label className="rf-label" htmlFor={fieldId('paste')}>Zutatenliste</label>
              <textarea id={fieldId('paste')} className="rf-input" value={ingredientText} rows={6} autoFocus
                onChange={(e) => setIngredientText(e.target.value)}
                placeholder={'Eine Zutat pro Zeile, z.B.:\n2 Zwiebeln\n500 g Tomaten\n3 Zehen Knoblauch\n2 EL Olivenöl'} />
              <div className="rf-split">
                <p className="rf-hint">Die KI liest die Liste, ersetzt die Zutaten unten und erstellt die Einkaufsliste neu.</p>
                <button type="button" className="rf-btn is-ai is-solid" onClick={handleParseIngredients} disabled={!ingredientText.trim() || isParsing}>
                  {isParsing ? busyLabel('Liest…') : <><Sparkles size={15} aria-hidden /> Zutaten erkennen</>}
                </button>
              </div>
              {pasteError && <InlineError>{pasteError}</InlineError>}
            </div>
          )}
          <IngredientSheet rows={ingredients} newRow={emptyRow} newHeading={() => ({ ...headingRow(''), isHeading: true })}
            invalid={Boolean(errors.ingredients)}
            onRowsChange={(rows) => { setIngredients(rows); setIngredientsNotice(null); if (errors.ingredients) setErrors(prev => ({ ...prev, ingredients: undefined })); }} />
          {errors.ingredients && <InlineError>{errors.ingredients}</InlineError>}
          {ingredientsNotice && <p className="rf-hint" role="status">{ingredientsNotice}</p>}

          <SubRecipesField rows={subRows} recipes={linkableRecipes} dishServings={servings} disabled={isParsing || saving}
            onChange={setSubRows} onImport={handleImportSubRecipe} />

          <div className="rf-sub">
            <button type="button" className="rf-disclosure" aria-expanded={shoppingOpen} onClick={() => setShoppingOpen(o => !o)}>
              <ShoppingCart size={16} aria-hidden />
              <span>Einkaufsliste</span>
              <span className="rf-disclosure-meta">
                {shoppingIngredients.length > 0 ? `${shoppingIngredients.length} ${shoppingIngredients.length === 1 ? 'Zutat' : 'Zutaten'}` : 'noch leer'}
              </span>
              <ChevronDown size={16} className="rf-chevron" aria-hidden />
            </button>
            {shoppingOpen && (
              <div className="rf-sub-body">
                <p className="rf-hint">
                  So landet das Rezept auf der Einkaufsliste: in g, ml oder Stück, ohne Salz und Pfeffer. Entsteht beim Erkennen der Zutaten – hier nur nachbessern.
                </p>
                <ShoppingSheet rows={shoppingIngredients} onRowsChange={setShoppingIngredients} />
              </div>
            )}
          </div>
        </FormSectionBlock>

        <FormSectionBlock id="steps" title="Zubereitung" sectionRef={sectionRef('steps')} actions={
          <button type="button" className="rf-btn is-ai" onClick={handleCleanRecipeText} disabled={!recipeText.trim() || isCleaning}
            title="Bringt den Text in die Form der App: Arbeitsschritte, österreichische Küchensprache, Mengen zum Umrechnen, Kästen für Tipps und Vorlaufzeiten">
            {isCleaning ? busyLabel('Räumt auf…') : <><Sparkles size={15} aria-hidden /> Aufräumen</>}
          </button>
        }>
          <textarea id={fieldId('steps')} aria-labelledby="rf-steps-title" className="rf-input rf-steps" value={recipeText} rows={12}
            onChange={(e) => setRecipeText(e.target.value)}
            placeholder={'1. Zwiebeln fein schneiden und in Butter glasig anschwitzen.\n2. …'} />
          <p className="rf-hint">
            Schritte mit 1., 2., …, Zwischentitel mit ###, Kästen mit „&gt; **Tipp:**“, „&gt; **Achtung:**“ oder „&gt; **Vorab:**“.
            {hasMarkers && <> Mengen in geschweiften Klammern wie {'{200 g}'} rechnet die Rezeptansicht mit den Portionen um.</>}
          </p>
          {stepsError && <InlineError>{stepsError}</InlineError>}
        </FormSectionBlock>

        <FormSectionBlock id="more" title="Tags & Notizen" sectionRef={sectionRef('more')}>
          <div className="rf-tags">
            {TAG_GROUPS.map(group => (
              <TagGroupRow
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
              <div className="rf-tag-group">
                <span className="rf-tag-label">Sonstige</span>
                <div className="rf-chips">
                  {unstructuredTags.map(tag => (
                    <button key={tag} type="button" className="rf-chip is-on" onClick={() => removeTag(tag)} aria-label={`${tag} entfernen`}>
                      {tag} <X size={13} aria-hidden />
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
          <div className="rf-field">
            <label className="rf-label" htmlFor={fieldId('comment')}>Kommentar</label>
            <textarea id={fieldId('comment')} className="rf-input" value={comment} rows={3}
              onChange={(e) => setComment(e.target.value)} placeholder="Eigene Notizen, z.B. was beim nächsten Mal anders sein soll" />
          </div>
          {!isNew && (
            <div className="rf-field">
              <label className="rf-label" htmlFor={fieldId('source')}>Quelle</label>
              <div className="rf-inline">
                <input id={fieldId('source')} className="rf-input" type="url" inputMode="url" value={recipeUrl} placeholder="https://…"
                  onChange={(e) => setRecipeUrl(e.target.value)} />
                {/^https?:\/\//i.test(recipeUrl.trim()) && (
                  <a className="rf-icon-btn" href={recipeUrl.trim()} target="_blank" rel="noopener noreferrer" aria-label="Quelle in neuem Tab öffnen" title="Quelle öffnen">
                    <ExternalLink size={16} aria-hidden />
                  </a>
                )}
              </div>
            </div>
          )}
        </FormSectionBlock>
      </div>

      <footer className="rf-foot">
        <div className="rf-foot-status" aria-live="polite">
          {errors.submit
            ? <span className="rf-foot-error"><CircleAlert size={15} aria-hidden /> {errors.submit}</span>
            : (errors.name || errors.ingredients)
              ? <span className="rf-foot-error"><CircleAlert size={15} aria-hidden /> {errors.name ?? errors.ingredients}</span>
              : dirty && !saving ? <span className="rf-dirty">Nicht gespeichert</span> : null}
        </div>
        {onCancel && <button type="button" className="rf-btn is-quiet rf-foot-cancel" onClick={requestClose}>Abbrechen</button>}
        <button type="submit" className="btn btn-primary rf-foot-save" disabled={saving || subRecipesLoading} title="Auch mit Strg/⌘ + Enter">
          {saving ? busyLabel('Speichert…') : submitLabel}
        </button>
      </footer>
    </form>
  );
};

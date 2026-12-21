import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import { useMealPlan } from '../context/MealPlanContext';
import { useIngredientSuggestions } from '../hooks/useIngredientSuggestions';
import { SAUCE_AMOUNTS, WOK_BASES, WOK_SIZES } from '../constants/wok';
import { compressImage } from '../utils/image';
import { calculateOptimalMultiplier, getPerMealTargets, NUTRITION_LABELS } from '../utils/nutritionColors';
import { formatMinutes } from '../utils/displayFormat';
import type { Ingredient, Meal, NutritionInfo, WokBaseKey, WokResult } from '../types/index.js';
import { IngredientChipInput } from './IngredientChipInput';
import { CreateRecipeModal } from './RecipeManagement';
import { FormattedRecipeText } from './RecipeText';

/** Base grams per portion — the server clamps to the same range. */
const GRAMS_MIN = 10;
const GRAMS_MAX = 400;
/** Input limits of POST /api/wok/generate. */
const MAX_INGREDIENTS = 25;
const MAX_INGREDIENT_LENGTH = 80;
const MAX_WISH_LENGTH = 300;
/** A saved wok's recipe text ends with its breakdown under this heading (added by the server). */
const BREAKDOWN_HEADING = /\n*## Nährwerte pro Portion\n/;
const DEFAULT_BASE: WokBaseKey = 'basmati';

/** The builder's inputs as edited. */
type Draft = {
  sauceId: string | null;
  sauceFactor: number;
  baseKey: WokBaseKey | null;
  gramsText: string;
  ingredients: string[];
  wish: string;
};

const baseInfo = (key: WokBaseKey) => WOK_BASES.find(b => b.key === key);
const defaultGrams = (key: WokBaseKey) => baseInfo(key)?.defaultGrams ?? 75;

function gramsOf(text: string, key: WokBaseKey): number {
  const n = Math.round(Number(text.replace(',', '.')));
  if (!Number.isFinite(n) || n <= 0) return defaultGrams(key);
  return Math.min(GRAMS_MAX, Math.max(GRAMS_MIN, n));
}

/** The selection part of a POST /api/wok/generate body. */
function toSelection(d: Draft) {
  return {
    sauceId: d.sauceId,
    sauceFactor: d.sauceId ? d.sauceFactor : 1,
    base: d.baseKey ? { key: d.baseKey, grams: gramsOf(d.gramsText, d.baseKey) } : null,
    ingredients: d.ingredients.slice(0, MAX_INGREDIENTS).map(s => s.slice(0, MAX_INGREDIENT_LENGTH)),
    wish: d.wish.trim().slice(0, MAX_WISH_LENGTH) || null,
  };
}

function initialDraft(wok: Meal | undefined, ownIds: Set<string>, lastSauceId: string | null): Draft {
  const combo = wok?.wokCombo;
  if (!combo) {
    // A new wok starts with the sauce of the last wok (most people cycle through few sauces).
    return { sauceId: lastSauceId, sauceFactor: 1, baseKey: DEFAULT_BASE, gramsText: String(defaultGrams(DEFAULT_BASE)), ingredients: [], wish: '' };
  }
  const base = combo.base && baseInfo(combo.base.key) ? combo.base : null;
  return {
    // A deleted sauce can't be used any more — the builder says so below the sauce pills.
    sauceId: combo.sauceId && ownIds.has(combo.sauceId) ? combo.sauceId : null,
    sauceFactor: combo.sauceFactor || 1,
    baseKey: base?.key ?? null,
    gramsText: base ? String(base.grams) : '',
    ingredients: [...(combo.ingredients ?? [])],
    wish: combo.wish ?? '',
  };
}

/**
 * The saved wok as a builder result, so „Abwandeln“ can enter it again right away (only a size
 * to pick, no AI call). Per ONE portion like a computed wok; the breakdown is split off the steps.
 */
function resultFromMeal(wok: Meal): WokResult | null {
  if (!wok.nutritionPerServing) return null;
  const servings = wok.defaultServings > 0 ? wok.defaultServings : 1;
  const perPortion = (list: Ingredient[]) => servings === 1 ? list : list.map(i => ({
    ...i,
    amount: i.amount / servings,
    ...(i.amountMax != null ? { amountMax: i.amountMax / servings } : {}),
  }));
  const [steps, breakdown = ''] = (wok.recipeText ?? '').split(BREAKDOWN_HEADING);
  return {
    name: wok.name,
    ingredients: perPortion(wok.ingredients),
    shoppingIngredients: perPortion(wok.shoppingIngredients?.length ? wok.shoppingIngredients : wok.ingredients),
    items: [],
    recipeText: steps.trim(),
    breakdown: breakdown.trim(),
    prepTime: wok.prepTime ?? null,
    totalTime: wok.totalTime ?? null,
    nutritionPerServing: wok.nutritionPerServing,
    tags: wok.tags ?? [],
    combo: wok.wokCombo ?? { sauceId: null, sauceName: null, sauceFactor: 1, base: null, ingredients: [], wish: null },
  };
}

const formatNumber = (n: number, digits = 2) => n.toLocaleString('de-DE', { maximumFractionDigits: digits });

// g/ml as whole numbers (half steps below 10), spoons and pieces with quarters.
function formatAmount(n: number, unit: string): string {
  return formatNumber(n, unit === 'g' || unit === 'ml' ? (n >= 10 ? 0 : 1) : 2);
}

function formatIngredient(i: Ingredient, factor: number): string {
  if (i.unit === 'NB' || i.unit === 'Nach Belieben' || !(i.amount > 0)) return `${i.name} (nach Belieben)`;
  const max = i.amountMax != null && i.amountMax > i.amount ? `–${formatAmount(i.amountMax * factor, i.unit)}` : '';
  return `${formatAmount(i.amount * factor, i.unit)}${max} ${i.unit} ${i.name}`;
}

/** Chip without a trailing amount („Hähnchenbrust 150 g“ → „hähnchenbrust“), for de-duplication. */
const chipKey = (s: string) => s.toLocaleLowerCase('de').replace(/\s+\d[\d.,]*\s*[a-zäöüß.]*$/i, '').trim();

type RecognizeResult = {
  ingredients: string[];
  /** TOTAL visible amounts on the photo (amount/unit null when the model gave none). */
  items?: { name: string; amount: number | null; unit: string | null }[];
  base: WokBaseKey | null;
  baseGrams?: number | null;
};

/** Per-portion chip amount: grams to 5 g (≥ 5), pieces/cloves to 0.5 (≥ 0.5), German comma. */
function formatChipAmount(amount: number, unit: string): string {
  const step = unit === 'g' ? 5 : 0.5;
  const rounded = Math.max(step, Math.round(amount / step) * step);
  return rounded.toLocaleString('de-DE', { maximumFractionDigits: 1 });
}

/** A typed/pasted „Hähnchen 150 g, Brokkoli; Paprika“ becomes three chips („1,5 kg“ stays one). */
function splitChips(list: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of list.flatMap(s => s.split(/\s*[;,](?!\d)\s*/))) {
    const chip = part.trim();
    const key = chip.toLocaleLowerCase('de');
    if (!chip || seen.has(key)) continue;
    seen.add(key);
    out.push(chip);
  }
  return out;
}

/** Add recognised ingredients to the chips — not again if a chip already names them. */
function mergeChips(current: string[], found: string[]): string[] {
  const seen = new Set(current.map(chipKey));
  const added: string[] = [];
  for (const raw of found) {
    const name = raw.trim();
    const key = chipKey(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    added.push(name);
  }
  return [...current, ...added];
}

/**
 * 🥢 Wok builder — body of the wok window. Sauce, base and ingredients → ONE AI call computes
 * the wok for one portion (amounts, steps with frying order and times, nutrition); corrections
 * refine it, a photo of the ingredients turns into chips first. Saving stores it as a normal
 * recipe (category 'wok', hidden from the recipe views) and enters persons × size portions.
 * With `initialWok` („Abwandeln“) the selection is prefilled and the saved wok shown as the
 * result, so it can be entered again without an AI call.
 */
export function WokComposer({ date, persons, initialWok, usageCount, onSaved, onCancel, onRemoved }: {
  /** Plan date of the slot — the 🎯 size uses that day's targets. */
  date: string;
  /** People eating that day. */
  persons: number;
  /** „Abwandeln“: start from this wok. */
  initialWok?: Meal;
  /** How many plan slots use `initialWok` — only shown in the delete confirmation. */
  usageCount?: number;
  /** `servings` = persons × size, rounded to 0.01. */
  onSaved: (meal: Meal, servings: number) => void;
  onCancel: () => void;
  /** `initialWok` was deleted. */
  onRemoved?: () => void;
}) {
  const { ownRecipes, woks, saveWok, updateMeal, deleteMeal, setMealHidden, targetsForDate, mealsPerDay } = useMealPlan();
  const [initial] = useState(() => {
    const sauceIds = new Set(ownRecipes.filter(m => m.category === 'wok_sauce').map(m => m.id));
    const lastSauceId = woks.map(w => w.wokCombo?.sauceId).find(id => !!id && sauceIds.has(id)) ?? null;
    const draft = initialDraft(initialWok, new Set(ownRecipes.map(m => m.id)), lastSauceId);
    const result = initialWok ? resultFromMeal(initialWok) : null;
    return { draft, result, key: result ? JSON.stringify(toSelection(draft)) : null };
  });
  const [sauceId, setSauceId] = useState(initial.draft.sauceId);
  const [sauceFactor, setSauceFactor] = useState(initial.draft.sauceFactor);
  const [baseKey, setBaseKey] = useState(initial.draft.baseKey);
  const [gramsText, setGramsText] = useState(initial.draft.gramsText);
  // A photo may suggest the base, but never over the user's own choice (or the wok's).
  // A ref, not state: the photo handler checks it after its await, when a closed-over state value
  // would miss a base the user picked meanwhile.
  const baseTouched = useRef(!!initialWok?.wokCombo);
  const [ingredients, setIngredients] = useState(initial.draft.ingredients);
  const [wish, setWish] = useState(initial.draft.wish);
  const [result, setResult] = useState<WokResult | null>(initial.result);
  // The result is the saved wok itself (Abwandeln, nothing recomputed) → „Eintragen“.
  const [resultFromWok, setResultFromWok] = useState(initial.result !== null);
  // Selection the result was computed from; another current one means „Neu berechnen“.
  const [resultKey, setResultKey] = useState(initial.key);
  const [corrections, setCorrections] = useState<string[]>([]);
  const [correction, setCorrection] = useState('');
  const [size, setSize] = useState(1);
  const [loading, setLoading] = useState<null | 'generate' | 'refine' | 'photo'>(null);
  const [saving, setSaving] = useState<null | 'save' | 'delete' | 'hide'>(null);
  const [error, setError] = useState<string | null>(null);
  const [showCreateSauce, setShowCreateSauce] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const scrollToResult = useRef(false);

  const suggestions = useIngredientSuggestions(ownRecipes, false);
  // The selected sauce stays listed even if its category was changed since.
  const sauces = useMemo(
    () => ownRecipes
      .filter(m => m.category === 'wok_sauce' || m.id === sauceId)
      .sort((a, b) => a.name.localeCompare(b.name, 'de')),
    [ownRecipes, sauceId],
  );
  const liveWok = initialWok ? ownRecipes.find(m => m.id === initialWok.id) : undefined;
  const combo = initialWok?.wokCombo;
  const missingSauce = combo?.sauceId && !ownRecipes.some(m => m.id === combo.sauceId) ? (combo.sauceName ?? '') : null;

  const selection = toSelection({ sauceId, sauceFactor, baseKey, gramsText, ingredients, wish });
  const selectionKey = JSON.stringify(selection);
  const stale = !!result && resultKey !== selectionKey;
  const base = baseKey ? baseInfo(baseKey) : undefined;
  const busy = !!loading || !!saving;
  const canGenerate = !busy && (sauceId !== null || ingredients.length > 0);

  // A new result scrolls into view — on the phone it lands below the form. Only the window's own
  // scroll area moves; scrollIntoView may also shift the page behind the modal (iOS).
  useEffect(() => {
    if (!scrollToResult.current || !result) return;
    scrollToResult.current = false;
    const el = resultRef.current;
    const scroller = el?.closest('.quick-meal-scroll');
    if (!el) return;
    if (!scroller) { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    scroller.scrollBy({ top: el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 8, behavior: 'smooth' });
  }, [result]);

  // 🎯 Size that fits the day's per-meal targets best (same rule as recipes), 0.5–2× in 0.05 steps.
  const optimalSize = useMemo(() => {
    if (!result) return null;
    const m = calculateOptimalMultiplier(result.nutritionPerServing, getPerMealTargets(targetsForDate(date), mealsPerDay));
    return Math.min(2, Math.max(0.5, Math.round(m * 20) / 20));
  }, [result, targetsForDate, date, mealsPerDay]);
  const isOptimal = (s: number) => optimalSize !== null && Math.abs(s - optimalSize) <= 0.05;
  const servings = Math.round(persons * size * 100) / 100;

  const selectBase = (key: WokBaseKey | null) => {
    baseTouched.current = true;
    if (key === baseKey) return;
    setBaseKey(key);
    // A different base starts at its typical portion.
    if (key) setGramsText(String(defaultGrams(key)));
  };

  // Paid AI call — single-fire: every trigger is disabled while one runs. Corrections send the
  // previous result along (stateless multi-turn); without them it is a fresh computation.
  const runGenerate = async (nextCorrections: string[]) => {
    if (busy) return;
    const refine = nextCorrections.length > 0 && !!result && !resultFromWok;
    setLoading(refine ? 'refine' : 'generate');
    setError(null);
    try {
      const next = await api.post<WokResult>('/api/wok/generate', {
        ...selection,
        previous: refine ? result : null,
        corrections: refine ? nextCorrections : null,
      });
      scrollToResult.current = true;
      setResult(next);
      setResultFromWok(false);
      // A correction may have changed the base grams or sauce amount (server echoes them in
      // combo) — take them over so the selection matches the result and nothing looks stale.
      const nextFactor = sauceId ? next.combo?.sauceFactor ?? sauceFactor : sauceFactor;
      const nextGrams = baseKey && next.combo?.base?.key === baseKey ? String(next.combo.base.grams) : gramsText;
      setSauceFactor(nextFactor);
      setGramsText(nextGrams);
      setResultKey(JSON.stringify(toSelection({ sauceId, sauceFactor: nextFactor, baseKey, gramsText: nextGrams, ingredients, wish })));
      setCorrections(refine ? nextCorrections : []);
      setCorrection('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Wok konnte nicht berechnet werden');
    } finally {
      setLoading(null);
    }
  };

  const handlePhoto = async (file: File | undefined) => {
    if (!file || busy) return;
    setLoading('photo');
    setError(null);
    try {
      const form = new FormData();
      form.append('photo', await compressImage(file, 1600, 0.85));
      const found = await api.upload<RecognizeResult>('/api/wok/recognize', form);
      // The photo shows what goes into the whole wok — chips are per portion, so divide by persons.
      const share = Math.max(1, persons);
      const names = (found.items ?? found.ingredients.map(name => ({ name, amount: null, unit: null })))
        .map(it => (it.amount && it.unit ? `${it.name} ${formatChipAmount(it.amount / share, it.unit)} ${it.unit}` : it.name));
      setIngredients(prev => mergeChips(prev, names));
      if (found.base && baseInfo(found.base) && !baseTouched.current) {
        setBaseKey(found.base);
        setGramsText(String(found.baseGrams
          ? Math.min(GRAMS_MAX, Math.max(GRAMS_MIN, Math.round(found.baseGrams / share / 5) * 5))
          : defaultGrams(found.base)));
      }
      if (names.length === 0 && !found.base) setError('Auf dem Foto wurden keine Zutaten erkannt.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Foto konnte nicht ausgewertet werden');
    } finally {
      setLoading(null);
    }
  };

  const handleSave = async () => {
    if (!result || busy) return;
    const name = result.name.trim() || 'Wok';
    setSaving('save');
    setError(null);
    try {
      if (resultFromWok && initialWok) {
        // The unchanged wok is just entered again. A new name renames it — without sending the
        // ingredients, so its nutrition is kept (no re-estimate).
        const wok = liveWok ?? initialWok;
        if (name !== wok.name) await updateMeal(wok.id, { name });
        onSaved(wok, servings);
        return;
      }
      const meal = await saveWok({
        name,
        ingredients: result.ingredients,
        shoppingIngredients: result.shoppingIngredients,
        recipeText: result.recipeText,
        breakdown: result.breakdown || undefined,
        prepTime: result.prepTime ?? undefined,
        totalTime: result.totalTime ?? undefined,
        nutritionPerServing: result.nutritionPerServing,
        tags: result.tags,
        wokCombo: result.combo,
      });
      onSaved(meal, servings);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Speichern fehlgeschlagen');
      setSaving(null);
    }
  };

  const handleDelete = async () => {
    if (!liveWok || busy) return;
    const where = usageCount
      ? `Er ist ${usageCount}× im Plan eingetragen – diese Einträge verschwinden mit.`
      : 'Falls er im Plan eingetragen ist, verschwinden diese Einträge mit.';
    if (!confirm(`„${liveWok.name}“ löschen?\n${where}`)) return;
    setSaving('delete');
    setError(null);
    try {
      await deleteMeal(liveWok.id);
      (onRemoved ?? onCancel)();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Löschen fehlgeschlagen');
      setSaving(null);
    }
  };

  const handleToggleHidden = async () => {
    if (!liveWok || busy) return;
    setSaving('hide');
    setError(null);
    try {
      await setMealHidden(liveWok.id, !liveWok.hiddenFromRecipes);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ändern fehlgeschlagen');
    } finally {
      setSaving(null);
    }
  };

  const n = result?.nutritionPerServing;
  const at = (key: keyof NutritionInfo) => Math.round((n?.[key] ?? 0) * size);
  const errorBox = error ? <div className="quick-meal-error">{error}</div> : null;
  const showFooter = !!result || !!liveWok;

  return (
    <>
      <section className="wok-section">
        <div className="wok-section-title">1 · Sauce</div>
        {sauces.length === 0 ? (
          <div className="wok-empty">
            <span className="wok-hint">Noch keine Woksaucen. Woksaucen werden beim Rezept-Import automatisch erkannt (Link, Foto oder Text).</span>
            <button type="button" className="btn btn-muted btn-sm" onClick={() => setShowCreateSauce(true)}>＋ Woksauce anlegen</button>
          </div>
        ) : (
          <div className="wok-pills">
            {sauces.map(s => (
              <button key={s.id} type="button" aria-pressed={sauceId === s.id}
                className={`pill ${sauceId === s.id ? 'pill-active' : ''}`} onClick={() => setSauceId(s.id)}>
                {s.name}
                {s.nutritionPerServing && <small className="wok-pill-meta">{Math.round(s.nutritionPerServing.kcal)} kcal</small>}
              </button>
            ))}
            <button type="button" aria-pressed={sauceId === null}
              className={`pill ${sauceId === null ? 'pill-active' : ''}`} onClick={() => setSauceId(null)}>
              Ohne Sauce
            </button>
            <button type="button" className="pill wok-pill-add" onClick={() => setShowCreateSauce(true)}
              title="Neue Woksauce anlegen – per Link, Foto, Text oder KI">
              ＋ Woksauce
            </button>
          </div>
        )}
        {missingSauce !== null && sauceId === null && (
          <div className="wok-hint">{missingSauce ? `Sauce „${missingSauce}“ gibt es nicht mehr.` : 'Die Sauce gibt es nicht mehr.'}</div>
        )}
        {sauceId && (
          <div className="wok-sauce-amount">
            <div className="training-seg wok-seg" role="radiogroup" aria-label="Saucenmenge">
              {SAUCE_AMOUNTS.map(a => (
                <button key={a.value} type="button" role="radio" aria-checked={sauceFactor === a.value}
                  className={sauceFactor === a.value ? 'is-active' : ''} onClick={() => setSauceFactor(a.value)}>
                  {a.label}
                </button>
              ))}
            </div>
            <span className="wok-hint">Saucenportionen pro Wok-Portion</span>
          </div>
        )}
      </section>

      <section className="wok-section">
        <div className="wok-section-title">2 · Beilage</div>
        <div className="wok-pills">
          {WOK_BASES.map(b => (
            <button key={b.key} type="button" aria-pressed={baseKey === b.key} title={b.label}
              className={`pill ${baseKey === b.key ? 'pill-active' : ''}`} onClick={() => selectBase(b.key)}>
              {b.short}
            </button>
          ))}
          <button type="button" aria-pressed={baseKey === null}
            className={`pill ${baseKey === null ? 'pill-active' : ''}`} onClick={() => selectBase(null)}>
            Ohne
          </button>
        </div>
        {base && baseKey && (
          <label className="wok-grams">
            <input className="input" type="number" inputMode="numeric" min={GRAMS_MIN} max={GRAMS_MAX} step={5}
              value={gramsText} aria-label={`${base.label} in Gramm pro Portion`}
              onChange={e => setGramsText(e.target.value)}
              onBlur={() => setGramsText(String(gramsOf(gramsText, baseKey)))} />
            <span>g {base.note}</span>
            <span className="wok-hint">pro Portion</span>
          </label>
        )}
      </section>

      <section className="wok-section">
        <div className="wok-section-head">
          <div className="wok-section-title">3 · Zutaten</div>
          <button type="button" className="btn btn-muted btn-sm" onClick={() => fileRef.current?.click()} disabled={busy}
            title="Zutaten fotografieren (Arbeitsfläche, Kühlschrank, Einkauf) – die KI macht Chips daraus">
            {loading === 'photo' ? 'Erkenne Zutaten…' : '📷 Foto'}
          </button>
          <input ref={fileRef} type="file" accept="image/*" hidden
            onChange={e => { handlePhoto(e.target.files?.[0]); e.target.value = ''; }} />
        </div>
        <IngredientChipInput
          label="Zutaten"
          icon="🥕"
          items={ingredients}
          suggestions={suggestions}
          placeholder="z.B. Hähnchen 150 g, Brokkoli …"
          onChange={next => setIngredients(splitChips(next))}
          commitOnBlur
          hideLabel
        />
        <div className="wok-hint wok-ingredients-hint">
          Mengen optional und pro Portion, z.B. „Hähnchen 150 g“ – sonst wählt die KI eine typische Portion.
        </div>
        <label className="wok-field">
          <span className="quick-meal-label">Wunsch (optional)</span>
          <input className="input" value={wish} maxLength={MAX_WISH_LENGTH} enterKeyHint="done"
            onChange={e => setWish(e.target.value)} placeholder="z.B. scharf, mit Ei, extra knusprig" />
        </label>
      </section>

      <button type="button" className={`btn ${result && !stale ? 'btn-muted' : 'btn-primary'} wok-generate`}
        onClick={() => runGenerate([])} disabled={!canGenerate}>
        {loading === 'generate' ? 'Berechne Wok… (ca. 15 s)' : result ? 'Neu berechnen' : '🔥 Wok berechnen'}
      </button>
      {stale && <div className="wok-hint wok-stale">Auswahl geändert – „Neu berechnen“ übernimmt sie.</div>}
      {!showFooter && errorBox}

      {result && n && (
        <div className="wok-result" ref={resultRef}>
          <label className="wok-field">
            <span className="quick-meal-label">Name</span>
            <input className="input" value={result.name} maxLength={200}
              onChange={e => setResult({ ...result, name: e.target.value })} />
          </label>

          <div className="wok-field">
            <span className="quick-meal-label">Portionsgröße</span>
            <div className="wok-pills">
              {WOK_SIZES.map(s => (
                <button key={s} type="button" aria-pressed={size === s}
                  className={`pill ${size === s ? 'pill-active' : ''}`} onClick={() => setSize(s)}
                  title={isOptimal(s) ? 'Passt am besten zu deinen Tageszielen' : undefined}>
                  {isOptimal(s) ? '🎯 ' : ''}{formatNumber(s)}×
                </button>
              ))}
              {optimalSize !== null && !WOK_SIZES.some(isOptimal) && (
                <button type="button" aria-pressed={size === optimalSize}
                  className={`pill ${size === optimalSize ? 'pill-active' : ''}`} onClick={() => setSize(optimalSize)}
                  title="Passt am besten zu deinen Tageszielen">
                  🎯 {formatNumber(optimalSize)}×
                </button>
              )}
              {/* A 🎯 size of an earlier result stays visible while it is selected. */}
              {!WOK_SIZES.includes(size) && size !== optimalSize && (
                <span className="pill pill-active" aria-current="true">{formatNumber(size)}×</span>
              )}
            </div>
          </div>

          <div className="wok-macros">
            <div><strong>{at('kcal')} kcal</strong> · {at('protein')} g Protein · {at('carbs')} g KH · {at('fat')} g Fett</div>
            <div className="wok-macros-sub">{NUTRITION_LABELS.fiber} {at('fiber')} g · {NUTRITION_LABELS.sugar} {at('sugar')} g</div>
            <div className="wok-hint">
              pro Person · wird für {persons} {persons === 1 ? 'Person' : 'Personen'} eingetragen
              {servings !== persons ? ` (${formatNumber(servings, 1)} Portionen)` : ''}
            </div>
          </div>

          <details className="wok-details">
            <summary>Zutaten (pro Person)</summary>
            <ul className="wok-ingredient-list">
              {result.ingredients.map((ing, i) => <li key={i}>{formatIngredient(ing, size)}</li>)}
            </ul>
          </details>

          {result.recipeText && (
            <details className="wok-details" open>
              <summary>Zubereitung{result.totalTime ? ` · ⏱ ${formatMinutes(result.totalTime)}` : ''}</summary>
              <FormattedRecipeText text={result.recipeText} ingredients={result.ingredients} recipe={{ id: 'wok', name: result.name || 'Wok' }} />
            </details>
          )}

          {result.breakdown && (
            <details className="wok-details">
              <summary>Aufschlüsselung (1 Portion)</summary>
              <div className="wok-breakdown">{result.breakdown}</div>
            </details>
          )}

          {resultFromWok ? (
            <div className="wok-hint">Zum Anpassen oben etwas ändern (z.B. den Wunsch) und neu berechnen.</div>
          ) : (
            <>
              {corrections.length > 0 && (
                <ul className="quick-meal-corrections">
                  {corrections.map((c, i) => <li key={i}>{c}</li>)}
                </ul>
              )}
              <div className="quick-meal-refine">
                <input
                  className="input"
                  value={correction}
                  maxLength={300}
                  enterKeyHint="send"
                  onChange={e => setCorrection(e.target.value)}
                  disabled={stale}
                  onKeyDown={e => { if (e.key === 'Enter' && correction.trim() && !busy && !stale) runGenerate([...corrections, correction.trim()]); }}
                  placeholder={stale ? 'Erst neu berechnen, dann korrigieren' : 'Korrektur, z.B. „weniger Öl“ oder „mehr Gemüse“'}
                />
                <button type="button" className="btn btn-muted" disabled={!correction.trim() || busy || stale}
                  onClick={() => runGenerate([...corrections, correction.trim()])}>
                  {loading === 'refine' ? 'Passe an…' : 'Anpassen'}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {showFooter && (
        <div className="quick-meal-footer wok-footer">
          {errorBox}
          {liveWok && (
            <div className="quick-meal-footer-secondary">
              <button type="button" className="btn-ghost btn-sm quick-meal-delete" onClick={handleDelete} disabled={busy}>
                {saving === 'delete' ? 'Lösche…' : 'Löschen'}
              </button>
              <button type="button" className="btn-ghost btn-sm" onClick={handleToggleHidden} disabled={busy}
                title={liveWok.hiddenFromRecipes
                  ? 'Auch in der Rezeptliste führen – hier bleibt er trotzdem'
                  : 'Wieder nur hier und im Plan zeigen, nicht in der Rezeptliste'}>
                {saving === 'hide' ? '…' : liveWok.hiddenFromRecipes ? 'In Rezepte übernehmen' : 'Aus Rezepten ausblenden'}
              </button>
            </div>
          )}
          <button type="button" className="btn btn-muted" onClick={onCancel}>Abbrechen</button>
          <button type="button" className="btn btn-primary" onClick={handleSave}
            disabled={!result || busy || !(result.nutritionPerServing.kcal > 0)}>
            {saving === 'save' ? 'Speichere…' : resultFromWok ? 'Eintragen' : 'Speichern & eintragen'}
          </button>
        </div>
      )}

      {showCreateSauce && (
        <CreateRecipeModal
          defaultCategory="wok_sauce"
          onClose={() => setShowCreateSauce(false)}
          // The new sauce is what the user wants in this wok.
          onCreated={m => { if (m.category === 'wok_sauce') setSauceId(m.id); }}
        />
      )}
    </>
  );
}

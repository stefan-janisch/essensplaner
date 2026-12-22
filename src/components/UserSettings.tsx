import { useState } from 'react';
import { ArrowUpDown, Bookmark, Calculator, CalendarDays, ChevronRight, LogOut, Mail, NotebookPen, SlidersHorizontal, Sparkles, Utensils } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useMealPlan } from '../context/MealPlanContext';
import { api } from '../api/client.js';
import { DEFAULT_NUTRITION_TARGETS } from '../types/index.js';
import type { NutritionTargets } from '../types/index.js';
import { SORT_OPTIONS } from '../utils/mealFilters';
import type { SortBy } from '../utils/mealFilters';
import { BrowserImportSetup } from './BrowserImportSetup';
import { CoffeeSettings } from './CoffeeChip';
import { MacroBar, NumberField, SettingFold, SettingRow, SettingsGroup } from './SettingsParts';
import { Stepper } from './Stepper';

/** Row that appears only while recipes miss their estimate. */
function NutritionBackfill() {
  const { state } = useMealPlan();
  const [progress, setProgress] = useState<{ done: number; total: number; current: string } | null>(null);

  // Recipes estimated before portion weights existed only need the (cheaper) weight call —
  // the endpoint keeps the cached nutrition and just fills in what is missing.
  const missing = state.meals.filter(m => m.ingredients?.length > 0 && (!m.nutritionPerServing || !m.portionWeight));
  if (missing.length === 0) return null;

  const run = async () => {
    for (const [i, meal] of missing.entries()) {
      setProgress({ done: i, total: missing.length, current: meal.name });
      // One that fails stays in the list for the next time.
      await api.post('/api/estimate-nutrition', { mealId: meal.id }).catch(() => {});
    }
    window.location.reload();
  };

  return (
    <SettingRow icon={Sparkles} label={`${missing.length} ${missing.length === 1 ? 'Rezept' : 'Rezepte'} ohne Nährwerte`}
      detail={progress ? `${progress.done} von ${progress.total}, gerade: ${progress.current}` : 'Die KI schätzt Nährwerte und Portionsgewicht'}>
      {progress
        ? <progress max={progress.total} value={progress.done} aria-label="Fortschritt" />
        : <button type="button" className="btn btn-outline" onClick={run}>Schätzen</button>}
    </SettingRow>
  );
}

const TARGET_FIELDS: { key: keyof NutritionTargets; label: string; unit: string }[] = [
  { key: 'kcal', label: 'Kalorien', unit: 'kcal' },
  { key: 'protein', label: 'Protein', unit: 'g' },
  { key: 'carbs', label: 'Kohlenhydrate', unit: 'g' },
  { key: 'fat', label: 'Fett', unit: 'g' },
  { key: 'fiber', label: 'Ballaststoffe', unit: 'g' },
  { key: 'sugar', label: 'Zugesetzter Zucker, höchstens', unit: 'g' },
];

/** Without a nutrition profile the same targets count every day. */
function ManualTargets() {
  const { nutritionTargets, setNutritionTargets } = useMealPlan();
  const [open, setOpen] = useState(false);
  const targets = { ...DEFAULT_NUTRITION_TARGETS, ...nutritionTargets };
  const isDefault = TARGET_FIELDS.every(({ key }) => targets[key] === DEFAULT_NUTRITION_TARGETS[key]);
  return (
    <SettingFold icon={SlidersHorizontal} label="Feste Ziele" detail="Gelten für jeden Tag gleich" open={open} onToggle={() => setOpen(o => !o)}>
      <div className="set-fields">
        {TARGET_FIELDS.map(({ key, label, unit }) => (
          <NumberField key={key} label={label} unit={unit} min={0} max={20000} value={targets[key]} commitOnBlur
            onChange={n => setNutritionTargets({ ...targets, [key]: Math.round(n) })} />
        ))}
      </div>
      {!isDefault && <button type="button" className="link-btn" onClick={() => setNutritionTargets({ ...DEFAULT_NUTRITION_TARGETS })}>Auf die DGE-Empfehlung zurücksetzen</button>}
    </SettingFold>
  );
}

/** Settings (#einstellungen). Every change is saved at once, there is no save button. */
export function UserSettings({ onOpenCalculator }: { onOpenCalculator: () => void }) {
  const { user, logout } = useAuth();
  const { defaultServings, setDefaultServings, mealsPerDay, setMealsPerDay, nutritionLogEnabled, setNutritionLogEnabled, defaultRecipeSort, setDefaultRecipeSort, nutritionProfile, todayTargets } = useMealPlan();
  const [importOpen, setImportOpen] = useState(false);

  return (
    <main className="set-page">
      <div className="set-head"><h2 className="page-title">Einstellungen</h2></div>
      <div className="set-columns">
        <div>
          <section className="set-group">
            <div className="set-card">
              <button type="button" className="target-main" onClick={onOpenCalculator}>
                <span className="target-caption">{nutritionProfile ? 'Dein Ziel heute' : 'Dein Ziel am Tag'} <ChevronRight size={20} aria-hidden /></span>
                <span className="target-kcal">{todayTargets.kcal.toLocaleString('de-DE')} <small>kcal</small></span>
                <MacroBar protein={todayTargets.protein} carbs={todayTargets.carbs} fat={todayTargets.fat} />
              </button>
              {!nutritionProfile && (
                <>
                  <SettingRow icon={Calculator} label="Ziel berechnen lassen" detail="Aus Körperdaten, Training und Apple Health, für jeden Tag passend" link onClick={onOpenCalculator} />
                  <ManualTargets />
                </>
              )}
            </div>
          </section>
          <SettingsGroup title="Essen und Planen">
            <SettingRow icon={Utensils} label="Portionen" detail="Für Pläne ohne eigene Personenzahl">
              <Stepper label="Portionen" value={defaultServings} max={50} onChange={n => setDefaultServings(Math.max(1, Math.round(n)))} />
            </SettingRow>
            <SettingRow icon={CalendarDays} label="Mahlzeiten am Tag">
              <Stepper label="Mahlzeiten am Tag" value={mealsPerDay} max={10} onChange={n => setMealsPerDay(Math.max(1, Math.round(n)))} />
            </SettingRow>
            <SettingRow icon={NotebookPen} label="Nährwerte mitschreiben" detail="Grundlage für den Monatsbericht">
              <input type="checkbox" role="switch" className="switch" aria-label="Nährwerte mitschreiben" checked={nutritionLogEnabled} onChange={e => setNutritionLogEnabled(e.target.checked)} />
            </SettingRow>
          </SettingsGroup>
        </div>
        <div>
          <CoffeeSettings />
          <SettingsGroup title="Rezepte">
            <SettingRow icon={ArrowUpDown} label="Sortierung">
              <select className="input" aria-label="Sortierung" value={defaultRecipeSort} onChange={e => setDefaultRecipeSort(e.target.value as SortBy)}>
                {SORT_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </SettingRow>
            <NutritionBackfill />
            <SettingFold icon={Bookmark} label="Rezepte aus dem Browser" detail="Lesezeichen für Seiten mit Login oder Abo" open={importOpen} onToggle={() => setImportOpen(o => !o)}>
              <BrowserImportSetup />
            </SettingFold>
          </SettingsGroup>
          <SettingsGroup title="Konto">
            <SettingRow icon={Mail} label={user?.email ?? ''} detail="Angemeldet" />
            <SettingRow icon={LogOut} label="Abmelden" onClick={logout} />
          </SettingsGroup>
        </div>
      </div>
    </main>
  );
}

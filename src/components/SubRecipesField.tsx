import { useMemo, useState } from 'react';
import { Plus, Puzzle, X } from 'lucide-react';
import type { Meal } from '../types/index.js';
import { initialLinkServings, isLinked } from '../utils/subRecipes';
import type { SubRecipeRow } from '../utils/subRecipes';

const isUrl = (text: string) => /^https?:\/\/\S+$/i.test(text.trim());

/** One input for both: search the own recipes, or paste a link to import. */
function RecipePicker({ recipes, initialQuery = '', disabled, onPick, onUrl }: {
  recipes: Meal[];
  initialQuery?: string;
  disabled?: boolean;
  onPick: (meal: Meal) => void;
  onUrl: (url: string) => void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [open, setOpen] = useState(false);
  const url = isUrl(query);
  const matches = useMemo(() => {
    const words = query.toLowerCase().split(/[\s-]+/).filter(w => w.length > 1);
    if (!open || url || words.length === 0) return [];
    return recipes
      .map(meal => ({ meal, hits: words.filter(w => meal.name.toLowerCase().includes(w)).length }))
      .filter(m => m.hits > 0)
      .sort((a, b) => b.hits - a.hits || a.meal.name.localeCompare(b.meal.name))
      .slice(0, 8)
      .map(m => m.meal);
  }, [query, open, url, recipes]);

  return (
    <div className="sub-recipe-picker">
      <input
        className="input"
        type="text"
        value={query}
        disabled={disabled}
        placeholder="Eigenes Rezept suchen oder Link einfügen…"
        aria-label="Eigenes Rezept suchen oder Link einfügen"
        onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 200)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault(); // never submits the recipe form
          if (url) onUrl(query.trim());
          else if (matches[0]) onPick(matches[0]);
        }}
      />
      {url && <button type="button" className="rf-btn is-ai is-solid" disabled={disabled} onClick={() => onUrl(query.trim())}>Importieren</button>}
      {matches.length > 0 && (
        <ul className="sub-recipe-suggestions">
          {matches.map(meal => (
            <li key={meal.id}>
              <button type="button" onMouseDown={(e) => { e.preventDefault(); setOpen(false); onPick(meal); }}>{meal.name}</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** „🧩 Verlinkte Rezepte“ of the recipe form: recipes that go into this one, with their portions. */
export function SubRecipesField({ rows, recipes, dishServings, disabled, onChange, onImport }: {
  rows: SubRecipeRow[];
  /** Own recipes that can be linked (without the edited one). */
  recipes: Meal[];
  dishServings: number;
  disabled?: boolean;
  onChange: (update: (rows: SubRecipeRow[]) => SubRecipeRow[]) => void;
  /** Imports the page as a new recipe and links it in this row. */
  onImport: (row: SubRecipeRow, url: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const patch = (key: string, change: Partial<SubRecipeRow>) => onChange(list => list.map(r => (r.key === key ? { ...r, ...change } : r)));
  const remove = (key: string) => onChange(list => list.filter(r => r.key !== key));
  const available = recipes.filter(m => !rows.some(r => r.mealId === m.id));
  const linkOwn = (row: SubRecipeRow, meal: Meal): SubRecipeRow => ({
    ...row, mealId: meal.id, name: meal.name, error: undefined,
    servings: initialLinkServings(meal.defaultServings, dishServings, row.sourceLine),
  });
  const newRow = (): SubRecipeRow => ({ key: `new-${Date.now()}`, name: '', servings: dishServings || 1 });

  return (
    <div className="sub-recipes">
      <div className="sub-recipes-head">
        <Puzzle size={16} aria-hidden />
        <span className="sub-recipes-title">Verlinkte Rezepte</span>
      </div>
      <p className="recipe-engine-hint">
        Eigene Rezepte, die in dieses gehören (Grundteig, Sauce, mariniertes Fleisch …). Einkaufsliste und Nährwerte zählen sie mit.
      </p>
      {rows.map(row => {
        const measured = row.sourceLine && !/^\s*1\s/.test(row.sourceLine) ? row.sourceLine : null;
        return (
          <div key={row.key} className={`sub-recipe-row${isLinked(row) ? '' : ' is-open'}`}>
            <div className="sub-recipe-head">
              {isLinked(row) && (
                <>
                  <input className="input" type="number" min="0.1" step="any" value={row.servings || ''} aria-label={`Portionen ${row.name}`}
                    onChange={(e) => patch(row.key, { servings: parseFloat(e.target.value) || 0 })} />
                  <span>{row.servings === 1 ? 'Portion' : 'Portionen'}</span>
                </>
              )}
              <strong>{row.name || 'Rezept'}</strong>
              {row.draft && <span className="sub-recipe-badge">neu · wird mitgespeichert</span>}
              {row.loading && <span className="sub-recipe-loading"><span className="rf-spinner" aria-hidden /> Wird importiert…</span>}
              <button type="button" className="rf-icon-btn is-danger" onClick={() => remove(row.key)}
                title={isLinked(row) ? 'Verlinkung entfernen' : 'Nicht verlinken'} aria-label={`${row.name} entfernen`}><X size={16} aria-hidden /></button>
            </div>
            {!isLinked(row) && !row.loading && (
              <>
                <p className="recipe-engine-hint">
                  {row.error ? `Import nicht möglich: ${row.error}. ` : ''}
                  {row.url ? 'Die Quelle hat dafür ein eigenes Rezept.' : 'Die Quelle verweist dafür auf ein anderes Rezept.'}
                  {row.url && !row.error && (
                    <button type="button" className="rf-btn is-ai" disabled={disabled} onClick={() => onImport(row, row.url!)}>Importieren und verlinken</button>
                  )}
                </p>
                <RecipePicker recipes={available} initialQuery={row.name} disabled={disabled}
                  onPick={(meal) => patch(row.key, linkOwn(row, meal))} onUrl={(url) => onImport(row, url)} />
              </>
            )}
            {isLinked(row) && measured && (
              <p className="recipe-engine-hint">
                Laut Quelle: „{measured}“ – Portionen bitte prüfen.{!row.lineRemoved && ' Die Zutat steht noch in der Zutatenliste und zählt sonst doppelt.'}
              </p>
            )}
          </div>
        );
      })}
      {adding ? (
        <RecipePicker recipes={available} disabled={disabled}
          onPick={(meal) => { onChange(list => [...list, linkOwn(newRow(), meal)]); setAdding(false); }}
          onUrl={(url) => { const row = { ...newRow(), name: 'Rezept' }; onChange(list => [...list, row]); setAdding(false); onImport(row, url); }} />
      ) : (
        <button type="button" className="rf-add-btn" onClick={() => setAdding(true)}><Plus size={16} aria-hidden /> Rezept verlinken</button>
      )}
    </div>
  );
}

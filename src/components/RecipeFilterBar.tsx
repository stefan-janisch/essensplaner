import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Heart, Search, SlidersHorizontal, X } from 'lucide-react';
import { PREP_TIMES, PROTEIN_STEPS, RATING_CHOICES, TOTAL_TIMES } from '../hooks/useRecipeFilters';
import type { FilterChoice, RecipeFilterState } from '../hooks/useRecipeFilters';
import { ModalPortal } from './Modal';

/** Search field of a recipe list. */
export function RecipeSearch({ state, count }: { state: RecipeFilterState; count: number }) {
  return (
    <div className="search-field">
      <Search size={18} aria-hidden />
      <input type="search" value={state.search} onChange={e => state.setSearch(e.target.value)}
        placeholder={count === 0 ? 'Rezepte durchsuchen' : `${count} ${count === 1 ? 'Rezept' : 'Rezepte'} durchsuchen`} aria-label="Rezepte durchsuchen" enterKeyHint="search" />
      {state.search && <button type="button" onClick={() => state.setSearch('')} aria-label="Suche löschen"><X size={16} aria-hidden /></button>}
    </div>
  );
}

/** Filter button with the number of active filters; opens the sheet. */
export function FilterButton({ state, resultCount, compact = false, children }: {
  state: RecipeFilterState;
  /** Recipes currently listed — the sheet's button names it. */
  resultCount: number;
  compact?: boolean;
  /** Extra sections at the top of the sheet, e.g. the sorting. */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const n = state.active.length;
  return (
    <>
      <button type="button" className={`${compact ? 'icon-btn is-outlined' : 'btn btn-outline'} filter-btn${n ? ' has-filters' : ''}`} aria-haspopup="dialog" aria-expanded={open}
        aria-label={n ? `Filter, ${n} aktiv` : 'Filter'} title="Filter" onClick={() => setOpen(true)}>
        <SlidersHorizontal size={18} aria-hidden />
        {!compact && 'Filter'}
        {n > 0 && <span className="filter-count" aria-hidden>{n}</span>}
      </button>
      {open && <FilterSheet state={state} resultCount={resultCount} onClose={() => setOpen(false)}>{children}</FilterSheet>}
    </>
  );
}

/** What is filtered right now: each filter is a chip that a tap removes. */
export function ActiveFilters({ state }: { state: RecipeFilterState }) {
  if (state.active.length === 0) return null;
  return (
    <div className="active-filters" role="group" aria-label="Aktive Filter">
      {state.active.map(f => (
        <button key={f.key} type="button" className="chip is-on" onClick={() => state.update(f.remove)} aria-label={`Filter „${f.label}“ entfernen`}>
          {f.label} <X size={14} aria-hidden />
        </button>
      ))}
      {state.active.length > 1 && <button type="button" className="link-btn" onClick={state.reset}>Alle entfernen</button>}
    </div>
  );
}

export function FilterSection({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <fieldset className="filter-section">
      <legend>{title}{hint && <small>{hint}</small>}</legend>
      <div className="filter-chips">{children}</div>
    </fieldset>
  );
}

export function FilterChip({ on, onClick, children, count }: { on: boolean; onClick: () => void; children: ReactNode; count?: number }) {
  return (
    <button type="button" className={`chip${on ? ' is-on' : ''}`} aria-pressed={on} onClick={onClick}>
      {children}{count !== undefined && <small>{count}</small>}
    </button>
  );
}

const SHOWN = 8;

/** Chips of a long group: the most frequent ones first, the rest behind „Alle anzeigen“. */
function ChoiceChips({ choices, isOn, onToggle }: { choices: FilterChoice[]; isOn: (v: string) => boolean; onToggle: (v: string) => void }) {
  const [all, setAll] = useState(false);
  const shown = all || choices.length <= SHOWN + 1 ? choices : choices.filter((c, i) => i < SHOWN || isOn(c.value));
  return (
    <>
      {shown.map(c => <FilterChip key={c.value} on={isOn(c.value)} count={c.count} onClick={() => onToggle(c.value)}>{c.label}</FilterChip>)}
      {shown.length < choices.length && <button type="button" className="link-btn" onClick={() => setAll(true)}>{choices.length - shown.length} weitere</button>}
    </>
  );
}

/**
 * All filters of a recipe list, one labelled group each. From the right on wide screens (the list
 * stays visible and follows), full screen on the phone. Filters apply at once; the button at the
 * bottom only closes.
 */
function FilterSheet({ state, resultCount, onClose, children }: { state: RecipeFilterState; resultCount: number; onClose: () => void; children?: ReactNode }) {
  const { filters, update, choices } = state;
  const one = <T,>(current: T | null, value: T) => (current === value ? null : value);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <ModalPortal>
      <div className="sheet-backdrop" onClick={onClose} />
      <div className="filter-sheet" role="dialog" aria-modal="true" aria-label="Rezepte filtern">
        <header>
          <h2>Filter</h2>
          {state.active.length > 0 && <button type="button" className="link-btn" onClick={state.reset}>Zurücksetzen</button>}
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Schließen"><X size={20} aria-hidden /></button>
        </header>
        <div className="filter-sheet-body">
          {children}
          <FilterSection title="Favoriten">
            <FilterChip on={filters.favorites} onClick={() => update({ favorites: !filters.favorites })}><Heart size={14} fill={filters.favorites ? 'currentColor' : 'none'} aria-hidden /> Nur Favoriten</FilterChip>
          </FilterSection>
          {choices.categories.length > 0 && (
            <FilterSection title="Kategorie">
              <ChoiceChips choices={choices.categories} isOn={v => filters.category === v} onToggle={v => update({ category: filters.category === v ? '' : v })} />
            </FilterSection>
          )}
          <FilterSection title="Arbeitszeit" hint="ohne Wartezeit">
            {PREP_TIMES.map(t => <FilterChip key={t} on={filters.maxPrepTime === t} onClick={() => update({ maxPrepTime: one(filters.maxPrepTime, t) })}>bis {t} Min.</FilterChip>)}
          </FilterSection>
          <FilterSection title="Gesamtzeit" hint="mit Backen, Ziehen, Rasten">
            {TOTAL_TIMES.map(t => <FilterChip key={t} on={filters.maxTotalTime === t} onClick={() => update({ maxTotalTime: one(filters.maxTotalTime, t) })}>bis {t} Min.</FilterChip>)}
          </FilterSection>
          <FilterSection title="Bewertung">
            {RATING_CHOICES.map(r => <FilterChip key={r.value} on={filters.rating === r.value} onClick={() => update({ rating: one(filters.rating, r.value) })}>{r.label}</FilterChip>)}
          </FilterSection>
          <FilterSection title="Protein" hint="pro Portion">
            {PROTEIN_STEPS.map(p => <FilterChip key={p} on={filters.minProtein === p} onClick={() => update({ minProtein: one(filters.minProtein, p) })}>ab {p} g</FilterChip>)}
          </FilterSection>
          {choices.tagGroups.map(g => (
            <FilterSection key={g.key} title={g.label}>
              <ChoiceChips choices={g.values} isOn={v => filters.tags.includes(v)}
                onToggle={v => update({ tags: filters.tags.includes(v) ? filters.tags.filter(t => t !== v) : [...filters.tags, v] })} />
            </FilterSection>
          ))}
        </div>
        <footer>
          <button type="button" className="btn btn-primary" onClick={onClose}>
            {resultCount === 0 ? 'Keine Rezepte gefunden' : `${resultCount} ${resultCount === 1 ? 'Rezept' : 'Rezepte'} anzeigen`}
          </button>
        </footer>
      </div>
    </ModalPortal>
  );
}

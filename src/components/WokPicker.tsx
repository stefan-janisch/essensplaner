import { useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import { useMealPlan } from '../context/MealPlanContext';
import { useIsMobile } from '../hooks/useIsMobile';
import { WOK_BASES } from '../constants/wok';
import type { Meal } from '../types/index.js';
import { createdDate, relativeDay, type MealUsage as Usage } from '../utils/mealUsage';
import { ModalPortal } from './Modal';
import { WokComposer } from './WokComposer';

type Tab = 'favorites' | 'recent';
type View = { kind: 'list' } | { kind: 'compose'; wok?: Meal };

const TAB_KEY = 'wokTab';

const normalize = (s: string) => s.toLocaleLowerCase('de').trim();

/** „Teriyaki · Udon“ — what the wok was built from; null for woks without a saved selection. */
function comboLine(meal: Meal): string | null {
  const combo = meal.wokCombo;
  if (!combo) return null;
  const b = combo.base;
  const base = b ? (WOK_BASES.find(x => x.key === b.key)?.short ?? b.label) : 'ohne Beilage';
  return `${combo.sauceName ?? 'ohne Sauce'} · ${base}`;
}

/**
 * 🥢 Wok window for a plan slot — a sibling of the QuickMeal window: ⭐ favourites and
 * „Zuletzt gekocht“ as a list (tap = enter it into the slot), „＋ Neuer Wok“ and ✎ (Abwandeln)
 * switch the same window to the wok builder; saving there enters the wok right away.
 */
export function WokPicker({ date, subtitle, persons, onClose, onSelect }: {
  /** Plan date of the slot (day targets for the 🎯 size). */
  date: string;
  /** e.g. "Mittagessen · Samstag 03.10." */
  subtitle: string;
  /** People eating that day — the builder enters persons × the chosen size. */
  persons: number;
  onClose: () => void;
  /** `servings` = total portions chosen in the builder; without it the slot's default (🎯) applies. */
  onSelect: (meal: Meal, servings?: number) => void;
}) {
  const { woks, toggleMealStar, today } = useMealPlan();
  const isMobile = useIsMobile();
  const [view, setView] = useState<View>({ kind: 'list' });
  const [query, setQuery] = useState('');
  const [usage, setUsage] = useState<Usage | null>(null);
  const [brokenPhotos, setBrokenPhotos] = useState<Set<string>>(() => new Set());
  const [tab, setTabState] = useState<Tab>(() => {
    let saved: string | null = null;
    try { saved = localStorage.getItem(TAB_KEY); } catch { /* storage blocked */ }
    if (saved === 'recent') return 'recent';
    return woks.some(m => m.starred) ? 'favorites' : 'recent';
  });
  const setTab = (t: Tab) => {
    setTabState(t);
    try { localStorage.setItem(TAB_KEY, t); } catch { /* storage blocked */ }
  };

  // Usage changes whenever something is entered, so it is fetched fresh each time the window opens.
  useEffect(() => {
    api.get<Usage>(`/api/meals/wok/usage?today=${today}`).then(setUsage).catch(() => setUsage({}));
  }, [today]);

  // Most recently cooked first (never entered → by creation date). Same name only once — the
  // most recent one — unless it is a favourite.
  const pool = useMemo(() => {
    if (!usage) return [];
    const recency = (m: Meal) => usage[m.id]?.lastDate ?? createdDate(m);
    const sorted = [...woks].sort((a, b) => recency(b).localeCompare(recency(a)) || (b.id > a.id ? 1 : -1));
    const seen = new Set<string>();
    return sorted.filter(m => {
      const key = normalize(m.name);
      if (seen.has(key) && !m.starred) return false;
      seen.add(key);
      return true;
    });
  }, [woks, usage]);

  const favorites = useMemo(() => pool.filter(m => m.starred), [pool]);

  // Search covers what a wok is made of, not only its name („Erdnuss“, „Tofu“, „Udon“).
  const searchResults = useMemo(() => {
    const tokens = normalize(query).split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return null;
    const hits = pool.filter(m => {
      const c = m.wokCombo;
      const text = normalize(`${m.name} ${c?.sauceName ?? ''} ${c?.base?.label ?? ''} ${c?.ingredients?.join(' ') ?? ''}`);
      return tokens.every(t => text.includes(t));
    });
    return [...hits.filter(m => m.starred), ...hits.filter(m => !m.starred)];
  }, [pool, query]);

  const list = searchResults ?? (tab === 'favorites' ? favorites : pool);

  if (view.kind === 'compose') {
    const back = () => setView({ kind: 'list' });
    return (
      <ModalPortal>
        {/* No close on backdrop click: a computed wok (AI call) would be lost. */}
        <div className="modal-backdrop">
          <div className="modal-content quick-meal-dialog quick-meal-picker" onClick={e => e.stopPropagation()}>
            <div className="quick-meal-header">
              <button className="btn-ghost quick-meal-back" onClick={back} aria-label="Zurück zur Liste">←</button>
              <div className="quick-meal-title">
                <h3>{view.wok ? `${view.wok.name} abwandeln` : 'Neuer Wok'}</h3>
                <span>{subtitle}</span>
              </div>
              <button className="btn-ghost" onClick={onClose} style={{ fontSize: '16px' }} aria-label="Schließen">{'✗'}</button>
            </div>
            <div className="quick-meal-scroll quick-meal-form-scroll">
              <WokComposer key={view.wok?.id ?? 'new'} date={date} persons={persons} initialWok={view.wok}
                usageCount={view.wok ? usage?.[view.wok.id]?.count : undefined}
                onSaved={(meal, servings) => onSelect(meal, servings)} onCancel={back} onRemoved={back} />
            </div>
          </div>
        </div>
      </ModalPortal>
    );
  }

  return (
    <ModalPortal>
      <div className="modal-backdrop" onClick={onClose}>
        <div className="modal-content quick-meal-dialog quick-meal-picker" onClick={e => e.stopPropagation()}>
          <div className="quick-meal-header">
            <div className="quick-meal-title">
              <h3>🥢 Wok</h3>
              <span>{subtitle}</span>
            </div>
            <button className="btn-ghost" onClick={onClose} style={{ fontSize: '16px' }} aria-label="Schließen">{'✗'}</button>
          </div>

          <input
            className="input quick-meal-search"
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Woks durchsuchen…"
            autoFocus={!isMobile}
            enterKeyHint="search"
          />

          <div className="quick-meal-actions">
            <button className="btn btn-primary" onClick={() => setView({ kind: 'compose' })}>＋ Neuer Wok</button>
          </div>

          {searchResults ? (
            <div className="quick-meal-list-label">
              {searchResults.length === 0 ? 'Keine Treffer' : `${searchResults.length} Treffer`}
            </div>
          ) : (
            <div className="quick-meal-tabs" role="tablist">
              <button role="tab" aria-selected={tab === 'favorites'}
                className={tab === 'favorites' ? 'is-active' : ''} onClick={() => setTab('favorites')}>
                ⭐ Favoriten{favorites.length > 0 && <small>{favorites.length}</small>}
              </button>
              <button role="tab" aria-selected={tab === 'recent'}
                className={tab === 'recent' ? 'is-active' : ''} onClick={() => setTab('recent')}>
                🕒 Zuletzt gekocht
              </button>
            </div>
          )}

          <div className="quick-meal-scroll">
            {!usage ? (
              <div className="quick-meal-empty">Lade…</div>
            ) : list.length === 0 ? (
              <div className="quick-meal-empty">
                {searchResults
                  ? 'Nichts gefunden. Mit „＋ Neuer Wok“ stellst du einen neuen zusammen.'
                  : woks.length === 0
                    ? 'Noch keine Woks. Stell dir mit „＋ Neuer Wok“ deinen ersten zusammen.'
                    : 'Noch keine Favoriten. Tippe bei „Zuletzt gekocht“ auf ☆, um einen Wok hier abzulegen.'}
              </div>
            ) : (
              <ul className="quick-meal-list">
                {list.map(m => {
                  const u = usage[m.id];
                  const n = m.nutritionPerServing;
                  const combo = comboLine(m);
                  return (
                    <li key={m.id} className="quick-meal-row">
                      <button className="quick-meal-row-main" onClick={() => onSelect(m)} title={`${m.name} eintragen`}>
                        {m.photoUrl && !brokenPhotos.has(m.id)
                          ? <img className="quick-meal-thumb" src={`${api.url}${m.photoUrl}`} alt="" loading="lazy"
                              onError={() => setBrokenPhotos(prev => new Set(prev).add(m.id))} />
                          : <span className="quick-meal-thumb quick-meal-thumb-empty" aria-hidden>🥢</span>}
                        <span className="quick-meal-row-text">
                          <span className="quick-meal-row-name">{m.name}</span>
                          <span className="quick-meal-row-meta">
                            {n && <><strong>{Math.round(n.kcal)} kcal</strong> · {Math.round(n.protein)} g Protein · </>}
                            {u ? `${relativeDay(u.lastDate, today)}${u.count > 1 ? ` · ${u.count}×` : ''}` : 'noch nicht eingetragen'}
                          </span>
                          {combo && <span className="wok-row-combo">{combo}</span>}
                        </span>
                      </button>
                      <button className={`btn-ghost quick-meal-star ${m.starred ? 'is-starred' : ''}`}
                        onClick={() => toggleMealStar(m.id)} aria-pressed={!!m.starred}
                        aria-label={m.starred ? `${m.name} aus den Favoriten entfernen` : `${m.name} zu den Favoriten`}>
                        {m.starred ? '★' : '☆'}
                      </button>
                      <button className="btn-ghost quick-meal-edit" onClick={() => setView({ kind: 'compose', wok: m })}
                        aria-label={`${m.name} abwandeln`} title="Abwandeln">
                        ✎
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}

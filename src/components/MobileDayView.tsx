import React, { useCallback, useEffect, useRef, useState } from 'react';
import { format, parseISO } from 'date-fns';
import { de } from 'date-fns/locale';
import { Ban, Carrot, Check, EllipsisVertical, Plus, StickyNote } from 'lucide-react';
import { useMealPlan } from '../context/MealPlanContext';
import { RecipeDetailModal } from './RecipeDetail';
import { PlanMealMenu } from './MealPlanTable';
import type { MealType, Meal, MealPlanEntry } from '../types/index.js';
import { ActionMenu } from './ActionMenu';
import { DayCell } from './DayCell';
import { PlanExtras } from './PlanExtras';
import { PlanIngredientDialog } from './PlanIngredientDialog';
import { PlanIngredientItem } from './PlanIngredientItem';
import { PrepHints } from './PrepHints';
import { usePrepHints } from '../hooks/usePrepHints';
import { useMealCellItemActions } from '../hooks/useMealCellItemActions';
import { usePlanScore } from '../hooks/usePlanScore';
import { useSlotNote } from '../hooks/useSlotNote';
import { formatValue } from '../utils/displayFormat';
import { COLOR_MARK } from '../utils/nutritionColors';
import { planDates } from '../utils/planDates';
import { slotEntries } from '../utils/planIngredient';
import { ServingsInput } from './ServingsInput';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';

interface MobileDayViewProps {
  onAddRequest: (date: string, mealType: MealType) => void;
}

const MEAL_TYPES: { type: MealType; label: string }[] = [
  { type: 'breakfast', label: 'Frühstück' },
  { type: 'lunch', label: 'Mittagessen' },
  { type: 'dinner', label: 'Abendessen' },
  { type: 'snacks', label: 'Snacks' },
];

function MobileMealItem({ entry, meal }: { entry: MealPlanEntry; meal: Meal }) {
  const {
    isEditing, editServings, setEditServings, showRecipeCard, setShowRecipeCard,
    handleRemove, handleToggleEnabled, handleEditServings, handleSaveServings,
  } = useMealCellItemActions({ entry, meal });
  const kcal = meal.nutritionPerServing?.kcal;

  return (
    <div className={`mobile-meal${entry.enabled ? '' : ' is-cooked'}`}>
      <button type="button" className="mobile-meal-open" onClick={() => setShowRecipeCard(true)}>
        <span className="mobile-meal-thumb">
          {meal.photoUrl
            ? <img src={`${API_URL}${meal.photoUrl}`} alt="" loading="lazy" />
            : <span className="recipe-card-photo-placeholder" aria-hidden="true" />}
        </span>
        <span className="mobile-meal-text">
          <strong>{!entry.enabled && <Check size={15} aria-label="Gekocht" />}{meal.name}</strong>
          {!isEditing && (
            <span>
              {formatValue(entry.servings)} {entry.servings === 1 ? 'Portion' : 'Portionen'}
              {kcal ? `${entry.servings === 1 ? ',' : ', je'} ${Math.round(kcal)} kcal` : ''}
            </span>
          )}
        </span>
      </button>
      {isEditing && (
        <span className="mobile-meal-servings">
          <ServingsInput value={editServings} onChange={setEditServings} onSubmit={handleSaveServings} style={{ width: '64px', padding: '8px', fontSize: '16px' }} />
          <button className="btn btn-primary" onClick={handleSaveServings}>OK</button>
        </span>
      )}
      <PlanMealMenu entry={entry} meal={meal} className="icon-btn" icon={EllipsisVertical}
        onServings={handleEditServings} onToggle={handleToggleEnabled} onRemove={handleRemove} />

      {showRecipeCard && (
        <RecipeDetailModal
          meal={meal}
          servings={entry.servings}
          entryId={entry.id}
          entryDate={entry.date}
          onClose={() => setShowRecipeCard(false)}
        />
      )}
    </div>
  );
}

function MobileMealSlot({ date, type, label, onAddRequest }: {
  date: string;
  type: MealType;
  label: string;
  onAddRequest: (date: string, mealType: MealType) => void;
}) {
  const { activePlan, allMealsForActivePlan, toggleSlotDisabled } = useMealPlan();
  const { slotNote, editingNote, noteText, setNoteText, openNoteEditor, saveNote, handleNoteKeyDown } = useSlotNote(date, type);
  const [addingIngredient, setAddingIngredient] = useState(false);
  const entries = slotEntries(activePlan, allMealsForActivePlan, date, type);
  const isOff = entries.length === 0 && (activePlan?.disabledSlots || []).some(s => s.date === date && s.mealType === type);

  return (
    <section className="mobile-slot">
      <div className="mobile-slot-head">
        <h3>{label}</h3>
        <ActionMenu
          label={`${label}: Optionen`}
          className="icon-btn"
          items={[
            entries.length > 0 && { label: 'Weiteres Rezept', icon: Plus, onSelect: () => onAddRequest(date, type) },
            { label: 'Zutat hinzufügen', icon: Carrot, hint: 'z. B. fertige Knödel dazu', onSelect: () => setAddingIngredient(true) },
            { label: slotNote ? 'Notiz bearbeiten' : 'Notiz hinzufügen', icon: StickyNote, onSelect: openNoteEditor },
            entries.length === 0 && { label: 'Mahlzeit fällt aus', icon: Ban, hint: 'z. B. auswärts essen', checked: isOff, onSelect: () => toggleSlotDisabled(date, type) },
          ]}
        />
      </div>
      {slotNote && !editingNote && (
        <button type="button" className="slot-note" onClick={openNoteEditor}><StickyNote size={14} aria-hidden /> {slotNote.note}</button>
      )}
      {editingNote && (
        <input
          className="input slot-note-input"
          type="text"
          autoFocus
          value={noteText}
          placeholder="Notiz…"
          onChange={e => setNoteText(e.target.value)}
          onKeyDown={handleNoteKeyDown}
          onBlur={saveNote}
        />
      )}
      {entries.map(({ entry, meal }) => meal.isIngredient
        ? <PlanIngredientItem key={entry.id} entry={entry} meal={meal} phone />
        : <MobileMealItem key={entry.id} entry={entry} meal={meal} />)}
      {isOff ? (
        <button type="button" className="mobile-slot-add is-off" onClick={() => toggleSlotDisabled(date, type)}>fällt aus</button>
      ) : entries.length === 0 && (
        <button type="button" className="mobile-slot-add" onClick={() => onAddRequest(date, type)}><Plus size={18} aria-hidden /> Hinzufügen</button>
      )}
      {addingIngredient && <PlanIngredientDialog date={date} mealType={type} onClose={() => setAddingIngredient(false)} />}
    </section>
  );
}

/** The plan on the phone: a strip with the days, below it one day per page (swipe or tap a day). */
export const MobileDayView: React.FC<MobileDayViewProps> = ({ onAddRequest }) => {
  const { activePlan, today } = useMealPlan();
  const prepHints = usePrepHints();
  const carouselRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const hasScrolledToToday = useRef(false);

  const dates = planDates(activePlan);
  const todayIndex = Math.max(0, dates.indexOf(today));
  const [activeDayIndex, setActiveDayIndex] = useState(todayIndex);
  const planScore = usePlanScore(activePlan);
  const scores = new Map(planScore?.days.map(d => [d.date, d.day]));
  const planned = new Set((activePlan?.entries || []).filter(e => !e.personal).map(e => e.date));

  // Open on today
  useEffect(() => {
    if (hasScrolledToToday.current || !carouselRef.current || dates.length === 0) return;
    hasScrolledToToday.current = true;
    if (todayIndex > 0) {
      carouselRef.current.scrollTo({ left: todayIndex * carouselRef.current.clientWidth, behavior: 'instant' });
    }
  }, [dates.length, todayIndex]);

  const handleScroll = useCallback(() => {
    const el = carouselRef.current;
    if (!el || dates.length === 0) return;
    const index = Math.round(el.scrollLeft / el.clientWidth);
    setActiveDayIndex(Math.max(0, Math.min(index, dates.length - 1)));
  }, [dates.length]);

  useEffect(() => {
    const el = carouselRef.current;
    if (!el) return;
    el.addEventListener('scroll', handleScroll, { passive: true });
    return () => el.removeEventListener('scroll', handleScroll);
  }, [handleScroll]);

  // Longer plans: keep the active day in view in the strip (scrolls the strip only, not the page).
  useEffect(() => {
    const strip = stripRef.current;
    const day = strip?.children[activeDayIndex] as HTMLElement | undefined;
    if (strip && day) strip.scrollTo({ left: day.offsetLeft - (strip.clientWidth - day.offsetWidth) / 2, behavior: 'smooth' });
  }, [activeDayIndex]);

  const scrollToDay = (index: number) => {
    const el = carouselRef.current;
    if (!el) return;
    el.scrollTo({ left: index * el.clientWidth, behavior: 'smooth' });
  };

  if (!activePlan || dates.length === 0) return <p className="empty-hint">Kein Plan ausgewählt.</p>;

  return (
    <div>
      <div className="day-strip" ref={stripRef} role="group" aria-label="Tage">
        {dates.map((date, i) => {
          const d = parseISO(date);
          const score = scores.get(date);
          return (
            <button
              key={date}
              type="button"
              className={`${i === activeDayIndex ? 'is-active' : ''}${date === today ? ' is-today' : ''}`}
              aria-pressed={i === activeDayIndex}
              aria-label={`${format(d, 'EEEE, d. MMMM', { locale: de })}${score ? `, Score ${score.score}` : planned.has(date) ? ', geplant' : ''}`}
              onClick={() => scrollToDay(i)}
            >
              <span>{format(d, 'EEEEEE', { locale: de })}</span>
              <strong>{format(d, 'd')}</strong>
              <i className={planned.has(date) ? 'is-planned' : ''} style={score && i !== activeDayIndex ? { background: COLOR_MARK[score.color] } : undefined} aria-hidden />
            </button>
          );
        })}
      </div>

      <div className="mobile-day-carousel" ref={carouselRef}>
        {dates.map(date => (
          <div key={date} className="mobile-day-page">
            <DayCell date={date} layout="page" />
            {prepHints.has(date) && <PrepHints date={date} hints={prepHints.get(date)!} />}
            {MEAL_TYPES.map(({ type, label }) => (
              <MobileMealSlot key={type} date={date} type={type} label={label} onAddRequest={onAddRequest} />
            ))}
          </div>
        ))}
      </div>
      <PlanExtras />
    </div>
  );
};

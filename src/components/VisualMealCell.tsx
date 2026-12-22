import React, { useContext, useState } from 'react';
import { useDroppable } from '@dnd-kit/core';
import { Ban, Plus, StickyNote } from 'lucide-react';
import { useMealPlan } from '../context/MealPlanContext';
import type { MealType } from '../types/index.js';
import { SlotAddMenu } from './MealPlanTable';
import { MenuAddContext } from './PlanViewLayout';
import { useSlotNote } from '../hooks/useSlotNote';
import { VisualMealCellItem } from './VisualMealCellItem';
import { VisualMealSlotOverflowModal } from './VisualMealSlotOverflowModal';
import { PlanIngredientDialog } from './PlanIngredientDialog';
import { PlanIngredientItem } from './PlanIngredientItem';
import { slotEntries } from '../utils/planIngredient';

export interface VisualMealCellProps {
  date: string;
  mealType: MealType;
}

export const VisualMealCell: React.FC<VisualMealCellProps> = ({ date, mealType }) => {
  const { allMealsForActivePlan, activePlan, toggleSlotDisabled } = useMealPlan();
  const onAddRequest = useContext(MenuAddContext);
  const [showOverflow, setShowOverflow] = useState(false);

  const [addingIngredient, setAddingIngredient] = useState(false);
  const planned = slotEntries(activePlan, allMealsForActivePlan, date, mealType);

  const isSlotDisabled = (activePlan?.disabledSlots || []).some(
    s => s.date === date && s.mealType === mealType
  );

  const { slotNote, editingNote, noteText, setNoteText, openNoteEditor, saveNote, handleNoteKeyDown } =
    useSlotNote(date, mealType);

  const { setNodeRef, isOver } = useDroppable({
    id: `${date}-${mealType}`,
    data: { date, mealType },
  });

  // The picture is a recipe's; ingredients that go with it are behind the „+1“.
  const recipes = planned.filter(p => !p.meal.isIngredient);
  const primary = recipes.find(p => p.entry.enabled) || recipes[0];

  const noteBadge = slotNote && !editingNote && (
    <button
      className="visual-meal-slot-note-badge"
      onClick={(e) => { e.stopPropagation(); openNoteEditor(); }}
      title={slotNote.note}
      aria-label={`Notiz: ${slotNote.note}`}
    >
      <StickyNote size={12} aria-hidden />
    </button>
  );

  const noteEditor = editingNote && (
    <div className="visual-meal-slot-note-popover" onClick={(e) => e.stopPropagation()}>
      <input
        className="input"
        type="text"
        autoFocus
        value={noteText}
        placeholder="Notiz…"
        onChange={e => setNoteText(e.target.value)}
        onKeyDown={handleNoteKeyDown}
        onBlur={saveNote}
        style={{ width: '100%', padding: '3px 6px', fontSize: '12px' }}
      />
    </div>
  );

  return (
    <div
      ref={setNodeRef}
      className="visual-meal-slot"
      style={{
        backgroundColor: isOver ? 'var(--surface-drop)' : undefined,
      }}
    >
      {!primary ? (
        <div className={`visual-meal-slot-empty meal-slot${planned.length === 0 ? ' is-empty' : ''}`}>
          {planned.map(({ entry, meal }) => <PlanIngredientItem key={entry.id} entry={entry} meal={meal} />)}
          {planned.length === 0 && isSlotDisabled ? (
            <button type="button" className="slot-off" onClick={() => toggleSlotDisabled(date, mealType)} title="Doch etwas essen">fällt aus</button>
          ) : onAddRequest && (
            <div className="slot-actions">
              {planned.length === 0 ? (
                <>
                  <button type="button" className="slot-add" onClick={() => onAddRequest(date, mealType)} title="Rezept, QuickMeal, Wok oder Zutat hinzufügen"><Plus size={16} aria-hidden /> Rezept</button>
                  <button type="button" className="slot-tool" onClick={openNoteEditor} aria-label="Notiz" title="Notiz hinzufügen"><StickyNote size={16} aria-hidden /></button>
                  <button type="button" className="slot-tool" onClick={() => toggleSlotDisabled(date, mealType)} aria-label="Mahlzeit fällt aus" title="Mahlzeit fällt aus (z. B. auswärts essen)"><Ban size={16} aria-hidden /></button>
                </>
              ) : (
                <SlotAddMenu onRecipe={() => onAddRequest(date, mealType)} onIngredient={() => setAddingIngredient(true)} onNote={openNoteEditor} hasNote={!!slotNote} />
              )}
            </div>
          )}
        </div>
      ) : (
        <>
          <VisualMealCellItem
            entry={primary.entry}
            meal={primary.meal}
            onAddAnother={onAddRequest ? () => onAddRequest(date, mealType) : undefined}
            onAddIngredient={() => setAddingIngredient(true)}
          />
          {planned.length > 1 && (
            <button
              className="visual-meal-card-overflow-badge"
              onClick={(e) => { e.stopPropagation(); setShowOverflow(true); }}
              title={`Dazu: ${planned.filter(p => p !== primary).map(p => p.meal.name).join(', ')}`}
            >
              +{planned.length - 1}
            </button>
          )}
        </>
      )}

      {noteBadge}
      {noteEditor}

      {showOverflow && (
        <VisualMealSlotOverflowModal
          date={date}
          mealType={mealType}
          entries={planned.map(p => p.entry)}
          onClose={() => setShowOverflow(false)}
        />
      )}
      {addingIngredient && <PlanIngredientDialog date={date} mealType={mealType} onClose={() => setAddingIngredient(false)} />}
    </div>
  );
};

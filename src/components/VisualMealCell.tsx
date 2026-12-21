import React, { useContext, useState } from 'react';
import { useDroppable } from '@dnd-kit/core';
import { Ban, Plus, StickyNote } from 'lucide-react';
import { useMealPlan } from '../context/MealPlanContext';
import type { MealType } from '../types/index.js';
import { MenuAddContext } from './PlanViewLayout';
import { useSlotNote } from '../hooks/useSlotNote';
import { VisualMealCellItem } from './VisualMealCellItem';
import { VisualMealSlotOverflowModal } from './VisualMealSlotOverflowModal';

export interface VisualMealCellProps {
  date: string;
  mealType: MealType;
}

export const VisualMealCell: React.FC<VisualMealCellProps> = ({ date, mealType }) => {
  const { allMealsForActivePlan, activePlan, toggleSlotDisabled } = useMealPlan();
  const onAddRequest = useContext(MenuAddContext);
  const [showOverflow, setShowOverflow] = useState(false);

  const entries = (activePlan?.entries || []).filter(
    e => e.date === date && e.mealType === mealType
  );

  const isSlotDisabled = (activePlan?.disabledSlots || []).some(
    s => s.date === date && s.mealType === mealType
  );

  const { slotNote, editingNote, noteText, setNoteText, openNoteEditor, saveNote, handleNoteKeyDown } =
    useSlotNote(date, mealType);

  const { setNodeRef, isOver } = useDroppable({
    id: `${date}-${mealType}`,
    data: { date, mealType },
  });

  const primaryEntry = entries.find(e => e.enabled) || entries[0];
  const primaryMeal = primaryEntry ? allMealsForActivePlan.find(m => m.id === primaryEntry.mealId) : undefined;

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
      {entries.length === 0 || !primaryMeal ? (
        <div className="visual-meal-slot-empty meal-slot is-empty">
          {isSlotDisabled ? (
            <button type="button" className="slot-off" onClick={() => toggleSlotDisabled(date, mealType)} title="Doch etwas essen">fällt aus</button>
          ) : onAddRequest && (
            <div className="slot-actions">
              <button type="button" className="slot-add" onClick={() => onAddRequest(date, mealType)} title="Rezept hinzufügen"><Plus size={16} aria-hidden /> Rezept</button>
              <button type="button" className="slot-tool" onClick={openNoteEditor} aria-label="Notiz" title="Notiz hinzufügen"><StickyNote size={16} aria-hidden /></button>
              <button type="button" className="slot-tool" onClick={() => toggleSlotDisabled(date, mealType)} aria-label="Mahlzeit fällt aus" title="Mahlzeit fällt aus (z. B. auswärts essen)"><Ban size={16} aria-hidden /></button>
            </div>
          )}
        </div>
      ) : (
        <>
          <VisualMealCellItem
            entry={primaryEntry}
            meal={primaryMeal}
            onAddAnother={onAddRequest ? () => onAddRequest(date, mealType) : undefined}
          />
          {entries.length > 1 && (
            <button
              className="visual-meal-card-overflow-badge"
              onClick={(e) => { e.stopPropagation(); setShowOverflow(true); }}
              title="Weitere Gerichte in diesem Slot anzeigen"
            >
              +{entries.length - 1}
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
          entries={entries}
          onClose={() => setShowOverflow(false)}
        />
      )}
    </div>
  );
};

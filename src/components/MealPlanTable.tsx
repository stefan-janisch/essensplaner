import React, { useContext, useState } from 'react';
import { useDroppable } from '@dnd-kit/core';
import { Ban, Carrot, Check, CookingPot, ExternalLink, Plus, StickyNote, Trash2, Users, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useMealPlan } from '../context/MealPlanContext';
import { RecipeDetailModal } from './RecipeDetail';
import type { MealType, Meal, MealPlanEntry, ExtraItem } from '../types/index.js';
import { ActionMenu } from './ActionMenu';
import { DayCell } from './DayCell';
import { PlanExtras } from './PlanExtras';
import { PlanIngredientDialog } from './PlanIngredientDialog';
import { PlanIngredientItem } from './PlanIngredientItem';
import { PrepHints } from './PrepHints';
import { usePrepHints } from '../hooks/usePrepHints';
import { MenuAddContext } from './PlanViewLayout';
import { useSlotNote } from '../hooks/useSlotNote';
import { useMealCellItemActions } from '../hooks/useMealCellItemActions';
import { useVisualMode } from '../hooks/useVisualMode';
import { VisualMealCell } from './VisualMealCell';
import { formatValue, wrappableName } from '../utils/displayFormat';
import { planDates } from '../utils/planDates';
import { slotEntries } from '../utils/planIngredient';
import { ServingsInput } from './ServingsInput';

/** ⋯ menu of a planned recipe — the same in the table, the picture grid and on the phone. */
export function PlanMealMenu({ entry, meal, onServings, onToggle, onRemove, onAddAnother, onAddIngredient, className = 'icon-btn is-small', icon }: {
  entry: MealPlanEntry;
  meal: Meal;
  onServings: () => void;
  onToggle: () => void;
  onRemove: () => void;
  onAddAnother?: () => void;
  onAddIngredient?: () => void;
  className?: string;
  icon?: LucideIcon;
}) {
  return (
    <ActionMenu
      label={`Aktionen für „${meal.name}“`}
      className={className}
      icon={icon}
      items={[
        // Cooked meals still count for the day's nutrition, but leave the shopping list.
        { label: 'Schon gekocht', icon: CookingPot, hint: 'nicht mehr einkaufen, zählt weiter mit', checked: !entry.enabled, onSelect: onToggle },
        { label: 'Portionen ändern', icon: Users, onSelect: onServings },
        onAddAnother && { label: 'Weiteres Rezept', icon: Plus, onSelect: onAddAnother },
        onAddIngredient && { label: 'Zutat hinzufügen', icon: Carrot, hint: 'z. B. fertige Knödel dazu', onSelect: onAddIngredient },
        meal.recipeUrl ? { label: 'Originalrezept öffnen', icon: ExternalLink, href: meal.recipeUrl } : null,
        { label: 'Aus dem Plan nehmen', icon: Trash2, danger: true, separator: true, onSelect: onRemove },
      ]}
    />
  );
}

/** „+ Hinzufügen“ of a slot that is planned already: narrow cells have no room for a button each. */
export function SlotAddMenu({ onRecipe, onIngredient, onNote, hasNote }: {
  onRecipe: () => void;
  onIngredient: () => void;
  onNote: () => void;
  hasNote: boolean;
}) {
  return (
    <ActionMenu label="Rezept, Zutat oder Notiz hinzufügen" className="slot-add" align="left" items={[
      { label: 'Weiteres Rezept', icon: Plus, onSelect: onRecipe },
      { label: 'Zutat', icon: Carrot, hint: 'z. B. fertige Knödel dazu', onSelect: onIngredient },
      { label: hasNote ? 'Notiz bearbeiten' : 'Notiz', icon: StickyNote, onSelect: onNote },
    ]}>
      <Plus size={16} aria-hidden /> Hinzufügen
    </ActionMenu>
  );
}

export interface MealCellItemProps {
  entry: MealPlanEntry;
  meal: Meal;
}

/** A planned recipe or a single ingredient as a card in its slot. */
export const MealCellItem: React.FC<MealCellItemProps> = props =>
  props.meal.isIngredient ? <PlanIngredientItem {...props} /> : <RecipeCellItem {...props} />;

const RecipeCellItem: React.FC<MealCellItemProps> = ({ entry, meal }) => {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    dragStyle,
    isDragging,
    isEditing,
    editServings,
    setEditServings,
    showRecipeCard,
    setShowRecipeCard,
    handleRemove,
    handleToggleEnabled,
    handleEditServings,
    handleSaveServings,
  } = useMealCellItemActions({ entry, meal });

  const servings = `${formatValue(entry.servings)} ${entry.servings === 1 ? 'Portion' : 'Portionen'}`;

  return (
    <div ref={setNodeRef} className={`plan-meal${entry.enabled ? '' : ' is-cooked'}`} style={{ ...dragStyle, opacity: isDragging ? 0.5 : undefined }}>
      {/* The whole card is the drag handle; the buttons on it still take their clicks and keys. */}
      <div ref={setActivatorNodeRef} className="plan-meal-main" {...listeners} {...attributes} role="group" aria-label={`${meal.name} verschieben`}>
        <button type="button" className="plan-meal-name" onClick={() => setShowRecipeCard(true)}>
          {!entry.enabled && <Check size={14} aria-label="Gekocht" />}
          {wrappableName(meal.name)}
        </button>
        {isEditing ? (
          <div className="plan-meal-servings">
            <ServingsInput value={editServings} onChange={setEditServings} onSubmit={handleSaveServings} style={{ width: '56px', padding: '3px 6px', fontSize: '13px' }} />
            <button className="btn btn-primary btn-sm" onClick={handleSaveServings}>OK</button>
          </div>
        ) : (
          <button type="button" className="plan-meal-meta" onClick={handleEditServings} title="Portionen ändern">
            {servings}
          </button>
        )}
      </div>
      <div className="plan-meal-actions">
        <PlanMealMenu entry={entry} meal={meal} onServings={handleEditServings} onToggle={handleToggleEnabled} onRemove={handleRemove} />
      </div>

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
};

interface MealCellProps {
  date: string;
  mealType: MealType;
}

const MealCell: React.FC<MealCellProps> = ({ date, mealType }) => {
  const { allMealsForActivePlan, activePlan, toggleSlotDisabled } = useMealPlan();
  const onAddRequest = useContext(MenuAddContext);
  const [addingIngredient, setAddingIngredient] = useState(false);

  const entries = slotEntries(activePlan, allMealsForActivePlan, date, mealType);

  const isSlotDisabled = (activePlan?.disabledSlots || []).some(
    s => s.date === date && s.mealType === mealType
  );

  const { slotNote, editingNote, noteText, setNoteText, openNoteEditor, saveNote, handleNoteKeyDown } =
    useSlotNote(date, mealType);

  const { setNodeRef, isOver } = useDroppable({
    id: `${date}-${mealType}`,
    data: { date, mealType },
  });

  const isEmpty = entries.length === 0;
  const actions = onAddRequest && (
    <div className="slot-actions">
      {isEmpty ? (
        <>
          <button type="button" className="slot-add" onClick={() => onAddRequest(date, mealType)} title="Rezept, QuickMeal, Wok oder Zutat hinzufügen">
            <Plus size={16} aria-hidden /> Rezept
          </button>
          <button type="button" className="slot-tool" onClick={openNoteEditor} aria-label="Notiz" title={slotNote ? 'Notiz bearbeiten' : 'Notiz hinzufügen'}><StickyNote size={16} aria-hidden /></button>
          <button type="button" className="slot-tool" onClick={() => toggleSlotDisabled(date, mealType)} aria-label="Mahlzeit fällt aus" title="Mahlzeit fällt aus (z. B. auswärts essen)"><Ban size={16} aria-hidden /></button>
        </>
      ) : (
        <SlotAddMenu onRecipe={() => onAddRequest(date, mealType)} onIngredient={() => setAddingIngredient(true)} onNote={openNoteEditor} hasNote={!!slotNote} />
      )}
    </div>
  );

  return (
    <td ref={setNodeRef} className={`meal-slot${isOver ? ' is-over' : ''}${isEmpty ? ' is-empty' : ''}`}>
      {slotNote && !editingNote && (
        <button type="button" className="slot-note" onClick={openNoteEditor} title="Notiz bearbeiten"><StickyNote size={13} aria-hidden /> {slotNote.note}</button>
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
      {entries.map(({ entry, meal }) => <MealCellItem key={entry.id} entry={entry} meal={meal} />)}
      {isEmpty && isSlotDisabled ? (
        <button type="button" className="slot-off" onClick={() => toggleSlotDisabled(date, mealType)} title="Doch etwas essen">fällt aus</button>
      ) : actions}
      {addingIngredient && <PlanIngredientDialog date={date} mealType={mealType} onClose={() => setAddingIngredient(false)} />}
    </td>
  );
};

/** Item of „Zusätzlich einkaufen“ (plan-wide or of a menu course). */
export const ExtraItemRow: React.FC<{ item: ExtraItem; category?: string }> = ({ item, category }) => {
  const { updateExtra, removeExtra } = useMealPlan();
  return (
    <div className={`extra-item${item.enabled ? '' : ' is-off'}`}>
      <button type="button" className="extra-check" aria-pressed={!item.enabled}
        aria-label={item.enabled ? `„${item.name}“ nicht einkaufen` : `„${item.name}“ wieder einkaufen`}
        title={item.enabled ? 'Nicht einkaufen' : 'Wieder einkaufen'}
        onClick={() => updateExtra(item.id, { enabled: !item.enabled })}>
        {!item.enabled && <Check size={12} strokeWidth={3.2} aria-hidden />}
      </button>
      <span className="extra-name">{item.name}{category && <small>{category}</small>}</span>
      <span className="extra-amount">{formatValue(item.amount)} {item.unit}</span>
      <button type="button" className="icon-btn is-small" onClick={() => removeExtra(item.id)} aria-label={`„${item.name}“ entfernen`} title="Entfernen"><X size={16} aria-hidden /></button>
    </div>
  );
};

export const MealPlanTable: React.FC = () => {
  const { activePlan } = useMealPlan();
  const [visualMode] = useVisualMode();
  const prepHints = usePrepHints();

  if (!activePlan) {
    return (
      <div style={{ padding: '20px', textAlign: 'center', color: 'var(--text)' }}>
        Kein Plan ausgewählt.
      </div>
    );
  }

  const dates = planDates(activePlan);

  return (
    <div style={{ overflowX: 'auto' }}>
      {visualMode ? (
        <div className="visual-plan-grid">
          <div className="visual-plan-grid-header-cell">Tag</div>
          <div className="visual-plan-grid-header-cell">Frühstück</div>
          <div className="visual-plan-grid-header-cell">Mittagessen</div>
          <div className="visual-plan-grid-header-cell">Abendessen</div>
          <div className="visual-plan-grid-header-cell">Snacks</div>
          {dates.map(date => (
            <React.Fragment key={date}>
              <div className="visual-day-label">
                <DayCell date={date} layout="grid" />
              </div>
              <VisualMealCell date={date} mealType="breakfast" />
              <VisualMealCell date={date} mealType="lunch" />
              <VisualMealCell date={date} mealType="dinner" />
              <VisualMealCell date={date} mealType="snacks" />
              {prepHints.has(date) && (
                <div className="visual-plan-grid-full"><PrepHints date={date} hints={prepHints.get(date)!} /></div>
              )}
            </React.Fragment>
          ))}
        </div>
      ) : (
        <table className="meal-table is-plan">
          <thead>
            <tr>
              <th>Tag</th>
              <th>Frühstück</th>
              <th>Mittagessen</th>
              <th>Abendessen</th>
              <th>Snacks</th>
            </tr>
          </thead>
          <tbody>
            {dates.map(date => (
              <React.Fragment key={date}>
                <tr>
                  <td className="meal-day"><DayCell date={date} layout="cell" /></td>
                  <MealCell date={date} mealType="breakfast" />
                  <MealCell date={date} mealType="lunch" />
                  <MealCell date={date} mealType="dinner" />
                  <MealCell date={date} mealType="snacks" />
                </tr>
                {prepHints.has(date) && (
                  <tr className="plan-prep-row"><td colSpan={5}><PrepHints date={date} hints={prepHints.get(date)!} /></td></tr>
                )}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      )}

      <PlanExtras />
    </div>
  );
};

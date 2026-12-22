import { useState } from 'react';
import { Check, EllipsisVertical, House, Pencil, Trash2 } from 'lucide-react';
import { useMealCellItemActions } from '../hooks/useMealCellItemActions';
import type { Meal, MealPlanEntry } from '../types/index.js';
import { wrappableName } from '../utils/displayFormat';
import { formatPlannedAmount } from '../utils/planIngredient';
import { ActionMenu } from './ActionMenu';
import { PlanIngredientDialog } from './PlanIngredientDialog';

/**
 * A single ingredient in a slot of the plan: quieter than a recipe, with its amount instead of
 * portions. A tap opens name and amount. `phone` = row of the day page, else a card of the table.
 */
export function PlanIngredientItem({ entry, meal, phone = false }: { entry: MealPlanEntry; meal: Meal; phone?: boolean }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, dragStyle, isDragging, handleRemove, handleToggleEnabled } =
    useMealCellItemActions({ entry, meal });
  const [editing, setEditing] = useState(false);
  const edit = () => setEditing(true);
  const amount = formatPlannedAmount(meal, entry.servings);

  const menu = (
    <ActionMenu
      label={`Aktionen für „${meal.name}“`}
      className={phone ? 'icon-btn' : 'icon-btn is-small'}
      icon={phone ? EllipsisVertical : undefined}
      items={[
        { label: 'Schon zu Hause', icon: House, hint: 'nicht mehr einkaufen, zählt weiter mit', checked: !entry.enabled, onSelect: handleToggleEnabled },
        { label: 'Zutat ändern', icon: Pencil, onSelect: edit },
        { label: 'Aus dem Plan nehmen', icon: Trash2, danger: true, separator: true, onSelect: handleRemove },
      ]}
    />
  );
  const have = !entry.enabled && <Check size={14} aria-label="Schon zu Hause" />;
  // Outside the drag handle: clicks and drags in the dialog would reach it through React.
  const dialog = editing && (
    <PlanIngredientDialog date={entry.date} mealType={entry.mealType} planned={{ entry, meal }} onClose={() => setEditing(false)} />
  );

  if (phone) {
    return (
      <div className={`mobile-meal is-ingredient${entry.enabled ? '' : ' is-cooked'}`}>
        <button type="button" className="mobile-meal-open" onClick={edit}>
          <span className="mobile-meal-text"><strong>{have}{meal.name}</strong></span>
          <span className="mobile-meal-amount">{amount}</span>
        </button>
        {menu}
        {dialog}
      </div>
    );
  }
  return (
    <div ref={setNodeRef} className={`plan-meal is-ingredient${entry.enabled ? '' : ' is-cooked'}`} style={{ ...dragStyle, opacity: isDragging ? 0.5 : undefined }}>
      <div ref={setActivatorNodeRef} className="plan-meal-main" {...listeners} {...attributes} role="group" aria-label={`${meal.name} verschieben`}>
        <button type="button" className="plan-meal-name" onClick={edit}>{have}{wrappableName(meal.name)}</button>
        <button type="button" className="plan-meal-meta" onClick={edit} title="Menge ändern">{amount}</button>
      </div>
      <div className="plan-meal-actions">{menu}</div>
      {dialog}
    </div>
  );
}

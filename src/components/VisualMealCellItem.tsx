import React from 'react';
import { Check } from 'lucide-react';
import { useMealCellItemActions } from '../hooks/useMealCellItemActions';
import { RecipeDetailModal } from './RecipeDetail';
import { formatPortionWeight, portionWeightTitle } from '../utils/portionWeight';
import { formatValue, wrappableName } from '../utils/displayFormat';
import { PlanMealMenu } from './MealPlanTable';
import { ServingsInput } from './ServingsInput';
import type { Meal, MealPlanEntry } from '../types/index.js';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';

export interface VisualMealCellItemProps {
  entry: MealPlanEntry;
  meal: Meal;
  onAddAnother?: () => void;
}

export const VisualMealCellItem: React.FC<VisualMealCellItemProps> = ({ entry, meal, onAddAnother }) => {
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

  const portionWeight = formatPortionWeight(meal, entry.servings);

  return (
    <>
    <div
      ref={node => { setNodeRef(node); setActivatorNodeRef(node); }}
      className={`visual-meal-card${entry.enabled ? '' : ' is-cooked'}`}
      style={{ ...dragStyle, opacity: isDragging ? 0.5 : undefined }}
      onClick={() => setShowRecipeCard(true)}
      {...listeners}
      {...attributes}
      role="group"
      aria-label={`${meal.name} verschieben`}
    >
      <div className="visual-meal-card-photo">
        {meal.photoUrl ? (
          <img src={`${API_URL}${meal.photoUrl}`} alt="" />
        ) : (
          <div className="visual-meal-card-photo-placeholder" aria-hidden="true" />
        )}
        {!entry.enabled && <span className="visual-meal-cooked"><Check size={13} aria-hidden /> gekocht</span>}
      </div>
      <button type="button" className="visual-meal-card-title" title={meal.name}><span>{wrappableName(meal.name)}</span></button>

      <div className="visual-meal-card-overlay" onClick={isEditing ? e => e.stopPropagation() : undefined}>
        <div className="visual-meal-card-overlay-row is-end">
          <PlanMealMenu entry={entry} meal={meal} className="visual-meal-card-icon-btn"
            onServings={handleEditServings} onToggle={handleToggleEnabled} onRemove={handleRemove} onAddAnother={onAddAnother} />
        </div>
        <div className="visual-meal-card-overlay-row">
          {isEditing ? (
            <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
              <ServingsInput
                value={editServings}
                onChange={setEditServings}
                onSubmit={handleSaveServings}
                style={{ width: '48px', padding: '2px 4px', fontSize: '12px' }}
              />
              <button className="btn btn-primary btn-sm" onClick={handleSaveServings} style={{ padding: '2px 6px' }}>OK</button>
            </div>
          ) : (
            <button type="button" className="visual-meal-card-chip" onClick={handleEditServings} title={portionWeightTitle(meal, entry.servings) ?? 'Portionen ändern'}>
              {formatValue(entry.servings)} {entry.servings === 1 ? 'Portion' : 'Portionen'}{portionWeight ? `, ${portionWeight}` : ''}
            </button>
          )}
        </div>
      </div>
    </div>
    {/* Not inside the card: its clicks and drags would reach the card through React. */}
    {showRecipeCard && (
      <RecipeDetailModal
        meal={meal}
        servings={entry.servings}
        entryId={entry.id}
        entryDate={entry.date}
        onClose={() => setShowRecipeCard(false)}
      />
    )}
    </>
  );
};

import { useContext, useState } from 'react';
import { useDraggable } from '@dnd-kit/core';
import { DragCopyContext } from '../context/DragCopyContext';
import { useMealPlan } from '../context/MealPlanContext';
import { showToast } from '../utils/toasts';
import type { Meal, MealPlanEntry } from '../types/index.js';

export interface UseMealCellItemActionsProps {
  entry: MealPlanEntry;
  meal: Meal;
}

export function useMealCellItemActions({ entry, meal }: UseMealCellItemActionsProps) {
  const { removeEntry, addMealToSlot, toggleEntryEnabled, updateEntryServings } = useMealPlan();
  const [isEditing, setIsEditing] = useState(false);
  const [editServings, setEditServings] = useState(entry.servings);
  const [showRecipeCard, setShowRecipeCard] = useState(false);

  const copying = useContext(DragCopyContext);
  const storedServings = entry.baseServings ?? entry.servings;

  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, isDragging } = useDraggable({
    id: `entry:${entry.id}`,
    data: { entryId: entry.id, meal, servings: storedServings, sourceDate: entry.date, sourceMealType: entry.mealType },
    disabled: !entry.enabled,
  });

  const dragStyle = transform && !copying
    ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` }
    : undefined;

  const handleRemove = () => {
    removeEntry(entry.id);
    showToast({
      text: `„${meal.name}“ aus dem Plan genommen`,
      action: { label: 'Rückgängig', onClick: () => addMealToSlot(entry.date, entry.mealType, entry.mealId, storedServings) },
    }, 6000);
  };

  const handleToggleEnabled = () => toggleEntryEnabled(entry.id);

  const handleEditServings = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    setEditServings(entry.servings);
    setIsEditing(true);
  };

  const handleSaveServings = () => {
    updateEntryServings(entry.id, editServings);
    setIsEditing(false);
  };

  return {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    dragStyle,
    /** Leaves its place: false while a copy is dragged. */
    isDragging: isDragging && !copying,
    isEditing,
    setIsEditing,
    editServings,
    setEditServings,
    showRecipeCard,
    setShowRecipeCard,
    handleRemove,
    handleToggleEnabled,
    handleEditServings,
    handleSaveServings,
  };
}

import { DndContext, DragOverlay, MouseSensor, TouchSensor, KeyboardSensor, useSensor, useSensors } from '@dnd-kit/core';
import type { DragEndEvent, DragStartEvent } from '@dnd-kit/core';
import { useState, useMemo, type ReactNode } from 'react';
import { useMealPlan } from '../context/MealPlanContext';
import { useIsMobile } from '../hooks/useIsMobile';
import { DateRangeSelector } from './DateRangeSelector';
import { MealHistory } from './MealHistory';
import { ShoppingList } from './ShoppingList';
import { MobileDayView } from './MobileDayView';
import { MobileBottomTabs, type MobileTab } from './MobileBottomTabs';
import { calculateNutritionGap } from '../utils/dailyNutrition';
import { personsForDate } from '../utils/dayPersons';
import type { Meal, MealType, NutritionInfo } from '../types/index.js';
import React from 'react';

// Context to pass tap-to-add handler down to MenuPlanTable cells
export const MenuAddContext = React.createContext<((date: string, mealType: MealType) => void) | null>(null);

interface PlanViewLayoutProps {
  onBack: () => void;
  children: ReactNode;
  planType?: 'weekly' | 'menu';
}

export function PlanViewLayout({ onBack, children, planType = 'weekly' }: PlanViewLayoutProps) {
  const { addMealToSlot, moveEntry, activePlan, allMealsForActivePlan, defaultServings, targetsForDate } = useMealPlan();
  const isMobile = useIsMobile();
  const [activeMeal, setActiveMeal] = useState<Meal | null>(null);
  const [activeTab, setActiveTab] = useState<MobileTab>('plan');
  const [addTarget, setAddTarget] = useState<{ date: string; mealType: MealType } | null>(null);

  // Maus: Drag ab 5px Bewegung. Touch (iPad): erst nach kurzem Halten, damit Scrollen weiter funktioniert.
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }),
    useSensor(KeyboardSensor)
  );

  // Compute nutrition gap for the target date
  const nutritionGap = useMemo<NutritionInfo | null>(() => {
    if (!addTarget || !activePlan) return null;
    const dayTargets = targetsForDate(addTarget.date);
    const dayPersons = personsForDate(activePlan, addTarget.date, defaultServings);
    return calculateNutritionGap(addTarget.date, activePlan.entries || [], allMealsForActivePlan, dayTargets, dayPersons);
  }, [addTarget, activePlan, allMealsForActivePlan, defaultServings, targetsForDate]);

  const handleDragStart = (event: DragStartEvent) => {
    const meal = event.active.data.current?.meal;
    if (meal) {
      setActiveMeal(meal);
    }
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveMeal(null);

    const { active, over } = event;

    if (!over) return;

    const dropData = over.data.current as { date: string; mealType: string } | undefined;
    if (!dropData) return;

    const sourceData = active.data.current as { entryId?: number; sourceDate?: string; sourceMealType?: string } | undefined;

    if (sourceData?.entryId) {
      if (sourceData.sourceDate === dropData.date && sourceData.sourceMealType === dropData.mealType) return;
      moveEntry(sourceData.entryId, dropData.date, dropData.mealType as MealType);
    } else {
      const mealId = active.id as string;
      addMealToSlot(dropData.date, dropData.mealType as MealType, mealId);
    }
  };

  const handleAddRequest = (date: string, mealType: MealType) => {
    setAddTarget({ date, mealType });
  };

  // `servings` comes from the 🥢 wok builder (persons × chosen size); recipes leave it to the
  // slot's default portion (🎯).
  const handleTapSelect = (mealId: string, servings?: number) => {
    if (addTarget) {
      addMealToSlot(addTarget.date, addTarget.mealType, mealId, servings);
      setAddTarget(null);
    }
  };

  const handleCancelAdd = () => {
    setAddTarget(null);
  };

  if (isMobile) {
    // Menüpläne: children direkt rendern + tap-to-add für Rezepte
    if (planType === 'menu') {
      return (
        <div className="plan-view-mobile">
          <DateRangeSelector onBack={onBack} />
          <div style={{ padding: '0 12px 80px' }}>
            {activeTab === 'plan' && (
              <MenuAddContext.Provider value={handleAddRequest}>
                {children}
              </MenuAddContext.Provider>
            )}
            {activeTab === 'shopping' && <ShoppingList defaultExpanded />}
          </div>

          {addTarget && (
            <div className="mobile-recipe-overlay">
              <MealHistory
                tapMode={addTarget}
                onTapSelect={handleTapSelect}
                onCancelTap={handleCancelAdd}
              />
            </div>
          )}

          <MobileBottomTabs activeTab={activeTab} onChange={setActiveTab} />
        </div>
      );
    }

    return (
      <div className="plan-view-mobile">
        <DateRangeSelector onBack={onBack} />

        {activeTab === 'plan' && (
          <MobileDayView onAddRequest={handleAddRequest} />
        )}
        {activeTab === 'shopping' && (
          <ShoppingList defaultExpanded />
        )}

        {/* Rezeptauswahl als Fullscreen-Overlay wenn "+" getippt */}
        {addTarget && (
          <div className="mobile-recipe-overlay">
            <MealHistory
              tapMode={addTarget}
              onTapSelect={handleTapSelect}
              onCancelTap={handleCancelAdd}
              nutritionGap={nutritionGap}
            />
          </div>
        )}

        <MobileBottomTabs activeTab={activeTab} onChange={setActiveTab} />
      </div>
    );
  }

  return (
    <DndContext sensors={sensors} onDragStart={handleDragStart} onDragEnd={handleDragEnd}>
      <div className="plan-view-container">
        <DateRangeSelector onBack={onBack} />

        <div className="meal-plan-grid">
          <div className="meal-plan-grid-main">
            <MenuAddContext.Provider value={handleAddRequest}>
              {children}
            </MenuAddContext.Provider>
          </div>

          <div className="meal-plan-grid-side">
            <MealHistory
              tapMode={addTarget}
              onTapSelect={handleTapSelect}
              onCancelTap={handleCancelAdd}
              nutritionGap={nutritionGap}
            />
          </div>

          <div className="meal-plan-grid-shopping">
            <ShoppingList />
          </div>
        </div>
      </div>

      <DragOverlay>
        {activeMeal ? (
          <div
            style={{
              padding: '12px 16px',
              backgroundColor: 'var(--surface-0)',
              border: '2px solid var(--accent)',
              borderRadius: 'var(--radius-md)',
              boxShadow: 'var(--shadow-lg)',
              cursor: 'grabbing',
            }}
          >
            <div style={{ fontWeight: 'bold', color: 'var(--text-h)' }}>{activeMeal.name}</div>
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

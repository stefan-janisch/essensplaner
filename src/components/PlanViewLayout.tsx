import { DndContext, DragOverlay, MouseSensor, TouchSensor, KeyboardSensor, useSensor, useSensors } from '@dnd-kit/core';
import type { DragEndEvent, DragStartEvent } from '@dnd-kit/core';
import { useState, useMemo, useRef, type ReactNode } from 'react';
import { useMealPlan } from '../context/MealPlanContext';
import { useIsMobile } from '../hooks/useIsMobile';
import { useTopInWindow } from '../hooks/useTopInWindow';
import { PlanHeader } from './PlanHeader';
import { MealHistory } from './MealHistory';
import { ShoppingList } from './ShoppingList';
import { MobileDayView } from './MobileDayView';
import { calculateNutritionGap } from '../utils/dailyNutrition';
import { personsForDate } from '../utils/dayPersons';
import type { Meal, MealPlan, MealType, NutritionInfo } from '../types/index.js';
import React from 'react';

// Context to pass tap-to-add handler down to MenuPlanTable cells
export const MenuAddContext = React.createContext<((date: string, mealType: MealType) => void) | null>(null);

interface PlanViewLayoutProps {
  onBack: () => void;
  onOpenPlan: (plan: MealPlan) => void;
  children: ReactNode;
  planType?: 'weekly' | 'menu';
  /** Desktop: start with the shopping list open (address #einkauf). */
  showShopping?: boolean;
}

export function PlanViewLayout({ onBack, onOpenPlan, children, planType = 'weekly', showShopping = false }: PlanViewLayoutProps) {
  const { addMealToSlot, moveEntry, activePlan, allMealsForActivePlan, defaultServings, targetsForDate } = useMealPlan();
  const isMobile = useIsMobile();
  const [activeMeal, setActiveMeal] = useState<Meal | null>(null);
  const [shoppingOpen, setShoppingOpen] = useState(showShopping);
  const shoppingRef = useRef<HTMLDivElement>(null);
  const [addTarget, setAddTarget] = useState<{ date: string; mealType: MealType } | null>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const sideRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  useTopInWindow(gridRef, sideRef, !isMobile);
  /** Where the plan was scrolled to when „+ Rezept“ jumped to the recipes below it. */
  const planScroll = useRef<number | null>(null);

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
    // Recipes below the plan instead of beside it (iPad portrait): go there, and back after the choice.
    const main = mainRef.current, side = sideRef.current;
    if (main && side && side.offsetTop >= main.offsetTop + main.offsetHeight) {
      planScroll.current = window.scrollY;
      side.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const closeAdd = () => {
    setAddTarget(null);
    if (planScroll.current !== null) window.scrollTo({ top: planScroll.current, behavior: 'smooth' });
    planScroll.current = null;
  };

  // `servings` comes from the 🥢 wok builder (persons × chosen size); recipes leave it to the
  // slot's default portion (🎯).
  const handleTapSelect = (mealId: string, servings?: number) => {
    if (addTarget) {
      addMealToSlot(addTarget.date, addTarget.mealType, mealId, servings);
      closeAdd();
    }
  };

  const openShopping = () => {
    setShoppingOpen(true);
    shoppingRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const header = <PlanHeader onBack={onBack} onOpenPlan={onOpenPlan} onShowShopping={openShopping} />;

  // Phone: one day per page; the shopping list is a page of its own (bottom bar).
  if (isMobile) {
    return (
      <div className="plan-view-mobile">
        {header}
        {planType === 'menu'
          ? <MenuAddContext.Provider value={handleAddRequest}>{children}</MenuAddContext.Provider>
          : <MobileDayView key={activePlan?.id} onAddRequest={handleAddRequest} />}
        {addTarget && (
          <div className="mobile-recipe-overlay">
            <MealHistory
              tapMode={addTarget}
              onTapSelect={handleTapSelect}
              onCancelTap={closeAdd}
              nutritionGap={nutritionGap}
            />
          </div>
        )}
      </div>
    );
  }

  return (
    <DndContext sensors={sensors} onDragStart={handleDragStart} onDragEnd={handleDragEnd}>
      <div className="plan-view-container">
        {header}

        <div className="meal-plan-grid" ref={gridRef}>
          <div className="meal-plan-grid-main" ref={mainRef}>
            <MenuAddContext.Provider value={handleAddRequest}>
              {children}
            </MenuAddContext.Provider>
          </div>

          <div className="meal-plan-grid-side" ref={sideRef}>
            <MealHistory
              tapMode={addTarget}
              onTapSelect={handleTapSelect}
              onCancelTap={closeAdd}
              nutritionGap={nutritionGap}
            />
          </div>

          <div className="meal-plan-grid-shopping" ref={shoppingRef}>
            <ShoppingList expanded={shoppingOpen} onExpandedChange={setShoppingOpen} />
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

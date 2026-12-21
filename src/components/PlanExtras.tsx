import { useState } from 'react';
import type { FormEvent } from 'react';
import { useDroppable } from '@dnd-kit/core';
import { Plus } from 'lucide-react';
import { useMealPlan } from '../context/MealPlanContext';
import type { ExtraItem } from '../types/index.js';
import { ExtraItemRow, MealCellItem } from './MealPlanTable';

const CATEGORIES: { value: ExtraItem['category']; label: string }[] = [
  { value: 'snacks', label: 'Snacks' },
  { value: 'drinks', label: 'Getränke' },
  { value: 'misc', label: 'Sonstiges' },
];
const UNITS = ['Stück', 'Packung', 'Flasche', 'Dose', 'g', 'kg', 'ml', 'l'];

/**
 * „Zusätzlich einkaufen“: things for the whole plan that only go on the shopping list (no day, no
 * nutrition). Recipes dropped here (`date` „_extras“) are bought as well.
 */
export function PlanExtras() {
  const { activePlan, addExtra, allMealsForActivePlan } = useMealPlan();
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [unit, setUnit] = useState(UNITS[0]);
  const [category, setCategory] = useState<ExtraItem['category']>('drinks');
  const { setNodeRef, isOver } = useDroppable({ id: '_extras-misc', data: { date: '_extras', mealType: 'misc' } });

  const extras = (activePlan?.extras || []).filter(e => !e.courseId);
  const recipes = (activePlan?.entries || []).filter(e => e.date === '_extras');

  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    addExtra(category, name.trim(), parseFloat(amount.replace(',', '.')) || 1, unit);
    setName('');
    setAmount('');
    setUnit(UNITS[0]);
  };

  return (
    <section ref={setNodeRef} className={`plan-extras${isOver ? ' is-over' : ''}`} aria-label="Zusätzlich einkaufen">
      <form onSubmit={add}>
        <strong>Zusätzlich einkaufen</strong>
        <input className="input plan-extras-name" type="text" placeholder="z. B. Mineralwasser" aria-label="Was" value={name} onChange={e => setName(e.target.value)} />
        <input className="input plan-extras-amount" type="text" inputMode="decimal" placeholder="Menge" aria-label="Menge" value={amount} onChange={e => setAmount(e.target.value)} />
        <select className="input" aria-label="Einheit" value={unit} onChange={e => setUnit(e.target.value)}>
          {UNITS.map(u => <option key={u}>{u}</option>)}
        </select>
        <select className="input" aria-label="Gruppe" value={category} onChange={e => setCategory(e.target.value as ExtraItem['category'])}>
          {CATEGORIES.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
        </select>
        <button type="submit" className="btn btn-outline" disabled={!name.trim()}><Plus size={16} aria-hidden /> Hinzufügen</button>
      </form>
      {(extras.length > 0 || recipes.length > 0) && (
        <div className="plan-extras-list">
          {recipes.map(entry => {
            const meal = allMealsForActivePlan.find(m => m.id === entry.mealId);
            return meal && <MealCellItem key={entry.id} entry={entry} meal={meal} />;
          })}
          {extras.map(item => <ExtraItemRow key={item.id} item={item} category={CATEGORIES.find(c => c.value === item.category)?.label} />)}
        </div>
      )}
    </section>
  );
}

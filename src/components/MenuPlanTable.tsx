import { useContext, useState } from 'react';
import type { FormEvent } from 'react';
import { useDroppable } from '@dnd-kit/core';
import { Carrot, Check, Pencil, Plus, StickyNote, Trash2, Wine } from 'lucide-react';
import { useMealPlan } from '../context/MealPlanContext';
import { useMealCellItemActions } from '../hooks/useMealCellItemActions';
import { EXTRA_UNITS } from '../constants/extraUnits';
import { formatValue, wrappableName } from '../utils/displayFormat';
import type { Meal, MealPlanEntry, MenuCourse } from '../types/index.js';
import { ActionMenu } from './ActionMenu';
import { ExtraItemRow, PlanMealMenu } from './MealPlanTable';
import { MenuAddContext } from './PlanViewLayout';
import { RecipeDetailModal } from './RecipeDetail';
import { ServingsInput } from './ServingsInput';

/** A recipe of a course: the name opens it, the portions are changed in place, the rest is in its ⋯. */
function CourseMeal({ entry, meal }: { entry: MealPlanEntry; meal: Meal }) {
  const {
    attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging, dragStyle, isEditing, editServings, setEditServings,
    showRecipeCard, setShowRecipeCard, handleSaveServings, handleRemove, handleEditServings, handleToggleEnabled,
  } = useMealCellItemActions({ entry, meal });
  return (
    <div ref={setNodeRef} className={`course-meal${entry.enabled ? '' : ' is-cooked'}`} style={{ ...dragStyle, opacity: isDragging ? 0.5 : undefined }}>
      <div ref={setActivatorNodeRef} className="course-meal-drag" {...listeners} {...attributes} role="group" aria-label={`${meal.name} verschieben`}>
        <button type="button" className="course-meal-name" onClick={() => setShowRecipeCard(true)}>
          {!entry.enabled && <Check size={18} aria-label="Gekocht" />}
          {wrappableName(meal.name)}
        </button>
      </div>
      <div className="course-meal-line">
        {isEditing ? (
          <>
            <ServingsInput value={editServings} onChange={setEditServings} onSubmit={handleSaveServings} style={{ width: '72px' }} />
            <button type="button" className="btn btn-primary btn-sm" onClick={handleSaveServings}>OK</button>
          </>
        ) : (
          <>
            <button type="button" className="plan-meal-meta" onClick={handleEditServings} title="Portionen ändern">
              {formatValue(entry.servings)} {entry.servings === 1 ? 'Portion' : 'Portionen'}
            </button>
            <PlanMealMenu entry={entry} meal={meal} onServings={handleEditServings} onToggle={handleToggleEnabled} onRemove={handleRemove} />
          </>
        )}
      </div>
      {showRecipeCard && (
        <RecipeDetailModal meal={meal} servings={entry.servings} entryId={entry.id} entryDate={entry.date} onClose={() => setShowRecipeCard(false)} />
      )}
    </div>
  );
}

/** Something without a recipe: a bottle of wine, bread for the soup. It also goes on the shopping list. */
function ExtraForm({ course, category, onClose }: { course: MenuCourse; category: 'food' | 'drinks'; onClose: () => void }) {
  const { addExtra } = useMealPlan();
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [unit, setUnit] = useState(category === 'drinks' ? 'Flasche' : 'Stück');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    addExtra(category, name.trim(), parseFloat(amount.replace(',', '.')) || 1, unit, course.id);
    onClose();
  };
  return (
    <form className="course-form" onSubmit={submit} onKeyDown={e => { if (e.key === 'Escape') onClose(); }}>
      <input className="input" type="text" autoFocus aria-label={category === 'drinks' ? 'Getränk' : 'Zutat'} placeholder={category === 'drinks' ? 'Getränk, z. B. Weißwein' : 'z. B. Baguette'} value={name} onChange={e => setName(e.target.value)} />
      <input className="input is-amount" type="text" inputMode="decimal" aria-label="Menge" placeholder="1" value={amount} onChange={e => setAmount(e.target.value)} />
      <select className="input" aria-label="Einheit" value={unit} onChange={e => setUnit(e.target.value)}>{EXTRA_UNITS.map(u => <option key={u}>{u}</option>)}</select>
      <div className="course-form-actions">
        <button type="button" className="btn btn-ghost" onClick={onClose}>Abbrechen</button>
        <button type="submit" className="btn btn-primary" disabled={!name.trim()}>Hinzufügen</button>
      </div>
    </form>
  );
}

/** Name or note of a course. */
function TextForm({ label, value, multiline, onSave, onClose }: { label: string; value: string; multiline?: boolean; onSave: (value: string) => void; onClose: () => void }) {
  const [text, setText] = useState(value);
  const save = () => { onSave(text.trim()); onClose(); };
  return (
    <form className="course-form" onSubmit={e => { e.preventDefault(); save(); }} onKeyDown={e => { if (e.key === 'Escape') onClose(); }}>
      {multiline
        ? <textarea className="textarea" autoFocus rows={3} aria-label={label} placeholder={label} value={text} onChange={e => setText(e.target.value)} />
        : <input className="input" type="text" autoFocus aria-label={label} value={text} onChange={e => setText(e.target.value)} onFocus={e => e.target.select()} />}
      <div className="course-form-actions">
        <button type="button" className="btn btn-ghost" onClick={onClose}>Abbrechen</button>
        <button type="submit" className="btn btn-primary">Übernehmen</button>
      </div>
    </form>
  );
}

type Editing = 'name' | 'note' | 'food' | 'drinks';

function CourseCard({ course }: { course: MenuCourse }) {
  const { activePlan, allMealsForActivePlan, updateCourse, removeCourse } = useMealPlan();
  const addRecipe = useContext(MenuAddContext);
  const [editing, setEditing] = useState<Editing | null>(null);
  const date = `course_${course.id}`;
  const { setNodeRef: setFoodRef, isOver: overFood } = useDroppable({ id: `${date}-food`, data: { date, mealType: 'food' } });
  const { setNodeRef: setDrinksRef, isOver: overDrinks, active: dragged } = useDroppable({ id: `${date}-drinks`, data: { date, mealType: 'drinks' } });

  const mealsById = new Map(allMealsForActivePlan.map(m => [m.id, m]));
  const planned = (activePlan?.entries || [])
    .filter(e => e.date === date)
    .flatMap(entry => { const meal = mealsById.get(entry.mealId); return meal ? [{ entry, meal }] : []; });
  const dishes = planned.filter(p => p.entry.mealType !== 'drinks');
  const drinkRecipes = planned.filter(p => p.entry.mealType === 'drinks');
  const extras = (activePlan?.extras || []).filter(e => e.courseId === course.id);
  const foodExtras = extras.filter(e => e.category !== 'drinks');
  const drinkExtras = extras.filter(e => e.category === 'drinks');
  const photos = dishes.flatMap(d => (d.meal.photoUrl ? [d.meal.photoUrl] : [])).slice(0, 2);
  const close = () => setEditing(null);
  const sideEmpty = drinkRecipes.length + drinkExtras.length === 0 && !course.comment && editing !== 'note';

  return (
    <article className={`course${overFood ? ' is-over' : ''}`} aria-label={course.label}>
      <div className={`course-photo${dishes.length === 0 ? ' is-empty' : ''}`} aria-hidden>
        {photos.length > 0
          ? photos.map(url => <img key={url} src={url} alt="" loading="lazy" />)
          : dishes.length > 0 && <div className="recipe-card-photo-placeholder" />}
      </div>

      <div className="course-main" ref={setFoodRef}>
        {editing === 'name'
          ? <TextForm label="Name des Gangs" value={course.label} onSave={label => { if (label && label !== course.label) updateCourse(course.id, { label }); }} onClose={close} />
          : <h3>{course.label}</h3>}
        {dishes.map(d => <CourseMeal key={d.entry.id} {...d} />)}
        {foodExtras.map(item => <ExtraItemRow key={item.id} item={item} />)}
        {dishes.length === 0 && foodExtras.length === 0 && <p className="course-empty">Noch kein Rezept</p>}
        {editing === 'food' || editing === 'drinks'
          ? <ExtraForm course={course} category={editing} onClose={close} />
          : (
            <div className="course-actions">
              {addRecipe && <button type="button" className="slot-add" onClick={() => addRecipe(date, 'food')}><Plus size={17} aria-hidden /> Rezept</button>}
              <button type="button" className="slot-add" onClick={() => setEditing('drinks')}><Plus size={17} aria-hidden /> Getränk</button>
            </div>
          )}
      </div>

      <div className={`course-side${overDrinks ? ' is-over' : ''}${sideEmpty ? ' is-empty' : ''}`} ref={setDrinksRef}>
        {sideEmpty && dragged && <p className="course-drop">Getränk hierher ziehen</p>}
        {drinkRecipes.map(d => <CourseMeal key={d.entry.id} {...d} />)}
        {drinkExtras.map(item => <ExtraItemRow key={item.id} item={item} />)}
        {editing === 'note'
          ? <TextForm label="Notiz" multiline value={course.comment} onSave={comment => { if (comment !== course.comment) updateCourse(course.id, { comment }); }} onClose={close} />
          : course.comment && <button type="button" className="course-note" onClick={() => setEditing('note')} title="Notiz ändern"><StickyNote size={16} aria-hidden /><span>{course.comment}</span></button>}
      </div>

      <ActionMenu className="icon-btn course-menu" label={`Mehr zu „${course.label}“`} items={[
        { label: course.comment ? 'Notiz ändern' : 'Notiz', icon: StickyNote, hint: 'nur für dich, nicht auf der Menükarte', onSelect: () => setEditing('note') },
        { label: 'Zutat oder Beilage', icon: Carrot, hint: 'ohne Rezept, kommt auf die Einkaufsliste', onSelect: () => setEditing('food') },
        addRecipe && { label: 'Getränk aus deinen Rezepten', icon: Wine, onSelect: () => addRecipe(date, 'drinks') },
        { label: 'Umbenennen', icon: Pencil, onSelect: () => setEditing('name') },
        { label: 'Gang entfernen', icon: Trash2, danger: true, separator: true, onSelect: () => removeCourse(course.id) },
      ]} />
    </article>
  );
}

/** Menu plan: one card per course with its photo, the dishes, and drinks and note beside them. */
export function MenuPlanTable() {
  const { activePlan, addCourse } = useMealPlan();
  if (!activePlan) return <p className="empty-hint">Bitte wähle einen Menüplan aus.</p>;

  const courses = [...(activePlan.courses || [])].sort((a, b) => a.sortOrder - b.sortOrder);
  return (
    <div className="courses">
      {courses.map(course => <CourseCard key={course.id} course={course} />)}
      <button type="button" className="btn btn-outline courses-add" onClick={addCourse}><Plus size={17} aria-hidden /> Gang</button>
    </div>
  );
}

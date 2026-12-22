/**
 * A set of plan changes applied as one (POST /api/plans/:id/changes, the proposals of the plan chat):
 * all of them or none, in one transaction. Answers with the operations that take them back, so
 * „Rückgängig“ is the same call with the returned list. Checks: scripts/test-plan-chat.js.
 *
 *   add      { date, mealType, mealId, servings }          restore { entry }  (undo of remove)
 *   update   { entryId, mealId?, servings?, date?, mealType? }     remove { entryId }
 *   persons  { date, persons|null }    note { date, mealType, note }
 *   disable  { date, mealType, disabled }    exclude { name, excluded }
 *   extra    { category, name, amount, unit, courseId? }   removeExtra { extraId }
 *   rename   { oldNames, newName }  (all recipes of the user)   renameBack { items, from }
 *
 * Personal entries (☕) are never touched.
 */
import db from './db.js';
import { renameIngredient, renameBack } from './ingredientRename.js';

export const MAX_CHANGES = 120;
const MEAL_TYPES = new Set(['breakfast', 'lunch', 'dinner', 'snacks', 'drinks', 'misc', 'food']);
const EXTRA_CATEGORIES = new Set(['snacks', 'drinks', 'misc', 'food']);
const MAX_SERVINGS = 500;

/** A change that cannot be applied; its message is shown to the user. */
export class ChangeError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const q = sql => db.prepare(sql);
const entryStmt = q('SELECT * FROM meal_plan_entries WHERE id = ? AND plan_id = ? AND personal_user_id IS NULL');
const entryIdTaken = q('SELECT 1 FROM meal_plan_entries WHERE id = ?');
const courseStmt = q('SELECT 1 FROM menu_courses WHERE id = ? AND plan_id = ?');
const insertEntry = q('INSERT INTO meal_plan_entries (id, plan_id, date, meal_type, meal_id, servings, enabled) VALUES (?, ?, ?, ?, ?, ?, ?)');
const updateEntry = q('UPDATE meal_plan_entries SET meal_id = ?, servings = ?, date = ?, meal_type = ? WHERE id = ?');
const deleteEntry = q('DELETE FROM meal_plan_entries WHERE id = ?');
const deleteLogs = q('DELETE FROM nutrition_logs WHERE entry_id = ? AND user_id = ?');
const personsStmt = q('SELECT persons FROM plan_day_persons WHERE plan_id = ? AND date = ?');
const setPersons = q(`INSERT INTO plan_day_persons (plan_id, date, persons) VALUES (?, ?, ?)
  ON CONFLICT(plan_id, date) DO UPDATE SET persons = excluded.persons`);
const clearPersons = q('DELETE FROM plan_day_persons WHERE plan_id = ? AND date = ?');
const noteStmt = q('SELECT note FROM plan_slot_notes WHERE plan_id = ? AND date = ? AND meal_type = ?');
const setNote = q(`INSERT INTO plan_slot_notes (plan_id, date, meal_type, note) VALUES (?, ?, ?, ?)
  ON CONFLICT(plan_id, date, meal_type) DO UPDATE SET note = excluded.note`);
const clearNote = q('DELETE FROM plan_slot_notes WHERE plan_id = ? AND date = ? AND meal_type = ?');
const disabledStmt = q('SELECT id FROM disabled_slots WHERE plan_id = ? AND date = ? AND meal_type = ?');
const setDisabled = q('INSERT INTO disabled_slots (plan_id, date, meal_type) VALUES (?, ?, ?)');
const clearDisabled = q('DELETE FROM disabled_slots WHERE id = ?');
const excludedStmt = q('SELECT id FROM excluded_shopping_ingredients WHERE plan_id = ? AND ingredient_name = ?');
const setExcluded = q('INSERT INTO excluded_shopping_ingredients (plan_id, ingredient_name) VALUES (?, ?)');
const clearExcluded = q('DELETE FROM excluded_shopping_ingredients WHERE id = ?');
const insertExtra = q('INSERT INTO plan_extras (plan_id, category, name, amount, unit, course_id) VALUES (?, ?, ?, ?, ?, ?)');
const extraStmt = q('SELECT * FROM plan_extras WHERE id = ? AND plan_id = ?');
const deleteExtra = q('DELETE FROM plan_extras WHERE id = ?');

const text = (value, max) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/**
 * `mayUseMeal(mealId)`: may this recipe be planned here (isPlanMemberMeal)? `lenient` (undo): what
 * somebody changed or removed in the meantime is skipped instead of failing everything.
 * → `{ undo, renamedMealIds }`
 */
export function applyPlanChanges({ plan, userId, ops, mayUseMeal, lenient = false }) {
  if (!Array.isArray(ops) || ops.length === 0 || ops.length > MAX_CHANGES) {
    throw new ChangeError(`Erwartet werden 1 bis ${MAX_CHANGES} Änderungen`);
  }

  const dateOf = value => {
    if (typeof value === 'string') {
      if (/^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))) return value;
      const course = /^course_(\d{1,12})$/.exec(value);
      if (course && courseStmt.get(Number(course[1]), plan.id)) return value;
    }
    throw new ChangeError('Diesen Tag gibt es im Plan nicht');
  };
  const typeOf = value => {
    if (MEAL_TYPES.has(value)) return value;
    throw new ChangeError('Unbekannte Mahlzeit');
  };
  const servingsOf = value => {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0 && n <= MAX_SERVINGS) return n;
    throw new ChangeError('Ungültige Portionszahl');
  };
  const mealOf = value => {
    if (mayUseMeal(value)) return value;
    throw new ChangeError('Rezept nicht gefunden', 404);
  };
  const entryOf = id => {
    const row = Number.isInteger(id) ? entryStmt.get(id, plan.id) : undefined;
    if (!row) throw new ChangeError('Der Plan wurde inzwischen geändert: Ein Eintrag ist nicht mehr da.', 409);
    return row;
  };

  const renamedMealIds = new Set();
  // Each returns the operation(s) that take it back.
  const handlers = {
    add(op) {
      const date = dateOf(op.date), type = typeOf(op.mealType);
      const id = Number(insertEntry.run(null, plan.id, date, type, mealOf(op.mealId), servingsOf(op.servings), 1).lastInsertRowid);
      // A slot marked „fällt aus“ is planned again.
      return [{ type: 'remove', entryId: id }, ...handlers.disable({ date, mealType: type, disabled: false })];
    },
    restore({ entry }) {
      if (!Number.isInteger(entry?.id) || entry.id < 1 || entryIdTaken.get(entry.id)) throw new ChangeError('Eintrag ist schon vorhanden', 409);
      insertEntry.run(entry.id, plan.id, dateOf(entry.date), typeOf(entry.mealType), mealOf(entry.mealId), servingsOf(entry.servings), entry.enabled === false ? 0 : 1);
      return [{ type: 'remove', entryId: entry.id }];
    },
    update(op) {
      const row = entryOf(op.entryId);
      updateEntry.run(
        op.mealId === undefined ? row.meal_id : mealOf(op.mealId),
        op.servings === undefined ? row.servings : servingsOf(op.servings),
        op.date === undefined ? row.date : dateOf(op.date),
        op.mealType === undefined ? row.meal_type : typeOf(op.mealType),
        row.id,
      );
      return [{ type: 'update', entryId: row.id, mealId: row.meal_id, servings: row.servings, date: row.date, mealType: row.meal_type }];
    },
    remove(op) {
      const row = entryOf(op.entryId);
      deleteEntry.run(row.id);
      // As in DELETE /entries/:id: what is taken out of the plan leaves the report too.
      deleteLogs.run(row.id, userId);
      return [{ type: 'restore', entry: { id: row.id, date: row.date, mealType: row.meal_type, mealId: row.meal_id, servings: row.servings, enabled: row.enabled === 1 } }];
    },
    persons(op) {
      const date = dateOf(op.date);
      const before = personsStmt.get(plan.id, date)?.persons ?? null;
      if (op.persons === null) clearPersons.run(plan.id, date);
      else {
        const n = Math.round(Number(op.persons));
        if (!(n >= 1 && n <= 50)) throw new ChangeError('Ungültige Personenzahl');
        setPersons.run(plan.id, date, n);
      }
      return [{ type: 'persons', date, persons: before }];
    },
    note(op) {
      const date = dateOf(op.date), type = typeOf(op.mealType);
      const before = noteStmt.get(plan.id, date, type)?.note ?? '';
      const note = typeof op.note === 'string' ? op.note.trim().slice(0, 1000) : '';
      if (note) setNote.run(plan.id, date, type, note);
      else clearNote.run(plan.id, date, type);
      return [{ type: 'note', date, mealType: type, note: before }];
    },
    disable(op) {
      const date = dateOf(op.date), type = typeOf(op.mealType);
      const row = disabledStmt.get(plan.id, date, type);
      if (!!row === !!op.disabled) return [];
      if (row) clearDisabled.run(row.id);
      else setDisabled.run(plan.id, date, type);
      return [{ type: 'disable', date, mealType: type, disabled: !!row }];
    },
    exclude(op) {
      const name = text(op.name, 200).toLowerCase();
      if (!name) throw new ChangeError('Zutat fehlt');
      const row = excludedStmt.get(plan.id, name);
      if (!!row === !!op.excluded) return [];
      if (row) clearExcluded.run(row.id);
      else setExcluded.run(plan.id, name);
      return [{ type: 'exclude', name, excluded: !!row }];
    },
    extra(op) {
      const name = text(op.name, 200);
      const amount = Number(op.amount);
      if (!name || !EXTRA_CATEGORIES.has(op.category) || !(amount > 0 && amount <= 100_000)) throw new ChangeError('Ungültiger Zusatzeinkauf');
      if (op.courseId !== undefined) dateOf(`course_${op.courseId}`);
      const id = Number(insertExtra.run(plan.id, op.category, name, amount, text(op.unit, 30) || 'Stück', op.courseId ?? null).lastInsertRowid);
      return [{ type: 'removeExtra', extraId: id }];
    },
    removeExtra(op) {
      const row = Number.isInteger(op.extraId) ? extraStmt.get(op.extraId, plan.id) : undefined;
      if (!row) throw new ChangeError('Eintrag nicht gefunden', 404);
      deleteExtra.run(row.id);
      return [{ type: 'extra', category: row.category, name: row.name, amount: row.amount, unit: row.unit, ...(row.course_id ? { courseId: row.course_id } : {}) }];
    },
    rename(op) {
      const newName = text(op.newName, 200);
      const oldNames = (Array.isArray(op.oldNames) ? op.oldNames.slice(0, 50) : []).filter(n => typeof n === 'string' && n.trim() && n !== newName);
      if (!newName || oldNames.length === 0) throw new ChangeError('Zutat fehlt');
      const { mealIds, back } = renameIngredient(userId, oldNames, newName);
      mealIds.forEach(id => renamedMealIds.add(id));
      return back.length ? [{ type: 'renameBack', items: back, from: newName }] : [];
    },
    renameBack(op) {
      renameBack(userId, Array.isArray(op.items) ? op.items.slice(0, 2000) : [], op.from).forEach(id => renamedMealIds.add(id));
      return [];
    },
  };

  const run = db.transaction(() => {
    const undo = [];
    for (const op of ops) {
      if (!op || !Object.hasOwn(handlers, op.type)) throw new ChangeError('Unbekannte Änderung');
      try {
        undo.unshift(...handlers[op.type](op));
      } catch (err) {
        if (!lenient || !(err instanceof ChangeError)) throw err;
      }
    }
    return undo;
  });
  return { undo: run(), renamedMealIds: [...renamedMealIds] };
}

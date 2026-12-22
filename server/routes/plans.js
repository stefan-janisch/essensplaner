import { Router } from 'express';
import crypto from 'crypto';
import db from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { rowToMeal } from '../utils/transformers.js';
import { linkedRecipeRows } from '../linkedRecipes.js';
import { applyPlanChanges, ChangeError } from '../planChanges.js';
import { fillCoffeeHabit, resolveToday, setCoffeeCount, isDate, ownDrinkStmt } from '../coffee.js';

const router = Router();
router.use(requireAuth);

function rowToEntry(row) {
  return {
    id: row.id,
    date: row.date,
    mealType: row.meal_type,
    mealId: row.meal_id,
    servings: row.servings,
    enabled: row.enabled === 1,
    personal: row.personal_user_id != null || undefined,
  };
}

function rowToExtra(row) {
  return {
    id: row.id,
    category: row.category,
    name: row.name,
    amount: row.amount,
    unit: row.unit,
    enabled: row.enabled === 1,
    courseId: row.course_id || undefined,
  };
}

function rowToCourse(row) {
  return {
    id: row.id,
    sortOrder: row.sort_order,
    label: row.label,
    comment: row.comment,
  };
}

// „Für große Esser“: the steps of src/utils/planPortions.ts.
const PORTION_FACTORS = [1, 1.25, 1.5];

function rowToPlan(row, userId) {
  return {
    id: row.id,
    name: row.name,
    planType: row.plan_type || 'weekly',
    startDate: row.start_date,
    endDate: row.end_date,
    archived: row.archived === 1,
    defaultServings: row.default_servings || undefined,
    portionFactor: row.portion_factor || 1,
    createdAt: row.created_at,
    isOwner: row.user_id === userId,
    ownerEmail: row.owner_email || null,
  };
}

// Verify plan belongs to user (as owner or collaborator)
function getPlanForUser(planId, userId) {
  return db.prepare(`
    SELECT mp.* FROM meal_plans mp
    WHERE mp.id = ?
    AND (mp.user_id = ? OR EXISTS (
      SELECT 1 FROM plan_collaborators pc WHERE pc.plan_id = mp.id AND pc.user_id = ?
    ))
  `).get(planId, userId, userId);
}

// A plan entry may only reference a meal of a plan member (owner or collaborator) — otherwise
// GET /:planId would hand out any recipe whose id someone knows.
const memberMealStmt = db.prepare(`
  SELECT 1 FROM meals m
  WHERE m.id = ?
  AND (m.user_id = ? OR m.user_id IN (SELECT pc.user_id FROM plan_collaborators pc WHERE pc.plan_id = ?))
`);
function isPlanMemberMeal(plan, mealId) {
  return typeof mealId === 'string' && !!memberMealStmt.get(mealId, plan.user_id, plan.id);
}

// Check if user is the owner of a plan
function isOwner(planId, userId) {
  const plan = db.prepare('SELECT user_id FROM meal_plans WHERE id = ?').get(planId);
  return plan && plan.user_id === userId;
}

// List all plans (owned + collaborated)
router.get('/', (req, res) => {
  const rows = db.prepare(`
    SELECT mp.*, u.email AS owner_email FROM meal_plans mp
    JOIN users u ON u.id = mp.user_id
    WHERE mp.user_id = ?
    UNION
    SELECT mp.*, u.email AS owner_email FROM meal_plans mp
    JOIN plan_collaborators pc ON pc.plan_id = mp.id
    JOIN users u ON u.id = mp.user_id
    WHERE pc.user_id = ?
    ORDER BY created_at DESC
  `).all(req.userId, req.userId);

  // Meals only: neither personal cups of coffee nor single ingredients.
  const entryCountStmt = db.prepare(`
    SELECT COUNT(*) as cnt FROM meal_plan_entries e JOIN meals m ON m.id = e.meal_id
    WHERE e.plan_id = ? AND e.personal_user_id IS NULL AND m.is_ingredient = 0
  `);
  const collabStmt = db.prepare(`
    SELECT u.id, u.email FROM plan_collaborators pc
    JOIN users u ON u.id = pc.user_id
    WHERE pc.plan_id = ?
  `);

  res.json(rows.map(r => ({
    ...rowToPlan(r, req.userId),
    entryCount: entryCountStmt.get(r.id).cnt,
    collaborators: collabStmt.all(r.id),
  })));
});

// Create plan
router.post('/', (req, res) => {
  try {
    const { name, startDate, endDate, planType, defaultServings } = req.body;

    if (!name) {
      return res.status(400).json({ error: 'Name ist erforderlich' });
    }

    const type = planType === 'menu' ? 'menu' : 'weekly';
    const result = db.prepare(
      'INSERT INTO meal_plans (user_id, name, plan_type, start_date, end_date, default_servings) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(req.userId, name, type, startDate || null, endDate || null, defaultServings || null);

    // For menu plans, create 3 default courses
    if (type === 'menu') {
      const insertCourse = db.prepare(
        'INSERT INTO menu_courses (plan_id, sort_order, label) VALUES (?, ?, ?)'
      );
      insertCourse.run(result.lastInsertRowid, 1, 'Gang 1');
      insertCourse.run(result.lastInsertRowid, 2, 'Gang 2');
      insertCourse.run(result.lastInsertRowid, 3, 'Gang 3');
    }

    const plan = db.prepare('SELECT mp.*, u.email AS owner_email FROM meal_plans mp JOIN users u ON u.id = mp.user_id WHERE mp.id = ?').get(result.lastInsertRowid);
    const response = rowToPlan(plan, req.userId);

    if (type === 'menu') {
      response.courses = db.prepare('SELECT * FROM menu_courses WHERE plan_id = ? ORDER BY sort_order').all(result.lastInsertRowid).map(rowToCourse);
    }

    res.status(201).json(response);
  } catch (err) {
    console.error('Create plan error:', err);
    res.status(500).json({ error: 'Plan konnte nicht erstellt werden' });
  }
});

/** The plan as the client keeps it: entries, extras, notes … and the meals of other members. */
function planDetails(plan, userId) {
  // Personal entries (coffee) of other members of a shared plan stay private.
  const entries = db.prepare(
    'SELECT * FROM meal_plan_entries WHERE plan_id = ? AND (personal_user_id IS NULL OR personal_user_id = ?) ORDER BY date, meal_type'
  ).all(plan.id, userId);

  // Get user's own meal IDs
  const userMealIds = new Set(
    db.prepare('SELECT id FROM meals WHERE user_id = ?').all(userId).map(r => r.id)
  );

  // Find foreign meal IDs referenced in entries
  const foreignMealIds = [...new Set(
    entries.map(e => e.meal_id).filter(id => id && !userMealIds.has(id))
  )];

  // Load foreign meals, with the recipes they link to (the shopping list needs their ingredients)
  const foreignRows = foreignMealIds.map(id =>
    db.prepare('SELECT * FROM meals WHERE id = ?').get(id)
  ).filter(Boolean).flatMap(row => [row, ...linkedRecipeRows(row).map(l => l.row)]);
  const sharedMeals = [...new Map(foreignRows.map(row => [row.id, rowToMeal(row)])).values()];

  // Get collaborators
  const collaborators = db.prepare(`
    SELECT u.id, u.email FROM plan_collaborators pc
    JOIN users u ON u.id = pc.user_id
    WHERE pc.plan_id = ?
  `).all(plan.id);

  const extras = db.prepare(
    'SELECT * FROM plan_extras WHERE plan_id = ?'
  ).all(plan.id);

  const courses = db.prepare(
    'SELECT * FROM menu_courses WHERE plan_id = ? ORDER BY sort_order'
  ).all(plan.id);

  const disabledSlots = db.prepare(
    'SELECT date, meal_type FROM disabled_slots WHERE plan_id = ?'
  ).all(plan.id).map(r => ({ date: r.date, mealType: r.meal_type }));

  const slotNotes = db.prepare(
    'SELECT date, meal_type, note FROM plan_slot_notes WHERE plan_id = ?'
  ).all(plan.id).map(r => ({ date: r.date, mealType: r.meal_type, note: r.note }));

  const dayPersons = db.prepare(
    'SELECT date, persons FROM plan_day_persons WHERE plan_id = ?'
  ).all(plan.id);

  const excludedIngredients = planNames('excluded_shopping_ingredients', plan.id);
  const pantryBuys = planNames('shopping_pantry_buys', plan.id);

  const ownerRow = db.prepare('SELECT email FROM users WHERE id = ?').get(plan.user_id);

  return {
    ...rowToPlan(plan, userId),
    ownerEmail: ownerRow?.email || null,
    entries: entries.map(rowToEntry),
    extras: extras.map(rowToExtra),
    courses: courses.map(rowToCourse),
    disabledSlots,
    slotNotes,
    dayPersons,
    excludedIngredients,
    pantryBuys,
    sharedMeals,
    collaborators,
  };
}

// Get plan with entries + sharedMeals + collaborators
router.get('/:planId', (req, res) => {
  const plan = getPlanForUser(req.params.planId, req.userId);
  if (!plan) {
    return res.status(404).json({ error: 'Plan nicht gefunden' });
  }
  fillCoffeeHabit(plan, req.userId, resolveToday(req.query.today));
  res.json(planDetails(plan, req.userId));
});

// 💬 Several changes at once, all or none (server/planChanges.js). `undo: true` = `ops` is the
// undo list of an earlier call: what is gone in the meantime is skipped.
router.post('/:planId/changes', (req, res) => {
  const plan = getPlanForUser(req.params.planId, req.userId);
  if (!plan) return res.status(404).json({ error: 'Plan nicht gefunden' });
  try {
    const { undo, renamedMealIds } = applyPlanChanges({
      plan, userId: req.userId, ops: req.body?.ops, lenient: req.body?.undo === true,
      mayUseMeal: id => isPlanMemberMeal(plan, id),
    });
    const renamed = renamedMealIds.map(id => rowToMeal(db.prepare('SELECT * FROM meals WHERE id = ?').get(id)));
    res.json({ plan: planDetails(plan, req.userId), undo, renamedMeals: renamed });
  } catch (err) {
    if (err instanceof ChangeError) return res.status(err.status).json({ error: err.message });
    console.error('Apply plan changes error:', err);
    res.status(500).json({ error: 'Die Änderungen konnten nicht gespeichert werden' });
  }
});

// Update plan metadata
router.put('/:planId', (req, res) => {
  const plan = getPlanForUser(req.params.planId, req.userId);
  if (!plan) {
    return res.status(404).json({ error: 'Plan nicht gefunden' });
  }

  const { name, startDate, endDate, archived, defaultServings, portionFactor } = req.body;
  if (portionFactor !== undefined && !PORTION_FACTORS.includes(portionFactor)) {
    return res.status(400).json({ error: 'Ungültige Portionsgröße' });
  }

  db.prepare(
    'UPDATE meal_plans SET name = ?, start_date = ?, end_date = ?, archived = ?, default_servings = ?, portion_factor = ? WHERE id = ?'
  ).run(
    name ?? plan.name,
    startDate !== undefined ? startDate : plan.start_date,
    endDate !== undefined ? endDate : plan.end_date,
    archived !== undefined ? (archived ? 1 : 0) : plan.archived,
    defaultServings !== undefined ? (defaultServings || null) : plan.default_servings,
    portionFactor ?? plan.portion_factor,
    plan.id
  );

  const updated = db.prepare('SELECT mp.*, u.email AS owner_email FROM meal_plans mp JOIN users u ON u.id = mp.user_id WHERE mp.id = ?').get(plan.id);
  res.json(rowToPlan(updated, req.userId));
});

// Delete plan (owner) or leave plan (collaborator)
router.delete('/:planId', (req, res) => {
  const plan = getPlanForUser(req.params.planId, req.userId);
  if (!plan) {
    return res.status(404).json({ error: 'Plan nicht gefunden' });
  }

  if (plan.user_id === req.userId) {
    // Owner: delete plan entirely
    db.prepare('DELETE FROM meal_plans WHERE id = ?').run(plan.id);
  } else {
    // Collaborator: leave plan
    db.prepare('DELETE FROM plan_collaborators WHERE plan_id = ? AND user_id = ?').run(plan.id, req.userId);
  }

  res.json({ ok: true });
});

// Add meal to slot
router.post('/:planId/entries', (req, res) => {
  const plan = getPlanForUser(req.params.planId, req.userId);
  if (!plan) {
    return res.status(404).json({ error: 'Plan nicht gefunden' });
  }

  try {
    const { date, mealType, mealId, servings } = req.body;
    if (!date || !mealType || !mealId) {
      return res.status(400).json({ error: 'date, mealType und mealId sind erforderlich' });
    }
    if (!isPlanMemberMeal(plan, mealId)) {
      return res.status(404).json({ error: 'Mahlzeit nicht gefunden' });
    }

    const result = db.prepare(
      'INSERT INTO meal_plan_entries (plan_id, date, meal_type, meal_id, servings) VALUES (?, ?, ?, ?, ?)'
    ).run(plan.id, date, mealType, mealId, servings ?? 2);

    const row = db.prepare('SELECT * FROM meal_plan_entries WHERE id = ?').get(result.lastInsertRowid);
    res.status(201).json(rowToEntry(row));
  } catch (err) {
    console.error('Add entry error:', err);
    res.status(500).json({ error: 'Eintrag konnte nicht erstellt werden' });
  }
});

// ☕ Set how many cups of one drink the current user has on a day (0 removes it).
router.put('/:planId/coffee', (req, res) => {
  const plan = getPlanForUser(req.params.planId, req.userId);
  if (!plan) {
    return res.status(404).json({ error: 'Plan nicht gefunden' });
  }
  const { date, mealId, count } = req.body || {};
  if (!isDate(date) || typeof mealId !== 'string') {
    return res.status(400).json({ error: 'date und mealId sind erforderlich' });
  }
  if (!ownDrinkStmt.get(mealId, req.userId)) {
    return res.status(404).json({ error: 'Getränk nicht gefunden' });
  }
  try {
    const row = setCoffeeCount(plan.id, req.userId, date, mealId, count);
    res.json({ entry: row ? rowToEntry(row) : null });
  } catch (err) {
    console.error('Set coffee error:', err);
    res.status(500).json({ error: 'Kaffee konnte nicht gespeichert werden' });
  }
});

// Update entry
router.put('/:planId/entries/:entryId', (req, res) => {
  const plan = getPlanForUser(req.params.planId, req.userId);
  if (!plan) {
    return res.status(404).json({ error: 'Plan nicht gefunden' });
  }

  try {
    const entry = db.prepare('SELECT * FROM meal_plan_entries WHERE id = ? AND plan_id = ? AND (personal_user_id IS NULL OR personal_user_id = ?)')
      .get(req.params.entryId, plan.id, req.userId);
    if (!entry) {
      return res.status(404).json({ error: 'Eintrag nicht gefunden' });
    }

    const { servings, enabled } = req.body;
    const newEnabled = enabled !== undefined ? (enabled ? 1 : 0) : entry.enabled;
    db.prepare(
      'UPDATE meal_plan_entries SET servings = ?, enabled = ? WHERE id = ?'
    ).run(
      servings !== undefined ? servings : entry.servings,
      newEnabled,
      entry.id
    );

    const row = db.prepare('SELECT * FROM meal_plan_entries WHERE id = ?').get(entry.id);
    res.json(rowToEntry(row));
  } catch (err) {
    console.error('Update entry error:', err);
    res.status(500).json({ error: 'Eintrag konnte nicht aktualisiert werden' });
  }
});

// Delete entry
router.delete('/:planId/entries/:entryId', (req, res) => {
  const plan = getPlanForUser(req.params.planId, req.userId);
  if (!plan) {
    return res.status(404).json({ error: 'Plan nicht gefunden' });
  }

  const entry = db.prepare('SELECT * FROM meal_plan_entries WHERE id = ? AND plan_id = ? AND (personal_user_id IS NULL OR personal_user_id = ?)')
    .get(req.params.entryId, plan.id, req.userId);
  if (!entry) {
    return res.status(404).json({ error: 'Eintrag nicht gefunden' });
  }

  db.prepare('DELETE FROM meal_plan_entries WHERE id = ?').run(entry.id);
  // Deleting a single entry should remove it from the nutrition report too. (Whole-plan
  // deletion cascades entries at the DB level and does NOT pass through here, so historical
  // logs still survive plan cleanup — the agreed "bleiben" behavior.)
  db.prepare('DELETE FROM nutrition_logs WHERE entry_id = ? AND user_id = ?').run(entry.id, req.userId);
  res.json({ ok: true });
});

// Move entry to another slot
router.put('/:planId/entries/:entryId/move', (req, res) => {
  const plan = getPlanForUser(req.params.planId, req.userId);
  if (!plan) {
    return res.status(404).json({ error: 'Plan nicht gefunden' });
  }

  try {
    const entry = db.prepare('SELECT * FROM meal_plan_entries WHERE id = ? AND plan_id = ? AND (personal_user_id IS NULL OR personal_user_id = ?)')
      .get(req.params.entryId, plan.id, req.userId);
    if (!entry) {
      return res.status(404).json({ error: 'Eintrag nicht gefunden' });
    }

    const { toDate, toMealType } = req.body;
    if (!toDate || !toMealType) {
      return res.status(400).json({ error: 'toDate und toMealType sind erforderlich' });
    }

    db.prepare(
      'UPDATE meal_plan_entries SET date = ?, meal_type = ? WHERE id = ?'
    ).run(toDate, toMealType, entry.id);

    const row = db.prepare('SELECT * FROM meal_plan_entries WHERE id = ?').get(entry.id);
    res.json(rowToEntry(row));
  } catch (err) {
    console.error('Move entry error:', err);
    res.status(500).json({ error: 'Eintrag konnte nicht verschoben werden' });
  }
});

// --- Disabled slots (empty slot toggle) ---

router.post('/:planId/disabled-slots', (req, res) => {
  const plan = getPlanForUser(req.params.planId, req.userId);
  if (!plan) return res.status(404).json({ error: 'Plan nicht gefunden' });

  try {
    const { date, mealType } = req.body;
    if (!date || !mealType) {
      return res.status(400).json({ error: 'date und mealType sind erforderlich' });
    }

    // Toggle: if exists, remove; if not, add
    const existing = db.prepare(
      'SELECT id FROM disabled_slots WHERE plan_id = ? AND date = ? AND meal_type = ?'
    ).get(plan.id, date, mealType);

    if (existing) {
      db.prepare('DELETE FROM disabled_slots WHERE id = ?').run(existing.id);
      res.json({ disabled: false });
    } else {
      db.prepare(
        'INSERT INTO disabled_slots (plan_id, date, meal_type) VALUES (?, ?, ?)'
      ).run(plan.id, date, mealType);
      res.json({ disabled: true });
    }
  } catch (err) {
    console.error('Toggle disabled slot error:', err);
    res.status(500).json({ error: 'Slot konnte nicht umgeschaltet werden' });
  }
});

// --- Slot notes (per date + mealType comment) ---

router.post('/:planId/slot-notes', (req, res) => {
  const plan = getPlanForUser(req.params.planId, req.userId);
  if (!plan) return res.status(404).json({ error: 'Plan nicht gefunden' });

  try {
    const { date, mealType, note } = req.body;
    if (!date || !mealType) {
      return res.status(400).json({ error: 'date und mealType sind erforderlich' });
    }

    const trimmed = (note || '').trim();
    if (!trimmed) {
      db.prepare(
        'DELETE FROM plan_slot_notes WHERE plan_id = ? AND date = ? AND meal_type = ?'
      ).run(plan.id, date, mealType);
      return res.json({ date, mealType, note: '' });
    }

    db.prepare(`
      INSERT INTO plan_slot_notes (plan_id, date, meal_type, note) VALUES (?, ?, ?, ?)
      ON CONFLICT(plan_id, date, meal_type) DO UPDATE SET note = excluded.note
    `).run(plan.id, date, mealType, trimmed);
    res.json({ date, mealType, note: trimmed });
  } catch (err) {
    console.error('Set slot note error:', err);
    res.status(500).json({ error: 'Notiz konnte nicht gespeichert werden' });
  }
});

// --- Per-day person count ---

/** Set the person count for one day, or clear it (persons null/0) to fall back to the plan's. */
router.post('/:planId/day-persons', (req, res) => {
  const plan = getPlanForUser(req.params.planId, req.userId);
  if (!plan) return res.status(404).json({ error: 'Plan nicht gefunden' });

  try {
    const { date, persons } = req.body;
    if (!date) return res.status(400).json({ error: 'date ist erforderlich' });

    const n = Number(persons);
    if (!persons || !Number.isFinite(n) || n < 1) {
      db.prepare('DELETE FROM plan_day_persons WHERE plan_id = ? AND date = ?').run(plan.id, date);
      return res.json({ date, persons: null });
    }
    const value = Math.min(50, Math.round(n));
    db.prepare(`
      INSERT INTO plan_day_persons (plan_id, date, persons) VALUES (?, ?, ?)
      ON CONFLICT(plan_id, date) DO UPDATE SET persons = excluded.persons
    `).run(plan.id, date, value);
    res.json({ date, persons: value });
  } catch (err) {
    console.error('Set day persons error:', err);
    res.status(500).json({ error: 'Personenzahl konnte nicht gespeichert werden' });
  }
});

// --- Shopping list: excluded lines and pantry lines bought anyway ---

// Name lists of a plan's shopping list, toggled one lowercased line name per call:
// 🚫 lines left out, 🥫 pantry lines bought this time anyway.
const PLAN_NAME_LISTS = [
  { path: 'excluded-ingredients', table: 'excluded_shopping_ingredients', field: 'excludedIngredients' },
  { path: 'pantry-buys', table: 'shopping_pantry_buys', field: 'pantryBuys' },
];

function planNames(table, planId) {
  return db.prepare(`SELECT ingredient_name FROM ${table} WHERE plan_id = ?`).all(planId).map(r => r.ingredient_name);
}

for (const { path, table, field } of PLAN_NAME_LISTS) {
  router.post(`/:planId/${path}`, (req, res) => {
    const plan = getPlanForUser(req.params.planId, req.userId);
    if (!plan) return res.status(404).json({ error: 'Plan nicht gefunden' });

    try {
      const { name } = req.body;
      if (!name || typeof name !== 'string' || !name.trim()) {
        return res.status(400).json({ error: 'name ist erforderlich' });
      }

      const normalized = name.toLowerCase().trim().slice(0, 200);

      const existing = db.prepare(
        `SELECT id FROM ${table} WHERE plan_id = ? AND ingredient_name = ?`
      ).get(plan.id, normalized);

      if (existing) {
        db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(existing.id);
      } else {
        db.prepare(`INSERT INTO ${table} (plan_id, ingredient_name) VALUES (?, ?)`).run(plan.id, normalized);
      }

      res.json({ [field]: planNames(table, plan.id) });
    } catch (err) {
      console.error(`Toggle ${path} error:`, err);
      res.status(500).json({ error: 'Zutat konnte nicht umgeschaltet werden' });
    }
  });
}

// --- Recipe view: ticked-off ingredients and steps (per user within the plan) ---

const TICK_LISTS = ['ingredients', 'steps'];
const MAX_TICK_ITEMS = 500;

router.get('/:planId/ticks/:mealId', (req, res) => {
  const plan = getPlanForUser(req.params.planId, req.userId);
  if (!plan) return res.status(404).json({ error: 'Plan nicht gefunden' });
  if (!isPlanMemberMeal(plan, req.params.mealId)) return res.status(404).json({ error: 'Rezept nicht gefunden' });

  const rows = db.prepare(
    'SELECT list, signature, items FROM recipe_ticks WHERE plan_id = ? AND user_id = ? AND meal_id = ?'
  ).all(plan.id, req.userId, req.params.mealId);
  const ticks = {};
  for (const row of rows) {
    try {
      ticks[row.list] = { signature: row.signature, items: JSON.parse(row.items) };
    } catch { /* broken row: no ticks */ }
  }
  res.json({ ticks });
});

router.put('/:planId/ticks/:mealId', (req, res) => {
  const plan = getPlanForUser(req.params.planId, req.userId);
  if (!plan) return res.status(404).json({ error: 'Plan nicht gefunden' });
  if (!isPlanMemberMeal(plan, req.params.mealId)) return res.status(404).json({ error: 'Rezept nicht gefunden' });

  const { list, signature, items } = req.body ?? {};
  const valid = TICK_LISTS.includes(list)
    && typeof signature === 'string' && signature.length > 0 && signature.length <= 64
    && Array.isArray(items) && items.length <= MAX_TICK_ITEMS
    && items.every(i => Number.isInteger(i) && i >= 0 && i < 10_000);
  if (!valid) return res.status(400).json({ error: 'Ungültige Häkchen' });

  try {
    if (!items.length) {
      db.prepare('DELETE FROM recipe_ticks WHERE plan_id = ? AND user_id = ? AND meal_id = ? AND list = ?')
        .run(plan.id, req.userId, req.params.mealId, list);
    } else {
      db.prepare(`
        INSERT INTO recipe_ticks (plan_id, user_id, meal_id, list, signature, items, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(plan_id, user_id, meal_id, list)
        DO UPDATE SET signature = excluded.signature, items = excluded.items, updated_at = excluded.updated_at
      `).run(plan.id, req.userId, req.params.mealId, list, signature, JSON.stringify([...new Set(items)].sort((a, b) => a - b)));
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('Save ticks error:', err);
    res.status(500).json({ error: 'Häkchen konnten nicht gespeichert werden' });
  }
});

// --- Extras (free-form items) ---

// Add extra item
router.post('/:planId/extras', (req, res) => {
  const plan = getPlanForUser(req.params.planId, req.userId);
  if (!plan) return res.status(404).json({ error: 'Plan nicht gefunden' });

  try {
    const { category, name, amount, unit, courseId } = req.body;
    if (!category || !name) {
      return res.status(400).json({ error: 'category und name sind erforderlich' });
    }

    const result = db.prepare(
      'INSERT INTO plan_extras (plan_id, category, name, amount, unit, course_id) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(plan.id, category, name, amount ?? 1, unit ?? 'Stück', courseId || null);

    const row = db.prepare('SELECT * FROM plan_extras WHERE id = ?').get(result.lastInsertRowid);
    res.status(201).json(rowToExtra(row));
  } catch (err) {
    console.error('Add extra error:', err);
    res.status(500).json({ error: 'Eintrag konnte nicht erstellt werden' });
  }
});

// Update extra item
router.put('/:planId/extras/:extraId', (req, res) => {
  const plan = getPlanForUser(req.params.planId, req.userId);
  if (!plan) return res.status(404).json({ error: 'Plan nicht gefunden' });

  const extra = db.prepare('SELECT * FROM plan_extras WHERE id = ? AND plan_id = ?')
    .get(req.params.extraId, plan.id);
  if (!extra) return res.status(404).json({ error: 'Eintrag nicht gefunden' });

  const { name, amount, unit, enabled } = req.body;
  db.prepare(
    'UPDATE plan_extras SET name = ?, amount = ?, unit = ?, enabled = ? WHERE id = ?'
  ).run(
    name !== undefined ? name : extra.name,
    amount !== undefined ? amount : extra.amount,
    unit !== undefined ? unit : extra.unit,
    enabled !== undefined ? (enabled ? 1 : 0) : extra.enabled,
    extra.id
  );

  const row = db.prepare('SELECT * FROM plan_extras WHERE id = ?').get(extra.id);
  res.json(rowToExtra(row));
});

// Delete extra item
router.delete('/:planId/extras/:extraId', (req, res) => {
  const plan = getPlanForUser(req.params.planId, req.userId);
  if (!plan) return res.status(404).json({ error: 'Plan nicht gefunden' });

  const extra = db.prepare('SELECT * FROM plan_extras WHERE id = ? AND plan_id = ?')
    .get(req.params.extraId, plan.id);
  if (!extra) return res.status(404).json({ error: 'Eintrag nicht gefunden' });

  db.prepare('DELETE FROM plan_extras WHERE id = ?').run(extra.id);
  res.json({ ok: true });
});

// --- Menu courses ---

// Add course
router.post('/:planId/courses', (req, res) => {
  const plan = getPlanForUser(req.params.planId, req.userId);
  if (!plan) return res.status(404).json({ error: 'Plan nicht gefunden' });

  try {
    const maxOrder = db.prepare('SELECT MAX(sort_order) as max FROM menu_courses WHERE plan_id = ?').get(plan.id);
    const nextOrder = (maxOrder?.max || 0) + 1;
    const label = req.body.label || `Gang ${nextOrder}`;

    const result = db.prepare(
      'INSERT INTO menu_courses (plan_id, sort_order, label) VALUES (?, ?, ?)'
    ).run(plan.id, nextOrder, label);

    const row = db.prepare('SELECT * FROM menu_courses WHERE id = ?').get(result.lastInsertRowid);
    res.status(201).json(rowToCourse(row));
  } catch (err) {
    console.error('Add course error:', err);
    res.status(500).json({ error: 'Gang konnte nicht erstellt werden' });
  }
});

// Update course
router.put('/:planId/courses/:courseId', (req, res) => {
  const plan = getPlanForUser(req.params.planId, req.userId);
  if (!plan) return res.status(404).json({ error: 'Plan nicht gefunden' });

  const course = db.prepare('SELECT * FROM menu_courses WHERE id = ? AND plan_id = ?')
    .get(req.params.courseId, plan.id);
  if (!course) return res.status(404).json({ error: 'Gang nicht gefunden' });

  const { label, comment } = req.body;
  db.prepare(
    'UPDATE menu_courses SET label = ?, comment = ? WHERE id = ?'
  ).run(
    label !== undefined ? label : course.label,
    comment !== undefined ? comment : course.comment,
    course.id
  );

  const row = db.prepare('SELECT * FROM menu_courses WHERE id = ?').get(course.id);
  res.json(rowToCourse(row));
});

// Delete course
router.delete('/:planId/courses/:courseId', (req, res) => {
  const plan = getPlanForUser(req.params.planId, req.userId);
  if (!plan) return res.status(404).json({ error: 'Plan nicht gefunden' });

  const course = db.prepare('SELECT * FROM menu_courses WHERE id = ? AND plan_id = ?')
    .get(req.params.courseId, plan.id);
  if (!course) return res.status(404).json({ error: 'Gang nicht gefunden' });

  // Delete entries associated with this course
  db.prepare('DELETE FROM meal_plan_entries WHERE plan_id = ? AND date = ?')
    .run(plan.id, `course_${course.id}`);

  db.prepare('DELETE FROM menu_courses WHERE id = ?').run(course.id);
  res.json({ ok: true });
});

// --- Share management (owner only) ---

function shareBaseUrl(req) {
  const host = req.get('host');
  if (host && !/^localhost(:|$)/i.test(host)) {
    return `${req.protocol}://${host}`;
  }
  return process.env.CLIENT_URL || `${req.protocol}://${host || 'localhost:5173'}`;
}

// Create share link
router.post('/:planId/share', (req, res) => {
  const plan = getPlanForUser(req.params.planId, req.userId);
  if (!plan) {
    return res.status(404).json({ error: 'Plan nicht gefunden' });
  }
  if (!isOwner(req.params.planId, req.userId)) {
    return res.status(403).json({ error: 'Nur der Besitzer kann den Plan teilen' });
  }

  try {
    const baseUrl = shareBaseUrl(req);

    // Check if share already exists
    const existing = db.prepare('SELECT * FROM plan_shares WHERE plan_id = ?').get(plan.id);
    if (existing) {
      return res.json({
        token: existing.token,
        url: `${baseUrl}/share/${existing.token}`,
        expiresAt: existing.expires_at,
      });
    }

    const token = crypto.randomBytes(16).toString('hex');
    const expiresInDays = req.body.expiresInDays || 30;
    const expiresAt = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000).toISOString();

    db.prepare(
      'INSERT INTO plan_shares (plan_id, token, created_by, expires_at) VALUES (?, ?, ?, ?)'
    ).run(plan.id, token, req.userId, expiresAt);

    res.status(201).json({
      token,
      url: `${baseUrl}/share/${token}`,
      expiresAt,
    });
  } catch (err) {
    console.error('Create share error:', err);
    res.status(500).json({ error: 'Teilen fehlgeschlagen' });
  }
});

// Get share info
router.get('/:planId/share', (req, res) => {
  const plan = getPlanForUser(req.params.planId, req.userId);
  if (!plan) {
    return res.status(404).json({ error: 'Plan nicht gefunden' });
  }
  if (!isOwner(req.params.planId, req.userId)) {
    return res.status(403).json({ error: 'Nur der Besitzer kann Teilungsinfo sehen' });
  }

  const share = db.prepare('SELECT * FROM plan_shares WHERE plan_id = ?').get(plan.id);
  if (!share) {
    return res.json(null);
  }

  const baseUrl = shareBaseUrl(req);
  res.json({
    token: share.token,
    url: `${baseUrl}/share/${share.token}`,
    expiresAt: share.expires_at,
  });
});

// Revoke share link
router.delete('/:planId/share', (req, res) => {
  const plan = getPlanForUser(req.params.planId, req.userId);
  if (!plan) {
    return res.status(404).json({ error: 'Plan nicht gefunden' });
  }
  if (!isOwner(req.params.planId, req.userId)) {
    return res.status(403).json({ error: 'Nur der Besitzer kann den Link widerrufen' });
  }

  db.prepare('DELETE FROM plan_shares WHERE plan_id = ?').run(plan.id);
  res.json({ ok: true });
});

// Remove collaborator (owner only)
router.delete('/:planId/collaborators/:userId', (req, res) => {
  if (!isOwner(req.params.planId, req.userId)) {
    return res.status(403).json({ error: 'Nur der Besitzer kann Mitarbeiter entfernen' });
  }

  db.prepare('DELETE FROM plan_collaborators WHERE plan_id = ? AND user_id = ?')
    .run(req.params.planId, req.params.userId);
  res.json({ ok: true });
});

export default router;

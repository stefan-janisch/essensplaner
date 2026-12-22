import { Router } from 'express';
import crypto from 'crypto';
import multer from 'multer';
import { dirname, extname, join } from 'path';
import { fileURLToPath } from 'url';
import { unlinkSync, existsSync, writeFileSync } from 'fs';
import db from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { rowToMeal } from '../utils/transformers.js';
import { validateExternalUrl, safeFetch, imageExtensionFromBytes, isValidFilename } from '../utils/security.js';
import { parseNutrition } from '../nutritionMicros.js';
import { parseSuppliedNutrition, withHighProteinTag } from '../nutritionEstimate.js';
import { clampMinutes, normalizeWokCombo } from '../wok.js';
import { recordMealChange, engineVersionForSave, restoredEngineVersion, copyRevisions, getRevision, listRevisions } from '../mealRevisions.js';
import { RECIPE_ENGINE_VERSION, RECIPE_ENGINE_VERSIONS } from '../recipeStyle.js';
import { subRecipesForSave } from '../linkedRecipes.js';
import { normalizeShoppingList } from '../utils/ingredientUnits.js';
import { findPlanIngredient, parsePlanIngredient } from '../planIngredients.js';

/** Every saved shopping list in g/ml/Stück/NB with kitchen-rounded amounts, whichever path built it. */
const shoppingJson = list => (list ? JSON.stringify(normalizeShoppingList(list)) : null);

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const router = Router();
router.use(requireAuth);

// Photo upload config: kept in memory and written only after the ownership check, under the
// meal's own id and the extension of the real image type — never a client-supplied name or path.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
  fileFilter: (req, file, cb) => {
    const allowed = ['.jpg', '.jpeg', '.png', '.webp'];
    const ext = extname(file.originalname).toLowerCase();
    if (allowed.includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error('Nur JPG, PNG und WebP Dateien sind erlaubt'));
    }
  }
});

function generateMealId() {
  return `meal_${Date.now()}_${crypto.randomBytes(8).toString('hex')}`;
}

function getMealForUser(mealId, userId) {
  return db.prepare('SELECT * FROM meals WHERE id = ? AND user_id = ?').get(mealId, userId);
}

/** Content history (server/mealRevisions.js) — a failure there must never fail the save itself. */
function recordHistory(args) {
  try {
    recordMealChange(args);
  } catch (err) {
    console.error('Recording meal revision failed:', err.message);
  }
}

/** Engine version a client may pass along (a copy keeps its original's), else null. */
function clientEngineVersion(value) {
  const v = Number(value);
  return Number.isInteger(v) && v >= 1 && v <= RECIPE_ENGINE_VERSION ? v : null;
}

function deletePhotoFile(photoUrl) {
  if (!photoUrl) return;
  const filename = photoUrl.split('/').pop();
  if (!filename || !isValidFilename(filename)) return;
  const photoPath = join(__dirname, '..', 'data', 'photos', filename);
  if (existsSync(photoPath)) {
    try { unlinkSync(photoPath); } catch { /* ignore */ }
  }
}

// Downloads a user-supplied image URL through safeFetch (no internal addresses, every redirect
// re-checked, 10 MB cap) and keeps it only if the bytes really are an image.
async function downloadAndSavePhoto(url, mealId) {
  const response = await safeFetch(url, {
    timeoutMs: 10000,
    maxBytes: 10 * 1024 * 1024,
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; Essensplaner/1.0)',
      Accept: 'image/webp,image/png,image/jpeg,image/*;q=0.8',
    },
  });
  if (!response.ok) return null;

  const buffer = response.body;
  const ext = imageExtensionFromBytes(buffer);
  if (!ext || !isValidFilename(`${mealId}${ext}`)) return null;
  const filename = `${mealId}${ext}`;
  const filePath = join(__dirname, '..', 'data', 'photos', filename);
  writeFileSync(filePath, buffer);

  const photoUrl = `/api/photos/${filename}`;
  db.prepare('UPDATE meals SET photo_url = ? WHERE id = ?').run(photoUrl, mealId);
  return photoUrl;
}

// List all meals
router.get('/', (req, res) => {
  const rows = db.prepare('SELECT * FROM meals WHERE user_id = ? ORDER BY name').all(req.userId);
  res.json(rows.map(rowToMeal));
});

// Create meal
router.post('/', (req, res) => {
  try {
    const { name, ingredients, shoppingIngredients, defaultServings, starred, rating, category, tags, recipeUrl, comment, recipeText, prepTime, totalTime, revision, engineVersion, subRecipes } = req.body;

    if (!name) {
      return res.status(400).json({ error: 'Name ist erforderlich' });
    }

    const id = generateMealId();
    // A copy (`revision.copyOf`) starts with its original's history and engine version.
    const original = typeof revision?.copyOf === 'string' ? getMealForUser(revision.copyOf, req.userId) : null;

    db.prepare(`
      INSERT INTO meals (id, user_id, name, ingredients, shopping_ingredients, default_servings, starred, rating, category, tags, recipe_url, comment, recipe_text, prep_time, total_time, engine_version, sub_recipes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      req.userId,
      name,
      JSON.stringify(ingredients || []),
      shoppingJson(shoppingIngredients),
      defaultServings || 2,
      starred ? 1 : 0,
      rating || null,
      category || null,
      tags ? JSON.stringify(tags) : null,
      recipeUrl || null,
      comment || null,
      recipeText || null,
      prepTime || null,
      totalTime || null,
      engineVersionForSave(revision) ?? (original ? original.engine_version : clientEngineVersion(engineVersion)),
      subRecipesForSave(subRecipes, req.userId)
    );

    const row = db.prepare('SELECT * FROM meals WHERE id = ?').get(id);
    if (original) {
      try { copyRevisions(original, id, req.userId); } catch (err) { console.error('Copying meal history failed:', err.message); }
    }
    recordHistory({ before: null, after: row, userId: req.userId, revision, defaultSource: original ? 'variant' : 'manual' });
    res.status(201).json(rowToMeal(row));
  } catch (err) {
    console.error('Create meal error:', err);
    res.status(500).json({ error: 'Mahlzeit konnte nicht erstellt werden' });
  }
});

// Update meal
// Rename ingredient across all meals (must stay above PUT /:id, which would otherwise swallow it).
// `oldNames`: every spelling the shopping list groups into one line („Sahne“, „Schlagobers“,
// „Zitrone“ …), matched exactly as stored; `oldName` (one spelling) still works.
router.put('/rename-ingredient', (req, res) => {
  try {
    const { oldName, oldNames } = req.body;
    const newName = typeof req.body.newName === 'string' ? req.body.newName.trim().slice(0, 200) : '';
    const spellings = (Array.isArray(oldNames) ? oldNames.slice(0, 50) : [oldName])
      .filter(n => typeof n === 'string' && n.trim() && n !== newName);
    if (!newName || spellings.length === 0) {
      return res.status(400).json({ error: 'oldName(s) und newName sind erforderlich' });
    }
    const names = new Set(spellings);

    const meals = db.prepare('SELECT * FROM meals WHERE user_id = ?').all(req.userId);
    const changedRows = [];

    const updateStmt = db.prepare('UPDATE meals SET name = ?, ingredients = ?, shopping_ingredients = ? WHERE id = ?');

    const rename = db.transaction(() => {
      for (const meal of meals) {
        const ingredients = JSON.parse(meal.ingredients);
        let changed = false;
        for (const ing of ingredients) {
          if (names.has(ing.name)) {
            ing.name = newName;
            changed = true;
          }
        }

        let shoppingIngredients = meal.shopping_ingredients ? JSON.parse(meal.shopping_ingredients) : null;
        if (shoppingIngredients) {
          for (const ing of shoppingIngredients) {
            if (names.has(ing.name)) {
              ing.name = newName;
              changed = true;
            }
          }
        }

        if (changed) {
          changedRows.push(meal);
          updateStmt.run(
            // An ingredient planned on its own is called like its only ingredient.
            meal.is_ingredient ? newName : meal.name,
            JSON.stringify(ingredients),
            shoppingIngredients ? JSON.stringify(shoppingIngredients) : meal.shopping_ingredients,
            meal.id
          );
        }
      }
    });

    rename();
    for (const before of changedRows.filter(m => !m.is_ingredient)) {
      const after = db.prepare('SELECT * FROM meals WHERE id = ?').get(before.id);
      recordHistory({ before, after, userId: req.userId, revision: { source: 'edit' }, defaultSource: 'edit' });
    }

    // Return updated meals
    const rows = db.prepare('SELECT * FROM meals WHERE user_id = ? ORDER BY name').all(req.userId);
    res.json(rows.map(rowToMeal));
  } catch (err) {
    console.error('Rename ingredient error:', err);
    res.status(500).json({ error: 'Umbenennung fehlgeschlagen' });
  }
});

router.put('/:id', (req, res) => {
  try {
    const meal = getMealForUser(req.params.id, req.userId);
    if (!meal) {
      return res.status(404).json({ error: 'Mahlzeit nicht gefunden' });
    }

    const { name, ingredients, shoppingIngredients, defaultServings, starred, rating, category, tags, recipeUrl, comment, recipeText, prepTime, totalTime, revision, subRecipes } = req.body;

    // Invalidate nutrition cache when ingredients change — the portion weight is derived
    // from the same ingredients, so it goes stale together with the nutrition.
    const nutritionValue = ingredients ? null : meal.nutrition_per_serving;
    const portionWeightValue = ingredients ? null : meal.portion_weight_g;
    // Hidden is a wok-only state (Wokplaner): a wok that gets another category in the recipe form
    // would otherwise vanish from the wok window AND stay out of every recipe view.
    const hiddenValue = category !== undefined && category !== 'wok' ? 0 : meal.hidden_from_recipes;
    const restoredEngine = restoredEngineVersion(meal, revision);

    db.prepare(`
      UPDATE meals SET name = ?, ingredients = ?, shopping_ingredients = ?, default_servings = ?, starred = ?, rating = ?, category = ?, tags = ?, recipe_url = ?, comment = ?, recipe_text = ?, prep_time = ?, total_time = ?, nutrition_per_serving = ?, portion_weight_g = ?, hidden_from_recipes = ?, engine_version = ?, sub_recipes = ?
      WHERE id = ? AND user_id = ?
    `).run(
      name ?? meal.name,
      ingredients ? JSON.stringify(ingredients) : meal.ingredients,
      shoppingIngredients !== undefined ? shoppingJson(shoppingIngredients) : meal.shopping_ingredients,
      defaultServings ?? meal.default_servings,
      starred != null ? (starred ? 1 : 0) : meal.starred,
      rating !== undefined ? rating : meal.rating,
      category !== undefined ? category : meal.category,
      tags !== undefined ? (tags ? JSON.stringify(tags) : null) : meal.tags,
      recipeUrl !== undefined ? recipeUrl : meal.recipe_url,
      comment !== undefined ? comment : meal.comment,
      recipeText !== undefined ? recipeText : meal.recipe_text,
      prepTime !== undefined ? (prepTime || null) : meal.prep_time,
      totalTime !== undefined ? (totalTime || null) : meal.total_time,
      nutritionValue,
      portionWeightValue,
      hiddenValue,
      restoredEngine !== undefined ? restoredEngine : engineVersionForSave(revision) ?? meal.engine_version,
      subRecipes !== undefined ? subRecipesForSave(subRecipes, req.userId, meal.id) : meal.sub_recipes,
      req.params.id,
      req.userId
    );

    const row = db.prepare('SELECT * FROM meals WHERE id = ?').get(req.params.id);
    recordHistory({ before: meal, after: row, userId: req.userId, revision, defaultSource: 'edit' });
    res.json(rowToMeal(row));
  } catch (err) {
    console.error('Update meal error:', err);
    res.status(500).json({ error: 'Mahlzeit konnte nicht aktualisiert werden' });
  }
});

// Content history of a recipe (edit form „Verlauf“), newest first.
router.get('/:id/revisions', (req, res) => {
  const meal = getMealForUser(req.params.id, req.userId);
  if (!meal) return res.status(404).json({ error: 'Mahlzeit nicht gefunden' });
  res.json({
    revisions: listRevisions(meal),
    engineVersion: meal.engine_version ?? null,
    currentEngineVersion: RECIPE_ENGINE_VERSION,
    engineVersions: RECIPE_ENGINE_VERSIONS,
  });
});

// One version with its content: „Wiederherstellen“ fills the edit form with it, nothing is saved here.
router.get('/:id/revisions/:revisionId', (req, res) => {
  const meal = getMealForUser(req.params.id, req.userId);
  const revision = meal && getRevision(meal, Number(req.params.revisionId));
  if (!revision) return res.status(404).json({ error: 'Diesen Stand gibt es nicht mehr.' });
  res.json(revision);
});

// --- Quick meals (eaten without recipe, e.g. canteen): nutrition only, optional plate photo ---

const quickPhotoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) cb(null, true);
    else cb(new Error('Nur JPG, PNG und WebP Dateien sind erlaubt'));
  },
});

function handleQuickUpload(req, res, next) {
  quickPhotoUpload.single('photo')(req, res, (err) => {
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Bild ist zu groß (max. 10 MB).' : (err.message || 'Upload fehlgeschlagen');
      return res.status(400).json({ error: msg });
    }
    next();
  });
}

/** Validate the JSON "data" field of a quick meal create/update request. */
function parseQuickMealData(req) {
  let data;
  try { data = JSON.parse(req.body?.data || '{}'); } catch { return { error: 'Ungültige Daten' }; }
  const name = String(data.name || '').trim().slice(0, 200);
  if (!name) return { error: 'Name ist erforderlich' };
  const nutrition = parseNutrition(data.nutritionPerServing);
  if (nutrition.kcal <= 0) return { error: 'Kalorien sind erforderlich' };
  return {
    name,
    description: String(data.description || '').slice(0, 2000) || null,
    breakdown: String(data.breakdown || '').slice(0, 5000) || null,
    nutrition,
    removePhoto: !!data.removePhoto,
    isDrink: !!data.isDrink,
  };
}

/** Store an uploaded plate photo under a unique name (so browsers don't show a cached old one). */
function saveQuickPhoto(file, mealId) {
  const ext = file.mimetype === 'image/png' ? '.png' : file.mimetype === 'image/webp' ? '.webp' : '.jpg';
  const filename = `${mealId}_${Date.now()}${ext}`;
  writeFileSync(join(__dirname, '..', 'data', 'photos', filename), file.buffer);
  return `/api/photos/${filename}`;
}

router.post('/quick', handleQuickUpload, (req, res) => {
  try {
    const q = parseQuickMealData(req);
    if (q.error) return res.status(400).json({ error: q.error });

    const id = generateMealId();
    const photoUrl = req.file ? saveQuickPhoto(req.file, id) : null;
    db.prepare(`
      INSERT INTO meals (id, user_id, name, ingredients, default_servings, comment, recipe_text, photo_url, nutrition_per_serving, is_quick, is_drink)
      VALUES (?, ?, ?, '[]', 1, ?, ?, ?, ?, 1, ?)
    `).run(id, req.userId, q.name, q.description, q.breakdown, photoUrl, JSON.stringify(q.nutrition), q.isDrink ? 1 : 0);

    res.status(201).json(rowToMeal(db.prepare('SELECT * FROM meals WHERE id = ?').get(id)));
  } catch (err) {
    console.error('Create quick meal error:', err);
    res.status(500).json({ error: 'Mahlzeit konnte nicht gespeichert werden' });
  }
});

router.put('/quick/:id', handleQuickUpload, (req, res) => {
  try {
    const meal = getMealForUser(req.params.id, req.userId);
    if (!meal || !meal.is_quick) return res.status(404).json({ error: 'Mahlzeit nicht gefunden' });
    const q = parseQuickMealData(req);
    if (q.error) return res.status(400).json({ error: q.error });

    let photoUrl = meal.photo_url;
    if (req.file || q.removePhoto) {
      deletePhotoFile(meal.photo_url);
      photoUrl = req.file ? saveQuickPhoto(req.file, meal.id) : null;
    }
    db.prepare(`
      UPDATE meals SET name = ?, comment = ?, recipe_text = ?, photo_url = ?, nutrition_per_serving = ?
      WHERE id = ? AND user_id = ?
    `).run(q.name, q.description, q.breakdown, photoUrl, JSON.stringify(q.nutrition), meal.id, req.userId);

    res.json(rowToMeal(db.prepare('SELECT * FROM meals WHERE id = ?').get(meal.id)));
  } catch (err) {
    console.error('Update quick meal error:', err);
    res.status(500).json({ error: 'Mahlzeit konnte nicht gespeichert werden' });
  }
});

// A single ingredient for the plan („Semmelknödel“ beside the roast): the user's row for this
// product and unit, created on first use. The amount belongs to the plan entry.
router.post('/ingredient', (req, res) => {
  try {
    const item = parsePlanIngredient(req.body);
    if (item.error) return res.status(400).json({ error: item.error });

    const known = findPlanIngredient(
      db.prepare('SELECT * FROM meals WHERE user_id = ? AND is_ingredient = 1').all(req.userId), item);
    if (known) return res.json(rowToMeal(known));

    const id = generateMealId();
    db.prepare(`
      INSERT INTO meals (id, user_id, name, ingredients, default_servings, is_quick, is_ingredient)
      VALUES (?, ?, ?, ?, 1, 1, 1)
    `).run(id, req.userId, item.name, JSON.stringify([{ name: item.name, amount: item.amount, unit: item.unit }]));
    res.status(201).json(rowToMeal(db.prepare('SELECT * FROM meals WHERE id = ?').get(id)));
  } catch (err) {
    console.error('Create plan ingredient error:', err);
    res.status(500).json({ error: 'Zutat konnte nicht gespeichert werden' });
  }
});

// When and how often each meal matching `mealFilter` (fixed SQL, never user input) was entered in
// a plan (for "Zuletzt gegessen/gekocht"): the latest day up to `today` (the client's date); only
// meals that are merely planned get a future day. Menu-course slots ("course_…") have no date and
// are left out.
function getMealUsage(req, mealFilter) {
  const today = /^\d{4}-\d{2}-\d{2}$/.test(req.query.today) ? req.query.today : new Date().toISOString().slice(0, 10);
  const rows = db.prepare(`
    SELECT e.meal_id AS mealId,
           COALESCE(MAX(CASE WHEN e.date <= ? THEN e.date END), MIN(e.date)) AS lastDate,
           COUNT(*) AS count
    FROM meal_plan_entries e JOIN meals m ON m.id = e.meal_id
    WHERE m.user_id = ? AND ${mealFilter} AND e.date NOT LIKE 'course_%'
    GROUP BY e.meal_id
  `).all(today, req.userId);
  return Object.fromEntries(rows.map(r => [r.mealId, { lastDate: r.lastDate, count: r.count }]));
}

router.get('/quick/usage', (req, res) => {
  res.json(getMealUsage(req, 'm.is_quick = 1 AND m.is_drink = 0 AND m.is_ingredient = 0'));
});

// --- Wokplaner: a wok is a normal recipe for 1 portion (category 'wok'), hidden from the recipe
// views until the user takes it over; the selection is kept for the history and "Abwandeln". ---

const TAG_PATTERN = /^[\w\-äöüß]+:[\w\-äöüß\s+]+$/i;

/** Ingredient list of a wok save request (comes back from POST /api/wok/generate); null if malformed. */
function parseWokIngredientList(list) {
  if (!Array.isArray(list) || list.length > 60) return null;
  const out = [];
  for (const ing of list) {
    if (!ing || typeof ing !== 'object' || typeof ing.name !== 'string' || typeof ing.unit !== 'string') return null;
    const name = ing.name.trim();
    const amount = Number(ing.amount);
    if (!name || name.length > 200 || ing.unit.length > 20 || !Number.isFinite(amount) || amount < 0) return null;
    const item = { name, amount, unit: ing.unit };
    if (ing.amountMax !== null && ing.amountMax !== undefined) {
      const max = Number(ing.amountMax);
      if (!Number.isFinite(max)) return null;
      if (max > amount) item.amountMax = max;
    }
    out.push(item);
  }
  return out;
}

router.post('/wok', (req, res) => {
  try {
    const body = req.body || {};
    const name = String(body.name || '').trim().slice(0, 200);
    if (!name) return res.status(400).json({ error: 'Name ist erforderlich' });
    const ingredients = parseWokIngredientList(body.ingredients);
    const shoppingIngredients = parseWokIngredientList(body.shoppingIngredients);
    if (!ingredients || !shoppingIngredients) return res.status(400).json({ error: 'Ungültige Zutatenliste' });
    const nutrition = parseNutrition(body.nutritionPerServing);
    if (nutrition.kcal <= 0) return res.status(400).json({ error: 'Kalorien sind erforderlich' });
    const combo = normalizeWokCombo(body.wokCombo);
    if (combo.error) return res.status(400).json({ error: combo.error });
    const tags = Array.isArray(body.tags)
      ? [...new Set(body.tags.filter(t => typeof t === 'string' && TAG_PATTERN.test(t)))].slice(0, 30)
      : [];
    // The per-component breakdown stays readable in the recipe view, below the steps.
    const recipeText = String(body.recipeText || '').trim().slice(0, 20000);
    const breakdown = String(body.breakdown || '').trim().slice(0, 5000);
    const fullText = [recipeText, breakdown && `## Nährwerte pro Portion\n${breakdown}`].filter(Boolean).join('\n\n');

    const id = generateMealId();
    db.prepare(`
      INSERT INTO meals (id, user_id, name, ingredients, shopping_ingredients, default_servings, category, tags, recipe_text,
        prep_time, total_time, nutrition_per_serving, is_quick, hidden_from_recipes, wok_combo, engine_version)
      VALUES (?, ?, ?, ?, ?, 1, 'wok', ?, ?, ?, ?, ?, 0, 1, ?, ?)
    `).run(
      id, req.userId, name, JSON.stringify(ingredients), shoppingJson(shoppingIngredients),
      JSON.stringify(tags), fullText || null, clampMinutes(body.prepTime), clampMinutes(body.totalTime),
      JSON.stringify(nutrition), JSON.stringify(combo), RECIPE_ENGINE_VERSION
    );

    const row = db.prepare('SELECT * FROM meals WHERE id = ?').get(id);
    recordHistory({ before: null, after: row, userId: req.userId, revision: { source: 'wok' }, defaultSource: 'wok' });
    res.status(201).json(rowToMeal(row));
  } catch (err) {
    console.error('Create wok error:', err);
    res.status(500).json({ error: 'Wok konnte nicht gespeichert werden' });
  }
});

router.get('/wok/usage', (req, res) => {
  res.json(getMealUsage(req, "m.category = 'wok'"));
});

// Move a meal between recipes and quick meals. Everything else (ingredients → shopping list,
// category/tags → booster suggestions, nutrition) stays as it is, so this is reversible.
router.patch('/:id/quick', (req, res) => {
  const meal = getMealForUser(req.params.id, req.userId);
  if (!meal) return res.status(404).json({ error: 'Mahlzeit nicht gefunden' });
  const isQuick = req.body?.isQuick ? 1 : 0;
  db.prepare('UPDATE meals SET is_quick = ? WHERE id = ? AND user_id = ?').run(isQuick, meal.id, req.userId);
  res.json(rowToMeal(db.prepare('SELECT * FROM meals WHERE id = ?').get(meal.id)));
});

// Show or hide a recipe in the recipe views (wok: „In Rezepte übernehmen“ / „Aus Rezepten
// ausblenden“). Plan entries, nutrition and the shopping list don't care about the flag.
router.patch('/:id/hidden', (req, res) => {
  const meal = getMealForUser(req.params.id, req.userId);
  if (!meal) return res.status(404).json({ error: 'Mahlzeit nicht gefunden' });
  if (typeof req.body?.hidden !== 'boolean') return res.status(400).json({ error: 'hidden muss true oder false sein' });
  db.prepare('UPDATE meals SET hidden_from_recipes = ? WHERE id = ? AND user_id = ?').run(req.body.hidden ? 1 : 0, meal.id, req.userId);
  res.json(rowToMeal(db.prepare('SELECT * FROM meals WHERE id = ?').get(meal.id)));
});

// Delete meal
router.delete('/:id', (req, res) => {
  const meal = getMealForUser(req.params.id, req.userId);
  if (!meal) {
    return res.status(404).json({ error: 'Mahlzeit nicht gefunden' });
  }

  deletePhotoFile(meal.photo_url);

  db.prepare('DELETE FROM meals WHERE id = ? AND user_id = ?').run(req.params.id, req.userId);
  res.json({ ok: true });
});

// Toggle star
router.patch('/:id/star', (req, res) => {
  const meal = getMealForUser(req.params.id, req.userId);
  if (!meal) {
    return res.status(404).json({ error: 'Mahlzeit nicht gefunden' });
  }

  const newStarred = meal.starred === 1 ? 0 : 1;
  db.prepare('UPDATE meals SET starred = ? WHERE id = ?').run(newStarred, req.params.id);

  res.json({ starred: newStarred === 1 });
});

// Upload photo
function handlePhotoUpload(req, res, next) {
  upload.single('photo')(req, res, (err) => {
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Bild ist zu groß (max. 5 MB).' : (err.message || 'Upload fehlgeschlagen');
      return res.status(400).json({ error: msg });
    }
    next();
  });
}

router.post('/:id/photo', handlePhotoUpload, (req, res) => {
  try {
    const meal = getMealForUser(req.params.id, req.userId);
    if (!meal) {
      return res.status(404).json({ error: 'Mahlzeit nicht gefunden' });
    }

    if (!req.file) {
      return res.status(400).json({ error: 'Keine Datei hochgeladen' });
    }

    const ext = imageExtensionFromBytes(req.file.buffer);
    if (!['.jpg', '.png', '.webp'].includes(ext)) {
      return res.status(400).json({ error: 'Die Datei ist kein gültiges JPG-, PNG- oder WebP-Bild' });
    }
    const filename = `${meal.id}${ext}`;
    if (!isValidFilename(filename)) {
      return res.status(400).json({ error: 'Ungültige Mahlzeit-ID' });
    }

    const photoUrl = `/api/photos/${filename}`;
    if (meal.photo_url !== photoUrl) deletePhotoFile(meal.photo_url);
    writeFileSync(join(__dirname, '..', 'data', 'photos', filename), req.file.buffer);
    db.prepare('UPDATE meals SET photo_url = ? WHERE id = ?').run(photoUrl, meal.id);

    res.json({ photoUrl });
  } catch (err) {
    console.error('Upload photo error:', err);
    res.status(500).json({ error: 'Foto konnte nicht hochgeladen werden' });
  }
});

// Delete photo
router.delete('/:id/photo', (req, res) => {
  const meal = getMealForUser(req.params.id, req.userId);
  if (!meal) {
    return res.status(404).json({ error: 'Mahlzeit nicht gefunden' });
  }

  deletePhotoFile(meal.photo_url);

  db.prepare('UPDATE meals SET photo_url = NULL WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// Import recipes from export file
router.post('/import', async (req, res) => {
  try {
    const { recipes } = req.body;
    if (!Array.isArray(recipes) || recipes.length === 0) {
      return res.status(400).json({ error: 'recipes Array ist erforderlich' });
    }

    // Get existing meal names for duplicate check
    const existingNames = new Set(
      db.prepare('SELECT name FROM meals WHERE user_id = ?').all(req.userId).map(r => r.name.toLowerCase())
    );

    const createdMeals = [];
    const skippedNames = [];

    for (const recipe of recipes) {
      if (!recipe.name) continue;

      // Skip duplicates by name
      if (existingNames.has(recipe.name.toLowerCase())) {
        skippedNames.push(recipe.name);
        continue;
      }

      const id = generateMealId();

      // Nutrition from the file (per serving, like our own export); `nutrition` accepted as alias.
      const nutrition = parseSuppliedNutrition(recipe.nutritionPerServing ?? recipe.nutrition);
      const importedTags = Array.isArray(recipe.tags) ? recipe.tags.filter(t => typeof t === 'string') : null;
      const tags = nutrition ? withHighProteinTag(importedTags || [], nutrition) : importedTags;

      db.prepare(`
        INSERT INTO meals (id, user_id, name, ingredients, shopping_ingredients, default_servings, starred, rating, category, tags, recipe_url, comment, recipe_text, prep_time, total_time, nutrition_per_serving)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        req.userId,
        recipe.name,
        JSON.stringify(recipe.ingredients || []),
        Array.isArray(recipe.shoppingIngredients) ? shoppingJson(recipe.shoppingIngredients) : null,
        recipe.defaultServings || 2,
        0,
        recipe.rating || null,
        recipe.category || null,
        tags ? JSON.stringify(tags) : null,
        recipe.recipeUrl || null,
        recipe.comment || null,
        recipe.recipeText || null,
        recipe.prepTime || null,
        recipe.totalTime || null,
        nutrition ? JSON.stringify(nutrition) : null
      );

      // Try to download photo if URL provided
      if (recipe.photoUrl) {
        try {
          await downloadAndSavePhoto(recipe.photoUrl, id);
        } catch {
          // Photo download failed, continue without photo
        }
      }

      createdMeals.push({ id, recipe });
    }

    // Linked recipes travel by name: they may come later in the file or be in the list already.
    const idByName = new Map(db.prepare('SELECT id, name FROM meals WHERE user_id = ?').all(req.userId).map(r => [r.name.toLowerCase(), r.id]));
    for (const { id, recipe } of createdMeals) {
      if (!Array.isArray(recipe.subRecipes)) continue;
      const links = recipe.subRecipes.map(l => ({ mealId: idByName.get(String(l?.name || '').toLowerCase()), servings: l?.servings }));
      db.prepare('UPDATE meals SET sub_recipes = ? WHERE id = ?').run(subRecipesForSave(links, req.userId, id), id);
    }
    const selectMeal = db.prepare('SELECT * FROM meals WHERE id = ?');

    res.status(201).json({ imported: createdMeals.map(({ id }) => rowToMeal(selectMeal.get(id))), skipped: skippedNames });
  } catch (err) {
    console.error('Import recipes error:', err);
    res.status(500).json({ error: 'Import fehlgeschlagen' });
  }
});

// Download photo from URL and save locally
router.post('/:id/photo-from-url', async (req, res) => {
  try {
    const meal = getMealForUser(req.params.id, req.userId);
    if (!meal) {
      return res.status(404).json({ error: 'Mahlzeit nicht gefunden' });
    }

    const { url } = req.body;
    if (!url || typeof url !== 'string') {
      return res.status(400).json({ error: 'URL ist erforderlich' });
    }

    // SSRF protection
    try {
      validateExternalUrl(url);
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }

    let photoUrl;
    try {
      photoUrl = await downloadAndSavePhoto(url, meal.id);
    } catch (e) {
      return res.status(400).json({ error: `Foto konnte nicht heruntergeladen werden (${e.message})` });
    }
    if (!photoUrl) {
      return res.status(400).json({ error: 'Foto konnte nicht heruntergeladen werden (kein gültiges Bild)' });
    }
    // Remove the previous file only once the new one is in place (and only if it has another name).
    if (meal.photo_url && meal.photo_url !== photoUrl) deletePhotoFile(meal.photo_url);

    res.json({ photoUrl });
  } catch (err) {
    console.error('Download photo from URL error:', err);
    res.status(500).json({ error: 'Foto konnte nicht heruntergeladen werden' });
  }
});

// --- Meal share endpoints ---

// Public base URL of share links from configuration, not from client-controlled headers.
function getMealShareBaseUrl(req) {
  const configured = process.env.PUBLIC_URL || (process.env.NODE_ENV === 'production' ? process.env.CLIENT_URL : '');
  if (configured) return configured.replace(/\/+$/, '');
  return `${req.protocol}://${req.get('host')}`;
}

router.post('/:id/share', (req, res) => {
  const meal = getMealForUser(req.params.id, req.userId);
  if (!meal) return res.status(404).json({ error: 'Rezept nicht gefunden' });

  const existing = db.prepare('SELECT * FROM meal_shares WHERE meal_id = ?').get(meal.id);
  const baseUrl = getMealShareBaseUrl(req);
  if (existing) {
    return res.json({ token: existing.token, url: `${baseUrl}/?shared-meal=${existing.token}` });
  }
  const token = crypto.randomBytes(16).toString('hex');
  db.prepare('INSERT INTO meal_shares (meal_id, token, created_by) VALUES (?, ?, ?)').run(meal.id, token, req.userId);
  res.json({ token, url: `${baseUrl}/?shared-meal=${token}` });
});

router.get('/:id/share', (req, res) => {
  const meal = getMealForUser(req.params.id, req.userId);
  if (!meal) return res.status(404).json({ error: 'Rezept nicht gefunden' });

  const share = db.prepare('SELECT * FROM meal_shares WHERE meal_id = ?').get(meal.id);
  if (!share) return res.json({ shared: false });
  const baseUrl = getMealShareBaseUrl(req);
  res.json({ shared: true, token: share.token, url: `${baseUrl}/?shared-meal=${share.token}` });
});

router.delete('/:id/share', (req, res) => {
  const meal = getMealForUser(req.params.id, req.userId);
  if (!meal) return res.status(404).json({ error: 'Rezept nicht gefunden' });

  db.prepare('DELETE FROM meal_shares WHERE meal_id = ?').run(meal.id);
  res.json({ ok: true });
});

export default router;

/**
 * 🏬 Shopping list by category: presets per shop, categories the users moved a product to, and the
 * automatic categories. Presets and moves belong to the user who made them and count for everyone
 * they share a plan with (user's decision 2026-12-29); the automatic ones are the same for all.
 * New names are categorized by POST /api/shopping/categorize in index.js (AI).
 */
import { Router } from 'express';
import db from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { categoryName, isShopCategory, presetName, sanitizeGroups } from '../shoppingCategories.js';

const router = Router();
router.use(requireAuth);

const MAX_PRESETS = 50;
const MAX_NAMES = 500;
/** Orders without a preset: by name, and the built-in order of the categories. */
const FIXED_SORTS = new Set(['az', 'standard']);

// The user and everyone who is a member (owner or collaborator) of one of the user's plans.
const CIRCLE = `
  WITH members AS (
    SELECT id AS plan_id, user_id FROM meal_plans
    UNION SELECT plan_id, user_id FROM plan_collaborators
  )
  SELECT other.user_id FROM members me JOIN members other ON other.plan_id = me.plan_id WHERE me.user_id = @userId
  UNION SELECT @userId`;

const presetsStmt = db.prepare(`
  SELECT p.*, u.email AS owner_email FROM shop_presets p JOIN users u ON u.id = p.user_id
  WHERE p.user_id IN (${CIRCLE}) ORDER BY p.name COLLATE NOCASE, p.id`);
const presetStmt = db.prepare(`SELECT * FROM shop_presets WHERE id = @id AND user_id IN (${CIRCLE})`);
const movesStmt = db.prepare(`
  SELECT name, category FROM shopping_category_moves
  WHERE user_id IN (${CIRCLE}) ORDER BY moved_at, rowid`);
const sortStmt = db.prepare('SELECT shopping_sort FROM users WHERE id = ?');
const setSortStmt = db.prepare('UPDATE users SET shopping_sort = ? WHERE id = ?');

function rowToPreset(row, userId) {
  let groups = null;
  try { groups = sanitizeGroups(JSON.parse(row.groups)); } catch { /* unreadable: the built-in order */ }
  const isOwn = row.user_id === userId;
  return { id: row.id, name: row.name, groups: groups ?? [], isOwn, ownerEmail: isOwn ? null : row.owner_email ?? null };
}

const readPresets = (userId) => presetsStmt.all({ userId }).map(r => rowToPreset(r, userId));

/** The chosen order; a preset that is gone (deleted, plan no longer shared) → the built-in one. */
function readSort(userId, presets) {
  const sort = sortStmt.get(userId)?.shopping_sort;
  return FIXED_SORTS.has(sort) || presets.some(p => String(p.id) === sort) ? sort : 'standard';
}

/** What the client needs to order a list. `moves`: oldest first, so the last one for a product wins. */
function readOrder(userId) {
  const presets = readPresets(userId);
  return { sort: readSort(userId, presets), presets, moves: movesStmt.all({ userId }) };
}

router.get('/', (req, res) => res.json(readOrder(req.userId)));

router.put('/sort', (req, res) => {
  const sort = String(req.body?.sort ?? '');
  if (!FIXED_SORTS.has(sort) && !readPresets(req.userId).some(p => String(p.id) === sort)) {
    return res.status(400).json({ error: 'Unbekannte Sortierung' });
  }
  setSortStmt.run(sort, req.userId);
  res.json({ sort });
});

// --- Presets. Everyone who sees one may edit it, only its owner deletes it. ---

function presetFromBody(body) {
  const name = presetName(body?.name);
  const groups = sanitizeGroups(body?.groups);
  if (!name) return { error: 'Gib dem Geschäft einen Namen.' };
  if (!groups) return { error: 'Die Reihenfolge ist leer.' };
  return { name, groups: JSON.stringify(groups) };
}

// A new preset is the one to shop with: it becomes the user's order at once.
router.post('/presets', (req, res) => {
  const { name, groups, error } = presetFromBody(req.body);
  if (error) return res.status(400).json({ error });
  if (db.prepare('SELECT COUNT(*) AS n FROM shop_presets WHERE user_id = ?').get(req.userId).n >= MAX_PRESETS) {
    return res.status(400).json({ error: `Mehr als ${MAX_PRESETS} Geschäfte sind nicht möglich.` });
  }
  const { lastInsertRowid } = db.prepare('INSERT INTO shop_presets (user_id, name, groups) VALUES (?, ?, ?)').run(req.userId, name, groups);
  setSortStmt.run(String(lastInsertRowid), req.userId);
  res.status(201).json(readOrder(req.userId));
});

router.put('/presets/:id', (req, res) => {
  const row = presetStmt.get({ id: Number(req.params.id) || 0, userId: req.userId });
  if (!row) return res.status(404).json({ error: 'Geschäft nicht gefunden' });
  const { name, groups, error } = presetFromBody(req.body);
  if (error) return res.status(400).json({ error });
  db.prepare("UPDATE shop_presets SET name = ?, groups = ?, updated_at = datetime('now') WHERE id = ?").run(name, groups, row.id);
  res.json(readOrder(req.userId));
});

router.delete('/presets/:id', (req, res) => {
  const { changes } = db.prepare('DELETE FROM shop_presets WHERE id = ? AND user_id = ?').run(Number(req.params.id) || 0, req.userId);
  if (changes === 0) return res.status(404).json({ error: 'Geschäft nicht gefunden' });
  res.json(readOrder(req.userId));
});

// --- Categories ---

/** Moves a product for good. The newest move counts, whoever of the circle made it. */
router.put('/category', (req, res) => {
  const name = categoryName(req.body?.name);
  const { category } = req.body ?? {};
  if (!name || !isShopCategory(category)) return res.status(400).json({ error: 'name und category sind erforderlich' });
  db.prepare(`
    INSERT INTO shopping_category_moves (user_id, name, category, moved_at) VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ON CONFLICT(user_id, name) DO UPDATE SET category = excluded.category, moved_at = excluded.moved_at
  `).run(req.userId, name, category);
  res.json({ name, category });
});

const cachedStmt = db.prepare('SELECT category FROM shopping_categories WHERE name = ?');

/** Unique cache names of a request's `names`, or null when it is not a usable list. */
export function namesFromBody(body, max = MAX_NAMES) {
  if (!Array.isArray(body?.names) || body.names.length > max) return null;
  return [...new Set(body.names.map(categoryName).filter(Boolean))];
}

/** Known automatic categories of `names`, and the names without one. */
export function cachedCategories(names) {
  const categories = {};
  const missing = [];
  for (const name of names) {
    const hit = cachedStmt.get(name);
    if (hit && isShopCategory(hit.category)) categories[name] = hit.category;
    else missing.push(name);
  }
  return { categories, missing };
}

export const saveCategories = db.transaction((categories) => {
  const insert = db.prepare(`INSERT INTO shopping_categories (name, category) VALUES (?, ?)
    ON CONFLICT(name) DO UPDATE SET category = excluded.category`);
  for (const [name, category] of Object.entries(categories)) insert.run(name, category);
});

// Without AI: what is known already. The client asks /categorize for the `missing` ones.
router.post('/categories', (req, res) => {
  const names = namesFromBody(req.body);
  if (!names) return res.status(400).json({ error: 'names ist erforderlich' });
  res.json(cachedCategories(names));
});

export default router;

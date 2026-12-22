/**
 * Content history of recipes (table meal_revisions): name, ingredients, servings and text of every
 * saved version, with where it came from. Recorded by POST/PUT /api/meals and the batch scripts;
 * read by the re-parse button (server/recipeReparse.js), which needs to tell the user's own
 * changes from what an import or the AI wrote. Started 2026-12-19 — older recipes begin with a
 * 'baseline' version (their state before the first tracked change). The form can go back to a
 * version (getRevision); saving that adds a 'restore' version, the history itself only grows.
 */
import db from './db.js';
import { RECIPE_ENGINE_VERSION, RECIPE_ENGINE_VERSIONS, ingredientLinesForPrompt } from './recipeStyle.js';
import { diffLines, paragraphs, parseList, restoreChanges, sameContent, sameIngredients } from './revisionChanges.js';

/** source → label for the AI. */
export const REVISION_SOURCES = {
  baseline: 'Stand vor Beginn des Verlaufs (Herkunft unbekannt)',
  manual: 'vom Benutzer selbst angelegt',
  edit: 'BEARBEITUNG DURCH DEN BENUTZER',
  'import-url': 'Import von einer Website (Engine)',
  'import-text': 'Import aus eingefügtem Text (Engine)',
  'import-photo': 'Import von Fotos (Engine)',
  'ai-generate': 'von der KI erstellt (Engine)',
  reparse: 'neu geparst (Engine)',
  chat: 'ÄNDERUNG ÜBER DEN REZEPT-CHAT AUF WUNSCH DES BENUTZERS',
  'protein-upgrade': 'PROTEIN-UPGRADE AUF WUNSCH DES BENUTZERS',
  restore: 'VOM BENUTZER AUF DIESEN FRÜHEREN STAND ZURÜCKGESETZT',
  variant: 'als Kopie/Variante eines anderen Rezepts angelegt',
  wok: 'im Wokplaner erstellt (Engine)',
  restyle: 'Zubereitung nach dem Regelwerk neu gegliedert (Engine, Stapel)',
  markers: 'Mengen-Marker gesetzt (Skript)',
  reorder: 'Zutaten nach Verwendung sortiert (Skript)',
  normalize: 'Einheiten umgerechnet, Mengen gerundet, österreichische Zutatennamen (Skript)',
  upgrade: 'Altbestand überarbeitet: Zubereitung nach dem Regelwerk, Zutaten nach Komponenten und Verwendung, Portionenzahl (Engine, Stapel)',
  other: 'Änderung außerhalb des Rezeptformulars',
};
/** Changes that express what the user wants — the re-parse must keep them. */
export const USER_SOURCES = new Set(['manual', 'edit', 'chat', 'protein-upgrade', 'restore']);
/** Sources that (re)build the whole recipe with the current engine → meals.engine_version. */
export const ENGINE_SOURCES = new Set(['import-url', 'import-text', 'import-photo', 'ai-generate', 'reparse', 'wok']);
const MAX_REVISIONS = 40;

const selectLast = db.prepare('SELECT * FROM meal_revisions WHERE meal_id = ? ORDER BY id DESC LIMIT 1');
const insert = db.prepare(`INSERT INTO meal_revisions (meal_id, user_id, source, name, ingredients, default_servings, recipe_text, shopping_ingredients, engine_version, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))`);
const setShopping = db.prepare('UPDATE meal_revisions SET shopping_ingredients = ? WHERE id = ?');
const prune = db.prepare(`DELETE FROM meal_revisions WHERE meal_id = ? AND id NOT IN
  (SELECT id FROM meal_revisions WHERE meal_id = ? ORDER BY id DESC LIMIT ${MAX_REVISIONS})`);

/** A meals row (or revision row) → the four tracked fields, ingredients as normalized JSON. */
export function snapshotFromRow(row) {
  let ingredients = [];
  try { ingredients = JSON.parse(row.ingredients || '[]'); } catch { /* broken JSON → empty */ }
  return {
    name: row.name || '',
    ingredients: JSON.stringify(ingredients),
    default_servings: Number(row.default_servings) || null,
    recipe_text: row.recipe_text || '',
  };
}

/** A meals row with its shopping list ('[]' = none; a version without a recorded one has NULL). */
const snapshotOfMeal = row => ({
  ...snapshotFromRow(row),
  shopping_ingredients: row.shopping_ingredients === undefined ? null : row.shopping_ingredients || '[]',
});

/** The engine result the client sends along ({ source, name, ingredients, defaultServings, recipeText }). */
function snapshotFromClient(input) {
  if (!input || typeof input !== 'object' || !Array.isArray(input.ingredients)) return null;
  const ingredients = input.ingredients.slice(0, 200).map(i => ({
    name: String(i?.name ?? '').slice(0, 200),
    amount: Number(i?.amount) || 0,
    ...(i?.amountMax != null && Number.isFinite(Number(i.amountMax)) ? { amountMax: Number(i.amountMax) } : {}),
    unit: String(i?.unit ?? '').slice(0, 20),
    ...(i?.section ? { section: String(i.section).slice(0, 80) } : {}),
  })).filter(i => i.name);
  return {
    name: String(input.name ?? '').slice(0, 200),
    ingredients: JSON.stringify(ingredients),
    default_servings: Number(input.defaultServings) || null,
    recipe_text: String(input.recipeText ?? '').slice(0, 20000),
  };
}

/**
 * `engineVersion`: the engine live at the time (default: now); null for user changes and a baseline.
 * A 'restore' carries the engine version the recipe went back to.
 */
export function recordRevision(mealId, userId, source, snap, createdAt = null, engineVersion = RECIPE_ENGINE_VERSION) {
  // The user's own changes and a baseline of unknown origin carry no engine version.
  const noEngine = source === 'baseline' || (USER_SOURCES.has(source) && source !== 'restore');
  insert.run(mealId, userId, source, snap.name, snap.ingredients, snap.default_servings, snap.recipe_text,
    snap.shopping_ingredients ?? null, noEngine ? null : engineVersion, createdAt);
  prune.run(mealId, mealId);
}

/**
 * Records a content change of a meal. `before` = row before the change (null when created),
 * `after` = row after. `revision` (from the client, optional): { source, engine? } — `engine` is
 * what an import / re-parse produced in the form before the user changed it further.
 */
const validSource = s => (typeof s === 'string' && REVISION_SOURCES[s] && s !== 'baseline' ? s : null);

/**
 * The engine version a save leaves on the meal: the current one when an import, AI recipe, wok
 * or re-parse built it; otherwise null (= keep). Chat edits and batch runs touch parts only.
 */
export function engineVersionForSave(revision) {
  const sources = [validSource(revision?.source), validSource(revision?.engine?.source)];
  return sources.some(s => s && ENGINE_SOURCES.has(s)) ? RECIPE_ENGINE_VERSION : null;
}

/**
 * The engine version a recipe has again after going back to one of its versions: that of the last
 * import, re-parse or restore up to there. undefined when `revision` (from the client) is no restore.
 */
export function restoredEngineVersion(meal, revision) {
  if (validSource(revision?.engine?.source) !== 'restore') return undefined;
  const rows = db.prepare('SELECT id, source, engine_version FROM meal_revisions WHERE meal_id = ? ORDER BY id').all(meal.id);
  if (!rows.some(r => r.id === revision.engine.revisionId)) return undefined;
  const builds = rows.filter(r => ENGINE_SOURCES.has(r.source) || r.source === 'restore');
  if (builds.length === 0) return meal.engine_version; // never rebuilt since the history began
  const last = builds.filter(r => r.id <= revision.engine.revisionId).pop();
  if (last) return last.engine_version;
  // Older than the history: by the recipe's age, like migration v33. Typed by hand = no engine.
  return rows[0].source === 'baseline' ? (meal.created_at < '2026-04-02' ? 1 : 2) : null;
}

/**
 * A copy (variant) inherits the original's history, so a re-parse still sees the user's changes.
 * `original` = the original's meals row; without a history its current state becomes the baseline.
 */
export function copyRevisions(original, toMealId, userId) {
  const copied = db.prepare(`INSERT INTO meal_revisions (meal_id, user_id, source, name, ingredients, default_servings, recipe_text, shopping_ingredients, engine_version, created_at)
    SELECT ?, user_id, source, name, ingredients, default_servings, recipe_text, shopping_ingredients, engine_version, created_at
    FROM meal_revisions WHERE meal_id = ? AND user_id = ? ORDER BY id`).run(toMealId, original.id, userId).changes;
  if (copied === 0) recordRevision(toMealId, userId, 'baseline', snapshotOfMeal(original), original.created_at || null);
}

export function recordMealChange({ before, after, userId, revision, defaultSource }) {
  const engine = snapshotFromClient(revision?.engine);
  // After an import in the form, what the user changed before saving is their edit.
  const source = validSource(revision?.source) || (engine ? 'edit' : defaultSource);
  const engineSource = validSource(revision?.engine?.source) || 'reparse';
  const engineOf = s => (s === 'restore' ? after.engine_version ?? null : RECIPE_ENGINE_VERSION);
  const afterSnap = snapshotOfMeal(after);
  const lastRow = selectLast.get(after.id);
  let last = lastRow ? snapshotFromRow(lastRow) : null;

  db.transaction(() => {
    if (before) {
      const beforeSnap = snapshotOfMeal(before);
      if (!last) {
        if (sameContent(beforeSnap, afterSnap) && !engine) return;
        recordRevision(after.id, userId, 'baseline', beforeSnap, before.created_at || null);
        last = beforeSnap;
      } else if (!sameContent(last, beforeSnap)) {
        // Changed by a path that records nothing (e.g. a script) — kept apart from this change.
        recordRevision(after.id, userId, 'other', beforeSnap);
        last = beforeSnap;
      }
    }
    if (engine && !(last && sameContent(last, engine))) {
      recordRevision(after.id, userId, engineSource, engine, null, engineOf(engineSource));
      last = engine;
    }
    if (!last || !sameContent(last, afterSnap)) recordRevision(after.id, userId, source, afterSnap, null, engineOf(source));
    // A new shopping list alone is no version of its own, the newest one just gets it.
    else if (afterSnap.shopping_ingredients !== null) setShopping.run(afterSnap.shopping_ingredients, selectLast.get(after.id).id);
  })();
}

// ---------------------------------------------------------------------------------------------
// History for the AI: what changed from version to version, the user's changes in full.

function ingredientLines(json) {
  let list = [];
  try { list = JSON.parse(json || '[]'); } catch { /* empty */ }
  return list.map(i => {
    const amount = i.unit === 'NB' ? 'nach Belieben' : `${i.amount}${i.amountMax ? `–${i.amountMax}` : ''} ${i.unit === 'Stück' ? 'Stück' : i.unit}`;
    return `${i.section ? `[${i.section}] ` : ''}${amount} ${i.name}`.replace(/\s+/g, ' ').trim();
  });
}
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)} …` : s);

function describeChange(prev, cur, isUser) {
  const out = [];
  if (prev.name !== cur.name) out.push(`Name: "${prev.name}" → "${cur.name}"`);
  if (Number(prev.default_servings) !== Number(cur.default_servings)) out.push(`Portionen: ${prev.default_servings} → ${cur.default_servings}`);
  const ing = diffLines(ingredientLines(prev.ingredients), ingredientLines(cur.ingredients)).filter(d => d.op !== ' ');
  const txt = diffLines(paragraphs(prev.recipe_text), paragraphs(cur.recipe_text)).filter(d => d.op !== ' ');
  if (isUser) {
    if (ing.length) out.push('Zutaten:', ...ing.map(d => `  ${d.op} ${d.text}`));
    if (txt.length) out.push('Zubereitung:', ...txt.map(d => `  ${d.op} ${clip(d.text, 600)}`));
  } else {
    // Engine changes only as a summary — what counts is what the user changed afterwards.
    if (ing.length) out.push(`Zutatenliste von der Engine geändert (${ing.length} Zeilen).`);
    if (txt.length) out.push(`Zubereitung von der Engine geändert (${txt.length} Absätze).`);
  }
  return out.length ? out : ['(keine inhaltliche Änderung)'];
}

/**
 * The meal's history as prompt text, newest versions kept when it gets long. Empty string when
 * nothing has been recorded yet.
 */
export function historyForPrompt(mealId, maxChars = 14000) {
  const rows = db.prepare('SELECT * FROM meal_revisions WHERE meal_id = ? ORDER BY id').all(mealId);
  if (rows.length === 0) return '';
  const blocks = rows.map((row, idx) => {
    const engine = row.engine_version && !USER_SOURCES.has(row.source) ? `, Engine v${row.engine_version}` : '';
    const head = `Fassung ${idx + 1} – ${REVISION_SOURCES[row.source] || row.source}${engine}, ${row.created_at}`;
    if (idx === 0) return `${head}: Ausgangsstand.`;
    const lines = describeChange(snapshotFromRow(rows[idx - 1]), snapshotFromRow(row), USER_SOURCES.has(row.source));
    return `${head}:\n${lines.join('\n')}`;
  });
  const kept = [];
  let size = 0;
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (size + blocks[i].length > maxChars && kept.length) { kept.unshift('(ältere Fassungen gekürzt)'); break; }
    kept.unshift(blocks[i]);
    size += blocks[i].length;
  }
  return kept.join('\n\n');
}

/** Short neutral summary for the history list ("Name", "Zutaten: 3 Zeilen", …). */
function summarizeChange(prev, cur) {
  const out = [];
  if (prev.name !== cur.name) out.push('Name');
  if (Number(prev.default_servings) !== Number(cur.default_servings)) out.push(`Portionen ${prev.default_servings} → ${cur.default_servings}`);
  const ing = diffLines(ingredientLines(prev.ingredients), ingredientLines(cur.ingredients)).filter(d => d.op !== ' ').length;
  const txt = diffLines(paragraphs(prev.recipe_text), paragraphs(cur.recipe_text)).filter(d => d.op !== ' ').length;
  if (ing) out.push(`Zutaten: ${ing} ${ing === 1 ? 'Zeile' : 'Zeilen'}`);
  if (txt) out.push(`Zubereitung: ${txt} ${txt === 1 ? 'Absatz' : 'Absätze'}`);
  return out;
}

/** The history of a meal (row) for the edit form: newest first, without the content. */
export function listRevisions(meal) {
  const rows = db.prepare('SELECT * FROM meal_revisions WHERE meal_id = ? ORDER BY id').all(meal.id);
  return rows.map((row, idx) => {
    const isUser = USER_SOURCES.has(row.source);
    const summary = idx === 0 ? [] : summarizeChange(snapshotFromRow(rows[idx - 1]), snapshotFromRow(row));
    return {
      id: row.id, source: row.source, byUser: isUser, createdAt: row.created_at,
      engineVersion: row.engine_version, engineLabel: row.engine_version ? RECIPE_ENGINE_VERSIONS[row.engine_version] || null : null,
      summary,
      // Nothing to go back to: the recipe is like this now.
      current: sameContent(row, meal),
    };
  }).reverse();
}

/**
 * One version of a meal (row) for „Wiederherstellen“ in the edit form, or null. `shoppingIngredients`
 * is null when it is unknown (versions before 2026-12-22 with other ingredients than today) — the
 * form then has it made from `ingredientText`. `changes` = compared with the saved recipe.
 */
export function getRevision(meal, revisionId) {
  const row = db.prepare('SELECT * FROM meal_revisions WHERE id = ? AND meal_id = ?').get(revisionId, meal.id);
  if (!row) return null;
  const ingredients = parseList(row.ingredients);
  const shopping = row.shopping_ingredients ?? (sameIngredients(row.ingredients, meal.ingredients) ? meal.shopping_ingredients || '[]' : null);
  return {
    id: row.id, createdAt: row.created_at,
    name: row.name || '', ingredients, defaultServings: row.default_servings, recipeText: row.recipe_text || '',
    shoppingIngredients: shopping === null ? null : parseList(shopping),
    ingredientText: ingredientLinesForPrompt(ingredients),
    changes: restoreChanges(meal, row),
  };
}

/** The engine version of the newest version an engine (not the user) wrote, or null. */
export function lastEngineVersion(mealId) {
  const row = db.prepare(`SELECT engine_version FROM meal_revisions WHERE meal_id = ? AND engine_version IS NOT NULL
    AND source NOT IN (${[...USER_SOURCES].map(() => '?').join(',')}) ORDER BY id DESC LIMIT 1`).get(mealId, ...USER_SOURCES);
  return row?.engine_version ?? null;
}

/** Number of user changes in the history (for the UI). */
export function countUserRevisions(mealId) {
  return db.prepare(`SELECT COUNT(*) AS n FROM meal_revisions WHERE meal_id = ? AND source IN (${[...USER_SOURCES].map(() => '?').join(',')})`)
    .get(mealId, ...USER_SOURCES).n;
}

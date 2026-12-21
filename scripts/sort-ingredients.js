#!/usr/bin/env node
/**
 * Sorts the ingredient lists of existing recipes by first use in the text, with the same code as
 * the form's „↕ Nach Verwendung“ button (src/utils/ingredientOrder.ts, no AI). Two steps like
 * scripts/restyle-recipes.js — preview first, write only after review:
 *
 *   node scripts/sort-ingredients.js --user 2 [--out file.json]
 *       Preview of every list that would change (order inside its subheadings only).
 *   node scripts/sort-ingredients.js --apply file.json [--only id,id] [--skip id,id]
 *       Writes the reviewed lists; skips recipes whose list or text changed since the preview,
 *       saves a backup and records the recipe history.
 *   node scripts/sort-ingredients.js --restore file.backup-….json
 */
import Database from 'better-sqlite3';
import { execFileSync } from 'child_process';
import { readFileSync, readdirSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { recordMealChange } from '../server/mealRevisions.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback = null) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const idList = (name) => (opt(name) || '').split(',').map(s => s.trim()).filter(Boolean);
const db = new Database(join(root, 'server/data/essensplaner.db'));
db.pragma('busy_timeout = 5000');

/** The client's sorter, compiled for Node. */
async function loadSorter() {
  mkdirSync(join(root, 'node_modules/.cache'), { recursive: true });
  const out = mkdtempSync(join(root, 'node_modules/.cache/sort-ingredients-'));
  try {
    execFileSync(join(root, 'node_modules/.bin/tsc'), ['src/utils/ingredientOrder.ts', '--outDir', out,
      '--target', 'es2022', '--module', 'es2022', '--moduleResolution', 'bundler', '--skipLibCheck'], { cwd: root, stdio: 'inherit' });
    writeFileSync(join(out, 'package.json'), '{"type":"module"}');
    const utils = join(out, 'utils');
    for (const f of readdirSync(utils)) {
      writeFileSync(join(utils, f), readFileSync(join(utils, f), 'utf8').replace(/from '(\.\/[\w]+)'/g, "from '$1.js'"));
    }
    return (await import(pathToFileURL(join(utils, 'ingredientOrder.js')).href)).sortByOrderOfUse;
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

async function preview() {
  const userId = Number(opt('user'));
  if (!userId) throw new Error('--user <id> fehlt');
  const sortByOrderOfUse = await loadSorter();
  const outFile = opt('out', join(root, `server/data/restyle/order-user${userId}-${Date.now()}.json`));
  mkdirSync(dirname(outFile), { recursive: true });
  const meals = db.prepare(`SELECT id, name, ingredients, recipe_text FROM meals
    WHERE user_id = ? AND is_quick = 0 AND is_drink = 0 AND (category IS NULL OR category != 'wok')
      AND recipe_text IS NOT NULL AND recipe_text != ''`).all(userId);
  const results = [];
  for (const m of meals) {
    const { ingredients, changed } = sortByOrderOfUse(JSON.parse(m.ingredients || '[]'), m.recipe_text);
    if (changed) results.push({ id: m.id, name: m.name, recipeText: m.recipe_text, before: m.ingredients, after: JSON.stringify(ingredients) });
  }
  results.sort((a, b) => a.name.localeCompare(b.name, 'de'));
  writeFileSync(outFile, JSON.stringify({ createdAt: new Date().toISOString(), userId, results }, null, 2));
  console.log(`${results.length} von ${meals.length} Zutatenlisten würden umsortiert. Vorschau: ${outFile}. Datenbank unverändert.`);
}

/** Writes { id: ingredients JSON } in one transaction and records the recipe history. */
function write(rows, valueOf, source) {
  const get = db.prepare('SELECT * FROM meals WHERE id = ?');
  const set = db.prepare('UPDATE meals SET ingredients = ? WHERE id = ?');
  db.transaction(() => { for (const row of rows) set.run(valueOf(row), row.id); })();
  for (const before of rows) {
    try {
      recordMealChange({ before, after: get.get(before.id), userId: before.user_id, revision: { source }, defaultSource: source });
    } catch (err) {
      console.log(`– Verlauf für ${before.name} nicht gespeichert: ${err.message}`);
    }
  }
}

const sameItems = (a, b) => {
  const key = list => JSON.parse(list).map(i => JSON.stringify(i)).sort().join('\n');
  return key(a) === key(b);
};

function apply(file) {
  const { results } = JSON.parse(readFileSync(file, 'utf-8'));
  const only = new Set(idList('only'));
  const skip = new Set(idList('skip'));
  const get = db.prepare('SELECT * FROM meals WHERE id = ?');
  const after = new Map();
  const rows = [];
  for (const r of results.filter(x => (!only.size || only.has(x.id)) && !skip.has(x.id))) {
    const row = get.get(r.id);
    if (!row || row.ingredients !== r.before || row.recipe_text !== r.recipeText) { console.log(`– ${r.name}: geändert oder gelöscht, übersprungen`); continue; }
    if (!sameItems(r.before, r.after)) { console.log(`– ${r.name}: Vorschau enthält andere Zutaten, übersprungen`); continue; }
    rows.push(row);
    after.set(r.id, r.after);
  }
  const backupFile = file.replace(/\.json$/, `.backup-${Date.now()}.json`);
  writeFileSync(backupFile, JSON.stringify(rows.map(r => ({ id: r.id, name: r.name, ingredients: r.ingredients })), null, 2));
  write(rows, row => after.get(row.id), 'reorder');
  console.log(`${rows.length} Zutatenlisten sortiert. Sicherung: ${backupFile}`);
}

function restore(file) {
  const backup = new Map(JSON.parse(readFileSync(file, 'utf-8')).map(b => [b.id, b.ingredients]));
  const get = db.prepare('SELECT * FROM meals WHERE id = ?');
  const rows = [...backup.keys()].map(id => get.get(id)).filter(Boolean);
  // Only undo the order: a list edited since then keeps its items.
  const same = rows.filter(r => sameItems(r.ingredients, backup.get(r.id)));
  write(same, row => backup.get(row.id), 'other');
  console.log(`${same.length} Zutatenlisten wiederhergestellt, ${backup.size - same.length} seither geändert und belassen.`);
}

if (opt('apply')) apply(opt('apply'));
else if (opt('restore')) restore(opt('restore'));
else await preview();

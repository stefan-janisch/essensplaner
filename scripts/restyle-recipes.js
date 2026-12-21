#!/usr/bin/env node
/**
 * Re-writes existing recipe texts by the app's recipe style (server/recipeStyle.js) — in two
 * steps, so nothing changes before the before/after has been reviewed:
 *
 *   node scripts/restyle-recipes.js --user 2 [--min-steps 25] [--out server/data/restyle/x.json]
 *       Preview: runs the clean-up prompt (DEFAULT_MODEL) on the user's recipes with at least
 *       --min-steps numbered steps (QuickMeals and drinks excluded) and writes before/after to
 *       the JSON file. The database is only read.
 *
 *   … --ids id,id   picks these recipes of the user instead (any step count).
 *
 *   node scripts/restyle-recipes.js --apply server/data/restyle/x.json [--only id,id] [--skip id,id]
 *       Writes the "after" texts. Skips a recipe whose text changed since the preview, saves the
 *       replaced texts to <file>.backup-<time>.json first (undo: --restore <backup>).
 *
 *   node scripts/restyle-recipes.js --restore server/data/restyle/x.backup-….json
 */
import Database from 'better-sqlite3';
import OpenAI from 'openai';
import toml from '@iarna/toml';
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { recordMealChange } from '../server/mealRevisions.js';
import { DEFAULT_MODEL } from '../server/aiModels.js';
import { buildCleanRecipeMessages, ingredientLinesForPrompt } from '../server/recipeStyle.js';
import { sanitizeLlmInput } from '../server/utils/security.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback = null) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const idList = (name) => (opt(name) || '').split(',').map(s => s.trim()).filter(Boolean);

const db = new Database(join(root, 'server/data/essensplaner.db'));
db.pragma('busy_timeout = 5000');
const countSteps = (text) => (String(text || '').match(/^\s*\d+[.)]\s/gm) || []).length;
// USD per 1M tokens, for the printed estimate only (the server logs real usage in ai_usage).
const PRICE = { input: 2.0, output: 10.0 };

async function preview() {
  const userId = Number(opt('user'));
  if (!userId) throw new Error('--user <id> fehlt');
  const minSteps = Number(opt('min-steps', 25));
  const ids = new Set(idList('ids'));
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const outFile = opt('out', join(root, `server/data/restyle/restyle-user${userId}-${stamp}.json`));
  mkdirSync(dirname(outFile), { recursive: true });

  const meals = db.prepare(`SELECT id, name, ingredients, default_servings, recipe_text FROM meals
    WHERE user_id = ? AND is_quick = 0 AND is_drink = 0 AND recipe_text IS NOT NULL AND recipe_text != ''`).all(userId)
    .filter(m => (ids.size ? ids.has(m.id) : countSteps(m.recipe_text) >= minSteps));
  console.log(`${meals.length} Rezepte${ids.size ? '' : ` mit ≥ ${minSteps} Schritten`}, Modell ${DEFAULT_MODEL}`);

  const { key } = toml.parse(readFileSync(join(root, 'openai_credentials.toml'), 'utf-8'));
  const client = new OpenAI({ apiKey: key });
  const results = [];
  let tokensIn = 0, tokensOut = 0;
  const queue = [...meals];
  const worker = async () => {
    for (let m = queue.shift(); m; m = queue.shift()) {
      const ingredients = JSON.parse(m.ingredients || '[]');
      const messages = buildCleanRecipeMessages({
        recipeText: sanitizeLlmInput(m.recipe_text, 20000),
        ingredientText: sanitizeLlmInput(ingredientLinesForPrompt(ingredients), 8000),
        servings: m.default_servings,
      });
      try {
        const c = await client.chat.completions.create({ model: DEFAULT_MODEL, messages });
        tokensIn += c.usage?.prompt_tokens || 0;
        tokensOut += c.usage?.completion_tokens || 0;
        const after = (c.choices[0]?.message?.content || '').trim().slice(0, 20000);
        if (!after) throw new Error('leere Antwort');
        results.push({ id: m.id, name: m.name, servings: m.default_servings, stepsBefore: countSteps(m.recipe_text), stepsAfter: countSteps(after), before: m.recipe_text, after });
        console.log(`✓ ${m.name}: ${countSteps(m.recipe_text)} → ${countSteps(after)} Schritte`);
      } catch (e) {
        results.push({ id: m.id, name: m.name, error: e.message, before: m.recipe_text });
        console.log(`✗ ${m.name}: ${e.message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  results.sort((a, b) => a.name.localeCompare(b.name, 'de'));
  writeFileSync(outFile, JSON.stringify({ createdAt: new Date().toISOString(), userId, minSteps, model: DEFAULT_MODEL, results }, null, 2));
  const cost = (tokensIn * PRICE.input + tokensOut * PRICE.output) / 1e6;
  console.log(`\nVorschau: ${outFile}\nTokens ${tokensIn}/${tokensOut}, ca. $${cost.toFixed(2)}. Datenbank unverändert.`);
}

/** Recipe history (server/mealRevisions.js): before → after for each changed recipe. */
function recordHistory(beforeRows, source) {
  const getRow = db.prepare('SELECT * FROM meals WHERE id = ?');
  for (const before of beforeRows) {
    try {
      recordMealChange({ before, after: getRow.get(before.id), userId: before.user_id, revision: { source }, defaultSource: source });
    } catch (err) {
      console.log(`– Verlauf für ${before.name} nicht gespeichert: ${err.message}`);
    }
  }
}

function apply(file) {
  const { results } = JSON.parse(readFileSync(file, 'utf-8'));
  const only = new Set(idList('only'));
  const skip = new Set(idList('skip'));
  const chosen = results.filter(r => r.after && !r.error && (!only.size || only.has(r.id)) && !skip.has(r.id));
  const get = db.prepare('SELECT * FROM meals WHERE id = ?');
  const set = db.prepare('UPDATE meals SET recipe_text = ? WHERE id = ?');
  const backup = [];
  const changed = [];
  const beforeRows = [];
  for (const r of chosen) {
    const row = get.get(r.id);
    if (!row) { console.log(`– ${r.name}: gelöscht, übersprungen`); continue; }
    if (row.recipe_text !== r.before) { console.log(`– ${r.name}: seit der Vorschau geändert, übersprungen`); continue; }
    backup.push({ id: r.id, name: r.name, recipe_text: row.recipe_text });
    beforeRows.push(row);
    changed.push(r);
  }
  const backupFile = file.replace(/\.json$/, `.backup-${Date.now()}.json`);
  writeFileSync(backupFile, JSON.stringify(backup, null, 2));
  db.transaction(() => { for (const r of changed) set.run(r.after, r.id); })();
  recordHistory(beforeRows, 'restyle');
  console.log(`${changed.length} Rezepte übernommen. Sicherung: ${backupFile}`);
}

function restore(file) {
  const backup = JSON.parse(readFileSync(file, 'utf-8'));
  const set = db.prepare('UPDATE meals SET recipe_text = ? WHERE id = ?');
  const getRow = db.prepare('SELECT * FROM meals WHERE id = ?');
  const beforeRows = backup.map(b => getRow.get(b.id)).filter(Boolean);
  db.transaction(() => { for (const b of backup) set.run(b.recipe_text, b.id); })();
  recordHistory(beforeRows, 'other');
  console.log(`${backup.length} Rezepttexte wiederhergestellt.`);
}

if (opt('apply')) apply(opt('apply'));
else if (opt('restore')) restore(opt('restore'));
else await preview();

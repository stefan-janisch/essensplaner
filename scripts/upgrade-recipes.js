#!/usr/bin/env node
/**
 * Brings old recipes of one user up to the current engine where the parser alone can't — with AI,
 * in two steps like the other batch scripts (preview → review → apply):
 *
 *   - Text: the clean-up rules (server/recipeStyle.js, incl. boxes and {…} markers) for engine-v1
 *     texts not restyled yet and for texts still in English.
 *   - Ingredient list: grouped by the text's components („### Teig“ → section „Teig“, same call
 *     as /api/ingredient-sections) and sorted by order of use (src/utils/ingredientOrder.ts).
 *   - Servings: recipes with > 1000 kcal per serving get a servings check
 *     (WHOLE_RECIPE_SERVINGS_RULE: a cake counts pieces, a jar of jam portions). On apply the
 *     nutrition per serving and the portion weight are divided accordingly; plan entries keep
 *     their servings.
 *
 *   node scripts/upgrade-recipes.js --user 2 [--base server/data/restyle/normalize-….json] [--out file.json]
 *       Preview. With --base the stack-1 preview (scripts/normalize-ingredients.js) is the starting
 *       point for the lists, so the AI sees the Austrian names. The database is only read.
 *   node scripts/upgrade-recipes.js --apply file.json [--only id,id] [--skip id,id:text,id:list,id:servings]
 *       Skips a part whose data changed since the preview (a list counts as unchanged when it is
 *       the preview's or the stack-1 version of it), saves a backup, records the history („upgrade“).
 *   node scripts/upgrade-recipes.js --restore file.backup-….json
 */
import Database from 'better-sqlite3';
import OpenAI from 'openai';
import toml from '@iarna/toml';
import { execFileSync } from 'child_process';
import { readFileSync, readdirSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { recordMealChange } from '../server/mealRevisions.js';
import { DEFAULT_MODEL } from '../server/aiModels.js';
import { buildCleanRecipeMessages, ingredientLinesForPrompt } from '../server/recipeStyle.js';
import { buildSectionMessages, componentHeadings, sectionsFromAnswer } from '../server/ingredientGroups.js';
import { WHOLE_RECIPE_SERVINGS_RULE } from '../server/recipeImport.js';
import { linkedRecipesNote } from '../server/subRecipes.js';
import { sanitizeLlmInput } from '../server/utils/security.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback = null) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const idList = (name) => (opt(name) || '').split(',').map(s => s.trim()).filter(Boolean);
const db = new Database(join(root, 'server/data/essensplaner.db'));
db.pragma('busy_timeout = 5000');
// USD per 1M tokens, for the printed estimate only.
const PRICE = { input: 2.0, output: 10.0 };
const SERVINGS_CHECK_KCAL = 1000;

/** The client's sorter and section helpers, compiled for Node. */
async function loadClientUtils() {
  mkdirSync(join(root, 'node_modules/.cache'), { recursive: true });
  const out = mkdtempSync(join(root, 'node_modules/.cache/upgrade-recipes-'));
  try {
    execFileSync(join(root, 'node_modules/.bin/tsc'), ['src/utils/ingredientOrder.ts', 'src/utils/ingredientSections.ts', '--outDir', out,
      '--target', 'es2022', '--module', 'es2022', '--moduleResolution', 'bundler', '--skipLibCheck'], { cwd: root, stdio: 'inherit' });
    writeFileSync(join(out, 'package.json'), '{"type":"module"}');
    const utils = readdirSync(out).includes('utils') ? join(out, 'utils') : out;
    for (const f of readdirSync(utils)) {
      writeFileSync(join(utils, f), readFileSync(join(utils, f), 'utf8').replace(/from '(\.\/[\w]+)'/g, "from '$1.js'"));
    }
    const order = await import(pathToFileURL(join(utils, 'ingredientOrder.js')).href);
    const sections = await import(pathToFileURL(join(utils, 'ingredientSections.js')).href);
    return { sortByOrderOfUse: order.sortByOrderOfUse, withSections: sections.withSections, hasSections: sections.hasSections };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

const ENGLISH = /\b(the|and|with|until|minutes|add|heat|stir|into|over|bowl|pan)\b/gi;
const isEnglish = text => (String(text || '').match(ENGLISH) || []).length > 8;
const countSteps = text => (String(text || '').match(/^\s*\d+[.)]\s/gm) || []).length;
const fmt = i => `${i.unit === 'NB' || !i.amount ? '' : `${i.amount}${i.amountMax ? `–${i.amountMax}` : ''} ${i.unit === 'Stück' ? '' : i.unit} `}${i.name}`.replace(/\s+/g, ' ').trim();

function parseJson(text) {
  const s = String(text || '').replace(/```(?:json)?/g, '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  return a >= 0 && b > a ? JSON.parse(s.slice(a, b + 1)) : null;
}

const SERVINGS_PROMPT = `Du prüfst die Portionenzahl eines Rezepts aus einer Rezeptsammlung. Die Zutatenmengen sind die Gesamtmengen; die Nährwerte pro Portion werden durch die Portionenzahl geteilt. ${WHOLE_RECIPE_SERVINGS_RULE} Bei einem Hauptgericht, das wirklich für die angegebene Personenzahl gedacht ist, bleibt die Zahl. Antworte nur mit JSON: {"servings": ganze Zahl, "reason": "ein kurzer deutscher Satz, woraus sich die Zahl ergibt"}.`;

async function preview() {
  const userId = Number(opt('user'));
  if (!userId) throw new Error('--user <id> fehlt');
  const { sortByOrderOfUse, withSections, hasSections } = await loadClientUtils();
  const base = opt('base') ? new Map(JSON.parse(readFileSync(opt('base'), 'utf-8')).results.filter(r => r.changes !== false).map(r => [r.id, r])) : new Map();
  const outFile = opt('out', join(root, `server/data/restyle/upgrade-user${userId}-${new Date().toISOString().slice(0, 10)}.json`));
  mkdirSync(dirname(outFile), { recursive: true });

  const restyled = new Set(db.prepare("SELECT DISTINCT meal_id FROM meal_revisions WHERE source = 'restyle'").all().map(r => r.meal_id));
  const meals = db.prepare(`SELECT id, name, category, ingredients, default_servings, recipe_text, nutrition_per_serving, portion_weight_g, engine_version, sub_recipes
    FROM meals WHERE user_id = ? AND is_quick = 0 AND is_drink = 0 AND (category IS NULL OR category NOT IN ('wok'))`).all(userId);
  const planned = db.prepare('SELECT COUNT(*) AS n, GROUP_CONCAT(servings) AS s FROM meal_plan_entries WHERE meal_id = ?');

  const { key } = toml.parse(readFileSync(join(root, 'openai_credentials.toml'), 'utf-8'));
  const client = new OpenAI({ apiKey: key });
  let tokensIn = 0, tokensOut = 0;
  const ask = async (messages) => {
    const c = await client.chat.completions.create({ model: DEFAULT_MODEL, messages });
    tokensIn += c.usage?.prompt_tokens || 0;
    tokensOut += c.usage?.completion_tokens || 0;
    return (c.choices[0]?.message?.content || '').trim();
  };

  const results = [];
  const queue = [...meals];
  const worker = async () => {
    for (let m = queue.shift(); m; m = queue.shift()) {
      const text = m.recipe_text || '';
      const original = JSON.parse(m.ingredients || '[]');
      // The list the user will have after stack 1 (same items, same positions).
      const stack1 = base.get(m.id);
      const list = stack1 ? JSON.parse(stack1.after) : original;
      const r = { id: m.id, name: m.name, errors: [] };

      // 1. Text
      const why = !text ? null : isEnglish(text) ? 'englischer Text' : m.engine_version === 1 && !restyled.has(m.id) ? 'Engine v1, noch nicht überarbeitet' : null;
      let newText = text;
      if (why) {
        try {
          const after = (await ask(buildCleanRecipeMessages({
            recipeText: sanitizeLlmInput(text, 20000),
            ingredientText: sanitizeLlmInput(ingredientLinesForPrompt(list), 8000),
            servings: m.default_servings,
            linkedNote: linkedRecipesNote(JSON.parse(m.sub_recipes || '[]')),
          }))).slice(0, 20000);
          if (!after) throw new Error('leere Antwort');
          newText = after;
          r.text = { why, before: text, after, stepsBefore: countSteps(text), stepsAfter: countSteps(after) };
        } catch (e) { r.errors.push(`Text: ${e.message}`); }
      }

      // 2. Ingredient list: components, then order of use
      if (newText && list.length >= 2 && !hasSections(list)) {
        let next = list.map((ing, index) => ({ ...ing, _i: index }));
        let grouped = false;
        const headings = componentHeadings(newText);
        if (headings.length >= 2) {
          try {
            const answer = parseJson(await ask(buildSectionMessages({ ingredients: list, recipeText: newText, headings })));
            const sections = sectionsFromAnswer(answer, list.length, headings);
            if (sections) { next = withSections(next, sections, headings); grouped = true; }
          } catch (e) { r.errors.push(`Abschnitte: ${e.message}`); }
        }
        const sorted = r.text || grouped ? sortByOrderOfUse(next, newText) : { ingredients: next, changed: false };
        next = sorted.ingredients;
        if (grouped || sorted.changed) {
          r.list = {
            why: [grouped && `${headings.length} Komponenten`, sorted.changed && 'nach Verwendung'].filter(Boolean).join(', '),
            order: next.map(i => i._i),
            sections: next.map(i => i.section ?? null),
            before: list.map(fmt),
            after: next.map(i => ({ section: i.section ?? null, line: fmt(i) })),
            base: m.ingredients,
            stack1: stack1 ? stack1.after : null,
          };
        }
      }

      // 3. Servings
      let kcal = null;
      try { kcal = JSON.parse(m.nutrition_per_serving || 'null')?.kcal ?? null; } catch { /* none */ }
      if (kcal > SERVINGS_CHECK_KCAL) {
        try {
          const answer = parseJson(await ask([
            { role: 'system', content: SERVINGS_PROMPT },
            { role: 'user', content: sanitizeLlmInput(`REZEPT: ${m.name}\nKATEGORIE: ${m.category || '–'}\nPORTIONEN BISHER: ${m.default_servings} (≈ ${Math.round(kcal)} kcal pro Portion)\n\nZUTATEN:\n${ingredientLinesForPrompt(list)}\n\nZUBEREITUNG (Anfang):\n${newText.slice(0, 2500)}`, 12000) },
          ]));
          const servings = Math.round(Number(answer?.servings));
          if (Number.isInteger(servings) && servings >= 1 && servings <= 200 && servings !== m.default_servings) {
            const p = planned.get(m.id);
            r.servings = {
              before: m.default_servings, after: servings, reason: String(answer.reason || '').slice(0, 300),
              kcalBefore: Math.round(kcal), kcalAfter: Math.round(kcal * m.default_servings / servings),
              weightBefore: m.portion_weight_g, weightAfter: m.portion_weight_g ? Math.round(m.portion_weight_g * m.default_servings / servings) : null,
              planned: p.n ? `${p.n}× im Plan (${p.s} Portionen)` : null,
              base: { default_servings: m.default_servings, nutrition_per_serving: m.nutrition_per_serving, portion_weight_g: m.portion_weight_g },
            };
          }
        } catch (e) { r.errors.push(`Portionen: ${e.message}`); }
      }

      if (r.text || r.list || r.servings || r.errors.length) results.push(r);
      console.log(`${r.text ? 'T' : '·'}${r.list ? 'Z' : '·'}${r.servings ? 'P' : '·'}${r.errors.length ? '!' : ' '} ${m.name}`);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  results.sort((a, b) => a.name.localeCompare(b.name, 'de'));
  writeFileSync(outFile, JSON.stringify({ createdAt: new Date().toISOString(), userId, model: DEFAULT_MODEL, base: opt('base'), results }, null, 2));
  const n = k => results.filter(r => r[k]).length;
  const cost = (tokensIn * PRICE.input + tokensOut * PRICE.output) / 1e6;
  console.log(`\nTexte ${n('text')}, Zutatenlisten ${n('list')}, Portionen ${n('servings')}, Fehler ${results.filter(r => r.errors.length).length}.`);
  console.log(`Vorschau: ${outFile}\nTokens ${tokensIn}/${tokensOut}, ca. $${cost.toFixed(2)}. Datenbank unverändert.`);
}

const NUTRITION_DECIMALS = 1;
/** Nutrition per serving for a new servings count: every number × factor. */
function scaleNutrition(json, factor) {
  const n = JSON.parse(json || 'null');
  if (!n || typeof n !== 'object') return json;
  const out = {};
  for (const [k, v] of Object.entries(n)) {
    out[k] = typeof v === 'number' ? Number((v * factor).toFixed(k === 'kcal' ? 0 : NUTRITION_DECIMALS)) : v;
  }
  return JSON.stringify(out);
}

/** The preview's list change applied to the current list — null if the list is not the one previewed. */
function reorderedList(current, list) {
  if (current !== list.base && current !== list.stack1) return null;
  const items = JSON.parse(current);
  if (items.length !== list.order.length) return null;
  return JSON.stringify(list.order.map((from, k) => {
    const { section: _old, ...ing } = items[from];
    return list.sections[k] ? { ...ing, section: list.sections[k] } : ing;
  }));
}

function apply(file) {
  const { results } = JSON.parse(readFileSync(file, 'utf-8'));
  const only = new Set(idList('only'));
  const skips = idList('skip');
  const skipAll = new Set(skips.filter(s => !s.includes(':')));
  const skipPart = new Set(skips.filter(s => s.includes(':')));
  const get = db.prepare('SELECT * FROM meals WHERE id = ?');
  const set = db.prepare(`UPDATE meals SET recipe_text = ?, ingredients = ?, default_servings = ?, nutrition_per_serving = ?, portion_weight_g = ? WHERE id = ?`);
  const backup = [];
  const writes = [];
  for (const r of results.filter(x => (!only.size || only.has(x.id)) && !skipAll.has(x.id))) {
    const row = get.get(r.id);
    if (!row) { console.log(`– ${r.name}: gelöscht, übersprungen`); continue; }
    const next = { recipe_text: row.recipe_text, ingredients: row.ingredients, default_servings: row.default_servings, nutrition_per_serving: row.nutrition_per_serving, portion_weight_g: row.portion_weight_g };
    const done = [];
    if (r.text && !skipPart.has(`${r.id}:text`)) {
      if (row.recipe_text === r.text.before) { next.recipe_text = r.text.after; done.push('Text'); } else console.log(`– ${r.name}: Text seit der Vorschau geändert, übersprungen`);
    }
    if (r.list && !skipPart.has(`${r.id}:list`)) {
      const list = reorderedList(row.ingredients, r.list);
      if (list) { next.ingredients = list; done.push('Zutaten'); } else console.log(`– ${r.name}: Zutatenliste seit der Vorschau geändert, übersprungen`);
    }
    if (r.servings && !skipPart.has(`${r.id}:servings`)) {
      const b = r.servings.base;
      if (row.default_servings === b.default_servings && row.nutrition_per_serving === b.nutrition_per_serving && row.portion_weight_g === b.portion_weight_g) {
        const factor = b.default_servings / r.servings.after;
        next.default_servings = r.servings.after;
        next.nutrition_per_serving = scaleNutrition(row.nutrition_per_serving, factor);
        next.portion_weight_g = row.portion_weight_g ? Math.round(row.portion_weight_g * factor) : row.portion_weight_g;
        done.push('Portionen');
      } else console.log(`– ${r.name}: Portionen/Nährwerte seit der Vorschau geändert, übersprungen`);
    }
    if (!done.length) continue;
    backup.push({ id: r.id, name: r.name, before: { recipe_text: row.recipe_text, ingredients: row.ingredients, default_servings: row.default_servings, nutrition_per_serving: row.nutrition_per_serving, portion_weight_g: row.portion_weight_g }, after: next });
    writes.push({ row, next, done });
  }
  const backupFile = file.replace(/\.json$/, `.backup-${Date.now()}.json`);
  writeFileSync(backupFile, JSON.stringify(backup, null, 2));
  db.transaction(() => {
    for (const { row, next } of writes) set.run(next.recipe_text, next.ingredients, next.default_servings, next.nutrition_per_serving, next.portion_weight_g, row.id);
  })();
  for (const { row, done } of writes) {
    try {
      recordMealChange({ before: row, after: get.get(row.id), userId: row.user_id, revision: { source: 'upgrade' }, defaultSource: 'upgrade' });
    } catch (err) {
      console.log(`– Verlauf für ${row.name} nicht gespeichert: ${err.message}`);
    }
    console.log(`✓ ${row.name}: ${done.join(', ')}`);
  }
  console.log(`${writes.length} Rezepte überarbeitet. Sicherung: ${backupFile}`);
}

function restore(file) {
  const backup = JSON.parse(readFileSync(file, 'utf-8'));
  const get = db.prepare('SELECT * FROM meals WHERE id = ?');
  const set = db.prepare(`UPDATE meals SET recipe_text = ?, ingredients = ?, default_servings = ?, nutrition_per_serving = ?, portion_weight_g = ? WHERE id = ?`);
  const same = (row, v) => row && ['recipe_text', 'ingredients', 'default_servings', 'nutrition_per_serving', 'portion_weight_g'].every(k => row[k] === v[k]);
  // Only recipes still exactly as this run left them.
  const rows = backup.map(b => ({ b, row: get.get(b.id) })).filter(({ b, row }) => same(row, b.after));
  db.transaction(() => {
    for (const { b } of rows) set.run(b.before.recipe_text, b.before.ingredients, b.before.default_servings, b.before.nutrition_per_serving, b.before.portion_weight_g, b.id);
  })();
  for (const { row } of rows) {
    try { recordMealChange({ before: row, after: get.get(row.id), userId: row.user_id, revision: { source: 'other' }, defaultSource: 'other' }); } catch { /* history only */ }
  }
  console.log(`${rows.length} Rezepte wiederhergestellt, ${backup.length - rows.length} seither geändert und belassen.`);
}

if (opt('apply')) apply(opt('apply'));
else if (opt('restore')) restore(opt('restore'));
else await preview();

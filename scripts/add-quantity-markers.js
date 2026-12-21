#!/usr/bin/env node
/**
 * Puts {…} quantity markers into existing recipe texts without AI, so their amounts scale with
 * the servings in the recipe view (src/utils/recipeQuantities.ts). Two steps like
 * scripts/restyle-recipes.js — preview first, write only after review:
 *
 *   node scripts/add-quantity-markers.js --user 2 [--exclude-from server/data/restyle/x.json] [--out file.json]
 *       Preview: marks "Zahl + Einheit" (g, kg, ml, l, EL, TL, Prise, Msp.) and "Zahl + Zutat aus
 *       der Zutatenliste" ("2 Eier"). Never: temperatures, times, sizes (cm, Ø), heat levels,
 *       amounts per piece/portion ("½ TL pro Teller", "je 50 g"). Texts with markers are skipped.
 *   node scripts/add-quantity-markers.js --apply file.json [--only id,id] [--skip id,id]
 *   node scripts/add-quantity-markers.js --restore file.backup-….json
 */
import Database from 'better-sqlite3';
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { recordMealChange } from '../server/mealRevisions.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback = null) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const idList = (name) => (opt(name) || '').split(',').map(s => s.trim()).filter(Boolean);
const db = new Database(join(root, 'server/data/essensplaner.db'));
db.pragma('busy_timeout = 5000');

const NUM = String.raw`(?:\d+(?:[.,]\d+)?(?: \d+\/\d+)?|\d* ?[½¼¾⅓⅔⅛]|\d+\/\d+)`;
const QTY = String.raw`${NUM}(?: ?[–-] ?${NUM})?`;
const UNITS = { g: 'g', gramm: 'g', kg: 'kg', kilogramm: 'kg', ml: 'ml', milliliter: 'ml', l: 'l', liter: 'l', litern: 'l', el: 'EL', esslöffel: 'EL', tl: 'TL', teelöffel: 'TL', prise: 'Prise', prisen: 'Prisen', msp: 'Msp.', 'msp.': 'Msp.' };
// "{2} Eier" style counts need a word that starts like an ingredient of the list.
const UNIT_RE = new RegExp(String.raw`(?<![\p{L}\d,.{/Ø×x-])(${QTY}) ?(g|gramm|kg|kilogramm|ml|milliliter|l|liter|litern|EL|Esslöffel|TL|Teelöffel|Prisen?|Msp\.?)(?![\p{L}])`, 'giu');
const COUNT_RE = new RegExp(String.raw`(?<![\p{L}\d,.{/Ø×x-])(${QTY}) (\p{L}[\p{L}-]{3,})`, 'gu');
// Right before the number: sizes and per-piece amounts ("mindestens 7 l", "je 50 g").
const BLOCKED_BEFORE = /(?:Stufe|Schritt|Schritte|Ø|je|à|mindestens|mind\.|Fassungsvermögen)\s*$/i;
// Earlier in the same sentence: ratios, examples and yields ("Pro 1 kg Früchte 1,8 l Wasser",
// "z.B. 100 g Sauce + 10 g Wasser", "für 6 Portionen etwa 2,1 l") — they must not change.
const BLOCKED_SENTENCE = /(?:\bpro\b|Portion|z\.\s?B\.)[^.;:!?]*$/i;
// Nutrition lines ("ca. 84 kcal, 1 g Protein") and sections ("## Nährwerte pro Portion").
const NUTRITION_LINE = /kcal|Protein|Kohlenhydrate|Ballaststoffe/i;
const NUTRITION_HEADING = /^\s*#{1,6}\s.*Nährwert/i;
const PER_UNIT_AFTER = /^\s*(?:\S+\s+){0,2}?(?:pro|je|für (?:einen|eine|ein|jeden|jede|jedes))\s/i;

function ingredientStems(ingredients) {
  const stems = new Set();
  for (const ing of ingredients) {
    for (const w of String(ing.name || '').split(/[\s,()/-]+/)) {
      if (w.length >= 4 && /^\p{Lu}/u.test(w)) stems.add(w.slice(0, 5).toLowerCase());
    }
  }
  return stems;
}

/** Returns the marked line and the snippets that were marked. */
function markLine(line, stems) {
  const marks = [];
  const prefix = line.match(/^\s*(?:\d+[.)]\s+|[-*]\s+)?/)[0];
  let body = line.slice(prefix.length);
  const allowed = (src, index, end) => !BLOCKED_BEFORE.test(src.slice(0, index))
    && !BLOCKED_SENTENCE.test(src.slice(0, index)) && !PER_UNIT_AFTER.test(src.slice(end));
  body = body.replace(UNIT_RE, (m, qty, unit, index, src) => {
    if (!allowed(src, index, index + m.length)) return m;
    const u = UNITS[unit.toLowerCase()] || unit;
    marks.push(`${qty} ${unit}`);
    return `{${qty} ${u}}`;
  });
  body = body.replace(COUNT_RE, (m, qty, word, index, src) => {
    if (!stems.has(word.slice(0, 5).toLowerCase()) || !allowed(src, index, index + m.length)) return m;
    marks.push(`${qty} ${word}`);
    return `{${qty}} ${word}`;
  });
  return { line: prefix + body, marks };
}

function markText(text, ingredients) {
  const stems = ingredientStems(ingredients);
  const allMarks = [];
  let inNutrition = false;
  const lines = text.split('\n').map(line => {
    if (/^\s*#{1,6}\s/.test(line)) { inNutrition = NUTRITION_HEADING.test(line); return line; }
    if (inNutrition || NUTRITION_LINE.test(line)) return line;
    const { line: out, marks } = markLine(line, stems);
    allMarks.push(...marks);
    return out;
  });
  return { text: lines.join('\n'), marks: allMarks };
}

function preview() {
  const userId = Number(opt('user'));
  if (!userId) throw new Error('--user <id> fehlt');
  const exclude = new Set(opt('exclude-from') ? JSON.parse(readFileSync(opt('exclude-from'), 'utf-8')).results.map(r => r.id) : []);
  const outFile = opt('out', join(root, `server/data/restyle/markers-user${userId}-${Date.now()}.json`));
  mkdirSync(dirname(outFile), { recursive: true });
  const meals = db.prepare(`SELECT id, name, ingredients, recipe_text FROM meals
    WHERE user_id = ? AND is_quick = 0 AND is_drink = 0 AND recipe_text IS NOT NULL AND recipe_text != ''`).all(userId);
  const results = [];
  for (const m of meals) {
    if (exclude.has(m.id) || /\{[^{}\n]{1,24}\}/.test(m.recipe_text)) continue;
    const { text, marks } = markText(m.recipe_text, JSON.parse(m.ingredients || '[]'));
    if (marks.length) results.push({ id: m.id, name: m.name, marks, before: m.recipe_text, after: text });
  }
  results.sort((a, b) => a.name.localeCompare(b.name, 'de'));
  writeFileSync(outFile, JSON.stringify({ createdAt: new Date().toISOString(), userId, results }, null, 2));
  const total = results.reduce((n, r) => n + r.marks.length, 0);
  console.log(`${results.length} Rezepte, ${total} Mengen markiert (${meals.length - exclude.size} geprüft). Vorschau: ${outFile}. Datenbank unverändert.`);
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
  const get = db.prepare('SELECT * FROM meals WHERE id = ?');
  const set = db.prepare('UPDATE meals SET recipe_text = ? WHERE id = ?');
  const backup = [];
  const changed = [];
  const beforeRows = [];
  for (const r of results.filter(x => (!only.size || only.has(x.id)) && !skip.has(x.id))) {
    const row = get.get(r.id);
    if (!row || row.recipe_text !== r.before) { console.log(`– ${r.name}: geändert oder gelöscht, übersprungen`); continue; }
    backup.push({ id: r.id, name: r.name, recipe_text: row.recipe_text });
    beforeRows.push(row);
    changed.push(r);
  }
  const backupFile = file.replace(/\.json$/, `.backup-${Date.now()}.json`);
  writeFileSync(backupFile, JSON.stringify(backup, null, 2));
  db.transaction(() => { for (const r of changed) set.run(r.after, r.id); })();
  recordHistory(beforeRows, 'markers');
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
else preview();

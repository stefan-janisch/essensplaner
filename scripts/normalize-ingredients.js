#!/usr/bin/env node
/**
 * Brings the ingredient lists of existing recipes up to what the parser does today — without AI:
 *   - US units (cup, Tasse, lb, oz, Pfund) → g/ml; ml → g with the cached density
 *     (ingredient_conversions); without a cached density liquids go to ml and solids stay
 *     as they are (listed as a note — „240 ml Zucker“ helps nobody),
 *   - false precision kitchen-rounded (454 g → 450 g, 514.99 g → 510 g) — not in recipes that
 *     are precise on purpose (three or more gram amounts with two decimals, e.g. ice cream),
 *   - „2 Zehen Knoblauchzehen“ → „2 Zehen Knoblauch“, Stk → Stück, Austrian names
 *     (src/utils/austrianTerms.ts, the same list as the shopping list),
 *   - the shopping list in g/ml/Stück/NB, rounded, factor-of-ten slips fixed from the recipe line.
 * Nutrition stays: the amounts mean the same (rounding changes them by a few percent at most).
 * Same two steps as scripts/sort-ingredients.js:
 *
 *   node scripts/normalize-ingredients.js --user 2 [--out file.json]
 *   node scripts/normalize-ingredients.js --apply file.json [--only id,id] [--skip id,id]
 *       Skips recipes whose lists changed since the preview, saves a backup, records the history
 *       (source „normalize“).
 *   node scripts/normalize-ingredients.js --restore file.backup-….json
 */
import Database from 'better-sqlite3';
import { execFileSync } from 'child_process';
import { readFileSync, readdirSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { recordMealChange } from '../server/mealRevisions.js';
import {
  ALLOWED_DISPLAY_UNITS, aliasUnit, canonicalUnit, kitchenRound, looksConverted, normalizeGarlic, normalizeShoppingList, fixShoppingOutliers,
} from '../server/utils/ingredientUnits.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback = null) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const idList = (name) => (opt(name) || '').split(',').map(s => s.trim()).filter(Boolean);
const db = new Database(join(root, 'server/data/essensplaner.db'));
db.pragma('busy_timeout = 5000');

/** The client's Austrian names, compiled for Node. */
async function loadAustrianNames() {
  mkdirSync(join(root, 'node_modules/.cache'), { recursive: true });
  const out = mkdtempSync(join(root, 'node_modules/.cache/normalize-ingredients-'));
  try {
    execFileSync(join(root, 'node_modules/.bin/tsc'), ['src/utils/austrianTerms.ts', '--outDir', out,
      '--target', 'es2022', '--module', 'es2022', '--moduleResolution', 'bundler', '--skipLibCheck'], { cwd: root, stdio: 'inherit' });
    writeFileSync(join(out, 'package.json'), '{"type":"module"}');
    const dir = readdirSync(out).includes('utils') ? join(out, 'utils') : out;
    return (await import(pathToFileURL(join(dir, 'austrianTerms.js')).href)).toAustrianName;
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

const decimals = x => (String(x).split('.')[1] || '').length;
const GRAM_FACTOR = { g: 1, ml: 1, kg: 1000, l: 1000 };

/** A g/ml/kg/l amount that only looks precise: a conversion leftover. */
function falsePrecision(amount, unit) {
  if (!(amount > 0) || !GRAM_FACTOR[unit]) return false;
  return unit === 'kg' || unit === 'l' ? decimals(amount) >= 2 : looksConverted(amount);
}

// Without a cached density only liquids may stay in ml — „240 ml Zucker“ helps nobody.
const LIQUID = /wasser|brühe|suppe|fond|milch|obers|sahne|rahm|wein|rum|likör|saft|essig|öl\b|sirup|sauce|soße|bier|kaffee|espresso|tee\b|buttermilch|joghurt/i;

/** Rounds in the line's own unit (1.36 kg → 1.35 kg). */
function roundIn(amount, unit) {
  const f = GRAM_FACTOR[unit];
  return Number((kitchenRound(amount * f) / f).toFixed(3));
}

const fmt = i => `${i.amount ?? ''}${i.amountMax ? `–${i.amountMax}` : ''} ${i.unit ?? ''} ${i.name}`.replace(/\s+/g, ' ').trim();

async function preview() {
  const userId = Number(opt('user'));
  if (!userId) throw new Error('--user <id> fehlt');
  const toAustrianName = await loadAustrianNames();
  const density = db.prepare("SELECT factor FROM ingredient_conversions WHERE ingredient_name = ? AND from_unit = 'ml' AND to_unit = 'g'");
  // The cache key is the lower-case name; „Parmesan gerieben“ also finds „parmesan“.
  const densityOf = (name) => {
    const n = name.toLowerCase().trim();
    for (const key of [n, n.split(/[,(]/)[0].trim(), n.split(/\s+/)[0]]) {
      const f = density.get(key)?.factor;
      if (f > 0) return f;
    }
    return null;
  };
  const outFile = opt('out', join(root, `server/data/restyle/normalize-user${userId}-${new Date().toISOString().slice(0, 10)}.json`));
  mkdirSync(dirname(outFile), { recursive: true });
  const meals = db.prepare(`SELECT id, name, ingredients, shopping_ingredients FROM meals
    WHERE user_id = ? AND is_quick = 0 AND is_drink = 0 AND (category IS NULL OR category != 'wok')`).all(userId);

  const results = [];
  for (const m of meals) {
    const before = JSON.parse(m.ingredients || '[]');
    const precise = before.filter(i => (i.unit === 'g' || i.unit === 'ml') && decimals(i.amount) >= 2).length >= 3;
    const lines = [];
    const after = before.map(orig => {
      let ing = { ...orig };
      const notes = [];
      const unit = canonicalUnit(ing.unit);
      if (unit !== ing.unit && ALLOWED_DISPLAY_UNITS.has(unit)) { ing.unit = unit; notes.push('Einheit'); }
      // Imported in April as „31 Uweife“; the source has a few sprigs.
      if (ing.unit === 'Uweife' && /^thymian/i.test(ing.name)) { ing = { ...ing, amount: 3, unit: 'Zweige' }; notes.push('Vermutung: einige Zweige'); }
      const aliased = !ALLOWED_DISPLAY_UNITS.has(ing.unit) ? aliasUnit(ing.unit) : null;
      if (aliased && aliased.factor !== 1) {
        ing.amount *= aliased.factor;
        if (ing.amountMax) ing.amountMax *= aliased.factor;
        ing.unit = aliased.unit;
        const d = ing.unit === 'ml' ? densityOf(ing.name) : null;
        if (ing.unit === 'ml' && !(d > 0) && !LIQUID.test(ing.name)) {
          lines.push({ before: fmt(orig), after: fmt(orig), why: 'bleibt: keine Dichte im Cache (fest)', unchanged: true });
          return orig;
        }
        if (d > 0) {
          ing.amount *= d;
          if (ing.amountMax) ing.amountMax *= d;
          ing.unit = 'g';
        }
        ing.amount = kitchenRound(ing.amount);
        if (ing.amountMax) ing.amountMax = kitchenRound(ing.amountMax);
        notes.push(d > 0 ? 'umgerechnet (Dichte aus dem Cache)' : ing.unit === 'ml' ? 'umgerechnet (keine Dichte im Cache: ml)' : 'umgerechnet');
      } else if (!precise && falsePrecision(ing.amount, ing.unit)) {
        ing.amount = roundIn(ing.amount, ing.unit);
        if (ing.amountMax && falsePrecision(ing.amountMax, ing.unit)) ing.amountMax = roundIn(ing.amountMax, ing.unit);
        notes.push('gerundet');
      }
      const garlic = normalizeGarlic(ing);
      if (garlic !== ing) { ing = garlic; notes.push('Knoblauch'); }
      const austrian = toAustrianName(ing.name);
      if (austrian && austrian !== ing.name) { ing = { ...ing, name: austrian }; notes.push('österreichisch'); }
      if (notes.length && JSON.stringify(ing) !== JSON.stringify(orig)) lines.push({ before: fmt(orig), after: fmt(ing), why: notes.join(', ') });
      return JSON.stringify(ing) === JSON.stringify(orig) ? orig : ing;
    });

    const shopBefore = m.shopping_ingredients ? JSON.parse(m.shopping_ingredients) : null;
    let shopAfter = shopBefore;
    const shopLines = [];
    if (Array.isArray(shopBefore)) {
      const { shopping, fixes, conflicts } = fixShoppingOutliers(after, normalizeShoppingList(shopBefore), { onlyWeightInName: true });
      shopAfter = shopping;
      for (const c of conflicts) shopLines.push({ before: c, after: c, why: 'Widerspruch – bitte selbst prüfen', unchanged: true });
      shopBefore.forEach((orig, k) => {
        const now = shopAfter[k];
        if (JSON.stringify(now) !== JSON.stringify(orig)) {
          const slip = fixes.some(f => f.startsWith(`${now.name}:`));
          shopLines.push({ before: fmt(orig), after: fmt(now), why: slip ? 'Tippfehler (laut Rezeptzeile)' : orig.unit !== now.unit ? 'Einheit' : 'gerundet' });
        }
      });
    }
    const changes = lines.some(l => !l.unchanged) || shopLines.some(l => !l.unchanged);
    // Notes only (solid cup amounts, conflicts) are listed too, but never written.
    if (changes || lines.length || shopLines.length) {
      results.push({
        id: m.id, name: m.name, precise, changes, lines, shopLines,
        before: m.ingredients, after: JSON.stringify(after),
        shopBefore: m.shopping_ingredients, shopAfter: shopAfter ? JSON.stringify(shopAfter) : null,
      });
    }
  }
  results.sort((a, b) => a.name.localeCompare(b.name, 'de'));
  writeFileSync(outFile, JSON.stringify({ createdAt: new Date().toISOString(), userId, results }, null, 2));
  const count = key => results.reduce((n, r) => n + r[key].filter(l => !l.unchanged).length, 0);
  console.log(`${results.filter(r => r.changes).length} von ${meals.length} Rezepten betroffen (${count('lines')} Zutatenzeilen, ${count('shopLines')} Einkaufszeilen). Vorschau: ${outFile}. Datenbank unverändert.`);
}

function apply(file) {
  const { results } = JSON.parse(readFileSync(file, 'utf-8'));
  const only = new Set(idList('only'));
  const skip = new Set(idList('skip'));
  const get = db.prepare('SELECT * FROM meals WHERE id = ?');
  const set = db.prepare('UPDATE meals SET ingredients = ?, shopping_ingredients = ? WHERE id = ?');
  const rows = [];
  const byId = new Map(results.map(r => [r.id, r]));
  for (const r of results.filter(x => x.changes && (!only.size || only.has(x.id)) && !skip.has(x.id))) {
    const row = get.get(r.id);
    if (!row || row.ingredients !== r.before || row.shopping_ingredients !== r.shopBefore) { console.log(`– ${r.name}: geändert oder gelöscht, übersprungen`); continue; }
    rows.push(row);
  }
  const backupFile = file.replace(/\.json$/, `.backup-${Date.now()}.json`);
  writeFileSync(backupFile, JSON.stringify(rows.map(r => ({ id: r.id, name: r.name, ingredients: r.ingredients, shopping_ingredients: r.shopping_ingredients, after: byId.get(r.id).after, shopAfter: byId.get(r.id).shopAfter })), null, 2));
  db.transaction(() => { for (const row of rows) set.run(byId.get(row.id).after, byId.get(row.id).shopAfter, row.id); })();
  for (const before of rows) {
    try {
      recordMealChange({ before, after: get.get(before.id), userId: before.user_id, revision: { source: 'normalize' }, defaultSource: 'normalize' });
    } catch (err) {
      console.log(`– Verlauf für ${before.name} nicht gespeichert: ${err.message}`);
    }
  }
  console.log(`${rows.length} Rezepte vereinheitlicht. Sicherung: ${backupFile}`);
}

function restore(file) {
  const backup = JSON.parse(readFileSync(file, 'utf-8'));
  const get = db.prepare('SELECT * FROM meals WHERE id = ?');
  const set = db.prepare('UPDATE meals SET ingredients = ?, shopping_ingredients = ? WHERE id = ?');
  // Only recipes still exactly as this run left them.
  const rows = backup.map(b => ({ b, row: get.get(b.id) })).filter(({ b, row }) => row && row.ingredients === b.after && row.shopping_ingredients === b.shopAfter);
  db.transaction(() => { for (const { b } of rows) set.run(b.ingredients, b.shopping_ingredients, b.id); })();
  for (const { row } of rows) {
    try { recordMealChange({ before: row, after: get.get(row.id), userId: row.user_id, revision: { source: 'other' }, defaultSource: 'other' }); } catch { /* history only */ }
  }
  console.log(`${rows.length} Rezepte wiederhergestellt, ${backup.length - rows.length} seither geändert und belassen.`);
}

if (opt('apply')) apply(opt('apply'));
else if (opt('restore')) restore(opt('restore'));
else await preview();

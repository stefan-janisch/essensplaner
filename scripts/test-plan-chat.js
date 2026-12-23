#!/usr/bin/env node
/**
 * Offline checks for the plan chat: what the AI is told about a plan (src/utils/planChatContext.ts),
 * resolving and trying out its changes (src/utils/planChatChanges.ts), and applying them with undo
 * (server/planChanges.js) on a throw-away database — the server files run from a temp folder, so
 * no server/data/ is touched. Usage: node scripts/test-plan-chat.js
 */
import { execFileSync } from 'child_process';
import { cpSync, mkdtempSync, mkdirSync, rmSync, readFileSync, readdirSync, statSync, writeFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import assert from 'assert/strict';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
mkdirSync(join(root, 'node_modules/.cache'), { recursive: true });
const out = mkdtempSync(join(root, 'node_modules/.cache/plan-chat-test-'));
let failed = 0;
const check = (label, fn) => {
  try { fn(); } catch (e) { failed++; console.error(`✗ ${label}\n  ${e.message.split('\n').join('\n  ')}`); }
};
const importFrom = (...path) => import(pathToFileURL(join(out, ...path)).href);

try {
  execFileSync(join(root, 'node_modules/.bin/tsc'), [
    'src/utils/planChatChanges.ts', 'src/utils/planChatContext.ts',
    '--outDir', out, '--target', 'es2022', '--module', 'es2022', '--moduleResolution', 'bundler', '--skipLibCheck',
  ], { cwd: root, stdio: 'inherit' });
  // tsc keeps the extensionless imports Vite resolves; Node needs ".js".
  writeFileSync(join(out, 'package.json'), '{"type":"module"}');
  const fixImports = dir => {
    for (const f of readdirSync(dir)) {
      const file = join(dir, f);
      if (statSync(file).isDirectory()) fixImports(file);
      else if (f.endsWith('.js')) writeFileSync(file, readFileSync(file, 'utf8').replace(/from '(\.\.?\/[\w/]+)'/g, "from '$1.js'"));
    }
  };
  fixImports(out);
  const { basePlan, openSlots, planChatContext, planRefs, planShopping, linesPerRecipe, withoutRefs } = await importFrom('utils', 'planChatContext.js');
  const { changeEffect, checkResult, pendingText, proposalOps, refNames, resolveProposal } = await importFrom('utils', 'planChatChanges.js');

  // --- A small plan ---
  const n = (kcal, protein) => ({ kcal, protein, carbs: 0, fat: 0, fiber: 0, sugar: 0 });
  const meal = (id, name, shopping, over = {}) => {
    const ingredients = shopping.map(([name, amount, unit]) => ({ name, amount, unit }));
    return { id, name, ingredients, shoppingIngredients: ingredients, defaultServings: 2, starred: false, nutritionPerServing: n(500, 30), ...over };
  };
  const meals = [
    meal('m1', 'Rindsuppe', [['Suppenfleisch', 500, 'g'], ['Lauch', 1, 'Stück'], ['Sellerie', 100, 'g'], ['Zwiebeln', 2, 'Stück']], { totalTime: 570, recipeText: '1. Fleisch kochen.' }),
    meal('m2', 'Klare Suppe', [['Zwiebeln', 1, 'Stück'], ['Nudeln', 100, 'g']], { starred: true, rating: 4, nutritionPerServing: n(300, 10) }),
    meal('m3', 'Nudelauflauf', [['Nudeln', 200, 'g'], ['Schlagobers', 200, 'ml'], ['Schinken', 150, 'g']]),
    meal('m4', 'Schinkenfleckerl', [['Kochschinken', 200, 'g'], ['Fleckerl', 250, 'g'], ['Salz', 1, 'NB']]),
    meal('m5', 'Wok', [['Reis', 100, 'g']], { hiddenFromRecipes: true, category: 'wok' }),
    meal('m6', 'Semmelknödel', [['Semmelknödel', 1, 'Stück']], { isQuick: true, isIngredient: true, defaultServings: 1, nutritionPerServing: n(150, 5) }),
    meal('m7', 'Espresso', [], { isQuick: true, isDrink: true }),
    meal('f1', 'Fremdes Gulasch', [['Paprika', 2, 'Stück']]),
  ];
  const entry = (id, date, mealType, mealId, servings, over = {}) => ({ id, date, mealType, mealId, servings, enabled: true, ...over });
  const shownPlan = {
    id: 1, name: 'Testwoche', planType: 'weekly', startDate: '2027-01-04', endDate: '2027-01-06', defaultServings: 2, portionFactor: 1.25,
    entries: [
      entry(11, '2027-01-04', 'lunch', 'm1', 2.5, { baseServings: 2 }),
      entry(12, '2027-01-04', 'dinner', 'm3', 2.5, { baseServings: 2 }),
      entry(13, '2027-01-05', 'dinner', 'm4', 2.5, { baseServings: 2 }),
      entry(14, '2027-01-05', 'dinner', 'm6', 7.5, { baseServings: 6 }),
      entry(15, '2027-01-04', 'breakfast', 'm3', 2.5, { baseServings: 2, enabled: false }),
      entry(16, '2027-01-04', 'drinks', 'm7', 2, { personal: true }),
      entry(17, '2027-01-06', 'lunch', 'f1', 2.5, { baseServings: 2 }),
    ],
    extras: [], dayPersons: [{ date: '2027-01-05', persons: 4 }],
    slotNotes: [{ date: '2027-01-05', mealType: 'lunch', note: 'Hütte' }], disabledSlots: [], excludedIngredients: [], pantryBuys: [], courses: [],
  };
  const snapshot = {
    plan: basePlan(shownPlan), meals, ownIds: new Set(meals.filter(m => m.id.startsWith('m')).map(m => m.id)), today: '2027-01-02',
    defaultPersons: 2, pantryStaples: ['Reis'], targetsForDate: () => ({ kcal: 2000, protein: 120, carbs: 0, fat: 0, fiber: 0, sugar: 0 }),
  };
  const refs = planRefs(snapshot);
  const R = id => refs.mealRef(id);

  // --- Context ---
  check('stored portions, no personal cups', () => {
    assert.equal(snapshot.plan.entries.length, 6);
    assert.equal(snapshot.plan.entries[0].servings, 2);
    assert.equal('baseServings' in snapshot.plan.entries[0], false);
  });
  check('open slots: a note settles a meal, breakfast never counts', () =>
    assert.deepEqual(openSlots(snapshot).map(s => `${s.date} ${s.mealType}`), ['2027-01-06 dinner']));
  const list = planShopping(snapshot);
  check('shopping list includes the portion factor', () =>
    assert.deepEqual(list.buy.find(i => i.name === 'Suppenfleisch').amounts, [{ amount: 625, unit: 'g' }]));
  check('… for single ingredients too', () =>
    assert.deepEqual(list.buy.find(i => i.name === 'Semmelknödel').amounts, [{ amount: 7.5, unit: 'Stück' }]));
  check('lines of one recipe only', () => {
    const soup = linesPerRecipe(list.buy).find(g => g.mealId === 'm1');
    assert.deepEqual([...soup.lines].sort(), ['Lauch', 'Sellerie', 'Suppenfleisch', 'Zwiebeln']);
  });
  const context = planChatContext(snapshot, refs);
  for (const [label, part, text] of [
    ['day with persons', 'plan', '### Di 5.1. (2027-01-05) | 4 Personen'],
    ['entry with reference, stored portions, time', 'plan', `E11 Rindsuppe [${R('m1')}], 2 Portionen, 9 Std. 30 Min.`],
    ['cooked meal', 'plan', `E15 Nudelauflauf [${R('m3')}], 2 Portionen, gekocht`],
    ['single ingredient', 'plan', 'einzelne Zutat, 6 × 1 Stück'],
    ['note', 'plan', 'Notiz: Hütte'],
    ['factor explained', 'plan', '+25 %'],
    ['remark: too few portions', 'plan', '„Schinkenfleckerl“ hat 2 Portionen für 4 Personen'],
    ['remark: long recipe', 'plan', '„Rindsuppe“ dauert 9 Std. 30 Min.'],
    ['remark: open meal', 'plan', 'Noch nichts geplant: Mi 6.1., Abendessen.'],
    ['shopping line with source', 'shopping', '- Suppenfleisch: 625 g ← Rindsuppe (625 g)'],
    ['lines of one recipe', 'shopping', '- Rindsuppe (4):'],
    ['recipe text', 'recipes', '1. Fleisch kochen.'],
    ['foreign recipe', 'recipes', 'Rezept eines anderen Plan-Mitglieds'],
    ['library with extra lines', 'library', `${R('m2')} Klare Suppe | Favorit, 4/5 Sterne | 300 kcal, 10 g Protein | zusätzlich zu kaufen (0): – | nutzt von der Liste: Zwiebeln, Nudeln`],
  ]) check(`context: ${label}`, () => assert.ok(context[part].includes(text), `„${text}“ fehlt in:\n${context[part]}`));
  check('library: no hidden, quick or planned recipes', () => assert.equal(context.library.split('\n').length, 1));

  // --- Changes ---
  const raw = over => ({ action: 'replace', entry: null, recipe: null, date: null, meal: null, servings: null, persons: null, lines: null, text: null, amount: null, unit: null, ...over });
  const draft = over => ({ key: 'N1', based_on: R('m4'), name: 'Schinkenfleckerl (mit Nudeln)', servings: 2, shopping: [{ name: 'Schinken', amount: 200, unit: 'g' }, { name: 'Nudeln', amount: 250, unit: 'g' }], kcal: 520, protein: 32, ...over });
  const resolve = (changes, recipes = []) => resolveProposal({ title: 'Test', changes, recipes }, snapshot, refs);
  const swap = resolve([raw({ entry: 'E11', recipe: R('m2') })]);
  check('replace', () => assert.deepEqual(swap.changes[0], {
    where: 'Mo 4.1., Mittagessen', text: 'Rindsuppe → Klare Suppe', drafts: [], recipeId: 'm2', ops: [{ type: 'update', entryId: 11, mealId: 'm2' }],
  }));
  check('effect of the swap', () => {
    const e = changeEffect(snapshot, swap.changes, swap.drafts);
    assert.deepEqual([e.before - e.after, [...e.dropped].sort()], [3, ['Lauch', 'Sellerie', 'Suppenfleisch']]);
    assert.deepEqual(e.days.map(d => [d.label, d.after.kcal - d.before.kcal]), [['Mo 4.1.', -250]]);
  });
  const adapted = resolve([raw({ entry: 'E13', recipe: 'N1', servings: 4 })], [draft(), draft({ key: 'N2' })]);
  check('adapted recipe: unused drafts are dropped', () => {
    assert.deepEqual([adapted.drafts.map(d => d.key), adapted.drafts[0].basedOn, adapted.drafts[0].canReplace], [['N1'], 'm4', true]);
    const e = changeEffect(snapshot, adapted.changes, adapted.drafts);
    assert.deepEqual([[...e.dropped].sort(), e.added], [['Fleckerl', 'Kochschinken', 'Salz'], []]);
  });
  check('adapted foreign recipe cannot replace the original', () =>
    assert.equal(resolve([raw({ entry: 'E17', recipe: 'N1' })], [draft({ based_on: R('f1') })]).drafts[0].canReplace, false));
  check('merge renames every spelling in own recipes', () => {
    const p = resolve([raw({ action: 'merge', lines: ['Schinken', 'Kochschinken'], text: 'Kochschinken' })]);
    assert.deepEqual(p.changes[0].ops, [{ type: 'rename', oldNames: ['Schinken'], newName: 'Kochschinken' }]);
    assert.equal(changeEffect(snapshot, p.changes, []).after, list.buy.length - 1);
  });
  check('persons set the default portions of the same day', () => {
    const p = resolve([raw({ action: 'persons', date: '2027-01-06', persons: 5 }), raw({ action: 'add', date: '2027-01-06', meal: 'dinner', recipe: R('m2') })]);
    assert.deepEqual([p.changes[0].text, p.changes[1].ops[0].servings], ['2 → 5 Personen', 5]);
  });
  check('skip takes the planned meals out', () =>
    assert.deepEqual(resolve([raw({ action: 'skip', date: '2027-01-05', meal: 'dinner' })]).changes[0].ops.map(o => o.type), ['remove', 'remove', 'disable']));
  check('at home, buy, note, move, servings', () => {
    const p = resolve([
      raw({ action: 'at_home', lines: ['lauch'] }), raw({ action: 'buy', text: 'Brot', amount: 2, unit: 'Packung' }),
      raw({ action: 'note', date: '2027-01-06', meal: 'dinner', text: 'Reste' }), raw({ action: 'move', entry: 'E12', date: '2027-01-06', meal: 'dinner' }),
      raw({ action: 'servings', entry: 'E13', servings: 4 }),
    ]);
    assert.deepEqual(p.problems, []);
    assert.deepEqual(p.changes.map(c => c.text), [
      'Schon da, nicht kaufen: Lauch', 'Zusätzlich kaufen: 2 Packungen Brot', 'Notiz: Reste', 'Nudelauflauf auf Mi 6.1., Abendessen', 'Schinkenfleckerl: 2 → 4 Portionen',
    ]);
  });
  check('what does not fit becomes a problem', () => {
    const p = resolve([
      raw({ entry: 'E99', recipe: R('m2') }), raw({ entry: 'E15', recipe: R('m2') }), raw({ entry: 'E11', recipe: 'N7' }),
      raw({ action: 'add', date: '2027-02-01', meal: 'lunch', recipe: R('m2') }), raw({ action: 'at_home', lines: ['Trüffel'] }), raw({ action: 'hack' }),
      raw({ action: 'servings', entry: 'E11', servings: -1 }),
    ]);
    assert.deepEqual([p.changes.length, p.problems.length], [0, 7]);
  });
  check('changes of a removed entry are dropped', () => {
    const p = resolve([raw({ action: 'servings', entry: 'E12', servings: 3 }), raw({ action: 'remove', entry: 'E12' }), raw({ action: 'servings', entry: 'E12', servings: 4 })]);
    assert.deepEqual(proposalOps(p.changes).map(o => o.type), ['update', 'remove']);
    assert.equal(p.problems.length, 1);
  });
  check('check result for the AI', () => {
    const text = checkResult([{ label: 'Klare Suppe', changes: [raw({ entry: 'E11', recipe: R('m2') })], recipes: [] }], snapshot, refs);
    assert.match(text, new RegExp(`Einkaufsliste: ${list.buy.length} → ${list.buy.length - 3} Zeilen`));
    assert.match(text, /Mo 4\.1\. pro Person: 1875 kcal, 113 g Protein → 1625 kcal, 88 g Protein \(Ziel 2000 kcal, 120 g\)/);
  });
  check('open proposal for the prompt', () => assert.match(pendingText(adapted, refs), /### N1 Schinkenfleckerl \(mit Nudeln\) \(angepasste Fassung von R\d+\), 2 Portionen/));
  check('references leave the text', () => {
    const names = refNames(refs, adapted.drafts);
    assert.equal(withoutRefs(`Tausche die Rindsuppe (E11) gegen ${R('m2')} Klare Suppe, dann passt N1 dazu. Vitamin E12 bleibt.`, { ...names, E12: undefined }),
      'Tausche die Rindsuppe gegen Klare Suppe, dann passt Schinkenfleckerl (mit Nudeln) dazu. Vitamin E12 bleibt.');
  });

  check('amount markers leave the text', () => assert.equal(withoutRefs('Rund {1,9 kg} reichen.', {}), 'Rund 1,9 kg reichen.'));

  // --- Applying on the server, and back ---
  cpSync(join(root, 'server'), join(out, 'server'), { recursive: true, filter: f => !f.startsWith(join(root, 'server/data')) });
  mkdirSync(join(out, 'server/data'));
  const log = console.log;
  console.log = () => {}; // migration messages
  const { default: db } = await importFrom('server', 'db.js');
  console.log = log;
  const { applyPlanChanges } = await importFrom('server', 'planChanges.js');
  const userId = Number(db.prepare("INSERT INTO users (email, password_hash) VALUES ('test@example.org', 'x')").run().lastInsertRowid);
  const planId = Number(db.prepare("INSERT INTO meal_plans (user_id, name, start_date, end_date) VALUES (?, 'Test', '2027-01-04', '2027-01-06')").run(userId).lastInsertRowid);
  for (const m of meals.filter(m => m.id.startsWith('m'))) {
    db.prepare('INSERT INTO meals (id, user_id, name, ingredients, shopping_ingredients, default_servings) VALUES (?, ?, ?, ?, ?, 2)')
      .run(m.id, userId, m.name, JSON.stringify(m.ingredients), JSON.stringify(m.shoppingIngredients));
  }
  for (const e of snapshot.plan.entries.filter(e => e.mealId.startsWith('m'))) {
    db.prepare('INSERT INTO meal_plan_entries (id, plan_id, date, meal_type, meal_id, servings, enabled) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(e.id, planId, e.date, e.mealType, e.mealId, e.servings, e.enabled ? 1 : 0);
  }
  db.prepare("INSERT INTO meal_plan_entries (id, plan_id, date, meal_type, meal_id, servings, enabled, personal_user_id) VALUES (50, ?, '2027-01-04', 'drinks', 'm7', 2, 1, ?)").run(planId, userId);
  const plan = db.prepare('SELECT * FROM meal_plans WHERE id = ?').get(planId);
  const dump = () => JSON.stringify([
    db.prepare('SELECT * FROM meal_plan_entries ORDER BY id').all(), db.prepare('SELECT plan_id, date, persons FROM plan_day_persons').all(),
    db.prepare('SELECT plan_id, date, meal_type, note FROM plan_slot_notes').all(), db.prepare('SELECT plan_id, date, meal_type FROM disabled_slots').all(),
    db.prepare('SELECT ingredient_name FROM excluded_shopping_ingredients').all(), db.prepare('SELECT name, amount FROM plan_extras').all(),
    db.prepare('SELECT id, ingredients, shopping_ingredients FROM meals ORDER BY id').all(),
  ]);
  const apply = (ops, over = {}) => applyPlanChanges({ plan, userId, ops, mayUseMeal: id => !!db.prepare('SELECT 1 FROM meals WHERE id = ?').get(id), ...over });
  const before = dump();
  const all = resolve([
    raw({ entry: 'E11', recipe: R('m2'), servings: 3 }), raw({ action: 'remove', entry: 'E13' }), raw({ action: 'move', entry: 'E12', date: '2027-01-06', meal: 'dinner' }),
    raw({ action: 'persons', date: '2027-01-06', persons: 5 }), raw({ action: 'note', date: '2027-01-06', meal: 'dinner', text: 'Reste' }),
    raw({ action: 'skip', date: '2027-01-05', meal: 'dinner' }), raw({ action: 'at_home', lines: ['Lauch', 'Sellerie'] }),
    raw({ action: 'buy', text: 'Brot', amount: 1, unit: 'Stück' }), raw({ action: 'merge', lines: ['Schinken', 'Kochschinken'], text: 'Schinken' }),
    raw({ action: 'add', date: '2027-01-06', meal: 'lunch', recipe: R('m2') }),
  ]);
  check('every kind of change resolves', () => assert.deepEqual([all.problems, all.changes.length], [[], 10]));
  check('apply all, then undo restores everything', () => {
    const { undo, renamedMealIds } = apply(proposalOps(all.changes));
    assert.deepEqual(renamedMealIds, ['m4']);
    assert.deepEqual(db.prepare('SELECT meal_id, servings FROM meal_plan_entries WHERE id = 11').get(), { meal_id: 'm2', servings: 3 });
    assert.equal(db.prepare('SELECT 1 FROM meal_plan_entries WHERE id = 13').get(), undefined);
    assert.notEqual(dump(), before);
    apply(undo, { lenient: true });
    assert.equal(dump(), before);
  });
  check('one impossible change stops all', () => {
    assert.throws(() => apply([{ type: 'remove', entryId: 11 }, { type: 'update', entryId: 999, servings: 2 }]), /inzwischen geändert/);
    assert.equal(dump(), before);
  });
  for (const [label, op] of [
    ['personal cups', { type: 'remove', entryId: 50 }], ['unknown recipe', { type: 'add', date: '2027-01-04', mealType: 'lunch', mealId: 'nix', servings: 1 }],
    ['odd date', { type: 'persons', date: '2027-1-4', persons: 2 }], ['course of another plan', { type: 'note', date: 'course_1', mealType: 'food', note: 'x' }],
    ['prototype name as type', { type: 'constructor' }], ['no portions', { type: 'update', entryId: 11, servings: 0 }],
  ]) check(`refused: ${label}`, () => { assert.throws(() => apply([op])); assert.equal(dump(), before); });
  db.close();
} finally {
  rmSync(out, { recursive: true, force: true });
}
if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('✓ plan chat checks passed');

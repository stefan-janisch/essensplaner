#!/usr/bin/env node
/**
 * Offline checks for the state of a plan day (src/utils/dayStatus.ts: when is a day finished?), the
 * plan score over finished days (src/utils/dayScore.ts), „Für große Esser“ (src/utils/planPortions.ts,
 * steps in step with the server) and the recipe filters (src/utils/mealFilters.ts). Compiles the TS modules with tsc into a temp folder, then runs plain
 * assertions.
 * Usage: node scripts/test-plan-status.js
 */
import { execFileSync } from 'child_process';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, readdirSync, statSync, writeFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import assert from 'assert/strict';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
mkdirSync(join(root, 'node_modules/.cache'), { recursive: true });
const out = mkdtempSync(join(root, 'node_modules/.cache/plan-test-'));
let failed = 0;
const check = (label, fn) => {
  try { fn(); } catch (e) { failed++; console.error(`✗ ${label}\n  ${e.message.split('\n').join('\n  ')}`); }
};

try {
  execFileSync(join(root, 'node_modules/.bin/tsc'), [
    'src/utils/dayStatus.ts', 'src/utils/dayScore.ts', 'src/utils/mealFilters.ts', 'src/utils/planPortions.ts',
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
  const load = name => import(pathToFileURL(join(out, 'utils', `${name}.js`)).href);
  const { dayState, openMeals } = await load('dayStatus');
  const { calculatePlanScore } = await load('dayScore');
  const { filterMeals } = await load('mealFilters');
  const { PORTION_FACTORS, mealPortionFactor, portionFactorLabel, scalePlan, toBaseServings } = await load('planPortions');

  // --- When is a day finished? ---
  const D = '2026-12-22';
  const meals = (...types) => types.map((mealType, i) => ({ id: i + 1, date: D, mealType, mealId: 'm', servings: 1, enabled: true }));
  const state = (entries, over = {}) => dayState({ date: D, entries, disabled: [], kcalPercent: 40, today: '2026-12-21', hour: 12, ...over });
  const off = (...types) => types.map(mealType => ({ date: D, mealType }));

  for (const [label, actual, expected] of [
    ['no meal', state([]), 'empty'],
    ['only coffee', state([{ ...meals('drinks')[0], personal: true }]), 'empty'],
    ['only „fällt aus“', state([], { disabled: off('lunch', 'dinner') }), 'empty'],
    ['only breakfast', state(meals('breakfast')), 'open'],
    ['only lunch', state(meals('lunch')), 'open'],
    ['breakfast and lunch: dinner is missing', state(meals('breakfast', 'lunch')), 'open'],
    ['lunch and dinner: breakfast is optional', state(meals('lunch', 'dinner')), 'done'],
    ['all three', state(meals('breakfast', 'lunch', 'dinner')), 'done'],
    ['lunch, dinner „fällt aus“', state(meals('lunch'), { disabled: off('dinner') }), 'done'],
    ['breakfast „fällt aus“ does not finish a day', state(meals('lunch'), { disabled: off('breakfast') }), 'open'],
    ['„fällt aus“ on another day', state(meals('lunch'), { disabled: [{ date: '2026-12-23', mealType: 'dinner' }] }), 'open'],
    ['90 % of the calories', state(meals('lunch'), { kcalPercent: 90 }), 'done'],
    ['89 % of the calories', state(meals('lunch'), { kcalPercent: 89 }), 'open'],
    ['no nutrition data', state(meals('lunch'), { kcalPercent: null }), 'open'],
    ['past day', state(meals('lunch'), { today: '2026-12-23' }), 'done'],
    ['past day without meals', state([], { today: '2026-12-23' }), 'empty'],
    ['today before 20:00', state(meals('lunch'), { today: D, hour: 19 }), 'open'],
    ['today from 20:00', state(meals('lunch'), { today: D, hour: 20 }), 'done'],
  ]) check(`day state: ${label}`, () => assert.equal(actual, expected));
  // „Tag abschließen“ marks exactly these as „fällt aus“.
  check('open meals', () => assert.deepEqual(openMeals(D, meals('breakfast', 'lunch'), []), ['dinner']));
  check('open meals: none', () => assert.deepEqual(openMeals(D, meals('lunch'), off('dinner')), []));

  // --- Plan score: finished days only ---
  const dish = { id: 'm', name: 'Test', ingredients: [], defaultServings: 1, nutritionPerServing: { kcal: 1000, protein: 80, carbs: 100, fat: 30, fiber: 15, sugar: 5 } };
  const targets = { kcal: 2000, protein: 160, carbs: 200, fat: 60, fiber: 30, sugar: 50 };
  const entries = [
    ...meals('lunch', 'dinner'),
    { id: 9, date: '2026-12-23', mealType: 'lunch', mealId: 'm', servings: 1, enabled: true },
  ];
  const score = isFinished => calculatePlanScore(entries, new Map([['m', dish]]), () => targets, {}, () => 1, D, '2026-12-27', undefined, isFinished);
  check('plan score: an open day does not count', () => {
    const s = score(date => date === D);
    assert.deepEqual([s.daysScored, s.days.length, s.openDays.length, s.daysTotal], [1, 1, 1, 6]);
    assert.equal(s.score, s.days[0].day.score);
    assert.ok(s.score > score().score, 'counting the half-planned day would lower it');
  });
  check('plan score: none without a finished day', () => {
    const s = score(() => false);
    assert.deepEqual([s.score, s.color, s.openDays.length], [null, 'gray', 2]);
  });

  // --- „Für große Esser“: recipes get bigger, the rest stays as entered ---
  const entry = (id, over = {}) => ({ id, date: D, mealType: 'lunch', mealId: 'm', servings: 4, enabled: true, ...over });
  const mealOf = id => ({ quick: { isQuick: true }, ingredient: { isQuick: true, isIngredient: true } })[id] ?? {};
  const plan = (portionFactor, planEntries) => ({ id: 1, name: 'P', startDate: D, endDate: D, extras: [], portionFactor, entries: planEntries });
  const shown = (portionFactor, over) => scalePlan(plan(portionFactor, [entry(1, over)]), mealOf).entries[0];
  for (const [label, actual, expected] of [
    ['4 portions +25 %', shown(1.25).servings, 5],
    ['4 portions +50 %', shown(1.5).servings, 6],
    ['stored portions stay known', shown(1.25).baseServings, 4],
    ['course of a menu', shown(1.25, { date: 'course_3', mealType: 'food' }).servings, 5],
    ['QuickMeal', shown(1.25, { mealId: 'quick' }).servings, 4],
    ['single ingredient', shown(1.25, { mealId: 'ingredient', servings: 6 }).servings, 7.5],
    ['single ingredient: stored amount stays known', shown(1.25, { mealId: 'ingredient', servings: 6 }).baseServings, 6],
    ['coffee', shown(1.25, { mealType: 'drinks', personal: true }).servings, 4],
    ['drink of a menu', shown(1.25, { mealType: 'drinks' }).servings, 4],
    ['„Zusätzlich einkaufen“', shown(1.25, { date: '_extras', mealType: 'misc' }).servings, 4],
    ['unscaled entries carry no stored portions', shown(1.25, { mealId: 'quick' }).baseServings, undefined],
    ['label', portionFactorLabel(1.25), '+25 %'],
    ['label: normal', portionFactorLabel(1), ''],
    ['booster in the snacks', mealPortionFactor({ portionFactor: 1.5 }, 'snacks', {}), 1.5],
  ]) check(`big eaters: ${label}`, () => assert.equal(actual, expected));
  check('big eaters: a plan without the factor stays the same object', () => {
    for (const p of [plan(1, [entry(1)]), plan(undefined, [entry(1)])]) assert.equal(scalePlan(p, mealOf), p);
  });
  check('big eaters: portions typed in come back unchanged', () => {
    for (const f of PORTION_FACTORS) {
      for (const n of [0.5, 0.8, 1, 1.3, 2, 3.75, 5, 7, 10, 22]) assert.equal(shown(f, { servings: toBaseServings(n, f) }).servings, n, `${n} at ${f}`);
    }
  });
  check('big eaters: the day counts what is eaten', () => {
    const kcal = f => {
      const p = scalePlan(plan(f, meals('lunch', 'dinner')), mealOf);
      return calculatePlanScore(p.entries, new Map([['m', dish]]), () => targets, {}, () => 1, D, D).days[0].totals.kcal;
    };
    assert.deepEqual([kcal(1), kcal(1.25)], [2000, 2500]);
  });
  check('big eaters: the server accepts the same steps', () => {
    const steps = readFileSync(join(root, 'server/routes/plans.js'), 'utf8').match(/const PORTION_FACTORS = (\[[^\]]*\])/)?.[1];
    assert.deepEqual(JSON.parse(steps), PORTION_FACTORS);
  });

  // --- Recipe filters ---
  const none = { favorites: false, category: '', tags: [], maxPrepTime: null, maxTotalTime: null, rating: null, minProtein: null };
  const list = [
    { id: 'gulasch', name: 'Gulasch', starred: true, category: 'hauptgericht', tags: ['küche:österreichisch', 'ernährung:glutenfrei'], prepTime: 30, totalTime: 180, rating: 5, ingredients: [{ name: 'Zwiebeln' }], nutritionPerServing: { protein: 45 } },
    { id: 'pasta', name: 'Pasta', category: 'hauptgericht', tags: ['küche:italienisch'], prepTime: 20, ingredients: [{ name: 'Nudeln' }], rating: 3, nutritionPerServing: { protein: 18 } },
    { id: 'kuchen', name: 'Kuchen', category: 'dessert', tags: ['küche:österreichisch'], totalTime: 90, ingredients: [{ name: 'Mehl' }] },
  ];
  const ids = (over, search = '') => filterMeals(list, { ...none, ...over }, search).map(m => m.id).join(' ');
  for (const [label, actual, expected] of [
    ['none', ids({}), 'gulasch pasta kuchen'],
    ['favourites', ids({ favorites: true }), 'gulasch'],
    ['category', ids({ category: 'dessert' }), 'kuchen'],
    ['tags of one group are alternatives', ids({ tags: ['küche:österreichisch', 'küche:italienisch'] }), 'gulasch pasta kuchen'],
    ['tags of two groups must both match', ids({ tags: ['küche:österreichisch', 'ernährung:glutenfrei'] }), 'gulasch'],
    ['work time', ids({ maxPrepTime: 30 }), 'gulasch pasta'],
    ['total time, falls back to the work time', ids({ maxTotalTime: 90 }), 'pasta kuchen'],
    ['at least 4 stars', ids({ rating: 4 }), 'gulasch'],
    ['not rated yet', ids({ rating: 0 }), 'kuchen'],
    ['protein', ids({ minProtein: 20 }), 'gulasch'],
    ['search: ingredient', ids({}, ' zwiebel '), 'gulasch'],
    ['search and filter', ids({ favorites: true }, 'nudeln'), ''],
  ]) check(`filter: ${label}`, () => assert.equal(actual, expected));
} finally {
  rmSync(out, { recursive: true, force: true });
}

if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log('Plan status, plan score, big eaters and recipe filters OK');

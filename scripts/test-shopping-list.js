#!/usr/bin/env node
/**
 * Offline checks for the shopping list (src/utils/shoppingListAggregator.ts): one line per
 * product across spellings, shopping units, „nach Belieben“, the unit merge, the rounded
 * amounts to buy and the 📅 period; plus the 🥫 pantry match (src/utils/shoppingPantry.ts) and single
 * ingredients of the plan (src/utils/planIngredient.ts, server/planIngredients.js). Compiles the TS modules with tsc into a temp folder, then runs plain assertions.
 * Usage: node scripts/test-shopping-list.js
 */
import { execFileSync } from 'child_process';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, readdirSync, statSync, writeFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import assert from 'assert/strict';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
mkdirSync(join(root, 'node_modules/.cache'), { recursive: true });
const out = mkdtempSync(join(root, 'node_modules/.cache/shopping-test-'));
let failed = 0;
const check = (label, fn) => {
  try { fn(); } catch (e) { failed++; console.error(`✗ ${label}\n  ${e.message.split('\n').join('\n  ')}`); }
};

try {
  execFileSync(join(root, 'node_modules/.bin/tsc'), [
    'src/utils/shoppingListAggregator.ts', 'src/utils/shoppingPantry.ts', 'src/utils/planIngredient.ts', 'src/utils/plainWater.ts',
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
  const utils = join(out, 'utils');
  const s = await import(pathToFileURL(join(utils, 'shoppingListAggregator.js')).href);
  const { pantryMatcher } = await import(pathToFileURL(join(utils, 'shoppingPantry.js')).href);

  // --- Single ingredients planned with a meal ---
  const p = await import(pathToFileURL(join(utils, 'planIngredient.js')).href);
  const { parsePlanIngredient, findPlanIngredient } = await import('../server/planIngredients.js');
  // What POST /api/meals/ingredient stores, and the plan entry the client adds for it.
  const plan = (name, amount, unit, id = name) => {
    const item = p.toIngredientAmount(amount, unit);
    const stored = parsePlanIngredient({ name, unit: item.unit });
    const meal = { id, name: stored.name, isQuick: true, isIngredient: true, defaultServings: 1, ingredients: [{ name: stored.name, amount: stored.amount, unit: stored.unit }] };
    return { meal, entry: { id: 1, date: '2026-12-31', mealType: 'dinner', mealId: id, servings: p.servingsForAmount(meal, item.amount), enabled: true } };
  };
  const bought = (list, name) => s.formatAmounts(list.find(i => i.name === name) ?? { amounts: [], toTaste: false });
  for (const [amount, unit, servings, shown] of [
    [6, 'Stück', 6, '6 Stück'], [500, 'g', 5, '500 g'], [1.25, 'kg', 12.5, '1,25 kg'], [333, 'g', 3.33, '333 g'],
    [2, 'Packung', 2, '2 Packungen'], [2, 'Flasche', 2, '2 Flaschen'], [1.5, 'l', 15, '1,5 l'], [0.5, 'Packung', 0.5, '½ Packung'],
  ]) {
    check(`plan ingredient ${amount} ${unit}`, () => {
      const { meal, entry } = plan('Semmelknödel', amount, unit);
      assert.equal(entry.servings, servings);
      assert.equal(p.formatPlannedAmount(meal, entry.servings), shown);
    });
  }
  // The dialog announces what the plan will show with „Für große Esser“ (scalePlan: two digits).
  for (const [amount, unit, factor, shown] of [
    [6, 'Stück', 1.25, '7½ Stück'], [1, 'Packung', 1.25, '1¼ Packungen'], [4, 'Stück', 1.5, '6 Stück'],
    [500, 'g', 1.25, '625 g'], [20, 'g', 1.25, '25 g'], [333, 'g', 1.25, '416 g'], [1, 'kg', 1.5, '1,5 kg'], [0.25, 'l', 1.5, '375 ml'],
  ]) {
    check(`plan ingredient ${amount} ${unit} × ${factor}`, () => {
      const { meal, entry } = plan('Semmelknödel', amount, unit);
      assert.equal(p.formatScaledAmount(amount, unit, factor), shown);
      assert.equal(p.formatPlannedAmount(meal, Number((entry.servings * factor).toFixed(2))), shown);
    });
  }
  check('plan ingredient is bought, also together with recipes', () => {
    const { meal, entry } = plan('Semmelknödel', 6, 'Stück');
    const roast = { id: 'r', name: 'Schweinsbraten', defaultServings: 3, ingredients: [{ name: 'Semmelknödel', amount: 2, unit: 'Stück' }] };
    const roastEntry = { ...entry, id: 2, mealId: 'r', servings: 3 };
    assert.equal(bought(s.generateShoppingList([entry], [meal]), 'Semmelknödel'), '6 Stück');
    const both = s.generateShoppingList([entry, roastEntry], [meal, roast]);
    assert.equal(bought(both, 'Semmelknödel'), '8 Stück');
    assert.deepEqual(both[0].sources.map(x => x.mealName), ['Einzeln geplant (31.12.)', 'Schweinsbraten']);
    assert.equal(s.generateShoppingList([{ ...entry, enabled: false }], [meal]).length, 0, 'schon zu Hause');
  });
  check('plan ingredients come after the recipes of a slot', () => {
    const { meal, entry } = plan('Semmelknödel', 6, 'Stück');
    const roast = { id: 'r', name: 'Schweinsbraten', defaultServings: 3, ingredients: [] };
    const entries = [entry, { ...entry, id: 2, mealId: 'r' }, { ...entry, id: 3, mealId: 'r', mealType: 'lunch' }];
    assert.deepEqual(p.slotEntries({ entries }, [meal, roast], '2026-12-31', 'dinner').map(x => x.entry.id), [2, 1]);
  });
  check('amount field', () => {
    assert.deepEqual(['', '6', '1,5', '½', '1 1/2', 'x', '0', '-2'].map(p.parseAmountInput), [1, 6, 1.5, 0.5, 1.5, null, null, null]);
  });
  check('stored ingredient is reused per product and unit', () => {
    const rows = [{ id: 'a', name: 'Semmelknödel', ingredients: '[{"name":"Semmelknödel","amount":1,"unit":"Stück"}]' }];
    assert.equal(findPlanIngredient(rows, { name: 'semmelKNÖDEL', unit: 'Stück' })?.id, 'a');
    assert.equal(findPlanIngredient(rows, { name: 'Semmelknödel', unit: 'g' }), undefined);
    assert.ok(parsePlanIngredient({ name: ' ', unit: 'g' }).error);
    assert.ok(parsePlanIngredient({ name: 'Mehl', unit: 'kg' }).error);
    assert.ok(parsePlanIngredient(undefined).error);
  });

  // --- One line per product ---
  const same = (a, b) => check(`„${a}“ = „${b}“`, () => assert.equal(s.shoppingNameKey(a), s.shoppingNameKey(b)));
  const differ = (a, b) => check(`„${a}“ ≠ „${b}“`, () => assert.notEqual(s.shoppingNameKey(a), s.shoppingNameKey(b)));
  same('Majoran (getrocknet)', 'Majoran, getrocknet');
  same('Majoran getrocknet', 'majoran (getrocknet)');
  same('Zitrone', 'Zitronen');
  same('Zwiebel', 'Zwiebeln');
  same('Zimtstange', 'Zimtstangen');
  same('grüne Chilischote', 'grüne Chilischoten');
  same('frische Petersilie', 'Petersilie frisch');
  same('rote Zwiebeln', 'Zwiebeln rot');
  same('Kichererbsen, Dose', 'Kichererbsen (Dose)');
  same('Sahne', 'Schlagobers');
  same('Hähnchenbrust', 'Hühnerbrust');
  differ('Thymian frisch', 'Thymian getrocknet');
  differ('Thymian', 'Thymian frisch');
  differ('Tomaten', 'Tomaten (Dose)');
  differ('Ingwer frisch', 'Ingwer, gemahlen');
  differ('Ei', 'Essig');

  // --- Shopping units ---
  const unit = (amount, u, expected) => check(`${amount} ${u} → ${expected.amount} ${expected.unit}`,
    () => assert.deepEqual(s.toShoppingUnit(amount, u), expected));
  unit(2, 'Stk', { amount: 2, unit: 'Stück' });
  unit(2, 'Stk.', { amount: 2, unit: 'Stück' });
  unit(1, '', { amount: 1, unit: 'Stück' });
  unit(1.5, 'kg', { amount: 1500, unit: 'g' });
  unit(1, 'L', { amount: 1000, unit: 'ml' });
  unit(500, 'mL', { amount: 500, unit: 'ml' });
  unit(2, 'EL', { amount: 30, unit: 'ml' });
  unit(3, 'Zehen', { amount: 0.30000000000000004, unit: 'Stück' });
  unit(3, 'Zweige', { amount: 3, unit: 'g' });
  unit(1, 'Nach Belieben', { amount: 1, unit: 'NB' });
  unit(1, 'Dose', { amount: 1, unit: 'Dose' });

  // --- Aggregation ---
  const meal = (id, name, shoppingIngredients, defaultServings = 2) =>
    ({ id, name, ingredients: [], shoppingIngredients, defaultServings, starred: false });
  const meals = [
    meal('a', 'Suppe', [
      { name: 'Zitrone', amount: 1, unit: 'Stück' },
      { name: 'Majoran (getrocknet)', amount: 2, unit: 'g' },
      { name: 'Mehl', amount: 0.5, unit: 'kg' },
      { name: 'Petersilie frisch', amount: 1, unit: 'NB' },
      { name: 'Sahne', amount: 200, unit: 'ml' },
    ]),
    meal('b', 'Kuchen', [
      { name: 'Zitronen', amount: 2, unit: 'Stk' },
      { name: 'Majoran, getrocknet', amount: 1, unit: 'g' },
      { name: 'Mehl', amount: 250, unit: 'g' },
      { name: 'frische Petersilie', amount: 10, unit: 'g' },
      { name: 'Schlagobers', amount: 100, unit: 'ml' },
    ]),
    meal('c', 'Salat', [{ name: 'Zitronen', amount: 1, unit: 'Stück' }]),
  ];
  const entry = (id, mealId, servings, enabled = true) => ({ id, date: '2026-12-21', mealType: 'lunch', mealId, servings, enabled });
  const list = s.generateShoppingList(
    [entry(1, 'a', 2), entry(2, 'b', 4), entry(3, 'c', 2), entry(4, 'c', 2, false)],
    meals,
    [{ id: 9, category: 'misc', name: 'Zitronen', amount: 1, unit: 'Stück', enabled: true }],
  );
  const line = name => list.find(i => i.key === s.shoppingNameKey(name));

  check('spellings of one product are one line', () => {
    assert.equal(list.length, 5, list.map(i => i.name).join(', '));
  });
  check('Zitronen: summed across spellings, units, recipes and extras; most frequent spelling shown', () => {
    const z = line('Zitronen');
    assert.equal(z.name, 'Zitronen');
    // 1 (Suppe) + 2 × 2 (Kuchen, doubled) + 1 (Salat) + 1 (extra); the disabled entry does not count.
    assert.deepEqual(z.amounts, [{ amount: 7, unit: 'Stück' }]);
    assert.deepEqual([...z.rawNames].sort(), ['Zitrone', 'Zitronen']);
  });
  check('Mehl: kg and g summed in g', () => assert.deepEqual(line('Mehl').amounts, [{ amount: 1000, unit: 'g' }]));
  check('Majoran: three spellings one line', () => assert.deepEqual(line('Majoran getrocknet').amounts, [{ amount: 4, unit: 'g' }]));
  check('Petersilie: NB not summed, kept as toTaste', () => {
    const p = line('Petersilie frisch');
    assert.deepEqual(p.amounts, [{ amount: 20, unit: 'g' }]);
    assert.equal(p.toTaste, true);
    assert.equal(s.formatAmounts(p), '20 g (+ n. B.)');
  });
  check('Sahne + Schlagobers: one line, rename covers both spellings', () => {
    const o = line('Schlagobers');
    assert.equal(o.name, 'Schlagobers');
    assert.deepEqual(o.amounts, [{ amount: 400, unit: 'ml' }]);
    assert.deepEqual([...o.rawNames].sort(), ['Sahne', 'Schlagobers']);
  });

  // --- Unit merge ---
  const mixed = {
    key: 'zwiebel', name: 'Zwiebeln', toTaste: false, rawNames: ['Zwiebeln'],
    amounts: [{ amount: 100, unit: 'g' }, { amount: 2, unit: 'Stück' }],
    sources: [{ unit: 'g' }, { unit: 'Stück' }, { unit: 'Stück' }],
  };
  check('target unit: the one most recipes use', () => assert.equal(s.targetUnit(mixed), 'Stück'));
  check('target unit: tie → Stück before g before ml', () => {
    assert.equal(s.targetUnit({ ...mixed, sources: [{ unit: 'g' }, { unit: 'Stück' }] }), 'Stück');
    assert.equal(s.targetUnit({ ...mixed, amounts: [{ amount: 1, unit: 'ml' }, { amount: 1, unit: 'g' }], sources: [{ unit: 'ml' }, { unit: 'g' }] }), 'g');
  });
  check('conversions asked once, applied with factor', () => {
    const needed = s.conversionsNeeded([mixed, { ...mixed, key: 'x' }]);
    assert.deepEqual(needed, [{ ingredient: 'Zwiebeln', fromUnit: 'g', toUnit: 'Stück' }]);
    const merged = s.applyConversions([mixed], [{ ...needed[0], factor: 0.01 }]);
    assert.deepEqual(merged[0].amounts, [{ amount: 3, unit: 'Stück' }]);
    const unknown = s.applyConversions([mixed], [{ ...needed[0], factor: 0 }]);
    assert.deepEqual(unknown[0].amounts, [{ amount: 2, unit: 'Stück' }, { amount: 100, unit: 'g' }]);
  });

  // --- Amounts to buy ---
  const buy = (amount, u, expected) => check(`${amount} ${u} → „${expected}“`, () => assert.equal(s.formatPurchase(amount, u), expected));
  buy(0.3, 'Stück', '1 Stück');
  buy(2.1, 'Stück', '2 Stück');
  buy(2.4, 'Stück', '3 Stück');
  buy(2, 'Dose', '2 Dosen');
  buy(283.25, 'g', '285 g');
  buy(1233.33, 'g', '1,25 kg');
  buy(1500, 'ml', '1,5 l');
  buy(0.5, 'g', '0,5 g');
  check('Bring! numbers: whole pieces, grams without kg', () => {
    assert.equal(s.purchaseAmount(0.3, 'Stück'), 1);
    assert.equal(s.purchaseAmount(1233.33, 'g'), 1235);
    assert.equal(s.purchaseAmount(0, 'g'), 0);
  });
  check('only NB → „nach Belieben“; no amount → empty', () => {
    assert.equal(s.formatAmounts({ amounts: [], toTaste: true }), 'nach Belieben');
    assert.equal(s.formatAmounts({ amounts: [{ amount: 0, unit: 'g' }], toTaste: false }), '');
    assert.equal(s.formatAmounts({ amounts: [{ amount: 1, unit: 'Dose' }, { amount: 200, unit: 'g' }], toTaste: false }), '1 Dose + 200 g');
  });
  check('source amounts exact for pieces', () => {
    assert.equal(s.formatSourceAmount({ amount: 0.3, unit: 'Stück' }), '0,3 Stück');
    assert.equal(s.formatSourceAmount({ amount: 1, unit: 'NB' }), 'nach Belieben');
  });

  // --- 📅 Period ---
  check('plan days', () => {
    assert.deepEqual(s.planDays('2026-12-30', '2027-01-02'), ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
    assert.deepEqual(s.planDays(null, '2027-01-02'), []);
  });
  check('default period: from today while the plan runs, else the whole plan', () => {
    assert.deepEqual(s.defaultShoppingRange('2026-12-14', '2026-12-20', '2026-12-17'), { from: '2026-12-17', to: '2026-12-20' });
    assert.equal(s.defaultShoppingRange('2026-12-14', '2026-12-20', '2026-12-14'), null);
    assert.equal(s.defaultShoppingRange('2026-12-21', '2026-12-27', '2026-12-17'), null);
    assert.equal(s.defaultShoppingRange('2026-12-07', '2026-12-13', '2026-12-17'), null);
  });
  check('entries in period', () => {
    const es = [{ date: '2026-12-16' }, { date: '2026-12-17' }, { date: '2026-12-20' }];
    assert.deepEqual(s.entriesInRange(es, { from: '2026-12-17', to: '2026-12-19' }), [{ date: '2026-12-17' }]);
    assert.equal(s.entriesInRange(es, null).length, 3);
  });

  // --- 🥫 Pantry (cases from real recipes) ---
  const pantry = pantryMatcher(['Gewürze', 'Öle', 'Essig', 'Backzutaten', 'Milch', 'Butter', 'Eier', 'Zwiebeln', 'Knoblauch', 'Getrocknete Tomaten in Öl']);
  const covered = (name, term) => check(`🥫 „${name}“ ← ${term}`, () => assert.equal(pantry(name)?.term, term));
  const notCovered = name => check(`🥫 „${name}“ bleibt auf der Liste`, () => assert.equal(pantry(name), null));
  covered('Olivenöl (nativ extra)', 'Öle');
  covered('Neutrales Öl', 'Öle');
  covered('Balsamicoessig', 'Essig');
  covered('Staubzucker', 'Backzutaten');
  covered('Weizenmehl glatt', 'Backzutaten');
  covered('Trockengerm', 'Backzutaten');
  covered('Paprikapulver (edelsüß)', 'Gewürze');
  covered('Muskatnuss, gemahlen', 'Gewürze');
  covered('Zimtstangen', 'Gewürze');
  covered('Lorbeerblätter', 'Gewürze');
  covered('Gewürznelken', 'Gewürze');
  covered('Oregano getrocknet', 'Gewürze');
  covered('Eier, Größe M', 'Eier');
  covered('Rote Zwiebeln', 'Zwiebeln');
  covered('Butter (leicht)', 'Butter');
  covered('Milch', 'Milch');
  covered('Getrocknete Tomaten (in Öl)', 'Getrocknete Tomaten in Öl');
  notCovered('Zuckerschoten');
  notCovered('Salzstangen');
  notCovered('Tomaten');
  notCovered('Sardellenfilets in Öl');
  notCovered('Koriander frisch');
  notCovered('Germ frisch');
  notCovered('Melanzani');
  notCovered('Auberginen');
  notCovered('Beeren (TK)');
  notCovered('Kokosmilch');
  notCovered('Erdnussbutter');
  notCovered('Butterschmalz');
  notCovered('vegane Butter');
  notCovered('Eingelegte rote Zwiebeln');
  notCovered('Frühlingszwiebeln');
  notCovered('Kartoffeln, mehligkochend');
  notCovered('Pfefferoni');
  notCovered('Currypaste');
  check('empty pantry covers nothing', () => assert.equal(pantryMatcher([])('Salz'), null));

  // --- Plain water: in the recipe, never on the list (old lists still carry it) ---
  const { isPlainWater } = await import(pathToFileURL(join(utils, 'plainWater.js')).href);
  const { isPlainWater: serverIsPlainWater } = await import('../server/utils/ingredientLines.js');
  const WATER = ['Wasser', 'heißes Wasser', 'Wasser (bei Bedarf mehr)', 'Wasser, kalt', 'Eiswasser zum Abschrecken', 'Leitungswasser',
    'kochendes Wasser', 'Wasser für die Sauce', 'water', 'cold water', 'Salzwasser'];
  const NOT_WATER = ['Mineralwasser', 'Sodawasser', 'Kokoswasser', 'Rosenwasser', 'Orangenblütenwasser', 'Tonic Water',
    'Wasser mit Kohlensäure', 'Wasser oder Gemüsebrühe', 'Wassermelone', 'Gemüsebrühe'];
  check('plain water, client and server alike', () => {
    for (const name of WATER) assert.ok(isPlainWater(name) && serverIsPlainWater(name), `${name} is plain water`);
    for (const name of NOT_WATER) assert.ok(!isPlainWater(name) && !serverIsPlainWater(name), `${name} is bought`);
  });
  check('plain water of a recipe is not bought, a planned bottle is', () => {
    const meal = { id: 'm', name: 'Peanut Sauce', defaultServings: 2, ingredients: [],
      shoppingIngredients: [{ name: 'Erdnussbutter', amount: 100, unit: 'g' }, { name: 'Wasser', amount: 60, unit: 'ml' }] };
    const legacy = { id: 'l', name: 'Alt', defaultServings: 2, ingredients: [{ name: 'Wasser (bei Bedarf)', amount: 125, unit: 'ml' }, { name: 'Mineralwasser', amount: 1, unit: 'Stück' }] };
    const entry = (mealId, id) => ({ id, date: '2026-12-31', mealType: 'dinner', mealId, servings: 2, enabled: true });
    const list = s.generateShoppingList([entry('m', 1), entry('l', 2)], [meal, legacy]);
    assert.deepEqual(list.map(i => i.name).sort(), ['Erdnussbutter', 'Mineralwasser']);
    const { meal: bottle, entry: planned } = plan('Wasser', 1, 'Flasche');
    assert.equal(s.generateShoppingList([planned], [bottle]).length, 1);
  });

  // --- The steps' water joins a list that lacks it (imports: RecipeForm organizeImportedIngredients) ---
  const { waterFromSteps, withWaterFromSteps } = await import(pathToFileURL(join(utils, 'plainWater.js')).href);
  const TAJINE = [
    '### Tagine', '',
    '1. Die Zwiebeln anschwitzen.', '',
    '2. Mit der Hühnersuppe und Wasser aufgießen, umrühren und das Lammfleisch wieder in den Topf geben.', '',
    '3. Die getrockneten Marillen dazugeben. Falls die Sauce schon stark eingekocht ist, {125 ml} Wasser angießen.', '',
    '### Zum Servieren', '',
    '4. Die Mandelstifte rösten und darüberstreuen.', '',
    '## Tipps', '', 'Mit {200 ml} Wasser verdünnen, falls nötig.',
  ].join('\n');
  check('water from the steps: amounts summed, tips and compounds ignored', () => {
    assert.deepEqual(waterFromSteps(TAJINE), { name: 'Wasser', amount: 125, unit: 'g' });
    assert.deepEqual(waterFromSteps('1. {1 l} kaltes Wasser und {250 ml} Wasser aufkochen.'), { name: 'Wasser', amount: 1250, unit: 'g' });
    assert.deepEqual(waterFromSteps('1. {2–3 EL} eiskaltes Wasser einarbeiten.'), { name: 'Wasser', amount: 2, amountMax: 3, unit: 'EL' });
    assert.deepEqual(waterFromSteps('1. Die Kartoffeln mit Wasser bedecken.'), { name: 'Wasser', amount: 1, unit: 'NB' });
    for (const text of ['1. Im Wasserbad schmelzen.', '1. Die Nudeln in Salzwasser kochen.', '1. {1 EL} Rosenwasser einrühren.',
      '1. Rühren.\n\n## Tipps\n\nMit Wasser verdünnen.', '### Wasser\n\n1. Rühren.', ''])
      assert.equal(waterFromSteps(text), null, text);
  });
  check('water is placed after the ingredient used before it, in its section', () => {
    const list = [
      { name: 'Zwiebeln', amount: 2, unit: 'Stück', section: 'Tajine' }, { name: 'Hühnersuppe', amount: 600, unit: 'g', section: 'Tajine' },
      { name: 'Marillen, getrocknet', amount: 130, unit: 'g', section: 'Tajine' }, { name: 'Mandelstifte', amount: 55, unit: 'g', section: 'Zum Servieren' },
    ];
    const { ingredients, added } = withWaterFromSteps(list, TAJINE);
    assert.ok(added);
    assert.deepEqual(ingredients.map(i => `${i.section}:${i.name}`),
      ['Tajine:Zwiebeln', 'Tajine:Hühnersuppe', 'Tajine:Wasser', 'Tajine:Marillen, getrocknet', 'Zum Servieren:Mandelstifte']);
    const listed = [...list, { name: 'Wasser (bei Bedarf)', amount: 100, unit: 'g' }];
    assert.equal(withWaterFromSteps(listed, TAJINE).ingredients, listed);
    assert.equal(withWaterFromSteps(list, '1. Alles verrühren.').added, false);
  });
} finally {
  rmSync(out, { recursive: true, force: true });
}

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('✓ shopping list checks passed');

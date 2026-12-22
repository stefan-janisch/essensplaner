#!/usr/bin/env node
/**
 * Offline checks for {…} quantity markers (src/utils/recipeQuantities.ts, server/recipeStyle.js),
 * the German → Austrian shopping-list names (src/utils/austrianTerms.ts), the ingredient order of
 * use (src/utils/ingredientOrder.ts), the tappable parts of a step (src/utils/recipeInline.ts), the
 * boxes (src/utils/recipeCallouts.ts), the plan's Vorab reminders (src/utils/planAhead.ts) and
 * the comparison of recipe versions (server/revisionChanges.js).
 * Compiles the TS modules with tsc into a temp folder, then runs plain assertions.
 * Usage: node scripts/test-recipe-quantities.js
 */
import { execFileSync } from 'child_process';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { restoreChanges, sameContent } from '../server/revisionChanges.js';
import { stripQuantityMarkers, isQuantityMarker, RECIPE_ENGINE_VERSION, RECIPE_ENGINE_VERSIONS } from '../server/recipeStyle.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// Inside node_modules, so that the compiled planAhead.js finds date-fns.
mkdirSync(join(root, 'node_modules/.cache'), { recursive: true });
const out = mkdtempSync(join(root, 'node_modules/.cache/recipe-test-'));
try {
  execFileSync(join(root, 'node_modules/.bin/tsc'), [
    ...['recipeQuantities', 'austrianTerms', 'ingredientOrder', 'recipeInline', 'recipeCallouts', 'planAhead', 'ingredientSections', 'displayFormat'].map(f => `src/utils/${f}.ts`),
    '--outDir', out, '--target', 'es2022', '--module', 'es2022', '--moduleResolution', 'bundler', '--skipLibCheck',
  ], { cwd: root, stdio: 'inherit' });
  // tsc keeps the extensionless imports Vite resolves; Node needs ".js".
  writeFileSync(join(out, 'package.json'), '{"type":"module"}');
  const utils = join(out, 'utils');
  for (const f of readdirSync(utils)) {
    const file = join(utils, f);
    writeFileSync(file, readFileSync(file, 'utf8').replace(/from '(\.\/[\w]+)'/g, "from '$1.js'"));
  }
  const load = name => import(pathToFileURL(join(utils, `${name}.js`)).href);
  const q = await load('recipeQuantities');
  const { toAustrianName } = await load('austrianTerms');
  const order = await load('ingredientOrder');
  const inline = await load('recipeInline');
  const boxes = await load('recipeCallouts');
  const ahead = await load('planAhead');
  const sections = await load('ingredientSections');
  const serverGroups = await import('../server/ingredientGroups.js');

  let failures = 0;
  const eq = (actual, expected, label) => {
    if (actual !== expected) { failures++; console.log(`✗ ${label}: ${JSON.stringify(actual)} ≠ ${JSON.stringify(expected)}`); }
  };

  const scaling = [
    ['200 g', 1.5, '300 g'], ['200 g', 1, '200 g'], ['150 g', 1.5, '225 g'], ['7 g', 0.5, '3,5 g'], ['3 g', 0.1, '0,5 g'],
    ['800 g', 2, '1,6 kg'], ['1,5 kg', 0.5, '750 g'], ['1,5 l', 2, '3 l'], ['250 ml', 4.5, '1,15 l'], ['40 ml', 1.3, '52 ml'],
    ['2 EL', 1.5, '3 EL'], ['1 EL', 0.5, '½ EL'], ['½ TL', 0.5, '¼ TL'], ['1 1/2 TL', 2, '3 TL'], ['1½ TL', 1.5, '2¼ TL'],
    ['¾ TL', 0.1, '¼ TL'], ['1–2', 2, '2–4'], ['1-2', 1.5, '1½–3'], ['3', 1.5, '4½'], ['1', 0.25, '½'],
    ['1 Prise', 2, '2 Prisen'], ['2 Prisen', 0.5, '1 Prise'], ['1 Dose', 3, '3 Dosen'], ['2 Zehen', 0.5, '1 Zehe'],
    ['100–150 g', 10, '1–1,5 kg'], ['0,5 l', 1, '0,5 l'],
  ];
  for (const [body, scale, expected] of scaling) eq(q.scaleQuantity(body, scale), expected, `{${body}} × ${scale}`);
  eq(q.scaleQuantity('x', 2), null, 'not a quantity');
  eq(q.scaleQuantity('Schritt 2', 2), null, 'words are no quantity');
  eq(q.scaleQuantityMarkers('{200 g} Butter, {json} bleibt, {2 EL} Öl', 2), '400 g Butter, {json} bleibt, 4 EL Öl', 'whole text');
  eq(q.hasQuantityMarkers('ohne Marker'), false, 'no markers');
  // Ingredient list amounts: as saved at scale 1, kitchen-rounded when scaled (never "0.7 Stück").
  const ingAmounts = [
    [1.5, null, 'EL', 1, '1½ EL'], [0.5, null, 'TL', 1, '½ TL'], [0.3, null, 'g', 1, '0,3 g'],
    [1, null, 'Stück', 2 / 3, '½ Stück'], [2, null, 'EL', 2 / 3, '1¼ EL'], [1, null, 'Prise', 2 / 3, '¾ Prise'],
    [1, null, 'TL', 2 / 3, '¾ TL'], [900, null, 'g', 2, '1,8 kg'], [2, 3, 'Zehen', 1, '2–3 Zehen'],
    [1, null, 'Zehen', 1, '1 Zehe'], [1, 2, 'Stück', 1.5, '1½–3 Stück'],
  ];
  for (const [amount, max, unit, scale, expected] of ingAmounts) {
    eq(q.formatIngredientAmount(amount, max, unit, scale), expected, `ingredient ${amount}${max ? '–' + max : ''} ${unit} × ${scale.toFixed(2)}`);
  }
  eq(q.hasQuantityMarkers('mit {2 EL} Öl'), true, 'has markers');
  // Times and measured values as shown on cards, in the recipe view and in the report.
  const display = await load('displayFormat');
  for (const [min, expected] of [[30, '30 Min.'], [90, '90 Min.'], [120, '2 Std.'], [570, '9 Std. 30 Min.'], [1440, '24 Std.']]) {
    eq(display.formatMinutes(min), expected, `minutes ${min}`);
  }
  for (const [prepTime, totalTime, kcal, expected] of [[15, 30, 545.4, '545 kcal · 30 Min.'], [20, null, null, '20 Min.'], [null, 180, null, '3 Std.'], [null, null, 300, '300 kcal'], [null, null, null, '']]) {
    eq(display.recipeFacts({ prepTime, totalTime, nutritionPerServing: kcal ? { kcal } : undefined }), expected, `card facts ${prepTime}/${totalTime}/${kcal}`);
  }
  eq(display.wrappableName('Paprikahendl/Paprikas Csirke'), 'Paprikahendl/\u200BPaprikas Csirke', 'name may wrap after a slash');
  for (const [n, expected] of [[843.7, '844'], [1230.5, '1.231'], [85.6, '85,6'], [2, '2']]) eq(display.formatValue(n), expected, `value ${n}`);
  const parts = q.splitQuantities('A {1 TL} B', 2);
  eq(parts.length, 3, 'split: parts');
  eq(parts[1].text, '2 TL', 'split: value');
  eq(parts[1].scaled, true, 'split: scaled flag');

  // Server side (shared recipe page): braces off, values as written.
  eq(stripQuantityMarkers('{200 g} Butter, {x} bleibt, {1 1/2 TL} Salz'), '200 g Butter, {x} bleibt, 1 1/2 TL Salz', 'server strip');
  eq(isQuantityMarker('1–2'), true, 'server: range');
  eq(isQuantityMarker('Teig'), false, 'server: word');

  const names = [
    ['Sahne', 'Schlagobers'], ['Schlagsahne', 'Schlagobers'], ['saure Sahne', 'Sauerrahm'], ['Saure Sahne', 'Sauerrahm'],
    ['Sahnejoghurt', 'Sahnejoghurt'], ['Magerquark', 'Magertopfen'], ['Hähnchenbrustfilet', 'Hühnerbrustfilet'],
    ['Hähnchen', 'Huhn'], ['Hähnchenhackfleisch', 'Hühnerfaschiertes'], ['Rinderhackfleisch', 'Rindsfaschiertes'], ['Hackfleisch gemischt', 'Faschiertes gemischt'],
    ['Aubergine', 'Melanzani'], ['Möhren', 'Karotten'], ['Grüne Bohnen', 'Fisolen'], ['Eigelb', 'Dotter'],
    ['Eiweißpulver', 'Eiweißpulver'], ['Tomaten', 'Tomaten'], ['Sahne (32 %)', 'Schlagobers (32 %)'],
  ];
  for (const [german, austrian] of names) eq(toAustrianName(german), austrian, `name ${german}`);

  // Ingredient order of use.
  const ing = (name, section) => ({ name, amount: 1, unit: 'Stück', ...(section ? { section } : {}) });
  const names2 = list => list.map(i => i.name).join(' · ');
  const keywordCases = [['Rote Linsen', 'lins'], ['Tomaten getrocknet in Öl', 'tomat'], ['Öl oder Ghee', 'öl'],
    ['Tomaten aus der Dose', 'tomat'], ['Knoblauchzehen, fein gehackt', 'knoblauchzeh'], ['Crème fraîche', 'crèm']];
  for (const [name, expected] of keywordCases) eq(order.ingredientKeyword(name), expected, `keyword ${name}`);
  let r = order.sortByOrderOfUse([ing('Mehl'), ing('Zwiebeln'), ing('Olivenöl'), ing('Salz')],
    '1. Zwiebelwürfel im Öl anschwitzen.\n\n2. Mehl einrühren, mit Salz würzen.');
  eq(names2(r.ingredients), 'Zwiebeln · Olivenöl · Mehl · Salz', 'order: compounds and tails');
  r = order.sortByOrderOfUse([ing('Butter'), ing('Buttermilch'), ing('Eier')], '1. Buttermilch und Eier verquirlen. 2. Butter schmelzen.');
  eq(names2(r.ingredients), 'Buttermilch · Eier · Butter', 'order: best match wins');
  r = order.sortByOrderOfUse([ing('Eigelb'), ing('Zucker'), ing('Sahne')], '1. Zucker und Dotter schaumig schlagen. 2. Schlagobers unterheben.');
  eq(names2(r.ingredients), 'Zucker · Eigelb · Sahne', 'order: Austrian text, German list');
  r = order.sortByOrderOfUse([ing('Mehl', 'Teig'), ing('Wasser', 'Teig'), ing('Zwiebeln', 'Füllung'), ing('Speck', 'Füllung')],
    '### Füllung\n1. Speck und Zwiebeln anbraten.\n\n### Teig\n2. Wasser und Mehl verkneten.');
  eq(names2(r.ingredients), 'Wasser · Mehl · Speck · Zwiebeln', 'order: sorted inside sections, sections stay');
  r = order.sortByOrderOfUse([ing('Mehl griffig'), ing('Eier'), ing('Mehl glatt')], '1. Eier und Mehl verkneten. 2. Mehl anschwitzen.');
  eq(r.changed, false, 'order: shared main noun → unchanged');
  r = order.sortByOrderOfUse([ing('Kumin'), ing('Nelken'), ing('Zimt'), ing('Paprika'), ing('Walnüsse')], '1. Paprika rösten. 2. Walnüsse und Gewürze mixen.');
  eq(r.changed, false, 'order: too few found → unchanged');
  r = order.sortByOrderOfUse([ing('Wasser'), ing('Eier'), ing('Butter')], '1. Wasserbad auf 64 °C. 2. Eier garen. 3. Butter mit Wasser aufschlagen.');
  eq(names2(r.ingredients), 'Eier · Butter · Wasser', 'order: Wasserbad is a tool');

  eq(order.matchScore('Sesam', 'sesamöl'), 0, 'match: Sesam is not Sesamöl');
  eq(order.matchScore('Weißen', 'weißweinessig'), 0, 'match: shared beginning');
  eq(order.matchScore('Bei', 'beinfleisch'), 0, 'match: „Bei“ is no Beinfleisch');
  eq(order.matchScore('Erdäpfel', order.ingredientKeyword('Äpfel')), 0, 'match: Erdäpfel are no Äpfel');
  eq(order.matchScore('Walnüsse', order.ingredientKeyword('Walnusskerne')), 2, 'match: umlaut plural');
  eq(order.matchScore('Dosentomaten', 'tomat'), 1, 'match: longer word in the text');
  r = order.sortByOrderOfUse([ing('Tomaten'), ing('Nudelwasser'), ing('Nudeln')], '### Nudeln\n1. Tomaten in Wasser blanchieren.\n2. Nudeln kochen.\n3. Nudelwasser zugeben.');
  eq(names2(r.ingredients), 'Tomaten · Nudeln · Nudelwasser', 'order: headings and vague tails do not count');
  r = order.sortByOrderOfUse([ing('Salat'), ing('Walnusskerne'), ing('Rinderhackfleisch'), ing('Schweinehackfleisch')], '1. Rinds- und Schweinsfaschiertes braten. 2. Walnüsse rösten. 3. Salat waschen.');
  eq(names2(r.ingredients), 'Rinderhackfleisch · Schweinehackfleisch · Walnusskerne · Salat', 'order: umlaut plurals, shortened pairs');
  r = order.sortByOrderOfUse([ing('Mehl'), ing('Trockenhefe'), ing('Zucker')], '1. Mehl, Zucker und Hefe mischen.');
  eq(names2(r.ingredients), 'Mehl · Zucker · Trockenhefe', 'order: German text');
  eq(order.matchScore('Eis', 'ei'), 0, 'match: Eis is no egg');
  eq(order.matchScore('In', 'ingw'), 0, 'match: „In“ is not Ingwer');
  r = order.sortByOrderOfUse([ing('Zwiebeln'), ing('Bohnen')], '> **Vorab:** Die Bohnen einweichen.\n\n1. Zwiebeln anrösten.\n\n2. Bohnen zugeben.');
  eq(r.changed, false, 'order: boxes do not count');
  r = order.sortByOrderOfUse([ing('Kürbis'), ing('Brot'), ing('Schlagobers')], '1. Backrohr auf 190 °C Ober-/Unterhitze vorheizen. Kürbis aushöhlen. 2. Brot rösten. 3. Obers darübergießen.');
  eq(names2(r.ingredients), 'Kürbis · Brot · Schlagobers', 'order: Ober-/Unterhitze is no Obers');

  // Tappable parts of a step.
  const show = (text, opts = {}) => inline.splitInline(text, { scale: 1, ...opts })
    .map(p => (p.type === 'text' ? p.text : p.type === 'time' ? `<t${p.seconds}:${p.text}>` : p.type === 'temp' ? `<°${p.text}>`
      : p.type === 'qty' ? `<q${p.text}>` : `<i${p.indexes.join('+')}:${p.text}>`)).join('');
  const inlineCases = [
    ['Backen, 25–30 Min. Dann', 'Backen, <t1800:25–30 Min.> Dann'], ['ca. 8 Min. rösten', '<t480:ca. 8 Min.> rösten'],
    ['1½ Std. ruhen', '<t5400:1½ Std.> ruhen'], ['2 bis 3 Minuten', '<t180:2 bis 3 Minuten>'], ['1,5 Stunden', '<t5400:1,5 Stunden>'],
    ['ca. 1 Std. 30 Min. garen', '<t5400:ca. 1 Std. 30 Min.> garen'], ['45 Sek. mixen', '<t45:45 Sek.> mixen'],
    ['10 Sek. mixen', '10 Sek. mixen'], ['15 Min. vor Ende', '15 Min. vor Ende'], ['2 Min. pro Seite', '2 Min. pro Seite'],
    ['48 Std. trocknen', '48 Std. trocknen'], ['3 Tage haltbar', '3 Tage haltbar'], ['4 Minzblätter', '4 Minzblätter'],
    ['auf 180 °C Umluft', 'auf <°180 °C> Umluft'], ['bei 50–55°C', 'bei <°50–55°C>'], ['auf 200 Grad', 'auf <°200 Grad>'],
    ['um 180 Grad drehen', 'um 180 Grad drehen'], ['350 °F / 175 °C', '<°350 °F> / <°175 °C>'],
  ];
  for (const [text, expected] of inlineCases) eq(show(text), expected, `inline ${text}`);
  eq(show('{200 g} Mehl 5 Min. kneten', { scale: 2 }), '<q400 g> Mehl <t300:5 Min.> kneten', 'inline: scaled, time unscaled');
  const find = (text, list, opts = {}) => show(text, { finder: inline.createIngredientFinder(list), seen: new Set(), ...opts });
  eq(find('Mehl und Eier verrühren, Mehl sieben', [ing('Weizenmehl (Type 480)'), ing('Ei')]), '<i0:Mehl> und <i1:Eier> verrühren, Mehl sieben', 'ingredient: first mention only');
  eq(find('Knoblauch und Zwiebelwürfel im Öl', [ing('Knoblauchzehen'), ing('Zwiebeln'), ing('Olivenöl')]), '<i0:Knoblauch> und <i1:Zwiebelwürfel> im <i2:Öl>', 'ingredient: forms and tails');
  eq(find('Öl erhitzen', [ing('Olivenöl'), ing('Sesamöl')]), 'Öl erhitzen', 'ingredient: ambiguous tail');
  eq(find('Die Sauce im Wasserbad, Petersilienwurzel', [ing('Sojasauce'), ing('Wasser'), ing('Petersilie')]), 'Die Sauce im Wasserbad, Petersilienwurzel', 'ingredient: no false friends');
  eq(find('{2 EL} Butter, {1 EL} vom Öl', [ing('Butter'), ing('Öl')]), '2 EL Butter, 1 EL vom <i1:Öl>', 'ingredient: amount already there');
  eq(find('Backen, Paprika einrühren', [ing('Backpulver'), ing('Paprikapulver')]), 'Backen, <i1:Paprika> einrühren', 'ingredient: powders');
  eq(find('Salz zugeben', [{ ...ing('Salz'), unit: 'NB' }]), 'Salz zugeben', 'ingredient: no amount');
  eq(find('Bei Ober-/Unterhitze backen, Obers schlagen', [ing('Schlagobers')]), 'Bei Ober-/Unterhitze backen, <i0:Obers> schlagen', 'ingredient: Ober-/Unterhitze');
  const twoButters = [ing('Butter', 'Für den Teig'), ing('Butter', 'Sauce')];
  eq(find('Butter schmelzen', twoButters, { section: 'Teig' }), '<i0:Butter> schmelzen', 'ingredient: own section');
  eq(find('Butter schmelzen', twoButters), '<i0+1:Butter> schmelzen', 'ingredient: both without section');
  eq(inline.ingredientAmount({ name: 'Mehl', amount: 250, unit: 'g' }, 1.5), '375 g', 'amount: scaled');
  eq(inline.ingredientAmount({ name: 'Ei', amount: 2, amountMax: 3, unit: 'Stück' }, 1), '2–3', 'amount: pieces');

  // Boxes.
  eq(boxes.normalizeCallouts('1. Kneten.\n> **Achtung:** Heiß.\n2. Backen.'), '1. Kneten.\n\n   > **Achtung:** Heiß.\n\n2. Backen.', 'box: indented under its step');
  eq(boxes.normalizeCallouts('10. Kneten.\n\n> **Tipp:** Kalt.'), '10. Kneten.\n\n    > **Tipp:** Kalt.\n', 'box: two-digit step');
  eq(boxes.normalizeCallouts('   > **Vorab**: Über Nacht\n   > einweichen.\n\n1. Los.'), '> **Vorab:** Über Nacht einweichen.\n\n1. Los.', 'box: Vorab at the margin, joined');
  eq(boxes.normalizeCallouts('1. Los.\n\n## Tipps\n> **Tipp:** Kalt.'), '1. Los.\n\n## Tipps\n\n> **Tipp:** Kalt.\n', 'box: below a heading');
  eq(boxes.listCallouts('> Nur ein Zitat').length, 0, 'box: plain quote is none');

  // Vorab reminders in the plan.
  eq(ahead.leadDays('Über Nacht einweichen, mindestens 12 Std.', 'dinner'), 1, 'lead: over night');
  eq(ahead.leadDays('Die Basis 45 Min. durchkühlen.', 'dinner'), 0, 'lead: short');
  eq(ahead.leadDays('Den Teig 2 Std. gehen lassen.', 'breakfast'), 1, 'lead: breakfast');
  eq(ahead.leadDays('2–3 Tage vorher pökeln.', 'dinner'), 3, 'lead: days');
  const plannedMeal = { id: 'm', name: 'Hummus', defaultServings: 2, ingredients: [], recipeText: '> **Vorab:** {200 g} Bohnen über Nacht einweichen.\n\n1. Los.' };
  const entry = (date, extra = {}) => ({ id: date, date, mealType: 'dinner', mealId: 'm', servings: 4, enabled: true, ...extra });
  const due = list => [...ahead.prepHintsByDate(list, new Map([['m', plannedMeal]]), '2026-12-14')].map(([d, h]) => `${d}:${h.map(x => `${x.forDate} ${x.text}`).join('|')}`).join(' ');
  eq(due([entry('2026-12-16'), entry('2026-12-17')]), '2026-12-15:2026-12-16 400 g Bohnen über Nacht einweichen.', 'plan: day before, once for two days');
  eq(due([entry('2026-12-14')]), '2026-12-14:2026-12-14 400 g Bohnen über Nacht einweichen.', 'plan: not before its first day');
  eq(due([entry('2026-12-16', { enabled: false })]), '', 'plan: disabled entry');

  eq(String(RECIPE_ENGINE_VERSION in RECIPE_ENGINE_VERSIONS), 'true', 'engine version has a description');
  // The client's copy of the engine version (recipe view hint „Auf vN umsteigen“).
  const clientEngine = /RECIPE_ENGINE_VERSION = (\d+)/.exec(readFileSync(join(root, 'src/constants/recipeEngine.ts'), 'utf8'))?.[1];
  eq(Number(clientEngine), RECIPE_ENGINE_VERSION, 'engine version client = server');

  // Ingredient groups: client and server find the same component headings; withSections orders them.
  for (const text of [
    '### Teig\n\n1. Kneten.\n\n### Füllung\n\n2. Füllen.\n\n## Tipps\nx',
    '## **Sauce:**\n1. a\n\n## Nockerl\n2. b',
    '### Tag 1\n1. a\n### Tag 2\n2. b\n### Zeitplan\nx',
    '### Vorbereitung\n1. a\n### Zubereitung\n2. b',
  ]) eq(JSON.stringify(sections.componentHeadings(text)), JSON.stringify(serverGroups.componentHeadings(text)), `componentHeadings ${JSON.stringify(text.slice(0, 20))}`);
  eq(JSON.stringify(sections.componentHeadings('## **Sauce:**\n1. a\n\n## Nockerl\n2. b')), '["Sauce","Nockerl"]', 'headings without bold/colon');
  const grouped = sections.withSections(
    [{ name: 'Pilze', amount: 500, unit: 'g' }, { name: 'Brezeln', amount: 400, unit: 'g' }, { name: 'Zwiebel', amount: 1, unit: 'Stück' }, { name: 'Zwiebel', amount: 1, unit: 'Stück' }],
    ['Sauce', 'Knödel', 'Knödel', 'Sauce'], ['Knödel', 'Sauce'],
  );
  eq(grouped.map(i => `${i.section}:${i.name}`).join(' '), 'Knödel:Brezeln Knödel:Zwiebel Sauce:Pilze Sauce:Zwiebel', 'withSections order');
  const other = sections.withSections([{ name: 'Mehl zum Ausrollen', amount: 0, unit: 'NB' }, { name: 'Mehl', amount: 500, unit: 'g' }], ['Außerdem', 'Teig'], ['Teig', 'Füllung']);
  eq(other.map(i => i.section).join(' '), 'Teig Außerdem', 'Außerdem last');

  // --- Recipe history: what going back to an earlier version changes ---
  const version = (over = {}) => ({
    name: 'Gulasch', default_servings: 4, recipe_text: '1. Anbraten.\n\n2. Schmoren.',
    ingredients: JSON.stringify([{ name: 'Rindfleisch', amount: 800, unit: 'g' }, { name: 'Zwiebeln', amount: 0.5, amountMax: 1, unit: 'kg' }, { name: 'Salz', amount: 0, unit: 'NB' }]),
    ...over,
  });
  const changes = (now, then) => restoreChanges(version(now), version(then)).join(' | ');
  const list = (...items) => ({ ingredients: JSON.stringify(items.map(([name, amount, unit, section]) => ({ name, amount, unit, ...(section ? { section } : {}) }))) });
  for (const [label, actual, expected] of [
    ['nothing', changes({}, {}), ''],
    ['name and servings', changes({ name: 'Saftgulasch', default_servings: 2 }, {}), 'Name: „Gulasch“ statt „Saftgulasch“ | Portionen: 2 → 4'],
    ['amounts, new and dropped ones', changes(list(['Rindfleisch', 600, 'g'], ['Paprika', 2, 'Stück']), {}),
      'Rindfleisch: 600 g → 800 g | Dazu: Zwiebeln (0,5–1 kg) | Dazu: Salz (nach Belieben) | Entfällt: Paprika (2 Stück)'],
    ['one ingredient in two groups', changes(list(['Zucker', 60, 'g', 'Teig'], ['Zucker', 10, 'g', 'Creme']), list(['Zucker', 50, 'g', 'Teig'], ['Zucker', 10, 'g', 'Creme'])), 'Zucker: 60 g + 10 g → 50 g + 10 g'],
    ['order only', changes(list(['A', 1, 'g'], ['B', 1, 'g']), list(['B', 1, 'g'], ['A', 1, 'g'])), 'Zutaten anders gereiht oder gruppiert'],
    ['groups only', changes(list(['A', 1, 'g']), list(['A', 1, 'g', 'Teig'])), 'Zutaten anders gereiht oder gruppiert'],
    ['one paragraph', changes({ recipe_text: '1. Anbraten.\n\n2. Schmoren und kosten.' }, {}), 'Zubereitung: 1 Absatz anders'],
    ['version without steps', changes({}, { recipe_text: null }), 'Ohne Zubereitung'],
    ['many ingredients are cut short', restoreChanges(version(list()), version(list(...[...'abcdefghij'].map(n => [n, 1, 'g'])))).slice(6).join(' | '), 'Dazu: g (1 g) | … und 3 weitere Unterschiede in den Zutaten'],
  ]) eq(actual, expected, `restoreChanges: ${label}`);
  eq(sameContent(version(), version({
    recipe_text: '1. Anbraten.\r\n\r\n2. Schmoren.\n',
    ingredients: JSON.stringify([{ name: 'Rindfleisch', amount: 800, unit: 'g' }, { name: 'Zwiebeln', amount: 0.5, unit: 'kg', amountMax: 1 }, { unit: 'NB', name: 'Salz', amount: 0 }]),
  })), true, 'sameContent: key order and line ends do not count');
  eq(sameContent(version(), version({ default_servings: 2 })), false, 'sameContent: servings count');

  console.log(failures ? `${failures} Fehler` : '✓ alle Prüfungen bestanden');
  process.exitCode = failures ? 1 : 0;
} finally {
  rmSync(out, { recursive: true, force: true });
}

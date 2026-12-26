#!/usr/bin/env node
/**
 * Offline checks for the recipe import helpers (server/recipeImport.js) and the shopping-list
 * salt/pepper filter — no network, no AI (the JSON-LD classifier is stubbed). The fixtures copy
 * the shapes real sites deliver: America's Test Kitchen ("Serves 4", ImageObject lists),
 * Chefkoch (@graph with @id references, " von <Autor>"), WP Recipe Maker (thumbnails first,
 * group names with entities), Fini's Feinstes (" | Site" in the name), ChefSteps (recipe only in
 * Next.js __NEXT_DATA__, Studio Pass pages without ingredients).
 *
 * Usage: node scripts/test-recipe-import.js
 */

import assert from 'assert/strict';
import {
  parseYieldServings, pickJsonLdImage, metaImageUrl, cleanRecipeName, decodeHtmlEntities, jsonLdText,
  parseIsoDurationMinutes, jsonLdTimes, normalizeCuisine, cuisineTags, normalizeTags, extractJsonLdRecipe,
  jsonLdAuthorNames, jsonLdIngredientLines, decodeHtmlBody, stripHtmlBoilerplate, importFromJsonLd,
  finalizeAiImport, extractWprmIngredientGroups, extractWprmNotes, withSourceNotes, siteNamesOf, ingredientsLackAmounts,
  chefStepsMarkupToText, chefStepsParagraphs, chefStepsIngredientLine, chefStepsInstructionsText, extractChefStepsRecipe,
} from '../server/recipeImport.js';
import { isBasicSeasoning, stripNoteRefs } from '../server/utils/ingredientLines.js';
import { kitchenRound, aliasUnit, normalizeGarlic, normalizeShoppingItem, normalizeShoppingList, fixShoppingOutliers, parseFactor } from '../server/utils/ingredientUnits.js';
import { componentHeadings, buildSectionMessages, sectionsFromAnswer } from '../server/ingredientGroups.js';
import { collectRecipeLinks, linksFromText, mayNeedOtherRecipe, parseDetection, findSubRecipes, linkedRecipesNote } from '../server/subRecipes.js';

let failed = 0;
let passed = 0;
async function check(label, fn) {
  try {
    await fn();
    passed++;
  } catch (err) {
    failed++;
    console.log(`✗ ${label}\n    ${err.message.split('\n').join('\n    ')}`);
  }
}

const PAGE = 'https://www.example.com/rezepte/frittaten/';
const ld = (obj) => `<script type="application/ld+json">${JSON.stringify(obj)}</script>`;

await check('servings from recipeYield', () => {
  assert.equal(parseYieldServings('Serves 4'), 4);
  assert.equal(parseYieldServings('Serves 6 to 8'), 6);
  assert.equal(parseYieldServings('Serves 4 to 8'), 4);
  assert.equal(parseYieldServings(['4', 'Für ca. 4 Personen']), 4);
  assert.equal(parseYieldServings(['1', '1 Portionen']), 1);
  assert.equal(parseYieldServings('4-6 Portionen'), 4);
  assert.equal(parseYieldServings('12 servings'), 12);
  assert.equal(parseYieldServings('Ergibt 24 Stück'), 24);
  assert.equal(parseYieldServings(8), 8);
  assert.equal(parseYieldServings({ '@type': 'QuantitativeValue', value: '3' }), 3);
  assert.equal(parseYieldServings('Makes about 9 cups'), null);
  assert.equal(parseYieldServings('1 Blech'), null);
  assert.equal(parseYieldServings(undefined), null);
  assert.equal(parseYieldServings('0'), null);
});

await check('photo: ImageObject list (ATK), @id reference (Chefkoch), WordPress sizes, relative URL', () => {
  assert.equal(
    pickJsonLdImage([{ '@type': 'ImageObject', height: 1200, contentUrl: 'https://res.example.com/a.jpg' }], [], PAGE),
    'https://res.example.com/a.jpg');
  const nodes = [{ '@type': 'ImageObject', '@id': `${PAGE}#primaryimage`, url: 'https://img.example.com/b.jpg' }];
  assert.equal(pickJsonLdImage({ '@id': `${PAGE}#primaryimage` }, nodes, PAGE), 'https://img.example.com/b.jpg');
  assert.equal(pickJsonLdImage([
    'https://x.example.com/wp-content/uploads/IMG-scaled-225x225.jpg',
    'https://x.example.com/wp-content/uploads/IMG-scaled-260x195.jpg',
    'https://x.example.com/wp-content/uploads/IMG-scaled.jpg',
  ], [], PAGE), 'https://x.example.com/wp-content/uploads/IMG-scaled.jpg');
  assert.equal(pickJsonLdImage('/media/c.jpg', [], PAGE), 'https://www.example.com/media/c.jpg');
  assert.equal(pickJsonLdImage('http://127.0.0.1/x.jpg', [], PAGE), null);
  assert.equal(pickJsonLdImage(null, [], PAGE), null);
  const html = '<head><meta content="/og.jpg?a=1&amp;b=2" property="og:image"><meta name="data-name" content="x"></head>';
  assert.equal(metaImageUrl(html, PAGE), 'https://www.example.com/og.jpg?a=1&b=2');
});

await check('recipe names', () => {
  assert.equal(cleanRecipeName('Frittaten Rezept | Fini´s Feinstes', [], siteNamesOf('https://www.finis-feinstes.at/r/frittaten/')), 'Frittaten');
  assert.equal(cleanRecipeName('Krustenbrot | Sauerteig', [], siteNamesOf('https://www.backenmitchristina.at/rezepte/krustenbrot-sauerteig/')),
    'Krustenbrot | Sauerteig');
  assert.equal(cleanRecipeName('Pasta | Kochmagazin', [], siteNamesOf(PAGE, [{ '@type': 'WebSite', name: 'Kochmagazin' }])), 'Pasta');
  assert.equal(cleanRecipeName('Frittaten Rezept | Fini´s Feinstes'), 'Frittaten Rezept | Fini´s Feinstes'); // no site known
  assert.equal(cleanRecipeName('Zucchini Puffer – einfach &amp; schnell'), 'Zucchini Puffer – einfach & schnell');
  assert.equal(cleanRecipeName('Lasagne Rezept - klassisch &amp;amp; einfach'), 'Lasagne Rezept - klassisch & einfach');
  assert.equal(cleanRecipeName('Lothars beste Nürnberger Elisenlebkuchen von Karuni', ['Karuni']),
    'Lothars beste Nürnberger Elisenlebkuchen');
  assert.equal(cleanRecipeName('BEST Teriyaki Sauce Recipe'), 'BEST Teriyaki Sauce');
  assert.equal(cleanRecipeName('Rezept'), 'Rezept');
  assert.equal(cleanRecipeName('Kaiserschmarrn von Oma'), 'Kaiserschmarrn von Oma');
});

await check('HTML entities', () => {
  assert.equal(decodeHtmlEntities('F&Uuml;R DIE SO&szlig;E &frac12; &amp;lt; &#8211; &#x1F60A;'), 'FÜR DIE SOßE ½ &lt; – 😊');
  assert.equal(jsonLdText('<b>2&nbsp;EL</b>  Öl'), '2 EL Öl');
});

await check('ISO durations and times', () => {
  assert.equal(parseIsoDurationMinutes('PT45M'), 45);
  assert.equal(parseIsoDurationMinutes('PT1H5M'), 65);
  assert.equal(parseIsoDurationMinutes('P0DT0H20M'), 20);
  assert.equal(parseIsoDurationMinutes('P1DT2H'), 1560);
  assert.equal(parseIsoDurationMinutes('P0Y0M0DT0H35M0.000S'), 35);
  assert.equal(parseIsoDurationMinutes('PT1.5H'), 90);
  assert.equal(parseIsoDurationMinutes('30 Minuten'), 30);
  assert.equal(parseIsoDurationMinutes('PT0M'), null);
  assert.equal(parseIsoDurationMinutes('soon'), null);
  assert.deepEqual(jsonLdTimes({ prepTime: 'PT15M', cookTime: 'PT40M' }), { prepTime: 15, totalTime: 55 });
  assert.deepEqual(jsonLdTimes({ totalTime: 'PT50M' }), { prepTime: null, totalTime: 50 });
});

await check('cuisine and tags', () => {
  assert.equal(normalizeCuisine('Nigerian'), 'nigerianisch');
  assert.equal(normalizeCuisine('Thai'), 'thailändisch');
  assert.equal(normalizeCuisine('Spanien'), 'spanisch');
  assert.equal(normalizeCuisine('italienische Rezepte'), 'italienisch');
  assert.equal(normalizeCuisine('Deutsche Küche'), 'deutsch');
  assert.equal(normalizeCuisine('Österreichisch'), 'österreichisch');
  assert.equal(normalizeCuisine('schwedisch'), 'schwedisch');
  assert.equal(normalizeCuisine('Fusion'), null);
  assert.deepEqual(cuisineTags(['Asian', 'Japanese']).tags, ['küche:asiatisch', 'küche:japanisch']);
  assert.deepEqual(cuisineTags('Deutsch, Mediterran').tags, ['küche:deutsch', 'küche:mediterran']);
  assert.deepEqual(cuisineTags('World').unknown, ['World']);
  assert.deepEqual(
    normalizeTags(['küche: mediterran', 'küche:mediterran', 'Ernährung: Gesund', 'ernährung:gesund', 'eigenenschaft: schnell',
      'küche:israelisch / arabisch', 'küche:türkei', 'kaputt', 'x:<script>']),
    ['küche:mediterran', 'ernährung:gesund', 'eigenschaft:schnell', 'küche:israelisch', 'küche:arabisch', 'küche:türkisch']);
});

await check('basic salt/pepper (shopping list)', () => {
  for (const name of ['Salz', 'Pfeffer', 'Schwarzer Pfeffer', 'Schwarzer Pfeffer gemahlen', 'Pfeffer (schwarz)',
    'Schwarzer Pfeffer, grob gemahlen', 'Weißer Pfeffer', 'Meersalz', 'Koscheres Salz', 'Koschersalz', 'Salz und Pfeffer',
    'Pfeffer aus der Mühle', 'kosher salt', 'Pfefferkörner schwarz']) {
    assert.ok(isBasicSeasoning(name), `${name} should be skipped`);
  }
  for (const name of ['Szechuanpfeffer', 'Grüner Pfeffer', 'Rosa Pfeffer', 'Cayennepfeffer', 'Pistazien ungesalzen',
    'salzige Snacks', 'Fleur de Sel', 'Kräutersalz', 'Paprika', 'Salzbrezeln']) {
    assert.ok(!isBasicSeasoning(name), `${name} should stay`);
  }
});

await check('conversion factors in German notation', () => {
  for (const [text, want] of [['0,45', 0.45], ['0.067', 0.067], ['1', 1], ['ca. 0,55 g', 0.55], ['0', 0], ['', 0], ['keine Ahnung', 0]])
    assert.equal(parseFactor(text), want, text);
});

await check('references to numbered notes are dropped', () => {
  for (const [name, clean] of [
    ['Marillen getrocknet, ganz (alternativ Oliven, Hinweis 2)', 'Marillen getrocknet, ganz (alternativ Oliven)'],
    ['Zitronenabrieb (von 1 Zitrone; alternativ Salzzitronen, Hinweis 3)', 'Zitronenabrieb (von 1 Zitrone; alternativ Salzzitronen)'],
    ['Lammfleisch zur Wahl (Hinweis 1)', 'Lammfleisch zur Wahl'],
    ['Mandelstifte, geröstet (siehe Anmerkung 5)', 'Mandelstifte, geröstet'],
    ['Cayennepfeffer (für weniger Schärfe reduzieren, Note 4)', 'Cayennepfeffer (für weniger Schärfe reduzieren)'],
    ['Butter (Hinweise 2 und 3), weich', 'Butter, weich'],
    ['Paprikapulver mit rauchiger Note', 'Paprikapulver mit rauchiger Note'],
    ['Eier (Größe M)', 'Eier (Größe M)'],
  ]) assert.equal(stripNoteRefs(name), clean, name);
});

await check('WPRM notes come along with the steps', () => {
  const card = `<div class="wprm-recipe-notes-container"><h3 class="wprm-recipe-header">Recipe Notes:</h3><div class="wprm-recipe-notes">`
    + `<span style="display: block;"><strong>1. Lamb shoulder</strong> is a tough cut &ndash; trim it.</span><div class="wprm-spacer"></div>`
    + `<span style="display: block;">Or use stewing meat.</span><div class="wprm-spacer"></div>`
    + `<span style="display: block;"><strong>3.Lemon zest</strong> v <span class="wprm-glossary-term">preserved lemon</span>.</span></div></div>`
    + `<div class="wprm-entry-nutrition">Nutrition Information: 442 cal</div>`;
  assert.equal(extractWprmNotes(card), '- Lamb shoulder is a tough cut – trim it.\n- Or use stewing meat.\n- Lemon zest v preserved lemon .');
  assert.equal(withSourceNotes('1. Braten.', card).split('\n').slice(0, 4).join('|'), '1. Braten.||## Hinweise der Quelle|');
  assert.equal(withSourceNotes('1. Braten.', '<div class="wprm-recipe-notes-container"></div>'), '1. Braten.');
  assert.equal(extractWprmNotes('<div class="wprm-recipe-notes"><span>never closed'), '');
});

await check('JSON-LD discovery', () => {
  const html = ld({ '@context': 'https://schema.org', '@type': 'WebPage', mainEntity: { '@type': ['Recipe'], name: 'A' } })
    + '<script type="application/ld+json">{"@type":"Recipe","name":"B\nmit Umbruch"}</script>';
  assert.equal(extractJsonLdRecipe(html).recipe.name, 'A');
  assert.equal(extractJsonLdRecipe('<script type="application/ld+json">{"@type":"Recipe","name":"B\nC"}</script>').recipe.name, 'B C');
  const graph = ld({ '@graph': [
    { '@type': 'Recipe', name: 'R', author: { '@id': '#a' }, image: { '@id': '#img' } },
    { '@type': 'Person', '@id': '#a', name: 'Karuni' },
    { '@type': 'ImageObject', '@id': '#img', url: 'https://img.example.com/r.jpg' },
  ] });
  const found = extractJsonLdRecipe(graph);
  assert.deepEqual(jsonLdAuthorNames(found.recipe.author, found.nodes), ['Karuni']);
  assert.equal(pickJsonLdImage(found.recipe.image, found.nodes, PAGE), 'https://img.example.com/r.jpg');
  assert.equal(extractJsonLdRecipe(ld([{ '@type': 'Organization' }, { '@graph': [{ '@type': 'Recipe', name: 'Nested' }] }])).recipe.name, 'Nested');
  assert.equal(extractJsonLdRecipe(ld({ '@type': 'Article' })), null);
  assert.deepEqual(jsonLdIngredientLines({ recipeIngredient: ['2&nbsp;Eier', { value: '250 g', name: 'Mehl' }, ''] }), ['2 Eier', '250 g Mehl']);
});

await check('WPRM group names are decoded', () => {
  const html = '<div class="wprm-recipe-ingredient-group"><h4 class="wprm-recipe-ingredient-group-name">F&Uuml;R DIE SAUCE</h4>'
    + '<li class="wprm-recipe-ingredient">x</li></div>';
  assert.deepEqual(extractWprmIngredientGroups(html), [{ name: 'FÜR DIE SAUCE', count: 1 }]);
});

await check('charset of the page', () => {
  const latin1 = Buffer.from('<html><head><meta charset="iso-8859-1"></head><body>Knödel für 4</body></html>', 'latin1');
  assert.match(decodeHtmlBody(latin1, 'text/html'), /Knödel für 4/);
  assert.match(decodeHtmlBody(latin1, 'text/html; charset=ISO-8859-1'), /Knödel für 4/);
  assert.match(decodeHtmlBody(Buffer.from('<p>Knödel</p>', 'utf8'), 'text/html; charset=utf-8'), /Knödel/);
  assert.match(decodeHtmlBody(Buffer.from('<p>Knödel</p>', 'utf8'), 'text/html; charset=bogus'), /Knödel/);
});

await check('HTML stripping stays fast on malformed tags (was exponential)', () => {
  const tag = '<img ' + Array.from({ length: 40 }, (_, i) => `a${i}="x y"`).join(' ') + ' / b>';
  const start = Date.now();
  stripHtmlBoilerplate(tag.repeat(20));
  assert.ok(Date.now() - start < 200, `took ${Date.now() - start} ms`);
  assert.equal(
    stripHtmlBoilerplate('<img class="a b" data-src="/full.jpg" src="data:x" alt="Bild" /><div class="x"></div><p style="c">Text</p>'),
    '<img data-src="/full.jpg" src="data:x" alt="Bild" /><p>Text</p>');
});

await check('JSON-LD import: yield without servings asks the classifier, cuisine tags mapped', async () => {
  const recipe = {
    '@type': 'Recipe', name: 'Honey-Pecan Granola Recipe', recipeYield: 'Makes about 9 cups',
    recipeIngredient: ['1/2 cup maple syrup', '5 cups old-fashioned rolled oats', '2 cups pecans'],
    recipeInstructions: [{ '@type': 'HowToStep', text: 'Mix.' }], recipeCuisine: 'American', recipeCategory: 'Breakfast',
    image: [{ '@type': 'ImageObject', contentUrl: 'https://res.example.com/granola.jpg' }], prepTime: 'PT10M', cookTime: 'PT45M',
  };
  let sent = null;
  const { result } = await importFromJsonLd({
    jsonLd: { recipe, nodes: [] }, html: '', pageUrl: PAGE,
    classify: async (messages) => { sent = messages; return { category: 'snack', tags: ['eigenschaft:meal-prep', 'küche:usa'], servings: 18 }; },
  });
  assert.match(sent[1].content, /Portionen: unbekannt \(Ertragsangabe der Quelle: Makes about 9 cups\)/);
  assert.equal(result.name, 'Honey-Pecan Granola');
  assert.equal(result.servings, 18);
  assert.equal(result.category, 'fruehstueck'); // the source's category is final
  assert.deepEqual(result.tags, ['küche:amerikanisch', 'eigenschaft:meal-prep']);
  assert.equal(result.photoUrl, 'https://res.example.com/granola.jpg');
  assert.equal(result.totalTime, 55);
});

await check('JSON-LD import: a yield of 1 (Chefkoch Lebkuchen) is checked by the classifier', async () => {
  let sent = null;
  const recipe = { name: 'Elisenlebkuchen', recipeYield: ['1', '1 Portionen'], recipeIngredient: ['6 Eier', '250 g Mandeln, gemahlen', '250 g Haselnüsse, gemahlen'] };
  const { result } = await importFromJsonLd({
    jsonLd: { recipe, nodes: [] }, html: '', pageUrl: PAGE,
    classify: async (messages) => { sent = messages; return { category: 'dessert', tags: [], servings: 30 }; },
  });
  assert.match(sent[1].content, /Portionen: unbekannt \(Ertragsangabe der Quelle: 1 \/ 1 Portionen – prüfen/);
  assert.match(sent[0].content, /Lebkuchen nach Stückzahl/);
  assert.equal(result.servings, 30);
  // The classifier may confirm a real single portion; a failed call keeps the source's 1.
  const single = await importFromJsonLd({ jsonLd: { recipe, nodes: [] }, html: '', pageUrl: PAGE, classify: async () => ({ servings: 1 }) });
  assert.equal(single.result.servings, 1);
  const failedCall = await importFromJsonLd({ jsonLd: { recipe, nodes: [] }, html: '', pageUrl: PAGE, classify: async () => { throw new Error('x'); } });
  assert.equal(failedCall.result.servings, 1);
});

await check('JSON-LD import: classifier failure keeps the import, default 2 servings', async () => {
  const { result } = await importFromJsonLd({
    jsonLd: { recipe: { name: 'X', recipeIngredient: ['1 Ei', '100 g Mehl'] }, nodes: [] }, html: '', pageUrl: PAGE,
    classify: async () => { throw new Error('404 model gone'); },
  });
  assert.equal(result.servings, 2);
  assert.equal(result.category, null);
});

await check('JSON-LD import: names without amounts fall back to the AI', async () => {
  const { fallback } = await importFromJsonLd({
    jsonLd: { recipe: { name: 'X', recipeIngredient: ['Zucchini', 'Eier', 'Mehl'] }, nodes: [] }, html: '', pageUrl: PAGE,
    classify: async () => ({}),
  });
  assert.ok(fallback);
});

// ChefSteps: the shapes of its __NEXT_DATA__ (props.pageProps.data), trimmed to what the import reads.
const nextData = (pageProps) => `<html><head><title>X | ChefSteps</title></head><body><div id="__next"></div>`
  + `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps } })}</script></body></html>`;
const CS_STEPS = [
  { title: 'Before we begin', role: 'beforeWeBegin', disableStepNumber: true, description: '<p><b>Selecting the roast:</b> Ask your butcher.\n \n<b>Stock options:</b> Use our <a href="https://www.chefsteps.com/recipes/x">cubes</a>.</p>' },
  { title: 'Heat sous vide bath', description: '<p>Heat bath according to our doneness guide. \n \n[f 129]: Medium-rare\n[f 136]: Medium <b>(our favorite)</b>\n[f 162]: Well-done</p>' },
  { title: 'Trim roast', description: '<p>Trim it.</p>' },
  { title: 'No vacuum-seal bags? Double-bag it.', isTip: true, disableStepNumber: true, description: '<p>Above [f 158], seams can fail.</p>' },
  { title: 'Score the sides', disableStepNumber: true, description: '<p>Score.</p>' },
  { title: 'Cook', description: '<p>Cook for 18 hours. Reheat in a [c 55] bath before Step 3.</p>' },
  { title: 'Make-ahead and storage', role: 'makeAheadAndStorage', disableStepNumber: true, description: '<p>Keeps 5 days.</p>' },
  { title: 'Sear it', disableStepNumber: true, description: '<p>Sear hot.</p>' },
  { title: 'Get saucy', disableStepNumber: true, description: '{activity:27NZd8EJHl0btMqELxKcxT} {activity:2K7eWmzL3QC0N2NNhGHlTh}' },
];
const CS_FREE = {
  isDraftMode: false,
  data: {
    title: 'Herb-Crusted Sous Vide Chuck Roast', articleType: 'Recipe', studio: false, premium: false, isFree: true,
    heroImage: 'https://assets-dam.foodthinkers.com/x/chuck-roast__hero-image.jpg', author: { name: 'Grant Crilly' },
    activeTime: 30, totalTime: 1140, makesLabel: 'Serves', makesText: '8 to 10 servings',
    ingredients: [
      { name: 'Beef chuck roast', preparation: 'boneless (2.7–3.6 kg; 6–8 pounds)', metricAmount: '1', metricUnit: 'each', className: 'ingredient' },
      { name: 'Neutral oil', preparation: '', metricAmount: '30', metricUnit: 'grams', className: 'ingredient' },
      { name: 'Kosher salt', preparation: '(1% of meat weight)', metricAmount: null, metricUnit: 'as needed', className: 'ingredient' },
      { name: 'Black pepper', preparation: 'freshly ground', metricAmount: '0', metricUnit: 'a/n', className: 'ingredient' },
      { name: 'Garlic', preparation: 'crushed, about [ea 3] cloves', metricAmount: null, metricUnit: 'as needed', className: 'ingredient' },
      { name: 'Stock', preparation: 'beef', metricAmount: '0.5', metricUnit: 'liter', className: 'ingredient' },
      { name: 'Beef Stock', preparation: '[link https://www.chefsteps.com/activities/pressure-cooked-beef-stock homemade] or store-bought', metricAmount: '500', metricUnit: 'milliliter', className: 'recipe' },
      { name: 'Chorizo Oil', preparation: '', metricAmount: '1', metricUnit: 'recipe', className: 'recipe' },
    ],
    steps: CS_STEPS,
  },
};

await check('ChefSteps markup and text', () => {
  assert.equal(chefStepsMarkupToText('[f 129]: Medium-rare, oven [f 475], bath [c 54.5], about [ea 3] cloves, [g 100] sugar'),
    '54 °C / 129 °F: Medium-rare, oven 246 °C / 475 °F, bath 54.5 °C, about 3 cloves, 100 g sugar');
  assert.equal(chefStepsMarkupToText('[link https://www.chefsteps.com/x homemade] or bought; [link https://x.y]'), 'homemade or bought; ');
  assert.equal(chefStepsMarkupToText('{activity:6Fmgcgx4V5k4gyQVDlJSN0} [optional] [see note]'), ' [optional] [see note]');
  // Paragraphs; list lines joined with "; ", but not after a sentence end or an all-bold heading line.
  assert.deepEqual(chefStepsParagraphs(CS_STEPS[1].description),
    ['Heat bath according to our doneness guide.', '54 °C / 129 °F: Medium-rare; 58 °C / 136 °F: Medium **(our favorite)**; 72 °C / 162 °F: Well-done']);
  assert.deepEqual(chefStepsParagraphs('<p><b>What is it?</b>\nA cut.\n \nSee <a href="x">this one</a>. Done &amp; <i>dusted</i>.</p>'),
    ['**What is it?** A cut.', 'See this one. Done & dusted.']);
  assert.deepEqual(chefStepsParagraphs('<p><b> </b>x</p>'), ['x']);
  assert.deepEqual(chefStepsParagraphs(null), []);
});

await check('ChefSteps ingredient lines', () => {
  assert.deepEqual(CS_FREE.data.ingredients.map(chefStepsIngredientLine), [
    '1 Beef chuck roast, boneless (2.7–3.6 kg; 6–8 pounds)',
    '30 g Neutral oil',
    'Kosher salt (1% of meat weight), as needed',
    'Black pepper, freshly ground, as needed',
    'Garlic, crushed, about 3 cloves, as needed',
    '0.5 l Stock, beef',
    '500 ml Beef Stock, homemade or store-bought',
    '1 recipe Chorizo Oil',
  ]);
  assert.equal(chefStepsIngredientLine({ name: '', metricAmount: '5', metricUnit: 'grams' }), '');
  assert.equal(chefStepsIngredientLine(null), '');
  // "as needed" lines are entries with an amount, not bare names that send the import to the AI.
  assert.equal(ingredientsLackAmounts(['Salt, as needed', 'Pepper, as needed', 'Oil, as needed', '1 Steak']), false);
});

await check('ChefSteps steps: numbered like the site, sub-steps, notes after', () => {
  assert.equal(chefStepsInstructionsText(CS_STEPS), [
    '1. **Heat sous vide bath:** Heat bath according to our doneness guide. 54 °C / 129 °F: Medium-rare; 58 °C / 136 °F: Medium **(our favorite)**; 72 °C / 162 °F: Well-done',
    '2. **Trim roast:** Trim it.\n   - **Score the sides:** Score.',
    '3. **Cook:** Cook for 18 hours. Reheat in a 55 °C bath before Step 3.',
    '## Vorab\n\n**Selecting the roast:** Ask your butcher.\n\n**Stock options:** Use our cubes.',
    '## Tipps\n\n- **No vacuum-seal bags? Double-bag it.** Above 70 °C / 158 °F, seams can fail.',
    '## Vorbereiten & Aufbewahren\n\nKeeps 5 days.',
    '## Weitere Hinweise\n\n- **Sear it:** Sear hot.',
  ].join('\n\n'));
  // Step 10 and up: the sub-steps' indent follows the wider number.
  const many = Array.from({ length: 10 }, (_, i) => ({ title: `S${i + 1}`, description: 'x' }));
  many.push({ title: 'Sub', disableStepNumber: true, description: 'y' }, { title: 'S11', description: 'z' });
  assert.match(chefStepsInstructionsText(many), /\n10\. \*\*S10:\*\* x\n {4}- \*\*Sub:\*\* y\n\n11\. /);
  assert.equal(chefStepsInstructionsText(undefined), '');
});

await check('ChefSteps page: free recipe from __NEXT_DATA__ through the JSON-LD import', async () => {
  const html = nextData(CS_FREE);
  assert.equal(extractJsonLdRecipe(html), null);
  const cs = extractChefStepsRecipe(html);
  assert.equal(cs.recipe.recipeYield, 'Serves 8 to 10 servings');
  let classifierInput = '';
  const { result } = await importFromJsonLd({
    jsonLd: cs, html, pageUrl: 'https://www.chefsteps.com/recipes/flavor-packed-feast-worthy-chuck-roast',
    classify: async (messages) => { classifierInput = messages[1].content; return { category: 'hauptgericht', tags: ['küche:amerikanisch'] }; },
  });
  assert.equal(result.name, 'Herb-Crusted Sous Vide Chuck Roast');
  assert.equal(result.servings, 8);
  assert.equal(result.prepTime, 30);
  assert.equal(result.totalTime, 1140);
  assert.equal(result.photoUrl, 'https://assets-dam.foodthinkers.com/x/chuck-roast__hero-image.jpg');
  assert.equal(result.category, 'hauptgericht');
  assert.deepEqual(result.tags, ['küche:amerikanisch']);
  assert.equal(result.ingredientText.split('\n')[1], '30 g Neutral oil');
  assert.equal(result.recipeText, chefStepsInstructionsText(CS_STEPS));
  assert.ok(!classifierInput.includes('Portionen: unbekannt'));
});

await check('ChefSteps page: yield without portions, no times', async () => {
  const page = { data: { ...CS_FREE.data, makesLabel: 'Makes', makesText: null, activeTime: 0, totalTime: null } };
  const cs = extractChefStepsRecipe(nextData(page));
  assert.equal(cs.recipe.recipeYield, undefined);
  const { result } = await importFromJsonLd({ jsonLd: cs, html: '', pageUrl: 'https://www.chefsteps.com/recipes/x', classify: async () => ({ servings: 6 }) });
  assert.equal(result.servings, 6);
  assert.equal(result.prepTime, null);
  assert.equal(result.totalTime, null);
});

await check('ChefSteps page: Studio Pass / Premium recipes are reported as locked', () => {
  const locked = (data, extra = {}) => extractChefStepsRecipe(nextData({ isContentLimited: true, ...extra, data: { ...CS_FREE.data, ingredients: [], steps: [], ...data } }));
  assert.deepEqual(locked({ title: 'Buttermilk Blini', studio: true, isFree: false }), { locked: { name: 'Buttermilk Blini', access: 'Studio Pass' } });
  assert.deepEqual(locked({ title: 'Crème Fraîche', premium: true, isFree: false }), { locked: { name: 'Crème Fraîche', access: 'Premium' } });
  assert.deepEqual(locked({ title: 'X', isFree: true }), { locked: { name: 'X', access: null } });
  // Free, but no ingredients (not a recipe after all): no claim, the AI reads the page.
  assert.equal(locked({ isFree: true }, { isContentLimited: false }), null);
});

await check('ChefSteps page: other pages are not taken', () => {
  assert.equal(extractChefStepsRecipe('<html><body>no data</body></html>'), null);
  assert.equal(extractChefStepsRecipe('<script id="__NEXT_DATA__" type="application/json">{broken</script>'), null);
  assert.equal(extractChefStepsRecipe(nextData({ data: { ...CS_FREE.data, articleType: 'Article' } })), null);
  assert.equal(extractChefStepsRecipe(nextData({ product: { title: 'Joule' } })), null);
  assert.equal(extractChefStepsRecipe(nextData({ data: { title: 'X', articleType: 'Recipe' } })), null);
});

await check('AI import post-processing', () => {
  const out = finalizeAiImport({ name: 'Pad See Ew Rezept', ingredientText: 'x', servings: '3', tags: ['Küche: Thai'], prepTime: 12.5, totalTime: 'abc' }, undefined, { servings: 4 });
  assert.deepEqual(out, { name: 'Pad See Ew', ingredientText: 'x', recipeText: '', servings: 4, category: null, tags: ['küche:thailändisch'], prepTime: 13, totalTime: null });
  assert.equal(finalizeAiImport({ name: 'S', servings: 6, category: 'sauce_dip' }, 'wok_sauce', { servings: 12 }).servings, 6);
});

// Recipes that need another recipe: maunikagowardhan.co.uk names it in step 1 and links it only in the story.
const SUB_PAGE = `<nav><a href="/recipes/tandoori-chicken/">Tandoori Chicken</a></nav>
  <a href="https://www.example.com/rezepte/frittaten/#recipe">Jump to recipe</a> <a href="/category/chicken/">Chicken</a>
  <a href="https://www.facebook.com/x">Tandoori Chicken</a> <a href="http://127.0.0.1/tandoori">Tandoori Chicken</a>
  <p>Follow my recipe for <a class="x" href="/curry/tandoori-chicken/?a=1&amp;b=2">Tandoori Chicken</a> and cook it.</p>
  <a href="/murgh-do-pyaza/">Murgh do Pyaza</a> <a href="/img.jpg">Tandoori Chicken</a>`;
const SUB_RECIPE = { name: 'Butter Chicken', ingredientText: '1 tbsp butter\n½ cup Tahini sauce (see recipe)', recipeText: '1. Follow my recipe for Tandoori Chicken.' };

await check('sub-recipes: links of the page', () => {
  const links = collectRecipeLinks(SUB_PAGE, PAGE, SUB_RECIPE.recipeText);
  assert.deepEqual(links.map(l => [l.text, l.url, l.named]), [
    ['Tandoori Chicken', 'https://www.example.com/curry/tandoori-chicken/?a=1&b=2', true],
    ['Murgh do Pyaza', 'https://www.example.com/murgh-do-pyaza/', false],
  ]);
  assert.match(links[0].context, /Follow my recipe for \[Tandoori Chicken\] and cook it/);
  assert.deepEqual(linksFromText('Teig: siehe https://www.example.com/teig.\nhttp://localhost/x').map(l => l.url), ['https://www.example.com/teig']);
  const start = Date.now();
  collectRecipeLinks('<a href="x" '.repeat(50000) + '<nav '.repeat(50000), PAGE, 'x');
  collectRecipeLinks('<a href="/some/page">Rezept '.repeat(50000), PAGE, 'x');
  assert.ok(Date.now() - start < 2000, `took ${Date.now() - start} ms`);
});

await check('sub-recipes: AI check only with a hint, link by number, real ingredient line', async () => {
  assert.equal(mayNeedOtherRecipe('1 Zwiebel\n1. Zwiebel schneiden.', [{ named: false }]), false);
  assert.equal(mayNeedOtherRecipe('1 Portion Pizzateig (siehe Grundrezept)'), true);
  assert.equal(mayNeedOtherRecipe('2 cups tahini sauce', [{ named: true }]), true);
  const links = [{ url: 'https://a.example.com/1' }];
  assert.deepEqual(parseDetection({ subRecipes: [
    { name: 'Tandoori Chicken', link: 1, required: true, ingredientLine: null },
    { name: 'Tahini-Sauce', link: 7, required: 'yes', ingredientLine: '½ CUP tahini sauce (see recipe) ' },
    { name: 'tandoori chicken', link: null }, { name: '', link: 1 },
    { name: 'X', link: null, required: false, ingredientLine: 'erfunden' },
  ] }, links, SUB_RECIPE.ingredientText), [
    { name: 'Tandoori Chicken', url: 'https://a.example.com/1', required: true, ingredientLine: null },
    { name: 'Tahini-Sauce', url: null, required: false, ingredientLine: '½ cup Tahini sauce (see recipe)' },
    { name: 'X', url: null, required: false, ingredientLine: null },
  ]);
  assert.deepEqual(parseDetection(null, links), []);
  const never = async () => { throw new Error('called'); };
  assert.deepEqual(await findSubRecipes({ recipe: { name: 'X', ingredientText: '1 Ei', recipeText: '1. Kochen.' }, classify: never }), []);
  assert.deepEqual(await findSubRecipes({ recipe: SUB_RECIPE, classify: never }), []); // a failed check never fails the import
});

await check('linked recipes: note for the prompts', () => {
  assert.equal(linkedRecipesNote(undefined), '');
  assert.equal(linkedRecipesNote([{ name: ' ' }]), '');
  assert.match(linkedRecipesNote([{ name: 'Tandoori Chicken', servings: 4 }, { name: 'Naan' }]), /^VERLINKTE REZEPTE: 4 Portionen „Tandoori Chicken“, „Naan“\n/);
});

await check('units: kitchen rounding of converted amounts', () => {
  const cases = [[454, 450], [908, 910], [514.99, 510], [55.02, 55], [79.21, 80], [198.02, 200], [372.75, 370], [1361, 1350], [7.79, 8], [1.36, 1.4], [240, 240], [0, 0]];
  for (const [x, want] of cases) assert.equal(kitchenRound(x), want, `${x}`);
  assert.deepEqual(aliasUnit('Pfund'), { unit: 'g', factor: 500 }); // German pound, not lb
  assert.deepEqual(aliasUnit('lb'), { unit: 'g', factor: 454 });
  assert.deepEqual(aliasUnit('Tassen'), { unit: 'ml', factor: 240 });
});

await check('units: garlic cloves named once', () => {
  assert.deepEqual(normalizeGarlic({ name: 'Knoblauchzehen', amount: 2, unit: 'Zehen' }), { name: 'Knoblauch', amount: 2, unit: 'Zehen' });
  assert.deepEqual(normalizeGarlic({ name: 'Knoblauchzehe, gehackt', amount: 1, unit: 'Stück' }), { name: 'Knoblauch, gehackt', amount: 1, unit: 'Zehe' });
  assert.deepEqual(normalizeGarlic({ name: 'Knoblauchzehen', amount: 20, unit: 'g' }), { name: 'Knoblauchzehen', amount: 20, unit: 'g' });
  assert.deepEqual(normalizeGarlic({ name: 'Knoblauchöl', amount: 1, unit: 'EL' }), { name: 'Knoblauchöl', amount: 1, unit: 'EL' });
});

await check('units: every saved shopping list in g/ml/Stück/NB', () => {
  assert.deepEqual(normalizeShoppingItem({ name: 'Neutrales Öl', amount: 1, unit: 'EL' }), { name: 'Neutrales Öl', amount: 15, unit: 'ml' }); // wok
  assert.deepEqual(normalizeShoppingItem({ name: 'Neutrales Öl', amount: 1, unit: 'L' }), { name: 'Neutrales Öl', amount: 1000, unit: 'ml' });
  assert.deepEqual(normalizeShoppingItem({ name: 'Thymian frisch', amount: 3, unit: 'Zweige' }), { name: 'Thymian frisch', amount: 3, unit: 'g' });
  assert.deepEqual(normalizeShoppingItem({ name: 'Dill frisch', amount: 10, unit: '' }), { name: 'Dill frisch', amount: 10, unit: 'Stück' });
  assert.deepEqual(normalizeShoppingItem({ name: 'Paprika rot', amount: 1.5, unit: 'Stk' }), { name: 'Paprika rot', amount: 1.5, unit: 'Stück' });
  assert.deepEqual(normalizeShoppingItem({ name: 'Zwiebeln', amount: 160.8, unit: 'g' }), { name: 'Zwiebeln', amount: 160, unit: 'g' });
  assert.deepEqual(normalizeShoppingItem({ name: 'Petersilie', amount: 22.5, unit: 'g' }), { name: 'Petersilie', amount: 22.5, unit: 'g' }); // small: as it is
  assert.deepEqual(normalizeShoppingItem({ name: 'Kardamom', amount: 1.25, unit: 'g' }), { name: 'Kardamom', amount: 1.25, unit: 'g' });
  assert.deepEqual(normalizeShoppingItem({ name: 'Bulgur', amount: 341.25, unit: 'g' }), { name: 'Bulgur', amount: 340, unit: 'g' });
  assert.deepEqual(normalizeShoppingItem({ name: 'Hackfleisch', amount: 454, unit: 'g' }), { name: 'Hackfleisch', amount: 450, unit: 'g' }); // 1 lb
  assert.deepEqual(normalizeShoppingItem({ name: 'Paprikapulver', amount: 39, unit: 'g' }), { name: 'Paprikapulver', amount: 39, unit: 'g' });
  assert.deepEqual(normalizeShoppingItem({ name: 'Rindsuppe', amount: 1, unit: 'l', section: 'Sauce' }), { name: 'Rindsuppe', amount: 1000, unit: 'ml' });
  assert.deepEqual(normalizeShoppingItem({ name: 'Salz', amount: 1, unit: 'NB' }), { name: 'Salz', amount: 1, unit: 'NB' });
  assert.equal(normalizeShoppingList(null), null);
  assert.deepEqual(normalizeShoppingList([{ name: 'Mehl', amount: 0.5, unit: 'kg' }]), [{ name: 'Mehl', amount: 500, unit: 'g' }]);
});

await check('units: shopping outliers fixed from the recipe line (Hühnersuppe)', () => {
  const display = [
    { name: 'Suppenhuhn (ca. 2 kg)', amount: 1, unit: 'Stück' }, { name: 'Suppengrün', amount: 600, unit: 'g' },
    { name: 'Ingwer', amount: 1, unit: 'Stück' }, { name: 'Mehl', amount: 500, unit: 'g' }, { name: 'Mehl', amount: 1, unit: 'NB' },
  ];
  const shopping = [
    { name: 'Suppenhuhn', amount: 22000, unit: 'g' }, { name: 'Suppengrün', amount: 600, unit: 'g' },
    { name: 'Ingwer', amount: 20, unit: 'g' }, { name: 'Mehl', amount: 5000, unit: 'g' },
  ];
  const { shopping: out, fixes } = fixShoppingOutliers(display, shopping);
  assert.deepEqual(out.map(i => i.amount), [2000, 600, 20, 5000]); // Ingwer: no weight; Mehl: one line without weight → left alone
  assert.equal(fixes.length, 1);
  const kg = fixShoppingOutliers([{ name: 'Rindfleisch', amount: 1, unit: 'kg' }], [{ name: 'Rindfleisch', amount: 1000, unit: 'g' }]);
  assert.equal(kg.fixes.length, 0);
  // Stored recipes: a stated amount against the shopping list is a conflict, not a fix (Cottage pie: 1300 ml vs 250 ml Rotwein).
  const stored = fixShoppingOutliers([{ name: 'Rotwein', amount: 1300, unit: 'ml' }, ...display], [{ name: 'Rotwein', amount: 250, unit: 'ml' }, shopping[0]], { onlyWeightInName: true });
  assert.deepEqual(stored.shopping.map(i => i.amount), [250, 2000]);
  assert.equal(stored.conflicts.length, 1);
});

await check('sections: component headings and the answer check', () => {
  const text = '### Knödel\n\n1. Brezeln schneiden.\n\n### Pilzrahmsauce\n\n2. Pilze braten.\n\n## Tipps\n\nWarm halten.';
  assert.deepEqual(componentHeadings(text), ['Knödel', 'Pilzrahmsauce']);
  assert.deepEqual(componentHeadings('### Tag 1\n\n1. A\n\n### Tag 2\n\n2. B\n\n## Vorbereiten & Aufbewahren\nx'), []);
  assert.deepEqual(componentHeadings('1. Ohne Überschriften.'), []);
  const headings = ['Knödel', 'Pilzrahmsauce'];
  const messages = buildSectionMessages({ ingredients: [{ name: 'Zwiebeln', amount: 1, unit: 'Stück' }, { name: 'Schnittlauch', amount: 20, unit: 'g' }], recipeText: text, headings });
  assert.match(messages[1].content, /- Knödel\n- Pilzrahmsauce/);
  assert.match(messages[1].content, /0: 1 Zwiebeln\n1: 20 g Schnittlauch/);
  assert.deepEqual(sectionsFromAnswer({ sections: [{ index: 0, section: 'knödel' }, { index: 1, section: 'Pilzrahmsauce:' }] }, 2, headings), ['Knödel', 'Pilzrahmsauce']);
  assert.equal(sectionsFromAnswer({ sections: [] }, 2, headings), null); // phases, not components
  assert.equal(sectionsFromAnswer({ sections: [{ index: 0, section: 'Knödel' }] }, 2, headings), null); // one left out
  assert.equal(sectionsFromAnswer({ sections: [{ index: 0, section: 'Knödel' }, { index: 1, section: 'Knödel' }] }, 2, headings), null); // one group
  assert.equal(sectionsFromAnswer({ sections: [{ index: 0, section: 'Knödel' }, { index: 1, section: 'Außerdem' }] }, 2, headings), null); // one component + Außerdem
  assert.deepEqual(sectionsFromAnswer({ sections: [{ index: 0, section: 'Knödel' }, { index: 1, section: 'Pilzrahmsauce' }, { index: 2, section: 'außerdem' }] }, 3, headings), ['Knödel', 'Pilzrahmsauce', 'Außerdem']);
  assert.equal(sectionsFromAnswer({ sections: [{ index: 0, section: 'Teig' }, { index: 1, section: 'Knödel' }] }, 2, headings), null); // invented
  assert.equal(sectionsFromAnswer({ sections: [{ index: 5, section: 'Knödel' }, { index: 1, section: 'Pilzrahmsauce' }] }, 2, headings), null);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

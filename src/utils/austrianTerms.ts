/**
 * German → Austrian ingredient names. New recipes are written in Austrian kitchen language
 * (server/recipeStyle.js, AUSTRIAN_TERMS — keep the two lists in step); older ones still say
 * „Sahne“ or „Quark“. The shopping list maps both to one line, shown with the Austrian name.
 * Whole words only (plus the Hähnchen… compounds), so „Sahnejoghurt“ stays as it is.
 */
const W = '(?<!\\p{L})';
const E = '(?!\\p{L})';
const RULES: [RegExp, string][] = ([
  [`saure[nr]? sahne`, 'Sauerrahm'],
  [`schlagsahne`, 'Schlagobers'],
  [`sahne`, 'Schlagobers'],
  [`magerquark`, 'Magertopfen'],
  [`speisequark`, 'Topfen'],
  [`quark`, 'Topfen'],
  [`auberginen?`, 'Melanzani'],
  [`blumenkohl`, 'Karfiol'],
  [`rinderhackfleisch`, 'Rindsfaschiertes'],
  [`schweinehackfleisch`, 'Schweinsfaschiertes'],
  [`hackfleisch`, 'Faschiertes'],
  [`puderzucker`, 'Staubzucker'],
  [`brötchen`, 'Semmeln'],
  [`paniermehl`, 'Semmelbrösel'],
  [`trockenhefe`, 'Trockengerm'],
  [`hefe`, 'Germ'],
  [`aprikosen`, 'Marillen'],
  [`aprikose`, 'Marille'],
  [`pflaumen`, 'Zwetschken'],
  [`pflaume`, 'Zwetschke'],
  [`grüne bohnen`, 'Fisolen'],
  [`meerrettich`, 'Kren'],
  [`feldsalat`, 'Vogerlsalat'],
  [`pfifferlinge?`, 'Eierschwammerl'],
  [`rosenkohl`, 'Kohlsprossen'],
  [`rote bete`, 'Rote Rüben'],
  [`johannisbeeren?`, 'Ribisel'],
  [`weißkohl`, 'Weißkraut'],
  [`rotkohl`, 'Rotkraut'],
  [`möhren`, 'Karotten'],
  [`möhre`, 'Karotte'],
  [`speisestärke`, 'Maisstärke'],
  [`eigelbe?`, 'Dotter'],
  [`eiweiße?`, 'Eiklar'],
  [`pfannkuchen`, 'Palatschinken'],
] as [string, string][]).map(([src, to]) => [new RegExp(`${W}${src}${E}`, 'giu'), to] as [RegExp, string])
  .concat([
    // Hähnchenbrust → Hühnerbrust, Hähnchen → Huhn
    [new RegExp(`${W}hähnchen(?=\\p{L})`, 'giu'), 'Hühner'],
    [new RegExp(`${W}hähnchen${E}`, 'giu'), 'Huhn'],
    // Hähnchenhackfleisch → Hühnerfaschiertes, Putenhackfleisch → Putenfaschiertes
    [new RegExp(`(?<=\\p{L})hackfleisch${E}`, 'gu'), 'faschiertes'],
  ]);

/** „Sahne (32 %)“ → „Schlagobers (32 %)“, „Hähnchenbrustfilet“ → „Hühnerbrustfilet“. */
export function toAustrianName(name: string): string {
  let out = name;
  for (const [re, to] of RULES) out = out.replace(re, to);
  return out;
}

/**
 * Ingredient lines with a "<section>:" line before each subheading group (recipe ingredients may
 * carry `section`), so AI rewrites (chat, protein upgrade) see — and keep — the grouping.
 */
export function withSectionLines(ingredients, formatLine) {
  const lines = [];
  let current = '';
  for (const ing of ingredients) {
    const section = typeof ing.section === 'string' ? ing.section.trim() : '';
    if (section && section !== current) lines.push(`${section}:`);
    current = section;
    lines.push(formatLine(ing));
  }
  return lines;
}

// Plain salt and pepper are assumed at home and kept off shopping lists (they stay in the recipe).
// A name counts when it consists only of these words and qualifiers like "schwarzer … gemahlen"
// or "aus der Mühle"; specialities (Szechuanpfeffer, grüner/rosa Pfeffer, Fleur de Sel,
// Kräutersalz) do not, nor does anything else that merely contains the word ("Pistazien ungesalzen").
const BASIC_SEASONINGS = new Set([
  'salz', 'meersalz', 'speisesalz', 'tafelsalz', 'jodsalz', 'kochsalz', 'koschersalz', 'steinsalz',
  'pfeffer', 'pfefferkörner', 'salt', 'pepper', 'peppercorns',
]);
const SEASONING_QUALIFIERS = new Set([
  'schwarz', 'schwarzer', 'schwarze', 'schwarzes', 'schwarzen', 'weiß', 'weißer', 'weiße', 'weißen', 'weiss', 'weisser', 'weisse',
  'bunt', 'bunter', 'bunte', 'bunten', 'gemahlen', 'gemahlener', 'gemahlene', 'gemahlenes', 'frisch', 'frischer', 'frisches',
  'grob', 'grober', 'grobes', 'grobe', 'fein', 'feiner', 'feines', 'feine', 'ganz', 'ganze', 'ganzer', 'körner',
  'koscher', 'koscheres', 'kosher', 'jodiert', 'jodiertes', 'aus', 'der', 'mühle', 'und', '&', 'nach', 'geschmack', 'belieben',
  'zum', 'würzen', 'etwas', 'optional', 'black', 'white', 'ground', 'freshly', 'fresh', 'sea', 'table', 'coarse', 'and', 'to', 'taste',
]);

/** True for plain salt/pepper names ("Schwarzer Pfeffer, gemahlen", "Salz und Pfeffer", "Meersalz"). */
export function isBasicSeasoning(name) {
  const words = String(name || '').toLowerCase().replace(/[(),;:+/.]/g, ' ').split(/\s+/).filter(Boolean);
  return words.some(w => BASIC_SEASONINGS.has(w))
    && words.every(w => BASIC_SEASONINGS.has(w) || SEASONING_QUALIFIERS.has(w));
}

/**
 * Comparing two versions of a recipe — pure functions without the database, used by the history
 * (server/mealRevisions.js). A version has name, ingredients (JSON), default_servings, recipe_text.
 * Checks: scripts/test-recipe-quantities.js.
 */

export function parseList(json) {
  try {
    const list = JSON.parse(json || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
export const paragraphs = text => String(text || '').split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
const clean = s => String(s ?? '').replace(/\r\n/g, '\n').trim();

// Compared by value: the form writes the keys of an ingredient in another order than an import.
const canonical = json => JSON.stringify(parseList(json)
  .map(i => [clean(i.name), Number(i.amount) || 0, i.amountMax ?? null, clean(i.unit), clean(i.section)]));
export const sameIngredients = (a, b) => canonical(a) === canonical(b);
export const sameContent = (a, b) => clean(a.name) === clean(b.name)
  && Number(a.default_servings) === Number(b.default_servings)
  && clean(a.recipe_text) === clean(b.recipe_text) && sameIngredients(a.ingredients, b.ingredients);

/** Longest-common-subsequence diff of two string arrays → [{ op: ' '|'-'|'+', text }]. */
export function diffLines(a, b) {
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  }
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push({ op: ' ', text: a[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ op: '-', text: a[i++] });
    else out.push({ op: '+', text: b[j++] });
  }
  while (i < n) out.push({ op: '-', text: a[i++] });
  while (j < m) out.push({ op: '+', text: b[j++] });
  return out;
}

const MAX_INGREDIENT_CHANGES = 8;
const number = n => Number(n).toLocaleString('de-DE', { maximumFractionDigits: 2, useGrouping: false });
const amountOf = i => (i.unit === 'NB' || !i.amount ? 'nach Belieben'
  : `${number(i.amount)}${i.amountMax ? `–${number(i.amountMax)}` : ''} ${i.unit || ''}`.trim());

/** Ingredients by name, amounts of repeated ones side by side („60 g + 10 g“). */
function amountsByName(json) {
  const byName = new Map();
  for (const i of parseList(json)) {
    const key = clean(i.name).toLowerCase();
    if (!key) continue;
    const known = byName.get(key);
    if (known) known.amount += ` + ${amountOf(i)}`;
    else byName.set(key, { name: clean(i.name), amount: amountOf(i) });
  }
  return byName;
}

/** What going back from `current` to `version` changes, as short lines for the user. */
export function restoreChanges(current, version) {
  const out = [];
  if (clean(current.name) !== clean(version.name)) out.push(`Name: „${clean(version.name)}“ statt „${clean(current.name)}“`);
  if (Number(current.default_servings) !== Number(version.default_servings) && Number(version.default_servings) > 0) {
    out.push(`Portionen: ${number(current.default_servings)} → ${number(version.default_servings)}`);
  }

  const now = amountsByName(current.ingredients), then = amountsByName(version.ingredients);
  const lines = [];
  for (const [key, { name, amount }] of then) {
    const before = now.get(key);
    if (!before) lines.push(`Dazu: ${name} (${amount})`);
    else if (before.amount !== amount) lines.push(`${name}: ${before.amount} → ${amount}`);
  }
  for (const [key, { name, amount }] of now) if (!then.has(key)) lines.push(`Entfällt: ${name} (${amount})`);
  if (lines.length > MAX_INGREDIENT_CHANGES) {
    const more = lines.length - (MAX_INGREDIENT_CHANGES - 1);
    out.push(...lines.slice(0, MAX_INGREDIENT_CHANGES - 1), `… und ${more} weitere Unterschiede in den Zutaten`);
  } else if (lines.length) out.push(...lines);
  else if (!sameIngredients(current.ingredients, version.ingredients)) out.push('Zutaten anders gereiht oder gruppiert');

  if (clean(current.recipe_text) !== clean(version.recipe_text)) {
    const diff = diffLines(paragraphs(current.recipe_text), paragraphs(version.recipe_text));
    const count = Math.max(diff.filter(d => d.op === '-').length, diff.filter(d => d.op === '+').length);
    out.push(!clean(version.recipe_text) ? 'Ohne Zubereitung'
      : !clean(current.recipe_text) ? 'Mit Zubereitung'
        : `Zubereitung: ${count || 1} ${count > 1 ? 'Absätze' : 'Absatz'} anders`);
  }
  return out;
}

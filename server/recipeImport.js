/**
 * Recipe import without AI calls of its own: reading schema.org JSON-LD and HTML pages, and
 * cleaning what the import endpoints in index.js return (name, servings, photo, times, tags).
 * The JSON-LD path gets its one small-model classifier call injected (`classify`), so
 * scripts/test-recipe-import.js can run everything here without the server.
 */
import { sanitizeLlmInput, validateExternalUrl } from './utils/security.js';
import {
  RECIPE_CATEGORY_DOC, WOK_PORTIONS_RULE, clampWokPortions, importServings, normalizeImportCategory,
  resolveImportCategory, wokSauceHint,
} from './recipeCategories.js';

// ---------------------------------------------------------------------------------------------
// Tags

/** Tag vocabulary of the import prompts. Keep in sync with src/constants/tags.ts (frontend source of truth). */
export const TAG_VOCABULARY = {
  'küche': ['italienisch', 'französisch', 'asiatisch', 'chinesisch', 'mexikanisch', 'indisch', 'griechisch', 'türkisch', 'deutsch', 'österreichisch', 'ungarisch', 'russisch', 'japanisch', 'thailändisch', 'orientalisch', 'mediterran', 'amerikanisch'],
  schwierigkeit: ['leicht', 'mittel', 'anspruchsvoll'],
  'ernährung': ['vegetarisch', 'vegan', 'glutenfrei', 'laktosefrei', 'low-carb', 'high-protein', 'gesund', 'entzündungshemmend', 'entzündungshemmend+'],
  eigenschaft: ['schnell', 'günstig', 'kinderfreundlich', 'meal-prep', 'einfrierbar', 'one-pot', 'haute-cuisine'],
};

export const RECIPE_TAGS_DOC = `Erlaubte Schlüssel und Werte:
  - küche: ${TAG_VOCABULARY['küche'].join(', ')}
  - schwierigkeit: ${TAG_VOCABULARY.schwierigkeit.join(', ')}
  - ernährung: ${TAG_VOCABULARY['ernährung'].join(', ')} (nur wenn zutreffend)
  - eigenschaft: ${TAG_VOCABULARY.eigenschaft.join(', ')} (nur wenn zutreffend)`;

// recipeCuisine values and AI slips → the German adjective of the vocabulary (or a German
// adjective outside it, like "schwedisch"). English words and country names used to become
// tags as they were ("küche:nigerian", "küche:spanien").
const CUISINE_ALIASES = {
  italian: 'italienisch', italy: 'italienisch', italien: 'italienisch',
  french: 'französisch', france: 'französisch', frankreich: 'französisch',
  asian: 'asiatisch', asia: 'asiatisch', asien: 'asiatisch',
  chinese: 'chinesisch', china: 'chinesisch',
  mexican: 'mexikanisch', mexico: 'mexikanisch', mexiko: 'mexikanisch', 'tex-mex': 'mexikanisch', texmex: 'mexikanisch',
  indian: 'indisch', india: 'indisch', indien: 'indisch',
  greek: 'griechisch', greece: 'griechisch', griechenland: 'griechisch',
  turkish: 'türkisch', turkey: 'türkisch', 'türkei': 'türkisch', tuerkei: 'türkisch',
  german: 'deutsch', germany: 'deutsch', deutschland: 'deutsch', deutsche: 'deutsch',
  austrian: 'österreichisch', austria: 'österreichisch', 'österreich': 'österreichisch',
  hungarian: 'ungarisch', hungary: 'ungarisch', ungarn: 'ungarisch',
  russian: 'russisch', russia: 'russisch', russland: 'russisch',
  japanese: 'japanisch', japan: 'japanisch',
  thai: 'thailändisch', thailand: 'thailändisch', thailaendisch: 'thailändisch',
  'middle eastern': 'orientalisch', 'middle east': 'orientalisch', oriental: 'orientalisch', orient: 'orientalisch',
  mediterranean: 'mediterran', mittelmeer: 'mediterran',
  american: 'amerikanisch', america: 'amerikanisch', amerika: 'amerikanisch', usa: 'amerikanisch', us: 'amerikanisch', southern: 'amerikanisch',
  spanish: 'spanisch', spain: 'spanisch', spanien: 'spanisch',
  korean: 'koreanisch', korea: 'koreanisch',
  vietnamese: 'vietnamesisch', vietnam: 'vietnamesisch',
  indonesian: 'indonesisch', indonesia: 'indonesisch', indonesien: 'indonesisch',
  nigerian: 'nigerianisch', nigeria: 'nigerianisch',
  african: 'afrikanisch', africa: 'afrikanisch', afrika: 'afrikanisch',
  ethiopian: 'äthiopisch', ethiopia: 'äthiopisch', 'äthiopien': 'äthiopisch',
  moroccan: 'marokkanisch', morocco: 'marokkanisch', marokko: 'marokkanisch',
  lebanese: 'libanesisch', lebanon: 'libanesisch', libanon: 'libanesisch',
  israeli: 'israelisch', israel: 'israelisch',
  egyptian: 'ägyptisch', egypt: 'ägyptisch', 'ägypten': 'ägyptisch',
  persian: 'persisch', iranian: 'persisch', iran: 'persisch',
  arabic: 'arabisch', arab: 'arabisch',
  swedish: 'schwedisch', sweden: 'schwedisch', schweden: 'schwedisch',
  scandinavian: 'skandinavisch', nordic: 'skandinavisch', skandinavien: 'skandinavisch',
  british: 'britisch', english: 'englisch', england: 'englisch',
  polish: 'polnisch', poland: 'polnisch', polen: 'polnisch',
  portuguese: 'portugiesisch', portugal: 'portugiesisch',
  caribbean: 'karibisch', karibik: 'karibisch',
  european: 'europäisch', europe: 'europäisch', europa: 'europäisch',
  swiss: 'schweizerisch', schweiz: 'schweizerisch',
  peruvian: 'peruanisch', peru: 'peruanisch',
  brazilian: 'brasilianisch', brazil: 'brasilianisch', brasilien: 'brasilianisch',
  filipino: 'philippinisch', philippines: 'philippinisch',
  malaysian: 'malaysisch', malaysia: 'malaysisch',
  cajun: 'amerikanisch', hawaiian: 'hawaiianisch',
};

/**
 * One cuisine word → the tag value ("Italian", "Spanien", "italienische Rezepte" → "italienisch"),
 * or null when it is no recognisable cuisine ("Fusion", "World").
 */
export function normalizeCuisine(value) {
  let v = jsonLdText(value).toLowerCase()
    .replace(/(^|\s)(cuisine|food|recipes?|rezepte?|küche|kueche|style|gerichte?)(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ').trim();
  if (!v) return null;
  if (TAG_VOCABULARY['küche'].includes(v)) return v;
  if (CUISINE_ALIASES[v]) return CUISINE_ALIASES[v];
  if (/sche$/.test(v)) v = v.slice(0, -1); // "italienische" → "italienisch"
  if (TAG_VOCABULARY['küche'].includes(v)) return v;
  if (CUISINE_ALIASES[v]) return CUISINE_ALIASES[v];
  return /^[a-zäöüß-]{3,}isch$/.test(v) ? v : null;
}

/** recipeCuisine of a JSON-LD recipe → küche tags, plus the words that could not be mapped. */
export function cuisineTags(recipeCuisine) {
  const tags = [];
  const unknown = [];
  for (const raw of [].concat(recipeCuisine || [])) {
    if (typeof raw !== 'string') continue;
    for (const part of raw.split(/\s*(?:[,/;|&]|\bund\b|\band\b)\s*/i)) {
      if (!part.trim()) continue;
      const value = normalizeCuisine(part);
      if (value) tags.push(`küche:${value}`);
      else unknown.push(jsonLdText(part).slice(0, 50));
    }
  }
  return { tags: [...new Set(tags)], unknown };
}

const TAG_KEY_ALIASES = { eigenenschaft: 'eigenschaft', eigenschaften: 'eigenschaft', kueche: 'küche', cuisine: 'küche', ernaehrung: 'ernährung' };

/** "Küche: Italian " → "küche:italienisch"; null for anything that is not a "key:value" tag. */
export function normalizeTag(tag) {
  if (typeof tag !== 'string') return null;
  const idx = tag.indexOf(':');
  if (idx <= 0) return null;
  let key = tag.slice(0, idx).trim().toLowerCase();
  key = TAG_KEY_ALIASES[key] || key;
  let value = tag.slice(idx + 1).replace(/\s+/g, ' ').trim().toLowerCase();
  if (key === 'küche') value = normalizeCuisine(value) ?? value;
  if (!/^[\wäöüß-]+$/.test(key) || !value || value.length > 50 || !/^[\wäöüß\-+ ]+$/.test(value)) return null;
  return `${key}:${value}`;
}

/** Normalized, de-duplicated tags (at most `max`); "küche:israelisch / arabisch" becomes two tags. */
export function normalizeTags(tags, max = 30) {
  const out = [];
  const expanded = (Array.isArray(tags) ? tags : []).flatMap(t => {
    const m = typeof t === 'string' && /^\s*(küche|kueche|cuisine)\s*:(.*)$/i.exec(t);
    return m && /[,/;|&]/.test(m[2]) ? m[2].split(/[,/;|&]/).map(v => `küche:${v}`) : [t];
  });
  for (const t of expanded) {
    const tag = normalizeTag(t);
    if (tag && !out.includes(tag)) out.push(tag);
    if (out.length >= max) break;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Text

const NAMED_ENTITIES = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß',
  aacute: 'á', agrave: 'à', acirc: 'â', atilde: 'ã', aring: 'å', aelig: 'æ', ccedil: 'ç',
  eacute: 'é', egrave: 'è', ecirc: 'ê', euml: 'ë', iacute: 'í', igrave: 'ì', icirc: 'î', iuml: 'ï',
  ntilde: 'ñ', oacute: 'ó', ograve: 'ò', ocirc: 'ô', otilde: 'õ', oslash: 'ø', oelig: 'œ',
  uacute: 'ú', ugrave: 'ù', ucirc: 'û', Eacute: 'É', Egrave: 'È', Agrave: 'À', Ccedil: 'Ç',
  frac12: '½', frac14: '¼', frac34: '¾', frac13: '⅓', frac23: '⅔', deg: '°', times: '×', middot: '·',
  ndash: '–', mdash: '—', hellip: '…', bull: '•', lsquo: '‘', rsquo: '’', sbquo: '‚',
  ldquo: '“', rdquo: '”', bdquo: '„', laquo: '«', raquo: '»', acute: '´', prime: '′',
  reg: '®', copy: '©', trade: '™', euro: '€', shy: '', zwnj: '', zwj: '', thinsp: ' ', ensp: ' ', emsp: ' ',
};

/** Decodes numeric and the common named HTML entities in one pass ("&amp;lt;" → "&lt;"). */
export function decodeHtmlEntities(text) {
  return String(text).replace(/&(#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/gi, (match, entity) => {
    if (entity[0] === '#') {
      const code = /^#x/i.test(entity) ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, entity) ? NAMED_ENTITIES[entity] : match;
  });
}

/** HTML fragment → one line of plain text. */
export function htmlToText(html) {
  return decodeHtmlEntities(String(html ?? '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/**
 * A text value from JSON-LD. Some sites encode it twice ("Puffer – einfach &amp;amp; schnell"
 * arrives as "&amp;" after JSON parsing), so entities are decoded up to twice.
 */
export function jsonLdText(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  let text = htmlToText(value);
  if (/&(#\d+|#x[0-9a-f]+|[a-z]+\d*);/i.test(text)) text = htmlToText(text);
  return text;
}

/**
 * Page bytes → text in the page's charset (Content-Type header, else <meta charset>, else UTF-8).
 * Older German sites still serve ISO-8859-1 and lost their umlauts as UTF-8.
 */
export function decodeHtmlBody(buffer, contentType = '') {
  const fromHeader = /charset\s*=\s*["']?([\w:.-]+)/i.exec(String(contentType || ''))?.[1];
  const head = buffer.subarray(0, 4096).toString('latin1');
  const fromMeta = /<meta[^>]+charset\s*=\s*["']?([\w:.-]+)/i.exec(head)?.[1];
  const label = (fromHeader || fromMeta || 'utf-8').toLowerCase();
  try {
    return new TextDecoder(label).decode(buffer);
  } catch {
    return buffer.toString('utf8');
  }
}

// ---------------------------------------------------------------------------------------------
// JSON-LD

const hasType = (node, type) => [].concat(node?.['@type'] || [])
  .some(t => typeof t === 'string' && t.toLowerCase() === type.toLowerCase());

function parseJsonLdBlock(raw) {
  const text = raw.trim().replace(/^<!\[CDATA\[|\]\]>$/g, '').replace(/^<!--|-->$/g, '').trim();
  try { return JSON.parse(text); } catch { /* try again below */ }
  // Raw line breaks and tabs inside strings are invalid JSON but common in hand-written JSON-LD.
  try { return JSON.parse(text.replace(/[\u0000-\u001f]+/g, ' ')); } catch { return null; }
}

/**
 * The first schema.org Recipe of the page's JSON-LD — also with "@type": ["Recipe", …], inside
 * @graph, arrays or mainEntity — and every node seen, to resolve {"@id": …} references (Yoast and
 * Chefkoch put image and author into the @graph and only point at them). Null without a Recipe.
 */
export function extractJsonLdRecipe(html) {
  const regex = /<script[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  const nodes = [];
  let recipe = null;
  const visit = (value, depth) => {
    if (!value || typeof value !== 'object' || depth > 8) return;
    if (Array.isArray(value)) { value.forEach(v => visit(v, depth + 1)); return; }
    nodes.push(value);
    if (!recipe && hasType(value, 'Recipe')) recipe = value;
    visit(value['@graph'], depth + 1);
    visit(value.mainEntity, depth + 1);
    if (value.mainEntityOfPage && typeof value.mainEntityOfPage === 'object') visit(value.mainEntityOfPage, depth + 1);
  };
  let match;
  while ((match = regex.exec(html)) !== null) {
    const data = parseJsonLdBlock(match[1]);
    if (data) visit(data, 0);
  }
  return recipe ? { recipe, nodes } : null;
}

/** {"@id": …} → the node it points at (the value itself when it is no reference). */
function resolveRef(value, nodes) {
  if (value && typeof value === 'object' && !Array.isArray(value) && value['@id']) {
    const hasContent = (node) => Object.keys(node).some(k => k !== '@id' && k !== '@type');
    if (!hasContent(value)) return nodes.find(n => n['@id'] === value['@id'] && hasContent(n)) || value;
  }
  return value;
}

/** Names of the recipe's authors (strings, Person objects or @id references). */
export function jsonLdAuthorNames(author, nodes = []) {
  return [].concat(author || [])
    .map(a => resolveRef(a, nodes))
    .map(a => (typeof a === 'string' ? a : a?.name))
    .map(jsonLdText)
    .filter(Boolean);
}

const letters = (text) => String(text).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');

/** The page's host and the site/publisher names its JSON-LD declares — to spot "| <Site>" in names. */
export function siteNamesOf(pageUrl, nodes = []) {
  const names = [];
  try { names.push(new URL(pageUrl).hostname.replace(/^www\./, '')); } catch { /* no URL */ }
  for (const node of nodes) {
    if ((hasType(node, 'WebSite') || hasType(node, 'Organization')) && typeof node.name === 'string') names.push(node.name);
  }
  return names;
}

const isSiteName = (segment, siteNames) => {
  const seg = letters(segment);
  return seg.length >= 3 && siteNames.some(site => {
    const s = letters(site);
    return s.length >= 3 && (s.includes(seg) || seg.includes(s));
  });
};

/**
 * Recipe name without what the page title adds: entities, the site after " | "
 * ("Frittaten Rezept | Fini´s Feinstes" — but not "Krustenbrot | Sauerteig", which is no
 * site name), Chefkoch's " von <Autor>" and a trailing "Rezept"/"Recipe".
 */
export function cleanRecipeName(raw, authorNames = [], siteNames = []) {
  let name = jsonLdText(raw);
  const parts = name.split(/\s+\|\s+/);
  while (parts.length > 1 && isSiteName(parts[parts.length - 1], siteNames)) parts.pop();
  name = parts.join(' | ').trim();
  for (const author of authorNames) {
    const suffix = ` von ${author}`.toLowerCase();
    if (author && name.toLowerCase().endsWith(suffix) && name.length > suffix.length + 2) {
      name = name.slice(0, -suffix.length).trim();
    }
  }
  const withoutWord = name.replace(/[\s,:–-]+(rezept|recipe)$/i, '').trim();
  if (withoutWord.length >= 3) name = withoutWord;
  return name.slice(0, 500);
}

/** recipeIngredient as plain lines (strings or PropertyValue objects like oetker.at's { value, name }). */
export function jsonLdIngredientLines(recipe) {
  const raw = recipe?.recipeIngredient ?? recipe?.ingredients;
  return [].concat(raw || [])
    .flatMap(item => (typeof item === 'string' ? item.split(/\r?\n/) : [item]))
    .map(item => {
      if (typeof item === 'string') return jsonLdText(item);
      if (item && typeof item === 'object') return [jsonLdText(item.value), jsonLdText(item.name)].filter(Boolean).join(' ');
      return '';
    })
    .filter(Boolean);
}

/**
 * JSON-LD recipeInstructions → numbered steps. Handles plain strings, HowToStep lists and
 * HowToSection groups (steps nested in itemListElement — reading only the top level used to
 * yield nothing but the section title), and strips HTML that some sites put into step texts.
 */
export function jsonLdInstructionsToText(instructions) {
  const root = { name: '', steps: [] };
  const sections = [root];
  const walk = (node, section) => {
    if (!node) return;
    if (typeof node === 'string') { const t = jsonLdText(node); if (t) section.steps.push(t); return; }
    if (Array.isArray(node)) { node.forEach(n => walk(n, section)); return; }
    if (typeof node !== 'object') return;
    if (hasType(node, 'HowToSection') || Array.isArray(node.itemListElement)) {
      const sub = { name: jsonLdText(node.name), steps: [] };
      sections.push(sub);
      walk(node.itemListElement, sub);
      return;
    }
    const t = jsonLdText(node.text || node.name || '');
    if (t) section.steps.push(t);
  };
  walk(instructions, root);
  const used = sections.filter(sec => sec.steps.length > 0);
  let n = 0;
  return used
    .map(sec => (used.length > 1 && sec.name ? `**${sec.name}**\n\n` : '') + sec.steps.map(t => `${++n}. ${t}`).join('\n\n'))
    .join('\n\n');
}

/**
 * Some sites put only ingredient NAMES into JSON-LD ("Zucchini", "Eier") while the amounts are
 * only in the page. When most lines carry no amount, the JSON-LD list is not usable.
 */
export function ingredientsLackAmounts(lines) {
  const hasAmount = (l) => /\d|[½¼¾⅓⅔⅛]|\b(prise|etwas|wenig|nach belieben|nach geschmack|n\.\s?b\.|optional|handvoll|schuss|spritzer|salz|pfeffer|as needed|to taste)\b/i.test(l);
  // Subheading lines ("Für den Teig:") have no amount by nature.
  const ingredientLines = lines.filter(l => !/:\s*$/.test(l.trim()));
  return ingredientLines.length > 0 && ingredientLines.filter(l => !hasAmount(l)).length / ingredientLines.length > 0.5;
}

/**
 * Ingredient groups of a WP Recipe Maker card — `[{ name, count }]` in page order (name '' for an
 * unnamed group). WPRM's JSON-LD lists the ingredients flat; the group names ("Für die Sauce:")
 * only exist in the HTML, so the JSON-LD import re-inserts them when the counts match.
 */
export function extractWprmIngredientGroups(html) {
  const starts = [...html.matchAll(/<div[^>]*class="[^"]*\bwprm-recipe-ingredient-group\b(?!-)[^"]*"[^>]*>/g)].map(m => m.index);
  return starts.map((start, i) => {
    const chunk = html.slice(start, starts[i + 1] ?? html.length);
    const firstItem = chunk.search(/<li[^>]*class="[^"]*\bwprm-recipe-ingredient\b(?!-)/);
    const head = firstItem >= 0 ? chunk.slice(0, firstItem) : chunk;
    const nameMatch = head.match(/<h\d[^>]*class="[^"]*\bwprm-recipe-ingredient-group-name\b[^"]*"[^>]*>([\s\S]*?)<\/h\d>/);
    const name = nameMatch ? htmlToText(nameMatch[1]).slice(0, 80) : '';
    const count = (chunk.match(/<li[^>]*class="[^"]*\bwprm-recipe-ingredient\b(?!-)/g) || []).length;
    return { name, count };
  });
}

/** JSON-LD ingredient lines with the WPRM group names inserted as "<name>:" lines (if they match). */
export function withWprmGroupHeadings(lines, html) {
  const groups = extractWprmIngredientGroups(html);
  if (groups.length < 2 || !groups.some(g => g.name)) return lines;
  if (groups.reduce((sum, g) => sum + g.count, 0) !== lines.length) return lines;
  const out = [];
  let i = 0;
  for (const g of groups) {
    if (g.name) out.push(/:$/.test(g.name) ? g.name : `${g.name}:`);
    out.push(...lines.slice(i, i + g.count));
    i += g.count;
  }
  return out;
}

/**
 * The „Recipe Notes“ of a WP Recipe Maker card as plain lines ("- …"), '' if there are none.
 * WPRM keeps them out of the JSON-LD, while the ingredient lines still point to them („Note 2“).
 */
export function extractWprmNotes(html) {
  const start = html.search(/<div[^>]*class="[^"]*\bwprm-recipe-notes\b(?!-)[^"]*"[^>]*>/);
  if (start < 0) return '';
  const tags = /<\/?div\b[^>]*>/gi;
  tags.lastIndex = start;
  let depth = 0;
  let end = -1;
  for (let m = tags.exec(html); m; m = tags.exec(html)) {
    depth += m[0][1] === '/' ? -1 : 1;
    if (depth === 0) { end = m.index; break; }
  }
  if (end < 0) return '';
  const text = decodeHtmlEntities(html.slice(start, end)
    .replace(/<(?:p|br|li|div|h\d)\b[^>]*>|<span[^>]*display:\s*block[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' '));
  return text.split('\n')
    .map(line => line.replace(/\s+/g, ' ').trim())
    // Numbered like steps ("3.Lemon zest"), which the clean-up must not take for steps.
    .map(line => line.replace(/^\d{1,2}\s*[.)]\s*/, ''))
    .filter(line => /\p{L}{2}/u.test(line))
    .map(line => `- ${line}`)
    .join('\n')
    .slice(0, 5000);
}

/** The steps, followed by the source's notes under „## Hinweise der Quelle“ when it has some. */
export function withSourceNotes(steps, html) {
  const notes = html ? extractWprmNotes(html) : '';
  return notes ? `${steps}\n\n## Hinweise der Quelle\n\n${notes}` : steps;
}

// ---------------------------------------------------------------------------------------------
// ChefSteps (Next.js page data)

// ChefSteps builds its recipe pages in the browser: the HTML has neither the ingredients nor
// JSON-LD, only the page data in __NEXT_DATA__ (metric amounts, steps as HTML with [f 129]-style
// markup). Studio Pass / Premium recipes arrive without ingredients and steps
// (isContentLimited) — ChefSteps only sends them to logged-in subscribers.

const NEXT_DATA_RE = /<script[^>]*\bid\s*=\s*["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i;

const CHEFSTEPS_UNITS = {
  grams: 'g', gram: 'g', g: 'g', kilograms: 'kg', kilogram: 'kg', kg: 'kg',
  milliliters: 'ml', milliliter: 'ml', ml: 'ml', liters: 'l', liter: 'l', l: 'l', each: '', ea: '',
};

const formatAmount = (n) => String(Math.round(n * 100) / 100);

/**
 * ChefSteps' inline markup → text: [f 129] → "54 °C / 129 °F", [c 54] → "54 °C", [ea 3] → "3",
 * [g 100] → "100 g", [link <url> homemade] → "homemade"; {activity:<id>} embeds are dropped.
 */
export function chefStepsMarkupToText(text) {
  return String(text ?? '')
    .replace(/\[link\s+\S+(?:\s+([^\]]*))?\]/gi, (_, label) => (label || '').trim())
    .replace(/\[([a-z]+)\s+(-?\d+(?:[.,]\d+)?)\]/gi, (_, unit, value) => {
      const n = parseFloat(value.replace(',', '.'));
      switch (unit.toLowerCase()) {
        case 'f': return `${Math.round((n - 32) * 5 / 9)} °C / ${formatAmount(n)} °F`;
        case 'c': return `${formatAmount(n)} °C`;
        case 'ea': return formatAmount(n);
        default: return `${formatAmount(n)} ${unit}`;
      }
    })
    .replace(/\{activity:[^}]*\}/g, '');
}

/**
 * A ChefSteps HTML text → paragraphs of plain text, <b> kept as **bold**. Lines inside one
 * paragraph (the doneness guide: "[f 129]: Medium-rare\n[f 133]: …") are joined with "; ".
 */
export function chefStepsParagraphs(html) {
  const text = chefStepsMarkupToText(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>\s*<p\b[^>]*>/gi, '\n\n')
    .replace(/<li\b[^>]*>/gi, '\n')
    .replace(/<(b|strong)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, _tag, inner) => {
      const [, lead, core, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner);
      return core && !core.includes('\n') ? `${lead}**${core}**${trail}` : inner;
    })
    // Inline tags go without a trace ("like <a>this one</a>." must not become "this one ."),
    // block tags separate words.
    .replace(/<\/?(?:a|i|em|u|span|sup|sub|small|mark|code)\b[^>]*>/gi, '')
    .replace(/<[^>]+>/g, ' ');
  return decodeHtmlEntities(text)
    .split(/\n\s*\n/)
    .map(paragraph => paragraph.split('\n')
      .map(line => line.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .reduce((joined, line, i, lines) => {
        if (!joined) return line;
        // A sentence end or an all-bold heading line ("**Okay, got buying tips?**") runs on.
        const previous = lines[i - 1];
        const runsOn = /[.!?:;,]$/.test(previous.replace(/\*\*$/, '')) || /^\*\*[^*]+\*\*$/.test(previous);
        return `${joined}${runsOn ? ' ' : '; '}${line}`;
      }, ''))
    .filter(Boolean);
}

/** One ChefSteps ingredient → "30 g Neutral oil", "1 Garlic clove(s), lightly crushed", "Kosher salt, as needed". */
export function chefStepsIngredientLine(item) {
  if (!item || typeof item !== 'object') return '';
  const name = jsonLdText(chefStepsMarkupToText(item.name));
  if (!name) return '';
  const preparation = jsonLdText(chefStepsMarkupToText(item.preparation));
  const unit = String(item.metricUnit ?? '').trim().toLowerCase();
  const amount = parseFloat(String(item.metricAmount ?? '').replace(',', '.'));
  const asNeeded = unit === 'as needed' || unit === 'a/n' || !(amount > 0);
  let line = name;
  if (!asNeeded) {
    const shortUnit = Object.prototype.hasOwnProperty.call(CHEFSTEPS_UNITS, unit) ? CHEFSTEPS_UNITS[unit] : unit;
    line = `${formatAmount(amount)}${shortUnit ? ` ${shortUnit}` : ''} ${name}`;
  }
  if (preparation) line += preparation.startsWith('(') ? ` ${preparation}` : `, ${preparation}`;
  if (asNeeded) line += ', as needed';
  return line;
}

/**
 * ChefSteps steps → recipe text in the app's format: the numbered steps — numbered like ChefSteps
 * does, so its "see Step 5" stays right — with unnumbered sub-steps as bullets under their step,
 * then "## Vorab" (Before we begin), "## Tipps", "## Vorbereiten & Aufbewahren" and
 * "## Weitere Hinweise" (variations after the last step). Embeds without text are dropped.
 */
export function chefStepsInstructionsText(steps) {
  const entries = [].concat(steps || [])
    .filter(step => step && typeof step === 'object')
    .map(step => {
      const paragraphs = chefStepsParagraphs(step.description);
      const tip = chefStepsParagraphs(step.tip);
      if (tip.length > 0) paragraphs.push(`Tipp: ${tip.join(' ')}`);
      const role = String(step.role || '').toLowerCase();
      const kind = role || (step.isTip ? 'tip' : step.disableStepNumber ? 'unnumbered' : 'numbered');
      return { title: jsonLdText(chefStepsMarkupToText(step.title)), paragraphs, kind };
    })
    .filter(entry => entry.paragraphs.length > 0);

  const lead = (title) => (!title ? '' : /[.!?:]$/.test(title) ? `**${title}** ` : `**${title}:** `);
  const firstNumbered = entries.findIndex(e => e.kind === 'numbered');
  const lastNumbered = entries.findLastIndex(e => e.kind === 'numbered');
  const numbered = [];
  const before = [];
  const tips = [];
  const makeAhead = [];
  const extras = [];
  entries.forEach((entry, i) => {
    const text = entry.paragraphs.join(' ');
    if (entry.kind === 'numbered') numbered.push({ line: `${numbered.length + 1}. ${lead(entry.title)}${text}`, subs: [] });
    else if (entry.kind === 'beforewebegin') before.push(...entry.paragraphs);
    else if (entry.kind === 'makeaheadandstorage') makeAhead.push(...entry.paragraphs);
    else if (entry.kind === 'tip') tips.push(`- ${lead(entry.title)}${text}`);
    else if (entry.kind === 'unnumbered' && i > firstNumbered && i < lastNumbered) numbered[numbered.length - 1].subs.push(`${lead(entry.title)}${text}`);
    else if (entry.kind === 'unnumbered' && i < firstNumbered) before.push(`${lead(entry.title)}${entry.paragraphs.join('\n\n')}`);
    else extras.push(`- ${lead(entry.title)}${text}`);
  });

  const blocks = numbered.map(({ line, subs }) => {
    // Nested bullets need the indent of the step's text ("10. " → 4 spaces).
    const indent = ' '.repeat(line.indexOf(' ') + 1);
    return [line, ...subs.map(s => `${indent}- ${s}`)].join('\n');
  });
  const section = (heading, parts, separator) => {
    if (parts.length > 0) blocks.push(`## ${heading}\n\n${parts.join(separator)}`);
  };
  section('Vorab', before, '\n\n');
  section('Tipps', tips, '\n');
  section('Vorbereiten & Aufbewahren', makeAhead, '\n\n');
  section('Weitere Hinweise', extras, '\n');
  return blocks.join('\n\n');
}

/**
 * The recipe of a ChefSteps page from its __NEXT_DATA__, in the shape importFromJsonLd takes
 * ({ recipe, nodes, instructionsText }); `{ locked: { name, access } }` for a Studio Pass /
 * Premium recipe the page came without; null for any other page.
 */
export function extractChefStepsRecipe(html) {
  const match = NEXT_DATA_RE.exec(html);
  if (!match) return null;
  let pageProps;
  try { pageProps = JSON.parse(match[1])?.props?.pageProps; } catch { return null; }
  const data = pageProps?.data;
  if (!data || typeof data !== 'object' || data.articleType !== 'Recipe'
    || typeof data.title !== 'string' || !Array.isArray(data.ingredients)) return null;

  const name = jsonLdText(data.title);
  const ingredientLines = data.ingredients.map(chefStepsIngredientLine).filter(Boolean);
  if (ingredientLines.length === 0) {
    const limited = pageProps.isContentLimited === true || data.studio === true || data.premium === true || data.isFree === false;
    return limited ? { locked: { name, access: data.studio ? 'Studio Pass' : data.premium ? 'Premium' : null } } : null;
  }

  const minutes = (value) => (Number(value) > 0 ? String(Number(value)) : undefined);
  const recipe = {
    '@type': 'Recipe',
    name,
    author: typeof data.author?.name === 'string' ? { '@type': 'Person', name: data.author.name } : undefined,
    image: typeof data.heroImage === 'string' ? data.heroImage : undefined,
    recipeIngredient: ingredientLines,
    // "Serves" + "2 to 4 servings"; "About 20 cookies" is left to the classifier.
    recipeYield: typeof data.makesText === 'string' && data.makesText.trim()
      ? [data.makesLabel, data.makesText].filter(v => typeof v === 'string' && v.trim()).join(' ')
      : undefined,
    prepTime: minutes(data.activeTime),
    totalTime: minutes(data.totalTime),
  };
  return { recipe, nodes: [recipe], instructionsText: chefStepsInstructionsText(data.steps), source: 'ChefSteps page data' };
}

// ---------------------------------------------------------------------------------------------
// Servings, times, photo

// A yield is only taken as servings when it counts portions/persons/pieces or is a bare number —
// "Makes about 9 cups" or "1 Blech" are amounts, not servings (the classifier estimates those).
const PORTION_WORDS = /(^|[^a-zäöü])(portion(en|s)?|person(en|s)?|pers\.?|serves?|servings?|people|stück|stk\.?|pieces?|personas|porciones|porzioni|persone)(?![a-zäöü])/i;

/**
 * Servings from recipeYield ("Serves 4", "4-6 Portionen", ["4", "4 Personen"], 4,
 * { value: 4 }) — the lower bound of a range — or null when no entry names a portion count.
 */
export function parseYieldServings(recipeYield) {
  for (const entry of [].concat(recipeYield ?? [])) {
    let n = null;
    if (typeof entry === 'number') n = entry;
    else if (entry && typeof entry === 'object') n = Number(entry.value ?? entry.minValue);
    else if (typeof entry === 'string') {
      const text = jsonLdText(entry);
      const number = /\d+(?:[.,]\d+)?/.exec(text);
      if (number && (/^\d+(?:[.,]\d+)?$/.test(text) || PORTION_WORDS.test(text))) n = parseFloat(number[0].replace(',', '.'));
    }
    if (Number.isFinite(n) && n >= 1 && n <= 100) return Math.round(n);
  }
  return null;
}

/** recipeYield as one line of text for the classifier ("Makes about 9 cups"). */
export function yieldText(recipeYield) {
  return [].concat(recipeYield ?? [])
    .map(v => (typeof v === 'object' && v ? `${v.value ?? ''} ${v.unitText ?? ''}` : String(v)))
    .map(jsonLdText).filter(Boolean).join(' / ').slice(0, 200);
}

export const MAX_RECIPE_MINUTES = 7 * 24 * 60;

/** Minutes as a whole number in 1 … 7 days, else null. */
export function clampMinutes(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0.5 ? Math.min(MAX_RECIPE_MINUTES, Math.round(n)) : null;
}

/**
 * ISO 8601 duration → minutes: "PT1H30M", "P0DT0H20M", "P1DT2H" (overnight dough),
 * "P0Y0M0DT0H35M0.000S", "PT1.5H". Also "30" / "30 Minuten". Null when unreadable or zero.
 */
export function parseIsoDurationMinutes(value) {
  if (value == null || value === '') return null;
  const text = String(value).trim();
  const plain = /^(\d+(?:[.,]\d+)?)\s*(min|minuten|minutes|mins)?\.?$/i.exec(text);
  if (plain) return clampMinutes(parseFloat(plain[1].replace(',', '.')));
  const m = /^P(?:\d+(?:[.,]\d+)?Y)?(?:\d+(?:[.,]\d+)?M)?(?:(\d+(?:[.,]\d+)?)W)?(?:(\d+(?:[.,]\d+)?)D)?(?:T(?:(\d+(?:[.,]\d+)?)H)?(?:(\d+(?:[.,]\d+)?)M)?(?:(\d+(?:[.,]\d+)?)S)?)?$/i.exec(text);
  if (!m) return null;
  const num = (x) => (x ? parseFloat(x.replace(',', '.')) : 0);
  return clampMinutes(num(m[1]) * 7 * 1440 + num(m[2]) * 1440 + num(m[3]) * 60 + num(m[4]) + num(m[5]) / 60);
}

/** Active and total minutes of a JSON-LD recipe; without totalTime the total is prep + cook. */
export function jsonLdTimes(recipe) {
  const prep = parseIsoDurationMinutes(recipe?.prepTime);
  const cook = parseIsoDurationMinutes(recipe?.cookTime);
  const total = parseIsoDurationMinutes(recipe?.totalTime) ?? (prep || cook ? clampMinutes((prep || 0) + (cook || 0)) : null);
  return { prepTime: prep, totalTime: total };
}

/** Absolute, fetchable (external http/https) URL, resolved against the page; null otherwise. */
export function resolvePhotoUrl(url, baseUrl) {
  if (typeof url !== 'string' || !url.trim()) return null;
  try {
    const absolute = new URL(decodeHtmlEntities(url.trim()), baseUrl).toString();
    validateExternalUrl(absolute);
    return absolute;
  } catch {
    return null;
  }
}

const dimension = (v) => {
  const n = typeof v === 'object' && v ? Number(v.value) : parseFloat(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

// Width of an image judging by its URL: WordPress sizes ("-225x225.jpg") or ?width=1280.
const urlWidth = (url) => {
  const wp = /-(\d{2,4})x(\d{2,4})\.[a-z]{3,4}(?:$|[?#])/i.exec(url);
  if (wp) return Number(wp[1]);
  const query = /[?&](?:w|width)=(\d{2,4})(?:&|$)/i.exec(url);
  return query ? Number(query[1]) : null;
};

/**
 * Best photo of a JSON-LD image property: a URL string, an ImageObject (url/contentUrl), an
 * {"@id"} reference into the graph, or a list of these. WordPress lists the smallest crop first
 * ("…-225x225.jpg"), so the widest image wins; a URL without size counts as the original.
 */
export function pickJsonLdImage(image, nodes, baseUrl) {
  const candidates = [];
  const add = (value, depth) => {
    if (!value || depth > 4) return;
    if (typeof value === 'string') { candidates.push({ url: value, width: null }); return; }
    if (Array.isArray(value)) { value.forEach(v => add(v, depth + 1)); return; }
    if (typeof value !== 'object') return;
    const url = [value.url, value.contentUrl].find(u => typeof u === 'string' && u.trim());
    if (url) { candidates.push({ url, width: dimension(value.width) ?? dimension(value.height) }); return; }
    const ref = resolveRef(value, nodes);
    if (ref !== value) add(ref, depth + 1);
  };
  add(image, 0);
  const scored = candidates
    .map((c, i) => ({ url: resolvePhotoUrl(c.url, baseUrl), score: c.width ?? urlWidth(c.url) ?? 5000, i }))
    .filter(c => c.url)
    .sort((a, b) => b.score - a.score || a.i - b.i);
  return scored[0]?.url ?? null;
}

/** og:image / twitter:image of the page — the fallback when JSON-LD has no usable photo. */
export function metaImageUrl(html, baseUrl) {
  const head = html.slice(0, 200000);
  for (const wanted of ['og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image']) {
    for (const [tag] of head.matchAll(/<meta\b[^>]*>/gi)) {
      const attr = (name) => new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
      const key = attr('property') || attr('name');
      const keyValue = key && (key[2] ?? key[3] ?? key[4]);
      if (!keyValue || keyValue.toLowerCase() !== wanted) continue;
      const content = attr('content');
      const url = resolvePhotoUrl(content && (content[2] ?? content[3] ?? content[4]), baseUrl);
      if (url) return url;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// HTML for the AI fallback

/** Attributes worth keeping for recipe extraction: images (also lazy-loaded), meta (og:image), microdata. */
const KEEP_HTML_ATTRIBUTES = new Set(['src', 'data-src', 'data-lazy-src', 'alt', 'content', 'property', 'name', 'itemprop', 'datetime']);

/**
 * Strip HTML boilerplate (scripts, styles, SVGs, nav, footer, etc.) and attribute noise (class
 * names, data-*, inline styles) to reduce page size before sending to the AI for recipe
 * extraction — otherwise long class names pushed the recipe itself past the input limit.
 */
export function stripHtmlBoilerplate(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<svg[\s\S]*?<\/svg>/gi, '')
    .replace(/<nav[\s\S]*?<\/nav>/gi, '')
    .replace(/<footer[\s\S]*?<\/footer>/gi, '')
    // Site header (not h1-h6)
    .replace(/<header[\s\S]*?<\/header>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    // Keep only useful attributes. An unquoted value must not start with a quote: otherwise
    // `a="x y"` also parses as `a="x` + attribute `y"`, and a tag that does not close cleanly
    // (stray "/") backtracks through 2^n readings — 20 attributes took 133 ms, 30 about 2 min,
    // blocking the whole server.
    .replace(/<([a-zA-Z][\w-]*)((?:\s+[^\s=>\/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>"'][^\s>]*))?)*)\s*(\/?)>/g, (_, tag, attrs, slash) => {
      const kept = [];
      attrs.replace(/([^\s=>\/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>"'][^\s>]*))?/g, (m, name, value) => {
        if (value && KEEP_HTML_ATTRIBUTES.has(name.toLowerCase())) kept.push(`${name}=${value}`);
        return m;
      });
      return `<${tag}${kept.length ? ` ${kept.join(' ')}` : ''}${slash ? ' /' : ''}>`;
    })
    .replace(/<(div|span)>\s*<\/\1>/g, '')
    .replace(/\s{2,}/g, ' ');
}

// ---------------------------------------------------------------------------------------------
// Category + tags (+ servings) of a JSON-LD recipe

// recipeCategory words of recipe sites → app category. Sauce pages map to sauce_dip here;
// whether it is really a wok sauce is the classifier's call.
const SOURCE_CATEGORY_MAP = {
  hauptgericht: 'hauptgericht', hauptgerichte: 'hauptgericht', hauptspeise: 'hauptgericht', hauptspeisen: 'hauptgericht', hauptgang: 'hauptgericht',
  main: 'hauptgericht', 'main course': 'hauptgericht', 'main courses': 'hauptgericht', 'main dish': 'hauptgericht', 'main dishes': 'hauptgericht',
  mittagessen: 'hauptgericht', abendessen: 'hauptgericht', dinner: 'hauptgericht', lunch: 'hauptgericht',
  beilage: 'beilage', beilagen: 'beilage', side: 'beilage', sides: 'beilage', 'side dish': 'beilage', 'side dishes': 'beilage',
  vorspeise: 'vorspeise', vorspeisen: 'vorspeise', starter: 'vorspeise', starters: 'vorspeise', appetizer: 'vorspeise', appetizers: 'vorspeise', fingerfood: 'vorspeise',
  suppe: 'suppe', suppen: 'suppe', soup: 'suppe', soups: 'suppe', eintopf: 'suppe', 'eintöpfe': 'suppe', stew: 'suppe',
  salat: 'salat', salate: 'salat', salad: 'salat', salads: 'salat',
  dessert: 'dessert', desserts: 'dessert', nachspeise: 'dessert', nachspeisen: 'dessert', nachtisch: 'dessert',
  snack: 'snack', snacks: 'snack',
  'frühstück': 'fruehstueck', breakfast: 'fruehstueck', brunch: 'fruehstueck',
  'getränk': 'getraenk', 'getränke': 'getraenk', drink: 'getraenk', drinks: 'getraenk', beverage: 'getraenk', beverages: 'getraenk',
  brot: 'brot_gebaeck', bread: 'brot_gebaeck', breads: 'brot_gebaeck', 'brötchen': 'brot_gebaeck',
  sauce: 'sauce_dip', sauces: 'sauce_dip', 'soße': 'sauce_dip', 'soßen': 'sauce_dip', dip: 'sauce_dip', dips: 'sauce_dip',
  'dipping sauce': 'sauce_dip', 'dipping sauces': 'sauce_dip', condiment: 'sauce_dip', condiments: 'sauce_dip',
  dressing: 'sauce_dip', dressings: 'sauce_dip',
};

/**
 * Servings of a recipe that makes a whole (cake, jam, Lebkuchen): pieces or usual portions, so the
 * nutrition per serving stays a portion. Used by the classifier and the AI import prompts.
 */
export const WHOLE_RECIPE_SERVINGS_RULE = 'Ergibt das Rezept ein Ganzes oder einen Vorrat (Kuchen, Brot, Gebäck, Marmelade, Aufstrich, Sirup, Sauce oder Gewürzmischung auf Vorrat), zählen die Stücke oder üblichen Portionen (Kuchen ca. 12 Stück, Lebkuchen nach Stückzahl, ein Glas Marmelade ca. 20 Portionen à 20 g, Clotted Cream ca. 8 Portionen à 30 g) – nie 1, außer es ist wirklich eine einzige Portion.';

/** Prompt of the small classifier for a JSON-LD recipe: category, tags, wok portions and — if the yield had none — servings. */
export function buildClassifierMessages({
  name, ingredientText, keywords = '', sourceCategories = [], knownCategory = null, tags = [],
  unknownCuisines = [], yieldInfo = '', servingsUnknown = false, existingTagsList = [], wantsWokSauce = false,
}) {
  const categoryContext = knownCategory
    ? `\n\nKategorie steht bereits fest: ${knownCategory}`
    : sourceCategories.length > 0 ? `\n\nDie Quelle nennt es: ${sourceCategories.join(', ')}` : '';
  const system = `Du klassifizierst Rezepte. Antworte NUR mit JSON: { "category": string | null, "tags": string[], "wokPortions": number | null, "servings": number | null }.

- "category" ist einer der folgenden Werte, falls unklar null.
  ${RECIPE_CATEGORY_DOC}
- "wokPortions": ${WOK_PORTIONS_RULE} Bei jeder anderen Kategorie null.
- "servings": Nur wenn unten „Portionen: unbekannt“ steht: realistische Anzahl Portionen, die die GESAMTE Zutatenmenge ergibt (ganze Zahl). Nutze die Ertragsangabe der Quelle, falls vorhanden (z.B. Granola „Makes about 9 cups“ → 18 Portionen à ½ Cup; „1 Blech“ Kuchen → 12–16 Stücke), sonst die Zutatenmengen. ${WHOLE_RECIPE_SERVINGS_RULE} Ansonsten null.
- "tags" ist ein Array von "schlüssel:wert" Tags. Bevorzuge bereits existierende Tags des Benutzers. Werte auf Deutsch und klein geschrieben, Küchen als Adjektiv (z.B. "küche:spanisch", nicht "küche:spanien" oder "küche:spanish").
${RECIPE_TAGS_DOC}
- Verwende nur Tags die eindeutig auf das Rezept zutreffen.${wantsWokSauce ? `\n\n${wokSauceHint('wokPortions')}` : ''}${existingTagsList.length > 0 ? `

Bereits existierende Tags des Benutzers (bevorzugt diese verwenden):
${existingTagsList.join(', ')}` : ''}`;
  const user = `Name: ${name}\n\nZutaten:\n${ingredientText}`
    + (keywords ? `\n\nKeywords der Seite: ${keywords}` : '')
    + categoryContext
    + (tags.length > 0 ? `\n\nBereits erkannte Tags: ${tags.join(', ')}` : '')
    + (unknownCuisines.length > 0 ? `\n\nKüche laut Quelle: ${unknownCuisines.join(', ')}` : '')
    + (servingsUnknown ? `\n\nPortionen: unbekannt${yieldInfo ? ` (Ertragsangabe der Quelle: ${yieldInfo})` : ''}` : '');
  return [
    { role: 'system', content: system },
    { role: 'user', content: sanitizeLlmInput(user, 8000) },
  ];
}

/**
 * Import result of a page's JSON-LD recipe, or `{ fallback }` when its ingredients are unusable
 * (missing, or names without amounts) and the AI has to read the page. `classify(messages)`
 * returns the classifier's parsed JSON; it may throw — the import then goes on without it.
 */
export async function importFromJsonLd({ jsonLd, html, pageUrl, existingTagsList = [], wantsWokSauce = false, classify }) {
  const { recipe, nodes } = jsonLd;
  const name = cleanRecipeName(recipe.name, jsonLdAuthorNames(recipe.author, nodes), siteNamesOf(pageUrl, nodes));
  // Subheadings ("Für die Sauce:") from the WPRM card, so parse-ingredients can group them.
  const ingredientText = withWprmGroupHeadings(jsonLdIngredientLines(recipe), html).join('\n').slice(0, 10000);
  if (!ingredientText) return { fallback: 'JSON-LD found but no ingredients' };
  if (ingredientsLackAmounts(ingredientText.split('\n'))) return { fallback: 'JSON-LD ingredients have no amounts' };

  // Sources read from page data (ChefSteps) bring their steps already formatted.
  // The notes of a WPRM card, which the JSON-LD leaves out: the clean-up works them in.
  const recipeText = withSourceNotes(jsonLd.instructionsText ?? jsonLdInstructionsToText(recipe.recipeInstructions), html).slice(0, 20000);
  let servings = parseYieldServings(recipe.recipeYield);
  const photoUrl = pickJsonLdImage(recipe.image, nodes, pageUrl) ?? metaImageUrl(html, pageUrl);
  const { prepTime, totalTime } = jsonLdTimes(recipe);

  let category = null;
  const sourceCategories = [].concat(recipe.recipeCategory || [])
    .map(jsonLdText).filter(Boolean).map(c => c.slice(0, 100));
  for (const c of sourceCategories.map(c => c.toLowerCase())) {
    const direct = normalizeImportCategory(c);
    if (direct) { category = direct; break; }
    if (SOURCE_CATEGORY_MAP[c]) { category = SOURCE_CATEGORY_MAP[c]; break; }
  }

  const cuisine = cuisineTags(recipe.recipeCuisine);
  let tags = cuisine.tags;

  // The small model fills what the JSON-LD lacks: category, tags, servings — and decides
  // whether a sauce_dip is really a wok sauce. Much cheaper than the full HTML-parsing call.
  let wokPortions = null;
  // "1 Portion" for a cake, a jar of jam or a tray of Lebkuchen is how many sites (Chefkoch)
  // fill in the field: a yield of 1 is checked by the classifier like a missing one.
  const servingsUnknown = servings == null || servings === 1;
  if (!category || category === 'sauce_dip' || tags.length < 2 || wantsWokSauce || servingsUnknown) {
    try {
      const keywords = typeof recipe.keywords === 'string'
        ? jsonLdText(recipe.keywords)
        : Array.isArray(recipe.keywords) ? recipe.keywords.map(jsonLdText).join(', ') : '';
      // A category from the source is final — except sauce_dip, which the classifier may
      // narrow to wok_sauce; for that it only gets the source's own words.
      const knownCategory = !wantsWokSauce && category && category !== 'sauce_dip' ? category : null;
      const result = await classify(buildClassifierMessages({
        name, ingredientText, keywords, sourceCategories, knownCategory, tags,
        unknownCuisines: cuisine.unknown, servingsUnknown,
        yieldInfo: servings === 1 ? `${yieldText(recipe.recipeYield) || '1'} – prüfen: ergibt die Zutatenmenge wirklich nur eine Portion?` : yieldText(recipe.recipeYield),
        existingTagsList, wantsWokSauce,
      }));
      const aiCategory = normalizeImportCategory(result?.category);
      if (!category && aiCategory) category = aiCategory;
      else if (category === 'sauce_dip' && aiCategory === 'wok_sauce') category = 'wok_sauce';
      wokPortions = clampWokPortions(result?.wokPortions);
      if (servingsUnknown) {
        const s = Math.round(Number(result?.servings));
        if (s >= 1 && s <= 100) servings = s;
      }
      if (Array.isArray(result?.tags)) tags = [...tags, ...result.tags];
    } catch (err) {
      console.warn('Tag fallback AI call failed:', err.message);
    }
  }

  if (wantsWokSauce) category = 'wok_sauce';
  servings = servings ?? 2;
  // A wok sauce's servings are wok portions — the page's yield counts dip/topping servings.
  if (category === 'wok_sauce') servings = wokPortions ?? servings;

  return { result: { name, ingredientText, recipeText, servings, photoUrl, category, tags: normalizeTags(tags), prepTime, totalTime } };
}

// ---------------------------------------------------------------------------------------------
// Shared post-processing of the AI imports (page, text, photo, generated)

/**
 * The parsed AI answer of an import → the response fields. `servings` overrides the AI's
 * count (structured JSON-LD yield), except for a wok sauce, whose servings are wok portions;
 * `siteNames` (page imports) lets " | <Site>" be cut from the name.
 */
export function finalizeAiImport(parsed, categoryHint, { servings: knownServings = null, siteNames = [] } = {}) {
  const category = resolveImportCategory(parsed.category, categoryHint);
  const servings = category === 'wok_sauce'
    ? importServings(category, parsed.servings)
    : knownServings ?? importServings(category, parsed.servings);
  return {
    name: cleanRecipeName(String(parsed.name || ''), [], siteNames),
    ingredientText: String(parsed.ingredientText || '').slice(0, 10000),
    recipeText: String(parsed.recipeText || '').slice(0, 20000),
    servings,
    category,
    tags: normalizeTags(parsed.tags),
    prepTime: clampMinutes(parsed.prepTime),
    totalTime: clampMinutes(parsed.totalTime),
  };
}

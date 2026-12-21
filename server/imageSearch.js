/**
 * 🔍 Bildersuche im Rezeptformular — no API key, no AI: DuckDuckGo's image search, read the way its
 * own page loads it (a token from the search page, then the JSON of i.js). The browser only shows
 * the thumbnails (Bing's image CDN, allowed by the CSP like every https image); the picked image is
 * downloaded here through safeFetch, normalised with sharp and handed back to the form, which then
 * uploads it like a photo from the user's device when the recipe is saved.
 *
 * DuckDuckGo throttles i.js per IP after a burst of searches (HTTP 403 for a while). Then the
 * fallback runs: its plain HTML web search for "<Gericht> Rezept" and the recipe photo of each
 * result page (JSON-LD, else og:image — the same readers as the recipe import).
 */
import sharp from 'sharp';
import { safeFetch, imageExtensionFromBytes } from './utils/security.js';
import { decodeHtmlBody, decodeHtmlEntities, extractJsonLdRecipe, metaImageUrl, pickJsonLdImage } from './recipeImport.js';

const DDG = 'https://duckduckgo.com';
const BROWSER_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
export const MAX_QUERY_LENGTH = 120;
/** Results narrower than this are left out (icons, logos, tiny crops) when the size is known. */
const MIN_WIDTH = 300;
/** Longest side of a picked image — like the photos the recipe imports bring along. */
const MAX_SIDE = 1600;

/** One line, no control characters, at most MAX_QUERY_LENGTH characters ('' when unusable). */
export function normalizeImageQuery(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY_LENGTH);
}

/** The vqd token DuckDuckGo's search page embeds (needed for i.js), or null. */
export function extractVqd(html) {
  return /vqd=["']?(\d[\d-]{5,})/.exec(String(html || ''))?.[1] ?? null;
}

const urlWith = (value, protocols) => {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value);
    return protocols.includes(url.protocol) && !url.username && !url.password ? url.toString() : null;
  } catch {
    return null;
  }
};
/** https only: the browser loads it (CSP img-src https:, no mixed content). */
export const httpsUrl = (value) => urlWith(value, ['https:']);
/** http(s): fetched by the server (safeFetch) or opened as a link. */
export const webUrl = (value) => urlWith(value, ['http:', 'https:']);

/**
 * i.js JSON → [{ image, thumbnail, width, height, title, pageUrl, site }]: a thumbnail the browser
 * can show (https), the original for the download, duplicates and known-small images left out.
 */
export function parseDdgImages(data, limit = 100) {
  const seen = new Set();
  const results = [];
  for (const r of Array.isArray(data?.results) ? data.results : []) {
    const thumbnail = httpsUrl(r?.thumbnail);
    const image = webUrl(r?.image);
    if (!thumbnail || !image || seen.has(image)) continue;
    const width = Number(r.width) > 0 ? Math.round(Number(r.width)) : null;
    const height = Number(r.height) > 0 ? Math.round(Number(r.height)) : null;
    if (width && width < MIN_WIDTH) continue;
    seen.add(image);
    const pageUrl = webUrl(r.url);
    results.push({
      image, thumbnail, width, height,
      title: typeof r.title === 'string' ? r.title.slice(0, 200) : '',
      pageUrl,
      site: pageUrl ? new URL(pageUrl).hostname.replace(/^www\./, '') : null,
    });
    if (results.length >= limit) break;
  }
  return results;
}

const SEARCH_HEADERS = { 'User-Agent': BROWSER_UA, 'Accept-Language': 'de-AT,de;q=0.9,en;q=0.6' };

/** DuckDuckGo image search (token page + i.js). Throws when it does not answer as expected. */
export async function ddgImageSearch(query, { fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  const signal = AbortSignal.timeout(timeoutMs);
  const q = encodeURIComponent(query);
  const page = await fetchImpl(`${DDG}/?q=${q}&iax=images&ia=images`, { headers: SEARCH_HEADERS, signal });
  const vqd = page.ok ? extractVqd(await page.text()) : null;
  if (!vqd) throw new Error(`DuckDuckGo: kein Such-Token (HTTP ${page.status})`);

  const res = await fetchImpl(`${DDG}/i.js?l=de-de&o=json&q=${q}&vqd=${encodeURIComponent(vqd)}&f=,,,,,&p=1`, {
    headers: { ...SEARCH_HEADERS, Accept: 'application/json', Referer: `${DDG}/` },
    signal,
  });
  if (!res.ok) throw new Error(`DuckDuckGo-Bildersuche: HTTP ${res.status}`);
  return parseDdgImages(await res.json());
}

/**
 * Result pages of DuckDuckGo's HTML web search → [{ url, title }]: the target behind each
 * "//duckduckgo.com/l/?uddg=…" link, ads (y.js) and non-pages (PDF) left out, no duplicates.
 */
export function parseDdgWebResults(html, limit = 15) {
  const seen = new Set();
  const results = [];
  for (const [, href, inner] of String(html || '').matchAll(/<a\b[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    let target = decodeHtmlEntities(href);
    try {
      const link = new URL(target, 'https://duckduckgo.com');
      if (link.hostname.endsWith('duckduckgo.com')) target = link.searchParams.get('uddg') || '';
    } catch {
      continue;
    }
    const url = webUrl(target);
    if (!url || seen.has(url) || /\.pdf(?:$|[?#])/i.test(url)) continue;
    seen.add(url);
    results.push({ url, title: decodeHtmlEntities(inner.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim().slice(0, 200) });
    if (results.length >= limit) break;
  }
  return results;
}

/** The recipe photo of a page: JSON-LD Recipe image, else og:image/twitter:image (https only), or null. */
export async function pagePhoto(pageUrl) {
  const res = await safeFetch(pageUrl, {
    timeoutMs: 6000,
    maxBytes: 3 * 1024 * 1024,
    headers: { ...SEARCH_HEADERS, Accept: 'text/html,application/xhtml+xml' },
  });
  if (!res.ok) return null;
  const html = decodeHtmlBody(res.body, res.headers['content-type']);
  const jsonLd = extractJsonLdRecipe(html);
  const image = (jsonLd && pickJsonLdImage(jsonLd.recipe.image, jsonLd.nodes, res.url)) || metaImageUrl(html, res.url);
  return httpsUrl(image);
}

/** Fallback: web search for the dish's recipe pages, then their photos (pages fetched in parallel). */
export async function recipePagePhotos(query, { fetchImpl = fetch, photoOf = pagePhoto, timeoutMs = 8000 } = {}) {
  const term = /\brezept/i.test(query) ? query : `${query} Rezept`;
  const res = await fetchImpl(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(term)}&kl=at-de`, {
    headers: { ...SEARCH_HEADERS, Accept: 'text/html' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`DuckDuckGo-Websuche: HTTP ${res.status}`);
  const pages = parseDdgWebResults(await res.text());
  if (pages.length === 0) throw new Error('DuckDuckGo-Websuche: keine Treffer lesbar');
  const photos = await Promise.allSettled(pages.map(page => photoOf(page.url)));
  const seen = new Set();
  const results = [];
  pages.forEach((page, i) => {
    const image = photos[i].status === 'fulfilled' ? photos[i].value : null;
    if (!image || seen.has(image)) return;
    seen.add(image);
    results.push({
      image, thumbnail: image, width: null, height: null, title: page.title, pageUrl: page.url,
      site: new URL(page.url).hostname.replace(/^www\./, ''),
    });
  });
  return results;
}

// Same query again within 10 min (dialog reopened, "Suchen" pressed twice) → no new request.
const CACHE_MS = 10 * 60 * 1000;
const CACHE_MAX = 200;
const cache = new Map();

/**
 * Image results for a query (cached 10 min): DuckDuckGo images, or — when they are throttled or
 * empty — the photos of recipe pages from its web search. Throws only when both fail.
 */
export async function searchImages(query, { fetchImpl = fetch, photoOf = pagePhoto } = {}) {
  const key = query.toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.results;

  let results;
  try {
    results = await ddgImageSearch(query, { fetchImpl });
  } catch (err) {
    console.warn(`Image search: ${err.message} → recipe page photos`);
  }
  if (!results?.length) results = await recipePagePhotos(query, { fetchImpl, photoOf });

  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, { at: Date.now(), results });
  return results;
}

/** Any image (also AVIF/GIF/PNG with alpha) → upright JPEG, longest side ≤ MAX_SIDE, no metadata. */
export function toRecipeJpeg(buffer) {
  return sharp(buffer, { limitInputPixels: 50_000_000, animated: false })
    .rotate()
    .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 85, mozjpeg: true })
    .toBuffer({ resolveWithObject: true });
}

/**
 * Downloads the picked image — the original first, the search engine's thumbnail if the original
 * host refuses — and returns it as JPEG: { buffer, width, height, source: 'original' | 'thumbnail' },
 * or null when neither is a usable image. safeFetch keeps the download off internal addresses.
 */
export async function fetchPickedImage({ image, thumbnail, pageUrl }) {
  const referer = webUrl(pageUrl);
  const original = webUrl(image);
  const preview = httpsUrl(thumbnail);
  const candidates = [[original, 'original'], [preview !== original ? preview : null, 'thumbnail']].filter(([url]) => url);
  for (const [url, source] of candidates) {
    try {
      const res = await safeFetch(url, {
        timeoutMs: 10000,
        maxBytes: 15 * 1024 * 1024,
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8',
          // Some image hosts only serve their own pages (hotlink protection).
          ...(source === 'original' && referer ? { Referer: referer } : {}),
        },
      });
      if (!res.ok || !imageExtensionFromBytes(res.body)) continue;
      const { data, info } = await toRecipeJpeg(res.body);
      return { buffer: data, width: info.width, height: info.height, source };
    } catch {
      // unreachable, too big, not decodable → next candidate
    }
  }
  return null;
}

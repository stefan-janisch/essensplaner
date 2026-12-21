/**
 * 🔍 Bildersuche im Rezeptformular — no API key, no AI: DuckDuckGo's image search, read the way its
 * own page loads it (a token from the search page, then the JSON of i.js). The browser only shows
 * the thumbnails (Bing's image CDN, allowed by the CSP like every https image); the picked image is
 * downloaded here through safeFetch, normalised with sharp and handed back to the form, which then
 * uploads it like a photo from the user's device when the recipe is saved.
 */
import sharp from 'sharp';
import { safeFetch, imageExtensionFromBytes } from './utils/security.js';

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

// Same query again within 10 min (dialog reopened, "Suchen" pressed twice) → no new request.
const CACHE_MS = 10 * 60 * 1000;
const CACHE_MAX = 200;
const cache = new Map();

/** Image results for a query (cached 10 min). Throws when DuckDuckGo does not answer as expected. */
export async function searchImages(query, { fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  const key = query.toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.results;

  const signal = AbortSignal.timeout(timeoutMs);
  const headers = { 'User-Agent': BROWSER_UA, 'Accept-Language': 'de-AT,de;q=0.9,en;q=0.6' };
  const q = encodeURIComponent(query);
  const page = await fetchImpl(`${DDG}/?q=${q}&iax=images&ia=images`, { headers, signal });
  const vqd = page.ok ? extractVqd(await page.text()) : null;
  if (!vqd) throw new Error(`DuckDuckGo: kein Such-Token (HTTP ${page.status})`);

  const res = await fetchImpl(`${DDG}/i.js?l=de-de&o=json&q=${q}&vqd=${encodeURIComponent(vqd)}&f=,,,,,&p=1`, {
    headers: { ...headers, Accept: 'application/json', Referer: `${DDG}/` },
    signal,
  });
  if (!res.ok) throw new Error(`DuckDuckGo: HTTP ${res.status}`);
  const results = parseDdgImages(await res.json());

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
  const candidates = [[webUrl(image), 'original'], [httpsUrl(thumbnail), 'thumbnail']].filter(([url]) => url);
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

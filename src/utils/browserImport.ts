// Browser import („🔖 → Essensplaner“): a bookmarklet that runs on a recipe page in the user's
// own, logged-in browser — e.g. a ChefSteps Studio Pass recipe, which the server cannot fetch —
// and opens the app with the page's text, title, photo and URL. The data travels in the URL
// fragment (#rezept-import=…): fragments never reach a server or its logs, and the recipe
// site's CSP (connect-src) would block sending it anywhere directly. The app only pre-fills the
// 📝 Text import with it; parsing (an AI call) starts when the user taps the button.

export interface BrowserImport {
  url: string;
  title: string;
  /** https photo URL of the page (og:image), downloaded by the server only when saving. */
  image: string | null;
  text: string;
}

export const BROWSER_IMPORT_HASH = '#rezept-import=';

const MAX_TEXT = 50000; // what /api/parse-recipe-text reads
const MAX_JSON_BYTES = 1024 * 1024;

// The bookmarklet. Kept to plain ES2017 and short names: it is stored as a bookmark URL.
// Text: the user's selection if they marked the recipe (> 200 chars), else <main> (or the whole
// page when <main> is nearly empty). Compressed with deflate-raw where the browser has
// CompressionStream ("z."), else plain JSON ("j."), both base64url.
const BOOKMARKLET_SOURCE = String.raw`(async function(){try{
var A=__APP__;
var q=function(k){var m=document.querySelector('meta[property="'+k+'"],meta[name="'+k+'"]');return m&&m.content?m.content.trim():''};
var s=String(getSelection()||'').trim();
var r=document.querySelector('main')||document.querySelector('[role=main]')||document.querySelector('article');
var t=r?r.innerText:'';if(t.trim().length<300)t=document.body.innerText;
t=(s.length>200?s:t).replace(/[ \t\u00a0]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim().slice(0,45000);
if(t.length<50){alert('Essensplaner: Auf dieser Seite ist kein Rezepttext zu finden.');return}
var i=q('og:image');try{i=i?new URL(i,location.href).href:''}catch(e){i=''}
var d={v:1,url:location.href,title:(q('og:title')||document.title||'').trim().slice(0,300),image:i||null,text:t};
var b=new TextEncoder().encode(JSON.stringify(d)),f='j';
if(window.CompressionStream){b=new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());f='z'}
var x='';for(var n=0;n<b.length;n+=8192)x+=String.fromCharCode.apply(null,b.subarray(n,n+8192));
location.href=A+'/${BROWSER_IMPORT_HASH}'+f+'.'+btoa(x).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')
}catch(e){alert('Essensplaner-Import fehlgeschlagen: '+e.message)}})()`;

/**
 * The bookmark URL for an app at `origin` (window.location.origin). Percent-encoded: browsers
 * decode javascript: URLs before running them, so a raw "%" or "#" in the code would break it.
 */
export function buildBookmarklet(origin: string): string {
  const code = BOOKMARKLET_SOURCE
    .replace('__APP__', JSON.stringify(origin.replace(/\/+$/, '')))
    .replace(/\n/g, '');
  return `javascript:${encodeURIComponent(`void(${code})`)}`;
}

let taken: string | null | undefined;

/** True while the page URL still carries a browser import (shown on the login form). */
export function hasBrowserImportInUrl(): boolean {
  return taken != null || window.location.hash.startsWith(BROWSER_IMPORT_HASH);
}

/**
 * The import payload of the page URL — read once (later calls return the same value, also under
 * StrictMode's double render) and replaced by #rezepte, so neither reload nor back repeats it
 * and the router never sees it.
 */
export function takeBrowserImportPayload(): string | null {
  if (taken !== undefined) return taken;
  const { hash, pathname, search } = window.location;
  taken = hash.startsWith(BROWSER_IMPORT_HASH) ? hash.slice(BROWSER_IMPORT_HASH.length) : null;
  if (taken !== null) window.history.replaceState(null, '', `${pathname}${search}#rezepte`);
  return taken;
}

class TooLargeError extends Error {
  constructor() { super('Die Daten sind zu groß.'); }
}

async function inflate(bytes: Uint8Array<ArrayBuffer>, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new TooLargeError();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
  return out;
}

function httpUrl(value: unknown, protocols: string[]): string | null {
  if (typeof value !== 'string' || !value.trim() || value.length > 2000) return null;
  try {
    const url = new URL(value.trim());
    return protocols.includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Payload → import data. Anyone can build such a link, so everything is checked: http(s) page
 * URL, https photo (the app's CSP shows no other), text length, a size cap against a deflate bomb.
 */
export async function decodeBrowserImport(payload: string): Promise<BrowserImport> {
  const match = /^([zj])\.([A-Za-z0-9_-]+)$/.exec(payload);
  if (!match) throw new Error('Unbekanntes Format.');
  const base64 = match[2].replace(/-/g, '+').replace(/_/g, '/');
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = Uint8Array.from(atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4)), c => c.charCodeAt(0));
  } catch {
    throw new Error('Die Daten sind beschädigt.');
  }
  if (match[1] === 'z') {
    try {
      bytes = await inflate(bytes, MAX_JSON_BYTES);
    } catch (err) {
      throw err instanceof TooLargeError ? err : new Error('Die Daten sind beschädigt.');
    }
  } else if (bytes.length > MAX_JSON_BYTES) {
    throw new TooLargeError();
  }

  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error('Die Daten sind beschädigt.');
  }
  if (!data || typeof data !== 'object') throw new Error('Die Daten sind beschädigt.');
  const record = data as Record<string, unknown>;
  const url = httpUrl(record.url, ['https:', 'http:']);
  if (!url) throw new Error('Die Seitenadresse fehlt.');
  const text = typeof record.text === 'string' ? record.text.trim().slice(0, MAX_TEXT) : '';
  if (!text) throw new Error('Die Seite hat keinen Text mitgeschickt.');
  const title = typeof record.title === 'string' ? record.title.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
  return { url, title, image: httpUrl(record.image, ['https:']), text };
}

/**
 * Text for the 📝 Text import: the page title on top unless the text's start already names the
 * recipe ("Buttermilk Blini | ChefSteps" counts as there when "Buttermilk Blini" is).
 */
export function browserImportText(data: BrowserImport): string {
  const head = data.text.slice(0, 1000).toLowerCase();
  const name = data.title.split(/\s+[|–—]\s+/)[0].trim();
  if (!name || head.includes(name.toLowerCase())) return data.text;
  return `${data.title}\n\n${data.text}`.slice(0, MAX_TEXT);
}

#!/usr/bin/env node
/**
 * Offline checks for the 🔍 Bildersuche: query cleanup (server + the form's start term), the
 * DuckDuckGo token and result parsing, the search flow with a fake fetch (incl. cache and the
 * fallback to recipe page photos when the image search is throttled), the JPEG normalisation with
 * sharp and that the picked-image download refuses internal addresses.
 * Usage: node scripts/test-image-search.js
 */
import { execFileSync } from 'child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import assert from 'assert/strict';
import sharp from 'sharp';
import {
  normalizeImageQuery, extractVqd, parseDdgImages, parseDdgWebResults, recipePagePhotos, searchImages, toRecipeJpeg,
  fetchPickedImage, httpsUrl, webUrl,
} from '../server/imageSearch.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;
const check = async (label, fn) => {
  try { await fn(); } catch (e) { failed++; console.error(`✗ ${label}\n  ${e.message.split('\n').join('\n  ')}`); }
};

await check('normalizeImageQuery: one line, trimmed, capped', () => {
  assert.equal(normalizeImageQuery('  Pad   See\nEw\t'), 'Pad See Ew');
  assert.equal(normalizeImageQuery('x'.repeat(300)).length, 120);
  assert.equal(normalizeImageQuery(undefined), '');
  assert.equal(normalizeImageQuery(['a', 'b']), '');
});

await check('extractVqd: token from the search page', () => {
  assert.equal(extractVqd('…,vqd="4-12345678901234567890",…'), '4-12345678901234567890');
  assert.equal(extractVqd("vqd='4-987654321'"), '4-987654321');
  assert.equal(extractVqd('&vqd=4-1122334455&'), '4-1122334455');
  assert.equal(extractVqd('<html>no token</html>'), null);
});

await check('url helpers: only http(s), no credentials', () => {
  assert.equal(httpsUrl('http://a.example/x.jpg'), null);
  assert.equal(httpsUrl('https://a.example/x.jpg'), 'https://a.example/x.jpg');
  assert.equal(webUrl('javascript:alert(1)'), null);
  assert.equal(webUrl('https://user:pw@a.example/'), null);
  assert.equal(webUrl('http://a.example/'), 'http://a.example/');
});

const ddgResult = (n, extra = {}) => ({
  image: `https://img.example/${n}.jpg`, thumbnail: `https://tse1.mm.bing.net/th/id/OIP.${n}`,
  width: 800, height: 600, title: `Bild ${n}`, url: `https://www.rezepte.example/${n}`, source: 'Bing', ...extra,
});

await check('parseDdgImages: maps, dedupes, drops unusable and small', () => {
  const parsed = parseDdgImages({ results: [
    ddgResult(1),
    ddgResult(1, { thumbnail: 'https://tse1.mm.bing.net/th/id/OIP.other' }), // same original
    ddgResult(2, { thumbnail: 'http://insecure.example/t.jpg' }),          // browser can't show it
    ddgResult(3, { image: 'javascript:alert(1)' }),
    ddgResult(4, { width: 120, height: 90 }),                               // icon size
    ddgResult(5, { width: undefined, height: undefined, url: 'javascript:x' }),
    null,
  ] });
  assert.deepEqual(parsed.map(r => r.image), ['https://img.example/1.jpg', 'https://img.example/5.jpg']);
  assert.deepEqual(parsed[0], {
    image: 'https://img.example/1.jpg', thumbnail: 'https://tse1.mm.bing.net/th/id/OIP.1',
    width: 800, height: 600, title: 'Bild 1', pageUrl: 'https://www.rezepte.example/1', site: 'rezepte.example',
  });
  assert.equal(parsed[1].width, null);
  assert.equal(parsed[1].pageUrl, null);
  assert.equal(parsed[1].site, null);
  assert.deepEqual(parseDdgImages({}), []);
  assert.equal(parseDdgImages({ results: Array.from({ length: 150 }, (_, i) => ddgResult(i)) }).length, 100);
});

await check('searchImages: token page, then i.js; second call from the cache', async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, headers: init.headers });
    if (url.startsWith('https://duckduckgo.com/?')) return new Response('<script>vqd="4-555666777888"</script>');
    if (url.startsWith('https://duckduckgo.com/i.js?')) return Response.json({ results: [ddgResult(7)] });
    throw new Error(`unexpected ${url}`);
  };
  const first = await searchImages('Käsespätzle Test', { fetchImpl: fakeFetch });
  assert.equal(first.length, 1);
  assert.equal(calls.length, 2);
  assert.match(calls[1].url, /q=K%C3%A4sesp%C3%A4tzle%20Test/);
  assert.match(calls[1].url, /vqd=4-555666777888/);
  const again = await searchImages('käsespätzle test', { fetchImpl: fakeFetch });
  assert.deepEqual(again, first);
  assert.equal(calls.length, 2, 'served from the cache');
});

const ddgWebHtml = `
  <div class="result results_links web-result"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.gutekueche.at%2Feintropf%2Drezept%2D1&amp;rut=abc">Eintropf &amp; Suppe - <b>GuteKueche</b>.at</a></div>
  <div class="result result--ad"><a rel="nofollow" class="result__a" href="https://duckduckgo.com/y.js?ad_domain=shop.example&amp;u3=x">Anzeige</a></div>
  <div class="result"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.gutekueche.at%2Feintropf%2Drezept%2D1&amp;rut=dup">Doppelt</a></div>
  <div class="result"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fkochbuch.pdf&amp;rut=x">PDF</a></div>
  <div class="result"><a rel="nofollow" class="result__a" href="https://www.ichkoche.at/eintropf">Eintropf – ichkoche</a></div>`;

await check('parseDdgWebResults: target pages, no ads/duplicates/PDFs', () => {
  assert.deepEqual(parseDdgWebResults(ddgWebHtml), [
    { url: 'https://www.gutekueche.at/eintropf-rezept-1', title: 'Eintropf & Suppe - GuteKueche.at' },
    { url: 'https://www.ichkoche.at/eintropf', title: 'Eintropf – ichkoche' },
  ]);
  assert.deepEqual(parseDdgWebResults('<html>captcha</html>'), []);
});

await check('recipePagePhotos: "Rezept" appended once, one photo per page, failures skipped', async () => {
  const urls = [];
  const fakeFetch = async (url) => { urls.push(url); return new Response(ddgWebHtml); };
  const photoOf = async (page) => {
    if (page.includes('ichkoche')) throw new Error('timeout');
    return 'https://img.example/eintropf.jpg';
  };
  const results = await recipePagePhotos('Eintropf', { fetchImpl: fakeFetch, photoOf });
  assert.match(urls[0], /^https:\/\/html\.duckduckgo\.com\/html\/\?q=Eintropf%20Rezept&/);
  assert.deepEqual(results, [{
    image: 'https://img.example/eintropf.jpg', thumbnail: 'https://img.example/eintropf.jpg', width: null, height: null,
    title: 'Eintropf & Suppe - GuteKueche.at', pageUrl: 'https://www.gutekueche.at/eintropf-rezept-1', site: 'gutekueche.at',
  }]);
  await recipePagePhotos('Eintropf Rezept', { fetchImpl: fakeFetch, photoOf });
  assert.match(urls[1], /q=Eintropf%20Rezept&/);
});

await check('searchImages: image search throttled → recipe page photos', async () => {
  const fakeFetch = async (url) => {
    if (url.startsWith('https://duckduckgo.com/?')) return new Response('vqd="4-111222333444"');
    if (url.startsWith('https://duckduckgo.com/i.js?')) return new Response('blocked', { status: 403 });
    if (url.startsWith('https://html.duckduckgo.com/')) return new Response(ddgWebHtml);
    throw new Error(`unexpected ${url}`);
  };
  const results = await searchImages('Gedrosseltes Gericht', { fetchImpl: fakeFetch, photoOf: async () => 'https://img.example/x.jpg' });
  assert.equal(results.length, 1);
  assert.equal(results[0].site, 'gutekueche.at');
});

await check('searchImages: both searches fail → error', async () => {
  const fakeFetch = async () => new Response('blocked', { status: 403 });
  await assert.rejects(searchImages('Gesperrtes Gericht', { fetchImpl: fakeFetch }), /Websuche: HTTP 403/);
});

await check('toRecipeJpeg: PNG with alpha → JPEG ≤ 1600 px', async () => {
  const png = await sharp({ create: { width: 3200, height: 1600, channels: 4, background: { r: 200, g: 80, b: 0, alpha: 0.5 } } }).png().toBuffer();
  const { data, info } = await toRecipeJpeg(png);
  assert.equal(info.format, 'jpeg');
  assert.equal(info.width, 1600);
  assert.equal(info.height, 800);
  assert.deepEqual([...data.subarray(0, 3)], [0xff, 0xd8, 0xff]);
  const small = await sharp({ create: { width: 400, height: 300, channels: 3, background: '#888' } }).webp().toBuffer();
  assert.equal((await toRecipeJpeg(small)).info.width, 400, 'never enlarged');
});

await check('fetchPickedImage: internal addresses refused, nothing usable → null', async () => {
  assert.equal(await fetchPickedImage({ image: 'http://127.0.0.1/x.jpg', thumbnail: 'https://10.0.0.1/t.jpg' }), null);
  assert.equal(await fetchPickedImage({ image: 'file:///etc/passwd' }), null);
  assert.equal(await fetchPickedImage({}), null);
});

// The form's start term (src/utils/imageSearch.ts) — compiled with tsc into a temp folder.
mkdirSync(join(root, 'node_modules/.cache'), { recursive: true });
const out = mkdtempSync(join(root, 'node_modules/.cache/image-search-test-'));
try {
  execFileSync(join(root, 'node_modules/.bin/tsc'), [
    'src/utils/imageSearch.ts', '--outDir', out, '--target', 'es2022', '--module', 'es2022', '--skipLibCheck',
  ], { cwd: root, stdio: 'inherit' });
  writeFileSync(join(out, 'package.json'), '{"type":"module"}');
  const { imageSearchQuery } = await import(pathToFileURL(join(out, 'imageSearch.js')).href);
  await check('imageSearchQuery: brackets → words, variant after a dash dropped', () => {
    assert.equal(imageSearchQuery('Eintropf (Suppeneinlage)'), 'Eintropf Suppeneinlage');
    assert.equal(imageSearchQuery('Klare doppelte Rindsuppe aus dem Dampfgarer – Wochenendvariante mit Kühlpause'), 'Klare doppelte Rindsuppe aus dem Dampfgarer');
    assert.equal(imageSearchQuery('Pad-See-Ew-Wok mit Udon, Tofu, Ei & Pak Choi'), 'Pad-See-Ew-Wok mit Udon, Tofu, Ei & Pak Choi');
    assert.equal(imageSearchQuery('Chili - sin carne'), 'Chili');
    assert.equal(imageSearchQuery('  '), '');
  });
} finally {
  rmSync(out, { recursive: true, force: true });
}

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('✓ image search checks passed');

#!/usr/bin/env node
/**
 * Offline checks for the shopping list by category: the two category lists, sections, columns and
 * preset edits (src/utils/shoppingCategories.ts), the AI answer (server/shoppingCategories.js),
 * and presets and moves with their sharing (server/routes/shopping.js) on a throw-away database —
 * the server files run from a temp folder, so no server/data/ is touched.
 * Usage: node scripts/test-shopping-categories.js
 */
import { execFileSync } from 'child_process';
import { cpSync, mkdtempSync, mkdirSync, rmSync, readFileSync, readdirSync, statSync, writeFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import assert from 'assert/strict';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
mkdirSync(join(root, 'node_modules/.cache'), { recursive: true });
const out = mkdtempSync(join(root, 'node_modules/.cache/shop-categories-test-'));
let failed = 0;
const check = async (label, fn) => {
  try { await fn(); } catch (e) { failed++; console.error(`✗ ${label}\n  ${e.message.split('\n').join('\n  ')}`); }
};
const importFrom = (...path) => import(pathToFileURL(join(out, ...path)).href);
let httpServer;

try {
  execFileSync(join(root, 'node_modules/.bin/tsc'), [
    'src/utils/shoppingCategories.ts',
    '--outDir', out, '--target', 'es2022', '--module', 'es2022', '--moduleResolution', 'bundler', '--skipLibCheck',
  ], { cwd: root, stdio: 'inherit' });
  // tsc keeps the extensionless imports Vite resolves; Node needs ".js".
  writeFileSync(join(out, 'package.json'), '{"type":"module"}');
  const fixImports = dir => {
    for (const f of readdirSync(dir)) {
      const file = join(dir, f);
      if (statSync(file).isDirectory()) fixImports(file);
      else if (f.endsWith('.js')) writeFileSync(file, readFileSync(file, 'utf8').replace(/from '(\.\.?\/[\w/]+)'/g, "from '$1.js'"));
    }
  };
  fixImports(out);
  const client = await importFrom('constants', 'shoppingCategories.js');
  const u = await importFrom('utils', 'shoppingCategories.js');

  // Server files on their own database in the temp folder.
  cpSync(join(root, 'server'), join(out, 'server'), { recursive: true, filter: src => !src.startsWith(join(root, 'server', 'data')) });
  mkdirSync(join(out, 'server', 'data'), { recursive: true });
  const log = console.log;
  console.log = () => {}; // migrations
  const { default: db } = await importFrom('server', 'db.js');
  console.log = log;
  const server = await importFrom('server', 'shoppingCategories.js');
  const routes = await importFrom('server', 'routes', 'shopping.js');

  // --- Lists and labels ---
  await check('client and server know the same categories in the same order', () => {
    assert.deepEqual(client.SHOP_CATEGORIES.map(c => [c.id, c.label]), server.SHOP_CATEGORIES.map(c => [c.id, c.label]));
    assert.equal(client.OTHER_CATEGORY.id, server.OTHER_CATEGORY);
    assert.equal(new Set(client.SHOP_CATEGORIES.map(c => c.id)).size, client.SHOP_CATEGORIES.length);
  });
  await check('labels of groups', () => {
    assert.equal(u.groupLabel({ label: null, ids: ['kaese'] }), 'Käse');
    assert.equal(u.groupLabel({ label: null, ids: ['milch', 'eier'] }), 'Milch & Eier');
    assert.equal(u.groupLabel({ label: null, ids: ['obst', 'gemuese', 'kraeuter'] }), 'Obst, Gemüse & Kräuter');
    assert.equal(u.groupLabel({ label: 'Theke', ids: ['fleisch', 'wurst'] }), 'Theke');
  });

  // --- Category of a line ---
  await check('a move beats the automatic category, the newest move wins, spellings meet', () => {
    const of = u.categoryLookup(
      [{ name: 'feta', category: 'vegan' }, { name: 'majoran (getrocknet)', category: 'kraeuter' }, { name: 'feta', category: 'milch' }, { name: 'salz', category: 'gibtsnicht' }],
      { feta: 'kaese', sahne: 'milch', salz: 'gewuerze' });
    assert.equal(of('Feta'), 'milch');
    assert.equal(of('Majoran getrocknet'), 'kraeuter');
    assert.equal(of('Schlagobers'), 'milch');
    assert.equal(of('Salz'), 'gewuerze');
    assert.equal(of('Unbekannt'), null);
  });

  // --- Sections and columns ---
  const items = names => names.map(name => ({ name }));
  const cat = { Äpfel: 'obst', Zwiebeln: 'gemuese', Lauch: 'gemuese', Bier: 'alkohol', Chips: 'knabber', Krimskrams: 'sonstiges' };
  const groups = [{ label: null, ids: ['alkohol', 'knabber'] }, { label: null, ids: ['gemuese', 'obst'] }, { label: null, ids: ['kaese'] }];
  await check('sections follow the preset, categories stay together, the rest is last', () => {
    const s = u.shopSections(items(['Neu', 'Zwiebeln', 'Chips', 'Äpfel', 'Krimskrams', 'Lauch', 'Bier']), groups, n => cat[n] ?? null);
    assert.deepEqual(s.map(x => [x.label, x.items.map(i => i.name)]), [
      ['Wein & Knabbereien', ['Bier', 'Chips']],
      ['Gemüse & Obst', ['Lauch', 'Zwiebeln', 'Äpfel']],
      ['Sonstiges', ['Krimskrams', 'Neu']],
    ]);
  });
  await check('no line is lost with any preset', () => {
    const names = Object.keys(cat);
    for (const g of [groups, u.standardGroups(), []]) {
      const s = u.shopSections(items(names), g, n => cat[n]);
      assert.deepEqual(s.flatMap(x => x.items.map(i => i.name)).sort(), [...names].sort());
    }
  });
  await check('columns keep the order, split no section and are balanced', () => {
    const sections = [3, 9, 2, 2, 4, 1, 7].map((n, i) => ({ key: String(i), label: String(i), items: Array(n).fill(0) }));
    for (const count of [1, 2, 3]) {
      const columns = u.sectionColumns(sections, count);
      assert.ok(columns.length <= count);
      assert.deepEqual(columns.flat().map(s => s.key), sections.map(s => s.key));
    }
    assert.deepEqual(u.sectionColumns(sections, 3).map(c => c.map(s => s.key).join('')), ['01', '234', '56']);
    assert.deepEqual(u.sectionColumns([], 3), [[]]);
    assert.equal(u.sectionColumns(sections.slice(0, 2), 3).length, 2);
  });

  // --- Editing a preset ---
  await check('merge, split and rename', () => {
    const start = u.standardGroups();
    const merged = u.mergeGroups(start, 'knabber', 'alkohol');
    assert.equal(merged.length, start.length - 1);
    assert.deepEqual(merged.find(g => g.ids.includes('alkohol')).ids, ['alkohol', 'knabber']);
    assert.equal(u.mergeGroups(start, 'obst', 'obst'), start);
    const key = u.groupKey({ ids: ['knabber', 'alkohol'] });
    const named = u.renameGroup(merged, key, '  Beim   Wein ');
    assert.equal(u.groupLabel(named.find(g => u.groupKey(g) === key)), 'Beim Wein');
    assert.equal(u.renameGroup(named, key, 'Wein & Knabbereien').find(g => u.groupKey(g) === key).label, null);
    const split = u.splitGroup(named, key, 'alkohol');
    assert.deepEqual(split.filter(g => ['knabber', 'alkohol'].includes(g.ids[0])), [{ label: null, ids: ['knabber'] }, { label: null, ids: ['alkohol'] }]);
    assert.deepEqual(server.sanitizeGroups(split), split);
  });
  await check('stored groups: every known category exactly once', () => {
    const clean = server.sanitizeGroups([{ label: ' Theke ', ids: ['kaese', 'kaese', 'x'] }, { ids: ['kaese'] }, null, { label: 5, ids: ['obst'] }]);
    assert.deepEqual(clean.slice(0, 2), [{ label: 'Theke', ids: ['kaese'] }, { label: null, ids: ['obst'] }]);
    assert.deepEqual(clean.flatMap(g => g.ids).sort(), server.SHOP_CATEGORIES.map(c => c.id).sort());
    assert.equal(server.sanitizeGroups([]), null);
    assert.equal(server.sanitizeGroups('x'), null);
  });

  // --- AI answer ---
  await check('answers are matched by number, unknown categories left out, batches run on their own', async () => {
    assert.deepEqual(server.categoriesFromAnswer({ items: { 1: 'obst', 2: 'quatsch', 9: 'eier' } }, ['äpfel', 'bier']), { äpfel: 'obst' });
    assert.deepEqual(server.categoriesFromAnswer(null, ['äpfel']), {});
    const names = Array.from({ length: server.CATEGORIZE_BATCH + 5 }, (_, i) => `n${i}`);
    let calls = 0;
    const ask = async () => { if (calls++ === 0) throw new Error('down'); return { items: { 1: 'eier' } }; };
    assert.deepEqual(await server.categorizeNames(names, ask), { [`n${server.CATEGORIZE_BATCH}`]: 'eier' });
    await assert.rejects(server.categorizeNames(['a'], async () => { throw new Error('down'); }));
  });

  // --- Routes: 1 shares a plan with 2, 2 another one with 3; 4 shares nothing ---
  for (const id of [1, 2, 3, 4]) db.prepare("INSERT INTO users (id, email, password_hash) VALUES (?, ?, 'x')").run(id, `u${id}@example.com`);
  db.prepare("INSERT INTO meal_plans (id, user_id, name) VALUES (1, 1, 'A'), (2, 2, 'B'), (3, 4, 'C')").run();
  db.prepare('INSERT INTO plan_collaborators (plan_id, user_id) VALUES (1, 2), (2, 3)').run();
  const { default: express } = await import('express');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { userId: Number(req.headers['x-user']) }; next(); });
  app.use('/', routes.default);
  httpServer = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const as = user => async (method, path, body) => {
    const res = await fetch(`http://127.0.0.1:${httpServer.address().port}${path}`, {
      method, headers: { 'Content-Type': 'application/json', 'x-user': String(user) }, body: body && JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const [one, two, three, four] = [1, 2, 3, 4].map(as);
  const presets = async who => (await who('GET', '/')).body.presets;

  await check('a new shop is chosen at once and seen by everyone sharing a plan, not beyond', async () => {
    assert.equal((await one('GET', '/')).body.sort, 'standard');
    const made = await one('POST', '/presets', { name: ' Spar ', groups });
    assert.equal(made.status, 201);
    const { id } = made.body.presets[0];
    assert.equal(made.body.sort, String(id));
    assert.deepEqual((await presets(two)).map(p => [p.name, p.isOwn, p.ownerEmail]), [['Spar', false, 'u1@example.com']]);
    assert.equal((await two('GET', '/')).body.sort, 'standard');
    assert.deepEqual([await presets(three), await presets(four)], [[], []]);

    assert.equal((await two('PUT', `/presets/${id}`, { name: 'Spar 2', groups })).status, 200);
    assert.equal((await presets(one))[0].name, 'Spar 2');
    for (const who of [three, four]) assert.equal((await who('PUT', `/presets/${id}`, { name: 'X', groups })).status, 404);
    assert.equal((await two('PUT', '/sort', { sort: String(id) })).status, 200);
    assert.equal((await four('PUT', '/sort', { sort: String(id) })).status, 400);
    assert.equal((await two('DELETE', `/presets/${id}`)).status, 404);
    assert.equal((await one('POST', '/presets', { name: ' ', groups })).status, 400);
    assert.equal((await one('POST', '/presets', { name: 'X', groups: [] })).status, 400);

    // Gone for everyone who had chosen it.
    assert.equal((await one('DELETE', `/presets/${id}`)).status, 200);
    assert.equal((await two('GET', '/')).body.sort, 'standard');
  });
  await check('a move counts for everyone sharing a plan; the newest wins', async () => {
    const seen = async who => u.categoryLookup((await who('GET', '/')).body.moves, { feta: 'kaese' })('Feta');
    await one('PUT', '/category', { name: 'Feta', category: 'milch' });
    assert.deepEqual([await seen(one), await seen(two), await seen(three), await seen(four)], ['milch', 'milch', 'kaese', 'kaese']);
    await new Promise(r => setTimeout(r, 5));
    await two('PUT', '/category', { name: 'feta', category: 'vegan' });
    assert.deepEqual([await seen(one), await seen(two), await seen(three), await seen(four)], ['vegan', 'vegan', 'vegan', 'kaese']);
    await new Promise(r => setTimeout(r, 5));
    await one('PUT', '/category', { name: 'FETA ', category: 'obst' });
    assert.deepEqual([await seen(one), await seen(two), await seen(three)], ['obst', 'obst', 'vegan']);
    assert.equal((await one('PUT', '/category', { name: 'Feta', category: 'x' })).status, 400);
    assert.equal((await one('PUT', '/category', { name: ' ', category: 'obst' })).status, 400);
  });
  await check('known automatic categories come without the AI', async () => {
    routes.saveCategories({ äpfel: 'obst' });
    assert.deepEqual((await four('POST', '/categories', { names: ['Äpfel', 'äpfel ', 'Neu', ''] })).body, { categories: { äpfel: 'obst' }, missing: ['neu'] });
    assert.equal((await four('POST', '/categories', { names: 'x' })).status, 400);
  });
  db.close();
} finally {
  httpServer?.close();
  rmSync(out, { recursive: true, force: true });
}

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('✓ shopping category checks passed');

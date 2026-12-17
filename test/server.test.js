const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createApp } = require('../server');

const publicDir = path.join(__dirname, '..', 'public');
let server;
let base;

before(async () => {
  server = createApp({ tipsDelayMs: 0 }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

test('GET /api/news: 6-8 новостей и свежее serverTime', async () => {
  const t0 = Date.now();
  const res = await fetch(`${base}/api/news`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.ok(data.items.length >= 6 && data.items.length <= 8);
  for (const n of data.items) {
    for (const k of ['id', 'title', 'category', 'summary']) assert.ok(n[k] !== undefined && n[k] !== '', k);
  }
  assert.ok(Math.abs(new Date(data.serverTime).getTime() - t0) < 2000);
  const again = await (await fetch(`${base}/api/news`)).json();
  assert.ok(again.serverTime >= data.serverTime);
});

test('GET /api/tips: 4-5 советов и updatedAt', async () => {
  const data = await (await fetch(`${base}/api/tips`)).json();
  assert.ok(data.items.length >= 4 && data.items.length <= 5);
  assert.ok(!Number.isNaN(Date.parse(data.updatedAt)));
  for (const t of data.items) assert.ok(t.id && t.title && t.text);
});

test('GET /api/tips: искусственная задержка 600-800 мс по умолчанию', async () => {
  const slow = createApp().listen(0);
  await new Promise((r) => slow.once('listening', r));
  const started = Date.now();
  const res = await fetch(`http://127.0.0.1:${slow.address().port}/api/tips`);
  await res.json();
  const elapsed = Date.now() - started;
  slow.close();
  assert.ok(elapsed >= 590, `слишком быстро: ${elapsed} мс`);
  assert.ok(elapsed < 1500, `слишком медленно: ${elapsed} мс`);
});

test('API не кэшируется браузером (Cache-Control: no-store)', async () => {
  assert.equal((await fetch(`${base}/api/news`)).headers.get('cache-control'), 'no-store');
  assert.equal((await fetch(`${base}/api/tips`)).headers.get('cache-control'), 'no-store');
});

test('статика: index, offline, стили, скрипты и иконки отдаются', async () => {
  for (const p of ['/', '/index.html', '/offline.html', '/styles.css', '/app.js', '/sw.js', '/icons/icon-192.png', '/icons/icon-512.png']) {
    const res = await fetch(`${base}${p}`);
    assert.equal(res.status, 200, p);
    await res.arrayBuffer();
  }
});

test('sw.js лежит в корне и не кэшируется браузером жёстко', async () => {
  const res = await fetch(`${base}/sw.js`);
  assert.match(res.headers.get('content-type'), /javascript/);
  assert.equal(res.headers.get('cache-control'), 'no-cache');
  assert.ok(fs.existsSync(path.join(publicDir, 'sw.js')));
  assert.equal((await fetch(`${base}/js/sw.js`)).status, 404);
});

test('manifest.webmanifest: тип и обязательные поля PWA', async () => {
  const res = await fetch(`${base}/manifest.webmanifest`);
  assert.match(res.headers.get('content-type'), /manifest\+json|application\/json/);
  const m = await res.json();
  assert.equal(m.short_name, 'DevPulse');
  assert.equal(m.start_url, '/');
  assert.equal(m.display, 'standalone');
  assert.equal(m.theme_color, '#1f1f1f');
  assert.equal(m.background_color, '#ffffff');
  const sizes = m.icons.map((i) => i.sizes).sort();
  assert.deepEqual(sizes, ['192x192', '512x512']);
  for (const icon of m.icons) assert.equal(icon.type, 'image/png');
});

test('иконки: реальные квадратные PNG 192 и 512', async () => {
  for (const size of [192, 512]) {
    const buf = Buffer.from(await (await fetch(`${base}/icons/icon-${size}.png`)).arrayBuffer());
    assert.equal(buf.subarray(1, 4).toString(), 'PNG');
    assert.equal(buf.readUInt32BE(16), size);
    assert.equal(buf.readUInt32BE(20), size);
  }
});

test('index.html подключает манифест, theme-color, стили и app.js', async () => {
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest"/);
  assert.match(html, /<meta name="theme-color" content="#1f1f1f"/);
  assert.match(html, /<meta name="viewport"/);
  assert.match(html, /src="\/app\.js"/);
  assert.match(html, /Обновить данные/);
});

test('offline.html: кнопка «Попробовать снова» и ссылка на главную', async () => {
  const html = await (await fetch(`${base}/offline.html`)).text();
  assert.match(html, /Попробовать снова/);
  assert.match(html, /location\.reload\(\)/);
  assert.match(html, /<a href="\/">/);
});

test('все файлы APP_SHELL существуют (иначе cache.addAll провалит установку SW)', () => {
  const sw = fs.readFileSync(path.join(publicDir, 'sw.js'), 'utf8');
  const shell = [...sw.match(/APP_SHELL = \[([\s\S]*?)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.ok(shell.length >= 7);
  for (const p of shell) {
    const file = p === '/' ? 'index.html' : p.slice(1);
    assert.ok(fs.existsSync(path.join(publicDir, file)), p);
  }
});

test('несуществующий путь даёт 404', async () => {
  assert.equal((await fetch(`${base}/unknown-page`)).status, 404);
  assert.equal((await fetch(`${base}/api/nope`)).status, 404);
});

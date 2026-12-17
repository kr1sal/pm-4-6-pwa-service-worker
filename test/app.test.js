const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const publicDir = path.join(__dirname, '..', 'public');
const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8').replace(/<script src="\/app\.js"><\/script>/, '');
const appSrc = fs.readFileSync(path.join(publicDir, 'app.js'), 'utf8');

const settle = () => new Promise((r) => setTimeout(r, 10));

let win;
let doc;
let calls;
let responses;
let online;
let swRegister;

function jsonResponse(data, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => data };
}

function boot({ serviceWorker = true } = {}) {
  const dom = new JSDOM(html, { url: 'http://localhost:3000/', runScripts: 'outside-only' });
  win = dom.window;
  doc = win.document;
  calls = [];
  online = true;
  Object.defineProperty(win.navigator, 'onLine', { get: () => online, configurable: true });
  win.fetch = async (url) => {
    calls.push(url);
    const r = responses[url];
    if (r instanceof Error) throw r;
    return r();
  };
  if (serviceWorker) {
    Object.defineProperty(win.navigator, 'serviceWorker', { value: { register: (...a) => swRegister(...a) }, configurable: true });
  }
}

beforeEach(() => {
  responses = {
    '/api/news': () => jsonResponse({ serverTime: '2026-12-17T10:00:00.000Z', items: [{ id: 1, title: 'Новость <b>1</b>', category: 'Backend', summary: 'Текст' }, { id: 2, title: 'Вторая', category: 'PWA', summary: 'Ещё' }] }),
    '/api/tips': () => jsonResponse({ updatedAt: '2026-12-17T10:00:05.000Z', items: [{ id: 1, title: 'Совет', text: 'Описание' }] })
  };
  swRegister = async () => ({ scope: 'http://localhost:3000/' });
  boot();
  win.eval(appSrc);
});

afterEach(() => win.close());

const $ = (id) => doc.getElementById(id);

test('загружает и показывает новости и советы со временем ответа', async () => {
  await settle();
  assert.deepEqual(calls.sort(), ['/api/news', '/api/tips']);
  assert.equal($('news').children.length, 2);
  assert.equal($('tips').children.length, 1);
  assert.match($('news-time').textContent, /Ответ сервера: \d\d:\d\d:\d\d/);
  assert.match($('tips-time').textContent, /Справочник обновлён: \d\d:\d\d:\d\d/);
});

test('данные вставляются как текст, а не HTML', async () => {
  await settle();
  assert.equal($('news').querySelector('h3').textContent, 'Новость <b>1</b>');
  assert.equal($('news').querySelector('b'), null);
});

test('кнопка «Обновить данные» перезапрашивает оба API без перезагрузки', async () => {
  await settle();
  calls.length = 0;
  responses['/api/news'] = () => jsonResponse({ serverTime: '2026-12-17T11:11:11.000Z', items: [] });
  $('refresh').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
  await settle();
  assert.deepEqual(calls.sort(), ['/api/news', '/api/tips']);
  assert.equal($('news').children.length, 0);
  assert.match($('news-time').textContent, /11:11:11|14:11:11|\d\d:11:11/);
});

test('индикатор сети реагирует на события online/offline', async () => {
  assert.equal($('net-status').textContent, 'Вы онлайн');
  online = false;
  win.dispatchEvent(new win.Event('offline'));
  assert.equal($('net-status').textContent, 'Вы офлайн');
  assert.ok($('net-status').classList.contains('offline'));
  online = true;
  win.dispatchEvent(new win.Event('online'));
  assert.equal($('net-status').textContent, 'Вы онлайн');
  assert.ok(!$('net-status').classList.contains('offline'));
});

test('синтетический офлайн-ответ 503 показывает понятное сообщение', async () => {
  responses['/api/news'] = () => jsonResponse({ offline: true, items: [] }, 503);
  $('refresh').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
  await settle();
  assert.match($('news-time').textContent, /Нет данных/);
  assert.equal($('news').children.length, 0);
});

test('сетевая ошибка не роняет страницу', async () => {
  responses['/api/tips'] = new Error('Failed to fetch');
  $('refresh').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
  await settle();
  assert.match($('tips-time').textContent, /Не удалось загрузить/);
  assert.ok($('news').children.length > 0);
});

test('регистрация Service Worker: статус со scope', async () => {
  win.dispatchEvent(new win.Event('load'));
  await settle();
  assert.match($('sw-status').textContent, /зарегистрирован, scope http:\/\/localhost:3000\//);
});

test('регистрация Service Worker: /sw.js и вывод ошибки', async () => {
  win.close();
  let registeredUrl;
  swRegister = async (url) => { registeredUrl = url; throw new Error('SecurityError'); };
  boot();
  win.eval(appSrc);
  win.dispatchEvent(new win.Event('load'));
  await settle();
  assert.equal(registeredUrl, '/sw.js');
  assert.match($('sw-status').textContent, /ошибка регистрации \(SecurityError\)/);
});

test('браузер без Service Worker: статус «не поддерживается»', async () => {
  win.close();
  boot({ serviceWorker: false });
  win.eval(appSrc);
  win.dispatchEvent(new win.Event('load'));
  await settle();
  assert.match($('sw-status').textContent, /не поддерживается/);
});

test('кнопка установки: скрыта, пока нет beforeinstallprompt', () => {
  assert.equal($('install').hidden, true);
});

test('beforeinstallprompt: баннер отменён, кнопка показана, клик вызывает prompt() и скрывает кнопку', async () => {
  let prompted = 0;
  const event = new win.Event('beforeinstallprompt', { cancelable: true });
  event.prompt = () => { prompted++; };
  event.userChoice = Promise.resolve({ outcome: 'accepted' });
  win.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
  assert.equal($('install').hidden, false);
  assert.equal($('install').textContent, 'Установить приложение');
  $('install').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
  await settle();
  assert.equal(prompted, 1);
  assert.equal($('install').hidden, true);
});

test('appinstalled скрывает кнопку установки', () => {
  const event = new win.Event('beforeinstallprompt', { cancelable: true });
  event.prompt = () => {};
  event.userChoice = new Promise(() => {});
  win.dispatchEvent(event);
  assert.equal($('install').hidden, false);
  win.dispatchEvent(new win.Event('appinstalled'));
  assert.equal($('install').hidden, true);
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ORIGIN = 'http://localhost:3000';
const swSource = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');
const abs = (u) => new URL(typeof u === 'string' ? u : u.url, ORIGIN).href;

function createWorker({ source = swSource, network } = {}) {
  const handlers = {};
  const stores = new Map();
  const log = { fetches: [], skipWaiting: 0, claim: 0 };

  function cacheApi(name) {
    if (!stores.has(name)) stores.set(name, new Map());
    const map = stores.get(name);
    return {
      async put(req, res) {
        if ((req.method || 'GET') !== 'GET') throw new TypeError('Request method must be GET');
        if (res.bodyUsed) throw new TypeError("Failed to execute 'put' on 'Cache': Response body is already used");
        map.set(abs(req), res);
      },
      async match(req) {
        const hit = map.get(abs(req));
        return hit ? hit.clone() : undefined;
      },
      async addAll(urls) {
        const responses = [];
        for (const u of urls) {
          const res = await fetchImpl({ url: abs(u), method: 'GET', mode: 'cors' });
          if (!res.ok) throw new TypeError(`addAll: bad response ${res.status} for ${u}`);
          responses.push([abs(u), res]);
        }
        for (const [k, v] of responses) map.set(k, v);
      },
      async keys() { return [...map.keys()]; }
    };
  }

  const caches = {
    async open(name) { return cacheApi(name); },
    async keys() { return [...stores.keys()]; },
    async delete(name) { return stores.delete(name); },
    async match(req) {
      for (const map of stores.values()) {
        const hit = map.get(abs(req));
        if (hit) return hit.clone();
      }
      return undefined;
    }
  };

  const fetchImpl = async (req) => {
    log.fetches.push(abs(req));
    return network(abs(req), req);
  };

  const sandbox = {
    self: {
      location: { origin: ORIGIN },
      addEventListener: (type, fn) => { handlers[type] = fn; },
      skipWaiting: () => { log.skipWaiting++; },
      clients: { claim: async () => { log.claim++; } }
    },
    caches,
    fetch: fetchImpl,
    Response, Request, URL, Promise, JSON, console
  };
  vm.runInNewContext(source, sandbox);

  function event(extra) {
    const waits = [];
    const ev = {
      waits,
      waitUntil(p) { waits.push(Promise.resolve(p)); },
      respondWith(p) { ev.responded = Promise.resolve(p); },
      ...extra
    };
    return ev;
  }

  return {
    stores, log, caches,
    async install() {
      const ev = event();
      handlers.install(ev);
      await Promise.all(ev.waits);
    },
    async activate() {
      const ev = event();
      handlers.activate(ev);
      await Promise.all(ev.waits);
    },
    fetchEvent(url, { method = 'GET', mode = 'cors' } = {}) {
      const ev = event({ request: { url: url.includes('://') ? url : ORIGIN + url, method, mode } });
      handlers.fetch(ev);
      return ev;
    },
    async request(url, opts) {
      const ev = this.fetchEvent(url, opts);
      if (!ev.responded) return { handled: false, ev };
      const res = await ev.responded;
      await Promise.all(ev.waits);
      return { handled: true, res, ev };
    },
    cacheKeys(name) { return stores.has(name) ? [...stores.get(name).keys()].map((k) => k.replace(ORIGIN, '')) : null; }
  };
}

const ok = (body, init) => new Response(body, { status: 200, ...init });
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
const allOk = (u) => ok(`content of ${u}`);
const offline = () => { throw new TypeError('Failed to fetch'); };

test('install: прекэширует весь App Shell в static-v1 и вызывает skipWaiting', async () => {
  const sw = createWorker({ network: allOk });
  await sw.install();
  const keys = sw.cacheKeys('static-v1');
  for (const p of ['/', '/index.html', '/offline.html', '/styles.css', '/app.js', '/manifest.webmanifest', '/icons/icon-192.png']) {
    assert.ok(keys.includes(p), p);
  }
  assert.equal(sw.log.skipWaiting, 1);
});

test('install: ошибка одного файла App Shell проваливает установку (addAll атомарен)', async () => {
  const sw = createWorker({ network: (u) => (u.endsWith('/app.js') ? new Response('', { status: 404 }) : ok('x')) });
  await assert.rejects(sw.install(), /addAll/);
  assert.equal(sw.log.skipWaiting, 0);
});

test('activate: удаляет старые кэши, оставляет текущие, вызывает clients.claim', async () => {
  const sw = createWorker({ network: allOk });
  await sw.install();
  await sw.caches.open('static-v0');
  await sw.caches.open('runtime-v0');
  await sw.caches.open('runtime-v1');
  await sw.caches.open('foreign-cache');
  await sw.activate();
  assert.deepEqual([...sw.stores.keys()].sort(), ['runtime-v1', 'static-v1']);
  assert.equal(sw.log.claim, 1);
});

test('смена CACHE_VERSION на v2: static-v1 удаляется, static-v2 остаётся', async () => {
  const v1 = createWorker({ network: allOk });
  await v1.install();
  const v2src = swSource.replace("const CACHE_VERSION = 'v1';", "const CACHE_VERSION = 'v2';");
  assert.notEqual(v2src, swSource);
  const v2 = createWorker({ source: v2src, network: allOk });
  for (const name of v1.stores.keys()) await v2.caches.open(name);
  await v2.install();
  await v2.activate();
  assert.deepEqual([...v2.stores.keys()].sort(), ['static-v2']);
});

test('fetch: не-GET запросы не перехватываются', async () => {
  const sw = createWorker({ network: allOk });
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    assert.equal((await sw.request('/api/news', { method })).handled, false, method);
  }
});

test('fetch: сторонние схемы и чужие домены не перехватываются', async () => {
  const sw = createWorker({ network: allOk });
  assert.equal((await sw.request('chrome-extension://abc/script.js')).handled, false);
  assert.equal((await sw.request('https://cdn.example.com/lib.js')).handled, false);
  assert.equal((await sw.request('http://localhost:4000/api/news')).handled, false);
});

test('fetch: неизвестные /api/ маршруты идут мимо кэша', async () => {
  const sw = createWorker({ network: allOk });
  assert.equal((await sw.request('/api/other')).handled, false);
});

test('навигация: онлайн отдаёт ответ сети', async () => {
  const sw = createWorker({ network: () => ok('NETWORK PAGE') });
  const { res } = await sw.request('/', { mode: 'navigate' });
  assert.equal(await res.text(), 'NETWORK PAGE');
});

test('навигация офлайн: страница из кэша, иначе offline.html', async () => {
  let isOffline = false;
  const sw = createWorker({ network: (u) => (isOffline ? offline() : ok(`cached ${u}`)) });
  await sw.install();
  isOffline = true;
  const home = await sw.request('/', { mode: 'navigate' });
  assert.match(await home.res.text(), /cached .*\/$/);
  const unknown = await sw.request('/about', { mode: 'navigate' });
  assert.match(await unknown.res.text(), /offline\.html/);
});

test('/api/news Network-First: онлайн свежие данные и запись в runtime-v1', async () => {
  const sw = createWorker({ network: () => json({ serverTime: 'T1', items: [1] }) });
  const { res } = await sw.request('/api/news');
  assert.equal((await res.json()).serverTime, 'T1');
  assert.deepEqual(sw.cacheKeys('runtime-v1'), ['/api/news']);
  const cached = await (await (await sw.caches.open('runtime-v1')).match('/api/news')).json();
  assert.equal(cached.serverTime, 'T1');
});

test('/api/news: каждый онлайн-запрос обновляет кэш, офлайн отдаёт последнюю версию', async () => {
  let time = 'T1';
  let isOffline = false;
  const sw = createWorker({ network: () => (isOffline ? offline() : json({ serverTime: time, items: [] })) });
  await sw.request('/api/news');
  time = 'T2';
  assert.equal((await (await sw.request('/api/news')).res.json()).serverTime, 'T2');
  isOffline = true;
  const res = (await sw.request('/api/news')).res;
  assert.equal(res.status, 200);
  assert.equal((await res.json()).serverTime, 'T2');
});

test('/api/news: сеть недоступна и кэш пуст даёт синтетический 503 JSON', async () => {
  const sw = createWorker({ network: offline });
  const { res } = await sw.request('/api/news');
  assert.equal(res.status, 503);
  assert.equal(res.headers.get('content-type'), 'application/json');
  assert.deepEqual(await res.json(), { offline: true, items: [] });
});

test('/api/news: ответ 500 не кэшируется; при наличии кэша отдаётся он', async () => {
  let fail = true;
  const sw = createWorker({ network: () => (fail ? json({ error: 'x' }, 500) : json({ serverTime: 'OK', items: [] })) });
  const first = (await sw.request('/api/news')).res;
  assert.equal(first.status, 500);
  assert.deepEqual(sw.cacheKeys('runtime-v1') || [], []);
  fail = false;
  await sw.request('/api/news');
  fail = true;
  const fallback = (await sw.request('/api/news')).res;
  assert.equal(fallback.status, 200);
  assert.equal((await fallback.json()).serverTime, 'OK');
});

test('/api/tips SWR: кэш пуст, ждёт сеть и кладёт ответ в кэш', async () => {
  const sw = createWorker({ network: () => json({ updatedAt: 'A', items: [1] }) });
  const { res } = await sw.request('/api/tips');
  assert.equal((await res.json()).updatedAt, 'A');
  assert.deepEqual(sw.cacheKeys('runtime-v1'), ['/api/tips']);
});

test('/api/tips SWR: есть кэш, отдаётся мгновенно, не дожидаясь медленной сети; кэш обновляется в фоне', async () => {
  let release;
  let version = 'A';
  let hold = false;
  const sw = createWorker({
    network: () => {
      const body = json({ updatedAt: version, items: [] });
      if (!hold) return body;
      return new Promise((resolve) => { release = () => resolve(body); });
    }
  });
  await sw.request('/api/tips');
  version = 'B';
  hold = true;
  const ev = sw.fetchEvent('/api/tips');
  const first = await ev.responded;
  assert.equal((await first.json()).updatedAt, 'A', 'сразу отдан старый кэш');
  assert.equal(ev.waits.length, 1, 'фоновое обновление зарегистрировано через waitUntil');
  hold = false;
  release();
  await Promise.all(ev.waits);
  const second = (await sw.request('/api/tips')).res;
  assert.equal((await second.json()).updatedAt, 'B', 'следующее открытие видит обновлённые данные');
});

test('/api/tips SWR: сеть упала при наличии кэша, кэш отдан, фоновая ошибка не ломает waitUntil', async () => {
  let isOffline = false;
  const sw = createWorker({ network: () => (isOffline ? offline() : json({ updatedAt: 'A', items: [] })) });
  await sw.request('/api/tips');
  isOffline = true;
  const { res, ev } = await sw.request('/api/tips');
  assert.equal((await res.json()).updatedAt, 'A');
  await assert.doesNotReject(Promise.all(ev.waits));
});

test('/api/tips SWR: сеть упала и кэш пуст, синтетический 503', async () => {
  const sw = createWorker({ network: offline });
  const { res } = await sw.request('/api/tips');
  assert.equal(res.status, 503);
  assert.equal((await res.json()).offline, true);
});

test('/api/tips SWR: 500 из сети не попадает в кэш', async () => {
  const sw = createWorker({ network: () => json({ e: 1 }, 500) });
  await sw.request('/api/tips');
  assert.deepEqual(sw.cacheKeys('runtime-v1') || [], []);
});

test('статика Cache-First: из кэша без обращения к сети', async () => {
  const sw = createWorker({ network: allOk });
  await sw.install();
  const before = sw.log.fetches.length;
  const { res } = await sw.request('/styles.css');
  assert.match(await res.text(), /styles\.css/);
  assert.equal(sw.log.fetches.length, before);
});

test('статика Cache-First: нет в кэше, грузится из сети и кладётся в static-v1', async () => {
  const sw = createWorker({ network: () => ok('NEW FILE') });
  const { res } = await sw.request('/extra.js');
  assert.equal(await res.text(), 'NEW FILE');
  assert.deepEqual(sw.cacheKeys('static-v1'), ['/extra.js']);
  const again = await sw.request('/extra.js');
  assert.equal(await again.res.text(), 'NEW FILE');
  assert.equal(sw.log.fetches.length, 1);
});

test('статика: 404 не кэшируется', async () => {
  const sw = createWorker({ network: () => new Response('nope', { status: 404 }) });
  const { res } = await sw.request('/missing.png');
  assert.equal(res.status, 404);
  assert.equal(sw.cacheKeys('static-v1'), null);
});

test('в sw.js используется response.clone() перед cache.put', () => {
  assert.match(swSource, /\.clone\(\)/);
  assert.match(swSource, /response\.ok/);
  assert.match(swSource, /event\.waitUntil/);
});

(() => {
  const $ = (id) => document.getElementById(id);
  const els = {
    net: $('net-status'),
    sw: $('sw-status'),
    refresh: $('refresh'),
    install: $('install'),
    news: $('news'),
    newsTime: $('news-time'),
    tips: $('tips'),
    tipsTime: $('tips-time')
  };

  let deferredPrompt = null;

  function formatTime(iso) {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? String(iso) : date.toLocaleTimeString('ru-RU');
  }

  function card(title, tag, text) {
    const div = document.createElement('div');
    div.className = 'card';
    const h3 = document.createElement('h3');
    h3.textContent = title;
    div.append(h3);
    if (tag) {
      const span = document.createElement('div');
      span.className = 'tag';
      span.textContent = tag;
      div.append(span);
    }
    const p = document.createElement('p');
    p.textContent = text;
    div.append(p);
    return div;
  }

  function showMessage(container, timeEl, text, isError) {
    container.replaceChildren();
    timeEl.textContent = text;
    timeEl.className = isError ? 'meta error' : 'meta';
  }

  async function load(url, container, timeEl, timeField, timeLabel, render) {
    try {
      const response = await fetch(url);
      const data = await response.json();
      if (!response.ok || data.offline) {
        showMessage(container, timeEl, 'Нет данных: вы офлайн и в кэше ничего нет', true);
        return;
      }
      container.replaceChildren(...data.items.map(render));
      timeEl.textContent = `${timeLabel}: ${formatTime(data[timeField])}`;
      timeEl.className = 'meta';
    } catch (err) {
      showMessage(container, timeEl, 'Не удалось загрузить данные', true);
    }
  }

  function loadAll() {
    return Promise.all([
      load('/api/news', els.news, els.newsTime, 'serverTime', 'Ответ сервера', (n) => card(n.title, n.category, n.summary)),
      load('/api/tips', els.tips, els.tipsTime, 'updatedAt', 'Справочник обновлён', (t) => card(t.title, '', t.text))
    ]);
  }

  function updateNetworkStatus() {
    const online = navigator.onLine;
    els.net.textContent = online ? 'Вы онлайн' : 'Вы офлайн';
    els.net.className = online ? 'badge' : 'badge offline';
  }

  async function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) {
      els.sw.textContent = 'Service Worker: не поддерживается браузером';
      return;
    }
    els.sw.textContent = 'Service Worker: регистрация...';
    try {
      const reg = await navigator.serviceWorker.register('/sw.js');
      els.sw.textContent = `Service Worker: зарегистрирован, scope ${reg.scope}`;
    } catch (err) {
      els.sw.textContent = `Service Worker: ошибка регистрации (${err.message})`;
    }
  }

  window.addEventListener('online', updateNetworkStatus);
  window.addEventListener('offline', updateNetworkStatus);

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event;
    els.install.hidden = false;
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    els.install.hidden = true;
  });

  els.install.addEventListener('click', async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    deferredPrompt = null;
    els.install.hidden = true;
  });

  els.refresh.addEventListener('click', loadAll);

  if (document.readyState === 'complete') registerServiceWorker();
  else window.addEventListener('load', registerServiceWorker);

  updateNetworkStatus();
  loadAll();
})();

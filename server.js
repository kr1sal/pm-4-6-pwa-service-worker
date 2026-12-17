const path = require('path');
const express = require('express');

const NEWS = [
  { id: 1, title: 'Node.js 22 получил долгосрочную поддержку', category: 'Backend', summary: 'Свежий LTS приносит стабильный fetch, встроенный тест-раннер и ускоренный запуск.' },
  { id: 2, title: 'Service Worker: как не сломать кэш при обновлении', category: 'PWA', summary: 'Версионирование кэшей и аккуратная активация нового воркера без потери данных.' },
  { id: 3, title: 'CSS Container Queries в продакшене', category: 'Frontend', summary: 'Компоненты адаптируются к контейнеру, а не к ширине окна браузера.' },
  { id: 4, title: 'TypeScript 5.x: что изменилось в выводе типов', category: 'TypeScript', summary: 'Улучшенное сужение типов и новые возможности для декораторов.' },
  { id: 5, title: 'IndexedDB против localStorage: что выбрать', category: 'Storage', summary: 'Сравнение объёмов, транзакций и производительности для офлайн-приложений.' },
  { id: 6, title: 'HTTP Range и потоковая отдача видео', category: 'Backend', summary: 'Как работает перемотка и почему браузер просит байты частями.' },
  { id: 7, title: 'Web Vitals: измеряем LCP и INP на реальных пользователях', category: 'Performance', summary: 'Полевые метрики помогают найти узкие места, невидимые в лаборатории.' },
  { id: 8, title: 'Доступность форм: ошибки, которые мы повторяем', category: 'A11y', summary: 'Подписи, фокус и сообщения об ошибках для скринридеров.' }
];

const TIPS = [
  { id: 1, title: 'Cache-First для статики', text: 'CSS, JS и иконки отдавайте из кэша мгновенно, а обновляйте сменой версии кэша.' },
  { id: 2, title: 'Network-First для данных', text: 'Ленты и заказы сначала запрашивайте у сети, кэш оставьте как запасной вариант.' },
  { id: 3, title: 'Клонируйте Response', text: 'Тело ответа читается один раз: в cache.put передавайте response.clone().' },
  { id: 4, title: 'sw.js в корне сайта', text: 'Scope воркера ограничен его папкой, поэтому файл кладут в корень.' },
  { id: 5, title: 'Не кэшируйте ошибки', text: 'Перед cache.put проверяйте response.ok, иначе закэшируете 404 и 500.' }
];

function randomDelay() {
  return 600 + Math.floor(Math.random() * 201);
}

function createApp({ publicDir = path.join(__dirname, 'public'), tipsDelayMs } = {}) {
  const app = express();

  app.get('/api/news', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ serverTime: new Date().toISOString(), items: NEWS });
  });

  app.get('/api/tips', (req, res) => {
    const delay = tipsDelayMs === undefined ? randomDelay() : tipsDelayMs;
    setTimeout(() => {
      res.set('Cache-Control', 'no-store');
      res.json({ updatedAt: new Date().toISOString(), items: TIPS });
    }, delay);
  });

  app.use(express.static(publicDir, {
    setHeaders(res, filePath) {
      if (path.basename(filePath) === 'sw.js') res.set('Cache-Control', 'no-cache');
    }
  }));

  return app;
}

if (require.main === module) {
  const port = process.env.PORT || 3000;
  createApp().listen(port, () => console.log(`http://localhost:${port}`));
}

module.exports = { createApp, NEWS, TIPS };

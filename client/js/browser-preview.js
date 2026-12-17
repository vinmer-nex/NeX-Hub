/* Мини-превью вкладки: снимок страницы, заголовок и адрес. */

import store from './store.js';
import { applyAppearance } from './appearance.js';
import { initI18n, t, onLanguageChanged } from './i18n/runtime.mjs';

await initI18n();

(function() {
  function syncAppearance() {
    store.themeMode = localStorage.getItem('themeMode') || 'light';
    store.accent = localStorage.getItem('accent') || 'clay';
    store.corners = localStorage.getItem('corners') || 'default';
    store.density = localStorage.getItem('density') || 'default';
    store.fontFamily = localStorage.getItem('fontFamily') || 'system';
    store.uiScale = 100;
    applyAppearance();
  }

  syncAppearance();

  window.addEventListener('storage', function(e) {
    if (!e.key) return;
    if (['themeMode', 'accent', 'corners', 'density', 'uiScale', 'fontFamily'].indexOf(e.key) !== -1) {
      syncAppearance();
    }
  });

  const api = window.nexhubPreview;
  const image = document.getElementById('mbpvImage');
  const empty = document.getElementById('mbpvEmpty');
  const favicon = document.getElementById('mbpvFavicon');
  const faviconEmpty = document.getElementById('mbpvFaviconEmpty');
  const titleEl = document.getElementById('mbpvTitle');
  const urlEl = document.getElementById('mbpvUrl');

  function prettyUrl(url) {
    const value = String(url || '');
    if (!value || value === 'about:blank' || /^chrome-error:/i.test(value)) return '';
    try {
      const parsed = new URL(value);
      if (/^file:/i.test(value)) {
        let file = parsed.pathname || '';
        try { file = decodeURIComponent(file); } catch (e) {}
        return file.replace(/^\/([a-zA-Z]:[\\/])/, '$1');
      }
      const tail = (parsed.pathname || '') + (parsed.search || '');
      return parsed.host + (tail === '/' ? '' : tail);
    } catch (e) {
      return value;
    }
  }

  image.addEventListener('error', function() {
    image.hidden = true;
    empty.hidden = false;
  });

  favicon.addEventListener('error', function() {
    favicon.hidden = true;
    faviconEmpty.hidden = false;
  });

  let lastData = null;

  function render(data) {
    if (!data) return;
    lastData = data;

    const title = String(data.title || '');
    titleEl.textContent = title || t('browser:preview.newTab');
    urlEl.textContent = prettyUrl(data.url) || t('browser:preview.startPage');

    if (data.thumb) {
      image.hidden = false;
      empty.hidden = true;
      if (image.getAttribute('src') !== data.thumb) image.src = data.thumb;
    } else {
      image.hidden = true;
      empty.hidden = false;
      image.removeAttribute('src');
    }

    if (data.favicon) {
      favicon.hidden = false;
      faviconEmpty.hidden = true;
      if (favicon.getAttribute('src') !== data.favicon) favicon.src = data.favicon;
    } else {
      favicon.hidden = true;
      faviconEmpty.hidden = false;
      favicon.removeAttribute('src');
    }
  }

  titleEl.textContent = t('browser:preview.newTab');

  onLanguageChanged(function() {
    if (lastData) render(lastData);
    else titleEl.textContent = t('browser:preview.newTab');
  });

  if (api && typeof api.onData === 'function') api.onData(render);
})();

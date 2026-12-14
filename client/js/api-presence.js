import api from './api.js';

// Состояние присутствия MCP/API приходит push-событием из main-процесса,
// а при старте один раз запрашивается вместе с настройками API.
let presence = null;
let eventsBound = false;

function notify() {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  window.dispatchEvent(new CustomEvent('nexhub:api-presence-changed'));
}

function apply(next) {
  presence = next && typeof next === 'object' ? next : null;
  startTicker();
  notify();
}

// Относительное время («4 мин назад») должно обновляться само, без клика
// по индикатору. Раз в полминуты пересчитываем подписи у всех подписчиков.
var tickTimer = null;
function startTicker() {
  if (tickTimer || typeof window === 'undefined') return;
  tickTimer = window.setInterval(function() {
    if (presence && presence.visible) notify();
  }, 30000);
}

function ensureEvents() {
  if (eventsBound) return;
  eventsBound = true;
  if (window.nexhub && typeof window.nexhub.onApiPresence === 'function') {
    window.nexhub.onApiPresence(apply);
  }
}

export function getApiPresence() {
  ensureEvents();
  return presence;
}

export async function refreshApiPresence() {
  ensureEvents();
  try {
    const data = await api.getApiSettings();
    const state = data && data.api ? data.api : data;
    apply(state && state.connections ? state.connections : null);
  } catch (e) {
    // Индикатор не критичен: при ошибке просто не показываем его.
  }
}

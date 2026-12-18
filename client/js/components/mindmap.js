import store from '../store.js';
import api from '../api.js';
import { svgIcon, escapeHTML, formatDate, formatDateAbsolute, formatFileSize, showToast } from '../utils/dom.js';
import { renderMarkdown, highlightText } from '../utils/format.js';
import { parseMindmapFiles } from '../utils/mindmap-files.js';
import { t, format, onLanguageChanged } from '../i18n/runtime.mjs';
import { fileIconName } from './attachments.js';
import { refsPreviewHTML } from './entity-refs.js';
import { showMenu } from './context-menu.js';
import { snapGuideSegment, nodeBox, measureGroupBox, bestSnapX, bestSnapY } from '../utils/mindmap-geometry.js';

var currentCleanup = null;
var mindmapInitToken = 0;
var mindMapMenuEl = null;
var previewEl = null;
var previewTimer = null;
var minimapRefreshTimer = null;
var showRootLinks = localStorage.getItem('mm_root_links') !== '0';
var showMinimap = localStorage.getItem('mm_minimap') !== '0';
var MM_VIEW_STORAGE_PREFIX = 'nexhub_mm_view_';

// ---- Кадровый планировщик Mind Map ----
// Геометрия обновляется не на каждое событие мыши, а один раз за кадр:
// обработчики только меняют данные, DOM обновляет flushMindMapFrame().
var mmFrameId = 0;

// Во время drag/pan/zoom слои получают will-change: transform, чтобы браузер
// вёл движение на композиторе; после взаимодействия класс снимается.
function setMindMapInteracting(data, on, compositing) {
  if (!data) return;
  var container = document.getElementById(data.containerId);
  if (!container) return;
  if (on) {
    data.interacting = true;
    container.classList.add('mm-interacting');
    if (compositing) container.classList.add('mm-compositing');
    return;
  }
  if (!data.interacting) return;
  data.interacting = false;
  container.classList.remove('mm-interacting');
  container.classList.remove('mm-compositing');
}

function requestMindMapFrame() {
  if (mmFrameId) return;
  mmFrameId = requestAnimationFrame(function() {
    mmFrameId = 0;
    if (window._mindmapData) flushMindMapFrame(window._mindmapData);
  });
}

// Помечает блоки, которые сдвинулись: связи, рамки групп и миникарта
// пересчитаются один раз в следующем кадре.
function markNodesDirty(data, ids) {
  if (!data || !ids) return;
  var map = data.dirtyNodeIds || (data.dirtyNodeIds = {});
  for (var i = 0; i < ids.length; i++) map[ids[i]] = true;
  requestMindMapFrame();
}

function flushMindMapFrame(data) {
  if (!data || data !== window._mindmapData) return;

  if (data.viewDirty) {
    data.viewDirty = false;
    updateTransform(document.getElementById('mindmapSvg'), document.getElementById('mindmapNodesLayer'), data);
  }

  if (data.dirtyEdgeIndex != null) {
    var edgeIndex = data.dirtyEdgeIndex;
    data.dirtyEdgeIndex = null;
    updateCustomEdge(data, edgeIndex);
  }

  var ids = data.dirtyNodeIds;
  if (ids) {
    data.dirtyNodeIds = null;
    var uniform = data.dragUniform || null;
    updateEdgesForNodes(data, ids, uniform);
    updateGroupFrames(data, ids, uniform);
    updateMinimapItems(data, ids);
  }
}

// Стабильные значения → ключи каталога `mindmap`. Подписи не берутся из
// CONFIG.STATUS_LABELS/PRIORITY_LABELS: там русский текст для ещё не
// мигрированных экранов, а карта должна следовать текущему языку.
var STATUS_KEYS = {
  active: 'mindmap:status.active',
  paused: 'mindmap:status.paused',
  done: 'mindmap:status.done',
  archive: 'mindmap:status.archive'
};

var PRIORITY_KEYS = {
  p0: 'mindmap:priority.p0',
  p1: 'mindmap:priority.p1',
  p2: 'mindmap:priority.p2',
  p3: 'mindmap:priority.p3',
  p4: 'mindmap:priority.p4'
};

function statusLabel(status) {
  var key = STATUS_KEYS[status];
  return key ? t(key) : (status || '');
}

function priorityLabel(priority) {
  var key = PRIORITY_KEYS[priority];
  return key ? t(key) : (priority || '');
}

function zoomLabelText(scale) {
  return format.formatPercent(scale, { maximumFractionDigits: 0 });
}

// Смена языка перерисовывает вкладку проекта, но попапы карты (превью блока,
// контекстные меню) живут в body и остались бы на старом языке.
onLanguageChanged(function() {
  if (typeof document === 'undefined') return;
  hideNodePreview();
  hideMindMapMenu(true);
  document.querySelectorAll('.mm-preview, .context-menu').forEach(function(node) { node.remove(); });
});

// Очередь сохранений Mind Map. Данные пишутся в проект сразу (чтобы перерисовка
// вкладки не взяла устаревшие координаты), а запросы уходят строго по очереди.
var mindmapSaveChain = Promise.resolve();

function persistMindMapField(proj, patch) {
  if (!proj || !proj.id) return mindmapSaveChain;
  for (var key in patch) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) proj[key] = patch[key];
  }
  var request;
  try {
    request = api.updateProject(proj.id, patch);
  } catch (e) {
    request = Promise.reject(e);
  }
  var done = request.then(function() {}, function(err) {
    console.warn('Mind map save failed:', err && err.message ? err.message : err);
  });
  mindmapSaveChain = mindmapSaveChain.then(function() { return done; });
  return done;
}

// Позиции после перетаскивания сохраняются с короткой паузой: серия быстрых
// drag-действий не плодит запросы, а последнее состояние всегда уходит.
// В памяти проекта строка обновляется сразу, поэтому перерисовка не возьмёт старое.
var pendingPositionSaves = {};

function flushPendingPositionSave(key) {
  var p = pendingPositionSaves[key];
  if (!p) return;
  clearTimeout(p.timer);
  delete pendingPositionSaves[key];
  persistMindMapField(p.proj, p.patch);
}

function flushPendingPositionSaves() {
  for (var key in pendingPositionSaves) flushPendingPositionSave(key);
}

function schedulePositionPersist(proj, patch) {
  var key = String(proj.id);
  var pending = pendingPositionSaves[key];
  if (pending) {
    clearTimeout(pending.timer);
    pending.patch = patch;
  } else {
    pending = pendingPositionSaves[key] = { proj: proj, patch: patch, timer: 0 };
  }
  pending.timer = setTimeout(function() { flushPendingPositionSave(key); }, 100);
}

// Дождаться всех незавершённых сохранений (используется перед перечитыванием проекта)
export function flushMindMapSaves() {
  flushPendingPositionSaves();
  return mindmapSaveChain;
}

// ---- Камера карты: scale + мировая точка в центре экрана ----
// Храним по проекту в localStorage: это UI-состояние, переживающее
// переключение вкладок, проектов и перезапуск приложения.
function loadSavedMindMapView(projId) {
  if (!projId) return null;
  try {
    var raw = localStorage.getItem(MM_VIEW_STORAGE_PREFIX + projId);
    if (!raw) return null;
    var view = JSON.parse(raw);
    if (!view ||
        typeof view.scale !== 'number' || !isFinite(view.scale) || view.scale <= 0 ||
        typeof view.cx !== 'number' || !isFinite(view.cx) ||
        typeof view.cy !== 'number' || !isFinite(view.cy)) {
      return null;
    }
    return {
      scale: Math.max(0.3, Math.min(2, view.scale)),
      cx: view.cx,
      cy: view.cy
    };
  } catch (e) {
    return null;
  }
}

function saveMindMapViewport(data) {
  if (!data || !data.proj || !data.proj.id || !data.viewportReady) return;
  if (!data.scale || !isFinite(data.scale) || data.scale <= 0) return;
  var w = data.viewW;
  var h = data.viewH;
  if (!w || !h) {
    var container = document.getElementById(data.containerId);
    if (!container) return;
    w = container.clientWidth;
    h = container.clientHeight;
    if (!w || !h) return;
    data.viewW = w;
    data.viewH = h;
  }
  var cx = (w / 2 - data.offsetX) / data.scale;
  var cy = (h / 2 - data.offsetY) / data.scale;
  if (!isFinite(cx) || !isFinite(cy)) return;
  try {
    localStorage.setItem(MM_VIEW_STORAGE_PREFIX + data.proj.id, JSON.stringify({
      scale: data.scale,
      cx: cx,
      cy: cy
    }));
  } catch (e) { /* localStorage может быть недоступен */ }
}

function scheduleMindMapViewportSave(data) {
  if (!data || !data.mounted) return;
  if (data.viewSaveTimer) clearTimeout(data.viewSaveTimer);
  data.viewSaveTimer = setTimeout(function() {
    data.viewSaveTimer = null;
    if (!data.mounted || data !== window._mindmapData) return;
    saveMindMapViewport(data);
  }, 180);
}

function destroyMindMap() {
  if (minimapRefreshTimer) { clearTimeout(minimapRefreshTimer); minimapRefreshTimer = null; }
  if (mmFrameId) { cancelAnimationFrame(mmFrameId); mmFrameId = 0; }
  mindmapInitToken++;
  if (currentCleanup) {
    try { currentCleanup(); } catch (e) {}
    currentCleanup = null;
  }
  var stale = window._mindmapData;
  if (stale) {
    if (stale.viewSaveTimer) { clearTimeout(stale.viewSaveTimer); stale.viewSaveTimer = null; }
    if (stale.interactTimer) { clearTimeout(stale.interactTimer); stale.interactTimer = null; }
    if (stale.minimapRebuild) stale.minimapRebuild = null;
    if (stale.token) stale.mounted = false;
  }
  var section = document.getElementById('mindmapSection');
  if (section && section.classList.contains('mm-fullscreen')) {
    section.classList.remove('mm-fullscreen');
    if (stale) stale.fullscreen = false;
  }
  hideMindMapMenu(true);
  hideNodePreview();
}

// Снимает карту перед уходом с вкладки/перерисовкой: сохраняет камеру
// и освобождает все слушатели, таймеры и наблюдатели.
export function unmountMindMap() {
  var data = window._mindmapData;
  if (data && data.mounted && data.viewportReady) saveMindMapViewport(data);
  if (data) data.mounted = false;
  flushPendingPositionSaves();
  destroyMindMap();
  if (window._mindmapData === data) window._mindmapData = null;
}

function hideNodePreview() {
  if (previewTimer) { clearTimeout(previewTimer); previewTimer = null; }
  if (previewEl) { previewEl.remove(); previewEl = null; }
}

function previewCard(icon, title, meta, bodyHTML, filesHTML) {
  var h = '<div class="mm-preview-head">' + svgIcon(icon, 'sm') + '<span>' + escapeHTML(title) + '</span></div>';
  if (meta) h += '<div class="mm-preview-meta">' + meta + '</div>';
  if (bodyHTML) h += '<div class="mm-preview-body">' + bodyHTML + '</div>';
  if (filesHTML) h += filesHTML;
  return h;
}

// Вложения сущности в превью узла
function previewAttachments(attachments, proj) {
  var list = Array.isArray(attachments) ? attachments : [];
  if (!list.length) return '';
  var files = proj.files || [];
  var rows = list.map(function(a) {
    var name, missing;
    if (a.kind === 'upload') {
      var f = files.filter(function(x) { return x.id === a.id; })[0];
      name = f ? f.original_name : (a.name || t('mindmap:preview.unknownFile', { id: a.id }));
      missing = !f || a.missing;
    } else {
      name = a.name || a.path;
      missing = a.missing;
    }
    return '<div class="mm-preview-file' + (missing ? ' missing' : '') + '">' +
      svgIcon(fileIconName(name), 'sm') + ' <span>' + escapeHTML(name) + '</span></div>';
  }).join('');
  return '<div class="mm-preview-files"><div class="mm-preview-files-label">' + svgIcon('file', 'sm') + ' ' + escapeHTML(t('mindmap:preview.attachments')) + '</div>' + rows + '</div>';
}

function nodeIconName(n) {
  if (n.isRoot) return 'mindmap';
  if (n.type === 'heading') return 'layers';
  if (n.type === 'note') return 'note';
  if (n.type === 'checklist') return 'check';
  if (n.type === 'milestone') return 'flag';
  if (n.type === 'version') return 'git-branch';
  return 'file';
}

// Переход из блока карты к сущности на её вкладке (с прокруткой и подсветкой).
function openMindMapEntity(type, id) {
  if (id == null) return;
  import('./project-detail.js').then(function(m) {
    if (m && typeof m.navigateToRef === 'function') m.navigateToRef(type, id);
  });
}

function buildNodeHTML(n) {
  var iconName = nodeIconName(n);
  var cls = 'mindmap-node' + (n.isRoot ? ' root' : '') + (n.type === 'heading' ? ' heading' : '');
  var disp = n.hidden ? 'display:none;' : '';
  var accent = n.color || (n.isRoot ? '#a45f2c' : '#858177');

  var h = '<div class="' + cls + '" id="mm_' + n.id + '" style="left:' + n.x + 'px;top:' + n.y + 'px;--mm-accent:' + accent + ';' + disp + '" data-node-id="' + n.id + '">';
  h += '<span class="mm-node-icon">' + svgIcon(iconName, 'sm') + '</span>';
  h += '<span class="mm-node-main">';
  h += '<span class="mm-node-label">' + escapeHTML(n.label) + '</span>';
  if (n.sub) h += '<span class="mm-node-meta">' + escapeHTML(n.sub) + '</span>';
  h += '</span>';
  if (n.type === 'heading') {
    h += '<span class="mm-node-chevron" title="' + escapeHTML(t(n.collapsed ? 'mindmap:node.heading.expandTitle' : 'mindmap:node.heading.collapseTitle')) + '">' + svgIcon(n.collapsed ? 'chevron-right' : 'chevron-down', 'sm') + '</span>';
  }
  h += '</div>';
  return h;
}

function isHeading(n) { return n && n.type === 'heading'; }

var GROUP_COLORS = ['#4f7a57', '#6b6a86', '#a45f2c', '#4d7a72', '#9a5b6b'];

function groupColor(id) {
  var h = 0;
  var key = String(id || '');
  for (var i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) | 0;
  return GROUP_COLORS[Math.abs(h) % GROUP_COLORS.length];
}

// Готовый rgba для полупрозрачных заливок групп: не гоняем color-mix
// через style recalc на каждом кадре перетаскивания.
function hexToRgba(hex, alpha) {
  var m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return 'rgba(0, 0, 0, ' + alpha + ')';
  var n = parseInt(m[1], 16);
  return 'rgba(' + ((n >> 16) & 255) + ', ' + ((n >> 8) & 255) + ', ' + (n & 255) + ', ' + alpha + ')';
}

// ===================== Мини-карта и масштаб =====================

// Габариты группы для миникарты (те же грубые отступы, что и раньше).
function minimapGroupBounds(data, h) {
  var hnode = getMmNode(data, h.id);
  if (!hnode || hnode.hidden) return null;
  var childIds = h.children || [];
  var l = hnode.x - 60, r = hnode.x + 60, t = hnode.y - 30, b = hnode.y + 30;
  var count = 0;
  for (var i = 0; i < childIds.length; i++) {
    var kn = getMmNode(data, childIds[i]);
    if (!kn || kn.hidden) continue;
    count++;
    if (kn.x - 60 < l) l = kn.x - 60;
    if (kn.x + 60 > r) r = kn.x + 60;
    if (kn.y - 30 < t) t = kn.y - 30;
    if (kn.y + 30 > b) b = kn.y + 30;
  }
  if (!count) return null;
  return { l: l, t: t, r: r, b: b };
}

function buildMinimap(data) {
  data = data || window._mindmapData;
  var inner = document.getElementById('mmMinimapInner');
  if (!inner || !data || !data.nodes) return;

  var w = inner.clientWidth;
  var h = inner.clientHeight;
  if (!w || !h) return;

  var visible = [];
  for (var vi = 0; vi < data.nodes.length; vi++) {
    if (!data.nodes[vi].hidden) visible.push(data.nodes[vi]);
  }
  if (!visible.length) {
    inner.textContent = '';
    data.minimap = null;
    data.minimapEls = null;
    data.minimapViewportState = null;
    return;
  }

  var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (var i = 0; i < visible.length; i++) {
    var n = visible[i];
    minX = Math.min(minX, n.x - 60);
    maxX = Math.max(maxX, n.x + 60);
    minY = Math.min(minY, n.y - 30);
    maxY = Math.max(maxY, n.y + 30);
  }

  var bw = Math.max(1, maxX - minX);
  var bh = Math.max(1, maxY - minY);
  var pad = 9;
  var scale = Math.min((w - pad * 2) / bw, (h - pad * 2) / bh);
  if (!isFinite(scale) || scale <= 0) scale = 1;
  var ox = (w - bw * scale) / 2 - minX * scale;
  var oy = (h - bh * scale) / 2 - minY * scale;
  data.minimap = { scale: scale, ox: ox, oy: oy };

  function mx(x) { return x * scale + ox; }
  function my(y) { return y * scale + oy; }

  // Переиспользуем DOM миникарты между пересборками: меньше парсинга и мусора.
  var els = data.minimapEls;
  if (!els || !els.viewport || !inner.contains(els.viewport)) {
    inner.textContent = '';
    var vp = document.createElement('div');
    vp.className = 'mm-minimap-viewport';
    vp.id = 'mmMinimapViewport';
    inner.appendChild(vp);
    els = data.minimapEls = { groups: {}, dots: {}, dotBase: {}, groupBoxes: {}, viewport: vp };
    data.minimapViewportState = null;
  }

  var activeGroups = {};
  // Рамки групп — как на самом полотне
  for (var g = 0; g < (data.headings || []).length; g++) {
    var hd = data.headings[g];
    var box = minimapGroupBounds(data, hd);
    if (!box) continue;
    activeGroups[hd.id] = true;
    var groupEl = els.groups[hd.id];
    if (!groupEl) {
      groupEl = document.createElement('div');
      groupEl.className = 'mm-minimap-group';
      var gc = groupColor(hd.id);
      groupEl.style.borderColor = gc;
      groupEl.style.background = hexToRgba(gc, 0.14);
      // Рамки всегда под точками, даже если добавлены позже.
      var firstDot = inner.querySelector('.mm-minimap-dot');
      inner.insertBefore(groupEl, firstDot || els.viewport);
      els.groups[hd.id] = groupEl;
    }
    groupEl.style.display = '';
    groupEl.style.left = mx(box.l) + 'px';
    groupEl.style.top = my(box.t) + 'px';
    groupEl.style.width = ((box.r - box.l) * scale) + 'px';
    groupEl.style.height = ((box.b - box.t) * scale) + 'px';
    els.groupBoxes[hd.id] = { l: box.l, t: box.t, r: box.r, b: box.b };
  }
  for (var staleG in els.groups) {
    if (!activeGroups[staleG]) {
      els.groups[staleG].remove();
      delete els.groups[staleG];
      delete els.groupBoxes[staleG];
    }
  }

  var activeDots = {};
  // Точки блоков
  for (var d = 0; d < visible.length; d++) {
    var nd = visible[d];
    activeDots[nd.id] = true;
    var dot = els.dots[nd.id];
    if (!dot) {
      dot = document.createElement('div');
      dot.className = 'mm-minimap-dot' + (nd.isRoot ? ' root' : '');
      dot.style.background = nd.isRoot ? (nd.color || '#a45f2c') : nd.color;
      inner.insertBefore(dot, els.viewport);
      els.dots[nd.id] = dot;
    }
    dot.style.left = mx(nd.x) + 'px';
    dot.style.top = my(nd.y) + 'px';
    dot.style.translate = '';
    els.dotBase[nd.id] = { x: nd.x, y: nd.y };
  }
  for (var staleD in els.dots) {
    if (!activeDots[staleD]) {
      els.dots[staleD].remove();
      delete els.dots[staleD];
      delete els.dotBase[staleD];
    }
  }

  updateMinimapViewport(data);
}

// Точечное обновление миникарты во время перетаскивания.
// Точки двигаются через translate (композитор), без записи left/top.
function updateMinimapItems(data, ids) {
  var mm = data.minimap;
  var els = data.minimapEls;
  if (!mm || !els) return;

  var headingSet = {};
  for (var id in ids) {
    var n = getMmNode(data, id);
    if (!n) continue;
    var dot = els.dots[id];
    var base = els.dotBase[id];
    if (dot && base && !n.hidden) {
      dot.style.translate = ((n.x - base.x) * mm.scale) + 'px ' + ((n.y - base.y) * mm.scale) + 'px';
    }
    if (isHeading(n)) headingSet[n.id] = true;
    else if (n.parent) headingSet[n.parent] = true;
  }

  for (var hid in headingSet) {
    var groupEl = els.groups[hid];
    var heading = data.headingById && data.headingById[hid];
    if (!groupEl || !heading) continue;
    var box = minimapGroupBounds(data, heading);
    if (!box) {
      if (groupEl.style.display !== 'none') groupEl.style.display = 'none';
      continue;
    }
    var prev = els.groupBoxes[hid];
    if (prev && prev.l === box.l && prev.t === box.t && prev.r === box.r && prev.b === box.b && groupEl.style.display !== 'none') {
      continue;
    }
    els.groupBoxes[hid] = { l: box.l, t: box.t, r: box.r, b: box.b };
    if (groupEl.style.display === 'none') groupEl.style.display = '';
    groupEl.style.left = (box.l * mm.scale + mm.ox) + 'px';
    groupEl.style.top = (box.t * mm.scale + mm.oy) + 'px';
    groupEl.style.width = ((box.r - box.l) * mm.scale) + 'px';
    groupEl.style.height = ((box.b - box.t) * mm.scale) + 'px';
  }
}

function updateMinimapViewport(data) {
  if (!data || !data.minimap) return;
  var vp = (data.minimapEls && data.minimapEls.viewport) || document.getElementById('mmMinimapViewport');
  if (!vp) return;

  var w = data.viewW;
  var h = data.viewH;
  if (!w || !h) {
    var container = document.getElementById(data.containerId);
    if (!container) return;
    w = container.clientWidth;
    h = container.clientHeight;
    data.viewW = w;
    data.viewH = h;
  }

  var mm = data.minimap;
  var x0 = (-data.offsetX) / data.scale;
  var y0 = (-data.offsetY) / data.scale;
  var x1 = (w - data.offsetX) / data.scale;
  var y1 = (h - data.offsetY) / data.scale;
  var tx = x0 * mm.scale + mm.ox;
  var ty = y0 * mm.scale + mm.oy;
  var vw = Math.max(6, (x1 - x0) * mm.scale);
  var vh = Math.max(6, (y1 - y0) * mm.scale);

  var st = data.minimapViewportState || (data.minimapViewportState = {});
  if (st.tx !== tx || st.ty !== ty) {
    st.tx = tx;
    st.ty = ty;
    vp.style.transform = 'translate3d(' + tx + 'px, ' + ty + 'px, 0)';
  }
  if (st.w !== vw) { st.w = vw; vp.style.width = vw + 'px'; }
  if (st.h !== vh) { st.h = vh; vp.style.height = vh + 'px'; }
}

function scheduleMinimapRefresh(data) {
  var target = data || window._mindmapData;
  if (minimapRefreshTimer) clearTimeout(minimapRefreshTimer);
  minimapRefreshTimer = setTimeout(function() {
    minimapRefreshTimer = null;
    if (target !== window._mindmapData) return;
    if (showMinimap) buildMinimap(target);
  }, 90);
}

function applyMinimapVisibility() {
  var hud = document.getElementById('mmHud');
  if (hud) hud.classList.toggle('minimap-hidden', !showMinimap);
  var btn = document.querySelector('#mmHud [data-mm-action="minimap"]');
  if (btn) {
    btn.classList.toggle('active', showMinimap);
    btn.title = t(showMinimap ? 'mindmap:hud.minimap.hide' : 'mindmap:hud.minimap.show');
  }
}

function setMinimapVisible(on) {
  showMinimap = !!on;
  localStorage.setItem('mm_minimap', showMinimap ? '1' : '0');
  applyMinimapVisibility();
  var data = window._mindmapData;
  if (showMinimap && data) {
    // Панель только что появилась — размеры станут доступны на следующем кадре
    setTimeout(function() { buildMinimap(window._mindmapData); }, 20);
  }
}

function zoomMindMapBy(factor) {
  var data = window._mindmapData;
  var containerEl = data ? document.getElementById(data.containerId) : null;
  if (!data || !containerEl) return;
  var svgEl = document.getElementById('mindmapSvg');
  var nodesLayer = document.getElementById('mindmapNodesLayer');
  var cx = containerEl.clientWidth / 2;
  var cy = containerEl.clientHeight / 2;
  var newScale = Math.max(0.3, Math.min(2, data.scale * factor));
  if (newScale === data.scale) return;
  var k = newScale / data.scale;
  data.offsetX = cx - (cx - data.offsetX) * k;
  data.offsetY = cy - (cy - data.offsetY) * k;
  data.scale = newScale;
  updateTransform(svgEl, nodesLayer, data);
  saveMindMapViewport(data);
}

function setMindMapFullscreen(on) {
  var section = document.getElementById('mindmapSection');
  var data = window._mindmapData;
  if (!section) return;

  section.classList.toggle('mm-fullscreen', !!on);
  if (data) data.fullscreen = !!on;

  var btn = document.querySelector('#mmHud [data-mm-action="fullscreen"]');
  if (btn) {
    btn.innerHTML = svgIcon(on ? 'collapse' : 'expand', 'sm');
    btn.title = t(on ? 'mindmap:hud.fullscreen.exit' : 'mindmap:hud.fullscreen.enter');
    btn.classList.toggle('active', !!on);
  }

  var target = data;
  setTimeout(function() {
    if (!target || target !== window._mindmapData || !target.mounted) return;
    var s = document.getElementById('mindmapSection');
    var stillOn = !!(s && s.classList.contains('mm-fullscreen'));
    if (s && stillOn !== !!on) return;
    // Размер контейнера изменился — сохраняем ту же область карты в центре,
    // не сбрасывая масштаб и не «телепортируя» камеру.
    reconcileMindMapViewport(target);
    if (on) buildMinimap(target);
    else {
      try { window.dispatchEvent(new Event('resize')); } catch (e) {}
    }
  }, 80);
}

// Пересчитывает видимость детей свёрнутых групп.
// Возвращает карту блоков, которые стали видимыми: им нужно обновить
// геометрию связей (пока блок был скрыт, его размеры не измерялись).
function applyHiddenStates(data) {
  if (!data || !data.headings) return null;
  var hidden = {};
  for (var i = 0; i < data.headings.length; i++) {
    var h = data.headings[i];
    if (!h.collapsed) continue;
    var kids = h.children || [];
    for (var j = 0; j < kids.length; j++) hidden[kids[j]] = true;
  }
  var shown = null;
  for (var k = 0; k < data.nodes.length; k++) {
    var n = data.nodes[k];
    if (isHeading(n) || n.isRoot) continue;
    var nowHidden = !!hidden[n.id];
    var wasHidden = !!n.hidden;
    n.hidden = nowHidden;
    if (wasHidden && !nowHidden) {
      if (!shown) shown = {};
      shown[n.id] = true;
    }
    var el = (data.nodeEls && data.nodeEls[n.id]) || document.getElementById('mm_' + n.id);
    if (el) {
      var disp = nowHidden ? 'none' : '';
      if (el.style.display !== disp) el.style.display = disp;
    }
  }
  return shown;
}

// Заголовки групп, которых касается изменение набора блоков.
// null — значит «все группы» (полный пересчёт).
function affectedGroupIds(data, ids) {
  if (!ids) return null;
  var set = {};
  for (var id in ids) {
    var n = getMmNode(data, id);
    if (!n) continue;
    if (isHeading(n)) set[n.id] = true;
    else if (n.parent) set[n.parent] = true;
  }
  return set;
}

var MM_GROUP_PADS = { padX: 22, padTop: 14, padBottom: 18 };

function ensureGroupFrame(data, layer, headingId) {
  var frames = data.groupFrames;
  if (!frames) {
    frames = data.groupFrames = {};
    var existing = layer.querySelectorAll('.mm-group-frame');
    for (var e = 0; e < existing.length; e++) frames[existing[e].dataset.headingId] = existing[e];
  }
  var f = frames[headingId];
  if (f) return f;
  f = document.createElement('div');
  f.className = 'mm-group-frame';
  f.dataset.headingId = headingId;
  var gc = groupColor(headingId);
  f.style.borderColor = gc;
  f.style.background = hexToRgba(gc, 0.08);
  f.style.display = 'none';
  layer.insertBefore(f, layer.firstChild);
  frames[headingId] = f;
  return f;
}

function setGroupFrameHidden(f, st) {
  if (st.display !== 'none') {
    f.style.display = 'none';
    st.display = 'none';
  }
}

// Рамки групп: огибают заголовок и видимых детей.
// changedIds (необязательный набор id) ограничивает пересчёт затронутыми группами.
// uniform ({dx, dy, ids}) — группа целиком сдвигается при drag: рамка едет
// композитором через transform, без записи left/top/width/height каждый кадр.
function updateGroupFrames(data, changedIds, uniform) {
  if (!data || !data.headings) return;
  var layer = document.getElementById('mindmapNodesLayer');
  if (!layer) return;
  // Во время активного перетаскивания полный пересчёт не должен терять
  // композитный сдвиг уже сдвинутой группы.
  if (!uniform && data.dragNode && data.dragUniform) uniform = data.dragUniform;

  var frames = data.groupFrames;
  if (!frames) {
    frames = data.groupFrames = {};
    var existing = layer.querySelectorAll('.mm-group-frame');
    for (var e = 0; e < existing.length; e++) frames[existing[e].dataset.headingId] = existing[e];
  }
  var states = data.groupFrameState || (data.groupFrameState = {});
  var only = affectedGroupIds(data, changedIds);

  for (var i = 0; i < data.headings.length; i++) {
    var h = data.headings[i];
    if (only && !only[h.id]) continue;
    var hnode = getMmNode(data, h.id);
    if (!hnode) continue;

    var childIds = h.children || [];
    var childNodes = [];
    nodeSize(data, hnode);
    for (var ci = 0; ci < childIds.length; ci++) {
      var cn = getMmNode(data, childIds[ci]);
      if (cn && !cn.hidden) {
        nodeSize(data, cn);
        childNodes.push(cn);
      }
    }

    if (h.collapsed || !childNodes.length) {
      var hiddenFrame = frames[h.id];
      if (hiddenFrame) {
        var hiddenState = states[h.id] || (states[h.id] = {});
        setGroupFrameHidden(hiddenFrame, hiddenState);
      }
      continue;
    }

    var f = ensureGroupFrame(data, layer, h.id);
    var st = states[h.id] || (states[h.id] = {});
    if (st.display !== '') {
      f.style.display = '';
      st.display = '';
    }

    // Группа целиком едет с одинаковым смещением: геометрия рамки не меняется.
    if (uniform && uniform.ids && uniform.ids[h.id]) {
      var allMoved = true;
      for (var mi = 0; mi < childNodes.length; mi++) {
        if (!uniform.ids[childNodes[mi].id]) { allMoved = false; break; }
      }
      if (allMoved) {
        if (st.tx !== uniform.dx || st.ty !== uniform.dy || !st.transformed) {
          f.style.transform = 'translate3d(' + uniform.dx + 'px, ' + uniform.dy + 'px, 0)';
          st.tx = uniform.dx;
          st.ty = uniform.dy;
          st.transformed = true;
        }
        continue;
      }
    }

    if (st.tx || st.ty) {
      f.style.transform = '';
      st.tx = 0;
      st.ty = 0;
      st.transformed = false;
    } else if (st.transformed) {
      f.style.transform = '';
      st.transformed = false;
    }

    var box = measureGroupBox(hnode, childNodes, data.nodeSizes, MM_GROUP_PADS);
    if (!box) continue;

    if (st.left !== box.left) { st.left = box.left; f.style.left = box.left + 'px'; }
    if (st.top !== box.top) { st.top = box.top; f.style.top = box.top + 'px'; }
    if (st.width !== box.width) { st.width = box.width; f.style.width = box.width + 'px'; }
    if (st.height !== box.height) { st.height = box.height; f.style.height = box.height + 'px'; }
  }
}

// Определяет, в какую группу попал узел (по центру)
function findGroupAt(data, x, y) {
  if (!data.headings) return null;
  for (var i = 0; i < data.headings.length; i++) {
    var h = data.headings[i];
    var hnode = getMmNode(data, h.id);
    if (!hnode) continue;
    var childIds = h.children || [];
    var visibleKids = [];
    for (var vi = 0; vi < childIds.length; vi++) {
      var vn = getMmNode(data, childIds[vi]);
      if (vn && !vn.hidden) visibleKids.push(vn);
    }
    var pad = visibleKids.length ? 22 : 46;
    nodeSize(data, hnode);
    var hb = nodeBox(hnode, data.nodeSizes);
    if (x >= hb.l - pad && x <= hb.r + pad && y >= hb.t - pad && y <= hb.b + pad) return h;
    for (var c = 0; c < visibleKids.length; c++) {
      nodeSize(data, visibleKids[c]);
      var cb = nodeBox(visibleKids[c], data.nodeSizes);
      if (x >= cb.l - pad && x <= cb.r + pad && y >= cb.t - pad && y <= cb.b + pad) return h;
    }
  }
  return null;
}

function setNodeParent(data, nodeId, headingId) {
  var node = findNode(data.nodes, nodeId);
  if (!node || isHeading(node) || node.isRoot) return;
  // Убираем из прежней группы
  for (var i = 0; i < data.headings.length; i++) {
    var kids = data.headings[i].children || [];
    var idx = kids.indexOf(nodeId);
    if (idx >= 0) kids.splice(idx, 1);
  }
  node.parent = null;
  if (headingId) {
    var h = data.headings.filter(function(x) { return x.id === headingId; })[0];
    if (h) {
      h.children = h.children || [];
      if (h.children.indexOf(nodeId) < 0) h.children.push(nodeId);
      node.parent = headingId;
    }
  }
  refreshHeadingBadges(data);
  saveMindMapHeadings();
}

// Распускает все блоки из группы (заголовок остаётся, блоки освобождаются)
function ungroupHeading(headingId) {
  var data = window._mindmapData;
  if (!data) return;
  var h = (data.headings || []).filter(function(x) { return x.id === headingId; })[0];
  if (!h) return;
  (h.children || []).forEach(function(cid) {
    var n = findNode(data.nodes, cid);
    if (n) n.parent = null;
  });
  h.children = [];
  h.collapsed = false;
  refreshHeadingBadges(data);
  applyHiddenStates(data);
  updateGroupFrames(data);
  updateSvgLines(data);
  saveMindMapHeadings();
}

// ===================== Режим выделения блоков =====================

function selectedIds(data) {
  var out = [];
  if (!data || !data.selected) return out;
  for (var k in data.selected) {
    if (data.selected[k]) out.push(k);
  }
  return out;
}

function enterSelectMode(nodeId) {
  var data = window._mindmapData;
  if (!data) return;
  hideMindMapMenu();
  data.selectMode = true;
  data.selected = {};
  if (nodeId) {
    var n = findNode(data.nodes, nodeId);
    if (n && !n.isRoot && !isHeading(n)) data.selected[nodeId] = true;
  }
  applySelectionUI(data);
}

function exitSelectMode() {
  var data = window._mindmapData;
  if (!data) return;
  data.selectMode = false;
  data.selected = {};
  hideMindMapMenu();
  applySelectionUI(data);
}

function toggleNodeSelected(nodeId) {
  var data = window._mindmapData;
  if (!data || !data.selectMode) return;
  if (data.selected[nodeId]) delete data.selected[nodeId];
  else data.selected[nodeId] = true;
  if (!selectedIds(data).length) { exitSelectMode(); return; }
  applySelectionUI(data);
}

// Отрисовка чекбоксов и панели действий
function applySelectionUI(data) {
  var container = document.getElementById(data.containerId);
  if (!container) return;
  container.classList.toggle('mm-selecting', !!data.selectMode);

  var nodeEls = container.querySelectorAll('.mindmap-node');
  for (var i = 0; i < nodeEls.length; i++) {
    var el = nodeEls[i];
    var nid = el.dataset.nodeId;
    var node = getMmNode(data, nid);
    var selectable = data.selectMode && node && !node.isRoot && !isHeading(node);
    var check = el.querySelector('.mm-node-check');
    if (selectable) {
      if (!check) {
        check = document.createElement('span');
        check.className = 'mm-node-check';
        el.insertBefore(check, el.firstChild);
      }
      check.innerHTML = data.selected[nid] ? svgIcon('check', 'sm') : '';
      el.classList.toggle('mm-selected', !!data.selected[nid]);
    } else {
      if (check) check.remove();
      el.classList.remove('mm-selected');
    }
  }
  renderMmSelectionBar(data);
  // Чекбоксы меняют ширину карточек — размеры и рамки групп пересчитываем.
  scheduleNodeMeasure(data);
}

function renderMmSelectionBar(data) {
  var container = document.getElementById(data.containerId);
  if (!container) return;
  var bar = container.querySelector('.mm-selection-bar');
  if (!data.selectMode) { if (bar) bar.remove(); return; }
  if (!bar) {
    bar = document.createElement('div');
    bar.className = 'mm-selection-bar';
    container.appendChild(bar);
  }

  var ids = selectedIds(data);
  var count = ids.length;
  var hasGroups = (data.headings || []).length > 0;
  var canUngroup = ids.some(function(id) { var n = getMmNode(data, id); return n && n.parent; });

  var html = '';
  html += '<div class="selection-info"><span class="selection-badge">' + escapeHTML(format.formatNumber(count)) + '</span> <span>' + escapeHTML(t('mindmap:selection.label')) + '</span></div>';
  html += '<div class="selection-actions">';
  html += '<button class="btn btn-sm btn-secondary" id="mmSelGroup"' + (hasGroups ? '' : ' disabled') + '>' + svgIcon('layers', 'sm') + ' ' + escapeHTML(t('mindmap:selection.addToGroup')) + '</button>';
  if (canUngroup) {
    html += '<button class="btn btn-sm btn-secondary" id="mmSelUngroup">' + svgIcon('x', 'sm') + ' ' + escapeHTML(t('mindmap:selection.removeFromGroup')) + '</button>';
  }
  if (count === 1) {
    html += '<button class="btn btn-sm btn-secondary" id="mmSelLink">' + svgIcon('git-branch', 'sm') + ' ' + escapeHTML(t('mindmap:selection.link')) + '</button>';
  }
  html += '<button class="btn btn-sm btn-danger" id="mmSelDelete">' + svgIcon('trash', 'sm') + ' ' + escapeHTML(t('mindmap:selection.delete')) + '</button>';
  html += '<button class="btn btn-sm btn-tertiary" id="mmSelCancel">' + escapeHTML(t('mindmap:selection.cancel')) + '</button>';
  html += '</div>';
  bar.innerHTML = html;

  var groupBtn = bar.querySelector('#mmSelGroup');
  if (groupBtn && hasGroups) groupBtn.addEventListener('click', function(e) { e.stopPropagation(); openMmGroupMenu(groupBtn, data); });
  var unBtn = bar.querySelector('#mmSelUngroup');
  if (unBtn) unBtn.addEventListener('click', function() { ungroupSelected(data); });
  var linkBtn = bar.querySelector('#mmSelLink');
  if (linkBtn) linkBtn.addEventListener('click', function() { var id = selectedIds(data)[0]; exitSelectMode(); enterLinkMode(id); });
  var delBtn = bar.querySelector('#mmSelDelete');
  if (delBtn) delBtn.addEventListener('click', function() { deleteSelectedNodes(); });
  var cancelBtn = bar.querySelector('#mmSelCancel');
  if (cancelBtn) cancelBtn.addEventListener('click', function() { exitSelectMode(); });
}

function openMmGroupMenu(anchor, data) {
  hideMindMapMenu(true);
  var menu = document.createElement('div');
  menu.className = 'context-menu';
  var groups = data.headings || [];
  groups.forEach(function(h) {
    addMenuItem(menu, h.label, 'layers', function() { assignSelectedToGroup(data, h.id); });
  });
  if (groups.length) {
    var sep = document.createElement('div');
    sep.className = 'context-menu-separator';
    menu.appendChild(sep);
  }
  addMenuItem(menu, t('mindmap:menu.createGroup'), 'layers', function() { createGroupForSelected(data); });

  var r = anchor.getBoundingClientRect();
  mountMenu({ clientX: r.left, clientY: r.top }, menu, 220);
  var mr = menu.getBoundingClientRect();
  menu.style.top = Math.max(8, r.top - mr.height - 8) + 'px';
  menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - mr.width - 10)) + 'px';
}

function assignSelectedToGroup(data, headingId) {
  var ids = selectedIds(data);
  ids.forEach(function(id) { setNodeParent(data, id, headingId); });
  applyHiddenStates(data);
  updateGroupFrames(data);
  updateSvgLines(data);
  showToast(t('mindmap:toast.grouped', { count: ids.length }));
  applySelectionUI(data);
}

function createGroupForSelected(data) {
  var ids = selectedIds(data);
  if (!ids.length) return;
  var pts = ids.map(function(id) { return findNode(data.nodes, id); }).filter(Boolean);
  var cx = data.centerX, topY = data.centerY;
  if (pts.length) {
    var sumX = 0, minY = Infinity;
    pts.forEach(function(n) { sumX += n.x; if (n.y < minY) minY = n.y; });
    cx = sumX / pts.length;
    topY = minY;
  }
  import('./modal.js').then(function(modal) {
    var body = '<div class="form-group"><span class="form-label">' + escapeHTML(t('mindmap:modal.group.nameLabel')) + '</span>' +
      '<input class="form-input" id="headingName" maxlength="60" placeholder="' + escapeHTML(t('mindmap:modal.group.namePlaceholder')) + '"></div>' +
      '<div class="form-row"><button class="btn btn-secondary modal-close-x">' + escapeHTML(t('mindmap:modal.cancel')) + '</button>' +
      '<button class="btn btn-primary" id="modalSaveBtn">' + escapeHTML(t('mindmap:modal.create')) + '</button></div>';
    modal.openModal(t('mindmap:modal.group.titleNew'), body, function(ov) {
      var label = ov.querySelector('#headingName').value.trim();
      if (!label) { showToast(t('mindmap:modal.nameRequired'), true); return false; }
      var hid = addHeadingNode(data, label, cx, topY - 90);
      ids.forEach(function(id) { setNodeParent(data, id, hid); });
      applyHiddenStates(data);
      updateGroupFrames(data);
      applySelectionUI(data);
      return true;
    });
  });
}

function ungroupSelected(data) {
  var ids = selectedIds(data);
  ids.forEach(function(id) { setNodeParent(data, id, null); });
  applyHiddenStates(data);
  updateGroupFrames(data);
  updateSvgLines(data);
  applySelectionUI(data);
}

async function deleteSelectedNodes() {
  var data = window._mindmapData;
  if (!data) return;
  var ids = selectedIds(data);
  var deletable = ids.filter(function(id) {
    var n = findNode(data.nodes, id);
    return n && ENTITY_DELETE[n.type];
  });
  if (!deletable.length) { showToast(t('mindmap:toast.nothingToDelete'), true); return; }

  var modal = await import('./modal.js');
  var body = '<p>' + escapeHTML(t('mindmap:modal.deleteSelected.body', { count: deletable.length })) + '</p>' +
    '<div class="form-row">' +
      '<button class="btn btn-secondary modal-close-x">' + escapeHTML(t('mindmap:modal.cancel')) + '</button>' +
      '<button class="btn btn-danger" id="modalSaveBtn">' + escapeHTML(t('mindmap:modal.delete')) + '</button>' +
    '</div>';
  modal.openModal(t('mindmap:modal.delete.title'), body, async function() {
    try {
      for (var i = 0; i < deletable.length; i++) {
        var n = findNode(data.nodes, deletable[i]);
        if (!n) continue;
        await ENTITY_DELETE[n.type](data.proj.id, n.entityId);
      }
      exitSelectMode();
      if (window._refreshDetail) await window._refreshDetail();
    } catch (err) {
      showToast(t('mindmap:toast.deleteError'), true);
    }
    return true;
  });
}

function refreshHeadingBadges(data) {
  var changed = [];
  for (var i = 0; i < data.headings.length; i++) {
    var h = data.headings[i];
    var hnode = getMmNode(data, h.id);
    if (!hnode) continue;
    hnode.childrenCount = (h.children || []).length;
    hnode.collapsed = !!h.collapsed;
    hnode.sub = hnode.childrenCount
      ? t('mindmap:node.group.blocks', { count: hnode.childrenCount })
      : t('mindmap:node.group.empty');
    var el = (data.nodeEls && data.nodeEls[h.id]) || document.getElementById('mm_' + h.id);
    if (!el) continue;
    var metaEl = el.querySelector('.mm-node-meta');
    if (metaEl && metaEl.textContent !== hnode.sub) {
      metaEl.textContent = hnode.sub;
      invalidateNodeSearchHighlight(data, h.id);
    }
    var chev = el.querySelector('.mm-node-chevron');
    if (chev) {
      chev.innerHTML = svgIcon(h.collapsed ? 'chevron-right' : 'chevron-down', 'sm');
      chev.title = t(h.collapsed ? 'mindmap:node.heading.expandTitle' : 'mindmap:node.heading.collapseTitle');
    }
    invalidateNodeSize(data, h.id);
    changed.push(h.id);
  }
  if (changed.length) scheduleNodeMeasure(data, changed);
}

export function toggleRootLinks() {
  showRootLinks = !showRootLinks;
  localStorage.setItem('mm_root_links', showRootLinks ? '1' : '0');
  var data = window._mindmapData;
  if (data) updateSvgLines(data);
  return showRootLinks;
}

export function isRootLinksVisible() {
  return showRootLinks;
}

function scheduleNodePreview(nodeEl, data) {
  hideNodePreview();
  previewTimer = setTimeout(function() {
    previewTimer = null;
    showNodePreview(nodeEl, data);
  }, 300);
}

function showNodePreview(nodeEl, data) {
  if (!data || data.dragging || data.dragNode || data.linkMode) return;
  var nodeId = nodeEl.dataset.nodeId;
  var node = findNode(data.nodes, nodeId);
  if (!node) return;
  var previewHTML = (node.heading && node.meta) ? headingPreview(data, node.meta) : node.preview;
  if (!previewHTML) return;
  hideNodePreview();

  var el = document.createElement('div');
  el.className = 'mm-preview';
  el.innerHTML = previewHTML;
  el.style.visibility = 'hidden';
  document.body.appendChild(el);

  var r = nodeEl.getBoundingClientRect();
  var pr = el.getBoundingClientRect();
  var left = r.right + 12;
  var top = r.top;
  if (left + pr.width > window.innerWidth - 10) left = r.left - pr.width - 12;
  if (left < 10) left = 10;
  if (top + pr.height > window.innerHeight - 10) top = window.innerHeight - pr.height - 10;
  if (top < 10) top = 10;
  el.style.left = left + 'px';
  el.style.top = top + 'px';
  el.style.visibility = 'visible';
  previewEl = el;
}

function clearNodeContextHighlight() {
  var els = document.querySelectorAll('.mindmap-node.mm-node-context');
  for (var i = 0; i < els.length; i++) els[i].classList.remove('mm-node-context');
}

function hideMindMapMenu(immediate) {
  clearNodeContextHighlight();
  var el = mindMapMenuEl;
  mindMapMenuEl = null;
  if (!el) return;
  if (immediate === true) {
    el.remove();
    return;
  }
  if (el.classList.contains('closing')) return;
  el.classList.add('closing');
  setTimeout(function() { el.remove(); }, 140);
}

function addMenuItem(menu, label, icon, action, danger) {
  var el = document.createElement('div');
  el.className = 'context-menu-item' + (danger ? ' danger' : '');
  el.innerHTML = (icon ? svgIcon(icon, 'sm') : '') +
    '<span class="context-menu-label">' + escapeHTML(label) + '</span>';
  el.addEventListener('click', function(ev) {
    ev.stopPropagation();
    hideMindMapMenu();
    action();
  });
  menu.appendChild(el);
}

function addSubmenu(menu, label, icon, children) {
  var parent = document.createElement('div');
  parent.className = 'context-menu-item';
  parent.innerHTML = (icon ? svgIcon(icon, 'sm') : '') +
    '<span class="context-menu-label">' + escapeHTML(label) + '</span>' +
    '<span class="context-menu-arrow">▸</span>';

  // Подменю живёт в корне меню, а не внутри пункта: у .context-menu-item
  // стоит overflow: hidden, из-за которого подменю обрезалось и не появлялось.
  var submenu = document.createElement('div');
  submenu.className = 'context-menu context-submenu';
  submenu.style.position = 'absolute';
  submenu.style.zIndex = '1';
  submenu.style.display = 'none';

  children.forEach(function(c) {
    var el = document.createElement('div');
    el.className = 'context-menu-item' + (c.danger ? ' danger' : '');
    el.innerHTML = (c.icon ? svgIcon(c.icon, 'sm') : '') +
      '<span class="context-menu-label">' + escapeHTML(c.label) + '</span>';
    el.addEventListener('click', function(ev) {
      ev.stopPropagation();
      hideMindMapMenu();
      c.action();
    });
    submenu.appendChild(el);
  });

  var closeTimer = null;

  function positionSubmenu() {
    var pad = 8;
    var menuRect = menu.getBoundingClientRect();
    submenu.style.maxHeight = Math.max(80, window.innerHeight - pad * 2) + 'px';
    submenu.style.overflowY = 'auto';

    var subWidth = submenu.offsetWidth;
    var subHeight = submenu.offsetHeight;
    var left = parent.offsetLeft + parent.offsetWidth - 4;
    var top = parent.offsetTop;

    if (menuRect.left + left + subWidth > window.innerWidth - pad) {
      left = parent.offsetLeft - subWidth + 4;
      if (menuRect.left + left < pad) left = pad - menuRect.left;
    }
    if (menuRect.top + top + subHeight > window.innerHeight - pad) {
      top = parent.offsetTop + parent.offsetHeight - subHeight;
      if (menuRect.top + top < pad) top = pad - menuRect.top;
    }

    submenu.style.left = Math.round(left) + 'px';
    submenu.style.top = Math.round(top) + 'px';
  }

  function openSubmenu() {
    if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
    hideAllSubmenus(menu, submenu);
    submenu.style.display = 'block';
    positionSubmenu();
  }

  function scheduleClose() {
    if (closeTimer) clearTimeout(closeTimer);
    closeTimer = setTimeout(function() {
      closeTimer = null;
      submenu.style.display = 'none';
    }, 140);
  }

  parent.addEventListener('mouseenter', openSubmenu);
  parent.addEventListener('mouseleave', scheduleClose);
  parent.addEventListener('click', function(ev) {
    ev.stopPropagation();
    if (submenu.style.display === 'none') openSubmenu();
    else submenu.style.display = 'none';
  });
  submenu.addEventListener('mouseenter', openSubmenu);
  submenu.addEventListener('mouseleave', scheduleClose);

  menu.appendChild(parent);
  menu.appendChild(submenu);
}

function hideAllSubmenus(menu, except) {
  menu.querySelectorAll('.context-submenu').forEach(function(sm) {
    if (sm !== except) sm.style.display = 'none';
  });
}

function mountMenu(e, menu, maxHeight) {
  var x = Math.min(e.clientX, window.innerWidth - 230);
  var y = Math.min(e.clientY, window.innerHeight - (maxHeight || 220));
  menu.style.top = y + 'px';
  menu.style.left = x + 'px';
  document.querySelectorAll('.context-menu.closing').forEach(function(el) { el.remove(); });
  document.body.appendChild(menu);
  mindMapMenuEl = menu;
  setTimeout(function() {
    document.addEventListener('click', hideMindMapMenu, { once: true });
    document.addEventListener('keydown', function(ev) {
      if (ev.key === 'Escape') hideMindMapMenu();
    }, { once: true });
  }, 0);
}

function showMindMapMenu(e, proj) {
  hideMindMapMenu(true);
  hideNodePreview();
  var menu = document.createElement('div');
  menu.className = 'context-menu';
  addMenuItem(menu, t('mindmap:menu.newNote'), 'note', function() { openCreateEntity('note', proj); });
  addMenuItem(menu, t('mindmap:menu.newTask'), 'check', function() { openCreateEntity('checklist', proj); });
  addMenuItem(menu, t('mindmap:menu.newMilestone'), 'flag', function() { openCreateEntity('milestone', proj); });
  addMenuItem(menu, t('mindmap:menu.newVersion'), 'git-branch', function() { openCreateEntity('version', proj); });
  var sep = document.createElement('div');
  sep.className = 'context-menu-separator';
  menu.appendChild(sep);
  addMenuItem(menu, t('mindmap:menu.addHeading'), 'layers', function() { openAddHeading(e); });
  mountMenu(e, menu, 240);
}

function showEdgeMenu(e, idx) {
  hideMindMapMenu(true);
  hideNodePreview();
  var data = window._mindmapData;
  if (!data) return;
  var ed = data.edges[idx];
  if (!ed) return;

  var menu = document.createElement('div');
  menu.className = 'context-menu';

  if (hasEdgeBend(ed)) {
    addMenuItem(menu, t('mindmap:menu.straightenEdge'), 'x', function() {
      clearEdgeBend(ed);
      updateCustomEdge(data, idx);
      saveMindMapGraph();
    });
  }
  addMenuItem(menu, t('mindmap:menu.deleteEdge'), 'trash', function() { removeEdge(ed); }, true);

  mountMenu(e, menu, 120);
}

function showNodeMenu(e, nodeId) {
  hideMindMapMenu(true);
  hideNodePreview();
  var data = window._mindmapData;
  if (!data) return;
  var node = findNode(data.nodes, nodeId);
  if (!node) return;

  var menu = document.createElement('div');
  menu.className = 'context-menu';

  if (isHeading(node)) {
    addMenuItem(menu, t('mindmap:menu.renameHeading'), 'edit', function() { renameHeading(node.id); });
    var kids = (node.childrenCount || 0) > 0;
    if (kids) {
      addMenuItem(menu, t(node.collapsed ? 'mindmap:menu.expand' : 'mindmap:menu.collapse'), 'chevron-down', function() { toggleHeadingCollapse(node.id); });
      addMenuItem(menu, t('mindmap:menu.ungroupBlocks'), 'x', function() { ungroupHeading(node.id); });
    }
    var sepH = document.createElement('div');
    sepH.className = 'context-menu-separator';
    menu.appendChild(sepH);
    addMenuItem(menu, t('mindmap:menu.deleteHeading'), 'trash', function() { deleteHeading(node.id); }, true);
    mountMenu(e, menu, 260);
    return;
  }

  addMenuItem(menu, t('mindmap:menu.link'), 'git-branch', function() {
    enterLinkMode(nodeId);
  });

  if (!node.isRoot) {
    addMenuItem(menu, t('mindmap:menu.select'), 'check', function() { enterSelectMode(nodeId); });
  }

  if (node.parent) {
    addMenuItem(menu, t('mindmap:menu.removeFromGroup'), 'x', function() { setNodeParent(data, nodeId, null); updateGroupFrames(data); });
  }

  if (node.type === 'file' || node.type === 'fsfile') {
    var sepFile = document.createElement('div');
    sepFile.className = 'context-menu-separator';
    menu.appendChild(sepFile);
    addMenuItem(menu, t('mindmap:menu.removeFromMap'), 'x', function() { removeFileFromMap(node); });
  }

  // Добавление в существующую группу / создание новой
  var otherGroups = (data.headings || []).filter(function(h) { return h.id !== node.parent; });
  if (otherGroups.length) {
    var sepG = document.createElement('div');
    sepG.className = 'context-menu-separator';
    menu.appendChild(sepG);
    addSubmenu(menu, t('mindmap:menu.addToGroup'), 'layers', otherGroups.map(function(h) {
      return {
        label: h.label, icon: 'layers',
        action: function() { setNodeParent(data, nodeId, h.id); updateGroupFrames(data); }
      };
    }));
  } else if (!node.parent) {
    addMenuItem(menu, t('mindmap:menu.createGroup'), 'layers', function() { openAddHeadingForNode(node); });
  }

  var conns = [];
  for (var i = 0; i < data.edges.length; i++) {
    var ed = data.edges[i];
    if (ed.from === nodeId) conns.push({ edge: ed, other: ed.to });
    else if (ed.to === nodeId) conns.push({ edge: ed, other: ed.from });
  }

  if (conns.length) {
    var sep = document.createElement('div');
    sep.className = 'context-menu-separator';
    menu.appendChild(sep);
    if (conns.length === 1) {
      var c0 = conns[0];
      var other0 = findNode(data.nodes, c0.other);
      addMenuItem(menu, t('mindmap:menu.unlinkNamed', { name: other0 ? other0.label : c0.other }), 'x', function() {
        removeEdge(c0.edge);
      }, true);
    } else {
      addSubmenu(menu, t('mindmap:menu.unlinkEdge'), 'x', conns.map(function(c) {
        var other = findNode(data.nodes, c.other);
        return {
          label: (other ? other.label : c.other), icon: 'x', danger: true,
          action: function() { removeEdge(c.edge); }
        };
      }));
    }
  }

  if (!node.isRoot && ENTITY_DELETE[node.type]) {
    var sep2 = document.createElement('div');
    sep2.className = 'context-menu-separator';
    menu.appendChild(sep2);
    addMenuItem(menu, t('mindmap:menu.delete'), 'trash', function() { deleteNode(node); }, true);
  }

  mountMenu(e, menu, 320);
}

var ENTITY_DELETE = {
  note: function(pid, id) { return api.deleteNote(pid, id); },
  checklist: function(pid, id) { return api.deleteChecklistItem(pid, parseInt(id)); },
  milestone: function(pid, id) { return api.deleteMilestone(pid, parseInt(id)); },
  version: function(pid, id) { return api.deleteVersion(pid, id); },
  file: function(pid, id) { return api.deleteFile(pid, parseInt(id)); }
};

function removeFileFromMap(node) {
  var data = window._mindmapData;
  if (!data || !data.proj || !node) return;

  var list = parseMindmapFiles(data.proj.mindmap_files);
  if (node.type === 'file') {
    list = list.filter(function(e) { return !(e.kind === 'upload' && e.id === parseInt(node.entityId, 10)); });
  } else if (node.type === 'fsfile') {
    list = list.filter(function(e) { return !(e.kind === 'path' && e.path === node.fsPath); });
  } else {
    return;
  }

  hideNodePreview();
  var raw = JSON.stringify(list);
  data.proj.mindmap_files = raw;
  persistMindMapField(data.proj, { mindmap_files: raw });

  // Сразу убираем узел с полотна, не дожидаясь ответа сервера
  if (data.headings) {
    data.headings.forEach(function(h) {
      if (h.children) h.children = h.children.filter(function(cid) { return cid !== node.id; });
    });
    saveMindMapHeadings();
  }
  data.edges = (data.edges || []).filter(function(ed) {
    return ed.from !== node.id && ed.to !== node.id;
  });
  saveMindMapGraph();

  var el = document.getElementById('mm_' + node.id);
  if (el) el.remove();
  data.nodes = (data.nodes || []).filter(function(n) { return n.id !== node.id; });
  if (data.nodeSizes) delete data.nodeSizes[node.id];
  rebuildMindMapIndex(data);
  saveMindMapPositions();
  updateGroupFrames(data);
  updateSvgLines(data);

  showToast(t('mindmap:toast.fileRemoved'));
}

async function deleteNode(node) {
  var data = window._mindmapData;
  if (!data || !data.proj || node.isRoot) return;
  var fn = ENTITY_DELETE[node.type];
  if (!fn) return;
  var modal = await import('./modal.js');
  var body = '<p>' + escapeHTML(t('mindmap:modal.deleteNode.body', { type: node.type, name: node.label })) + '</p>' +
    '<div class="form-row">' +
      '<button class="btn btn-secondary modal-close-x">' + escapeHTML(t('mindmap:modal.cancel')) + '</button>' +
      '<button class="btn btn-danger" id="modalSaveBtn">' + escapeHTML(t('mindmap:modal.delete')) + '</button>' +
    '</div>';
  modal.openModal(t('mindmap:modal.delete.title'), body, async function() {
    try {
      await fn(data.proj.id, node.entityId);
      data.edges = (data.edges || []).filter(function(ed) {
        return ed.from !== node.id && ed.to !== node.id;
      });
      // Убираем из групп
      if (data.headings) {
        data.headings.forEach(function(h) {
          if (h.children) h.children = h.children.filter(function(cid) { return cid !== node.id; });
        });
        saveMindMapHeadings();
      }
      saveMindMapGraph();
      if (window._refreshDetail) await window._refreshDetail();
    } catch (err) {
      showToast(t('mindmap:toast.deleteError'), true);
    }
    return true;
  });
}

function findNode(nodes, id) {
  for (var i = 0; i < nodes.length; i++) {
    if (nodes[i].id === id) return nodes[i];
  }
  return null;
}

// Индекс id -> узел/элемент: убирает линейный поиск из горячих циклов
// (перетаскивание, рамки групп, миникарта).
function rebuildMindMapIndex(data) {
  if (!data || !data.nodes) return;
  var byId = {};
  var els = {};
  var root = null;
  for (var i = 0; i < data.nodes.length; i++) {
    var n = data.nodes[i];
    byId[n.id] = n;
    if (n.isRoot) root = n;
    var el = document.getElementById('mm_' + n.id);
    if (el) els[n.id] = el;
  }
  data.nodeById = byId;
  data.nodeEls = els;
  data.rootNode = root;

  var headings = {};
  for (var h = 0; h < (data.headings || []).length; h++) {
    headings[data.headings[h].id] = data.headings[h];
  }
  data.headingById = headings;

  if (data.nodeSizes) {
    for (var id in data.nodeSizes) {
      if (!byId[id]) delete data.nodeSizes[id];
    }
  }
}

function getMmNode(data, id) {
  if (!data) return null;
  if (!data.nodeById) rebuildMindMapIndex(data);
  return data.nodeById[id] || null;
}

// Размеры карточек кэшируются: offsetWidth/offsetHeight нельзя читать
// в цикле перетаскивания, иначе браузер делает layout на каждый кадр.
function nodeSize(data, n) {
  if (!data || !n) return { w: 128, h: 44 };
  if (!data.nodeSizes) data.nodeSizes = {};
  var size = data.nodeSizes[n.id];
  if (size && size.w && size.h) return size;

  var el = data.nodeEls && data.nodeEls[n.id];
  if (!el) el = document.getElementById('mm_' + n.id);
  if (!el) return { w: 128, h: 44 };
  var w = el.offsetWidth;
  var h = el.offsetHeight;
  // Скрытый блок (display:none) измерять нельзя — вернём заглушку,
  // но не кэшируем её, чтобы после раскрытия группы получить реальный размер.
  if (!w || !h) return { w: 128, h: 44 };
  size = { w: w, h: h };
  data.nodeSizes[n.id] = size;
  return size;
}

function measureNodeSizes(data, only) {
  if (!data || !data.nodes) return;
  if (!data.nodeEls) rebuildMindMapIndex(data);
  var sizes = data.nodeSizes || (data.nodeSizes = {});
  var list = data.nodes;
  for (var i = 0; i < list.length; i++) {
    var n = list[i];
    if (only && !only[n.id]) continue;
    var el = (data.nodeEls && data.nodeEls[n.id]) || document.getElementById('mm_' + n.id);
    if (!el) continue;
    var w = el.offsetWidth;
    var h = el.offsetHeight;
    if (w && h) sizes[n.id] = { w: w, h: h };
  }
}

function invalidateNodeSize(data, id) {
  if (data && data.nodeSizes) delete data.nodeSizes[id];
}

// ===================== Выравнивание блоков при перетаскивании =====================
// Блок «прилипает» к краю или центру соседнего блока, когда они уже рядом.
// Привязка запоминается (гистерезис), поэтому блок не дёргается на границе
// допуска, а смещение к линии плавно сглаживается.
// По умолчанию выключена — включается удерживанием Shift при перетаскивании.

var MM_ALIGN_ATTRACT_PX = 4;   // с какого расстояния начинается притяжение
var MM_ALIGN_RELEASE_PX = 9;   // до какого расстояния привязка ещё держится
var MM_ALIGN_NEAR_PX = 48;     // насколько близко по перпендикуляру должны быть блоки

function ensureSnapLines(data) {
  if (data.snapLines) return data.snapLines;
  var layer = document.getElementById('mindmapNodesLayer');
  if (!layer) return null;
  var v = document.createElement('div');
  v.className = 'mm-snap-line mm-snap-line-v';
  v.style.display = 'none';
  var h = document.createElement('div');
  h.className = 'mm-snap-line mm-snap-line-h';
  h.style.display = 'none';
  layer.appendChild(v);
  layer.appendChild(h);
  data.snapLines = { v: v, h: h };
  return data.snapLines;
}

function hideSnapLines(data) {
  if (!data || !data.snapLines) return;
  var g = data.snapLines;
  if (g.v.style.display !== 'none') g.v.style.display = 'none';
  if (g.h.style.display !== 'none') g.h.style.display = 'none';
  g.lastV = g.lastH = null;
}

function setSnapLineStyle(el, cache, display, values) {
  var left = values ? values.left : undefined;
  var top = values ? values.top : undefined;
  var width = values ? values.width : undefined;
  var height = values ? values.height : undefined;
  if (cache && cache.display === display &&
      cache.left === left && cache.top === top &&
      cache.width === width && cache.height === height) {
    return cache;
  }
  el.style.display = display;
  if (display !== 'none') {
    el.style.left = left;
    el.style.top = top;
    el.style.width = width;
    el.style.height = height;
  }
  return { display: display, left: left, top: top, width: width, height: height };
}

function renderSnapLines(data, lockX, lockY, resDx, resDy, l, r, t, b) {
  if (!data) return;
  var g = data.snapLines;
  if (!g && (lockX || lockY)) g = ensureSnapLines(data);
  if (!g) return;

  var scale = data.scale || 1;
  var thickness = 1.5 / scale;
  var fl = l + resDx;
  var fr = r + resDx;
  var ft = t + resDy;
  var fb = b + resDy;

  if (g.v) {
    var targetX = lockX ? getMmNode(data, lockX.targetId) : null;
    if (lockX && targetX) {
      var sx = nodeSize(data, targetX);
      var nt = targetX.y - sx.h / 2;
      var nb = targetX.y + sx.h / 2;
      var segV = snapGuideSegment(ft, fb, nt, nb, scale);
      g.lastV = setSnapLineStyle(g.v, g.lastV, 'block', {
        left: (lockX.line - thickness / 2) + 'px',
        top: segV.start + 'px',
        width: thickness + 'px',
        height: Math.max(thickness, segV.end - segV.start) + 'px'
      });
    } else {
      g.lastV = setSnapLineStyle(g.v, g.lastV, 'none', null);
    }
  }

  if (g.h) {
    var targetY = lockY ? getMmNode(data, lockY.targetId) : null;
    if (lockY && targetY) {
      var sy = nodeSize(data, targetY);
      var nl = targetY.x - sy.w / 2;
      var nr = targetY.x + sy.w / 2;
      var segH = snapGuideSegment(fl, fr, nl, nr, scale);
      g.lastH = setSnapLineStyle(g.h, g.lastH, 'block', {
        left: segH.start + 'px',
        top: (lockY.line - thickness / 2) + 'px',
        width: Math.max(thickness, segH.end - segH.start) + 'px',
        height: thickness + 'px'
      });
    } else {
      g.lastH = setSnapLineStyle(g.h, g.lastH, 'none', null);
    }
  }
}

// Соседи для привязки готовятся один раз на старте перетаскивания:
// во время движения только сравнение чисел, без обходов узлов и размеров.
function buildDragNeighbors(data) {
  var boxes = [];
  var nodes = data.nodes || [];
  var exclude = data.dragIds || {};
  for (var i = 0; i < nodes.length; i++) {
    var n = nodes[i];
    if (!n || n.hidden || exclude[n.id]) continue;
    var size = nodeSize(data, n);
    var hw = size.w / 2;
    var hh = size.h / 2;
    boxes.push({
      id: n.id,
      x: n.x,
      y: n.y,
      cx: n.x,
      cy: n.y,
      l: n.x - hw,
      r: n.x + hw,
      t: n.y - hh,
      b: n.y + hh
    });
  }
  data.dragNeighbors = boxes;
  return boxes;
}

// Пересчитывает активные привязки по осям с учётом гистерезиса.
// Результат — целевое смещение (data.dragSnapOffsetTarget).
function updateNodeAlignmentSnap(data) {
  var b0 = data.dragBounds;
  var tgt = data.dragSnapOffsetTarget;
  if (!b0 || !data.dragRaw) {
    if (tgt) { tgt.dx = 0; tgt.dy = 0; }
    hideSnapLines(data);
    return;
  }

  var raw = data.dragRaw;
  var scale = data.scale || 1;
  var attract = MM_ALIGN_ATTRACT_PX / scale;
  var release = MM_ALIGN_RELEASE_PX / scale;
  var near = MM_ALIGN_NEAR_PX / scale;
  var l = b0.l + raw.dx;
  var r = b0.r + raw.dx;
  var t = b0.t + raw.dy;
  var b = b0.b + raw.dy;
  var cx = (l + r) / 2;
  var cy = (t + b) / 2;
  var moved = { l: l, r: r, t: t, b: b, cx: cx, cy: cy };

  var locks = data.dragSnapLocks || (data.dragSnapLocks = { x: null, y: null });
  var boxes = data.dragNeighbors || buildDragNeighbors(data);

  // --- Вертикальное выравнивание (общая колонка) ---
  var lockX = locks.x;
  if (lockX) {
    var curX = lockX.side === 'l' ? l : (lockX.side === 'r' ? r : cx);
    if (Math.abs(lockX.line - curX) > release) { locks.x = null; lockX = null; }
  }
  if (!lockX) {
    var bestX = bestSnapX(moved, boxes, attract, near);
    if (bestX) {
      locks.x = { side: bestX.side, line: bestX.line, targetId: bestX.targetId };
      lockX = locks.x;
    }
  }

  // --- Горизонтальное выравнивание (общая строка) ---
  var lockY = locks.y;
  if (lockY) {
    var curY = lockY.side === 't' ? t : (lockY.side === 'b' ? b : cy);
    if (Math.abs(lockY.line - curY) > release) { locks.y = null; lockY = null; }
  }
  if (!lockY) {
    var bestY = bestSnapY(moved, boxes, attract, near);
    if (bestY) {
      locks.y = { side: bestY.side, line: bestY.line, targetId: bestY.targetId };
      lockY = locks.y;
    }
  }

  var resDx = 0;
  var resDy = 0;
  if (lockX) {
    var cxNow = lockX.side === 'l' ? l : (lockX.side === 'r' ? r : cx);
    resDx = lockX.line - cxNow;
  }
  if (lockY) {
    var cyNow = lockY.side === 't' ? t : (lockY.side === 'b' ? b : cy);
    resDy = lockY.line - cyNow;
  }
  tgt.dx = resDx;
  tgt.dy = resDy;
  renderSnapLines(data, lockX, lockY, resDx, resDy, l, r, t, b);
}

// Применяет итоговый сдвиг к перетаскиваемому блоку/группе и их DOM.
// Повторный вызов с тем же смещением ничего не переписывает.
function applyMindMapDragDelta(data, dx, dy) {
  if (data.dragApplied && data.dragApplied.dx === dx && data.dragApplied.dy === dy) return;
  var node = getMmNode(data, data.dragNode);
  if (!node) return;
  data.dragApplied = { dx: dx, dy: dy };
  node.x = data.nodeOrigLeft + dx;
  node.y = data.nodeOrigTop + dy;

  var moved = [data.dragNode];
  var nodeEl = (data.nodeEls && data.nodeEls[data.dragNode]) || document.getElementById('mm_' + data.dragNode);
  var translate = dx + 'px ' + dy + 'px';
  if (nodeEl) {
    // Отдельное свойство translate двигает карточку на композиторе,
    // без пересчёта layout полотна на каждом кадре.
    nodeEl.style.translate = translate;
  }

  if (data.groupOrig) {
    for (var gi = 0; gi < data.groupOrig.length; gi++) {
      var go = data.groupOrig[gi];
      var gc = getMmNode(data, go.id);
      if (!gc) continue;
      gc.x = go.x + dx;
      gc.y = go.y + dy;
      moved.push(go.id);
      var gel = (data.nodeEls && data.nodeEls[go.id]) || document.getElementById('mm_' + go.id);
      if (gel) gel.style.translate = translate;
    }
  }

  data.dragUniform = { dx: dx, dy: dy, ids: data.dragIds };
  markNodesDirty(data, moved);
}

// Пересчитывает размеры после смены содержимого карточек (бейджи групп,
// переименование, чекбоксы режима выделения) и обновляет рамки групп.
// ids (необязательно) ограничивает перемер затронутыми карточками.
function scheduleNodeMeasure(data, ids) {
  if (!data) return;
  if (ids && ids.length) {
    var queued = data.measureIds || (data.measureIds = {});
    for (var i = 0; i < ids.length; i++) queued[ids[i]] = true;
  } else {
    data.measureAll = true;
  }
  if (data.measureQueued) return;
  data.measureQueued = true;
  requestAnimationFrame(function() {
    data.measureQueued = false;
    if (data !== window._mindmapData) return;
    var only = data.measureAll ? null : data.measureIds;
    data.measureIds = null;
    data.measureAll = false;
    measureNodeSizes(data, only);
    if (!only) {
      updateGroupFrames(data);
      // Точки крепления линий зависят от размеров карточек — обновляем их
      // после переименования, смены метаданных и т. п.
      updateAllEdgeGeometry(data);
      return;
    }
    updateGroupFrames(data, only);
    updateEdgesForNodes(data, only);
  });
}

// Стабильный «сдвиг» по id — одинаковая раскладка при каждом рендере
function stableJitter(id, spread) {
  var h = 0;
  for (var i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  var range = spread * 2 + 1;
  return (Math.abs(h) % range) - spread;
}

function saveMindMapHeadings() {
  var data = window._mindmapData;
  if (!data || !data.proj) return;
  persistMindMapField(data.proj, {
    mindmap_headings: JSON.stringify(data.headings || [])
  });
}

function headingPreview(data, meta) {
  var kids = (meta.children || []).map(function(id) { return findNode(data.nodes, id); }).filter(Boolean);
  var body = kids.length
    ? kids.map(function(n) { return '<div class="mm-preview-sub">• ' + escapeHTML(n.label) + '</div>'; }).join('')
    : escapeHTML(t('mindmap:preview.group.empty'));
  return previewCard('layers', meta.label, kids.length ? escapeHTML(t('mindmap:preview.group.count', { count: kids.length })) : '', body);
}

function openAddHeading(e) {
  var data = window._mindmapData;
  if (!data || !data.proj) return;
  var pt = data.screenToCanvas ? data.screenToCanvas(e.clientX, e.clientY) : { x: data.centerX, y: data.centerY };
  import('./modal.js').then(function(modal) {
    var body = '<div class="form-group"><span class="form-label">' + escapeHTML(t('mindmap:modal.heading.nameLabel')) + '</span>' +
      '<input class="form-input" id="headingName" maxlength="60" placeholder="' + escapeHTML(t('mindmap:modal.group.namePlaceholder')) + '"></div>' +
      '<div class="form-row"><button class="btn btn-secondary modal-close-x">' + escapeHTML(t('mindmap:modal.cancel')) + '</button>' +
      '<button class="btn btn-primary" id="modalSaveBtn">' + escapeHTML(t('mindmap:modal.add')) + '</button></div>';
    modal.openModal(t('mindmap:modal.heading.titleNew'), body, function(ov) {
      var label = ov.querySelector('#headingName').value.trim();
      if (!label) { showToast(t('mindmap:modal.nameRequired'), true); return false; }
      addHeadingNode(data, label, pt.x, pt.y);
      return true;
    });
  });
}

function addHeadingNode(data, label, x, y) {
  var id = 'head_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4);
  var meta = { id: id, label: label, collapsed: false, children: [] };
  data.headings.push(meta);
  var node = {
    id: id, label: label, sub: t('mindmap:node.group.empty'), x: x, y: y, color: groupColor(id),
    type: 'heading', heading: true, childrenCount: 0, collapsed: false, meta: meta,
    searchText: label
  };
  data.nodes.push(node);
  if (!data.savedPositions) data.savedPositions = {};
  data.savedPositions[id] = { x: x, y: y };

  var layer = document.getElementById('mindmapNodesLayer');
  if (layer) {
    layer.insertAdjacentHTML('beforeend', buildNodeHTML(node));
    var el = document.getElementById('mm_' + id);
    if (el && data.bindNode) data.bindNode(el);
  }
  rebuildMindMapIndex(data);
  invalidateNodeSize(data, id);
  saveMindMapHeadings();
  saveMindMapPositions();
  updateSvgLines(data);
  scheduleNodeMeasure(data);
  return id;
}

// Создать группу рядом с блоком и сразу добавить в неё этот блок
function openAddHeadingForNode(node) {
  var data = window._mindmapData;
  if (!data || !data.proj || !node) return;
  var x = node.x;
  var y = node.y - 90;
  import('./modal.js').then(function(modal) {
    var body = '<div class="form-group"><span class="form-label">' + escapeHTML(t('mindmap:modal.group.nameLabel')) + '</span>' +
      '<input class="form-input" id="headingName" maxlength="60" placeholder="' + escapeHTML(t('mindmap:modal.group.namePlaceholder')) + '"></div>' +
      '<div class="form-row"><button class="btn btn-secondary modal-close-x">' + escapeHTML(t('mindmap:modal.cancel')) + '</button>' +
      '<button class="btn btn-primary" id="modalSaveBtn">' + escapeHTML(t('mindmap:modal.create')) + '</button></div>';
    modal.openModal(t('mindmap:modal.group.titleNew'), body, function(ov) {
      var label = ov.querySelector('#headingName').value.trim();
      if (!label) { showToast(t('mindmap:modal.nameRequired'), true); return false; }
      var id = addHeadingNode(data, label, x, y);
      setNodeParent(data, node.id, id);
      updateGroupFrames(data);
      return true;
    });
  });
}

function renameHeading(headingId) {
  var data = window._mindmapData;
  if (!data) return;
  var h = data.headings.filter(function(x) { return x.id === headingId; })[0];
  if (!h) return;
  import('./modal.js').then(function(modal) {
    var body = '<div class="form-group"><span class="form-label">' + escapeHTML(t('mindmap:modal.heading.nameLabel')) + '</span>' +
      '<input class="form-input" id="headingName" maxlength="60"></div>' +
      '<div class="form-row"><button class="btn btn-secondary modal-close-x">' + escapeHTML(t('mindmap:modal.cancel')) + '</button>' +
      '<button class="btn btn-primary" id="modalSaveBtn">' + escapeHTML(t('mindmap:modal.save')) + '</button></div>';
    var overlay = modal.openModal(t('mindmap:modal.heading.titleRename'), body, function(ov) {
      var label = ov.querySelector('#headingName').value.trim();
      if (!label) { showToast(t('mindmap:modal.nameRequired'), true); return false; }
      h.label = label;
      var hnode = getMmNode(data, headingId);
      if (hnode) { hnode.label = label; hnode.searchText = label; }
      var el = document.getElementById('mm_' + headingId);
      if (el) { var lab = el.querySelector('.mm-node-label'); if (lab) lab.textContent = label; }
      invalidateNodeSearchHighlight(data, headingId);
      invalidateNodeSize(data, headingId);
      scheduleNodeMeasure(data);
      saveMindMapHeadings();
      return true;
    });
    overlay.querySelector('#headingName').value = h.label;
  });
}

function toggleHeadingCollapse(headingId) {
  var data = window._mindmapData;
  if (!data) return;
  var h = data.headings.filter(function(x) { return x.id === headingId; })[0];
  if (!h) return;
  // Пользователь сам меняет состояние группы — больше не восстанавливаем его после поиска.
  if (data.searchExpanded) delete data.searchExpanded[headingId];
  h.collapsed = !h.collapsed;
  var shown = applyHiddenStates(data);
  refreshHeadingBadges(data);
  syncSvgVisibility(data);
  updateGroupFrames(data);
  if (shown) updateEdgesForNodes(data, shown);
  scheduleMinimapRefresh(data);
  saveMindMapHeadings();
}

function deleteHeading(headingId) {
  var data = window._mindmapData;
  if (!data) return;
  var h = data.headings.filter(function(x) { return x.id === headingId; })[0];
  if (!h) return;
  var count = (h.children || []).length;
  import('./modal.js').then(function(modal) {
    var body = '<p>' + escapeHTML(t('mindmap:modal.deleteHeading.body', { name: h.label })) + '</p>' +
      (count ? '<p style="color:var(--text-secondary);font-size:13px">' + escapeHTML(t('mindmap:modal.deleteHeading.warning', { count: count })) + '</p>' : '') +
      '<div class="form-row"><button class="btn btn-secondary modal-close-x">' + escapeHTML(t('mindmap:modal.cancel')) + '</button>' +
      '<button class="btn btn-danger" id="modalSaveBtn">' + escapeHTML(t('mindmap:modal.delete')) + '</button></div>';
    modal.openModal(t('mindmap:modal.deleteHeading.title'), body, function() {
      (h.children || []).forEach(function(cid) { var n = findNode(data.nodes, cid); if (n) n.parent = null; });
      data.headings = data.headings.filter(function(x) { return x.id !== headingId; });
      data.nodes = data.nodes.filter(function(x) { return x.id !== headingId; });
      if (data.savedPositions) delete data.savedPositions[headingId];
      var el = document.getElementById('mm_' + headingId);
      if (el) el.remove();
      var frame = (data.groupFrames && data.groupFrames[headingId]) ||
        document.querySelector('.mm-group-frame[data-heading-id="' + headingId + '"]');
      if (frame) frame.remove();
      if (data.groupFrames) delete data.groupFrames[headingId];
      rebuildMindMapIndex(data);
      saveMindMapHeadings();
      saveMindMapPositions();
      updateSvgLines(data);
      return true;
    });
  });
}


function enterLinkMode(fromId) {
  var data = window._mindmapData;
  if (!data) return;
  hideNodePreview();
  cancelLinkMode();
  data.linkMode = fromId;
  var el = document.getElementById('mm_' + fromId);
  if (el) el.classList.add('linking');
  var c = document.getElementById(data.containerId);
  if (c) c.style.cursor = 'crosshair';
}

function cancelLinkMode() {
  var data = window._mindmapData;
  if (!data || !data.linkMode) return;
  var el = document.getElementById('mm_' + data.linkMode);
  if (el) el.classList.remove('linking');
  data.linkMode = null;
  var c = document.getElementById(data.containerId);
  if (c) c.style.cursor = 'grab';
}

function handleLinkClick(nodeId) {
  var data = window._mindmapData;
  if (!data || !data.linkMode) return false;
  var from = data.linkMode;
  if (nodeId === from) { cancelLinkMode(); return true; }
  addEdge(from, nodeId);
  cancelLinkMode();
  return true;
}

function addEdge(from, to) {
  var data = window._mindmapData;
  if (!data) return;
  for (var i = 0; i < data.edges.length; i++) {
    if ((data.edges[i].from === from && data.edges[i].to === to) ||
        (data.edges[i].from === to && data.edges[i].to === from)) return;
  }
  data.edges.push({ from: from, to: to });
  updateSvgLines(data);
  saveMindMapGraph();
}

function removeEdge(edge) {
  var data = window._mindmapData;
  if (!data) return;
  for (var i = 0; i < data.edges.length; i++) {
    if (data.edges[i] === edge) { data.edges.splice(i, 1); break; }
  }
  updateSvgLines(data);
  saveMindMapGraph();
}

function openCreateEntity(type, proj) {
  if (!proj) return;
  import('./modal-forms.js').then(function(forms) {
    var onSuccess = function() {
      if (typeof window._refreshDetail === 'function') {
        return window._refreshDetail();
      }
    };
    if (type === 'note') forms.openAddNoteModal(proj.id, onSuccess);
    else if (type === 'checklist') forms.openAddChecklistModal(proj.id, onSuccess);
    else if (type === 'milestone') forms.openAddMilestoneModal(proj.id, onSuccess);
    else if (type === 'version') forms.openAddVersionModal(proj.id, onSuccess);
  });
}

export function renderMindMap(containerId, proj) {
  unmountMindMap();
  var myToken = ++mindmapInitToken;
  var container = document.getElementById(containerId);
  var containerWidth = container ? container.clientWidth : 800;
  var containerHeight = container ? container.clientHeight : 500;
  
  var centerX = containerWidth / 2;
  var centerY = containerHeight / 2;

  // Загружаем сохранённые позиции узлов
  var savedPositions = {};
  try {
    if (proj.mindmap_positions) {
      savedPositions = JSON.parse(proj.mindmap_positions);
    }
  } catch (e) {
    savedPositions = {};
  }

  // Загружаем сохранённые связи между блоками
  var edges = [];
  try {
    if (proj.mindmap_graph) {
      var parsedGraph = JSON.parse(proj.mindmap_graph);
      if (Array.isArray(parsedGraph)) edges = parsedGraph;
    }
  } catch (e) {
    edges = [];
  }

  // Загружаем заголовки/группы
  var headings = [];
  try {
    if (proj.mindmap_headings) {
      var parsedHeadings = JSON.parse(proj.mindmap_headings);
      if (Array.isArray(parsedHeadings)) {
        headings = parsedHeadings.filter(function(h) { return h && h.id && h.label; });
      }
    }
  } catch (e) {
    headings = [];
  }

  var nodes = [];

  // Корневой узел: сохранённая позиция или детерминированное начало координат.
  // Не зависим от размеров контейнера, чтобы раскладка не «прыгала» между рендерами.
  var rootPos = savedPositions['root'];
  if (!rootPos || typeof rootPos.x !== 'number' || typeof rootPos.y !== 'number' || !isFinite(rootPos.x) || !isFinite(rootPos.y)) {
    rootPos = { x: 0, y: 0 };
  }
  nodes.push({
    id: 'root',
    label: proj.name || t('mindmap:root.projectFallback'),
    sub: [statusLabel(proj.status), proj.deadline ? formatDate(proj.deadline) : ''].filter(Boolean).join(' · '),
    x: rootPos.x,
    y: rootPos.y,
    color: proj.color || '#0071e3',
    isRoot: true,
    type: 'root',
    searchText: [proj.name, proj.description, statusLabel(proj.status)]
      .concat(proj.tags || []).filter(Boolean).join(' '),
    preview: previewCard('layers', proj.name || t('mindmap:root.projectFallback'),
      statusLabel(proj.status) + (proj.deadline ? ' • ' + formatDate(proj.deadline) : ''),
      renderMarkdown(proj.description || t('mindmap:root.noDescription'))),
    action: null
  });

  // Собираем все дочерние узлы
  var childNodes = [];

  // Заметки
  var notes = proj.notes || [];
  for (var i = 0; i < notes.length; i++) {
    (function(note) {
      var attCount = Array.isArray(note.attachments) ? note.attachments.length : 0;
      var noteMeta = formatDateAbsolute(note.created_at) || '';
      if (attCount) noteMeta += (noteMeta ? ' · ' : '') + t('mindmap:note.attachments', { count: attCount });
      childNodes.push({
        id: 'note_' + note.id,
        entityId: note.id,
        label: (note.title || t('mindmap:note.untitled')).slice(0, 30),
        sub: noteMeta,
        type: 'note',
        color: '#34c759',
        searchText: [note.title, note.text].concat(note.tags || []).filter(Boolean).join(' '),
        preview: previewCard('note', note.title || t('mindmap:note.noTitle'),
          formatDate(note.created_at),
          renderMarkdown((note.text || '—').slice(0, 800)),
          previewAttachments(note.attachments, proj) + refsPreviewHTML(note, proj, { showNotes: false })),
        action: function() { openMindMapEntity('note', note.id); }
      });
    })(notes[i]);
  }

  // Чеклист
  var checklist = proj.checklist || [];
  for (var j = 0; j < checklist.length; j++) {
    (function(item) {
      var subs = item.subtasks || [];
      var body = subs.length
        ? subs.map(function(s) { return '<div class="mm-preview-sub">' + (s.done ? '✓' : '○') + ' ' + escapeHTML(s.text) + '</div>'; }).join('')
        : (item.done ? t('mindmap:checklist.done') : t('mindmap:checklist.notDone'));
      var doneCount = subs.filter(function(s) { return s.done; }).length;
      var chkMeta = subs.length
        ? format.formatNumber(doneCount) + '/' + format.formatNumber(subs.length)
        : (item.done ? t('mindmap:checklist.done') : t('mindmap:checklist.inProgress'));
      if (item.priority) chkMeta += ' · ' + String(item.priority).toUpperCase();
      var itemPriority = priorityLabel(item.priority);
      var meta = item.done
        ? (itemPriority ? t('mindmap:checklist.metaDone', { priority: itemPriority }) : t('mindmap:checklist.done'))
        : itemPriority;
      childNodes.push({
        id: 'chk_' + item.id,
        entityId: item.id,
        label: item.text.slice(0, 30),
        sub: chkMeta,
        type: 'checklist',
        color: item.done ? '#aeaeb2' : '#ff9500',
        searchText: [item.text].concat(subs.map(function(s) { return s.text; })).filter(Boolean).join(' '),
        preview: previewCard('check', item.text, meta, body, previewAttachments(item.attachments, proj)),
        action: function() { openMindMapEntity('checklist', item.id); }
      });
    })(checklist[j]);
  }

  // Вехи
  var milestones = proj.milestones || [];
  for (var k = 0; k < milestones.length; k++) {
    (function(ms) {
      childNodes.push({
        id: 'ms_' + ms.id,
        entityId: ms.id,
        label: ms.title.slice(0, 30),
        sub: formatDate(ms.date) || t('mindmap:milestone.noDate'),
        type: 'milestone',
        color: '#af52de',
        searchText: [ms.title, ms.description].filter(Boolean).join(' '),
        preview: previewCard('flag', ms.title, formatDate(ms.date), renderMarkdown(ms.description || '')),
        action: function() { openMindMapEntity('milestone', ms.id); }
      });
    })(milestones[k]);
  }

  // Версии
  var versions = proj.versions || [];
  var vNodes = versions;
  for (var v = 0; v < vNodes.length; v++) {
    (function(ver) {
      childNodes.push({
        id: 'ver_' + ver.id,
        entityId: ver.id,
        label: 'v' + ver.number,
        sub: formatDate(ver.date) || t('mindmap:version.fallback'),
        type: 'version',
        color: '#0071e3',
        searchText: ['v' + ver.number, ver.number, ver.description].filter(Boolean).join(' '),
        preview: previewCard('git-branch', t('mindmap:version.label', { number: ver.number }), formatDate(ver.date), renderMarkdown(ver.description || ''),
          previewAttachments(ver.attachments, proj) + refsPreviewHTML(ver, proj)),
        action: function() { openMindMapEntity('version', ver.id); }
      });
    })(vNodes[v]);
  }

  // Файлы, которые пользователь сам закрепил на карте
  var files = proj.files || [];
  var pinnedFiles = parseMindmapFiles(proj.mindmap_files);
  var fileById = {};
  for (var ff = 0; ff < files.length; ff++) fileById[files[ff].id] = files[ff];

  for (var f = 0; f < pinnedFiles.length; f++) {
    (function(entry) {
      if (entry.kind === 'upload') {
        var file = fileById[entry.id];
        if (!file) return;
        childNodes.push({
          id: 'file_' + file.id,
          entityId: file.id,
          label: file.original_name.slice(0, 25),
          sub: [file.type || '', formatFileSize(file.size)].filter(Boolean).join(' · '),
          type: 'file',
          color: '#ff9500',
          searchText: [file.original_name, file.type].filter(Boolean).join(' '),
          preview: previewCard('file', file.original_name,
            (file.type ? file.type + ' • ' : '') + formatFileSize(file.size), ''),
          action: function() { openMindMapEntity('file', file.id); }
        });
      } else if (entry.kind === 'path') {
        var p = entry.path;
        var base = p.split('/').pop() || p;
        childNodes.push({
          id: 'fs_' + encodeURIComponent(p),
          fsPath: p,
          label: base.slice(0, 25),
          sub: t('mindmap:file.onDisk'),
          type: 'fsfile',
          color: '#ff9f0a',
          searchText: [base, p].filter(Boolean).join(' '),
          preview: previewCard('file', base, escapeHTML(p), ''),
          action: function() { openMindMapEntity('fsfile', p); }
        });
      }
    })(pinnedFiles[f]);
  }

  // Распределяем узлы по кругу с разными радиусами по типам
  var typeRadius = {
    'note': 160,
    'version': 200,
    'checklist': 240,
    'file': 280,
    'fsfile': 280,
    'milestone': 320
  };

  var typeOrder = { 'note': 0, 'version': 1, 'checklist': 2, 'file': 3, 'fsfile': 3, 'milestone': 4 };
  childNodes.sort(function(a, b) {
    return (typeOrder[a.type] || 0) - (typeOrder[b.type] || 0);
  });

  var totalChildren = childNodes.length;
  for (var i = 0; i < totalChildren; i++) {
    var child = childNodes[i];
    var savedPos = savedPositions[child.id];
    
    if (savedPos && typeof savedPos.x === 'number' && typeof savedPos.y === 'number' &&
        isFinite(savedPos.x) && isFinite(savedPos.y)) {
      child.x = savedPos.x;
      child.y = savedPos.y;
    } else {
      var angle = (i / Math.max(1, totalChildren)) * Math.PI * 2 - Math.PI / 2;
      var radius = typeRadius[child.type] || 200;
      // Детерминированный сдвиг: раскладка не «прыгает» между рендерами
      var jitter = stableJitter(child.id, 15);

      // Новые блоки ставим вокруг сохранённого корня, а не вокруг центра контейнера
      child.x = rootPos.x + Math.cos(angle) * (radius + jitter);
      child.y = rootPos.y + Math.sin(angle) * (radius + jitter);
    }
    
    child.isRoot = false;
    nodes.push(child);
  }

  // Заголовки/группы как узлы
  var nodeIdSet = {};
  for (var ni0 = 0; ni0 < nodes.length; ni0++) nodeIdSet[nodes[ni0].id] = true;

  for (var hi = 0; hi < headings.length; hi++) {
    (function(h, hIndex) {
      // Чистим данные старых версий: root не может быть ребёнком группы
      h.children = (h.children || []).filter(function(cid) { return cid !== 'root' && nodeIdSet[cid]; });
      var hp = savedPositions[h.id];
      var hpOk = hp && typeof hp.x === 'number' && typeof hp.y === 'number' && isFinite(hp.x) && isFinite(hp.y);
      var hx = hpOk ? hp.x : (rootPos.x + (hIndex - (headings.length - 1) / 2) * 240);
      var hy = hpOk ? hp.y : (rootPos.y - 300);
      nodes.push({
        id: h.id,
        label: h.label,
        sub: h.children.length
          ? t('mindmap:node.group.blocks', { count: h.children.length })
          : t('mindmap:node.group.empty'),
        x: hx,
        y: hy,
        color: groupColor(h.id),
        type: 'heading',
        heading: true,
        searchText: h.label,
        meta: h,
        collapsed: !!h.collapsed,
        childrenCount: h.children.length,
        isRoot: false
      });
      h.children.forEach(function(cid) {
        var cn = findNode(nodes, cid);
        if (cn) cn.parent = h.id;
      });
    })(headings[hi], hi);
  }

  // Прячем детей свёрнутых групп
  var collapsedKids = {};
  for (var ch = 0; ch < headings.length; ch++) {
    if (headings[ch].collapsed) {
      (headings[ch].children || []).forEach(function(cid) { collapsedKids[cid] = true; });
    }
  }
  for (var hn = 0; hn < nodes.length; hn++) {
    if (!nodes[hn].isRoot && !nodes[hn].heading) {
      nodes[hn].hidden = !!collapsedKids[nodes[hn].id];
    }
  }

  // Оставляем связи только между существующими узлами
  var nodeById = {};
  for (var i = 0; i < nodes.length; i++) {
    nodeById[nodes[i].id] = nodes[i];
  }
  edges = edges.filter(function(e) {
    return e && nodeById[e.from] && nodeById[e.to] && e.from !== e.to;
  });

  var svgLines = renderEdges(null, nodes, edges);

  // Рассчитываем начальный трансформ (центрирование) сразу, без задержки
  var sumX = 0, sumY = 0;
  for (var i = 0; i < nodes.length; i++) {
    sumX += nodes[i].x;
    sumY += nodes[i].y;
  }
  var avgX = sumX / Math.max(1, nodes.length);
  var avgY = sumY / Math.max(1, nodes.length);
  var initOffsetX = containerWidth / 2 - avgX;
  var initOffsetY = containerHeight / 2 - avgY;
  var initTransform = 'translate(' + initOffsetX + 'px, ' + initOffsetY + 'px) scale(1)';

  // Единый размер полотна: 2000px достаточно для любого сценария
  var largeSize = 2000;
  var svgWidth = largeSize;
  var svgHeight = largeSize;

  var html = '';
  html += '<div class="mindmap-container mm-mounting" id="mindmapCanvas" style="width:100%;height:100%;position:relative;cursor:grab;background:var(--mindmap-bg);border-radius:var(--radius);border:1px solid var(--border);overflow:hidden">';
  html += '<svg id="mindmapSvg" style="position:absolute;top:0;left:0;width:' + svgWidth + 'px;height:' + svgHeight + 'px;pointer-events:none;transform-origin:0 0;overflow:visible;transform:' + initTransform + '">' + svgLines + '</svg>';
  html += '<div id="mindmapNodesLayer" style="position:absolute;top:0;left:0;width:' + svgWidth + 'px;height:' + svgHeight + 'px;pointer-events:none;transform-origin:0 0;transform:' + initTransform + '">';

  for (var i = 0; i < nodes.length; i++) {
    html += buildNodeHTML(nodes[i]);
  }

  html += '</div>';

  // Мини-карта и панель управления (правый нижний угол)
  html += '<div class="mm-hud' + (showMinimap ? '' : ' minimap-hidden') + '" id="mmHud">';
  html += '<div class="mm-minimap" id="mmMinimap" title="' + escapeHTML(t('mindmap:hud.minimap.title')) + '">';
  html += '<div class="mm-minimap-inner" id="mmMinimapInner"></div>';
  html += '</div>';
  html += '<div class="mm-controls">';
  html += '<button class="mm-ctrl" type="button" data-mm-action="zoom-out" title="' + escapeHTML(t('mindmap:hud.zoom.out')) + '">' + svgIcon('zoom-out', 'sm') + '</button>';
  html += '<button class="mm-ctrl mm-zoom-label" type="button" data-mm-action="zoom-reset" title="' + escapeHTML(t('mindmap:hud.zoom.reset')) + '">' + escapeHTML(zoomLabelText(1)) + '</button>';
  html += '<button class="mm-ctrl" type="button" data-mm-action="zoom-in" title="' + escapeHTML(t('mindmap:hud.zoom.in')) + '">' + svgIcon('zoom-in', 'sm') + '</button>';
  html += '<span class="mm-ctrl-sep"></span>';
  html += '<button class="mm-ctrl" type="button" data-mm-action="fullscreen" title="' + escapeHTML(t('mindmap:hud.fullscreen.enter')) + '">' + svgIcon('expand', 'sm') + '</button>';
  html += '<button class="mm-ctrl' + (showMinimap ? ' active' : '') + '" type="button" data-mm-action="minimap" title="' + escapeHTML(t(showMinimap ? 'mindmap:hud.minimap.hide' : 'mindmap:hud.minimap.show')) + '">' + svgIcon('map', 'sm') + '</button>';
  html += '</div>';
  html += '</div>';

  html += '</div>';

  // Данные для взаимодействия
  window._mindmapData = {
    nodes: nodes,
    proj: proj,
    edges: edges,
    headings: headings,
    linkMode: null,
    scale: 1,
    offsetX: initOffsetX,
    offsetY: initOffsetY,
    token: myToken,
    mounted: false,
    viewportReady: false,
    dragging: false,
    dragNode: null,
    startX: 0,
    startY: 0,
    nodeStartX: 0,
    nodeStartY: 0,
    nodeOrigLeft: 0,
    nodeOrigTop: 0,
    containerId: containerId,
    centerX: centerX,
    centerY: centerY,
    savedPositions: savedPositions,
    fullscreen: false,
    minimap: null,
    wasDragged: false,  // Флаг: был ли drag на этом узле
    dirty: false,       // Флаг: были ли реальные изменения позиций
    edgeDrag: null,     // Индекс перетаскиваемой связи
    edgeDragOffset: null, // Смещение курсора относительно ручки изгиба
    selectMode: false,  // Режим массового выделения блоков
    selected: {},       // Карта выделенных узлов: id -> true
    searchQuery: '',
    searchMatches: [],
    searchIndex: -1,
    searchExpanded: {}  // Группы, временно раскрытые поиском
  };

  return html;
}

// Монтирует карту в уже вставленный в DOM контейнер: навешивает обработчики
// и восстанавливает камеру. Вызывается после вставки HTML (bindDetailEvents,
// «Обновить», асинхронная загрузка модуля).
export function mountMindMap(containerId, proj) {
  var data = window._mindmapData;
  var containerEl = document.getElementById(containerId);
  if (!data || !containerEl) return;
  if (proj && data.proj && String(proj.id) !== String(data.proj.id)) return;
  if (data.mounted) return;

  var svgEl = document.getElementById('mindmapSvg');
  var nodesLayer = document.getElementById('mindmapNodesLayer');
  if (!svgEl || !nodesLayer) return;

  data.containerId = containerId;
  data.mounted = true;

  rebuildMindMapIndex(data);
  measureNodeSizes(data);
  cacheEdgeElements(data, svgEl);
  // Начальная разметка SVG строится до измерения карточек (по размерам
  // по умолчанию), поэтому сразу пересчитываем линии по реальным границам.
  updateAllEdgeGeometry(data);

  // Реальные размеры контейнера уже известны — применяем сохранённую камеру
  // (или один раз подгоняем карту под экран для нового проекта).
  reconcileMindMapViewport(data);

  // ---- Мини-карта и панель управления ----
  applyMinimapVisibility();
  buildMinimap(data);

  var hudEl = document.getElementById('mmHud');
  var minimapEl = document.getElementById('mmMinimap');

    function onHudClick(e) {
      var btn = e.target.closest ? e.target.closest('[data-mm-action]') : null;
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      var action = btn.getAttribute('data-mm-action');
      if (action === 'zoom-in') zoomMindMapBy(1.2);
      else if (action === 'zoom-out') zoomMindMapBy(1 / 1.2);
      else if (action === 'zoom-reset') centerMindMap();
      else if (action === 'fullscreen') setMindMapFullscreen(!data.fullscreen);
      else if (action === 'minimap') setMinimapVisible(!showMinimap);
    }

    function minimapPointToWorld(clientX, clientY) {
      var mm = data.minimap;
      var rect = data.minimapRect || document.getElementById('mmMinimapInner').getBoundingClientRect();
      return {
        x: ((clientX - rect.left) - mm.ox) / mm.scale,
        y: ((clientY - rect.top) - mm.oy) / mm.scale
      };
    }

    function panToMinimapPoint(clientX, clientY) {
      if (!data.minimap) return;
      var world = minimapPointToWorld(clientX, clientY);
      var w = data.viewW, h = data.viewH;
      if (!w || !h) {
        var c = document.getElementById(data.containerId);
        if (!c) return;
        w = data.viewW = c.clientWidth;
        h = data.viewH = c.clientHeight;
      }
      data.offsetX = w / 2 - world.x * data.scale;
      data.offsetY = h / 2 - world.y * data.scale;
      updateTransform(svgEl, nodesLayer, data);
      scheduleMindMapViewportSave(data);
    }

    function onMinimapDown(e) {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      hideNodePreview();
      setMindMapInteracting(data, true, true);
      data.mmPanDrag = true;
      var inner = document.getElementById('mmMinimapInner');
      data.minimapRect = inner ? inner.getBoundingClientRect() : null;
      panToMinimapPoint(e.clientX, e.clientY);
    }

    function onMinimapMove(e) {
      if (!data.mmPanDrag) return;
      panToMinimapPoint(e.clientX, e.clientY);
    }

    function onMinimapUp() {
      if (!data.mmPanDrag) return;
      data.mmPanDrag = false;
      data.minimapRect = null;
      setMindMapInteracting(data, false);
      saveMindMapViewport(data);
    }

    if (hudEl) hudEl.addEventListener('click', onHudClick);
    if (minimapEl) minimapEl.addEventListener('mousedown', onMinimapDown);
    document.addEventListener('mousemove', onMinimapMove);
    document.addEventListener('mouseup', onMinimapUp);

    // Зум колёсиком
    function onWheel(e) {
      e.preventDefault();
      hideNodePreview();

      var rect = containerEl.getBoundingClientRect();
      var mouseX = e.clientX - rect.left;
      var mouseY = e.clientY - rect.top;

      var delta = e.deltaY > 0 ? -0.1 : 0.1;
      var newScale = Math.max(0.3, Math.min(2, data.scale + delta));

      var scaleChange = newScale / data.scale;
      data.offsetX = mouseX - (mouseX - data.offsetX) * scaleChange;
      data.offsetY = mouseY - (mouseY - data.offsetY) * scaleChange;
      data.scale = newScale;

      setMindMapInteracting(data, true, true);
      if (data.interactTimer) clearTimeout(data.interactTimer);
      data.interactTimer = setTimeout(function() {
        data.interactTimer = null;
        setMindMapInteracting(data, false);
        saveMindMapViewport(data);
      }, 160);

      data.viewDirty = true;
      requestMindMapFrame();
    }

    // Перевод координат экрана в координаты полотна
    function screenToCanvas(clientX, clientY) {
      var rect = containerEl.getBoundingClientRect();
      return {
        x: (clientX - rect.left - data.offsetX) / data.scale,
        y: (clientY - rect.top - data.offsetY) / data.scale
      };
    }

    function startEdgeDrag(target, e) {
      var idx = parseInt(target.getAttribute('data-edge-hit'));
      var ed = data.edges[idx];
      if (!ed) return;
      var a = getMmNode(data, ed.from);
      var b = getMmNode(data, ed.to);
      if (!a || !b || a.hidden || b.hidden) return;

      // Сохраняем смещение между курсором и точкой изгиба, чтобы линия
      // не прыгала в первый момент перетаскивания. У прямой связи берём
      // ближайшую точку хорды — изгиб начнётся ровно там, где её схватили.
      var p = screenToCanvas(e.clientX, e.clientY);
      var h0;
      if (hasEdgeBend(ed)) {
        h0 = edgeHandle(data, a, b, ed);
      } else {
        var anchors = edgeAnchors(data, a, b);
        h0 = closestPointOnSegment(p, anchors.s, anchors.t);
      }
      data.edgeDragOffset = { x: h0.x - p.x, y: h0.y - p.y };

      hideNodePreview();
      setMindMapInteracting(data, true);
      data.edgeDrag = idx;
      containerEl.style.cursor = 'grabbing';
    }

    // Панорамирование фона
    function onContainerMouseDown(e) {
      if (e.button !== 0) return;
      if (e.target.closest && e.target.closest('.mm-selection-bar')) return;
      if (e.target.closest && e.target.closest('.mm-hud')) return;

      // Перетаскивание связи (сгибание стрелки)
      var edgeHit = e.target.closest && e.target.closest('[data-edge-hit]');
      if (edgeHit) {
        e.preventDefault();
        e.stopPropagation();
        startEdgeDrag(edgeHit, e);
        return;
      }

      if (data.dragNode) return;
      if (e.target.closest && e.target.closest('.mindmap-node')) return;

      hideNodePreview();
      if (data.linkMode) { cancelLinkMode(); return; }

      data.dragging = true;
      data.startX = e.clientX - data.offsetX;
      data.startY = e.clientY - data.offsetY;
      setMindMapInteracting(data, true, true);
      containerEl.style.cursor = 'grabbing';
      e.preventDefault();
    }

    // Движение/отпускание изгиба связи
    function onDocMouseMoveEdge(e) {
      if (data.edgeDrag == null) return;
      var ed = data.edges[data.edgeDrag];
      if (!ed) return;
      var a = getMmNode(data, ed.from);
      var b = getMmNode(data, ed.to);
      if (!a || !b) return;
      var p = screenToCanvas(e.clientX, e.clientY);
      var off = data.edgeDragOffset || { x: 0, y: 0 };
      setEdgeWaypoint(ed, a, b, { x: p.x + off.x, y: p.y + off.y });
      data.dirtyEdgeIndex = data.edgeDrag;
      requestMindMapFrame();
    }

    function onDocMouseUpEdge() {
      if (data.edgeDrag == null) return;
      data.edgeDrag = null;
      data.edgeDragOffset = null;
      setMindMapInteracting(data, false);
      if (containerEl) containerEl.style.cursor = 'grab';
      saveMindMapGraph();
    }

    function onDocMouseMovePan(e) {
      if (!data.dragging || data.dragNode) return;
      data.offsetX = e.clientX - data.startX;
      data.offsetY = e.clientY - data.startY;
      data.viewDirty = true;
      requestMindMapFrame();
    }

    function onDocMouseUpPan() {
      if (!data.dragging) return;
      data.dragging = false;
      setMindMapInteracting(data, false);
      if (containerEl) containerEl.style.cursor = 'grab';
      saveMindMapViewport(data);
    }

    // Двойной клик — выпрямление связи или центрирование
    function onDblClick(e) {
      var edgeHit = e.target.closest && e.target.closest('[data-edge-hit]');
      if (edgeHit) {
        e.preventDefault();
        var idx = parseInt(edgeHit.getAttribute('data-edge-hit'));
        var ed = data.edges[idx];
        if (ed) {
          clearEdgeBend(ed);
          updateCustomEdge(data, idx);
          saveMindMapGraph();
        }
        return;
      }
      if (e.target.closest && e.target.closest('.mindmap-node')) return;
      centerMindMap();
    }

    // ПКМ по фону — меню создания; ПКМ по связи — меню связи
    function onContextMenu(e) {
      var edgeHit = e.target.closest && e.target.closest('[data-edge-hit]');
      if (edgeHit) {
        if (data.selectMode) { e.preventDefault(); return; }
        e.preventDefault();
        showEdgeMenu(e, parseInt(edgeHit.getAttribute('data-edge-hit')));
        return;
      }
      if (e.target.closest('.mindmap-node')) return;
      e.preventDefault();
      if (data.selectMode) return;
      showMindMapMenu(e, data.proj);
    }

    // Esc — отмена режима связывания / выделения
    function onKeyDown(e) {
      if (e.key !== 'Escape') return;
      if (data.fullscreen) { setMindMapFullscreen(false); return; }
      if (data.selectMode) { exitSelectMode(); return; }
      if (data.linkMode) cancelLinkMode();
    }

    // Привязка обработчиков к узлу (используется и для новых узлов)
    function bindNode(nodeEl) {
      if (!nodeEl || nodeEl.dataset.bound) return;
      nodeEl.dataset.bound = '1';
      var nodeId = nodeEl.dataset.nodeId;

      nodeEl.addEventListener('click', function(e) {
        if (data.wasDragged) { data.wasDragged = false; e.stopPropagation(); return; }
        e.stopPropagation();
        if (data.selectMode) {
          var sn = getMmNode(data, nodeId);
          if (sn && !sn.isRoot && !isHeading(sn)) toggleNodeSelected(nodeId);
          return;
        }
        if (data.linkMode) { handleLinkClick(nodeId); return; }
        var node = getMmNode(data, nodeId);
        if (node && node.action) { node.action(); return; }
        if (node && isHeading(node) && (node.childrenCount || 0) > 0) {
          toggleHeadingCollapse(nodeId);
        }
      });

      nodeEl.addEventListener('contextmenu', function(e) {
        e.preventDefault();
        e.stopPropagation();
        if (data.selectMode) { clearNodeContextHighlight(); return; }
        showNodeMenu(e, nodeId);
        if (mindMapMenuEl) {
          clearNodeContextHighlight();
          nodeEl.classList.add('mm-node-context');
        }
      });

      nodeEl.addEventListener('mouseenter', function() {
        if (data.selectMode) return;
        scheduleNodePreview(nodeEl, data);
      });
      nodeEl.addEventListener('mouseleave', function() {
        hideNodePreview();
      });

      nodeEl.addEventListener('mousedown', function(e) {
        if (e.button !== 0) return;
        window._mindmapNodeDragStart(e, nodeId);
      });
    }

    data.bindNode = bindNode;
    data.screenToCanvas = screenToCanvas;
    var nodeElements = containerEl.querySelectorAll('.mindmap-node');
    for (var i = 0; i < nodeElements.length; i++) {
      bindNode(nodeElements[i]);
    }
    updateGroupFrames(data);

    // ---- Поиск по блокам ----
    var searchInput = document.getElementById('mmSearch');

    function onSearchInput() {
      applyMindMapSearch(data, { reset: true, focus: true });
    }
    function onSearchKeyDown(e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        moveMindMapSearch(data, e.shiftKey ? -1 : 1);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (searchInput && searchInput.value) {
          searchInput.value = '';
          applyMindMapSearch(data, { reset: true, focus: false });
        } else if (searchInput) {
          searchInput.blur();
        }
      }
    }
    if (searchInput) {
      searchInput.addEventListener('input', onSearchInput);
      searchInput.addEventListener('keydown', onSearchKeyDown);
    }
    // После перерисовки карты (кнопка «Обновить») восстанавливаем активный запрос.
    if (searchInput && searchInput.value.trim()) {
      applyMindMapSearch(data, { reset: true, focus: false });
    }

    // Держим кэш размеров контейнера в актуальной состоянии: он нужен
    // миникарте и панорамированию, чтобы не читать layout в каждом кадре.
    // При изменении размеров сохраняем ту же мировую точку в центре.
    var mmResizeObserver = null;
    if (typeof window.ResizeObserver === 'function') {
      mmResizeObserver = new window.ResizeObserver(function() {
        if (data !== window._mindmapData) return;
        reconcileMindMapViewport(data);
      });
      mmResizeObserver.observe(containerEl);
    }

    // Перетаскивание узлов
    window._mindmapNodeDragStart = function(e, nodeId) {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      hideNodePreview();

      data.dragNode = nodeId;
      data.wasDragged = false;  // Сбрасываем флаг
      data.nodeStartX = e.clientX;
      data.nodeStartY = e.clientY;
      setMindMapInteracting(data, true);

      var node = getMmNode(data, nodeId);
      if (!node) return;

      data.nodeOrigLeft = node.x;
      data.nodeOrigTop = node.y;

      // Тянем заголовок — двигаем группу целиком
      data.groupOrig = null;
      if (isHeading(node) && node.meta) {
        data.groupOrig = (node.meta.children || []).map(function(cid) {
          var cn = getMmNode(data, cid);
          return cn ? { id: cid, x: cn.x, y: cn.y } : null;
        }).filter(Boolean);
      } else if (data.selectMode && data.selected[nodeId]) {
        // В режиме выделения двигаем все выбранные блоки
        data.groupOrig = selectedIds(data).filter(function(id) { return id !== nodeId; }).map(function(id) {
          var cn = getMmNode(data, id);
          return cn ? { id: id, x: cn.x, y: cn.y } : null;
        }).filter(Boolean);
      }

      var nodeEl = (data.nodeEls && data.nodeEls[nodeId]) || document.getElementById('mm_' + nodeId);
      data.dragEls = nodeEl ? [{ id: nodeId, el: nodeEl }] : [];
      if (nodeEl) {
        nodeEl.style.zIndex = '10';
        nodeEl.style.boxShadow = '0 2px 4px rgba(35, 33, 27, .06), 0 10px 22px rgba(35, 33, 27, .10)';
        nodeEl.style.cursor = 'grabbing';
      }
      if (data.groupOrig) {
        data.groupOrig.forEach(function(go) {
          var ge = (data.nodeEls && data.nodeEls[go.id]) || document.getElementById('mm_' + go.id);
          if (ge) data.dragEls.push({ id: go.id, el: ge });
        });
      }
      // Блоки, которые двигаются вместе с ведущим, не участвуют в привязке.
      data.dragIds = {};
      data.dragIds[nodeId] = true;
      var bounds = { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity };
      for (var di = 0; di < data.dragEls.length; di++) {
        var did = data.dragEls[di].id;
        data.dragEls[di].el.classList.add('mm-node-dragging');
        data.dragIds[did] = true;
        var dnode = getMmNode(data, did);
        if (!dnode) continue;
        var dsize = nodeSize(data, dnode);
        var dl = dnode.x - dsize.w / 2;
        var dr = dnode.x + dsize.w / 2;
        var dt = dnode.y - dsize.h / 2;
        var db = dnode.y + dsize.h / 2;
        if (dl < bounds.l) bounds.l = dl;
        if (dr > bounds.r) bounds.r = dr;
        if (dt < bounds.t) bounds.t = dt;
        if (db > bounds.b) bounds.b = db;
      }
      data.dragBounds = isFinite(bounds.l) ? bounds : null;
      data.dragNeighbors = buildDragNeighbors(data);

      data.dragRaw = { dx: 0, dy: 0 };
      data.dragSnapOffset = { dx: 0, dy: 0 };
      data.dragSnapOffsetTarget = { dx: 0, dy: 0 };
      data.dragSnapLocks = { x: null, y: null };
      data.dragApplied = { dx: 0, dy: 0 };
      data.dragUniform = null;
      data.dragRaf = 0;
      data.dragLastTick = 0;
      hideSnapLines(data);
    };

    // Плавное доведение блока до линии привязки и обратно.
    // Возвращает true, пока сглаживание ещё не доехало до цели.
    function updateDragVisual() {
      var raw = data.dragRaw;
      if (!raw) return false;
      var now = (window.performance && performance.now) ? performance.now() : Date.now();
      var dt = data.dragLastTick ? Math.min(64, Math.max(1, now - data.dragLastTick)) : 16.7;
      data.dragLastTick = now;
      var cur = data.dragSnapOffset;
      var tgt = data.dragSnapOffsetTarget;
      var k = 1 - Math.exp(-dt / 28);
      cur.dx += (tgt.dx - cur.dx) * k;
      cur.dy += (tgt.dy - cur.dy) * k;
      if (Math.abs(tgt.dx - cur.dx) < 0.02) cur.dx = tgt.dx;
      if (Math.abs(tgt.dy - cur.dy) < 0.02) cur.dy = tgt.dy;
      applyMindMapDragDelta(data, raw.dx + cur.dx, raw.dy + cur.dy);
      return cur.dx !== tgt.dx || cur.dy !== tgt.dy;
    }

    // Кадр планируется только по событию или пока идёт сглаживание привязки.
    // В покое цикл останавливается — main thread свободен.
    function dragTick() {
      data.dragRaf = 0;
      if (!data.dragNode) return;
      var active = updateDragVisual();
      if (active) {
        data.dragRaf = requestAnimationFrame(dragTick);
      } else {
        data.dragLastTick = 0;
      }
    }

    function scheduleDragFrame() {
      if (data.dragRaf || !data.dragNode) return;
      data.dragRaf = requestAnimationFrame(dragTick);
    }

    // Перетаскивание узла
    function onDocMouseMoveNode(e) {
      if (!data.dragNode) return;

      var dx = (e.clientX - data.nodeStartX) / data.scale;
      var dy = (e.clientY - data.nodeStartY) / data.scale;

      // Привязка к краям/центрам соседних блоков — только с зажатым Shift
      // Если узел сдвинулся хотя бы на 3px — считаем что был drag
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
        data.wasDragged = true;
        data.dirty = true;
      }

      data.dragRaw.dx = dx;
      data.dragRaw.dy = dy;

      if (data.wasDragged && e.shiftKey) {
        updateNodeAlignmentSnap(data);
      } else {
        data.dragSnapLocks = { x: null, y: null };
        data.dragSnapOffsetTarget.dx = 0;
        data.dragSnapOffsetTarget.dy = 0;
        hideSnapLines(data);
      }

      scheduleDragFrame();
    }

    // Отпускание узла
    function onDocMouseUpNode() {
      if (!data.dragNode) return;
      var draggedId = data.dragNode;

      if (data.dragRaf) { cancelAnimationFrame(data.dragRaf); data.dragRaf = 0; }
      if (data.dragRaw && data.dragSnapOffsetTarget) {
        // Фиксируем блок точно на линии привязки, даже если сглаживание
        // не успело доехать до неё за последний кадр.
        applyMindMapDragDelta(
          data,
          data.dragRaw.dx + data.dragSnapOffsetTarget.dx,
          data.dragRaw.dy + data.dragSnapOffsetTarget.dy
        );
      }
      hideSnapLines(data);

      var nodeEl = (data.nodeEls && data.nodeEls[draggedId]) || document.getElementById('mm_' + draggedId);
      if (nodeEl) {
        nodeEl.style.zIndex = '2';
        nodeEl.style.boxShadow = '';
        nodeEl.style.cursor = 'grab';
      }
      setMindMapInteracting(data, false);

      // Фиксируем финальные координаты и снимаем композитный сдвиг.
      if (data.dragEls) {
        for (var ei = 0; ei < data.dragEls.length; ei++) {
          var item = data.dragEls[ei];
          var dn = getMmNode(data, item.id);
          if (dn) {
            item.el.style.left = dn.x + 'px';
            item.el.style.top = dn.y + 'px';
          }
          item.el.style.translate = '';
          item.el.classList.remove('mm-node-dragging');
        }
        data.dragEls = null;
      }

      var node = getMmNode(data, draggedId);
      if (node) {
        data.savedPositions[node.id] = { x: node.x, y: node.y };

        // Обновляем членство при перемещении обычного блока
        if (data.dirty && !isHeading(node) && !node.isRoot && !data.selectMode) {
          var grp = findGroupAt(data, node.x, node.y);
          var target = grp ? grp.id : null;
          if (node.parent !== target) setNodeParent(data, node.id, target);
        }

        if (data.groupOrig) {
          data.groupOrig.forEach(function(go) {
            var gc = getMmNode(data, go.id);
            if (gc) data.savedPositions[gc.id] = { x: gc.x, y: gc.y };
          });
        }
      }

      var wasMoved = !!(data.dragApplied && (data.dragApplied.dx !== 0 || data.dragApplied.dy !== 0));
      var wasDirty = data.dirty || wasMoved;
      data.dragNode = null;
      data.groupOrig = null;
      data.dragIds = null;
      data.dragBounds = null;
      data.dragNeighbors = null;
      data.dragRaw = null;
      data.dragSnapOffset = null;
      data.dragSnapOffsetTarget = null;
      data.dragSnapLocks = null;
      data.dragApplied = null;

      // Догоняем геометрию связей, если последний кадр ещё не успел пройти.
      if (data.dirtyNodeIds) flushMindMapFrame(data);
      data.dragUniform = null;

      if (wasDirty) {
        data.dirty = false;
        saveMindMapPositions();
        updateGroupFrames(data);
        // После перетаскивания пересобираем миникарту: её границы
        // должны учитывать новые координаты блоков.
        scheduleMinimapRefresh(data);
      }
    }

    containerEl.addEventListener('wheel', onWheel, { passive: false });
    containerEl.addEventListener('mousedown', onContainerMouseDown);
    containerEl.addEventListener('dblclick', onDblClick);
    containerEl.addEventListener('contextmenu', onContextMenu);
    document.addEventListener('mousemove', onDocMouseMovePan);
    document.addEventListener('mouseup', onDocMouseUpPan);
    document.addEventListener('mousemove', onDocMouseMoveNode);
    document.addEventListener('mouseup', onDocMouseUpNode);
    document.addEventListener('mousemove', onDocMouseMoveEdge);
    document.addEventListener('mouseup', onDocMouseUpEdge);
    document.addEventListener('keydown', onKeyDown);

    // Снимаем все слушатели при повторном рендере
    currentCleanup = function() {
      if (mmResizeObserver) { mmResizeObserver.disconnect(); mmResizeObserver = null; }
      if (data.interactTimer) { clearTimeout(data.interactTimer); data.interactTimer = null; }
      if (data.viewSaveTimer) { clearTimeout(data.viewSaveTimer); data.viewSaveTimer = null; }
      if (data.dragRaf) { cancelAnimationFrame(data.dragRaf); data.dragRaf = 0; }
      hideSnapLines(data);
      setMindMapInteracting(data, false);
      if (hudEl) hudEl.removeEventListener('click', onHudClick);
      if (minimapEl) minimapEl.removeEventListener('mousedown', onMinimapDown);
      document.removeEventListener('mousemove', onMinimapMove);
      document.removeEventListener('mouseup', onMinimapUp);
      containerEl.removeEventListener('wheel', onWheel);
      containerEl.removeEventListener('mousedown', onContainerMouseDown);
      containerEl.removeEventListener('dblclick', onDblClick);
      containerEl.removeEventListener('contextmenu', onContextMenu);
      document.removeEventListener('mousemove', onDocMouseMovePan);
      document.removeEventListener('mouseup', onDocMouseUpPan);
      document.removeEventListener('mousemove', onDocMouseMoveNode);
      document.removeEventListener('mouseup', onDocMouseUpNode);
      document.removeEventListener('mousemove', onDocMouseMoveEdge);
      document.removeEventListener('mouseup', onDocMouseUpEdge);
      document.removeEventListener('keydown', onKeyDown);
      if (searchInput) {
        searchInput.removeEventListener('input', onSearchInput);
        searchInput.removeEventListener('keydown', onSearchKeyDown);
      }
    };
}

// Применяет сохранённую камеру (или один раз подгоняет карту под экран).
function applyInitialMindMapViewport(data, w, h) {
  if (!data || !w || !h) return;
  data.viewW = w;
  data.viewH = h;
  data.centerX = w / 2;
  data.centerY = h / 2;

  var svgEl = document.getElementById('mindmapSvg');
  var nodesLayer = document.getElementById('mindmapNodesLayer');
  var saved = loadSavedMindMapView(data.proj && data.proj.id);

  data.viewportReady = true;
  if (saved) {
    data.scale = saved.scale;
    data.offsetX = w / 2 - saved.cx * saved.scale;
    data.offsetY = h / 2 - saved.cy * saved.scale;
    updateTransform(svgEl, nodesLayer, data);
  } else {
    fitMindMapView(data);
  }

  var canvasEl = document.getElementById('mindmapCanvas');
  if (canvasEl) canvasEl.classList.remove('mm-mounting');
}

// Синхронизирует камеру с реальными размерами контейнера, сохраняя
// мировую точку в центре экрана и масштаб.
function reconcileMindMapViewport(data) {
  if (!data || !data.mounted) return;
  var containerEl = document.getElementById(data.containerId);
  if (!containerEl) return;

  var w = containerEl.clientWidth;
  var h = containerEl.clientHeight;
  if (!w || !h) return;

  if (!data.viewportReady) {
    applyInitialMindMapViewport(data, w, h);
    return;
  }

  var prevW = data.viewW || w;
  var prevH = data.viewH || h;
  data.centerX = w / 2;
  data.centerY = h / 2;
  if (w === prevW && h === prevH) return;

  var cx = (prevW / 2 - data.offsetX) / data.scale;
  var cy = (prevH / 2 - data.offsetY) / data.scale;
  data.viewW = w;
  data.viewH = h;
  data.offsetX = w / 2 - cx * data.scale;
  data.offsetY = h / 2 - cy * data.scale;
  updateTransform(document.getElementById('mindmapSvg'), document.getElementById('mindmapNodesLayer'), data);
}

// Подгоняет масштаб под содержимое карты (не увеличивает больше 100%)
function fitMindMapView(data) {
  if (!data) return;
  var containerEl = document.getElementById(data.containerId);
  var svgEl = document.getElementById('mindmapSvg');
  var nodesLayer = document.getElementById('mindmapNodesLayer');
  if (!containerEl || !svgEl || !nodesLayer) return;

  var cw = containerEl.clientWidth;
  var ch = containerEl.clientHeight;
  if (!cw || !ch) return;
  data.viewW = cw;
  data.viewH = ch;
  data.centerX = cw / 2;
  data.centerY = ch / 2;

  var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (var i = 0; i < data.nodes.length; i++) {
    var n = data.nodes[i];
    if (n.hidden) continue;
    var size = nodeSize(data, n);
    minX = Math.min(minX, n.x - size.w / 2);
    maxX = Math.max(maxX, n.x + size.w / 2);
    minY = Math.min(minY, n.y - size.h / 2);
    maxY = Math.max(maxY, n.y + size.h / 2);
  }
  if (!isFinite(minX)) return;

  var pad = 54;
  var scale = Math.min(1, (cw - pad * 2) / Math.max(1, maxX - minX), (ch - pad * 2) / Math.max(1, maxY - minY));
  if (!isFinite(scale) || scale <= 0) scale = 1;
  scale = Math.max(0.5, Math.min(1, scale));

  data.scale = scale;
  data.offsetX = cw / 2 - ((minX + maxX) / 2) * scale;
  data.offsetY = ch / 2 - ((minY + maxY) / 2) * scale;
  updateTransform(svgEl, nodesLayer, data);
  saveMindMapViewport(data);
}

function centerMindMap(keepScale) {
  var data = window._mindmapData;
  if (!data) return;
  
  var containerEl = document.getElementById(data.containerId);
  var svgEl = document.getElementById('mindmapSvg');
  var nodesLayer = document.getElementById('mindmapNodesLayer');
  if (!containerEl || !svgEl || !nodesLayer) return;
  
  var cw = containerEl.clientWidth;
  var ch = containerEl.clientHeight;
  data.viewW = cw;
  data.viewH = ch;
  data.centerX = cw / 2;
  data.centerY = ch / 2;
  
  // Считаем центр масс всех узлов
  var sumX = 0, sumY = 0;
  for (var i = 0; i < data.nodes.length; i++) {
    sumX += data.nodes[i].x;
    sumY += data.nodes[i].y;
  }
  var avgX = sumX / Math.max(1, data.nodes.length);
  var avgY = sumY / Math.max(1, data.nodes.length);
  
  data.offsetX = cw / 2 - avgX * data.scale;
  data.offsetY = ch / 2 - avgY * data.scale;
  if (!keepScale) data.scale = 1;
  
  updateTransform(svgEl, nodesLayer, data);
  saveMindMapViewport(data);
}

function updateTransform(svgEl, nodesLayer, data) {
  if (!svgEl || !nodesLayer || !data) return;
  var transformCss = 'translate3d(' + data.offsetX + 'px, ' + data.offsetY + 'px, 0) scale(' + data.scale + ')';
  svgEl.style.transform = transformCss;
  nodesLayer.style.transform = transformCss;
  // textContent трогаем только когда процент реально изменился —
  // иначе каждый кадр впустую инвалидирует layout панели.
  var pct = Math.round(data.scale * 100);
  if (data.zoomPct !== pct) {
    data.zoomPct = pct;
    var zoomLabel = document.querySelector('#mmHud .mm-zoom-label');
    if (zoomLabel) zoomLabel.textContent = zoomLabelText(data.scale);
  }
  updateMinimapViewport(data);
}

// ===================== Поиск по блокам =====================

function mindMapSearchTerms(query) {
  return String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
}

// Сбрасывает кэш подсветки блока, если его текст был переписан вне поиска.
function invalidateNodeSearchHighlight(data, id) {
  if (data && data.searchHighlight) delete data.searchHighlight[id];
}

function mindMapNodeMatchesSearch(node, terms) {
  if (!node || !terms.length) return false;
  var haystack = [node.label, node.sub, node.searchText].filter(Boolean).join('\n').toLowerCase();
  for (var i = 0; i < terms.length; i++) {
    if (haystack.indexOf(terms[i]) === -1) return false;
  }
  return true;
}

// Возвращает группы в исходное свёрнутое состояние после окончания поиска.
function restoreSearchExpanded(data) {
  var changed = false;
  var expanded = data.searchExpanded || {};
  for (var id in expanded) {
    if (!Object.prototype.hasOwnProperty.call(expanded, id)) continue;
    var heading = (data.headingById && data.headingById[id]) ||
      (data.headings || []).filter(function(h) { return h.id === id; })[0];
    if (heading && !heading.collapsed) {
      heading.collapsed = true;
      changed = true;
    }
  }
  data.searchExpanded = {};
  return changed;
}

function focusMindMapNode(data, nodeId) {
  var node = getMmNode(data, nodeId);
  if (!node || node.hidden) return;
  var containerEl = document.getElementById(data.containerId);
  var svgEl = document.getElementById('mindmapSvg');
  var nodesLayer = document.getElementById('mindmapNodesLayer');
  if (!containerEl || !svgEl || !nodesLayer) return;
  if (!data.viewW || !data.viewH) {
    data.viewW = containerEl.clientWidth;
    data.viewH = containerEl.clientHeight;
  }
  if (!data.viewW || !data.viewH) return;
  var scale = data.scale || 1;
  if (scale < 0.7) scale = 0.85;
  data.scale = scale;
  data.offsetX = data.viewW / 2 - node.x * scale;
  data.offsetY = data.viewH / 2 - node.y * scale;
  updateTransform(svgEl, nodesLayer, data);
  saveMindMapViewport(data);
}

function updateMindMapSearchUI(data) {
  var q = data.searchQuery || '';
  var matches = data.searchMatches || [];
  var countEl = document.getElementById('mmSearchCount');
  if (countEl) {
    if (!q) countEl.textContent = '';
    else if (!matches.length) countEl.textContent = t('mindmap:search.noMatches');
    else countEl.textContent = t('mindmap:search.counter', { current: data.searchIndex + 1, total: matches.length });
    countEl.classList.toggle('is-empty', !!q && !matches.length);
  }
}

function applyMindMapSearch(data, opts) {
  if (!data) return;
  opts = opts || {};
  var input = document.getElementById('mmSearch');
  var query = input ? input.value.trim() : '';
  var terms = mindMapSearchTerms(query);

  // Сначала возвращаем все группы, которые раскрывали прошлый поисковый запрос.
  var headingsChanged = restoreSearchExpanded(data);

  var matches = [];
  if (terms.length) {
    for (var i = 0; i < data.nodes.length; i++) {
      var n = data.nodes[i];
      if (mindMapNodeMatchesSearch(n, terms)) matches.push(n.id);
    }
    // Найденные блоки в свёрнутых группах временно показываем на карте.
    for (var m = 0; m < matches.length; m++) {
      var node = getMmNode(data, matches[m]);
      if (!node || !node.parent) continue;
      var heading = (data.headingById && data.headingById[node.parent]) ||
        (data.headings || []).filter(function(h) { return h.id === node.parent; })[0];
      if (heading && heading.collapsed) {
        heading.collapsed = false;
        data.searchExpanded[heading.id] = true;
        headingsChanged = true;
      }
    }
  }

  if (headingsChanged) {
    var shown = applyHiddenStates(data);
    refreshHeadingBadges(data);
    syncSvgVisibility(data);
    updateGroupFrames(data);
    if (shown) updateEdgesForNodes(data, shown);
    scheduleMinimapRefresh(data);
  }

  data.searchQuery = query;
  data.searchMatches = matches;
  if (opts.reset || data.searchIndex >= matches.length) {
    data.searchIndex = matches.length ? 0 : -1;
  } else if (!matches.length) {
    data.searchIndex = -1;
  }
  var currentId = data.searchIndex >= 0 ? matches[data.searchIndex] : null;
  var matchMap = {};
  for (var k = 0; k < matches.length; k++) matchMap[matches[k]] = true;

  var searching = terms.length > 0;
  var visual = data.searchVisual || (data.searchVisual = {});
  var highlighted = data.searchHighlight || (data.searchHighlight = {});
  var refs = data.searchEls || (data.searchEls = {});
  var changedIds = [];

  for (var j = 0; j < data.nodes.length; j++) {
    var node = data.nodes[j];
    var nid = node.id;
    var el = (data.nodeEls && data.nodeEls[nid]) || document.getElementById('mm_' + nid);
    if (!el) continue;
    var isMatch = !!matchMap[nid];
    var st = visual[nid] || (visual[nid] = {});
    var isMatchCls = searching && isMatch;
    var isCurrentCls = searching && nid === currentId;
    var isDimCls = searching && !isMatch;
    if (st.match !== isMatchCls) { el.classList.toggle('mm-search-match', isMatchCls); st.match = isMatchCls; }
    if (st.current !== isCurrentCls) { el.classList.toggle('mm-search-current', isCurrentCls); st.current = isCurrentCls; }
    if (st.dim !== isDimCls) { el.classList.toggle('mm-search-dim', isDimCls); st.dim = isDimCls; }

    var needHighlight = searching && isMatch;
    if (needHighlight) {
      if (highlighted[nid] === query) continue;
      highlighted[nid] = query;
      var ref = refs[nid];
      if (!ref) {
        ref = refs[nid] = {
          label: el.querySelector('.mm-node-label'),
          meta: el.querySelector('.mm-node-meta')
        };
      }
      if (ref.label) ref.label.innerHTML = highlightText(node.label || '', query);
      if (ref.meta) ref.meta.innerHTML = highlightText(node.sub || '', query);
      changedIds.push(nid);
    } else if (highlighted[nid] !== undefined) {
      delete highlighted[nid];
      var resetRef = refs[nid];
      if (!resetRef) {
        resetRef = refs[nid] = {
          label: el.querySelector('.mm-node-label'),
          meta: el.querySelector('.mm-node-meta')
        };
      }
      if (resetRef.label) resetRef.label.textContent = node.label || '';
      if (resetRef.meta) resetRef.meta.textContent = node.sub || '';
      changedIds.push(nid);
    }
  }
  updateMindMapSearchUI(data);

  // Меняется только разметка подсветки, поэтому перемеряем затронутые блоки.
  if (changedIds.length) scheduleNodeMeasure(data, changedIds);
  if (searching && opts.focus !== false && currentId) focusMindMapNode(data, currentId);
}

function moveMindMapSearch(data, delta) {
  if (!data) return;
  var matches = data.searchMatches || [];
  if (!matches.length) {
    applyMindMapSearch(data, { focus: false });
    return;
  }
  var next = (data.searchIndex + delta) % matches.length;
  if (next < 0) next += matches.length;
  data.searchIndex = next;
  applyMindMapSearch(data, { focus: true });
}

function ensureCanvasBounds(data) {
  var svg = document.getElementById('mindmapSvg');
  var nodesLayer = document.getElementById('mindmapNodesLayer');
  if (!svg || !data || !nodesLayer) return;

  // Пересчитываем границы всех узлов и расширяем полотно при необходимости
  var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (var i = 0; i < data.nodes.length; i++) {
    var nx = data.nodes[i].x;
    var ny = data.nodes[i].y;
    if (nx < minX) minX = nx;
    if (nx > maxX) maxX = nx;
    if (ny < minY) minY = ny;
    if (ny > maxY) maxY = ny;
  }
  var padding = 150;
  var neededWidth = (maxX - minX) + padding * 2;
  var neededHeight = (maxY - minY) + padding * 2;
  var currentWidth = parseInt(svg.style.width);
  var currentHeight = parseInt(svg.style.height);
  if (neededWidth > currentWidth || neededHeight > currentHeight) {
    var w = Math.max(currentWidth, neededWidth);
    var h = Math.max(currentHeight, neededHeight);
    svg.style.width = w + 'px';
    svg.style.height = h + 'px';
    nodesLayer.style.width = w + 'px';
    nodesLayer.style.height = h + 'px';
  }
}

// Показывает/прячет уже нарисованные связи по видимости их концов.
// Позволяет сворачивать/разворачивать группы и искать без пересборки SVG.
function syncSvgVisibility(data) {
  if (!data || !data.edgeEls) return;
  var els = data.edgeEls;
  for (var rid in els.rootLinks) {
    var link = els.rootLinks[rid];
    var rn = getMmNode(data, rid);
    var show = !!(showRootLinks && rn && !rn.hidden);
    var linkDisp = show ? '' : 'none';
    if (link.style.display !== linkDisp) link.style.display = linkDisp;
  }
  for (var i = 0; i < (data.edges || []).length; i++) {
    var entry = els.edges[i];
    if (!entry || !entry.g) continue;
    var ed = data.edges[i];
    var a = ed && getMmNode(data, ed.from);
    var b = ed && getMmNode(data, ed.to);
    var edgeDisp = (a && b && !a.hidden && !b.hidden) ? '' : 'none';
    if (entry.g.style.display !== edgeDisp) entry.g.style.display = edgeDisp;
  }
}

function updateSvgLines(data) {
  var svg = document.getElementById('mindmapSvg');
  if (!svg || !data) return;
  ensureCanvasBounds(data);
  var payload = renderEdges(data, data.nodes, data.edges);
  svg.innerHTML = payload;
  cacheEdgeElements(data, svg);
  syncSvgVisibility(data);
  scheduleMinimapRefresh(data);
}

// Кэширует элементы связей, чтобы во время drag менять только их атрибуты.
function cacheEdgeElements(data, svg) {
  var els = { rootLinks: {}, edges: [], edgesByNode: {} };
  var rootEls = svg.querySelectorAll('.mm-root-link');
  for (var i = 0; i < rootEls.length; i++) {
    els.rootLinks[rootEls[i].getAttribute('data-mm-root')] = rootEls[i];
  }

  var groups = svg.querySelectorAll('.mm-edge');
  for (var g = 0; g < groups.length; g++) {
    var group = groups[g];
    var idx = parseInt(group.getAttribute('data-edge-i'), 10);
    if (!isFinite(idx)) continue;
    var paths = group.querySelectorAll('path');
    els.edges[idx] = {
      g: group,
      line: paths[0] || null,
      hit: paths[1] || null,
      handle: group.querySelector('circle')
    };
    var ed = data.edges && data.edges[idx];
    if (!ed) continue;
    (els.edgesByNode[ed.from] || (els.edgesByNode[ed.from] = [])).push(idx);
    (els.edgesByNode[ed.to] || (els.edgesByNode[ed.to] = [])).push(idx);
  }

  data.edgeEls = els;
}

// Переставляет линию «корень → блок» по актуальным границам обоих блоков.
function applyRootLinkGeometry(data, link, root, target) {
  if (!link || !root || !target) return;
  var e = edgeAnchors(data, root, target);
  link.setAttribute('x1', fmtNum(e.s.x));
  link.setAttribute('y1', fmtNum(e.s.y));
  link.setAttribute('x2', fmtNum(e.t.x));
  link.setAttribute('y2', fmtNum(e.t.y));
}

// Обновляет геометрию одной связи (включая ручку изгиба).
function updateCustomEdge(data, idx) {
  var ed = data && data.edges && data.edges[idx];
  var entry = data && data.edgeEls && data.edgeEls.edges[idx];
  if (!ed || !entry) return;
  var a = getMmNode(data, ed.from);
  var b = getMmNode(data, ed.to);
  if (!a || !b) return;

  var d = edgePathD(data, a, b, ed);
  if (entry.lastD !== d) {
    entry.lastD = d;
    if (entry.line) entry.line.setAttribute('d', d);
    if (entry.hit) entry.hit.setAttribute('d', d);
  }

  var bent = hasEdgeBend(ed);
  if (bent) {
    if (!entry.handle && entry.g) {
      var circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      circle.setAttribute('data-edge-hit', String(idx));
      circle.setAttribute('r', '6');
      circle.setAttribute('style', 'fill:var(--accent);pointer-events:all;cursor:grab');
      entry.g.appendChild(circle);
      entry.handle = circle;
    }
    if (entry.handle) {
      var h = edgeHandle(data, a, b, ed);
      entry.handle.setAttribute('cx', fmtNum(h.x));
      entry.handle.setAttribute('cy', fmtNum(h.y));
    }
  } else if (entry.handle) {
    entry.handle.remove();
    entry.handle = null;
  }
}

// Инкрементально сдвигает только те связи, которые касаются изменившихся блоков.
function updateEdgesForNodes(data, ids, uniform) {
  if (!data) return;
  if (!data.edgeEls) {
    var svg = document.getElementById('mindmapSvg');
    if (!svg) return;
    cacheEdgeElements(data, svg);
  }
  var els = data.edgeEls;
  if (!els) return;
  var root = getMmNode(data, 'root');

  if (ids['root'] && showRootLinks && root) {
    for (var rid in els.rootLinks) {
      var rtarget = getMmNode(data, rid);
      if (rtarget && !rtarget.hidden) applyRootLinkGeometry(data, els.rootLinks[rid], root, rtarget);
    }
  }

  for (var nid in ids) {
    var n = getMmNode(data, nid);
    if (!n) continue;
    var link = els.rootLinks[nid];
    if (link && !n.hidden) applyRootLinkGeometry(data, link, root, n);
    var list = els.edgesByNode[nid];
    if (!list) continue;
    for (var i = 0; i < list.length; i++) {
      var idx = list[i];
      var ed = data.edges && data.edges[idx];
      if (!ed) continue;
      var ea = getMmNode(data, ed.from);
      var eb = getMmNode(data, ed.to);
      // Скрытые связи не видны; их геометрия обновится при показе концов.
      if (!ea || !eb || ea.hidden || eb.hidden) continue;
      // Оба конца сдвинулись одинаково (перетаскивание группы) —
      // относительная геометрия связи не изменилась.
      if (uniform && uniform.ids && uniform.ids[ed.from] && uniform.ids[ed.to]) continue;
      updateCustomEdge(data, idx);
    }
  }
}

// После смены размеров карточек пересчитывает все линии от корня и стрелки.
function updateAllEdgeGeometry(data) {
  if (!data) return;
  if (!data.edgeEls) {
    var svg = document.getElementById('mindmapSvg');
    if (!svg) return;
    cacheEdgeElements(data, svg);
  }
  var els = data.edgeEls;
  if (!els) return;
  var root = getMmNode(data, 'root');
  for (var rid in els.rootLinks) {
    var rtarget = getMmNode(data, rid);
    if (rtarget && !rtarget.hidden) applyRootLinkGeometry(data, els.rootLinks[rid], root, rtarget);
  }
  for (var i = 0; i < (data.edges || []).length; i++) {
    var ed = data.edges[i];
    var ea = getMmNode(data, ed.from);
    var eb = getMmNode(data, ed.to);
    if (!ea || !eb || ea.hidden || eb.hidden) continue;
    updateCustomEdge(data, i);
  }
}

// Рисует рёбра «корень → узел» и произвольные связи между блоками
function renderEdges(data, nodeList, edgeList) {
  var byId = {};
  var rootNode = null;
  for (var i = 0; i < nodeList.length; i++) {
    byId[nodeList[i].id] = nodeList[i];
    if (nodeList[i].isRoot) rootNode = nodeList[i];
  }

  // markerWidth/Height в userSpaceOnUse: размер наконечника не зависит от
  // толщины линии при hover, а refX=10 ставит остриё ровно в конец пути.
  var lines = '<defs><marker id="mmArrowHead" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="11" markerHeight="11" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,0 L10,5 L0,10 z" style="fill:var(--accent)"/></marker></defs>';

  if (rootNode && showRootLinks) {
    for (var j = 0; j < nodeList.length; j++) {
      var n = nodeList[j];
      if (n.isRoot || n.heading) continue;
      var dash = n.color === '#aeaeb2' ? ' stroke-dasharray="6,3"' : '';
      var opacity = n.type === 'file' ? '0.4' : '0.6';
      var re = edgeAnchors(data, rootNode, n);
      var rootDisp = n.hidden ? ' style="display:none"' : '';
      lines += '<line class="mm-root-link" data-mm-root="' + n.id + '" x1="' + fmtNum(re.s.x) + '" y1="' + fmtNum(re.s.y) + '" x2="' + fmtNum(re.t.x) + '" y2="' + fmtNum(re.t.y) + '" stroke="' + n.color + '" stroke-width="2"' + dash + ' opacity="' + opacity + '"' + rootDisp + '/>';
    }
  }

  if (edgeList) {
    for (var k = 0; k < edgeList.length; k++) {
      var ed = edgeList[k];
      var a = byId[ed.from];
      var b = byId[ed.to];
      if (!a || !b) continue;
      var d = edgePathD(data, a, b, ed);
      var bent = hasEdgeBend(ed);
      var edgeDisp = (a.hidden || b.hidden) ? ' style="display:none"' : '';
      lines += '<g class="mm-edge" data-edge-i="' + k + '"' + edgeDisp + '>';
      lines += '<path class="mm-edge-line" d="' + d + '" stroke="var(--accent)" stroke-width="2" fill="none" marker-end="url(#mmArrowHead)" opacity="0.9"/>';
      lines += '<path class="mm-edge-hit" d="' + d + '" data-edge-hit="' + k + '" stroke="transparent" stroke-width="16" fill="none" style="stroke:transparent;pointer-events:stroke;cursor:grab"/>';
      if (bent) {
        var h = edgeHandle(data, a, b, ed);
        lines += '<circle data-edge-hit="' + k + '" cx="' + fmtNum(h.x) + '" cy="' + fmtNum(h.y) + '" r="6" style="fill:var(--accent);pointer-events:all;cursor:grab"/>';
      }
      lines += '</g>';
    }
  }

  return lines;
}

var EDGE_EPS = 0.01;

// Новый формат изгиба: положение ручки относительно хорды центров блоков.
function hasCenterBend(ed) {
  return !!ed && typeof ed.bendT === 'number' && typeof ed.bendO === 'number' &&
    isFinite(ed.bendT) && isFinite(ed.bendO);
}

// Старый формат: доля вдоль хорды точек крепления (bt/bo).
function hasLegacyBend(ed) {
  return !!ed && typeof ed.bt === 'number' && typeof ed.bo === 'number' &&
    isFinite(ed.bt) && isFinite(ed.bo);
}

function hasEdgeBend(ed) {
  return !!ed && (hasCenterBend(ed) || hasLegacyBend(ed) ||
    typeof ed.mx === 'number' || typeof ed.my === 'number');
}

// Ручка привязана к хорде центров блоков, а не к точкам стыка: точки стыка
// сами скользят по краям вслед за ручкой, поэтому хранить изгиб от них нельзя.
function centerBendPoint(a, b, ed) {
  var dx = b.x - a.x;
  var dy = b.y - a.y;
  var len = Math.sqrt(dx * dx + dy * dy);
  if (len <= EDGE_EPS) return null;
  return {
    x: a.x + dx * ed.bendT - (dy / len) * ed.bendO,
    y: a.y + dy * ed.bendT + (dx / len) * ed.bendO
  };
}

function toCenterBend(a, b, h) {
  var dx = b.x - a.x;
  var dy = b.y - a.y;
  var lenSq = dx * dx + dy * dy;
  if (lenSq <= EDGE_EPS * EDGE_EPS) return null;
  var len = Math.sqrt(lenSq);
  var hx = h.x - a.x;
  var hy = h.y - a.y;
  return {
    bendT: (hx * dx + hy * dy) / lenSq,
    bendO: (-hx * dy + hy * dx) / len
  };
}

// Задаёт новое положение ручки изгиба (мировые координаты).
function setEdgeWaypoint(ed, a, b, h) {
  ed.mx = h.x;
  ed.my = h.y;
  var rel = toCenterBend(a, b, h);
  if (rel) {
    ed.bendT = rel.bendT;
    ed.bendO = rel.bendO;
  } else {
    delete ed.bendT;
    delete ed.bendO;
  }
  delete ed.bt;
  delete ed.bo;
}

function clearEdgeBend(ed) {
  if (!ed) return;
  delete ed.mx;
  delete ed.my;
  delete ed.bendT;
  delete ed.bendO;
  delete ed.bt;
  delete ed.bo;
}

var MM_NODE_RADIUS = 15;

// Точка выхода луча из центра блока на границу скруглённого прямоугольника.
// В отличие от фиксированных сторон (верх/низ/лево/право), такая точка
// непрерывно скользит по периметру карточки при изменении направления луча.
function roundedRectBorderPoint(data, n, ux, uy) {
  var size = nodeSize(data, n);
  var hw = (size.w || 128) / 2;
  var hh = (size.h || 44) / 2;
  var r = Math.min(MM_NODE_RADIUS, hw, hh);
  var ax = Math.abs(ux);
  var ay = Math.abs(uy);
  var t;

  if (ax <= 1e-9) {
    t = hh / Math.max(ay, 1e-9);
  } else if (ay <= 1e-9) {
    t = hw / ax;
  } else {
    var tx = hw / ax;
    if (ay * tx <= hh - r) {
      t = tx;
    } else {
      var ty = hh / ay;
      if (ax * ty <= hw - r) {
        t = ty;
      } else {
        // Луч пересекает скруглённый угол: ищем дальнюю точку
        // пересечения с окружностью угла.
        var cx = hw - r;
        var cy = hh - r;
        var dot = ax * cx + ay * cy;
        var c = cx * cx + cy * cy - r * r;
        var disc = dot * dot - c;
        t = disc >= 0 ? dot + Math.sqrt(disc) : Math.min(tx, ty);
      }
    }
  }

  return { x: n.x + ux * t, y: n.y + uy * t };
}

// Точки стыка прямой связи: на линии центров блоков.
function centerLineAnchors(data, a, b) {
  var dx = b.x - a.x;
  var dy = b.y - a.y;
  var len = Math.sqrt(dx * dx + dy * dy);
  var ux = 1;
  var uy = 0;
  if (len > EDGE_EPS) {
    ux = dx / len;
    uy = dy / len;
  }
  return {
    s: roundedRectBorderPoint(data, a, ux, uy),
    t: roundedRectBorderPoint(data, b, -ux, -uy)
  };
}

// Старый формат изгиба (bt/bo) считался от точек стыка прямой связи.
function legacyBendPoint(data, a, b, ed) {
  var e = centerLineAnchors(data, a, b);
  var dx = e.t.x - e.s.x;
  var dy = e.t.y - e.s.y;
  var len = Math.sqrt(dx * dx + dy * dy);
  if (len <= EDGE_EPS) return null;
  return {
    x: e.s.x + dx * ed.bt - (dy / len) * ed.bo,
    y: e.s.y + dy * ed.bt + (dx / len) * ed.bo
  };
}

// Точки стыка изогнутой связи: луч из центра каждого блока идёт к ручке.
// Сдвинули линию вправо — оба стыка плавно скользят по краям вправо.
function edgeAnchors(data, a, b, ed) {
  if (!ed || !hasEdgeBend(ed)) return centerLineAnchors(data, a, b);
  var h = edgeWaypoint(data, a, b, ed);

  var cdx = b.x - a.x;
  var cdy = b.y - a.y;
  var clen = Math.sqrt(cdx * cdx + cdy * cdy);
  var fux = clen > EDGE_EPS ? cdx / clen : 1;
  var fuy = clen > EDGE_EPS ? cdy / clen : 0;

  var adx = h.x - a.x;
  var ady = h.y - a.y;
  var alen = Math.sqrt(adx * adx + ady * ady);
  var aux = alen > EDGE_EPS ? adx / alen : fux;
  var auy = alen > EDGE_EPS ? ady / alen : fuy;

  var bdx = h.x - b.x;
  var bdy = h.y - b.y;
  var blen = Math.sqrt(bdx * bdx + bdy * bdy);
  var bux = blen > EDGE_EPS ? bdx / blen : -fux;
  var buy = blen > EDGE_EPS ? bdy / blen : -fuy;

  return {
    s: roundedRectBorderPoint(data, a, aux, auy),
    t: roundedRectBorderPoint(data, b, bux, buy)
  };
}

// Точка-ручка изогнутого ребра (через неё проходит кривая).
// Старый формат (mx/my) трактуется как абсолютная точка; если сохранена
// только одна координата, вторая берётся из середины линии центров.
function edgeWaypoint(data, a, b, ed) {
  if (hasCenterBend(ed)) {
    var centerPoint = centerBendPoint(a, b, ed);
    if (centerPoint) return centerPoint;
  }
  if (hasLegacyBend(ed)) {
    var oldPoint = legacyBendPoint(data, a, b, ed);
    if (oldPoint) return oldPoint;
  }
  var e = centerLineAnchors(data, a, b);
  var mx = typeof ed.mx === 'number' ? ed.mx : (e.s.x + e.t.x) / 2;
  var my = typeof ed.my === 'number' ? ed.my : (e.s.y + e.t.y) / 2;
  return { x: mx, y: my };
}

function edgeHandle(data, a, b, ed) {
  return edgeWaypoint(data, a, b, ed);
}

function distBetween(a, b) {
  var dx = b.x - a.x;
  var dy = b.y - a.y;
  return Math.sqrt(dx * dx + dy * dy);
}

function unitVector(from, to) {
  var dx = to.x - from.x;
  var dy = to.y - from.y;
  var len = Math.sqrt(dx * dx + dy * dy);
  if (len <= EDGE_EPS) return null;
  return { x: dx / len, y: dy / len };
}

function cubicSegmentD(p0, p1, p2, p3) {
  return 'C' + fmtNum(p1.x) + ' ' + fmtNum(p1.y) + ' ' + fmtNum(p2.x) + ' ' + fmtNum(p2.y) + ' ' + fmtNum(p3.x) + ' ' + fmtNum(p3.y);
}

// Плавная кривая S → H → T из двух кубических участков.
// В ручке H направления обоих участков совпадают (общая хорда S → T),
// поэтому излома нет, а длины управляющих отрезков пропорциональны
// расстоянию до ручки — возле блоков кривая не закручивается в петлю.
function bendPathD(s, h, t) {
  var chord = unitVector(s, t);
  var toH = unitVector(s, h);
  var fromH = unitVector(h, t);
  var tMid = chord;
  if (!tMid) {
    if (toH) tMid = { x: -toH.y, y: toH.x };
    else if (fromH) tMid = { x: -fromH.y, y: fromH.x };
    else tMid = { x: 0, y: 0 };
  }
  var tStart = toH || tMid;
  var tEnd = fromH || tMid;

  var shLen = distBetween(s, h);
  var htLen = distBetween(h, t);
  var shExists = shLen > EDGE_EPS;
  var htExists = htLen > EDGE_EPS;
  var d = 'M' + fmtNum(s.x) + ' ' + fmtNum(s.y);

  if (!shExists && !htExists) {
    return d + ' L' + fmtNum(t.x) + ' ' + fmtNum(t.y);
  }

  if (shExists) {
    var k1 = shLen / 3;
    var c1 = { x: s.x + tStart.x * k1, y: s.y + tStart.y * k1 };
    var c2 = { x: h.x - tMid.x * k1, y: h.y - tMid.y * k1 };
    d += cubicSegmentD(s, c1, c2, h);
  } else {
    d += ' L' + fmtNum(h.x) + ' ' + fmtNum(h.y);
  }

  if (htExists) {
    var k2 = htLen / 3;
    var c3 = { x: h.x + tMid.x * k2, y: h.y + tMid.y * k2 };
    var c4 = { x: t.x - tEnd.x * k2, y: t.y - tEnd.y * k2 };
    d += cubicSegmentD(h, c3, c4, t);
  }

  return d;
}

// Ближайшая точка отрезка S → T: с неё начинается изгиб прямой связи,
// чтобы линия не прыгала в момент захвата.
function closestPointOnSegment(p, a, b) {
  var dx = b.x - a.x;
  var dy = b.y - a.y;
  var lenSq = dx * dx + dy * dy;
  if (lenSq <= EDGE_EPS) return { x: a.x, y: a.y };
  var k = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  k = Math.max(0, Math.min(1, k));
  return { x: a.x + dx * k, y: a.y + dy * k };
}

// Прямая по умолчанию, плавная кривая через ручку — если задан изгиб.
function edgePathD(data, a, b, ed) {
  var e = edgeAnchors(data, a, b, ed);
  var d = 'M' + fmtNum(e.s.x) + ' ' + fmtNum(e.s.y);
  if (!hasEdgeBend(ed)) {
    return d + ' L' + fmtNum(e.t.x) + ' ' + fmtNum(e.t.y);
  }
  return bendPathD(e.s, edgeWaypoint(data, a, b, ed), e.t);
}

// ===================== Действия с картой (меню «…») =====================

function setAllHeadingsCollapsed(collapsed) {
  var data = window._mindmapData;
  if (!data) return;
  var headings = data.headings || [];
  var changed = false;
  for (var i = 0; i < headings.length; i++) {
    var h = headings[i];
    if (collapsed) {
      if ((h.children || []).length && !h.collapsed) { h.collapsed = true; changed = true; }
    } else if (h.collapsed) {
      h.collapsed = false;
      changed = true;
    }
  }
  if (!changed) return;
  var shown = applyHiddenStates(data);
  refreshHeadingBadges(data);
  syncSvgVisibility(data);
  updateGroupFrames(data);
  if (shown) updateEdgesForNodes(data, shown);
  scheduleMinimapRefresh(data);
  saveMindMapHeadings();
  showToast(collapsed ? t('mindmap:toast.allCollapsed') : t('mindmap:toast.allExpanded'));
}

function resetMindMapLayout() {
  var data = window._mindmapData;
  if (!data) return;
  hideNodePreview();

  var rootX = 0;
  var rootY = 0;

  var root = getMmNode(data, 'root');
  if (root) {
    root.x = rootX;
    root.y = rootY;
  }

  var typeOrder = { 'note': 0, 'version': 1, 'checklist': 2, 'file': 3, 'fsfile': 3, 'milestone': 4 };
  var typeRadius = {
    'note': 160,
    'version': 200,
    'checklist': 240,
    'file': 280,
    'fsfile': 280,
    'milestone': 320
  };
  var children = data.nodes.filter(function(n) { return !n.isRoot && !isHeading(n); });
  children.sort(function(a, b) {
    return (typeOrder[a.type] || 0) - (typeOrder[b.type] || 0);
  });
  var total = children.length;
  for (var i = 0; i < total; i++) {
    var child = children[i];
    var angle = (i / Math.max(1, total)) * Math.PI * 2 - Math.PI / 2;
    var radius = typeRadius[child.type] || 200;
    var jitter = stableJitter(child.id || '', 15);
    child.x = rootX + Math.cos(angle) * (radius + jitter);
    child.y = rootY + Math.sin(angle) * (radius + jitter);
  }

  var headings = data.headings || [];
  for (var hi = 0; hi < headings.length; hi++) {
    var hnode = getMmNode(data, headings[hi].id);
    if (!hnode) continue;
    hnode.x = rootX + (hi - (headings.length - 1) / 2) * 240;
    hnode.y = rootY - 300;
  }

  for (var ni = 0; ni < data.nodes.length; ni++) {
    var n = data.nodes[ni];
    var el = (data.nodeEls && data.nodeEls[n.id]) || document.getElementById('mm_' + n.id);
    if (!el) continue;
    el.style.left = n.x + 'px';
    el.style.top = n.y + 'px';
    el.style.translate = '';
  }

  data.savedPositions = {};
  saveMindMapPositions();
  ensureCanvasBounds(data);
  updateAllEdgeGeometry(data);
  updateGroupFrames(data);
  buildMinimap(data);
  fitMindMapView(data);
  showToast(t('mindmap:toast.layoutReset'));
}

export function openMindMapMenu(btn, e) {
  hideMindMapMenu(true);
  hideNodePreview();
  var data = window._mindmapData;
  if (!data) return;
  if (e && e.preventDefault) e.preventDefault();
  if (e && e.stopPropagation) e.stopPropagation();

  var rect = btn && btn.getBoundingClientRect
    ? btn.getBoundingClientRect()
    : { left: (e && e.clientX) || 16, bottom: (e && e.clientY) || 16 };

  var groups = (data.headings || []).filter(function(h) { return (h.children || []).length > 0; });
  var canCollapse = groups.some(function(h) { return !h.collapsed; });
  var canExpand = groups.some(function(h) { return h.collapsed; });

  showMenu({
    clientX: rect.left,
    clientY: rect.bottom + 4,
    preventDefault: function() {},
    stopPropagation: function() {}
  }, [
    { label: t('mindmap:menu.collapseAllGroups'), icon: 'chevron-up', disabled: !canCollapse, action: function() { setAllHeadingsCollapsed(true); } },
    { label: t('mindmap:menu.expandAllGroups'), icon: 'chevron-down', disabled: !canExpand, action: function() { setAllHeadingsCollapsed(false); } },
    { separator: true },
    {
      label: t('mindmap:menu.export'),
      icon: 'download',
      children: [
        { label: 'PNG', icon: 'image', action: function() { exportMindMap('png'); } },
        { label: 'SVG', icon: 'code', action: function() { exportMindMap('svg'); } },
        { label: 'JSON', icon: 'file', action: function() { exportMindMap('json'); } }
      ]
    },
    { separator: true },
    { label: t('mindmap:menu.resetLayout'), icon: 'refresh', action: resetMindMapLayout }
  ]);
}

function exportFileName(data, ext) {
  var name = (data && data.proj && data.proj.name) || 'mindmap';
  name = String(name).replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80);
  return (name || 'mindmap') + '-mindmap.' + ext;
}

function escapeAttr(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtNum(v) {
  return (Math.round(v * 100) / 100).toString();
}

var mmMeasureCtx = null;
function measureTextContext() {
  if (!mmMeasureCtx) {
    var canvas = document.createElement('canvas');
    mmMeasureCtx = canvas.getContext('2d');
  }
  return mmMeasureCtx;
}

function truncateTextToWidth(text, maxWidth, fontCss) {
  text = String(text == null ? '' : text);
  if (!text || !(maxWidth > 0)) return '';
  var ctx = measureTextContext();
  ctx.font = fontCss;
  if (ctx.measureText(text).width <= maxWidth) return text;
  var cut = text;
  while (cut.length > 1 && ctx.measureText(cut + '…').width > maxWidth) cut = cut.slice(0, -1);
  return cut.replace(/\s+$/, '') + '…';
}

function exportRelRect(el, baseRect, scale) {
  if (!el) return null;
  var r = el.getBoundingClientRect();
  return {
    x: (r.left - baseRect.left) / scale,
    y: (r.top - baseRect.top) / scale,
    w: r.width / scale,
    h: r.height / scale
  };
}

function groupFrameBoxes(data) {
  var list = [];
  var headings = data.headings || [];
  for (var i = 0; i < headings.length; i++) {
    var h = headings[i];
    var hnode = getMmNode(data, h.id);
    if (!hnode || hnode.hidden || h.collapsed) continue;
    var childIds = h.children || [];
    var kids = [];
    nodeSize(data, hnode);
    for (var c = 0; c < childIds.length; c++) {
      var kn = getMmNode(data, childIds[c]);
      if (kn && !kn.hidden) {
        nodeSize(data, kn);
        kids.push(kn);
      }
    }
    if (!kids.length) continue;
    var box = measureGroupBox(hnode, kids, data.nodeSizes, MM_GROUP_PADS);
    if (!box) continue;
    list.push({
      x: box.left,
      y: box.top,
      w: box.width,
      h: box.height,
      color: groupColor(h.id)
    });
  }
  return list;
}

function buildMindMapExportSVG(data) {
  measureNodeSizes(data);
  var dataScale = data.scale || 1;
  var containerEl = document.getElementById(data.containerId);

  var visibleNodes = data.nodes.filter(function(n) { return !n.hidden; });
  var frames = groupFrameBoxes(data);

  var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  function includeBox(x, y, w, h) {
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w); maxY = Math.max(maxY, y + h);
  }

  var visibleById = {};
  for (var i = 0; i < visibleNodes.length; i++) {
    var n = visibleNodes[i];
    visibleById[n.id] = n;
    var size = nodeSize(data, n);
    includeBox(n.x - size.w / 2, n.y - size.h / 2, size.w, size.h);
  }
  for (var fi = 0; fi < frames.length; fi++) includeBox(frames[fi].x, frames[fi].y, frames[fi].w, frames[fi].h);

  var validEdges = [];
  for (var ei = 0; ei < (data.edges || []).length; ei++) {
    var ed = data.edges[ei];
    var ea = visibleById[ed.from];
    var eb = visibleById[ed.to];
    if (!ea || !eb) continue;
    validEdges.push({ ed: ed, a: ea, b: eb });
    if (hasEdgeBend(ed)) {
      var bendPoint = edgeHandle(data, ea, eb, ed);
      includeBox(bendPoint.x, bendPoint.y, 0, 0);
    }
  }

  if (!isFinite(minX)) {
    minX = 0; minY = 0; maxX = 400; maxY = 300;
  }

  var canvasEl = document.getElementById('mindmapCanvas') || containerEl;
  var rootStyle = getComputedStyle(document.documentElement);
  var bg = (canvasEl && getComputedStyle(canvasEl).backgroundColor) || rootStyle.getPropertyValue('--mindmap-bg').trim() || '#f7f8fa';
  if (!bg || bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent') bg = rootStyle.getPropertyValue('--mindmap-bg').trim() || '#f7f8fa';
  var accent = rootStyle.getPropertyValue('--accent').trim() || '#0071e3';
  var nodeBgFallback = rootStyle.getPropertyValue('--mindmap-node').trim() || '#ffffff';
  var textFallback = rootStyle.getPropertyValue('--text').trim() || '#1f2328';

  var pad = 48;
  var ox = -minX + pad;
  var oy = -minY + pad;
  var width = Math.max(1, Math.ceil(maxX - minX + pad * 2));
  var height = Math.max(1, Math.ceil(maxY - minY + pad * 2));

  var usedIcons = {};
  var parts = [];

  // Рамки групп
  for (var f = 0; f < frames.length; f++) {
    var fr = frames[f];
    parts.push('<rect x="' + fmtNum(fr.x) + '" y="' + fmtNum(fr.y) + '" width="' + fmtNum(fr.w) + '" height="' + fmtNum(fr.h) +
      '" rx="16" fill="' + escapeAttr(fr.color) + '" fill-opacity="0.06" stroke="' + escapeAttr(fr.color) +
      '" stroke-opacity="0.6" stroke-width="2" stroke-dasharray="7 5"/>');
  }

  // Связи от корня
  var rootNode = visibleById['root'];
  if (showRootLinks && rootNode) {
    for (var rl = 0; rl < visibleNodes.length; rl++) {
      var rn = visibleNodes[rl];
      if (rn.isRoot || rn.heading) continue;
      var rcolor = rn.color || '#858177';
      var rdash = rcolor === '#aeaeb2' ? ' stroke-dasharray="6 3"' : '';
      var rlAnchors = edgeAnchors(data, rootNode, rn);
      parts.push('<line x1="' + fmtNum(rlAnchors.s.x) + '" y1="' + fmtNum(rlAnchors.s.y) + '" x2="' + fmtNum(rlAnchors.t.x) +
        '" y2="' + fmtNum(rlAnchors.t.y) + '" stroke="' + escapeAttr(rcolor) + '" stroke-width="2"' + rdash +
        ' opacity="' + (rn.type === 'file' ? '0.4' : '0.6') + '"/>');
    }
  }

  // Произвольные связи
  for (var ce = 0; ce < validEdges.length; ce++) {
    var item = validEdges[ce];
    var d = edgePathD(data, item.a, item.b, item.ed);
    parts.push('<path d="' + d + '" stroke="' + escapeAttr(accent) +
      '" stroke-width="2" fill="none" marker-end="url(#mmExportArrow)" opacity="0.9"/>');
  }

  // Блоки
  for (var ni = 0; ni < visibleNodes.length; ni++) {
    var node = visibleNodes[ni];
    var el = (data.nodeEls && data.nodeEls[node.id]) || document.getElementById('mm_' + node.id);
    if (!el) continue;

    var nsize = nodeSize(data, node);
    var cardW = el.offsetWidth || nsize.w;
    var cardH = el.offsetHeight || nsize.h;
    var cardX = node.x - cardW / 2;
    var cardY = node.y - cardH / 2;
    var baseRect = el.getBoundingClientRect();
    var cs = getComputedStyle(el);

    var bgColor = cs.backgroundColor;
    if (!bgColor || bgColor === 'rgba(0, 0, 0, 0)' || bgColor === 'transparent') bgColor = nodeBgFallback;
    var borderColor = cs.borderTopColor || 'rgba(0, 0, 0, 0.15)';
    var borderWidth = parseFloat(cs.borderTopWidth) || 1;
    var dashed = cs.borderTopStyle === 'dashed';
    var radius = parseFloat(cs.borderTopLeftRadius) || 15;
    var textColor = cs.color || textFallback;

    parts.push('<g>');
    parts.push('<rect x="' + fmtNum(cardX) + '" y="' + fmtNum(cardY) + '" width="' + fmtNum(cardW) + '" height="' + fmtNum(cardH) +
      '" rx="' + fmtNum(radius) + '" fill="' + escapeAttr(bgColor) + '" stroke="' + escapeAttr(borderColor) +
      '" stroke-width="' + fmtNum(borderWidth) + '"' + (dashed ? ' stroke-dasharray="5 4"' : '') + '/>');

    var iconEl = el.querySelector('.mm-node-icon');
    var iconName = nodeIconName(node);
    var iconRect = exportRelRect(iconEl, baseRect, dataScale);
    if (iconEl && iconRect) {
      var ics = getComputedStyle(iconEl);
      var iconBg = ics.backgroundColor || 'transparent';
      var iconColor = ics.color || textColor;
      var iconRadius = parseFloat(ics.borderTopLeftRadius) || 11;
      parts.push('<rect x="' + fmtNum(cardX + iconRect.x) + '" y="' + fmtNum(cardY + iconRect.y) +
        '" width="' + fmtNum(iconRect.w) + '" height="' + fmtNum(iconRect.h) + '" rx="' + fmtNum(iconRadius) +
        '" fill="' + escapeAttr(iconBg) + '"/>');
      if (iconName) {
        usedIcons[iconName] = true;
        parts.push('<use href="#icon-' + iconName + '" x="' + fmtNum(cardX + iconRect.x) + '" y="' + fmtNum(cardY + iconRect.y) +
          '" width="' + fmtNum(iconRect.w) + '" height="' + fmtNum(iconRect.h) + '" color="' + escapeAttr(iconColor) + '"/>');
      }
    }

    var labelEl = el.querySelector('.mm-node-label');
    var labelRect = exportRelRect(labelEl, baseRect, dataScale);
    if (labelEl && labelRect) {
      var lcs = getComputedStyle(labelEl);
      var lfs = parseFloat(lcs.fontSize) || 12.5;
      var lfont = (lcs.fontStyle || 'normal') + ' ' + (lcs.fontWeight || '400') + ' ' + lfs + 'px ' + (lcs.fontFamily || 'sans-serif');
      var labelText = truncateTextToWidth(node.label, labelRect.w + 0.5, lfont);
      if (labelText) {
        parts.push('<text x="' + fmtNum(cardX + labelRect.x) + '" y="' + fmtNum(cardY + labelRect.y + labelRect.h / 2 + lfs * 0.34) +
          '" font-family="' + escapeAttr(lcs.fontFamily || 'sans-serif') + '" font-size="' + fmtNum(lfs) +
          '" font-weight="' + escapeAttr(lcs.fontWeight || '400') + '" fill="' + escapeAttr(lcs.color || textColor) +
          '" xml:space="preserve">' + escapeHTML(labelText) + '</text>');
      }
    }

    var metaEl = el.querySelector('.mm-node-meta');
    var metaRect = exportRelRect(metaEl, baseRect, dataScale);
    if (metaEl && metaRect) {
      var mcs = getComputedStyle(metaEl);
      var mfs = parseFloat(mcs.fontSize) || 10.5;
      var mfont = (mcs.fontStyle || 'normal') + ' ' + (mcs.fontWeight || '400') + ' ' + mfs + 'px ' + (mcs.fontFamily || 'sans-serif');
      var metaText = truncateTextToWidth(metaEl.textContent || node.sub || '', metaRect.w + 0.5, mfont);
      if (metaText) {
        parts.push('<text x="' + fmtNum(cardX + metaRect.x) + '" y="' + fmtNum(cardY + metaRect.y + metaRect.h / 2 + mfs * 0.34) +
          '" font-family="' + escapeAttr(mcs.fontFamily || 'sans-serif') + '" font-size="' + fmtNum(mfs) +
          '" font-weight="' + escapeAttr(mcs.fontWeight || '400') + '" fill="' + escapeAttr(mcs.color || textColor) +
          '" xml:space="preserve">' + escapeHTML(metaText) + '</text>');
      }
    }

    var chevEl = el.querySelector('.mm-node-chevron');
    var chevRect = exportRelRect(chevEl, baseRect, dataScale);
    if (chevEl && chevRect) {
      var chevName = node.collapsed ? 'chevron-right' : 'chevron-down';
      var ccs = getComputedStyle(chevEl);
      usedIcons[chevName] = true;
      parts.push('<use href="#icon-' + chevName + '" x="' + fmtNum(cardX + chevRect.x) + '" y="' + fmtNum(cardY + chevRect.y) +
        '" width="' + fmtNum(chevRect.w) + '" height="' + fmtNum(chevRect.h) + '" color="' + escapeAttr(ccs.color || textColor) + '"/>');
    }

    parts.push('</g>');
  }

  var symbols = '';
  var iconHost = document.getElementById('svg-icons');
  if (iconHost) {
    for (var iconKey in usedIcons) {
      var sym = iconHost.querySelector('#icon-' + iconKey);
      if (sym) symbols += sym.outerHTML;
    }
  }

  var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height +
    '" viewBox="0 0 ' + width + ' ' + height + '">' +
    '<defs>' + symbols +
    '<marker id="mmExportArrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="11" markerHeight="11" markerUnits="userSpaceOnUse" orient="auto">' +
    '<path d="M0,0 L10,5 L0,10 z" fill="' + escapeAttr(accent) + '"/></marker></defs>' +
    '<rect width="' + width + '" height="' + height + '" fill="' + escapeAttr(bg) + '"/>' +
    '<g transform="translate(' + fmtNum(ox) + ' ' + fmtNum(oy) + ')">' +
    parts.join('') +
    '</g></svg>';

  return { svg: svg, width: width, height: height };
}

function rasterizeSvgToPng(svgText, width, height) {
  return new Promise(function(resolve, reject) {
    var maxDim = 9000;
    var scale = Math.min(2, maxDim / Math.max(1, width, height));
    if (!(scale > 0)) scale = 2;
    var img = new Image();
    img.onload = function() {
      try {
        var canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        var ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(function(blob) {
          if (blob) resolve(blob);
          else reject(new Error(t('mindmap:error.pngCreate')));
        }, 'image/png');
      } catch (err) {
        reject(err);
      }
    };
    img.onerror = function() { reject(new Error(t('mindmap:error.svgRender'))); };
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgText);
  });
}

async function saveMindMapExport(blob, filename, description, ext, mime) {
  if (window.showSaveFilePicker) {
    try {
      var handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: [{
          description: description,
          accept: (function() { var a = {}; a[mime] = ['.' + ext]; return a; })()
        }]
      });
      var writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return true;
    } catch (err) {
      if (err && (err.name === 'AbortError' || String(err.message || '').toLowerCase().indexOf('abort') >= 0)) {
        return false;
      }
      console.warn('showSaveFilePicker is unavailable, falling back to download:', err);
    }
  }
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
  return true;
}

async function exportMindMap(kind) {
  var data = window._mindmapData;
  if (!data) return;
  hideNodePreview();
  try {
    if (kind === 'json') {
      var payload = {
        project: { id: data.proj && data.proj.id, name: data.proj && data.proj.name },
        exportedAt: new Date().toISOString(),
        nodes: data.nodes.map(function(n) {
          return {
            id: n.id, type: n.type, label: n.label, sub: n.sub || '',
            x: n.x, y: n.y, color: n.color || '', parent: n.parent || null,
            isRoot: !!n.isRoot, heading: !!n.heading, hidden: !!n.hidden,
            collapsed: !!n.collapsed
          };
        }),
        headings: (data.headings || []).map(function(h) {
          return { id: h.id, label: h.label, collapsed: !!h.collapsed, children: (h.children || []).slice() };
        }),
        edges: (data.edges || []).map(function(ed) {
          var copy = { from: ed.from, to: ed.to };
          if (typeof ed.mx === 'number') copy.mx = ed.mx;
          if (typeof ed.my === 'number') copy.my = ed.my;
          if (typeof ed.bt === 'number') copy.bt = ed.bt;
          if (typeof ed.bo === 'number') copy.bo = ed.bo;
          if (typeof ed.bendT === 'number') copy.bendT = ed.bendT;
          if (typeof ed.bendO === 'number') copy.bendO = ed.bendO;
          return copy;
        })
      };
      var jsonBlob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
      var savedJson = await saveMindMapExport(jsonBlob, exportFileName(data, 'json'), t('mindmap:export.jsonDescription'), 'json', 'application/json');
      if (savedJson) showToast(t('mindmap:toast.exportedJson'));
      return;
    }

    var built = buildMindMapExportSVG(data);
    if (kind === 'svg') {
      var svgBlob = new Blob([built.svg], { type: 'image/svg+xml;charset=utf-8' });
      var savedSvg = await saveMindMapExport(svgBlob, exportFileName(data, 'svg'), t('mindmap:export.svgDescription'), 'svg', 'image/svg+xml');
      if (savedSvg) showToast(t('mindmap:toast.exportedSvg'));
      return;
    }

    showToast(t('mindmap:toast.preparingPng'));
    var pngBlob = await rasterizeSvgToPng(built.svg, built.width, built.height);
    var savedPng = await saveMindMapExport(pngBlob, exportFileName(data, 'png'), t('mindmap:export.pngDescription'), 'png', 'image/png');
    if (savedPng) showToast(t('mindmap:toast.exportedPng'));
  } catch (err) {
    console.error('Mind map export failed:', err);
    showToast(t('mindmap:toast.exportFailed'), true);
  }
}

function saveMindMapPositions() {
  var data = window._mindmapData;
  if (!data || !data.proj) return;

  var positions = {};
  for (var i = 0; i < data.nodes.length; i++) {
    var n = data.nodes[i];
    if (!isFinite(n.x) || !isFinite(n.y)) continue;
    positions[n.id] = { x: n.x, y: n.y };
  }
  data.savedPositions = positions;
  var serialized = JSON.stringify(positions);
  data.proj.mindmap_positions = serialized;
  schedulePositionPersist(data.proj, { mindmap_positions: serialized });
}

function saveMindMapGraph() {
  var data = window._mindmapData;
  if (!data || !data.proj) return;
  persistMindMapField(data.proj, {
    mindmap_graph: JSON.stringify(data.edges || [])
  });
}

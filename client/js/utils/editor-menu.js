// Общее меню выбора редактора: используется в карточке проекта и в меню Git.
import api from '../api.js';
import { svgIcon, escapeHTML, showToast } from './dom.js';
import { t } from '../i18n/runtime.mjs';
import { getErrorMessage } from './errors.mjs';

var editorsCache = null;
var menuEl = null;
var menuCleanup = null;
var onCloseCallback = null;

export function isEditorMenuOpen() {
  return !!menuEl;
}

export function closeEditorMenu() {
  if (menuCleanup) { menuCleanup(); menuCleanup = null; }
  if (menuEl && menuEl.parentNode) menuEl.parentNode.removeChild(menuEl);
  menuEl = null;
  var cb = onCloseCallback;
  onCloseCallback = null;
  if (cb) cb();
}

function rectOf(anchor) {
  if (!anchor) return { left: 0, top: 0, right: 0, bottom: 0, width: 0 };
  if (typeof anchor.getBoundingClientRect === 'function') return anchor.getBoundingClientRect();
  return anchor;
}

// anchor — элемент кнопки или готовый DOMRect.
// options.side = 'right' — выпадающее подменю справа (для контекстных меню).
export async function showEditorMenu(anchor, projectId, relPath, options) {
  options = options || {};
  var wasOpen = !!menuEl;
  closeEditorMenu();
  if (wasOpen && options.toggle !== false) return; // повторный клик закрывает меню

  var rect = rectOf(anchor);
  var anchorEl = (anchor && typeof anchor.getBoundingClientRect === 'function') ? anchor : null;
  var side = options.side || '';
  onCloseCallback = options.onClose || null;

  var menu = document.createElement('div');
  menu.className = 'editor-menu';
  menu.innerHTML = '<div class="editor-menu-empty">' + escapeHTML(t('common:loading')) + '</div>';
  document.body.appendChild(menu);
  menuEl = menu;

  var place = function() {
    if (!menuEl) return;
    var margin = 8;
    var viewportW = window.innerWidth;
    var viewportH = window.innerHeight;

    // Меню не должно быть уже своей кнопки, но обязано помещаться в окно.
    var minW = Math.min(Math.max(rect.width || 0, 180), viewportW - margin * 2);
    menu.style.minWidth = Math.round(minW) + 'px';

    var w = menu.offsetWidth || 200;
    var h = menu.offsetHeight || 0;

    if (side === 'right') {
      // Подменю раскрывается справа от пункта; если места нет — слева.
      var spaceRight = viewportW - rect.right - 6 - margin;
      var openLeft = w > spaceRight && (rect.left - w - 6) >= margin;
      menu.style.maxHeight = Math.min(320, Math.max(80, viewportH - margin * 2)) + 'px';
      h = menu.offsetHeight || h;
      var left = openLeft ? (rect.left - w - 6) : (rect.right + 6);
      var top = rect.top;
      top = Math.max(margin, Math.min(top, Math.max(margin, viewportH - h - margin)));
      left = Math.max(margin, Math.min(left, Math.max(margin, viewportW - w - margin)));
      menu.style.left = Math.round(left) + 'px';
      menu.style.top = Math.round(top) + 'px';
      return;
    }

    var spaceBelow = viewportH - rect.bottom - 6 - margin;
    var spaceAbove = rect.top - 6 - margin;
    var openUp = h > spaceBelow && spaceAbove > spaceBelow;
    var available = Math.max(80, openUp ? spaceAbove : spaceBelow);
    menu.style.maxHeight = Math.min(320, available) + 'px';

    // Пересчитываем высоту после ограничения, чтобы меню не вылезло за край.
    h = menu.offsetHeight || h;
    var topPos = openUp ? (rect.top - h - 6) : (rect.bottom + 6);
    topPos = Math.max(margin, Math.min(topPos, Math.max(margin, viewportH - h - margin)));

    // Если справа не хватает места — прижимаем к правому краю кнопки,
    // затем ограничиваем меню границами окна (учитываем все четыре угла).
    var leftPos = rect.left;
    if (leftPos + w > viewportW - margin) leftPos = rect.right - w;
    leftPos = Math.max(margin, Math.min(leftPos, Math.max(margin, viewportW - w - margin)));

    menu.style.left = Math.round(leftPos) + 'px';
    menu.style.top = Math.round(topPos) + 'px';
  };

  var onDocClick = function(e) {
    if (menuEl && !menuEl.contains(e.target) && e.target !== anchorEl) closeEditorMenu();
  };
  var onKey = function(e) { if (e.key === 'Escape') closeEditorMenu(); };
  var onResize = function() { closeEditorMenu(); };
  var timer = setTimeout(function() {
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onResize, true);
  }, 0);
  menuCleanup = function() {
    clearTimeout(timer);
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('scroll', onResize, true);
  };

  try {
    var data = editorsCache || (await api.getEditors());
    editorsCache = data;
    if (!menuEl) return;
    var renderList = function(editors) {
      if (!editors.length) {
        menu.innerHTML = '<div class="editor-menu-empty">' + escapeHTML(t('common:editorMenu.notFound')) + '</div>';
        return;
      }
      menu.innerHTML = editors.map(function(ed) {
        return '<button type="button" class="editor-menu-item" data-cmd="' + escapeHTML(ed.cmd) + '">' +
          svgIcon('code', 'sm') + '<span class="editor-menu-name">' + escapeHTML(ed.name) + '</span>' +
        '</button>';
      }).join('') +
        '<div class="editor-menu-sep"></div>' +
        '<button type="button" class="editor-menu-item editor-menu-refresh">' +
          svgIcon('refresh', 'sm') + '<span class="editor-menu-name">' + escapeHTML(t('common:editorMenu.refresh')) + '</span>' +
        '</button>';
      menu.querySelectorAll('.editor-menu-item[data-cmd]').forEach(function(item) {
        item.addEventListener('click', async function() {
          var picked = item.dataset.cmd;
          closeEditorMenu();
          if (typeof options.onPick === 'function') options.onPick();
          try {
            var r = await api.openPath(projectId, relPath || '', 'editor', picked);
            showToast(r.message || t('common:editorMenu.opened'));
          } catch (err) { showToast(getErrorMessage(err, t, t('common:actions.error')), true); }
        });
      });
      var rf = menu.querySelector('.editor-menu-refresh');
      if (rf) rf.addEventListener('click', async function() {
        editorsCache = null;
        menu.innerHTML = '<div class="editor-menu-empty">' + escapeHTML(t('common:editorMenu.searching')) + '</div>';
        try {
          var d = await api.getEditors(true);
          editorsCache = d;
          if (menuEl === menu) { renderList((d && d.editors) || []); place(); requestAnimationFrame(place); }
        } catch (e) {
          if (menuEl === menu) menu.innerHTML = '<div class="editor-menu-empty">' + escapeHTML(t('common:actions.error')) + '</div>';
        }
      });
    };

    renderList((data && data.editors) || []);
  } catch (err) {
    if (menuEl) menu.innerHTML = '<div class="editor-menu-empty">' + escapeHTML(t('common:editorMenu.loadFailed')) + '</div>';
  }

  place();
  requestAnimationFrame(place);
}

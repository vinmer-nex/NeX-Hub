// Кастомные подсказки для свёрнутого сайдбара.
// Показываются только когда сайдбар в режиме иконок, чтобы не дублировать
// подписи кнопок и не показывать нативные title-подсказки в развёрнутом виде.

let tipEl = null;
let activeTarget = null;
let initialized = false;

function ensureTip() {
  if (tipEl && document.body.contains(tipEl)) return tipEl;
  tipEl = document.createElement('div');
  tipEl.className = 'sidebar-tooltip';
  tipEl.setAttribute('role', 'tooltip');
  tipEl.setAttribute('aria-hidden', 'true');
  document.body.appendChild(tipEl);
  return tipEl;
}

function isIconMode(target) {
  const sidebar = target.closest('.sidebar');
  if (!sidebar) return false;
  if (sidebar.classList.contains('collapsed')) return true;
  // На узких экранах сайдбар визуально превращается в полосу иконок.
  return window.matchMedia('(max-width: 900px)').matches;
}

function findTipTarget(node) {
  if (!node || node.nodeType !== 1 || typeof node.closest !== 'function') return null;
  return node.closest('[data-tip]');
}

function placeTip(el, target) {
  const rect = target.getBoundingClientRect();
  el.style.left = Math.round(rect.right + 10) + 'px';
  el.style.top = Math.round(rect.top + rect.height / 2) + 'px';
}

function showTip(target) {
  if (!target || target === activeTarget) return;
  const text = target.getAttribute('data-tip');
  if (!text || !target.isConnected || !isIconMode(target)) return;

  const el = ensureTip();
  const alreadyVisible = el.classList.contains('visible');
  activeTarget = target;
  el.textContent = text;
  placeTip(el, target);

  // Если подсказка уже показана (переход между соседними кнопками),
  // просто переносим её — без повторного мигания.
  if (alreadyVisible) return;

  // Сбрасываем стартовые стили, чтобы сработала анимация появления.
  void el.offsetWidth;
  el.classList.add('visible');
  el.setAttribute('aria-hidden', 'false');
}

export function hideSidebarTooltip() {
  if (!activeTarget && !tipEl) return;
  activeTarget = null;
  if (tipEl) {
    tipEl.classList.remove('visible');
    tipEl.setAttribute('aria-hidden', 'true');
  }
}

export function initSidebarTooltips() {
  if (initialized) return;
  initialized = true;

  document.addEventListener('mouseover', function(e) {
    const target = findTipTarget(e.target);
    if (target) showTip(target);
  });

  document.addEventListener('mouseout', function(e) {
    if (!activeTarget) return;
    if (findTipTarget(e.target) !== activeTarget) return;
    if (e.relatedTarget && activeTarget.contains(e.relatedTarget)) return;
    hideSidebarTooltip();
  });

  // Клавиатурная навигация: подсказка полезна и при фокусе.
  document.addEventListener('focusin', function(e) {
    const target = findTipTarget(e.target);
    if (target) showTip(target);
  });
  document.addEventListener('focusout', function(e) {
    if (activeTarget && e.target === activeTarget) hideSidebarTooltip();
  });

  // Любой клик, скролл или изменение размера прячут подсказку.
  document.addEventListener('click', function() { hideSidebarTooltip(); }, true);
  window.addEventListener('scroll', hideSidebarTooltip, true);
  window.addEventListener('resize', hideSidebarTooltip);
}

// Кастомные подсказки для элементов интерфейса (даты в карточках, кнопки действий).
// Рисуются отдельным слоем поверх приложения: карточки имеют overflow: hidden,
// поэтому подсказку нельзя рисовать внутри самой карточки.

let tipEl = null;
let activeTarget = null;
let initialized = false;

function ensureTip() {
  if (tipEl && document.body.contains(tipEl)) return tipEl;
  tipEl = document.createElement('div');
  tipEl.className = 'hover-tooltip';
  tipEl.setAttribute('role', 'tooltip');
  tipEl.setAttribute('aria-hidden', 'true');
  document.body.appendChild(tipEl);
  return tipEl;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function findTarget(node) {
  if (!node || node.nodeType !== 1 || typeof node.closest !== 'function') return null;
  return node.closest('[data-hover-tip]');
}

function placeTip(el, target) {
  const rect = target.getBoundingClientRect();
  const gap = 8;
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const left = clamp(rect.left + rect.width / 2 - w / 2, gap, window.innerWidth - w - gap);
  const above = rect.top - h - gap;
  const top = above >= gap ? above : rect.bottom + gap;
  el.style.left = Math.round(left) + 'px';
  el.style.top = Math.round(top) + 'px';
}

function showTip(target) {
  if (!target || target === activeTarget) return;
  const text = target.getAttribute('data-hover-tip');
  if (!text || !target.isConnected) return;

  const el = ensureTip();
  const alreadyVisible = el.classList.contains('visible');
  activeTarget = target;
  el.textContent = text;
  placeTip(el, target);

  // При переходе между соседними элементами подсказку просто переносим.
  if (alreadyVisible) return;
  void el.offsetWidth;
  el.classList.add('visible');
  el.setAttribute('aria-hidden', 'false');
}

export function hideHoverTooltip() {
  if (!activeTarget && !tipEl) return;
  activeTarget = null;
  if (tipEl) {
    tipEl.classList.remove('visible');
    tipEl.setAttribute('aria-hidden', 'true');
  }
}

export function initHoverTooltips() {
  if (initialized) return;
  initialized = true;

  document.addEventListener('mouseover', function(e) {
    const target = findTarget(e.target);
    if (target) showTip(target);
  });

  document.addEventListener('mouseout', function(e) {
    if (!activeTarget) return;
    if (findTarget(e.target) !== activeTarget) return;
    if (e.relatedTarget && activeTarget.contains(e.relatedTarget)) return;
    hideHoverTooltip();
  });

  document.addEventListener('focusin', function(e) {
    const target = findTarget(e.target);
    if (target) showTip(target);
  });
  document.addEventListener('focusout', function(e) {
    if (activeTarget && e.target === activeTarget) hideHoverTooltip();
  });

  document.addEventListener('click', function() { hideHoverTooltip(); }, true);
  document.addEventListener('contextmenu', function() { hideHoverTooltip(); }, true);
  window.addEventListener('blur', hideHoverTooltip);
  window.addEventListener('scroll', hideHoverTooltip, true);
  window.addEventListener('resize', hideHoverTooltip);
}

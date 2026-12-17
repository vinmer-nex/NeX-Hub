/**
 * Application-wide registry of unsaved-data guards.
 *
 * Screens and modals register a guard while they hold unsaved input. Actions
 * that would replace the current DOM (for example a live language switch) ask
 * `hasUnsavedChanges()` and cancel with a localized confirmation instead of
 * silently dropping the draft.
 *
 * Stale guards are pruned automatically: a guard bound to a detached element is
 * removed on the next check, so a re-render cannot leave the language switcher
 * permanently blocked.
 */

const guards = new Set();
let sequence = 0;

function elementIsAlive(element) {
  if (!element || typeof element.isConnected !== 'boolean') return true;
  return element.isConnected;
}

function safeIsDirty(guard) {
  try {
    return Boolean(guard.isDirty());
  } catch (error) {
    console.error('[i18n] unsaved guard failed:', error);
    return false;
  }
}

function pruneGuards() {
  for (const guard of Array.from(guards)) {
    if (!elementIsAlive(guard.element)) guards.delete(guard);
  }
}

/**
 * @param {Function} isDirty Called on demand; must return true while unsaved.
 * @param {{ element?: Element, label?: string }} [options]
 * @returns {Function} unregister
 */
export function registerUnsavedGuard(isDirty, options) {
  if (typeof isDirty !== 'function') return () => {};
  const opts = options || {};
  const entry = {
    id: ++sequence,
    isDirty,
    element: opts.element && typeof opts.element === 'object' ? opts.element : null,
    label: opts.label || ''
  };
  guards.add(entry);
  return () => guards.delete(entry);
}

export function hasUnsavedChanges() {
  pruneGuards();
  for (const guard of guards) {
    if (safeIsDirty(guard)) return true;
  }
  return false;
}

export function unsavedGuardCount() {
  pruneGuards();
  return guards.size;
}

/**
 * Marks a container dirty after the first real user edit and registers a guard
 * for it. Programmatic changes (`element.value = ...`, `element.click()`) do
 * not count, so prefilled modals are not treated as unsaved.
 *
 * @param {Element} root Modal/editor container.
 * @param {{ label?: string }} [options]
 * @returns {Function} cleanup: removes listeners and the guard.
 */
export function trackUnsavedInputs(root, options) {
  if (!root || typeof root.addEventListener !== 'function') return () => {};

  let dirty = false;

  const onEdit = (event) => {
    if (dirty) return;
    if (event && event.isTrusted === false) return;
    const target = event && event.target;
    if (target && target.closest) {
      // Кнопки/служебные поля не создают черновик: загрузка файла, выбор цвета
      // и переключение статуса применяются сразу, а не по кнопке «Сохранить».
      const ignored = target.closest('button, input[type="hidden"], input[type="button"], input[type="submit"], input[type="file"], input[type="color"]');
      if (ignored) return;
    }
    dirty = true;
  };

  root.addEventListener('input', onEdit);
  root.addEventListener('change', onEdit);

  const unregister = registerUnsavedGuard(() => dirty, {
    element: root,
    label: options && options.label
  });

  return function cleanup() {
    try {
      root.removeEventListener('input', onEdit);
      root.removeEventListener('change', onEdit);
    } catch (error) {
      // A detached node cannot throw on remove, but keep cleanup non-fatal.
    }
    unregister();
  };
}

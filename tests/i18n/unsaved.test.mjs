import test from 'node:test';
import assert from 'node:assert/strict';

import {
  registerUnsavedGuard,
  hasUnsavedChanges,
  unsavedGuardCount,
  trackUnsavedInputs
} from '../../client/js/i18n/unsaved.mjs';

function createRoot() {
  const handlers = new Map();
  return {
    isConnected: true,
    addEventListener(type, handler) { handlers.set(type, handler); },
    removeEventListener(type) { handlers.delete(type); },
    dispatch(type, isTrusted = true) {
      const handler = handlers.get(type);
      if (handler) handler({ isTrusted, target: { closest: () => null } });
    },
    has(type) { return handlers.has(type); }
  };
}

test('guards report unsaved changes until unregistered', () => {
  let dirty = false;
  const release = registerUnsavedGuard(() => dirty);
  assert.equal(hasUnsavedChanges(), false);

  dirty = true;
  assert.equal(hasUnsavedChanges(), true);

  release();
  assert.equal(hasUnsavedChanges(), false);
});

test('trackUnsavedInputs marks dirty only after a trusted edit', () => {
  const root = createRoot();
  const cleanup = trackUnsavedInputs(root);

  assert.equal(root.has('input'), true);
  assert.equal(root.has('change'), true);
  assert.equal(hasUnsavedChanges(), false);

  root.dispatch('input', false);
  assert.equal(hasUnsavedChanges(), false);

  root.dispatch('change', true);
  assert.equal(hasUnsavedChanges(), true);

  cleanup();
  assert.equal(hasUnsavedChanges(), false);
  assert.equal(root.has('input'), false);
});

test('guards bound to detached elements are pruned', () => {
  const root = createRoot();
  const cleanup = trackUnsavedInputs(root);
  root.dispatch('input');
  assert.equal(hasUnsavedChanges(), true);

  root.isConnected = false;
  assert.equal(hasUnsavedChanges(), false);
  assert.equal(unsavedGuardCount(), 0);

  cleanup();
  assert.equal(hasUnsavedChanges(), false);
});

test('a failing guard does not break the registry', () => {
  const originalError = console.error;
  console.error = () => {};
  try {
    const release = registerUnsavedGuard(() => { throw new Error('boom'); });
    assert.equal(hasUnsavedChanges(), false);

    let dirty = true;
    const releaseSecond = registerUnsavedGuard(() => dirty);
    assert.equal(hasUnsavedChanges(), true);

    release();
    releaseSecond();
    assert.equal(hasUnsavedChanges(), false);
  } finally {
    console.error = originalError;
  }
});

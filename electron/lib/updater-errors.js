'use strict';

// Pure classification of updater failures (stage 13).
//
// Returns a small data descriptor instead of a ready sentence so the updater
// can re-render the current error after a language switch. Unknown raw errors
// stay technical text and are never rewritten.

function updateErrorSpec(err) {
  const raw = err && err.message ? String(err.message) : String(err || '');
  if (/404|channel file|latest\.yml|not found/i.test(raw)) {
    return { key: 'native:updater.error.noVersion' };
  }
  if (/net::|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ECONN|network/i.test(raw)) {
    return { key: 'native:updater.error.network' };
  }
  if (/sha512|checksum/i.test(raw)) {
    return { key: 'native:updater.error.checksum' };
  }
  if (/EACCES|EPERM|permission/i.test(raw)) {
    return { key: 'native:updater.error.permission' };
  }
  if (raw) return { raw: raw };
  return { key: 'native:updater.error.checkFailed' };
}

function renderErrorSpec(spec, t) {
  if (!spec) return null;
  if (Object.prototype.hasOwnProperty.call(spec, 'raw')) return spec.raw;
  return t(spec.key, spec.params || {});
}

module.exports = {
  updateErrorSpec,
  renderErrorSpec
};

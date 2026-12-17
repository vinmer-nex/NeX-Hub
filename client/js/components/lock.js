import auth from '../auth.js';
import { svgIcon, escapeHTML } from '../utils/dom.js';
import { t, onLanguageChanged } from '../i18n/runtime.mjs';
import { getErrorMessage } from '../utils/errors.mjs';

let overlayEl = null;
let offLanguage = null;

export function showLockScreen(onSubmit) {
  if (overlayEl) return overlayEl;

  const name = (auth.user && auth.user.username) || '';

  overlayEl = document.createElement('div');
  overlayEl.className = 'lock-screen';
  overlayEl.innerHTML = `
    <div class="lock-card">
      <div class="lock-icon">${svgIcon('lock', 'xl')}</div>
      <h2 class="lock-title" id="lockTitle"></h2>
      <p class="lock-sub" id="lockSub"></p>
      <input class="form-input lock-input" type="password" inputmode="numeric" autocomplete="off"
             maxlength="8" placeholder="" id="lockPin">
      <p class="lock-error" id="lockError"></p>
      <button class="btn btn-primary lock-btn" id="lockBtn" type="button"></button>
    </div>
  `;
  document.body.appendChild(overlayEl);

  const title = overlayEl.querySelector('#lockTitle');
  const sub = overlayEl.querySelector('#lockSub');
  const input = overlayEl.querySelector('#lockPin');
  const btn = overlayEl.querySelector('#lockBtn');
  const error = overlayEl.querySelector('#lockError');

  let lastError = null;

  function applyLabels() {
    title.textContent = t('errors-ui:lock.title');
    sub.textContent = name ? name : t('errors-ui:lock.enterPinToContinue');
    input.setAttribute('placeholder', t('settings:security.pinTitle'));
    btn.textContent = t('errors-ui:lock.unlock');
    refreshErrorText();
  }

  function refreshErrorText() {
    if (!error) return;
    if (lastError === 'empty') {
      error.textContent = t('errors-ui:lock.enterPin');
    } else if (lastError) {
      error.textContent = getErrorMessage(lastError, t, t('errors:auth.invalid_pin'));
    } else {
      error.textContent = '';
    }
  }

  async function submit() {
    const pin = input.value.trim();
    if (!pin) {
      lastError = 'empty';
      refreshErrorText();
      return;
    }
    btn.disabled = true;
    lastError = null;
    refreshErrorText();
    try {
      await onSubmit(pin);
    } catch (err) {
      lastError = err;
      refreshErrorText();
      input.value = '';
      input.focus();
      btn.disabled = false;
    }
  }

  offLanguage = onLanguageChanged(applyLabels);
  applyLabels();

  btn.addEventListener('click', submit);
  input.addEventListener('keydown', function(e) {
    if (e.key === 'Enter') submit();
  });

  setTimeout(function() { input.focus(); }, 50);
  return overlayEl;
}

export function hideLockScreen() {
  if (offLanguage) {
    offLanguage();
    offLanguage = null;
  }
  if (overlayEl) {
    overlayEl.remove();
    overlayEl = null;
  }
}

export default { showLockScreen, hideLockScreen };

import auth from '../auth.js';
import { showToast, escapeHTML, userAvatar } from '../utils/dom.js';
import { t, format } from '../i18n/runtime.mjs';
import { getErrorMessage } from '../utils/errors.mjs';

let mode = 'list';
let selected = null;
let accounts = [];
let loadingAccounts = false;
let recoveryCode = '';
let loginVisible = false;

const INPUT_IDS = [
  'pwInput', 'rememberChk',
  'createUsername', 'createPassword',
  'resetUsername', 'resetCode', 'resetPassword'
];

function escapeAttr(value) {
  return escapeHTML(value).replace(/"/g, '&quot;');
}

export function renderLoginScreen() {
  loginVisible = true;
  mode = 'list';
  selected = null;
  accounts = [];
  recoveryCode = '';
  loadingAccounts = true;
  render();
  loadAccounts();
}

function captureInputs() {
  const fields = {};
  INPUT_IDS.forEach(function(id) {
    const el = document.getElementById(id);
    if (!el) return;
    fields[id] = { value: el.value, checked: !!el.checked };
  });
  const active = document.activeElement;
  const activeId = active && active.id ? active.id : null;
  let selectionStart = null;
  let selectionEnd = null;
  try {
    if (active && activeId && active.selectionStart != null) {
      selectionStart = active.selectionStart;
      selectionEnd = active.selectionEnd;
    }
  } catch (e) {
    selectionStart = null;
    selectionEnd = null;
  }
  return { fields, activeId, selectionStart, selectionEnd };
}

function restoreInputs(snapshot) {
  if (!snapshot) return;
  Object.keys(snapshot.fields).forEach(function(id) {
    const el = document.getElementById(id);
    if (!el) return;
    const saved = snapshot.fields[id];
    if (el.type === 'checkbox') el.checked = !!saved.checked;
    else el.value = saved.value;
  });
  if (!snapshot.activeId) return;
  const target = document.getElementById(snapshot.activeId);
  if (!target || typeof target.focus !== 'function') return;
  target.focus();
  if (snapshot.selectionStart != null && typeof target.setSelectionRange === 'function') {
    try {
      target.setSelectionRange(snapshot.selectionStart, snapshot.selectionEnd != null ? snapshot.selectionEnd : snapshot.selectionStart);
    } catch (e) {
      // Checkboxes and buttons do not support selection ranges.
    }
  }
}

// Смена языка на экране входа не должна сбрасывать форму: режим остаётся тем
// же, а введённые значения, фокус и позиция курсора восстанавливаются.
export function rerenderLogin() {
  if (!loginVisible) return;
  const snapshot = captureInputs();
  render();
  restoreInputs(snapshot);
}

async function loadAccounts() {
  try {
    accounts = await auth.listAccounts();
  } catch (err) {
    accounts = [];
    showToast(getErrorMessage(err, t, t('auth:errors.loadAccounts')), true);
  }
  loadingAccounts = false;
  if (mode !== 'list') return;
  if (accounts.length === 0) {
    mode = 'create';
  }
  render();
}

function render() {
  const app = document.getElementById('app');
  if (!app) return;

  let subtitle = t('auth:subtitle.list');
  if (mode === 'password') subtitle = selected ? selected.username : '';
  else if (mode === 'create') subtitle = t('auth:subtitle.create');
  else if (mode === 'recovery') subtitle = t('auth:subtitle.recovery');
  else if (mode === 'reset') subtitle = t('auth:subtitle.reset');

  let body = '';
  if (mode === 'list') body = listBody();
  else if (mode === 'password') body = passwordBody();
  else if (mode === 'create') body = createBody();
  else if (mode === 'recovery') body = recoveryBody();
  else if (mode === 'reset') body = resetBody();

  app.innerHTML = `
    <div class="login-screen" style="display:flex;align-items:center;justify-content:center;min-height:100vh;background:var(--bg)">
      <div style="background:var(--card-bg-solid);padding:40px;border-radius:var(--radius-xl);width:100%;max-width:420px;box-shadow:var(--shadow-md);border:1px solid var(--border)">
        <div style="text-align:center;margin-bottom:32px">
          <h1 style="font-size:24px;font-weight:700;margin-bottom:4px">NeX Hub</h1>
          <p style="color:var(--text-secondary);font-size:14px">${escapeHTML(subtitle)}</p>
        </div>
        ${body}
      </div>
    </div>
  `;

  bind();
}

function listBody() {
  if (loadingAccounts) {
    return `<p style="text-align:center;color:var(--text-secondary);padding:24px 0">${escapeHTML(t('auth:list.loading'))}</p>`;
  }

  let rows = '';
  accounts.forEach(function(a) {
    const name = a.username || '';
    const date = formatCreated(a.created_at);
    rows += `
      <button type="button" class="account-row" data-id="${escapeAttr(String(a.id))}" style="display:flex;align-items:center;gap:12px;width:100%;padding:12px;margin-bottom:8px;background:var(--bg);border:1px solid var(--border);border-radius:var(--radius-lg);cursor:pointer;text-align:left">
        ${userAvatar(a, { style: 'width:40px;height:40px;font-size:15px' })}
        <span style="flex:1;min-width:0">
          <span style="display:block;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHTML(name)}</span>
          <span style="display:block;font-size:12px;color:var(--text-secondary)">${escapeHTML(date)}</span>
        </span>
      </button>`;
  });

  return `
    <div id="account-list">${rows}</div>
    <button class="btn btn-primary" id="btnAddAccount" type="button" style="width:100%;justify-content:center;padding:14px">
      ${escapeHTML(t('auth:list.addAccount'))}
    </button>
  `;
}

function passwordBody() {
  return `
    <form id="password-form" onsubmit="return false">
      <div class="form-group">
        <span class="form-label">${escapeHTML(t('auth:password.label'))}</span>
        <input class="form-input" type="password" id="pwInput" placeholder="${escapeAttr(t('auth:password.placeholder'))}">
      </div>
      <label style="display:flex;align-items:center;gap:8px;margin-bottom:14px;font-size:13px;color:var(--text-secondary);cursor:pointer">
        <input type="checkbox" id="rememberChk">
        <span>${escapeHTML(t('auth:password.remember'))}</span>
      </label>
      <button class="btn btn-primary" style="width:100%;justify-content:center;padding:14px" id="pwSubmit" type="button">
        ${escapeHTML(t('auth:password.submit'))}
      </button>
      <p style="text-align:center;margin-top:16px;font-size:13px">
        <a href="#" id="linkForgot" style="color:var(--accent);cursor:pointer">${escapeHTML(t('auth:password.forgot'))}</a>
      </p>
      <p style="text-align:center;margin-top:8px;font-size:13px">
        <a href="#" id="linkBack" style="color:var(--text-secondary);cursor:pointer">${escapeHTML(t('auth:nav.back'))}</a>
      </p>
    </form>
  `;
}

function createBody() {
  const back = accounts.length > 0
    ? `<p style="text-align:center;margin-top:8px;font-size:13px">
         <a href="#" id="linkBack" style="color:var(--text-secondary);cursor:pointer">${escapeHTML(t('auth:nav.back'))}</a>
       </p>`
    : '';

  return `
    <form id="create-form" onsubmit="return false">
      <div class="form-group">
        <span class="form-label">${escapeHTML(t('auth:create.label.name'))}</span>
        <input class="form-input" id="createUsername" placeholder="${escapeAttr(t('auth:create.placeholder.name'))}">
      </div>
      <div class="form-group">
        <span class="form-label">${escapeHTML(t('auth:password.label'))}</span>
        <input class="form-input" type="password" id="createPassword" placeholder="${escapeAttr(t('auth:password.minLength'))}">
      </div>
      <button class="btn btn-primary" style="width:100%;justify-content:center;padding:14px" id="createSubmit" type="button">
        ${escapeHTML(t('auth:create.submit'))}
      </button>
      ${back}
    </form>
  `;
}

function recoveryBody() {
  return `
    <p style="font-size:14px;color:var(--text-secondary);margin-bottom:16px">
      ${escapeHTML(t('auth:recovery.description'))}
    </p>
    <div style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:20px;font-weight:600;letter-spacing:2px;text-align:center;padding:16px;background:var(--bg);border:1px dashed var(--border);border-radius:var(--radius-lg);margin-bottom:16px;word-break:break-all;user-select:all">
      ${escapeHTML(recoveryCode)}
    </div>
    <button class="btn" id="copyCode" type="button" style="width:100%;justify-content:center;padding:14px;margin-bottom:8px">
      ${escapeHTML(t('auth:recovery.copy'))}
    </button>
    <button class="btn btn-primary" id="continueBtn" type="button" style="width:100%;justify-content:center;padding:14px">
      ${escapeHTML(t('auth:recovery.continue'))}
    </button>
  `;
}

function resetBody() {
  const username = selected ? (selected.username || '') : '';
  return `
    <form id="reset-form" onsubmit="return false">
      <div class="form-group">
        <span class="form-label">${escapeHTML(t('auth:reset.label.username'))}</span>
        <input class="form-input" id="resetUsername" value="${escapeAttr(username)}" placeholder="${escapeAttr(t('auth:reset.placeholder.username'))}">
      </div>
      <div class="form-group">
        <span class="form-label">${escapeHTML(t('auth:reset.label.code'))}</span>
        <input class="form-input" id="resetCode" placeholder="${escapeAttr(t('auth:reset.placeholder.code'))}">
      </div>
      <div class="form-group">
        <span class="form-label">${escapeHTML(t('auth:reset.label.newPassword'))}</span>
        <input class="form-input" type="password" id="resetPassword" placeholder="${escapeAttr(t('auth:password.minLength'))}">
      </div>
      <button class="btn btn-primary" style="width:100%;justify-content:center;padding:14px" id="resetSubmit" type="button">
        ${escapeHTML(t('auth:reset.submit'))}
      </button>
      <p style="text-align:center;margin-top:8px;font-size:13px">
        <a href="#" id="linkBack" style="color:var(--text-secondary);cursor:pointer">${escapeHTML(t('auth:nav.back'))}</a>
      </p>
    </form>
  `;
}

function bind() {
  if (mode === 'list') {
    const add = document.getElementById('btnAddAccount');
    if (add) add.addEventListener('click', function() {
      mode = 'create';
      render();
    });
    document.querySelectorAll('.account-row').forEach(function(el) {
      el.addEventListener('click', function() {
        const id = el.getAttribute('data-id');
        selected = accounts.find(function(a) { return String(a.id) === String(id); }) || null;
        mode = 'password';
        render();
      });
    });
    return;
  }

  if (mode === 'password') {
    const input = document.getElementById('pwInput');
    const submit = document.getElementById('pwSubmit');
    if (submit) submit.addEventListener('click', handleLogin);
    if (input) {
      input.addEventListener('keydown', function(e) { if (e.key === 'Enter') handleLogin(); });
      input.focus();
    }
    const back = document.getElementById('linkBack');
    if (back) back.addEventListener('click', function(e) {
      e.preventDefault();
      mode = 'list';
      render();
    });
    const forgot = document.getElementById('linkForgot');
    if (forgot) forgot.addEventListener('click', function(e) {
      e.preventDefault();
      mode = 'reset';
      render();
    });
    return;
  }

  if (mode === 'create') {
    const nameInput = document.getElementById('createUsername');
    const pwInput = document.getElementById('createPassword');
    const submit = document.getElementById('createSubmit');
    if (submit) submit.addEventListener('click', handleCreate);
    if (nameInput) nameInput.focus();
    if (pwInput) pwInput.addEventListener('keydown', function(e) { if (e.key === 'Enter') handleCreate(); });
    const back = document.getElementById('linkBack');
    if (back) back.addEventListener('click', function(e) {
      e.preventDefault();
      mode = 'list';
      render();
    });
    return;
  }

  if (mode === 'recovery') {
    const copy = document.getElementById('copyCode');
    if (copy) copy.addEventListener('click', function() {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(recoveryCode).then(function() {
          showToast(t('auth:recovery.copied'));
        }).catch(function() {
          showToast(t('auth:recovery.copyFailed'), true);
        });
      } else {
        showToast(t('auth:recovery.copyFailed'), true);
      }
    });
    const cont = document.getElementById('continueBtn');
    if (cont) cont.addEventListener('click', async function() {
      loginVisible = false;
      const init = (await import('../app.js')).default;
      await init();
    });
    return;
  }

  if (mode === 'reset') {
    const userInput = document.getElementById('resetUsername');
    const codeInput = document.getElementById('resetCode');
    const pwInput = document.getElementById('resetPassword');
    const submit = document.getElementById('resetSubmit');
    if (submit) submit.addEventListener('click', handleReset);
    if (codeInput) codeInput.focus();
    if (pwInput) pwInput.addEventListener('keydown', function(e) { if (e.key === 'Enter') handleReset(); });
    const back = document.getElementById('linkBack');
    if (back) back.addEventListener('click', function(e) {
      e.preventDefault();
      mode = selected ? 'password' : 'list';
      render();
    });
    return;
  }
}

async function handleLogin() {
  if (!selected) return;
  const input = document.getElementById('pwInput');
  const password = input ? input.value : '';
  if (!password) {
    showToast(t('auth:validation.passwordRequired'), true);
    return;
  }

  const btn = document.getElementById('pwSubmit');
  if (btn) {
    btn.disabled = true;
    btn.textContent = t('auth:status.loggingIn');
  }

  const rememberChk = document.getElementById('rememberChk');

  try {
    await auth.login(selected.username, password, rememberChk && rememberChk.checked);
    loginVisible = false;
    const init = (await import('../app.js')).default;
    await init();
  } catch (err) {
    showToast(getErrorMessage(err, t, t('auth:errors.login')), true);
    if (btn) {
      btn.disabled = false;
      btn.textContent = t('auth:password.submit');
    }
  }
}

async function handleCreate() {
  const nameInput = document.getElementById('createUsername');
  const pwInput = document.getElementById('createPassword');
  const username = nameInput ? nameInput.value.trim() : '';
  const password = pwInput ? pwInput.value : '';

  if (!username) {
    showToast(t('auth:validation.nameRequired'), true);
    return;
  }
  if (password.length < 3) {
    showToast(t('auth:validation.passwordMin'), true);
    return;
  }

  const btn = document.getElementById('createSubmit');
  if (btn) {
    btn.disabled = true;
    btn.textContent = t('auth:status.creating');
  }

  try {
    const res = await auth.createAccount(username, password);
    selected = res.user || { username: username };
    recoveryCode = res.recoveryCode || '';
    mode = 'recovery';
    render();
  } catch (err) {
    showToast(getErrorMessage(err, t, t('auth:errors.create')), true);
    if (btn) {
      btn.disabled = false;
      btn.textContent = t('auth:create.submit');
    }
  }
}

async function handleReset() {
  const userInput = document.getElementById('resetUsername');
  const codeInput = document.getElementById('resetCode');
  const pwInput = document.getElementById('resetPassword');
  const username = userInput ? userInput.value.trim() : '';
  const code = codeInput ? codeInput.value.trim() : '';
  const password = pwInput ? pwInput.value : '';

  if (!username) {
    showToast(t('auth:validation.usernameRequired'), true);
    return;
  }
  if (!code) {
    showToast(t('auth:validation.codeRequired'), true);
    return;
  }
  if (password.length < 3) {
    showToast(t('auth:validation.passwordMin'), true);
    return;
  }

  const btn = document.getElementById('resetSubmit');
  if (btn) {
    btn.disabled = true;
    btn.textContent = t('auth:status.resetting');
  }

  try {
    await auth.resetPassword(username, code, password);
    showToast(t('auth:status.passwordReset'));
    selected = { username: username };
    mode = 'password';
    render();
  } catch (err) {
    showToast(getErrorMessage(err, t, t('auth:errors.reset')), true);
    if (btn) {
      btn.disabled = false;
      btn.textContent = t('auth:reset.submit');
    }
  }
}

function normalizeCreatedAt(iso) {
  if (typeof iso !== 'string') return iso;
  const text = iso.trim();
  // SQLite хранит момент времени без зоны — это UTC.
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(text)) {
    return text.replace(/\s+/, 'T') + 'Z';
  }
  return iso;
}

function formatCreated(iso) {
  if (!iso) return '';
  return format.formatDate(normalizeCreatedAt(iso), {
    day: 'numeric',
    month: 'numeric',
    year: 'numeric',
    fallback: ''
  });
}

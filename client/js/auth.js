import { createErrorFromResponse } from './utils/errors.mjs';
import { t } from './i18n/runtime.mjs';

class Auth {
  constructor() {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    this.user = this._readUser();
  }

  _readUser() {
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem('nexhub_user') || 'null');
    } catch (e) {
      // Повреждённое значение — не роняем старт приложения.
      localStorage.removeItem('nexhub_user');
      return null;
    }
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
      if (saved !== null) localStorage.removeItem('nexhub_user');
      return null;
    }
    return saved;
  }

  isLoggedIn() {
    return !!this.user;
  }

  _set(user) {
    this.user = user || null;
    if (user) localStorage.setItem('nexhub_user', JSON.stringify(user));
    else localStorage.removeItem('nexhub_user');
  }

  async listAccounts() {
    const b = await this._request('GET', '/auth/accounts');
    return (b.body && b.body.accounts) || [];
  }

  async createAccount(username, password) {
    const b = await this._request('POST', '/auth/create', { username, password });
    this._check(b);
    this._set(b.body.user);
    return b.body;
  }

  async login(username, password, remember) {
    const b = await this._request('POST', '/auth/login', { username, password, remember: !!remember });
    this._check(b);
    this._set(b.body.user);
    return b.body;
  }

  async resetPassword(username, recoveryCode, newPassword) {
    const b = await this._request('POST', '/auth/reset', { username, recoveryCode, newPassword });
    this._check(b);
    return b.body;
  }

  async changePassword(currentPassword, newPassword) {
    const b = await this._request('POST', '/auth/change-password', { currentPassword, newPassword });
    this._check(b);
    return b.body;
  }

  async regenerateRecovery(password) {
    const b = await this._request('POST', '/auth/regenerate-recovery', { password });
    this._check(b);
    return b.body;
  }

  async deleteAccount(password) {
    const b = await this._request('POST', '/auth/delete', { password });
    this._check(b);
    this.logoutLocal();
    return b.body;
  }

  async deleteAccountById(id, password) {
    const b = await this._request('POST', '/auth/accounts/' + id + '/delete', { password });
    this._check(b);
    if (this.user && Number(this.user.id) === Number(id)) this.logoutLocal();
    return b.body;
  }

  async updateAccount(id, data) {
    const b = await this._request('POST', '/auth/accounts/' + id + '/update', data || {});
    this._check(b);
    const user = b.body && b.body.user;
    if (user && this.user && Number(this.user.id) === Number(user.id)) this._set(user);
    return user;
  }

  async _request(method, path, body, upload) {
    if (!window.nexhub || typeof window.nexhub.request !== 'function') {
      throw createErrorFromResponse(0, null, t('errors-ui:client.notElectron'));
    }
    let res;
    try {
      res = await window.nexhub.request(method, path, body, upload);
    } catch (err) {
      throw createErrorFromResponse(0, null, (err && err.message) || t('errors-ui:client.serverError'));
    }
    if (!res || res.status >= 400) {
      throw createErrorFromResponse(res ? res.status : 0, res ? res.body : null, t('errors-ui:client.serverError'));
    }
    return res;
  }

  async updateAvatar(file) {
    if (!file) {
      throw createErrorFromResponse(400, {
        code: 'AUTH_AVATAR_FILE_REQUIRED',
        params: {},
        fieldErrors: [{ field: 'avatar', code: 'AUTH_AVATAR_FILE_REQUIRED', params: {} }]
      }, t('errors-ui:client.fileNotSelected'));
    }
    const items = [{
      name: file.name || 'avatar.webp',
      type: file.type || 'image/webp',
      size: file.size,
      data: new Uint8Array(await file.arrayBuffer())
    }];
    const b = await this._request('POST', '/auth/avatar', null, { field: 'avatars', files: items });
    this._check(b);
    const user = b.body && b.body.user;
    if (user && this.user && Number(this.user.id) === Number(user.id)) this._set(user);
    return user;
  }

  async removeAvatar() {
    const b = await this._request('DELETE', '/auth/avatar');
    this._check(b);
    const user = b.body && b.body.user;
    if (user && this.user && Number(this.user.id) === Number(user.id)) this._set(user);
    return user;
  }

  async checkSession() {
    try {
      const b = await this._request('GET', '/auth/me');
      const u = b.body && b.body.user;
      if (u) { this._set(u); return true; }
    } catch (e) {}
    this.logoutLocal();
    return false;
  }

  async logout() {
    try { await this._request('POST', '/auth/logout'); } catch (e) {}
    this.logoutLocal();
  }

  async getSecurity() {
    const b = await this._request('GET', '/auth/security');
    return (b.body && b.body.security) || { hasPin: false, autoLockMinutes: 0, protectDangerous: false };
  }

  async setPin(currentPassword, pin) {
    const b = await this._request('POST', '/auth/security/pin', { currentPassword, pin });
    this._check(b);
    return b.body.security;
  }

  async removePin(password) {
    const b = await this._request('POST', '/auth/security/pin/remove', { password });
    this._check(b);
    return b.body.security;
  }

  async unlock(pin) {
    const b = await this._request('POST', '/auth/security/unlock', { pin });
    this._check(b);
    return b.body;
  }

  async updateSecurity(data) {
    const b = await this._request('PUT', '/auth/security', data);
    this._check(b);
    return b.body.security;
  }

  async verifyPassword(password) {
    const b = await this._request('POST', '/auth/verify-password', { password });
    this._check(b);
    return b.body;
  }

  async setRemember(remember) {
    const b = await this._request('POST', '/auth/remember', { remember: !!remember });
    this._check(b);
    return b.body.remember;
  }

  async getStats() {
    const b = await this._request('GET', '/auth/stats');
    this._check(b);
    return b.body.stats;
  }

  async resetData(password) {
    const b = await this._request('POST', '/auth/reset-data', { password });
    this._check(b);
    return b.body;
  }

  logoutLocal() {
    this._set(null);
  }

  _check(res) {
    if (!res || res.status >= 400) {
      throw createErrorFromResponse(res ? res.status : 0, res ? res.body : null, t('errors-ui:client.genericError'));
    }
  }
}

const auth = new Auth();
export default auth;

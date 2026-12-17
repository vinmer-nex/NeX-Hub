import api from '../api.js';
import CONFIG from '../config.js';
import { openModal, wireProjectForm, wireLogoUpload } from './modal.js';
import { svgIcon, escapeHTML, showToast } from '../utils/dom.js';
import { t, has } from '../i18n/runtime.mjs';
import { getErrorMessage } from '../utils/errors.mjs';

const PRIORITY_KEYS = {
  p0: 'builtins:priority.p0',
  p1: 'builtins:priority.p1',
  p2: 'builtins:priority.p2',
  p3: 'builtins:priority.p3',
  p4: 'builtins:priority.p4'
};

const STATUS_KEYS = {
  active: 'builtins:status.active',
  paused: 'builtins:status.paused',
  done: 'builtins:status.done',
  archive: 'builtins:status.archive'
};

function builtinLabel(map, value, fallback) {
  const key = map[value];
  return key && has(key) ? t(key) : (fallback || value || '');
}

export async function openEditProjectModal(projectId, onSuccess) {
  try {
    const data = await api.getProject(projectId);
    const proj = data.project;
    let tempLogo = proj.logo || null;

    const prioritiesHTML = CONFIG.PRIORITIES.map(p =>
      `<button type="button" class="priority-pill${proj.priority === p ? ' active' : ''}" data-p="${p}" data-value="${p}">${escapeHTML(builtinLabel(PRIORITY_KEYS, p, CONFIG.PRIORITY_LABELS[p]))}</button>`
    ).join('');

    const statusesHTML = CONFIG.STATUSES.map(s =>
      `<button type="button" class="seg${proj.status === s ? ' active' : ''}" data-status="${s}" data-value="${s}"><span class="dot"></span><span class="txt">${escapeHTML(builtinLabel(STATUS_KEYS, s, CONFIG.STATUS_LABELS[s]))}</span></button>`
    ).join('');

    const colorsHTML = CONFIG.COLORS.map(c =>
      `<span class="color-option${proj.color === c ? ' selected' : ''}" style="background:${c}" data-color="${c}"></span>`
    ).join('');

    const body = `
      <div class="modal-hero">
        <div class="modal-logo" id="logoPreview">
          ${svgIcon('image', 'lg')}
          <span>${escapeHTML(t('common:projectForm.logo'))}</span>
          <span class="clear-badge" style="display:none">×</span>
        </div>
        <input type="file" id="logoInput" accept="image/*" style="display:none">
        <div class="modal-hero-fields">
          <div class="form-group">
            <label class="form-label">${escapeHTML(t('common:projectForm.name'))} <span class="req">*</span></label>
            <input class="form-input" id="eName" value="${escapeHTML(proj.name)}" maxlength="100">
          </div>
          <div class="form-group">
            <label class="form-label">${escapeHTML(t('common:projectForm.description'))}</label>
            <textarea class="form-textarea" id="eDesc" maxlength="500">${escapeHTML(proj.description || '')}</textarea>
          </div>
        </div>
      </div>

      <div class="modal-section">
        <div class="modal-section-label">${escapeHTML(t('common:projectForm.organization'))}</div>
        <div class="form-group">
          <span class="form-label">${escapeHTML(t('common:projectForm.status'))}</span>
          <div class="segmented">${statusesHTML}</div>
          <input type="hidden" id="eStatus" value="${proj.status}">
        </div>
        <div class="form-group">
          <span class="form-label">${escapeHTML(t('common:projectForm.priority'))}</span>
          <div class="priority-pills">${prioritiesHTML}</div>
          <input type="hidden" id="ePriority" value="${proj.priority}">
        </div>
        <div class="form-group">
          <span class="form-label">${escapeHTML(t('common:projectForm.tags'))}</span>
          <div class="tags-field">
            <input class="tags-input" id="eTagsInput" placeholder="${escapeHTML(t('common:projectForm.tagsPlaceholder'))}">
          </div>
          <input type="hidden" id="eTags" value="">
        </div>
      </div>

      <div class="modal-section">
        <div class="modal-section-label">${escapeHTML(t('common:projectForm.schedule'))}</div>
        <div class="m-grid-3">
          <div class="form-group"><label class="form-label">${escapeHTML(t('common:projectForm.start'))}</label><input class="form-input" type="date" id="eStartDate" value="${proj.start_date || ''}"></div>
          <div class="form-group"><label class="form-label">${escapeHTML(t('project-forms:event.typeDeadline'))}</label><input class="form-input" type="date" id="eDeadline" value="${proj.deadline || ''}"></div>
          <div class="form-group"><label class="form-label">${escapeHTML(t('common:projectForm.estimate'))}</label><input class="form-input" type="number" id="eEstimate" value="${proj.estimated_hours || ''}" min="0" step="0.5"></div>
        </div>
      </div>

      <div class="modal-section">
        <div class="modal-section-label">${escapeHTML(t('common:projectForm.appearance'))}</div>
        <div class="inline-field">
          <label class="form-label">${escapeHTML(t('common:projectForm.color'))}</label>
          <div class="color-options">${colorsHTML}</div>
          <input type="hidden" id="eColor" value="${proj.color || CONFIG.COLORS[0]}">
        </div>
      </div>
    `;

    const footer = `
      <button class="btn btn-secondary modal-close-x" type="button">${escapeHTML(t('common:actions.cancel'))}</button>
      <button class="btn btn-primary" id="modalSaveBtn" type="button">${escapeHTML(t('project-forms:actions.save'))}</button>
    `;

    const overlay = openModal(t('common:projectForm.editTitle'), body, async (el) => {
      const name = el.querySelector('#eName').value.trim();
      if (!name) { showToast(t('common:projectForm.nameRequired'), true); return false; }

      try {
        await api.updateProject(projectId, {
          name,
          description: el.querySelector('#eDesc').value.trim(),
          priority: el.querySelector('#ePriority').value,
          status: el.querySelector('#eStatus').value,
          tags: el.querySelector('#eTags').value.split(',').map(t => t.trim()).filter(Boolean),
          startDate: el.querySelector('#eStartDate').value || null,
          deadline: el.querySelector('#eDeadline').value || null,
          estimatedHours: parseFloat(el.querySelector('#eEstimate').value) || null,
          color: el.querySelector('#eColor').value,
          logo: tempLogo
        });
        showToast(t('common:projectForm.saved'));
        if (onSuccess) await onSuccess();
        return true;
      } catch (err) {
        showToast(getErrorMessage(err, t, t('common:actions.error')), true);
        return false;
      }
    }, {
      size: 'lg',
      subtitle: escapeHTML(proj.name),
      footer
    });

    wireProjectForm(overlay, {
      status: 'eStatus',
      priority: 'ePriority',
      color: 'eColor',
      tags: 'eTags',
      tagsInput: 'eTagsInput',
      initialTags: proj.tags || []
    });
    wireLogoUpload(overlay, {
      initial: proj.logo || null,
      onChange: (data) => { tempLogo = data; },
      onClear: () => { tempLogo = null; }
    });
  } catch (err) {
    showToast(getErrorMessage(err, t, t('common:projectForm.loadFailed')), true);
  }
}

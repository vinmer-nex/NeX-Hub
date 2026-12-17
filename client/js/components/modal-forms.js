import api from '../api.js';
import store from '../store.js';
import { openModal } from './modal.js';
import { showToast, escapeHTML, svgIcon } from '../utils/dom.js';
import { attachmentsFieldHTML, bindAttachments, getAttachments } from './attachments.js';
import { refsFieldHTML, bindRefsPicker, readRefs } from './entity-refs.js';
import CONFIG from '../config.js';
import { t, format, has } from '../i18n/runtime.mjs';
import { getErrorMessage } from '../utils/errors.mjs';

function builtinDisplay(value, fallback) {
  if (typeof value === 'string' && value.indexOf('builtin:') === 0) {
    var key = 'builtins:' + value.slice('builtin:'.length);
    if (has(key)) return t(key);
    return fallback || '';
  }
  return value || fallback || '';
}

// Стабильные коды приоритета → ключи каталога (русские подписи не берутся из
// CONFIG.PRIORITY_LABELS в разметке формы).
var PRIORITY_KEYS = {
  p0: 'common:priority.p0',
  p1: 'common:priority.p1',
  p2: 'common:priority.p2',
  p3: 'common:priority.p3',
  p4: 'common:priority.p4'
};

function priorityLabel(priority) {
  var key = PRIORITY_KEYS[priority];
  return key ? t(key) : (priority || '');
}

// ============= ЗАМЕТКА (создание + редактирование) =============
export async function openAddNoteModal(projectId, onSuccess, editNote = null) {
  const isEdit = !!editNote;
  const title = isEdit ? t('project-forms:note.editTitle') : t('project-forms:note.createTitle');

  let project = null;
  try { const d = await api.getProject(projectId); project = d.project; } catch (e) {}

  const body = `
    <div class="form-group">
      <span class="form-label">${escapeHTML(t('project-forms:note.heading'))}</span>
      <input class="form-input" id="noteTitle" maxlength="150" 
             placeholder="${escapeHTML(t('project-forms:note.headingPlaceholder'))}" value="${escapeHTML(editNote?.title || '')}">
    </div>
    <div class="form-group">
      <span class="form-label">${escapeHTML(t('project-forms:note.text'))}</span>
      <div class="form-textarea note-editor${editNote?.text ? '' : ' is-empty'}" id="noteText" contenteditable="true"
           role="textbox" aria-multiline="true" aria-label="${escapeHTML(t('project-forms:note.textAria'))}" data-placeholder="${escapeHTML(t('project-forms:note.textPlaceholder'))}">${noteMarkdownToHTML(editNote?.text || '')}</div>
      <div class="form-hint">${escapeHTML(t('project-forms:note.formatHint'))}</div>
    </div>
    <div class="form-group">
      <span class="form-label">${escapeHTML(t('project-forms:note.tags'))}</span>
      <div class="tag-editor" id="noteTagEditor">
        <div class="tag-editor-chips" id="noteTagChips"></div>
        <input class="form-input tag-editor-input" id="noteTagInput" maxlength="32" placeholder="${escapeHTML(t('project-forms:note.tagsPlaceholder'))}">
      </div>
    </div>
    ${refsFieldHTML('noteRefs', project, {
      note_ids: (editNote && editNote.note_ids) || [],
      checklist_ids: (editNote && (editNote.checklist_ids || editNote.links)) || []
    }, { excludeNoteId: editNote && editNote.id, showNotes: false })}
    ${attachmentsFieldHTML('noteAtt')}
    <div class="form-row">
      <button class="btn btn-secondary modal-close-x">${escapeHTML(t('common:actions.cancel'))}</button>
      <button class="btn btn-primary" id="modalSaveBtn">${escapeHTML(isEdit ? t('project-forms:actions.save') : t('project-forms:actions.add'))}</button>
    </div>
  `;

  const overlay = openModal(escapeHTML(title), body, async (ov) => {
    const titleVal = ov.querySelector('#noteTitle').value.trim();
    const textVal = noteEditorMarkdown(ov.querySelector('#noteText')).trim();

    if (!titleVal && !textVal) {
      showToast(t('project-forms:note.validation.empty'), true);
      return false;
    }
    if (textVal.length > 5000) {
      showToast(t('project-forms:note.validation.tooLong'), true);
      return false;
    }

    const attachments = getAttachments(ov);
    const tags = ov._noteTags || [];
    const refs = readRefs(ov, 'noteRefs');
    const payload = {
      title: titleVal,
      text: textVal,
      attachments,
      tags,
      note_ids: refs.note_ids,
      checklist_ids: refs.checklist_ids,
      links: refs.checklist_ids
    };
    try {
      if (isEdit) {
        await api.updateNote(projectId, editNote.id, payload);
        showToast(t('project-forms:note.toast.updated'));
      } else {
        await api.addNote(projectId, payload);
        showToast(t('project-forms:note.toast.added'));
      }
      if (onSuccess) await onSuccess();
      return true;
    } catch (err) {
      showToast(getErrorMessage(err, t, t('common:actions.error')), true);
      return false;
    }
  });
  bindAttachments(overlay, project, (editNote && editNote.attachments) || [], 'noteAtt');
  bindTagEditor(overlay, (editNote && editNote.tags) || []);
  bindRefsPicker(overlay, 'noteRefs');
  bindNoteEditor(overlay);
}

// ============= Живое форматирование заметки (WYSIWYG поверх Markdown) =============
// В редакторе пользователь видит сразу оформленный текст, а в базе по-прежнему
// хранится Markdown — поэтому карточки заметок, поиск и экспорт работают как раньше.
const NOTE_FORMAT_ITEMS = [
  { labelKey: 'project-forms:format.bold', icon: 'bold', cmd: 'bold', state: 'bold' },
  { labelKey: 'project-forms:format.italic', icon: 'italic', cmd: 'italic', state: 'italic' },
  { labelKey: 'project-forms:format.code', icon: 'code', code: true, state: 'code' },
  { labelKey: 'project-forms:format.strike', icon: 'strike', cmd: 'strikeThrough', state: 'strike' },
  { labelKey: 'project-forms:format.link', icon: 'link', link: true, state: 'link' },
  { labelKey: 'project-forms:format.heading', icon: 'heading', heading: true, state: 'heading' }
];

// Не даём автозамене срабатывать на одиночные символы вроде "2 * 3 * 4":
// содержимое должно начинаться и заканчиваться непробельным символом.
const NOTE_AUTOFORMAT = [
  { re: /\*\*([^\s*](?:[^*]*[^\s*])?)\*\*$/, tag: 'strong' },
  { re: /~~([^\s~](?:[^~]*[^\s~])?)~~$/, tag: 'del' },
  { re: /`([^`\n]+)`$/, tag: 'code' },
  { re: /\*([^\s*](?:[^*]*[^\s*])?)\*$/, tag: 'em' }
];

// Markdown -> HTML для редактора
function noteMarkdownToHTML(text) {
  const src = String(text || '');
  if (!src.trim()) return '';
  return src.split(/\r?\n/).map(line => {
    const heading = line.match(/^##\s+(.*)$/);
    const content = heading ? heading[1] : line;
    const inline = noteInlineMarkdownToHTML(content);
    if (heading) return '<h2>' + (inline || '<br>') + '</h2>';
    return '<div>' + (inline || '<br>') + '</div>';
  }).join('');
}

function noteInlineMarkdownToHTML(text) {
  let h = escapeHTML(text);
  const stash = [];
  const keep = (html) => { stash.push(html); return '\u0000' + (stash.length - 1) + '\u0000'; };

  h = h.replace(/`([^`]+)`/g, (m, code) => keep('<code>' + code + '</code>'));
  h = h.replace(/\[([^\]]+)\]\(([^\s()]+)\)/g, (m, label, url) => {
    if (!/^(https?:\/\/|mailto:)/i.test(url)) return m;
    const safe = url.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return keep('<a href="' + safe + '" target="_blank" rel="noopener noreferrer">' + label + '</a>');
  });
  h = h.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  h = h.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  h = h.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');

  return h.replace(/\u0000(\d+)\u0000/g, (m, i) => {
    const html = stash[Number(i)];
    return html == null ? '' : html;
  });
}

// HTML редактора -> Markdown для сохранения
function noteEditorMarkdown(root) {
  if (!root) return '';
  const lines = [];
  let buffer = '';

  const flush = () => { lines.push(buffer); buffer = ''; };

  Array.from(root.childNodes).forEach(node => {
    if (node.nodeType === 3) {
      buffer += node.nodeValue.replace(/\u00a0/g, ' ');
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.tagName;

    if (tag === 'BR') { flush(); return; }

    if (tag === 'DIV' || tag === 'P' || tag === 'LI' || tag === 'BLOCKQUOTE') {
      if (buffer) flush();
      const line = noteInlineToMarkdown(node).replace(/^\n+/, '').replace(/\n+$/, '');
      lines.push(line);
      return;
    }

    if (/^H[1-6]$/.test(tag)) {
      if (buffer) flush();
      lines.push('## ' + noteInlineToMarkdown(node).replace(/\s+$/, ''));
      return;
    }

    buffer += noteInlineWrap(node, noteInlineToMarkdown(node));
  });
  if (buffer) flush();

  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines.join('\n');
}

function noteInlineWrap(el, inner) {
  if (!inner) return '';
  const tag = el.tagName.toLowerCase();
  if (tag === 'strong' || tag === 'b') return '**' + inner + '**';
  if (tag === 'em' || tag === 'i') return '*' + inner + '*';
  if (tag === 'del' || tag === 's' || tag === 'strike') return '~~' + inner + '~~';
  if (tag === 'code') return '`' + inner + '`';
  if (tag === 'a') {
    const href = el.getAttribute('href') || '';
    return href ? '[' + inner + '](' + href + ')' : inner;
  }
  return inner;
}

function noteInlineToMarkdown(node) {
  let out = '';
  Array.from(node.childNodes).forEach(child => {
    if (child.nodeType === 3) {
      out += child.nodeValue.replace(/\u00a0/g, ' ');
      return;
    }
    if (child.nodeType !== 1) return;

    const tag = child.tagName.toLowerCase();
    if (tag === 'br') { out += '\n'; return; }

    const inner = noteInlineToMarkdown(child);
    if (!inner) return;
    out += noteInlineWrap(child, inner);
  });
  return out;
}

function bindNoteEditor(overlay) {
  const editor = overlay.querySelector('#noteText');
  if (!editor) return;
  overlay._formatMenu = null;

  // Семантические теги (<b>, <i>, <strike>) вместо инлайн-стилей — их проще
  // и надёжнее превращать обратно в Markdown при сохранении.
  try { document.execCommand('styleWithCSS', false, false); } catch (e) { /* */ }

  const syncEmpty = () => {
    editor.classList.toggle('is-empty', !noteEditorMarkdown(editor).trim());
  };
  syncEmpty();

  // Вставка только простым текстом, чтобы не притащить чужую разметку.
  editor.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = (e.clipboardData || window.clipboardData).getData('text/plain');
    document.execCommand('insertText', false, text);
    handleNoteAutoformat(editor);
    syncEmpty();
  });

  editor.addEventListener('input', (e) => {
    if (e.inputType === 'insertText' && e.data && !e.isComposing) {
      handleNoteAutoformat(editor);
    }
    syncEmpty();
  });

  editor.addEventListener('contextmenu', (e) => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount || !editor.contains(sel.anchorNode)) return;
    e.preventDefault();
    e.stopPropagation();
    showNoteFormatMenu(e.clientX, e.clientY, editor, overlay);
  });

  // Ctrl/Cmd+K — вставить ссылку (можно и без выделения)
  editor.addEventListener('keydown', (e) => {
    // e.code не зависит от раскладки, поэтому Ctrl+K работает и с нелатинской
    // раскладкой; e.key оставлен запасным вариантом для старых движков.
    if ((e.ctrlKey || e.metaKey) && (e.code === 'KeyK' || e.key === 'k' || e.key === 'K')) {
      e.preventDefault();
      openNoteLinkPopover(editor);
    }
  });
}

// Превращает только что введённую markdown-разметку (**текст**, ~~текст~~, `код`, *текст*)
// в оформление прямо во время набора: символы исчезают, текст форматируется.
function handleNoteAutoformat(editor) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return;

  const node = sel.anchorNode;
  if (!node || node.nodeType !== 3 || !editor.contains(node) || !node.parentNode) return;

  const offset = sel.anchorOffset;
  const value = node.nodeValue || '';
  const before = value.slice(0, offset);
  const rest = value.slice(offset);

  for (const pattern of NOTE_AUTOFORMAT) {
    const match = before.match(pattern.re);
    if (!match) continue;

    const raw = match[0];
    const content = match[1];
    if (!content || !content.trim()) return;

    const start = before.length - raw.length;
    // Одиночная звёздочка внутри набираемого **жирного** не должна
    // преждевременно превращать текст в курсив.
    if (pattern.tag === 'em' && before[start - 1] === '*') continue;

    const el = document.createElement(pattern.tag);
    el.textContent = content;

    node.nodeValue = before.slice(0, start);
    const parent = node.parentNode;
    parent.insertBefore(el, node.nextSibling);
    if (rest) parent.insertBefore(document.createTextNode(rest), el.nextSibling);

    const range = document.createRange();
    range.setStartAfter(el);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    return;
  }
}

function showNoteFormatMenu(x, y, editor, overlay) {
  if (overlay._formatMenu) { overlay._formatMenu.remove(); overlay._formatMenu = null; }

  const menu = document.createElement('div');
  menu.className = 'context-menu note-format-menu';

  // Смотрим, что уже применено к выделению, — эти пункты подсвечиваем.
  const state = noteSelectionInfo(editor);

  NOTE_FORMAT_ITEMS.forEach(item => {
    const active = !!(item.state && state[item.state]);
    const el = document.createElement('div');
    el.className = 'context-menu-item' + (active ? ' is-active' : '');
    el.innerHTML = `${svgIcon(item.icon, 'sm')} ${escapeHTML(t(item.labelKey))}${active ? '<span class="nfm-check">✓</span>' : ''}`;
    el.title = active ? t('project-forms:format.removeHint') : '';
    el.addEventListener('mousedown', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      closeMenu();
      applyNoteFormat(editor, item);
    });
    menu.appendChild(el);
  });

  document.body.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  const margin = 8;
  const gap = 2;

  // Ставим меню рядом с курсором и при нехватке места раскрываем его
  // вверх/влево, а не сдвигаем под курсор: иначе первый же клик может попасть
  // не в тот пункт (например, в «Заголовок» вместо «Жирного»).
  let left = x + gap;
  let top = y + gap;
  if (left + rect.width + margin > window.innerWidth) left = x - rect.width - gap;
  if (top + rect.height + margin > window.innerHeight) top = y - rect.height - gap;

  left = Math.max(margin, Math.min(left, window.innerWidth - rect.width - margin));
  top = Math.max(margin, Math.min(top, window.innerHeight - rect.height - margin));

  menu.style.left = Math.round(left) + 'px';
  menu.style.top = Math.round(top) + 'px';

  overlay._formatMenu = menu;

  const closeMenu = () => { menu.remove(); overlay._formatMenu = null; document.removeEventListener('mousedown', onDoc, true); };
  const onDoc = (ev) => { if (!menu.contains(ev.target)) closeMenu(); };
  setTimeout(() => {
    document.addEventListener('mousedown', onDoc, true);
    document.addEventListener('keydown', function esc(ev) {
      if (ev.key === 'Escape') { closeMenu(); document.removeEventListener('keydown', esc); }
    });
  }, 0);
}

function applyNoteFormat(editor, item) {
  if (item.link) {
    openNoteLinkPopover(editor);
    return;
  }

  editor.focus();

  if (item.heading) {
    const block = noteSelectionBlock(editor);
    const isHeading = !!block && /^H[1-6]$/.test(block.tagName);
    document.execCommand('formatBlock', false, isHeading ? 'div' : 'h2');
  } else if (item.code) {
    toggleInlineCode(editor);
  } else if (item.state === 'bold') {
    // В заголовке текст уже жирный — не позволяем execCommand снять
    // жирность заголовка и сделать строку «обычной».
    const info = noteSelectionInfo(editor);
    if (!info.heading) document.execCommand('bold', false, null);
  } else if (item.cmd) {
    document.execCommand(item.cmd, false, null);
  }

  editor.dispatchEvent(new Event('input', { bubbles: true }));
}

function noteSelectionBlock(editor) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return null;
  let node = sel.anchorNode;
  if (!node) return null;
  if (node.nodeType === 3) node = node.parentElement;
  if (!node || !editor.contains(node)) return null;
  const block = node.closest('div, p, h1, h2, h3, h4, h5, h6, li, blockquote');
  return block && editor.contains(block) ? block : null;
}

// Какие форматы уже применены к текущему выделению. Нужно, чтобы меню
// подсвечивало активные пункты, а повторный клик снимал оформление.
function noteSelectionInfo(editor) {
  const info = { bold: false, italic: false, strike: false, code: false, heading: false, link: null };
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return info;

  const range = sel.getRangeAt(0);
  if (!editor.contains(range.commonAncestorContainer)) return info;

  try {
    info.italic = document.queryCommandState('italic');
    info.strike = document.queryCommandState('strikeThrough');
  } catch (e) { /* queryCommandState может быть недоступен */ }

  const startEl = noteElementAt(range.startContainer, editor);
  const endEl = noteElementAt(range.endContainer, editor);

  const startCode = startEl ? startEl.closest('code') : null;
  if (startCode && editor.contains(startCode)) {
    // Код считаем применённым, только если всё выделение внутри него.
    info.code = !endEl ? true : startCode.contains(endEl);
  }

  const headingBlock = startEl ? startEl.closest('h1, h2, h3, h4, h5, h6') : null;
  info.heading = !!(headingBlock && editor.contains(headingBlock));

  // Заголовок и так жирный, поэтому «Жирный» в нём не считаем отдельным
  // форматом — иначе в меню подсвечивались бы два пункта сразу.
  info.bold = info.heading ? false : noteInlineBoldAt(startEl, editor);

  info.link = noteLinkForSelection(editor);
  return info;
}

// Явное жирное выделение: <b>, <strong> или инлайновый font-weight.
// Жирность самого заголовка сюда не попадает.
function noteInlineBoldAt(el, editor) {
  let node = el;
  while (node && node !== editor) {
    const tag = node.tagName ? node.tagName.toLowerCase() : '';
    if (tag === 'b' || tag === 'strong') return true;
    const weight = node.style ? node.style.fontWeight : '';
    if (weight && (weight === 'bold' || weight === 'bolder' || parseInt(weight, 10) >= 600)) return true;
    node = node.parentElement;
  }
  return false;
}

function noteElementAt(node, editor) {
  if (!node) return null;
  const el = node.nodeType === 3 ? node.parentElement : node;
  return el && editor.contains(el) ? el : null;
}

// Ссылка, к которой относится выделение: каретка внутри ссылки, выделение
// внутри неё или выделение, целиком покрывающее ссылку.
function noteLinkForSelection(editor) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return null;

  const range = sel.getRangeAt(0);
  if (!editor.contains(range.commonAncestorContainer)) return null;

  const startEl = noteElementAt(range.startContainer, editor);
  const endEl = noteElementAt(range.endContainer, editor);
  const startLink = startEl ? startEl.closest('a[href]') : null;

  if (startLink && editor.contains(startLink)) {
    if (range.collapsed) return startLink;
    if (!endEl || startLink.contains(endEl)) return startLink;
  }

  // Выделение целиком накрывает ссылку — берём её, чтобы можно было изменить.
  // Только если выделен именно текст ссылки: иначе пользователь, скорее всего,
  // хочет сделать ссылкой весь выделенный фрагмент.
  const selectedText = range.toString().trim();
  let found = null;
  editor.querySelectorAll('a[href]').forEach(link => {
    if (found) return;
    if ((link.textContent || '').trim() !== selectedText) return;
    try {
      if (!range.intersectsNode(link)) return;
      const linkRange = document.createRange();
      linkRange.selectNode(link);
      if (range.compareBoundaryPoints(Range.START_TO_START, linkRange) <= 0 &&
          range.compareBoundaryPoints(Range.END_TO_END, linkRange) >= 0) {
        found = link;
      }
    } catch (e) { /* узел мог исчезнуть */ }
  });
  return found;
}

function toggleInlineCode(editor) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return;

  const range = sel.getRangeAt(0);
  if (range.collapsed) return;

  const startNode = range.startContainer.nodeType === 3
    ? range.startContainer.parentElement
    : range.startContainer;
  const existing = startNode ? startNode.closest('code') : null;

  if (existing && editor.contains(existing)) {
    const text = document.createTextNode(existing.textContent || '');
    existing.replaceWith(text);
    const caret = document.createRange();
    caret.selectNodeContents(text);
    sel.removeAllRanges();
    sel.addRange(caret);
    return;
  }

  const code = document.createElement('code');
  try {
    range.surroundContents(code);
  } catch (e) {
    const text = range.toString();
    range.deleteContents();
    code.textContent = text;
    range.insertNode(code);
  }

  const caret = document.createRange();
  caret.selectNodeContents(code);
  sel.removeAllRanges();
  sel.addRange(caret);
}

// Нормализует адрес ссылки: добавляет https:// и отбрасывает небезопасные схемы
function normalizeNoteLink(raw) {
  let url = String(raw || '').trim();
  if (!url) return '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) {
    if (!/^(https?:\/\/|mailto:)/i.test(url)) return '';
  } else if (url.startsWith('//')) {
    url = 'https:' + url;
  } else if (/^www\./i.test(url) || /^[^\s/]+\.[^\s]{2,}/.test(url)) {
    url = 'https://' + url;
  } else {
    return '';
  }
  return url.replace(/\s/g, '%20').replace(/\)/g, '%29').replace(/\(/g, '%28');
}

// Небольшая панель вставки ссылки (не модалка, чтобы не перекрывать форму заметки)
function openNoteLinkPopover(editor) {
  const old = document.querySelector('.note-link-popover');
  if (old) old.remove();

  // Если выделение уже является ссылкой, панель открывается с её адресом
  // и текстом — так можно поправить ссылку, а не создать новую поверх.
  const existingLink = noteLinkForSelection(editor);

  // Запоминаем выделение в редакторе: фокус уйдёт в поле ввода ссылки.
  const sel = window.getSelection();
  let savedRange = null;
  if (sel && sel.rangeCount && sel.anchorNode && editor.contains(sel.anchorNode)) {
    savedRange = sel.getRangeAt(0).cloneRange();
  }
  const selected = existingLink
    ? (existingLink.textContent || '').trim()
    : (savedRange ? savedRange.toString().trim() : '');
  const selectedIsUrl = !!selected && /^(https?:\/\/|www\.)/i.test(selected);
  const existingHref = existingLink ? (existingLink.getAttribute('href') || '') : '';

  const pop = document.createElement('div');
  pop.className = 'note-link-popover';
  pop.innerHTML = `
    <div class="nlp-head">${svgIcon('link', 'sm')}<span>${escapeHTML(existingLink ? t('project-forms:link.edit') : t('project-forms:link.title'))}</span><span class="nlp-hint">Ctrl+K</span></div>
    <input class="form-input nlp-url" type="text" spellcheck="false" placeholder="https://example.com">
    <input class="form-input nlp-text" type="text" maxlength="200" placeholder="${escapeHTML(t('project-forms:link.textPlaceholder'))}">
    <div class="nlp-actions">
      <button type="button" class="btn btn-secondary btn-xs nlp-remove"${existingLink ? '' : ' style="display:none"'}>${escapeHTML(t('project-forms:link.remove'))}</button>
      <button type="button" class="btn btn-secondary btn-xs nlp-cancel">${escapeHTML(t('common:actions.cancel'))}</button>
      <button type="button" class="btn btn-primary btn-xs nlp-insert">${escapeHTML(existingLink ? t('project-forms:actions.save') : t('project-forms:link.insert'))}</button>
    </div>
  `;
  document.body.appendChild(pop);

  const urlInput = pop.querySelector('.nlp-url');
  const textInput = pop.querySelector('.nlp-text');
  urlInput.value = existingHref || (selectedIsUrl ? selected : '');
  if (existingLink) {
    textInput.value = selected;
  } else if (!selectedIsUrl && selected) {
    textInput.value = selected;
  }

  const r = editor.getBoundingClientRect();
  const pr = pop.getBoundingClientRect();
  pop.style.left = Math.max(10, Math.min(r.left + 16, window.innerWidth - pr.width - 10)) + 'px';
  pop.style.top = Math.max(10, Math.min(r.top + 34, window.innerHeight - pr.height - 10)) + 'px';

  const close = () => {
    pop.remove();
    document.removeEventListener('mousedown', onDoc, true);
    document.removeEventListener('keydown', onKey, true);
  };
  const onDoc = (ev) => { if (!pop.contains(ev.target)) close(); };
  const onKey = (ev) => {
    if (ev.key === 'Escape') { ev.stopPropagation(); close(); }
  };

  const placeCaretAfter = (node) => {
    const caret = document.createRange();
    caret.setStartAfter(node);
    caret.collapse(true);
    const current = window.getSelection();
    current.removeAllRanges();
    current.addRange(caret);
  };

  const insert = () => {
    const url = normalizeNoteLink(urlInput.value);
    if (!url) {
      showToast(t('project-forms:link.invalid'), true);
      urlInput.focus();
      return;
    }
    const rawLabel = textInput.value.trim() || selected || url;
    const label = rawLabel.replace(/\s*\n\s*/g, ' ').trim() || url;

    editor.focus();

    // Ссылка уже есть — меняем её адрес и текст на месте.
    if (existingLink && existingLink.isConnected) {
      existingLink.setAttribute('href', url);
      existingLink.setAttribute('target', '_blank');
      existingLink.setAttribute('rel', 'noopener noreferrer');
      existingLink.textContent = label;
      placeCaretAfter(existingLink);
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      close();
      return;
    }

    let range = savedRange;
    if (!range || !editor.contains(range.startContainer)) {
      range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
    }

    const link = document.createElement('a');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = (!range.collapsed && selected) ? selected : label;

    if (!range.collapsed) range.deleteContents();
    range.insertNode(link);

    placeCaretAfter(link);
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    close();
  };

  // Снять ссылку, оставив текст обычным.
  const removeLink = () => {
    if (!existingLink || !existingLink.isConnected) { close(); return; }
    const text = document.createTextNode(existingLink.textContent || '');
    existingLink.replaceWith(text);
    editor.focus();
    placeCaretAfter(text);
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    close();
  };

  [urlInput, textInput].forEach((inp) => {
    inp.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); insert(); }
    });
  });
  pop.querySelector('.nlp-insert').addEventListener('click', insert);
  pop.querySelector('.nlp-remove').addEventListener('click', removeLink);
  pop.querySelector('.nlp-cancel').addEventListener('click', close);

  setTimeout(() => {
    document.addEventListener('mousedown', onDoc, true);
    document.addEventListener('keydown', onKey, true);
    (urlInput.value ? textInput : urlInput).focus();
    if (existingLink) {
      urlInput.focus();
      urlInput.select();
    }
  }, 0);
}

// Мини-редактор тегов (чипы + ввод по Enter/запятой)
function bindTagEditor(overlay, initial) {
  const chipsEl = overlay.querySelector('#noteTagChips');
  const input = overlay.querySelector('#noteTagInput');
  const editor = overlay.querySelector('#noteTagEditor');
  if (!chipsEl || !input) return;

  const tags = (initial || []).slice(0, 20);
  overlay._noteTags = tags;

  const render = () => {
    chipsEl.innerHTML = tags.map((tag, i) =>
      `<span class="tag-chip">${escapeHTML(tag)}<button type="button" class="tag-chip-x" data-i="${i}" title="${escapeHTML(t('project-forms:note.removeTag'))}">${svgIcon('x', 'sm')}</button></span>`
    ).join('');
  };

  const add = () => {
    const v = input.value.trim().replace(/,+$/, '').trim();
    input.value = '';
    if (!v || tags.length >= 20) return;
    if (tags.some(tag => tag.toLowerCase() === v.toLowerCase())) return;
    tags.push(v.slice(0, 32));
    render();
  };

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(); }
    else if (e.key === 'Backspace' && !input.value && tags.length) { tags.pop(); render(); }
  });
  input.addEventListener('blur', add);

  chipsEl.addEventListener('click', (e) => {
    const b = e.target.closest('.tag-chip-x');
    if (b) { tags.splice(parseInt(b.dataset.i, 10), 1); render(); }
  });
  if (editor) editor.addEventListener('click', () => input.focus());

  render();
}

// ============= ЧЕКЛИСТ (создание + редактирование) =============
export async function openAddChecklistModal(projectId, onSuccess, editItem = null, presetCategoryId = null) {
  const isEdit = !!editItem;
  const title = isEdit ? t('project-forms:task.editTitle') : t('project-forms:task.createTitle');

  let project = null;
  try { const d = await api.getProject(projectId); project = d.project; } catch (e) {}

  const prioritiesHTML = CONFIG.PRIORITIES.map(p =>
    `<option value="${p}" ${(editItem?.priority || 'p3') === p ? 'selected' : ''}>${escapeHTML(priorityLabel(p))}</option>`
  ).join('');

  const categories = (project && project.checklistCategories) || [];
  const currentCategoryId = editItem && editItem.category_id != null
    ? String(editItem.category_id)
    : (presetCategoryId != null ? String(presetCategoryId) : '');
  const categoriesHTML = categories.map(c =>
    `<option value="${c.id}" ${currentCategoryId === String(c.id) ? 'selected' : ''}>${escapeHTML(c.name)}</option>`
  ).join('');

  const body = `
    <div class="form-group">
      <span class="form-label">${escapeHTML(t('project-forms:task.text'))}</span>
      <input class="form-input" id="chkText"
             placeholder="${escapeHTML(t('project-forms:task.textPlaceholder'))}" value="${escapeHTML(editItem?.text || '')}">
    </div>
    <div class="form-group">
      <span class="form-label">${escapeHTML(t('project-forms:task.folder'))}</span>
      <select class="form-select" id="chkCategory">
        <option value="">${escapeHTML(t('project-forms:task.noFolder'))}</option>
        ${categoriesHTML}
      </select>
    </div>
    <div class="form-group">
      <span class="form-label">${escapeHTML(t('project-forms:task.priority'))}</span>
      <select class="form-select" id="chkPriority">${prioritiesHTML}</select>
    </div>
    ${attachmentsFieldHTML('chkAtt')}
    <div class="form-row">
      <button class="btn btn-secondary modal-close-x">${escapeHTML(t('common:actions.cancel'))}</button>
      <button class="btn btn-primary" id="modalSaveBtn">${escapeHTML(isEdit ? t('project-forms:actions.save') : t('project-forms:actions.add'))}</button>
    </div>
  `;

  const overlay = openModal(escapeHTML(title), body, async (ov) => {
    const textVal = ov.querySelector('#chkText').value.trim();
    if (!textVal) {
      showToast(t('project-forms:task.validation.empty'), true);
      return false;
    }

    const attachments = getAttachments(ov);
    const categoryId = ov.querySelector('#chkCategory').value || null;
    const payload = {
      text: textVal,
      priority: ov.querySelector('#chkPriority').value,
      attachments,
      category_id: categoryId
    };
    try {
      if (isEdit) {
        await api.updateChecklistItem(projectId, editItem.id, payload);
        showToast(t('project-forms:task.toast.updated'));
      } else {
        await api.addChecklistItem(projectId, payload);
        showToast(t('project-forms:task.toast.added'));
      }
      if (onSuccess) await onSuccess();
      return true;
    } catch (err) {
      showToast(getErrorMessage(err, t, t('common:actions.error')), true);
      return false;
    }
  });
  bindAttachments(overlay, project, (editItem && editItem.attachments) || [], 'chkAtt');

  // При создании задачи курсор сразу в поле «Задача» — это первое, что
  // заполняют, остальное (папка, приоритет) можно оставить по умолчанию.
  if (!isEdit) {
    const taskInput = overlay.querySelector('#chkText');
    if (taskInput) {
      setTimeout(() => { if (taskInput.isConnected) taskInput.focus(); }, 50);
    }
  }
}

// ============= КАТЕГОРИЯ ЧЕКЛИСТА =============
const CHECKLIST_CATEGORY_COLORS = ['#2f6df6', '#7a45d6', '#1a9e57', '#c9770a', '#db3b34', '#40c8e0', '#d99a00', '#8b93a1'];

export function openChecklistCategoryModal(projectId, onSuccess, editCategory = null) {
  const isEdit = !!editCategory;
  let selectedColor = (editCategory && editCategory.color) || CHECKLIST_CATEGORY_COLORS[0];

  const body = `
    <div class="form-group">
      <span class="form-label">${escapeHTML(t('project-forms:category.name'))}</span>
      <input class="form-input" id="chkCategoryName" maxlength="40"
             placeholder="${escapeHTML(t('project-forms:category.namePlaceholder'))}" value="${escapeHTML(editCategory?.name || '')}">
    </div>
    <div class="form-group">
      <span class="form-label">${escapeHTML(t('common:projectForm.color'))}</span>
      <div class="checklist-color-picker" id="chkCategoryColor">
        ${CHECKLIST_CATEGORY_COLORS.map(c =>
          `<button type="button" class="checklist-color-swatch ${c === selectedColor ? 'active' : ''}" data-color="${c}" style="--swatch-color:${c}" title="${c}"></button>`
        ).join('')}
      </div>
    </div>
    <div class="form-row">
      <button class="btn btn-secondary modal-close-x">${escapeHTML(t('common:actions.cancel'))}</button>
      <button class="btn btn-primary" id="modalSaveBtn">${escapeHTML(isEdit ? t('project-forms:actions.save') : t('common:actions.create'))}</button>
    </div>
  `;

  const overlay = openModal(escapeHTML(isEdit ? t('project-forms:category.editTitle') : t('project-forms:category.createTitle')), body, async (ov) => {
    const name = ov.querySelector('#chkCategoryName').value.trim();
    if (!name) {
      showToast(t('project-forms:category.validation.empty'), true);
      return false;
    }

    try {
      if (isEdit) {
        await api.updateChecklistCategory(projectId, editCategory.id, { name, color: selectedColor });
        showToast(t('project-forms:category.toast.updated'));
      } else {
        await api.addChecklistCategory(projectId, { name, color: selectedColor });
        showToast(t('project-forms:category.toast.created'));
      }
      if (onSuccess) await onSuccess();
      return true;
    } catch (err) {
      showToast(getErrorMessage(err, t, t('common:actions.error')), true);
      return false;
    }
  });

  const picker = overlay.querySelector('#chkCategoryColor');
  if (picker) {
    picker.addEventListener('click', (e) => {
      const swatch = e.target.closest('.checklist-color-swatch');
      if (!swatch) return;
      selectedColor = swatch.dataset.color;
      picker.querySelectorAll('.checklist-color-swatch').forEach(el => {
        el.classList.toggle('active', el === swatch);
      });
    });
  }
}

// ============= ПОДЗАДАЧА =============
export function openAddSubtaskModal(projectId, itemId, onSuccess, editSubtask = null) {
  const isEdit = !!editSubtask;
  const val = isEdit ? escapeHTML(editSubtask.text || '') : '';

  const body = `
    <div class="form-group">
      <span class="form-label">${escapeHTML(t('project-forms:subtask.label'))}</span>
      <input class="form-input" id="subText" maxlength="150" placeholder="${escapeHTML(t('project-forms:subtask.placeholder'))}" value="${val}">
    </div>
    <div class="form-row">
      <button class="btn btn-secondary modal-close-x">${escapeHTML(t('common:actions.cancel'))}</button>
      <button class="btn btn-primary" id="modalSaveBtn">${escapeHTML(isEdit ? t('project-forms:actions.save') : t('project-forms:actions.add'))}</button>
    </div>
  `;

  openModal(escapeHTML(isEdit ? t('project-forms:subtask.editTitle') : t('project-forms:subtask.createTitle')), body, async (overlay) => {
    const text = overlay.querySelector('#subText').value.trim();
    if (!text) {
      showToast(t('project-forms:subtask.validation.empty'), true);
      return false;
    }

    try {
      if (isEdit) {
        await api.updateSubtask(projectId, itemId, editSubtask.id, { text });
        showToast(t('project-forms:subtask.toast.updated'));
      } else {
        await api.addSubtask(projectId, itemId, { text });
        showToast(t('project-forms:subtask.toast.added'));
      }
      if (onSuccess) await onSuccess();
      return true;
    } catch (err) {
      showToast(getErrorMessage(err, t, t('common:actions.error')), true);
      return false;
    }
  });
}

// ============= ВЕХА =============
export function openAddMilestoneModal(projectId, onSuccess, editMilestone = null) {
  const isEdit = !!editMilestone;
  const titleValue = isEdit ? escapeHTML(editMilestone.title || '') : '';
  const dateValue = isEdit ? (editMilestone.date || '') : '';
  const descValue = isEdit ? escapeHTML(editMilestone.description || '') : '';

  const body = `
    <div class="form-group">
      <span class="form-label">${escapeHTML(t('project-forms:milestone.titleLabel'))}</span>
      <input class="form-input" id="msTitle" maxlength="100" placeholder="${escapeHTML(t('project-forms:milestone.titlePlaceholder'))}" value="${titleValue}">
    </div>
    <div class="form-group">
      <span class="form-label">${escapeHTML(t('project-forms:milestone.date'))}</span>
      <input class="form-input" type="date" id="msDate" value="${dateValue}">
    </div>
    <div class="form-group">
      <span class="form-label">${escapeHTML(t('project-forms:milestone.description'))}</span>
      <textarea class="form-textarea" id="msDesc" maxlength="200" style="min-height:60px" placeholder="${escapeHTML(t('project-forms:milestone.descriptionPlaceholder'))}">${descValue}</textarea>
    </div>
    <div class="form-row">
      <button class="btn btn-secondary modal-close-x">${escapeHTML(t('common:actions.cancel'))}</button>
      <button class="btn btn-primary" id="modalSaveBtn">${escapeHTML(isEdit ? t('project-forms:actions.save') : t('project-forms:actions.add'))}</button>
    </div>
  `;

  openModal(escapeHTML(isEdit ? t('project-forms:milestone.editTitle') : t('project-forms:milestone.createTitle')), body, async (overlay) => {
    const titleVal = overlay.querySelector('#msTitle').value.trim();
    if (!titleVal) {
      showToast(t('project-forms:milestone.validation.empty'), true);
      return false;
    }

    try {
      const payload = {
        title: titleVal,
        date: overlay.querySelector('#msDate').value || null,
        description: overlay.querySelector('#msDesc').value.trim()
      };
      if (isEdit) {
        await api.updateMilestone(projectId, editMilestone.id, payload);
        showToast(t('project-forms:milestone.toast.updated'));
      } else {
        await api.addMilestone(projectId, payload);
        showToast(t('project-forms:milestone.toast.added'));
      }
      if (onSuccess) await onSuccess();
      return true;
    } catch (err) {
      showToast(getErrorMessage(err, t, t('common:actions.error')), true);
      return false;
    }
  });
}

// ============= ВЕРСИЯ =============
export async function openAddVersionModal(projectId, onSuccess, editVersion = null) {
  const isEdit = !!editVersion;
  const numVal = isEdit ? escapeHTML(editVersion.number || '') : '1.0.0';
  const rawVersionDescription = isEdit ? (editVersion.description || '') : '';
  const versionDescriptionDisplay = builtinDisplay(rawVersionDescription, '');
  const descVal = escapeHTML(versionDescriptionDisplay);

  let project = null;
  try { const d = await api.getProject(projectId); project = d.project; } catch (e) {}

  const refsHTML = refsFieldHTML('verRefs', project, {
    note_ids: (editVersion && editVersion.note_ids) || [],
    checklist_ids: (editVersion && editVersion.checklist_ids) || []
  });

  const body = `
    <div class="form-group">
      <span class="form-label">${escapeHTML(t('project-forms:version.number'))}</span>
      <input class="form-input" id="verNumber" placeholder="1.0.0" value="${numVal}">
    </div>
    <div class="form-group">
      <span class="form-label">${escapeHTML(t('project-forms:version.type'))}</span>
      <div style="display:flex;gap:8px">
        <button class="btn btn-sm btn-secondary" type="button" onclick="document.getElementById('verNumber').value='2.0.0'">${escapeHTML(t('project-forms:version.major'))}</button>
        <button class="btn btn-sm btn-secondary" type="button" onclick="document.getElementById('verNumber').value='1.1.0'">${escapeHTML(t('project-forms:version.minor'))}</button>
        <button class="btn btn-sm btn-secondary" type="button" onclick="document.getElementById('verNumber').value='1.0.1'">${escapeHTML(t('project-forms:version.patch'))}</button>
      </div>
    </div>
    <div class="form-group">
      <span class="form-label">${escapeHTML(t('project-forms:version.description'))}</span>
      <textarea class="form-textarea" id="verDesc" maxlength="300" style="min-height:70px" placeholder="${escapeHTML(t('project-forms:version.descriptionPlaceholder'))}">${descVal}</textarea>
    </div>
    ${refsHTML}
    <div class="form-row">
      <button class="btn btn-secondary modal-close-x">${escapeHTML(t('common:actions.cancel'))}</button>
      <button class="btn btn-primary" id="modalSaveBtn">${escapeHTML(isEdit ? t('project-forms:actions.save') : t('project-forms:actions.add'))}</button>
    </div>
  `;

  const overlay = openModal(escapeHTML(isEdit ? t('project-forms:version.editTitle') : t('project-forms:version.createTitle')), body, async (ov) => {
    const number = ov.querySelector('#verNumber').value.trim();
    if (!/^\d+\.\d+\.\d+$/.test(number)) {
      showToast(t('project-forms:version.validation.format'), true);
      return false;
    }

    const refs = readRefs(ov, 'verRefs');
    try {
      const descValue = ov.querySelector('#verDesc').value.trim();
      const keepBuiltin = isEdit && rawVersionDescription.indexOf('builtin:') === 0 &&
        descValue === versionDescriptionDisplay.trim();
      const payload = {
        number,
        description: keepBuiltin ? rawVersionDescription : descValue,
        note_ids: refs.note_ids,
        checklist_ids: refs.checklist_ids
      };
      if (isEdit) {
        await api.updateVersion(projectId, editVersion.id, payload);
        showToast(t('project-forms:version.toast.updated'));
      } else {
        await api.addVersion(projectId, payload);
        showToast(t('project-forms:version.toast.added'));
      }
      if (onSuccess) await onSuccess();
      return true;
    } catch (err) {
      showToast(getErrorMessage(err, t, t('common:actions.error')), true);
      return false;
    }
  });

  bindRefsPicker(overlay, 'verRefs');
}

// ============= КОММЕНТАРИЙ =============
export function openAddCommentModal(projectId, onSuccess, editComment = null) {
  const isEdit = !!editComment;
  const rawCommentAuthor = isEdit ? (editComment.author || '') : '';
  const commentAuthorDisplay = builtinDisplay(rawCommentAuthor, '');
  const body = `
    <div class="form-group">
      <span class="form-label">${escapeHTML(t('project-forms:comment.author'))}</span>
      <input class="form-input" id="cmAuthor" maxlength="50" placeholder="${escapeHTML(t('project-forms:comment.authorPlaceholder'))}" value="${escapeHTML(commentAuthorDisplay)}">
    </div>
    <div class="form-group">
      <span class="form-label">${escapeHTML(t('project-forms:comment.text'))}</span>
      <textarea class="form-textarea" id="cmText" maxlength="1000" style="min-height:80px" placeholder="${escapeHTML(t('project-forms:comment.textPlaceholder'))}">${escapeHTML(editComment?.text || '')}</textarea>
    </div>
    <div class="form-row">
      <button class="btn btn-secondary modal-close-x">${escapeHTML(t('common:actions.cancel'))}</button>
      <button class="btn btn-primary" id="modalSaveBtn">${escapeHTML(isEdit ? t('project-forms:actions.save') : t('project-forms:actions.add'))}</button>
    </div>
  `;

  openModal(escapeHTML(isEdit ? t('project-forms:comment.editTitle') : t('project-forms:comment.createTitle')), body, async (overlay) => {
    const text = overlay.querySelector('#cmText').value.trim();
    if (!text) {
      showToast(t('project-forms:comment.validation.empty'), true);
      return false;
    }

    try {
      const authorValue = overlay.querySelector('#cmAuthor').value.trim();
      const keepBuiltinAuthor = isEdit && rawCommentAuthor.indexOf('builtin:') === 0 &&
        authorValue === commentAuthorDisplay.trim();
      const payload = {
        author: keepBuiltinAuthor
          ? rawCommentAuthor
          : (authorValue || 'builtin:comment.authorAnonymous'),
        text
      };
      if (isEdit) {
        await api.updateComment(projectId, editComment.id, payload);
        showToast(t('project-forms:comment.toast.updated'));
      } else {
        await api.addComment(projectId, payload);
        showToast(t('project-forms:comment.toast.added'));
      }
      if (onSuccess) await onSuccess();
      return true;
    } catch (err) {
      showToast(getErrorMessage(err, t, t('common:actions.error')), true);
      return false;
    }
  });
}

// ============= СОБЫТИЕ КАЛЕНДАРЯ (веха / дедлайн / старт) =============
function fmtDay(s) {
  const value = String(s).slice(0, 10);
  return format.formatDateOnly(value, { day: 'numeric', month: 'short', fallback: s });
}

export function openCalendarEventModal(opts) {
  opts = opts || {};
  const projects = (store.projects || []).filter(p => !p.deleted_at && p.status !== 'archive');
  const dateKey = opts.dateKey || new Date().toISOString().slice(0, 10);
  const types = [['milestone', t('project-forms:event.typeMilestone')], ['deadline', t('project-forms:event.typeDeadline')]];
  const projOptions = projects.map(p => `<option value="${p.id}">${escapeHTML(p.name)}</option>`).join('');

  const body = `
    <div class="form-group">
      <span class="form-label">${escapeHTML(t('project-forms:event.type'))}</span>
      <div class="segmented" id="ceType">
        ${types.map((type, i) => `<button type="button" class="seg${i === 0 ? ' active' : ''}" data-type="${type[0]}">${escapeHTML(type[1])}</button>`).join('')}
      </div>
    </div>
    <div class="form-group">
      <span class="form-label">${escapeHTML(t('project-forms:event.project'))}</span>
      <select class="form-input" id="ceProject">${projOptions}</select>
    </div>
    <div class="form-group" id="ceTitleGroup">
      <span class="form-label">${escapeHTML(t('project-forms:milestone.titleLabel'))}</span>
      <input class="form-input" id="ceTitle" maxlength="100" placeholder="${escapeHTML(t('project-forms:milestone.titlePlaceholder'))}">
    </div>
    <div class="form-group">
      <span class="form-label">${escapeHTML(t('project-forms:milestone.date'))}</span>
      <input class="form-input" type="date" id="ceDate" value="${dateKey}">
    </div>
    <div class="form-group" id="ceDescGroup">
      <span class="form-label">${escapeHTML(t('project-forms:milestone.description'))}</span>
      <textarea class="form-textarea" id="ceDesc" maxlength="200" style="min-height:60px" placeholder="${escapeHTML(t('project-forms:milestone.descriptionPlaceholder'))}"></textarea>
    </div>
    <div class="form-row">
      <button class="btn btn-secondary modal-close-x">${escapeHTML(t('common:actions.cancel'))}</button>
      <button class="btn btn-primary" id="modalSaveBtn">${escapeHTML(t('project-forms:actions.add'))}</button>
    </div>
  `;

  let type = 'milestone';

  const overlay = openModal(escapeHTML(t('project-forms:event.title')), body, async (el) => {
    const projectId = el.querySelector('#ceProject').value;
    const date = el.querySelector('#ceDate').value || null;
    if (!date) { showToast(t('project-forms:event.validation.noDate'), true); return false; }

    try {
      if (type === 'milestone') {
        const titleVal = el.querySelector('#ceTitle').value.trim();
        if (!titleVal) { showToast(t('project-forms:milestone.validation.empty'), true); return false; }
        await api.addMilestone(projectId, {
          title: titleVal, date,
          description: el.querySelector('#ceDesc').value.trim()
        });
        showToast(t('project-forms:milestone.toast.added'));
      } else {
        await api.updateProject(projectId, { deadline: date });
        showToast(t('project-forms:event.toast.deadlineMoved', { date: fmtDay(date) }));
      }
      if (opts.onSuccess) await opts.onSuccess(date);
      return true;
    } catch (err) {
      showToast(getErrorMessage(err, t, t('common:actions.error')), true);
      return false;
    }
  });

  const seg = overlay.querySelector('#ceType');
  const titleGroup = overlay.querySelector('#ceTitleGroup');
  const descGroup = overlay.querySelector('#ceDescGroup');
  const applyType = () => {
    seg.querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.type === type));
    const isMs = type === 'milestone';
    titleGroup.style.display = isMs ? '' : 'none';
    descGroup.style.display = isMs ? '' : 'none';
  };
  seg.addEventListener('click', e => {
    const b = e.target.closest('button[data-type]');
    if (!b) return;
    type = b.dataset.type;
    applyType();
  });
  applyType();
}

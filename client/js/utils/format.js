function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function queryRegex(query) {
  const words = String(query || '').split(/\s+/).filter(Boolean).map(escapeRegExp);
  if (!words.length) return null;
  return new RegExp(`(${words.join('|')})`, 'gi');
}

export function highlightText(text, query) {
  const raw = String(text == null ? '' : text);
  const regex = queryRegex(query);
  if (!regex) return escapeHTML(raw);
  // Подсвечиваем исходный текст и экранируем куски отдельно, чтобы запрос
  // вроде «amp» не попадал внутрь HTML-сущности &amp;.
  let out = '';
  let last = 0;
  let match;
  while ((match = regex.exec(raw)) !== null) {
    if (match[0].length === 0) { regex.lastIndex++; continue; }
    if (match.index > last) out += escapeHTML(raw.slice(last, match.index));
    out += '<span class="search-highlight">' + escapeHTML(match[0]) + '</span>';
    last = match.index + match[0].length;
  }
  if (last < raw.length) out += escapeHTML(raw.slice(last));
  return out;
}

// Убирает подсветку, добавленную highlightSearchInElement / highlightText.
export function clearSearchHighlights(root) {
  if (!root || !root.querySelectorAll) return;
  root.querySelectorAll('span.search-highlight').forEach(el => {
    const parent = el.parentNode;
    if (!parent) return;
    parent.replaceChild(document.createTextNode(el.textContent || ''), el);
    parent.normalize();
  });
}

// Подсвечивает совпадения в текстовых узлах уже отрендеренного HTML
// (нужно для заметок/чеклиста, где текст содержит разметку).
export function highlightSearchInElement(root, query) {
  if (!root) return;
  clearSearchHighlights(root);
  const regex = queryRegex(query);
  if (!regex) return;

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (parent.closest('button, input, textarea, select, svg, script, style')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }
  });

  const nodes = [];
  let node;
  while ((node = walker.nextNode())) nodes.push(node);

  nodes.forEach(textNode => {
    const text = textNode.nodeValue;
    regex.lastIndex = 0;
    if (!regex.test(text)) return;
    regex.lastIndex = 0;

    const frag = document.createDocumentFragment();
    let last = 0;
    let match;
    while ((match = regex.exec(text)) !== null) {
      if (match.index > last) frag.appendChild(document.createTextNode(text.slice(last, match.index)));
      const span = document.createElement('span');
      span.className = 'search-highlight';
      span.textContent = match[0];
      frag.appendChild(span);
      last = match.index + match[0].length;
      if (match[0].length === 0) regex.lastIndex++;
    }
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    if (textNode.parentNode) textNode.parentNode.replaceChild(frag, textNode);
  });
}

export function renderMarkdown(text) {
  if (!text) return '';
  let h = escapeHTML(text);
  const stash = [];

  // Прячем код и готовые ссылки, чтобы не форматировать и не линковать их повторно.
  function keep(html) {
    stash.push(html);
    return '\u0000' + (stash.length - 1) + '\u0000';
  }

  h = h.replace(/```(\w*)\n([\s\S]*?)```/g, function(match, lang, code) {
    return keep('<pre><code class="language-' + lang + '">' + code + '</code></pre>');
  });
  h = h.replace(/`([^`]+)`/g, function(match, code) {
    return keep('<code>' + code + '</code>');
  });
  h = h.replace(/\[([^\]]+)\]\(([^\s()]+)\)/g, function(match, label, url) {
    if (!/^(https?:\/\/|mailto:)/i.test(url)) return match;
    const safe = url.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return keep('<a href="' + safe + '" target="_blank" rel="noopener noreferrer">' + label + '</a>');
  });

  // Голые ссылки в тексте тоже делаем кликабельными.
  h = linkifyHTML(h);

  // Inline-разметку обрабатываем до заголовков, чтобы форматирование внутри
  // заголовка (например, «## **Важно**») тоже отображалось.
  h = h.replace(/~~(.+?)~~/g, '<del>$1</del>');
  h = h.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  h = h.replace(/\*(.+?)\*/g, '<em>$1</em>');
  h = h.replace(/^##\s+(.+)$/gm, '<div class="md-h">$1</div>');

  return h.replace(/\u0000(\d+)\u0000/g, function(match, index) {
    const html = stash[Number(index)];
    return html == null ? '' : html;
  });
}

import { escapeHTML } from './dom.js';
import { linkifyHTML } from './links.js';
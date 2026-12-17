import store from '../store.js';
import CONFIG from '../config.js';
import auth from '../auth.js';
import api from '../api.js';
import { svgIcon, escapeHTML } from '../utils/dom.js';
import { t, format } from '../i18n/runtime.mjs';

function escapeAttr(value) {
  return escapeHTML(value).replace(/"/g, '&quot;');
}

const STATUS_ORDER = ['active', 'paused', 'done', 'archive'];
const STATUS_COLORS = {
  active: 'var(--accent)',
  paused: 'var(--orange)',
  done: 'var(--green)',
  archive: 'var(--text-tertiary)'
};
const STATUS_KEYS = {
  active: 'dashboard:status.active',
  paused: 'dashboard:status.paused',
  done: 'dashboard:status.done',
  archive: 'dashboard:status.archive'
};

function statusLabel(status) {
  var key = STATUS_KEYS[status];
  return key ? t(key) : '';
}

// Иконка и ключ подписи для типов событий ленты активности
const ACTIVITY_MAP = {
  created: { icon: 'folder', cls: '', labelKey: 'dashboard:activity.type.created' },
  edited: { icon: 'edit', cls: '', labelKey: 'dashboard:activity.type.edited' },
  folder_set: { icon: 'folder-open', cls: '', labelKey: 'dashboard:activity.type.folder_set' },
  trashed: { icon: 'trash', cls: 'red', labelKey: 'dashboard:activity.type.trashed' },
  restored: { icon: 'refresh', cls: 'green', labelKey: 'dashboard:activity.type.restored' },
  archived: { icon: 'archive', cls: '', labelKey: 'dashboard:activity.type.archived' },
  unarchived: { icon: 'undo', cls: 'green', labelKey: 'dashboard:activity.type.unarchived' },
  deleted_permanent: { icon: 'trash', cls: 'red', labelKey: 'dashboard:activity.type.deleted_permanent' },
  note_add: { icon: 'note', cls: 'green', labelKey: 'dashboard:activity.type.note_add' },
  note_edit: { icon: 'note', cls: '', labelKey: 'dashboard:activity.type.note_edit' },
  note_delete: { icon: 'trash', cls: 'red', labelKey: 'dashboard:activity.type.note_delete' },
  version_add: { icon: 'git-branch', cls: '', labelKey: 'dashboard:activity.type.version_add' },
  checklist_add: { icon: 'check', cls: '', labelKey: 'dashboard:activity.type.checklist_add' },
  checklist_toggle: { icon: 'check', cls: 'green', labelKey: 'dashboard:activity.type.checklist_toggle' },
  checklist_delete: { icon: 'trash', cls: 'red', labelKey: 'dashboard:activity.type.checklist_delete' },
  category_add: { icon: 'folder', cls: 'green', labelKey: 'dashboard:activity.type.category_add' },
  category_edit: { icon: 'folder', cls: '', labelKey: 'dashboard:activity.type.category_edit' },
  category_delete: { icon: 'trash', cls: 'red', labelKey: 'dashboard:activity.type.category_delete' },
  milestone_add: { icon: 'flag', cls: 'orange', labelKey: 'dashboard:activity.type.milestone_add' },
  comment_add: { icon: 'message-square', cls: '', labelKey: 'dashboard:activity.type.comment_add' },
  photos_add: { icon: 'image', cls: 'purple', labelKey: 'dashboard:activity.type.photos_add' },
  photo_delete: { icon: 'trash', cls: 'red', labelKey: 'dashboard:activity.type.photo_delete' },
  files_add: { icon: 'file', cls: 'purple', labelKey: 'dashboard:activity.type.files_add' },
  file_delete: { icon: 'trash', cls: 'red', labelKey: 'dashboard:activity.type.file_delete' },
  script_add: { icon: 'terminal', cls: '', labelKey: 'dashboard:activity.type.script_add' },
  script_edit: { icon: 'terminal', cls: '', labelKey: 'dashboard:activity.type.script_edit' },
  script_delete: { icon: 'trash', cls: 'red', labelKey: 'dashboard:activity.type.script_delete' },
  script_run: { icon: 'play', cls: 'green', labelKey: 'dashboard:activity.type.script_run' },
  script_stop: { icon: 'stop', cls: 'orange', labelKey: 'dashboard:activity.type.script_stop' },
  script_autostart: { icon: 'terminal', cls: 'green', labelKey: 'dashboard:activity.type.script_autostart' },
  import: { icon: 'upload', cls: '', labelKey: 'dashboard:activity.type.import' }
};

function startOfDay(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

function parseDate(str) {
  if (!str) return null;
  const s = String(str);
  let d;
  if (s.indexOf('T') !== -1 || s.indexOf('Z') !== -1) {
    d = new Date(s);
  } else if (s.length === 10) {
    d = new Date(s + 'T00:00:00');
  } else {
    d = new Date(s.replace(' ', 'T') + 'Z');
  }
  return isNaN(d.getTime()) ? null : d;
}

function normalizeTimestamp(value) {
  if (typeof value !== 'string') return value;
  const text = value.trim();
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(text)) {
    return text.replace(/\s+/, 'T') + 'Z';
  }
  return value;
}

function resolveNow(value) {
  if (value === undefined || value === null) return new Date();
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  return isNaN(date.getTime()) ? new Date() : date;
}

function formatStorage(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) {
    return t('dashboard:storage.bytes', {
      size: format.formatNumber(n, { maximumFractionDigits: 0, fallback: '0' })
    });
  }
  if (n < 1048576) {
    return t('dashboard:storage.kb', {
      size: format.formatNumber(n / 1024, {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
        fallback: '0.0'
      })
    });
  }
  if (n < 1073741824) {
    return t('dashboard:storage.mb', {
      size: format.formatNumber(n / 1048576, {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
        fallback: '0.0'
      })
    });
  }
  return t('dashboard:storage.gb', {
    size: format.formatNumber(n / 1073741824, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
      fallback: '0.00'
    })
  });
}

function formatNumber(value, options) {
  return format.formatNumber(value, options);
}

function formatPercent(ratio) {
  return format.formatPercent(ratio, { maximumFractionDigits: 0, fallback: '0%' });
}

function monthShortLabel(date) {
  try {
    return new Intl.DateTimeFormat(format.locale, { month: 'short' }).format(date);
  } catch (error) {
    return format.formatDateOnly(date, { month: 'short', fallback: '' });
  }
}

export async function renderDashboard(options) {
  const now = resolveNow(options && options.now);
  const allProjects = store.projects.filter(p => !p.deleted_at);
  const projects = allProjects.filter(p => p.status !== 'archive');
  const total = projects.length;

  let stats = null;
  let activity = [];
  try {
    const [s, a] = await Promise.all([
      auth.getStats(),
      api.getRecentActivity(20)
    ]);
    stats = s;
    activity = (a && a.activity) || [];
  } catch (e) {
    // статистика не критична — дашборд отрисуется без неё
  }

  const username = (auth.user && auth.user.username) || t('dashboard:userFallback');
  const greetingLine = t('dashboard:greetingLine', {
    greeting: greeting(now),
    username: username,
    date: todayLabel(now)
  });

  const header = `
    <button class="detail-back" id="btnBackToList">
      ${svgIcon('chevron-left', 'sm')} ${escapeHTML(t('dashboard:page.back'))}
    </button>
    <div class="dash-head">
      <div>
        <div class="dash-title">${escapeHTML(t('dashboard:page.title'))}</div>
        <div class="dash-sub">${escapeHTML(greetingLine)}</div>
      </div>
      <button class="btn btn-sm btn-secondary" id="btnDashRefresh">
        ${svgIcon('refresh', 'sm')} ${escapeHTML(t('dashboard:page.refresh'))}
      </button>
    </div>
  `;

  const body = total === 0
    ? (allProjects.length ? renderAllArchived() : renderEmpty())
    : renderBody(projects, stats, activity, allProjects, now);

  setTimeout(() => bindDashboardEvents(), 0);

  return header + body;
}

function greeting(now) {
  const h = now.getHours();
  if (h < 6) return t('dashboard:greeting.night');
  if (h < 12) return t('dashboard:greeting.morning');
  if (h < 18) return t('dashboard:greeting.day');
  return t('dashboard:greeting.evening');
}

function todayLabel(now) {
  return format.formatDateOnly(now, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    fallback: ''
  });
}

function renderEmpty() {
  return `
    <div class="dash-empty">
      ${svgIcon('folder', 'xl')}
      <div class="dash-empty-title">${escapeHTML(t('dashboard:empty.title'))}</div>
      <div class="dash-empty-sub">${escapeHTML(t('dashboard:empty.subtitle'))}</div>
      <button class="btn btn-primary" id="btnQuickCreate">
        ${svgIcon('plus', 'sm')} ${escapeHTML(t('dashboard:actions.createProject'))}
      </button>
    </div>
  `;
}

function renderAllArchived() {
  return `
    <div class="dash-empty">
      ${svgIcon('archive', 'xl')}
      <div class="dash-empty-title">${escapeHTML(t('dashboard:empty.allArchived.title'))}</div>
      <div class="dash-empty-sub">${escapeHTML(t('dashboard:empty.allArchived.subtitle'))}</div>
      <div class="dash-empty-actions">
        <button class="btn btn-primary" id="btnQuickCreate">
          ${svgIcon('plus', 'sm')} ${escapeHTML(t('dashboard:actions.createProject'))}
        </button>
        <button class="btn btn-secondary" id="btnQuickArchive">
          ${svgIcon('archive', 'sm')} ${escapeHTML(t('dashboard:empty.allArchived.openArchive'))}
        </button>
      </div>
    </div>
  `;
}

function renderBody(projects, stats, activity, allProjects, now) {
  const all = Array.isArray(allProjects) ? allProjects : projects;
  const total = projects.length;
  const activeCount = projects.filter(p => p.status === 'active').length;
  const doneCount = projects.filter(p => p.status === 'done').length;

  const today = startOfDay(now);
  const overdueCount = projects.filter(p => {
    if (!p.deadline || p.status === 'done' || p.status === 'archive') return false;
    const d = parseDate(p.deadline);
    return d && startOfDay(d) < today;
  }).length;

  const tasksTotal = (stats && stats.checklist) || 0;
  const tasksDone = (stats && stats.checklistDone) || 0;
  const tasksPct = tasksTotal ? Math.round(tasksDone / tasksTotal * 100) : 0;
  const photosTotal = (stats && stats.photos) || 0;
  const filesTotal = (stats && stats.files) || 0;
  const storageBytes = (stats && stats.storageBytes) || 0;
  const filesSummary = escapeHTML(t('dashboard:stats.filesSummary', {
    photos: photosTotal,
    files: filesTotal
  }));

  const tasksCard = stats
    ? `<div class="stat-value">${escapeHTML(formatNumber(tasksDone))}<span class="stat-dim">/${escapeHTML(formatNumber(tasksTotal))}</span></div>
       <div class="stat-sub">${escapeHTML(t('dashboard:stats.tasksPercent', {
         percent: formatPercent(tasksTotal ? tasksDone / tasksTotal : 0)
       }))}</div>
       <div class="mini-bar"><div class="mini-bar-fill" style="width:${tasksPct}%;background:var(--green)"></div></div>`
    : `<div class="stat-value">—</div><div class="stat-sub">${escapeHTML(t('dashboard:stats.noData'))}</div>`;

  const storageBody = storageBytes > 0
    ? `<div class="dash-storage-value">${escapeHTML(formatStorage(storageBytes))}</div>
       <div class="dash-storage-sub">${filesSummary}</div>
       ${storageStack(photosTotal, filesTotal)}`
    : `<div class="dash-hint" style="margin-top:10px">${escapeHTML(t('dashboard:stats.storageHint'))}</div>`;

  const legend = STATUS_ORDER.map(s => {
    const count = all.filter(p => p.status === s).length;
    const pct = all.length ? count / all.length : 0;
    const label = statusLabel(s);
    return `
      <button class="dash-legend-row" data-status="${s}" title="${escapeAttr(t('dashboard:legend.showStatus', { status: label }))}">
        <span class="dash-legend-dot" style="background:${STATUS_COLORS[s]}"></span>
        <span class="dash-legend-name">${escapeHTML(label)}</span>
        <span class="dash-legend-val">${escapeHTML(formatNumber(count))}</span>
        <span class="dash-legend-pct">${escapeHTML(formatPercent(pct))}</span>
      </button>
    `;
  }).join('');

  const priorityChips = CONFIG.PRIORITIES.map(p => {
    const count = projects.filter(x => x.priority === p).length;
    const priority = p.toUpperCase();
    return `<button class="priority-badge priority-${p} dash-chip" data-priority="${p}" title="${escapeAttr(t('dashboard:priorityFilter.show', { priority }))}">${escapeHTML(priority)} · ${escapeHTML(formatNumber(count))}</button>`;
  }).join('');

  const projectsSummary = t('dashboard:stats.projectsSummary', {
    active: formatNumber(activeCount),
    done: formatNumber(doneCount),
    overdue: formatNumber(overdueCount)
  });

  return `
    <div class="dash-stats">
      <div class="stat-card stat-click" data-goto="list">
        <h3>${escapeHTML(t('dashboard:stats.projectsTitle'))} ${statIcon('folder', 'accent')}</h3>
        <div class="stat-value">${escapeHTML(formatNumber(total))}</div>
        <div class="stat-sub">${escapeHTML(projectsSummary)}</div>
        <div class="mini-bar">
          <div class="mini-bar-fill" style="width:${total ? Math.round(activeCount / total * 100) : 0}%;background:var(--accent)"></div>
        </div>
      </div>

      <div class="stat-card">
        <h3>${escapeHTML(t('dashboard:stats.tasksTitle'))} ${statIcon('check', 'green')}</h3>
        ${tasksCard}
      </div>

      <div class="stat-card">
        <h3>${escapeHTML(t('dashboard:stats.filesTitle'))} ${statIcon('image', 'purple')}</h3>
        <div class="stat-value">${escapeHTML(formatNumber(photosTotal + filesTotal))}</div>
        <div class="stat-sub">${filesSummary}</div>
      </div>

      <div class="stat-card stat-click ${overdueCount ? 'stat-danger' : ''}" data-overdue="1">
        <h3>${escapeHTML(t('dashboard:stats.overdueTitle'))} ${statIcon('alert', 'red')}</h3>
        <div class="stat-value"${overdueCount ? ' style="color:var(--red)"' : ''}>${escapeHTML(formatNumber(overdueCount))}</div>
        <div class="stat-sub">${escapeHTML(t(overdueCount ? 'dashboard:stats.overdueAttention' : 'dashboard:stats.overdueCalm'))}</div>
      </div>
    </div>

    <div class="dash-row">
      <div class="stat-card dash-status-card">
        <h3>${escapeHTML(t('dashboard:stats.byStatus'))}</h3>
        <div class="dash-donut-wrap">
          ${donut(all, all.length)}
          <div class="dash-legend">${legend}</div>
        </div>
        <div class="dash-divider"></div>
        <h3 style="margin-bottom:8px">${escapeHTML(t('dashboard:stats.priorities'))}</h3>
        <div class="dash-chips">${priorityChips}</div>
        <div class="dash-hint">${escapeHTML(t('dashboard:stats.priorityFilterHint'))}</div>
      </div>

      <div class="dash-col">
        <div class="stat-card">
          <h3>${escapeHTML(t('dashboard:quick.title'))}</h3>
          <div class="dash-quick">
            <button class="btn btn-sm btn-primary" id="btnQuickCreate">
              ${svgIcon('plus', 'sm')} ${escapeHTML(t('dashboard:actions.createProject'))}
            </button>
            <button class="btn btn-sm btn-secondary" id="btnQuickKanban">
              ${svgIcon('columns', 'sm')} ${escapeHTML(t('dashboard:quick.openKanban'))}
            </button>
            <button class="btn btn-sm btn-secondary" id="btnQuickCalendar">
              ${svgIcon('calendar', 'sm')} ${escapeHTML(t('dashboard:quick.openCalendar'))}
            </button>
          </div>
        </div>
        <div class="stat-card">
          <h3>${escapeHTML(t('dashboard:stats.storageTitle'))} ${statIcon('drive', 'purple')}</h3>
          ${storageBody}
        </div>
      </div>
    </div>

    <div class="dash-row even">
      ${renderDeadlines(projects, now)}
      ${renderMonths(projects, now)}
    </div>

    ${renderActivity(activity, now)}
  `;
}

function storageStack(photos, files) {
  const total = photos + files;
  if (!total) return '';
  const pct = Math.round(photos / total * 100);
  return `
    <div class="dash-stack">
      <span style="width:${pct}%;background:var(--purple)"></span>
      <span style="width:${100 - pct}%;background:var(--accent)"></span>
    </div>
    <div class="dash-stack-legend">
      <span><i class="dash-legend-dot" style="background:var(--purple)"></i>${escapeHTML(t('dashboard:storage.photos'))} <b>${escapeHTML(formatNumber(photos))}</b></span>
      <span><i class="dash-legend-dot" style="background:var(--accent)"></i>${escapeHTML(t('dashboard:storage.files'))} <b>${escapeHTML(formatNumber(files))}</b></span>
    </div>
  `;
}

function statIcon(name, tone) {
  return `<span class="dash-stat-ic tone-${tone}">${svgIcon(name, 'sm')}</span>`;
}

function donut(projects, total) {
  let gradient = 'var(--surface-3)';
  if (total > 0) {
    const sum = total || 1;
    let acc = 0;
    const stops = [];
    STATUS_ORDER.forEach(s => {
      const count = projects.filter(p => p.status === s).length;
      if (count === 0) return;
      const from = (acc / sum * 100).toFixed(2);
      acc += count;
      const to = (acc / sum * 100).toFixed(2);
      stops.push(`${STATUS_COLORS[s]} ${from}% ${to}%`);
    });
    gradient = `conic-gradient(from -90deg, ${stops.join(', ')})`;
  }
  return `
    <div class="dash-donut" style="background:${gradient}">
      <div class="dash-donut-hole">
        <span class="dash-donut-num">${escapeHTML(formatNumber(total))}</span>
        <span class="dash-donut-cap">${escapeHTML(t('dashboard:donut.projects', { count: total }))}</span>
      </div>
    </div>
  `;
}

function collectDeadlines(projects, now) {
  const today = startOfDay(now);
  const items = [];

  projects.forEach(p => {
    if (p.deadline) {
      const d = parseDate(p.deadline);
      if (d && p.status !== 'done' && p.status !== 'archive') {
        const day = startOfDay(d);
        items.push({
          projectId: p.id,
          projectName: p.name,
          type: 'deadline',
          title: t('dashboard:deadlines.deadline'),
          status: p.status,
          date: day,
          diff: Math.round((day - today) / 86400000)
        });
      }
    }
    if (p.status === 'done' || p.status === 'archive') return;
    (p.milestones || []).forEach(m => {
      if (!m.date) return;
      const d = parseDate(m.date);
      if (!d) return;
      const day = startOfDay(d);
      items.push({
        projectId: p.id,
        projectName: p.name,
        type: 'milestone',
        title: m.title || t('dashboard:deadlines.milestone'),
        status: p.status,
        date: day,
        diff: Math.round((day - today) / 86400000)
      });
    });
  });

  const overdue = items.filter(i => i.diff < 0).sort((a, b) => a.date - b.date);
  const upcoming = items.filter(i => i.diff >= 0 && i.diff <= 14).sort((a, b) => a.date - b.date);
  return { overdue, upcoming };
}

function renderDeadlines(projects, now) {
  const { overdue, upcoming } = collectDeadlines(projects, now);
  const list = overdue.concat(upcoming).slice(0, 20);

  if (list.length === 0) {
    return `
      <div class="stat-card dash-deadline-empty">
        <h3>${escapeHTML(t('dashboard:deadlines.title'))} ${statIcon('clock', 'accent')}</h3>
        <div class="dash-empty-note">${escapeHTML(t('dashboard:deadlines.empty'))}</div>
      </div>
    `;
  }

  const rows = list.map(i => {
    const tone = i.diff < 0 ? 'overdue' : (i.diff <= 3 ? 'soon' : '');
    const icon = i.type === 'milestone' ? 'flag' : (i.diff < 0 ? 'alert' : 'clock');
    let when;
    if (i.diff < 0) when = t('dashboard:deadlines.overdueBy', { days: Math.abs(i.diff) });
    else if (i.diff === 0) when = t('dashboard:deadlines.today');
    else if (i.diff === 1) when = t('dashboard:deadlines.tomorrow');
    else when = t('dashboard:deadlines.inDays', { days: i.diff });
    const status = statusLabel(i.status);
    const metaParts = [];
    if (status) metaParts.push(status);
    metaParts.push(when);
    const dateLabel = format.formatDate(i.date, { day: 'numeric', month: 'short', fallback: '' });
    return `
      <button class="dash-deadline ${tone}" data-project-id="${i.projectId}">
        <span class="dash-deadline-ic">${svgIcon(icon, 'sm')}</span>
        <span class="dash-deadline-body">
          <span class="dash-deadline-name">${escapeHTML(i.projectName)} — ${escapeHTML(i.title)}</span>
          <span class="dash-deadline-meta">${escapeHTML(metaParts.join(' · '))}</span>
        </span>
        <span class="dash-deadline-when">${escapeHTML(dateLabel)}</span>
      </button>
    `;
  }).join('');

  return `
    <div class="stat-card">
      <h3>${escapeHTML(t('dashboard:deadlines.title'))} ${statIcon('clock', 'accent')}</h3>
      <div class="dash-deadline-list">${rows}</div>
    </div>
  `;
}

function renderMonths(projects, now) {
  const buckets = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    buckets.push({ y: d.getFullYear(), m: d.getMonth(), label: monthShortLabel(d), count: 0 });
  }
  projects.forEach(p => {
    const cd = parseDate(p.created_at);
    if (!cd) return;
    buckets.forEach(b => {
      if (cd.getFullYear() === b.y && cd.getMonth() === b.m) b.count++;
    });
  });
  const max = Math.max(1, ...buckets.map(b => b.count));

  const bars = buckets.map(b => {
    const h = b.count ? Math.max(6, Math.round(b.count / max * 100)) : 0;
    const countLabel = formatNumber(b.count);
    const title = t('dashboard:months.barTitle', { month: b.label, count: countLabel });
    return `
      <div class="dash-bar-col" title="${escapeAttr(title)}">
        <span class="dash-bar-count">${escapeHTML(countLabel)}</span>
        <div class="dash-bar-shape" style="height:${h}%"></div>
        <span class="dash-bar-label">${escapeHTML(b.label)}</span>
      </div>
    `;
  }).join('');

  return `
    <div class="stat-card">
      <h3>${escapeHTML(t('dashboard:months.title'))} ${statIcon('bar-chart', 'accent')}</h3>
      <div class="dash-bars">${bars}</div>
      <div class="dash-hint">${escapeHTML(t('dashboard:months.hint'))}</div>
    </div>
  `;
}

function renderActivity(activity, now) {
  const items = activity.slice(0, 8);
  if (items.length === 0) {
    return `
      <div class="stat-card dash-activity">
        <h3>${escapeHTML(t('dashboard:activity.title'))} ${statIcon('activity', 'accent')}</h3>
        <div class="dash-hint" style="margin-top:10px">${escapeHTML(t('dashboard:activity.empty'))}</div>
      </div>
    `;
  }

  const rows = items.map(a => {
    const entry = ACTIVITY_MAP[a.type];
    const meta = entry
      ? { icon: entry.icon, cls: entry.cls, label: t(entry.labelKey) }
      : { icon: 'activity', cls: '', label: a.type ? String(a.type) : t('dashboard:activity.unknownType') };
    const name = a.project_name ? escapeHTML(a.project_name) : escapeHTML(t('dashboard:activity.noProject'));
    const time = format.formatRelativeTime(normalizeTimestamp(a.timestamp), {
      now: now,
      numeric: 'auto',
      style: 'short',
      fallback: ''
    });
    return `
      <div class="dash-feed-item">
        <span class="dash-feed-dot ${meta.cls}">${svgIcon(meta.icon, 'sm')}</span>
        <span class="dash-feed-text">${escapeHTML(meta.label)} · <b>${name}</b></span>
        <span class="dash-feed-time">${escapeHTML(time)}</span>
      </div>
    `;
  }).join('');

  return `
    <div class="stat-card dash-activity">
      <h3>${escapeHTML(t('dashboard:activity.title'))} ${statIcon('activity', 'accent')}</h3>
      <div class="dash-feed">${rows}</div>
    </div>
  `;
}

function bindDashboardEvents() {
  const btnBack = document.getElementById('btnBackToList');
  if (btnBack) {
    btnBack.addEventListener('click', () => goList());
  }

  const btnRefresh = document.getElementById('btnDashRefresh');
  if (btnRefresh) {
    btnRefresh.addEventListener('click', async () => {
      const { loadProjects, render } = await import('../app.js');
      await loadProjects();
      render();
    });
  }

  const btnCreate = document.getElementById('btnQuickCreate');
  if (btnCreate) {
    btnCreate.addEventListener('click', async () => {
      const { openCreateProjectModal } = await import('./modal.js');
      const { loadProjects, render } = await import('../app.js');
      openCreateProjectModal(async () => {
        await loadProjects();
        render();
      });
    });
  }

  const btnKanban = document.getElementById('btnQuickKanban');
  if (btnKanban) {
    btnKanban.addEventListener('click', () => goView('kanban'));
  }

  const btnCalendar = document.getElementById('btnQuickCalendar');
  if (btnCalendar) {
    btnCalendar.addEventListener('click', () => goView('calendar'));
  }

  // Клик по карточке «Проекты» → просто список проектов
  document.querySelectorAll('.stat-card[data-goto="list"]').forEach(card => {
    card.addEventListener('click', () => goList());
  });

  // Клик по карточке «Просрочено» → список, сортировка по дедлайну
  const overdueCard = document.querySelector('.stat-card[data-overdue]');
  if (overdueCard) {
    overdueCard.addEventListener('click', () => goList(s => { s.sortOrder = 'deadline'; }));
  }

  // Статусы в легенде
  document.querySelectorAll('.dash-legend-row[data-status]').forEach(row => {
    row.addEventListener('click', () => {
      if (row.dataset.status === 'archive') {
        goArchive();
        return;
      }
      goList(s => { s.filterStatus = row.dataset.status; });
    });
  });

  const btnQuickArchive = document.getElementById('btnQuickArchive');
  if (btnQuickArchive) {
    btnQuickArchive.addEventListener('click', () => goArchive());
  }

  // Приоритеты
  document.querySelectorAll('.dash-chip[data-priority]').forEach(chip => {
    chip.addEventListener('click', () => goList(s => { s.filterPriority = chip.dataset.priority; }));
  });

  // Дедлайны → открыть проект
  document.querySelectorAll('.dash-deadline[data-project-id]').forEach(el => {
    el.addEventListener('click', () => openProject(el.dataset.projectId));
  });
}

async function goList(setup) {
  store.currentView = 'list';
  store.currentProjectId = null;
  store.showTrash = false;
  store.showArchive = false;
  store.selectionMode = false;
  store.selectedIds = [];
  store.searchQuery = '';
  store.filterTag = '';
  store.filterFavorite = false;
  store.filterStatus = '';
  store.filterPriority = '';
  if (typeof setup === 'function') setup(store);
  const { render } = await import('../app.js');
  render();
}

async function goArchive() {
  store.currentView = 'list';
  store.currentProjectId = null;
  store.showTrash = false;
  store.showArchive = true;
  store.selectionMode = false;
  store.selectedIds = [];
  store.searchQuery = '';
  store.filterTag = '';
  store.filterFavorite = false;
  store.filterStatus = '';
  store.filterPriority = '';
  const { render } = await import('../app.js');
  render();
}

async function goView(view) {
  store.currentView = view;
  store.currentProjectId = null;
  store.showTrash = false;
  store.showArchive = false;
  const { render } = await import('../app.js');
  render();
}

async function openProject(id) {
  if (!id) return;
  store.currentProjectId = id;
  store.currentView = 'detail';
  store.currentDetailTab = 'notes';
  const { render } = await import('../app.js');
  render();
}

import api from './api.js';

const runs = new Map();
// 0 — лимита на количество одновременных запусков нет.
let maxRuns = 0;
let eventsBound = false;

function runKey(projectId, scriptId) {
  return String(projectId) + ':' + String(scriptId);
}

function notify() {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  window.dispatchEvent(new CustomEvent('nexhub:script-runtime-changed'));
}

function handleScriptEvent(ev) {
  if (!ev || !ev.scriptId || !ev.projectId) return;

  if (ev.type === 'started') {
    const run = {
      runId: ev.runId || '',
      projectId: ev.projectId,
      scriptId: ev.scriptId,
      scriptName: ev.scriptName || '',
      projectName: ev.projectName || '',
      command: ev.command || '',
      shell: ev.shell || '',
      shellLabel: ev.shellLabel || '',
      startedAt: ev.startedAt || Date.now()
    };
    runs.set(runKey(run.projectId, run.scriptId), run);
    notify();
    return;
  }

  if (ev.type === 'exit' || ev.type === 'error') {
    if (runs.delete(runKey(ev.projectId, ev.scriptId))) notify();
  }
}

function ensureEvents() {
  if (eventsBound) return;
  if (!window.nexhub || typeof window.nexhub.onScriptEvent !== 'function') return;
  window.nexhub.onScriptEvent(handleScriptEvent);
  eventsBound = true;
}

export function getActiveRuns() {
  return Array.from(runs.values()).sort(function(a, b) {
    return (a.startedAt || 0) - (b.startedAt || 0);
  });
}

function runsSignature() {
  return getActiveRuns().map(function(run) {
    return [run.projectId, run.scriptId, run.runId, run.projectName, run.scriptName].join(':');
  }).join('|');
}

export function getRuntimeLimit() {
  return maxRuns;
}

export async function refreshActiveRuns() {
  ensureEvents();
  try {
    const before = runsSignature();
    const data = await api.getActiveScripts();
    if (data && data.maxRuns !== undefined) {
      maxRuns = Math.max(0, Number(data.maxRuns) || 0);
    }
    const list = data && Array.isArray(data.runs) ? data.runs : [];
    runs.clear();
    list.forEach(function(run) {
      if (!run || !run.scriptId || !run.projectId) return;
      runs.set(runKey(run.projectId, run.scriptId), run);
    });
    if (runsSignature() !== before) notify();
  } catch (e) {
    // Сайдбар — вспомогательная информация: без сети просто не показываем секцию.
  }
}

export async function stopActiveRun(projectId, scriptId) {
  await api.stopScript(projectId, scriptId);
  if (runs.delete(runKey(projectId, scriptId))) notify();
}

export function clearActiveRuns() {
  if (!runs.size) return;
  runs.clear();
  notify();
}

ensureEvents();

import api from '../api.js';
import { showToast } from './dom.js';
import { t } from '../i18n/runtime.mjs';
import { getErrorMessage } from './errors.mjs';

export async function saveProjectsToFile() {
  try {
    const { requirePassword } = await import('../security.js');
    if (!(await requirePassword(t('common:dataIO.exportPassword')))) return;

    console.log('📤 Сохранение начато...');

    const data = await api.exportProjects();

    console.log('📊 Получено проектов:', data.projects?.length || 0);

    const exportData = {
      projects: data.projects || [],
      trash: data.trash || [],
      exportedAt: data.exportedAt || new Date().toISOString(),
      version: data.version || '3.0'
    };

    const json = JSON.stringify(exportData, null, 2);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const filename = 'projecthub-' + new Date().toISOString().slice(0, 10) + '.json';

    // ===== showSaveFilePicker для открытия проводника =====
    if (window.showSaveFilePicker) {
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName: filename,
          types: [{
            description: t('common:dataIO.jsonFileType'),
            accept: { 'application/json': ['.json'] }
          }]
        });

        const writable = await handle.createWritable();
        await writable.write(blob);
        await writable.close();

        showToast(t('common:dataIO.saved', { count: data.projects?.length || 0 }));
        console.log('✅ Сохранение завершено');
        return;
      } catch (err) {
        if (err.name === 'AbortError' || err.message?.includes('abort')) {
          console.log('Сохранение отменено пользователем');
          return;
        }
        console.warn('showSaveFilePicker недоступен, используем фолбэк', err);
      }
    }

    // ===== ФОЛБЭК =====
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    showToast(t('common:dataIO.saved', { count: data.projects?.length || 0 }));
  } catch (err) {
    console.error('❌ Ошибка сохранения:', err);
    showToast(t('common:dataIO.saveFailed', { message: getErrorMessage(err, t, String(err)) }), true);
  }
}

export function importProjectsFromFile() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json';
  input.onchange = function() {
    const file = input.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async function(ev) {
      try {
        const data = JSON.parse(ev.target.result);

        if (data.projects && Array.isArray(data.projects)) {
          const importList = data.projects.concat(Array.isArray(data.trash) ? data.trash : []);
          const result = await api.importProjects(importList);

          const app = await import('../app.js');
          await app.loadProjects();
          app.render();

          if (result.failed) {
            console.error('Ошибки импорта:', result.errors);
            showToast(t('common:dataIO.importedWithErrors', {
              imported: result.imported,
              failed: result.failed
            }), true);
          } else if (result.renamed) {
            showToast(t('common:dataIO.importedRenamed', {
              imported: result.imported,
              renamed: result.renamed
            }));
          } else {
            showToast(t('common:dataIO.imported', { count: result.imported }));
          }
        } else {
          showToast(t('common:dataIO.invalidFormat'), true);
        }
      } catch (err) {
        showToast(t('common:dataIO.importFailed', { message: getErrorMessage(err, t, String(err)) }), true);
      }
    };
    reader.readAsText(file);
  };
  input.click();
}

export default { saveProjectsToFile, importProjectsFromFile };

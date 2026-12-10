import store from '../store.js';
import api from '../api.js';

// Внутри папки у проектов свои закрепления и избранное — они не должны
// повторять отметки проекта в общем списке «Все проекты».

export function getActiveFolder() {
  if (!store.currentFolderId || store.showTrash || store.showArchive) return null;
  const folders = store.folders || [];
  for (let i = 0; i < folders.length; i++) {
    if (folders[i].id === store.currentFolderId) return folders[i];
  }
  return null;
}

export function isFolderView() {
  return !!getActiveFolder();
}

function hasId(list, id) {
  return Array.isArray(list) && list.indexOf(id) !== -1;
}

export function isProjectPinned(project) {
  if (!project || !project.id) return false;
  const folder = getActiveFolder();
  if (folder) return hasId(folder.pinnedIds, project.id);
  return !!project.pinned;
}

export function isProjectFavorite(project) {
  if (!project || !project.id) return false;
  const folder = getActiveFolder();
  if (folder) return hasId(folder.favoriteIds, project.id);
  return !!project.favorite;
}

function setFlagInList(list, id, enabled) {
  const next = Array.isArray(list) ? list.slice() : [];
  const index = next.indexOf(id);
  if (enabled && index === -1) next.push(id);
  if (!enabled && index !== -1) next.splice(index, 1);
  return next;
}

async function setFolderFlag(project, key, enabled) {
  const folder = getActiveFolder();
  if (!folder) return false;

  const payload = {};
  payload[key] = !!enabled;
  const res = await api.updateFolderProject(folder.id, project.id, payload);

  if (res && res.folder) {
    folder.pinnedIds = res.folder.pinnedIds || [];
    folder.favoriteIds = res.folder.favoriteIds || [];
  } else {
    const listKey = key === 'pinned' ? 'pinnedIds' : 'favoriteIds';
    folder[listKey] = setFlagInList(folder[listKey], project.id, enabled);
  }
  return true;
}

export async function setProjectPinned(project, pinned) {
  if (!project || !project.id) return;
  if (await setFolderFlag(project, 'pinned', pinned)) return;
  await api.updateProject(project.id, { pinned: !!pinned });
  project.pinned = !!pinned;
}

export async function setProjectFavorite(project, favorite) {
  if (!project || !project.id) return;
  if (await setFolderFlag(project, 'favorite', favorite)) return;
  await api.updateProject(project.id, { favorite: !!favorite });
  project.favorite = !!favorite;
}

export default {
  getActiveFolder,
  isFolderView,
  isProjectPinned,
  isProjectFavorite,
  setProjectPinned,
  setProjectFavorite
};

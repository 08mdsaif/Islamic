import { apiRequest } from './api.js';

const legacyApiKey = 'ip_gemini_key';
const sharedStateKeys = new Set([
  'ip_topics_pool',
  'ip_active_topic_idx',
  'ip_daily_ayat',
  'ip_daily_hadith',
  'ip_ai_last_date',
  'ip_festivals',
  'ip_excel_cols_v2',
  'ip_excel_rows_v2',
  'ip_imp_cols_v2',
  'ip_imp_rows_v2',
  'ip_library_items_v2'
]);
const originalSetItem = window.localStorage.setItem.bind(window.localStorage);

let adminSession = false;
let mongoPersistence = false;
let saveTimer;
let saveInProgress = false;
let dirty = false;

function getLocalState() {
  const state = {};
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (sharedStateKeys.has(key) && key !== legacyApiKey) {
      state[key] = localStorage.getItem(key);
    }
  }
  return state;
}

function reportPersistenceError(error) {
  console.error('Could not save app state to MongoDB:', error);
  window.dispatchEvent(new CustomEvent('app:persistence-error', {
    detail: error.message
  }));
}

async function saveState() {
  if (!adminSession || saveInProgress || !dirty) return;
  dirty = false;
  saveInProgress = true;
  let saveFailed = false;

  try {
    await apiRequest('/api/state', {
      method: 'PUT',
      body: JSON.stringify({ data: getLocalState() })
    });
  } catch (error) {
    dirty = true;
    saveFailed = true;
    reportPersistenceError(error);
  } finally {
    saveInProgress = false;
    if (dirty && adminSession && !saveFailed) {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(saveState, 1500);
    }
  }
}

function scheduleSave() {
  dirty = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveState, 800);
}

function setAdminSession(enabled) {
  adminSession = Boolean(enabled);
  if (adminSession && mongoPersistence) {
    scheduleSave();
  } else {
    clearTimeout(saveTimer);
  }
}

export function notifyAdminSession(enabled) {
  window.dispatchEvent(new CustomEvent('app:admin-auth-change', {
    detail: Boolean(enabled)
  }));
}

export async function initializePersistence() {
  localStorage.removeItem(legacyApiKey);

  try {
    const { data, persistence } = await apiRequest('/api/state');
    mongoPersistence = persistence === 'mongodb';
    for (const [key, value] of Object.entries(data)) {
      if (
        sharedStateKeys.has(key) &&
        key !== legacyApiKey &&
        typeof value === 'string' &&
        localStorage.getItem(key) === null
      ) {
        originalSetItem(key, value);
      }
    }
  } catch (error) {
    console.error('Could not load saved app state; using browser storage:', error);
  }

  window.localStorage.setItem = (key, value) => {
    originalSetItem(key, value);
    if (sharedStateKeys.has(key) && key !== legacyApiKey && adminSession && mongoPersistence) {
      scheduleSave();
    }
  };

  window.addEventListener('app:admin-auth-change', (event) => {
    setAdminSession(event.detail);
  });
}

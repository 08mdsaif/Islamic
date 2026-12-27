import { apiRequest } from './api.js';

const stateKeys = [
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
  'ip_library_items_v2',
  'ip_ui_lang',
  'ip_saved_gps',
  'ip_hijri_offset',
  'ip_ai_provider',
  'ip_content_mode',
  'ip_word_docs',
  'ip_family_tree',
  'ip_secret_meeting',
  'ip_secret_members'
];
const stateKeySet = new Set(stateKeys);
const publicWritableKeys = new Set([
  'ip_ui_lang',
  'ip_hijri_offset',
  'ip_ai_provider',
  'ip_content_mode'
]);
const memoryState = new Map();
const legacyBrowserState = new Map();
const migrationKeys = new Set();
const dirtyKeys = new Set();

let adminSession = false;
let mongoPersistence = false;
let saveTimer;
let saveInProgress;

function reportPersistenceError(error) {
  console.error('Could not save app state to MongoDB:', error);
  window.dispatchEvent(new CustomEvent('app:persistence-error', {
    detail: error.message
  }));
}

function readLegacyBrowserState() {
  for (const key of stateKeys) {
    const value = window.localStorage.getItem(key);
    if (value !== null) legacyBrowserState.set(key, value);
  }
  window.localStorage.removeItem('ip_gemini_key');
}

function clearLegacyBrowserState() {
  for (const key of stateKeys) {
    window.localStorage.removeItem(key);
  }
  legacyBrowserState.clear();
}

function mergeMongoState(data, migratedKeys = []) {
  for (const [key, value] of Object.entries(data)) {
    if (stateKeySet.has(key) && !dirtyKeys.has(key) && typeof value === 'string') {
      memoryState.set(key, value);
      migrationKeys.delete(key);
    }
  }
  for (const key of migratedKeys) {
    if (stateKeySet.has(key) && memoryState.has(key) && !dirtyKeys.has(key)) {
      migrationKeys.add(key);
    }
  }
  for (const [key, value] of legacyBrowserState) {
    if (!memoryState.has(key) && !dirtyKeys.has(key)) {
      memoryState.set(key, value);
      migrationKeys.add(key);
    }
  }
}

async function getMongoState() {
  const result = await apiRequest('/api/state');
  if (result.persistence !== 'mongodb') {
    throw new Error('MongoDB is unavailable. The app is paused so changes are not saved only in this browser.');
  }
  mongoPersistence = true;
  return result;
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    flushAppState().catch(() => {});
  }, 350);
}

export function getAppValue(key) {
  return memoryState.get(key) ?? null;
}

export function setAppValue(key, value) {
  if (!stateKeySet.has(key)) {
    throw new Error(`Unsupported app data key: ${key}`);
  }
  memoryState.set(key, String(value));
  migrationKeys.delete(key);
  dirtyKeys.add(key);
  scheduleSave();
}

export async function flushAppState() {
  clearTimeout(saveTimer);
  if (saveInProgress) {
    await saveInProgress;
    if (dirtyKeys.size) return flushAppState();
    return;
  }
  if (!dirtyKeys.size) return;

  const data = Object.fromEntries(
    [...dirtyKeys].map((key) => [key, memoryState.get(key)])
  );
  for (const key of Object.keys(data)) dirtyKeys.delete(key);

  try {
    if (!mongoPersistence) {
      throw new Error('MongoDB is unavailable. Changes have not been saved.');
    }
    if (!adminSession && Object.keys(data).some((key) => !publicWritableKeys.has(key))) {
      throw new Error('Admin sign-in is required to save app data to MongoDB.');
    }
    saveInProgress = apiRequest('/api/state', {
      method: 'PUT',
      body: JSON.stringify({ data })
    }).then((result) => {
      if (result.persistence !== 'mongodb' || result.saved !== true) {
        throw new Error('MongoDB did not confirm the save.');
      }
    });
    await saveInProgress;
    for (const key of Object.keys(data)) migrationKeys.delete(key);
    if (!migrationKeys.size && !dirtyKeys.size) clearLegacyBrowserState();
  } catch (error) {
    for (const key of Object.keys(data)) dirtyKeys.add(key);
    reportPersistenceError(error);
    throw error;
  } finally {
    saveInProgress = undefined;
  }

  if (dirtyKeys.size) return flushAppState();
}

export async function initializePersistence() {
  readLegacyBrowserState();
  const { data, migratedKeys = [] } = await getMongoState();
  mergeMongoState(data, migratedKeys);
}

export async function notifyAdminSession(enabled) {
  adminSession = Boolean(enabled);
  window.dispatchEvent(new CustomEvent('app:admin-auth-change', {
    detail: adminSession
  }));

  if (!adminSession) {
    clearTimeout(saveTimer);
    return;
  }

  try {
    const { data, migratedKeys = [] } = await getMongoState();
    mergeMongoState(data, migratedKeys);
    for (const key of migrationKeys) dirtyKeys.add(key);
    if (dirtyKeys.size) {
      await flushAppState();
    } else {
      clearLegacyBrowserState();
    }
    window.dispatchEvent(new CustomEvent('app:mongodb-state-loaded', {
      detail: Object.fromEntries(memoryState)
    }));
  } catch (error) {
    reportPersistenceError(error);
    throw error;
  }
}

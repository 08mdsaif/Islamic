export const stateStorage = {
  ip_topics_pool: { collection: 'topics', id: 'global', field: 'pool' },
  ip_active_topic_idx: { collection: 'topics', id: 'global', field: 'activeIndex' },
  ip_daily_ayat: { collection: 'reference_data', id: 'daily', field: 'ayat' },
  ip_daily_hadith: { collection: 'reference_data', id: 'daily', field: 'hadith' },
  ip_ai_last_date: { collection: 'reference_data', id: 'daily', field: 'aiLastDate' },
  ip_festivals: { collection: 'festivals', id: 'global', field: 'items' },
  ip_excel_cols_v2: { collection: 'sheets', id: 'monthly', field: 'columns' },
  ip_excel_rows_v2: { collection: 'sheets', id: 'monthly', field: 'rows' },
  ip_imp_cols_v2: { collection: 'sheets', id: 'important', field: 'columns' },
  ip_imp_rows_v2: { collection: 'sheets', id: 'important', field: 'rows' },
  ip_library_items_v2: { collection: 'library_items', id: 'global', field: 'items' },
  ip_ui_lang: { collection: 'settings', id: 'global', field: 'uiLanguage' },
  ip_saved_gps: { collection: 'settings', id: 'global', field: 'gpsLocation', adminOnly: true },
  ip_hijri_offset: { collection: 'settings', id: 'global', field: 'hijriOffset' },
  ip_ai_provider: { collection: 'settings', id: 'global', field: 'aiProvider' },
  ip_content_mode: { collection: 'settings', id: 'global', field: 'contentMode' },
  ip_word_docs: { collection: 'word_docs', id: 'global', field: 'items' },
  ip_family_tree: { collection: 'reference_data', id: 'family_tree', field: 'tree' },
  ip_secret_meeting: { collection: 'secretmeetings', id: 'global', field: 'details', adminOnly: true },
  ip_secret_members: { collection: 'secret_members', id: 'global', field: 'members', adminOnly: true }
};

export const stateKeys = new Set(Object.keys(stateStorage));
export const publicWritableStateKeys = new Set([
  'ip_ui_lang',
  'ip_hijri_offset',
  'ip_ai_provider',
  'ip_content_mode'
]);

export function canWriteAppState(keys, isAdmin) {
  return isAdmin || [...keys].every((key) => publicWritableStateKeys.has(key));
}

function decodeStateValue(value) {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function encodeStateValue(value) {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

export async function readAppState(connection, legacyDataSource, isAdmin) {
  const documentRefs = new Map();
  for (const location of Object.values(stateStorage).filter((value) =>
    isAdmin || !value.adminOnly
  )) {
    const documentKey = `${location.collection}:${location.id}`;
    if (!documentRefs.has(documentKey)) {
      documentRefs.set(documentKey, {
        collection: location.collection,
        id: location.id
      });
    }
  }

  const [documentEntries, legacyData] = await Promise.all([
    Promise.all(
      [...documentRefs].map(async ([documentKey, { collection, id }]) => [
        documentKey,
        await connection.collection(collection).findOne({ _id: id })
      ])
    ),
    Promise.resolve(legacyDataSource)
  ]);
  const documents = new Map(documentEntries);
  const data = {};
  const migratedKeys = [];

  for (const [key, location] of Object.entries(stateStorage)) {
    if (location.adminOnly && !isAdmin) continue;

    const storedValue = documents.get(`${location.collection}:${location.id}`)
      ?.data?.[location.field];
    if (storedValue !== undefined) {
      data[key] = encodeStateValue(storedValue);
    } else if (typeof legacyData[key] === 'string') {
      data[key] = legacyData[key];
      migratedKeys.push(key);
    }
  }

  return { data, migratedKeys };
}

export async function writeAppState(connection, data) {
  const updates = new Map();
  for (const [key, value] of Object.entries(data)) {
    const { collection, id, field } = stateStorage[key];
    const updateKey = `${collection}:${id}`;
    if (!updates.has(updateKey)) {
      updates.set(updateKey, { collection, id, fields: {} });
    }
    updates.get(updateKey).fields[`data.${field}`] = decodeStateValue(value);
  }

  await Promise.all(
    [...updates.values()].map(({ collection, id, fields }) =>
      connection.collection(collection).updateOne(
        { _id: id },
        { $set: { ...fields, updatedAt: new Date() } },
        { upsert: true }
      )
    )
  );
}

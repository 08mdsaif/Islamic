import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canWriteAppState, readAppState, writeAppState } from './stateStore.js';

function createConnection(documents, writes = []) {
  return {
    collection(name) {
      return {
        async findOne(filter) {
          return documents.get(`${name}:${filter._id}`) || null;
        },
        async updateOne(filter, update, options) {
          writes.push({ collection: name, filter, update, options });
        }
      };
    }
  };
}

test('writes editable data to its domain collections as typed MongoDB fields', async () => {
  const writes = [];
  const connection = createConnection(new Map(), writes);

  await writeAppState(connection, {
    ip_topics_pool: JSON.stringify([{ topic: { en: 'Umrah' } }]),
    ip_active_topic_idx: '0',
    ip_festivals: JSON.stringify([{ title: { en: 'Eid' } }]),
    ip_family_tree: JSON.stringify({ wives: [{ name: 'Aisha' }] }),
    ip_ui_lang: 'en'
  });

  assert.deepEqual(
    writes.map(({ collection }) => collection).sort(),
    ['festivals', 'reference_data', 'settings', 'topics']
  );
  const topics = writes.find(({ collection }) => collection === 'topics');
  assert.deepEqual(topics.filter, { _id: 'global' });
  assert.deepEqual(topics.update.$set['data.pool'], [{ topic: { en: 'Umrah' } }]);
  assert.equal(topics.update.$set['data.activeIndex'], 0);
  assert.equal(topics.options.upsert, true);
  assert.ok(topics.update.$set.updatedAt instanceof Date);
  const familyTree = writes.find(({ collection }) => collection === 'reference_data');
  assert.deepEqual(familyTree.filter, { _id: 'family_tree' });
  assert.deepEqual(familyTree.update.$set['data.tree'], { wives: [{ name: 'Aisha' }] });
});

test('prefers domain documents and hides saved GPS from unauthenticated reads', async () => {
  const documents = new Map([
    ['topics:global', {
      data: { pool: [{ topic: { en: 'Mongo topic' } }], activeIndex: 2 }
    }],
    ['settings:global', {
      data: { uiLanguage: 'ur', gpsLocation: { lat: 1, lng: 2 } }
    }]
  ]);
  const connection = createConnection(documents);
  const { data, migratedKeys } = await readAppState(
    connection,
    Promise.resolve({
      ip_topics_pool: 'stale local copy',
      ip_festivals: '[{"title":"legacy"}]',
      ip_saved_gps: '{"lat":3,"lng":4}'
    }),
    false
  );

  assert.deepEqual(JSON.parse(data.ip_topics_pool), [{ topic: { en: 'Mongo topic' } }]);
  assert.equal(data.ip_active_topic_idx, '2');
  assert.equal(data.ip_ui_lang, 'ur');
  assert.equal(data.ip_festivals, '[{"title":"legacy"}]');
  assert.equal(Object.hasOwn(data, 'ip_saved_gps'), false);
  assert.deepEqual(migratedKeys, ['ip_festivals']);
});

test('only global preferences can be written without admin sign-in', () => {
  assert.equal(canWriteAppState(['ip_ui_lang', 'ip_hijri_offset'], false), true);
  assert.equal(canWriteAppState(['ip_topics_pool'], false), false);
  assert.equal(canWriteAppState(['ip_family_tree'], false), false);
  assert.equal(canWriteAppState(['ip_saved_gps'], false), false);
  assert.equal(canWriteAppState(['ip_topics_pool'], true), true);
});

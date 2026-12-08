const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
require('fake-indexeddb/auto');
const root = path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html');

test('actual search index saves full and incremental snapshots through the shared IndexedDB connection', async () => {
    const { openSearchDb } = await import(pathToFileURL(path.join(root, 'search/open_search_db.js')));
    const { openDB } = await import(pathToFileURL(path.join(root, 'vendor/idb.js')));
    const schema = await import(pathToFileURL(path.join(root, 'search/search_db_schema.js')));
    const context = vm.createContext({ console, setTimeout, clearTimeout, BookmarkCanvasIdb: { openDB, openSearchDb } });
    context.globalThis = context;
    vm.runInContext(fs.readFileSync(path.join(root, 'search/search_index_db.js'), 'utf8'), context);
    const index = context.SearchIndexDb;
    const full = await index.saveSnapshot({ signature: 'snapshot-a', bookmarkIndex: [
        { id: '1', type: 'bookmark-item', source: 'permanent', title: 'Original' },
        { id: '2', type: 'bookmark-item', source: 'temporary', sectionId: 'A', title: 'Temp' }
    ], cardIndex: [], descriptionIndex: [], coordinates: {} });
    const db = await openSearchDb();
    assert.equal(full.schemaVersion, schema.DB_VERSION);
    assert.equal(full.schemaVersion, db.version);
    let loaded = await index.loadAllSnapshot('snapshot-a');
    assert.equal(loaded.bookmark.length, 2);
    assert.equal(loaded.bookmark[0].title, 'Original');

    const dirty = await index.markDirtyState({ keys: ['bcs:perm:main'] });
    const patched = await index.saveIncrementalSnapshot({ signature: 'snapshot-b', baseSignature: 'snapshot-a', ownerKeys: ['bcs:perm:main'],
        bookmarkIndex: [{ id: '1', type: 'bookmark-item', source: 'permanent', title: 'Updated' }], cardIndex: [], descriptionIndex: [], coordinates: {} });
    assert.equal(patched.signature, 'snapshot-b');
    assert.equal((await index.getMeta()).schemaVersion, db.version);
    assert.equal((await index.getDirtyState()).dirty, true, 'save alone cannot clear pending dirty state');
    await index.clearProcessedDirtyState({ keys: dirty.dirtyKeys, keyVersions: dirty.dirtyKeyVersions });
    loaded = await index.loadAllSnapshot('snapshot-b');
    assert.equal(loaded.bookmark.length, 2);
    assert.equal(loaded.bookmark.find(row => row.id === '1').title, 'Updated');
    assert.equal(loaded.bookmark.find(row => row.id === '2').title, 'Temp');
});

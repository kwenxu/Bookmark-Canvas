const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');
const base = path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html');
const read = name => fs.readFileSync(path.join(base, name), 'utf8');
const Identity = require(path.join(base, 'bookmark_identity.js'));
const plain = data => JSON.parse(JSON.stringify(data));
function extract(source, name) {
  const start = source.search(new RegExp(`(?:async )?function ${name}\\(`));
  assert.ok(start >= 0, name);
  const endings = /\n[ \t]*}/g;
  endings.lastIndex = start;
  let match;
  while ((match = endings.exec(source))) {
    const text = source.slice(start, endings.lastIndex);
    try { new vm.Script(text); return text; } catch (_) { }
  }
  throw new Error(name);
}
function harness() {
  const dom = new JSDOM('<!doctype html>', { url: 'https://canvas.test/', runScripts: 'outside-only' });
  const c = dom.getInternalVMContext();
  const state = { tempSections: [], mdNodes: [], edges: [] };
  Object.assign(c, {
    console, structuredClone, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, CanvasState: state,
    __getLang: () => ({ isEn: false }), currentLang: 'zh_CN',
    __cloneCanvasProtocolJson: structuredClone, __normalizePositiveInt: n => Number(n) > 0 ? Number(n) : null,
    toAlphaLabel: n => String.fromCharCode(64 + n),
    __normalizeCanvasRichHtml: s => s, __coerceDescriptionSourceToHtml: s => s,
    __getDefaultTempColorLockedState: () => false,
    getTempSectionDefaultColor: () => '#00ff00', getTempSectionBaseSize: () => ({ width: 300, height: 400 }),
    __resolveCanvasImportPlacement: () => ({ x: 0, y: 0 }),
    formatTimestampForTitle: () => 'date', renderTempNode() {}, applyTempSectionAutoSizeIfNeeded() {},
    __saveTransferImportSectionsDelta() {}, showCanvasToast() {}, pulseBreathingEffect() {},
    __getCanvasViewPartitionKey: () => 'page',
    __buildCanvasPartitionedViewStateKey: (kind, key, surface = 'page') => `view:${kind}:${surface}:${key}`,
    __getTempSectionScrollBaseKey: id => `temp-scroll:${id}`,
    CANVAS_VIEW_STATE_STORAGE_NS: 'view', PERMANENT_SECTION_SCROLL_KEY: 'permanent-scroll',
    __normalizePermanentViewDescriptionMarkdown: s => s,
    __normalizePermanentViewCardState: x => x || {},
    __normalizeCanvasMarkdownPath: s => s,
    SPECIAL_TEMP_SOURCE_SET: new Set(), __isSpecialTempSection: s => s.tempKind === 'special',
    convertObsidianColor: x => x, __escapeHtml: s => String(s),
  });
  vm.runInContext(read('bookmark_identity.js'), c);
  vm.runInContext(read('storageBCS/storageBCS_core.js'), c);
  vm.runInContext(read('transfer_AI_sync/import-export-transfer-feature.js'), c);
  vm.runInContext(extract(read('bookmark_canvas_module.js'), '__extractPermanentLayoutFromCanvasNodes'), c);
  c.permanentBookmarkDateCache = new Map();
  for (const name of ['parseTempItemIdCreationDateForSearch', 'getBookmarkItemCreationTime']) vm.runInContext(extract(read('search/search.js'), name), c);
  return { c, dom, state, close: () => dom.window.close() };
}
function assertLocalCreation(c, item) {
  const now = new c.Date();
  const day = `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, '0')}/${String(now.getDate()).padStart(2, '0')}`;
  for (const key of ['creationTime', 'dateAdded', 'createdAt', 'createTime', 'date_added']) assert.equal(item[key], undefined, key);
  // No mounted canvas/rawItem or original metadata is needed to read the new date.
  assert.equal(c.getBookmarkItemCreationTime({ id: item.id, source: 'temporary' }).dateOnly, day);
}
const tree = () => ({ id: 'sync-root', title: '', children: [{ id: 'sync-folder', title: 'Folder', folderType: 'bookmarks-bar', dateAdded: 1700000000000, children: [
  { id: 'sync-book', title: 'Book', url: 'https://example.test', creationTime: { precision: 'date', value: '2020-02-29' } },
  { id: 'sync-unknown', title: 'Unknown', url: 'https://unknown.test', creationTime: { precision: 'unknown' }, dateAdded: 1800000000000 }
] }] });
function files(c, copiesOnly = false) {
  const nodes = [
    ...(!copiesOnly ? [{ id: 'permanent-section', type: 'file', file: 'Permanent/永久栏目1.json', x: 0, y: 0, width: 400, height: 400 }] : []),
    { id: 'permanent-section-copy-b', type: 'file', file: 'Permanent/永久栏目2.json', x: 500, y: 0, width: 400, height: 400 },
    { id: 'permanent-section-copy-c', type: 'file', file: 'Permanent/永久栏目3.json', x: 900, y: 0, width: 400, height: 400 }
  ];
  const data = { packageScope: copiesOnly ? 'subset' : 'full', nodes, edges: [] };
  const main = { sectionType: 'permanent', format: 'bookmark-canvas-section', schemaVersion: 3, slot: 'A', fileRole: 'primary', tree: tree(), descriptionMd: 'Main', identityMap: [{ syncId: 'sync-book', tags: [{ color: 'red', text: 'Tag' }], note: 'Note' }] };
  const map = new c.Map();
  const put = (name, value) => map.set(name, new TextEncoder().encode(JSON.stringify(value)));
  put('sample.canvas', data);
  put('Permanent/永久栏目1.json', main);
  for (const [slot, n] of [['B', 2], ['C', 3]]) put(`Permanent/永久栏目${n}.json`, { sectionType: 'permanent', slot, fileRole: 'copy-anchor', anchorOnly: true, inheritFrom: '永久栏目1.json', descriptionMd: slot });
  return map;
}
test('three independent imports remap every permanent view and preserve tags and notes', async () => {
  const h = harness();
  try {
    const source = files(h.c);
    const allIds = new Set();
    for (let i = 0; i < 3; i++) {
      const parsed = await h.c.parseCanvasPackageFromFolderFiles(source, 'sample');
      const result = h.c.__remapImportedData(parsed.tempState, parsed.storage, parsed.primaryState);
      assert.equal(result.remappedNodes.tempSections.length, 3);
      assert.deepEqual(Array.from(result.remappedNodes.tempSections, s => s.descriptionMd), ['Main', 'B', 'C']);
      for (const section of result.remappedNodes.tempSections) {
        assert.match(section.id, /^temp-section-/);
        const visit = items => items.forEach(item => {
          assert.match(item.id, /^tempId_\d{8}_hash_[a-z0-9]{5,}$/);
          assert.ok(!allIds.has(item.id)); allIds.add(item.id);
          assert.equal(item.sectionId, section.id);
          for (const child of item.children || []) assert.equal(child.parentId, item.id);
          visit(item.children || []);
        });
        visit(section.items);
        assertLocalCreation(h.c, section.items[0]);
        assertLocalCreation(h.c, section.items[0].children[0]);
        assert.equal(section.items[0].children[0].note, 'Note');
        assert.equal(section.items[0].children[0].tags[0].text, 'Tag');
        assertLocalCreation(h.c, section.items[0].children[1]);
        assert.equal(section.items[0].children[1].dateAdded, undefined);
      }
      h.state.tempSections.push(...result.remappedNodes.tempSections);
    }
    assert.equal(allIds.size, 27);
  } finally { h.close(); }
});
test('copy-only package loads its primary dependency without adding the main card', async () => {
  const h = harness();
  try {
    const parsed = await h.c.parseCanvasPackageFromFolderFiles(files(h.c, true), 'sample');
    const result = h.c.__remapImportedData(parsed.tempState, parsed.storage, parsed.primaryState);
    assert.equal(result.remappedNodes.tempSections.length, 2);
    assert.equal(result.remappedNodes.tempSections[0].items[0].children.length, 2);
    assert.equal(JSON.parse(parsed.storage['bcs:canvas']).packageScope, 'subset');
    const missing = files(h.c, true); missing.delete('Permanent/永久栏目1.json');
    await assert.rejects(h.c.parseCanvasPackageFromFolderFiles(missing, 'sample'), /Missing permanent file/);
  } finally { h.close(); }
});
test('permanent dependencies prefer their sibling and reject ambiguous fallback paths', async () => {
  const h = harness();
  try {
    const input = files(h.c, true);
    const main = input.get('Permanent/永久栏目1.json');
    input.set('Other/永久栏目1.json', main);
    const parsed = await h.c.parseCanvasPackageFromFolderFiles(input, 'sample');
    assert.equal(h.c.__remapImportedData(parsed.tempState, parsed.storage, parsed.primaryState).remappedNodes.tempSections.length, 2);
    input.delete('Permanent/永久栏目1.json');
    input.set('Another/永久栏目1.json', main);
    await assert.rejects(h.c.parseCanvasPackageFromFolderFiles(input, 'sample'), /Ambiguous permanent file dependency/);
  } finally { h.close(); }
});
test('subset and invalid scope are rejected before any backup or browser writes', async () => {
  const h = harness();
  try {
    let writes = 0;
    h.c.CanvasProtocolBridge = { buildExportSandbox: () => { writes++; throw new Error('must not run'); } };
    for (const scope of ['subset', 'invalid', null]) {
      await assert.rejects(h.c.__performOverwriteImport({ parsedStorage: { 'bcs:canvas': JSON.stringify({ packageScope: scope }), 'bcs:perm:main': { tree: tree() } } }), /局部包|范围标记/);
      assert.equal(writes, 0);
    }
  } finally { h.close(); }
});
test('nested temporary folders, folds, text kinds, edges and repeated imports retain references', () => {
  const h = harness();
  try {
    const input = { sections: [{ id: 'old-section', items: [{ id: 'folder', title: 'Folder', children: [{ id: 'tempId_20200102_hash_abcde', title: 'Book', url: 'https://example.test' }] }], foldState: { expanded: ['folder'], collapsed: [] } }], mdNodes: [{ id: 'md-node-a', canvasTextKind: 'blank', text: '' }, { id: 'text-a', canvasTextKind: 'native', subtype: 'canvas-native-text', text: 'Native' }, { id: 'card-group-a', subtype: 'card-group' }], edges: [{ id: 'edge-a', fromNode: 'md-node-a', toNode: 'old-section' }, { id: 'outside', fromNode: 'md-node-a', toNode: 'local-card' }] };
    const sourceBefore = JSON.stringify(input);
    const result = h.c.__remapImportedData(input, { 'view:scroll:page:md-node-scroll:md-node-a': { top: 20 } });
    const [section] = result.remappedNodes.tempSections;
    assert.equal(section.foldState.expanded[0], section.items[0].id);
    assert.equal(section.items[0].children[0].parentId, section.items[0].id);
    assertLocalCreation(h.c, section.items[0].children[0]);
    assert.match(result.remappedNodes.mdNodes[0].id, /^md-node-/);
    assert.match(result.remappedNodes.mdNodes[1].id, /^native-node-/);
    assert.match(result.remappedNodes.mdNodes[2].id, /^card-group-/);
    assert.equal(result.remappedEdges.length, 1);
    assert.equal(result.remappedEdges[0].toNode, section.id);
    assert.equal(result.remappedScrolls[`view:scroll:page:md-node-scroll:${result.remappedNodes.mdNodes[0].id}`].top, 20);
    assert.equal(JSON.stringify(input), sourceBefore);
    const roundTrip = h.c.__buildTempSectionJsonProtocol(section);
    const restored = h.c.__buildRuntimeTempSectionFromProtocol(roundTrip, { sectionId: section.id });
    assert.equal(restored.items[0].id, section.items[0].id, 'overwrite restoration retains IDs');
    const again = h.c.__remapImportedData({ sections: [restored], mdNodes: [], edges: [] }, {});
    assert.notEqual(again.remappedNodes.tempSections[0].items[0].id, section.items[0].id);
    assertLocalCreation(h.c, again.remappedNodes.tempSections[0].items[0].children[0]);
  } finally { h.close(); }
});
test('single JSON and HTML imports use fresh local IDs and dates', async () => {
  const h = harness();
  try {
    const json = JSON.stringify({ sectionType: 'temporary', sectionMeta: { title: 'Test', label: 'Import' }, items: [{ id: 'tempId_20180506_hash_abcde', title: 'Old', url: 'https://example.test' }] });
    const a = await h.c.importJsonBookmarks(json, 'test.json', { suppressSave: true });
    const b = await h.c.importJsonBookmarks(json, 'test.json', { suppressSave: true });
    assert.notEqual(a.section.items[0].id, b.section.items[0].id);
    assertLocalCreation(h.c, a.section.items[0]);
    const html = '<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><DT><H3 ADD_DATE="1600000000">Folder</H3><DL><DT><A HREF="https://example.test" ADD_DATE="1700000000">Book</A></DL></DL>';
    const result = await h.c.importHtmlBookmarks(html, 'test.html', { suppressSave: true });
    assertLocalCreation(h.c, result.section.items[0]);
    assertLocalCreation(h.c, result.section.items[0].children[0]);
    await assert.rejects(h.c.importJsonBookmarks(JSON.stringify({ sectionType: 'permanent', anchorOnly: true, inheritFrom: 'main.json' })), /主文件/);
  } finally { h.close(); }
});
test('new local imports discard all external date fields and use the current local date after reload', () => {
  const h = harness();
  try {
    const original = [{ id: 'tempId_20100102_hash_abcde', title: 'Folder', dateAdded: 1234, createdAt: '2001-01-01', createTime: 5678, date_added: '12345', creationTime: { precision: 'unknown' }, children: [{ id: 'old', title: 'Book', url: 'https://example.test', creationTime: { precision: 'date', value: '2020-02-29' }, tags: [{ text: 'Keep', color: 'red' }], note: 'Keep note' }] }];
    const first = h.c.CanvasIdentity.context().items(original, 'section').items;
    const exported = h.c.__buildTempSectionJsonProtocol({ id: 'section', title: 'Local', items: first });
    const restored = h.c.__buildRuntimeTempSectionFromProtocol(JSON.parse(JSON.stringify(exported)), { sectionId: 'section' });
    assert.equal(restored.items[0].id, first[0].id, 'restore keeps local IDs');
    assertLocalCreation(h.c, restored.items[0]);
    assertLocalCreation(h.c, restored.items[0].children[0]);
    const nextDay = new Date(); nextDay.setDate(nextDay.getDate() + 2);
    h.c.Date = class extends Date { constructor(...args) { super(...(args.length ? args : [nextDay.getTime()])); } static now() { return nextDay.getTime(); } };
    const next = h.c.__remapImportedData({ sections: [restored] }, {}).remappedNodes.tempSections[0];
    assert.notEqual(next.items[0].id, first[0].id);
    assertLocalCreation(h.c, next.items[0]);
    assertLocalCreation(h.c, next.items[0].children[0]);
    assert.equal(next.items[0].children[0].note, 'Keep note');
    assert.equal(original[0].id, 'tempId_20100102_hash_abcde');
  } finally { h.close(); }
});
test('independent JSON selections may repeat source IDs without merging parent and child selections', async () => {
  const h = harness();
  try {
    const child = { id: 'same', title: 'Book', url: 'https://example.test', dateAdded: 1234 };
    const result = await h.c.importJsonBookmarks(JSON.stringify([{ id: 'folder', title: 'Folder', children: [child] }, child, { ...child, title: 'Another section' }]), 'selection.json', { suppressSave: true });
    const items = result.section.items;
    const leaves = [items[0].children[0], items[1], items[2]];
    assert.equal(new Set(leaves.map(item => item.id)).size, 3);
    assert.equal(leaves[0].parentId, items[0].id);
    leaves.forEach(item => assertLocalCreation(h.c, item));
  } finally { h.close(); }
});
test('ambiguous IDs within a source tree fail before any mutation', () => {
  const original = [{ id: 'same', title: 'One' }, { id: 'same', title: 'Two' }];
  assert.throws(() => Identity.context().items(original, 's'), /Duplicate item ID/);
  assert.equal(original[0].id, 'same');
});

test('scope marker survives serialization, including invalid input that must not become a legacy package', () => {
  const h = harness();
  try {
    for (const value of ['full', 'subset', 'invalid', null]) {
      const restored = h.c.__readBcsCanvasPayload(h.c.__formatObsidianCanvasJson({ nodes: [], edges: [], packageScope: value }));
      assert.equal(restored.packageScope, value);
    }
    assert.equal(h.c.__readBcsCanvasPayload(h.c.__formatObsidianCanvasJson({ nodes: [], edges: [] })).packageScope, undefined);
  } finally { h.close(); }
});
test('mixed JSON/HTML batch shares allocation and resolves an explicitly supplied copy dependency', async () => {
  const h = harness();
  try {
    const file = (name, data) => ({ name, text: async () => typeof data === 'string' ? data : JSON.stringify(data) });
    const imports = [
      file('永久栏目2.json', { sectionType: 'permanent', anchorOnly: true, fileRole: 'copy-anchor', inheritFrom: 'Permanent/永久栏目1.json', descriptionMd: 'Copy description' }),
      file('永久栏目1.json', { sectionType: 'permanent', tree: tree() }),
      file('links.html', '<DL><DT><A HREF="https://example.test">Link</A></DL>'),
      file('legacy.HTM', '<DL><DT><A HREF="https://legacy.test">Legacy</A></DL>'),
      file('bad.json', 'broken')
    ];
    const result = await h.c.__importBookmarkFilesBatch('mixed', imports);
    assert.equal(result.importedFiles, 4);
    assert.equal(result.failedFiles, 1);
    assert.equal(h.state.tempSections[0].descriptionMd, 'Copy description');
    const ids = h.state.tempSections.flatMap(section => [section.id, ...section.items.flatMap(item => [item.id, ...(item.children || []).map(child => child.id)])]);
    assert.equal(new Set(ids).size, ids.length);
    assertLocalCreation(h.c, h.state.tempSections[2].items[0]);
    assertLocalCreation(h.c, h.state.tempSections[3].items[0]);
  } finally { h.close(); }
});
test('search indexes identical legacy IDs separately by source section', () => {
  const h = harness();
  try {
    Object.assign(h.c, {
      getTempSectionSearchLabel: () => '', getTempSectionOriginDisplayIndex: () => 1,
      getTempSectionSearchColor: () => 'red', getCanvasSearchBoxMetrics: () => ({ x: 0, y: 0, w: 1, h: 1 }),
      normalizeNoteForSearch: s => s || '', normalizeNoteColorForSearch: s => s || 'orange'
    });
    vm.runInContext(extract(read('search/search.js'), 'parseTempSectionSlice'), h.c);
    const db = { bookmarkIndex: [], structureIndex: [], descriptionIndex: [], itemById: new Map() };
    for (const sectionId of ['a', 'b']) h.c.parseTempSectionSlice({ id: sectionId, title: sectionId, items: [{ id: 'same', title: sectionId, type: 'folder', children: [{ id: 'child', title: sectionId, url: 'https://example.test' }] }] }, db, {}, false, { value: 0 });
    assert.equal(db.bookmarkIndex.length, 4);
    assert.equal(db.itemById.get(JSON.stringify(['temporary', 'a', 'same'])).title, 'a');
    assert.equal(db.itemById.get(JSON.stringify(['temporary', 'b', 'same'])).title, 'b');
    assert.equal(db.itemById.has('same'), false);
  } finally { h.close(); }
});
test('large independent import preserves all 10000 entries without merging equal URLs', () => {
  const entries = Array.from({ length: 10000 }, (_, i) => ({ id: `old-${i}`, title: String(i), url: 'https://same.test', dateAdded: 1700000000000 }));
  const ctx = Identity.context();
  const first = ctx.items(entries, 'a'), second = ctx.items(entries, 'b');
  const ids = new Set([...first.items, ...second.items].map(item => item.id));
  assert.equal(ids.size, 20000);
  assert.equal(first.items[9999].dateAdded, undefined);
});

test('overwrite rebuild and incremental restore retain stable IDs through real BCS normalization', async () => {
  const h = harness();
  try {
    let live = [{ id: '0', title: '', children: [{ id: '1', parentId: '0', title: 'Folder', folderType: 'bookmarks-bar', children: [] }] }];
    let nextId = 10, creates = 0, savedContent = null, savedState = null;
    const lookup = id => { const stack = [...live]; while (stack.length) { const node = stack.pop(); if (node.id === id) return node; stack.push(...(node.children || [])); } };
    h.c.chrome = { runtime: {}, storage: { local: { set: (_data, cb) => cb() } }, bookmarks: {
      getTree: cb => cb(structuredClone(live)),
      create: (info, cb) => { const node = { ...info, id: String(nextId++), dateAdded: 1800000000000, ...(info.url ? {} : { children: [] }) }; lookup(info.parentId).children.push(node); creates++; cb(structuredClone(node)); },
      remove: (id, cb) => { const node = lookup(id); const parent = lookup(node.parentId); parent.children = parent.children.filter(n => n.id !== id); cb(); },
      removeTree: (id, cb) => h.c.chrome.bookmarks.remove(id, cb),
      update: (id, patch, cb) => { Object.assign(lookup(id), patch); cb(structuredClone(lookup(id))); }
    } };
    const bridge = h.c.CanvasProtocolBridge;
    const storage = {};
    h.c.__bcsStorageGet = async keys => Object.fromEntries(keys.map(key => [key, structuredClone(storage[key])]));
    h.c.__bcsStorageSet = async values => { Object.assign(storage, structuredClone(values)); return true; };
    bridge.saveCanvasTempStateToBcsStorage = async state => { savedState = structuredClone(state); return true; };
    const tempState = { sections: [{ id: 'keep-section', items: [{ id: 'keep-book', url: 'https://local.test', creationTime: { precision: 'unknown' } }] }], mdNodes: [], edges: [] };
    const payload = { parsedTempState: tempState, parsedStorage: { 'bcs:canvas': JSON.stringify({ packageScope: 'full', nodes: [], edges: [] }), 'bcs:perm:main': { tree: tree() } }, threshold: 0, skipBackupWrite: true, deferRuntimeApply: true };
    await h.c.__performOverwriteImport(payload);
    savedContent = await bridge.readPermanentMainContentFromBcs();
    assert.equal(creates, 2);
    assert.equal(savedState.sections[0].items[0].id, 'keep-book');
    const known = savedContent.identityMap.find(e => e.syncId === 'sync-book');
    const unknown = savedContent.identityMap.find(e => e.syncId === 'sync-unknown');
    assert.ok(known && unknown);
    assert.equal(known.creationTime, undefined);
    assert.notEqual(known.id, known.syncId);
    const prior = structuredClone(savedContent.identityMap);
    await h.c.__performOverwriteImport({ ...payload, threshold: 500 });
    savedContent = await bridge.readPermanentMainContentFromBcs();
    assert.equal(creates, 2, 'incremental restore reuses live Chrome nodes');
    assert.deepEqual(plain(savedContent.identityMap), plain(prior));
    const exported = h.c.__buildPermanentMainSyncPayload(savedContent);
    assert.equal(exported.tree.children[0].children[0].id, 'sync-book');
    assert.equal(exported.tree.children[0].children[1].id, 'sync-unknown');
  } finally { h.close(); }
});

test('selective GitHub pull downloads the copy dependency inside the selected package', async () => {
  const h = harness();
  try {
    const src = read('transfer_AI_sync/github-package-transfer.js');
    Object.assign(h.c, { t: (_zh, en) => en, normalizeRepoPath: p => String(p || '').replace(/^\/+|\/+$/g, ''), getPathLeaf: p => String(p).split('/').pop(), joinRepoPath: (...parts) => parts.filter(Boolean).join('/'), updateProgress() {} });
    for (const name of ['getRepoPathDir', 'resolveCanvasNodeRepoPath', 'encodeUtf8Text', 'getCanvasJsonText', 'arrangeSelectiveNodesInGrid', 'buildFilteredSelectiveCanvasData', 'buildSelectivePullFolderMap']) vm.runInContext(extract(src, name), h.c);
    const downloaded = [];
    h.c.downloadRemoteFilesToFolderMap = async ({ files }) => { downloaded.push(...files.map(f => f.path)); return new h.c.Map(files.map(f => [f.path, new TextEncoder().encode(JSON.stringify({ sectionType: 'permanent', tree: tree() }))])); };
    const selected = [{ id: 'permanent-section-copy-b', path: 'packages/sample/Permanent/copy.json', contentBytes: new Uint8Array(new TextEncoder().encode(JSON.stringify({ sectionType: 'permanent', anchorOnly: true, inheritFrom: 'Permanent/main.json' }))) }];
    const plan = { rootPath: 'packages/sample', canvasPath: 'packages/sample/sample.canvas', remoteFiles: [{ path: 'packages/sample/Permanent/main.json' }], canvasData: { packageScope: 'full', nodes: [{ id: 'permanent-section-copy-b', type: 'file', file: 'Permanent/copy.json' }, { id: 'permanent-section', type: 'file', file: 'Permanent/main.json' }], edges: [] } };
    const result = await h.c.buildSelectivePullFolderMap({ api: {}, config: {}, plan, selectedItems: selected });
    assert.deepEqual(downloaded, ['packages/sample/Permanent/main.json']);
    const canvas = JSON.parse(new TextDecoder().decode(result.get(plan.canvasPath)));
    assert.equal(canvas.packageScope, 'subset');
    assert.deepEqual(canvas.nodes.map(n => n.id), ['permanent-section-copy-b']);
  } finally { h.close(); }
});
test('standalone copy export keeps its own BCS description, actual slot and full tree', async () => {
  const h = harness();
  try {
    const src = read('bookmark_tree_context_menu.js');
    for (const name of ['__getBookmarkTreeObjectPermanentCopySlot', '__buildPermanentObjectJsonPayload']) vm.runInContext(extract(src, name), h.c);
    h.c.CanvasModule = { ensurePermanentSectionCopyDisplayIndexes: () => [{ id: 'copy-c', displayIndex: 2 }] };
    h.c.CanvasProtocolBridge.ensurePermanentMainContentInBcs = async () => ({ tree: tree(), identityMap: [] });
    h.c.CanvasProtocolBridge.buildPermanentMainSyncPayload = content => ({ ...content, slot: 'A', fileRole: 'primary', descriptionMd: 'Main description' });
    h.c.__bcsStorageGet = async () => ({ 'bcs:perm:copy-copy-c': { descriptionMd: 'Saved copy description' } });
    h.c.localStorage.setItem('bcs:perm:tip-copy-copy-c', 'Old local description');
    const result = await h.c.__buildPermanentObjectJsonPayload({ type: 'permanent-copy', copyId: 'copy-c' });
    assert.equal(result.slot, 'C');
    assert.equal(result.fileRole, 'standalone');
    assert.equal(result.descriptionMd, 'Saved copy description');
    assert.equal(result.tree.children[0].children.length, 2);
    assert.equal(result.anchorOnly, undefined);
  } finally { h.close(); }
});

function installLineageFunctions(h) {
  Object.assign(h.c, {
    getTempSectionLabel: section => section.label || '',
    __isTempSectionManuallyLocked: section => !!section.colorLocked,
    __isTempSectionColorLocked: section => !!section.colorLocked,
    updateTempSectionColor: (section, color) => { section.color = color; },
    escapeRegExp: text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  });
  for (const name of ['getTempSectionLineageScope', 'getParentLabel', 'getParentTempSection', 'buildTempSectionLabelMap', 'isDescendantLabel', 'hasLockedAncestor', 'propagateTempSectionColor', 'syncTempSectionColorFromParent', 'getSplitTempSectionLabel']) {
    vm.runInContext(extract(read('bookmark_canvas_module.js'), name), h.c);
  }
}
function lineageChain() {
  return ['A-1', 'A-1-1', 'A-1-1-1'].map(label => ({
    id: `temp-section-${label}`, label, tempKind: 'regular', title: label,
    color: 'red', items: [{ id: `book-${label}`, title: 'Book', url: 'https://example.test' }]
  }));
}
test('original chain and two snapshot imports retain independent color and unlock behavior after BCS reload', async () => {
  const h = harness();
  try {
    installLineageFunctions(h);
    const original = lineageChain();
    h.state.tempSections.push(...original);
    const batches = [original];
    for (let i = 0; i < 2; i++) {
      const input = new h.c.Map();
      input.set('chain.canvas', new TextEncoder().encode(JSON.stringify({ packageScope: 'subset', nodes: original.map(s => ({ id: s.id, type: 'file', file: `Temporary/${s.label}.json` })), edges: [] })));
      for (const section of original) input.set(`Temporary/${section.label}.json`, new TextEncoder().encode(JSON.stringify(h.c.__buildTempSectionJsonProtocol(section))));
      const parsed = await h.c.parseCanvasPackageFromFolderFiles(input, 'chain');
      const imported = h.c.__remapImportedData(parsed.tempState, parsed.storage, parsed.primaryState).remappedNodes.tempSections;
      // Exercise the payload written to BCS and the runtime reconstruction used on reload.
      const restored = imported.map(section => h.c.__buildRuntimeTempSectionFromProtocol(JSON.parse(JSON.stringify(h.c.__buildBcsSectionPayloadFromSection(section))), { sectionId: section.id, color: 'red' }));
      h.state.tempSections.push(...restored);
      batches.push(restored);
    }
    assert.equal(new Set(batches.map(batch => batch[0].lineageScope || '')).size, 3);
    for (const [index, batch] of batches.entries()) {
      const [parent, child, grandchild] = batch;
      assert.deepEqual(Array.from(batch, s => s.label), ['A-1', 'A-1-1', 'A-1-1-1']);
      assert.equal(h.c.getParentTempSection(child), parent);
      assert.equal(h.c.getParentTempSection(grandchild), child);
      parent.color = `color-${index}`;
      h.c.propagateTempSectionColor(parent, parent.color);
      assert.equal(child.color, parent.color);
      assert.equal(grandchild.color, parent.color);
      child.colorLocked = true;
      parent.color = `locked-${index}`;
      h.c.propagateTempSectionColor(parent, parent.color);
      assert.equal(child.color, `color-${index}`);
      assert.equal(grandchild.color, `color-${index}`, 'locked ancestor blocks descendants');
      child.colorLocked = false;
      assert.equal(h.c.syncTempSectionColorFromParent(child), true);
      assert.equal(child.color, parent.color);
      assert.equal(grandchild.color, parent.color);
      assert.equal(h.c.getSplitTempSectionLabel(parent), 'A-1-2');
    }
    batches.forEach((batch, i) => batch.forEach(section => assert.equal(section.color, `locked-${i}`)));
    const reimported = h.c.__remapImportedData({ sections: h.state.tempSections, mdNodes: [], edges: [] }, {}).remappedNodes.tempSections;
    assert.equal(new Set(reimported.map(s => s.lineageScope)).size, 3, 'exporting several independent chains must not merge their scopes');
    for (const section of reimported) assert.ok(!batches.some(batch => batch[0].lineageScope === section.lineageScope));
  } finally { h.close(); }
});

test('single JSON imports cannot attach to an existing chain; batch imports retain their own parent', async () => {
  const h = harness();
  try {
    installLineageFunctions(h);
    const originals = lineageChain();
    h.state.tempSections.push(...originals);
    const payload = section => JSON.stringify(h.c.__buildTempSectionJsonProtocol(section));
    const first = await h.c.importJsonBookmarks(payload(originals[0]), 'parent.json', { suppressSave: true });
    const second = await h.c.importJsonBookmarks(payload(originals[1]), 'child.json', { suppressSave: true });
    assert.notEqual(first.section.lineageScope, second.section.lineageScope);
    assert.equal(h.c.getParentTempSection(second.section), null, 'a separately imported child has no implicit external parent');
    const file = section => ({ name: `${section.label}.json`, text: async () => payload(section) });
    const before = h.state.tempSections.length;
    await h.c.__importBookmarkFilesBatch('json', originals.map(file));
    const [parent, child] = h.state.tempSections.slice(before);
    assert.equal(h.c.getParentTempSection(child), parent);
    h.c.propagateTempSectionColor(originals[0], 'blue');
    assert.equal(originals[1].color, 'blue');
    assert.notEqual(child.color, 'blue');
    h.c.propagateTempSectionColor(parent, 'green');
    assert.equal(child.color, 'green');
    assert.equal(originals[1].color, 'blue');
    h.state.tempSections.push({ ...parent, id: 'ambiguous-parent' });
    assert.equal(h.c.getParentTempSection(child), null, 'same-scope ambiguity remains safe');
  } finally { h.close(); }
});

test('splitting an imported section inherits its scope and counts only its own siblings', async () => {
  const h = harness();
  try {
    installLineageFunctions(h);
    const parent = { ...lineageChain()[0], lineageScope: 'imported-scope' };
    h.state.tempSections.push(parent, { id: 'other', label: 'A-1-99' });
    Object.assign(h.c, {
      getTempSection: id => h.state.tempSections.find(s => s.id === id),
      getCanvasAppearanceSettings: () => ({}), getDefaultTempSectionTitle: () => 'Child',
      __resolveTempSplitTitle: () => '', allocateTempSectionId: meta => `split-${meta.label}`,
      getGridSnappedCanvasPosition: (x, y) => ({ x, y }), shouldAutoLinkTempSplit: () => false,
      resolveBookmarkNode: async () => ({ title: 'Book', url: 'https://example.test' }),
      convertBookmarkNodeToTempItem: node => node, __collapseTempFolderRecursively() {},
      scheduleDormancyUpdate() {}, saveCanvasSectionDelta() {}
    });
    vm.runInContext(extract(read('bookmark_canvas_module.js'), 'createTempNode'), h.c);
    const id = await h.c.createTempNode({ source: 'temporary', sectionId: parent.id }, 0, 0);
    const child = h.c.getTempSection(id);
    assert.equal(child.label, 'A-1-1');
    assert.equal(child.lineageScope, parent.lineageScope);
    assert.equal(h.c.getParentTempSection(child), parent);
    h.c.propagateTempSectionColor(parent, 'blue');
    assert.equal(child.color, 'blue');
    assert.notEqual(h.state.tempSections[1].color, 'blue');
  } finally { h.close(); }
});

test('automatic package wrapper allocation avoids existing and imported IDs and reuses an enclosing group', async () => {
  const h = harness();
  try {
    const tokens = ['taken', 'incoming', 'fresh'];
    Object.defineProperty(h.c.crypto, 'randomUUID', { configurable: true, value: () => tokens.shift() || 'unused' });
    h.state.mdNodes.push({ id: 'card-group-taken' });
    h.c.__remapImportedData = () => ({ remappedNodes: { tempSections: [], mdNodes: [{ id: 'card-group-incoming', x: 0, y: 0, width: 100, height: 100 }] }, remappedEdges: [], remappedScrolls: {} });
    h.c.calculateUnifiedCanvasImportPlacement = () => ({ x: 0, y: 0 });
    h.c.saveCanvasManifestOnly = async () => true;
    await h.c.__processImportedPackage({}, {}, {}, 'test', null, { deferRuntimeRender: true });
    assert.equal(h.state.mdNodes[0].id, 'card-group-fresh');
    assert.equal(new Set(h.state.mdNodes.map(n => n.id)).size, h.state.mdNodes.length);
    const group = { id: 'enclosing-group', subtype: 'card-group', x: 0, y: 0, width: 300, height: 300 };
    h.c.__remapImportedData = () => ({ remappedNodes: { tempSections: [], mdNodes: [group] }, remappedEdges: [], remappedScrolls: {} });
    const count = h.state.mdNodes.length;
    await h.c.__processImportedPackage({}, {}, {}, 'test', null, { deferRuntimeRender: true });
    assert.equal(h.state.mdNodes.length, count + 1);
    assert.equal(h.state.mdNodes.at(-1), group);
  } finally { h.close(); }
});

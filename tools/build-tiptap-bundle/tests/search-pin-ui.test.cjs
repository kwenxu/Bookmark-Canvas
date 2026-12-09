const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const historyRoot = path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html');
const directorySource = fs.readFileSync(path.join(historyRoot, 'canvas_sidebar_directory.js'), 'utf8');
const searchSource = fs.readFileSync(path.join(historyRoot, 'search/search.js'), 'utf8');
const pinKey = 'bcs:sidebar:directory_pinned_keys';

function extract(name) {
  const start = searchSource.indexOf(`function ${name}(`);
  const end = searchSource.indexOf('\n}', start);
  assert.ok(start >= 0 && end >= 0, name);
  return searchSource.slice(start, end + 2);
}

function createHarness() {
  const dom = new JSDOM('<!doctype html><div id="results" class="search-results-panel visible" data-panel-type="results"></div>', { url: 'https://canvas.test/' });
  const { window } = dom;
  const state = { tempSections: [], mdNodes: [], edges: [], permanentLayout: {} };
  window.CanvasModule = { CanvasState: state };
  const panel = window.document.getElementById('results');
  const context = vm.createContext({
    window, document: window.document, localStorage: window.localStorage,
    CustomEvent: window.CustomEvent, console, Set, Map, URL, currentLang: 'zh_CN',
    CanvasState: state,
    getSearchResultsPanel: () => panel,
    getSavedTabulatorColumnWidths: () => ({}),
    applyTabulatorColumnOrder: cols => cols,
    formatCanvasTabulatorRowIndexCell: () => '',
    getPermanentCopyShellsForSearch: () => [{ copyId: 'copy-with-hyphens', displayIndex: 2 }],
    getPermanentCopySearchDisplayIndex: copy => copy.displayIndex,
    searchUiState: { activeMode: 'bookmark' },
    escapeHtml: text => String(text).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]),
  });
  vm.runInContext(directorySource, context);
  const names = [
    'formatPermanentCopyAlphaLabel', 'getPermanentCopyLabelForBookmarkSearch',
    'refreshCanvasSearchPinnedSnapshot', 'getCanvasSearchPinTarget',
    'isCanvasSearchTargetPinned', 'renderCanvasSearchLocationPinHtml',
    'renderCanvasSearchPinIndicatorHtml', 'syncCanvasSearchPinIndicators',
    'buildCanvasSearchPinColumn',
    'renderCanvasBookmarkLocationsHtml', 'renderCanvasTableBookmarkLocationsHtml',
    'isCanvasCardGroupSearchResult', 'formatCanvasSearchVisitCount', 'getCanvasTabulatorColumns',
  ];
  const eventStart = searchSource.indexOf("if (typeof window !== 'undefined'", searchSource.indexOf('function buildCanvasSearchPinColumn('));
  const eventEnd = searchSource.indexOf('\nfunction renderCanvasBookmarkLocationsHtml(', eventStart);
  vm.runInContext(`let canvasSearchPinnedSnapshot = null;\n${names.map(extract).join('\n')}\n${searchSource.slice(eventStart, eventEnd)}`, context);
  return {
    context, state, window, panel,
    directory: window.CanvasSidebarDirectory,
    pin: keys => window.localStorage.setItem(pinKey, JSON.stringify(keys)),
    close: () => window.close(),
  };
}

function section(id, x = 800) {
  return { id, title: id, label: id, x, y: 30, width: 60, height: 60, items: [] };
}

test('snapshot resolves nested keys, copies and each entity kind without a rendered directory', () => {
  const h = createHarness();
  try {
    h.state.tempSections.push(section('temp-with-hyphens', 30));
    h.state.mdNodes.push(
      { id: 'outer-group', subtype: 'card-group', label: 'Outer', x: 0, y: 0, width: 500, height: 500 },
      { id: 'inner-group', subtype: 'card-group', label: 'Inner', x: 10, y: 10, width: 150, height: 150 },
      { id: 'blank-with-hyphens', title: 'Blank', text: 'Body', x: 900, y: 0, width: 60, height: 60 }
    );
    h.state.edges.push({ id: 'edge-with-hyphens', label: 'Edge', fromNode: 'blank-with-hyphens', toNode: 'temp-with-hyphens' });
    h.window.localStorage.setItem('bcs:perm:copies', JSON.stringify([{ id: 'copy-with-hyphens', displayIndex: 2 }]));
    const tempNode = h.directory.findDirectoryNodeByTarget('temp-section', 'temp-with-hyphens');
    assert.match(tempNode.key, /group-/);
    h.pin([tempNode.key, 'permanent-main', 'permanent-copy-copy-with-hyphens', 'blank-blank-with-hyphens', 'card-group-item-outer-group', 'edge-labeled-edge-with-hyphens', 'temp-missing']);
    const storagePrototype = Object.getPrototypeOf(h.window.localStorage);
    const originalGetItem = storagePrototype.getItem;
    let reads = 0;
    storagePrototype.getItem = function (key) {
      if (key === pinKey) reads++;
      return originalGetItem.call(this, key);
    };
    const snapshot = h.directory.getPinnedEntitySnapshot();
    assert.equal(reads, 1);
    assert.equal(snapshot.permanentMain, true);
    assert.deepEqual([...snapshot.permanentCopies], ['copy-with-hyphens']);
    assert.deepEqual([...snapshot.tempSections], ['temp-with-hyphens']);
    assert.deepEqual([...snapshot.mdNodes], ['blank-with-hyphens']);
    assert.deepEqual([...snapshot.cardGroups], ['outer-group']);
    assert.deepEqual([...snapshot.edges], ['edge-with-hyphens']);
    h.state.tempSections.length = 0;
    assert.equal(h.directory.getPinnedEntitySnapshot().tempSections.size, 0);
  } finally { h.close(); }
});

test('pinning a group marks the group itself and does not mark every contained card', () => {
  const h = createHarness();
  try {
    h.state.tempSections.push(section('inside', 30));
    h.state.mdNodes.push({ id: 'group', subtype: 'card-group', label: 'Group', x: 0, y: 0, width: 200, height: 200 });
    h.pin(['card-group-item-group']);
    const snapshot = h.directory.getPinnedEntitySnapshot();
    assert.equal(snapshot.cardGroups.has('group'), true);
    assert.equal(snapshot.tempSections.has('inside'), false);
    h.pin(['folder-temporary']);
    assert.equal(h.directory.getPinnedEntitySnapshot().tempSections.size, 0);
  } finally { h.close(); }
});

test('bookmark table and grid mark each host independently, with no bookmark pin buttons', () => {
  const h = createHarness();
  try {
    h.state.tempSections.push(section('pinned'), section('other'));
    h.window.localStorage.setItem('bcs:perm:copies', JSON.stringify([{ id: 'copy-with-hyphens', displayIndex: 2 }]));
    h.pin(['temp-pinned', 'permanent-copy-copy-with-hyphens']);
    h.context.refreshCanvasSearchPinnedSnapshot();
    const locations = [
      { id: 'bookmark', source: 'permanent', copyId: null, label: '#A' },
      { id: 'bookmark', source: 'permanent', copyId: 'copy-with-hyphens', label: '#B' },
      { id: 'bookmark', source: 'temporary', sectionId: 'pinned', label: '1', title: 'Pinned' },
      { id: 'bookmark', source: 'temporary', sectionId: 'other', label: '2', title: 'Other' },
    ];
    const item = { id: 'bookmark', type: 'bookmark-item', locations };
    const tableHtml = locations.map(loc => h.context.renderCanvasTableBookmarkLocationsHtml([loc], true, item)).join('');
    for (const html of [tableHtml, h.context.renderCanvasBookmarkLocationsHtml(item, { isZh: true })]) {
      h.panel.innerHTML = html;
      const markers = [...h.panel.querySelectorAll('.canvas-search-location-pin')];
      assert.ok(markers.some(el => el.dataset.pinKind === 'permanent-main' && el.hidden));
      assert.ok(markers.some(el => el.dataset.pinId === 'copy-with-hyphens' && !el.hidden));
      assert.ok(markers.some(el => el.dataset.pinId === 'pinned' && !el.hidden));
      assert.ok(markers.some(el => el.dataset.pinId === 'other' && el.hidden));
      assert.equal(h.panel.querySelector('.canvas-search-pin-btn'), null);
      for (const marker of markers) assert.equal(marker.parentElement.firstElementChild, marker);
    }
    assert.equal(h.context.renderCanvasSearchPinIndicatorHtml(item, true), '');
  } finally { h.close(); }
});

test('only card and description tables get a pin column, and anchors have no control', () => {
  const h = createHarness();
  try {
    for (const mode of ['structure', 'description', 'bookmark']) {
      const columns = h.context.getCanvasTabulatorColumns(true, mode, []);
      const pinColumns = columns.filter(col => col.field === 'pinned');
      assert.equal(pinColumns.length, mode === 'bookmark' ? 0 : 1);
      if (pinColumns.length) {
        assert.equal(pinColumns[0].headerSort, false);
        assert.equal(pinColumns[0].cellClick, undefined);
        const html = pinColumns[0].formatter({ getData: () => ({ rawItem: { id: 'card', type: 'temp-section' } }) });
        h.panel.innerHTML = html;
        assert.equal(h.panel.querySelector('.canvas-search-pin-indicator').hidden, true);
        assert.equal(h.panel.querySelector('button, [tabindex], [aria-pressed]'), null);
      }
    }
    assert.equal(h.context.renderCanvasSearchPinIndicatorHtml({ type: 'anchor', id: 'anchor' }, true), '');
    assert.equal(h.context.renderCanvasSearchPinIndicatorHtml({ type: 'group-result', id: 'group-aggregation-result' }, true), '');
  } finally { h.close(); }
});

test('read-only indicators follow same-window and storage changes without changing pin data', () => {
  const h = createHarness();
  try {
    h.state.tempSections.push(section('card'));
    h.context.refreshCanvasSearchPinnedSnapshot();
    h.panel.innerHTML = h.context.renderCanvasSearchPinIndicatorHtml({ type: 'temp-section', id: 'card', title: 'Card' }, true)
      + h.context.renderCanvasSearchLocationPinHtml({ source: 'temporary', sectionId: 'card' });
    const indicator = h.panel.querySelector('.canvas-search-pin-indicator');
    const marker = h.panel.querySelector('.canvas-search-location-pin');
    assert.equal(indicator.hidden, true);
    h.pin(['temp-card']);
    h.window.dispatchEvent(new h.window.CustomEvent('canvas-directory-pinned-keys-changed'));
    assert.equal(indicator.hidden, false);
    assert.equal(marker.hidden, false);
    indicator.click();
    indicator.querySelector('i').click();
    assert.deepEqual(JSON.parse(h.window.localStorage.getItem(pinKey)), ['temp-card']);
    assert.equal(h.panel.querySelector('button, [tabindex], [aria-pressed]'), null);
    h.pin([]);
    h.window.dispatchEvent(new h.window.CustomEvent('canvas-directory-pinned-keys-changed'));
    assert.equal(indicator.hidden, true);
    assert.equal(marker.hidden, true);
    h.pin(['temp-card']);
    h.window.dispatchEvent(new h.window.StorageEvent('storage', { key: pinKey }));
    assert.equal(indicator.hidden, false);
    h.pin([]);
    h.window.dispatchEvent(new h.window.StorageEvent('storage', { key: 'unrelated' }));
    assert.equal(indicator.hidden, false);
    h.window.dispatchEvent(new h.window.StorageEvent('storage', { key: pinKey }));
    assert.equal(indicator.hidden, true);
    assert.equal(h.panel.querySelector('.canvas-search-pin-indicator'), indicator);
  } finally { h.close(); }
});

test('moved nested pins still resolve to the child, and deleted children never pin the parent', () => {
  const h = createHarness();
  try {
    h.state.tempSections.push(section('child-with-hyphens', 30));
    const group = { id: 'parent-with-hyphens', subtype: 'card-group', label: 'Parent', x: 0, y: 0, width: 200, height: 200 };
    h.state.mdNodes.push(group);
    const key = h.directory.findDirectoryNodeByTarget('temp-section', 'child-with-hyphens').key;
    assert.match(key, /group-/);
    h.pin([key]);
    h.state.tempSections[0].x = 800;
    let snapshot = h.directory.getPinnedEntitySnapshot();
    assert.equal(snapshot.tempSections.has('child-with-hyphens'), true);
    assert.equal(snapshot.cardGroups.size, 0);
    h.state.tempSections.length = 0;
    snapshot = h.directory.getPinnedEntitySnapshot();
    assert.equal(snapshot.tempSections.size, 0);
    assert.equal(snapshot.cardGroups.size, 0);
  } finally { h.close(); }
});

test('bucket markers follow membership while entity indicators show only direct pins', () => {
  const h = createHarness();
  try {
    h.state.tempSections.push({ ...section('first'), label: 'A-1' }, { ...section('second'), label: 'A-2' });
    h.pin(['temp-split-bucket-A']);
    h.context.refreshCanvasSearchPinnedSnapshot();
    const snapshot = h.directory.getPinnedEntitySnapshot();
    assert.equal(snapshot.tempSections.has('first'), true);
    assert.equal(snapshot.tempSections.has('second'), true);
    h.panel.innerHTML = h.context.renderCanvasSearchPinIndicatorHtml({ type: 'temp-section', id: 'first' }, true)
      + h.context.renderCanvasSearchLocationPinHtml({ source: 'temporary', sectionId: 'first' });
    const indicator = h.panel.querySelector('.canvas-search-pin-indicator');
    assert.equal(indicator.hidden, true);
    assert.equal(h.panel.querySelector('.canvas-search-location-pin').hidden, false);
    h.pin(['temp-split-bucket-A', 'temp-first']);
    h.window.dispatchEvent(new h.window.CustomEvent('canvas-directory-pinned-keys-changed'));
    assert.equal(indicator.hidden, false);
    assert.equal(h.panel.querySelector('button, [tabindex], [aria-pressed]'), null);
  } finally { h.close(); }
});

test('snapshot caches unchanged structure, exposes isPinned, and formats copy #AA beyond 26 slots', () => {
  const h = createHarness();
  try {
    h.state.tempSections.push({ ...section('first', 30), label: 'A-1' });
    h.pin(['permanent-main', 'temp-split-bucket-A']);
    const firstSnap = h.directory.getPinnedEntitySnapshot();
    const secondSnap = h.directory.getPinnedEntitySnapshot();
    assert.equal(firstSnap, secondSnap);
    assert.equal(firstSnap.isPinned('permanent-main', '', true), true);
    assert.equal(firstSnap.isPinned('temp-section', 'first', false), true);
    assert.equal(firstSnap.isPinned('temp-section', 'first', true), false);

    h.state.tempSections[0].x = 400;
    const movedSnap = h.directory.getPinnedEntitySnapshot();
    assert.notEqual(movedSnap, firstSnap);

    h.context.getPermanentCopyShellsForSearch = () => [{ copyId: 'copy-aa', displayIndex: 27 }];
    assert.equal(h.context.getPermanentCopyLabelForBookmarkSearch('copy-aa'), '#AA');
    const html = h.context.renderCanvasBookmarkLocationsHtml({
      id: 'bm',
      type: 'bookmark-item',
      locations: [{ id: 'bm', source: 'permanent', copyId: null, label: '#A' }],
    }, { isZh: true });
    assert.match(html, /#AA/);
    assert.doesNotMatch(html, /#\[/);
  } finally { h.close(); }
});

test('refresh invalidates search caches immediately even when the directory is not rendered', () => {
  const h = createHarness();
  try {
    h.state.mdNodes.push({ id: 'group', subtype: 'card-group', label: 'Group', x: 0, y: 0, width: 200, height: 200 });
    h.window.localStorage.setItem('bcs:perm:copies', JSON.stringify([{ id: 'copy', displayIndex: 1 }]));
    const copy = h.window.document.createElement('div');
    copy.className = 'permanent-bookmark-section permanent-section-copy';
    copy.dataset.permanentSectionCopyId = 'copy';
    copy.style.cssText = 'left: 20px; top: 20px; width: 60px; height: 60px';
    h.window.document.body.appendChild(copy);
    h.pin(['permanent-copy-copy']);
    const scope = { kind: 'md-node', id: 'group', source: 'directory', directoryKey: 'card-group-item-group' };
    const first = h.directory.getPinnedEntitySnapshot();
    assert.ok(h.directory.resolveAreaSearchScope(scope).memberIds.includes('copy'));
    assert.equal(h.directory.getPinnedEntitySnapshot(), first);

    // The directory reads live copy geometry; the persisted shell is unchanged.
    copy.style.left = '400px';
    h.directory.refresh();
    assert.equal(h.directory.resolveAreaSearchScope(scope).memberIds.includes('copy'), false);
    const refreshed = h.directory.getPinnedEntitySnapshot();
    assert.notEqual(refreshed, first);
    assert.equal(refreshed.isPinned('permanent-copy', 'copy', true), true);
    assert.equal(h.directory.getPinnedEntitySnapshot(), refreshed, 'unchanged reads still reuse the cache');

    copy.style.left = '20px';
    h.directory.refresh({ force: true });
    assert.ok(h.directory.resolveAreaSearchScope(scope).memberIds.includes('copy'));
  } finally { h.close(); }
});

test('cache fingerprints distinguish delimiters in section labels and titles', () => {
  const h = createHarness();
  try {
    const card = { ...section('card'), label: 'a:b', title: 'c' };
    h.state.tempSections.push(card);
    const scope = { kind: 'temp-section', id: 'card', source: 'directory', directoryKey: 'temp-card' };
    assert.equal(h.directory.resolveAreaSearchScope(scope).label, 'a:b c');
    Object.assign(card, { label: 'a', title: 'b:c' });
    assert.equal(h.directory.resolveAreaSearchScope(scope).label, 'a b:c');
  } finally { h.close(); }
});

test('cache tracks the displayed markdown title beyond blank source lines', () => {
  const h = createHarness();
  try {
    const card = { id: 'card', markdownSource: '\nAlpha', x: 0, y: 0, width: 60, height: 60 };
    h.state.mdNodes.push(card);
    const scope = { kind: 'md-node', id: 'card', source: 'directory', directoryKey: 'blank-card' };
    assert.match(h.directory.resolveAreaSearchScope(scope).label, /Alpha/);
    card.markdownSource = '\nBravo';
    assert.match(h.directory.resolveAreaSearchScope(scope).label, /Bravo/);
    assert.equal(h.directory.getMdNodeTitle(card), 'Bravo');
    card.title = 'Explicit';
    assert.match(h.directory.resolveAreaSearchScope(scope).label, /Explicit/);
    card.title = '';
    assert.match(h.directory.resolveAreaSearchScope(scope).label, /Bravo/);
  } finally { h.close(); }
});

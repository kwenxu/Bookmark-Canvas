const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const historyRoot = path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html');
const directorySource = fs.readFileSync(path.join(historyRoot, 'canvas_sidebar_directory.js'), 'utf8');
const searchSource = fs.readFileSync(path.join(historyRoot, 'search/search.js'), 'utf8');
const membershipSource = fs.readFileSync(path.join(historyRoot, 'canvas_groups/card_group_membership.js'), 'utf8');

function extractSearchFunction(name) {
  const start = searchSource.indexOf(`function ${name}(`);
  const end = searchSource.indexOf('\n}', start);
  assert.ok(start >= 0 && end >= 0, `Missing function: ${name}`);
  return searchSource.slice(start, end + 2);
}

function createHarness() {
  const dom = new JSDOM('<!doctype html><input id="searchInput">', { url: 'https://canvas.test/' });
  const state = { tempSections: [], mdNodes: [], edges: [], permanentLayout: {} };
  const { window } = dom;
  window.CanvasModule = { CanvasState: state };
  const context = vm.createContext({
    window,
    document: window.document,
    localStorage: window.localStorage,
    console,
    Set,
    Map,
    URL,
    currentLang: 'zh_CN',
    CanvasState: state,
    __getRectOfSectionOrNode: node => ({ x: node.x, y: node.y, w: node.width, h: node.height }),
    __rectFullyInside: (inner, outer) => inner.x >= outer.x && inner.y >= outer.y
      && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h,
    searchUiState: { activeMode: 'bookmark', areaSearchScope: null },
    canvasSearchDb: { signature: 'initial', bookmarkIndex: [] },
    activeSearchRenderDb: null,
    getActiveFullscreenSearchScopeForFiltering: () => null,
    hideSearchResultsPanel: () => {},
    getActiveTagBrowseDetailForQuery: () => null,
    getActiveNoteBrowseDetailForQuery: () => null,
    isCanvasNoteSearchQuery: () => false,
    scoreCanvasSearchItem: (item, query) => String(item.__title || '').includes(query) ? 1 : -Infinity,
    getCanvasBookmarkTagsForSearchCached: () => [],
    getCanvasBookmarkNoteForSearchCached: () => '',
    getCanvasBookmarkNoteMetaForSearchCached: () => ({ color: 'orange' }),
    sourceIndex: [],
  });
  vm.runInContext(membershipSource, context);
  vm.runInContext(directorySource, context);
  const functionNames = [
    'createAreaSearchScope', 'refreshAreaSearchScope', 'triggerAreaSearch',
    'updateSearchAreaIndicatorUI', 'searchCanvasAndRender', 'isItemInAreaSearchScope',
    'getCanvasBookmarkBrowseScopeForFiltering', 'getCanvasBookmarkBrowseScopeCacheKey',
    'getCanvasBookmarkBrowseScopedSource', 'resolveDomainSearchScope',
    'getDomainCacheKey', 'extractBookmarkHost', 'getDomainGroupKey',
    'isDomainSearchItemMatched', 'ensureDomainCacheForQuery',
  ];
  vm.runInContext(functionNames.map(extractSearchFunction).join('\n'), context);
  vm.runInContext(`
    function _searchCanvasAndRenderImpl(query) {
      return getCanvasBookmarkBrowseScopedSource(sourceIndex);
    }
    function buildCanvasSearchDb() { return canvasSearchDb; }
  `, context);
  return {
    context,
    state,
    storage: window.localStorage,
    close: () => dom.window.close(),
    enter: (scope) => context.triggerAreaSearch(scope, { silent: true }),
    search: (query = '') => context.searchCanvasAndRender(query),
    scope: () => context.searchUiState.areaSearchScope,
    resolveDomain: () => context.resolveDomainSearchScope(),
    pin: (keys) => window.localStorage.setItem('bcs:sidebar:directory_pinned_keys', JSON.stringify(keys)),
  };
}

function section(id, title = id, x = 0) {
  return { id, title, label: title, x, y: 0, width: 100, height: 100, items: [] };
}

function bookmark(id, sectionId) {
  return { id, sectionId, source: 'temporary', type: 'bookmark-item', nodeType: 'bookmark', title: id, __title: id, url: `https://${id}.example.com/` };
}

test('active pinned search picks up pin changes without re-entering the scope or rendering the directory', () => {
  const harness = createHarness();
  try {
    harness.state.tempSections.push(section('first'), section('second'));
    harness.pin(['temp-first']);
    harness.enter({ kind: 'folder-cluster', id: 'folder-pinned', directoryKey: 'folder-pinned', source: 'directory', memberIds: ['first'] });
    harness.context.sourceIndex = [bookmark('old', 'first'), bookmark('new', 'second')];
    assert.deepEqual(Array.from(harness.search('old').sourceIndex, item => item.id), ['old']);
    const oldKey = harness.search('old').cacheKey;

    harness.pin(['temp-second']);
    harness.search('');
    assert.deepEqual(Array.from(harness.search('new').sourceIndex, item => item.id), ['new']);
    assert.notEqual(harness.search('new').cacheKey, oldKey);
    assert.equal(harness.scope().memberIdSet.has('first'), false);
    assert.equal(harness.scope().memberIdSet.has('second'), true);

    harness.pin([]);
    assert.equal(harness.search('new').sourceIndex.length, 0);
    assert.ok(harness.resolveDomain());
    assert.equal(harness.resolveDomain().memberIds.length, 0);
  } finally {
    harness.close();
  }
});

test('directory categories include new cards, track title changes, and exclude removed cards', () => {
  const harness = createHarness();
  try {
    harness.state.tempSections.push(section('first'));
    harness.enter({ kind: 'folder-cluster', id: 'folder-temporary', directoryKey: 'folder-temporary', source: 'directory', memberIds: ['first'] });
    harness.state.tempSections.push(section('second'));
    harness.context.sourceIndex = [bookmark('added', 'second')];
    assert.equal(harness.search('added').sourceIndex.length, 1);

    harness.enter({ kind: 'temp-section', id: 'second', directoryKey: 'temp-second', source: 'directory', label: 'second', memberIds: ['second'] });
    harness.state.tempSections[1].title = 'Renamed';
    harness.state.tempSections[1].label = 'Renamed';
    harness.search('Renamed');
    assert.match(harness.scope().label, /Renamed/);

    harness.state.tempSections.pop();
    assert.equal(harness.search('added').sourceIndex.length, 0);
    assert.equal(harness.scope().memberIds.length, 0);
    assert.ok(harness.resolveDomain());
  } finally {
    harness.close();
  }
});

test('anchor search refreshes members against the original rectangle after cards move, appear, or disappear', () => {
  const harness = createHarness();
  try {
    harness.state.tempSections.push(section('first'), section('outside', 'outside', 500));
    const rectSnapshot = { x: 0, y: 0, w: 200, h: 200, viewW: 200, viewH: 200, zoom: 1 };
    harness.enter({ kind: 'anchor-viewport', id: 'manual:0', source: 'anchor-viewport', memberIds: ['first'], rectSnapshot });
    harness.context.sourceIndex = [bookmark('old', 'first'), bookmark('moved', 'outside'), bookmark('new', 'added')];
    assert.deepEqual(Array.from(harness.search('old').sourceIndex, item => item.id), ['old']);

    harness.state.tempSections[0].x = 500;
    harness.state.tempSections[1].x = 0;
    harness.state.tempSections.push(section('added'));
    harness.search('');
    assert.deepEqual(Array.from(harness.search('new').sourceIndex, item => item.id), ['moved', 'new']);
    assert.equal(JSON.stringify(harness.scope().rectSnapshot), JSON.stringify(rectSnapshot));
    assert.equal(Object.isFrozen(harness.scope().rectSnapshot), true);

    harness.state.tempSections = [];
    assert.equal(harness.search('new').sourceIndex.length, 0);
    assert.equal(harness.resolveDomain().memberIds.length, 0);
  } finally {
    harness.close();
  }
});

test('current viewport uses actual pan, zoom and workspace dimensions and freezes the selected rectangle', () => {
  const h = createHarness();
  try {
    const doc = h.context.window.document;
    const workspace = doc.createElement('div');
    workspace.id = 'canvasWorkspace';
    workspace.getBoundingClientRect = () => ({ width: 400, height: 200 });
    doc.body.appendChild(workspace);
    Object.assign(h.state, { zoom: 2, panOffsetX: -200, panOffsetY: -100 });
    h.state.tempSections.push(section('inside', 'inside', 120), section('outside', 'outside', 500));
    const scope = h.context.window.CanvasSidebarDirectory.buildCurrentViewportSearchScope();
    assert.deepEqual(JSON.parse(JSON.stringify(scope.rectSnapshot)), { x: 100, y: 50, w: 200, h: 100, viewW: 400, viewH: 200, zoom: 2 });
    assert.ok(scope.memberIds.includes('inside'));
    assert.equal(scope.memberIds.includes('outside'), false);
    h.enter(scope);
    h.state.panOffsetX = -1000;
    h.search('');
    assert.equal(h.scope().rectSnapshot.x, 100);
    h.state.tempSections[0].x = 500;
    h.search('');
    assert.equal(h.scope().memberIdSet.has('inside'), false);
    workspace.remove();
    assert.equal(h.context.window.CanvasSidebarDirectory.buildCurrentViewportSearchScope(), null);
  } finally { h.close(); }
});

test('saved anchor search uses its own viewport and keeps empty scopes empty', () => {
  const h = createHarness();
  try {
    h.state.tempSections.push(section('inside', 'inside', 0), section('outside', 'outside', 500));
    const directory = h.context.window.CanvasSidebarDirectory;
    const scope = directory.buildAnchorViewportSearchScope({ name: 'Saved', x: 100, y: 100, zoom: 1, viewW: 200, viewH: 200, coordType: 'world' }, 2, false);
    assert.equal(scope.label, '锚点：Saved');
    assert.equal(scope.id, 'manual:2');
    assert.deepEqual(Array.from(scope.memberIds), ['inside']);
    h.enter(scope);
    h.state.tempSections = [];
    h.search('');
    assert.equal(h.scope().memberIds.length, 0);
    assert.equal(h.context.isItemInAreaSearchScope({ type: 'temp-section', id: 'outside' }, h.scope()), false);
  } finally { h.close(); }
});

test('scope refresh rebuilds permanent membership flags and never widens an empty member scope', () => {
  const harness = createHarness();
  try {
    harness.enter({ kind: 'folder-cluster', id: 'folder-pinned', source: 'directory', memberIds: ['permanentSection'] });
    // Entering the scope now immediately runs even a blank query, refreshing stale members.
    assert.equal(harness.scope().hasPermanentMember, false);
    harness.search('same query');
    assert.equal(harness.scope().hasPermanentMember, false);
    assert.equal(harness.scope().memberIdSet.size, 0);
    assert.equal(harness.context.isItemInAreaSearchScope({ type: 'bookmark-item', source: 'permanent' }, harness.scope()), false);
    assert.equal(harness.resolveDomain().hasPermanentMember, false);

    harness.enter({ kind: 'md-node', id: 'deleted', source: 'directory', memberIds: [] });
    assert.ok(harness.resolveDomain());
    assert.equal(harness.resolveDomain().memberIds.length, 0);
  } finally {
    harness.close();
  }
});

test('entering a scope owns its member array and set', () => {
  const harness = createHarness();
  try {
    const memberIds = ['first'];
    const memberIdSet = new Set(memberIds);
    harness.enter({ kind: 'temp', id: 'first', memberIds, memberIdSet });
    memberIds.push('second');
    memberIdSet.add('second');
    assert.deepEqual(Array.from(harness.scope().memberIds), ['first']);
    assert.equal(harness.scope().memberIdSet.has('second'), false);
  } finally {
    harness.close();
  }
});

test('card group toolbar scopes refresh members as cards move in and out of the group', () => {
  const harness = createHarness();
  try {
    harness.state.mdNodes.push({ id: 'group', subtype: 'card-group', label: 'Group', x: 0, y: 0, width: 300, height: 300 });
    harness.state.tempSections.push(section('first'), section('second', 'second', 500));
    harness.enter({ kind: 'group', id: 'group', memberIds: ['group', 'first'] });
    harness.context.sourceIndex = [bookmark('old', 'first'), bookmark('new', 'second')];
    assert.deepEqual(Array.from(harness.search('old').sourceIndex, item => item.id), ['old']);
    harness.state.tempSections[0].x = 500;
    harness.state.tempSections[1].x = 0;
    assert.deepEqual(Array.from(harness.search('new').sourceIndex, item => item.id), ['new']);
    assert.equal(harness.scope().memberIdSet.has('group'), true);
  } finally {
    harness.close();
  }
});

test('overlapping group scopes preserve toolbar membership and directory ownership separately', () => {
  const harness = createHarness();
  try {
    const groupA = { id: 'group-a', subtype: 'card-group', label: 'A', x: 0, y: 0, width: 400, height: 400 };
    const groupB = { id: 'group-b', subtype: 'card-group', label: 'B', x: 200, y: 0, width: 300, height: 300 };
    harness.state.mdNodes.push(groupA, groupB);
    harness.state.tempSections.push(section('shared', 'shared', 250));
    const originalMembers = harness.context.window.__BCSCardGroup.collectCardGroupChildElementsRecursive(groupA)
      .map(member => member.data.id);
    assert.deepEqual(Array.from(originalMembers), ['shared']);
    harness.context.sourceIndex = [bookmark('inside', 'shared')];

    harness.enter({ kind: 'group', id: groupA.id, memberIds: [...originalMembers, groupA.id] });
    assert.deepEqual(Array.from(harness.search('inside').sourceIndex, item => item.id), ['inside']);
    harness.search('');
    assert.deepEqual(Array.from(harness.search('inside').sourceIndex, item => item.id), ['inside']);

    harness.enter({ kind: 'md-node', id: groupA.id, directoryKey: 'card-group-item-group-a', source: 'directory', memberIds: [groupA.id] });
    assert.equal(harness.search('inside').sourceIndex.length, 0);
    harness.enter({ kind: 'md-node', id: groupB.id, directoryKey: 'card-group-item-group-b', source: 'directory', memberIds: [groupB.id, 'shared'] });
    assert.deepEqual(Array.from(harness.search('inside').sourceIndex, item => item.id), ['inside']);
  } finally {
    harness.close();
  }
});

test('group scope refresh deduplicates nested members without changing elements or consuming transient hints', () => {
  const harness = createHarness();
  try {
    const group = { id: 'outer', subtype: 'card-group', label: 'Outer', x: 0, y: 0, width: 400, height: 400 };
    harness.state.mdNodes.push(group, { id: 'inner', subtype: 'card-group', label: 'Inner', x: 0, y: 0, width: 200, height: 200 });
    harness.state.tempSections.push(section('inside'), section('outside', 'outside', 500));
    const element = harness.context.document.createElement('div');
    element.id = 'inside';
    element.style.transition = 'transform 1s';
    harness.context.document.body.appendChild(element);
    const membership = harness.context.window.__BCSCardGroup;
    membership.setTransientMemberHint(group.id, [{ type: 'temp-section', id: 'outside' }]);
    harness.enter({ kind: 'group', id: group.id, memberIds: [group.id] });
    harness.search('inside');
    assert.deepEqual(Array.from(harness.scope().memberIds).sort(), ['inner', 'inside', 'outer']);
    assert.equal(element.style.transition, 'transform 1s');
    assert.ok(membership.collectCardGroupChildElementsRecursive(group).some(member => member.data.id === 'outside'));

    group.label = 'Renamed';
    harness.search('inside');
    assert.equal(harness.scope().label, 'Renamed');
    harness.state.mdNodes = harness.state.mdNodes.filter(node => node.id !== group.id);
    harness.search('inside');
    assert.equal(harness.scope().memberIds.length, 0);
    assert.equal(harness.resolveDomain().memberIds.length, 0);
  } finally {
    harness.close();
  }
});

test('domain candidates invalidate on pinned membership changes and bookmark add, rename, or delete', () => {
  const harness = createHarness();
  try {
    harness.context.searchUiState.domainGrouping = 'host';
    harness.state.tempSections.push(section('first'), section('second'));
    harness.pin(['temp-first']);
    harness.enter({ kind: 'folder-cluster', id: 'folder-pinned', source: 'directory', memberIds: ['first'] });
    const database = harness.context.canvasSearchDb;
    database.bookmarkIndex = [bookmark('old', 'first'), bookmark('new', 'second')];
    const domains = (query) => {
      harness.search(query);
      return Array.from(harness.context.ensureDomainCacheForQuery(query).results, result => result.domain);
    };
    assert.deepEqual(domains(''), ['old.example.com']);
    harness.pin(['temp-second']);
    assert.deepEqual(domains(''), ['new.example.com']);

    database.bookmarkIndex.push(bookmark('added', 'second'));
    database.signature = 'added';
    assert.deepEqual(domains('added'), ['added.example.com']);
    database.bookmarkIndex[2].__title = 'renamed';
    database.signature = 'renamed';
    assert.deepEqual(domains('renamed'), ['added.example.com']);
    database.bookmarkIndex.pop();
    database.signature = 'deleted';
    assert.deepEqual(domains('renamed'), []);

    harness.pin([]);
    assert.deepEqual(domains(''), []);
  } finally {
    harness.close();
  }
});

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');
const source = fs.readFileSync(path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/search/search.js'), 'utf8');
function extract(name) {
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf('\n}', start);
  assert.ok(start >= 0 && end >= 0, name);
  return source.slice(start, end + 2);
}
function harness(item, details, locationData = {}) {
  const dom = new JSDOM(`<!doctype html><div class="search-result-item" data-id="${item.id}" data-index="0"><button class="canvas-bookmark-details-toggle">信息</button><div class="canvas-bookmark-details-collapsible">${details}</div></div><div id="bubble"><div class="canvas-grid-bubble-icon"></div><div class="canvas-grid-bubble-title"></div><div class="canvas-grid-bubble-body"></div></div>`, { url: 'https://canvas.test/' });
  const { window } = dom;
  const bubble = window.document.getElementById('bubble');
  const context = vm.createContext({
    window, document: window.document, searchUiState: { query: '', activeMode: 'bookmark' }, currentLang: 'zh_CN',
    canvasSearchTabulatorInstance: null, currentGridDetailsBtnTarget: null, currentGridDetailsItemId: null,
    currentGridDetailsItem: null, currentGridDetailsItemIndex: -1,
    hideGridDetailsBubble() {}, hideGridGroupPopover() {}, getOrCreateGridDetailsBubble: () => bubble,
    findSearchResultItemById: () => item, renderCanvasGridDetailsBubbleIconHtml: () => '',
    renderBookmarkCreationTimeHtml: () => '', fetchPermanentBookmarkDateSingle() {},
    getBookmarkItemCreationTimesList: () => locationData.dates || [],
    getBookmarkItemPathsList: () => locationData.paths || [],
    getBookmarkItemTagsList: () => locationData.tags || [],
    getBookmarkItemNotesList: () => locationData.notes || [],
    getBookmarkItemAllTags: () => [], getCanvasBookmarkVisitStats: () => ({ visitCount: 0, lastVisitTime: 0 }),
    isCanvasWakeSearchQuery: () => false, isCanvasActiveTimeSearchQuery: () => false,
    isCanvasTimeSearchQuery: () => false, isCanvasClickSearchQuery: () => false,
    getSavedTabulatorColumnOrder: () => [], getCanvasTabulatorPromotedField: () => '',
    formatCanvasLastVisitTime: value => value ? '2026-12-01' : '', formatCanvasTrackingTime: value => `${value}ms`,
    escapeHtml: value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;'),
    requestAnimationFrame: fn => fn(),
  });
  vm.runInContext(['hasCanvasSearchTrackingData', 'formatCanvasSearchTrackingMetric', 'buildCanvasTrackingDetails', 'buildCanvasSearchVisitDetails', 'parseTablePathParts', 'getCanvasGridLocationDetails', 'renderCanvasGridInfoPath', 'getCanvasGridInfoPathTarget', 'renderCanvasGridLocationDetails', 'applyTabulatorColumnOrder', 'orderCanvasGridInfoFields', 'showGridItemDetailsBubble'].map(extract).join('\n'), context);
  return { context, window, bubble, close: () => window.close() };
}
test('grid information completes missing metrics without duplicating existing details', () => {
  const item = { id: 'b', type: 'bookmark-item', source: 'temporary', visitCount: 7, lastVisitTime: 1, wakeCount: 0, activeTimeMs: 1200, hasTrackingData: true };
  const h = harness(item, '<div class="search-result-path-hint">Work</div><div class="search-result-link-row">https://example.com</div><div class="search-result-tracking-row">old</div>');
  try {
    h.context.showGridItemDetailsBubble(h.window.document.querySelector('button'), item.id, 0);
    const body = h.bubble.querySelector('.canvas-grid-bubble-body');
    assert.match(body.textContent, /Work/);
    assert.match(body.textContent, /https:\/\/example.com/);
    assert.match(body.textContent, /最近访问: 2026-12-01/);
    assert.match(body.textContent, /访问次数: 7/);
    assert.match(body.textContent, /唤醒次数: 0/);
    assert.match(body.textContent, /综合时长: 1200ms/);
    assert.match(body.textContent, /标签: -/);
    assert.equal(body.querySelectorAll('.search-result-tracking-row').length, 2);
  } finally { h.close(); }
});
test('grid information shows each location with its own table data and missing values', () => {
  const item = { id: 'group', type: 'bookmark-group', hasTrackingData: false };
  const a = { id: 'same', source: 'temporary', sectionId: 'one', copyId: 'a', label: '#1', title: '工作' };
  const b = { id: 'same', source: 'temporary', sectionId: 'two', copyId: 'b', label: '#2', title: '个人' };
  const h = harness(item, '<div class="search-result-path-hint">摘要<button class="canvas-grid-path-more-btn">+1</button></div>', {
    dates: [{ ...a, text: '2023-01-02' }, { ...b, text: '' }],
    paths: [{ ...b, path: '个人 / 阅读' }, { ...a, path: '工作 / 技术' }],
    tags: [{ ...a, tags: [{ text: '重要' }] }],
    notes: [{ ...b, note: '另一处的笔记 <安全>' }],
  });
  try {
    h.context.showGridItemDetailsBubble(h.window.document.querySelector('button'), item.id, 0);
    const body = h.bubble.querySelector('.canvas-grid-bubble-body');
    assert.match(body.querySelector('[data-grid-info-field="path"]').textContent, /#1.*工作.*工作\s*>\s*技术.*#2.*个人.*个人\s*>\s*阅读/s);
    assert.match(body.querySelector('[data-grid-info-field="tags"]').textContent, /重要.*#2.*-/s);
    assert.match(body.querySelector('[data-grid-info-field="note"]').textContent, /另一处的笔记 <安全>/);
    assert.match(body.querySelector('[data-grid-info-field="dateAdded"]').textContent, /2023-01-02.*#2.*-/s);
    assert.equal(body.querySelector('安全'), null);
    assert.doesNotMatch(body.textContent, /摘要|\+1/);
  } finally { h.close(); }
});
test('grid location details use the same actual extractors as table details', () => {
  const a = { id: 'one', source: 'temporary', sectionId: '1', parentPath: '工作/项目', dateAdded: 10, tags: [{ text: '红', color: 'red' }], note: '工作笔记' };
  const b = { id: 'two', source: 'temporary', sectionId: '2', parentPath: '个人/阅读', dateAdded: 20, tags: [{ text: '蓝', color: 'blue' }], note: '个人笔记' };
  const item = { id: 'group', type: 'bookmark-group', targetItems: [a, b], locations: [{ ...a, label: '#1', title: '工作' }, { ...b, label: '#2', title: '个人' }] };
  const h = harness(item, '');
  try {
    Object.assign(h.context, {
      getBookmarkItemCreationTime: sub => ({ timestamp: sub.dateAdded, text: String(sub.dateAdded), dateOnly: String(sub.dateAdded) }),
      normalizeNoteColorForSearch: color => color || 'yellow', NOTE_COLOR_DEFAULT: 'yellow',
    });
    vm.runInContext(['getBookmarkItemCreationTimesList', 'getBookmarkItemPathsList', 'getBookmarkItemTagsList', 'getBookmarkItemNotesList'].map(extract).join('\n'), h.context);
    h.context.showGridItemDetailsBubble(h.window.document.querySelector('button'), item.id, 0);
    const body = h.bubble.querySelector('.canvas-grid-bubble-body');
    assert.match(body.querySelector('[data-grid-info-field="path"]').textContent, /工作\s*>\s*项目.*个人\s*>\s*阅读/s);
    assert.match(body.querySelector('[data-grid-info-field="tags"]').textContent, /红.*蓝/s);
    assert.match(body.querySelector('[data-grid-info-field="note"]').textContent, /工作笔记.*个人笔记/s);
    assert.match(body.querySelector('[data-grid-info-field="dateAdded"]').textContent, /10.*20/s);
  } finally { h.close(); }
});
test('missing URL is restored from the bookmark data and stays clickable', () => {
  const item = { id: 'group', type: 'bookmark-group', header: { url: 'https://example.com/long/path' } };
  const h = harness(item, '<div class="search-result-path-hint">path</div>');
  try {
    h.context.showGridItemDetailsBubble(h.window.document.querySelector('button'), item.id, 0);
    const link = h.bubble.querySelector('[data-grid-info-field="url"] a');
    assert.equal(link.textContent, 'https://example.com/long/path');
    assert.equal(link.dataset.searchUrl, 'https://example.com/long/path');
  } finally { h.close(); }
});
test('deep multi-location paths expand and navigate using the clicked location', () => {
  const first = { id: 'one', source: 'temporary', sectionId: '1', parentId: 'p1' };
  const second = { id: 'two', source: 'temporary', sectionId: '2', parentId: 'p2' };
  const item = { id: 'group', type: 'bookmark-group', url: 'https://example.com/', targetItems: [first, second] };
  const h = harness(item, '', {
    dates: [{ ...first, item: first, label: '#1' }, { ...second, item: second, label: '#2' }],
    paths: [{ ...first, item: first, path: '根 > 甲 > 重名 > 末级' }, { ...second, item: second, path: '根 > 乙 > 重名 > 末级' }],
  });
  try {
    let resolved;
    let navigated;
    let opened;
    Object.assign(h.context, {
      gridDetailsBubbleEl: null,
      resolveBookmarkAncestorFolder: (target, folder) => { resolved = { target, folder }; return resolved; },
      navigateToBookmarkAncestorFolder: target => { navigated = target; },
      openSearchResultExternalUrl: url => { opened = url; },
      recordCurrentSearchJumpHistory() {}, hideSearchResultsPanel() {},
    });
    vm.runInContext(extract('getOrCreateGridDetailsBubble'), h.context);
    h.context.showGridItemDetailsBubble(h.window.document.querySelector('button'), item.id, 0);
    const bubble = h.window.document.getElementById('searchGridDetailsBubble');
    bubble.querySelector('[data-grid-info-field="url"] a').click();
    assert.equal(opened, item.url);
    const paths = bubble.querySelectorAll('[data-grid-location-index]');
    assert.equal(paths.length, 2);
    const more = paths[1].querySelector('.search-result-path-ellipsis-toggle');
    assert.ok(more);
    more.click();
    assert.ok(paths[1].classList.contains('is-expanded'));
    const secondPart = Array.from(paths[1].querySelectorAll('.search-result-path-full .search-result-path-part')).find(node => node.dataset.folderName === '重名');
    secondPart.click();
    assert.equal(resolved.target.id, 'two');
    assert.equal(resolved.target.sectionId, '2');
    assert.equal(resolved.folder, '重名');
    assert.equal(navigated, resolved);
  } finally { h.close(); }
});
test('single bookmark and domain folder paths retain collapsed breadcrumbs and their target', () => {
  const bookmark = { id: 'b', type: 'bookmark-item', source: 'temporary', sectionId: 's', parentPath: '一 > 二 > 三 > 四' };
  const h = harness(bookmark, '<div class="search-result-path-hint">旧摘要</div>');
  try {
    h.context.showGridItemDetailsBubble(h.window.document.querySelector('button'), bookmark.id, 0);
    const path = h.bubble.querySelector('[data-grid-info-field="path"]');
    assert.ok(path.querySelector('.search-result-path-ellipsis-toggle'));
    assert.ok(path.querySelector('.search-result-path-full [data-folder-name="二"]'));
    assert.equal(h.context.getCanvasGridInfoPathTarget(bookmark, path.querySelector('[data-folder-name="四"]')), bookmark);
    const child = { id: 'child', source: 'temporary', sectionId: 'other' };
    const domain = { id: 'domain', type: 'domain-group' };
    h.context.getBookmarkItemPathsList = () => [{ path: '甲 > 乙 > 丙', source: 'temporary', sectionId: 'other', bookmarks: [child] }];
    const holder = h.window.document.createElement('div');
    holder.innerHTML = h.context.renderCanvasGridInfoPath('甲 > 乙 > 丙', true, 0, true);
    const target = h.context.getCanvasGridInfoPathTarget(domain, holder.querySelector('[data-folder-name="乙"]'));
    assert.equal(target.id, 'child');
    assert.equal(target.sectionId, 'other');
  } finally { h.close(); }
});
test('late creation dates update only the still-open location details', () => {
  const item = { id: 'group', type: 'bookmark-group' };
  const h = harness(item, '', { dates: [
    { id: 'a', source: 'permanent', label: '#A', text: '' },
    { id: 'b', source: 'temporary', label: '#1', text: '' },
  ] });
  try {
    let finish;
    h.context.fetchPermanentBookmarkDateSingle = (id, callback) => { assert.equal(id, 'a'); finish = callback; };
    h.context.getBookmarkItemCreationTime = () => ({ text: '2024-01-01' });
    h.context.showGridItemDetailsBubble(h.window.document.querySelector('button'), item.id, 0);
    finish(1);
    assert.equal(h.bubble.querySelector('[data-grid-location-date="0"]').textContent, '2024-01-01');
    h.context.currentGridDetailsItem = { id: 'different' };
    finish(2);
    assert.equal(h.bubble.querySelector('[data-grid-location-date="0"]').textContent, '2024-01-01');
  } finally { h.close(); }
});
test('creation time fallback looks up the real permanent bookmark instead of the group key', () => {
  const child = { id: '123', source: 'permanent' };
  const group = { id: 'BM::https://example.test::title', type: 'bookmark-group', targetItems: [child] };
  const h = harness(group, '');
  try {
    const calls = [];
    let finish;
    h.context.fetchPermanentBookmarkDateSingle = (id, callback) => { calls.push(id); finish = callback; };
    h.context.getBookmarkItemCreationTime = () => ({ text: '2024-01-01' });
    h.context.renderBookmarkCreationTimeHtml = info => info.text ? `<div class="search-result-creation-time-row">${info.text}</div>` : '';
    h.context.showGridItemDetailsBubble(h.window.document.querySelector('button'), group.id, 0);
    assert.deepEqual(calls, ['123']);
    finish(1);
    assert.match(h.bubble.querySelector('[data-grid-info-field="dateAdded"]').textContent, /2024-01-01/);
    h.context.currentGridDetailsItem = { id: 'other' };
    finish(2);
    assert.match(h.bubble.querySelector('[data-grid-info-field="dateAdded"]').textContent, /2024-01-01/);
  } finally { h.close(); }
});
test('creation time fallback never sends synthetic or temporary IDs to Chrome', () => {
  for (const item of [
    { id: 'BM::url::title', type: 'bookmark-group' },
    { id: 'FOLDER::name', type: 'bookmark-group', rawItem: { id: 'temp1', source: 'temporary' } },
    { id: 'temp2', type: 'bookmark-item', source: 'temporary' },
  ]) {
    const h = harness(item, '');
    try {
      let called = false;
      h.context.fetchPermanentBookmarkDateSingle = () => { called = true; };
      h.context.showGridItemDetailsBubble(h.window.document.querySelector('button'), item.id, 0);
      assert.equal(called, false);
      assert.match(h.bubble.querySelector('[data-grid-info-field="dateAdded"]').textContent, /-/);
    } finally { h.close(); }
  }
});
test('bookmark date API consumes expected lastError and preserves other diagnostics', () => {
  const warnings = [];
  const cache = new Map();
  let error = null;
  let reads = 0;
  const runtime = { get lastError() { reads++; return error; } };
  const api = { get(id, callback) { callback(error ? undefined : [{ dateAdded: 1234 }]); } };
  const context = vm.createContext({ chrome: { runtime }, console: { warn: (...args) => warnings.push(args) }, permanentBookmarkDateCache: cache, getCanvasBookmarksApiForSearch: () => api });
  vm.runInContext(extract('fetchPermanentBookmarkDateSingle'), context);
  let timestamp;
  error = { message: 'Bookmark id is invalid.' };
  context.fetchPermanentBookmarkDateSingle('bad', value => { timestamp = value; });
  assert.equal(reads, 1);
  assert.equal(timestamp, undefined);
  assert.equal(warnings.length, 0);
  assert.equal(cache.has('bad'), false);
  error = { message: 'Permission denied' };
  context.fetchPermanentBookmarkDateSingle('other', () => {});
  assert.equal(warnings.length, 1);
  error = null;
  context.fetchPermanentBookmarkDateSingle('valid', value => { timestamp = value; });
  assert.equal(timestamp, 1234);
  assert.equal(cache.get('valid'), 1234);
});
test('domain information includes its aggregated folders without treating bookmarks as locations', () => {
  const item = { id: 'domain', type: 'domain-group', domain: 'example.com', count: 3 };
  const h = harness(item, '<div class="canvas-domain-info-grid">域名信息</div>', {
    dates: [{ id: 'one' }, { id: 'two' }],
    paths: [{ label: '#1', title: '工作', path: '收藏 / 技术', count: 2 }, { label: '#2', title: '个人', path: '阅读', count: 1 }],
  });
  try {
    h.context.showGridItemDetailsBubble(h.window.document.querySelector('button'), item.id, 0);
    const body = h.bubble.querySelector('.canvas-grid-bubble-body');
    assert.match(body.textContent, /集中收纳文件夹/);
    assert.match(body.textContent, /收藏\s*>\s*技术.*2 个书签/s);
    assert.match(body.textContent, /阅读.*1 个书签/s);
    assert.equal(body.querySelectorAll('.canvas-grid-location-detail').length, 0);
  } finally { h.close(); }
});
test('single bookmark information displays the full note instead of a search snippet', () => {
  const item = { id: 'one', type: 'bookmark-item', source: 'temporary' };
  const h = harness(item, '<div class="search-result-note-snippet"><button class="search-result-note-ellipsis-toggle">...</button><span class="search-result-note-text">片段</span></div>', { notes: [{ note: '第一行\n完整的第二行 <备注>' }] });
  try {
    h.context.showGridItemDetailsBubble(h.window.document.querySelector('button'), item.id, 0);
    const body = h.bubble.querySelector('.canvas-grid-bubble-body');
    assert.equal(body.querySelector('.search-result-note-text').textContent, '第一行\n完整的第二行 <备注>');
    assert.equal(body.querySelector('.search-result-note-ellipsis-toggle'), null);
    assert.equal(body.querySelector('备注'), null);
  } finally { h.close(); }
});
test('grid information follows the table field order, including a saved custom order', () => {
  const item = { id: 'one', type: 'bookmark-item', source: 'temporary' };
  const details = '<div class="search-result-creation-time-row"><i class="far fa-clock"></i>创建时间</div><div class="search-result-link-row">网址</div><div class="search-result-note-snippet">笔记</div><div class="search-result-tags-row">标签</div><div class="search-result-path-hint">路径</div>';
  const h = harness(item, details);
  try {
    const body = h.bubble.querySelector('.canvas-grid-bubble-body');
    const fields = () => Array.from(body.children, el => el.dataset.gridInfoField).filter(Boolean);
    h.context.showGridItemDetailsBubble(h.window.document.querySelector('button'), item.id, 0);
    assert.deepEqual(fields(), ['path', 'tags', 'note', 'url', 'visitCount', 'wakeCount', 'activeTime', 'lastVisitTime', 'dateAdded']);
    assert.match(body.querySelector('[data-grid-info-field="path"]').textContent, /^路径:/);
    h.context.getSavedTabulatorColumnOrder = () => ['title', 'dateAdded', 'url', 'path'];
    h.context.showGridItemDetailsBubble(h.window.document.querySelector('button'), item.id, 0);
    assert.deepEqual(fields(), ['dateAdded', 'url', 'path', 'tags', 'note', 'visitCount', 'wakeCount', 'activeTime', 'lastVisitTime']);
    h.context.getCanvasTabulatorPromotedField = () => 'lastVisitTime';
    h.context.showGridItemDetailsBubble(h.window.document.querySelector('button'), item.id, 0);
    assert.equal(fields()[0], 'lastVisitTime');
  } finally { h.close(); }
});
test('domain grid information follows its table order and saved domain layout', () => {
  const item = { id: 'domain', type: 'domain-group', domain: 'example.com', groupLevel: 'root' };
  const h = harness(item, '<div class="canvas-domain-info-grid"><div class="canvas-domain-info-row" data-grid-info-field="dateAdded">最近添加</div><div class="canvas-domain-info-row" data-grid-info-field="domain">域名</div><div class="canvas-domain-info-row" data-grid-info-field="subdomainCount">子域</div><div class="canvas-domain-info-row" data-grid-info-field="count">总数</div></div>');
  try {
    const body = h.bubble.querySelector('.canvas-grid-bubble-body');
    const fields = () => Array.from(body.children, el => el.dataset.gridInfoField).filter(Boolean);
    h.context.showGridItemDetailsBubble(h.window.document.querySelector('button'), item.id, 0);
    assert.deepEqual(fields(), ['domain', 'count', 'subdomainCount', 'dateAdded', 'lastVisitTime', 'visitCount', 'wakeCount', 'activeTime', 'path']);
    h.context.getSavedTabulatorColumnOrder = mode => mode === 'domain-root' ? ['domain', 'visitCount', 'count'] : [];
    h.context.showGridItemDetailsBubble(h.window.document.querySelector('button'), item.id, 0);
    assert.deepEqual(fields().slice(0, 3), ['domain', 'visitCount', 'count']);
  } finally { h.close(); }
});
test('grid information shows missing statistics as dashes for legacy records', () => {
  const item = { id: 'b', type: 'bookmark-group', source: 'temporary', hasTrackingData: false };
  const h = harness(item, '<div class="search-result-creation-time-row">创建时间</div>');
  try {
    h.context.showGridItemDetailsBubble(h.window.document.querySelector('button'), item.id, 0);
    const text = h.bubble.querySelector('.canvas-grid-bubble-body').textContent;
    for (const label of ['最近访问', '访问次数', '唤醒次数', '综合时长']) assert.match(text, new RegExp(`${label}: -`));
  } finally { h.close(); }
});
test('information for a grouped child uses that location instead of its parent', () => {
  const child = { id: 'child', type: 'bookmark-item', source: 'temporary', locationKey: 'child-location', visitCount: 8, wakeCount: 2, activeTimeMs: 900, hasTrackingData: true };
  const group = { id: 'parent', type: 'bookmark-group', source: 'temporary', visitCount: 99, targetItems: [child] };
  const h = harness(group, '');
  try {
    const parent = h.window.document.querySelector('.search-result-item');
    parent.innerHTML = '<div class="canvas-bookmark-group-child-item" data-bookmark-group-id="parent" data-bookmark-child-id="child" data-bookmark-child-key="child-location"><button class="canvas-bookmark-details-toggle">信息</button><div class="canvas-bookmark-details-collapsible"><div class="search-result-path-hint">Child path</div></div></div>';
    h.context.showGridItemDetailsBubble(parent.querySelector('button'), child.locationKey);
    const text = h.bubble.querySelector('.canvas-grid-bubble-body').textContent;
    assert.match(text, /Child path/);
    assert.match(text, /访问次数: 8/);
    assert.match(text, /唤醒次数: 2/);
    assert.doesNotMatch(text, /访问次数: 99/);
  } finally { h.close(); }
});

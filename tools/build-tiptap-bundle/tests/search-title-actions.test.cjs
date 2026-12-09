const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');
const source = fs.readFileSync(path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/search/search.js'), 'utf8');
function extract(name) {
  const start = source.search(new RegExp(`(?:async )?function ${name}\\(`));
  const end = source.indexOf('\n}', start);
  assert.ok(start >= 0 && end >= 0, name);
  return source.slice(start, end + 2);
}
function setup() {
  const dom = new JSDOM('<input id="searchInput"><div id="panel" class="visible" data-panel-type="results"></div>', { url: 'https://canvas.test/' });
  const { window } = dom;
  const calls = [];
  const ui = { activeMode: 'bookmark', viewMode: 'grid', results: [], query: '' };
  const context = vm.createContext({
    window, document: window.document, localStorage: window.localStorage, searchUiState: ui, console, setTimeout, clearTimeout,
    SEARCH_BOOKMARK_TITLE_ACTION_KEY: 'canvasSearchBookmarkTitleAction',
    getSearchResultsPanel: () => window.document.getElementById('panel'),
    getSavedTabulatorColumnWidths: () => ({}), applyTabulatorColumnOrder: columns => columns,
    formatCanvasTabulatorRowIndexCell: () => '', buildCanvasSearchPinColumn: () => ({}),
    openSearchResultExternalUrl: url => calls.push(['open', url]),
    navigateToCanvasTableBookmarkTarget: async data => calls.push(['locate', data.id]),
    activateSearchResult: index => calls.push(['activate', index]),
    searchCanvasAndRender: () => {}, tempSectionBubbleEl: null,
  });
  vm.runInContext(['isSearchPanelGridView', 'getSearchBookmarkTitleAction', 'setSearchBookmarkTitleAction', 'getSearchBookmarkTitleUrl', 'bindSearchBookmarkTitleSettings', 'formatCanvasSearchVisitCount', 'getCanvasTabulatorColumns', 'handleCanvasTabulatorRowClick', 'handleSearchResultsPanelClick'].map(extract).join('\n'), context);
  return { window, ui, context, calls, close: () => window.close() };
}
test('table title opens bookmarks by default, locates folders, and ignores blank cells', async () => {
  const h = setup();
  try {
    const column = h.context.getCanvasTabulatorColumns(true, 'bookmark', []).find(col => col.field === 'title');
    const title = h.window.document.createElement('button');
    title.className = 'canvas-table-title-text';
    const blank = h.window.document.createElement('div');
    const bookmark = { id: 'b', url: 'https://example.com', rawItem: { type: 'bookmark-item', url: 'https://example.com' } };
    const folder = { id: 'f', isFolder: true, rawItem: { type: 'bookmark-item', nodeType: 'folder' } };
    const click = target => ({ target, preventDefault() {}, stopPropagation() {} });
    await column.cellClick(click(blank), { getData: () => bookmark });
    await column.cellClick(click(title), { getData: () => bookmark });
    await column.cellClick(click(title), { getData: () => folder });
    h.context.setSearchBookmarkTitleAction('locate');
    await column.cellClick(click(title), { getData: () => bookmark });
    assert.deepEqual(h.calls, [['open', 'https://example.com'], ['locate', 'f'], ['locate', 'b']]);
    await h.context.handleCanvasTabulatorRowClick(click(blank), { getData: () => bookmark });
    assert.equal(h.calls.length, 3);
  } finally { h.close(); }
});
test('header settings share the saved bookmark action and do not sort when opened', () => {
  const h = setup();
  try {
    const container = h.window.document.createElement('div');
    container.innerHTML = '<div class="tabulator-col" tabulator-field="title"><div class="tabulator-col-title">标题</div></div>';
    h.window.document.body.append(container);
    let bubbled = 0;
    container.addEventListener('click', () => bubbled++);
    h.context.bindSearchBookmarkTitleSettings(container, true);
    const button = container.querySelector('button');
    button.click();
    assert.equal(bubbled, 0);
    const menu = h.window.document.getElementById('canvasSearchTitleSettings');
    assert.equal(menu.querySelector('input:checked').value, 'open');
    const locate = menu.querySelector('[value="locate"]');
    locate.checked = true;
    locate.dispatchEvent(new h.window.Event('change', { bubbles: true }));
    assert.equal(h.context.getSearchBookmarkTitleAction(), 'locate');
    h.window.document.dispatchEvent(new h.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(h.window.document.getElementById('canvasSearchTitleSettings'), null);
    assert.equal(h.window.document.activeElement, button);
  } finally { h.close(); }
});
test('grid title follows the same action, while blank space does not navigate', () => {
  const h = setup();
  try {
    const panel = h.window.document.getElementById('panel');
    panel.innerHTML = '<div class="search-result-item" data-index="0" data-type="bookmark-item"><button class="search-result-bookmark-title-text">Title</button><div class="blank"></div></div>';
    h.ui.results = [{ id: 'b', type: 'bookmark-group', nodeType: 'bookmark', url: 'https://example.com', rawItem: { url: 'https://example.com' } }];
    const click = target => ({ target, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
    h.context.handleSearchResultsPanelClick(click(panel.querySelector('.blank')));
    h.context.handleSearchResultsPanelClick(click(panel.querySelector('button')));
    h.context.setSearchBookmarkTitleAction('locate');
    h.context.handleSearchResultsPanelClick(click(panel.querySelector('button')));
    h.context.setSearchBookmarkTitleAction('open');
    h.ui.results[0] = { id: 'f', type: 'bookmark-item', nodeType: 'folder' };
    h.context.handleSearchResultsPanelClick(click(panel.querySelector('button')));
    assert.deepEqual(h.calls, [['open', 'https://example.com'], ['activate', 0], ['activate', 0]]);
  } finally { h.close(); }
});

test('settings panel blocks pointer events in empty space and still applies its controls', () => {
  const h = setup();
  try {
    const container = h.window.document.createElement('div');
    container.innerHTML = '<div class="tabulator-col" tabulator-field="title"><div class="tabulator-col-title">标题</div></div>';
    h.window.document.body.append(container);
    let underlayEvents = 0;
    h.window.document.body.addEventListener('pointerdown', () => underlayEvents++);
    h.window.document.body.addEventListener('click', () => underlayEvents++);
    h.context.bindSearchBookmarkTitleSettings(container, true);
    container.querySelector('button').click();
    const menu = h.window.document.getElementById('canvasSearchTitleSettings');
    menu.dispatchEvent(new h.window.Event('pointerdown', { bubbles: true }));
    menu.dispatchEvent(new h.window.MouseEvent('click', { bubbles: true }));
    assert.equal(underlayEvents, 0);
    const option = menu.querySelector('[value="locate"]');
    option.click();
    assert.equal(h.context.getSearchBookmarkTitleAction(), 'locate');
  } finally { h.close(); }
});

test('bookmark title help appears on hover and remains available to keyboard users', () => {
  const h = setup();
  try {
    const container = h.window.document.createElement('div');
    container.innerHTML = '<div class="tabulator-col" tabulator-field="title"><div class="tabulator-col-title">标题</div></div>';
    h.window.document.body.append(container);
    h.context.bindSearchBookmarkTitleSettings(container, true);
    container.querySelector('button').click();
    const menu = h.window.document.getElementById('canvasSearchTitleSettings');
    const button = menu.querySelector('.canvas-search-title-help-btn');
    const description = h.window.document.getElementById(button.getAttribute('aria-describedby'));
    assert.equal(description.hidden, true);
    button.dispatchEvent(new h.window.Event('pointerenter'));
    assert.equal(description.hidden, false);
    assert.match(description.textContent, /网格视图/);
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    h.window.document.dispatchEvent(new h.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(description.hidden, true);
    assert.equal(button.getAttribute('aria-expanded'), 'false');
    assert.ok(h.window.document.getElementById('canvasSearchTitleSettings'));
    button.focus();
    assert.equal(description.hidden, false);
  } finally { h.close(); }
});

test('title sort choices show the current sort and apply a single selected direction', () => {
  const h = setup();
  try {
    const container = h.window.document.createElement('div');
    container.innerHTML = '<div class="tabulator-col" tabulator-field="title"><div class="tabulator-col-title">标题</div></div>';
    h.window.document.body.append(container);
    let sorters = [{ column: 'path', dir: 'asc' }, { column: 'title', dir: 'desc' }];
    h.window.CanvasSearchFilters = {
      tableSort: () => sorters,
      setTitleSort: value => { sorters = value === 'clear' ? [] : [{ column: 'title', dir: value }]; },
    };
    h.context.bindSearchBookmarkTitleSettings(container, true);
    const trigger = container.querySelector('button');
    trigger.click();
    let menu = h.window.document.getElementById('canvasSearchTitleSettings');
    assert.equal(menu.querySelector('[name="canvas-search-title-sort"]:checked').value, 'desc');
    menu.querySelector('[name="canvas-search-title-sort"][value="asc"]').click();
    assert.equal(h.window.document.getElementById('canvasSearchTitleSettings'), null);
    trigger.click();
    menu = h.window.document.getElementById('canvasSearchTitleSettings');
    assert.equal(menu.querySelector('[name="canvas-search-title-sort"]:checked').value, 'asc');
    menu.querySelector('[name="canvas-search-title-sort"][value="clear"]').click();
    trigger.click();
    menu = h.window.document.getElementById('canvasSearchTitleSettings');
    assert.equal(menu.querySelector('[name="canvas-search-title-sort"]:checked').value, 'clear');
  } finally { h.close(); }
});

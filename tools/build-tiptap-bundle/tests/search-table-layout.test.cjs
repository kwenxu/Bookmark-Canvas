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

function harness() {
  const dom = new JSDOM('<div id="canvasSearchTabulatorTable"><div class="tabulator-tableholder"><div class="tabulator-table"><div class="tabulator-row"></div></div></div></div>');
  const calls = { columns: [], data: [], init: [] };
  const instance = {
    initialized: true,
    options: { layout: 'fitColumns' },
    getColumnDefinitions: () => [{ field: 'index' }],
    setColumns: columns => calls.columns.push(columns),
    replaceData: data => calls.data.push(data),
    getSorters: () => [],
    getColumns: () => [],
  };
  const context = vm.createContext({
    document: dom.window.document, window: dom.window,
    searchUiState: { activeMode: 'structure', resultVisibleCount: 0 },
    canvasSearchTabulatorInstance: instance,
    canvasSearchTabulatorActiveMode: 'structure',
    canvasSearchTabulatorPreSpecialSorts: null,
    canvasSearchTabulatorActiveSpecialSortMode: null,
    canvasSearchTabulatorPendingState: null,
    getSavedTabulatorColumnWidths: () => ({}),
    applyTabulatorColumnOrder: cols => cols,
    formatCanvasTabulatorRowIndexCell: () => '',
    buildCanvasSearchPinColumn: () => ({ field: 'pinned', title: '置顶' }),
    isCanvasSearchTabulatorReady: () => true,
    cancelCanvasSearchTabulatorLazyLoad: () => {},
    buildCanvasTabulatorData: rows => rows.map(item => ({ ...item, rawItem: item })),
    updateCanvasTabulatorLoadMoreRow: () => {},
    requestAnimationFrame: () => {},
    safeRedrawCanvasSearchTabulator: () => {},
    initCanvasSearchTabulator: (container, data, isZh, allRows) => {
      calls.init.push({ data, allRows });
      context.canvasSearchTabulatorActiveMode = context.searchUiState.activeMode;
      instance.options.layout = context.getCanvasTabulatorLayoutMode(context.searchUiState.activeMode);
      instance._canvasColumnSchemaKey = context.getCanvasTabulatorColumnSchemaKey(context.searchUiState.activeMode, allRows, isZh);
    },
  });
  vm.runInContext(['formatCanvasSearchVisitCount', 'getCanvasTabulatorColumns', 'getCanvasTabulatorActiveModeKey', 'getCanvasTabulatorLayoutMode',
    'getCanvasTabulatorPromotedField', 'getCanvasTabulatorColumnSchemaKey', 'feedCanvasSearchTabulatorData', 'syncCanvasTabulatorEmptyGrid'].map(extract).join('\n'), context);
  const container = dom.window.document.getElementById('canvasSearchTabulatorTable');
  return { context, calls, instance, container, close: () => dom.window.close() };
}

test('card and description table refresh keeps every candidate in an active sort', () => {
  const h = harness();
  try {
    const rows = Array.from({ length: 60 }, (_, i) => ({ id: String(i), title: `Row ${i}`, type: 'temp-section' }));
    h.instance.getSorters = () => [{ field: 'title', dir: 'desc' }];
    for (const mode of ['structure', 'description']) {
      h.context.searchUiState.activeMode = mode;
      h.context.searchUiState.resultVisibleCount = 0;
      h.context.canvasSearchTabulatorActiveMode = mode;
      h.instance.options.layout = h.context.getCanvasTabulatorLayoutMode(mode);
      h.context.feedCanvasSearchTabulatorData(h.container, rows, '', true);
      assert.equal(h.calls.data.at(-1).length, 60, mode);
    }
  } finally { h.close(); }
});

test('tracking table cells distinguish missing records from zero and sort missing last', () => {
  const h = harness();
  try {
    Object.assign(h.context, {
      currentLang: 'zh_CN', getCurrentLangSafe: () => 'zh_CN',
      getSavedTabulatorColumnOrder: () => [], formatCanvasTrackingTime: value => `${value}ms`,
    });
    vm.runInContext(['hasCanvasSearchTrackingData', 'formatCanvasSearchTrackingMetric', 'applyTabulatorColumnOrder'].map(extract).join('\n'), h.context);
    const columns = h.context.applyTabulatorColumnOrder([{ field: 'index' }, { field: 'visitCount' }], 'bookmark');
    const missing = { wakeCount: 0, activeTime: 0, hasTrackingData: false };
    const zero = { wakeCount: 0, activeTime: 0, hasTrackingData: true };
    const value = { wakeCount: 3, activeTime: 5000, hasTrackingData: true };
    for (const field of ['wakeCount', 'activeTime']) {
      const column = columns.find(col => col.field === field);
      const cell = row => ({ getValue: () => row[field], getData: () => row });
      assert.match(column.formatter(cell(missing)), />-</);
      assert.equal(column.tooltip(cell(missing)), '-');
      assert.equal(column.formatter(cell(zero)), field === 'wakeCount' ? '0' : '0s');
      assert.equal(column.tooltip(cell(zero)), field === 'wakeCount' ? '0' : '0秒');
      const asRow = row => ({ getData: () => row });
      assert.ok(column.sorter(0, 0, asRow(missing), asRow(zero), null, 'asc') > 0);
      assert.ok(-column.sorter(0, 0, asRow(missing), asRow(zero), null, 'desc') > 0);
      assert.ok(column.sorter(0, value[field], asRow(zero), asRow(value), null, 'asc') < 0);
    }
  } finally { h.close(); }
});

test('description content columns never appear in card mode, regardless of result descriptions', () => {
  const h = harness();
  try {
    const rows = [{ type: 'md-node', summary: 'Card text', descriptionText: 'Description' }];
    for (const data of [[], rows]) {
      const cards = h.context.getCanvasTabulatorColumns(true, 'structure', data);
      assert.equal(cards.some(col => col.title === '内容' || col.field === 'descriptionText' || col.field === 'summary'), false);
      const descriptions = h.context.getCanvasTabulatorColumns(true, 'description', data);
      assert.equal(descriptions.filter(col => col.field === 'descriptionText').length, 1);
    }
    const anchorRows = [{ rawItem: { type: 'anchor' }, summary: '(1, 2)' }, rows[0]];
    const columns = h.context.getCanvasTabulatorColumns(true, 'structure', anchorRows);
    const details = columns.find(col => col.field === 'summary');
    assert.equal(details.title, '位置 / 时间');
    assert.equal(details.formatter({ getData: () => ({ rawItem: rows[0], summary: 'Description' }) }), '');
  } finally { h.close(); }
});

test('card content date columns show dates and sort missing values last in both directions', () => {
  const h = harness();
  try {
    h.context.getBookmarkItemCreationTime = item => ({ dateOnly: `date-${item.dateAdded}` });
    h.context.escapeHtml = value => String(value);
    const columns = h.context.getCanvasTabulatorColumns(true, 'structure', []);
    for (const field of ['contentOldestCreated', 'contentNewestCreated']) {
      const column = columns.find(item => item.field === field);
      assert.ok(column);
      assert.equal(column.formatter({ getValue: () => 123 }), 'date-123');
      assert.equal(column.formatter({ getValue: () => 0 }), '-');
      assert.ok(column.sorter(0, 123, null, null, null, 'asc') > 0);
      assert.ok(-column.sorter(0, 123, null, null, null, 'desc') > 0);
    }
    assert.equal(h.context.getCanvasTabulatorColumns(true, 'description', []).some(item => item.field === 'contentOldestCreated'), false);
  } finally { h.close(); }
});

test('reused tables update their schema when anchors appear beyond the first lazy-load page', () => {
  const h = harness();
  try {
    const rows = Array.from({ length: 55 }, (_, index) => ({ id: `card-${index}`, type: 'temp-section', summary: 'Description' }));
    h.context.feedCanvasSearchTabulatorData(h.container, rows, 'card', true);
    assert.equal(h.calls.columns.length, 1);
    assert.equal(h.calls.columns[0].some(col => col.field === 'summary'), false);
    const withAnchor = [...rows, { id: 'anchor', type: 'anchor' }];
    h.context.feedCanvasSearchTabulatorData(h.container, withAnchor, 'card', true);
    assert.equal(h.calls.columns.length, 2);
    assert.equal(h.calls.columns[1].some(col => col.field === 'summary'), true);
    assert.equal(h.calls.data.at(-1).length, 50);
    h.context.feedCanvasSearchTabulatorData(h.container, withAnchor, 'updated', true);
    assert.equal(h.calls.columns.length, 2);
    h.context.feedCanvasSearchTabulatorData(h.container, rows, 'card', true);
    assert.equal(h.calls.columns.length, 3);
    assert.equal(h.calls.columns[2].some(col => col.field === 'summary'), false);
    h.context.searchUiState.activeMode = 'description';
    h.context.feedCanvasSearchTabulatorData(h.container, rows, 'card', true);
    assert.equal(h.calls.init.length, 1);
    h.context.searchUiState.activeMode = 'structure';
    h.context.feedCanvasSearchTabulatorData(h.container, rows, 'card', true);
    assert.equal(h.calls.init.length, 2);
  } finally { h.close(); }
});

test('empty-area grid follows visible column widths and viewport height without adding data rows', () => {
  const h = harness();
  try {
    const holder = h.container.querySelector('.tabulator-tableholder');
    const table = holder.querySelector('.tabulator-table');
    const row = table.querySelector('.tabulator-row');
    let height = 400;
    let contentHeight = 76;
    Object.defineProperties(holder, { clientHeight: { get: () => height }, clientWidth: { get: () => 500 } });
    Object.defineProperties(table, { offsetTop: { get: () => 0 }, offsetHeight: { get: () => contentHeight } });
    Object.defineProperty(row, 'offsetHeight', { get: () => 38 });
    let widths = [38, 300, 110, 52];
    h.instance.getColumns = () => widths.map(width => ({ isVisible: () => width > 0, getWidth: () => width }));
    h.context.syncCanvasTabulatorEmptyGrid();
    const grid = holder.querySelector('.canvas-tabulator-empty-grid');
    assert.equal(grid.getAttribute('aria-hidden'), 'true');
    assert.equal(grid.style.top, '76px');
    assert.equal(grid.style.height, '324px');
    assert.equal(grid.style.width, '500px');
    assert.equal(grid.style.getPropertyValue('--canvas-empty-row-height'), '38px');
    assert.deepEqual([...grid.children].map(el => el.style.left), ['37px', '337px', '447px', '499px']);
    const initialFirstSpan = grid.firstElementChild;
    height = 360;
    h.context.syncCanvasTabulatorEmptyGrid();
    assert.equal(grid.style.height, '284px');
    assert.equal(grid.firstElementChild, initialFirstSpan, 'unchanged column boundaries keep existing span nodes');
    assert.equal(holder.querySelectorAll('.tabulator-row').length, 1);
    widths = [38, 420, 0, 52];
    height = 250;
    h.context.syncCanvasTabulatorEmptyGrid();
    assert.equal(grid.style.height, '174px');
    assert.equal(grid.style.width, '510px');
    assert.deepEqual([...grid.children].map(el => el.style.left), ['37px', '457px', '509px']);
    contentHeight = 500;
    h.context.syncCanvasTabulatorEmptyGrid();
    assert.equal(holder.querySelector('.canvas-tabulator-empty-grid'), null);
    assert.equal(holder.querySelectorAll('.tabulator-row').length, 1);
  } finally { h.close(); }
});

test('grid continues beside short and overflowing results when columns leave unused viewport width', () => {
  const h = harness();
  try {
    const holder = h.container.querySelector('.tabulator-tableholder');
    const table = holder.querySelector('.tabulator-table');
    let contentHeight = 380;
    let widths = [38, 322, 157, 52];
    Object.defineProperties(holder, { clientHeight: { get: () => 396 }, clientWidth: { get: () => 1050 } });
    Object.defineProperties(table, { offsetTop: { get: () => 0 }, offsetHeight: { get: () => contentHeight } });
    Object.defineProperty(table.firstElementChild, 'offsetHeight', { get: () => 38 });
    h.instance.getColumns = () => widths.map(width => ({ isVisible: () => true, getWidth: () => width }));

    h.context.syncCanvasTabulatorEmptyGrid();
    const side = holder.querySelector('.canvas-tabulator-side-grid');
    const bottom = holder.querySelector('.canvas-tabulator-empty-grid');
    assert.equal(side.getAttribute('aria-hidden'), 'true');
    assert.equal(side.style.left, '568px');
    assert.equal(side.style.width, '482px');
    assert.equal(side.style.top, '0px');
    assert.equal(side.style.height, '380px');
    assert.equal(side.style.getPropertyValue('--canvas-empty-row-height'), '38px');
    assert.equal(bottom.style.top, '380px');
    assert.equal(bottom.style.height, '16px');

    contentHeight = 760;
    holder.scrollTop = 200;
    h.context.syncCanvasTabulatorEmptyGrid();
    assert.equal(holder.querySelector('.canvas-tabulator-empty-grid'), null);
    assert.equal(side.style.height, '760px');
    assert.equal(side.style.top, '0px');
    assert.equal(holder.scrollTop, 200);

    widths = [38, 803, 157, 52];
    h.context.syncCanvasTabulatorEmptyGrid();
    assert.equal(holder.querySelector('.canvas-tabulator-side-grid'), null);
    assert.equal(holder.querySelectorAll('.tabulator-row').length, 1);
  } finally { h.close(); }
});

test('query columns move temporarily beside title and never overwrite the saved layout', () => {
  const h = harness();
  try {
    const saved = ['note', 'title', 'url', 'tags', 'dateAdded', 'visitCount', 'lastVisitTime'];
    const writes = [];
    Object.assign(h.context, {
      isReorderingIndexGuard: false,
      getSavedTabulatorColumnOrder: () => saved,
      saveTabulatorColumnOrder: (mode, fields) => writes.push(Array.from(fields)),
      isCanvasTimeSearchQuery: q => q === '@最近',
      isCanvasClickSearchQuery: q => q === '@热度',
      isCanvasHistorySearchQuery: q => q === '@创建',
      NOTE_BROWSER_ROOT_QUERIES: new Set(['*', '{*}']),
    });
    vm.runInContext(['isCanvasTagSearchQuery', 'getCanvasNoteSearchNeedle', 'isCanvasNoteSearchQuery',
      'applyTabulatorColumnOrder', 'ensureCanvasTabulatorIndexColumnFirst'].map(extract).join('\n'), h.context);
    h.context.searchUiState.activeMode = 'bookmark';
    const columns = ['index', 'title', 'url', 'tags', 'note', 'dateAdded', 'lastVisitTime', 'visitCount'].map(field => ({ field }));
    for (const [query, field] of [['@最近', 'lastVisitTime'], ['@热度', 'visitCount'], ['@创建', 'dateAdded'],
      ['#', 'tags'], ['#黄色', 'tags'], ['{#}标签', 'tags'], ['*', 'note'], ['*笔记', 'note'], ['{*}笔记', 'note']]) {
      h.context.searchUiState.query = query;
      const ordered = h.context.applyTabulatorColumnOrder(columns, 'bookmark');
      const fields = Array.from(ordered, c => c.field);
      assert.equal(fields[0], 'index');
      assert.equal(fields[fields.indexOf('title') + 1], field, query);
      assert.equal(columns[1].field, 'title', 'original definitions remain unchanged');
      h.context.ensureCanvasTabulatorIndexColumnFirst({ getColumns: () => ordered.map(c => ({ getField: () => c.field })) }, 'bookmark');
    }
    assert.equal(writes.length, 0);
    h.context.searchUiState.query = 'ordinary';
    assert.deepEqual(Array.from(h.context.applyTabulatorColumnOrder(columns, 'bookmark'), c => c.field), ['index', ...saved]);
    h.context.ensureCanvasTabulatorIndexColumnFirst({ getColumns: () => columns.map(c => ({ getField: () => c.field })) }, 'bookmark');
    assert.equal(writes.length, 1, 'ordinary manual layout still persists');
    for (const mode of ['structure', 'description']) {
      h.context.searchUiState.activeMode = mode;
      h.context.searchUiState.query = '#yellow';
      assert.equal(h.context.getCanvasTabulatorPromotedField(), null, 'commands remain literal in other modes');
    }
  } finally { h.close(); }
});

test('reused bookmark tables update columns when entering, switching and leaving tag/note searches', () => {
  const h = harness();
  try {
    Object.assign(h.context, {
      isCanvasTagSearchQuery: q => q.startsWith('#'),
      isCanvasNoteSearchQuery: q => q.startsWith('*'),
      getSavedTabulatorColumnOrder: () => null,
    });
    vm.runInContext(extract('applyTabulatorColumnOrder'), h.context);
    h.context.searchUiState.activeMode = 'bookmark';
    h.context.canvasSearchTabulatorActiveMode = 'bookmark';
    h.instance.options.layout = h.context.getCanvasTabulatorLayoutMode('bookmark');
    const rows = [{ id: 'a', type: 'bookmark-item', nodeType: 'bookmark', title: 'A', url: 'https://example.com' }];
    for (const [query, expected] of [['ordinary', null], ['#yellow', 'tags'], ['*note', 'note'], ['ordinary', null]]) {
      h.context.searchUiState.query = query;
      h.context.feedCanvasSearchTabulatorData(h.container, rows, query, true);
      const fields = Array.from(h.calls.columns.at(-1), c => c.field);
      if (expected) assert.equal(fields[fields.indexOf('title') + 1], expected);
      else assert.notEqual(fields[fields.indexOf('title') + 1], 'note');
    }
    assert.equal(h.calls.columns.length, 4);
    h.context.feedCanvasSearchTabulatorData(h.container, rows, 'ordinary', true);
    assert.equal(h.calls.columns.length, 4, 'unchanged layout is reused');
    assert.equal(h.calls.init.length, 0);
  } finally { h.close(); }
});

test('right scrollbar immediate sync schedules empty grid via rAF instead of synchronous DOM rebuild', () => {
  const h = harness();
  try {
    let scheduled = 0;
    let syncGridRuns = 0;
    h.context.canvasTabulatorEmptyGridRaf = null;
    h.context.canvasTabulatorRightScrollRaf = null;
    h.context.requestAnimationFrame = () => { scheduled += 1; return scheduled; };
    h.context.cancelAnimationFrame = () => {};
    vm.runInContext(['scheduleCanvasTabulatorEmptyGrid', 'syncCanvasTabulatorRightScrollbarLayout', 'syncCanvasTabulatorRightScrollbar'].map(extract).join('\n'), h.context);
    const origSyncGrid = h.context.syncCanvasTabulatorEmptyGrid;
    h.context.syncCanvasTabulatorEmptyGrid = (...args) => { syncGridRuns += 1; return origSyncGrid(...args); };
    h.context.syncCanvasTabulatorRightScrollbar(true);
    h.context.syncCanvasTabulatorRightScrollbar(true);
    assert.equal(syncGridRuns, 0);
    assert.equal(scheduled, 1);
  } finally { h.close(); }
});

test('bookmark and both domain visit columns distinguish a window zero from no history', () => {
  const h = harness();
  try {
    for (const mode of ['bookmark', 'domain-root', 'domain-host']) {
      const column = h.context.getCanvasTabulatorColumns(true, mode).find(col => col.field === 'visitCount');
      for (const [visitCount, lastVisitTime, text] of [[0, 100, '0'], [0, 0, '-'], [3, 100, '3']]) {
        const html = column.formatter({ getValue: () => visitCount, getData: () => ({ visitCount, lastVisitTime }) });
        assert.match(html, new RegExp(`>${text}<`), mode);
      }
    }
  } finally { h.close(); }
});

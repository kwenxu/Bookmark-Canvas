const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(path.join(__dirname, '../../../Bookmark-Canvas-main/history_html/canvas_info_metrics.js'), 'utf8');

function fixture() {
  const dom = new JSDOM('<!doctype html><div class="temp-canvas-node canvas-info-lightbox-card" data-section-id="s"><div class="bookmark-tree"><div class="tree-node"><div class="tree-item" data-node-id="folder" data-node-type="folder">Folder</div><div class="tree-children expanded"><div class="tree-node"><div class="tree-item" data-node-id="one" data-node-type="bookmark" data-node-url="https://one.example/">One</div></div></div></div></div></div>', { runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  const folder = { id: 'folder', type: 'folder', dateAdded: 1735689600000, children: [{ id: 'one', type: 'bookmark', url: 'https://one.example/', dateAdded: 1735776000000 }] };
  let resolveStats;
  let ready = false;
  const urlMap = new window.Map();
  const requested = [];
  window.HistoryStatsService = {
    isCacheReady: () => ready,
    ensureHistoryStatsIndex: () => new Promise(resolve => { resolveStats = () => { ready = true; resolve({ urlMap }); }; }),
    getBookmarkStatsFromIndex: (node, index) => {
      requested.push({ node, index });
      return { visitCount: node.id === 'folder' ? 9 : 4, lastVisitTime: 1735862400000 };
    }
  };
  window.getTempSection = () => ({ items: [folder] });
  window.getBookmarkItemCreationTime = ({ rawItem }) => {
    const value = rawItem.dateAdded;
    return { dateOnly: value ? new Date(value).toISOString().slice(0, 10) : '', text: value ? new Date(value).toISOString() : '' };
  };
  vm.runInContext(source, dom.getInternalVMContext());
  return { dom, window, card: window.document.querySelector('.temp-canvas-node'), folder, requested, resolve: () => resolveStats(), urlMap };
}

const waitFrame = () => new Promise(resolve => setTimeout(resolve, 60));

test('three columns show creation, loading, and visit data for bookmarks and complete folders', async () => {
  const f = fixture();
  try {
    const cleanup = f.window.CanvasInfoMetrics.attach(f.card);
    const headers = [...f.card.querySelectorAll('.canvas-info-metrics-header .canvas-info-metrics-columns > span')].map(el => el.textContent);
    assert.deepEqual(headers, ['创建时间', '最近访问', '访问次数']);
    const row = f.card.querySelector('[data-node-id="one"]');
    assert.equal(row.querySelector('.canvas-info-metric-created .canvas-info-metric-value').textContent, '2025-01-02');
    assert.equal(row.querySelector('.canvas-info-metric-visits .canvas-info-metric-value').textContent, '…');
    f.resolve();
    await waitFrame();
    assert.equal(row.querySelector('.canvas-info-metric-visits .canvas-info-metric-value').textContent, '4');
    const folder = f.card.querySelector('[data-node-id="folder"] .canvas-info-metric-visits');
    assert.equal(folder.querySelector('.canvas-info-metric-value').textContent, '9');
    assert.match(folder.title, /文件夹内书签/);
    assert.match(folder.querySelector('.canvas-info-metric-label').textContent, /文件夹内书签/);
    let folderClicks = 0;
    folder.closest('.tree-item').addEventListener('click', () => { folderClicks++; });
    folder.click();
    assert.equal(folderClicks, 0);
    assert.ok(f.requested.some(entry => entry.node === f.folder && entry.index.urlMap === f.urlMap));
    cleanup();
    assert.equal(f.card.querySelector('.canvas-info-metrics'), null);
    assert.equal(f.card.querySelector('.canvas-info-metrics-header'), null);
  } finally { f.dom.window.close(); }
});

test('field visibility and lazy-added rows update only inside the information view', async () => {
  const f = fixture();
  try {
    const cleanup = f.window.CanvasInfoMetrics.attach(f.card);
    const checkbox = f.card.querySelector('.canvas-info-fields input');
    checkbox.checked = false;
    checkbox.dispatchEvent(new f.window.Event('change', { bubbles: true }));
    assert.ok(f.card.classList.contains('canvas-info-hide-created'));
    f.folder.children.push({ id: 'two', type: 'bookmark', url: 'https://two.example/' });
    const added = f.window.document.createElement('div');
    added.className = 'tree-node';
    added.innerHTML = '<div class="tree-item" data-node-id="two" data-node-type="bookmark" data-node-url="https://two.example/">Two</div>';
    f.card.querySelector('.tree-children').appendChild(added);
    f.resolve();
    await waitFrame();
    assert.equal(added.querySelector('.canvas-info-metric-visits .canvas-info-metric-value').textContent, '4');
    cleanup();
    assert.ok(!f.card.classList.contains('canvas-info-hide-created'));
    assert.equal(added.querySelector('.canvas-info-metrics'), null);
  } finally { f.dom.window.close(); }
});

test('closing before asynchronous statistics finish does not decorate the restored tree', async () => {
  const f = fixture();
  try {
    const cleanup = f.window.CanvasInfoMetrics.attach(f.card);
    cleanup();
    f.resolve();
    await waitFrame();
    assert.equal(f.card.querySelector('.canvas-info-metrics'), null);
  } finally { f.dom.window.close(); }
});

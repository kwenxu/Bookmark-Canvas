const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const loadCanvasRuntime = require('./helpers/load-canvas-runtime.cjs');

const source = fs.readFileSync(path.join(__dirname, '../../../Bookmark-Canvas-main/history_html/bookmark_canvas_module.js'), 'utf8');
const menuSource = fs.readFileSync(path.join(__dirname, '../../../Bookmark-Canvas-main/history_html/bookmark_tree_context_menu.js'), 'utf8');
function extract(name) {
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf('\n}', start);
  assert.ok(start >= 0 && end >= 0, `Missing ${name}`);
  return source.slice(start, end + 2);
}

function fixture() {
  const runtime = loadCanvasRuntime();
  runtime.run(`
    let canvasInfoOverviewState = null;
    function __wakeCanvasNodeFromLazyState() {}
    function restoreCanvasNodeLayout(element) { element.classList.remove('canvas-node-maximized'); }
    function __markCanvasSectionScrollPerfActive() {}
    function __shouldPreferSectionBodyWheel() { return true; }
    ${extract('__bindCanvasSectionScrollPerformance')}
    ${extract('__clearCanvasInfoOverview')}
    ${extract('__attachCanvasInfoResize')}
    ${extract('__handlePermanentSectionControlsClick')}
    ${extract('openCanvasInfoOverview')}
  `);
  const { document } = runtime.window;
  const parent = document.createElement('div');
  parent.id = 'canvasContent';
  parent.innerHTML = '<section id="one" class="temp-canvas-node"><div class="temp-node-body"><button class="tree">Folder</button></div></section><section id="two" class="md-canvas-node"></section>';
  document.body.appendChild(parent);
  runtime.run('__bindCanvasSectionScrollPerformance(document.querySelector(".temp-node-body"))');
  return { ...runtime, document, parent };
}

test('information view uses the Mermaid microcanvas and restores the original interactive card', () => {
  const r = fixture();
  try {
    const card = r.document.getElementById('one');
    const next = card.nextElementSibling;
    const button = card.querySelector('button');
    let clicks = 0;
    button.addEventListener('click', () => { clicks += 1; });
    assert.equal(r.run('openCanvasInfoOverview(document.getElementById("one"))'), true);
    const overlay = r.document.querySelector('.canvas-info-lightbox-overlay.active');
    assert.ok(overlay && overlay.querySelector('.canvas-mermaid-lightbox-viewport'));
    assert.equal(overlay.querySelector('.canvas-info-lightbox-card'), card);
    button.click();
    assert.equal(clicks, 1);
    const before = overlay.__getScale();
    overlay.__zoomAtPoint(100, 100, 1.25);
    assert.ok(overlay.__getScale() > before);
    const position = overlay.__getTranslate();
    card.querySelector('.temp-node-body').dispatchEvent(new r.window.WheelEvent('wheel', { deltaY: 80, bubbles: true, cancelable: true }));
    assert.notEqual(overlay.__getTranslate().y, position.y);
    const startDrag = overlay.__getTranslate();
    overlay.querySelector('.canvas-info-lightbox-sheet').dispatchEvent(new r.window.MouseEvent('pointerdown', { button: 0, clientX: 100, clientY: 100, bubbles: true, cancelable: true }));
    r.window.dispatchEvent(new r.window.MouseEvent('pointermove', { clientX: 125, clientY: 115, bubbles: true, cancelable: true }));
    r.window.dispatchEvent(new r.window.MouseEvent('pointerup', { clientX: 125, clientY: 115, bubbles: true, cancelable: true }));
    assert.notEqual(overlay.__getTranslate().x, startDrag.x);
    overlay.__closeLightbox();
    assert.equal(card.parentElement, r.parent);
    assert.equal(card.nextElementSibling, next);
    assert.ok(!card.classList.contains('canvas-info-lightbox-card'));
  } finally { r.close(); }
});

test('information view resize changes only the sheet, respects zoom, and resets when reopened', () => {
  const r = fixture();
  try {
    const card = r.document.getElementById('one');
    card.style.width = '350px';
    card.style.height = '250px';
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    const overlay = r.document.querySelector('.canvas-info-lightbox-overlay.active');
    const sheet = overlay.querySelector('.canvas-info-lightbox-sheet');
    const widthHandle = sheet.querySelector('.canvas-info-resize-width');
    const corner = sheet.querySelector('.canvas-info-resize-both');
    Object.defineProperty(card, 'offsetWidth', { get: () => parseFloat(sheet.style.width) || 880 });
    Object.defineProperty(card, 'offsetHeight', { get: () => parseFloat(sheet.style.getPropertyValue('--canvas-info-min-height')) || 200 });
    overlay.__getScale = () => 2;
    widthHandle.dispatchEvent(new r.window.MouseEvent('pointerdown', { button: 0, clientX: 100, bubbles: true, cancelable: true }));
    r.window.dispatchEvent(new r.window.MouseEvent('pointermove', { clientX: 300, bubbles: true, cancelable: true }));
    r.window.dispatchEvent(new r.window.MouseEvent('pointerup', { clientX: 300, bubbles: true }));
    assert.equal(sheet.style.width, '980px');
    corner.dispatchEvent(new r.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    assert.equal(sheet.style.getPropertyValue('--canvas-info-min-height'), '220px');
    corner.click();
    assert.equal(sheet.style.width, '1080px');
    assert.equal(sheet.style.getPropertyValue('--canvas-info-min-height'), '320px');
    overlay.__closeLightbox();
    assert.equal(card.style.width, '350px');
    assert.equal(card.style.height, '250px');
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    const newSheet = r.document.querySelector('.canvas-info-lightbox-sheet');
    assert.notEqual(newSheet.style.width, '1080px');
    assert.equal(newSheet.style.getPropertyValue('--canvas-info-min-height'), '');
  } finally { r.close(); }
});

test('deleting the displayed temp or blank card closes the view without affecting other deletions', () => {
  for (const kind of ['temp', 'blank']) {
    const r = fixture();
    try {
      r.run(`
        CanvasState.tempSections = [{ id: 'one' }];
        CanvasState.mdNodes = [{ id: 'two' }];
        function removeEdgesForNode() {}
        function scheduleBoundsUpdate() {}
        function scheduleScrollbarUpdate() {}
        function scheduleDormancyUpdate() {}
        ${extract('removeTempNode')}
        ${extract('removeMdNode')}
      `);
      const shown = kind === 'temp' ? 'one' : 'two';
      const other = kind === 'temp' ? 'two' : 'one';
      r.run(`openCanvasInfoOverview(document.getElementById('${shown}'))`);
      r.run(kind === 'temp' ? `removeMdNode('${other}', false, { skipSave: true })` : `removeTempNode('${other}', { skipSave: true })`);
      assert.ok(r.document.querySelector('.canvas-info-lightbox-overlay.active'));
      r.run(kind === 'temp' ? `removeTempNode('${shown}', { skipSave: true })` : `removeMdNode('${shown}', false, { skipSave: true })`);
      assert.equal(r.document.querySelector('.canvas-info-lightbox-overlay.active'), null);
      assert.equal(r.document.getElementById(shown), null);
    } finally { r.close(); }
  }
});

test('permanent copy controls work in the information view for search and deletion', () => {
  const r = fixture();
  try {
    r.run(`
      function __isPermanentSectionCopy(el) { return el.classList.contains('permanent-section-copy'); }
      function __getPermanentSectionCopyId(el) { return el.dataset.permanentSectionCopyId; }
      function __getPermanentSectionCanvasNodeId(el) { return el.id; }
      function __readPermanentSectionCopies() { return []; }
      function __writePermanentSectionCopies() {}
      function removeEdgesForNode() {}
      const PERMANENT_SECTION_SCROLL_KEY = 'scroll';
      const PERMANENT_SECTION_EXPANDED_KEY = 'expand';
      ${extract('removePermanentSectionCopy')}
    `);
    const card = r.document.createElement('section');
    card.id = 'copy';
    card.className = 'permanent-bookmark-section permanent-section-copy';
    card.dataset.permanentSectionCopyId = 'copy-id';
    card.innerHTML = '<button class="permanent-section-search-btn">Search</button><button class="permanent-section-remove-btn">Delete</button>';
    r.parent.appendChild(card);
    let searchCalls = 0;
    r.window.triggerAreaSearch = scope => {
      searchCalls++;
      assert.equal(r.document.querySelector('.canvas-info-lightbox-overlay.active'), null);
      assert.equal(card.parentElement, r.parent);
      assert.equal(scope.kind, 'permanent');
      assert.equal(scope.id, 'copy-id');
    };
    r.run('openCanvasInfoOverview(document.getElementById("copy"))');
    card.querySelector('.permanent-section-search-btn').click();
    assert.equal(searchCalls, 1);
    r.run('openCanvasInfoOverview(document.getElementById("copy"))');
    card.querySelector('.permanent-section-remove-btn').click();
    assert.equal(r.document.querySelector('.canvas-info-lightbox-overlay.active'), null);
    assert.equal(r.document.getElementById('copy'), null);
  } finally { r.close(); }
});

test('context-menu scope search closes the information view before opening the same scope', () => {
  for (const [type, id, kind] of [['temporary', 'one', 'temp'], ['md-node', 'two', 'blank'], ['permanent', 'one', 'permanent']]) {
    const r = fixture();
    try {
      const start = menuSource.indexOf('function __handleBookmarkTreeObjectMenuAction(');
      const end = menuSource.indexOf('\n}', start);
      r.run(menuSource.slice(start, end + 2));
      r.run('window.CanvasModule = { closeInfoOverview: __clearCanvasInfoOverview, clearMdSelection() {} }');
      const card = r.document.getElementById(id);
      let calls = 0;
      r.window.triggerAreaSearch = scope => {
        calls++;
        assert.equal(r.document.querySelector('.canvas-info-lightbox-overlay.active'), null);
        assert.equal(card.parentElement, r.parent);
        assert.equal(scope.kind, kind);
        assert.equal(scope.id, kind === 'permanent' ? 'permanentSection' : id);
      };
      r.run(`openCanvasInfoOverview(document.getElementById('${id}'))`);
      r.run(`__handleBookmarkTreeObjectMenuAction('search-scope', { type: '${type}', sectionElement: document.getElementById('${id}'), sectionId: '${id}', nodeId: '${id}' })`);
      assert.equal(calls, 1);
    } finally { r.close(); }
  }
});

test('nested Mermaid preview closes without closing the information view', () => {
  const r = fixture();
  try {
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    const info = r.document.querySelector('.canvas-info-lightbox-overlay.active');
    const wrapper = r.document.createElement('div');
    wrapper.innerHTML = '<svg viewBox="0 0 100 100"></svg>';
    r.document.getElementById('one').appendChild(wrapper);
    r.window.__openCanvasMermaidLightbox(wrapper);
    const diagram = r.document.querySelector('.canvas-mermaid-lightbox-overlay.active:not(.canvas-info-lightbox-overlay)');
    assert.ok(diagram);
    r.window.dispatchEvent(new r.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    assert.ok(!diagram.classList.contains('active'));
    assert.ok(info.classList.contains('active'));
    assert.ok(info.contains(r.document.getElementById('one')));
    info.__closeLightbox();
    assert.equal(r.document.getElementById('one').parentElement, r.parent);
  } finally { r.close(); }
});

test('switching objects restores the first card and closing does not resurrect a deleted card', () => {
  const r = fixture();
  try {
    const one = r.document.getElementById('one');
    const two = r.document.getElementById('two');
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    r.run('openCanvasInfoOverview(document.getElementById("two"))');
    assert.equal(one.parentElement, r.parent);
    assert.ok(r.document.querySelector('.canvas-info-lightbox-overlay.active').contains(two));
    two.remove();
    r.document.querySelector('.canvas-info-lightbox-overlay.active').__closeLightbox();
    assert.equal(r.document.getElementById('two'), null);
  } finally { r.close(); }
});

test('information metrics attach to the live card and clean up before the card returns', () => {
  const r = fixture();
  try {
    const card = r.document.getElementById('one');
    let cleaned = false;
    r.window.CanvasInfoMetrics = { attach(element) {
      assert.equal(element, card);
      return () => {
        assert.ok(element.closest('.canvas-info-lightbox-overlay'));
        cleaned = true;
      };
    } };
    r.run('openCanvasInfoOverview(document.getElementById("one"))');
    r.document.querySelector('.canvas-info-lightbox-overlay.active').__closeLightbox();
    assert.equal(cleaned, true);
    assert.equal(card.parentElement, r.parent);
  } finally { r.close(); }
});

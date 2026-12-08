const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(path.join(__dirname, '../../../Bookmark-Canvas-main/history_html/bookmark_canvas_module.js'), 'utf8');
function extract(name) {
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf('\n}', start);
  assert.ok(start >= 0 && end >= 0, name);
  return source.slice(start, end + 2);
}
function makeDom() {
  return new JSDOM('<!doctype html><div id="canvasWorkspace"><div id="a" class="md-canvas-node"><div class="md-node-toolbar"><button data-action="md-color-toggle"><i></i></button></div></div><div id="outside"></div></div>', { runScripts: 'outside-only', pretendToBeVisual: true });
}

test('temporary color popover returns to its card after menu use and can reopen', () => {
  const dom = makeDom();
  const w = dom.window;
  try {
    const start = source.indexOf('    const clearColorPopoverContextAnchor = () => {');
    const end = source.indexOf('    const isCardEn =', start);
    assert.ok(start >= 0 && end > start);
    w.eval(`
      const CanvasState = {};
      function updateCanvasPopoverState() {}
      function getOverlayContainer() { return document.body; }
      function getTempSectionDefaultColor() { return '#123456'; }
      function syncHistoryChip() {}
      function bindTempPopover(colorWrap, colorBtn, colorPopover, section) {
        ${source.slice(start, end)}
      }
    `);
    const make = () => {
      const wrap = w.document.createElement('div');
      const button = w.document.createElement('button');
      const pop = w.document.createElement('div');
      pop.className = 'temp-color-popover';
      button.innerHTML = '<i></i>';
      wrap.append(button, pop);
      w.document.body.appendChild(wrap);
      w.bindTempPopover(wrap, button, pop, {});
      return { wrap, button, pop };
    };
    const a = make(), b = make();
    a.button.dispatchEvent(new w.CustomEvent('click', { bubbles: true, detail: { __contextAnchorPoint: { x: 20, y: 20 } } }));
    assert.equal(a.pop.parentElement, w.document.body);
    assert.ok(a.pop.classList.contains('open'));
    a.pop.__closeColorPopover();
    assert.equal(a.pop.parentElement, a.wrap);
    a.button.click();
    assert.ok(a.pop.classList.contains('open'));
    assert.equal(a.pop.parentElement, a.wrap);
    a.button.querySelector('i').dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true }));
    a.button.click();
    assert.ok(!a.pop.classList.contains('open'));
    a.button.dispatchEvent(new w.CustomEvent('click', { bubbles: true, detail: { __contextAnchorPoint: { x: 20, y: 20 } } }));
    b.button.click();
    assert.equal(a.pop.parentElement, a.wrap);
    assert.ok(!a.pop.classList.contains('open'));
    assert.ok(b.pop.classList.contains('open'));
    w.document.getElementById('outside').dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true }));
    assert.ok(!b.pop.classList.contains('open'));
    b.button.click();
    assert.ok(b.pop.classList.contains('open'));
  } finally { dom.window.close(); }
});

test('blank card color menu restores its original palette and listener after each close', () => {
  const dom = makeDom();
  const w = dom.window;
  try {
    w.eval(`
      const CanvasState = {};
      function getOverlayContainer() { return document.body; }
      function preventCanvasEventsPropagation() {}
      function updateCanvasPopoverState() {}
      function normalizeHexColor() { return ''; }
      function getBlankNodeDefaultColor() { return '#123456'; }
      function setMdNodeColor(node, color) { node.color = color; }
      function presetToHex() { return '#ff0000'; }
      ${extract('ensureMdColorPopover')}
      ${extract('__clearMdColorPopoverContextAnchor')}
      ${extract('__positionMdColorPopoverAtViewportPoint')}
      ${extract('toggleMdColorPopover')}
      ${extract('closeMdColorPopover')}
    `);
    const toolbar = w.document.querySelector('.md-node-toolbar');
    const button = toolbar.querySelector('button');
    const node = { id: 'a' };
    w.toggleMdColorPopover(toolbar, node, button, { anchorPoint: { x: 20, y: 20 } });
    const pop = w.document.querySelector('.md-color-popover');
    assert.equal(pop.parentElement, w.document.body);
    pop.querySelector('[data-action="md-color-preset"]').click();
    assert.equal(pop.parentElement, toolbar);
    assert.equal(node.color, '1');
    w.toggleMdColorPopover(toolbar, node, button);
    assert.ok(pop.classList.contains('open'));
    assert.equal(w.document.querySelectorAll('.md-color-popover').length, 1);
    w.document.getElementById('outside').dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true }));
    assert.ok(!pop.classList.contains('open'));
    w.toggleMdColorPopover(toolbar, node, button);
    assert.ok(pop.classList.contains('open'));
  } finally { dom.window.close(); }
});

test('context anchored pin options yield to the original pin button', async () => {
  const dom = makeDom();
  const w = dom.window;
  try {
    w.eval(`
      function getOverlayContainer() { return document.body; }
      function preventCanvasEventsPropagation() {}
      function updateCanvasPopoverState() {}
      function __applyPinVisualStateToButton() {}
      ${extract('showCanvasPinPopover')}
    `);
    const button = w.document.querySelector('.md-node-toolbar button');
    const card = w.document.getElementById('a');
    const descriptor = { kind: 'md-node', id: 'a', element: card, getCanvasPin: () => false, getDirectoryPin: () => false };
    button.addEventListener('click', () => w.showCanvasPinPopover(button, descriptor));
    w.showCanvasPinPopover(button, { ...descriptor, anchorPoint: { x: 20, y: 20 } });
    await new Promise(resolve => w.setTimeout(resolve, 5));
    assert.ok(w.document.querySelector('.canvas-pin-popover.open.context-anchored'));
    button.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true }));
    button.click();
    assert.ok(w.document.querySelector('.canvas-pin-popover.open:not(.context-anchored)'));
    await new Promise(resolve => w.setTimeout(resolve, 5));
    button.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true }));
    button.click();
    assert.equal(w.document.querySelector('.canvas-pin-popover.open'), null);
  } finally { dom.window.close(); }
});

test('context rename commits before the card rename button is used', async () => {
  const dom = makeDom();
  const w = dom.window;
  try {
    w.CSS = { escape: value => String(value) };
    w.eval(`
      const section = { id: 'temp', title: 'Before' };
      function ensureTempSectionRendered() {}
      function getTempSection() { return section; }
      function getTempSectionDisplayTitle(s) { return s.title; }
      function getCanvasLanguage() { return 'zh_CN'; }
      function getOverlayContainer() { return document.body; }
      function preventCanvasEventsPropagation() {}
      function __positionTempFloatingPopoverAtPoint() {}
      function saveTempSectionsPatch() {}
      ${extract('openTempSectionRename')}
    `);
    const card = w.document.createElement('div');
    card.className = 'temp-canvas-node';
    card.dataset.sectionId = 'temp';
    card.innerHTML = '<input class="temp-node-title-input"><button class="temp-node-rename-btn">Rename</button>';
    w.document.body.appendChild(card);
    const button = card.querySelector('button');
    let clicks = 0;
    button.addEventListener('click', () => clicks++);
    w.openTempSectionRename('temp', { anchorPoint: { x: 20, y: 20 } });
    await new Promise(resolve => w.setTimeout(resolve, 5));
    w.document.querySelector('.temp-section-rename-popover-input').value = 'After';
    button.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true }));
    button.click();
    assert.equal(w.document.querySelector('.temp-section-rename-popover'), null);
    assert.equal(card.querySelector('input').value, 'After');
    assert.equal(clicks, 1);
  } finally { dom.window.close(); }
});

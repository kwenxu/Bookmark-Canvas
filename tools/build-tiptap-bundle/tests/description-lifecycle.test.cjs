const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { beforeEach, afterEach, test } = require('node:test');
const loadCanvasRuntime = require('./helpers/load-canvas-runtime.cjs');

let runtime;
let window;
beforeEach(() => {
  runtime = loadCanvasRuntime();
  window = runtime.window;
});
afterEach(() => {
  window.document.querySelectorAll('.temp-canvas-node, .permanent-bookmark-section').forEach(card => window.__cleanupCanvasNodeTiptapInstances(card));
  runtime.close();
});
const waitForBlur = () => new Promise(resolve => setTimeout(resolve, 150));
const waitForFocus = () => new Promise(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)));
function note(source = 'original') {
  const fixture = window.createTempDescriptionFixture({ id: `note-${window.document.querySelectorAll('.temp-canvas-node').length}`, descriptionMd: source });
  fixture.enterEditingDescription();
  fixture.descriptionText.__tiptapInstance.rawEditor.view.dom.focus();
  return fixture;
}
function focusOutside() {
  const button = window.document.createElement('button');
  window.document.body.append(button);
  button.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
  button.focus();
}

function putInInformationSheet(card) {
  const overlay = window.document.createElement('div');
  overlay.className = 'canvas-mermaid-lightbox-overlay canvas-info-lightbox-overlay';
  const sheet = window.document.createElement('div');
  sheet.className = 'pele-diagram-container canvas-info-lightbox-sheet';
  overlay.append(sheet);
  window.document.body.append(overlay);
  card.classList.add('canvas-info-lightbox-card');
  sheet.append(card);
}

function installInformationView() {
  const source = fs.readFileSync(path.join(__dirname, '../../../Bookmark-Canvas-main/history_html/bookmark_canvas_module.js'), 'utf8');
  const extract = name => {
    const start = source.indexOf(`function ${name}(`);
    const end = source.indexOf('\n}', start);
    assert.ok(start >= 0 && end >= 0);
    return source.slice(start, end + 2);
  };
  runtime.run(`let canvasInfoOverviewState = null;
    function __wakeCanvasNodeFromLazyState() {}
    function restoreCanvasNodeLayout() {}
    ${['getResizeHandleStyle', '__finishCanvasInteractionBeforeInfoOverview', '__clearCanvasInfoOverview', '__attachCanvasInfoResize', '__handlePermanentSectionControlsClick', 'openCanvasInfoOverview'].map(extract).join('\n')}`);
}

test('temporary descriptions enter editing in the information sheet and save changes', () => {
  const fixture = window.createTempDescriptionFixture({ id: 'info-temp', descriptionMd: 'original' });
  putInInformationSheet(fixture.nodeElement);
  fixture.descriptionText.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  assert.equal(fixture.isEditing(), true);
  const editor = fixture.descriptionText.__tiptapInstance;
  assert.ok(editor);
  editor.rawEditor.commands.insertContent('CHANGED');
  fixture.nodeElement.__commitDescriptionEdit();
  assert.match(window.sectionSaves.at(-1).descriptionMd, /CHANGED/);
});

test('permanent descriptions enter editing in the information sheet and save changes', () => {
  const card = window.document.createElement('div');
  card.id = 'permanentSection';
  card.className = 'permanent-bookmark-section';
  card.innerHTML = '<div class="permanent-section-tip-container"><div class="permanent-section-tip"></div><div class="permanent-section-tip-controls"><button class="permanent-section-tip-close"></button></div></div>';
  window.document.body.append(card);
  window.localStorage.setItem('test-main-tip', 'original');
  window.bindPermanentSectionTipBehavior(card);
  putInInformationSheet(card);
  const text = card.querySelector('.permanent-section-tip');
  text.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  const editor = text.__tiptapInstance;
  assert.ok(editor);
  editor.rawEditor.commands.insertContent('CHANGED');
  card.__commitDescriptionEdit();
  assert.match(window.localStorage.getItem('test-main-tip'), /CHANGED/);
});

test('blank cards can enter editing in the information sheet', () => {
  const { node, element } = window.createBlankFixture('original');
  putInInformationSheet(element);
  element.querySelector('.md-canvas-editor').dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  assert.equal(node.isEditing, true);
  assert.ok(element.__tiptapInstance);
  element.__tiptapInstance.rawEditor.commands.insertContent('CHANGED');
  element.__exitEditMode();
  assert.match(node.text, /CHANGED/);
});

test('actual diagrams inside an information sheet remain protected from description editing', () => {
  const fixture = window.createTempDescriptionFixture({ id: 'info-diagram', descriptionMd: 'original' });
  putInInformationSheet(fixture.nodeElement);
  const diagram = window.document.createElement('div');
  diagram.className = 'pele-diagram-container';
  fixture.descriptionText.append(diagram);
  diagram.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  assert.equal(fixture.isEditing(), false);
});

test('closing the information view commits a temporary description even with focus on its toolbar', async () => {
  installInformationView();
  const fixture = window.createTempDescriptionFixture({ id: 'info-close-temp', descriptionMd: 'original' });
  runtime.run('openCanvasInfoOverview(document.getElementById("info-close-temp"))');
  fixture.descriptionText.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  fixture.descriptionText.__tiptapInstance.rawEditor.commands.insertContent('SAVED');
  await waitForFocus();
  fixture.descriptionControls.querySelector('button').focus();
  await waitForBlur();
  assert.equal(fixture.isEditing(), true);
  window.document.querySelector('.canvas-info-lightbox-overlay').__closeLightbox();
  assert.equal(fixture.isEditing(), false);
  assert.match(window.sectionSaves.at(-1).descriptionMd, /SAVED/);
  assert.ok(!fixture.nodeElement.closest('.canvas-info-lightbox-overlay'));
});

test('closing the information view commits a permanent description even with focus on its toolbar', async () => {
  installInformationView();
  const card = window.document.createElement('div');
  card.id = 'permanentSection';
  card.className = 'permanent-bookmark-section';
  card.innerHTML = '<div class="permanent-section-tip-container"><div class="permanent-section-tip"></div><div class="permanent-section-tip-controls"><button class="permanent-section-tip-close"></button></div></div>';
  window.document.body.append(card);
  window.localStorage.setItem('test-main-tip', 'original');
  window.bindPermanentSectionTipBehavior(card);
  runtime.run('openCanvasInfoOverview(document.getElementById("permanentSection"))');
  const text = card.querySelector('.permanent-section-tip');
  text.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  text.__tiptapInstance.rawEditor.commands.insertContent('SAVED');
  await waitForFocus();
  card.querySelector('.permanent-section-tip-controls button').focus();
  await waitForBlur();
  window.document.querySelector('.canvas-info-lightbox-overlay').__closeLightbox();
  assert.match(window.localStorage.getItem('test-main-tip'), /SAVED/);
  assert.equal(text.__tiptapInstance, null);
  assert.ok(!card.closest('.canvas-info-lightbox-overlay'));
});

test('clicking outside commits a temporary note and destroys its editor', async () => {
  const fixture = note();
  fixture.descriptionText.__tiptapInstance.rawEditor.commands.insertContent('CHANGED');
  assert.equal(window.sectionSaves.length, 0);
  await waitForFocus();
  focusOutside();
  await waitForBlur();
  assert.equal(fixture.isEditing(), false);
  assert.equal(fixture.descEditorApi.isTiptapActive(), false);
  assert.equal(window.sectionSaves.length, 1);
  assert.match(window.sectionSaves[0].descriptionMd, /CHANGED/);
});

test('pressing Escape commits a temporary note safely and destroys its editor', () => {
  const fixture = note();
  fixture.descriptionText.__tiptapInstance.rawEditor.commands.insertContent('COMMITTED_ON_ESC');
  assert.equal(window.sectionSaves.length, 0);
  const event = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  fixture.descriptionText.dispatchEvent(event);
  assert.equal(fixture.isEditing(), false);
  assert.equal(fixture.descEditorApi.isTiptapActive(), false);
  assert.equal(window.sectionSaves.length, 1);
  assert.match(window.sectionSaves[0].descriptionMd, /COMMITTED_ON_ESC/);
});

test('toolbar focus is retained, but a later outside click commits even with an open popover', async () => {
  const fixture = note();
  fixture.descriptionText.__tiptapInstance.rawEditor.commands.insertContent('changed');
  await waitForFocus();
  const popover = window.document.createElement('div');
  popover.className = 'md-format-popover open';
  fixture.descriptionControls.append(popover);
  fixture.descriptionControls.querySelector('button').focus();
  await waitForBlur();
  assert.equal(fixture.isEditing(), true);
  fixture.descriptionText.__tiptapInstance.rawEditor.view.dom.focus();
  focusOutside();
  await waitForBlur();
  assert.equal(fixture.isEditing(), false);
  assert.equal(window.sectionSaves.length, 1);
});

test('opening and closing an unchanged disclosure note does not rewrite its source', () => {
  const source = '<details open><summary>Title</summary><p><strong>Body</strong></p></details>';
  const fixture = note(source);
  fixture.exitEditingDescription({ commit: true });
  assert.equal(fixture.section.descriptionMd, source);
  assert.equal(window.sectionSaves.length, 0);
  assert.ok(fixture.descriptionText.querySelector('details[open] strong'));
});

test('clearing a note stays cleared after blur and reload', async () => {
  const fixture = note();
  fixture.clearTempDescription();
  await waitForFocus();
  focusOutside();
  await waitForBlur();
  assert.equal(fixture.section.descriptionMd, '');
  assert.equal(window.sectionSaves.at(-1).descriptionMd, '');
  assert.equal(fixture.descriptionText.textContent, '');
});

test('virtualization commits a pending temporary draft before destroying the editor', () => {
  const fixture = note();
  const instance = fixture.descriptionText.__tiptapInstance;
  instance.rawEditor.commands.insertContent('saved');
  window.__cleanupCanvasNodeTiptapInstances(fixture.nodeElement, { commit: true });
  assert.equal(instance.isDestroyed, true);
  assert.equal(window.sectionSaves.length, 1);
  assert.match(window.sectionSaves[0].descriptionMd, /saved/);
});

test('deletion teardown destroys an editor without resurrecting it through a save', () => {
  const fixture = note();
  const instance = fixture.descriptionText.__tiptapInstance;
  instance.rawEditor.commands.insertContent('discard');
  window.__cleanupCanvasNodeTiptapInstances(fixture.nodeElement);
  assert.equal(instance.isDestroyed, true);
  assert.equal(window.sectionSaves.length, 0);
  assert.equal(fixture.nodeElement.__commitDescriptionEdit, null);
});

test('a nonfocusable canvas click commits a note even after focusing its toolbar', async () => {
  const fixture = note();
  fixture.descriptionText.__tiptapInstance.rawEditor.commands.insertContent('changed');
  await waitForFocus();
  fixture.descriptionControls.querySelector('button').focus();
  await waitForBlur();
  const canvas = window.document.createElement('div');
  window.document.body.append(canvas);
  canvas.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
  await waitForBlur();
  assert.equal(fixture.isEditing(), false);
  assert.equal(window.sectionSaves.length, 1);
});

test('virtualized permanent cards remove document listeners on every teardown', () => {
  const active = new Set();
  const add = window.document.addEventListener;
  const remove = window.document.removeEventListener;
  window.document.addEventListener = function(type, listener, options) {
    if (type === 'mousedown' && listener.name === 'onPermanentDocMouseDown') active.add(listener);
    return add.call(this, type, listener, options);
  };
  window.document.removeEventListener = function(type, listener, options) {
    if (type === 'mousedown') active.delete(listener);
    return remove.call(this, type, listener, options);
  };
  try {
    for (let i = 0; i < 5; i++) {
      const card = window.document.createElement('div');
      card.className = 'permanent-bookmark-section';
      card.id = `permanent-section-copy-${i}`;
      card.innerHTML = '<div class="permanent-section-tip-container"><div class="permanent-section-tip"></div><div class="permanent-section-tip-controls"><button class="permanent-section-tip-close"></button></div></div>';
      window.document.body.append(card);
      window.bindPermanentSectionTipBehavior(card);
      assert.equal(active.size, 1);
      window.__cleanupCanvasNodeTiptapInstances(card);
      card.remove();
      assert.equal(active.size, 0);
      assert.equal(card.__permanentTipDocMouseDown, null);
    }
  } finally {
    window.document.addEventListener = add;
    window.document.removeEventListener = remove;
  }
});

test('permanent notes retain rich disclosures when edited and committed', () => {
  const card = window.document.createElement('div');
  card.className = 'permanent-bookmark-section';
  card.innerHTML = '<div class="permanent-section-tip-container"><div class="permanent-section-tip"></div><div class="permanent-section-tip-controls"><button class="permanent-section-tip-close"></button></div></div>';
  window.document.body.append(card);
  window.localStorage.setItem('test-main-tip', '<details open><summary>Title</summary><p><strong>Body</strong></p></details>');
  window.bindPermanentSectionTipBehavior(card);
  const text = card.querySelector('.permanent-section-tip');
  text.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }));
  const instance = text.__tiptapInstance;
  assert.ok(instance);
  instance.rawEditor.commands.insertContentAt(instance.rawEditor.state.doc.content.size, { type: 'paragraph', content: [{ type: 'text', text: 'After' }] });
  window.__cleanupCanvasNodeTiptapInstances(card, { commit: true });
  const source = window.localStorage.getItem('test-main-tip');
  assert.match(source, /<details open(?:="")?>/);
  assert.match(source, /<strong>Body<\/strong>/);
  assert.match(source, /After/);
  assert.equal(instance.isDestroyed, true);
});

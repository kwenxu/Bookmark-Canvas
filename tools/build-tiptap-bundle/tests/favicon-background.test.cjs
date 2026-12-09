const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../../../Bookmark-Canvas-main/background.js'), 'utf8');
const code = source.slice(source.indexOf('// Favicon broadcast (align with reference project)'), source.indexOf('function openCanvasViewFromCommand()'));

function harness(fetchImpl) {
  const listeners = [], messages = [];
  const browserAPI = { tabs: { onUpdated: { addListener(fn) { listeners.push(fn); } } }, runtime: {
    getURL: path => `chrome-extension://example${path}`,
    async sendMessage(message) { messages.push(message); }
  } };
  class FileReader {
    readAsDataURL(blob) { blob.arrayBuffer().then(bytes => { this.result = `data:${blob.type};base64,${Buffer.from(bytes).toString('base64')}`; this.onloadend(); }); }
  }
  const context = vm.createContext({ browserAPI, hasRunnableCanvasForegroundPort: () => true,
    fetch: fetchImpl, createImageBitmap: async () => ({ width: 32, height: 32, close() {} }),
    FileReader, Blob, URL, AbortController, setTimeout, clearTimeout, Date, Map, Promise, console });
  vm.runInContext(code, context);
  return { context, messages, onUpdated: (...args) => listeners[0](...args) };
}

const response = type => ({ ok: true, status: 200, headers: { get: () => null }, blob: async () => new Blob(['icon'], { type }) });

test('browser favicon bytes without a MIME type remain a usable image', async () => {
  const h = harness(async () => response(''));
  const fetchIcon = vm.runInContext('fetchImageAsDataUrl', h.context);
  const result = await fetchIcon('chrome-extension://example/_favicon/?pageUrl=https%3A%2F%2Fexample.com&size=32', { includeMeta: true });
  assert.equal(result.meta.resultClass, 'success');
  assert.match(result.dataUrl, /^data:image\/png;base64,/);
});

test('tab icon updates ignore stale responses and recheck the same icon URL after navigation', async () => {
  let release;
  const requests = [];
  const slow = new Promise(resolve => { release = resolve; });
  const h = harness((url, options) => { requests.push({ url, cache: options.cache }); return url.endsWith('/old.png') ? slow : Promise.resolve(response('image/png')); });
  const tab = { id: 7, url: 'https://site.example/page', favIconUrl: 'https://site.example/old.png' };
  const oldRequest = h.onUpdated(7, { favIconUrl: tab.favIconUrl }, tab);
  const updated = { ...tab, favIconUrl: 'https://site.example/new.png' };
  await h.onUpdated(7, { favIconUrl: updated.favIconUrl }, updated);
  release(response('image/png')); await oldRequest;
  assert.equal(h.messages.length, 1, 'late response from the old favicon is discarded');
  await h.onUpdated(7, { status: 'loading' }, updated);
  await h.onUpdated(7, { status: 'complete' }, updated);
  assert.equal(h.messages.length, 2, 'a page refresh rechecks the unchanged favicon URL');
  assert.equal(requests.at(-1).cache, 'no-cache', 'page refresh revalidates even a fresh HTTP cache entry');
  assert.equal(requests[0].cache, 'default');
  assert.equal(requests[1].cache, 'default', 'changed icon URLs use normal HTTP caching');
});

test('redirected icon messages preserve the originating bookmark and stop on later navigation', async () => {
  const h = harness(async () => response('image/png'));
  vm.runInContext(`faviconBookmarkOrigins.set(9, { url: 'https://old.example/shop/one', lastUrl: 'https://old.example/shop/one', expiresAt: Date.now() + 15000 })`, h.context);
  const tab = { id: 9, url: 'https://new.example/shop/one', favIconUrl: 'https://new.example/icon.png' };
  await h.onUpdated(9, { url: tab.url, favIconUrl: tab.favIconUrl, status: 'complete' }, tab);
  assert.equal(h.messages[0].sourceUrl, 'https://old.example/shop/one');
  const next = { ...tab, url: 'https://new.example/other' };
  await h.onUpdated(9, { url: next.url, favIconUrl: next.favIconUrl }, next);
  assert.equal(h.messages[1].sourceUrl, '', 'later navigation cannot update the original bookmark icon');
});

test('completion revalidates an unchanged URL once even after an earlier favicon event', async () => {
  const requests = [];
  const h = harness(async (url, options) => { requests.push(options.cache); return response('image/png'); });
  const tab = { id: 11, url: 'https://site.example/', favIconUrl: 'https://site.example/icon.png' };
  await h.onUpdated(11, { favIconUrl: tab.favIconUrl }, tab);
  await h.onUpdated(11, { status: 'complete', favIconUrl: tab.favIconUrl }, tab);
  await h.onUpdated(11, { status: 'complete' }, tab);
  assert.deepEqual(requests, ['default', 'no-cache'], 'cooldown must not swallow revalidation or repeat it');
  const changed = { ...tab, favIconUrl: 'https://site.example/changed.png' };
  await h.onUpdated(11, { status: 'complete', favIconUrl: changed.favIconUrl }, changed);
  assert.equal(requests.at(-1), 'default', 'new URL on completion uses normal caching');
});

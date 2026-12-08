const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { IDBFactory } = require('fake-indexeddb');

const source = fs.readFileSync(path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/favicon_cache.js'), 'utf8');

test('independent pages serialize favicon priority in shared IndexedDB', async () => {
  const indexedDB = new IDBFactory();
  const makePage = () => {
    const context = vm.createContext({ indexedDB, URL, console, setTimeout, clearTimeout, window: {},
      localStorage: { getItem: key => key === 'bb_favicon_quality_version' ? '9' : '1', setItem() {} } });
    vm.runInContext(source, context);
    const cache = vm.runInContext('FaviconCache', context);
    cache.scheduleIdleCleanup = () => {};
    return cache;
  };
  const a = makePage(), b = makePage();
  await Promise.all([a.init(), b.init()]);
  const url = 'https://shared.example/page';
  const external = 'data:image/png;base64,ZXh0ZXJuYWw=';
  const live = 'data:image/png;base64,bGl2ZQ==';
  await Promise.all([a.save(url, external, { source: 'external' }), b.save(url, live, { source: 'live', observedAt: 200 })]);
  assert.equal(await a.save(url, external, { source: 'external' }), live, 'a late provider cannot overwrite a live icon in another page');
  assert.equal(await b.save(url, 'data:image/png;base64,b2xk', { source: 'live', observedAt: 100 }), live, 'an older tab event cannot replace a newer one');
  a.db.close(); b.db.close();
});

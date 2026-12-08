const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const { createLockManager } = require('./helpers/mock-lock-manager.cjs');
const root = path.resolve(__dirname, '../../../Bookmark-Canvas-main');
const event = () => ({ listeners: [], addListener(listener) { this.listeners.push(listener); } });

test('actual background listeners return the reminder response instead of unsupported action', async () => {
    const values = {}, changes = event();
    const api = { runtime: { id: 'test', onMessage: event(), onInstalled: event(), onStartup: event(), getURL: path => `chrome-extension://test/${path}` },
        storage: { local: { async get(key) { return { [key]: values[key] }; }, async set(data) { Object.assign(values, structuredClone(data)); } }, onChanged: changes },
        bookmarks: {}, windows: {}, tabs: {} };
    const context = vm.createContext({ chrome: api, navigator: { locks: createLockManager() }, console, setTimeout, clearTimeout, URL, Date, Promise, structuredClone });
    context.globalThis = context;
    // The real background router registers alongside the dedicated reminder listener.
    vm.runInContext(fs.readFileSync(path.join(root, 'history_html/maintenance_reminder_store.js'), 'utf8'), context);
    const reminder = fs.readFileSync(path.join(root, 'maintenance_reminder_bg.js'), 'utf8').replace(/^import .*;\s*$/gm, '');
    vm.runInContext(`(function () {\n${reminder}\n})()`, context);
    const background = fs.readFileSync(path.join(root, 'background.js'), 'utf8').replace(/^import .*;\s*$/gm, '');
    vm.runInContext(background, context);
    assert.equal(api.runtime.onMessage.listeners.length, 2);
    const send = (msg) => new Promise((resolve, reject) => {
        let answered = false;
        const timeout = setTimeout(() => reject(new Error('no response')), 1000);
        const respond = result => { if (!answered) { answered = true; clearTimeout(timeout); resolve(result); } };
        for (const listener of api.runtime.onMessage.listeners) listener(msg, { id: 'test' }, respond);
    });
    const first = await send({ action: 'bcs-maintenance-reminder', command: 'read' });
    assert.equal(first.success, true);
    assert.equal(first.state.enabled, true);
    const configured = await send({ action: 'bcs-maintenance-reminder', command: 'configure', enabled: true, intervalMonths: 12 });
    assert.equal(configured.success, true);
    assert.equal(configured.state.intervalMonths, 12);
    assert.equal((await send({ action: 'unknown-action' })).error, 'Unsupported action');
});

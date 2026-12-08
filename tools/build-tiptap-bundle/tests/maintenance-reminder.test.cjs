const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const { createLockManager } = require('./helpers/mock-lock-manager.cjs');
const root = path.resolve(__dirname, '../../../Bookmark-Canvas-main');
const makeEvent = () => ({ listeners: [], addListener(fn) { this.listeners.push(fn); }, emit(...args) { this.listeners.forEach(fn => { try { fn(...args); } catch (_) {} }); } });

test('calendar reminder shares one six-month schedule, requires acknowledgement, and ignores stale acknowledgements', async () => {
    let now = +new Date(2025, 7, 31, 12), writes = 0;
    const realNow = Date.now, values = {}, oldNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: createLockManager() } });
    Date.now = () => now;
    global.chrome = { runtime: { id: 'test', onInstalled: makeEvent(), onMessage: makeEvent() }, storage: { local: {
        async get(key) { return { [key]: structuredClone(values[key]) }; },
        async set(v) { writes++; Object.assign(values, structuredClone(v)); }
    } } };
    try {
        await import(pathToFileURL(path.join(root, 'maintenance_reminder_bg.js')).href + '?test=calendar');
        const send = (command, rest = {}) => new Promise(resolve => global.chrome.runtime.onMessage.emit({ action: 'bcs-maintenance-reminder', command, ...rest }, { id: 'test' }, resolve));
        const [a, b] = await Promise.all([send('read'), send('read')]);
        assert.equal(writes, 1);
        assert.equal(a.state.nextDueAt, +new Date(2026, 1, 28), 'month end is clamped and reminder starts on that date');
        assert.deepEqual(a, b);
        assert.equal(a.state.enabled, true, 'new reminders are enabled by default');
        assert.equal(a.state.initializedAt, now);
        assert.equal(a.state.lastAcknowledgedAt, null);
        assert.equal(a.state.intervalMonths, 6);
        assert.equal((await send('acknowledge', { nextDueAt: a.state.nextDueAt, revision: a.state.revision })).state.nextDueAt, a.state.nextDueAt, 'cannot dismiss before due');
        now = a.state.nextDueAt;
        const [first, stale] = await Promise.all([send('acknowledge', { nextDueAt: a.state.nextDueAt, revision: a.state.revision }), send('acknowledge', { nextDueAt: a.state.nextDueAt, revision: a.state.revision })]);
        assert.equal(first.state.nextDueAt, +new Date(2026, 7, 28));
        assert.deepEqual(first, stale);
        assert.equal(writes, 2, 'duplicate acknowledgements do not reset schedule twice');
        global.chrome.runtime.onInstalled.emit({ reason: 'update' });
        await send('read');
        assert.equal(writes, 2, 'extension update does not reset schedule');
        const configured = await send('configure', { enabled: true, intervalMonths: 3 });
        assert.equal(configured.state.lastAcknowledgedAt, now);
        assert.equal(configured.state.nextDueAt, +new Date(2026, 4, 28), 'changing interval uses last acknowledgement');
        const disabled = await send('configure', { enabled: false, intervalMonths: 3 });
        assert.equal(disabled.state.nextDueAt, null);
        assert.equal((await send('read')).state.enabled, false, 'off persists after read');
        const unchanged = await send('acknowledge', { nextDueAt: null, revision: disabled.state.revision });
        assert.equal(unchanged.state.enabled, false, 'stale acknowledgement cannot re-enable');
        assert.equal((await send('configure', { enabled: true, intervalMonths: 0 })).success, false);
        const reenabled = await send('configure', { enabled: true, intervalMonths: 3 });
        assert.equal(reenabled.state.nextDueAt, configured.state.nextDueAt);
        const oldNotice = await send('acknowledge', { nextDueAt: configured.state.nextDueAt, revision: configured.state.revision });
        assert.equal(oldNotice.state.revision, reenabled.state.revision, 'an old notice cannot acknowledge a re-enabled schedule with the same date');
        const restored = await send('configure', { enabled: true, intervalMonths: 12 });
        assert.equal(restored.state.nextDueAt, +new Date(2027, 1, 28));
        // Upgrade keeps the old exact deadline, but does not invent the original date.
        values.bcs_maintenance_reminder_v1 = { nextDueAt: now + 200000 };
        const legacy = (await send('read')).state;
        assert.equal(legacy.nextDueAt, now + 200000);
        assert.equal(legacy.initializedAt, null);
        assert.equal(legacy.cycleStartedAt, now);
        assert.equal(legacy.initializationSource, 'upgrade');
        assert.equal(values.bcs_maintenance_reminder_v1.cycleStartedAt, now, 'upgrade date persists');
        const migrated = (await send('configure', { enabled: true, intervalMonths: 2 })).state;
        assert.equal(migrated.initializedAt, null, 'legacy first start remains unknown');
        assert.equal(migrated.cycleStartedAt, now, 'new cycle start is recorded when changing legacy settings');
        assert.equal(migrated.nextDueAt, +new Date(2026, 3, 28));
        values.bcs_maintenance_reminder_v1 = { ...migrated, nextDueAt: now + 3600000 };
        const sameDay = await send('acknowledge-day', { nextDueAt: now + 3600000, revision: migrated.revision });
        assert.equal(sameDay.state.lastAcknowledgedAt, now, 'legacy timestamp can be acknowledged earlier on its due date');
    } finally { Date.now = realNow; delete global.chrome; if (oldNavigator) Object.defineProperty(globalThis, 'navigator', oldNavigator); else delete globalThis.navigator; }
});

test('reminder persists on reload, synchronizes acknowledgement and links to cleanup', async () => {
    const key = 'bcs_maintenance_reminder_v1', due = Date.now() - 1000;
    let stored = { nextDueAt: due }, navigation, failAck = true;
    const changes = makeEvent();
    function page() {
        const dom = new JSDOM('<!doctype html><body><button id="before">Before</button></body>', { runScripts: 'outside-only', pretendToBeVisual: true });
        const w = dom.window;
        const NativeObserver = w.MutationObserver;
        w.__reminderObserverActive = false;
        w.MutationObserver = class extends NativeObserver {
            observe(...args) { w.__reminderObserverActive = true; return super.observe(...args); }
            disconnect() { w.__reminderObserverActive = false; return super.disconnect(); }
        };
        Object.defineProperty(w.document, 'visibilityState', { value: 'visible', configurable: true });
        const query = w.document.querySelector.bind(w.document);
        w.document.querySelector = selector => selector === 'dialog:modal' ? query('dialog[open]') : query(selector);
        w.chrome = { storage: { onChanged: changes }, runtime: { sendMessage: async msg => {
            if (msg.command === 'acknowledge-day') {
                if (failAck) throw Error('write failed');
                stored = { nextDueAt: Date.now() + 86400000 * 2 };
                changes.emit({ [key]: { newValue: stored } }, 'local');
            }
            return { success: true, state: stored };
        } } };
        w.BookmarkCanvasMaintenanceStore = { dayStart: value => { const d = new Date(value); return d.setHours(0, 0, 0, 0); }, send: async (command, values = {}) => { const result = await w.chrome.runtime.sendMessage({ action: 'bcs-maintenance-reminder', command, ...values }); if (!result.success) throw Error(result.error); return result.state; } };
        w.CanvasInfoManage = { async open(options) { navigation = options; return true; } };
        w.document.getElementById('before').focus();
        vm.runInContext(fs.readFileSync(path.join(root, 'history_html/maintenance_reminder.js'), 'utf8'), dom.getInternalVMContext());
        w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
        return dom;
    }
    const a = page(), b = page();
    const tick = () => new Promise(resolve => setTimeout(resolve, 10));
    try {
        await tick();
        const ta = a.window.document.querySelector('.maintenance-reminder'), tb = b.window.document.querySelector('.maintenance-reminder');
        assert.equal(ta.hidden, false); assert.equal(tb.hidden, false);
        assert.equal(a.window.__reminderObserverActive, true, 'modal observation runs only while the reminder is visible');
        const dialog = a.window.document.createElement('dialog');
        a.window.document.body.append(dialog); dialog.setAttribute('open', '');
        await tick();
        assert.equal(ta.hidden, true, 'a newly opened modal hides the reminder');
        assert.equal(a.window.__reminderObserverActive, false, 'observation stops while the reminder is hidden');
        dialog.removeAttribute('open'); dialog.dispatchEvent(new a.window.Event('close')); await tick();
        assert.equal(ta.hidden, false, 'the overdue reminder returns after the modal closes');
        assert.equal(a.window.__reminderObserverActive, true);
        stored = { enabled: false, intervalMonths: 6, nextDueAt: null };
        changes.emit({ [key]: { newValue: stored } }, 'local');
        assert.equal(ta.hidden, true); assert.equal(tb.hidden, true);
        assert.equal(a.window.__reminderObserverActive, false, 'disabled reminders do not observe document changes');
        stored = { enabled: true, intervalMonths: 6, nextDueAt: due };
        changes.emit({ [key]: { newValue: stored } }, 'local');
        assert.equal(ta.hidden, false); assert.equal(tb.hidden, false, 're-enabling an overdue reminder shows it');
        ta.querySelector('button').click(); await tick();
        assert.equal(navigation.section, 'maintenance'); assert.equal(navigation.target, 'unbookmarked');
        assert.equal(ta.hidden, false, 'opening without a modal never acknowledges');
        ta.querySelectorAll('button')[1].click(); await tick();
        assert.equal(ta.hidden, false, 'failed save keeps reminder visible');
        assert.match(ta.textContent, /确认失败/);
        a.window.close();
        const c = page(); await tick();
        try {
            assert.equal(c.window.document.querySelector('.maintenance-reminder').hidden, false, 'reopening still shows unacknowledged reminder');
            failAck = false;
            tb.querySelectorAll('button')[1].focus();
            tb.querySelectorAll('button')[1].click(); await tick();
            assert.equal(tb.hidden, true);
            assert.equal(b.window.document.activeElement.id, 'before', 'confirmation returns focus to prior control');
            assert.equal(c.window.document.querySelector('.maintenance-reminder').hidden, true, 'acknowledgement propagates across windows');
        } finally { c.window.close(); }
    } finally { a.window.close(); b.window.close(); }
});

test('visibility checks reuse the daily state while still showing reminders that become due', async () => {
    const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    let now = +new Date(2026, 11, 8, 12), reads = 0, visible = true;
    const changes = makeEvent();
    let state = { enabled: true, nextDueAt: now + 86400000 * 100, revision: 1 };
    const NativeDate = w.Date;
    w.Date = class extends NativeDate {
        constructor(...args) { super(...(args.length ? args : [now])); }
        static now() { return now; }
    };
    Object.defineProperty(w.document, 'visibilityState', { get: () => visible ? 'visible' : 'hidden' });
    w.chrome = { runtime: { sendMessage() {} }, storage: { onChanged: changes } };
    w.BookmarkCanvasMaintenanceStore = { dayStart: value => { const d = new Date(value); return d.setHours(0, 0, 0, 0); }, async send() { reads++; return { ...state }; } };
    vm.runInContext(fs.readFileSync(path.join(root, 'history_html/maintenance_reminder.js'), 'utf8'), dom.getInternalVMContext());
    w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
    const tick = () => new Promise(resolve => setTimeout(resolve, 10));
    const toggle = () => {
        visible = false; w.document.dispatchEvent(new w.Event('visibilitychange'));
        visible = true; w.document.dispatchEvent(new w.Event('visibilitychange'));
    };
    try {
        await tick();
        assert.equal(reads, 1, 'page initialization reads once');
        toggle(); toggle(); toggle(); await tick();
        assert.equal(reads, 1, 'repeated returns on the same day do not read storage');
        now += 86400000;
        toggle(); await tick();
        assert.equal(reads, 2, 'the first return on a new day rechecks storage');
        visible = false; w.document.dispatchEvent(new w.Event('visibilitychange'));
        state = { ...state, nextDueAt: now + 1000, revision: 2 };
        changes.emit({ bcs_maintenance_reminder_v1: { newValue: state } }, 'local');
        visible = true; w.document.dispatchEvent(new w.Event('visibilitychange')); await tick();
        assert.equal(reads, 2, 'due check uses the cached synchronized state');
        assert.equal(w.document.querySelector('.maintenance-reminder').hidden, false, 'returning after the deadline shows the reminder');
    } finally { w.close(); }
});

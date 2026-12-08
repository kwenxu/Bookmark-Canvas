const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createLockManager } = require('./helpers/mock-lock-manager.cjs');
const source = fs.readFileSync(path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/maintenance_reminder_store.js'), 'utf8');

test('upgraded pages safely initialize and update reminders when an older worker rejects the action', async () => {
    const values = {}, KEY = 'bcs_maintenance_reminder_v1';
    let writes = 0, unsupported = true;
    const api = { runtime: { async sendMessage() { return unsupported ? { success: false, error: 'Unsupported action' } : { success: false, error: 'invalid-reminder-settings' }; } },
        storage: { local: {
            async get(key) { await new Promise(r => setImmediate(r)); return { [key]: structuredClone(values[key]) }; },
            async set(value) { writes++; await new Promise(r => setImmediate(r)); Object.assign(values, structuredClone(value)); }
        } } };
    const locks = createLockManager();
    function page() {
        const context = vm.createContext({ chrome: api, navigator: { locks }, structuredClone, Date, console });
        vm.runInContext(source, context);
        return context.BookmarkCanvasMaintenanceStore;
    }
    const a = page(), b = page();
    const [first, peer] = await Promise.all([a.send('read'), b.send('read')]);
    assert.equal(writes, 1, 'two pages serialize initialization');
    assert.equal(first.initializedAt, peer.initializedAt);
    assert.equal(first.enabled, true);
    assert.ok(first.nextDueAt > first.initializedAt);
    const disabled = await a.send('configure', { enabled: false, intervalMonths: 6 });
    assert.equal(disabled.enabled, false);
    assert.equal((await b.send('read')).enabled, false, 'new page reads saved setting');
    const changes = await Promise.all([
        a.send('configure', { enabled: true, intervalMonths: 3 }),
        b.send('configure', { enabled: true, intervalMonths: 12 })
    ]);
    const final = await a.send('read');
    assert.equal(final.revision, 3);
    assert.deepEqual(changes.map(state => state.revision).sort(), [2, 3]);
    assert.ok([3, 12].includes(final.intervalMonths));
    await Promise.all([
        a.send('configure-patch', { enabled: false }),
        b.send('configure-patch', { intervalMonths: 9 })
    ]);
    const patched = await a.send('read');
    assert.equal(patched.enabled, false, 'concurrent interval update does not overwrite the switch');
    assert.equal(patched.intervalMonths, 9, 'concurrent switch update does not overwrite the interval');
    api.runtime.sendMessage = async () => ({ success: false, error: 'invalid-reminder-command' });
    assert.equal((await a.send('configure-patch', { intervalMonths: 8 })).intervalMonths, 8, 'older reminder worker supports patch through the locked fallback');
    const legacyDeadline = new Date(); legacyDeadline.setHours(23, 59, 59, 999);
    values[KEY] = { ...values[KEY], enabled: true, nextDueAt: legacyDeadline.getTime() };
    const acknowledged = await a.send('acknowledge-day', { nextDueAt: legacyDeadline.getTime(), revision: values[KEY].revision });
    assert.ok(acknowledged.lastAcknowledgedAt, 'older reminder worker uses the locked fallback for calendar-day acknowledgement');
    unsupported = false;
    api.runtime.sendMessage = async () => ({ success: false, error: 'invalid-reminder-settings' });
    await assert.rejects(a.send('configure', { enabled: true, intervalMonths: 0 }), /invalid-reminder-settings/, 'genuine errors do not trigger fallback');

    values[KEY] = { nextDueAt: Date.now() + 3600000 };
    unsupported = true;
    api.runtime.sendMessage = async () => ({ success: false, error: 'Unsupported action' });
    const upgraded = await a.send('read');
    assert.equal(upgraded.initializedAt, null, 'historical start is not fabricated');
    assert.equal(upgraded.initializationSource, 'upgrade');
    assert.ok(upgraded.cycleStartedAt > 0);
    assert.equal(upgraded.nextDueAt, values[KEY].nextDueAt, 'existing deadline is preserved');
});

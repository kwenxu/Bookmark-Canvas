const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html');
const event = () => ({ listeners: [], addListener(fn) { this.listeners.push(fn); }, emit(...args) { this.listeners.forEach(fn => fn(...args)); } });

test('loaded history seeds URL edits, nested temporary bookmarks and bulk imports without waiting for delta sync', async () => {
    const now = Date.now(), visits = new Map(), storage = {}, timers = new Map();
    const reads = [];
    const bookmarks = { getTree: cb => cb([{ id: '0', children: [{ id: '1', url: 'https://seed.test/initial' }] }]), onCreated: event(), onChanged: event() };
    const chrome = { runtime: {}, bookmarks,
        history: {
            getVisits: ({ url }, cb) => { reads.push(url); cb(visits.get(url) || []); },
            search: (q, cb) => cb([...visits].map(([url, rows]) => ({ url, visitCount: rows.length, lastVisitTime: now - 1000 })))
        },
        storage: { onChanged: event(), local: {
            get: (keys, cb) => cb(Object.fromEntries(keys.filter(k => k in storage).map(k => [k, storage[k]]))),
            set: (data, cb) => { Object.assign(storage, data); cb?.(); }
        } }
    };
    let timerId = 0;
    const context = vm.createContext({ console, Map, Set, URL, Date, Promise, structuredClone, chrome,
        setTimeout(fn, ms) { if (ms === 0) { queueMicrotask(fn); return 0; } const id = ++timerId; timers.set(id, { fn, ms }); return id; },
        clearTimeout: id => timers.delete(id), addEventListener() {}, dispatchEvent() {}, Event: class {},
        SearchIndexDb: { getBookmarkVisitStats: async () => null, getBookmarkVisitMeta: async () => ({}), saveBookmarkVisitStats: async () => true }
    });
    context.window = context;
    for (const file of ['tracking/canonical_url.js', 'search/history_stats_service.js']) vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context);
    const stats = context.HistoryStatsService;
    bookmarks.onCreated.emit('cold', { url: 'https://seed.test/cold' });
    assert.equal([...timers.values()].filter(t => t.ms === 220).length, 0, 'cold statistics stay lazy');
    await stats.ensureMemoryLoaded({ awaitSync: true });
    const add = url => { visits.set(url, [{ visitId: url, visitTime: now - 1000, transition: 'link' }]); return { url, title: url }; };
    const changed = add('https://seed.test/edited'), temp = add('https://seed.test/temp');
    bookmarks.onChanged.emit('1', changed);
    chrome.storage.onChanged.emit({ 'bcs:section:temp': { newValue: JSON.stringify({ items: [{ type: 'folder', children: [{ type: 'bookmark', ...temp }] }] }) } }, 'local');
    const bulk = Array.from({ length: 205 }, (_, i) => add(`https://seed.test/bulk-${i}`));
    bulk.forEach((row, i) => bookmarks.onCreated.emit(String(i + 100), row));
    const scheduled = [...timers.entries()].filter(([, t]) => t.ms === 220);
    assert.equal(scheduled.length, 1, 'all sources share one debounced seed batch');
    timers.delete(scheduled[0][0]);
    await scheduled[0][1].fn();
    for (const row of [changed, temp, ...bulk]) {
        assert.equal(stats.getBookmarkStatsFromIndex(row).visitCount, 1, `seeded ${row.url}`);
    }
    const before = reads.length;
    bookmarks.onChanged.emit('1', { title: 'Only rename' });
    chrome.storage.onChanged.emit({ 'bcs:section:temp': { newValue: { items: [{ type: 'bookmark', ...temp, title: 'Renamed' }] } } }, 'local');
    assert.equal([...timers.values()].filter(t => t.ms === 220).length, 0, 'known URLs and title-only edits never rescan history');
    assert.equal(reads.length, before);
    const trackedUrl = stats.normalizeHistoryUrl('https://seed.test/tracked');
    const emptyUrl = stats.normalizeHistoryUrl('https://seed.test/untracked');
    const index = { urlMap: new Map(), timeMap: new Map([[trackedUrl, { wakeCount: 0, activeTimeMs: 0 }]]) };
    assert.equal(stats.getBookmarkStatsFromIndex({ url: 'https://seed.test/tracked' }, index).hasTrackingData, true);
    assert.equal(stats.getBookmarkStatsFromIndex({ url: 'https://seed.test/untracked' }, index).hasTrackingData, false);
    assert.notEqual(trackedUrl, emptyUrl);
    const grouped = stats.computeFolderAggregatedStats([{ url: 'https://seed.test/tracked' }, { url: 'https://seed.test/untracked' }], index);
    assert.equal(grouped.hasTrackingData, true);
    assert.equal(grouped.totalWakes, 0);
    assert.equal(stats.computeFolderAggregatedStats([{ url: 'https://seed.test/untracked' }], index).hasTrackingData, false);
});

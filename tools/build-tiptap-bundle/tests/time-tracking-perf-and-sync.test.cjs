const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const { IDBFactory } = require('fake-indexeddb');
require('fake-indexeddb/auto');

const repoMain = path.resolve(__dirname, '../../../Bookmark-Canvas-main');
const eventHub = () => ({ handlers: [], addListener(fn) { this.handlers.push(fn); } });

function createSwFixture(bookmarkCount = 200) {
  const local = {}, session = {}, alarms = new Map();
  const counters = { localWrites: 0, sessionWrites: 0, sessionRemoves: 0, treeReads: 0, broadcasts: [] };
  let failNextSessionSet = false;
  const tabs = new Map([[1, { id: 1, windowId: 1, active: true, url: 'https://unbookmarked.test/' }]]);
  let tree = [{
    id: '0',
    children: [{
      id: '1',
      title: 'Folder',
      children: Array.from({ length: bookmarkCount }, (_, i) => ({
        id: String(i + 10),
        title: `Bookmark ${i}`,
        url: `https://bm.test/${i}`
      }))
    }]
  }];
  const area = (values, isSession) => ({
    async get(keys) {
      const out = {};
      for (const k of Array.isArray(keys) ? keys : [keys]) if (k in values) out[k] = structuredClone(values[k]);
      return out;
    },
    async set(entries) {
      if (isSession) {
        counters.sessionWrites++;
        if (failNextSessionSet) {
          failNextSessionSet = false;
          throw new Error('simulated-session-write-failure');
        }
      } else {
        counters.localWrites++;
      }
      Object.assign(values, structuredClone(entries));
    },
    async remove(keys) {
      if (isSession) counters.sessionRemoves++;
      else counters.localWrites++;
      for (const k of Array.isArray(keys) ? keys : [keys]) delete values[k];
    }
  });
  const api = {
    runtime: {
      contexts: [{ documentId: 'doc-1' }],
      async getContexts() { return api.runtime.contexts; },
      id: 'ext-test',
      onMessage: eventHub(),
      onStartup: eventHub(),
      onInstalled: eventHub()
    },
    storage: { local: area(local, false), session: area(session, true), onChanged: eventHub() },
    bookmarks: { async getTree() { counters.treeReads++; return structuredClone(tree); } },
    tabs: {
      async query() { return [...tabs.values()].map(x => ({ ...x })); },
      async get(id) { return tabs.has(id) ? { ...tabs.get(id) } : null; },
      onCreated: eventHub(), onUpdated: eventHub(), onActivated: eventHub(),
      onRemoved: eventHub(), onDetached: eventHub(), onAttached: eventHub(), onReplaced: eventHub()
    },
    windows: { async getLastFocused() { return { id: 1, focused: true }; }, onFocusChanged: eventHub(), onRemoved: eventHub() },
    idle: { state: 'active', async queryState() { return api.idle.state; }, setDetectionInterval() {}, onStateChanged: eventHub() },
    alarms: {
      async get(name) { return alarms.get(name); },
      async create(name, value) { alarms.set(name, value); },
      async clear(name) { alarms.delete(name); },
      onAlarm: eventHub()
    }
  };
  for (const name of ['onCreated', 'onRemoved', 'onChanged', 'onMoved', 'onChildrenReordered', 'onImportBegan', 'onImportEnded']) {
    api.bookmarks[name] = eventHub();
  }
  const message = (command, rest = {}, sender = { id: 'ext-test', documentId: 'doc-1' }) => new Promise((resolve, reject) => {
    const fn = api.runtime.onMessage.handlers[0];
    fn({ action: 'bcs-time-tracking', command, ...rest }, sender, res => res?.success ? resolve(res) : reject(new Error(res?.error || 'failed')));
  });
  const emit = async (ev, ...args) => {
    for (const fn of ev.handlers) await fn(...args);
    return message('read');
  };
  const clearHandlers = () => {
    for (const group of [api.runtime, api.tabs, api.windows, api.idle, api.alarms, api.bookmarks, api.storage]) {
      for (const value of Object.values(group)) if (value?.handlers) value.handlers = [];
    }
  };
  return {
    api, local, session, alarms, counters, tabs, message, emit, clearHandlers,
    setTree(next) { tree = next; },
    failNextSessionWrite() { failNextSessionSet = true; }
  };
}

test('non-bookmark events with an open background bookmarked tab cause zero session/IDB writes and zero broadcasts; consecutive checkpoints & delta sync & ref cache work', async () => {
  const realNow = Date.now;
  let clock = +new Date(2026, 11, 9, 10, 0, 0);
  Date.now = () => clock;
  const f = createSwFixture(100);
  global.chrome = f.api;
  global.BroadcastChannel = class {
    postMessage(msg) { f.counters.broadcasts.push(msg); }
    addEventListener() {}
  };

  try {
    const loadWorker = () => import(pathToFileURL(path.join(repoMain, 'time_tracker_bg.js')).href + `?perf=${Math.random()}`);
    await loadWorker();
    await f.message('read');

    // Open & admit 1 bookmarked tab, then switch to an unbookmarked tab so bookmarked tab sits in BACKGROUND
    f.tabs.set(1, { id: 1, windowId: 1, active: true, url: 'https://bm.test/0' });
    await f.emit(f.api.tabs.onUpdated, 1, { url: 'https://bm.test/0' }, f.tabs.get(1));
    clock += 5000;
    f.tabs.set(1, { id: 1, windowId: 1, active: false, url: 'https://bm.test/0' });
    f.tabs.set(2, { id: 2, windowId: 1, active: true, url: 'https://other.invalid/start' });
    await f.emit(f.api.tabs.onCreated, f.tabs.get(2));
    await f.emit(f.api.tabs.onActivated, { tabId: 2, windowId: 1 });

    // Baseline counters while bm.test/0 is open in background
    const snapSessionWrites = f.counters.sessionWrites;
    const snapBroadcasts = f.counters.broadcasts.length;

    // 15 non-bookmark navigations, tab switches, creates & closes
    for (let i = 0; i < 15; i++) {
      clock += 1000;
      f.tabs.set(2, { id: 2, windowId: 1, active: true, url: `https://other.invalid/p/${i}` });
      for (const fn of f.api.tabs.onUpdated.handlers) await fn(2, { url: `https://other.invalid/p/${i}` }, f.tabs.get(2));
    }
    f.tabs.set(3, { id: 3, windowId: 1, active: false, url: 'https://other.invalid/extra' });
    for (const fn of f.api.tabs.onCreated.handlers) await fn(f.tabs.get(3));
    f.tabs.delete(3);
    for (const fn of f.api.tabs.onRemoved.handlers) await fn(3);
    await f.message('read');

    assert.equal(f.counters.sessionWrites, snapSessionWrites, 'non-bookmark navigations/creates/closes do not write session storage');
    assert.equal(f.counters.broadcasts.length, snapBroadcasts, 'non-bookmark navigations/creates/closes do not flush IDB or broadcast');

    // Consecutive direct checkpoints: two bookmarked tabs flush back-to-back without double session writes or lost seq++
    f.tabs.set(4, { id: 4, windowId: 1, active: false, url: 'https://bm.test/1' });
    await f.emit(f.api.tabs.onCreated, f.tabs.get(4));
    f.tabs.set(4, { id: 4, windowId: 1, active: true, url: 'https://bm.test/1' });
    f.tabs.set(2, { id: 2, windowId: 1, active: false, url: 'https://other.invalid/p/14' });
    await f.emit(f.api.tabs.onActivated, { tabId: 4, windowId: 1 });
    clock += 4000; // admit bm.test/1

    const clientSnap = await f.message('read');
    const beforeDirectSessionWrites = f.counters.sessionWrites;
    // Direct checkpoint #1: close bm.test/1 (settles BOTH bm.test/0 and bm.test/1!)
    f.tabs.delete(4);
    await f.emit(f.api.tabs.onRemoved, 4);
    assert.equal(f.counters.sessionWrites - beforeDirectSessionWrites, 1, 'direct checkpoint writes session at most once (no double write)');

    // Direct checkpoint #2: navigate bm.test/0 away
    clock += 5000;
    f.tabs.set(1, { id: 1, windowId: 1, active: true, url: 'https://bm.test/0' });
    await f.emit(f.api.tabs.onActivated, { tabId: 1, windowId: 1 });
    clock += 4000;
    const beforeSecondFlush = f.counters.sessionWrites;
    f.tabs.set(1, { id: 1, windowId: 1, active: true, url: 'https://other.invalid/done' });
    await f.emit(f.api.tabs.onUpdated, 1, { url: 'https://other.invalid/done' }, f.tabs.get(1));
    assert.equal(f.counters.sessionWrites - beforeSecondFlush, 0, 'removing last tracked session removes empty session journal instead of double writing');

    // Delta sync from clientSnap (revision + generation): returns ONLY the 2 touched URLs, not full table
    const delta = await f.message('read', { revision: clientSnap.revision, generation: clientSnap.generation });
    assert.equal(delta.mode, 'delta');
    assert.equal(delta.records, null);
    assert.deepEqual(new Set(delta.deltaUrls), new Set(['bm.test/0', 'bm.test/1']), 'delta read set matches exact committed touchedUrls');
    assert.equal(delta.deltaRecords.length, 2);

    // Consecutive checkpoint accounting correctness check (bm.test/0 accrued both segments!)
    const bm0 = delta.deltaRecords.find(r => r.canonicalUrl === 'bm.test/0');
    const bm0Active = Object.values(bm0.recentDays).reduce((s, x) => s + x[1], 0);
    assert.equal(bm0Active, 9000, 'consecutive direct checkpoints preserve both 5s + 4s active segments via monotonic seq++');

    // IDB commit succeeds but session.set fails -> SW cold restart recovers cleanly from IDB meta without double counting
    f.tabs.set(1, { id: 1, windowId: 1, active: true, url: 'https://bm.test/2' });
    await f.emit(f.api.tabs.onUpdated, 1, { url: 'https://bm.test/2' }, f.tabs.get(1));
    clock += 4000;
    f.failNextSessionWrite();
    await f.emit(f.api.alarms.onAlarm, { name: 'bcs-time-tracking-flush' });
    const afterIdbCommit = await f.message('read');
    const bm2BeforeRestart = afterIdbCommit.records.find(r => r.canonicalUrl === 'bm.test/2');
    assert.ok(bm2BeforeRestart, 'IDB committed bm.test/2 despite session write failure');

    // Simulate SW cold restart: should hydrate compiled whitelist from IDB ref cache with 0 bookmarks.getTree() calls!
    const treeReadsBeforeRestart = f.counters.treeReads;
    f.clearHandlers();
    await loadWorker();
    const afterRestart = await f.message('read');
    assert.equal(f.counters.treeReads, treeReadsBeforeRestart, 'SW cold start hydrates clean ref cache without bookmarks.getTree()');
    const bm2AfterRestart = afterRestart.records.find(r => r.canonicalUrl === 'bm.test/2');
    assert.deepEqual(bm2AfterRestart.recentDays, bm2BeforeRestart.recentDays, 'IDB position prevents double counting after session write failure');
    // After SW restart, commitLog is empty so delta request safely falls back to full mode
    const fallbackFull = await f.message('read', { revision: clientSnap.revision, generation: clientSnap.generation });
    assert.equal(fallbackFull.mode, 'full');
    assert.ok(Array.isArray(fallbackFull.records));

    // tabs.onReplaced cleans up removed tabId so no ghost session remains
    f.tabs.set(10, { id: 10, windowId: 1, active: true, url: 'https://bm.test/3' });
    await f.emit(f.api.tabs.onCreated, f.tabs.get(10));
    assert.ok((await f.message('overview')).activeSessions.some(s => s.canonicalUrl === 'bm.test/3'));
    clock += 16000; // outside the redirect attribution window
    f.tabs.delete(10);
    f.tabs.set(11, { id: 11, windowId: 1, active: true, url: 'https://other.invalid/replaced' });
    await f.emit(f.api.tabs.onReplaced, 11, 10);
    assert.equal((await f.message('overview')).activeSessions.some(s => s.canonicalUrl === 'bm.test/3'), false, 'tabs.onReplaced removes replaced tab session');

    // settings-update deduplicates storage.onChanged echo & skips bookmarks.getTree() when referencesReady
    const treeBeforeSettings = f.counters.treeReads;
    const broadcastsBeforeSettings = f.counters.broadcasts.length;
    await f.message('settings-update', { update: { enabled: false } });
    // Simulate Chrome firing storage.onChanged for the same setting write
    await f.emit(f.api.storage.onChanged, { bcs_time_tracking_settings: { newValue: f.local.bcs_time_tracking_settings } }, 'local');
    assert.equal(f.counters.treeReads, treeBeforeSettings, 'settings-update does not rescan bookmark tree when references are ready');
    assert.equal(f.counters.broadcasts.length - broadcastsBeforeSettings, 1, 'settings-update emits only 1 broadcast');
    await f.message('settings-update', { update: { enabled: true } });

    // REBUILD alarm is cleared once rebuild finishes, and bookmark mutation marks ref cache dirty across SW restart
    for (const fn of f.api.bookmarks.onCreated.handlers) fn('999');
    assert.ok(f.alarms.has('bcs-time-tracking-rebuild'));
    // Simulate SW restart BEFORE rebuild finishes -> dirty ref cache forces live bookmarks.getTree()
    const treeBeforeDirtyRestart = f.counters.treeReads;
    f.clearHandlers();
    await loadWorker();
    await f.message('read');
    assert.equal(f.counters.treeReads, treeBeforeDirtyRestart + 1, 'dirty ref cache falls back to live bookmarks.getTree() on SW restart');
    assert.equal(f.alarms.has('bcs-time-tracking-rebuild'), false, 'rebuild clears leftover REBUILD alarm');

    // Renewable hold lease without documentId: survives >3m when renewed, expires after >3m without renew
    const noDocSender = { id: 'ext-test', tab: { id: 55 } };
    await f.message('references-begin', {}, noDocSender);
    clock += 2 * 60000;
    await f.message('references-renew', {}, noDocSender);
    clock += 2 * 60000; // 4m since start, only 2m since last renew -> hold stays alive!
    await f.emit(f.api.alarms.onAlarm, { name: 'bcs-time-tracking-rebuild' });
    assert.equal((await f.message('overview')).referencesReady, false, 'renewed hold without documentId stays active during long import');
    clock += 4 * 60000; // 6m since last renew (> 3m lease) -> reclaimed and triggers rebuild!
    await f.emit(f.api.alarms.onAlarm, { name: 'bcs-time-tracking-rebuild' });
    assert.equal((await f.message('overview')).referencesReady, true, 'expired hold without documentId is reclaimed and references are rebuilt');

    // Cold-start bug regression #1: SW cold-woken solely by bcs:section:* change must not drop update or hydrate stale ref cache
    f.local['bcs:canvas'] = { nodes: [{ id: 'temp1', type: 'file', file: '临时栏目/temp1.json' }] };
    f.local['bcs:section:temp1'] = { items: [{ type: 'bookmark', url: 'https://temp-old.test/a' }] };
    await f.emit(f.api.storage.onChanged, {
      'bcs:canvas': { newValue: f.local['bcs:canvas'] },
      'bcs:section:temp1': { newValue: f.local['bcs:section:temp1'] }
    }, 'local');
    assert.equal((await f.message('overview')).referencesReady, true);
    // Restart SW so it is cold (ready=undefined, sectionKeys=[]) with a clean persisted ref cache containing temp-old.test/a
    f.clearHandlers();
    await loadWorker();
    // Open tab on new URL and mutate ONLY bcs:section:temp1 as the first event waking the cold SW
    f.tabs.clear();
    f.tabs.set(20, { id: 20, windowId: 1, active: true, url: 'https://temp-new.test/b' });
    f.local['bcs:section:temp1'] = { items: [{ type: 'bookmark', url: 'https://temp-new.test/b' }] };
    await f.emit(f.api.storage.onChanged, {
      'bcs:section:temp1': { newValue: f.local['bcs:section:temp1'] }
    }, 'local');
    const afterColdSectionEdit = await f.message('overview');
    assert.equal(afterColdSectionEdit.referencesReady, true);
    assert.equal(afterColdSectionEdit.activeTabs, 1, 'cold-start bcs:section:* edit picks up newly added URL');
    assert.ok(afterColdSectionEdit.activeSessions.some(s => s.canonicalUrl === 'temp-new.test/b'));
    // Verify old URL is no longer treated as bookmarked (advance past 15s redirect window)
    clock += 20000;
    f.tabs.set(20, { id: 20, windowId: 1, active: true, url: 'https://temp-old.test/a' });
    await f.emit(f.api.tabs.onUpdated, 20, { url: 'https://temp-old.test/a' }, f.tabs.get(20));
    assert.equal((await f.message('overview')).activeTabs, 0, 'old temp URL removed during cold-start edit is no longer tracked');

    // A different event can start initialization before the section edit arrives.
    // Pause after readInitState has taken its snapshot, while sectionKeys is still empty.
    f.clearHandlers();
    await loadWorker();
    f.tabs.set(20, { id: 20, windowId: 1, active: true, url: 'https://temp-during-init.test/c' });
    const savedAlarmGet = f.api.alarms.get;
    let signalInitPaused, resumeInit;
    const initPaused = new Promise(resolve => { signalInitPaused = resolve; });
    const initGate = new Promise(resolve => { resumeInit = resolve; });
    f.api.alarms.get = async name => {
      signalInitPaused();
      await initGate;
      return savedAlarmGet(name);
    };
    const initialRead = f.message('read');
    try {
      await initPaused;
      const oldValue = f.local['bcs:section:temp1'];
      f.local['bcs:section:temp1'] = { items: [{ type: 'bookmark', url: 'https://temp-during-init.test/c' }] };
      for (const fn of f.api.storage.onChanged.handlers) {
        fn({ 'bcs:section:temp1': { oldValue, newValue: f.local['bcs:section:temp1'] } }, 'local');
      }
    } finally {
      f.api.alarms.get = savedAlarmGet;
      resumeInit();
    }
    await initialRead;
    const afterInitializingSectionEdit = await f.message('overview');
    assert.equal(afterInitializingSectionEdit.referencesReady, true);
    assert.equal(afterInitializingSectionEdit.activeTabs, 1, 'section edit during initialization tracks the new URL');
    assert.ok(afterInitializingSectionEdit.activeSessions.some(s => s.canonicalUrl === 'temp-during-init.test/c'));

    // The corrected references must also survive the next cache-based cold start.
    const treesBeforeCachedRestart = f.counters.treeReads;
    f.clearHandlers();
    await loadWorker();
    assert.equal((await f.message('overview')).activeTabs, 1);
    assert.equal(f.counters.treeReads, treesBeforeCachedRestart, 'next restart uses the corrected clean reference cache');
    clock += 20000;
    f.tabs.set(20, { id: 20, windowId: 1, active: true, url: 'https://temp-new.test/b' });
    await f.emit(f.api.tabs.onUpdated, 20, { url: 'https://temp-new.test/b' }, f.tabs.get(20));
    assert.equal((await f.message('overview')).activeTabs, 0, 'initialization race does not retain the removed URL');

    // Cold-start bug regression #2: references-renew increments runtime.seq so renewal survives SW restart even after references-begin committed IDB
    f.tabs.set(20, { id: 20, windowId: 1, active: true, url: 'https://bm.test/0' });
    await f.emit(f.api.tabs.onUpdated, 20, { url: 'https://bm.test/0' }, f.tabs.get(20));
    clock += 5000; // pending > 0 so references-begin commits runtime to IDB
    const savedGetContexts = f.api.runtime.getContexts;
    f.api.runtime.getContexts = undefined;
    try {
      await f.message('references-begin', {}, noDocSender);
      clock += 2 * 60000;
      await f.message('references-renew', {}, noDocSender);
      clock += 2 * 60000; // 4m since begin, 2m since renew
      f.clearHandlers();
      await loadWorker();
      assert.equal((await f.message('overview')).referencesReady, false, 'renewed hold survives SW restart after IDB commit (journal.seq > meta.runtime.seq)');
      clock += 4 * 60000; // 6m since renew (> 3m lease)
      await f.emit(f.api.alarms.onAlarm, { name: 'bcs-time-tracking-rebuild' });
      assert.equal((await f.message('overview')).referencesReady, true, 'hold expires cleanly after lease lapses post-restart');
    } finally {
      f.api.runtime.getContexts = savedGetContexts;
    }
  } finally {
    Date.now = realNow;
  }
});

test('failed commits preserve the journal, replacement attribution survives, and new browser sessions revalidate references', async () => {
  const f = createSwFixture(1);
  global.chrome = f.api;
  global.BroadcastChannel = class { postMessage() {} addEventListener() {} };
  const realNow = Date.now;
  let clock = +new Date(2026, 11, 10, 12);
  Date.now = () => clock;
  const load = () => import(pathToFileURL(path.join(repoMain, 'time_tracker_bg.js')).href + `?recovery=${Math.random()}`);
  const { openSearchDb } = await import(pathToFileURL(path.join(repoMain, 'history_html/search/open_search_db.js')).href);
  const db = await openSearchDb();
  const originalTransaction = db.transaction.bind(db);
  try {
    await load(); await f.message('read');
    const initialTrees = f.counters.treeReads;
    f.clearHandlers(); await load(); await f.message('read');
    assert.equal(f.counters.treeReads, initialTrees, 'worker recycling reuses this browser session’s verified cache');

    f.tabs.set(1, { id: 1, windowId: 1, active: true, url: 'https://bm.test/0' });
    await f.emit(f.api.tabs.onUpdated, 1, { url: 'https://bm.test/0' }, f.tabs.get(1));
    clock += 5000;
    f.tabs.delete(1);
    f.tabs.set(2, { id: 2, windowId: 1, active: true, url: 'https://redirected.test/' });
    await f.emit(f.api.tabs.onReplaced, 2, 1);
    assert.equal((await f.message('overview')).activeSessions[0].canonicalUrl, 'bm.test/0');
    assert.equal(f.session.bcs_active_tracking_sessions.tabs[2].attributedAt, clock - 5000, 'replacement preserves the original attribution deadline');
    clock += 2000;
    db.transaction = (stores, ...args) => {
      if (Array.isArray(stores) && stores.includes('time_tracking') && args[0] === 'readwrite') {
        throw new Error('simulated-idb-commit-failure');
      }
      return originalTransaction(stores, ...args);
    };
    f.tabs.delete(2);
    await assert.rejects(f.api.tabs.onRemoved.handlers[0](2), /simulated-idb-commit-failure/);
    const journal = f.session.bcs_active_tracking_sessions;
    assert.equal(journal.pending['bm.test/0'][Object.keys(journal.pending['bm.test/0'])[0]][1], 2000);
    assert.equal(Object.keys(journal.tabs).length, 0, 'closed tabs stay closed in the recovery journal');
    db.transaction = originalTransaction;
    f.clearHandlers(); await load();
    const recovered = await f.message('read');
    assert.deepEqual(recovered.pending, journal.pending);
    await f.emit(f.api.alarms.onAlarm, { name: 'bcs-time-tracking-flush' });
    assert.deepEqual((await f.message('read')).pending, {}, 'recovered pending commits normally');

    // No events arrive while the extension is disabled. Its new session must not
    // trust the clean IDB cache left by the previous one.
    for (const key of Object.keys(f.session)) delete f.session[key];
    f.setTree([{ id: '0', children: [{ id: 'new', url: 'https://new-session.test/' }] }]);
    f.tabs.set(3, { id: 3, windowId: 1, active: true, url: 'https://new-session.test/' });
    const before = f.counters.treeReads;
    f.clearHandlers(); await load();
    const next = await f.message('overview');
    assert.equal(f.counters.treeReads, before + 1);
    assert.equal(next.activeSessions[0].canonicalUrl, 'new-session.test');
  } finally {
    db.transaction = originalTransaction;
    Date.now = realNow;
  }
});

test('TimeTrackingClient applies delta updates atomically without mutating exported snapshots or double-counting pending', async () => {
  const now = +new Date(2026, 11, 9, 10, 0, 0);
  const day = Date.UTC(2026, 11, 9) / 86400000;
  let serverRev = 1, serverGen = 0;
  let fullRows = [
    { canonicalUrl: 'a.test', archive: [0, 0, 0, 0], recentDays: { [day]: [5000, 5000, 1, now] } },
    { canonicalUrl: 'b.test', archive: [0, 0, 0, 0], recentDays: { [day]: [2000, 2000, 1, now] } }
  ];
  let pending = { 'a.test': { [day]: [1000, 1000, 0, now] } };
  let lastReq = null;

  global.chrome = {
    runtime: {
      async sendMessage(msg) {
        lastReq = msg;
        if (msg.revision === 1 && msg.generation === 0 && serverRev === 2 && serverGen === 0) {
          return {
            success: true, mode: 'delta', records: null,
            deltaUrls: ['a.test'],
            deltaRecords: [{ canonicalUrl: 'a.test', archive: [0, 0, 0, 0], recentDays: { [day]: [6000, 6000, 1, now] } }],
            pending: structuredClone(pending),
            revision: serverRev, generation: serverGen,
            settings: { enabled: true, metricMode: 'composite' }, now
          };
        }
        return {
          success: true, mode: 'full', records: structuredClone(fullRows),
          pending: structuredClone(pending),
          revision: serverRev, generation: serverGen,
          settings: { enabled: true, metricMode: 'composite' }, now
        };
      }
    }
  };
  await import(pathToFileURL(path.join(repoMain, 'history_html/tracking/time_tracking_client.js')).href + `?delta=${Math.random()}`);
  const client = global.TimeTrackingClient;

  const snap1 = await client.ensure();
  assert.equal(snap1.get('a.test').activeTimeMs, 6000);
  assert.equal(snap1.get('b.test').activeTimeMs, 2000);

  // Server commits pending (1000ms) into a.test (now 6000ms committed) and adds new pending 500ms
  serverRev = 2;
  pending = { 'a.test': { [day]: [500, 500, 0, now + 500] } };
  client.markStale(2, 0);
  const snap2 = await client.ensure();
  assert.equal(lastReq.revision, 1);
  assert.equal(lastReq.generation, 0);
  assert.equal(snap2.get('a.test').activeTimeMs, 6500, 'delta replaces committed row and old pending atomically without double counting');
  assert.equal(snap2.get('b.test').activeTimeMs, 2000, 'untouched record stays intact');
  assert.equal(snap1.get('a.test').activeTimeMs, 6000, 'previously exported snapshot remains immutable');

  // Generation bump triggers full release and reload
  serverGen = 1; serverRev = 3; fullRows = []; pending = {};
  client.markStale(3, 1);
  const snap3 = await client.ensure();
  assert.equal(snap3.size, 0, 'generation change clears stale cache and performs full reload');
});

function createFaviconPageFactory() {
  const source = fs.readFileSync(path.join(repoMain, 'history_html/favicon_cache.js'), 'utf8');
  const indexedDB = new IDBFactory();
  const channels = new Map();
  class MockBC {
    constructor(name) {
      this.name = name;
      this.listeners = [];
      if (!channels.has(name)) channels.set(name, new Set());
      channels.get(name).add(this);
    }
    addEventListener(type, fn) { if (type === 'message') this.listeners.push(fn); }
    postMessage(data) {
      for (const peer of channels.get(this.name) || []) {
        if (peer !== this) for (const fn of peer.listeners) fn({ data: structuredClone(data) });
      }
    }
  }
  const makePage = () => {
    let qsaCalls = 0;
    const context = vm.createContext({
      indexedDB, IDBKeyRange: globalThis.IDBKeyRange, BroadcastChannel: MockBC,
      URL, console, setTimeout, clearTimeout, window: {},
      document: { querySelectorAll() { qsaCalls++; return []; } },
      localStorage: { getItem: key => key === 'bb_favicon_quality_version' ? '9' : '1', setItem() {} }
    });
    vm.runInContext(source, context);
    const cache = vm.runInContext('FaviconCache', context);
    const warmup = vm.runInContext('warmupFaviconCache', context);
    const getFav = vm.runInContext('getFaviconUrl', context);
    cache.scheduleIdleCleanup = () => {};
    return { cache, warmup, getFav, getQsaCalls: () => qsaCalls, resetQsa: () => { qsaCalls = 0; } };
  };

  return makePage;
}

test('FaviconCache warmup uses redirect key index, pre-transaction dedupe avoids write tx, and BroadcastChannel syncs redirects across pages', async () => {
  const makePage = createFaviconPageFactory();
  const pageA = makePage(), pageB = makePage();
  await Promise.all([pageA.cache.init(), pageB.cache.init()]);
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAIklEQVR42mNgGAWjYBSMglEwCkbBKKA+YGRgYPjPwMBACwAA+gE/wT4jGgAAAABJRU5ErkJggg==';
  const now = Date.now();
  await pageA.cache.save('https://d0.example/p', png, { source: 'browser', observedAt: now - 3600000 });
  await pageA.cache.saveRedirectIcon('https://d0.example/redirected', png, now);

  // Page B warms up 500 URLs across 50 domains -> should only store.get 50 domains + 1 actual redirect key (51), NOT 550!
  let gets = 0, rwTx = 0;
  const origTx = pageB.cache.db.transaction.bind(pageB.cache.db);
  pageB.cache.db.transaction = function (stores, mode) {
    if (mode === 'readwrite') rwTx++;
    const tx = origTx(stores, mode);
    const origOS = tx.objectStore.bind(tx);
    tx.objectStore = function (name) {
      const os = origOS(name);
      const og = os.get.bind(os);
      os.get = function (k) { gets++; return og(k); };
      return os;
    };
    return tx;
  };
  const urls = Array.from({ length: 500 }, (_, i) => i === 0 ? 'https://d0.example/redirected' : `https://d${i % 50}.example/page/${i}`);
  await pageB.warmup(urls);
  assert.equal(gets, 51, 'warmup queries only 50 unique domains + 1 existing redirect key');
  assert.equal(pageB.cache.redirectIconCache.get('page:https://d0.example/redirected'), png);

  // Pre-transaction dedupe: calling getFaviconUrl on cached browser domain within TTL triggers 0 readwrite tx & 0 DOM scans
  rwTx = 0; pageB.resetQsa();
  pageB.cache._loadBrowserCandidate = async () => png;
  pageB.getFav('https://d0.example/other');
  await new Promise(r => setTimeout(r, 30));
  assert.equal(rwTx, 0, 'fresh cached browser icon opens 0 readwrite transactions');
  assert.equal(pageB.getQsaCalls(), 0, 'fresh cached browser icon performs 0 full DOM scans');

  // Cross-page redirect sync: saving a new redirect icon on Page A updates Page B's knownRedirectKeys immediately
  await pageA.cache.saveRedirectIcon('https://d1.example/jump', png, now + 1000);
  assert.equal(pageB.cache.knownRedirectKeys.has('page:https://d1.example/jump'), true);
  assert.equal(pageB.cache.redirectIconCache.get('page:https://d1.example/jump'), png);

  let browserReads = 0;
  pageB.cache.browserRefreshSeen.clear();
  pageB.cache.memoryMetaCache.set('d0.example', { source: 'live', observedAt: now });
  pageB.cache._loadBrowserCandidate = async () => { browserReads++; return png; };
  pageB.cache.scheduleBrowserRefresh('https://d0.example/p');
  assert.equal(browserReads, 0, 'fresh live icons also skip browser refresh');

  let finishOldRefresh;
  pageB.cache._loadBrowserCandidate = () => new Promise(resolve => { finishOldRefresh = resolve; });
  pageB.cache.scheduleBrowserRefresh('https://stale.example/p');
  pageA.cache._broadcastSync({ type: 'cache-cleared' });
  assert.equal(pageB.cache.memoryCache.size, 0);
  assert.equal(pageB.cache.memoryMetaCache.size, 0);
  assert.equal(pageB.cache.browserRefreshSeen.size, 0);
  assert.equal(pageB.cache.redirectChecked.size, 0);
  const writesBeforeOldResult = rwTx;
  finishOldRefresh(png);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(pageB.cache.memoryCache.size, 0, 'in-flight refresh cannot resurrect cleared icons');
  assert.equal(rwTx, writesBeforeOldResult, 'old refresh does not write back to IDB');

  // The direct network fetch must both save current responses and settle stale ones.
  pageB.cache._loadBrowserCandidate = async () => png;
  assert.equal(await pageB.cache._fetchFavicon('https://direct.example/'), png);
  assert.equal(pageB.cache.memoryCache.get('direct.example'), png);
  let finishOldFetch;
  pageB.cache._loadBrowserCandidate = () => new Promise(resolve => { finishOldFetch = resolve; });
  const oldFetch = pageB.cache._fetchFavicon('https://old-fetch.example/');
  pageA.cache._broadcastSync({ type: 'cache-cleared' });
  finishOldFetch(png);
  await oldFetch;
  assert.equal(pageB.cache.memoryCache.has('old-fetch.example'), false);
  pageA.cache.db.close(); pageB.cache.db.close();
});

test('single-domain invalidation preserves other reads, warmup, redirects and merged fetches', async () => {
  const makePage = createFaviconPageFactory();
  const a = makePage(), b = makePage();
  const icon = 'data:image/png;base64,aWNvbg==';
  const removed = 'https://removed.example/', kept = 'https://kept.example/';
  await Promise.all([a.cache.init(), b.cache.init()]);
  try {
    await a.cache.save(removed, icon);
    await a.cache.save(kept, icon);
    await a.cache.saveRedirectIcon(kept + 'jump', icon);
    await b.cache._ensureRedirectKeysLoaded();
    b.cache.redirectIconCache.clear();

    // Hold successful IDB reads after obtaining their old snapshot, then clear on another page.
    const originalTx = b.cache.db.transaction.bind(b.cache.db);
    const holdReads = count => {
      const deliveries = [];
      let ready;
      const started = new Promise(resolve => { ready = resolve; });
      b.cache.db.transaction = (stores, mode) => {
        const tx = originalTx(stores, mode);
        if (mode !== 'readonly') return tx;
        const originalStore = tx.objectStore.bind(tx);
        tx.objectStore = name => {
          const store = originalStore(name);
          if (name !== b.cache.storeName) return store;
          const originalGet = store.get.bind(store);
          store.get = key => {
            const real = originalGet(key), held = {};
            real.onsuccess = () => {
              held.result = real.result;
              deliveries.push(() => held.onsuccess?.());
              if (deliveries.length === count) ready();
            };
            real.onerror = () => held.onerror?.();
            return held;
          };
          return store;
        };
        return tx;
      };
      return { started, release() { b.cache.db.transaction = originalTx; deliveries.forEach(deliver => deliver()); } };
    };

    let reads = holdReads(3);
    const warmup = b.warmup([removed, kept + 'jump']);
    await reads.started;
    await a.cache.clear(removed);
    reads.release();
    await warmup;
    assert.equal(b.cache.memoryCache.has('removed.example'), false, 'deleted domain is not resurrected');
    assert.equal(b.cache.memoryCache.get('kept.example'), icon, 'unrelated warmup survives peer deletion');
    assert.equal(b.cache.redirectIconCache.get('page:' + kept + 'jump'), icon, 'unrelated redirect read survives');

    b.cache.memoryCache.clear();
    reads = holdReads(1);
    const cached = b.cache.get(kept);
    await reads.started;
    await b.cache.clear(removed);
    reads.release();
    assert.equal(await cached, icon, 'unrelated get survives local deletion and avoids a network miss');

    b.cache.memoryCache.clear();
    b.cache.redirectIconCache.clear();
    reads = holdReads(2);
    const oldWarmup = b.warmup([kept + 'jump']);
    await reads.started;
    a.cache._broadcastSync({ type: 'cache-cleared' });
    reads.release();
    await oldWarmup;
    assert.equal(b.cache.memoryCache.size, 0, 'full clear still invalidates every warmup entry');
    assert.equal(b.cache.redirectIconCache.size, 0, 'full clear still invalidates redirect warmup');

    const finish = new Map();
    b.cache._loadBrowserCandidate = url => new Promise(resolve => { finish.set(url, resolve); });
    b.cache.memoryCache.clear();
    const keepFetch = b.cache._ensureInFlightHostnameRequest('kept.example', kept);
    const deletedFetch = b.cache._ensureInFlightHostnameRequest('removed.example', removed);
    const finishDeleted = finish.get(removed);
    await a.cache.clear(removed);
    assert.equal(b.cache._ensureInFlightHostnameRequest('kept.example', kept), keepFetch, 'unrelated callers still share the valid request');
    const replacement = b.cache._ensureInFlightHostnameRequest('removed.example', removed);
    assert.notEqual(replacement, deletedFetch, 'new callers do not join an invalidated request');
    finishDeleted(icon);
    await deletedFetch;
    assert.equal(b.cache.memoryCache.has('removed.example'), false);
    assert.equal(b.cache.pendingRequests.get('removed.example'), replacement, 'old completion cannot remove the replacement request');
    finish.get(kept)(icon);
    finish.get(removed)(icon);
    assert.equal(await keepFetch, icon, 'unrelated network fetch returns its icon, not fallback');
    assert.equal(await replacement, icon);
  } finally {
    a.cache.db.close(); b.cache.db.close();
  }
});

test('CanvasInfoManage incremental pending updates promote out-of-Top-N bookmarks and folders with zero parseCanonicalUrl calls', async () => {
  const core = await import(pathToFileURL(path.join(repoMain, 'history_html/tracking/time_tracking_core.js')).href);
  const canonicalSource = fs.readFileSync(path.join(repoMain, 'history_html/tracking/canonical_url.js'), 'utf8');
  const manageSource = fs.readFileSync(path.join(repoMain, 'history_html/canvas_info_manage.js'), 'utf8');
  let parseCalls = 0;

  const ctx = { window: null, document: { addEventListener() {} }, addEventListener() {}, structuredClone, setTimeout, clearTimeout };
  ctx.window = ctx;
  vm.runInNewContext(canonicalSource, ctx);
  const origParse = ctx.BookmarkCanonicalUrl.parseCanonicalUrl;
  ctx.BookmarkCanonicalUrl.parseCanonicalUrl = (...args) => { parseCalls++; return origParse(...args); };
  ctx.testCore = core;
  const instrumented = manageSource.replace(
    'root.CanvasInfoManage = { open };',
    `root.CanvasInfoManage = { computeLiveAndRankingData, setTest(snap, cat, entity = 'bookmark') {
      overview = snap; accountingMod = testCore; cachedCatalog = cat; rankingState.entity = entity; rankingState.range = 'all';
    } };`
  );
  vm.runInNewContext(instrumented, ctx);

  const now = +new Date(2026, 11, 9, 12);
  const day = core.localDay(now);
  const byCanonical = new Map();
  const canonicalToFolders = new Map();
  const folders = [];
  const records = [];
  for (let i = 0; i < 20; i++) {
    const cUrl = `site.test/${i}`;
    byCanonical.set(cUrl, { canonicalUrl: cUrl, domain: 'site.test', title: `BM ${i}`, url: `https://${cUrl}`, path: `F${i}`, id: String(i), source: 'permanent', count: 1 });
    folders.push({ id: `perm:f${i}`, rawId: `f${i}`, title: `Folder ${i}`, path: `Folder ${i}`, source: 'permanent', leaves: [{ url: `https://${cUrl}` }], canonicalUrls: [cUrl] });
    canonicalToFolders.set(cUrl, [i]);
    records.push({ canonicalUrl: cUrl, archive: [0, 0, 0, 0], recentDays: { [day]: [(20 - i) * 10000, (20 - i) * 10000, 1, now] } });
  }
  const cat = { byCanonical, folders, canonicalToFolders };
  const snap = { now, records, pending: {}, activeSessions: [], settings: { enabled: true } };

  ctx.CanvasInfoManage.setTest(snap, cat, 'folder');
  parseCalls = 0;
  let res = await ctx.CanvasInfoManage.computeLiveAndRankingData();
  assert.equal(res.rankingRows[0].title, 'Folder 0');
  assert.equal(parseCalls, 0, 'folder ranking uses pre-normalized canonicalUrls with 0 parseCanonicalUrl calls');

  // Out-of-Top-15 item (#19) accrues large pending time and overtakes #0!
  snap.pending = { 'site.test/19': { [day]: [500000, 500000, 1, now + 1000] } };
  res = await ctx.CanvasInfoManage.computeLiveAndRankingData();
  assert.equal(res.rankingRows[0].title, 'Folder 19', 'out-of-Top-N folder with pending growth immediately promotes to #1');
  assert.equal(res.rankingRows[0].compositeMs, 510000);
  assert.equal(parseCalls, 0, 'incremental folder refresh runs 0 parseCanonicalUrl calls');

  ctx.CanvasInfoManage.setTest(snap, cat, 'bookmark');
  res = await ctx.CanvasInfoManage.computeLiveAndRankingData();
  assert.equal(res.rankingRows[0].canonicalUrl, 'site.test/19', 'out-of-Top-N bookmark promotes to #1');
  assert.equal(res.rankingRows[0].compositeMs, 510000);
});

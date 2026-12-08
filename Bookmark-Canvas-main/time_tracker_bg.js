import './history_html/tracking/canonical_url.js';
import { createRuntime, settle, transition, desiredStates, WEIGHTS, localDay } from './history_html/tracking/time_tracking_core.js';
import { readState, readRecords, commitRuntime } from './history_html/tracking/time_tracking_store.js';

const api = globalThis.chrome || globalThis.browser;
const canonical = url => globalThis.BookmarkCanonicalUrl.parseCanonicalUrl(url)?.canonicalUrl || '';
const SESSION = 'bcs_active_tracking_sessions';
const SETTINGS = 'bcs_time_tracking_settings';
const ALARM = 'bcs-time-tracking-flush', REBUILD = 'bcs-time-tracking-rebuild';
const defaults = { enabled: true, metricMode: 'composite' };
const normalizeSettings = value => ({ enabled: value?.enabled !== false, metricMode: 'composite' });
let runtime, metadata, ready, chain = Promise.resolve();
let settings = defaults, allUrls = new Set(), allowed = new Set();
let permanentAll = new Set();
let tree = [], sectionUrls = new Map(), sectionKeys = [], requiredSectionKeys = new Set(), referencesReady = false, importing = false;
let revision = 0, referenceEvents = 0, rebuildTimer, referencePauseQueued = false, journalPresent = false, alarmActive = false;
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('bcs_visit_stats_v4') : null;
const overviewEpoch = `${Date.now()}-${Math.random()}`;
const notice = () => channel?.postMessage({ type: 'time-tracking-updated', revision: metadata?.revision || 0 });
const hasHolds = () => importing || !!Object.keys(runtime?.holds || {}).length;
async function pruneClosedHolds() {
    if (!Object.keys(runtime?.holds || {}).length || !api.runtime.getContexts) return;
    const contexts = await api.runtime.getContexts({});
    const documents = new Set(contexts.map(context => context.documentId).filter(Boolean));
    for (const [owner, hold] of Object.entries(runtime.holds)) {
        if (hold?.documentId && !documents.has(hold.documentId)) delete runtime.holds[owner];
    }
}
function currentStates() {
    return runtime.referencesSuspended ? new Map(Object.keys(runtime.sessions).map(url => [url, 'FROZEN'])) : desiredStates(runtime, allowed);
}
function suspendReferences() {
    runtime.referencesSuspended = true;
    for (const session of Object.values(runtime.sessions)) {
        session.beforeReferences ??= session.state;
        session.beforeReferencesSince ??= session.stateSince;
    }
}
function resumeReferences(now) {
    if (hasHolds()) return;
    runtime.referencesSuspended = false;
    for (const session of Object.values(runtime.sessions)) {
        if (session.beforeReferences) { session.state = session.beforeReferences; delete session.beforeReferences; session.stateSince = session.beforeReferencesSince ?? now; delete session.beforeReferencesSince; }
    }
}
function boundSleepGap(now) {
    for (const session of Object.values(runtime.sessions)) {
        if (now - session.anchor > 6 * 60000 && (session.state === 'ACTIVE' || session.state === 'VISIBLE')) {
            const stop = session.anchor + Math.min(60000, now - session.anchor);
            // Account only the known prefix, not the sleep gap or the final minute after wake.
            const isolated = { sessions: { _: session }, pending: {} };
            settle(isolated, stop);
            if (isolated.pending._) {
                const url = Object.keys(runtime.sessions).find(key => runtime.sessions[key] === session);
                const pending = runtime.pending[url] ||= {};
                for (const [day, tuple] of Object.entries(isolated.pending._)) {
                    const target = pending[day] ||= [0, 0, 0, 0];
                    for (let i = 0; i < 3; i++) target[i] += tuple[i]; target[3] = Math.max(target[3], tuple[3]);
                }
            }
            session.anchor = now;
        }
    }
}
const parse = raw => typeof raw === 'string' ? JSON.parse(raw) : raw;
function collectTemp(raw) {
    const urls = new Set();
    function walk(node) {
        if (!node || typeof node !== 'object') return;
        if (node.type === 'bookmark' && node.url) urls.add(canonical(node.url));
        for (const child of node.items || node.children || []) walk(child);
    }
    walk(parse(raw));
    return urls;
}
function compileReferences(rebuildPermanent = true) {
    const all = new Set(rebuildPermanent ? [] : permanentAll);
    function walk(node) {
        if (node.url) { const url = canonical(node.url); if (url) all.add(url); }
        for (const child of node.children || []) walk(child);
    }
    if (rebuildPermanent) { tree.forEach(walk); permanentAll = new Set(all); }
    for (const entries of sectionUrls.values()) for (const url of entries) if (url) all.add(url);
    allUrls = all;
    allowed = settings.enabled ? all : new Set();
    revision++;
}
function canvasReferences(raw) {
    return new Map((parse(raw)?.nodes || []).filter(node => node?.id).map(node => [
        `bcs:section:${node.id}`, node.type === 'file' && /临时栏目.*\.json$/i.test(node.file || '')
    ]));
}
function sameCanvasReferences(a, b) {
    return a.size === b.size && [...a].every(([key, required]) => b.get(key) === required);
}
function referencesComplete() { return [...requiredSectionKeys].every(key => sectionUrls.has(key)); }
async function updateTempReferences(next, changes) {
    const previousKeys = new Set(sectionKeys);
    const added = [...next.keys()].filter(key => (!previousKeys.has(key) || (next.get(key) && !sectionUrls.has(key))) && !Object.hasOwn(changes, key));
    const loaded = added.length ? await api.storage.local.get(added) : {};
    sectionKeys = [...next.keys()];
    requiredSectionKeys = new Set([...next].filter(([, required]) => required).map(([key]) => key));
    for (const key of sectionUrls.keys()) if (!next.has(key)) sectionUrls.delete(key);
    for (const key of sectionKeys) {
        if (!Object.hasOwn(changes, key) && !Object.hasOwn(loaded, key)) continue;
        const value = Object.hasOwn(changes, key) ? changes[key].newValue : loaded[key];
        if (value) sectionUrls.set(key, collectTemp(value)); else sectionUrls.delete(key);
    }
    compileReferences(false);
    referencesReady = !hasHolds() && !runtime.referencesSuspended && referencesComplete();
    // Recheck open tabs against newly added references without reading the bookmark tree.
    for (const tab of await api.tabs.query({})) runtime.tabs[tab.id] = updateTab(tab, Date.now());
}
async function loadReferences() {
    referencesReady = false;
    const [bookmarks, data] = await Promise.all([api.bookmarks.getTree(), api.storage.local.get([SETTINGS, 'bcs:canvas'])]);
    settings = normalizeSettings(data[SETTINGS]);
    tree = bookmarks;
    const canvas = parse(data['bcs:canvas']);
    const refs = canvasReferences(canvas);
    sectionKeys = [...refs.keys()];
    requiredSectionKeys = new Set([...refs].filter(([, required]) => required).map(([key]) => key));
    const sections = await api.storage.local.get(sectionKeys);
    sectionUrls = new Map();
    // Canvas also contains markdown nodes, which intentionally have no section shard.
    for (const key of sectionKeys) if (sections[key]) sectionUrls.set(key, collectTemp(sections[key]));
    compileReferences();
    referencesReady = !hasHolds() && referencesComplete();
}
function updateTab(tab, now, old = runtime.tabs[tab.id]) {
    const url = canonical(tab.url || tab.pendingUrl || '');
    let key = allowed.has(url) ? url : '';
    let attributedAt = now;
    if (old?.canonicalUrl && allowed.has(old.canonicalUrl)) {
        if ((url && url === old.observedUrl) || (!key && now - old.attributedAt <= 15000)) {
            key = old.canonicalUrl;
            attributedAt = old.attributedAt;
        } else if (old.canonicalUrl === key) attributedAt = old.attributedAt;
    }
    return { id: tab.id, windowId: tab.windowId, active: !!tab.active, canonicalUrl: key, observedUrl: url, attributedAt };
}
async function initialize() {
    if (ready) return ready;
    ready = (async () => {
        const now = Date.now();
        const [data, meta, tabs, window, idle] = await Promise.all([
            api.storage.session.get(SESSION), readState(), api.tabs.query({}), api.windows.getLastFocused(), api.idle.queryState(60), loadReferences()
        ]);
        metadata = meta;
        const journal = data[SESSION];
        journalPresent = !!journal;
        alarmActive = !!(await api.alarms.get(ALARM));
        // No session journal means a browser restart: never accrue the offline gap.
        runtime = journal || createRuntime(now);
        if (journal && meta?.runtime?.epoch === journal.epoch && meta.runtime.seq >= journal.seq) runtime = meta.runtime;
        // If sleep delayed events, do not project an old ACTIVE state over the gap.
        importing ||= !!runtime.importing;
        await pruneClosedHolds();
        referencesReady &&= !hasHolds();
        boundSleepGap(now);
        settle(runtime, now);
        const previous = runtime.tabs;
        runtime.tabs = {};
        for (const tab of tabs) runtime.tabs[tab.id] = updateTab(tab, now, previous[tab.id]);
        runtime.focus = window?.focused ? window.id : -1;
        runtime.idle = idle;
        if (referencesReady) resumeReferences(now);
        transition(runtime, currentStates(), now);
        api.idle.setDetectionInterval(60);
    })();
    try { await ready; } catch (error) { ready = null; throw error; }
}
async function checkpoint(operation = null) {
    if (!Object.keys(runtime.pending).length && !operation) return;
    const result = await commitRuntime(runtime, Date.now(), operation);
    metadata = result;
    runtime = result.runtime;
    await api.storage.session.set({ [SESSION]: runtime }); journalPresent = true;
    notice();
}
async function journal() {
    runtime.seq++;
    // Non-bookmark browsing does not create a session journal or a periodic alarm.
    runtime.importing = importing;
    if (Object.keys(runtime.sessions).length || Object.keys(runtime.pending).length || hasHolds()) {
        await api.storage.session.set({ [SESSION]: runtime }); journalPresent = true;
    } else if (journalPresent) { await api.storage.session.remove(SESSION); journalPresent = false; }
    const needsAlarm = runtime.idle === 'active' && Object.values(runtime.sessions).some(s => WEIGHTS[s.state] >= .5);
    if (needsAlarm && !alarmActive) { await api.alarms.create(ALARM, { periodInMinutes: 3 }); alarmActive = true; }
    else if (!needsAlarm && alarmActive) { await api.alarms.clear(ALARM); alarmActive = false; }
}
function enqueue(task) {
    const result = chain.then(async () => { await initialize(); return task(); });
    chain = result.catch(error => { console.warn('[Time tracking]', error); ready = null; });
    return result;
}
function event(task, flush = false) {
    const at = Date.now();
    return enqueue(async () => {
        boundSleepGap(at);
        settle(runtime, at);
        await task(at);
        transition(runtime, currentStates(), at);
        await journal();
        if (flush) await checkpoint();
    });
}
async function rebuild() {
    await loadReferences();
    const tabs = await api.tabs.query({});
    const now = Date.now();
    for (const tab of tabs) runtime.tabs[tab.id] = updateTab(tab, now);
    resumeReferences(now);
}
function structureChanged() {
    referencesReady = false; referenceEvents++;
    // Stop immediately; debounce the expensive full-tree scan only.
    if (!runtime?.referencesSuspended && !referencePauseQueued) {
        referencePauseQueued = true;
        const pause = event(suspendReferences, true);
        const completed = () => { referencePauseQueued = false; };
        pause.then(completed, completed);
    }
    clearTimeout(rebuildTimer);
    if (!hasHolds()) {
        rebuildTimer = setTimeout(() => event(rebuild), 1500);
        api.alarms.create(REBUILD, { when: Date.now() + 2000 });
    }
}
api.tabs.onActivated.addListener(info => event(async now => {
    const known = runtime.tabs[info.tabId];
    if (known) known.windowId = info.windowId;
    for (const tab of Object.values(runtime.tabs)) if (tab.windowId === info.windowId) tab.active = tab.id === info.tabId;
    const tab = runtime.tabs[info.tabId] ? null : await api.tabs.get(info.tabId).catch(() => null);
    if (tab) runtime.tabs[tab.id] = updateTab(tab, now);
}));
// Keep the session/redirect attribution while the tab is between windows.
api.tabs.onDetached?.addListener(id => event(() => {
    if (runtime.tabs[id]) { runtime.tabs[id].windowId = -1; runtime.tabs[id].active = false; }
}));
api.tabs.onAttached?.addListener((id, info) => event(async now => {
    const tab = await api.tabs.get(id).catch(() => null);
    if (!tab) return;
    runtime.tabs[id] = updateTab({ ...tab, windowId: info.newWindowId }, now);
    if (tab.active) for (const other of Object.values(runtime.tabs)) {
        if (other.windowId === info.newWindowId) other.active = other.id === id;
    }
}));
api.tabs.onCreated.addListener(tab => event(now => { runtime.tabs[tab.id] = updateTab(tab, now); }));
api.tabs.onUpdated.addListener((id, change, tab) => { if (change.url) event(now => { runtime.tabs[id] = updateTab(tab, now); }, true); });
api.tabs.onRemoved.addListener(id => event(() => { delete runtime.tabs[id]; }, true));
api.windows.onFocusChanged.addListener(id => event(() => { runtime.focus = id; }));
api.windows.onRemoved.addListener(id => event(() => { for (const [key, tab] of Object.entries(runtime.tabs)) if (tab.windowId === id) delete runtime.tabs[key]; }, true));
api.idle.onStateChanged.addListener(state => event(() => { runtime.idle = state; }, true));
api.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === ALARM) enqueue(async () => {
        const now = Date.now(), state = await api.idle.queryState(60);
        boundSleepGap(now); settle(runtime, now); runtime.idle = state;
        transition(runtime, currentStates(), now); await journal(); await checkpoint();
    });
    if (alarm.name === REBUILD && !referencesReady) event(async () => {
        await pruneClosedHolds();
        if (!hasHolds()) await rebuild();
        else await api.alarms.create(REBUILD, { when: Date.now() + 60000 });
    });
});
// Renames, reordering and moves cannot change URL membership (there are no folder exclusions).
for (const name of ['onCreated', 'onRemoved']) api.bookmarks[name]?.addListener(structureChanged);
api.bookmarks.onChanged?.addListener((id, change) => { if (change.url !== undefined) structureChanged(); });
api.bookmarks.onImportBegan?.addListener(() => { importing = true; structureChanged(); });
api.bookmarks.onImportEnded?.addListener(() => { importing = false; structureChanged(); });
api.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[SETTINGS]) { event(rebuild, true).then(notice); return; }
    const canvasChange = changes['bcs:canvas'];
    if (!canvasChange && !Object.keys(changes).some(key => key.startsWith('bcs:section:'))) return;
    const next = canvasChange ? canvasReferences(canvasChange.newValue) : new Map(sectionKeys.map(key => [key, requiredSectionKeys.has(key)]));
    const previous = canvasChange && Object.hasOwn(canvasChange, 'oldValue') ? canvasReferences(canvasChange.oldValue) : new Map(sectionKeys.map(key => [key, requiredSectionKeys.has(key)]));
    const membershipChanged = !!canvasChange && !sameCanvasReferences(previous, next);
    const contentChanged = Object.keys(changes).some(key => key.startsWith('bcs:section:') && next.has(key));
    if (membershipChanged || contentChanged) {
        referencesReady = false; referenceEvents++;
        event(() => updateTempReferences(next, changes), true);
    }
});
api.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== api.runtime.id || message?.action !== 'bcs-time-tracking') return;
    enqueue(async () => {
        const now = Date.now();
        if (message.command === 'settings-update') {
            // Serialize field-level edits from every page; obsolete settings are not propagated.
            const data = await api.storage.local.get(SETTINGS);
            const next = normalizeSettings(data[SETTINGS]);
            for (const [field, value] of Object.entries(message.update || {})) {
                if (field === 'enabled' && typeof value === 'boolean') next.enabled = value;
                else if (field === 'metricMode' && value === 'composite') next.metricMode = value;
                else throw new Error('invalid-tracking-setting');
            }
            boundSleepGap(now); settle(runtime, now);
            await api.storage.local.set({ [SETTINGS]: next });
            await rebuild();
            transition(runtime, currentStates(), now);
            await journal(); await checkpoint(); notice();
            return { success: true, settings };
        }
        if (message.command === 'references-begin' || message.command === 'references-end') {
            const owner = sender.documentId || String(sender.tab?.id || 'canvas');
            runtime.holds ||= {};
            settle(runtime, now);
            if (message.command === 'references-begin') {
                runtime.holds[owner] = { startedAt: now, documentId: sender.documentId };
                referencesReady = false; suspendReferences();
                // An interrupted import must not freeze tracking forever after its page closes.
                await api.alarms.create(REBUILD, { when: now + 60000 });
            }
            else { delete runtime.holds[owner]; if (!hasHolds()) await rebuild(); }
            transition(runtime, currentStates(), now); await journal(); await checkpoint();
            return { success: true };
        }
        if (message.command === 'clear') {
            if (!message.operationId) throw new Error('operation-id-required');
            if (metadata?.receipts?.[message.operationId]) return { success: true, revision: metadata.revision };
            if (message.unbookmarked) {
                if (!referencesReady || hasHolds()) throw new Error('bookmark-references-not-ready');
                const version = revision, events = referenceEvents;
                await loadReferences();
                if (hasHolds() || !referencesReady || revision !== version + 1 || events !== referenceEvents) throw new Error('bookmark-references-changed');
            }
            const range = message.range || {};
            if (!message.unbookmarked && !range.clearAll && (!Number.isInteger(range.startDayNum) || !Number.isInteger(range.endDayNum) || range.startDayNum >= range.endDayNum || range.startDayNum < localDay(now) - 94)) throw new Error('invalid-time-range');
            const cleanupReferenceEvents = referenceEvents;
            const previous = structuredClone(runtime);
            settle(runtime, now);
            runtime.seq++;
            const cleanupRange = message.unbookmarked ? 'unbookmarked' : range.clearAll ? 'all'
                : ['1', '7', '30'].includes(message.cleanupRange) && range.endDayNum - range.startDayNum === Number(message.cleanupRange)
                    ? message.cleanupRange : null;
            try { await checkpoint({ ...range, cleanupRange, id: message.operationId, unbookmarked: !!message.unbookmarked, bookmarks: allUrls, validateReferences: () => referencesReady && !hasHolds() && referenceEvents === cleanupReferenceEvents }); }
            catch (error) { runtime = previous; throw error; }
            return { success: true, revision: metadata.revision };
        }
        if (message.command === 'attribute') {
            let tab = runtime.tabs[message.tabId];
            if (!tab && api.tabs?.get) {
                const live = await api.tabs.get(message.tabId).catch(() => null);
                if (live) tab = runtime.tabs[message.tabId] = updateTab(live, now);
            }
            const url = canonical(message.url);
            if (tab && allowed.has(url)) { settle(runtime, now); tab.canonicalUrl = url; tab.observedUrl ||= url; tab.attributedAt = now; transition(runtime, currentStates(), now); await journal(); }
            return { success: true };
        }
        // A read projects a clone; repeated reads never mutate or persist the ledger.
        const projected = structuredClone(runtime);
        settle(projected, now);
        const overviewToken = `${overviewEpoch}:${metadata?.revision || 0}:${revision}`;
        const unchanged = message.command === 'overview' ? message.overviewToken === overviewToken
            : Number.isFinite(message.revision) && message.revision === (metadata?.revision || 0);
        const rows = unchanged && !message.urls ? null : await readRecords(message.urls);
        const activeSessions = message.command === 'overview' ? Object.entries(projected.sessions).map(([url, session]) => ({
            canonicalUrl: url,
            state: runtime.referencesSuspended ? 'FROZEN' : session.state,
            startedAt: session.startedAt || session.stateSince || now,
            stateSince: session.stateSince || now,
            admitted: !!session.admitted,
            provisional: session.provisional,
            tabs: Object.values(runtime.tabs).filter(t => t.canonicalUrl === url).map(t => ({ id: t.id, windowId: t.windowId, active: !!t.active }))
        })) : undefined;
        return { success: true, records: rows, pending: projected.pending, revision: metadata?.revision || 0,
            settings, generation: metadata?.generation || 0, startedAt: metadata?.startedAt || 0, lastClearedAt: metadata?.lastClearedAt || 0,
            lastClearedRange: metadata?.lastClearedRange || null,
            activeTabs: Object.values(runtime.tabs).filter(t => allowed.has(t.canonicalUrl)).length,
            activeSessions,
            overviewToken,
            missingCount: message.command === 'overview' && rows ? rows.filter(r => !allUrls.has(r.canonicalUrl)).length : undefined,
            referencesReady, now };
    }).then(respond, error => respond({ success: false, error: error.message }));
    return true;
});
// Register first, initialize on startup/install or the first browser event.
api.runtime.onStartup.addListener(() => event(() => {}));
api.runtime.onInstalled.addListener(() => event(() => {}));

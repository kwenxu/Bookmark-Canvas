(function (root) {
    'use strict';

    const DAY_MS = 86400000;
    const EXPORT_LIMIT_KEY = 'bcs_info_manage_export_limit';
    const EXPORT_METRIC_NOTE_KEY = 'bcs_info_manage_export_metric_note';
    const SECTION_OPEN_KEY = 'bcs_info_manage_section_open_v1';
    const ECO_REPO_URL = 'https://github.com/Browser-bookmark-hub/Bookmark-Record-Recommend';

    let dialog = null;
    let overview = null;
    let overviewLoading = null;
    let liveRefreshing = false;
    let recordSource = null, savedRecords = new Map(), savedSummaries = new Map(), summaryKey = '';

    async function legacyLiveSessions(next) {
        if (next.settings?.enabled === false || !next.activeTabs) return [];
        const sessionStore = api()?.storage?.session;
        if (!sessionStore?.get) return null;
        try {
            const journal = (await sessionStore.get('bcs_active_tracking_sessions')).bcs_active_tracking_sessions;
            if (!journal?.sessions || !journal?.tabs || !journal?.pending) return null;
            const snapshot = structuredClone(journal);
            (await getCore()).settle(snapshot, Number.isFinite(next.now) ? next.now : Date.now());
            const tabsByUrl = new Map();
            for (const tab of Object.values(snapshot.tabs)) {
                if (!tab.canonicalUrl) continue;
                if (!tabsByUrl.has(tab.canonicalUrl)) tabsByUrl.set(tab.canonicalUrl, []);
                tabsByUrl.get(tab.canonicalUrl).push({ id: tab.id, windowId: tab.windowId, active: !!tab.active });
            }
            const sessions = Object.entries(snapshot.sessions).filter(([url]) => tabsByUrl.has(url)).map(([url, session]) => ({
                canonicalUrl: url, state: snapshot.referencesSuspended ? 'FROZEN' : session.state,
                startedAt: session.startedAt || session.stateSince || next.now,
                stateSince: session.stateSince || next.now, admitted: !!session.admitted,
                provisional: session.provisional, tabs: tabsByUrl.get(url) || []
            }));
            return sessions.length ? sessions : null;
        } catch (_) { return null; }
    }

    async function readOverview() {
        if (!overviewLoading) overviewLoading = (async () => {
            const next = await client().command({ command: 'overview', overviewToken: overview?.overviewToken });
            if (!Array.isArray(next.activeSessions)) {
                const sessions = await legacyLiveSessions(next);
                next.activeSessions = sessions || [];
                next.legacyLiveUnavailable = sessions === null;
            }
            overview = { ...next, records: next.records ?? overview?.records ?? [],
                missingCount: next.missingCount ?? overview?.missingCount ?? 0 };
            return overview;
        })().finally(() => { overviewLoading = null; });
        return overviewLoading;
    }
    let accountingMod = null;
    let busy = false;
    let liveTimer = null;
    let statusTimer = null;
    const sectionOpen = { ranking: false, maintenance: false };
    let originOpen = false;
    let exportMenuTarget = null; // null | 'ranking' | 'live'

    function readSectionOpen() {
        try {
            const value = JSON.parse(root.localStorage.getItem(SECTION_OPEN_KEY) || '{}');
            return { ranking: value?.ranking === true, maintenance: value?.maintenance === true };
        } catch (_) { return null; }
    }

    function saveSectionOpen(changes) {
        try {
            const saved = readSectionOpen() || { ranking: false, maintenance: false };
            root.localStorage.setItem(SECTION_OPEN_KEY, JSON.stringify({ ...saved, ...changes }));
        } catch (_) { }
    }

    const rankingState = {
        metric: 'composite', // 'composite' | 'active' | 'wakes' | 'visits'
        entity: 'bookmark',  // 'bookmark' | 'folder' | 'domain'
        range: 'all',        // '1' | '7' | '30' | '90' | 'all'
        query: '',
        limit: '15'          // '15' | '50' | '100' | 'all'
    };

    let cachedCatalog = null;
    let cachedRankingRows = [];
    let cachedLiveRows = [];

    const api = () => root.chrome || root.browser;
    const client = () => root.TimeTrackingClient;
    const isZh = () => typeof currentLang === 'undefined' || currentLang === 'zh_CN';
    const t = (zh, en) => (isZh() ? zh : en);
    const esc = (str) => String(str ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

    function node(tag, text, parent, className) {
        const el = document.createElement(tag);
        if (className) el.className = className;
        if (text !== undefined && text !== null && text !== '') el.textContent = text;
        if (parent) parent.append(el);
        return el;
    }

    function button(text, parent, action, className) {
        const el = node('button', text, parent, className);
        el.type = 'button';
        if (action) el.addEventListener('click', action);
        return el;
    }

    async function getCore() {
        if (!accountingMod) accountingMod = await import('./tracking/time_tracking_core.js');
        return accountingMod;
    }

    function parseCanonical(rawUrl) {
        return root.BookmarkCanonicalUrl?.parseCanonicalUrl(rawUrl) || null;
    }

    function readExportLimit() {
        try {
            const raw = parseInt(root.localStorage.getItem(EXPORT_LIMIT_KEY) || '15', 10);
            if (Number.isFinite(raw) && raw > 0) return raw;
        } catch (_) { }
        return 15;
    }

    function saveExportLimit(val) {
        const n = Math.max(1, parseInt(String(val || '15'), 10) || 15);
        try { root.localStorage.setItem(EXPORT_LIMIT_KEY, String(n)); } catch (_) { }
        return n;
    }

    function readExportMetricNote() {
        try {
            const raw = root.localStorage.getItem(EXPORT_METRIC_NOTE_KEY);
            if (raw === '0') return false;
        } catch (_) { }
        return true;
    }

    function saveExportMetricNote(checked) {
        try { root.localStorage.setItem(EXPORT_METRIC_NOTE_KEY, checked ? '1' : '0'); } catch (_) { }
    }

    function formatDuration(ms, compact = false) {
        return client()?.format(ms, compact) || (ms > 0 ? `${Math.round(ms / 1000)}s` : '—');
    }

    function createFaviconElement(url, kind = 'bookmark') {
        if (kind === 'folder') {
            const i = node('i', '', null, 'fas fa-folder info-manage-item-icon is-folder');
            i.setAttribute('aria-hidden', 'true');
            return i;
        }
        if (kind === 'domain') {
            const targetUrl = url && /^https?:\/\//i.test(url) ? url : (url ? `https://${url}` : '');
            if (targetUrl && typeof root.getFaviconUrl === 'function') {
                const src = root.getFaviconUrl(targetUrl);
                if (src) {
                    const img = node('img', '', null, 'search-result-favicon info-manage-favicon');
                    img.src = src;
                    img.dataset.bookmarkUrl = targetUrl;
                    img.alt = '';
                    return img;
                }
            }
            const i = node('i', '', null, 'fas fa-globe info-manage-item-icon is-domain');
            i.setAttribute('aria-hidden', 'true');
            return i;
        }
        if (url && typeof root.getFaviconUrl === 'function') {
            const src = root.getFaviconUrl(url);
            if (src) {
                const img = node('img', '', null, 'search-result-favicon info-manage-favicon');
                img.src = src;
                img.dataset.bookmarkUrl = url;
                img.alt = '';
                return img;
            }
        }
        const fallback = node('i', '', null, 'fas fa-bookmark info-manage-item-icon is-bookmark');
        fallback.setAttribute('aria-hidden', 'true');
        return fallback;
    }

    function attachDialogLightDismissFallback(dlg) {
        if ('closedBy' in HTMLDialogElement.prototype) return;
        const outside = (e) => {
            const r = dlg.getBoundingClientRect();
            return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
        };
        let pressedOutside = false;
        dlg.addEventListener('pointerdown', (e) => { pressedOutside = e.target === dlg && outside(e); });
        dlg.addEventListener('pointerup', (e) => { if (pressedOutside && e.target === dlg && outside(e)) dlg.close(); });
    }

    async function confirmAction(text) {
        const confirm = node('dialog', '', document.body, 'canvas-info-manage-confirm');
        const heading = node('h1', t('确认操作', 'Confirm action'), confirm, 'info-manage-confirm-title');
        heading.id = `info-manage-confirm-${Date.now()}`;
        confirm.setAttribute('aria-labelledby', heading.id);
        node('p', text, confirm);
        const form = node('form', '', confirm, 'info-manage-confirm-actions');
        form.method = 'dialog';
        const cancel = node('button', t('取消', 'Cancel'), form);
        cancel.value = 'cancel';
        cancel.autofocus = true;
        const accept = node('button', t('确认执行', 'Confirm'), form, 'is-danger');
        accept.value = 'clear';
        const result = new Promise((resolve) => confirm.addEventListener('close', () => {
            const ok = confirm.returnValue === 'clear';
            confirm.returnValue = '';
            confirm.remove();
            resolve(ok);
        }, { once: true }));
        confirm.showModal();
        return result;
    }

    function createHeaderHelpButton(parent, title, buildNoteContent) {
        const control = button('', parent, null, 'info-manage-card-help-btn');
        control.setAttribute('aria-label', title);
        control.title = title;
        control.setAttribute('aria-expanded', 'false');
        node('i', '', control, 'fas fa-question-circle').setAttribute('aria-hidden', 'true');

        const note = node('div', '', null, 'info-manage-help-note');
        note.hidden = true;
        buildNoteContent(note);

        control.addEventListener('click', () => {
            note.hidden = !note.hidden;
            control.classList.toggle('is-open', !note.hidden);
            control.setAttribute('aria-expanded', String(!note.hidden));
        });
        return note;
    }

    function setStatus(message, isError = false) {
        const status = dialog?.querySelector('[data-role="info-manage-status"]');
        if (!status) return;
        if (statusTimer) {
            root.clearTimeout(statusTimer);
            statusTimer = null;
        }
        const text = message || '';
        status.textContent = text;
        status.hidden = !text;
        status.classList.toggle('is-error', !!isError);
        if (text && !isError && text !== t('处理中…', 'Working…')) {
            statusTimer = root.setTimeout(() => {
                if (dialog?.open && status.textContent === text) {
                    status.textContent = '';
                    status.hidden = true;
                }
            }, 2600);
        }
    }

    function showTrackingStateHelp() {
        const help = node('dialog', '', document.body, 'info-manage-state-dialog');
        help.setAttribute('aria-labelledby', 'info-manage-state-title');
        const header = node('header', '', help, 'info-manage-state-header');
        node('h1', t('时间捕捉状态说明', 'Time tracking states'), header).id = 'info-manage-state-title';
        const close = button('', header, () => help.close(), 'info-manage-close-btn');
        close.setAttribute('aria-label', t('关闭', 'Close'));
        close.title = t('关闭', 'Close');
        close.autofocus = true;
        node('i', '', close, 'fas fa-times').setAttribute('aria-hidden', 'true');
        const content = node('div', '', help, 'info-manage-state-content');
        const table = node('table', '', content, 'info-manage-state-table');
        const heading = node('tr', '', node('thead', '', table));
        for (const label of [t('图标', 'Icon'), t('状态', 'State'), t('条件', 'Condition'), t('计时倍率', 'Rate'), t('例子', 'Example')]) {
            const th = node('th', label, heading); th.scope = 'col';
        }
        const body = node('tbody', '', table);
        for (const [icon, state, condition, weight, example] of [
            ['🟢', t('活跃', 'Active'), t('当前标签 + 窗口焦点 + 用户活跃', 'Current tab + focused window + user active'), '×1.0', t('正在阅读、滚动页面、打字', 'Reading, scrolling or typing')],
            ['🟡', t('前台静止', 'Idle foreground'), t('当前标签 + 窗口焦点 + 用户空闲', 'Current tab + focused window + user idle'), '×0.8', t('静止观看视频、思考内容', 'Watching video or thinking')],
            ['🔵', t('可见参考', 'Visible reference'), t('当前标签 + 窗口无焦点 + 用户活跃', 'Current tab + unfocused window + user active'), '×0.5', t('分屏参考文档、对照代码', 'Referencing documents or code')],
            ['⚪', t('后台', 'Background'), t('非当前标签 + 用户活跃', 'Inactive tab + user active'), '×0.1', t('挂机、后台播放音乐', 'Background audio or an open tab')],
            ['💤', t('睡眠', 'Sleep'), t('锁屏；或用户空闲时非聚焦标签', 'Locked; or unfocused tab while idle'), '×0', t('离开电脑、锁屏', 'Away from computer or screen locked')]
        ]) {
            const row = node('tr', '', body);
            for (const value of [icon, state, condition, weight, example]) node('td', value, row);
        }
        node('p', t('综合时间 = 活跃×1.0 + 前台静止×0.8 + 可见参考×0.5 + 后台×0.1', 'Composite time = active ×1.0 + idle foreground ×0.8 + visible ×0.5 + background ×0.1'), content, 'info-manage-state-formula');
        node('p', t('前台静止、可见参考和后台每段最多计 30 分钟；同网址多个标签只取最高倍率。用户空闲时，聚焦标签仍按前台静止计时。', 'Idle foreground, visible and background segments are capped at 30 minutes. Duplicate tabs use the highest weight. While idle, the focused tab continues as idle foreground.'), content, 'info-manage-hint');
        const source = node('p', '', content, 'info-manage-hint');
        source.append(document.createTextNode(t('时间权重参考同系列开源项目：', 'Time weights are based on our open-source project: ')));
        const link = node('a', t('书签记录与推荐', 'Bookmark Record and Recommend'), source);
        link.href = ECO_REPO_URL; link.target = '_blank'; link.rel = 'noopener noreferrer';
        help.addEventListener('close', () => help.remove(), { once: true });
        help.showModal();
    }

    async function loadBookmarkCatalog() {
        const browser = api();
        const tree = browser?.bookmarks?.getTree ? await browser.bookmarks.getTree().catch(() => []) : [];
        const byCanonical = new Map();
        const folders = [];

        function walkPerm(nodes, pathParts = []) {
            for (const item of nodes || []) {
                if (!item) continue;
                if (item.url) {
                    const parsed = parseCanonical(item.url);
                    const canonicalUrl = parsed?.canonicalUrl || '';
                    const pathText = pathParts.join(' / ');
                    if (canonicalUrl) {
                        const existing = byCanonical.get(canonicalUrl);
                        if (!existing) {
                            byCanonical.set(canonicalUrl, {
                                canonicalUrl,
                                domain: parsed?.domain || '',
                                title: item.title || item.url,
                                url: item.url,
                                path: pathText,
                                id: String(item.id || ''),
                                source: 'permanent',
                                count: 1
                            });
                        } else {
                            existing.count += 1;
                            if (!existing.title && item.title) existing.title = item.title;
                        }
                    }
                    continue;
                }
                const id = String(item.id || '');
                const title = item.title || (id === '0' ? '' : t('未命名文件夹', 'Untitled folder'));
                const nextPath = title ? [...pathParts, title] : pathParts;
                const leaves = [];
                function collectLeaves(children) {
                    for (const child of children || []) {
                        if (!child) continue;
                        if (child.url) leaves.push(child);
                        else if (child.children) collectLeaves(child.children);
                    }
                }
                if (id && id !== '0') {
                    collectLeaves(item.children || []);
                    if (leaves.length > 0) {
                        folders.push({
                            id: `perm:${id}`,
                            rawId: id,
                            title: title || id,
                            path: nextPath.join(' / '),
                            source: 'permanent',
                            leaves
                        });
                    }
                }
                walkPerm(item.children || [], nextPath);
            }
        }
        walkPerm(tree, []);

        // Include temporary sections so canvas-only bookmarks also resolve titles and folder rankings
        try {
            const tempSections = root.CanvasModule?.CanvasState?.tempSections;
            const walkTempItems = (items, sectionTitle, sectionId, leavesOut) => {
                for (const it of items || []) {
                    if (!it || typeof it !== 'object') continue;
                    if (it.type === 'bookmark' && it.url) {
                        leavesOut.push(it);
                        const parsed = parseCanonical(it.url);
                        const canonicalUrl = parsed?.canonicalUrl || '';
                        if (canonicalUrl) {
                            const existing = byCanonical.get(canonicalUrl);
                            if (!existing) {
                                byCanonical.set(canonicalUrl, {
                                    canonicalUrl,
                                    domain: parsed?.domain || '',
                                    title: it.title || it.url,
                                    url: it.url,
                                    path: sectionTitle,
                                    id: String(it.id || ''),
                                    sectionId: String(sectionId || ''),
                                    source: 'temporary',
                                    count: 1
                                });
                            } else {
                                existing.count += 1;
                            }
                        }
                    }
                    if (Array.isArray(it.children) || Array.isArray(it.items)) {
                        walkTempItems(it.children || it.items, sectionTitle, sectionId, leavesOut);
                    }
                }
            };
            if (Array.isArray(tempSections) && tempSections.length) {
                for (const sec of tempSections) {
                    if (!sec) continue;
                    const secTitle = sec.title || sec.label || t('临时栏目', 'Temp section');
                    const leaves = [];
                    walkTempItems(sec.items || [], secTitle, sec.id, leaves);
                    if (leaves.length > 0) {
                        folders.push({
                            id: `temp:${sec.id}`,
                            rawId: String(sec.id || ''),
                            title: secTitle,
                            path: `${t('临时栏目', 'Temp')} / ${secTitle}`,
                            source: 'temporary',
                            sectionId: String(sec.id || ''),
                            leaves
                        });
                    }
                }
            } else if (browser?.storage?.local?.get) {
                const rawCanvas = (await browser.storage.local.get('bcs:canvas').catch(() => ({})))['bcs:canvas'];
                const parsedCanvas = typeof rawCanvas === 'string' ? JSON.parse(rawCanvas) : rawCanvas;
                const tempNodes = (parsedCanvas?.nodes || []).filter((n) => n?.id && n.type === 'file' && /临时栏目.*\.json$/i.test(n.file || ''));
                if (tempNodes.length) {
                    const keys = tempNodes.map((n) => `bcs:section:${n.id}`);
                    const shards = await browser.storage.local.get(keys).catch(() => ({}));
                    for (const n of tempNodes) {
                        const rawShard = shards[`bcs:section:${n.id}`];
                        if (!rawShard) continue;
                        const shard = typeof rawShard === 'string' ? JSON.parse(rawShard) : rawShard;
                        const secTitle = shard?.title || shard?.label || t('临时栏目', 'Temp section');
                        const leaves = [];
                        walkTempItems(shard?.items || [], secTitle, n.id, leaves);
                        if (leaves.length > 0) {
                            folders.push({
                                id: `temp:${n.id}`,
                                rawId: String(n.id),
                                title: secTitle,
                                path: `${t('临时栏目', 'Temp')} / ${secTitle}`,
                                source: 'temporary',
                                sectionId: String(n.id),
                                leaves
                            });
                        }
                    }
                }
            }
        } catch (_) { }

        cachedCatalog = { byCanonical, folders };
        return cachedCatalog;
    }

    function getRangeBounds(rangeKey, nowTs) {
        if (!rangeKey || rangeKey === 'all') return null;
        const days = Number(rangeKey);
        if (!Number.isFinite(days) || days <= 0) return null;
        const d = new Date(nowTs);
        const endUtc = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate() + 1);
        const startUtc = endUtc - days * DAY_MS;
        return { start: startUtc, end: endUtc };
    }

    async function computeLiveAndRankingData() {
        const core = await getCore();
        const catalog = cachedCatalog || await loadBookmarkCatalog();
        const nowTs = overview?.now || Date.now();
        const bounds = getRangeBounds(rankingState.range, nowTs);

        // Index immutable saved rows once per snapshot. Only pending URLs need a copy.
        if (recordSource !== overview.records) {
            recordSource = overview.records;
            savedRecords = new Map(recordSource.map(row => [row.canonicalUrl, row]));
            summaryKey = '';
        }
        const mergedRecord = url => overview.pending?.[url]
            ? core.mergeRecord(structuredClone(savedRecords.get(url)), url, overview.pending[url], nowTs)
            : savedRecords.get(url);

        // Compute Live Tracking rows (from overview.activeSessions)
        const liveRows = [];
        for (const session of overview?.activeSessions || []) {
            const url = session.canonicalUrl;
            const meta = catalog.byCanonical.get(url);
            let record = mergedRecord(url);
            if (!session.admitted && session.provisional && Object.keys(session.provisional).length) {
                record = core.mergeRecord(structuredClone(record), url, session.provisional, nowTs);
            }
            const summary = core.summarize(record, null, nowTs);
            let provComposite = 0;
            let provActive = 0;
            for (const tuple of Object.values(session.provisional || {})) {
                provComposite += Number(tuple[0]) || 0;
                provActive += Number(tuple[1]) || 0;
            }
            const totalComposite = summary.compositeMs;
            const totalPureActive = summary.pureActiveMs;
            const displayDuration = totalComposite;
            const ratioBase = totalComposite > 0 ? Math.min(100, Math.round((totalPureActive / totalComposite) * 100)) : (session.state === 'ACTIVE' ? 100 : 0);
            const tabs = Array.isArray(session.tabs) ? session.tabs : [];
            const primaryTab = tabs.find((tb) => tb.active) || tabs[0] || null;
            liveRows.push({
                canonicalUrl: url,
                title: meta?.title || url,
                url: meta?.url || `https://${url}`,
                path: meta?.path || '',
                state: session.state || 'FROZEN',
                tabCount: tabs.length || 1,
                primaryTab,
                tabs,
                compositeMs: totalComposite,
                pureActiveMs: totalPureActive,
                displayTimeMs: displayDuration || provComposite || provActive,
                wakeCount: summary.wakeCount || 0,
                activeRatio: ratioBase,
                startedAt: session.startedAt || nowTs
            });
        }
        const stateOrder = { ACTIVE: 0, IDLE_FOCUS: 1, VISIBLE: 2, BACKGROUND: 3, FROZEN: 4 };
        liveRows.sort((a, b) => (stateOrder[a.state] ?? 9) - (stateOrder[b.state] ?? 9) || b.displayTimeMs - a.displayTimeMs);
        cachedLiveRows = liveRows;

        // Visit map (optional if HistoryStatsService is available)
        let visitMap = null;
        let rangeOutOfBoundsNote = '';
        if (root.HistoryStatsService) {
            try {
                if (bounds && rankingState.metric === 'visits') {
                    const win = await root.HistoryStatsService.ensureVisitWindow(bounds);
                    visitMap = win?.urlMap || null;
                } else if (rankingState.metric === 'visits' || root.HistoryStatsService.isCacheReady?.()) {
                    await root.HistoryStatsService.ensureMemoryLoaded?.({ awaitSync: false });
                    visitMap = root.HistoryStatsService.getCachedMetrics?.({})?.urlMap || null;
                }
            } catch (err) {
                if (err?.message === 'visit-window-out-of-range' && rankingState.metric === 'visits') {
                    rangeOutOfBoundsNote = t('所选访问区间超出近期逐日明细范围，请改选近30天或全部累计。', 'Selected visit period exceeds retained daily buckets. Choose 30 days or Lifetime.');
                }
            }
        }

        // Daily buckets are summarized only when the snapshot/range/local day changes.
        let timeByUrl = new Map();
        const putSummary = (map, url, record) => {
            const value = core.summarize(record, bounds, nowTs);
            if (value.compositeMs > 0 || value.pureActiveMs > 0 || value.wakeCount > 0) map.set(url, value);
            else map.delete(url);
        };
        try {
            core.summarize(null, bounds, nowTs);
            const nextKey = JSON.stringify([bounds, core.localDay(nowTs)]);
            if (summaryKey !== nextKey) {
                savedSummaries = new Map();
                for (const [url, record] of savedRecords) putSummary(savedSummaries, url, record);
                summaryKey = nextKey;
            }
            timeByUrl = new Map(savedSummaries);
            for (const url of Object.keys(overview.pending || {})) putSummary(timeByUrl, url, mergedRecord(url));
        } catch (err) {
            if (err?.message === 'time-window-out-of-range') {
                rangeOutOfBoundsNote = t('所选追踪区间超出95天逐日明细范围，请改选较近范围或全部累计。', 'Selected range exceeds 95-day daily detail. Choose a recent range or Lifetime.');
            }
        }

        const getPrimaryValue = (row) => {
            if (rankingState.metric === 'wakes') return row.wakeCount;
            if (rankingState.metric === 'visits') return row.visitCount;
            return row.compositeMs;
        };

        let rows = [];
        if (!rangeOutOfBoundsNote) {
            if (rankingState.entity === 'bookmark') {
                const candidateUrls = new Set([...timeByUrl.keys()]);
                if (visitMap instanceof Map) {
                    for (const url of visitMap.keys()) candidateUrls.add(url);
                }
                for (const url of candidateUrls) {
                    const tm = timeByUrl.get(url);
                    const vm = visitMap?.get(url);
                    const meta = catalog.byCanonical.get(url);
                    const domain = meta?.domain || vm?.domain || parseCanonical(url)?.domain || '';
                    const row = {
                        kind: 'bookmark',
                        canonicalUrl: url,
                        id: meta?.id || '',
                        source: meta?.source || (meta ? 'permanent' : 'unbookmarked'),
                        title: meta?.title || vm?.title || url,
                        url: meta?.url || (url.includes('://') ? url : `https://${url}`),
                        path: meta?.path || '',
                        domain,
                        copyCount: meta?.count || 0,
                        unbookmarked: !meta,
                        compositeMs: tm?.compositeMs || 0,
                        pureActiveMs: tm?.pureActiveMs || 0,
                        wakeCount: tm?.wakeCount || 0,
                        lastActiveTime: tm?.lastActiveTime || 0,
                        visitCount: Number(vm?.visitCount) || 0,
                        lastVisitTime: Number(vm?.lastVisitTime) || 0
                    };
                    if (getPrimaryValue(row) > 0) rows.push(row);
                }
            } else if (rankingState.entity === 'folder') {
                for (const folder of catalog.folders) {
                    const seen = new Set();
                    let compositeMs = 0, pureActiveMs = 0, wakeCount = 0, visitCount = 0, lastActiveTime = 0, lastVisitTime = 0;
                    for (const leaf of folder.leaves) {
                        const cUrl = parseCanonical(leaf.url)?.canonicalUrl || '';
                        if (!cUrl || seen.has(cUrl)) continue;
                        seen.add(cUrl);
                        const tm = timeByUrl.get(cUrl);
                        const vm = visitMap?.get(cUrl);
                        compositeMs += tm?.compositeMs || 0;
                        pureActiveMs += tm?.pureActiveMs || 0;
                        wakeCount += tm?.wakeCount || 0;
                        lastActiveTime = Math.max(lastActiveTime, tm?.lastActiveTime || 0);
                        visitCount += Number(vm?.visitCount) || 0;
                        lastVisitTime = Math.max(lastVisitTime, Number(vm?.lastVisitTime) || 0);
                    }
                    const row = {
                        kind: 'folder',
                        id: folder.rawId,
                        sectionId: folder.sectionId || '',
                        source: folder.source,
                        title: folder.title,
                        url: '',
                        path: folder.path,
                        bookmarkCount: seen.size,
                        leaves: folder.leaves,
                        compositeMs,
                        pureActiveMs,
                        wakeCount,
                        lastActiveTime,
                        visitCount,
                        lastVisitTime
                    };
                    if (getPrimaryValue(row) > 0) rows.push(row);
                }
            } else if (rankingState.entity === 'domain') {
                const domainGroups = new Map();
                const candidateUrls = new Set([...timeByUrl.keys()]);
                if (visitMap instanceof Map) {
                    for (const url of visitMap.keys()) candidateUrls.add(url);
                }
                for (const url of candidateUrls) {
                    const meta = catalog.byCanonical.get(url);
                    const vm = visitMap?.get(url);
                    const domain = meta?.domain || vm?.domain || parseCanonical(url)?.domain || url.split('/')[0];
                    if (!domain) continue;
                    let grp = domainGroups.get(domain);
                    if (!grp) {
                        grp = {
                            kind: 'domain',
                            domain,
                            title: domain,
                            url: `https://${domain}`,
                            path: '',
                            bookmarkCount: 0,
                            sampleBookmarks: [],
                            compositeMs: 0,
                            pureActiveMs: 0,
                            wakeCount: 0,
                            lastActiveTime: 0,
                            visitCount: 0,
                            lastVisitTime: 0
                        };
                        domainGroups.set(domain, grp);
                    }
                    const tm = timeByUrl.get(url);
                    grp.bookmarkCount += 1;
                    if (meta && grp.sampleBookmarks.length < 100) grp.sampleBookmarks.push(meta);
                    grp.compositeMs += tm?.compositeMs || 0;
                    grp.pureActiveMs += tm?.pureActiveMs || 0;
                    grp.wakeCount += tm?.wakeCount || 0;
                    grp.lastActiveTime = Math.max(grp.lastActiveTime, tm?.lastActiveTime || 0);
                    grp.visitCount += Number(vm?.visitCount) || 0;
                    grp.lastVisitTime = Math.max(grp.lastVisitTime, Number(vm?.lastVisitTime) || 0);
                }
                for (const grp of domainGroups.values()) {
                    if (getPrimaryValue(grp) > 0) rows.push(grp);
                }
            }
        }

        const q = rankingState.query.trim().toLowerCase();
        if (q) {
            const tokens = q.split(/\s+/).filter(Boolean);
            rows = rows.filter((r) => {
                const hay = `${r.title || ''} ${r.url || ''} ${r.path || ''} ${r.canonicalUrl || ''}`.toLowerCase();
                return tokens.every((tk) => hay.includes(tk));
            });
        }

        rows.sort((a, b) => {
            const diff = getPrimaryValue(b) - getPrimaryValue(a);
            if (diff !== 0) return diff;
            if (b.compositeMs !== a.compositeMs) return b.compositeMs - a.compositeMs;
            if (b.wakeCount !== a.wakeCount) return b.wakeCount - a.wakeCount;
            if (b.visitCount !== a.visitCount) return b.visitCount - a.visitCount;
            return String(a.title || '').localeCompare(String(b.title || ''));
        });

        cachedRankingRows = rows;
        return { liveRows, rankingRows: rows, rangeOutOfBoundsNote };
    }

    function getMetricLabel(metric = rankingState.metric) {
        if (metric === 'wakes') return t('唤醒次数', 'Wakes');
        if (metric === 'visits') return t('访问次数', 'Visits');
        return t('综合时长', 'Composite time');
    }

    function getRangeLabel(range = rankingState.range) {
        const map = {
            '1': t('今天', 'Today'),
            '7': t('近7天', 'Last 7 days'),
            '30': t('近30天', 'Last 30 days'),
            '90': t('近90天', 'Last 90 days'),
            'all': t('全部累计', 'Lifetime')
        };
        return map[range] || map.all;
    }

    function getEntityLabel(entity = rankingState.entity) {
        if (entity === 'folder') return t('文件夹', 'Folders');
        if (entity === 'domain') return t('域名', 'Domains');
        return t('书签', 'Bookmarks');
    }

    function buildRowMetricSummary(row, rank) {
        const parts = [`#${rank}`];
        if (row.compositeMs > 0) parts.push(`${t('综合时长', 'Composite')}: ${formatDuration(row.compositeMs)}`);
        if (row.wakeCount > 0) parts.push(`${t('唤醒', 'Wakes')}: ${row.wakeCount}`);
        if (row.visitCount > 0) parts.push(`${t('访问', 'Visits')}: ${row.visitCount}`);
        return parts.join(', ');
    }

    function downloadFileCompat(content, filename, mimeType) {
        if (typeof root.downloadSearchExportTextFile === 'function') {
            return root.downloadSearchExportTextFile(content, filename, mimeType);
        }
        const blob = new Blob([String(content || '')], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        return Promise.resolve(true);
    }

    async function copyTextCompat(text) {
        if (typeof root.copySearchExportText === 'function') return root.copySearchExportText(text);
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
            return true;
        }
        return false;
    }

    function formatExportTimestamp() {
        if (typeof root.formatSearchExportTimestampForFilename === 'function') {
            return root.formatSearchExportTimestampForFilename();
        }
        const d = new Date();
        const p = (n) => String(n).padStart(2, '0');
        return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    }

    async function executeExport(kind, format, limitInput, includeMetricNote) {
        const sourceRows = kind === 'live' ? cachedLiveRows : cachedRankingRows;
        if (!sourceRows.length) {
            setStatus(t('当前没有可导出的记录', 'No records available to export'), true);
            return;
        }
        const maxCount = limitInput === 'all' ? sourceRows.length : saveExportLimit(limitInput);
        saveExportMetricNote(includeMetricNote);
        const rows = sourceRows.slice(0, maxCount);
        const nowStr = new Date().toLocaleString();
        const tagLabel = kind === 'live'
            ? t('正在追踪', 'Currently Tracking')
            : (rankingState.metric === 'visits' ? t('访问排行', 'Visit Ranking') : t('时间排行', 'Time Ranking'));
        const scopeDesc = kind === 'live'
            ? `${t('正在追踪', 'Active sessions')} (${rows.length})`
            : `${getRangeLabel()} · ${getEntityLabel()} · ${t(`前${rows.length}项`, `Top ${rows.length}`)}`;
        const sortDesc = kind === 'live' ? t('实时状态', 'Live status') : getMetricLabel();
        const title = kind === 'live'
            ? `${tagLabel}-${rows.length}${t('项', 'items')}`
            : `${tagLabel}-${getRangeLabel()}-${sortDesc}-${t(`前${rows.length}项`, `Top ${rows.length}`)}`;
        const headerMd = [
            `${t('范围', 'Scope')}: ${scopeDesc}`,
            `${t('排序', 'Sort')}: ${sortDesc}`,
            `${t('导出时间', 'Exported')}: ${nowStr}`
        ].join('\n');

        const buildMarkdown = () => {
            const cols = [
                '#',
                t('名称', 'Title'),
                t('综合时长', 'Composite'),
                t('唤醒次数', 'Wakes'),
                ...(kind === 'live' ? [t('活跃率', 'Active %')] : [t('访问次数', 'Visits')]),
                t('网址 / 路径', 'URL / Path')
            ];
            const escCell = (v) => String(v ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
            const lines = [
                `> ${headerMd.replace(/\n/g, ' · ')}`,
                '',
                `| ${cols.join(' | ')} |`,
                `| ${cols.map(() => '---').join(' | ')} |`
            ];
            rows.forEach((r, idx) => {
                const target = r.url || r.path || r.canonicalUrl || '';
                const nameCell = r.url ? `[${escCell(r.title)}](${escCell(r.url)})` : escCell(r.title);
                lines.push(`| ${idx + 1} | ${nameCell} | ${escCell(formatDuration(r.compositeMs))} | ${r.wakeCount || 0} | ${kind === 'live' ? `${r.activeRatio || 0}%` : (r.visitCount || 0)} | ${escCell(target)} |`);
            });
            return lines.join('\n');
        };

        const buildCsv = () => {
            const cols = ['#', t('名称', 'Title'), t('综合时长', 'Composite'), t('综合毫秒', 'CompositeMs'), t('唤醒次数', 'Wakes'), kind === 'live' ? t('活跃率%', 'ActiveRatio%') : t('访问次数', 'Visits'), t('网址或路径', 'URL_or_Path')];
            const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
            const lines = [cols.map(csvCell).join(',')];
            rows.forEach((r, idx) => {
                lines.push([
                    idx + 1,
                    r.title || '',
                    formatDuration(r.compositeMs),
                    Math.round(r.compositeMs || 0),
                    r.wakeCount || 0,
                    kind === 'live' ? (r.activeRatio || 0) : (r.visitCount || 0),
                    r.url || r.path || r.canonicalUrl || ''
                ].map(csvCell).join(','));
            });
            return lines.join('\r\n');
        };

        const buildBookmarkPayloadItems = () => rows.map((r, idx) => {
            const noteText = includeMetricNote ? buildRowMetricSummary(r, idx + 1) : '';
            if (r.kind === 'folder') {
                return {
                    type: 'folder',
                    title: r.title || t('文件夹', 'Folder'),
                    url: '',
                    ...(noteText ? { note: noteText } : {}),
                    children: (r.leaves || []).slice(0, 200).map((leaf) => ({
                        type: 'bookmark',
                        title: leaf.title || leaf.url || '',
                        url: leaf.url || ''
                    }))
                };
            }
            if (r.kind === 'domain') {
                return {
                    type: 'folder',
                    title: r.title,
                    url: '',
                    ...(noteText ? { note: noteText } : {}),
                    children: (r.sampleBookmarks || []).map((bm) => ({
                        type: 'bookmark',
                        title: bm.title || bm.url || '',
                        url: bm.url || ''
                    }))
                };
            }
            const item = {
                type: 'bookmark',
                title: r.title || r.url || r.canonicalUrl,
                url: r.url || `https://${r.canonicalUrl}`
            };
            if (noteText) item.note = noteText;
            if (includeMetricNote) {
                item.searchMeta = {
                    rank: idx + 1,
                    compositeMs: Math.round(r.compositeMs || 0),
                    activeTimeMs: Math.round((r.compositeMs) || 0),
                    activeTimeText: formatDuration(r.compositeMs),
                    wakeCount: r.wakeCount || 0,
                    visitCount: r.visitCount || 0
                };
            }
            return item;
        });

        const stamp = formatExportTimestamp();
        const filePrefix = kind === 'live' ? 'bookmark-canvas-live-tracking' : 'bookmark-canvas-ranking';

        if (format === 'copy-md') {
            const ok = await copyTextCompat(`## ${title}\n\n${buildMarkdown()}`);
            setStatus(ok ? t(`已复制 Markdown（${rows.length} 项）`, `Copied Markdown (${rows.length} items)`) : t('复制失败', 'Copy failed'), !ok);
            exportMenuTarget = null;
            renderExportPopover();
            return;
        }
        if (format === 'md') {
            await downloadFileCompat(`# ${title}\n\n${buildMarkdown()}\n`, `${filePrefix}-${stamp}.md`, 'text/markdown;charset=utf-8');
            setStatus(t(`已导出 Markdown（${rows.length} 项）`, `Exported Markdown (${rows.length} items)`));
            exportMenuTarget = null;
            renderExportPopover();
            return;
        }
        if (format === 'csv') {
            await downloadFileCompat(`\uFEFF${buildCsv()}`, `${filePrefix}-${stamp}.csv`, 'text/csv;charset=utf-8');
            setStatus(t(`已导出 CSV（${rows.length} 项）`, `Exported CSV (${rows.length} items)`));
            exportMenuTarget = null;
            renderExportPopover();
            return;
        }
        if (format === 'json') {
            const items = buildBookmarkPayloadItems();
            const virtualSection = {
                id: `ranking-export-${Date.now()}`,
                label: tagLabel,
                title,
                tempKind: 'special',
                source: 'tracking-ranking',
                descriptionMd: headerMd,
                items
            };
            const protocol = root.CanvasProtocolBridge?.buildTempSectionJsonProtocol
                ? root.CanvasProtocolBridge.buildTempSectionJsonProtocol(virtualSection)
                : { format: 'bookmark-canvas-section', schemaVersion: 2, sectionType: 'temporary', ...virtualSection };
            await downloadFileCompat(JSON.stringify(protocol, null, 2), `${filePrefix}-${stamp}.json`, 'application/json;charset=utf-8');
            setStatus(t(`已导出 JSON（可直接拖入画布，共 ${rows.length} 项）`, `Exported JSON (${rows.length} items, draggable onto canvas)`));
            exportMenuTarget = null;
            renderExportPopover();
            return;
        }
        if (format === 'html') {
            const items = buildBookmarkPayloadItems();
            const renderHtmlItems = (list, indent = '        ') => list.map((it) => {
                if (it.type === 'folder') {
                    return `${indent}<DT><H3>${esc(it.title)}</H3>\n${indent}<DL><p>\n${renderHtmlItems(it.children || [], indent + '    ')}\n${indent}</DL><p>`;
                }
                const noteAttr = it.note ? ` NOTE="${esc(it.note)}"` : '';
                return `${indent}<DT><A HREF="${esc(it.url)}"${noteAttr}>${esc(it.title)}</A>`;
            }).join('\n');
            const htmlDoc = [
                '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
                '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
                `<TITLE>${esc(title)}</TITLE>`,
                `<H1>${esc(title)}</H1>`,
                `<DD>${esc(headerMd.replace(/\n/g, ' | '))}`,
                '<DL><p>',
                `    <DT><H3>${esc(title)}</H3>`,
                '    <DL><p>',
                renderHtmlItems(items),
                '    </DL><p>',
                '</DL><p>'
            ].join('\n');
            await downloadFileCompat(htmlDoc, `${filePrefix}-${stamp}.html`, 'text/html;charset=utf-8');
            setStatus(t(`已导出书签 HTML（${rows.length} 项）`, `Exported Bookmark HTML (${rows.length} items)`));
            exportMenuTarget = null;
            renderExportPopover();
            return;
        }
        if (format === 'canvas-temp' && root.CanvasModule?.createEmptyTempSection && root.CanvasModule?.temp) {
            const items = buildBookmarkPayloadItems();
            const pos = typeof root.getCanvasViewportCenterForTemp === 'function'
                ? root.getCanvasViewportCenterForTemp(380, 320)
                : { x: 120, y: 120 };
            const secId = root.CanvasModule.createEmptyTempSection(pos.x, pos.y, {
                title,
                label: tagLabel,
                source: 'tracking-ranking',
                colorLocked: true
            });
            const tempApi = root.CanvasModule.temp;
            if (secId && tempApi) {
                const sec = tempApi.getSection?.(secId);
                if (sec) {
                    sec.title = title;
                    sec.label = tagLabel;
                    sec.descriptionMd = headerMd;
                }
                if (typeof tempApi.insertFromPayload === 'function') {
                    tempApi.insertFromPayload(secId, items, '');
                }
                root.CanvasModule.renderTempSection?.(secId);
                root.CanvasModule.saveCanvasState?.();
                dialog.close();
                root.showCanvasToastSafe?.(t(`已在画布生成「${title}」`, `Created "${title}" on canvas`), 'success', 2400);
            }
            return;
        }
        if (format === 'canvas-md' && root.CanvasModule?.createMdNode) {
            const md = `## ${title}\n\n${buildMarkdown()}`;
            const pos = typeof root.getCanvasViewportCenterForTemp === 'function'
                ? root.getCanvasViewportCenterForTemp(560, 360)
                : { x: 140, y: 140 };
            const createdId = await root.CanvasModule.createMdNode(pos.x, pos.y, md, { width: 560, height: 360 });
            if (createdId) {
                dialog.close();
                if (typeof root.locateNewlyCreatedMdNode === 'function') await root.locateNewlyCreatedMdNode(createdId);
                root.showCanvasToastSafe?.(t(`已生成空白卡片（${rows.length} 项）`, `Created Markdown card (${rows.length} items)`), 'success', 2400);
            }
        }
    }

    async function runMutation(task, options = {}) {
        if (busy) return;
        busy = true;
        setControlsDisabled(true);
        if (!options.quiet) setStatus(t('处理中…', 'Working…'));
        try {
            await overviewLoading;
            await task();
            client().release();
            root.dispatchEvent(new CustomEvent('canvas-history-stats-updated'));
            if (options.reloadCatalog) cachedCatalog = null;
            await readOverview();
            await refreshContent();
            syncHeaderState();
            if (!options.quiet) setStatus(t('已完成', 'Done'));
        } catch (error) {
            setStatus(`${t('未完成：', 'Failed: ')}${error.message}`, true);
        } finally {
            busy = false;
            setControlsDisabled(false);
        }
    }

    function setControlsDisabled(disabled) {
        if (!dialog) return;
        dialog.querySelectorAll('[data-lockable="true"]').forEach((el) => { el.disabled = disabled; });
    }

    async function saveSettings(update) {
        await client().command({ command: 'settings-update', update });
    }

    function syncHeaderState() {
        if (!dialog || !overview) return;
        const on = overview.settings?.enabled !== false;
        const toggleInput = dialog.querySelector('[data-role="header-tracking-toggle"]');
        if (toggleInput) {
            toggleInput.checked = on;
        }
        const textEl = dialog.querySelector('[data-role="toggle-label"]');
        if (textEl) {
            textEl.textContent = on ? t('已开启', 'On') : t('已暂停', 'Paused');
            textEl.classList.toggle('is-active', on);
        }
    }

    function renderExportPopover() {
        if (!dialog) return;
        dialog.querySelectorAll('[data-role="export-drawer"]').forEach((el) => el.remove());
        if (!exportMenuTarget) return;
        const host = dialog.querySelector(`[data-export-host="${exportMenuTarget}"]`);
        if (!host) return;

        const drawer = node('div', '', null, 'info-manage-export-drawer');
        drawer.dataset.role = 'export-drawer';
        const cardHead = host.querySelector('.info-manage-card-header');
        if (cardHead) cardHead.after(drawer);
        else host.prepend(drawer);
        const topRow = node('div', '', drawer, 'info-manage-export-row');
        const limitLabel = node('label', t('导出前 N 项 ', 'Export top N '), topRow);
        const limitInput = node('input', '', limitLabel, 'info-manage-export-limit');
        limitInput.type = 'number';
        limitInput.min = '1';
        limitInput.max = '9999';
        limitInput.value = String(rankingState.limit === 'all' ? (exportMenuTarget === 'live' ? cachedLiveRows.length || 15 : cachedRankingRows.length || 15) : (Number(rankingState.limit) || readExportLimit()));

        const allCheckLabel = node('label', '', topRow, 'info-manage-inline-check');
        const allCheck = node('input', '', allCheckLabel);
        allCheck.type = 'checkbox';
        allCheck.checked = rankingState.limit === 'all';
        allCheckLabel.append(document.createTextNode(t('全部', 'All')));
        limitInput.disabled = allCheck.checked;
        allCheck.addEventListener('change', () => { limitInput.disabled = allCheck.checked; });

        const noteCheckLabel = node('label', '', topRow, 'info-manage-inline-check');
        const noteCheck = node('input', '', noteCheckLabel);
        noteCheck.type = 'checkbox';
        noteCheck.checked = readExportMetricNote();
        noteCheckLabel.append(document.createTextNode(t('附带排行指标备注', 'Include metric notes')));

        const actions = node('div', '', drawer, 'info-manage-export-actions');
        const getLimitArg = () => (allCheck.checked ? 'all' : Math.max(1, parseInt(limitInput.value, 10) || 15));
        const formats = [
            ['json', 'fa-file-code', t('导出 JSON', 'JSON')],
            ['html', 'fa-bookmark', t('导出 HTML', 'HTML')],
            ['md', 'fa-file-alt', t('导出 MD', 'Markdown')],
            ['csv', 'fa-table', t('导出 CSV', 'CSV')],
            ['copy-md', 'fa-copy', t('复制 MD', 'Copy MD')]
        ];
        if (root.CanvasModule?.createEmptyTempSection) {
            formats.push(['canvas-temp', 'fa-layer-group', t('生成临时卡片', 'To Temp Card')]);
        }
        if (root.CanvasModule?.createMdNode) {
            formats.push(['canvas-md', 'fa-sticky-note', t('生成空白卡片', 'To MD Card')]);
        }
        for (const [fmt, iconCls, labelText] of formats) {
            const btn = button('', actions, () => executeExport(exportMenuTarget, fmt, getLimitArg(), noteCheck.checked), 'info-manage-chip-btn');
            const ic = node('i', '', btn, `fas ${iconCls}`);
            ic.setAttribute('aria-hidden', 'true');
            node('span', labelText, btn);
        }
    }

    function openBookmarkTarget(url) {
        if (!url) return;
        if (typeof root.openBookmark === 'function') {
            root.openBookmark(url);
            return;
        }
        api()?.tabs?.create?.({ url });
    }

    function focusTrackedTab(tabInfo) {
        if (!tabInfo?.id) return;
        const browser = api();
        browser?.tabs?.update?.(tabInfo.id, { active: true });
        if (Number.isInteger(tabInfo.windowId) && tabInfo.windowId >= 0) {
            browser?.windows?.update?.(tabInfo.windowId, { focused: true });
        }
    }

    async function renderRankingSection(panel, options = {}) {
        const { liveRows, rankingRows, rangeOutOfBoundsNote } = await computeLiveAndRankingData();
        if (options.liveOnly) {
            const kpiHost = panel.querySelector('[data-role="kpi-strip"]');
            if (kpiHost) populateKpiStrip(kpiHost);
            const liveBody = panel.querySelector('[data-role="live-tbody"]');
            const liveCount = panel.querySelector('[data-role="live-count"]');
            if (liveCount) liveCount.textContent = `(${liveRows.length})`;
            if (liveBody) populateLiveTableBody(liveBody, liveRows);
            const rankList = panel.querySelector('[data-role="ranking-list"]');
            if (rankList) populateRankingList(rankList, rankingRows, rangeOutOfBoundsNote);
            return;
        }

        panel.replaceChildren();

        const settingsPanel = node('div', '', panel);
        settingsPanel.dataset.role = 'tracking-settings';
        renderSettingsSection(settingsPanel);

        // 1. Summary KPI strip
        const kpiStrip = node('div', '', panel, 'info-manage-kpi-strip');
        kpiStrip.dataset.role = 'kpi-strip';
        populateKpiStrip(kpiStrip);
        node('p', t('追踪累计长期保留；近 95 个自然日可按日期查询，更早的数据计入全部累计。', 'Tracking totals are retained long term. Daily queries cover the latest 95 local dates; older data remains in lifetime totals.'), panel, 'info-manage-row-desc');

        // 2. Currently Tracking card (aligned with Bookmark-Record-Recommend)
        const liveCard = node('section', '', panel, 'info-manage-card');
        liveCard.dataset.exportHost = 'live';
        const liveHead = node('div', '', liveCard, 'info-manage-card-header');
        const liveTitleWrap = node('div', '', liveHead, 'info-manage-card-title');
        const liveIcon = node('i', '', liveTitleWrap, 'fas fa-broadcast-tower');
        liveIcon.setAttribute('aria-hidden', 'true');
        const liveHeading = node('h2', t('正在追踪', 'Currently tracking'), liveTitleWrap);
        liveHeading.id = 'info-manage-live-heading';
        node('span', `(${liveRows.length})`, liveTitleWrap, 'info-manage-muted-count').dataset.role = 'live-count';

        const liveActions = node('div', '', liveHead, 'info-manage-card-actions');
        const stateHelpBtn = button('', liveActions, showTrackingStateHelp, 'info-manage-card-help-btn');
        stateHelpBtn.title = t('时间捕捉状态说明', 'Time tracking states');
        stateHelpBtn.setAttribute('aria-label', stateHelpBtn.title);
        stateHelpBtn.setAttribute('aria-haspopup', 'dialog');
        node('i', '', stateHelpBtn, 'fas fa-question-circle').setAttribute('aria-hidden', 'true');

        const liveExportBtn = button('', liveActions, () => {
            exportMenuTarget = exportMenuTarget === 'live' ? null : 'live';
            renderExportPopover();
        }, 'info-manage-icon-btn');
        liveExportBtn.title = t('导出正在追踪', 'Export active sessions');
        liveExportBtn.setAttribute('aria-label', liveExportBtn.title);
        node('i', '', liveExportBtn, 'fas fa-file-export').setAttribute('aria-hidden', 'true');

        const tableWrap = node('div', '', liveCard, 'info-manage-table-wrap');
        tableWrap.tabIndex = 0;
        tableWrap.setAttribute('role', 'region');
        tableWrap.setAttribute('aria-labelledby', 'info-manage-live-heading');
        const table = node('table', '', tableWrap, 'info-manage-live-table');
        const thead = node('thead', '', table);
        const headRow = node('tr', '', thead);
        for (const [cls, labelText] of [
            ['col-state', t('状态', 'State')],
            ['col-title', t('书签', 'Bookmark')],
            ['col-time', t('综合时长', 'Composite time')],
            ['col-wakes', t('唤醒', 'Wakes')],
            ['col-ratio', t('活跃率', 'Active %')]
        ]) {
            const th = node('th', labelText, headRow, cls);
            th.scope = 'col';
        }
        const tbody = node('tbody', '', table);
        tbody.dataset.role = 'live-tbody';
        populateLiveTableBody(tbody, liveRows);

        // 3. Comprehensive Ranking card (aligned with Bookmark-Record-Recommend)
        const rankCard = node('section', '', panel, 'info-manage-card');
        rankCard.dataset.exportHost = 'ranking';
        const rankHead = node('div', '', rankCard, 'info-manage-card-header');
        const rankTitleWrap = node('div', '', rankHead, 'info-manage-card-title');
        node('i', '', rankTitleWrap, 'fas fa-chart-bar').setAttribute('aria-hidden', 'true');
        node('h2', t('综合排行', 'Leaderboard'), rankTitleWrap);

        const rankHeadActions = node('div', '', rankHead, 'info-manage-card-actions');
        const exportBtn = button('', rankHeadActions, () => {
            exportMenuTarget = exportMenuTarget === 'ranking' ? null : 'ranking';
            renderExportPopover();
        }, 'info-manage-chip-btn is-export');
        exportBtn.dataset.role = 'ranking-export-btn';
        node('i', '', exportBtn, 'fas fa-file-export').setAttribute('aria-hidden', 'true');
        node('span', t('导出 / 生成卡片', 'Export'), exportBtn);

        const toolbar = node('div', '', rankCard, 'info-manage-ranking-toolbar');

        // Metric select
        const metricSelect = node('select', '', toolbar, 'info-manage-select');
        metricSelect.setAttribute('aria-label', t('排行指标', 'Ranking metric'));
        for (const [val, txt] of [
            ['composite', t('综合时长', 'Composite time')],
            ['wakes', t('唤醒次数', 'Wakes')],
            ['visits', t('访问次数', 'Visits')]
        ]) {
            const opt = node('option', txt, metricSelect);
            opt.value = val;
        }
        metricSelect.value = rankingState.metric;

        // Range pills
        const rangeGroup = node('div', '', toolbar, 'info-manage-pill-group');
        rangeGroup.setAttribute('role', 'group');
        rangeGroup.setAttribute('aria-label', t('统计时间范围', 'Time range'));
        for (const [val, txt] of [
            ['1', t('今天', 'Today')],
            ['7', t('近7天', '7d')],
            ['30', t('近30天', '30d')],
            ['90', t('近90天', '90d')],
            ['all', t('全部', 'All')]
        ]) {
            const b = button(txt, rangeGroup, async () => {
                rankingState.range = val;
                rangeGroup.querySelectorAll('button').forEach((el) => {
                    const active = el.dataset.range === val;
                    el.classList.toggle('is-active', active);
                    el.setAttribute('aria-pressed', String(active));
                });
                const updated = await computeLiveAndRankingData();
                populateRankingList(rankList, updated.rankingRows, updated.rangeOutOfBoundsNote);
            }, `info-manage-pill${rankingState.range === val ? ' is-active' : ''}`);
            b.dataset.range = val;
            b.setAttribute('aria-pressed', String(rankingState.range === val));
        }

        // Entity scope pills (Bookmark | Folder | Domain, like Bookmark-Record-Recommend)
        const entityGroup = node('div', '', toolbar, 'info-manage-pill-group');
        entityGroup.setAttribute('role', 'group');
        entityGroup.setAttribute('aria-label', t('统计对象', 'Entity type'));
        for (const [val, txt] of [
            ['bookmark', t('书签', 'Bookmarks')],
            ['folder', t('文件夹', 'Folders')],
            ['domain', t('域名', 'Domains')]
        ]) {
            const b = button(txt, entityGroup, async () => {
                rankingState.entity = val;
                entityGroup.querySelectorAll('button').forEach((el) => {
                    const active = el.dataset.entity === val;
                    el.classList.toggle('is-active', active);
                    el.setAttribute('aria-pressed', String(active));
                });
                const updated = await computeLiveAndRankingData();
                populateRankingList(rankList, updated.rankingRows, updated.rangeOutOfBoundsNote);
            }, `info-manage-pill${rankingState.entity === val ? ' is-active' : ''}`);
            b.dataset.entity = val;
            b.setAttribute('aria-pressed', String(rankingState.entity === val));
        }

        // Filter search + display limit row
        const filterRow = node('div', '', rankCard, 'info-manage-filter-row');
        const filterInput = node('input', '', filterRow, 'info-manage-search-input');
        filterInput.type = 'search';
        filterInput.placeholder = t('筛选排行标题、路径或网址…', 'Filter ranking title, path or URL…');
        filterInput.setAttribute('aria-label', filterInput.placeholder);
        filterInput.value = rankingState.query;

        const limitSelect = node('select', '', filterRow, 'info-manage-select is-compact');
        limitSelect.setAttribute('aria-label', t('展示条数', 'Display count'));
        for (const [val, txt] of [['15', 'Top 15'], ['50', 'Top 50'], ['100', 'Top 100'], ['all', t('全部', 'All')]]) {
            const opt = node('option', txt, limitSelect);
            opt.value = val;
        }
        limitSelect.value = rankingState.limit;

        const rankList = node('div', '', rankCard, 'info-manage-ranking-list');
        rankList.dataset.role = 'ranking-list';
        populateRankingList(rankList, rankingRows, rangeOutOfBoundsNote);

        metricSelect.addEventListener('change', async () => {
            rankingState.metric = metricSelect.value;
            const updated = await computeLiveAndRankingData();
            populateRankingList(rankList, updated.rankingRows, updated.rangeOutOfBoundsNote);
        });
        limitSelect.addEventListener('change', () => {
            rankingState.limit = limitSelect.value;
            if (rankingState.limit !== 'all') saveExportLimit(rankingState.limit);
            populateRankingList(rankList, cachedRankingRows, '');
        });
        let filterTimer = null;
        filterInput.addEventListener('input', () => {
            clearTimeout(filterTimer);
            filterTimer = setTimeout(async () => {
                rankingState.query = filterInput.value;
                const updated = await computeLiveAndRankingData();
                populateRankingList(rankList, updated.rankingRows, updated.rangeOutOfBoundsNote);
            }, 120);
        });

        renderExportPopover();
    }

    function populateKpiStrip(host) {
        host.replaceChildren();
        const items = [
            [t('正在追踪', 'Active tabs'), String(overview?.activeTabs || 0)],
            [t('已统计网址', 'Recorded URLs'), String(overview?.records?.length || 0)],
            [t('未收藏记录', 'Unbookmarked'), String(overview?.missingCount || 0)],
            [t('追踪数据', 'Tracking data'), t('长期累计', 'Lifetime')]
        ];
        for (const [labelText, valueText] of items) {
            const kpi = node('div', '', host, 'info-manage-kpi');
            node('span', valueText, kpi, 'info-manage-kpi-value');
            node('span', labelText, kpi, 'info-manage-kpi-label');
        }
    }

    function populateLiveTableBody(tbody, liveRows) {
        tbody.replaceChildren();
        if (!liveRows.length) {
            const tr = node('tr', '', tbody, 'info-manage-empty-row');
            const td = node('td', overview?.legacyLiveUnavailable
                ? t('当前后台版本无法提供追踪明细，请重新加载扩展后查看。', 'The current background version cannot provide tracking details. Reload the extension to view them.')
                : overview?.settings?.enabled === false
                ? t('时间追踪已暂停', 'Time tracking is paused')
                : t('暂无正在追踪的书签标签页', 'No bookmarked tabs currently being tracked'), tr);
            td.colSpan = 5;
            return;
        }
        const stateBadges = {
            ACTIVE: ['is-active', t('活跃', 'Active')],
            IDLE_FOCUS: ['is-idle', t('静止', 'Idle')],
            VISIBLE: ['is-visible', t('可见', 'Visible')],
            BACKGROUND: ['is-bg', t('后台', 'Bg')],
            FROZEN: ['is-frozen', t('暂停', 'Paused')]
        };
        for (const row of liveRows) {
            const tr = node('tr', '', tbody, 'info-manage-live-row');
            tr.tabIndex = 0;
            tr.title = `${row.title}\n${row.url}\n${t('点击切换到此标签页', 'Click to switch to this tab')}`;
            tr.addEventListener('click', () => focusTrackedTab(row.primaryTab));
            tr.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    focusTrackedTab(row.primaryTab);
                }
            });

            const tdState = node('td', '', tr, 'col-state');
            const [badgeCls, badgeText] = stateBadges[row.state] || stateBadges.FROZEN;
            const dot = node('span', '', tdState, `info-manage-state-pill ${badgeCls}`);
            node('span', '', dot, 'info-manage-state-dot');
            node('span', badgeText, dot, 'info-manage-state-text');

            const tdTitle = node('td', '', tr, 'col-title');
            const titleCell = node('div', '', tdTitle, 'info-manage-title-cell');
            titleCell.append(createFaviconElement(row.url, 'bookmark'));
            node('span', row.title, titleCell, 'info-manage-ellipsis');
            if (row.tabCount > 1) {
                node('span', `×${row.tabCount}`, titleCell, 'info-manage-badge');
            }

            node('td', formatDuration(row.displayTimeMs, true), tr, 'col-time');
            node('td', `${row.wakeCount}${isZh() ? '次' : 'x'}`, tr, 'col-wakes');
            node('td', `${row.activeRatio}%`, tr, 'col-ratio');
        }
    }

    function populateRankingList(container, rows, outOfBoundsNote) {
        const limitNum = rankingState.limit === 'all' ? rows.length : (Number(rankingState.limit) || 15);
        const visible = rows.slice(0, limitNum);
        const renderKey = JSON.stringify([rankingState, outOfBoundsNote, visible.map(({ leaves, sampleBookmarks, ...row }) => row)]);
        if (container._rankingKey === renderKey) return;
        container._rankingKey = renderKey;
        container.replaceChildren();
        if (outOfBoundsNote) {
            node('p', outOfBoundsNote, container, 'info-manage-empty');
            return;
        }
        if (!rows.length) {
            node('p', rankingState.query.trim()
                ? t('没有匹配的排行条目', 'No matching ranking items')
                : t('该范围内暂无统计记录', 'No statistics recorded in this range'), container, 'info-manage-empty');
            return;
        }
        const primaryOf = (r) => {
            if (rankingState.metric === 'wakes') return r.wakeCount;
            if (rankingState.metric === 'visits') return r.visitCount;
            return r.compositeMs;
        };
        const maxVal = Math.max(1, primaryOf(visible[0]) || 1);

        visible.forEach((row, index) => {
            const item = node('div', '', container, 'info-ranking-item');
            if (row.url && row.kind === 'bookmark') {
                item.tabIndex = 0;
                item.setAttribute('role', 'button');
                item.addEventListener('click', () => openBookmarkTarget(row.url));
                item.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openBookmarkTarget(row.url);
                    }
                });
            }
            const rankBadge = node('span', String(index + 1), item, `info-ranking-num${index < 3 ? ` is-top-${index + 1}` : ''}`);
            rankBadge.setAttribute('aria-hidden', 'true');

            item.append(createFaviconElement(row.url || row.domain, row.kind));

            const body = node('div', '', item, 'info-ranking-body');
            const titleLine = node('div', '', body, 'info-ranking-title-line');
            node('span', row.title, titleLine, 'info-ranking-title');
            if (row.unbookmarked) node('span', t('未收藏', 'Unbookmarked'), titleLine, 'info-manage-badge is-muted');
            if (row.kind === 'folder' || row.kind === 'domain') {
                node('span', `${row.bookmarkCount || 0}`, titleLine, 'info-manage-badge');
            }

            const subText = row.kind === 'folder' ? row.path : (row.url || row.canonicalUrl || '');
            if (subText) node('div', subText, body, 'info-ranking-sub');

            const bar = node('div', '', body, 'info-ranking-bar');
            const fill = node('div', '', bar, 'info-ranking-bar-fill');
            fill.style.width = `${Math.max(3, Math.min(100, (primaryOf(row) / maxVal) * 100)).toFixed(1)}%`;

            const metricsBox = node('div', '', item, 'info-ranking-metrics');
            const primaryText = rankingState.metric === 'wakes'
                ? `${row.wakeCount}${isZh() ? '次' : 'x'}`
                : rankingState.metric === 'visits'
                    ? `${row.visitCount}${isZh() ? '次' : ''}`
                    : formatDuration(row.compositeMs, true);
            node('span', primaryText, metricsBox, 'info-ranking-primary');

            const subParts = [];
            if (rankingState.metric !== 'wakes' && row.wakeCount > 0) subParts.push(`${t('唤醒', 'W')} ${row.wakeCount}`);
            if (rankingState.metric !== 'visits' && row.visitCount > 0) subParts.push(`${t('访问', 'V')} ${row.visitCount}`);
            if ((rankingState.metric === 'wakes' || rankingState.metric === 'visits') && row.compositeMs > 0) {
                subParts.push(formatDuration(row.compositeMs, true));
            }
            if (subParts.length) node('span', subParts.join(' · '), metricsBox, 'info-ranking-secondary');

            item.title = `${row.title}${subText ? `\n${subText}` : ''}\n${buildRowMetricSummary(row, index + 1)}`;
        });

        if (rows.length > visible.length) {
            const moreBtn = button(
                t(`显示剩余 ${rows.length - visible.length} 项`, `Show all ${rows.length} items`),
                container,
                () => {
                    rankingState.limit = 'all';
                    const sel = dialog?.querySelector('.info-manage-filter-row select');
                    if (sel) sel.value = 'all';
                    populateRankingList(container, rows, '');
                },
                'info-manage-more-btn'
            );
            moreBtn.dataset.lockable = 'true';
        }
    }

    function renderSettingsSection(panel) {
        panel.replaceChildren();

        const controls = node('section', '', panel, 'info-manage-card');
        const row = node('div', '', controls, 'info-manage-switch-row');
        const info = node('div', '', row, 'info-manage-row-info');
        const titleLine = node('div', '', info, 'info-manage-card-title');
        node('span', '', titleLine, 'info-manage-card-icon is-settings')
            .appendChild(node('i', '', null, 'fas fa-sliders-h'));
        titleLine.querySelector('i')?.setAttribute('aria-hidden', 'true');
        node('h2', t('开启时间追踪', 'Enable time tracking'), titleLine);
        node('div', t('默认开启，永久与临时栏目中的书签均参与追踪；关闭后只停止后续记录，已有数据长期保留。', 'Enabled by default for permanent and temporary bookmarks. Turning off pauses new tracking while keeping saved totals.'), info, 'info-manage-row-desc');

        const ctrl = node('div', '', row, 'info-manage-switch-control');
        const stateText = node('span', '', ctrl, 'info-manage-switch-state');
        stateText.dataset.role = 'toggle-label';

        const switchLabel = node('label', '', ctrl, 'other-toggle-switch info-manage-switch');
        const toggleInput = node('input', '', switchLabel);
        toggleInput.type = 'checkbox';
        toggleInput.dataset.role = 'header-tracking-toggle';
        toggleInput.dataset.lockable = 'true';
        toggleInput.setAttribute('aria-label', t('开启时间追踪', 'Enable time tracking'));
        node('span', '', switchLabel, 'other-toggle-slider info-manage-switch-slider');

        toggleInput.addEventListener('change', () => {
            const nextEnabled = !!toggleInput.checked;
            runMutation(() => saveSettings({ enabled: nextEnabled }), { quiet: true });
        });
        syncHeaderState();
    }

    let reminderSettingsUpdate = null;
    const reminderCommand = (command, values = {}) => root.BookmarkCanvasMaintenanceStore.send(command, values);
    function renderReminderSettings(parent) {
        const card = node('section', '', parent, 'info-manage-card info-reminder-settings');
        const head = node('div', '', card, 'info-manage-card-header');
        const title = node('div', '', head, 'info-manage-card-title');
        node('span', '', title, 'info-manage-card-icon is-overview').appendChild(node('i', '', null, 'fas fa-bell'));
        title.querySelector('i')?.setAttribute('aria-hidden', 'true');
        node('h2', t('清理提醒', 'Cleanup reminder'), title).id = 'info-reminder-heading';
        const form = node('form', '', card, 'info-reminder-form');
        form.setAttribute('aria-labelledby', 'info-reminder-heading');
        form.noValidate = true;
        const enableLabel = node('label', '', form, 'info-reminder-toggle');
        const enabled = node('input', '', enableLabel); enabled.type = 'checkbox'; enabled.name = 'enabled'; enabled.disabled = true;
        enableLabel.append(document.createTextNode(t('启用定期提醒', 'Enable recurring reminders')));
        const intervalLabel = node('label', t('每隔', 'Every'), form, 'info-reminder-interval');
        const months = node('input', '', intervalLabel); months.type = 'number'; months.name = 'intervalMonths'; months.min = '1'; months.max = '120'; months.step = '1'; months.required = true; months.disabled = true; months.setAttribute('aria-describedby', 'info-reminder-range');
        intervalLabel.append(document.createTextNode(t('个月', 'months')));
        node('p', t('周期范围：1–120 个月。', 'Interval: 1–120 months.'), card, 'info-manage-row-desc').id = 'info-reminder-range';
        const info = node('div', '', card, 'info-manage-kv-list');
        const rows = [];
        for (const name of [t('上次确认 / 首次开始', 'Last acknowledged / started'), t('下次提醒', 'Next reminder')]) {
            const row = node('div', '', info, 'info-manage-kv-row');
            node('span', name, row, 'info-manage-kv-label');
            rows.push(node('span', '—', row, 'info-manage-kv-value'));
        }
        node('p', t('确认提醒后更新起点；按自然月计算，日期不存在时取当月最后一天。到期当天打开画布即可提醒。', 'Intervals use calendar months from the last acknowledgement, clamped to month end. The reminder is available on the due date.'), card, 'info-manage-row-desc');
        const status = node('p', '', card, 'info-reminder-status'); status.setAttribute('role', 'status');
        let enabledDirty = false, monthsDirty = false, revision = 0, stateRevision = -1, latestState, monthTimer;
        let enabledEdit = 0, monthsEdit = 0;
        let saveQueue = Promise.resolve();
        const date = value => value ? new Date(value).toLocaleDateString(isZh() ? 'zh-CN' : 'en-US') : '';
        const update = state => {
            if (!card.isConnected || !state) return;
            if ((state.revision || 0) < stateRevision) return;
            stateRevision = state.revision || 0; latestState = state;
            revision++;
            const base = state.lastAcknowledgedAt || state.cycleStartedAt || state.initializedAt;
            rows[0].textContent = date(base) || t('旧版本未记录', 'Not recorded by previous version');
            rows[0].title = state.initializationSource === 'upgrade' && !state.lastAcknowledgedAt
                ? t('这是升级后开始记录的日期；旧的下一次提醒日期保持不变。', 'This date was recorded after upgrading; the existing due date was preserved.') : '';
            if (state.initializationSource === 'upgrade' && !state.lastAcknowledgedAt) rows[0].textContent += t('（升级后记录）', ' (recorded after upgrade)');
            rows[1].textContent = !state.enabled ? t('已关闭', 'Off') : `${date(state.nextDueAt)}${root.BookmarkCanvasMaintenanceStore.dayStart(state.nextDueAt) <= Date.now() ? t('（已到期）', ' (due)') : ''}`;
            if (!enabledDirty) enabled.checked = state.enabled;
            if (!monthsDirty) months.value = String(state.intervalMonths);
            enabled.disabled = false; months.disabled = !enabled.checked;
        };
        reminderSettingsUpdate = update;
        const savePatch = patch => {
            const edit = Object.hasOwn(patch, 'enabled') ? enabledEdit : monthsEdit;
            saveQueue = saveQueue.then(async () => {
                try {
                    const state = await reminderCommand('configure-patch', patch);
                    if (Object.hasOwn(patch, 'enabled') && edit === enabledEdit) enabledDirty = false;
                    if (Object.hasOwn(patch, 'intervalMonths') && edit === monthsEdit) monthsDirty = false;
                    update((state.revision || 0) < stateRevision ? latestState : state);
                    status.textContent = t('已自动保存。', 'Saved automatically.');
                } catch (_) { status.textContent = t('保存失败，请重新修改以重试。', 'Could not save. Change the setting to retry.'); }
            });
        };
        const saveMonths = (showError = false) => {
            clearTimeout(monthTimer);
            if (!monthsDirty) return;
            const value = months.value === '' ? NaN : Number(months.value);
            if (!Number.isInteger(value) || value < 1 || value > 120) {
                if (showError) {
                    status.textContent = t('请输入 1 至 120 的整数。', 'Enter a whole number from 1 to 120.');
                    months.setAttribute('aria-invalid', 'true');
                }
                return;
            }
            savePatch({ intervalMonths: value });
        };
        enabled.addEventListener('change', () => {
            enabledEdit++; enabledDirty = true; months.disabled = !enabled.checked;
            savePatch({ enabled: enabled.checked });
        });
        months.addEventListener('input', () => {
            monthsEdit++; monthsDirty = true; months.removeAttribute('aria-invalid'); status.textContent = '';
            clearTimeout(monthTimer); monthTimer = setTimeout(() => saveMonths(), 700);
        });
        months.addEventListener('change', () => saveMonths(true));
        months.addEventListener('blur', () => saveMonths(true));
        form.addEventListener('submit', event => { event.preventDefault(); saveMonths(true); });
        const startRevision = revision;
        reminderCommand('read').then(state => { if (startRevision === revision) update(state); }).catch(() => {
            if (card.isConnected) status.textContent = t('提醒设置加载失败，请重新打开。', 'Unable to load reminder settings. Reopen to retry.');
        });
    }

    function renderMaintenanceSection(panel) {
        panel.replaceChildren();

        // 1. Data overview card (compact Appearance-style KV rows + header inline help)
        const summaryCard = node('section', '', panel, 'info-manage-card');
        const sumHead = node('div', '', summaryCard, 'info-manage-card-header');
        const sumTitle = node('div', '', sumHead, 'info-manage-card-title');
        node('span', '', sumTitle, 'info-manage-card-icon is-overview')
            .appendChild(node('i', '', null, 'fas fa-database'));
        sumTitle.querySelector('i')?.setAttribute('aria-hidden', 'true');
        node('h2', t('数据概况', 'Data overview'), sumTitle);
        const sumHeadActions = node('div', '', sumHead, 'info-manage-card-actions');
        const sumHelpNote = createHeaderHelpButton(
            sumHeadActions,
            t('存储与账本说明', 'Storage and ledger help'),
            (note) => {
                for (const line of [
                    t('访问统计与时间追踪两本账相互独立，分别校准或清理，互不影响。', 'Visit stats and time tracking are independent ledgers; recalibrating or clearing one does not affect the other.'),
                    t('任何按钮均不会删除浏览器书签或原生历史记录；删除书签后重新添加同一网址可继续原时间累计。', 'None of these controls delete bookmarks or browser history; re-adding a deleted URL resumes its saved time totals.'),
                    t('所有统计仅保存在本机 IndexedDB 中，不进入画布备份包或 GitHub 同步。', 'All totals stay in local IndexedDB and are excluded from canvas backups and GitHub sync.')
                ]) {
                    node('p', line, note);
                }
            }
        );

        const summaryKpis = node('div', '', summaryCard, 'info-manage-kpi-strip is-3');
        for (const [labelText, valueText] of [
            [t('已统计网址', 'Recorded URLs'), String(overview.records.length)],
            [t('正在追踪', 'Active tabs'), String(overview.activeTabs)],
            [t('未收藏记录', 'Unbookmarked'), String(overview.missingCount)]
        ]) {
            const kpi = node('div', '', summaryKpis, 'info-manage-kpi');
            node('span', valueText, kpi, 'info-manage-kpi-value');
            node('span', labelText, kpi, 'info-manage-kpi-label');
        }

        const dateText = (time) => (time ? new Date(time).toLocaleString() : '—');
        const earliest = new Date();
        earliest.setDate(earliest.getDate() - 94);
        const kvList = node('div', '', summaryCard, 'info-manage-kv-list');

        const firstRow = node('div', '', kvList, 'info-manage-kv-row');
        node('span', t('首次累计', 'First recorded'), firstRow, 'info-manage-kv-label');
        const firstVal = node('span', '', firstRow, 'info-manage-kv-value');
        node('span', dateText(overview.startedAt), firstVal);
        if (overview.lastClearedAt) {
            node('span', t('曾手动清理', 'Manually cleared'), firstVal, 'info-manage-badge is-muted');
        }

        const detailRow = node('div', '', kvList, 'info-manage-kv-row');
        node('span', t('逐日明细', 'Daily detail'), detailRow, 'info-manage-kv-label');
        const detailVal = node('span', `${earliest.toLocaleDateString()} — ${new Date().toLocaleDateString()}`, detailRow, 'info-manage-kv-value');
        detailVal.title = t('近期明细保留 95 个本地日期；更早数据自动归入长期累计底数。', 'Daily detail covers 95 local dates; older data rolls into lifetime totals.');

        summaryCard.append(sumHelpNote);

        // 2. Visit calibration & reset card
        const visitCard = node('section', '', panel, 'info-manage-card');
        const visitHead = node('div', '', visitCard, 'info-manage-card-header');
        const visitTitle = node('div', '', visitHead, 'info-manage-card-title');
        node('span', '', visitTitle, 'info-manage-card-icon is-visits')
            .appendChild(node('i', '', null, 'fas fa-history'));
        visitTitle.querySelector('i')?.setAttribute('aria-hidden', 'true');
        node('h2', t('访问记录 · 校准与重置', 'Visit records · Reconcile & reset'), visitTitle);
        const visitHeadActions = node('div', '', visitHead, 'info-manage-card-actions');
        const visitHelpNote = createHeaderHelpButton(
            visitHeadActions,
            t('访问记录用途说明', 'Where visit records are used'),
            (note) => {
                node('p', t('访问记录用于：', 'Visit records are used in:'), note, 'info-manage-help-title');
                const ul = node('ul', '', note);
                for (const entry of [
                    t('信息大图、书签和文件夹右键信息：最近访问、访问次数。', 'Information view and bookmark/folder context menu: last visit and visit count.'),
                    t('搜索书签模式：网格与表格展示、最近访问和访问次数筛选及排序。', 'Bookmark search: grid and table display, last-visit and visit-count filters and sorting.'),
                    t('搜索导出与排行：支持附带访问指标，并可在综合排行按访问次数排序。', 'Search export & rankings: optional visit metrics in exports and visit sorting in leaderboard.')
                ]) {
                    node('li', entry, ul);
                }
            }
        );

        const visitRows = node('div', '', visitCard, 'info-manage-action-list');

        const recalRow = node('div', '', visitRows, 'info-manage-action-row');
        const recalInfo = node('div', '', recalRow, 'info-manage-row-info');
        node('div', t('重新校准访问统计', 'Recalibrate visits'), recalInfo, 'info-manage-row-title');
        node('div', t('基于浏览器本地历史重新对账修复统计，不影响时间追踪。', 'Reconcile counts with browser history; time tracking is unaffected.'), recalInfo, 'info-manage-row-desc');
        const recalCtrl = node('div', '', recalRow, 'info-manage-row-control');
        const recalBtn = button('', recalCtrl, () => runMutation(() => root.HistoryStatsService.performIncrementalDeltaSync()), 'info-manage-btn is-primary');
        recalBtn.dataset.lockable = 'true';
        node('i', '', recalBtn, 'fas fa-sync-alt').setAttribute('aria-hidden', 'true');
        node('span', t('重新校准', 'Recalibrate'), recalBtn);

        const resetRow = node('div', '', visitRows, 'info-manage-action-row');
        const resetInfo = node('div', '', resetRow, 'info-manage-row-info');
        node('div', t('清空并从现在重计', 'Reset visits from now'), resetInfo, 'info-manage-row-title');
        node('div', t('清零访问次数与最近访问并设时间边界，旧历史不再回填。', 'Clear extension visit counts and set a floor so older history is not re-imported.'), resetInfo, 'info-manage-row-desc');
        const resetCtrl = node('div', '', resetRow, 'info-manage-row-control');
        const resetVisitBtn = button('', resetCtrl, async () => {
            if (await confirmAction(t('仅清除扩展的访问次数与最近访问；从现在重新累计，旧浏览历史不回填。时间追踪不受影响。', 'Clear extension visit counts and last visit times. Earlier browser history will not be reimported. Time tracking is unaffected.'))) {
                runMutation(() => root.HistoryStatsService.resetVisitStats());
            }
        }, 'info-manage-btn is-danger');
        resetVisitBtn.dataset.lockable = 'true';
        node('i', '', resetVisitBtn, 'fas fa-redo-alt').setAttribute('aria-hidden', 'true');
        node('span', t('清空重置', 'Reset'), resetVisitBtn);

        visitCard.append(visitHelpNote);

        // 3. Time tracking · Clear card
        const timeCard = node('section', '', panel, 'info-manage-card');
        const timeHead = node('div', '', timeCard, 'info-manage-card-header');
        const timeTitle = node('div', '', timeHead, 'info-manage-card-title');
        node('span', '', timeTitle, 'info-manage-card-icon is-time')
            .appendChild(node('i', '', null, 'fas fa-broom'));
        timeTitle.querySelector('i')?.setAttribute('aria-hidden', 'true');
        node('h2', t('时间追踪 · 清理', 'Time tracking · Clear'), timeTitle);
        const timeHeadActions = node('div', '', timeHead, 'info-manage-card-actions');
        const timeHelpNote = createHeaderHelpButton(
            timeHeadActions,
            t('时间追踪用途说明', 'Where time tracking is used'),
            (note) => {
                node('p', t('时间追踪用于：', 'Time tracking is used in:'), note, 'info-manage-help-title');
                const ul = node('ul', '', note);
                for (const entry of [
                    t('信息大图、书签和文件夹右键信息：综合时长、唤醒次数与最近活跃。', 'Information view and bookmark/folder context menu: composite time, wakes, and last activity.'),
                    t('搜索书签模式：网格与表格展示、综合时长和唤醒次数筛选及排序。', 'Bookmark search: grid and table display, composite-time and wake filters and sorting.'),
                    t('搜索导出与排行：支持附带综合时长与唤醒次数；时间追踪仅按活跃事件累计。', 'Search export & rankings: optional time/wake metrics in exports; totals accumulate from live events.')
                ]) {
                    node('li', entry, ul);
                }
            }
        );

        const timeRows = node('div', '', timeCard, 'info-manage-action-list');

        const rangeClearRow = node('div', '', timeRows, 'info-manage-action-row');
        const rangeClearInfo = node('div', '', rangeClearRow, 'info-manage-row-info');
        node('div', t('按范围清除追踪数据', 'Clear by time range'), rangeClearInfo, 'info-manage-row-title');
        node('div', t('清除所选时间段内的时长、唤醒次数与最近活跃，不影响访问统计。', 'Clear durations, wakes and last activity in this range; visits are unaffected.'), rangeClearInfo, 'info-manage-row-desc');
        const rangeCtrl = node('div', '', rangeClearRow, 'info-manage-row-control');
        const range = node('select', '', rangeCtrl, 'info-manage-select');
        range.setAttribute('aria-label', t('清理范围', 'Cleanup range'));
        range.dataset.lockable = 'true';
        for (const [value, text] of [
            ['1', t('今天', 'Today')],
            ['7', t('近7天', 'Last 7 days')],
            ['30', t('近30天', 'Last 30 days')],
            ['all', t('全部（含累计底数）', 'All, including lifetime totals')]
        ]) {
            const opt = node('option', text, range);
            opt.value = value;
        }
        const clearTimeBtn = button('', rangeCtrl, async () => {
            const end = new Date();
            const start = new Date(end.getFullYear(), end.getMonth(), end.getDate());
            start.setDate(start.getDate() - (Number(range.value) - 1 || 0));
            const localDay = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS;
            const scope = range.value === 'all' ? { clearAll: true } : { startDayNum: localDay(start), endDayNum: localDay(end) + 1 };
            const label = scope.clearAll ? t('全部时间追踪记录', 'All time tracking records') : `${start.toLocaleString()} — ${end.toLocaleString()}`;
            if (await confirmAction(`${label}\n${t('同时清除所选范围的时长、唤醒与最近活跃信息。访问统计不受影响。', 'Clear time, wakes and last activity in this range. Visits are unaffected.')}`)) {
                runMutation(() => client().command({ command: 'clear', range: scope, operationId: crypto.randomUUID() }));
            }
        }, 'info-manage-btn is-danger');
        clearTimeBtn.dataset.lockable = 'true';
        node('i', '', clearTimeBtn, 'fas fa-trash-alt').setAttribute('aria-hidden', 'true');
        node('span', t('清除数据', 'Clear'), clearTimeBtn);

        const unbookmarkedRow = node('div', '', timeRows, 'info-manage-action-row');
        unbookmarkedRow.dataset.reminderTarget = 'unbookmarked';
        unbookmarkedRow.tabIndex = -1;
        const unbookmarkedInfo = node('div', '', unbookmarkedRow, 'info-manage-row-info');
        node('div', t('清理未收藏书签的追踪数据', 'Clear unbookmarked tracking'), unbookmarkedInfo, 'info-manage-row-title');
        node('div', t('删除书签不会自动清零时间记录（方便重新收藏后接续累计）。点击后将核对永久与临时栏目，仅移除已不在任何书签中的孤立记录。', 'Deleting a bookmark does not auto-clear its time data (so re-adding resumes totals). Click to check permanent and temporary bookmarks and remove orphaned URLs.'), unbookmarkedInfo, 'info-manage-row-desc');
        const unbookmarkedCtrl = node('div', '', unbookmarkedRow, 'info-manage-row-control');
        const clearUnbookmarkedBtn = button('', unbookmarkedCtrl, async () => {
            if (await confirmAction(t('复核永久与临时书签后，仅清理已无任何引用的网址。', 'Recheck permanent and temporary bookmarks, then clear URLs with no remaining references.'))) {
                runMutation(() => client().command({ command: 'clear', unbookmarked: true, operationId: crypto.randomUUID() }));
            }
        }, 'info-manage-btn is-secondary');
        clearUnbookmarkedBtn.dataset.lockable = 'true';
        node('i', '', clearUnbookmarkedBtn, 'fas fa-eraser').setAttribute('aria-hidden', 'true');
        node('span', t('清理未收藏', 'Clean orphaned'), clearUnbookmarkedBtn);

        timeCard.append(timeHelpNote);
        renderReminderSettings(panel);
    }

    async function refreshContent(options = {}) {
        if (!dialog || !overview) return;
        const ranking = dialog.querySelector('[data-section="ranking"] .info-manage-section-body');
        if (ranking) await renderRankingSection(ranking, options);
        if (!options.liveOnly) {
            const settingsPanel = ranking?.querySelector('[data-role="tracking-settings"]');
            const maintenance = dialog.querySelector('[data-section="maintenance"] .info-manage-section-body');
            if (settingsPanel) renderSettingsSection(settingsPanel);
            if (maintenance) renderMaintenanceSection(maintenance);
        }
    }

    async function renderShell() {
        dialog.replaceChildren();

        // Top Header with right-of-title Ecosystem Origin Info Button (Appearance-aligned)
        const header = node('header', '', dialog, 'info-manage-header');
        const titleWrap = node('div', '', header, 'info-manage-title-wrap');
        const titleEl = node('h1', t('记录与追踪', 'Records & Tracking'), titleWrap);
        titleEl.id = 'info-manage-title';

        const originBtn = button('', titleWrap, null, 'info-manage-origin-btn');
        originBtn.title = t('生态功能来源说明（书签记录与推荐）', 'Ecosystem origin (Bookmark Record and Recommend)');
        originBtn.setAttribute('aria-label', originBtn.title);
        originBtn.setAttribute('aria-controls', 'info-manage-origin-banner');
        originBtn.setAttribute('aria-expanded', String(originOpen));
        originBtn.classList.toggle('is-open', originOpen);
        node('i', '', originBtn, 'fas fa-info-circle').setAttribute('aria-hidden', 'true');

        const headerActions = node('div', '', header, 'info-manage-header-actions');

        const toggleAllBtn = button('', headerActions, null, 'info-manage-tool-btn');
        const toggleAllIcon = node('i', '', toggleAllBtn, 'fas fa-chevron-down');
        toggleAllIcon.setAttribute('aria-hidden', 'true');
        node('span', t('全部', 'All'), toggleAllBtn);

        const refreshBtn = button('', headerActions, async () => {
            if (busy) return;
            try {
                await readOverview();
                await refreshContent();
                syncHeaderState();
                setStatus(t('已刷新', 'Refreshed'));
            } catch (err) {
                setStatus(err.message, true);
            }
        }, 'info-manage-tool-btn');
        refreshBtn.title = t('刷新实时统计', 'Refresh statistics');
        refreshBtn.setAttribute('aria-label', refreshBtn.title);
        node('i', '', refreshBtn, 'fas fa-sync-alt').setAttribute('aria-hidden', 'true');
        node('span', t('刷新', 'Refresh'), refreshBtn);

        const closeBtn = button('', headerActions, () => dialog.close(), 'info-manage-close-btn');
        closeBtn.setAttribute('aria-label', t('关闭', 'Close'));
        closeBtn.title = t('关闭', 'Close');
        node('i', '', closeBtn, 'fas fa-times').setAttribute('aria-hidden', 'true');

        // Ecosystem Origin Banner (toggled by the "说明" button beside title)
        const originBanner = node('div', '', dialog, 'info-manage-origin-banner');
        originBanner.id = 'info-manage-origin-banner';
        originBanner.hidden = !originOpen;
        node('p', t(
            '「记录与追踪」参考并移植自同系列开源生态项目「书签记录与推荐（Bookmark Record and Recommend）」的「书签记录」与「时间追踪（时间捕捉）」功能：',
            'Records & Tracking is adapted from our open-source ecosystem project "Bookmark Record and Recommend" (Bookmark Records & Time Tracking):'
        ), originBanner, 'info-manage-origin-lead');
        const originList = node('ul', '', originBanner, 'info-manage-origin-points');
        for (const pt of [
            t('书签记录：本地浏览历史对账校准、访问次数与最近访问统计。', 'Bookmark records: local visit reconciliation, visit counts, and last-visit stats.'),
            t('时间追踪（时间捕捉）：活跃/静止/可见/后台四态权重计时、唤醒次数、正在追踪与综合排行。', 'Time tracking: weighted active/idle/visible/background states, wakes, live sessions, and leaderboard.'),
            t('画布轻量化适配：保留本机 IndexedDB 统计，不启用常驻全网监听与推荐打分。', 'Canvas adaptation: uses local IndexedDB ledgers without persistent global history listeners or scoring.')
        ]) {
            node('li', pt, originList);
        }
        const originLinks = node('div', '', originBanner, 'info-manage-origin-links');
        const ecoLink = node('a', '', originLinks, 'info-manage-origin-link');
        ecoLink.href = ECO_REPO_URL;
        ecoLink.target = '_blank';
        ecoLink.rel = 'noopener noreferrer';
        node('i', '', ecoLink, 'fab fa-github').setAttribute('aria-hidden', 'true');
        node('span', t('书签记录与推荐 · GitHub 仓库', 'Bookmark Record and Recommend · GitHub'), ecoLink);

        originBtn.addEventListener('click', () => {
            originOpen = !originOpen;
            originBanner.hidden = !originOpen;
            originBtn.classList.toggle('is-open', originOpen);
            originBtn.setAttribute('aria-expanded', String(originOpen));
        });

        // One scrollable page, with independently collapsible sections like Appearance.
        const body = node('div', '', dialog, 'info-manage-body');
        const sections = [];
        for (const [id, icon, colorClass, label, badge] of [
            ['ranking', 'fa-chart-line', 'is-ranking', t('追踪与排行', 'Tracking & Ranking'), t('开关、实时与排行', 'Toggle, Live & Leaderboard')],
            ['maintenance', 'fa-tools', 'is-maintenance', t('校准与清理', 'Calibrate & Clear'), t('概况、校准与清理', 'Overview, Sync & Clear')]
        ]) {
            const section = node('details', '', body, 'info-manage-section');
            section.dataset.section = id;
            section.open = sectionOpen[id];
            const summary = node('summary', '', section);
            const left = node('span', '', summary, 'info-manage-section-header-left');
            const iconBox = node('span', '', left, `info-manage-section-icon ${colorClass}`);
            node('i', '', iconBox, `fas ${icon}`).setAttribute('aria-hidden', 'true');
            node('span', label, left, 'info-manage-section-title');
            node('span', badge, left, 'info-manage-section-badge');
            const right = node('span', '', summary, 'info-manage-section-header-right');
            node('i', '', right, 'fas fa-chevron-down info-manage-section-chevron').setAttribute('aria-hidden', 'true');
            node('div', '', section, 'info-manage-section-body');
            sections.push(section);
        }

        const syncToggleAllBtnState = () => {
            const anyOpen = sections.some((sec) => sec.open);
            toggleAllIcon.className = anyOpen ? 'fas fa-chevron-up' : 'fas fa-chevron-down';
            toggleAllBtn.setAttribute('aria-expanded', String(anyOpen));
            toggleAllBtn.title = anyOpen ? t('点击收起全部', 'Click to collapse all') : t('点击展开全部', 'Click to expand all');
        };
        syncToggleAllBtnState();

        for (const section of sections) {
            const id = section.dataset.section;
            section.addEventListener('toggle', () => {
                if (!dialog.contains(section)) return;
                const changed = sectionOpen[id] !== section.open;
                sectionOpen[id] = section.open;
                if (changed) saveSectionOpen({ [id]: section.open });
                if (!section.open && id === 'ranking') { exportMenuTarget = null; renderExportPopover(); }
                syncToggleAllBtnState();
            });
        }

        toggleAllBtn.addEventListener('click', () => {
            const anyOpen = sections.some((sec) => sec.open);
            const targetOpen = !anyOpen;
            for (const sec of sections) {
                sectionOpen[sec.dataset.section] = targetOpen;
                sec.open = targetOpen;
            }
            saveSectionOpen({ ranking: targetOpen, maintenance: targetOpen });
            if (!targetOpen) { exportMenuTarget = null; renderExportPopover(); }
            syncToggleAllBtnState();
        });

        // Footer Status Bar (hidden when empty so collapsed sections have no phantom bottom gap)
        const status = node('p', '', dialog, 'info-manage-status');
        status.dataset.role = 'info-manage-status';
        status.setAttribute('role', 'status');
        status.hidden = true;

        syncHeaderState();
        await refreshContent();
    }

    function startLiveRefresh() {
        stopLiveRefresh();
        liveTimer = root.setInterval(async () => {
            if (!dialog?.open || busy || liveRefreshing || !dialog.querySelector('[data-section="ranking"]')?.open || document.visibilityState === 'hidden' || exportMenuTarget) return;
            liveRefreshing = true;
            try {
                await readOverview();
                if (!dialog?.open || busy || !dialog.querySelector('[data-section="ranking"]')?.open) return;
                syncHeaderState();
                const panel = dialog.querySelector('[data-section="ranking"] .info-manage-section-body');
                if (panel) await renderRankingSection(panel, { liveOnly: true });
            } catch (_) { }
            finally { liveRefreshing = false; }
        }, 3000);
    }

    function stopLiveRefresh() {
        if (liveTimer) {
            root.clearInterval(liveTimer);
            liveTimer = null;
        }
    }

    async function open(options = {}) {
        Object.assign(sectionOpen, readSectionOpen() || {});
        if (options.section === 'maintenance') sectionOpen.maintenance = true;
        if (!dialog) {
            dialog = node('dialog', '', document.body, 'canvas-info-manage');
            dialog.id = 'canvasInfoManageModal';
            dialog.setAttribute('closedby', 'any');
            dialog.setAttribute('aria-labelledby', 'info-manage-title');
            attachDialogLightDismissFallback(dialog);
            dialog.addEventListener('close', () => {
                stopLiveRefresh();
                if (statusTimer) {
                    root.clearTimeout(statusTimer);
                    statusTimer = null;
                }
                exportMenuTarget = null;
            });
        }
        cachedCatalog = null;
        exportMenuTarget = null;
        originOpen = false;
        dialog.replaceChildren();
        const head = node('header', '', dialog, 'info-manage-header');
        node('h1', t('记录与追踪', 'Records & Tracking'), head).id = 'info-manage-title';
        const closeLoading = button('', head, () => dialog.close(), 'info-manage-close-btn');
        closeLoading.setAttribute('aria-label', t('关闭', 'Close'));
        node('i', '', closeLoading, 'fas fa-times').setAttribute('aria-hidden', 'true');
        const loading = node('p', t('加载中…', 'Loading…'), dialog, 'info-manage-empty');
        if (!dialog.open) dialog.showModal();
        try {
            await Promise.all([
                readOverview(),
                loadBookmarkCatalog()
            ]);
            await renderShell();
            startLiveRefresh();
            if (options.target === 'unbookmarked') {
                const target = dialog.querySelector('[data-reminder-target="unbookmarked"]');
                target?.scrollIntoView?.({ block: 'center', behavior: 'instant' });
                target?.focus?.({ preventScroll: true });
            }
            return true;
        } catch (error) {
            loading.textContent = error.message;
            return false;
        }
    }

    function languageChanged() {
        const label = document.getElementById('settingsInfoManageText');
        if (label) label.textContent = t('记录与追踪', 'Records & Tracking');
        if (dialog?.open && overview && !busy) {
            cachedCatalog = null;
            renderShell();
        }
    }

    api()?.storage?.onChanged?.addListener((changes, area) => {
        if (area !== 'local' || !overview) return;
        const reminder = changes.bcs_maintenance_reminder_v1;
        if (reminder?.newValue) reminderSettingsUpdate?.(reminder.newValue);
        const preferences = changes.bcs_time_tracking_settings;
        if (!preferences) return;
        if (preferences) overview.settings = preferences.newValue || { enabled: true, metricMode: 'composite' };
        if (!dialog?.open || busy) return;
        syncHeaderState();
        const settingsPanel = dialog.querySelector('[data-role="tracking-settings"]');
        if (settingsPanel) renderSettingsSection(settingsPanel);
    });

    root.addEventListener('bcs:language-changed', languageChanged);
    root.addEventListener('storage', event => {
        if (event.key !== SECTION_OPEN_KEY && event.key !== null) return;
        const saved = readSectionOpen();
        if (!saved) return;
        Object.assign(sectionOpen, saved);
        if (!dialog?.open) return;
        for (const section of dialog.querySelectorAll('details.info-manage-section')) {
            section.open = sectionOpen[section.dataset.section];
        }
    });
    document.addEventListener('DOMContentLoaded', languageChanged);
    root.CanvasInfoManage = { open };
})(window);

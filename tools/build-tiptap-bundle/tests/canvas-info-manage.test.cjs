const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');
const { createLockManager } = require('./helpers/mock-lock-manager.cjs');

const historyRoot = path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html');
const canonicalSrc = fs.readFileSync(path.join(historyRoot, 'tracking/canonical_url.js'), 'utf8');
const clientSrc = fs.readFileSync(path.join(historyRoot, 'tracking/time_tracking_client.js'), 'utf8');
const manageSrc = fs.readFileSync(path.join(historyRoot, 'canvas_info_manage.js'), 'utf8');

test('Info & Tracking modal renders origin banner, live sessions, multi-mode rankings, exports, and collapsible unified sections', async () => {
  const dom = new JSDOM('<!doctype html><body><span id="settingsInfoManageText"></span></body>', {
    url: pathToFileURL(path.join(historyRoot, 'history.html')).href,
    runScripts: 'outside-only',
    pretendToBeVisual: true
  });
  const { window } = dom;
  const localValues = new Map();
  Object.defineProperty(window, 'localStorage', { value: {
    getItem: key => localValues.has(key) ? localValues.get(key) : null,
    setItem: (key, value) => localValues.set(key, String(value)),
    removeItem: key => localValues.delete(key)
  } });
  // Polyfill <dialog>.showModal / close for JSDOM
  window.HTMLDialogElement.prototype.showModal ||= function () { this.open = true; this.setAttribute('open', ''); };
  window.HTMLDialogElement.prototype.close ||= function (val = '') {
    if (val !== undefined) this.returnValue = val;
    this.open = false;
    this.removeAttribute('open');
    this.dispatchEvent(new window.Event('close'));
  };

  const now = +new Date(2026, 11, 8, 12, 0, 0);
  const today = Date.UTC(2026, 11, 8) / 86400000;
  const storage = {
    bcs_time_tracking_settings: { enabled: true, metricMode: 'composite' },
    bcs_time_tracking_blocked: { domains: [], folders: [], bookmarks: [] }
  };
  let backgroundUnsupported = false;
  let legacyOverview = false, sessionReads = 0, legacyJournal = null;
  let reminderState = { enabled: true, intervalMonths: 6, initializedAt: now - 86400000, lastAcknowledgedAt: null, nextDueAt: now + 86400000 };
  const downloads = [];
  let tick;
  window.setInterval = callback => { tick = callback; return 1; };
  window.clearInterval = () => {};
  const storageListeners = [];
  let overviewCalls = 0, summarizeCalls = 0;
  let waitForOverview = null;
  const activatedTabs = [];
  let createdTempCard = null;
  let openSourceOpened = 0;

  window.currentLang = 'zh_CN';
  window.crypto = globalThis.crypto;
  window.structuredClone = globalThis.structuredClone;
  window.Intl = globalThis.Intl;
  window.downloadSearchExportTextFile = async (content, filename, mimeType) => {
    downloads.push({ content, filename, mimeType });
    return true;
  };
  window.copySearchExportText = async () => true;
  window.CanvasModule = {
    openOpenSource: () => { openSourceOpened++; },
    createEmptyTempSection: (x, y, opts) => { createdTempCard = { x, y, opts, items: [] }; return 'sec-1'; },
    temp: {
      getSection: () => createdTempCard,
      insertFromPayload: (_id, items) => { createdTempCard.items = items; }
    },
    renderTempSection: () => {},
    saveCanvasState: () => {}
  };
  window.HistoryStatsService = {
    isCacheReady: () => true,
    ensureMemoryLoaded: async () => {},
    getCachedMetrics: () => ({
      urlMap: new Map([
        ['github.com/a', { visitCount: 25, lastVisitTime: now - 1000, domain: 'github.com', title: 'Alpha Repo' }],
        ['docs.example/b', { visitCount: 4, lastVisitTime: now - 5000, domain: 'docs.example', title: 'Beta Docs' }]
      ])
    }),
    performIncrementalDeltaSync: async () => {},
    resetVisitStats: async () => now
  };
  window.chrome = {
    bookmarks: {
      getTree: async () => [{
        id: '0',
        children: [{
          id: '10',
          title: '研发目录',
          children: [
            { id: '11', title: 'Alpha Repo', url: 'https://github.com/a' },
            { id: '12', title: 'Beta Docs', url: 'https://docs.example/b' }
          ]
        }]
      }]
    },
    storage: {
      onChanged: { addListener: fn => storageListeners.push(fn) },
      session: { get: async k => { sessionReads++; return { [k]: structuredClone(legacyJournal) }; } },
      local: {
        get: async (k) => (typeof k === 'string' ? { [k]: storage[k] } : storage),
        set: async (obj) => { Object.assign(storage, structuredClone(obj)); }
      }
    },
    tabs: {
      update: (id, info) => { activatedTabs.push({ id, info }); },
      create: () => {}
    },
    windows: {
      update: () => {}
    },
    runtime: {
      sendMessage: async (msg) => {
        if (msg.action === 'bcs-maintenance-reminder' && backgroundUnsupported) return { success: false, error: 'Unsupported action' };
        if (msg.action === 'bcs-maintenance-reminder') {
          if (msg.command === 'configure' || msg.command === 'configure-patch') {
            reminderState = { ...reminderState, ...(msg.enabled === undefined ? {} : { enabled: msg.enabled }), ...(msg.intervalMonths === undefined ? {} : { intervalMonths: msg.intervalMonths }) };
            reminderState.nextDueAt = reminderState.enabled ? now + 86400000 : null;
          }
          return { success: true, state: structuredClone(reminderState) };
        }
        if (msg.command === 'settings-update') Object.assign(storage.bcs_time_tracking_settings, msg.update);
        if (msg.command === 'overview' || msg.command === 'read') {
          overviewCalls++;
          if (waitForOverview) await waitForOverview;
          const result = {
            success: true,
            revision: 1,
            overviewToken: 'snapshot-1',
            now,
            settings: structuredClone(storage.bcs_time_tracking_settings),
            blocked: structuredClone(storage.bcs_time_tracking_blocked),
            startedAt: now - 86400000,
            lastClearedAt: 0,
            activeTabs: 2,
            missingCount: 0,
            referencesReady: true,
            records: [
              { canonicalUrl: 'github.com/a', archive: [0, 0, 0, 0], recentDays: { [today]: [7200000, 5400000, 6, now] }, updatedAt: now },
              { canonicalUrl: 'docs.example/b', archive: [0, 0, 0, 0], recentDays: { [today]: [300000, 240000, 2, now] }, updatedAt: now }
            ],
            pending: {},
            activeSessions: [{
              canonicalUrl: 'github.com/a',
              state: 'ACTIVE',
              startedAt: now - 60000,
              stateSince: now - 60000,
              admitted: true,
              provisional: {},
              tabs: [{ id: 77, windowId: 1, active: true }, { id: 78, windowId: 1, active: false }]
            }]
          };
          if (legacyOverview) delete result.activeSessions;
          if (msg.overviewToken === result.overviewToken) result.records = null;
          return result;
        }
        return { success: true, revision: 2 };
      }
    }
  };

  const ctx = dom.getInternalVMContext();
  ctx.globalThis = window;
  vm.runInContext(canonicalSrc, ctx);
  vm.runInContext(clientSrc, ctx);
  vm.runInContext(fs.readFileSync(path.join(historyRoot, 'favicon_cache.js'), 'utf8'), ctx);
  window.getFaviconUrl = () => 'data:image/svg+xml,%3Csvg/%3E';
  Object.defineProperty(window.navigator, 'locks', { value: createLockManager() });
  vm.runInContext(fs.readFileSync(path.join(historyRoot, 'maintenance_reminder_store.js'), 'utf8'), ctx);
  // Dynamic import() inside VM needs importModuleDynamically; pre-seed core module import via Function override if needed
  const coreModule = await import(pathToFileURL(path.join(historyRoot, 'tracking/time_tracking_core.js')).href);
  const patchedManage = manageSrc.replace("import('./tracking/time_tracking_core.js')", 'Promise.resolve(window.__testTrackingCore)');
  window.__testTrackingCore = { ...coreModule, summarize(...args) { if (args[0]) summarizeCalls++; return coreModule.summarize(...args); } };
  vm.runInContext(patchedManage, ctx);

  try {
    await window.CanvasInfoManage.open();
    const modal = window.document.getElementById('canvasInfoManageModal');
    assert.ok(modal.open, 'modal opens');

    // Both sections default to collapsed, and the empty status bar stays hidden (no phantom bottom gap).
    let rankingSectionInit = modal.querySelector('[data-section="ranking"]');
    let maintenanceSectionInit = modal.querySelector('[data-section="maintenance"]');
    assert.equal(rankingSectionInit.open, false, 'ranking starts collapsed by default');
    assert.equal(maintenanceSectionInit.open, false, 'maintenance starts collapsed by default');
    const statusBar = modal.querySelector('[data-role="info-manage-status"]');
    assert.equal(statusBar.hidden, true, 'empty status bar is hidden');

    // Header "说明" button toggles the ecosystem origin banner referencing Bookmark Record and Recommend.
    const originBtn = modal.querySelector('.info-manage-origin-btn');
    const originBanner = modal.querySelector('#info-manage-origin-banner');
    assert.ok(originBanner && originBanner.hidden, 'origin banner starts hidden');
    assert.equal(originBtn.getAttribute('aria-expanded'), 'false');
    originBtn.click();
    assert.equal(originBanner.hidden, false, 'origin banner opens on click');
    assert.equal(originBtn.getAttribute('aria-expanded'), 'true');
    assert.match(originBanner.textContent, /书签记录与推荐/);
    assert.match(originBanner.textContent, /时间追踪/);
    assert.equal(originBanner.querySelector('a').href, 'https://github.com/Browser-bookmark-hub/Bookmark-Record-Recommend');
    originBtn.click();
    assert.equal(originBanner.hidden, true, 'origin banner closes on second click');

    // Header "全部" button expands and collapses both sections like Appearance.
    const toggleAllBtn = [...modal.querySelectorAll('.info-manage-tool-btn')].find(b => b.textContent.includes('全部'));
    assert.ok(toggleAllBtn, 'header toggle-all button exists');
    toggleAllBtn.click();
    assert.equal(rankingSectionInit.open, true);
    assert.equal(maintenanceSectionInit.open, true);
    toggleAllBtn.click();
    assert.equal(rankingSectionInit.open, false);
    assert.equal(maintenanceSectionInit.open, false);

    const foldKey = 'bcs_info_manage_section_open_v1';
    rankingSectionInit.querySelector('summary').click();
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(JSON.parse(window.localStorage.getItem(foldKey)), { ranking: true, maintenance: false });
    modal.close();
    await window.CanvasInfoManage.open();
    rankingSectionInit = modal.querySelector('[data-section="ranking"]');
    maintenanceSectionInit = modal.querySelector('[data-section="maintenance"]');
    assert.equal(rankingSectionInit.open, true, 'ranking is restored when reopening');
    assert.equal(maintenanceSectionInit.open, false, 'sections are remembered independently');

    window.localStorage.setItem(foldKey, JSON.stringify({ ranking: false, maintenance: true }));
    window.dispatchEvent(new window.StorageEvent('storage', { key: foldKey, newValue: window.localStorage.getItem(foldKey) }));
    assert.equal(rankingSectionInit.open, false, 'another window can collapse ranking');
    assert.equal(maintenanceSectionInit.open, true, 'another window can expand maintenance');
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(JSON.parse(window.localStorage.getItem(foldKey)), { ranking: false, maintenance: true }, 'synchronization does not rewrite the saved state');
    maintenanceSectionInit.querySelector('summary').click();
    await new Promise(r => setTimeout(r, 20));
    await window.CanvasInfoManage.open({ section: 'maintenance', target: 'unbookmarked' });
    assert.equal(modal.querySelector('[data-section="maintenance"]').open, true, 'reminder still opens maintenance');
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(JSON.parse(window.localStorage.getItem(foldKey)), { ranking: false, maintenance: false }, 'reminder navigation does not change the saved preference');
    await window.CanvasInfoManage.open();
    rankingSectionInit = modal.querySelector('[data-section="ranking"]');
    maintenanceSectionInit = modal.querySelector('[data-section="maintenance"]');
    assert.equal(maintenanceSectionInit.open, false, 'normal reopening restores the preference after reminder navigation');

    // Maintenance cards use structured rows, clear buttons, and inline header help toggles (no dangling ? circles).
    assert.equal(modal.querySelector('.info-manage-help-btn'), null, 'legacy standalone ? button removed');
    const helpButtons = [...maintenanceSectionInit.querySelectorAll('.info-manage-card-help-btn')];
    assert.equal(helpButtons.length, 3, 'each maintenance card has a clean header help button');
    const firstNote = maintenanceSectionInit.querySelector('.info-manage-help-note');
    assert.equal(firstNote.hidden, true);
    helpButtons[0].click();
    assert.equal(firstNote.hidden, false);
    helpButtons[0].click();
    assert.equal(firstNote.hidden, true);
    assert.ok([...maintenanceSectionInit.querySelectorAll('.info-manage-btn')].some(b => b.textContent.includes('重新校准')));
    assert.ok([...maintenanceSectionInit.querySelectorAll('.info-manage-btn')].some(b => b.textContent.includes('清空重置')));
    assert.ok([...maintenanceSectionInit.querySelectorAll('.info-manage-btn')].some(b => b.textContent.includes('清除数据')));
    assert.ok([...maintenanceSectionInit.querySelectorAll('.info-manage-btn')].some(b => b.textContent.includes('清理未收藏')));

    // Expand ranking section for live session & leaderboard assertions.
    rankingSectionInit.open = true;
    rankingSectionInit.dispatchEvent(new window.Event('toggle'));

    // 2. Currently Tracking live table & click-to-switch-tab
    const liveRow = modal.querySelector('.info-manage-live-row');
    assert.ok(liveRow);
    assert.match(liveRow.textContent, /Alpha Repo/);
    assert.match(liveRow.textContent, /×2/);
    const liveIcon = liveRow.querySelector('img.info-manage-favicon');
    assert.ok(liveIcon, 'uncached tracking icons keep an image binding for asynchronous updates');
    const resolvedIcon = 'data:image/png;base64,dGVzdA==';
    vm.runInContext('FaviconCache.memoryCache.set("github.com", "data:image/png;base64,dGVzdA=="); updateFaviconImages("https://github.com/a", "data:image/png;base64,dGVzdA==")', ctx);
    assert.equal(liveIcon.getAttribute('src'), resolvedIcon, 'asynchronously resolved icon reaches tracking UI');
    liveRow.click();
    assert.equal(activatedTabs[0].id, 77);
    assert.equal(sessionReads, 0, 'modern background does not read the compatibility journal');

    legacyOverview = true;
    legacyJournal = { sessions: { 'github.com/a': { state: 'VISIBLE', stateSince: now - 10000, anchor: now - 10000,
      startedAt: now - 10000, admitted: true, provisional: {} } }, pending: {},
      tabs: { 77: { id: 77, windowId: 1, active: true, canonicalUrl: 'github.com/a' } } };
    await tick();
    assert.match(modal.querySelector('.info-manage-live-row').textContent, /Alpha Repo/, 'old background renders journal sessions');
    assert.match(modal.querySelector('.info-manage-live-row').textContent, /可见/);
    legacyJournal = null;
    await tick();
    assert.match(modal.querySelector('[data-role="live-tbody"]').textContent, /后台版本无法提供追踪明细/, 'unavailable legacy journal is not reported as no tracking');
    legacyOverview = false;
    await tick();

    const initialItem = modal.querySelector('.info-ranking-item');
    const beforeSummary = summarizeCalls;
    await tick();
    assert.equal(modal.querySelector('.info-ranking-item'), initialItem, 'unchanged visible ranking retains DOM/focus');
    assert.equal(summarizeCalls - beforeSummary, 1, 'only the live URL is summarized; saved history uses its cached summary');
    let unblock;
    waitForOverview = new Promise(resolve => { unblock = resolve; });
    const firstTick = tick();
    const requests = overviewCalls;
    await tick();
    assert.equal(overviewCalls, requests, 'slow refresh never overlaps with the next tick');
    unblock(); await firstTick; waitForOverview = null;

    // 3. Leaderboard modes (Bookmark -> Folder -> Domain & Visits metric)
    const rankItems = () => [...modal.querySelectorAll('.info-ranking-item .info-ranking-title')].map(el => el.textContent);
    assert.deepEqual(rankItems(), ['Alpha Repo', 'Beta Docs']);
    modal.querySelector('[data-entity="folder"]').click();
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(rankItems(), ['研发目录']);
    modal.querySelector('[data-entity="domain"]').click();
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(rankItems(), ['github.com', 'docs.example']);
    modal.querySelector('[data-entity="bookmark"]').click();
    await new Promise(r => setTimeout(r, 20));

    // 4. Ranking exports (JSON, HTML, MD, CSV, and Canvas Temp Card)
    modal.querySelector('[data-role="ranking-export-btn"]').click();
    const exportBtns = [...modal.querySelectorAll('.info-manage-export-drawer .info-manage-chip-btn')];
    for (const label of ['导出 JSON', '导出 HTML', '导出 MD', '导出 CSV']) {
      modal.querySelector('[data-role="ranking-export-btn"]').click();
      if (!modal.querySelector('.info-manage-export-drawer')) modal.querySelector('[data-role="ranking-export-btn"]').click();
      const target = [...modal.querySelectorAll('.info-manage-export-drawer .info-manage-chip-btn')].find(b => b.textContent.includes(label));
      target.click();
      await new Promise(r => setTimeout(r, 20));
    }
    assert.equal(downloads.length, 4);
    const exportedJson = JSON.parse(downloads[0].content);
    assert.equal(exportedJson.format, 'bookmark-canvas-section');
    assert.equal(exportedJson.items.length, 2);
    assert.match(exportedJson.items[0].note, /综合时长/);
    assert.match(downloads[1].content, /NETSCAPE-Bookmark-file-1/);
    assert.match(downloads[2].content, /Alpha Repo/);
    assert.match(downloads[3].content, /"Alpha Repo"/);

    // Generate Temp Card directly on Canvas
    modal.querySelector('[data-role="ranking-export-btn"]').click();
    const toTempBtn = [...modal.querySelectorAll('.info-manage-export-drawer .info-manage-chip-btn')].find(b => b.textContent.includes('生成临时卡片'));
    toTempBtn.click();
    await new Promise(r => setTimeout(r, 20));
    assert.ok(createdTempCard && createdTempCard.items.length === 2, 'creates temporary card on canvas');

    // Settings live inside tracking, and the state help uses a separate dialog.
    await window.CanvasInfoManage.open();
    assert.equal(modal.querySelector('[role="tablist"]'), null);
    assert.equal(modal.querySelectorAll('details.info-manage-section').length, 2);
    const rankingSection = modal.querySelector('[data-section="ranking"]');
    const settingsSection = rankingSection.querySelector('[data-role="tracking-settings"]');
    assert.ok(settingsSection.querySelector('[data-role="header-tracking-toggle"]'));
    assert.doesNotMatch(settingsSection.textContent, /屏蔽|纳入画布/);
    assert.match(modal.textContent, /访问记录 · 校准与重置/);
    assert.match(modal.textContent, /时间追踪 · 清理/);
    rankingSection.open = true;
    rankingSection.dispatchEvent(new window.Event('toggle'));
    modal.querySelector('[aria-label="时间捕捉状态说明"]').click();
    const help = window.document.querySelector('.info-manage-state-dialog');
    assert.ok(help.open);
    assert.equal(help.querySelectorAll('tbody tr').length, 5);
    assert.match(help.textContent, /综合时间/);
    assert.match(help.textContent, /正在阅读、滚动页面、打字/);
    assert.doesNotMatch(modal.textContent, /纯活跃时长/);
    assert.equal(help.querySelectorAll('thead th').length, 5);
    help.querySelector('[aria-label="关闭"]').click();
    assert.equal(window.document.querySelector('.info-manage-state-dialog'), null);
    rankingSection.open = false;
    rankingSection.dispatchEvent(new window.Event('toggle'));
    const beforeHidden = overviewCalls;
    await tick();
    assert.equal(overviewCalls, beforeHidden, 'closed rankings do not poll');
    await window.CanvasInfoManage.open();
    assert.equal(modal.querySelector('[data-section="ranking"]').open, false, 'disclosure state survives rerender');

    storage.bcs_time_tracking_settings.enabled = false;
    for (const listener of storageListeners) listener({ bcs_time_tracking_settings: { newValue: structuredClone(storage.bcs_time_tracking_settings) } }, 'local');
    await new Promise(r => setTimeout(r, 20));
    const trackingSwitch = modal.querySelector('[data-role="header-tracking-toggle"]');
    assert.equal(trackingSwitch.checked, false, 'another sidebar pause updates this switch');
    assert.equal(modal.querySelectorAll('[data-role="header-tracking-toggle"]').length, 1);

    // Toggling the switch on is quiet and does not show a sticky "已完成" footer bar.
    trackingSwitch.checked = true;
    trackingSwitch.dispatchEvent(new window.Event('change'));
    await new Promise(r => setTimeout(r, 20));
    assert.equal(storage.bcs_time_tracking_settings.enabled, true);
    assert.equal(modal.querySelector('[data-role="info-manage-status"]').hidden, true);

    assert.equal(await window.CanvasInfoManage.open({ section: 'maintenance', target: 'unbookmarked' }), true);
    assert.equal(modal.querySelector('[data-section="maintenance"]').open, true, 'reminder opens maintenance section');
    assert.equal(window.document.activeElement, modal.querySelector('[data-reminder-target="unbookmarked"]'), 'reminder focuses the cleanup row');
    await new Promise(r => setTimeout(r, 20));
    const reminder = modal.querySelector('.info-reminder-settings');
    assert.match(reminder.textContent, /上次确认 \/ 首次开始/);
    assert.equal(reminder.querySelectorAll('.info-manage-kv-row').length, 2);
    for (const value of reminder.querySelectorAll('.info-manage-kv-value')) {
      assert.doesNotMatch(value.textContent, /\d:\d\d/, 'reminder dates do not include a time');
    }
    assert.equal(reminder.querySelector('input[type=checkbox]').checked, true, 'recurring reminders are enabled by default');
    assert.match(reminder.textContent, /下次提醒/);
    assert.equal(reminder.querySelector('input[type=number]').value, '6');
    const months = reminder.querySelector('input[type=number]');
    months.value = '12'; months.dispatchEvent(new window.Event('input'));
    months.dispatchEvent(new window.Event('change'));
    await new Promise(r => setTimeout(r, 20));
    assert.equal(reminderState.intervalMonths, 12);
    assert.match(reminder.textContent, /已自动保存/);
    assert.doesNotMatch(reminder.textContent, /保存设置/);
    const toggle = reminder.querySelector('input[type=checkbox]');
    toggle.checked = false; toggle.dispatchEvent(new window.Event('change'));
    await new Promise(r => setTimeout(r, 20));
    assert.equal(reminderState.enabled, false);
    assert.match(reminder.textContent, /已关闭/);
    for (const value of [true, false, true]) {
      toggle.checked = value; toggle.dispatchEvent(new window.Event('change'));
    }
    await new Promise(r => setTimeout(r, 20));
    assert.equal(reminderState.enabled, true, 'rapid changes retain the latest switch value');
    assert.equal(toggle.checked, true);
    months.value = '121'; months.dispatchEvent(new window.Event('input')); months.dispatchEvent(new window.Event('change'));
    await new Promise(r => setTimeout(r, 20));
    assert.equal(reminderState.intervalMonths, 12, 'invalid values are not saved');
    assert.equal(months.getAttribute('aria-invalid'), 'true');
    months.value = '3'; months.dispatchEvent(new window.Event('input')); months.dispatchEvent(new window.Event('change'));
    await new Promise(r => setTimeout(r, 20));
    assert.equal(reminderState.intervalMonths, 3);
    assert.equal(months.hasAttribute('aria-invalid'), false);


    // Manual upgrade: new page with an old background that rejects the new action.
    backgroundUnsupported = true;
    delete storage.bcs_maintenance_reminder_v1;
    await window.CanvasInfoManage.open({ section: 'maintenance' });
    await new Promise(r => setTimeout(r, 20));
    const fallback = modal.querySelector('.info-reminder-settings');
    const fallbackToggle = fallback.querySelector('input[type=checkbox]');
    assert.equal(fallbackToggle.disabled, false, 'unsupported old worker does not leave the switch disabled');
    assert.equal(fallbackToggle.checked, true);
    assert.ok(storage.bcs_maintenance_reminder_v1.initializedAt, 'manual upgrade initializes a real start date');
    fallbackToggle.checked = false;
    fallbackToggle.dispatchEvent(new window.Event('change'));
    await new Promise(r => setTimeout(r, 20));
    assert.equal(storage.bcs_maintenance_reminder_v1.enabled, false, 'switch saves despite old background');
    assert.match(fallback.textContent, /已关闭/);
    modal.close();
    assert.equal(openSourceOpened, 0);
  } finally {
    dom.window.close();
  }
});

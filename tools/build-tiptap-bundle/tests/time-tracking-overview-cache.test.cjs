const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const root = path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html');

test('overview summaries reuse saved buckets, replace pending deltas, and invalidate on clear/range/day changes', async () => {
    const core = await import(pathToFileURL(path.join(root, 'tracking/time_tracking_core.js')));
    let summaries = 0;
    const ctx = { window: null, document: { addEventListener() {} }, addEventListener() {}, structuredClone,
        testCore: { ...core, summarize(...args) { if (args[0]) summaries++; return core.summarize(...args); } } };
    ctx.window = ctx;
    const source = fs.readFileSync(path.join(root, 'canvas_info_manage.js'), 'utf8').replace(
        'root.CanvasInfoManage = { open };',
        `root.CanvasInfoManage = { computeLiveAndRankingData, setSnapshot(value, range = 'all') {
            overview = value; accountingMod = testCore; rankingState.range = range;
            cachedCatalog = { byCanonical: new Map(), folders: [] };
        } };`);
    vm.runInNewContext(source, ctx);
    const ui = ctx.CanvasInfoManage;
    const now = +new Date(2026, 11, 8, 12), day = core.localDay(now);
    const records = Array.from({ length: 1000 }, (_, i) => ({ canonicalUrl: `example.com/${i}`,
        archive: [0, 0, 0, 0], recentDays: Object.fromEntries(Array.from({ length: 95 }, (_, j) => [day - j, [1000, 1000, 1, now]])) }));
    const snapshot = { now, records, pending: {}, activeSessions: [], settings: {} };
    const original = structuredClone(records[0]);
    ui.setSnapshot(snapshot);
    let result = await ui.computeLiveAndRankingData();
    assert.equal(result.rankingRows[0].compositeMs, 95000);
    assert.equal(summaries, 1000);
    await ui.computeLiveAndRankingData();
    assert.equal(summaries, 1000, 'unchanged saved rows are never resummarized');

    snapshot.pending = { 'example.com/0': { [day]: [2000, 2000, 0, now] } };
    result = await ui.computeLiveAndRankingData();
    assert.equal(result.rankingRows[0].compositeMs, 97000);
    assert.equal(summaries, 1001, 'only the pending URL is summarized');
    result = await ui.computeLiveAndRankingData();
    assert.equal(result.rankingRows[0].compositeMs, 97000, 'pending is a replacement snapshot, never compounded');
    assert.deepEqual(records[0], original, 'cached persisted records stay immutable');

    snapshot.pending = {};
    ui.setSnapshot(snapshot, '1');
    result = await ui.computeLiveAndRankingData();
    assert.equal(result.rankingRows[0].compositeMs, 1000, 'range change invalidates lifetime summaries');
    snapshot.now += 86400000;
    result = await ui.computeLiveAndRankingData();
    assert.equal(result.rankingRows.length, 0, 'crossing local midnight expires yesterday from today');

    ui.setSnapshot({ ...snapshot, records: [], pending: {} });
    result = await ui.computeLiveAndRankingData();
    assert.equal(result.rankingRows.length, 0, 'clearing persisted rows invalidates cached summaries');
});

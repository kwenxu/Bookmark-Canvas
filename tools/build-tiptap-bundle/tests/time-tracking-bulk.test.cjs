const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/history.js'), 'utf8');
const start = source.indexOf('function notifyTrackingReferences(');
const end = source.indexOf('async function applyPermanentBookmarkEventsToDomIncremental', start);
for (const failure of ['throw', 'reject', 'pending']) test(`bulk edits complete when tracking messages ${failure}`, async () => {
  const commands = [], warnings = [];
  const context = vm.createContext({ console: { warn: (...args) => warnings.push(args) }, Date, browserAPI: { runtime: { sendMessage({command}) {
    commands.push(command);
    if (failure === 'throw') throw new Error('receiver missing');
    return failure === 'reject' ? Promise.reject(new Error('worker failed')) : new Promise(() => {});
  } } } });
  vm.runInContext(`let bookmarkBulkMuteDepth=0,bookmarkBulkMuteReason='',bookmarkBulkNeedsRefresh=false,bookmarkBulkMuteIgnoreUntil=0;
    const BULK_BOOKMARK_POST_EVENT_GRACE_MS=1800;
    function clearBookmarkBulkQueuedEvents(){} function clearCanvasLazyChangeHints(){}
    ${source.slice(start,end)}`, context);
  const operation = vm.runInContext(`(async()=>{await beginBookmarkBulkMute('test');await beginBookmarkBulkMute('nested');await endBookmarkBulkMute();return endBookmarkBulkMute('',{refreshTree:false});})()`, context);
  let timer;
  try {
    const result = await Promise.race([operation,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('tracking blocked edits')),500);})]);
    assert.equal(result.active,false);assert.equal(result.depth,0);
    assert.deepEqual(commands,['references-begin','references-end']);
    if(failure!=='pending')assert.equal(warnings.length,2);
  } finally {clearTimeout(timer);}
});

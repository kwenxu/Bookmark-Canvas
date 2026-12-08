// Optional browser QA: isolated temporary profiles; never uses a daily browser profile.
const { chromium } = require(process.env.BCS_PLAYWRIGHT_PATH || 'playwright');
const assert=require('node:assert/strict');
(async()=>{
 const ext=require('node:path').resolve(__dirname, '../../../Bookmark-Canvas-main');
 const ctx=await chromium.launchPersistentContext(`/tmp/bcs-functional-${Date.now()}`,{executablePath:process.env.BCS_BROWSER_EXECUTABLE || '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',headless:true,args:[`--disable-extensions-except=${ext}`,`--load-extension=${ext}`]});
 const errors=[];
 try {
 const worker=ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
 const id=worker.url().split('/')[2]; const page=await ctx.newPage();page.on('pageerror',e=>errors.push(e.message));
 await page.goto(`chrome-extension://${id}/history_html/history.html`);await page.waitForTimeout(1500);
 const fixture=await page.evaluate(async()=>{
 const folder=await chrome.bookmarks.create({title:'Tracking QA'});
 const first=await chrome.bookmarks.create({parentId:folder.id,title:'Tracking Alpha',url:'https://tracking.example/alpha'});
 await chrome.bookmarks.create({parentId:folder.id,title:'Tracking duplicate',url:'https://tracking.example/alpha'});
 await chrome.bookmarks.create({parentId:folder.id,title:'Tracking Beta',url:'https://tracking.example/beta'});
 const {openSearchDb}=await import('./search/open_search_db.js');const db=await openSearchDb(); const now=Date.now();const d=new Date(now);const day=Date.UTC(d.getFullYear(),d.getMonth(),d.getDate())/86400000;
 for(const [url,wakes,ms] of [['tracking.example/alpha',7,7200000],['tracking.example/beta',2,120000]]) await db.put('time_tracking',{canonicalUrl:url,archive:[0,0,0,0],recentDays:{[day]:[ms,ms/2,wakes,now]},updatedAt:now});
 window.TimeTrackingClient.release();return {folder:folder.id,first:first.id};
 });
 await page.waitForTimeout(2500);
 console.log('SINGLE',await page.evaluate(()=>HistoryStatsService.getSingleUrlHistoryStats('https://tracking.example/alpha')));
 console.log('FOLDER',await page.evaluate(async id=>HistoryStatsService.getFolderHistoryStats(HistoryStatsService.extractLeafBookmarks((await chrome.bookmarks.getSubTree(id))[0])),fixture.folder));
 await page.evaluate(async fixture=>{
   await renderTreeView(false);
   const row=document.querySelector(`[data-node-id="${fixture.first}"]`);
   renderInfoSubmenu({treeType:'permanent',nodeId:fixture.first,nodeTitle:'Tracking Alpha',nodeUrl:'https://tracking.example/alpha',isFolder:false,node:row});
 },fixture);
 await page.waitForTimeout(500);
 const info=await page.locator('#bookmark-context-submenu').textContent();console.log('RIGHT_CLICK',info);assert.match(info,/7/);assert.match(info,/2.*小时/);
 await page.evaluate(()=>{hideContextMenu();openCanvasInfoOverview(document.getElementById('permanentSection'));});await page.waitForTimeout(800);
 const metrics=await page.evaluate(id=>{
  const row=document.querySelector(`.canvas-info-lightbox-card [data-node-id="${id}"]`);
  return{wakes:row?.querySelector('.canvas-info-metric-wakes')?.textContent,time:row?.querySelector('.canvas-info-metric-activeTime')?.textContent,headers:document.querySelector('.canvas-info-metrics-header')?.innerText};
 },fixture.first);console.log('OVERVIEW',metrics);assert.match(metrics.wakes,/7/);assert.match(metrics.time,/2.0h/);
 await page.screenshot({path:'/tmp/bcs-tracking-overview.png'});
 await page.evaluate(()=>window.__canvasInfoOverviewOverlay.__closeLightbox());
 await page.evaluate(()=>{currentLang='zh_CN';document.documentElement.dataset.theme='dark';CanvasInfoManage.open();});await page.waitForTimeout(500);
 await page.locator('#canvasInfoManageModal .info-manage-origin-btn').click();
 await page.locator('#canvasInfoManageModal [data-section="ranking"] > summary').click();
 await page.locator('#canvasInfoManageModal [data-role="ranking-export-btn"]').click();
 assert.match(await page.locator('#canvasInfoManageModal').innerText(),/书签记录与推荐/);
 assert.match(await page.locator('#canvasInfoManageModal').innerText(),/综合排行/);
 await page.screenshot({path:'/tmp/bcs-tracking-manage-zh-dark.png'});
 await page.evaluate(()=>{currentLang='en';document.documentElement.dataset.theme='light';CanvasInfoManage.open();});await page.waitForTimeout(500);
 assert.match(await page.locator('#canvasInfoManageModal').innerText(),/Records & Tracking/);
 await page.setViewportSize({width:360,height:800});await page.screenshot({path:'/tmp/bcs-tracking-english-light.png'});
 assert.equal(await page.locator('#canvasInfoManageModal').evaluate(d=>d.scrollWidth<=d.clientWidth),true);
 await page.keyboard.press('Escape');assert.equal(await page.locator('#canvasInfoManageModal').evaluate(d=>d.open),false);
 await page.setViewportSize({width:1280,height:800});await page.evaluate(()=>{currentLang='zh_CN';document.documentElement.dataset.theme='dark';});
 console.log('GLOBALS',await page.evaluate(()=>({index:typeof ensureCanvasSearchIndexReady, open:typeof showSearchResultsPanel, render:typeof searchCanvasAndRender})));
 await page.locator('#searchInput').fill('@时长');
 await page.locator('#searchInput').press('Enter');await page.waitForTimeout(2500);
 console.log('SEARCH',await page.evaluate(()=>({mode:searchUiState.activeMode,q:searchUiState.query,results:searchUiState.results.map(x=>({title:x.title,w:x.wakeCount,ms:x.activeTimeMs})),text:document.getElementById('searchResultsPanel')?.innerText.slice(0,1500)})));
 await page.screenshot({path:'/tmp/bcs-tracking-search.png'});

 console.log('EXPORTS',await page.evaluate(async()=>{
   const context=await collectBookmarkExportTargetContext(); const snapshot=context.exportSnapshot;
   const fields=new Set(['wakeCount','activeTime']); saveSearchExportJsonFieldsSet(fields); saveSearchExportGridMdFieldsSet(fields);
   const row=context.visualRows[0]; const rich={title:row.title,url:row.url},native={title:row.title,url:row.url};
   attachSearchMetaToJsonPayloadItem(rich,row,true,fields,snapshot);attachSearchMetaToJsonPayloadItem(native,row,false,fields,snapshot);
   return {table:buildSearchTableMarkdown(context.visualRows,true,{exportSnapshot:snapshot}).slice(0,1200),csv:buildSearchTableCsv(context.visualRows,true,{exportSnapshot:snapshot}).slice(0,1200),grid:buildSearchGridMarkdownList(context.visualRows,true,{exportSnapshot:snapshot}).slice(0,800),rich,native};
 }));
 await page.evaluate(()=>setSearchPanelViewMode('grid'));await page.waitForTimeout(500);
 console.log('GRID',await page.locator('#searchResultsPanel').innerText());
 await page.screenshot({path:'/tmp/bcs-tracking-grid.png'});
 await page.evaluate(()=>{const s=CanvasSearchFilters.state('bookmark');s.wakes={preset:'today'};s.activeTime={preset:'yesterday'};CanvasSearchFilters.changed();});await page.waitForTimeout(1500);
 console.log('ZERO',await page.evaluate(()=>({count:searchUiState.results.length,text:document.getElementById('searchResultsPanel').innerText.slice(-300)})));
 await page.evaluate(()=>{const s=CanvasSearchFilters.state('bookmark');s.wakes={preset:'all'};s.activeTime={preset:'all'};CanvasSearchFilters.changed();});await page.waitForTimeout(1000);
 console.log('RESET',await page.evaluate(async()=>{
  await chrome.history.addUrl({url:'https://tracking.example/alpha'});
  const before=await HistoryStatsService.getSingleUrlHistoryStats('https://tracking.example/alpha');
  await HistoryStatsService.resetVisitStats();await HistoryStatsService.ensureMetrics();
  await HistoryStatsService.performIncrementalDeltaSync();
  const after=await HistoryStatsService.getSingleUrlHistoryStats('https://tracking.example/alpha');
  return {before,after,browserVisits:(await chrome.history.getVisits({url:'https://tracking.example/alpha'})).length};
 }));
 console.log('TIME_CLEAR',await page.evaluate(async()=>{
  await TimeTrackingClient.command({command:'clear',range:{clearAll:true},operationId:crypto.randomUUID()});
  return await HistoryStatsService.getSingleUrlHistoryStats('https://tracking.example/alpha');
 }));await page.waitForTimeout(1000);
 console.log('AFTER_CLEAR',await page.evaluate(()=>searchUiState.results.map(x=>({w:x.wakeCount,ms:x.activeTimeMs}))));
 assert.deepEqual(errors,[]);console.log('ERRORS',errors);
 }finally{await ctx.close();}
})().catch(e=>{console.error(e);process.exit(1)});

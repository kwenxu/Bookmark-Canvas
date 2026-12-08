// Optional browser QA: isolated temporary profiles; never uses a daily browser profile.
const assert = require('node:assert/strict');
const { chromium } = require(process.env.BCS_PLAYWRIGHT_PATH || 'playwright');
(async()=>{
const ext=require('node:path').resolve(__dirname, '../../../Bookmark-Canvas-main');
const ctx=await chromium.launchPersistentContext(`/tmp/bcs-perf-${Date.now()}`,{executablePath:process.env.BCS_BROWSER_EXECUTABLE || '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',headless:true,args:[`--disable-extensions-except=${ext}`,`--load-extension=${ext}`]});
try {
const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker');const id=worker.url().split('/')[2];
const p=await ctx.newPage();await p.goto(`chrome-extension://${id}/history_html/history.html`);await p.waitForTimeout(1500);
for(const count of [1000,10000]){
 const result=await p.evaluate(async count=>{
 const command=payload=>chrome.runtime.sendMessage({action:'bcs-time-tracking',...payload});
 await command({command:'references-begin'});
 let folder=(await chrome.bookmarks.search({title:'QA performance'})).find(x=>!x.url);
 if(!folder)folder=await chrome.bookmarks.create({parentId:'1',title:'QA performance'});
 const existing=(await chrome.bookmarks.getChildren(folder.id)).length;
 for(let start=existing;start<count;start+=100) await Promise.all(Array.from({length:Math.min(100,count-start)},(_,n)=>chrome.bookmarks.create({parentId:folder.id,title:`QA ${start+n}`,url:`https://performance.invalid/${start+n}`})));
 const rebuildStart=performance.now();const rebuild=await command({command:'references-end'});const rebuildMs=performance.now()-rebuildStart;
 if(!rebuild.success)throw new Error(JSON.stringify(rebuild));
 const {openSearchDb}=await import('./search/open_search_db.js');const db=await openSearchDb();const txn=db.transaction('time_tracking','readwrite');const now=Date.now(), d=new Date(),day=Date.UTC(d.getFullYear(),d.getMonth(),d.getDate())/86400000;
 for(let i=existing;i<count;i++) {const recentDays={};for(let j=0;j<7;j++)recentDays[day-j]=[60000,30000,2,now-j*86400000];txn.store.put({canonicalUrl:`performance.invalid/${i}`,archive:[600000,300000,20,now-10*86400000],recentDays,updatedAt:now});}
 await txn.done;TimeTrackingClient.release();
 const start=performance.now();const records=await TimeTrackingClient.ensure();const readProjectMs=performance.now()-start;
 const times=[];for(let i=0;i<20;i++){const t=performance.now();await TimeTrackingClient.ensure();times.push(performance.now()-t);}times.sort((a,b)=>a-b);
 return{bookmarks:count,rows:records.size,rebuildMs:+rebuildMs.toFixed(1),firstReadAndProjectMs:+readProjectMs.toFixed(1),repeatP50Ms:+times[10].toFixed(1),repeatP95Ms:+times[19].toFixed(1)};
 },count);
 console.log(JSON.stringify(result));
 await p.evaluate(async()=>{
   const data=await chrome.storage.local.get('bcs:canvas');let canvas=data['bcs:canvas'];if(typeof canvas==='string')canvas=JSON.parse(canvas);
   canvas ||= {nodes:[]};if(!canvas.nodes?.length)canvas.nodes=[{id:'layout-only',type:'text',x:0,y:0}];
   await chrome.storage.local.set({'bcs:canvas':canvas});
 });
 await p.waitForTimeout(2000);
 await worker.evaluate(()=>{
   globalThis.trackingLayoutCounters={treeReads:0,sectionReads:0,sessionWrites:0};
   if(globalThis.layoutProbeInstalled)return;globalThis.layoutProbeInstalled=true;
   for(const [object,method,field] of [[chrome.bookmarks,'getTree','treeReads'],[chrome.storage.local,'get','sectionReads'],[chrome.storage.session,'set','sessionWrites']]){
     const original=object[method].bind(object);object[method]=function(...args){if(new Error().stack.includes('time_tracker_bg.js'))globalThis.trackingLayoutCounters[field]++;return original(...args);};
   }
 });
 const layoutMs=await p.evaluate(async()=>{
   const data=await chrome.storage.local.get('bcs:canvas');let canvas=data['bcs:canvas'];if(typeof canvas==='string')canvas=JSON.parse(canvas);
   const start=performance.now();
   for(let i=0;i<100;i++){canvas.nodes[0].x=i;canvas.nodes[0].y=i*2;await chrome.storage.local.set({'bcs:canvas':canvas});}
   await TimeTrackingClient.command({command:'read'});return +(performance.now()-start).toFixed(1);
 });
 await p.waitForTimeout(2000);
 const counters=await worker.evaluate(()=>globalThis.trackingLayoutCounters);
 assert.deepEqual(counters,{treeReads:0,sectionReads:0,sessionWrites:0});
 console.log(JSON.stringify({bookmarks:count,layoutSaves:100,layoutMs,...counters}));
}
}finally{await ctx.close();}
})().catch(e=>{console.error(e);process.exit(1)});

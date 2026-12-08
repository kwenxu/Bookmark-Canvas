const {test}=require('node:test');const assert=require('node:assert/strict');const path=require('node:path');const {pathToFileURL}=require('node:url');require('fake-indexeddb/auto');
const root=path.resolve(__dirname,'../../../Bookmark-Canvas-main/history_html');
test('v2 upgrade preserves search/visit data and closes live connections on versionchange',async()=>{
 const {openDB}=await import(pathToFileURL(path.join(root,'vendor/idb.js')));
 const old=await openDB('bookmark_canvas_search',2,{upgrade(db){db.createObjectStore('meta');db.createObjectStore('shards');db.createObjectStore('records',{keyPath:'key'});db.createObjectStore('coordinates',{keyPath:'id'});}});
 await old.put('meta',{meta:{manualResetAt:123},archiveItems:[['a',10]]},'bookmark_visit_analytics');await old.put('shards',{sample:true},'bookmark');old.close();
 const {openSearchDb}=await import(pathToFileURL(path.join(root,'search/open_search_db.js')));
 const current=await openSearchDb();assert.equal(current.version,3);assert.ok(current.objectStoreNames.contains('time_tracking'));
 assert.equal((await current.get('meta','bookmark_visit_analytics')).meta.manualResetAt,123);assert.deepEqual(await current.get('shards','bookmark'),{sample:true});
 await current.put('time_tracking',{canonicalUrl:'a',archive:[100,80,2,1],recentDays:{}});
 const upgraded=await openDB('bookmark_canvas_search',4);assert.equal((await upgraded.get('time_tracking','a')).archive[0],100);
 assert.throws(()=>current.transaction('meta'),/InvalidStateError/);
 await assert.rejects(openSearchDb(),/VersionError/,'cached old connection is dropped; upgrades never delete the database');
 upgraded.close();
});

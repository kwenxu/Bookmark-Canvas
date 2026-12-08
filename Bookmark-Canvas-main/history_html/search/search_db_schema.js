export const DB_NAME = 'bookmark_canvas_search';
export const DB_VERSION = 3;
export const STORE_META = 'meta';
export const STORE_SHARDS = 'shards';
export const STORE_RECORDS = 'records';
export const STORE_COORDINATES = 'coordinates';
const INDEX_MODE = 'mode';
const INDEX_OWNER = 'ownerKey';
export function upgradeSearchDb(db, oldVersion, newVersion, tx) {
    if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META);
    }
    if (!db.objectStoreNames.contains(STORE_SHARDS)) {
        db.createObjectStore(STORE_SHARDS);
    }
    if (!db.objectStoreNames.contains(STORE_RECORDS)) {
        const recordStore = db.createObjectStore(STORE_RECORDS, { keyPath: 'key' });
        recordStore.createIndex(INDEX_MODE, INDEX_MODE, { unique: false });
        recordStore.createIndex(INDEX_OWNER, INDEX_OWNER, { unique: false });
    } else {
        const recordStore = tx ? tx.objectStore(STORE_RECORDS) : null;
        if (recordStore && !recordStore.indexNames.contains(INDEX_MODE)) {
            recordStore.createIndex(INDEX_MODE, INDEX_MODE, { unique: false });
        }
        if (recordStore && !recordStore.indexNames.contains(INDEX_OWNER)) {
            recordStore.createIndex(INDEX_OWNER, INDEX_OWNER, { unique: false });
        }
    }
    if (!db.objectStoreNames.contains(STORE_COORDINATES)) {
        const coordStore = db.createObjectStore(STORE_COORDINATES, { keyPath: 'id' });
        coordStore.createIndex(INDEX_OWNER, INDEX_OWNER, { unique: false });
    } else {
        const coordStore = tx ? tx.objectStore(STORE_COORDINATES) : null;
        if (coordStore && !coordStore.indexNames.contains(INDEX_OWNER)) {
            coordStore.createIndex(INDEX_OWNER, INDEX_OWNER, { unique: false });
        }
    }
    if (!db.objectStoreNames.contains('time_tracking')) db.createObjectStore('time_tracking', { keyPath: 'canonicalUrl' });
}

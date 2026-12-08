import { openDB } from '../vendor/idb.js';
import { DB_NAME, DB_VERSION, upgradeSearchDb } from './search_db_schema.js';
let connection;
export function openSearchDb() {
    if (!connection) {
        connection = openDB(DB_NAME, DB_VERSION, {
            upgrade: upgradeSearchDb,
            blocking() { const old = connection; connection = null; old?.then(db => db.close()); },
            terminated() { connection = null; },
            blocked() { console.warn('[SearchDB] Close older canvas pages to complete the database upgrade.'); }
        });
        connection.catch(() => { connection = null; });
    }
    return connection;
}

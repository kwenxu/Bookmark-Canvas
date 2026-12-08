import { deleteDB, openDB } from './idb.js';
import { openSearchDb } from '../search/open_search_db.js';

globalThis.BookmarkCanvasIdb = {
    deleteDB,
    openSearchDb,
    openDB
};

globalThis.dispatchEvent(new CustomEvent('bookmark-canvas-idb-ready'));

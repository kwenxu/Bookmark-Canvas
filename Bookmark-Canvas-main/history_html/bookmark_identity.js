/* Fresh local identities for independent imports. Creation dates use the existing tempId convention. */
(function (root) {
    'use strict';
    function context(state = {}) {
        const used = new Set();
        const collect = node => {
            if (!node || typeof node !== 'object') return;
            if (node.id) used.add(String(node.id));
            if (node.lineageScope) used.add(String(node.lineageScope));
            for (const key of ['items', 'children']) (node[key] || []).forEach(collect);
        };
        for (const key of ['tempSections', 'sections', 'mdNodes', 'edges']) (state[key] || []).forEach(collect);
        const token = () => root.crypto?.randomUUID ? root.crypto.randomUUID().replace(/-/g, '')
            : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
        const id = prefix => {
            let value;
            do { value = `${prefix}${token()}`; } while (used.has(value));
            used.add(value);
            return value;
        };
        const section = meta => {
            const label = String(meta?.label || 'import').replace(/[^A-Za-z0-9\u4e00-\u9fff_-]/g, '_') || 'import';
            return id(`temp-section-${label}-`);
        };
        // Preserve relationships within each source scope, but never attach an
        // independent import to a same-labelled chain already on this canvas.
        const lineageScopes = new Map();
        const lineage = sourceScope => {
            const key = String(sourceScope || '').trim();
            if (key) used.add(key);
            if (!lineageScopes.has(key)) lineageScopes.set(key, id('temp-lineage-'));
            return lineageScopes.get(key);
        };
        const items = (input, sectionId) => {
            const map = new Map();
            const today = new Date();
            const day = `${today.getFullYear()}${String(today.getMonth() + 1).padStart(2, '0')}${String(today.getDate()).padStart(2, '0')}`;
            const walk = (node, parentId) => {
                const copy = { ...node };
                // An independent import is a new local item, not a restoration.
                // Drop external creation dates so readers use the new tempId date.
                for (const key of ['creationTime', 'dateAdded', 'createdAt', 'createTime', 'date_added', '__canvasPayloadSource']) delete copy[key];
                if (copy.searchMeta) {
                    copy.searchMeta = { ...copy.searchMeta };
                    delete copy.searchMeta.dateAdded;
                }
                if (node.id) {
                    const old = String(node.id);
                    if (map.has(old)) throw new Error(`Duplicate item ID in imported section: ${old}`);
                    used.add(old);
                }
                copy.id = id(`tempId_${day}_hash_`);
                if (node.id) map.set(String(node.id), copy.id);
                copy.sectionId = sectionId;
                delete copy.syncId;
                delete copy.parentId;
                if (parentId) copy.parentId = parentId;
                copy.children = (node.children || []).map(child => walk(child, copy.id));
                return copy;
            };
            return { items: structuredClone(input || []).map(node => walk(node, null)), map };
        };
        return { id, section, items, lineage, used };
    }

    root.CanvasIdentity = { context };
    if (typeof module !== 'undefined' && module.exports) module.exports = root.CanvasIdentity;
})(globalThis);

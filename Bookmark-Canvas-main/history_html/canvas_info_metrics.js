/* Information-view columns decorate the live bookmark tree only while it is open. */
(function (root) {
    'use strict';

    function attach(card) {
        if (!card || !card.querySelector('.bookmark-tree')) return () => {};
        const isEn = typeof currentLang !== 'undefined' && currentLang === 'en';
        const labels = isEn
            ? { created: 'Created', visited: 'Last visited', visits: 'Visits', tree: 'Bookmarks', fields: 'Fields', pending: 'Loading', unknown: 'Unavailable', empty: 'No visits recorded', folder: 'Visits to bookmarks in this folder' }
            : { created: '创建时间', visited: '最近访问', visits: '访问次数', tree: '书签树', fields: '字段', pending: '加载中', unknown: '暂无数据', empty: '暂无访问记录', folder: '文件夹内书签的累计访问次数' };
        const service = root.HistoryStatsService;
        let status = service && typeof service.isCacheReady === 'function' && service.isCacheReady() ? 'ready' : 'pending';
        let visitIndex = null;
        let closed = false;
        let frame = 0;
        let generation = 0;
        let savedTreeIndex = null;
        const enabled = { created: true, visited: true, visits: true };
        const trees = new Set();
        const locale = isEn ? 'en-US' : 'zh-CN';
        const dateFormatter = new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit' });

        function buildIndex(nodes) {
            const map = new Map();
            const stack = Array.isArray(nodes) ? nodes.slice() : [];
            while (stack.length) {
                const node = stack.pop();
                if (!node) continue;
                if (node.id != null) map.set(String(node.id), node);
                if (Array.isArray(node.children)) {
                    for (const child of node.children) stack.push(child);
                }
            }
            return map;
        }

        function getIndexes() {
            const temporary = card.classList.contains('temp-canvas-node');
            if (temporary) {
                const sectionId = card.dataset.sectionId || card.id;
                const section = typeof getTempSection === 'function' ? getTempSection(sectionId) : null;
                return { temporary, nodes: buildIndex(section && section.items) };
            }
            let nodes = null;
            try { if (typeof getCachedCurrentTreeIndex === 'function') nodes = getCachedCurrentTreeIndex(); } catch (_) { }
            return { temporary, nodes: nodes || savedTreeIndex || new Map() };
        }

        function createHeader(tree) {
            let header = tree.querySelector(':scope > .canvas-info-metrics-header');
            if (header) return;
            header = document.createElement('div');
            header.className = 'canvas-info-metrics-header';
            const columns = document.createElement('div');
            columns.className = 'canvas-info-metrics-columns';
            columns.setAttribute('aria-hidden', 'true');
            ['created', 'visited', 'visits'].forEach(key => {
                const label = document.createElement('span');
                label.className = `canvas-info-metric-${key}`;
                label.textContent = labels[key];
                columns.appendChild(label);
            });
            const treeLabel = document.createElement('span');
            treeLabel.className = 'canvas-info-metrics-tree-label';
            treeLabel.textContent = labels.tree;
            const fields = document.createElement('details');
            fields.className = 'canvas-info-fields';
            const summary = document.createElement('summary');
            summary.textContent = labels.fields;
            fields.appendChild(summary);
            const panel = document.createElement('div');
            panel.className = 'canvas-info-fields-panel';
            ['created', 'visited', 'visits'].forEach(key => {
                const label = document.createElement('label');
                const input = document.createElement('input');
                input.type = 'checkbox';
                input.checked = enabled[key];
                input.addEventListener('change', () => {
                    enabled[key] = input.checked;
                    card.classList.toggle(`canvas-info-hide-${key}`, !input.checked);
                });
                label.append(input, document.createTextNode(labels[key]));
                panel.appendChild(label);
            });
            fields.appendChild(panel);
            header.append(columns, treeLabel, fields);
            tree.prepend(header);
            trees.add(tree);
        }

        function indentation(row, tree, styleCache) {
            let offset = 0;
            for (let node = row.parentElement; node && node !== tree; node = node.parentElement) {
                if (!node.classList.contains('tree-children')) continue;
                let amount = styleCache.get(node);
                if (amount == null) {
                    const style = root.getComputedStyle(node);
                    amount = (parseFloat(style.marginLeft) || 0) + (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.borderLeftWidth) || 0);
                    styleCache.set(node, amount);
                }
                offset += amount;
            }
            return offset;
        }

        function cell(metrics, key, text, description, spokenLabel = labels[key]) {
            const target = metrics.querySelector(`.canvas-info-metric-${key}`);
            if (!target) return;
            const value = target.querySelector('.canvas-info-metric-value');
            if (value.textContent !== text) value.textContent = text;
            target.title = description;
            target.querySelector('.canvas-info-metric-label').textContent = `${spokenLabel}：`;
        }

        function decorate(row, tree, indexes, styleCache, statsCache) {
            const id = String(row.dataset.nodeId || '');
            if (!id) return;
            const raw = indexes.nodes.get(id) || null;
            const isFolder = row.dataset.nodeType === 'folder';
            const url = row.dataset.nodeUrl || (raw && raw.url) || '';
            const item = raw || { id, url, nodeType: isFolder ? 'folder' : 'bookmark' };
            const forDate = { id, source: indexes.temporary ? 'temporary' : 'permanent', rawItem: item };
            let metrics = row.querySelector(':scope > .canvas-info-metrics');
            if (!metrics) {
                metrics = document.createElement('span');
                metrics.className = 'canvas-info-metrics canvas-info-metrics-columns';
                metrics.addEventListener('click', event => event.stopPropagation());
                ['created', 'visited', 'visits'].forEach(key => {
                    const part = document.createElement('span');
                    part.className = `canvas-info-metric-${key}`;
                    const label = document.createElement('span');
                    label.className = 'canvas-info-metric-label';
                    const value = document.createElement('span');
                    value.className = 'canvas-info-metric-value';
                    part.append(label, value);
                    metrics.appendChild(part);
                });
                row.prepend(metrics);
            }
            metrics.style.setProperty('--canvas-info-indent', `${indentation(row, tree, styleCache)}px`);
            let created = null;
            try { if (typeof getBookmarkItemCreationTime === 'function') created = getBookmarkItemCreationTime(forDate); } catch (_) { }
            cell(metrics, 'created', (created && created.dateOnly) || '—', (created && created.text) || labels.unknown);

            let stats = null;
            if (status === 'ready' && service && typeof service.getBookmarkStatsFromIndex === 'function' && (!isFolder || raw)) {
                if (statsCache.has(item)) stats = statsCache.get(item);
                else {
                    try { stats = service.getBookmarkStatsFromIndex(item, visitIndex); } catch (_) { }
                    statsCache.set(item, stats);
                }
            }
            const waiting = status === 'pending';
            const rawLast = Number(stats && stats.lastVisitTime) || 0;
            const last = rawLast > 0 && Number.isFinite(new Date(rawLast).getTime()) ? rawLast : 0;
            const count = Number(stats && stats.visitCount) || 0;
            const lastText = last > 0 ? dateFormatter.format(new Date(last)) : (waiting ? '…' : '—');
            const countText = count > 0 ? count.toLocaleString(locale) : (waiting ? '…' : '—');
            const missing = waiting ? labels.pending : (stats ? labels.empty : labels.unknown);
            cell(metrics, 'visited', lastText, last > 0 ? new Date(last).toLocaleString(locale) : missing);
            cell(metrics, 'visits', countText, stats && isFolder ? labels.folder : (count > 0 ? labels.visits : missing), isFolder ? labels.folder : labels.visits);
        }

        function refresh() {
            if (closed) return;
            const revision = ++generation;
            const indexes = getIndexes();
            const styleCache = new WeakMap();
            const statsCache = new WeakMap();
            const work = [];
            card.querySelectorAll('.bookmark-tree').forEach(tree => {
                createHeader(tree);
                tree.querySelectorAll('.tree-item[data-node-id]').forEach(row => work.push({ row, tree }));
            });
            let cursor = 0;
            function batch() {
                if (closed || revision !== generation) return;
                const end = Math.min(cursor + 80, work.length);
                while (cursor < end) {
                    const { row, tree } = work[cursor++];
                    if (card.contains(row)) decorate(row, tree, indexes, styleCache, statsCache);
                }
                if (cursor < work.length) frame = root.requestAnimationFrame(batch);
                else frame = 0;
            }
            batch();
        }

        function schedule() {
            if (closed) return;
            if (frame) root.cancelAnimationFrame(frame);
            frame = root.requestAnimationFrame(() => { frame = 0; refresh(); });
        }

        const observer = new MutationObserver(records => {
            if (records.some(record => {
                if (record.type === 'attributes') return true;
                return Array.from(record.addedNodes).concat(Array.from(record.removedNodes)).some(node =>
                    node.nodeType === 1 && (node.matches('.tree-item[data-node-id], .bookmark-tree') || node.querySelector('.tree-item[data-node-id], .bookmark-tree')));
            })) schedule();
        });
        observer.observe(card, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-node-id', 'data-node-url', 'data-node-type'] });
        const onStats = () => {
            if (service && typeof service.isCacheReady === 'function' && service.isCacheReady()) {
                status = 'ready';
                // The service may replace its map after a background reconciliation.
                visitIndex = null;
            }
            schedule();
        };
        root.addEventListener('canvas-history-stats-updated', onStats);
        refresh();

        if (typeof ensurePermanentBookmarkDateCacheLoaded === 'function' && !card.classList.contains('temp-canvas-node')) {
            (async () => { try { await ensurePermanentBookmarkDateCacheLoaded(); } catch (_) { } schedule(); })();
        }
        if (!card.classList.contains('temp-canvas-node') && typeof getBookmarkTreeSnapshot === 'function') {
            (async () => {
                try {
                    const snapshot = await getBookmarkTreeSnapshot();
                    if (closed) return;
                    savedTreeIndex = buildIndex(snapshot && snapshot.tree);
                    schedule();
                } catch (_) { }
            })();
        }
        if (service && typeof service.ensureHistoryStatsIndex === 'function') {
            (async () => {
                try {
                    const result = await service.ensureHistoryStatsIndex({ awaitSync: true });
                    if (closed) return;
                    visitIndex = result && result.urlMap instanceof Map ? result : null;
                    status = typeof service.isCacheReady !== 'function' || service.isCacheReady() ? 'ready' : 'unavailable';
                } catch (_) { if (closed) return; status = 'unavailable'; }
                schedule();
            })();
        } else {
            status = 'unavailable';
            schedule();
        }

        return () => {
            closed = true;
            generation++;
            observer.disconnect();
            root.removeEventListener('canvas-history-stats-updated', onStats);
            if (frame) root.cancelAnimationFrame(frame);
            trees.forEach(tree => {
                tree.querySelectorAll('.canvas-info-metrics-header, .canvas-info-metrics').forEach(el => el.remove());
            });
            ['created', 'visited', 'visits'].forEach(key => card.classList.remove(`canvas-info-hide-${key}`));
        };
    }

    root.CanvasInfoMetrics = { attach };
})(window);

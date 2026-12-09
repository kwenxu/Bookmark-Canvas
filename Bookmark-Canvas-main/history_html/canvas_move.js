/* Canvas moves retain object identity and are committed only at a chosen destination. */
(function setupCanvasMove(global) {
    'use strict';
    const key = 'bcs:canvas-pending-move:v1';
    let pointer = null;
    let busy = false;
    const message = (zh, en, type) => {
        const value = String(global.currentLang || 'zh_CN').toLowerCase().startsWith('en') ? en : zh;
        if (typeof showCanvasToast === 'function') showCanvasToast(value, type || 'success');
        else if (typeof showToast === 'function') showToast(value);
    };
    function pending() {
        try {
            const value = JSON.parse(localStorage.getItem(key) || 'null');
            return value && ['temporary', 'md-node', 'permanent', 'permanent-copy'].includes(value.type) &&
                (value.type === 'permanent' || typeof value.id === 'string' && value.id) ? value : null;
        } catch (_) { return null; }
    }
    function prepare(target) {
        if (busy || !target) return false;
        const type = target.type;
        const id = type === 'temporary' ? target.sectionId : type === 'md-node' ? target.nodeId :
            type === 'permanent-copy' ? (target.copyId || target.sectionElement?.dataset.permanentSectionCopyId) : '';
        if (!['temporary', 'md-node', 'permanent', 'permanent-copy'].includes(type) || (type !== 'permanent' && !id)) return false;
        const data = { type, id: String(id || ''), token: Date.now() + '-' + Math.random().toString(36).slice(2) };
        const resolved = resolve(data);
        if (!resolved || (resolved.data && resolved.data.locked)) {
            message('元素不存在或已锁定', 'The item is missing or locked', 'error');
            return false;
        }
        try { localStorage.setItem(key, JSON.stringify(data)); } catch (_) {
            message('无法保存待移动状态', 'Could not save the pending move', 'error');
            return false;
        }
        message('已标记待移动；在画布空白处右键确认移动', 'Ready to move; right-click an empty canvas position to confirm');
        return true;
    }
    function cancel() {
        if (busy) return;
        try { localStorage.removeItem(key); } catch (_) { return; }
        message('已取消待移动', 'Pending move cancelled');
    }
    function resolve(move) {
        const state = global.CanvasModule && global.CanvasModule.CanvasState;
        if (!state) return null;
        if (move.type === 'temporary' || move.type === 'md-node') {
            const items = move.type === 'temporary' ? state.tempSections : state.mdNodes;
            const data = (items || []).find(item => item && String(item.id) === move.id);
            return data ? { data, element: document.getElementById(data.id) } : null;
        }
        const element = move.type === 'permanent' ? document.getElementById('permanentSection') :
            Array.from(document.querySelectorAll('.permanent-bookmark-section')).find(el => el.dataset.permanentSectionCopyId === move.id);
        return element ? { element, data: null } : null;
    }
    async function commit(x, y) {
        const move = pending();
        if (!move || busy || !Number.isFinite(x) || !Number.isFinite(y)) return false;
        const source = resolve(move);
        if (!source || (source.data && source.data.locked)) {
            message('待移动元素不存在或已锁定，请取消后重新选择', 'The pending item is missing or locked; cancel and select another', 'error');
            return false;
        }
        const startX = source.data ? Number(source.data.x) || 0 : parseFloat(source.element.style.left) || 0;
        const startY = source.data ? Number(source.data.y) || 0 : parseFloat(source.element.style.top) || 0;
        const position = typeof getGridSnappedCanvasPosition === 'function' ? getGridSnappedCanvasPosition(x, y) : { x, y };
        const dx = position.x - startX, dy = position.y - startY;
        const children = source.data && source.data.subtype === 'card-group' && global.__BCSCardGroup
            ? global.__BCSCardGroup.collectCardGroupChildElementsRecursive(source.data) : [];
        busy = true;
        try {
            const changed = [];
            const moveOne = (data, element, left, top, permanent) => {
                if (data && !permanent) { data.x = left; data.y = top; changed.push(data.id); }
                if (element) { element.style.left = left + 'px'; element.style.top = top + 'px'; }
                if (permanent && element && typeof savePermanentSectionPosition === 'function') {
                    savePermanentSectionPosition(element);
                    if (typeof __getPermanentSectionCanvasNodeId === 'function') changed.push(__getPermanentSectionCanvasNodeId(element));
                }
            };
            moveOne(source.data, source.element, position.x, position.y, !source.data);
            children.forEach(child => moveOne(child.data, child.element, child.startX + dx, child.startY + dy, child.type === 'permanent-section'));
            if (typeof saveCanvasManifestOnly === 'function') await Promise.resolve(saveCanvasManifestOnly({ immediate: true }));
            try { if (typeof scheduleEdgesRender === 'function') scheduleEdgesRender(0); } catch (_) {}
            try { if (typeof scheduleBoundsUpdate === 'function') scheduleBoundsUpdate(); } catch (_) {}
            try { if (typeof scheduleScrollbarUpdate === 'function') scheduleScrollbarUpdate(); } catch (_) {}
            try { if (typeof __scheduleCardGroupMembershipRefreshForNodeIds === 'function') __scheduleCardGroupMembershipRefreshForNodeIds(changed); } catch (_) {}
            try { if (global.__BCSCardGroup && global.__BCSCardGroup.updateHierarchy) global.__BCSCardGroup.updateHierarchy(); } catch (_) {}
            // Do not clear a newer selection made in another page while saving.
            const current = pending();
            if (current && current.token === move.token) localStorage.removeItem(key);
            message('已移动到目标位置', 'Moved to the selected position');
            return true;
        } catch (error) {
            console.error('[Canvas move]', error);
            message('移动保存失败，待移动状态仍保留', 'Could not save the move; the pending item is retained', 'error');
            return false;
        } finally {
            children.forEach(child => { if (child.element) child.element.style.transition = ''; });
            busy = false;
        }
    }
    function targetFromElement(element) {
        if (!element || !element.closest) return null;
        const card = element.closest('.card-group-canvas-node, .md-canvas-node, .temp-canvas-node, .permanent-bookmark-section');
        if (!card) return null;
        if (card.classList.contains('card-group-canvas-node') || card.classList.contains('md-canvas-node')) return { type: 'md-node', nodeId: card.id };
        if (card.classList.contains('temp-canvas-node')) return { type: 'temporary', sectionId: card.id };
        const copyId = card.dataset.permanentSectionCopyId;
        return { type: copyId ? 'permanent-copy' : 'permanent', copyId, sectionElement: card };
    }
    document.addEventListener('pointermove', event => {
        const workspace = document.getElementById('canvasWorkspace');
        if (!workspace || !workspace.contains(event.target)) { pointer = null; return; }
        pointer = { x: event.clientX, y: event.clientY, target: targetFromElement(event.target) };
    }, { passive: true });
    document.addEventListener('keydown', event => {
        if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey || event.isComposing || event.repeat) return;
        const active = document.activeElement;
        if (active && (active.isContentEditable || active.closest('input, textarea, select, [contenteditable="true"]'))) return;
        if (!pointer) return;
        const pressed = event.code === 'KeyX' ? 'x' : event.code === 'KeyV' ? 'v' : String(event.key || '').toLowerCase();
        if (pressed === 'x' && pointer.target && prepare(pointer.target)) {
            event.preventDefault(); event.stopImmediatePropagation();
        } else if (pressed === 'v' && !pointer.target && pending()) {
            const position = typeof __resolveCanvasContextMenuPositionFromEvent === 'function'
                ? __resolveCanvasContextMenuPositionFromEvent({ clientX: pointer.x, clientY: pointer.y }) : null;
            if (position) { event.preventDefault(); event.stopImmediatePropagation(); void commit(position.left, position.top); }
        }
    }, true);
    global.CanvasMove = { pending, prepare, commit, cancel };
})(window);

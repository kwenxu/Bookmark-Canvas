(function (root) {
    'use strict';
    const api = root.chrome || root.browser;
    const KEY = 'bcs_maintenance_reminder_v1';
    const MAX_DELAY = 2147483647;
    if (!api?.runtime?.sendMessage || !api?.storage?.onChanged) return;
    let state, timer, region, toast, announcement, previousFocus, opening = false, refreshing = false, stateVersion = 0;
    const zh = () => typeof currentLang === 'undefined' || currentLang !== 'en';
    const t = (cn, en) => zh() ? cn : en;
    const command = async (name, extra = {}) => {
        const result = await api.runtime.sendMessage({ action: 'bcs-maintenance-reminder', command: name, ...extra });
        if (!result?.success) throw new Error(result?.error || 'reminder-unavailable');
        return result.state;
    };
    function hide(restoreFocus = false) {
        if (!toast) return;
        const focused = toast.contains(document.activeElement);
        if (typeof toast.hidePopover === 'function' && toast.matches(':popover-open')) toast.hidePopover();
        toast.hidden = true;
        if (restoreFocus && focused && previousFocus?.isConnected) previousFocus.focus();
    }
    function show() {
        if (!toast || opening || document.visibilityState === 'hidden' || document.querySelector('dialog:modal')) return;
        if (toast.hidden) {
            previousFocus = document.activeElement;
            toast.hidden = false;
            if (typeof toast.showPopover === 'function') toast.showPopover();
            const message = t('定期清理提醒已到期，可按需查看未收藏书签的追踪记录。', 'Your scheduled cleanup reminder is due. Review tracking records for unbookmarked URLs if needed.');
            if (typeof document.ariaNotify === 'function') document.ariaNotify(`${message} ${t('有可用操作。', 'Actions available.')}`);
            else announcement.textContent = `${message} ${t('有可用操作。', 'Actions available.')}`;
        }
    }
    function update() {
        clearTimeout(timer);
        if (!state) return;
        if (state.enabled === false || !Number.isFinite(state.nextDueAt)) { hide(true); return; }
        const delay = state.nextDueAt - Date.now();
        if (delay <= 0) show();
        else {
            hide(true);
            timer = setTimeout(update, Math.min(delay, MAX_DELAY));
        }
    }
    async function refresh() {
        if (refreshing) return;
        refreshing = true;
        const version = stateVersion;
        try { const result = await command('read'); if (version === stateVersion) { state = result; update(); } }
        catch (error) { console.warn('[Maintenance reminder]', error); timer = setTimeout(refresh, 60000); }
        finally { refreshing = false; }
    }
    function build() {
        region = document.createElement('section');
        region.setAttribute('role', 'region');
        region.setAttribute('aria-label', t('提醒', 'Notifications'));
        announcement = document.createElement('span');
        announcement.className = 'maintenance-reminder-announcement';
        announcement.setAttribute('aria-live', 'polite');
        region.append(announcement);
        toast = document.createElement('div');
        toast.className = 'maintenance-reminder';
        toast.hidden = true;
        if (typeof toast.showPopover === 'function') toast.setAttribute('popover', 'manual');
        const title = document.createElement('strong');
        title.textContent = t('记录清理提醒', 'Tracking record reminder');
        const message = document.createElement('p');
        message.textContent = t('可以查看并按需清理已不在书签中的追踪记录。未确认前，下次打开页面仍会提醒。', 'Review and optionally clear tracking records for unbookmarked URLs. This reminder returns until acknowledged.');
        const actions = document.createElement('div'); actions.className = 'maintenance-reminder-actions';
        const view = document.createElement('button'); view.type = 'button'; view.textContent = t('查看清理', 'Review cleanup');
        const acknowledge = document.createElement('button'); acknowledge.type = 'button'; acknowledge.textContent = t('我知道了', 'Got it');
        const error = document.createElement('p'); error.className = 'maintenance-reminder-error'; error.setAttribute('role', 'status');
        view.addEventListener('click', async () => {
            if (opening) return;
            opening = true; hide();
            try {
                const opened = await root.CanvasInfoManage?.open({ section: 'maintenance', target: 'unbookmarked' });
                if (!opened) throw new Error('open-failed');
            } catch (_) { error.textContent = t('无法打开清理页面，请重试。', 'Unable to open cleanup. Please try again.'); }
            finally { opening = false; update(); }
        });
        acknowledge.addEventListener('click', async () => {
            acknowledge.disabled = true;
            try {
                const result = await command('acknowledge', { nextDueAt: state.nextDueAt, revision: state.revision || 0 });
                state = result; update();
            } catch (_) { error.textContent = t('确认失败，请重试。', 'Unable to acknowledge. Please try again.'); }
            finally { acknowledge.disabled = false; }
        });
        actions.append(view, acknowledge); toast.append(title, message, actions, error); region.append(toast); document.body.append(region);
        api.storage.onChanged.addListener((changes, area) => {
            if (area !== 'local' || !changes[KEY]) return;
            stateVersion++; state = changes[KEY].newValue; update();
        });
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
        document.addEventListener('close', event => { if (event.target instanceof HTMLDialogElement) update(); }, true);
        // A modal makes outside controls inert; keep the reminder pending until it closes.
        new MutationObserver(() => {
            if (document.querySelector('dialog:modal')) hide();
        }).observe(document.body, { attributes: true, subtree: true, attributeFilter: ['open'] });
        refresh();
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build, { once: true });
    else build();
})(window);

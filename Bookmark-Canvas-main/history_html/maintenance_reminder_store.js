// Shared by the service worker and the upgrade-compatible page fallback.
(function (root) {
    'use strict';
    const api = root.chrome || root.browser;
    const KEY = 'bcs_maintenance_reminder_v1';
    const LOCK = 'bcs-maintenance-reminder-state-v1';
    function dayStart(timestamp) {
        if (!Number.isFinite(timestamp) || timestamp <= 0) return NaN;
        const date = new Date(timestamp);
        date.setHours(0, 0, 0, 0);
        return date.getTime();
    }
    function monthsAfter(timestamp, months) {
        const date = new Date(timestamp), day = date.getDate();
        date.setDate(1);
        date.setMonth(date.getMonth() + months);
        date.setDate(Math.min(day, new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()));
        return dayStart(date.getTime());
    }
    async function getState() {
        const stored = (await api.storage.local.get(KEY))[KEY];
        const validSettings = stored && typeof stored.enabled === 'boolean' && Number.isInteger(stored.intervalMonths) &&
            stored.intervalMonths >= 1 && stored.intervalMonths <= 120 &&
            (!stored.enabled || (Number.isFinite(stored.nextDueAt) && stored.nextDueAt > 0));
        const oldDueDate = Number.isFinite(stored?.nextDueAt) && stored.nextDueAt > 0;
        if (validSettings && (stored.lastAcknowledgedAt || stored.cycleStartedAt || stored.initializedAt)) return stored;
        const now = Date.now();
        let state;
        if (validSettings || oldDueDate) {
            // Preserve the old deadline; the real historical start cannot be recovered.
            state = { ...stored, enabled: validSettings ? stored.enabled : true,
                intervalMonths: validSettings ? stored.intervalMonths : 6,
                initializedAt: stored.initializedAt || null, lastAcknowledgedAt: stored.lastAcknowledgedAt || null,
                cycleStartedAt: now, initializationSource: 'upgrade', revision: stored.revision || 0,
                nextDueAt: stored.nextDueAt ?? null };
        } else {
            state = { enabled: true, intervalMonths: 6, initializedAt: now, lastAcknowledgedAt: null,
                cycleStartedAt: now, initializationSource: 'initial', revision: 0, nextDueAt: monthsAfter(now, 6) };
        }
        await api.storage.local.set({ [KEY]: state });
        return state;
    }
    async function execute(command, message = {}) {
        if (typeof root.navigator?.locks?.request !== 'function') throw new Error('reminder-lock-unavailable');
        return root.navigator.locks.request(LOCK, async () => {
            const state = await getState();
            if (command === 'read') return state;
            if (command === 'configure' || command === 'configure-patch') {
                const hasEnabled = Object.hasOwn(message, 'enabled');
                const hasInterval = Object.hasOwn(message, 'intervalMonths');
                if ((!hasEnabled && !hasInterval) || (command === 'configure' && (!hasEnabled || !hasInterval)) ||
                    (hasEnabled && typeof message.enabled !== 'boolean') ||
                    (hasInterval && (!Number.isInteger(message.intervalMonths) || message.intervalMonths < 1 || message.intervalMonths > 120))) throw new Error('invalid-reminder-settings');
                const enabled = hasEnabled ? message.enabled : state.enabled;
                const intervalMonths = hasInterval ? message.intervalMonths : state.intervalMonths;
                if (state.enabled === enabled && state.intervalMonths === intervalMonths) return state;
                const anchor = state.lastAcknowledgedAt || state.cycleStartedAt || state.initializedAt || Date.now();
                const updated = { ...state, enabled, intervalMonths, cycleStartedAt: anchor,
                    revision: (state.revision || 0) + 1, nextDueAt: enabled ? monthsAfter(anchor, intervalMonths) : null };
                await api.storage.local.set({ [KEY]: updated });
                return updated;
            }
            if (command !== 'acknowledge' && command !== 'acknowledge-day') throw new Error('invalid-reminder-command');
            if (!state.enabled || message.nextDueAt !== state.nextDueAt || (message.revision ?? 0) !== (state.revision || 0) || Date.now() < dayStart(state.nextDueAt)) return state;
            const now = Date.now();
            const updated = { ...state, lastAcknowledgedAt: now, cycleStartedAt: now,
                revision: (state.revision || 0) + 1, nextDueAt: monthsAfter(now, state.intervalMonths) };
            await api.storage.local.set({ [KEY]: updated });
            return updated;
        });
    }
    async function send(command, values = {}) {
        const result = await api.runtime.sendMessage({ action: 'bcs-maintenance-reminder', command, ...values });
        if (result?.success && result.state) return result.state;
        // Before an unpacked extension is reloaded, its old worker can reject the new action.
        // Use the same shared, cross-context lock as the updated worker, never an unlocked write.
        if (result?.error === 'Unsupported action' || (['configure-patch', 'acknowledge-day'].includes(command) && result?.error === 'invalid-reminder-command')) return execute(command, values);
        throw new Error(result?.error || 'reminder-unavailable');
    }
    root.BookmarkCanvasMaintenanceStore = { execute, send, dayStart };
})(globalThis);

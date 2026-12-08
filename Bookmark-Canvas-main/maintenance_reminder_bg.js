// Serialize reminder state changes from every canvas document.
const api = globalThis.chrome || globalThis.browser;
const KEY = 'bcs_maintenance_reminder_v1';
let queue = Promise.resolve();
function monthsAfter(timestamp, months) {
    const date = new Date(timestamp);
    const day = date.getDate();
    date.setDate(1);
    date.setMonth(date.getMonth() + months);
    const last = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
    date.setDate(Math.min(day, last));
    return date.getTime();
}
function run(task) {
    const result = queue.then(task);
    queue = result.catch(() => {});
    return result;
}
async function getState() {
    const data = await api.storage.local.get(KEY);
    const stored = data[KEY];
    if (stored && typeof stored.enabled === 'boolean' && Number.isInteger(stored.intervalMonths) && stored.intervalMonths >= 1 && stored.intervalMonths <= 120 &&
        (!stored.enabled || (Number.isFinite(stored.nextDueAt) && stored.nextDueAt > 0))) return stored;
    // The original release saved only the due date. Preserve it without guessing its anchor.
    if (Number.isFinite(stored?.nextDueAt) && stored.nextDueAt > 0) {
        return { enabled: true, intervalMonths: 6, initializedAt: null, lastAcknowledgedAt: null, cycleStartedAt: null, revision: 0, nextDueAt: stored.nextDueAt };
    }
    const now = Date.now();
    const state = { enabled: true, intervalMonths: 6, initializedAt: now, lastAcknowledgedAt: null, cycleStartedAt: now, revision: 0, nextDueAt: monthsAfter(now, 6) };
    await api.storage.local.set({ [KEY]: state });
    return state;
}
api.runtime.onInstalled.addListener(() => { run(getState).catch(error => console.warn('[Maintenance reminder]', error)); });
api.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== api.runtime.id || message?.action !== 'bcs-maintenance-reminder') return;
    run(async () => {
        const state = await getState();
        if (message.command === 'read') return state;
        if (message.command === 'configure') {
            if (typeof message.enabled !== 'boolean' || !Number.isInteger(message.intervalMonths) || message.intervalMonths < 1 || message.intervalMonths > 120) throw new Error('invalid-reminder-settings');
            if (state.enabled === message.enabled && state.intervalMonths === message.intervalMonths) return state;
            // Old installations have no recorded anchor; start a new cycle only when settings change.
            const anchor = state.lastAcknowledgedAt || state.cycleStartedAt || state.initializedAt || Date.now();
            const updated = { ...state, enabled: message.enabled, intervalMonths: message.intervalMonths, cycleStartedAt: anchor, revision: (state.revision || 0) + 1,
                nextDueAt: message.enabled ? monthsAfter(anchor, message.intervalMonths) : null };
            await api.storage.local.set({ [KEY]: updated });
            return updated;
        }
        if (message.command !== 'acknowledge') throw new Error('invalid-reminder-command');
        if (!state.enabled || message.nextDueAt !== state.nextDueAt || (message.revision ?? 0) !== (state.revision || 0) || Date.now() < state.nextDueAt) return state;
        const now = Date.now();
        const updated = { ...state, lastAcknowledgedAt: now, cycleStartedAt: now, revision: (state.revision || 0) + 1, nextDueAt: monthsAfter(now, state.intervalMonths) };
        await api.storage.local.set({ [KEY]: updated });
        return updated;
    }).then(state => respond({ success: true, state }), error => respond({ success: false, error: error.message }));
    return true;
});

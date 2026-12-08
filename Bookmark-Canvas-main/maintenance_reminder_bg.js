import './history_html/maintenance_reminder_store.js';
const api = globalThis.chrome || globalThis.browser;
api.runtime.onInstalled.addListener(() => {
    globalThis.BookmarkCanvasMaintenanceStore.execute('read').catch(error => console.warn('[Maintenance reminder]', error));
});
api.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== api.runtime.id || message?.action !== 'bcs-maintenance-reminder') return;
    globalThis.BookmarkCanvasMaintenanceStore.execute(message.command, message)
        .then(state => respond({ success: true, state }), error => respond({ success: false, error: error.message }));
    return true;
});

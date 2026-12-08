// A shared exclusive lock mock for Node versions without navigator.locks.
function createLockManager() {
    const queues = new Map();
    return { request(name, callback) {
        const previous = queues.get(name) || Promise.resolve();
        const next = previous.then(callback);
        const tail = next.catch(() => {});
        queues.set(name, tail);
        tail.finally(() => { if (queues.get(name) === tail) queues.delete(name); });
        return next;
    } };
}
module.exports = { createLockManager };

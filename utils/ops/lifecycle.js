'use strict';

const { errorCode } = require('./monitor');

// Do not put a timeout on individual writes. A single process deadline covers
// the complete stop, including work that started before the signal arrived.
function createLifecycle({ stop = {}, flush = {}, close = {}, report = console.error } = {}) {
    const active = new Set();
    let stopping = false, finished;
    function run(work) {
        if (stopping) return Promise.resolve();
        const task = Promise.resolve().then(work);
        active.add(task);
        const done = () => active.delete(task);
        task.then(done, done);
        return task;
    }
    function shutdown() {
        if (finished) return finished;
        stopping = true;
        finished = Promise.resolve().then(async () => {
            const failures = [];
            async function attempt([name, work]) {
                try { await work(); }
                catch (error) {
                    failures.push(name);
                    report('[SHUTDOWN]', name, errorCode(error));
                }
            }
            // Quiesce producers while accepted work still has the DB and gateway.
            await Promise.all([...Object.entries(stop).map(attempt), Promise.allSettled([...active])]);
            await Promise.all(Object.entries(flush).map(attempt));
            // Release transports in dependency order. One failure must not skip Mongo.
            for (const item of Object.entries(close)) await attempt(item);
            return failures;
        });
        return finished;
    }
    return { run, shutdown, get stopping() { return stopping; } };
}

function bindProcess(lifecycle, proc = process, { timeoutMs = 20000, report = console.error } = {}) {
    let quitting = false, exited = false;
    function rejected(error) {
        report('[PROCESS] unhandledRejection', errorCode(error));
    }
    function signal() {
        if (quitting) return;
        quitting = true;
        function finish(code) {
            if (exited) return;
            exited = true;
            clearTimeout(limit);
            proc.exit(code);
        }
        const limit = setTimeout(() => {
            report('[SHUTDOWN] timeout');
            finish(1);
        }, timeoutMs);
        lifecycle.shutdown().then(failures => {
            finish(failures.length ? 1 : (proc.exitCode || 0));
        }, error => {
            report('[SHUTDOWN]', errorCode(error));
            finish(1);
        });
    }
    proc.on('unhandledRejection', rejected);
    proc.on('SIGINT', signal);
    proc.on('SIGTERM', signal);
    return () => {
        proc.off('unhandledRejection', rejected);
        proc.off('SIGINT', signal);
        proc.off('SIGTERM', signal);
    };
}

function closeServer(server) {
    if (!server) return;
    return new Promise((resolve, reject) => {
        server.close(error => {
            if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') reject(error);
            else resolve();
        });
        server.closeIdleConnections?.();
    });
}

module.exports = { createLifecycle, bindProcess, closeServer };

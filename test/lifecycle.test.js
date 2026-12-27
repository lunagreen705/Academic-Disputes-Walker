'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { spawn } = require('node:child_process');
const { createServer } = require('node:http');
const { setImmediate: turn } = require('node:timers/promises');
const { createLifecycle, bindProcess, closeServer } = require('../utils/ops/lifecycle');

test('stop admission immediately and drain both accepted work and producers before flushing', async () => {
    const events = [];
    let releaseTask, releaseJob;
    const lifecycle = createLifecycle({
        stop: { jobs: () => new Promise(resolve => { releaseJob = resolve; }) },
        flush: { log: () => events.push('log') },
        close: { discord: () => events.push('discord'), db: () => events.push('db') }
    });
    const task = lifecycle.run(() => new Promise(resolve => { releaseTask = resolve; }));
    const end = lifecycle.shutdown();
    assert.equal(lifecycle.shutdown(), end);
    await lifecycle.run(() => events.push('late'));
    await turn();
    releaseJob();
    await turn();
    assert.deepEqual(events, []);
    releaseTask(42);
    assert.equal(await task, 42);
    assert.deepEqual(await end, []);
    assert.deepEqual(events, ['log', 'discord', 'db']);
});

test('failures leave unrelated cleanup intact and logs exclude payloads', async () => {
    const proc = new EventEmitter(), output = [], closed = [], exit = once(proc, 'exit');
    proc.exit = code => proc.emit('exit', code);
    const error = Object.assign(Error('secret'), { code: 'EIO' });
    const report = (...fields) => output.push(fields.join(' '));
    const lifecycle = createLifecycle({
        report,
        flush: { reminders: () => { throw error; }, log: () => closed.push('log') },
        close: { voice: async () => { throw error; }, database: () => closed.push('db') }
    });
    const unbind = bindProcess(lifecycle, proc, { report });
    proc.emit('unhandledRejection', error);
    proc.emit('SIGINT');
    proc.emit('SIGTERM');
    assert.deepEqual(await exit, [1]);
    assert.deepEqual(await lifecycle.shutdown(), ['reminders', 'voice']);
    assert.deepEqual(closed, ['log', 'db']);
    assert.equal(output.length, 3);
    assert.ok(output.every(line => line.endsWith('EIO') && !line.includes('secret')));
    unbind();
    assert.deepEqual(proc.eventNames(), []);
});

test('single process deadline bounds a stuck drain, even after repeated signals', async () => {
    const proc = new EventEmitter(), codes = [];
    let release;
    const exit = once(proc, 'exit');
    proc.exit = code => { codes.push(code); proc.emit('exit'); };
    const lifecycle = createLifecycle({ flush: { stuck: () => new Promise(resolve => { release = resolve; }) } });
    const unbind = bindProcess(lifecycle, proc, { timeoutMs: 10, report() {} });
    proc.emit('SIGTERM');
    proc.emit('SIGINT');
    await exit;
    release();
    await lifecycle.shutdown();
    await turn();
    assert.deepEqual(codes, [1]);
    unbind();
});

test('HTTP closing waits for the current response and tolerates an inactive listener', async t => {
    let respond;
    const ready = new Promise(resolve => { respond = resolve; });
    const server = createServer((req, res) => respond(() => res.end('done')));
    t.after(() => server.closeAllConnections());
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const request = fetch('http://127.0.0.1:' + server.address().port, { headers: { connection: 'close' } });
    const finish = await ready;
    let closed = false;
    const stopped = closeServer(server).then(() => { closed = true; });
    await turn();
    assert.equal(closed, false);
    assert.equal(server.listening, false);
    finish();
    assert.equal(await (await request).text(), 'done');
    await stopped;
    await closeServer(server);
});

test('a real SIGTERM writes the in-flight result before exit', {
    skip: process.platform === 'win32', timeout: 10000
}, async t => {
    const child = spawn(process.execPath, ['-e', `
        const { createLifecycle, bindProcess } = require('./utils/ops/lifecycle');
        const { writeSync } = require('node:fs');
        const phases = [];
        let finish;
        const life = createLifecycle({
            stop: { input() { setTimeout(finish, 15); } },
            flush: { save() { phases.push('saved'); } },
            close: { db() { writeSync(1, phases.join(',') + ',closed'); } }
        });
        bindProcess(life);
        life.run(() => new Promise(resolve => {
            finish = () => { phases.push('received'); resolve(); };
            process.send('ready');
        }));
        setInterval(() => {}, 1000);
    `], { cwd: require('node:path').join(__dirname, '..'), stdio: ['ignore', 'pipe', 'inherit', 'ipc'] });
    t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
    let output = '';
    child.stdout.on('data', text => { output += text; });
    const exited = once(child, 'close');
    await once(child, 'message');
    child.kill('SIGTERM');
    assert.deepEqual(await exited, [0, null]);
    assert.equal(output, 'received,saved,closed');
});

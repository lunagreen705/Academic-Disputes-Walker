'use strict';
const { timingSafeEqual } = require('node:crypto');
const path = require('node:path');

function install(app, ops, token) {
    if (!/^[A-Za-z0-9_-]{43,128}$/.test(token)) {
        console.warn('[ OPS ] 後台未啟用，請設定 32 位元組隨機金鑰的 base64url 值。');
        return false;
    }
    const expected = Buffer.from('Bearer ' + token);
    app.use('/admin', (req, res, next) => {
        res.set({
            'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; object-src 'none'",
            'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY'
        });
        if (!req.secure && req.get('x-forwarded-proto') !== 'https' &&
            !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) {
            return res.status(403).end();
        }
        next();
    });
    for (const file of ['index.html', 'admin.js', 'admin.css']) {
        app.get(file === 'index.html' ? '/admin' : '/admin/' + file, (_, res) =>
            res.sendFile(path.resolve(__dirname, '../../web/admin', file)));
    }
    app.use('/admin/api', (req, res, next) => {
        const input = Buffer.from(req.get('authorization') || '');
        if (input.length !== expected.length || !timingSafeEqual(input, expected)) return res.status(401).end();
        next();
    });
    app.get('/admin/api/status', (_, res) => res.json(ops.snapshot()));
    app.post('/admin/api/retry/:service', (req, res) => {
        if (!ops.retry(req.params.service)) return res.status(409).end();
        res.status(202).end();
    });
    return true;
}
module.exports = { install };

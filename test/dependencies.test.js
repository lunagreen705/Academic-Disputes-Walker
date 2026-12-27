'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');

test('Riffy extracts a recommendation with its installed DOM parser', async t => {
    // Replace the HTTP boundary only. Riffy must load its own jsdom dependency.
    const fromRiffy = createRequire(require.resolve('riffy'));
    const { autoPlay } = fromRiffy('./functions/autoPlay');
    t.mock.method(fromRiffy('undici'), 'fetch', async () => new Response(
        '<div data-testid="track-internal-link-recommender"><a href="/track/example">Next</a></div>'
    ));
    assert.equal(await autoPlay('https://example.invalid/', 'spotify'),
        'https://open.spotify.com/track/example');
});

test('scheduler accepts the reminder, rain and Taipei daily schedules', async t => {
    const cron = require('node-cron');
    for (const expression of ['*/15 * * * * *', '*/5 * * * *', '0 8 * * *']) {
        const task = cron.schedule(expression, () => {}, { timezone: 'Asia/Taipei' });
        t.after(() => task.destroy());
        assert.ok(task.getNextRun() instanceof Date);
        await task.stop();
        assert.equal(task.getStatus(), 'stopped');
    }
});

test('Drive v3 supports library reads and OAuth uploads without real credentials', () => {
    const { google } = require('googleapis');
    const auth = new google.auth.GoogleAuth({ scopes: ['https://www.googleapis.com/auth/drive.readonly'] });
    const drive = google.drive({ version: 'v3', auth });
    assert.equal(typeof drive.files.list, 'function');
    const oauth = new google.auth.OAuth2('test', 'test', 'https://example.invalid/callback');
    assert.equal(typeof google.drive({ version: 'v3', auth: oauth }).files.create, 'function');
    const url = new URL(oauth.generateAuthUrl({ scope: ['https://www.googleapis.com/auth/drive.file'] }));
    assert.equal(url.searchParams.get('redirect_uri'), 'https://example.invalid/callback');
});

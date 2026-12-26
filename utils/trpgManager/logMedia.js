'use strict';

const { randomBytes } = require('node:crypto');

const maxDownload = 8 * 1024 * 1024;
const maxStored = 600 * 1024;
const imageId = /^[a-f0-9]{32}$/;

function attachmentsOf(message) {
    return [...(message.attachments?.values() || [])].filter(file =>
        /^image\//i.test(file.contentType || '') || /\.(jpe?g|png|webp|gif)$/i.test(file.name || ''));
}

function isDiscordImage(url) {
    const u = new URL(url);
    return ['https://cdn.discordapp.com', 'https://media.discordapp.net'].includes(u.origin) &&
        !u.username && !u.password && /^\/attachments\/\d+\/\d+\/[^/]+$/.test(u.pathname);
}

async function download(file, signal, request) {
    if (!isDiscordImage(file.url) || file.size > maxDownload) throw Error('Invalid attachment');
    const response = await request(file.url, { signal, redirect: 'error', credentials: 'omit' });
    if (!response.ok || Number(response.headers.get('content-length')) > maxDownload) {
        await response.body?.cancel();
        throw Error('Cannot download image');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
        size += chunk.length;
        if (size > maxDownload) throw Error('Attachment too large');
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}

async function normalize(input) {
    // Never pass XML/SVG or other document types to the image decoder.
    const header = input.subarray(0, 12).toString('hex');
    if (!/^(ffd8ff|89504e470d0a1a0a|47494638(37|39)61|52494646.{8}57454250)/.test(header)) {
        throw Error('Invalid image');
    }
    const sharp = require('sharp');
    const source = sharp(input, { limitInputPixels: 24000000, pages: 1, failOn: 'error' }).rotate();
    const info = await source.metadata();
    const resize = side => source.clone().resize(side, side, { fit: 'inside', withoutEnlargement: true });
    if (info.hasAlpha || info.format === 'png') {
        const png = await resize(1920).png().toBuffer({ resolveWithObject: true });
        if (png.data.length <= maxStored) return png;
    }
    for (const side of [1920, 1280, 800]) {
        const jpg = await resize(side).flatten({ background: '#fff' }).jpeg({ quality: 84 })
            .toBuffer({ resolveWithObject: true });
        if (jpg.data.length <= maxStored) return jpg;
    }
    throw Error('Cannot fit image');
}

// Store bytes with the event so a retry, duplicate or restart cannot orphan its pictures.
// At most 10 × 600 KiB + base64 overhead, below MongoDB's 16 MiB document limit.
async function captureImages(files, request = fetch) {
    const images = files.map(file => ({
        id: randomBytes(16).toString('hex'),
        name: (file.name || '圖片').replace(/[\x00-\x1f]/g, '').slice(0, 150),
        spoiler: Boolean(file.spoiler || file.name?.startsWith('SPOILER_')),
        available: false, width: 0, height: 0, mime: 'image/jpeg'
    }));
    const imageData = {};
    const signal = AbortSignal.timeout(12000);
    let next = 0;
    async function worker() {
        while (next < Math.min(files.length, 10) && !signal.aborted) {
            const i = next++;
            try {
                const { data, info } = await normalize(await download(files[i], signal, request));
                const image = images[i];
                imageData[image.id] = data.toString('base64');
                Object.assign(image, {
                    available: true, width: info.width, height: info.height, mime: 'image/' + info.format
                });
            } catch {
                // Preserve a missing-image marker. Never log Discord signed URLs.
            }
        }
    }
    await Promise.all([worker(), worker()]);
    return { images, imageData };
}

function validImage(image) {
    return image.available === true && imageId.test(image.id) && ['image/png', 'image/jpeg'].includes(image.mime);
}

async function readImages(collection, row) {
    const { guildId, channelId, sessionId, _id } = row;
    const stored = await collection.findOne({ guildId, channelId, sessionId, _id, type: { $ne: 'note' } },
        { projection: { imageData: 1 } });
    return stored?.imageData || {};
}

module.exports = { attachmentsOf, captureImages, validImage, readImages, imageId };

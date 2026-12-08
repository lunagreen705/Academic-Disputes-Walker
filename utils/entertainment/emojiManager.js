
const fetch = require('node-fetch');

// ========== 快取設定 ==========

const CACHE_TTL = 10 * 60 * 1000;
const MAX_CACHE_SIZE = 32;
const MAX_IMAGE_SIZE = 1024 * 1024;

const imageCache = new Map();
const pendingRequests = new Map();

// ========== 查詢融合網址 ==========

async function getEmojiMixUrl(firstEmoji, secondEmoji) {

    const { default: mixer } = await import('emoji-mixer');

    return mixer(firstEmoji, secondEmoji) || null;

}

// ========== 移除單一快取 ==========

function removeCachedImage(url) {

    const cached = imageCache.get(url);

    if (!cached) return;

    clearTimeout(cached.timer);
    imageCache.delete(url);

}

// ========== 讀取快取 ==========

function getCachedImage(url) {

    const cached = imageCache.get(url);

    if (!cached) return null;

    if (Date.now() >= cached.expiresAt) {

        removeCachedImage(url);
        return null;

    }

    // 更新最近使用順序，但不延長保存期限
    imageCache.delete(url);
    imageCache.set(url, cached);

    return cached.buffer;

}

// ========== 儲存快取 ==========

function cacheImage(url, buffer) {

    removeCachedImage(url);

    const timer = setTimeout(() => {

        if (imageCache.get(url)?.timer === timer) {
            removeCachedImage(url);
        }

    }, CACHE_TTL);

    timer.unref();

    imageCache.set(url, {

        buffer,
        expiresAt: Date.now() + CACHE_TTL,
        timer

    });

    // 超出容量時移除最久未使用的快取
    while (imageCache.size > MAX_CACHE_SIZE) {

        const oldestKey = imageCache.keys().next().value;

        removeCachedImage(oldestKey);

    }

}

// ========== 下載融合圖片 ==========

async function downloadImage(url) {

    // 限制圖片來源
    const parsedUrl = new URL(url);

    if (
        parsedUrl.origin !== 'https://www.gstatic.com' ||
        !parsedUrl.pathname.startsWith(
            '/android/keyboard/emojikitchen/'
        )
    ) {
        throw new Error('不允許的圖片來源');
    }

    const response = await fetch(url, {

        signal: AbortSignal.timeout(10000),
        size: MAX_IMAGE_SIZE,
        redirect: 'error'

    });

    if (!response.ok) {

        throw new Error(
            `圖片下載失敗：HTTP ${response.status}`
        );

    }

    const contentType =
        response.headers.get('content-type') || '';

    if (!contentType.startsWith('image/png')) {

        throw new Error('圖片格式不正確');

    }

    const buffer = await response.buffer();

    // 驗證 PNG 檔案標頭
    const pngSignature = Buffer.from([
        137, 80, 78, 71, 13, 10, 26, 10
    ]);

    if (!buffer.subarray(0, 8).equals(pngSignature)) {

        throw new Error('無效的 PNG 圖片');

    }

    cacheImage(url, buffer);

    return buffer;

}

// ========== 表情融合 ==========

async function combineEmoji(firstEmoji, secondEmoji) {

    const url = await getEmojiMixUrl(
        firstEmoji,
        secondEmoji
    );

    // 不支援的表情組合
    if (!url) return null;

    let buffer = getCachedImage(url);

    if (!buffer) {

        // 避免相同圖片被同時重複下載
        if (!pendingRequests.has(url)) {

            const request = downloadImage(url)
                .finally(() => {

                    pendingRequests.delete(url);

                });

            pendingRequests.set(url, request);

        }

        buffer = await pendingRequests.get(url);

    }

    return {

        url,
        buffer,
        filename: 'emoji-mix.png',
        firstEmoji,
        secondEmoji

    };

}

// ========== 清除全部圖片快取 ==========

function clearCache() {

    for (const url of imageCache.keys()) {

        removeCachedImage(url);

    }

}

// ========== 模組匯出 ==========

module.exports = {

    getEmojiMixUrl,
    combineEmoji,
    clearCache

};

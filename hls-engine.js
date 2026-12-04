(() => {
  const CONCURRENCY = 6;
  const MAX_RETRIES = 3;

  let activeAbortController = null;
  let isDownloading = false;
  const activeBlobUrls = new Set();

  function parseAttributes(str) {
    const attrs = {};
    const regex = /([A-Z0-9-]+)=("([^"]*)"|([^,]*))/g;
    let match;
    while ((match = regex.exec(str)) !== null) {
      attrs[match[1]] = match[3] !== undefined ? match[3] : match[4];
    }
    return attrs;
  }

  function resolveUrl(uri, baseUrl) {
    return new URL(uri.trim(), baseUrl).href;
  }

  async function smartFetch(url, options = {}) {
    try {
      const res = await fetch(url, { ...options, credentials: 'include' });
      if (res.ok) return res;
      if (res.status === 401 || res.status === 403) {
        const retryNoCred = await fetch(url, { ...options, credentials: 'omit' });
        if (retryNoCred.ok) return retryNoCred;
      }
      throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      const fallback = await fetch(url, { ...options, credentials: 'omit' });
      if (!fallback.ok) throw new Error(`HTTP ${fallback.status}`);
      return fallback;
    }
  }

  async function fetchWithRetry(url, options = {}, signal) {
    let lastErr;
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      try {
        return await smartFetch(url, { ...options, signal });
      } catch (err) {
        if (err.name === 'AbortError') throw err;
        lastErr = err;
        if (attempt < MAX_RETRIES) {
          await new Promise((r) => setTimeout(r, attempt * 450));
        }
      }
    }
    throw lastErr;
  }

  function parseMasterPlaylist(text, baseUrl) {
    const lines = text.split(/\r?\n/).map((l) => l.trim());
    const variants = [];
    const seen = new Set();

    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].startsWith('#EXT-X-STREAM-INF:')) continue;
      const attrs = parseAttributes(lines[i].slice('#EXT-X-STREAM-INF:'.length));

      let uri = '';
      for (let j = i + 1; j < lines.length; j++) {
        if (!lines[j]) continue;
        if (lines[j].startsWith('#')) break;
        uri = lines[j];
        i = j;
        break;
      }
      if (!uri) continue;

      const fullUrl = resolveUrl(uri, baseUrl);
      if (seen.has(fullUrl)) continue;
      seen.add(fullUrl);

      const bandwidth = parseInt(attrs.BANDWIDTH || attrs['AVERAGE-BANDWIDTH'] || '0', 10) || 0;
      const resolution = attrs.RESOLUTION || '';
      let height = 0;
      if (resolution.includes('x')) height = parseInt(resolution.split('x')[1], 10) || 0;

      let label = attrs.NAME || '';
      if (!label) {
        if (height > 0) label = `${height}p`;
        else if (bandwidth > 0) label = `${(bandwidth / 1000000).toFixed(1)} Mbps`;
        else label = `کیفیت ${variants.length + 1}`;
      }

      variants.push({ url: fullUrl, label, resolution, bandwidth, height });
    }

    variants.sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth));
    return variants;
  }

  function parseMediaPlaylist(text, baseUrl) {
    const lines = text.split(/\r?\n/).map((l) => l.trim());
    const segments = [];

    let mediaSequence = 0;
    let currentKey = null;
    let initMap = null;
    let isFmp4 = false;
    let totalDuration = 0;
    let pendingByteRange = null;
    let lastByteRangeEnd = 0;
    let expectSegment = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;

      if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
        mediaSequence = parseInt(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length), 10) || 0;
        continue;
      }

      if (line.startsWith('#EXT-X-KEY:')) {
        const attrs = parseAttributes(line.slice('#EXT-X-KEY:'.length));
        const method = (attrs.METHOD || 'NONE').toUpperCase();
        if (method === 'NONE') {
          currentKey = null;
        } else if (method === 'AES-128' && attrs.URI) {
          currentKey = {
            method,
            uri: resolveUrl(attrs.URI, baseUrl),
            ivHex: attrs.IV || null
          };
        } else {
          throw new Error(`این استریم دارای رمزنگاری DRM (${method}) است و قابل دانلود نیست.`);
        }
        continue;
      }

      if (line.startsWith('#EXT-X-MAP:')) {
        const attrs = parseAttributes(line.slice('#EXT-X-MAP:'.length));
        if (attrs.URI) {
          isFmp4 = true;
          let mapRange = null;
          if (attrs.BYTERANGE) {
            const [lenStr, offStr] = attrs.BYTERANGE.split('@');
            const len = parseInt(lenStr, 10);
            const start = offStr ? parseInt(offStr, 10) : 0;
            mapRange = { start, end: start + len - 1 };
          }
          initMap = { url: resolveUrl(attrs.URI, baseUrl), byteRange: mapRange, key: currentKey };
        }
        continue;
      }

      if (line.startsWith('#EXT-X-BYTERANGE:')) {
        const raw = line.slice('#EXT-X-BYTERANGE:'.length);
        const [lenStr, offStr] = raw.split('@');
        const len = parseInt(lenStr, 10);
        const start = offStr !== undefined ? parseInt(offStr, 10) : lastByteRangeEnd;
        const end = start + len - 1;
        lastByteRangeEnd = end + 1;
        pendingByteRange = { start, end };
        continue;
      }

      if (line.startsWith('#EXTINF:')) {
        const dur = parseFloat(line.slice('#EXTINF:'.length).split(',')[0]);
        if (!Number.isNaN(dur)) totalDuration += dur;
        expectSegment = true;
        continue;
      }

      if (line.startsWith('#')) continue;

      if (expectSegment || /\.(ts|m4s|mp4|aac|mp3|cmfv)(\?|$)/i.test(line)) {
        const segUrl = resolveUrl(line, baseUrl);
        if (/\.(m4s|mp4|cmfv)(\?|$)/i.test(segUrl)) isFmp4 = true;

        segments.push({
          index: segments.length,
          seq: mediaSequence + segments.length,
          url: segUrl,
          key: currentKey,
          byteRange: pendingByteRange
        });
        pendingByteRange = null;
        expectSegment = false;
      }
    }

    return {
      segments,
      initMap,
      isFmp4,
      totalDuration,
      isLive: !text.includes('#EXT-X-ENDLIST')
    };
  }

  function buildIvBytes(ivHex, seq) {
    const iv = new Uint8Array(16);
    if (ivHex) {
      const clean = ivHex.replace(/^0x/i, '').padStart(32, '0');
      for (let i = 0; i < 16; i++) iv[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
      return iv;
    }
    const view = new DataView(iv.buffer);
    view.setUint32(12, seq >>> 0, false);
    return iv;
  }

  async function inspectHls(url) {
    const res = await fetchWithRetry(url);
    const text = await res.text();
    const finalUrl = res.url || url;

    if (!text.includes('#EXTM3U')) {
      throw new Error('فایل دریافتی یک لیست پخش معتبر HLS (#EXTM3U) نیست.');
    }

    if (text.includes('#EXT-X-STREAM-INF')) {
      const variants = parseMasterPlaylist(text, finalUrl);
      if (variants.length === 0) throw new Error('هیچ کیفیت معتبری در این استریم یافت نشد.');
      return { ok: true, type: 'master', variants };
    }

    const media = parseMediaPlaylist(text, finalUrl);
    if (media.segments.length === 0) throw new Error('هیچ بخش ویدیویی در این استریم پیدا نشد.');

    return {
      ok: true,
      type: 'media',
      resolvedUrl: finalUrl,
      segmentCount: media.segments.length,
      durationSec: Math.round(media.totalDuration),
      isLive: media.isLive,
      isFmp4: media.isFmp4
    };
  }

  function reportHlsProgress(payload) {
    chrome.runtime.sendMessage({ target: 'background', type: 'HLS_PROGRESS', ...payload }).catch(() => {});
  }

  async function startHlsDownload(url, baseFilename) {
    if (isDownloading) throw new Error('یک دانلود HLS در حال انجام است.');

    isDownloading = true;
    activeAbortController = new AbortController();
    const { signal } = activeAbortController;

    try {
      reportHlsProgress({ phase: 'parsing', percent: 0, done: 0, total: 0, bytes: 0, filename: baseFilename });

      let targetUrl = url;
      let res = await fetchWithRetry(targetUrl, {}, signal);
      let text = await res.text();
      targetUrl = res.url || targetUrl;

      if (!text.includes('#EXTM3U')) throw new Error('لینک فرمت معتبر HLS ندارد.');

      if (text.includes('#EXT-X-STREAM-INF')) {
        const variants = parseMasterPlaylist(text, targetUrl);
        if (!variants.length) throw new Error('کیفیتی در لیست پخش یافت نشد.');
        targetUrl = variants[0].url;
        res = await fetchWithRetry(targetUrl, {}, signal);
        text = await res.text();
        targetUrl = res.url || targetUrl;
      }

      const media = parseMediaPlaylist(text, targetUrl);
      if (media.segments.length === 0) throw new Error('هیچ سگمنتی برای دانلود وجود ندارد.');

      const ext = media.isFmp4 ? 'mp4' : 'ts';
      const finalName = baseFilename.endsWith(`.${ext}`)
        ? baseFilename
        : `${baseFilename.replace(/\.(ts|mp4|m3u8)$/i, '')}.${ext}`;

      const keyCache = new Map();
      async function getCryptoKey(keyUri) {
        if (keyCache.has(keyUri)) return keyCache.get(keyUri);
        const keyRes = await fetchWithRetry(keyUri, {}, signal);
        const keyBuf = await keyRes.arrayBuffer();
        const cryptoKey = await crypto.subtle.importKey('raw', keyBuf, { name: 'AES-CBC' }, false, ['decrypt']);
        keyCache.set(keyUri, cryptoKey);
        return cryptoKey;
      }

      async function downloadSegmentBuffer(seg) {
        const headers = {};
        if (seg.byteRange) headers.Range = `bytes=${seg.byteRange.start}-${seg.byteRange.end}`;
        const segRes = await fetchWithRetry(seg.url, { headers }, signal);
        let buf = await segRes.arrayBuffer();

        if (seg.key && seg.key.method === 'AES-128') {
          const cryptoKey = await getCryptoKey(seg.key.uri);
          const iv = buildIvBytes(seg.key.ivHex, seg.seq || 0);
          buf = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, cryptoKey, buf);
        }
        return new Uint8Array(buf);
      }

      let initBytes = null;
      if (media.initMap) initBytes = await downloadSegmentBuffer(media.initMap);

      const total = media.segments.length;
      const chunks = new Array(total);
      let cursor = 0;
      let done = 0;
      let downloadedBytes = initBytes ? initBytes.byteLength : 0;
      let lastReportTime = 0;

      reportHlsProgress({ phase: 'downloading', percent: 0, done: 0, total, bytes: downloadedBytes, filename: finalName });

      async function worker() {
        while (true) {
          if (signal.aborted) return;
          const idx = cursor++;
          if (idx >= total) return;

          const data = await downloadSegmentBuffer(media.segments[idx]);
          chunks[idx] = data;
          done++;
          downloadedBytes += data.byteLength;

          const now = Date.now();
          if (done === total || now - lastReportTime > 160) {
            lastReportTime = now;
            reportHlsProgress({
              phase: 'downloading',
              percent: Math.round((done / total) * 100),
              done,
              total,
              bytes: downloadedBytes,
              filename: finalName
            });
          }
        }
      }

      const workers = Array.from({ length: Math.min(CONCURRENCY, total) }, () => worker());
      await Promise.all(workers);

      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

      reportHlsProgress({ phase: 'merging', percent: 100, done: total, total, bytes: downloadedBytes, filename: finalName });

      const blobParts = initBytes ? [initBytes, ...chunks] : chunks;
      const mime = media.isFmp4 ? 'video/mp4' : 'video/mp2t';
      const blob = new Blob(blobParts, { type: mime });
      const blobUrl = URL.createObjectURL(blob);
      activeBlobUrls.add(blobUrl);

      chrome.runtime.sendMessage({
        target: 'background',
        type: 'HLS_BLOB_READY',
        blobUrl,
        filename: finalName,
        bytes: blob.size
      }).catch(() => {});
    } catch (err) {
      if (err.name === 'AbortError') {
        chrome.runtime.sendMessage({ target: 'background', type: 'HLS_CANCELLED' }).catch(() => {});
      } else {
        chrome.runtime.sendMessage({
          target: 'background',
          type: 'HLS_ERROR',
          error: err.message || 'خطا در دانلود استریم HLS.'
        }).catch(() => {});
      }
    } finally {
      isDownloading = false;
      activeAbortController = null;
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.target !== 'offscreen-hls') return;

    if (msg.type === 'OFFSCREEN_HLS_INSPECT') {
      inspectHls(msg.url)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }

    if (msg.type === 'OFFSCREEN_HLS_START') {
      if (isDownloading) {
        sendResponse({ ok: false, error: 'دانلود دیگری در حال اجراست.' });
        return;
      }
      startHlsDownload(msg.url, msg.filename);
      sendResponse({ ok: true });
      return;
    }

    if (msg.type === 'OFFSCREEN_HLS_CANCEL') {
      if (activeAbortController) activeAbortController.abort();
      sendResponse({ ok: true });
      return;
    }

    if (msg.type === 'OFFSCREEN_HLS_REVOKE_BLOB') {
      if (msg.blobUrl && activeBlobUrls.has(msg.blobUrl)) {
        URL.revokeObjectURL(msg.blobUrl);
        activeBlobUrls.delete(msg.blobUrl);
      }
      sendResponse({ ok: true });
      return;
    }
  });
})();

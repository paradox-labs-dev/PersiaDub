const OFFSCREEN_PATH = 'offscreen.html';
const STATE_KEY = 'persiadub_session_state';
const HLS_STREAMS_KEY = 'persiadub_hls_streams';
const HLS_DL_KEY = 'persiadub_hls_download';

let state = {
  isDubbing: false,
  activeTabId: null,
  status: 'idle',
  error: '',
  showSubtitles: true,
  syncLagMs: null
};

let tabHlsStreams = {};
let hlsDownload = {
  active: false,
  phase: 'idle',
  percent: 0,
  done: 0,
  total: 0,
  bytes: 0,
  filename: '',
  error: ''
};

const pendingDownloadBlobs = new Map();
let creatingOffscreenPromise = null;

function drawRoundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function renderBrandIcon(size, isLive) {
  const canvas = new OffscreenCanvas(size, size);
  const ctx = canvas.getContext('2d');
  const pad = size * 0.06;
  const w = size - pad * 2;
  const r = size * 0.25;
  const c = size / 2;

  const bg = ctx.createLinearGradient(0, 0, size, size);
  if (isLive) {
    bg.addColorStop(0, '#071b3d');
    bg.addColorStop(0.55, '#1c39bb');
    bg.addColorStop(1, '#00a693');
  } else {
    bg.addColorStop(0, '#050814');
    bg.addColorStop(0.6, '#0d1e63');
    bg.addColorStop(1, '#1c39bb');
  }
  drawRoundedRect(ctx, pad, pad, w, w, r);
  ctx.fillStyle = bg;
  ctx.fill();

  const stroke = ctx.createLinearGradient(0, 0, size, size);
  stroke.addColorStop(0, '#22d3ee');
  stroke.addColorStop(1, '#2b54f6');
  ctx.lineWidth = Math.max(1.2, size * 0.065);
  ctx.strokeStyle = stroke;
  ctx.stroke();

  const outer = size * 0.29;
  const inner = size * 0.095;
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const rad = i % 2 === 0 ? outer : inner;
    const ang = (i * Math.PI) / 4 - Math.PI / 2;
    const x = c + Math.cos(ang) * rad;
    const y = c + Math.sin(ang) * rad;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  const starGrad = ctx.createLinearGradient(c - outer, c - outer, c + outer, c + outer);
  starGrad.addColorStop(0, '#ffffff');
  starGrad.addColorStop(1, '#38bdf8');
  ctx.fillStyle = starGrad;
  ctx.fill();

  ctx.strokeStyle = isLive ? '#67e8f9' : '#22d3ee';
  ctx.lineWidth = Math.max(1.1, size * 0.065);
  ctx.lineCap = 'round';
  const arcR = size * 0.34;
  ctx.beginPath();
  ctx.arc(c, c, arcR, -0.58, 0.58);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(c, c, arcR, Math.PI - 0.58, Math.PI + 0.58);
  ctx.stroke();

  if (isLive) {
    ctx.beginPath();
    ctx.arc(size * 0.78, size * 0.22, size * 0.11, 0, Math.PI * 2);
    ctx.fillStyle = '#22d3ee';
    ctx.fill();
  }
  return ctx.getImageData(0, 0, size, size);
}

function updateToolbarBrand() {
  const activeVisual = state.isDubbing || hlsDownload.active;
  try {
    chrome.action.setIcon({
      imageData: {
        16: renderBrandIcon(16, activeVisual),
        32: renderBrandIcon(32, activeVisual),
        48: renderBrandIcon(48, activeVisual)
      }
    });
  } catch (_) {}

  if (state.isDubbing) {
    chrome.action.setBadgeText({ text: 'LIVE' });
    chrome.action.setBadgeBackgroundColor({ color: '#1c39bb' });
    chrome.action.setBadgeTextColor?.({ color: '#22d3ee' });
  } else if (hlsDownload.active) {
    chrome.action.setBadgeText({ text: `${hlsDownload.percent}%` });
    chrome.action.setBadgeBackgroundColor({ color: '#008c7e' });
    chrome.action.setBadgeTextColor?.({ color: '#ffffff' });
  } else {
    chrome.action.setBadgeText({ text: '' });
  }
}

function sanitizeFilename(rawName) {
  const cleaned = (rawName || '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64);
  return cleaned || `persiadub-video-${Date.now()}`;
}

function formatStreamMeta(url) {
  let host = '';
  let label = 'playlist.m3u8';
  try {
    const parsed = new URL(url);
    host = parsed.hostname.replace(/^www\./, '');
    const parts = parsed.pathname.split('/').filter(Boolean);
    const last = parts[parts.length - 1] || 'playlist.m3u8';
    label = decodeURIComponent(last).slice(0, 36);
  } catch (_) {}
  return { host, label };
}

function scoreHlsUrl(url) {
  const u = url.toLowerCase();
  let score = 0;
  if (u.includes('master') || u.includes('index') || u.includes('playlist')) score += 50;
  if (u.includes('.m3u8')) score += 20;
  if (u.includes('chunklist') || u.includes('media_')) score -= 10;
  return score;
}

async function saveState() {
  try {
    await chrome.storage.session.set({
      [STATE_KEY]: state,
      [HLS_DL_KEY]: hlsDownload
    });
  } catch (_) {}
}

async function saveTabStreams() {
  try {
    await chrome.storage.session.set({ [HLS_STREAMS_KEY]: tabHlsStreams });
  } catch (_) {}
}

async function restoreState() {
  try {
    const res = await chrome.storage.session.get([STATE_KEY, HLS_STREAMS_KEY, HLS_DL_KEY]);
    if (res?.[STATE_KEY]) state = { ...state, ...res[STATE_KEY] };
    if (res?.[HLS_STREAMS_KEY]) tabHlsStreams = res[HLS_STREAMS_KEY];
    if (res?.[HLS_DL_KEY]) hlsDownload = { ...hlsDownload, ...res[HLS_DL_KEY] };

    const offscreenAlive = await hasOffscreenDocument();
    if (!offscreenAlive) {
      if (state.isDubbing) {
        state.isDubbing = false;
        state.activeTabId = null;
        state.status = 'idle';
      }
      if (hlsDownload.active) {
        hlsDownload.active = false;
        hlsDownload.phase = 'idle';
      }
      await saveState();
    }
  } catch (_) {}
  updateToolbarBrand();
}

const stateReady = restoreState();

// باز شدن خودکار صفحه راهنما و دریافت API Key هنگام اولین نصب اکستنشن
chrome.runtime.onInstalled.addListener((details) => {
  updateToolbarBrand();
  if (details.reason === 'install') {
    chrome.tabs.create({ url: chrome.runtime.getURL('guide.html') });
  }
});

chrome.runtime.onStartup.addListener(() => restoreState());

async function hasOffscreenDocument() {
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_PATH);
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [offscreenUrl]
  });
  return contexts.length > 0;
}

async function ensureOffscreenDocument() {
  if (await hasOffscreenDocument()) return;
  if (creatingOffscreenPromise) {
    await creatingOffscreenPromise;
    return;
  }

  creatingOffscreenPromise = chrome.offscreen.createDocument({
    url: OFFSCREEN_PATH,
    reasons: ['USER_MEDIA', 'AUDIO_PLAYBACK', 'BLOBS'],
    justification: 'PersiaDub live Gemini 4 dubbing and automatic HLS stream downloading'
  });

  try {
    await creatingOffscreenPromise;
  } finally {
    creatingOffscreenPromise = null;
  }
}

async function maybeCloseOffscreen() {
  if (state.isDubbing || hlsDownload.active || pendingDownloadBlobs.size > 0) return;
  if (await hasOffscreenDocument()) {
    try { await chrome.offscreen.closeDocument(); } catch (_) {}
  }
}

function mergeStreamsForTab(tabId, urls = []) {
  const key = String(tabId);
  const existing = tabHlsStreams[key] || [];
  const map = new Map(existing.map((item) => [item.url, item]));

  for (const url of urls) {
    if (!url || !/^https?:\/\//i.test(url) || map.has(url)) continue;
    const { host, label } = formatStreamMeta(url);
    map.set(url, { url, host, label, detectedAt: Date.now() });
  }

  const sorted = Array.from(map.values())
    .sort((a, b) => scoreHlsUrl(b.url) - scoreHlsUrl(a.url) || b.detectedAt - a.detectedAt)
    .slice(0, 20);

  tabHlsStreams[key] = sorted;
  return sorted;
}

function recordHlsStream(tabId, url) {
  if (tabId < 0 || !url) return;
  stateReady.then(async () => {
    const key = String(tabId);
    if ((tabHlsStreams[key] || []).some((i) => i.url === url)) return;
    const updated = mergeStreamsForTab(tabId, [url]);
    await saveTabStreams();
    chrome.runtime.sendMessage({
      target: 'popup',
      type: 'HLS_STREAMS_UPDATED',
      tabId,
      streams: updated
    }).catch(() => {});
  });
}

async function deepScanTabMedia(tabId) {
  const discoveredHls = new Set();
  const discoveredDirect = new Map();

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => {
        const hls = new Set();
        const direct = new Set();

        const normalize = (u) => {
          if (!u || typeof u !== 'string') return '';
          return u
            .replace(/\\\//g, '/')
            .replace(/\\u0026/gi, '&')
            .replace(/&amp;/gi, '&')
            .trim();
        };

        try {
          const entries = performance.getEntriesByType('resource') || [];
          for (const e of entries) {
            const name = e.name || '';
            if (/\.m3u8(\b|\?|#|&|$)/i.test(name) || /mpegurl/i.test(name)) {
              hls.add(name);
            } else if (/\.(mp4|webm|m4v)(\?|$)/i.test(name) && !name.includes('googlevideo.com')) {
              direct.add(name);
            }
          }
        } catch (_) {}

        document.querySelectorAll('video, source').forEach((el) => {
          const src = el.currentSrc || el.src || el.getAttribute('src') || '';
          if (!src || src.startsWith('blob:') || src.startsWith('data:')) return;
          if (/\.m3u8(\b|\?|#|&|$)/i.test(src)) {
            hls.add(src);
          } else if (/\.(mp4|webm|m4v)(\?|$)/i.test(src) && !src.includes('googlevideo.com')) {
            direct.add(src);
          }
        });

        const regex = /https?:\\?\/\\?\/[^\s"'<>`]+?\.m3u8(?:[^\s"'<>`]*)/gi;
        const scripts = Array.from(document.querySelectorAll('script')).slice(0, 60);
        for (const sc of scripts) {
          const txt = sc.textContent || '';
          if (!txt || txt.length > 350000 || !txt.includes('m3u8')) continue;
          const matches = txt.match(regex);
          if (matches) {
            for (const m of matches) {
              const clean = normalize(m).replace(/[),.;]+$/, '');
              if (clean.startsWith('http')) hls.add(clean);
            }
          }
        }

        return { hls: Array.from(hls), direct: Array.from(direct) };
      }
    });

    for (const r of results || []) {
      const data = r.result;
      if (!data) continue;
      for (const u of data.hls || []) discoveredHls.add(u);
      for (const u of data.direct || []) {
        if (!discoveredDirect.has(u)) {
          const { host, label } = formatStreamMeta(u);
          discoveredDirect.set(u, { url: u, host, label });
        }
      }
    }
  } catch (_) {}

  const mergedHls = mergeStreamsForTab(tabId, Array.from(discoveredHls));
  await saveTabStreams();

  return {
    streams: mergedHls,
    directVideos: Array.from(discoveredDirect.values()).slice(0, 8),
    download: { ...hlsDownload }
  };
}

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.tabId < 0) return;
    if (details.initiator?.startsWith('chrome-extension://')) return;
    if (/\.m3u8(\b|\?|#|&|$)/i.test(details.url)) {
      recordHlsStream(details.tabId, details.url);
    }
  },
  {
    urls: ['http://*/*', 'https://*/*'],
    types: ['xmlhttprequest', 'media', 'other', 'sub_frame', 'main_frame']
  }
);

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.tabId < 0 || !details.responseHeaders) return;
    if (details.initiator?.startsWith('chrome-extension://')) return;
    const ctHeader = details.responseHeaders.find((h) => h.name.toLowerCase() === 'content-type');
    const ct = (ctHeader?.value || '').toLowerCase();
    if (ct.includes('mpegurl')) {
      recordHlsStream(details.tabId, details.url);
    }
  },
  {
    urls: ['http://*/*', 'https://*/*'],
    types: ['xmlhttprequest', 'media', 'other']
  },
  ['responseHeaders']
);

async function togglePictureInPicture(tabId) {
  if (tabId === null || tabId === undefined) return { ok: false, error: 'تب فعالی یافت نشد.' };

  try {
    const scanResults = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => {
        if (document.pictureInPictureElement) return { hasActivePip: true, score: 9999999 };
        let bestScore = -1;
        for (const v of document.querySelectorAll('video')) {
          const rect = v.getBoundingClientRect();
          if (rect.width < 80 || rect.height < 60 || v.readyState === 0) continue;
          const visible = rect.bottom > 0 && rect.top < window.innerHeight;
          const score = (visible ? 10000 : 0) + (!v.paused ? 6000 : 0) + rect.width * rect.height * 0.001;
          if (score > bestScore) bestScore = score;
        }
        return { hasActivePip: false, score: bestScore };
      }
    });

    const activePipFrame = scanResults.find((r) => r.result?.hasActivePip);
    if (activePipFrame) {
      await chrome.scripting.executeScript({
        target: { tabId, frameIds: [activePipFrame.frameId] },
        func: async () => {
          if (document.pictureInPictureElement) await document.exitPictureInPicture();
        }
      });
      return { ok: true, active: false };
    }

    const bestFrame = scanResults
      .filter((r) => (r.result?.score ?? -1) > 0)
      .sort((a, b) => b.result.score - a.result.score)[0];

    if (!bestFrame) return { ok: false, error: 'ویدیوی در حال پخشی در این صفحه یافت نشد.' };

    const [exec] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [bestFrame.frameId] },
      func: async () => {
        const videos = Array.from(document.querySelectorAll('video')).filter((v) => {
          const rect = v.getBoundingClientRect();
          return rect.width >= 80 && rect.height >= 60 && v.readyState > 0;
        });

        videos.sort((a, b) => {
          const sa = (!a.paused ? 6000 : 0) + a.clientWidth * a.clientHeight * 0.001;
          const sb = (!b.paused ? 6000 : 0) + b.clientWidth * b.clientHeight * 0.001;
          return sb - sa;
        });

        const video = videos[0];
        if (!video) return { ok: false, error: 'ویدیو پیدا نشد.' };

        video.removeAttribute('disablepictureinpicture');
        video.disablePictureInPicture = false;

        try {
          await video.requestPictureInPicture();
          return { ok: true, active: true };
        } catch (_) {
          const oldBtn = document.getElementById('persiadub-pip-fallback');
          if (oldBtn) oldBtn.remove();

          const btn = document.createElement('button');
          btn.id = 'persiadub-pip-fallback';
          btn.textContent = '▶ کلیک برای تصویر در تصویر · پرشیا داب';
          Object.assign(btn.style, {
            position: 'fixed',
            top: '20px',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: '2147483647',
            padding: '9px 18px',
            borderRadius: '999px',
            border: '1px solid #22d3ee',
            background: 'linear-gradient(135deg, #071029, #1c39bb)',
            color: '#ffffff',
            fontFamily: 'Tahoma, sans-serif',
            fontSize: '13px',
            fontWeight: '700',
            cursor: 'pointer',
            boxShadow: '0 8px 28px rgba(28, 57, 187, 0.55)'
          });
          btn.onclick = async () => {
            btn.remove();
            try {
              video.removeAttribute('disablepictureinpicture');
              video.disablePictureInPicture = false;
              await video.requestPictureInPicture();
            } catch (_) {}
          };
          document.body.appendChild(btn);
          setTimeout(() => btn.remove(), 7000);
          return { ok: true, active: false, needsPageClick: true };
        }
      }
    });

    return exec?.result || { ok: false, error: 'فعال‌سازی PiP ناموفق بود.' };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-pip') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id && !tab.url?.startsWith('chrome://')) {
    await togglePictureInPicture(tab.id);
  }
});

chrome.downloads.onChanged.addListener((delta) => {
  if (!delta.state) return;
  if (delta.state.current !== 'complete' && delta.state.current !== 'interrupted') return;

  const blobUrl = pendingDownloadBlobs.get(delta.id);
  if (!blobUrl) return;
  pendingDownloadBlobs.delete(delta.id);

  chrome.runtime.sendMessage({
    target: 'offscreen-hls',
    type: 'OFFSCREEN_HLS_REVOKE_BLOB',
    blobUrl
  }).catch(() => {});

  maybeCloseOffscreen();
});

async function ensureContentScript(tabId) {
  if (tabId === null || tabId === undefined) return false;
  try {
    const ping = await chrome.tabs.sendMessage(tabId, { type: 'YT_PING' });
    if (ping && ping.ok) return true;
  } catch (_) {}

  try {
    await chrome.scripting.insertCSS({ target: { tabId }, files: ['content.css'] });
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    return true;
  } catch (_) {
    return false;
  }
}

async function sendToActiveTab(payload) {
  if (state.activeTabId === null) return;
  try {
    await chrome.tabs.sendMessage(state.activeTabId, payload);
  } catch (_) {
    const ok = await ensureContentScript(state.activeTabId);
    if (ok) chrome.tabs.sendMessage(state.activeTabId, payload).catch(() => {});
  }
}

function getTabStreamId(tabId) {
  return new Promise((resolve, reject) => {
    chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, (streamId) => {
      if (chrome.runtime.lastError || !streamId) {
        reject(new Error(chrome.runtime.lastError?.message || 'دسترسی به صدای تب ممکن نشد.'));
        return;
      }
      resolve(streamId);
    });
  });
}

function notifyPopup() {
  chrome.runtime.sendMessage({
    target: 'popup',
    type: 'STATUS_UPDATE',
    isDubbing: state.isDubbing,
    status: state.status,
    message: state.error,
    syncLagMs: state.syncLagMs
  }).catch(() => {});
}

function notifyPopupHls() {
  chrome.runtime.sendMessage({
    target: 'popup',
    type: 'HLS_DOWNLOAD_UPDATE',
    download: { ...hlsDownload }
  }).catch(() => {});
}

async function stopDubbingInternal(errorMsg = '') {
  const prevTabId = state.activeTabId;

  if (await hasOffscreenDocument()) {
    try {
      await chrome.runtime.sendMessage({ target: 'offscreen', type: 'OFFSCREEN_STOP' });
    } catch (_) {}
  }

  if (prevTabId !== null) {
    chrome.tabs.sendMessage(prevTabId, { type: 'YOUTUBE_SUBTITLE_HIDE' }).catch(() => {});
    chrome.tabs.sendMessage(prevTabId, { type: 'YT_SYNC_RESET' }).catch(() => {});
  }

  state.isDubbing = false;
  state.activeTabId = null;
  state.status = errorMsg ? 'error' : 'idle';
  state.error = errorMsg;
  state.syncLagMs = null;

  await saveState();
  await maybeCloseOffscreen();
  updateToolbarBrand();
  notifyPopup();
}

async function startDubbingInternal(tabId, config) {
  if (state.isDubbing) await stopDubbingInternal();

  try {
    state.status = 'connecting';
    state.error = '';
    state.showSubtitles = config.showSubtitles !== false;
    state.syncLagMs = null;

    await ensureContentScript(tabId);

    let initialVideoState = { paused: false, playbackRate: 1.0 };
    try {
      const queried = await chrome.tabs.sendMessage(tabId, { type: 'YT_QUERY_STATE' });
      if (queried) initialVideoState = queried;
    } catch (_) {}

    const streamId = await getTabStreamId(tabId);
    await ensureOffscreenDocument();

    const response = await chrome.runtime.sendMessage({
      target: 'offscreen',
      type: 'OFFSCREEN_START',
      streamId,
      config: { ...config, initialVideoState }
    });

    if (!response || !response.ok) {
      throw new Error(response?.error || 'اتصال به Gemini 4 برقرار نشد.');
    }

    state.isDubbing = true;
    state.activeTabId = tabId;
    state.status = initialVideoState.paused ? 'paused' : 'live';
    state.error = '';

    await saveState();
    updateToolbarBrand();
    notifyPopup();

    if (state.showSubtitles) {
      sendToActiveTab({ type: 'YOUTUBE_SUBTITLE_READY' });
    }

    return { ok: true, status: state.status };
  } catch (err) {
    await stopDubbingInternal(err.message);
    return { ok: false, error: err.message };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target !== 'background') return;

  if (msg.type === 'GET_STATE') {
    stateReady.then(() => sendResponse({ ...state }));
    return true;
  }

  if (msg.type === 'START_DUBBING') {
    stateReady.then(() => startDubbingInternal(msg.tabId, msg.config)).then(sendResponse);
    return true;
  }

  if (msg.type === 'STOP_DUBBING') {
    stateReady.then(() => stopDubbingInternal()).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === 'TOGGLE_PIP') {
    togglePictureInPicture(msg.tabId).then(sendResponse);
    return true;
  }

  if (msg.type === 'UPDATE_LIVE_SETTINGS') {
    stateReady.then(async () => {
      state.showSubtitles = Boolean(msg.showSubtitles);
      await saveState();

      chrome.runtime.sendMessage({
        target: 'offscreen',
        type: 'OFFSCREEN_UPDATE_SETTINGS',
        originalVolume: msg.originalVolume,
        dubVolume: msg.dubVolume,
        videoSyncLock: msg.videoSyncLock,
        adaptiveSync: msg.adaptiveSync,
        autoDuck: msg.autoDuck
      }).catch(() => {});

      if (!state.showSubtitles && state.activeTabId !== null) {
        chrome.tabs.sendMessage(state.activeTabId, { type: 'YOUTUBE_SUBTITLE_HIDE' }).catch(() => {});
      }
      if (msg.videoSyncLock === false && state.activeTabId !== null) {
        chrome.tabs.sendMessage(state.activeTabId, { type: 'YT_SYNC_RESET' }).catch(() => {});
      }
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg.type === 'YT_VIDEO_EVENT') {
    stateReady.then(() => {
      if (state.isDubbing && sender.tab && sender.tab.id === state.activeTabId) {
        chrome.runtime.sendMessage({
          target: 'offscreen',
          type: 'OFFSCREEN_VIDEO_EVENT',
          event: msg.event,
          playbackRate: msg.playbackRate
        }).catch(() => {});
      }
    });
    return;
  }

  if (msg.type === 'OFFSCREEN_STATUS') {
    stateReady.then(async () => {
      state.status = msg.status;
      state.error = msg.message || '';
      await saveState();
      notifyPopup();
    });
    return;
  }

  if (msg.type === 'OFFSCREEN_LAG_REPORT') {
    stateReady.then(() => {
      state.syncLagMs = msg.lagMs;
      notifyPopup();
    });
    return;
  }

  if (msg.type === 'OFFSCREEN_SYNC_FACTOR') {
    stateReady.then(() => {
      if (state.isDubbing && state.activeTabId !== null) {
        sendToActiveTab({ type: 'YT_SYNC_RATE_FACTOR', factor: msg.factor });
      }
    });
    return;
  }

  if (msg.type === 'OFFSCREEN_TRANSCRIPT') {
    stateReady.then(() => {
      if (state.isDubbing && state.showSubtitles && state.activeTabId !== null) {
        sendToActiveTab({
          type: 'YOUTUBE_SUBTITLE',
          outputText: msg.outputText || '',
          turnComplete: Boolean(msg.turnComplete)
        });
      }
    });
    return;
  }

  if (msg.type === 'OFFSCREEN_FATAL_ERROR') {
    stateReady.then(() => stopDubbingInternal(msg.error || 'ارتباط با سرور جمنای قطع شد.'));
    return;
  }

  if (msg.type === 'HLS_SCAN_TAB') {
    stateReady.then(() => deepScanTabMedia(msg.tabId)).then(sendResponse);
    return true;
  }

  if (msg.type === 'HLS_CLEAR_STREAMS') {
    stateReady.then(async () => {
      if (msg.tabId !== undefined && msg.tabId !== null) {
        delete tabHlsStreams[String(msg.tabId)];
        await saveTabStreams();
      }
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg.type === 'DIRECT_VIDEO_DOWNLOAD') {
    const extMatch = (msg.url || '').match(/\.(mp4|webm|m4v)(\?|$)/i);
    const ext = extMatch ? extMatch[1].toLowerCase() : 'mp4';
    chrome.downloads.download(
      { url: msg.url, filename: `${sanitizeFilename(msg.filename)}.${ext}`, saveAs: false },
      (id) => {
        if (chrome.runtime.lastError || !id) {
          sendResponse({ ok: false, error: chrome.runtime.lastError?.message || 'دانلود ناموفق بود.' });
        } else {
          sendResponse({ ok: true });
        }
      }
    );
    return true;
  }

  if (msg.type === 'HLS_INSPECT') {
    stateReady
      .then(async () => {
        await ensureOffscreenDocument();
        return chrome.runtime.sendMessage({
          target: 'offscreen-hls',
          type: 'OFFSCREEN_HLS_INSPECT',
          url: msg.url
        });
      })
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg.type === 'HLS_START_DOWNLOAD') {
    stateReady
      .then(async () => {
        await ensureOffscreenDocument();
        const safeName = sanitizeFilename(msg.filename);

        hlsDownload = {
          active: true,
          phase: 'parsing',
          percent: 0,
          done: 0,
          total: 0,
          bytes: 0,
          filename: safeName,
          error: ''
        };
        await saveState();
        updateToolbarBrand();
        notifyPopupHls();

        const res = await chrome.runtime.sendMessage({
          target: 'offscreen-hls',
          type: 'OFFSCREEN_HLS_START',
          url: msg.url,
          filename: safeName
        });

        if (!res || !res.ok) {
          hlsDownload.active = false;
          hlsDownload.phase = 'error';
          hlsDownload.error = res?.error || 'شروع دانلود ناموفق بود.';
          await saveState();
          updateToolbarBrand();
          notifyPopupHls();
        }
        return res;
      })
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg.type === 'HLS_CANCEL_DOWNLOAD') {
    stateReady
      .then(async () => {
        if (await hasOffscreenDocument()) {
          await chrome.runtime.sendMessage({
            target: 'offscreen-hls',
            type: 'OFFSCREEN_HLS_CANCEL'
          }).catch(() => {});
        }
        return { ok: true };
      })
      .then(sendResponse);
    return true;
  }

  if (msg.type === 'HLS_PROGRESS') {
    stateReady.then(async () => {
      hlsDownload = {
        active: true,
        phase: msg.phase || 'downloading',
        percent: msg.percent || 0,
        done: msg.done || 0,
        total: msg.total || 0,
        bytes: msg.bytes || 0,
        filename: msg.filename || hlsDownload.filename,
        error: ''
      };
      await saveState();
      updateToolbarBrand();
      notifyPopupHls();
    });
    return;
  }

  if (msg.type === 'HLS_BLOB_READY') {
    stateReady.then(async () => {
      hlsDownload = {
        active: false,
        phase: 'done',
        percent: 100,
        done: hlsDownload.total,
        total: hlsDownload.total,
        bytes: msg.bytes || hlsDownload.bytes,
        filename: msg.filename,
        error: ''
      };
      await saveState();
      updateToolbarBrand();
      notifyPopupHls();

      chrome.downloads.download(
        { url: msg.blobUrl, filename: msg.filename, saveAs: false },
        (downloadId) => {
          if (chrome.runtime.lastError || !downloadId) {
            chrome.runtime.sendMessage({
              target: 'offscreen-hls',
              type: 'OFFSCREEN_HLS_REVOKE_BLOB',
              blobUrl: msg.blobUrl
            }).catch(() => {});
            maybeCloseOffscreen();
          } else {
            pendingDownloadBlobs.set(downloadId, msg.blobUrl);
          }
        }
      );
    });
    return;
  }

  if (msg.type === 'HLS_CANCELLED') {
    stateReady.then(async () => {
      hlsDownload = { active: false, phase: 'idle', percent: 0, done: 0, total: 0, bytes: 0, filename: '', error: '' };
      await saveState();
      updateToolbarBrand();
      notifyPopupHls();
      await maybeCloseOffscreen();
    });
    return;
  }

  if (msg.type === 'HLS_ERROR') {
    stateReady.then(async () => {
      hlsDownload = {
        active: false,
        phase: 'error',
        percent: 0,
        done: 0,
        total: 0,
        bytes: 0,
        filename: '',
        error: msg.error || 'خطا در دانلود HLS.'
      };
      await saveState();
      updateToolbarBrand();
      notifyPopupHls();
      await maybeCloseOffscreen();
    });
    return;
  }
});

chrome.tabs.onRemoved.addListener((closedTabId) => {
  stateReady.then(async () => {
    if (tabHlsStreams[String(closedTabId)]) {
      delete tabHlsStreams[String(closedTabId)];
      await saveTabStreams();
    }
    if (state.isDubbing && state.activeTabId === closedTabId) {
      stopDubbingInternal();
    }
  });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (!changeInfo.url) return;
  stateReady.then(async () => {
    if (tabHlsStreams[String(tabId)]) {
      delete tabHlsStreams[String(tabId)];
      await saveTabStreams();
    }
  });
});

(() => {
  if (window.__PERSIADUB_LOADED__) return;
  window.__PERSIADUB_LOADED__ = true;

  let overlayEl = null;
  let textEl = null;
  let hideTimer = null;
  let lastChunkTime = 0;
  let subtitleBuffer = '';
  let resetNextChunk = false;

  let userBaseRate = 1.0;
  let isApplyingSyncRate = false;
  const hookedVideos = new WeakSet();

  function getActiveVideo() {
    const videos = Array.from(document.querySelectorAll('video'));
    let best = null;
    let bestScore = -1;

    for (const v of videos) {
      const rect = v.getBoundingClientRect();
      if (rect.width < 120 || rect.height < 80) continue;
      const visible = rect.bottom > 0 && rect.top < window.innerHeight;
      const score = (visible ? 10000 : 0) + (!v.paused ? 5000 : 0) + rect.width * rect.height * 0.001;
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }
    return best || document.querySelector('video.html5-main-video') || document.querySelector('video');
  }

  function injectYouTubePipButton() {
    const controls = document.querySelector('.ytp-right-controls');
    if (!controls || document.getElementById('persiadub-yt-pip-btn')) return;

    const btn = document.createElement('button');
    btn.id = 'persiadub-yt-pip-btn';
    btn.className = 'ytp-button persiadub-yt-pip-btn';
    btn.title = 'تصویر در تصویر · پرشیا داب (Alt+P)';
    btn.setAttribute('aria-label', 'تصویر در تصویر');
    btn.innerHTML =
      '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9">' +
      '<rect x="2.5" y="4.5" width="19" height="15" rx="2.5"/>' +
      '<rect x="11.5" y="10.5" width="7.5" height="6" rx="1.2" fill="currentColor" stroke="none"/>' +
      '</svg>';

    btn.addEventListener('click', async () => {
      try {
        if (document.pictureInPictureElement) {
          await document.exitPictureInPicture();
        } else {
          const video = getActiveVideo();
          if (video) {
            video.removeAttribute('disablepictureinpicture');
            video.disablePictureInPicture = false;
            await video.requestPictureInPicture();
          }
        }
      } catch (_) {}
    });

    controls.insertBefore(btn, controls.firstChild);
  }

  function getSubtitleHost() {
    if (document.fullscreenElement) return { host: document.fullscreenElement, fixed: false };
    const video = getActiveVideo();
    if (video) {
      const container =
        video.closest('#movie_player') ||
        video.closest('#shorts-player') ||
        video.closest('.html5-video-player') ||
        video.closest('ytd-player');
      if (container && container.offsetWidth > 180 && container.offsetHeight > 120) {
        return { host: container, fixed: false };
      }
    }
    return { host: document.body, fixed: true };
  }

  function ensureOverlay() {
    const { host, fixed } = getSubtitleHost();

    if (!overlayEl) {
      overlayEl = document.createElement('div');
      overlayEl.id = 'persiadub-sub';
      overlayEl.className = 'pd-sub-hidden';
      overlayEl.setAttribute('dir', 'rtl');

      const mark = document.createElement('span');
      mark.className = 'pd-sub-mark';
      mark.innerHTML =
        '<svg viewBox="0 0 24 24" width="13" height="13" fill="none">' +
        '<path d="M12 2L14.6 9.4L22 12L14.6 14.6L12 22L9.4 14.6L2 12L9.4 9.4L12 2Z" fill="#22d3ee"/>' +
        '</svg>';

      textEl = document.createElement('span');
      textEl.className = 'pd-sub-txt';

      overlayEl.appendChild(mark);
      overlayEl.appendChild(textEl);
    }

    overlayEl.classList.toggle('pd-sub-fixed', fixed);
    if (overlayEl.parentElement !== host) host.appendChild(overlayEl);
  }

  function showSubtitleText(text, timeoutMs = 6000) {
    ensureOverlay();
    textEl.textContent = text;
    overlayEl.classList.remove('pd-sub-hidden');

    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (overlayEl) overlayEl.classList.add('pd-sub-hidden');
    }, timeoutMs);
  }

  function updateSubtitle(chunk, turnComplete) {
    if (chunk) {
      const now = Date.now();
      if (resetNextChunk || now - lastChunkTime > 2600) {
        subtitleBuffer = '';
        resetNextChunk = false;
      }
      lastChunkTime = now;

      subtitleBuffer += chunk;
      const cleaned = subtitleBuffer.replace(/\s+/g, ' ').trim();

      if (cleaned.length > 140) {
        const tail = cleaned.slice(-125);
        const firstSpace = tail.indexOf(' ');
        subtitleBuffer = firstSpace > 0 ? tail.slice(firstSpace + 1) : tail;
      } else {
        subtitleBuffer = cleaned;
      }

      if (subtitleBuffer) showSubtitleText(subtitleBuffer, 6200);
    }

    if (turnComplete) resetNextChunk = true;
  }

  function hideOverlay() {
    subtitleBuffer = '';
    resetNextChunk = false;
    if (hideTimer) clearTimeout(hideTimer);
    if (overlayEl) overlayEl.classList.add('pd-sub-hidden');
  }

  function applySyncRateFactor(factor) {
    const video = getActiveVideo();
    if (!video || video.paused) return;

    const targetRate = Math.round(Math.max(0.82, Math.min(2.0, userBaseRate * factor)) * 100) / 100;
    if (Math.abs(video.playbackRate - targetRate) < 0.015) return;

    isApplyingSyncRate = true;
    video.playbackRate = targetRate;
    setTimeout(() => { isApplyingSyncRate = false; }, 80);
  }

  function resetSyncRate() {
    const video = getActiveVideo();
    if (!video) return;
    if (Math.abs(video.playbackRate - userBaseRate) < 0.015) return;

    isApplyingSyncRate = true;
    video.playbackRate = userBaseRate;
    setTimeout(() => { isApplyingSyncRate = false; }, 80);
  }

  function sendVideoEvent(eventName, rate) {
    chrome.runtime.sendMessage({
      target: 'background',
      type: 'YT_VIDEO_EVENT',
      event: eventName,
      playbackRate: rate
    }).catch(() => {});
  }

  function hookVideoElement() {
    injectYouTubePipButton();
    const video = getActiveVideo();
    if (!video || hookedVideos.has(video)) return;

    hookedVideos.add(video);
    userBaseRate = video.playbackRate || 1.0;

    ['pause', 'play', 'waiting', 'playing', 'seeking', 'seeked'].forEach((ev) => {
      video.addEventListener(ev, () => {
        if (ev === 'seeking') hideOverlay();
        sendVideoEvent(ev, userBaseRate);
      });
    });

    video.addEventListener('ratechange', () => {
      if (isApplyingSyncRate) return;
      userBaseRate = video.playbackRate || 1.0;
      sendVideoEvent('ratechange', userBaseRate);
    });
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'YT_PING') {
      hookVideoElement();
      sendResponse({ ok: true });
      return;
    }

    if (msg.type === 'YT_QUERY_STATE') {
      hookVideoElement();
      const video = getActiveVideo();
      userBaseRate = video ? video.playbackRate || 1.0 : 1.0;
      sendResponse({ paused: video ? video.paused : false, playbackRate: userBaseRate });
      return;
    }

    if (msg.type === 'YOUTUBE_SUBTITLE_READY') {
      showSubtitleText('پرشیا داب جمنای ۴ متصل شد · در انتظار گفتار...', 2500);
      return;
    }
    if (msg.type === 'YOUTUBE_SUBTITLE') {
      updateSubtitle(msg.outputText, msg.turnComplete);
      return;
    }
    if (msg.type === 'YOUTUBE_SUBTITLE_HIDE') {
      hideOverlay();
      return;
    }
    if (msg.type === 'YT_SYNC_RATE_FACTOR') {
      applySyncRateFactor(msg.factor);
      return;
    }
    if (msg.type === 'YT_SYNC_RESET') {
      resetSyncRate();
      return;
    }
  });

  document.addEventListener('fullscreenchange', () => {
    if (overlayEl && !overlayEl.classList.contains('pd-sub-hidden')) ensureOverlay();
  });

  window.addEventListener('yt-navigate-finish', () => {
    hideOverlay();
    resetSyncRate();
    hookVideoElement();
    sendVideoEvent('navigate', userBaseRate);
  });

  const observer = new MutationObserver(() => hookVideoElement());
  observer.observe(document.documentElement, { childList: true, subtree: true });
  hookVideoElement();
})();

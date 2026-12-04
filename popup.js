const viewMain = document.getElementById('viewMain');
const viewHls = document.getElementById('viewHls');
const viewApi = document.getElementById('viewApi');
const viewSettings = document.getElementById('viewSettings');

const topAura = document.getElementById('topAura');
const pipBtn = document.getElementById('pipBtn');
const openHlsBtn = document.getElementById('openHlsBtn');
const hlsBadge = document.getElementById('hlsBadge');
const openApiBtn = document.getElementById('openApiBtn');
const openSettingsBtn = document.getElementById('openSettingsBtn');
const apiDot = document.getElementById('apiDot');

const orbBtn = document.getElementById('orbBtn');
const playIcon = document.getElementById('playIcon');
const waveAnim = document.getElementById('waveAnim');
const statusLabel = document.getElementById('statusLabel');
const syncPill = document.getElementById('syncPill');
const syncText = document.getElementById('syncText');

const targetLangSelect = document.getElementById('targetLang');
const subToggleBtn = document.getElementById('subToggleBtn');
const syncLockBtn = document.getElementById('syncLockBtn');
const origVolumeSlider = document.getElementById('origVolume');
const origVolLabel = document.getElementById('origVolLabel');

const quickApiBar = document.getElementById('quickApiBar');
const quickApiInput = document.getElementById('quickApiInput');
const quickApiSave = document.getElementById('quickApiSave');
const toastMsg = document.getElementById('toastMsg');

const hlsRescanBtn = document.getElementById('hlsRescanBtn');
const hlsScanStatus = document.getElementById('hlsScanStatus');
const hlsProgressCard = document.getElementById('hlsProgressCard');
const hlsProgPhase = document.getElementById('hlsProgPhase');
const hlsProgPct = document.getElementById('hlsProgPct');
const hlsBarFill = document.getElementById('hlsBarFill');
const hlsProgMeta = document.getElementById('hlsProgMeta');
const hlsCancelBtn = document.getElementById('hlsCancelBtn');
const hlsQualityBox = document.getElementById('hlsQualityBox');
const hlsQualityTitle = document.getElementById('hlsQualityTitle');
const hlsQualityList = document.getElementById('hlsQualityList');
const hlsCloseQuality = document.getElementById('hlsCloseQuality');
const hlsClearBtn = document.getElementById('hlsClearBtn');
const hlsStreamList = document.getElementById('hlsStreamList');
const hlsToast = document.getElementById('hlsToast');

const apiKeyInput = document.getElementById('apiKeyInput');
const toggleEyeBtn = document.getElementById('toggleEyeBtn');
const saveApiBtn = document.getElementById('saveApiBtn');
const voiceModeSelect = document.getElementById('voiceMode');
const customVoiceWrap = document.getElementById('customVoiceWrap');
const customVoiceNameInput = document.getElementById('customVoiceName');
const dubVolumeSlider = document.getElementById('dubVolume');
const dubVolLabel = document.getElementById('dubVolLabel');
const adaptiveSyncCheckbox = document.getElementById('adaptiveSync');
const autoDuckCheckbox = document.getElementById('autoDuck');
const systemInstructionInput = document.getElementById('systemInstruction');

let isDubbing = false;
let showSubtitles = true;
let videoSyncLock = true;
let savedApiKey = '';
let currentTab = null;
let autoInspectedUrl = null;
let isHlsDownloading = false;

function faDigits(n) {
  return String(n).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]);
}

function formatMB(bytes) {
  return `${faDigits((bytes / (1024 * 1024)).toFixed(1))} MB`;
}

function showView(name) {
  viewMain.classList.toggle('hidden', name !== 'main');
  viewHls.classList.toggle('hidden', name !== 'hls');
  viewApi.classList.toggle('hidden', name !== 'api');
  viewSettings.classList.toggle('hidden', name !== 'settings');
}

let toastTimer = null;
function showToast(text, isOk = false) {
  if (!text) {
    toastMsg.classList.add('hidden');
    return;
  }
  toastMsg.textContent = text;
  toastMsg.className = isOk ? 'toast toast-ok' : 'toast';
  if (toastTimer) clearTimeout(toastTimer);
  if (isOk) toastTimer = setTimeout(() => toastMsg.classList.add('hidden'), 2000);
}

let hlsToastTimer = null;
function showHlsToast(text, isOk = false) {
  if (!text) {
    hlsToast.classList.add('hidden');
    return;
  }
  hlsToast.textContent = text;
  hlsToast.className = isOk ? 'toast toast-ok' : 'toast';
  if (hlsToastTimer) clearTimeout(hlsToastTimer);
  if (isOk) hlsToastTimer = setTimeout(() => hlsToast.classList.add('hidden'), 2600);
}

function refreshApiIndicators() {
  const hasKey = Boolean(savedApiKey.trim());
  apiDot.className = hasKey ? 'mini-dot dot-ok' : 'mini-dot dot-warn';
  quickApiBar.classList.toggle('hidden', hasKey);
}

function updateUI(dubbing, status = 'idle', message = '', syncLagMs = null) {
  isDubbing = dubbing;
  orbBtn.classList.remove('is-live', 'is-connecting', 'is-paused');
  topAura.classList.toggle('is-live', dubbing && status !== 'connecting');
  statusLabel.classList.remove('live-text');

  if (dubbing) {
    playIcon.classList.add('hidden');
    waveAnim.classList.remove('hidden');

    if (status === 'connecting' || status === 'reconnecting') {
      orbBtn.classList.add('is-connecting');
      statusLabel.textContent = status === 'reconnecting' ? 'اتصال مجدد...' : 'در حال اتصال...';
      syncPill.classList.add('hidden');
    } else if (status === 'paused') {
      orbBtn.classList.add('is-live', 'is-paused');
      statusLabel.textContent = 'مکث ویدیو · آماده';
      syncPill.classList.add('hidden');
    } else {
      orbBtn.classList.add('is-live');
      statusLabel.classList.add('live-text');
      statusLabel.textContent = 'در حال دوبله زنده';
      syncPill.classList.remove('hidden');
      if (typeof syncLagMs === 'number' && syncLagMs >= 0) {
        const sec = (syncLagMs / 1000).toFixed(1);
        syncText.textContent = syncLagMs < 550 ? 'قفل همگام ✓' : `همگام‌سازی · ${faDigits(sec)}ث`;
      } else {
        syncText.textContent = 'قفل همگام فعال';
      }
    }
  } else {
    playIcon.classList.remove('hidden');
    waveAnim.classList.add('hidden');
    statusLabel.textContent = 'شروع دوبله زنده';
    syncPill.classList.add('hidden');
  }

  if (status === 'error' && message) showToast(message, false);
}

function updateHlsDownloadUI(dl) {
  if (!dl) return;
  isHlsDownloading = Boolean(dl.active);
  openHlsBtn.classList.toggle('is-downloading', isHlsDownloading);

  if (dl.active) {
    hlsProgressCard.classList.remove('hidden');
    const phaseMap = {
      parsing: 'در حال تحلیل لیست پخش...',
      downloading: 'در حال دانلود سگمنت‌ها...',
      merging: 'در حال ادغام و ذخیره فایل...'
    };
    hlsProgPhase.textContent = phaseMap[dl.phase] || 'در حال دانلود...';
    hlsProgPct.textContent = `${faDigits(dl.percent || 0)}٪`;
    hlsBarFill.style.width = `${dl.percent || 0}%`;
    hlsProgMeta.textContent = dl.total
      ? `${faDigits(dl.done)} / ${faDigits(dl.total)} · ${formatMB(dl.bytes || 0)}`
      : 'آماده‌سازی...';
  } else {
    hlsProgressCard.classList.add('hidden');
    if (dl.phase === 'done') {
      showHlsToast(`ویدیو ذخیره شد (${formatMB(dl.bytes || 0)}) ✓`, true);
    } else if (dl.phase === 'error' && dl.error) {
      showHlsToast(dl.error, false);
    }
  }
}

function renderStreams(hlsStreams = [], directVideos = []) {
  const totalCount = hlsStreams.length + directVideos.length;
  if (totalCount > 0) {
    hlsBadge.textContent = faDigits(totalCount > 9 ? '9+' : totalCount);
    hlsBadge.classList.remove('hidden');
  } else {
    hlsBadge.classList.add('hidden');
  }

  hlsStreamList.innerHTML = '';

  if (totalCount === 0) {
    const empty = document.createElement('div');
    empty.className = 'hls-empty';
    empty.textContent =
      'ویدیوی این تب را پخش کنید و سپس دکمه «↻» بالا را بزنید تا استریم HLS به‌صورت خودکار شناسایی شود.';
    hlsStreamList.appendChild(empty);
    return;
  }

  const combined = [
    ...hlsStreams.map((s) => ({ ...s, kind: 'hls' })),
    ...directVideos.map((v) => ({ ...v, kind: 'mp4' }))
  ];

  for (const item of combined) {
    const row = document.createElement('div');
    row.className = 'hls-item';

    const info = document.createElement('div');
    info.className = 'hls-item-info';

    const top = document.createElement('div');
    top.className = 'hls-item-top';

    const tag = document.createElement('span');
    tag.className = item.kind === 'mp4' ? 'hls-tag tag-mp4' : 'hls-tag';
    tag.textContent = item.kind === 'mp4' ? 'MP4' : 'HLS';

    const name = document.createElement('div');
    name.className = 'hls-item-name';
    name.textContent = item.label || 'playlist.m3u8';
    name.title = item.url;

    top.appendChild(tag);
    top.appendChild(name);

    const host = document.createElement('div');
    host.className = 'hls-item-host';
    host.textContent = item.host || 'Stream';

    info.appendChild(top);
    info.appendChild(host);

    const acts = document.createElement('div');
    acts.className = 'hls-item-acts';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'hls-mini-act';
    copyBtn.textContent = 'کپی';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(item.url);
        showHlsToast('لینک کپی شد ✓', true);
      } catch (_) {}
    });

    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'hls-mini-act hls-mini-dl';
    dlBtn.textContent = item.kind === 'mp4' ? 'ذخیره' : 'کیفیت‌ها';
    dlBtn.addEventListener('click', () => {
      if (item.kind === 'mp4') triggerDirectDownload(item.url);
      else inspectHlsStream(item.url, false);
    });

    acts.appendChild(copyBtn);
    acts.appendChild(dlBtn);

    row.appendChild(info);
    row.appendChild(acts);
    hlsStreamList.appendChild(row);
  }
}

async function triggerDirectDownload(url) {
  showHlsToast('');
  const titleBase = (currentTab?.title || 'video').replace(/\s*-\s*YouTube$/i, '').trim();
  const res = await chrome.runtime.sendMessage({
    target: 'background',
    type: 'DIRECT_VIDEO_DOWNLOAD',
    url,
    filename: titleBase
  });
  if (res?.ok) showHlsToast('دانلود مستقیم شروع شد ✓', true);
  else showHlsToast(res?.error || 'خطا در شروع دانلود.', false);
}

async function triggerHlsDownload(url, suffix = '') {
  showHlsToast('');
  hlsQualityBox.classList.add('hidden');
  const titleBase = (currentTab?.title || 'video').replace(/\s*-\s*YouTube$/i, '').trim();
  const filename = suffix ? `${titleBase}-${suffix}` : titleBase;

  const res = await chrome.runtime.sendMessage({
    target: 'background',
    type: 'HLS_START_DOWNLOAD',
    url,
    filename
  });

  if (!res || !res.ok) showHlsToast(res?.error || 'خطا در شروع دانلود HLS.', false);
}

async function inspectHlsStream(url, silentErrors = false) {
  if (!url) return;
  if (!silentErrors) showHlsToast('');

  try {
    const res = await chrome.runtime.sendMessage({
      target: 'background',
      type: 'HLS_INSPECT',
      url
    });

    if (!res || !res.ok) {
      if (!silentErrors) showHlsToast(res?.error || 'بررسی استریم ناموفق بود.', false);
      return;
    }

    if (res.type === 'master' && res.variants?.length) {
      hlsQualityTitle.textContent = `کیفیت‌های آماده (${faDigits(res.variants.length)} مورد)`;
      hlsQualityList.innerHTML = '';

      for (const v of res.variants) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'hls-q-btn';
        btn.textContent = v.label;
        btn.addEventListener('click', () => triggerHlsDownload(v.url, v.label));
        hlsQualityList.appendChild(btn);
      }
      hlsQualityBox.classList.remove('hidden');
    } else {
      const mins = Math.floor((res.durationSec || 0) / 60);
      const secs = (res.durationSec || 0) % 60;
      const dur = res.durationSec ? `${faDigits(mins)}:${faDigits(String(secs).padStart(2, '0'))}` : '';
      hlsQualityTitle.textContent = res.isLive
        ? `پخش زنده (${faDigits(res.segmentCount)} بخش)`
        : `آماده دانلود · ${faDigits(res.segmentCount)} بخش ${dur ? `(${dur})` : ''}`;

      hlsQualityList.innerHTML = '';
      const startBtn = document.createElement('button');
      startBtn.type = 'button';
      startBtn.className = 'hls-q-btn';
      startBtn.textContent = `دانلود با ۱ کلیک (${res.isFmp4 ? 'MP4' : 'TS'})`;
      startBtn.addEventListener('click', () => triggerHlsDownload(res.resolvedUrl || url));
      hlsQualityList.appendChild(startBtn);
      hlsQualityBox.classList.remove('hidden');
    }
  } catch (err) {
    if (!silentErrors) showHlsToast(err.message, false);
  }
}

async function scanActiveTabForHls(autoInspectTop = true) {
  if (!currentTab?.id) return;
  hlsScanStatus.textContent = 'در حال اسکن خودکار تب...';

  try {
    const res = await chrome.runtime.sendMessage({
      target: 'background',
      type: 'HLS_SCAN_TAB',
      tabId: currentTab.id
    });

    const streams = res?.streams || [];
    const directVideos = res?.directVideos || [];
    hlsScanStatus.textContent = `استریم‌های این تب (${faDigits(streams.length + directVideos.length)})`;
    renderStreams(streams, directVideos);
    updateHlsDownloadUI(res?.download);

    if (autoInspectTop && !isHlsDownloading && streams.length > 0 && autoInspectedUrl !== streams[0].url) {
      autoInspectedUrl = streams[0].url;
      inspectHlsStream(streams[0].url, true);
    }
  } catch (_) {
    hlsScanStatus.textContent = 'استریم‌های شناسایی‌شده این تب';
  }
}

document.querySelectorAll('[data-open-guide]').forEach((btn) => {
  btn.addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('guide.html') });
  });
});

pipBtn.addEventListener('click', async () => {
  showToast('');
  if (!currentTab?.id || currentTab.url?.startsWith('chrome://')) {
    showToast('در این صفحه ویدیویی برای PiP وجود ندارد.');
    return;
  }

  try {
    const res = await chrome.runtime.sendMessage({
      target: 'background',
      type: 'TOGGLE_PIP',
      tabId: currentTab.id
    });
    if (res?.ok) {
      pipBtn.classList.toggle('is-active', Boolean(res.active));
      if (res.needsPageClick) showToast('روی دکمه شناور آبی روی ویدیو کلیک کنید.', true);
      else showToast(res.active ? 'حالت تصویر در تصویر فعال شد ✓' : 'خروج از تصویر در تصویر', true);
    } else {
      showToast(res?.error || 'ویدیویی در این تب پیدا نشد.');
    }
  } catch (err) {
    showToast(err.message);
  }
});

async function loadAll() {
  const data = await chrome.storage.local.get({
    apiKey: '',
    targetLang: 'fa',
    showSubtitles: true,
    videoSyncLock: true,
    origVolume: 10,
    dubVolume: 110,
    voiceMode: 'clone',
    customVoiceName: '',
    adaptiveSync: true,
    autoDuck: true,
    systemInstruction: ''
  });

  savedApiKey = data.apiKey || '';
  apiKeyInput.value = savedApiKey;
  quickApiInput.value = savedApiKey;
  refreshApiIndicators();

  targetLangSelect.value = data.targetLang;
  showSubtitles = Boolean(data.showSubtitles);
  subToggleBtn.classList.toggle('active', showSubtitles);

  videoSyncLock = Boolean(data.videoSyncLock);
  syncLockBtn.classList.toggle('active', videoSyncLock);

  origVolumeSlider.value = data.origVolume;
  origVolLabel.textContent = `${faDigits(data.origVolume)}٪`;

  dubVolumeSlider.value = data.dubVolume;
  dubVolLabel.textContent = `${faDigits(data.dubVolume)}٪`;

  voiceModeSelect.value = data.voiceMode;
  customVoiceNameInput.value = data.customVoiceName;
  customVoiceWrap.classList.toggle('hidden', data.voiceMode !== 'custom');

  adaptiveSyncCheckbox.checked = data.adaptiveSync;
  autoDuckCheckbox.checked = data.autoDuck;
  systemInstructionInput.value = data.systemInstruction;
}

async function persistSettings() {
  await chrome.storage.local.set({
    targetLang: targetLangSelect.value,
    showSubtitles,
    videoSyncLock,
    origVolume: Number(origVolumeSlider.value),
    dubVolume: Number(dubVolumeSlider.value),
    voiceMode: voiceModeSelect.value,
    customVoiceName: customVoiceNameInput.value.trim(),
    adaptiveSync: adaptiveSyncCheckbox.checked,
    autoDuck: autoDuckCheckbox.checked,
    systemInstruction: systemInstructionInput.value.trim()
  });
}

function pushLiveAudioSettings() {
  if (!isDubbing) return;
  chrome.runtime.sendMessage({
    target: 'background',
    type: 'UPDATE_LIVE_SETTINGS',
    originalVolume: Number(origVolumeSlider.value) / 100,
    dubVolume: Number(dubVolumeSlider.value) / 100,
    showSubtitles,
    videoSyncLock,
    adaptiveSync: adaptiveSyncCheckbox.checked,
    autoDuck: autoDuckCheckbox.checked
  }).catch(() => {});
}

async function saveKey(rawKey) {
  savedApiKey = rawKey.trim();
  apiKeyInput.value = savedApiKey;
  quickApiInput.value = savedApiKey;
  await chrome.storage.local.set({ apiKey: savedApiKey });
  refreshApiIndicators();
  showView('main');
  showToast(savedApiKey ? 'کلید API ذخیره شد ✓' : 'کلید API پاک شد', Boolean(savedApiKey));
}

openHlsBtn.addEventListener('click', () => {
  const opening = viewHls.classList.contains('hidden');
  showView(opening ? 'hls' : 'main');
  if (opening) scanActiveTabForHls(true);
});
openApiBtn.addEventListener('click', () => showView(viewApi.classList.contains('hidden') ? 'api' : 'main'));
openSettingsBtn.addEventListener('click', () => showView(viewSettings.classList.contains('hidden') ? 'settings' : 'main'));
document.querySelectorAll('[data-back]').forEach((btn) => btn.addEventListener('click', () => showView('main')));

hlsRescanBtn.addEventListener('click', () => {
  autoInspectedUrl = null;
  hlsQualityBox.classList.add('hidden');
  scanActiveTabForHls(true);
});
hlsCloseQuality.addEventListener('click', () => hlsQualityBox.classList.add('hidden'));
hlsCancelBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ target: 'background', type: 'HLS_CANCEL_DOWNLOAD' }).catch(() => {});
});
hlsClearBtn.addEventListener('click', async () => {
  if (!currentTab?.id) return;
  autoInspectedUrl = null;
  hlsQualityBox.classList.add('hidden');
  await chrome.runtime.sendMessage({ target: 'background', type: 'HLS_CLEAR_STREAMS', tabId: currentTab.id });
  renderStreams([], []);
});

toggleEyeBtn.addEventListener('click', () => {
  apiKeyInput.type = apiKeyInput.type === 'password' ? 'text' : 'password';
});
saveApiBtn.addEventListener('click', () => saveKey(apiKeyInput.value));
quickApiSave.addEventListener('click', () => saveKey(quickApiInput.value));
quickApiInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') saveKey(quickApiInput.value);
});

subToggleBtn.addEventListener('click', () => {
  showSubtitles = !showSubtitles;
  subToggleBtn.classList.toggle('active', showSubtitles);
  persistSettings();
  pushLiveAudioSettings();
});

syncLockBtn.addEventListener('click', () => {
  videoSyncLock = !videoSyncLock;
  syncLockBtn.classList.toggle('active', videoSyncLock);
  persistSettings();
  pushLiveAudioSettings();
});

origVolumeSlider.addEventListener('input', () => {
  origVolLabel.textContent = `${faDigits(origVolumeSlider.value)}٪`;
  persistSettings();
  pushLiveAudioSettings();
});

dubVolumeSlider.addEventListener('input', () => {
  dubVolLabel.textContent = `${faDigits(dubVolumeSlider.value)}٪`;
  persistSettings();
  pushLiveAudioSettings();
});

voiceModeSelect.addEventListener('change', () => {
  customVoiceWrap.classList.toggle('hidden', voiceModeSelect.value !== 'custom');
  persistSettings();
});

[targetLangSelect, customVoiceNameInput, systemInstructionInput].forEach((el) => {
  el.addEventListener('change', persistSettings);
});

[adaptiveSyncCheckbox, autoDuckCheckbox].forEach((el) => {
  el.addEventListener('change', () => {
    persistSettings();
    pushLiveAudioSettings();
  });
});

orbBtn.addEventListener('click', async () => {
  showToast('');

  if (isDubbing) {
    orbBtn.disabled = true;
    await chrome.runtime.sendMessage({ target: 'background', type: 'STOP_DUBBING' });
    updateUI(false, 'idle');
    orbBtn.disabled = false;
    return;
  }

  const keyToUse = (savedApiKey || quickApiInput.value).trim();
  if (!keyToUse) {
    showView('api');
    apiKeyInput.focus();
    return;
  }

  if (keyToUse !== savedApiKey) {
    savedApiKey = keyToUse;
    await chrome.storage.local.set({ apiKey: savedApiKey });
    refreshApiIndicators();
  }

  if (!currentTab || !currentTab.id || currentTab.url?.startsWith('chrome://')) {
    showToast('لطفاً یک ویدیو در یوتیوب باز کنید.');
    return;
  }

  let selectedVoice = null;
  if (voiceModeSelect.value === 'custom') {
    selectedVoice = customVoiceNameInput.value.trim() || null;
  } else if (voiceModeSelect.value !== 'clone') {
    selectedVoice = voiceModeSelect.value;
  }

  orbBtn.disabled = true;
  updateUI(true, 'connecting');

  try {
    const res = await chrome.runtime.sendMessage({
      target: 'background',
      type: 'START_DUBBING',
      tabId: currentTab.id,
      config: {
        apiKey: savedApiKey,
        targetLanguageCode: targetLangSelect.value,
        voiceName: selectedVoice,
        dubVolume: Number(dubVolumeSlider.value) / 100,
        originalVolume: Number(origVolumeSlider.value) / 100,
        showSubtitles,
        videoSyncLock,
        adaptiveSync: adaptiveSyncCheckbox.checked,
        autoDuck: autoDuckCheckbox.checked,
        systemInstruction: systemInstructionInput.value.trim()
      }
    });

    if (!res || !res.ok) updateUI(false, 'error', res?.error || 'خطا در شروع دوبله.');
    else updateUI(true, res.status || 'live');
  } catch (err) {
    updateUI(false, 'error', err.message);
  } finally {
    orbBtn.disabled = false;
  }
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.target !== 'popup') return;
  if (msg.type === 'STATUS_UPDATE') {
    updateUI(Boolean(msg.isDubbing), msg.status, msg.message, msg.syncLagMs);
  } else if (msg.type === 'HLS_DOWNLOAD_UPDATE') {
    updateHlsDownloadUI(msg.download);
  } else if (msg.type === 'HLS_STREAMS_UPDATED') {
    if (currentTab && msg.tabId === currentTab.id) {
      renderStreams(msg.streams || [], msg.directVideos || []);
    }
  }
});

(async () => {
  await loadAll();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTab = tab || null;

  try {
    const state = await chrome.runtime.sendMessage({ target: 'background', type: 'GET_STATE' });
    if (state) updateUI(Boolean(state.isDubbing), state.status, state.error, state.syncLagMs);
  } catch (_) {}

  if (currentTab?.id && !currentTab.url?.startsWith('chrome://')) {
    try {
      const hlsRes = await chrome.runtime.sendMessage({
        target: 'background',
        type: 'HLS_SCAN_TAB',
        tabId: currentTab.id
      });
      if (hlsRes) {
        renderStreams(hlsRes.streams || [], hlsRes.directVideos || []);
        updateHlsDownloadUI(hlsRes.download);
      }
    } catch (_) {}
  }
})();

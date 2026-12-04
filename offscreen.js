const MODEL_NAME = 'gemini-4-live-translate';
const WS_ENDPOINT =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

const LANG_NAMES = {
  fa: 'Persian', en: 'English', ar: 'Arabic', tr: 'Turkish', de: 'German',
  fr: 'French', es: 'Spanish', ru: 'Russian', ja: 'Japanese', ko: 'Korean'
};

let isRunning = false;
let currentConfig = null;

let videoPaused = false;
let isSeeking = false;
let videoPlaybackRate = 1.0;
let adaptiveSync = true;
let videoSyncLock = true;
let autoDuck = true;
let userOriginalVolume = 0.10;
let ignoreAudioUntil = 0;
let lastAudioStartTime = 0;
let lastSentVideoFactor = 1.0;

let lastInputSpeechMs = 0;
let lastDubReceivedMs = 0;
let consecutiveSilentFrames = 0;
let needFadeIn = false;

let unduckTimer = null;
let syncMonitorInterval = null;
const pendingSubTimers = new Set();

let mediaStream = null;
let captureCtx = null;
let sourceNode = null;
let originalGainNode = null;
let highpassNode = null;
let lowpassNode = null;
let voiceCompressor = null;
let workletNode = null;

let playbackCtx = null;
let dubGainNode = null;
let nextPlayTime = 0;
const activePlaybackSources = new Set();

let ws = null;
let isSetupComplete = false;
let resumptionHandle = null;
let reconnectTimer = null;

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function base64Pcm24kToFloat32(base64) {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = binary.charCodeAt(i);
  const view = new DataView(bytes.buffer);
  const count = Math.floor(len / 2);
  const float32 = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    float32[i] = view.getInt16(i * 2, true) / 32768;
  }
  return float32;
}

function compressSilences(samples, queueLag) {
  if (!adaptiveSync || queueLag <= 0.16) {
    consecutiveSilentFrames = 0;
    needFadeIn = false;
    return samples;
  }

  const FRAME = 240;
  const SILENCE_RMS = 0.0068;
  const maxSilentFrames = queueLag > 0.75 ? 2 : 4;

  const kept = [];
  let totalKept = 0;

  for (let offset = 0; offset < samples.length; offset += FRAME) {
    const end = Math.min(offset + FRAME, samples.length);
    let sum = 0;
    for (let i = offset; i < end; i++) {
      const s = samples[i];
      sum += s * s;
    }
    const rms = Math.sqrt(sum / Math.max(1, end - offset));

    if (rms < SILENCE_RMS) {
      consecutiveSilentFrames++;
      if (consecutiveSilentFrames <= maxSilentFrames) {
        const slice = samples.subarray(offset, end);
        kept.push(slice);
        totalKept += slice.length;
      } else {
        needFadeIn = true;
      }
    } else {
      consecutiveSilentFrames = 0;
      const slice = new Float32Array(samples.subarray(offset, end));
      if (needFadeIn) {
        const ramp = Math.min(72, slice.length);
        for (let j = 0; j < ramp; j++) slice[j] *= j / ramp;
        needFadeIn = false;
      }
      kept.push(slice);
      totalKept += slice.length;
    }
  }

  if (totalKept === 0) return new Float32Array(0);
  if (totalKept === samples.length) return samples;

  const compacted = new Float32Array(totalKept);
  let pos = 0;
  for (const part of kept) {
    compacted.set(part, pos);
    pos += part.length;
  }
  return compacted;
}

function applyDucking(isDubSpeaking) {
  if (!originalGainNode || !captureCtx) return;
  if (unduckTimer) {
    clearTimeout(unduckTimer);
    unduckTimer = null;
  }

  const now = captureCtx.currentTime;
  if (!autoDuck || userOriginalVolume <= 0.005) {
    originalGainNode.gain.setTargetAtTime(userOriginalVolume, now, 0.05);
    return;
  }

  if (isDubSpeaking) {
    const ducked = Math.min(userOriginalVolume, userOriginalVolume * 0.3);
    originalGainNode.gain.setTargetAtTime(ducked, now, 0.045);
  } else {
    unduckTimer = setTimeout(() => {
      if (originalGainNode && captureCtx && activePlaybackSources.size === 0) {
        originalGainNode.gain.setTargetAtTime(userOriginalVolume, captureCtx.currentTime, 0.22);
      }
    }, 280);
  }
}

function sendAudioStreamEnd() {
  if (ws && ws.readyState === WebSocket.OPEN && isSetupComplete) {
    try {
      ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
    } catch (_) {}
  }
}

function clearPendingSubtitles() {
  for (const id of pendingSubTimers) clearTimeout(id);
  pendingSubTimers.clear();
}

function clearPlaybackQueue() {
  clearPendingSubtitles();
  consecutiveSilentFrames = 0;
  needFadeIn = false;
  for (const src of activePlaybackSources) {
    try {
      src.onended = null;
      src.stop();
    } catch (_) {}
  }
  activePlaybackSources.clear();
  if (playbackCtx) {
    nextPlayTime = playbackCtx.currentTime;
    lastAudioStartTime = playbackCtx.currentTime;
  }
  applyDucking(false);
}

function emitSyncedSubtitle(text, turnComplete) {
  if (!isRunning || isSeeking) return;
  if (!text && !turnComplete) return;

  let delayMs = 0;
  if (playbackCtx && lastAudioStartTime > playbackCtx.currentTime) {
    delayMs = clamp(Math.round((lastAudioStartTime - playbackCtx.currentTime) * 1000), 0, 1100);
  }

  const dispatch = () => {
    if (!isRunning || isSeeking) return;
    chrome.runtime.sendMessage({
      target: 'background',
      type: 'OFFSCREEN_TRANSCRIPT',
      outputText: text || '',
      turnComplete: Boolean(turnComplete)
    }).catch(() => {});
  };

  if (delayMs <= 25) {
    dispatch();
  } else {
    const id = setTimeout(() => {
      pendingSubTimers.delete(id);
      dispatch();
    }, delayMs);
    pendingSubTimers.add(id);
  }
}

function scheduleDubbedAudio(base64Audio) {
  if (!playbackCtx || !dubGainNode || !isRunning || isSeeking) return;
  if (performance.now() < ignoreAudioUntil) return;

  lastDubReceivedMs = performance.now();
  const rawSamples = base64Pcm24kToFloat32(base64Audio);
  if (rawSamples.length === 0) return;

  const now = playbackCtx.currentTime;
  let queueLag = Math.max(0, nextPlayTime - now);

  if (adaptiveSync && queueLag > 2.4) {
    clearPlaybackQueue();
    queueLag = 0;
  }

  const samples = compressSilences(rawSamples, queueLag);
  if (samples.length === 0) return;

  const baseRate = clamp(videoPlaybackRate, 0.85, 1.45);
  let pitchSafeBoost = 1.0;
  if (adaptiveSync && queueLag > 0.28) {
    pitchSafeBoost = Math.min(1.10, 1.0 + (queueLag - 0.28) * 0.085);
  }

  const finalRate = clamp(baseRate * pitchSafeBoost, 0.85, 1.5);

  const audioBuffer = playbackCtx.createBuffer(1, samples.length, 24000);
  audioBuffer.getChannelData(0).set(samples);

  const src = playbackCtx.createBufferSource();
  src.buffer = audioBuffer;
  src.playbackRate.value = finalRate;
  src.connect(dubGainNode);

  if (nextPlayTime < now) {
    nextPlayTime = now + 0.012;
  }

  lastAudioStartTime = nextPlayTime;
  src.start(nextPlayTime);
  nextPlayTime += audioBuffer.duration / finalRate;

  activePlaybackSources.add(src);
  applyDucking(true);

  src.onended = () => {
    activePlaybackSources.delete(src);
    if (activePlaybackSources.size === 0) applyDucking(false);
  };
}

function startSyncMonitor() {
  if (syncMonitorInterval) clearInterval(syncMonitorInterval);
  lastSentVideoFactor = 1.0;

  syncMonitorInterval = setInterval(() => {
    if (!isRunning || !playbackCtx || videoPaused || isSeeking) return;

    const nowMs = performance.now();
    const queueLagSec = Math.max(0, nextPlayTime - playbackCtx.currentTime);
    const speakerActive = nowMs - lastInputSpeechMs < 550;
    const waitingForDubSec =
      speakerActive && lastInputSpeechMs > lastDubReceivedMs && activePlaybackSources.size === 0
        ? (nowMs - lastDubReceivedMs) / 1000
        : 0;

    const effectiveLagSec = Math.max(queueLagSec, waitingForDubSec > 1.1 ? waitingForDubSec - 0.7 : 0);

    chrome.runtime.sendMessage({
      target: 'background',
      type: 'OFFSCREEN_LAG_REPORT',
      lagMs: Math.round(queueLagSec * 1000)
    }).catch(() => {});

    let targetFactor = 1.0;
    if (videoSyncLock) {
      if (effectiveLagSec > 1.25) targetFactor = 0.88;
      else if (effectiveLagSec > 0.65) targetFactor = 0.94;
      else if (effectiveLagSec < 0.32) targetFactor = 1.0;
      else targetFactor = lastSentVideoFactor;
    }

    if (targetFactor !== lastSentVideoFactor) {
      lastSentVideoFactor = targetFactor;
      chrome.runtime.sendMessage({
        target: 'background',
        type: 'OFFSCREEN_SYNC_FACTOR',
        factor: targetFactor
      }).catch(() => {});
    }
  }, 300);
}

function buildSetupPayload(config, handle = null) {
  const targetCode = config.targetLanguageCode || 'fa';
  const langLabel = LANG_NAMES[targetCode] || targetCode;

  const generationConfig = {
    responseModalities: ['AUDIO'],
    translationConfig: {
      targetLanguageCode: targetCode,
      echoTargetLanguage: false
    }
  };

  if (config.voiceName) {
    generationConfig.speechConfig = {
      voiceConfig: {
        prebuiltVoiceConfig: { voiceName: config.voiceName }
      }
    };
  }

  const syncPrompt =
    `Real-time simultaneous video dubbing: translate immediately into concise, natural spoken ${langLabel}. ` +
    `Match the speaker's duration tightly; avoid wordy phrasing or pauses so audio stays closely synced with the video.`;

  const instructionText = config.systemInstruction
    ? `${syncPrompt} ${config.systemInstruction}`
    : syncPrompt;

  return {
    setup: {
      model: `models/${MODEL_NAME}`,
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      systemInstruction: { parts: [{ text: instructionText }] },
      generationConfig,
      contextWindowCompression: { slidingWindow: {} },
      sessionResumption: handle ? { handle } : {}
    }
  };
}

function mapCloseError(code, reason) {
  const r = reason || '';
  if (code === 1007) return `خطای تنظیمات مدل (1007): ${r || 'پارامتر نامعتبر'}`;
  if (code === 1008 || r.toLowerCase().includes('api key')) {
    return 'کلید API نامعتبر است یا دسترسی به Gemini 4 فعال نیست.';
  }
  return `قطع ارتباط با سرور (کد ${code}). اینترنت یا VPN را بررسی کنید.`;
}

function reportStatus(status, message = '') {
  chrome.runtime.sendMessage({
    target: 'background',
    type: 'OFFSCREEN_STATUS',
    status,
    message
  }).catch(() => {});
}

function connectWebSocket(isInitial = false) {
  return new Promise((resolve, reject) => {
    if (!isRunning || !currentConfig) {
      reject(new Error('متوقف شد.'));
      return;
    }

    let settled = false;
    isSetupComplete = false;

    const url = `${WS_ENDPOINT}?key=${encodeURIComponent(currentConfig.apiKey)}`;
    const socket = new WebSocket(url);
    ws = socket;

    const timeoutId = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { socket.close(); } catch (_) {}
        reject(new Error('زمان اتصال به سرور جمنای تمام شد. وضعیت VPN را بررسی کنید.'));
      }
    }, 11000);

    socket.onopen = () => {
      socket.send(JSON.stringify(buildSetupPayload(currentConfig, resumptionHandle)));
    };

    socket.onmessage = async (event) => {
      try {
        const raw = event.data instanceof Blob ? await event.data.text() : event.data;
        const data = JSON.parse(raw);

        if (data.setupComplete) {
          isSetupComplete = true;
          clearTimeout(timeoutId);
          if (!settled) {
            settled = true;
            resolve();
          }
          reportStatus(videoPaused ? 'paused' : 'live');
          return;
        }

        if (data.sessionResumptionUpdate?.resumable && data.sessionResumptionUpdate.newHandle) {
          resumptionHandle = data.sessionResumptionUpdate.newHandle;
        }

        if (data.goAway && isRunning) reportStatus('reconnecting');

        if (data.serverContent) {
          const sc = data.serverContent;
          let transcriptPiece = '';

          if (sc.modelTurn?.parts) {
            for (const part of sc.modelTurn.parts) {
              if (part.inlineData?.data) scheduleDubbedAudio(part.inlineData.data);
              if (part.text && !part.thought) transcriptPiece += part.text;
            }
          }

          if (sc.outputTranscription?.text) transcriptPiece += sc.outputTranscription.text;

          const isDone = Boolean(sc.turnComplete || sc.outputTranscription?.finished);
          if (transcriptPiece || isDone) emitSyncedSubtitle(transcriptPiece, isDone);
        }
      } catch (_) {}
    };

    socket.onerror = () => {
      if (!settled && isInitial) {
        clearTimeout(timeoutId);
        settled = true;
        reject(new Error('خطا در اتصال WebSocket به سرور گوگل.'));
      }
    };

    socket.onclose = (event) => {
      clearTimeout(timeoutId);
      isSetupComplete = false;

      if (!settled) {
        settled = true;
        reject(new Error(mapCloseError(event.code, event.reason)));
        return;
      }

      if (!isRunning) return;

      if (event.code === 1007 || event.code === 1008) {
        const fatal = mapCloseError(event.code, event.reason);
        stopEngine();
        chrome.runtime.sendMessage({
          target: 'background',
          type: 'OFFSCREEN_FATAL_ERROR',
          error: fatal
        }).catch(() => {});
        return;
      }

      reportStatus('reconnecting');
      reconnectTimer = setTimeout(async () => {
        if (!isRunning) return;
        try {
          await connectWebSocket(false);
        } catch (_) {
          resumptionHandle = null;
          try {
            await connectWebSocket(false);
          } catch (finalErr) {
            stopEngine();
            chrome.runtime.sendMessage({
              target: 'background',
              type: 'OFFSCREEN_FATAL_ERROR',
              error: finalErr.message
            }).catch(() => {});
          }
        }
      }, 700);
    };
  });
}

async function handleVideoEvent(eventName, playbackRate) {
  if (!isRunning) return;
  if (typeof playbackRate === 'number' && playbackRate > 0) {
    videoPlaybackRate = clamp(playbackRate, 0.75, 1.5);
  }

  if (eventName === 'pause' || eventName === 'waiting') {
    videoPaused = true;
    sendAudioStreamEnd();
    if (playbackCtx && playbackCtx.state === 'running') {
      await playbackCtx.suspend().catch(() => {});
    }
    reportStatus('paused');
  } else if (eventName === 'play' || eventName === 'playing') {
    videoPaused = false;
    isSeeking = false;
    lastDubReceivedMs = performance.now();
    if (playbackCtx && playbackCtx.state === 'suspended') {
      await playbackCtx.resume().catch(() => {});
    }
    reportStatus('live');
  } else if (eventName === 'seeking' || eventName === 'navigate') {
    isSeeking = true;
    clearPlaybackQueue();
    sendAudioStreamEnd();
    ignoreAudioUntil = performance.now() + 500;
  } else if (eventName === 'seeked') {
    isSeeking = false;
    clearPlaybackQueue();
    lastDubReceivedMs = performance.now();
    ignoreAudioUntil = performance.now() + 200;
    if (!videoPaused && playbackCtx && playbackCtx.state === 'suspended') {
      await playbackCtx.resume().catch(() => {});
    }
  }
}

async function startEngine(streamId, config) {
  await stopEngine();

  currentConfig = { ...config };
  isRunning = true;
  resumptionHandle = null;

  userOriginalVolume = config.originalVolume ?? 0.10;
  adaptiveSync = config.adaptiveSync !== false;
  videoSyncLock = config.videoSyncLock !== false;
  autoDuck = config.autoDuck !== false;

  const initVid = config.initialVideoState || {};
  videoPaused = Boolean(initVid.paused);
  videoPlaybackRate = clamp(initVid.playbackRate || 1.0, 0.75, 1.5);
  isSeeking = false;
  ignoreAudioUntil = 0;
  lastDubReceivedMs = performance.now();
  lastInputSpeechMs = 0;

  mediaStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: streamId
      }
    },
    video: false
  });

  playbackCtx = new AudioContext({ sampleRate: 24000, latencyHint: 'interactive' });
  if (videoPaused) await playbackCtx.suspend().catch(() => {});
  else if (playbackCtx.state === 'suspended') await playbackCtx.resume();

  dubGainNode = playbackCtx.createGain();
  dubGainNode.gain.value = config.dubVolume ?? 1.1;
  dubGainNode.connect(playbackCtx.destination);
  nextPlayTime = playbackCtx.currentTime;
  lastAudioStartTime = playbackCtx.currentTime;

  await connectWebSocket(true);

  captureCtx = new AudioContext({ latencyHint: 'interactive' });
  if (captureCtx.state === 'suspended') await captureCtx.resume();

  sourceNode = captureCtx.createMediaStreamSource(mediaStream);

  originalGainNode = captureCtx.createGain();
  originalGainNode.gain.value = userOriginalVolume;
  sourceNode.connect(originalGainNode);
  originalGainNode.connect(captureCtx.destination);

  highpassNode = captureCtx.createBiquadFilter();
  highpassNode.type = 'highpass';
  highpassNode.frequency.value = 100;

  lowpassNode = captureCtx.createBiquadFilter();
  lowpassNode.type = 'lowpass';
  lowpassNode.frequency.value = 7600;
  lowpassNode.Q.value = 0.707;

  voiceCompressor = captureCtx.createDynamicsCompressor();
  voiceCompressor.threshold.value = -24;
  voiceCompressor.knee.value = 18;
  voiceCompressor.ratio.value = 3.5;
  voiceCompressor.attack.value = 0.005;
  voiceCompressor.release.value = 0.12;

  await captureCtx.audioWorklet.addModule(chrome.runtime.getURL('pcm-processor.js'));
  workletNode = new AudioWorkletNode(captureCtx, 'pcm-downsampler-processor');

  workletNode.port.onmessage = (e) => {
    if (
      !isRunning ||
      !isSetupComplete ||
      videoPaused ||
      isSeeking ||
      !ws ||
      ws.readyState !== WebSocket.OPEN
    ) {
      return;
    }

    const pcmView = new Int16Array(e.data);
    let energy = 0;
    for (let i = 0; i < pcmView.length; i += 4) energy += Math.abs(pcmView[i]);
    if (energy / (pcmView.length / 4) > 350) lastInputSpeechMs = performance.now();

    ws.send(
      JSON.stringify({
        realtimeInput: {
          audio: {
            data: arrayBufferToBase64(e.data),
            mimeType: 'audio/pcm;rate=16000'
          }
        }
      })
    );
  };

  sourceNode.connect(highpassNode);
  highpassNode.connect(lowpassNode);
  lowpassNode.connect(voiceCompressor);
  voiceCompressor.connect(workletNode);

  const silentSink = captureCtx.createGain();
  silentSink.gain.value = 0;
  workletNode.connect(silentSink);
  silentSink.connect(captureCtx.destination);

  startSyncMonitor();
}

async function stopEngine() {
  isRunning = false;
  isSetupComplete = false;
  resumptionHandle = null;
  videoPaused = false;
  isSeeking = false;
  lastSentVideoFactor = 1.0;

  if (syncMonitorInterval) { clearInterval(syncMonitorInterval); syncMonitorInterval = null; }
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  if (unduckTimer) { clearTimeout(unduckTimer); unduckTimer = null; }

  if (ws) {
    try { ws.onclose = null; ws.onerror = null; ws.onmessage = null; ws.close(); } catch (_) {}
    ws = null;
  }

  clearPlaybackQueue();

  [workletNode, voiceCompressor, lowpassNode, highpassNode, originalGainNode, sourceNode].forEach((node) => {
    if (node) {
      try {
        if (node.port) node.port.onmessage = null;
        node.disconnect();
      } catch (_) {}
    }
  });
  workletNode = voiceCompressor = lowpassNode = highpassNode = originalGainNode = sourceNode = null;

  if (mediaStream) {
    mediaStream.getTracks().forEach((t) => t.stop());
    mediaStream = null;
  }
  if (captureCtx) { try { await captureCtx.close(); } catch (_) {} captureCtx = null; }
  if (playbackCtx) { try { await playbackCtx.close(); } catch (_) {} playbackCtx = null; }
  dubGainNode = null;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target !== 'offscreen') return;

  if (msg.type === 'OFFSCREEN_START') {
    startEngine(msg.streamId, msg.config)
      .then(() => sendResponse({ ok: true }))
      .catch(async (err) => {
        await stopEngine();
        sendResponse({ ok: false, error: err.message });
      });
    return true;
  }

  if (msg.type === 'OFFSCREEN_STOP') {
    stopEngine().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === 'OFFSCREEN_UPDATE_SETTINGS') {
    if (typeof msg.originalVolume === 'number') {
      userOriginalVolume = msg.originalVolume;
      if (originalGainNode && captureCtx) {
        originalGainNode.gain.setTargetAtTime(userOriginalVolume, captureCtx.currentTime, 0.05);
      }
    }
    if (dubGainNode && typeof msg.dubVolume === 'number') dubGainNode.gain.value = msg.dubVolume;
    if (typeof msg.adaptiveSync === 'boolean') adaptiveSync = msg.adaptiveSync;
    if (typeof msg.videoSyncLock === 'boolean') {
      videoSyncLock = msg.videoSyncLock;
      if (!videoSyncLock) lastSentVideoFactor = 1.0;
    }
    if (typeof msg.autoDuck === 'boolean') autoDuck = msg.autoDuck;
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'OFFSCREEN_VIDEO_EVENT') {
    handleVideoEvent(msg.event, msg.playbackRate);
    return;
  }
});

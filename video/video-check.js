(function () {
  'use strict';

  const { DEFAULT_SHORTCUT, matchesShortcut } =
    typeof module !== 'undefined' && module.exports ? require('../core/shortcut') : globalThis.__daShortcut;
  const SHORTCUT_STORAGE_KEY = 'da_panel_shortcut';
  const SAMPLE_INTERVAL_MS = 200;
  function parseTimestampText(text) {
    if (!text) return null;
    const m = text.match(/\b(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?\b/);
    if (!m) return null;
    const year = Number(m[1]);
    const month = Number(m[2]) - 1;
    const day = Number(m[3]);
    const hour = Number(m[4]);
    const min = Number(m[5]);
    const sec = Number(m[6]);
    const ms = Number((m[7] || '0').padEnd(3, '0'));
    const utc = new Date(year, month, day, hour, min, sec, ms).getTime();
    if (!Number.isFinite(utc)) return null;
    return { ms: utc, text: m[0] };
  }

  // The input is only a playback clock. No vehicle data comes from page text.
  function readVideoTimestamp(doc) {
    for (const input of doc.querySelectorAll('input')) {
      if (!input.getClientRects().length) continue;
      const ts = parseTimestampText(input.value);
      if (ts && ts.text === input.value.trim()) return ts.ms;
    }
    return null;
  }

  function sampleVehicle(doc, read) {
    const videoTimeMs = readVideoTimestamp(doc);
    const m = read(videoTimeMs);
    return {
      videoTimeMs, speed: m.speed ?? null, map: m.map ?? null,
      rawSpeed: m.speed ?? null, rawAccel: m.accel ?? null,
      navigationKnown: Boolean(m.navigationKnown), navigationLost: Boolean(m.navigationLost),
      autoDrive: Boolean(m.autoDrive), navSample: m.navSample || ''
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {parseTimestampText, readVideoTimestamp, sampleVehicle, matchesShortcut};
  }

  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window.__daVideoSensorLoaded) return;
  window.__daVideoSensorLoaded = true;

  let currentShortcut = { ...DEFAULT_SHORTCUT };
  try {
    chrome.storage.local.get([SHORTCUT_STORAGE_KEY], (res) => {
      if (res && res[SHORTCUT_STORAGE_KEY] && res[SHORTCUT_STORAGE_KEY].code) {
        currentShortcut = res[SHORTCUT_STORAGE_KEY];
      }
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes[SHORTCUT_STORAGE_KEY] && changes[SHORTCUT_STORAGE_KEY].newValue) {
        currentShortcut = changes[SHORTCUT_STORAGE_KEY].newValue;
      }
    });
  } catch (e) {}

  // Chuyển phím tắt từ iframe lên trang chính
  if (window !== window.top) {
    window.addEventListener(
      'keydown',
      (e) => {
        if (matchesShortcut(e, currentShortcut)) {
          e.preventDefault();
          e.stopPropagation();
          try {
            if (window.__daUnifiedPanelMountedLocally) {
              window.postMessage({ source: 'DA_EXT_BRIDGE', type: 'TOGGLE_PANEL' }, '*');
            } else {
              window.top.postMessage({ source: 'DA_EXT_BRIDGE', type: 'TOGGLE_PANEL' }, '*');
            }
          } catch (err) {}
        }
      },
      true
    );
  }

  if (!globalThis.__daReadVehicle) return;

  // Trạng thái phát của video: true = đang chạy, false = dừng/đang load, null = không tìm thấy <video>
  let epoch = Date.now();
  const resetPlayback = () => { epoch++; };
  for (const type of ['seeking','emptied','loadedmetadata','visibilitychange']) {
    document.addEventListener(type, resetPlayback, true);
  }
  window.addEventListener('pointerdown', e => {
    if (e.target.closest?.('[role=slider],input[type=range],[aria-label*="Replay" i],[aria-label*="Step" i]')) resetPlayback();
  }, true);
  function readPlayingState(doc) {
    if (doc.querySelector('button[aria-label="Pause"]')) return true;
    if (doc.querySelector('button[aria-label="Play"]')) return false;
    const v = doc.querySelector('video');
    if (!v) return null;
    return !v.paused && !v.ended && v.readyState >= 2;
  }

  function sampleAndEmit() {
    if (document.hidden || !document.body) return;
    const payload = {
      ...sampleVehicle(document, globalThis.__daReadVehicle),
      playing: readPlayingState(document), frameHref: location.href, epoch
    };
    window.top.postMessage({source:'DA_EXT_BRIDGE',type:'VIDEO_METRICS',payload}, '*');
  }

  setInterval(sampleAndEmit, SAMPLE_INTERVAL_MS);
  sampleAndEmit();
})();

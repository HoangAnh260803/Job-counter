(function () {
  'use strict';

  const { DEFAULT_SHORTCUT, matchesShortcut } =
    typeof module !== 'undefined' && module.exports ? require('../core/shortcut') : globalThis.__daShortcut;
  const SHORTCUT_STORAGE_KEY = 'da_panel_shortcut';
  const SAMPLE_INTERVAL_MS = 200;
  let navigationInstructionSeen = false;
  let socketDrivingSignal = null;
  let socketStatus = '';
  if (typeof window !== 'undefined') window.addEventListener('message', (event) => {
    const data = event && event.data;
    if (!data || data.source !== 'DA_JOB_EXT') return;
    if (data.type === 'WS_STATUS') {
      const p = data.payload || {};
      if (p.opened) socketStatus = `WS mở ${p.endpoint || ''}`.trim();
      else socketStatus = `WS frames=${p.frames || 0}${p.navigationFound ? ' · có Navigation' : ' · chưa thấy Navigation'}`;
      return;
    }
    if (data.type !== 'WS_DRIVING_SIGNALS') return;
    const p = data.payload || {};
    socketDrivingSignal = {
      navigationKnown: Boolean(p.navigationKnown),
      navigationLost: Boolean(p.navigationLost),
      autoDrive: Boolean(p.autoDrive),
      at: Number(p.at) || Date.now()
    };
  });
  // Nhãn và giá trị luôn là phần tử nhỏ; bỏ qua phần tử có nhiều con để không đọc text cả khối lớn
  const MAX_CHILDREN_TO_TEST = 8;
  const OWN_IDS = ['da-unified-panel', 'da-video-checker', 'da-job-counter-panel'];


  function isOwnUi(node) {
    if (!node || !node.closest) return false;
    return Boolean(node.closest('#da-unified-panel, #da-video-checker, #da-job-counter-panel'));
  }

  // Chỉ gọi cho các phần tử ứng viên (ít), không gọi cho mọi node
  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    if (isOwnUi(el)) return false;
    try {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') === 0) {
        return false;
      }
      if (typeof el.getBoundingClientRect === 'function') {
        const rect = el.getBoundingClientRect();
        if (typeof window !== 'undefined' && window.innerWidth > 0 && rect.width === 0 && rect.height === 0) {
          const svg = el.closest && el.closest('svg');
          if (!svg) return false;
          const svgRect = svg.getBoundingClientRect();
          if (svgRect.width === 0 && svgRect.height === 0) return false;
        }
      }
    } catch (e) {}
    return true;
  }

  // Đọc text của phần tử nhỏ; trả về '' nếu phần tử quá lớn
  function readShortText(el) {
    if (!el || el.children.length > MAX_CHILDREN_TO_TEST) return '';
    const t = el.textContent;
    if (!t || t.length > 64) return '';
    return t.replace(/−/g,'-').replace(/\s+/g, ' ').trim();
  }

  // Gom tất cả element (có cả shadow DOM) trong 1 lần duyệt, theo thứ tự xuất hiện trong trang
  function collectElements(root) {
    const out = [];
    const stack = [root];
    while (stack.length) {
      const node = stack.pop();
      if (!node || node.nodeType !== 1) continue;
      if (node.tagName === 'SCRIPT' || node.tagName === 'STYLE') continue;
      if (node.id && OWN_IDS.indexOf(node.id) !== -1) continue;
      out.push(node);
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]);
      if (node.shadowRoot) {
        for (let i = node.shadowRoot.children.length - 1; i >= 0; i--) {
          stack.push(node.shadowRoot.children[i]);
        }
      }
    }
    return out;
  }

  // Text toàn trang, bỏ qua UI của extension (chỉ dùng khi cần fallback)
  function collectVisibleText(root) {
    const parts = [];
    const stack = [root];
    while (stack.length) {
      const node = stack.pop();
      if (node.nodeType === 3) {
        const v = (node.nodeValue || '').trim();
        if (v) parts.push(v);
        continue;
      }
      if (node.nodeType !== 1) continue;
      if (node.tagName === 'SCRIPT' || node.tagName === 'STYLE') continue;
      if (node.id && OWN_IDS.indexOf(node.id) !== -1) continue;
      for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]);
      if (node.shadowRoot) {
        for (let i = node.shadowRoot.childNodes.length - 1; i >= 0; i--) {
          stack.push(node.shadowRoot.childNodes[i]);
        }
      }
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }

  function findLabels(elements, labelRegex) {
    const out = [];
    for (const el of elements) {
      const txt = readShortText(el);
      if (!txt || txt.length > 32 || !labelRegex.test(txt)) continue;
      if (!isVisible(el)) continue;
      // Ưu tiên phần tử con sâu nhất mang đúng nhãn
      let childHit = false;
      for (const ch of el.children) {
        const ct = readShortText(ch);
        if (ct && labelRegex.test(ct) && isVisible(ch)) {
          childHit = true;
          break;
        }
      }
      if (!childHit) out.push(el);
    }
    return out;
  }

  function extractValueFromText(text, unitPattern) {
    if (!text) return null;
    const re = new RegExp('(-?\\d+(?:\\.\\d+)?)\\s*' + unitPattern, 'i');
    const m = text.replace(/−/g,'-').match(re);
    if (!m) return null;
    const num = Number(m[1]);
    return Number.isFinite(num) ? num : null;
  }

  function getRectCenter(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return null;
    const r = el.getBoundingClientRect();
    if (!r || (r.width === 0 && r.height === 0)) return null;
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }

  function extractMetricStructurally(root, elements, targetLabels, otherLabels, unitPattern) {
    if (!targetLabels.length) return null;

    // 1. Đi lên tối đa 5 cấp cha từ nhãn để tìm "số + đơn vị"
    for (const labelEl of targetLabels) {
      let cur = labelEl;
      for (let up = 0; up < 5 && cur && cur !== root.parentElement; up++) {
        if (otherLabels.some((o) => cur.contains(o))) break;
        const rawLen = cur.textContent ? cur.textContent.length : 0;
        if (rawLen > 200) break; // khối quá lớn, không phải khối chỉ số
        const txt = (cur.textContent || '').replace(/\s+/g, ' ').trim();
        const val = extractValueFromText(txt, unitPattern);
        if (val !== null) return val;
        cur = cur.parentElement;
      }
    }

    // 2. Fallback: phần tử hiển thị "số + đơn vị" gần nhãn nhất
    const valueRe = new RegExp('^\\s*(-?\\d+(?:\\.\\d+)?)\\s*' + unitPattern + '\\s*$', 'i');
    const candidates = [];
    for (const el of elements) {
      const txt = readShortText(el);
      if (!txt || txt.length > 32 || !valueRe.test(txt)) continue;
      if (!isVisible(el)) continue;
      const hasChildSame = Array.from(el.children).some((ch) => valueRe.test(readShortText(ch)));
      if (hasChildSame) continue;
      if (otherLabels.some((o) => el.contains(o))) continue;
      const c = getRectCenter(el);
      if (c) candidates.push({ val: extractValueFromText(txt, unitPattern), center: c });
    }

    if (candidates.length) {
      let best = null;
      let bestDist = Infinity;
      for (const labelEl of targetLabels) {
        const lc = getRectCenter(labelEl);
        if (!lc) continue;
        for (const cand of candidates) {
          if (cand.val === null) continue;
          const dist = Math.hypot(cand.center.x - lc.x, cand.center.y - lc.y);
          if (dist < bestDist && dist <= 220) {
            bestDist = dist;
            best = cand.val;
          }
        }
      }
      if (best !== null) return best;
    }

    return null;
  }

  function extractMetricTextFallback(fullText, labelPattern, unitPattern, forbiddenBetweenPattern) {
    if (!fullText) return null;
    const value = '(-?\\d+(?:\\.\\d+)?)';
    const beforeRe = new RegExp(value + '\\s*' + unitPattern + '([^\\n]{0,24})' + labelPattern, 'ig');
    let m;
    while ((m = beforeRe.exec(fullText)) !== null) {
      const between = m[2] || '';
      if (!forbiddenBetweenPattern || !forbiddenBetweenPattern.test(between)) {
        return Number(m[1]);
      }
    }

    const afterRe = new RegExp(labelPattern + '([^\\n]{0,32}?)' + value + '\\s*' + unitPattern, 'ig');
    while ((m = afterRe.exec(fullText)) !== null) {
      const between = m[1] || '';
      if (!forbiddenBetweenPattern || !forbiddenBetweenPattern.test(between)) {
        return Number(m[2]);
      }
    }
    return null;
  }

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
    const utc = Date.UTC(year, month, day, hour, min, sec, ms);
    if (!Number.isFinite(utc)) return null;
    return { ms: utc, text: m[0] };
  }

  function readTimestampFromElements(elements, root) {
    const exactRe = /^\s*\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?\s*$/;
    let bestWithMs = null;
    let bestWithoutMs = null;

    for (const el of elements) {
      const txt = el.tagName === 'INPUT' ? el.value.trim() : readShortText(el);
      if (!txt || txt.length > 40 || !exactRe.test(txt)) continue;
      if (!isVisible(el)) continue;
      const parsed = parseTimestampText(txt);
      if (!parsed) continue;
      if (el.tagName === 'INPUT' && txt.includes('.')) return parsed;
      if (txt.includes('.')) bestWithMs = parsed;
      else if (!bestWithoutMs) bestWithoutMs = parsed;
    }

    if (bestWithMs) return bestWithMs;
    if (bestWithoutMs) return bestWithoutMs;
    return parseTimestampText(collectVisibleText(root));
  }

  function readVideoTimestamp(root) {
    if (!root) return null;
    return readTimestampFromElements(collectElements(root), root);
  }

  function readDrivingSignals(root, elements) {
    const text = collectVisibleText(root);
    const autoDrive = /\bAuto\s*Drive\b/i.test(text);
    // Nhãn đứng riêng ("Navigation") hoặc dòng "Navigation: <giá trị>" trong cùng một phần tử
    const navLabels = [
      ...findLabels(elements, /^Navigation\s*:?$/i),
      ...findLabels(elements, /^Navigation\b/i),
      ...findLabels(elements, /^Nav$/i),
      // Dòng dẫn đường thật có dạng "Navigation: 181m aheadLeave roundabout" (dài hơn 32 ký tự)
      ...elements.filter((el) => {
        if (el.children.length) return false;
        const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
        return t.length > 0 && t.length <= 160 && /^Nav(?:igation)?\s*(?::|after\b|\d)/i.test(t) && isVisible(el);
      })
    ].filter((el, i, arr) => arr.indexOf(el) === i);
    const lossWords = /\b(?:lost|missing|unavailable|disabled|off|none|no route|not found|false|null)\b|(?:导航丢失|无导航|未导航|mất điều hướng)/i;
    // The UI sometimes concatenates the instruction with no space (aheadLeave).
    const instructionPresent = /\bNav(?:igation)?\s*(?::\s*|after\s+)?\d+(?:\.\d+)?\s*(?:m|km)\b/i.test(text);
    const explicitLoss = /\bNavigation\b.{0,60}\b(?:lost|missing|unavailable|disabled|off|none|no route|not found|false|null)\b/i.test(text)
      || /(?:导航丢失|无导航|未导航|mất điều hướng)/i.test(text);
    if (instructionPresent) navigationInstructionSeen = true;
    let navigationLost = explicitLoss || (navigationInstructionSeen && !instructionPresent);

    // The viewer often renders a Navigation caption beside a compact value.
    // Inspect only its small ancestors so unrelated page text cannot trigger it.
    for (const label of navLabels) {
      let cur = label;
      for (let up = 0; up < 4 && cur; up++, cur = cur.parentElement) {
        const sample = (cur.textContent || '').replace(/\s+/g, ' ').trim();
        if (!sample || sample.length > 120) break;
        if (lossWords.test(sample)) { navigationLost = true; break; }
        if (cur === root) break;
      }
      if (navigationLost) break;
    }
    const wsFresh = socketDrivingSignal && Date.now() - socketDrivingSignal.at < 5000;
    return {
      navigationLost: wsFresh && socketDrivingSignal.navigationKnown ? socketDrivingSignal.navigationLost : navigationLost,
      navigationKnown: Boolean(wsFresh && socketDrivingSignal.navigationKnown) || navigationInstructionSeen || navLabels.length > 0 || navigationLost,
      autoDrive: autoDrive || Boolean(wsFresh && socketDrivingSignal.autoDrive),
      navSample: (() => {
        // Lấy đoạn text dài nhất (tối đa 160 ký tự) quanh nhãn Navigation: đó là dòng chỉ dẫn hiển thị trên viewer
        let best = '';
        for (const l of navLabels) {
          let cur = l;
          for (let up = 0; up < 3 && cur; up++, cur = cur.parentElement) {
            // Cắt phần "Ahead <số>m..." của khối bên cạnh (không thuộc dòng dẫn đường)
            const t = (cur.textContent || '').replace(/\s+/g, ' ').trim().replace(/\s*Ahead\s*\d[\s\S]*$/i, '').trim();
            if (t.length <= 160 && /^Nav/i.test(t) && t.length > best.length) best = t;
          }
        }
        return best;
      })()
    };
  }

  // Khi không có nhãn "Speed" (ví dụ đã tắt bảng dưới), tốc độ là vòng km/h cạnh vòng Map Limit
  function extractSpeedNearMap(elements, mapLabels) {
    const valueRe = /^\s*(-?\d+(?:\.\d+)?)\s*km\s*\/\s*h\s*$/i;
    const mapCenters = mapLabels.map(getRectCenter).filter(Boolean);
    if (!mapCenters.length) return null;

    const cands = [];
    for (const el of elements) {
      const txt = readShortText(el);
      if (!txt || txt.length > 32 || !valueRe.test(txt) || !isVisible(el)) continue;
      if (Array.from(el.children).some((ch) => valueRe.test(readShortText(ch)))) continue;
      const c = getRectCenter(el);
      if (!c) continue;
      cands.push({ val: Number(txt.match(valueRe)[1]), c });
    }

    // Với mỗi nhãn Map Limit, bỏ đúng 1 vòng gần nhất (vòng Map Limit); phần còn lại nếu đúng 1 vòng thì là Speed
    const remaining = cands.slice();
    for (const m of mapCenters) {
      let best = -1;
      let bestDist = Infinity;
      remaining.forEach((x, i) => {
        const d = Math.hypot(x.c.x - m.x, x.c.y - m.y);
        if (d < bestDist) { bestDist = d; best = i; }
      });
      // Chỉ loại vòng thật sự nằm ngay cạnh nhãn (nhãn Map Limit ở hàng thông tin phía trên thì xa vòng)
      if (best >= 0 && bestDist < 60) remaining.splice(best, 1);
    }
    return remaining.length === 1 ? remaining[0].val : null;
  }

  function extractMetricsFromDocument(doc) {
    const root = doc && doc.body;
    if (!root) return { speed: null, map: null, accel: null, videoTimeMs: null, videoTimeText: '', debug: '' };

    // Chỉ duyệt DOM một lần cho mỗi lần lấy mẫu
    const elements = collectElements(root);
    const driving = readDrivingSignals(root, elements);

    const speedLabels = findLabels(elements, /^Speed\s*:?$/i);
    const mapLabels = findLabels(elements, /^Map\s*Limit\s*:?$/i);
    const accelLabels = findLabels(elements, /^Accel\s*:?$/i);

    const speedUnit = 'km\\s*\\/\\s*h';
    const accelUnit = 'm\\s*\\/\\s*s\\s*(?:²|2|\\^2)';

    let speed = extractMetricStructurally(root, elements, speedLabels, [...mapLabels, ...accelLabels], speedUnit);
    let map = extractMetricStructurally(root, elements, mapLabels, [...speedLabels, ...accelLabels], speedUnit);
    let accel = extractMetricStructurally(root, elements, accelLabels, [...speedLabels, ...mapLabels], accelUnit);
    if (speed === null) speed = extractSpeedNearMap(elements, mapLabels);

    if (speed === null || map === null || accel === null) {
      const fullText = collectVisibleText(root).replace(/−/g,'-');
      if (speed === null) {
        speed = extractMetricTextFallback(
          fullText,
          '(?<![A-Za-z-])Speed(?![A-Za-z-])',
          speedUnit,
          /Map\s*Limit|Accel|km\s*\/\s*h/i
        );
      }
      if (map === null) {
        map = extractMetricTextFallback(
          fullText,
          'Map\\s*Limit',
          speedUnit,
          /(?<![A-Za-z-])Speed(?![A-Za-z-])|Accel|km\s*\/\s*h/i
        );
      }
      if (accel === null) {
        accel = extractMetricTextFallback(
          fullText,
          '(?<![A-Za-z-])Accel(?![A-Za-z-])',
          accelUnit,
          /(?<![A-Za-z-])Speed(?![A-Za-z-])|Map\s*Limit|m\s*\/\s*s/i
        );
      }
    }

    const ts = readTimestampFromElements(elements, root);

    return {
      speed,
      map,
      accel,
      videoTimeMs: ts ? ts.ms : null,
      videoTimeText: ts ? ts.text : '',
      navigationLost: driving.navigationLost,
      navigationKnown: driving.navigationKnown,
      autoDrive: driving.autoDrive,
      navSample: driving.navSample
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      extractMetricsFromDocument,
      extractMetricTextFallback,
      extractValueFromText,
      parseTimestampText,
      readVideoTimestamp,
      matchesShortcut
    };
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

  // Trang job chính (top frame, không phải viewer) không hiển thị video:
  // không quét DOM ở đó để tránh làm lag trang.
  const isViewerPage = /ModelViewer/i.test(location.href) || location.hostname === '10.154.0.221';
  const shouldSample = isViewerPage || (window !== window.top && !/^\/anno-main\/task\//.test(location.pathname));
  if (!shouldSample) return;

  const lastGood = { speed: null, map: null, accel: null };
  let nullTicks = 0;
  let lastSentKey = '';
  let hadMetrics = false;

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

    const m = extractMetricsFromDocument(document);
    const hasAny = m.speed !== null || m.map !== null || m.accel !== null;

    if (hasAny) {
      nullTicks = 0;
      hadMetrics = true;
      if (m.speed !== null) lastGood.speed = m.speed;
      if (m.map !== null) lastGood.map = m.map;
      if (m.accel !== null) lastGood.accel = m.accel;
    } else {
      nullTicks++;
      if (nullTicks > 5) {
        lastGood.speed = null;
        lastGood.map = null;
        lastGood.accel = null;
      }
    }

    // Luôn gửi (đã có chống gửi trùng bằng key bên dưới) để panel nhận được chuỗi debug

    const key = `${m.speed}|${m.map}|${m.accel}|${m.videoTimeMs}|${m.navigationLost}|${m.navigationKnown}|${m.autoDrive}|${hasAny}|${socketStatus}|${m.navSample}`;
    // Khi không có số liệu và không đổi thì không gửi lại
    if (!hasAny && !m.navigationKnown && !m.autoDrive && key === lastSentKey) return;
    lastSentKey = key;

    const video = document.querySelector('video');
    const playbackMs = video && Number.isFinite(video.currentTime) && video.readyState >= 2
      ? video.currentTime * 1000 : null;
    const payload = {
      playbackMs, epoch, rawSpeed: m.speed, rawAccel: m.accel,
      speed: hasAny ? lastGood.speed : m.speed,
      map: hasAny ? lastGood.map : m.map,
      accel: hasAny ? lastGood.accel : m.accel,
      videoTimeMs: m.videoTimeMs,
      videoTimeText: m.videoTimeText,
      navigationLost: m.navigationLost,
      navigationKnown: m.navigationKnown,
      autoDrive: m.autoDrive,
      navSample: m.navSample || '',
      hasMetrics: hasAny,
      playing: readPlayingState(document),
      frameHref: location.href
    };

    try {
      window.top.postMessage({ source: 'DA_EXT_BRIDGE', type: 'VIDEO_METRICS', payload }, '*');
    } catch (e) {}
  }

  // Lấy mẫu định kỳ thay vì MutationObserver (tránh quét lại liên tục khi DOM thay đổi)
  // Bắt lỗi để hiện lên panel (dòng Nav DOM / debug), thay vì lỗi bị nuốt im lặng
  function safeSample() {
    try {
      sampleAndEmit();
    } catch (e) {
      try {
        window.top.postMessage({
          source: 'DA_EXT_BRIDGE',
          type: 'VIDEO_METRICS',
          payload: {
            speed: null, map: null, accel: null, videoTimeMs: null, videoTimeText: '',
            navigationLost: false, navigationKnown: false, autoDrive: false,
            navSample: '', debug: 'LỖI: ' + (e && e.message ? e.message : String(e)),
            hasMetrics: false, playing: null, frameHref: location.href
          }
        }, '*');
      } catch (err) {}
    }
  }

  setInterval(safeSample, SAMPLE_INTERVAL_MS);
  safeSample();
})();

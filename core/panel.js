(function () {
  'use strict';

  const UI_STORAGE_KEY = 'da_unified_ui_state';
  const SHORTCUT_STORAGE_KEY = 'da_panel_shortcut';
  const BATCH_STORAGE_KEY = 'da_batch_job_counts';

  const { DEFAULT_SHORTCUT, matchesShortcut, ignoreShortcut } =
    typeof module !== 'undefined' && module.exports ? require('./shortcut') : globalThis.__daShortcut;

  // Quy tắc giới hạn tốc độ
  // Cao tốc: theo Map Limit. Bình thường: ±10%. Mưa/ẩm ướt: chậm dưới 70%, nhanh trên 110%.
  // Đô thị: theo số làn (40/50/60). Bình thường: ±10%. Mưa/ẩm ướt: chậm dưới 60%, nhanh trên 110%.
  // Tiềm ẩn nguy cơ (đô thị): 30/35/40 ±10%.
  function computeSpeedRule(cfg, mapLimit) {
    if (!cfg || !cfg.road || !cfg.cond) return null;
    const wet = cfg.cond === 'wet';
    if (cfg.road === 'highway') {
      if (mapLimit === null || mapLimit === undefined || mapLimit <= 0) return null;
      return { ref: mapLimit, low: mapLimit * (wet ? 0.7 : 0.9), high: mapLimit * 1.1, wet };
    }
    if (cfg.road === 'urban') {
      const lanes = Number(cfg.lanes);
      if (![1, 2, 3].includes(lanes)) return null;
      if (cfg.cond === 'risk') {
        const ref = [30, 35, 40][lanes - 1];
        return { ref, low: ref * 0.9, high: ref * 1.1, wet: false };
      }
      const ref = [40, 50, 60][lanes - 1];
      return { ref, low: ref * (wet ? 0.6 : 0.9), high: ref * 1.1, wet };
    }
    return null;
  }

  function fmtNum(x) {
    const r = Math.round(x * 10) / 10;
    return Number.isInteger(r) ? String(r) : r.toFixed(1);
  }

  function bandLabel(rule) {
    if (!rule) return '';
    return `${fmtNum(rule.low)}–${fmtNum(rule.high)} km/h`;
  }

  function classifySpeed(speed, rule) {
    if (!Number.isFinite(speed) || !rule) return null;
    if (speed < Math.round(rule.low * 10) / 10) return 'slow';
    if (speed > Math.round(rule.high * 10) / 10) return 'fast';
    return 'normal';
  }

  const speedStyles = {
    fast: {label:'↑ Nhanh', color:'#ff7070', background:'#502232'},
    slow: {label:'↓ Chậm', color:'#ffda44', background:'#493619'},
    normal: {label:'✓ Bình thường', color:'#4ade80', background:'#103c30'},
    waiting: {label:'Chờ tốc độ', color:'#e2e8f0', background:'#334155'}
  };

  function speedStyle(speed, rule) {
    return speedStyles[classifySpeed(speed,rule) || 'waiting'];
  }

  function panelScale(value) {
    return Math.max(0.7, Math.min(1.8, value));
  }

  function resizePanel(start, dx, dy, side) {
    const {width, height, left, scale} = start;
    const horizontal = side === 'left' ? -dx : dx;
    const ratio = (horizontal * width + dy * height) / (width * width + height * height);
    const next = panelScale(scale * (1 + ratio));
    return {scale:next, left:side === 'left' ? left + width * (1 - next / scale) : left};
  }

  function formatShortcutFromEvent(e) {
    if (!e || !e.code) return null;
    if (['AltLeft', 'AltRight', 'ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'MetaLeft', 'MetaRight'].includes(e.code)) {
      return null;
    }
    const parts = [];
    if (e.ctrlKey) parts.push('Ctrl');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    if (e.metaKey) parts.push('Meta');

    let keyLabel = e.code;
    if (keyLabel.startsWith('Key')) keyLabel = keyLabel.slice(3);
    else if (keyLabel.startsWith('Digit')) keyLabel = keyLabel.slice(5);
    parts.push(keyLabel);

    return {
      altKey: Boolean(e.altKey),
      ctrlKey: Boolean(e.ctrlKey),
      shiftKey: Boolean(e.shiftKey),
      metaKey: Boolean(e.metaKey),
      code: e.code,
      label: parts.join('+')
    };
  }


  function clampPosition(left, top, width, height, viewW, viewH) {
    const maxLeft = Math.max(4, viewW - width - 4);
    const maxTop = Math.max(4, viewH - height - 4);
    return {
      left: Math.min(Math.max(4, left), maxLeft),
      top: Math.min(Math.max(4, top), maxTop)
    };
  }

  function updateAccel(state, sample, source, now) {
    const time = sample.videoTimeMs ?? sample.playbackMs;
    const value = sample.rawAccel;
    const elapsed = now - state.at;
    const step = time - state.time;
    const reset = state.source !== source || state.epoch !== sample.epoch ||
      state.clip !== sample.frameHref || step < 0 || elapsed > 800 ||
      step > Math.max(450, elapsed * 2.5);
    if (reset) Object.assign(state,{direction:0,note:'',warning:false});
    const valid = Number.isFinite(value) && Number.isFinite(time) &&
      sample.playing !== false && (reset || step > 0);
    const direction = !valid ? 0 : value >= 4 ? 1 : value <= -4 ? -1 : 0;
    if (direction && direction !== state.direction) {
      state.start = time;
      state.warning = false;
      state.note = 'Chưa đủ thời gian';
    }
    if (direction && time - state.start > 2000) {
      state.warning = true;
      state.note = direction > 0 ? 'Quá nhanh' : 'Phanh gấp';
    } else if (!direction && state.direction && !state.warning) {
      state.note = 'Không đủ thời gian';
    }
    Object.assign(state,{direction,source,time,at:now,epoch:sample.epoch,clip:sample.frameHref});
  }

  function updateDrift(state, sample, source, now) {
    const t = sample.videoTimeMs ?? sample.playbackMs, speed = sample.rawSpeed;
    const step = t - state.time, elapsed = now - state.at;
    const changed = state.source !== source || state.clip !== sample.frameHref ||
      state.epoch !== sample.epoch;
    const fresh = Number.isFinite(t) && Number.isFinite(speed) && speed >= 0;
    const jump = step < 0 || step > Math.max(450, elapsed * 2.5) || elapsed > 800;
    if (changed || jump || !fresh) state.pending = false;
    if (changed || jump || !fresh || sample.playing === false || step === 0) {
      state.armed = state.moved = false;
    }
    Object.assign(state, { source, clip:sample.frameHref, epoch:sample.epoch, time:t, at:now });
    if (!fresh || sample.playing === false || step === 0) return;
    if (speed === 0) {
      if (state.armed && state.moved) state.pending = true;
      state.armed = true;
      state.moved = false;
    } else if (speed >= 10) {
      state.armed = state.moved = false;
    } else if (state.armed) state.moved = true;
  }

  function vehicleDisplay({speed,map,navigationKnown,navigationLost,navSample}) {
    const number = value => Number.isFinite(value) ? fmtNum(value) : '—';
    return {
      speed:number(speed),
      map:number(map),
      navigation:!navigationKnown ? '—' : navigationLost ? 'Mất điều hướng' : navSample || '—'
    };
  }

  function parseJobIds(raw) {
    return raw.split(/[\s,;]+/).filter(Boolean);
  }

  function isJobViewer({pathname, hash}) {
    return [pathname, hash].some(route => /\/ModelViewer(?:\/|$)/i.test(route.split('?')[0]));
  }

  function hasJobSave(doc) {
    // The main Save button can be disabled until the first edit. The
    // invalid-reason dialog has its own switch and Save availability checks.
    return Array.from(doc.querySelectorAll('button')).some(button =>
      /^(?:Lưu|保存|Save)\s*\[?\s*Ctrl\s*\+\s*D/i.test(button.textContent.trim()) &&
      button.getClientRects().length);
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      parseJobIds,
      isJobViewer, hasJobSave,
      computeSpeedRule,
      classifySpeed, speedStyle, resizePanel,
      bandLabel,
      formatShortcutFromEvent,
      matchesShortcut,
      clampPosition, updateDrift, updateAccel, vehicleDisplay
    };
  }

  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window !== window.top) return;
  if (window.__daUnifiedPanelLoaded) return;
  window.__daUnifiedPanelLoaded = true;

  function signedIn() {
    if (/\/(login|sign-in|signin|logout)(?:[/?#]|$)/i.test(location.href) ||
        Array.from(document.querySelectorAll('input[type=password]')).some(el => el.getClientRects().length)) return false;
    return Boolean(window.__daAccount?.() || isJobViewer(location) ||
      document.querySelector('a[href*="/task/myBatch"],a[href*="/task/index"]')?.getClientRects().length);
  }
  let authenticated = false;

  let isViewerPage = isJobViewer(location);
  let canSave = isViewerPage && hasJobSave(document);
  const isJobHost = location.hostname === '10.154.0.145';

  const uiState = {
    visible: true,
    collapsed: false,
    scale: 1,
    activeTab: isViewerPage ? 'checker' : 'jobs',
    left: null,
    top: null,
    cfg: {
      road: '',
      cond: '',
      lanes: ''
    },
    shortcut: { ...DEFAULT_SHORTCUT },
    recordingShortcut: false
  };

  const metrics = {
    speed: null,
    map: null,
    navigationLost: false,
    navigationKnown: false,
    autoDrive: false,
    navSample: ''
  };

  const jobState = {
    learnedApi: null,
    batchCounts: {},
    queryOutputHtml: ''
  };

  let panelEl = null;

  const drift = { pending: false };
  let acceleration = {};

  function saveUiState() {
    try {
      chrome.storage.local.set({
        [UI_STORAGE_KEY]: {
          visible: uiState.visible,
          collapsed: uiState.collapsed,
          scale: uiState.scale,
          activeTab: uiState.activeTab,
          left: uiState.left,
          top: uiState.top,
          cfg: uiState.cfg
        }
      });
    } catch (e) {}
  }

  function saveShortcut() {
    try {
      chrome.storage.local.set({ [SHORTCUT_STORAGE_KEY]: uiState.shortcut });
    } catch (e) {}
  }

  function loadStoredState() {
    try {
      chrome.storage.local.get([UI_STORAGE_KEY, SHORTCUT_STORAGE_KEY, BATCH_STORAGE_KEY], (res) => {
        if (!res) return;
        const savedUi = res[UI_STORAGE_KEY];
        if (savedUi && typeof savedUi === 'object') {
          if (typeof savedUi.visible === 'boolean') uiState.visible = savedUi.visible;
          if (typeof savedUi.collapsed === 'boolean') uiState.collapsed = savedUi.collapsed;
          if (Number.isFinite(savedUi.scale)) uiState.scale = panelScale(savedUi.scale);
          if (typeof savedUi.left === 'number' && typeof savedUi.top === 'number') {
            uiState.left = savedUi.left;
            uiState.top = savedUi.top;
          }
          if (savedUi.cfg && typeof savedUi.cfg === 'object') {
            Object.assign(uiState.cfg, savedUi.cfg);
          }
        }
        if (res[SHORTCUT_STORAGE_KEY] && res[SHORTCUT_STORAGE_KEY].code) {
          uiState.shortcut = res[SHORTCUT_STORAGE_KEY];
        }
        if (res[BATCH_STORAGE_KEY] && typeof res[BATCH_STORAGE_KEY] === 'object') {
          Object.assign(jobState.batchCounts, res[BATCH_STORAGE_KEY]);
        }
        syncUiFromState();
      });
    } catch (e) {}
  }

  function $(id) {
    return document.getElementById(id);
  }

  function applyPanelPosition() {
    if (!panelEl || !panelEl.offsetWidth) return;
    const scale = Math.min(uiState.scale, (window.innerWidth - 8) / panelEl.offsetWidth);
    panelEl.style.transform = 'scale(' + scale + ')';
    $('da-panel-content').style.maxHeight = Math.max(60, (window.innerHeight - 8) / scale - $('da-drag-handle').offsetHeight - 12) + 'px';
    const {width, height} = panelEl.getBoundingClientRect();
    if (uiState.left === null || uiState.top === null) {
      uiState.left = Math.max(12, window.innerWidth - width - 16);
      uiState.top = isViewerPage ? 120 : Math.max(12, window.innerHeight - height - 16);
    }
    const clamped = clampPosition(
      uiState.left,
      uiState.top,
      width, height,
      window.innerWidth,
      window.innerHeight
    );
    uiState.left = clamped.left;
    uiState.top = clamped.top;
    panelEl.style.left = `${clamped.left}px`;
    panelEl.style.top = `${clamped.top}px`;
    panelEl.style.right = 'auto';
    panelEl.style.bottom = 'auto';
  }

  function togglePanelVisibility(forceState) {
    if (!authenticated) return;
    uiState.visible = typeof forceState === 'boolean' ? forceState : !uiState.visible;
    if (panelEl) {
      panelEl.style.display = authenticated && uiState.visible ? 'block' : 'none';
      if (uiState.visible) applyPanelPosition();
    }
    saveUiState();
  }

  function ensurePanel() {
    if (!document.body) return null;
    if (panelEl && document.body.contains(panelEl)) return panelEl;

    panelEl = document.createElement('section');
    panelEl.id = 'da-unified-panel';
    Object.assign(panelEl.style, {
      position: 'fixed',
      transformOrigin: 'top left',
      left: 'auto',
      top: 'auto',
      width: '340px',
      zIndex: '2147483647',
      background: '#0f172a',
      color: '#f8fafc',
      border: '1px solid #334155',
      borderRadius: '10px',
      fontFamily: 'Segoe UI, sans-serif',
      fontSize: '12px',
      boxShadow: '0 12px 32px rgba(0, 0, 0, 0.45)',
      overflow: 'hidden'
    });

    panelEl.innerHTML = `
      <div id="da-drag-handle" style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;background:#1e293b;border-bottom:1px solid #334155;cursor:move;user-select:none;">
        <div style="display:flex;align-items:center;gap:6px;min-width:0;">
          <span style="color:#64748b;font-size:13px;line-height:1;">⠿</span>
          <b style="color:#60a5fa;font-size:12px;white-space:nowrap;">Data Annotation Tool</b>
        </div>
        <div class="da-no-drag" style="display:flex;align-items:center;gap:4px;">
          <button id="da-shortcut-btn" title="Phím tắt bật/tắt (bấm để đổi)" style="background:#0f172a;color:#93c5fd;border:1px solid #334155;border-radius:4px;padding:2px 6px;font-size:10px;cursor:pointer;white-space:nowrap;">H</button>
          <button id="da-collapse-btn" title="Thu gọn / Mở rộng" style="background:#0f172a;color:#cbd5e1;border:1px solid #334155;border-radius:4px;padding:1px 7px;font-size:12px;cursor:pointer;">−</button>
          <button id="da-hide-btn" title="Ẩn bảng (bấm phím tắt để hiện lại)" style="background:#0f172a;color:#fca5a5;border:1px solid #334155;border-radius:4px;padding:1px 7px;font-size:12px;cursor:pointer;">×</button>
        </div>
      </div>
      <div id="da-panel-content" style="overflow-y:auto;overscroll-behavior:contain;">
        <div style="display:flex;background:#0b1220;border-bottom:1px solid #334155;">
          <button id="da-tab-checker" style="flex:1;padding:7px 8px;border:none;background:transparent;color:#94a3b8;font-size:12px;font-weight:600;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px;border-bottom:2px solid transparent;">
            <span id="da-checker-dot" style="width:7px;height:7px;border-radius:50%;background:#64748b;display:inline-block;"></span>
            <span>Check lỗi</span>
          </button>
          <button id="da-tab-jobs" style="flex:1;padding:7px 8px;border:none;background:transparent;color:#94a3b8;font-size:12px;font-weight:600;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px;border-bottom:2px solid transparent;">
            <span>Tìm Job</span>
          </button>
          <button type="button" id="da-tab-claim" style="flex:1;padding:7px 4px;border:none;background:transparent;color:#94a3b8;font-size:12px;font-weight:600;cursor:pointer;display:none;align-items:center;justify-content:center;border-bottom:2px solid transparent;">
            Nhận job
          </button>
          <button id="da-tab-handbook" style="flex:1;padding:7px 8px;border:none;background:transparent;color:#94a3b8;font-size:12px;font-weight:600;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px;border-bottom:2px solid transparent;">
            <span>Sổ tay</span>
          </button>
        </div>

        <div id="da-view-checker" style="padding:10px 12px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">
            <label for="dvc-road" style="color:#cbd5e1;">Loại đường</label>
            <select id="dvc-road" style="flex:1;max-width:190px;padding:4px 6px;border-radius:6px;border:1px solid #475569;background:#1e293b;color:#f8fafc;font-size:12px;">
              <option value="">Chọn...</option>
              <option value="urban">Đô thị</option>
              <option value="highway">Cao tốc</option>
            </select>
          </div>
          <div id="dvc-extra"></div>
          <div id="da-vehicle-status" style="margin-top:10px;border:1px solid #344861;border-radius:10px;overflow:hidden;background:linear-gradient(110deg,#172c46,#172237);font-variant-numeric:tabular-nums;">
            <div style="display:grid;grid-template-columns:minmax(0,1fr) 96px;align-items:center;padding:10px 0;">
              <div style="padding:0 12px;">
                <div style="display:flex;align-items:center;gap:6px;color:#a5cfff;font-weight:600;">
                  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 18a10 10 0 1 1 18 0M12 14l5-6M6 12h1M12 5v1"/><circle cx="12" cy="14" r="1.5"/></svg>
                  Speed
                  <strong id="da-speed-band" title="Giới hạn áp dụng" style="margin-left:auto;padding:3px 7px;border:1px solid #395579;border-radius:6px;background:#203b5b;color:#e0efff;line-height:1.3;text-align:center;">—</strong>
                </div>
                <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:4px;margin-top:5px;">
                  <div style="display:flex;align-items:baseline;gap:4px;">
                    <strong id="da-speed" style="font-size:34px;line-height:1.15;letter-spacing:-1px;">—</strong>
                    <span style="font-size:12px;color:#b3c8df;">km/h</span>
                  </div>
                  <span id="da-speed-grade" role="status" style="padding:4px 7px;border-radius:20px;font-size:11px;font-weight:700;white-space:nowrap;"></span>
                </div>
              </div>
              <div style="border-left:1px solid #3b4c62;display:flex;flex-direction:column;align-items:center;gap:6px;">
                <b style="color:#edf4ff;line-height:1.3;">Map Limit</b>
                <strong id="da-map" style="display:grid;place-items:center;box-sizing:border-box;width:46px;height:46px;border:4px solid #f05258;box-shadow:0 0 0 1px #f8fafc;border-radius:50%;background:#fff;color:#111827;font-size:19px;line-height:1;">—</strong>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:10px;border-top:1px solid #2c4757;background:#112e39;padding:9px 13px;">
              <svg aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#5eead4" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" style="flex:none;"><path d="M12 2 21 21 12 17 3 21Z" fill="#134e4a"/></svg>
              <div style="min-width:0;line-height:1.35;">
                <div style="color:#82ded3;font-weight:600;font-size:11px;letter-spacing:.3px;">Navigation</div>
                <strong id="da-navigation" style="font-size:14px;color:#f0fdfa;overflow-wrap:anywhere;">—</strong>
              </div>
            </div>
          </div>
          <div style="display:flex;gap:8px;margin-top:8px;">
            <button id="da-front" type="button" aria-pressed="false" style="flex:1;background:#2563eb;color:white;border:0;border-radius:6px;padding:6px;cursor:pointer;">Đầu xe</button>
            <button id="da-side" type="button" aria-pressed="false" style="flex:1;background:#2563eb;color:white;border:0;border-radius:6px;padding:6px;cursor:pointer;">Bên hông</button>
          </div>
          <div id="dvc-accel-note" role="status" style="margin-top:6px;font-weight:600"></div>
          <div id="dvc-result" style="display:none;margin-top:8px;padding:7px 8px;border-radius:6px;background:#111c33;border:1px solid #f59e0b;font-weight:600;line-height:1.4;"></div>
          <div id="da-distance" role="status" style="color:#93c5fd;font-size:12px;line-height:1.45;"></div>
          <button id="da-invalid" type="button" style="display:none;width:100%;box-sizing:border-box;margin-top:8px;padding:7px 8px;border-radius:6px;background:#111c33;border:1px solid #ef4444;color:#fca5a5;font:inherit;font-weight:600;line-height:1.4;text-align:left;cursor:pointer;user-select:text;"></button>
          <div id="da-invalid-status" role="status" style="color:#cbd5e1;line-height:1.5"></div>
        </div>

        <div id="da-view-claim" style="padding:10px 12px;display:none;">
          <input id="da-claim-id" autocomplete="off" inputmode="numeric" type="text" aria-label="ID cần nhận" placeholder="Nhập một ID để nhận job" style="box-sizing:border-box;width:100%;padding:6px 8px;margin-bottom:8px;border-radius:6px;border:1px solid #475569;background:#1e293b;color:#fff;font-size:12px;">
        </div>
        <div id="da-view-jobs" style="padding:10px 12px;display:none;">
          <div id="da-api-status" style="margin-bottom:8px;font-size:11px;color:#fbbf24;line-height:1.4;"></div>
          <div id="da-job-query-row" style="display:flex;gap:6px;margin-bottom:8px;">
            <input id="da-batch-input" autocomplete="off" type="text" placeholder="Nhập ID job, ví dụ 17915 17916" style="flex:1;padding:5px 8px;border-radius:6px;border:1px solid #475569;background:#1e293b;color:#fff;font-size:12px;min-width:0;" />
            <button id="da-query-btn" style="background:#2563eb;color:#fff;border:none;border-radius:6px;padding:5px 10px;cursor:pointer;font-weight:600;">Tra cứu</button>
          </div>
          <div style="position:relative;">
            <div id="da-query-out" style="display:none;margin-bottom:8px;max-height:140px;overflow-y:auto;background:#1e293b;border-radius:6px;padding:6px 8px;padding-right:80px;line-height:1.45;"></div>
            <button id="da-details-btn" style="display:none;position:absolute;top:6px;right:6px;background:#334155;color:#e2e8f0;border:none;border-radius:4px;padding:2px 8px;font-size:11px;cursor:pointer;">Chi tiết</button>
          </div>
          <div id="da-results" style="display:none;"></div>
        </div>

        <div id="da-view-handbook" style="padding:8px 10px;display:none;">
          <div id="da-hb-tabs" style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:8px;max-height:96px;overflow-y:auto;"></div>
          <input id="da-hb-input" type="text" placeholder="Lọc trong mục đang mở..." style="width:100%;box-sizing:border-box;padding:5px 8px;border-radius:6px;border:1px solid #475569;background:#1e293b;color:#fff;font-size:12px;margin-bottom:6px;" />
          <div id="da-hb-status" style="color:#94a3b8;font-size:11px;margin-bottom:6px;"></div>
          <div id="da-hb-results" style="max-height:300px;overflow-y:auto;background:#1e293b;border-radius:6px;padding:4px 8px;"></div>
        </div>
      </div>
    `;

    for (const side of ['left','right']) {
      const grip = document.createElement('button');
      grip.id = 'da-resize-' + side;
      grip.type = 'button';
      grip.title = 'Kéo để đổi kích thước · Nhấp đúp để về 100%';
      grip.setAttribute('aria-label', 'Đổi kích thước bảng ở góc dưới ' + (side === 'left' ? 'trái' : 'phải'));
      grip.style.cssText = 'position:absolute;bottom:0;width:20px;height:20px;padding:0;border:0;background:transparent;color:#94a3b8;touch-action:none;user-select:none;';
      grip.style[side] = '0';
      grip.style.cursor = side === 'left' ? 'nesw-resize' : 'nwse-resize';
      grip.innerHTML = '<svg width="20" height="20" viewBox="0 0 20 20" style="display:block" aria-hidden="true"><path d="M5 16L16 5M11 16L16 11" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
      if (side === 'left') grip.firstElementChild.style.transform = 'scaleX(-1)';
      panelEl.appendChild(grip);
    }
    document.body.appendChild(panelEl);
    new ResizeObserver(applyPanelPosition).observe(panelEl);
    wireEvents();
    syncUiFromState();
    applyPanelPosition();
    return panelEl;
  }

  function wireEvents() {
    function bindDrag(target, side) {
      let start;
      target.style.touchAction = 'none';
      target.addEventListener('pointerdown', e => {
        if (e.button !== 0 || !e.isPrimary || (!side && e.target.closest('.da-no-drag,button,input,select'))) return;
        e.preventDefault();
        const rect = panelEl.getBoundingClientRect();
        start = {x:e.clientX, y:e.clientY, left:rect.left, top:rect.top, width:rect.width,
          height:rect.height, scale:rect.width / panelEl.offsetWidth, id:e.pointerId};
        target.setPointerCapture(e.pointerId);
      });
      target.addEventListener('pointermove', e => {
        if (!start || start.id !== e.pointerId) return;
        const dx = e.clientX - start.x;
        const dy = e.clientY - start.y;
        if (side) Object.assign(uiState, resizePanel(start, dx, dy, side));
        else uiState.left = start.left + dx;
        uiState.top = start.top + (side ? 0 : dy);
        applyPanelPosition();
      });
      target.addEventListener('lostpointercapture', e => {
        if (!start || start.id !== e.pointerId) return;
        start = null;
        saveUiState();
      });
      if (!side) return;
      function setSize(scale) {
        uiState.scale = panelScale(scale);
        applyPanelPosition();
        saveUiState();
      }
      target.addEventListener('dblclick', () => setSize(1));
      target.addEventListener('keydown', e => {
        if (!['ArrowUp','ArrowDown','Home'].includes(e.key)) return;
        e.preventDefault();
        setSize(e.key === 'Home' ? 1 : uiState.scale + (e.key === 'ArrowUp' ? 0.1 : -0.1));
      });
    }
    bindDrag($('da-drag-handle'));
    for (const side of ['left','right']) bindDrag($('da-resize-' + side),side);
    window.addEventListener('resize', applyPanelPosition);

    // Header buttons
    $('da-shortcut-btn').addEventListener('click', () => {
      uiState.recordingShortcut = !uiState.recordingShortcut;
      renderHeaderControls();
    });

    $('da-collapse-btn').addEventListener('click', () => {
      uiState.collapsed = !uiState.collapsed;
      syncUiFromState();
      saveUiState();
    });

    $('da-hide-btn').addEventListener('click', () => {
      togglePanelVisibility(false);
    });

    let measurementPort;
    const markMeasurement = selected => {
      for (const mode of ['front', 'side']) {
        const button = $('da-' + mode);
        button.setAttribute('aria-pressed', String(mode === selected));
        button.style.background = mode === selected ? '#047857' : '#2563eb';
      }
    };
    $('da-invalid').onclick = async event => {
      const button = event.currentTarget;
      const reason = invalidReason();
      if (!reason || button.disabled || button.dataset.reason !== reason.phrase || !event.isTrusted) return;
      if (!isJobViewer(location) || !hasJobSave(document)) return;
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && button.contains(selection.anchorNode)) return;
      const url = location.href;
      const status = $('da-invalid-status');
      button.disabled = true;
      status.textContent = 'Đang xử lý…';
      try {
        await globalThis.__daInvalid.confirmInvalid(document, reason,
          () => location.href === url && isViewerPage && button.isConnected && invalidReason() === reason);
        status.textContent = 'Đã nhấn Lưu · ' + reason.phrase;
      } catch (error) {
        status.textContent = error.message;
      } finally {
        button.disabled = false;
        renderCheckerEvaluation();
      }
    };
    for (const mode of ['front', 'side']) {
      $('da-' + mode).onclick = () => {
        if (!isViewerPage) return;
        measurementPort?.close();
        markMeasurement(null);
        const output = $('da-distance');
        const frame = Array.from(document.querySelectorAll('iframe')).find(f =>
          /^https?:\/\/10\.154\.0\.221(?:[:/]|$)/.test(f.src) && f.getClientRects().length);
        if (!frame) {
          output.textContent = 'Chưa thấy trình xem 3D. Hãy đợi job tải xong.';
          return;
        }
        const channel = new MessageChannel();
        measurementPort = channel.port1;
        const finish = ({ message, active }) => {
          clearTimeout(timer);
          if (!active) channel.port1.close();
          markMeasurement(active ? mode : null);
          output.textContent = message;
          $('da-front').disabled = $('da-side').disabled = false;
        };
        $('da-front').disabled = $('da-side').disabled = true;
        markMeasurement(mode);
        output.textContent = '';
        const timer = setTimeout(() => finish({message:'Trình xem chưa phản hồi. Hãy tải lại trang sau khi lưu job.'}), 5000);
        channel.port1.onmessage = e => finish(e.data);
        frame.contentWindow.postMessage({ type: 'DA_MEASURE', mode }, new URL(frame.src).origin, [channel.port2]);
      };
    }
    $('da-tab-checker').addEventListener('click', () => {
      uiState.activeTab = 'checker';
      syncUiFromState();
      saveUiState();
    });

    $('da-tab-claim').addEventListener('click', () => {
      uiState.activeTab = 'claim';
      syncUiFromState();
      $('da-claim-id').focus();
    });
    $('da-tab-jobs').addEventListener('click', () => {
      uiState.activeTab = 'jobs';
      syncUiFromState();
      saveUiState();
    });

    $('da-tab-handbook').addEventListener('click', () => {
      uiState.activeTab = 'handbook';
      syncUiFromState();
      saveUiState();
    });

    $('da-hb-input').addEventListener('input', renderHandbookRules);

    // Nút reset đồng hồ
    // Checker inputs
    $('dvc-road').addEventListener('change', (e) => {
      uiState.cfg.road = e.target.value;
      uiState.cfg.cond = '';
      uiState.cfg.lanes = '';
      renderCheckerExtra();
      saveUiState();
      renderCheckerEvaluation();
    });

    // Tìm Job: nhập Task ID (cột 任务ID) → mở tổng quan của task và đọc số job theo trạng thái
    const daEsc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    const renderTaskResult = (r) => {
      if (r.error) {
        return `<div style="color:#fca5a5;margin-bottom:6px;">${daEsc(r.query)}: ${daEsc(r.error)}</div>`;
      }
      const lines = r.stats
        .map((st) => `<div>${daEsc(st.name)}: <b style="color:#86efac;">${daEsc(st.count)}</b></div>`)
        .join('');
      return `<div style="margin-bottom:8px;"><div style="color:#93c5fd;font-weight:600;margin-bottom:3px;">${daEsc(r.query)} · ID <b>${daEsc(r.taskId)}</b></div>${lines}</div>`;
    };

    let lookupVersion = 0;
    let displayed = [];
    const details = $('da-details-btn');
    const runTaskLookup = async () => {
      const inputEl = $('da-batch-input');
      const outEl = $('da-query-out');
      const raw = (inputEl && inputEl.value) || '';
      const queries = parseJobIds(raw);
      if (!queries.length) return;
      const version = ++lookupVersion;
      details.style.display = 'none';
      outEl.style.display = 'block';
      if (!window.__daJobController || typeof window.__daJobController.lookupJob !== 'function') {
        outEl.innerHTML = '<div style="color:#fca5a5;">Chỉ tra cứu được khi đang ở trang 10.154.0.145.</div>';
        return;
      }
      const results = [];
      for (const q of queries) {
        outEl.innerHTML = `<div style="color:#93c5fd;">Đang tìm ${daEsc(q)}...</div>`;
        results.push(await window.__daJobController.lookupJob(q));
        if (version !== lookupVersion) return;
      }
      outEl.innerHTML = results.map(renderTaskResult).join('');
      displayed = results;
      details.style.display = 'inline-block';
    };

    $('da-query-btn').addEventListener('click', runTaskLookup);
    $('da-batch-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        runTaskLookup();
      }
    });

    details.addEventListener('click', () => showJobDetails(displayed));
  }

  function renderHeaderControls() {
    const scBtn = $('da-shortcut-btn');
    const colBtn = $('da-collapse-btn');
    if (scBtn) {
      if (uiState.recordingShortcut) {
        scBtn.textContent = 'Nhấn phím… (Esc)';
        scBtn.style.background = '#1d4ed8';
        scBtn.style.color = '#ffffff';
      } else {
        scBtn.textContent = uiState.shortcut.label || DEFAULT_SHORTCUT.label;
        scBtn.style.background = '#0f172a';
        scBtn.style.color = '#93c5fd';
      }
    }
    if (colBtn) {
      colBtn.textContent = uiState.collapsed ? '+' : '−';
    }
  }

  function renderCheckerExtra() {
    const root = $('dvc-extra');
    if (!root) return;
    const row = (label, id, opts) => `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">
          <label for="${id}" style="color:#cbd5e1;">${label}</label>
          <select id="${id}" style="flex:1;max-width:190px;padding:4px 6px;border-radius:6px;border:1px solid #475569;background:#1e293b;color:#f8fafc;font-size:12px;">
            <option value="">Chọn...</option>
            ${opts.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}
          </select>
        </div>`;

    if (uiState.cfg.road === 'urban') {
      root.innerHTML =
        row('Điều kiện', 'dvc-cond', [['normal', 'Bình thường'], ['wet', 'Mưa / ẩm ướt'], ['risk', 'Tiềm ẩn nguy cơ']]) +
        row('Số làn', 'dvc-lanes', [['1', '1'], ['2', '2'], ['3', '3']]);
    } else if (uiState.cfg.road === 'highway') {
      root.innerHTML = row('Điều kiện', 'dvc-cond', [['normal', 'Bình thường'], ['wet', 'Mưa / ẩm ướt']]);
    } else {
      root.innerHTML = '';
      return;
    }

    $('dvc-cond').value = uiState.cfg.cond || '';
    $('dvc-cond').addEventListener('change', (e) => {
      uiState.cfg.cond = e.target.value;
      saveUiState();
      renderCheckerEvaluation();
    });
    if ($('dvc-lanes')) {
      $('dvc-lanes').value = uiState.cfg.lanes || '';
      $('dvc-lanes').addEventListener('change', (e) => {
        uiState.cfg.lanes = e.target.value;
        saveUiState();
        renderCheckerEvaluation();
      });
    }
  }

  // Dịch các cụm chỉ dẫn tiếng Anh trên viewer sang tiếng Việt (áp dụng cho dòng hiển thị)
  const NAV_VI = [
    [/\bNavigation\s*:?/gi, 'Điều hướng:'],
    [/\bNav\b\s*:?/gi, 'Điều hướng:'],
    [/(\d+(?:\.\d+)?\s*(?:m|km))\s*ahead\b/gi, 'sau $1'],
    [/\bafter\s+(\d+(?:\.\d+)?\s*(?:m|km))/gi, 'sau $1'],
    [/\bcontinue straight\b/gi, 'tiếp tục đi thẳng'],
    [/\bgo straight\b/gi, 'đi thẳng'],
    [/\bleave\s+(?:roundabout|ring)\b/gi, 'rời vòng xuyến'],
    [/\bslight\s+left\b/gi, 'hơi trái'],
    [/\bslight\s+right\b/gi, 'hơi phải'],
    [/\bturn left\b/gi, 'rẽ trái'],
    [/\bturn right\b/gi, 'rẽ phải'],
    [/\bkeep left\b/gi, 'giữ bên trái'],
    [/\bkeep right\b/gi, 'giữ bên phải'],
    [/\bu-turn\b/gi, 'quay đầu'],
    [/\bmerge\b/gi, 'nhập làn'],
    [/\bexit\b/gi, 'ra khỏi'],
    [/\bramp\b/gi, 'đường nhánh'],
    [/\broundabout\b|\bring\b/gi, 'vòng xuyến'],
    [/\bahead\b/gi, 'phía trước'],
    [/\bstraight\b/gi, 'thẳng'],
    [/\bleft\b/gi, 'trái'],
    [/\bright\b/gi, 'phải']
  ];
  function translateNav(text) {
    // Tách "Nav" dính liền với chữ sau (vd "Navafter" -> "Nav after"), trừ "Navigation"
    let out = String(text || '').replace(/^Nav(?!igation)(?=[a-z])/i, 'Nav ');
    for (const [re, vi] of NAV_VI) out = out.replace(re, vi);
    return out.replace(/\s+/g, ' ').trim();
  }

  function limitHint(cfg) {
    if (!cfg.road) return 'Chọn loại đường';
    if (!cfg.cond) return 'Chọn điều kiện';
    if (cfg.road === 'urban') return 'Chọn số làn';
    if (metrics.map === 0) return 'Map Limit = 0';
    if (metrics.map == null) return 'Chờ Map Limit';
    return 'chưa đủ thông tin';
  }

  function invalidReason() {
    return globalThis.__daInvalid.detect(uiState.cfg.road, metrics, drift.pending);
  }

  function renderCheckerEvaluation() {
    if (!panelEl) return;
    const note = $('dvc-accel-note');
    const resultEl = $('dvc-result');
    if (!note || !resultEl) return;
    const display = vehicleDisplay(metrics);
    for (const [key,value] of Object.entries(display)) {
      const field = $('da-' + key);
      if (field.textContent !== value) field.textContent = value;
    }
    $('da-map').style.fontSize = display.map.length >= 3 ? '16px' : '19px';
    $('da-navigation').style.color = metrics.navigationLost ? '#fda4af' : '#f0fdfa';
    note.textContent = acceleration.warning ? acceleration.note : '';
    note.style.color = '#fca5a5';
    const rule = computeSpeedRule(uiState.cfg, metrics.map);
    const band = $('da-speed-band');
    const range = rule ? bandLabel(rule) : limitHint(uiState.cfg);
    if (band.textContent !== range) band.textContent = range;
    band.style.fontSize = rule ? '13px' : '11px';
    const badge = $('da-speed-grade');
    const {label, color, background} = speedStyle(metrics.speed,rule);
    $('da-speed').style.color = color;
    badge.style.display = rule ? 'inline-block' : 'none';
    if (badge.textContent !== label) badge.textContent = label;
    badge.style.color = color;
    badge.style.background = background;
    const reason = invalidReason();
    const confirm = $('da-invalid');
    if (confirm.disabled) return;
    if (confirm.dataset.reason !== (reason?.phrase || '') || confirm.dataset.canSave !== String(canSave)) {
      confirm.dataset.canSave = String(canSave);
      confirm.setAttribute('aria-disabled', String(!canSave));
      confirm.style.cursor = canSave ? 'pointer' : 'text';
      confirm.dataset.reason = reason?.phrase || '';
      confirm.style.display = reason ? 'block' : 'none';
      confirm.textContent = reason ? 'Không hợp lệ · ' + reason.label : '';
      confirm.title = !canSave ? 'Chỉ xem cảnh báo' : reason ? 'Nhấn để lưu lý do: ' + reason.phrase : '';
      $('da-invalid-status').textContent = '';
    }
    resultEl.style.display = drift.pending && !reason ? 'block' : 'none';
    if (drift.pending && !reason && !$('da-drift-ok')) {
      resultEl.innerHTML =
        `<span style="color:#fbbf24;">Cảnh báo · Nghi trôi xe</span>` +
        `<br><span style="font-size:11px;color:#cbd5e1;font-weight:400;">Tốc độ từ 0 lên dưới 10 km/h rồi về 0. Cần xác nhận.</span>` +
        `<br><button id="da-drift-ok" style="margin-top:6px;background:#334155;color:#e2e8f0;border:none;border-radius:4px;padding:3px 8px;font-size:11px;cursor:pointer;">Không phải trôi xe · bỏ cảnh báo</button>`;
      const ok = $('da-drift-ok');
      if (ok) ok.addEventListener('click', () => {
        drift.pending = false;
        renderCheckerEvaluation();
      });
    }
  }

  function renderAccountImage(rows) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const width = 500;
    const height = 32 + rows.length * 26;
    canvas.width = width * 2;
    canvas.height = height * 2;
    ctx.scale(2, 2);
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, width, height);
    ctx.textBaseline = 'middle';
    rows.forEach(({ text, color, bold, count }, i) => {
      const y = 29 + i * 26;
      ctx.font = (bold ? '600 16px' : '14px') + ' Segoe UI, sans-serif';
      ctx.fillStyle = color || '#e2e8f0';
      ctx.fillText(text, 16, y, count ? 380 : 468);
      if (count) {
        ctx.fillStyle = '#86efac';
        ctx.textAlign = 'right';
        ctx.fillText(count + ' job', width - 16, y);
        ctx.textAlign = 'left';
      }
    });
    const img = document.createElement('img');
    img.alt = rows.map(r => r.text + (r.count ? ' · ' + r.count + ' job' : '')).join('\n');
    img.src = canvas.toDataURL('image/png');
    img.style.cssText = 'display:block;width:100%;height:auto;';
    return img;
  }

  async function showJobDetails(results) {
    if ($('da-details-popup')) return;
    const overlay = document.createElement('div');
    overlay.id = 'da-details-popup';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;z-index:2147483647;';
    overlay.innerHTML = `
      <div role="dialog" aria-label="Chi tiết job" style="width:min(500px,92vw);max-height:90vh;display:flex;flex-direction:column;background:#0f172a;color:#f8fafc;border-radius:12px;overflow:hidden;border:1px solid #475569;font:14px Segoe UI,sans-serif;">
        <div style="display:flex;align-items:center;justify-content:space-between;background:#1e293b;padding:12px 16px;">
          <strong>Tài khoản đang làm job</strong>
          <button style="background:#334155;color:white;border:0;border-radius:5px;padding:5px 12px;cursor:pointer;">Đóng</button>
        </div>
        <div class="da-images" style="overflow:auto;"></div>
        <div role="status" style="padding:12px 16px;color:#93c5fd;"></div>
      </div>`;
    const images = overlay.querySelector('.da-images');
    const status = overlay.querySelector('[role=status]');
    const close = () => overlay.remove();
    overlay.querySelector('button').onclick = close;
    overlay.onclick = e => { if (e.target === overlay) close(); };
    overlay.onkeydown = e => { if (e.key === 'Escape') close(); };
    document.body.appendChild(overlay);
    overlay.querySelector('button').focus();

    const cancelled = () => !overlay.isConnected;
    const rows = [];
    for (const result of results) {
      if (cancelled()) return;
      const id = result.taskId || result.query;
      status.textContent = 'Đang tải tài khoản · ID ' + id;
      rows.push({ text: 'ID ' + id, color: '#93c5fd', bold: true });
      if (result.error) {
        rows.push({ text: result.error, color: '#fca5a5' });
        continue;
      }
      const active = result.stats.filter(s => ['Đang gán nhãn', 'Đang QC1', 'Đang QC2'].includes(s.name));
      const expected = active.reduce((sum, s) => sum + s.count, 0);
      if (!expected) {
        rows.push({ text: 'Không có job đang gán nhãn, QC1 hoặc QC2', color: '#94a3b8' });
        continue;
      }
      try {
        const accounts = await window.__daJobController.lookupAccounts(id, cancelled);
        for (const { stage, name, count } of accounts) {
          rows.push({ text: stage + '  ·  ' + name, count });
        }
        const found = accounts.reduce((sum, a) => sum + a.count, 0);
        if (found !== expected) {
          rows.push({ text: 'Đọc được ' + found + ' job đang làm · Thống kê lúc tra cứu: ' + expected, color: '#fbbf24' });
        }
      } catch (err) {
        rows.push({ text: err.message, color: '#fca5a5' });
      }
    }
    if (cancelled()) return;
    status.remove();
    // Giới hạn chiều cao mỗi ảnh để tránh vượt kích thước canvas.
    for (let i = 0; i < rows.length; i += 200) {
      images.appendChild(renderAccountImage(rows.slice(i, i + 200)));
    }
  }

  function renderJobsTab() {
    if (!panelEl) return;
    const apiStatusEl = $('da-api-status');
    const resultsEl = $('da-results');
    const queryRowEl = $('da-job-query-row');
    if (!apiStatusEl || !resultsEl) return;

    const entries = Object.entries(jobState.batchCounts);

    if (!isJobHost) {
      apiStatusEl.style.color = '#94a3b8';
      apiStatusEl.textContent = 'Đang xem ở trang phụ (.221). Mở tab 10.154.0.145 để tra cứu Task ID.';
      if (queryRowEl) queryRowEl.style.opacity = '0.6';
    } else {
      apiStatusEl.style.color = '#86efac';
      apiStatusEl.textContent = '';
      if (queryRowEl) queryRowEl.style.opacity = '1';
    }

    const recent = entries.slice(-12).reverse();
    if (recent.length) {
      resultsEl.innerHTML = recent
        .map(
          ([id, info]) =>
            `<div>Lô <b>${id}</b>: <b style="color:#86efac;">${info.count}</b> job <span style="color:#94a3b8;font-size:10px;">(${info.source} • ${info.updatedAt})</span></div>`
        )
        .join('');
    } else {
      resultsEl.innerHTML = '<div style="color:#94a3b8;">Chưa có dữ liệu lô nào.</div>';
    }
  }

  let hbGroupIdx = 0;

  function renderHandbookTabs() {
    const tabsEl = $('da-hb-tabs');
    const groups = (window.__daHandbook && window.__daHandbook.groups) || [];
    if (!tabsEl) return;
    tabsEl.textContent = '';
    groups.forEach((g, i) => {
      const on = i === hbGroupIdx;
      const b = document.createElement('button');
      b.textContent = g.name;
      b.title = g.name;
      b.style.cssText = `padding:4px 7px;border-radius:6px;border:1px solid ${on ? '#3b82f6' : '#334155'};background:${on ? '#1e3a8a' : '#1e293b'};color:${on ? '#f8fafc' : '#cbd5e1'};font-size:11px;cursor:pointer;text-align:left;`;
      b.addEventListener('click', () => {
        hbGroupIdx = i;
        renderHandbookTabs();
        renderHandbookRules();
      });
      tabsEl.appendChild(b);
    });
  }

  function renderHandbookRules() {
    const statusEl = $('da-hb-status');
    const resultsEl = $('da-hb-results');
    const input = $('da-hb-input');
    const hb = window.__daHandbook;
    if (!statusEl || !resultsEl) return;
    if (!hb || !hb.groups || !hb.groups.length) {
      statusEl.textContent = 'Chưa tải được dữ liệu sổ tay.';
      return;
    }

    const g = hb.groups[hbGroupIdx] || hb.groups[0];
    const qf = hb.fold((input && input.value) || '').trim();
    const rules = qf
      ? g.rules.filter((r) => hb.fold(`${r.stt} ${r.vi} ${r.zh}`).includes(qf))
      : g.rules;

    statusEl.textContent = `${g.name} · ${rules.length}/${g.rules.length} quy tắc`;
    resultsEl.textContent = '';

    for (const r of rules) {
      const card = document.createElement('div');
      card.style.cssText = 'padding:7px 0;border-bottom:1px solid #334155;';

      const head = document.createElement('div');
      head.style.cssText = 'color:#93c5fd;font-size:10px;font-weight:600;margin-bottom:3px;';
      head.textContent = r.stt ? `STT ${r.stt}` : '';

      const body = document.createElement('div');
      body.style.cssText = 'color:#e2e8f0;font-size:11px;line-height:1.55;white-space:pre-wrap;word-break:break-word;';
      body.textContent = r.vi;

      card.appendChild(head);
      card.appendChild(body);

      if (r.zh) {
        const zh = document.createElement('div');
        zh.style.cssText = 'display:none;margin-top:5px;padding:5px 7px;background:#0b1220;border-radius:4px;color:#94a3b8;font-size:10.5px;line-height:1.5;white-space:pre-wrap;word-break:break-word;';
        zh.textContent = r.zh;
        const toggle = document.createElement('button');
        toggle.textContent = 'Xem tiếng Trung ▾';
        toggle.style.cssText = 'margin-top:4px;background:#334155;color:#e2e8f0;border:none;border-radius:4px;padding:2px 8px;font-size:10px;cursor:pointer;';
        toggle.addEventListener('click', () => {
          const open = zh.style.display === 'none';
          zh.style.display = open ? 'block' : 'none';
          toggle.textContent = open ? 'Ẩn tiếng Trung ▴' : 'Xem tiếng Trung ▾';
        });
        card.appendChild(toggle);
        card.appendChild(zh);
      }
      resultsEl.appendChild(card);
    }
  }

  function syncUiFromState() {
    if (!panelEl) return;
    panelEl.style.display = authenticated && uiState.visible ? 'block' : 'none';
    const contentEl = $('da-panel-content');
    panelEl.style.paddingBottom = uiState.collapsed ? '0' : '8px';
    for (const side of ['left','right']) $('da-resize-' + side).style.display = uiState.collapsed ? 'none' : 'block';
    if (contentEl) contentEl.style.display = uiState.collapsed ? 'none' : 'block';

    const tabs = {
      checker: ['da-tab-checker', 'da-view-checker'],
      jobs: ['da-tab-jobs', 'da-view-jobs'],
      claim: ['da-tab-claim', 'da-view-claim'],
      handbook: ['da-tab-handbook', 'da-view-handbook']
    };
    const active = isViewerPage || (isJobHost && uiState.activeTab === 'claim') ? uiState.activeTab : 'jobs';
    for (const key of Object.keys(tabs)) {
      const isOn = key === active;
      const tabEl = $(tabs[key][0]);
      const viewEl = $(tabs[key][1]);
      if (viewEl) viewEl.style.display = isOn ? 'block' : 'none';
      if (tabEl) {
        const shown = key === 'claim' ? isJobHost : isViewerPage || key === 'jobs';
        tabEl.style.display = shown ? 'flex' : 'none';
        tabEl.style.color = isOn ? '#f8fafc' : '#94a3b8';
        tabEl.style.borderBottomColor = isOn ? '#3b82f6' : 'transparent';
        tabEl.style.background = isOn ? '#131f38' : 'transparent';
      }
    }

    if (active === 'handbook') {
      renderHandbookTabs();
      renderHandbookRules();
    }

    if ($('dvc-road')) $('dvc-road').value = uiState.cfg.road || '';
    renderHeaderControls();
    renderCheckerExtra();
    renderCheckerEvaluation();
    renderJobsTab();
    if (uiState.visible) applyPanelPosition();
  }

  function replayReset() {
    acceleration = {};
    Object.assign(drift, {source:null, armed:false, moved:false, pending:false});
    if (panelEl && isViewerPage) renderCheckerEvaluation();
  }
  document.addEventListener('visibilitychange', replayReset);
  document.addEventListener('click', event => {
    const button = event.target.closest?.('button');
    if (button && /^(Phát lại|Replay|重播|重新播放)$/i.test(button.textContent.trim())) replayReset();
  }, true);

  // Receive video telemetry & shortcut messages from iframes (or self)
  window.addEventListener('message', (event) => {
    const data = event && event.data;
    if (!data || data.source !== 'DA_EXT_BRIDGE') return;

    if (data.type === 'TOGGLE_PANEL') {
      togglePanelVisibility();
      return;
    }

    if (data.type === 'VIDEO_METRICS' && data.payload) {
      if (!/^https?:\/\/10\.154\.0\.221(?::\d+)?$/.test(event.origin)) return;
      const now = Date.now();
      const p = data.payload;
      metrics.speed = p.speed;
      metrics.map = p.map;
      metrics.navigationKnown = p.navigationKnown;
      metrics.navigationLost = p.navigationLost;
      metrics.navSample = p.navSample;
      metrics.autoDrive = p.autoDrive;
      if (isViewerPage && !document.hidden && (p.rawSpeed != null || drift.source === event.source)) {
        updateDrift(drift, p, event.source, now);
      }
      if (isViewerPage && !document.hidden && (p.rawAccel != null || acceleration.source === event.source)) {
        updateAccel(acceleration, p, event.source, now);
      }
      renderCheckerEvaluation();
    }
  });

  // Receive job updates from content.js
  window.addEventListener('da-job-state-updated', (e) => {
    const detail = (e && e.detail) || {};
    if ('learnedApi' in detail) jobState.learnedApi = detail.learnedApi;
    if (detail.batchCounts) jobState.batchCounts = detail.batchCounts;
    renderJobsTab();
  });

  // Listen to storage changes across tabs (e.g., learned API or batch counts updated in Tab 1)
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes[BATCH_STORAGE_KEY] && changes[BATCH_STORAGE_KEY].newValue) {
        jobState.batchCounts = changes[BATCH_STORAGE_KEY].newValue;
        renderJobsTab();
      }
      if (changes[SHORTCUT_STORAGE_KEY] && changes[SHORTCUT_STORAGE_KEY].newValue) {
        uiState.shortcut = changes[SHORTCUT_STORAGE_KEY].newValue;
        renderHeaderControls();
      }
    });
  } catch (e) {}

  // Global keyboard shortcut handler on top window
  window.addEventListener(
    'keydown',
    (e) => {
      if (uiState.recordingShortcut) {
        if (ignoreShortcut(e)) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.code === 'Escape') {
          uiState.recordingShortcut = false;
          renderHeaderControls();
          return;
        }
        const next = formatShortcutFromEvent(e);
        if (next) {
          uiState.shortcut = next;
          uiState.recordingShortcut = false;
          saveShortcut();
          renderHeaderControls();
        }
        return;
      }

      if (matchesShortcut(e, uiState.shortcut)) {
        e.preventDefault();
        e.stopPropagation();
        togglePanelVisibility();
      }
    },
    true
  );

  // Expose minimal API for popup.js / content.js
  window.__daPanelController = {
    toggle: togglePanelVisibility,
    setTab: (tab) => {
      if (tab === 'checker' || tab === 'jobs' || tab === 'handbook') {
        uiState.activeTab = tab;
        syncUiFromState();
        saveUiState();
      }
    },
    getShortcutLabel: () => uiState.shortcut.label
  };

  function boot() {
    if (!document.body) return;
    ensurePanel();
    loadStoredState();
    setInterval(() => {
      const next = isJobViewer(location);
      const loggedIn = signedIn();
      const saveAvailable = next && loggedIn && hasJobSave(document);
      if (canSave !== saveAvailable) {
        canSave = saveAvailable;
        renderCheckerEvaluation();
      }
      if (next === isViewerPage && authenticated === loggedIn) return;
      authenticated = loggedIn;
      if (!loggedIn) $('da-details-popup')?.remove();
      acceleration = {};
      Object.assign(drift, {source:null, armed:false, moved:false, pending:false});
      isViewerPage = next;
      uiState.activeTab = next ? 'checker' : 'jobs';
      syncUiFromState();
    }, 750);
  }

  if (document.body) {
    boot();
  } else {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  }
})();

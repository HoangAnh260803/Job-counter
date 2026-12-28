(function () {
  'use strict';

  // Keep the paused 3D frame readable for the distance tool after compositing.
  if (location.hostname === '10.154.0.221' && window !== window.top) {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, options) {
      if (/^(?:webgl2?|experimental-webgl)$/.test(type)) {
        return getContext.call(this, type, { ...options, preserveDrawingBuffer: true });
      }
      return getContext.apply(this, arguments);
    };
  }

  // Không parse response quá lớn (tránh tốn CPU và RAM)
  const MAX_PARSE_CHARS = 3000000;
  const MAX_LOG_ENTRIES = 30;
  const MAX_BODY_SCAN_CHARS = 2000;

  const capturedRequests = [];
  let learnedDetailReq = null;

  function emit(type, payload) {
    try {
      window.postMessage({ source: 'DA_JOB_EXT', type, payload }, '*');
    } catch (e) {}
  }

  // Viewer telemetry can arrive over WebSocket instead of DOM text. Inspect
  // only navigation/drive-related fields and publish normalized signals.
  let socketFrameCount = 0;
  function inspectSocketFrame(data) {
    const parseFrame = (text) => {
      if (!text || text.length > MAX_PARSE_CHARS) return;
      socketFrameCount++;
      const json = safeParse(text);
      const haystack = String(text);
      let navigationKnown = false;
      let navigationLost = false;
      let autoDrive = /\bauto[ _-]?drive\b/i.test(haystack);
      const lostText = /\b(?:lost|missing|unavailable|disabled|no[_ -]?route|not[_ -]?found)\b|导航丢失|无导航|未导航|mất điều hướng/i;
      const navKey = /(?:navigat|nav(?:status|info|data|state|lost|available)?|route|guidance|next.?turn|maneuver|direction)/i;
      const negativeNavKey = /(?:lost|missing|unavailable|disabled|no.?route|absent|error)/i;
      const visit = (value, key, depth, inNavigation) => {
        if (depth > 12 || value == null) return;
        const navigationContext = inNavigation || navKey.test(key || '');
        if (typeof value === 'string') {
          if (/auto[ _-]?drive/i.test(value)) autoDrive = true;
          if (navigationContext) {
            navigationKnown = true;
            if (lostText.test(value) || /^(?:false|off|none|null|0)$/i.test(value.trim()) || negativeNavKey.test(key || '')) navigationLost = true;
            if (/\d+(?:\.\d+)?\s*(?:m|km)\s+ahead|\b(?:turn|roundabout|keep left|keep right|exit|straight)\b/i.test(value)) {
              navigationLost = false;
            }
          }
          return;
        }
        if (typeof value === 'boolean' && navigationContext) {
          navigationKnown = true;
          if ((!value && !negativeNavKey.test(key || '')) || (value && negativeNavKey.test(key || ''))) navigationLost = true;
          else navigationLost = false;
          return;
        }
        if (typeof value === 'number' && navigationContext) {
          navigationKnown = true;
          if (value > 0) navigationLost = false;
          return;
        }
        if (Array.isArray(value)) { for (const item of value) visit(item, key, depth + 1, navigationContext); return; }
        if (typeof value === 'object') {
          for (const [k, v] of Object.entries(value)) visit(v, k, depth + 1, navigationContext);
        }
      };
      if (json && typeof json === 'object') visit(json, '', 0, false);
      if (/\bNavigation\s*:\s*\d+(?:\.\d+)?\s*(?:m|km)\s+ahead/i.test(haystack)) {
        navigationKnown = true;
        navigationLost = false;
      }
      if (navigationKnown || autoDrive) {
        emit('WS_DRIVING_SIGNALS', { navigationKnown, navigationLost, autoDrive, at: Date.now() });
      }
      emit('WS_STATUS', { frames: socketFrameCount, navigationFound: navigationKnown, autoDriveFound: autoDrive });
    };
    if (typeof data === 'string') parseFrame(data);
    else if (data instanceof ArrayBuffer) parseFrame(new TextDecoder().decode(data));
    else if (ArrayBuffer.isView(data)) parseFrame(new TextDecoder().decode(data));
    else if (data instanceof Blob) data.text().then(parseFrame).catch(() => {});
    else {
      socketFrameCount++;
      emit('WS_STATUS', { frames: socketFrameCount, navigationFound: false, autoDriveFound: false, kind: typeof data });
    }
  }

  // Proxy tự chuyển tiếp prototype về WebSocket gốc; KHÔNG gán lại prototype (gây TypeError và dừng cả script)
  try {
    const NativeWebSocket = window.WebSocket;
    if (NativeWebSocket) {
      window.WebSocket = new Proxy(NativeWebSocket, {
        construct(target, args) {
          const socket = Reflect.construct(target, args, target);
          try { emit('WS_STATUS', { opened: true, endpoint: new URL(String(args[0]), location.href).host }); } catch (e) {}
          socket.addEventListener('message', (event) => {
            try { inspectSocketFrame(event.data); } catch (e) {}
          });
          return socket;
        }
      });
    }
  } catch (e) {}

  function safeParse(text) {
    try {
      return JSON.parse(text);
    } catch (e) {
      return null;
    }
  }

  // Chỉ xử lý response dạng JSON/text; bỏ qua ảnh, file, stream...
  function isJsonLike(contentType) {
    const ct = String(contentType || '').toLowerCase();
    return ct === '' || ct.includes('json') || ct.includes('text/plain');
  }

  function extractTotalFromJson(json) {
    if (!json || typeof json !== 'object') return null;
    const candidates = [json, json.data, json.result, json.page];
    for (const obj of candidates) {
      if (!obj || typeof obj !== 'object') continue;
      if (typeof obj.total === 'number') return obj.total;
      if (typeof obj.totalCount === 'number') return obj.totalCount;
      if (typeof obj.count === 'number') return obj.count;
      const list = obj.records || obj.list || obj.rows || obj.items;
      if (Array.isArray(list) && obj.total === undefined) return list.length;
    }
    if (Array.isArray(json.data)) return json.data.length;
    return null;
  }

  function maybeLearnBatchDetail(reqInfo, json) {
    const urlStr = String(reqInfo.url || '');
    // Chỉ quét phần đầu của body, batchId luôn nằm ở đó
    const bodyStr = String(reqInfo.reqBody || '').slice(0, MAX_BODY_SCAN_CHARS);
    const hasBatchParam =
      /[?&](batchId|taskBatchId|batch_id)=([^&]+)/i.test(urlStr) ||
      /"(batchId|taskBatchId|batch_id)"\s*:\s*"?(\d+)"?/i.test(bodyStr);

    if (!hasBatchParam) return;
    const total = extractTotalFromJson(json);
    if (total === null) return;

    const lowerUrl = urlStr.toLowerCase();
    const looksLikeLog = lowerUrl.includes('log') || lowerUrl.includes('record') || lowerUrl.includes('history');
    if (looksLikeLog && learnedDetailReq) return;

    const fullBody = String(reqInfo.reqBody || '');
    learnedDetailReq = {
      method: reqInfo.method || 'GET',
      url: urlStr,
      reqBody: reqInfo.reqBody,
      headers: reqInfo.headers || {}
    };

    const matchUrl = urlStr.match(/[?&](?:batchId|taskBatchId|batch_id)=([^&]+)/i);
    const matchBody = fullBody.match(/"(?:batchId|taskBatchId|batch_id)"\s*:\s*"?(\d+)"?/i);
    const batchId = (matchUrl && matchUrl[1]) || (matchBody && matchBody[1]) || null;

    emit('LEARNED_DETAIL_API', {
      url: urlStr,
      method: learnedDetailReq.method,
      reqBody: learnedDetailReq.reqBody,
      headers: learnedDetailReq.headers,
      sampleBatchId: batchId,
      sampleTotal: total
    });
  }

  // Ghi request/response JSON gần nhất. File chạy ở MAIN world nên Console của trang đọc được: window.__daApiCapture
  window.__daApiCapture = window.__daApiCapture || [];
  function captureApi(reqInfo, status, responseText) {
    try {
      window.__daApiCapture.unshift({
        method: reqInfo.method,
        url: reqInfo.url,
        reqBody: reqInfo.reqBody ? String(reqInfo.reqBody).slice(0, 2000) : null,
        status,
        resp: String(responseText).slice(0, 20000)
      });
      if (window.__daApiCapture.length > 40) window.__daApiCapture.pop();
    } catch (e) {}
  }

  // Ghi lại header xác thực từ request API của trang (token nằm trong header, không đọc được từ cookie)
  let lastApiHeaders = null;
  let myBatchSession = null;
  let batchUserId;
  function rememberHeaders(reqInfo) {
    if (!reqInfo.headers || !String(reqInfo.url || '').includes('/api/')) return;
    const h = {};
    for (const [k, v] of Object.entries(reqInfo.headers)) {
      if (!/^content-length$/i.test(k)) h[k] = v;
    }
    if (Object.keys(h).length) lastApiHeaders = h;
  }

  function recordApi(reqInfo, status, responseText) {
    if (location.pathname === '/anno-main/task/myBatch' &&
        /\/api\/task\/batchListByUserId(?:\?|$)/.test(reqInfo.url) &&
        new URL(reqInfo.url, location.href).origin === location.origin) {
      const userId = Number(safeParse(reqInfo.reqBody)?.userId);
      myBatchSession = null;
      if (status === 200 && safeParse(responseText)?.code === 1 &&
          Number.isSafeInteger(userId) && userId > 0) {
        const headers = new Headers(reqInfo.headers);
        headers.delete('Content-Length');
        headers.set('Content-Type', 'application/json');
        myBatchSession = { userId, headers };
      }
      // Never serialize session headers into DOM attributes or postMessage.
      if (window !== window.top && window.parent === window.top) {
        window.frameElement?.__daBatchReady?.(myBatchSession);
      }
    }
    if (/\/api\/task\/batchList(?:\?|$)/.test(reqInfo.url) && reqInfo.reqBody) {
      const body = safeParse(reqInfo.reqBody);
      if (body && /^\d+$/.test(body.userId)) batchUserId = body.userId;
    }
    if (!responseText || responseText.length > MAX_PARSE_CHARS) return;
    const json = safeParse(responseText);
    if (json === null) return;
    captureApi(reqInfo, status, responseText);
    rememberHeaders(reqInfo);

    const entry = {
      method: reqInfo.method,
      url: reqInfo.url,
      status,
      reqBody: reqInfo.reqBody ? String(reqInfo.reqBody).slice(0, 500) : null,
      total: extractTotalFromJson(json),
      timestamp: Date.now()
    };
    capturedRequests.unshift(entry);
    if (capturedRequests.length > MAX_LOG_ENTRIES) capturedRequests.pop();

    maybeLearnBatchDetail(reqInfo, json);
    emit('API_LOG', entry);
  }

  // A real click authorizes a single run for this exact task. Never accept
  // write requests on the generic window message bridge.
  if (window === window.top && location.hostname === '10.154.0.145') {
    window.addEventListener('click', event => {
      const button = event.target;
      if (!event.isTrusted || !button.closest?.('#da-claim-row') ||
          button.id !== 'da-claim' || button.disabled || button.textContent !== 'Nhận') return;
      const task = document.getElementById('da-claim-id')?.value.trim();
      if (!/^\d{4,8}$/.test(task)) return;
      const quantity = document.getElementById('da-claim-count');
      // QC uses the platform's manual batch picker, never takeBatch.
      if (quantity?.max !== '3') return;
      const cap = Number(quantity.max) || Infinity;
      let remaining = document.getElementById('da-claim-mode').value === 'all' ? cap : Number(quantity.value);
      if (remaining > cap || !(remaining > 0)) return;
      const channel = new MessageChannel();
      const port = channel.port1;
      let busy = false, frame, session;
      function close() {
        clearTimeout(expiry);
        if (frame) {
          delete frame.__daBatchReady;
          frame.remove();
        }
        session = null;
        remaining = 0;
        port.close();
      }
      let expiry = setTimeout(close, 20000);
      const reply = result => {
        port.postMessage(result);
        if (!result.ok || !remaining) close();
      };
      port.onmessage = async e => {
        if (e.data === 'stop') return close();
        if (busy || e.data !== 'next' || !(remaining >= 1)) return;
        busy = true;
        clearTimeout(expiry);
        expiry = setTimeout(close, 25000);
        try {
          // Get the current account from the platform's own "My batches" request.
          // Load it in the background only when this page doesn't have it.
          if (!frame && location.pathname === '/anno-main/task/myBatch') session = myBatchSession;
          if (!session && !frame) {
            frame = document.createElement('iframe');
            frame.hidden = true;
            frame.src = '/anno-main/task/myBatch';
            session = await new Promise(resolve => {
              const timer = setTimeout(() => resolve(null), 8000);
              frame.__daBatchReady = value => {
                clearTimeout(timer);
                delete frame.__daBatchReady;
                resolve(value);
              };
              document.body.appendChild(frame);
            });
          }
          if (!remaining) return;
          if (!session) return reply({ok:false,message:'Không xác nhận được tài khoản. Mở Lô 2D của tôi và kiểm tra đăng nhập.'});
          const {userId, headers} = session;
          if (document.hidden || !button.isConnected || !button.getClientRects().length ||
              button.textContent !== 'Dừng' || document.getElementById('da-claim-id').value.trim() !== task)
            return reply({ok:false,message:'Đã dừng trước khi nhận.'});
          remaining--;
          const res = await origFetch.call(window, '/api/task/takeBatch', {
            method:'POST', credentials:'include', signal:AbortSignal.timeout(12000),
            headers,
            body:JSON.stringify({ userId, taskId:Number(task) })
          });
          const json = safeParse(await res.text());
          if (res.status === 401 || /token校验失败|token验证失败|token已过期|invalid token|token expired/i.test(json?.message)) {
            myBatchSession = null;
            return reply({ok:false,message:'Nền tảng từ chối phiên đăng nhập. Vui lòng đăng nhập lại rồi thử nhận job.'});
          }
          reply({ok:res.ok && json?.code === 1, message:String(json?.message || 'Kiểm tra Lô 2D của tôi trước khi thử lại.')});
        } catch {
          reply({ok:false,message:'Chưa rõ kết quả. Kiểm tra Lô 2D của tôi trước khi thử lại.'});
        } finally { busy = false; }
      };
      window.postMessage({type:'DA_CLAIM_PORT',task},location.origin,[channel.port2]);
    }, true);
  }

  // Hook fetch
  const origFetch = window.fetch;
  if (origFetch) {
    window.fetch = async function (...args) {
      const req = args[0];
      const init = args[1] || {};
      const url = typeof req === 'string' ? req : (req && req.url) || '';
      const method = (init && init.method) || (req && req.method) || 'GET';
      const headers = {};
      try {
        const h = init.headers || (req && req.headers);
        if (h) new Headers(h).forEach((v, k) => { headers[k] = v; });
      } catch (e) {}

      const reqBody = typeof init.body === 'string' ? init.body : null;
      const res = await origFetch.apply(this, args);
      try {
        // Chỉ clone và đọc body khi là JSON/text
        const ct = res.headers ? res.headers.get('content-type') : '';
        if (isJsonLike(ct)) {
          res.clone().text().then((text) => {
            recordApi({ method, url, reqBody, headers }, res.status, text);
          }).catch(() => {});
        }
      } catch (e) {}
      return res;
    };
  }

  // Hook XMLHttpRequest
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;

  XMLHttpRequest.prototype.open = function (method, url) {
    this._daMethod = method;
    this._daUrl = url;
    this._daHeaders = {};
    return origOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
    if (this._daHeaders) this._daHeaders[k] = v;
    return origSetHeader.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function (body) {
    this._daBody = typeof body === 'string' ? body : null;
    this.addEventListener('load', function () {
      try {
        // Bỏ qua response nhị phân hoặc không phải text
        if (this.responseType && this.responseType !== 'text') return;
        if (!isJsonLike(this.getResponseHeader('content-type'))) return;
        recordApi(
          {
            method: this._daMethod,
            url: this._daUrl,
            reqBody: this._daBody,
            headers: this._daHeaders || {}
          },
          this.status,
          this.responseText
        );
      } catch (e) {}
    });
    return origSend.apply(this, arguments);
  };

  // Replay API chi tiết đã học cho một batchId
  window.addEventListener('message', async (event) => {
    if (event.source !== window || !event.data || event.data.source !== 'DA_JOB_EXT_CMD') return;
    if (event.data.type === 'SET_LEARNED_API' && event.data.payload && !learnedDetailReq) {
      const p = event.data.payload;
      if (p.url) {
        learnedDetailReq = {
          method: p.method || 'GET',
          url: p.url,
          reqBody: p.reqBody || null,
          headers: p.headers || {}
        };
      }
      return;
    }
    // Tra cứu thống kê job: gọi API bằng header của trang
    if (['QUERY_TASK_STATS', 'QUERY_TASK_BATCHES'].includes(event.data.type)) {
      const { requestId, taskId, page } = event.data;
      const batches = event.data.type === 'QUERY_TASK_BATCHES';
      const resultType = event.data.type + '_RESULT';
      if (batches && (!/^\d{4,8}$/.test(taskId) || !Number.isSafeInteger(page) || page < 1)) return;
      try {
        const headers = Object.assign({}, lastApiHeaders || {}, { 'Content-Type': 'application/json' });
        const path = batches ? '/api/task/batchList?page=' + page + '&size=100' : '/api/task/statistics';
        const body = { taskId: String(taskId) };
        if (batches) Object.assign(body, { key: 'task_name', userId: batchUserId });
        const res = await origFetch.call(window, path, {
          method: 'POST',
          headers,
          credentials: 'include',
          body: JSON.stringify(body)
        });
        const json = safeParse(await res.text());
        const data = json && json.code === 1 ? json.data : null;
        emit(resultType, {
          requestId,
          taskId,
          status: res.status,
          data: batches && Array.isArray(data?.list) ? {
            total: data.total,
            list: data.list.map(({ id, taskId, statusDesc,
              annoUserId, annoUserName, annoTrueName,
              auditUserId, auditUserName, auditTrueName,
              checkUserId, checkUserName, checkTrueName }) => ({
              id, taskId, statusDesc,
              annoUserId, annoUserName, annoTrueName,
              auditUserId, auditUserName, auditTrueName,
              checkUserId, checkUserName, checkTrueName
            }))
          } : data,
          message: json && json.message ? json.message : ''
        });
      } catch (err) {
        emit(resultType, {
          requestId,
          taskId,
          error: String(err && err.message ? err.message : err)
        });
      }
      return;
    }
    if (event.data.type !== 'QUERY_BATCH_JOBS') return;

    const { requestId, batchId } = event.data;
    if (!learnedDetailReq) {
      emit('QUERY_BATCH_JOBS_RESULT', {
        requestId,
        batchId,
        error: 'Chưa học được API chi tiết lô. Hãy bấm nút "Chi tiết" của 1 lô trên trang trước.'
      });
      return;
    }

    try {
      const targetUrl = learnedDetailReq.url.replace(
        /([?&](?:batchId|taskBatchId|batch_id)=)([^&]+)/gi,
        `$1${encodeURIComponent(batchId)}`
      );
      let targetBody = learnedDetailReq.reqBody;
      if (typeof targetBody === 'string') {
        targetBody = targetBody.replace(
          /("(?:batchId|taskBatchId|batch_id)"\s*:\s*)"?\d+"?/gi,
          `$1${JSON.stringify(String(batchId))}`
        );
      }

      const fetchInit = {
        method: learnedDetailReq.method,
        headers: learnedDetailReq.headers,
        credentials: 'include'
      };
      if (targetBody && !['GET', 'HEAD'].includes(learnedDetailReq.method.toUpperCase())) {
        fetchInit.body = targetBody;
      }

      const res = await origFetch.call(window, targetUrl, fetchInit);
      const text = await res.text();
      const json = safeParse(text);
      const jobCount = extractTotalFromJson(json);

      emit('QUERY_BATCH_JOBS_RESULT', {
        requestId,
        batchId,
        status: res.status,
        jobCount,
        rawUrl: targetUrl
      });
    } catch (err) {
      emit('QUERY_BATCH_JOBS_RESULT', {
        requestId,
        batchId,
        error: String(err && err.message ? err.message : err)
      });
    }
  });
})();

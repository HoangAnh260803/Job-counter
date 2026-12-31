(function () {
  'use strict';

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

  function mapValue(value) {
    if (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim())) value = Number(value);
    return Number.isFinite(value) && value >= 0 && value <= 500 ? value : undefined;
  }

  // Only accept timestamped ego telemetry with explicit units. A generic
  // "speed" can belong to another car, simulation or playback controls.
  function vehicleSample(packet) {
    if (!packet || typeof packet !== 'object') return null;
    const topic = String(packet.topic || packet.channel || packet.type || '');
    if (/sim|predict|plan/i.test(topic) || packet.simulated || packet.simulation) return null;
    const data = packet.data ?? packet.payload ?? packet;
    const v = data.vehicleStatus ?? data.vehicle_status ?? data.egoVehicle ??
      (/(?:^|\/)(?:vehicle_?status|ego_?vehicle)$/i.test(topic) ? data : null);
    if (!v || v.simulated || v.simulation || /sim/i.test(String(v.source || packet.source || ''))) return null;
    const t = v.timestampMs ?? v.timestamp_ms ?? data.timestampMs ?? data.timestamp_ms ??
      packet.timestampMs ?? packet.timestamp_ms;
    if (!Number.isSafeInteger(t) || t < 1e12 || t >= 1e13) return null;
    const speedMps = v.speedMps ?? v.speed_mps;
    const speed = v.speedKmh ?? v.speed_kmh ?? v.speedKph ?? v.speed_kph ??
      (Number.isFinite(speedMps) ? speedMps * 3.6 : null);
    const map = mapValue(v.mapLimitKmh ?? v.map_limit_kmh ?? v.mapLimitKph ?? v.map_limit_kph);
    const accel = v.accelMps2 ?? v.accel_mps2 ?? v.accelerationMps2 ?? v.acceleration_mps2;
    const valid = (n, min, max) => Number.isFinite(n) && n >= min && n <= max;
    if (!valid(speed,0,500) && !valid(map,0,500) && !valid(accel,-100,100)) return null;
    return { t, speed: valid(speed,0,500) ? speed : null,
      map: valid(map,0,500) ? map : null, accel: valid(accel,-100,100) ? accel : null };
  }

  const viewerSocket = location.hostname === '10.154.0.221';
  // Remote-cache opens its binary socket in a nested worker. The outer
  // worker returns decoded, timestamped batches over Comlink cursor ports.
  if (viewerSocket && window.Worker && new URL(location.href).searchParams.get('ds') === 'remote-cache') {
    const vehicleTopic = '/drivers/canbus/vehicle_info';
    const mapTopic = '/noa_map/e2e_map';
    const controlTopic = '/vmc/ctrl_cmd';
    const behaviorTopic = '/st/pnc/sm_behavior';
    const channels = [vehicleTopic,controlTopic,behaviorTopic];
    const directions = {
      1:'Rẽ trái', 2:'Rẽ phải', 3:'Chếch trái', 4:'Chếch phải', 5:'Rẽ gấp trái',
      6:'Rẽ gấp phải', 7:'Quay đầu trái', 8:'Đi thẳng', 9:'Nhập làn trái',
      10:'Nhập làn phải', 11:'Vào vòng xuyến', 12:'Ra khỏi vòng xuyến',
      64:'Quay đầu phải', 70:'Đi thẳng'
    };
    function routeLimit(message) {
      // The viewer defaults an omitted protobuf limit to zero on a decoded route.
      const route = message?.route_info;
      // With no route the viewer can receive just navi_action (including []).
      // Do not turn an absent or undecoded message into a highway warning.
      if (route == null) return Array.isArray(message?.navi_action) ? 0 : undefined;
      if (typeof route !== 'object' || Array.isArray(route)) return;
      const limits = route.mpp_info?.speed_limit_info;
      if (limits == null) return 0;
      if (!Array.isArray(limits)) return;
      if (!limits.length) return 0;
      const first = limits[0];
      if (first && typeof first === 'object' && !Array.isArray(first)) return mapValue(first.speed_limit ?? 0);
    }
    function navigation(message) {
      const actions = message?.navi_action;
      const lanes = message?.route_info?.mpp_info?.fg_lane_action;
      const lane = lanes?.[0];
      const action = Array.isArray(actions) && actions.find(a => Number.isInteger(a?.main_action) && a.main_action > 0);
      if (action) {
        const label = directions[action.main_action] || 'Có chỉ dẫn';
        return Number.isFinite(action.action_dis) && action.action_dis >= 0
          ? label + ' sau ' + Math.round(action.action_dis) + ' m' : label;
      }
      if (Array.isArray(lane?.lane_action) && lane.lane_action.some(v => Number.isInteger(v) && v >= 0 && v < 255)) {
        return Number.isFinite(lane.dis) ? 'Theo làn sau ' + Math.round(lane.dis) + ' m' : 'Có chỉ dẫn làn';
      }
      // Either guidance list may be omitted. A speed-only packet is inconclusive.
      if (!Array.isArray(actions) && !Array.isArray(lanes)) return;
      const noAction = actions == null || (Array.isArray(actions) && actions.every(a => a?.main_action === 0));
      const noLane = lanes == null || (Array.isArray(lanes) && (!lanes.length ||
        (Array.isArray(lane?.lane_action) && lane.lane_action.every(v => v === 255))));
      if (noAction && noLane) return '';
      return undefined;
    }
    // The viewer omits CAN from its live cursor if the dashboard starts
    // collapsed. Extend only the viewer's existing read of the real map.
    function withVehicleTopic(request) {
      if (request?.type !== 'APPLY' || request.path?.length !== 1 ||
          !['getMessageCursor','getBackfillMessages'].includes(request.path[0])) return request;
      const args = request.argumentList;
      const first = args?.[0];
      const topics = first?.value?.topics;
      if (!Array.isArray(args) || !(topics instanceof Map) || !topics.has(mapTopic) ||
          channels.every(topic => topics.has(topic))) return request;
      const selection = new Map(topics);
      for (const topic of channels) if (!selection.has(topic)) selection.set(topic,{topic});
      const updated = {...first, value:{...first.value, topics:selection}};
      return {...request, argumentList:[updated,...args.slice(1)]};
    }
    const watched = new WeakSet();
    function watch(target) {
      if (watched.has(target)) return;
      watched.add(target);
      target.addEventListener('message', onBatch);
      const send = target.postMessage;
      target.postMessage = function(request,...rest) {
        return Reflect.apply(send,this,[withVehicleTopic(request),...rest]);
      };
    }
    function onBatch(event) {
      for (const port of event.ports || []) watch(port);
      const samples = [];
      function visit(item, depth) {
        if (!item || typeof item !== 'object' || depth > 7 || ArrayBuffer.isView(item)) return;
        if (Array.isArray(item)) {
          for (const entry of item) visit(entry, depth+1);
          return;
        }
        if (item.topic && item.receiveTime) {
          const {sec,nsec} = item.receiveTime;
          if (!Number.isSafeInteger(sec) || !Number.isInteger(nsec) || nsec < 0 || nsec >= 1e9) return;
          const t = sec*1000 + Math.floor(nsec/1e6);
          if (item.topic === vehicleTopic) {
            const motion = item.message?.ego_motion_status;
            const speed = motion?.da_in_vehspd_sg;
            const accel = motion?.da_in_lgtacc_sg;
            const sample = {t};
            if (Number.isFinite(speed)) sample.speed = Number((speed*3.6).toFixed(0));
            if (Number.isFinite(accel)) sample.accel = Number(accel.toFixed(3));
            if (sample.speed != null || sample.accel != null) samples.push(sample);
          } else if (item.topic === mapTopic) {
            const map = routeLimit(item.message);
            const nav = navigation(item.message);
            if (Number.isFinite(map) || nav !== undefined) samples.push({t,map,nav});
          } else if (item.topic === controlTopic && item.message && typeof item.message === 'object') {
            const control = item.message?.adc_0x29c;
            const acc = control?.acc_mode_display1_29c_s;
            const dnp = control?.dnp_stats_s;
            samples.push({t,accActive:[3,4,6,7].includes(acc),dnp:dnp ?? 0});
          } else if (item.topic === behaviorTopic && item.message && typeof item.message === 'object') {
            samples.push({t,behavior:item.message.function_id ?? 0});
          }
          return;
        }
        for (const key of ['value','msgEvent','messageEvent','messages','result','data']) {
          if (item[key] != null) visit(item[key], depth+1);
        }
      }
      visit(event.data,0);
      if (samples.length) emit('WS_VEHICLE', {samples});
    }
    window.Worker = new Proxy(window.Worker, {
      construct(target,args,newTarget) {
        const worker = Reflect.construct(target,args,newTarget);
        watch(worker);
        return worker;
      }
    });
  }
  function inspectSocketFrame(data) {
    const parseFrame = (text) => {
      if (!text || text.length > MAX_PARSE_CHARS) return;
      const json = safeParse(text);
      if (viewerSocket && json) {
        const samples = [];
        for (const item of Array.isArray(json) ? json : [json]) {
          const sample = vehicleSample(item);
          if (sample) samples.push(sample);
          if (samples.length >= 4096) break;
        }
        if (samples.length) emit('WS_VEHICLE', {samples});
      }
    };
    if (typeof data === 'string') parseFrame(data);
    else if (data instanceof ArrayBuffer) parseFrame(new TextDecoder().decode(data));
    else if (ArrayBuffer.isView(data)) parseFrame(new TextDecoder().decode(data));
    else if (data instanceof Blob) data.text().then(parseFrame).catch(() => {});
  }

  // Proxy tự chuyển tiếp prototype về WebSocket gốc; KHÔNG gán lại prototype (gây TypeError và dừng cả script)
  try {
    const NativeWebSocket = window.WebSocket;
    if (viewerSocket && NativeWebSocket) {
      window.WebSocket = new Proxy(NativeWebSocket, {
        construct(target, args) {
          const socket = Reflect.construct(target, args, target);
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
  let sessionIssue = 'Chưa thấy phản hồi danh sách cá nhân.';
  const personalPath = '/api/task/batchListByUserId';
  function isPersonal(url) {
    try {
      const target = new URL(url,location.href);
      return target.origin===location.origin && target.pathname===personalPath;
    } catch { return false; }
  }
  // The 2D app runs inside a same-origin child of the My batches shell.
  // Only forward a verified session to its immediate owner on that same route.
  function acceptBatchSession(value,issue) {
    myBatchSession=value;
    sessionIssue=issue;
    if (window===window.top) return;
    if (window.frameElement?.__daBatchReady) {
      window.frameElement.__daBatchReady(value,issue);
      return;
    }
    try {
      const parent=window.parent;
      if (parent.location.origin===location.origin && parent.location.pathname===location.pathname)
        parent.__daReceiveMyBatches?.(window,value,issue);
    } catch { /* Never cross origins. */ }
  }
  if (location.hostname==='10.154.0.145') {
    Object.defineProperty(window,'__daReceiveMyBatches',{value(child,value,issue) {
      if (location.pathname!=='/anno-main/task/myBatch' || child===window ||
          child.parent!==window || child.location.origin!==location.origin ||
          child.location.pathname!==location.pathname || !child.frameElement?.isConnected) return;
      acceptBatchSession(value,issue);
    }});
  }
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
    if (location.pathname === '/anno-main/task/myBatch' && isPersonal(reqInfo.url)) {

      const userId = Number(safeParse(reqInfo.reqBody)?.userId);
      const payload = safeParse(responseText);
      myBatchSession = null;
      if (status!==200 || payload?.code!==1) sessionIssue = 'Truy vấn lô cá nhân chưa thành công (HTTP '+status+').';
      else if (!Number.isSafeInteger(userId) || userId<=0) sessionIssue = 'Thiếu mã tài khoản trong truy vấn lô cá nhân.';
      else {
        const headers = new Headers(reqInfo.headers);
        headers.delete('Content-Length');
        headers.set('Content-Type', 'application/json');
        myBatchSession = { userId, headers };
        sessionIssue = '';
      }
      acceptBatchSession(myBatchSession,sessionIssue);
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
    const qcAccount = () => {
      const header = accountHeader() || document.body?.innerText?.slice(0,1500) || '';
      return header.split('\n').map(s=>s.trim()).find(s=>/[-–]\s*(?:审核员|质检员|QC\s*1)$/i.test(s));
    };
    // Keep the waiting stage and its assignee field paired for both reads.
    const stageFor = account => /审核员$/.test(account)
      ? {waiting:-2, owner:'auditUserId'}
      : {waiting:-3, owner:'checkUserId'};
    async function qcCandidates(task,limit,session,stage,active,heartbeat) {
      const ids = new Set();
      const size = 200;
      let pages = 1, special = false;
      for (let page=1;page<=pages;page++) {
        if (!active()) throw Error('Đã dừng trước khi nhận.');
        heartbeat(page);
        const response = await origFetch.call(window,'/api/task/batchList?page='+page+'&size='+size,{
          method:'POST',credentials:'include',headers:session.headers,signal:AbortSignal.timeout(10000),
          body:JSON.stringify({key:'task_name',taskId:task,userId:session.userId,status:[stage.waiting]})
        });
        const json = safeParse(await response.text());
        const data = json?.data;
        if (!response.ok || json?.code!==1 || !Array.isArray(data?.list) ||
            !Number.isSafeInteger(data.total) || data.total<0)
          throw Error(json?.message || 'Không đọc được danh sách lô QC.');
        if (page===1) pages = Math.ceil(data.total/size);
        if (!data.list.length) break;
        for (const row of data.list) {
          if (String(row?.taskId)!==task || !Number.isSafeInteger(row.id) || row.id<=0 ||
              row.status!==stage.waiting || row.supplierPlatformId!==0 || row.claimLock!==0 ||
              row.filterStatus===-1 || row[stage.owner]!=null) continue;
          if (stage.waiting===-2 && row.statusDesc &&
              !/^(?:待审核|等待审核|待一审|Chờ xem xét|Chờ nhận QC1)$/i.test(row.statusDesc.trim())) continue;
          const subs = row.subTaskInfo ?? (typeof row.subtask==='string' && row.subtask
            ? safeParse(row.subtask) : row.subtask);
          if ((row.subtask && !subs) || (subs && (!Array.isArray(subs) || subs.length))) {
            special=true;
            continue;
          }
          ids.add(row.id);
          if (ids.size===limit) return {ids:[...ids],special};
        }
      }
      return {ids:[...ids],special};
    }
    // Prepare only the read-only My batches page. Consume it once for the
    // same visible account, never reuse a session across different claims.
    function loadMyBatches() {
      const frame = document.createElement('iframe');
      frame.style && (frame.style.cssText='position:fixed;left:-4000px;top:0;width:1280px;height:720px;pointer-events:none;opacity:0');
      frame.setAttribute?.('aria-hidden','true');
      frame.src = '/anno-main/task/myBatch';
      const ready = new Promise(resolve => {
        const timer = setTimeout(() => frame.__daBatchReady?.(null), 14000);
        frame.__daBatchReady = (value,issue) => {
          if (issue) sessionIssue=issue;
          clearTimeout(timer);
          delete frame.__daBatchReady;
          resolve(value);
        };
        document.body.appendChild(frame);
      });
      return {frame,ready};
    }
    const accountHeader = () => document.querySelector?.('header,.n-layout-header,.navbar,.app-header')?.innerText?.trim();
    let prepared;
    function discardPrepared() {
      if (!prepared) return;
      clearTimeout(prepared.timer);
      prepared.frame.__daBatchReady?.(null);
      prepared.frame.remove();
      prepared = null;
    }
    window.addEventListener('focusin', event => {
      if (!event.isTrusted || event.target.id !== 'da-claim-id' || document.hidden) return;
      if (location.pathname==='/anno-main/task/myBatch' && qcAccount()) {
        const status = document.getElementById('da-claim-status');
        if (status && !status.textContent) {
          status.textContent=myBatchSession ? 'API QC sẵn sàng' : sessionIssue;
        }
        return;
      }
      if ((document.getElementById('da-claim-count')?.max !== '3' && !qcAccount()) ||
          (location.pathname === '/anno-main/task/myBatch' && myBatchSession)) return;
      const account = qcAccount() || accountHeader();
      if (!account || prepared?.account === account) return;
      discardPrepared();
      const source=prepared={...loadMyBatches(),account,timer:setTimeout(discardPrepared,45000)};
      const status=document.getElementById('da-claim-status');
      source.ready.then(value=>{
        if (prepared!==source) return;
        if (!value) discardPrepared();
        else if (status && !status.textContent && qcAccount()===account) status.textContent='API QC sẵn sàng';
      });
    });
    window.addEventListener('pagehide',discardPrepared);
    window.addEventListener('click', event => {
      const button = event.target;
      if (!event.isTrusted || !button.closest?.('#da-claim-row') ||
          button.id !== 'da-claim' || button.disabled || button.textContent !== 'Nhận') return;
      const task = document.getElementById('da-claim-id')?.value.trim();
      if (!/^\d{4,8}$/.test(task)) return;
      const quantity = document.getElementById('da-claim-count');
      const qc = qcAccount();
      if (quantity?.max !== (qc ? '' : '3')) return;
      const all = document.getElementById('da-claim-mode').value === 'all';
      const count = all ? (qc ? Infinity : 3) : Number(quantity.value);
      if ((!all && !Number.isSafeInteger(count)) || count < 1 || (!qc && count > 3)) return;
      const channel = new MessageChannel();
      const port = channel.port1;
      let started = false, closed = false, frame, session;
      function close() {
        clearTimeout(expiry);
        if (frame) {
          frame.__daBatchReady?.(null);
          frame.remove();
        }
        session = null;
        closed = true;
        port.close();
      }
      let expiry = setTimeout(close, 20000);
      const reply = result => {
        port.postMessage(result);
        close();
      };
      port.onmessage = async e => {
        if (e.data === 'stop') return close();
        if (closed || started || e.data !== 'claim') return;
        started = true;
        clearTimeout(expiry);
        expiry = setTimeout(close, 25000);
        try {
          // Get the current account from the platform's own "My batches" request.
          // Load it in the background only when this page doesn't have it.
          if (location.pathname === '/anno-main/task/myBatch') session = myBatchSession;
          if (prepared && (session || prepared.account !== (qc || accountHeader()))) discardPrepared();
          if (!session) {
            const source = prepared || loadMyBatches();
            clearTimeout(source.timer);
            prepared = null;
            frame = source.frame;
            session = await source.ready;
            if (source.account && source.account !== (qcAccount() || accountHeader())) session = null;
          }
          if (closed) return;
          if (!session) return reply({ok:false,message:(sessionIssue || 'Không xác nhận được tài khoản.')+' Bấm Tìm kiếm trong Lô 2D của tôi rồi thử lại.'});
          const {userId, headers} = session;
          const active = (state='Dừng') => !closed && !document.hidden && button.isConnected &&
            button.getClientRects().length && document.getElementById('da-claim-id').value.trim()===task &&
            (!qc || qc===qcAccount()) && button.textContent===state;
          function notify(data) {
            clearTimeout(expiry);
            expiry = setTimeout(close,25000);
            port.postMessage(data);
          }
          async function authorize(data) {
            const proceed = await new Promise(resolve=>{
              port.onmessage = event => resolve(event.data==='submit');
              notify({...data,ready:true});
            });
            port.onmessage=null;
            return proceed && active('Đang nhận');
          }
          async function takeOne(batchId) {
            const res = await origFetch.call(window, '/api/task/takeBatch', {
              method:'POST', credentials:'include', signal:AbortSignal.timeout(12000),
              headers,
              body:JSON.stringify({ userId, taskId:Number(task), batchId })
            });
            const json = safeParse(await res.text());
            if (res.status === 401 || /token校验失败|token验证失败|token已过期|invalid token|token expired/i.test(json?.message)) {
              myBatchSession = null;
              return {ok:false,message:'Nền tảng từ chối phiên đăng nhập. Vui lòng đăng nhập lại rồi thử nhận job.'};
            }
            if (qc && res.ok && json?.code===1 && json.data==null)
              return {verify:true};
            if (qc && res.ok && json?.code===1 && !json.data)
              return {ok:false,message:json.message && json.message!=='success' ? json.message : 'Nền tảng chưa xác nhận lô '+batchId+'.'};
            return {ok:res.ok && json?.code === 1, message:String(json?.message || 'Kiểm tra Lô 2D của tôi trước khi thử lại.')};
          }
          if (qc) {
            const batches = [];
            const stage = stageFor(qc);
            let candidates;
            try {
              candidates = await qcCandidates(task,count,session,stage,active,page=>notify({page}));
            } catch (err) {
              return reply({batches,message:'Chưa gửi yêu cầu nhận. '+err.message});
            }
            const {ids,special} = candidates;
            if (ids.length) {
              if (!active() || !await authorize({size:ids.length}))
                return reply({batches,message:'Đã dừng'});
              const settled=await Promise.allSettled(ids.map(takeOne));
              const errors=[];
              const pending=ids.filter((_,j)=>settled[j].value?.verify);
              const verified=new Set();
              if (pending.length) {
                notify({verifying:pending.length});
                async function verifyIds(part) {
                  const response=await origFetch.call(window,personalPath+'?page=1&size=10',{
                    method:'POST',credentials:'include',headers,signal:AbortSignal.timeout(6000),
                    body:JSON.stringify({key:'task_name',userId,id:part.join(',')})
                  });
                  const json=safeParse(await response.text());
                  if (response.ok && json?.code===1 && Array.isArray(json.data?.list)) {
                    for (const row of json.data.list) {
                      if (String(row.taskId)===task && part.includes(row.id) &&
                          (row[stage.owner]==null || Number(row[stage.owner])===userId))
                        verified.add(row.id);
                    }
                  }
                }
                // Only the read-back queries are paged. Never retry a write.
                const lookups=[];
                for (let i=0;i<pending.length;i+=10) lookups.push(verifyIds(pending.slice(i,i+10)));
                await Promise.allSettled(lookups);
              }
              settled.forEach((r,j)=>{
                if (r.value?.ok || verified.has(ids[j])) batches.push(ids[j]);
                else if (r.value?.verify) errors.push('Chưa xác minh lô '+ids[j]+'. Kiểm tra Lô 2D của tôi.');
                else errors.push(r.status==='fulfilled' ? r.value.message :
                  'Chưa rõ kết quả lô '+ids[j]+'. Kiểm tra Lô 2D của tôi trước khi thử lại.');
              });
              if (errors.length) return reply({batches,message:[...new Set(errors)].join(' · ')});
            }
            const message = batches.length===count ? 'Đã nhận đủ số lượng' :
              special ? 'Lô có nhiệm vụ con cần chọn trên trang.' : 'Không còn lô QC đủ điều kiện.';
            return reply({batches,message});
          }
          if (!await authorize({})) return reply({ok:false,message:'Đã dừng trước khi nhận.'});
          // Annotation assigns one batch per request without an explicit ID.
          const settled = await Promise.allSettled(Array.from({length:count}, () => takeOne()));
          reply({results:settled.map(r => r.status === 'fulfilled' ? r.value :
            {ok:false,message:'Chưa rõ kết quả. Kiểm tra Lô 2D của tôi trước khi thử lại.'})});
        } catch {
          reply({ok:false,message:'Chưa rõ kết quả. Kiểm tra Lô 2D của tôi trước khi thử lại.'});
        }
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
    const request = {
      method: this._daMethod,
      url: String(this._daUrl),
      reqBody: typeof body === 'string' ? body : null,
      headers: this._daHeaders || {}
    };
    const personal = isPersonal(request.url);
    if (personal && location.pathname==='/anno-main/task/myBatch') {
      sessionIssue='Đang chờ phản hồi lô cá nhân.';
    }
    let recorded=false;
    const receive = () => {
      if (recorded) return;
      try {

        if (this.responseURL && !personal) request.url = this.responseURL;
        if (personal && this.responseURL && !isPersonal(this.responseURL)) return;
        if (personal) sessionIssue='Chưa đọc được dữ liệu lô cá nhân.';
        if (this.responseType === 'json') {
          recordApi(request,this.status,JSON.stringify(this.response));
        } else if (/\/api\/task\/batchListByUserId(?:\?|$)/.test(request.url) &&
                   this.responseType === 'arraybuffer' && isJsonLike(this.getResponseHeader('content-type'))) {
          recordApi(request,this.status,new TextDecoder().decode(this.response));
        } else if ((!this.responseType || this.responseType === 'text') &&
                   isJsonLike(this.getResponseHeader('content-type'))) {
          recordApi(request,this.status,this.responseText);
        }
        recorded=true;
      } catch (e) {
        if (personal) {
          sessionIssue='Lỗi đọc lô cá nhân ('+e.name+').';

        }
      }
    };
    if (personal) this.addEventListener('readystatechange',()=>{
      if (this.readyState===4 && this.status===200) receive();
    });
    this.addEventListener('load',receive,{once:true});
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

(function () {
  'use strict';

  if (window !== window.top) return;

  const STORAGE_KEY = 'da_batch_job_counts';
  const LEARNED_API_STORAGE_KEY = 'da_learned_detail_api';
  const BADGE_CLASS = 'da-job-badge';
  // Các vùng do chính extension tạo ra: thay đổi ở đây không được kích hoạt quét lại
  const OWN_SELECTOR = '#da-unified-panel, #da-video-checker, #da-job-counter-panel, .da-job-badge';
  const MODAL_SELECTOR = '.ant-modal-wrap, .el-dialog__wrapper, [role="dialog"]';

  const BADGE_BASE_STYLE = {
    display: 'inline-block',
    marginLeft: '6px',
    padding: '1px 6px',
    borderRadius: '10px',
    fontSize: '11px',
    fontWeight: '600',
    cursor: 'pointer',
    border: '1px solid transparent'
  };
  const BADGE_STYLES = {
    idle: { background: '#e0f2fe', color: '#0369a1', borderColor: '#bae6fd' },
    ok: { background: '#dcfce7', color: '#166534', borderColor: '#86efac' },
    warn: { background: '#fef3c7', color: '#92400e', borderColor: '#fcd34d' }
  };

  const state = {
    learnedApi: null,
    batchCounts: {},
    recentLogs: []
  };

  let annotatePending = false;
  let persistTimer = 0;
  let lastEmitSig = '';

  // Chỉ phát sự kiện khi dữ liệu thực sự thay đổi
  function emitStateToPanel() {
    const sig = JSON.stringify([state.learnedApi && state.learnedApi.url, state.batchCounts]);
    if (sig === lastEmitSig) return;
    lastEmitSig = sig;
    try {
      window.dispatchEvent(
        new CustomEvent('da-job-state-updated', {
          detail: {
            learnedApi: state.learnedApi,
            batchCounts: { ...state.batchCounts }
          }
        })
      );
    } catch (e) {}
  }

  // Gộp nhiều lần ghi storage thành một lần
  function persistBatchCounts() {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      try {
        chrome.storage.local.set({ [STORAGE_KEY]: state.batchCounts });
      } catch (e) {}
    }, 300);
  }

  // Gom các thay đổi DOM trong 250ms thành một lần xử lý
  function scheduleAnnotate() {
    if (annotatePending) return;
    annotatePending = true;
    setTimeout(() => {
      annotatePending = false;
      readOpenModalJobInfo();
      annotateTableRows();
    }, 250);
  }

  try {
    chrome.storage.local.get([STORAGE_KEY, LEARNED_API_STORAGE_KEY], (res) => {
      if (res && res[STORAGE_KEY]) {
        Object.assign(state.batchCounts, res[STORAGE_KEY]);
      }
      if (res && res[LEARNED_API_STORAGE_KEY] && res[LEARNED_API_STORAGE_KEY].url) {
        state.learnedApi = res[LEARNED_API_STORAGE_KEY];
        window.postMessage(
          { source: 'DA_JOB_EXT_CMD', type: 'SET_LEARNED_API', payload: state.learnedApi },
          '*'
        );
      }
      annotateTableRows();
      emitStateToPanel();
    });
  } catch (e) {}

  function saveBatchCount(batchId, count, source) {
    if (!batchId || count === null || count === undefined) return;
    const key = String(batchId);
    const n = Number(count);
    const prev = state.batchCounts[key];
    // Không ghi lại nếu số liệu không đổi
    if (prev && prev.count === n && prev.source === source) return;

    state.batchCounts[key] = {
      count: n,
      source,
      updatedAt: new Date().toLocaleTimeString()
    };
    persistBatchCounts();
    annotateTableRows();
    emitStateToPanel();
  }

  const pendingQueries = new Map();
  let querySeq = 0;

  function queryBatchJobsViaPage(batchId) {
    return new Promise((resolve) => {
      const requestId = `q_${++querySeq}_${Date.now()}`;
      const timer = setTimeout(() => {
        pendingQueries.delete(requestId);
        resolve({ batchId, error: 'Timeout khi gọi API qua trang' });
      }, 10000);

      pendingQueries.set(requestId, (result) => {
        clearTimeout(timer);
        pendingQueries.delete(requestId);
        resolve(result);
      });

      window.postMessage(
        { source: 'DA_JOB_EXT_CMD', type: 'QUERY_BATCH_JOBS', requestId, batchId: String(batchId).trim() },
        '*'
      );
    });
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.source !== 'DA_JOB_EXT') return;
    const { type, payload } = event.data;

    if (type === 'API_LOG') {
      state.recentLogs.unshift(payload);
      if (state.recentLogs.length > 15) state.recentLogs.pop();
    } else if (type === 'LEARNED_DETAIL_API') {
      state.learnedApi = payload;
      try {
        chrome.storage.local.set({ [LEARNED_API_STORAGE_KEY]: payload });
      } catch (e) {}
      if (payload.sampleBatchId && payload.sampleTotal !== null) {
        saveBatchCount(payload.sampleBatchId, payload.sampleTotal, 'API');
      }
      emitStateToPanel();
    } else if (type === 'QUERY_BATCH_JOBS_RESULT') {
      const cb = pendingQueries.get(payload.requestId);
      if (payload.jobCount !== null && payload.jobCount !== undefined && !payload.error) {
        saveBatchCount(payload.batchId, payload.jobCount, 'API');
      }
      if (cb) cb(payload);
    }
  });

  function readOpenModalJobInfo() {
    // Không có modal thì thoát ngay, không duyệt gì thêm
    if (!document.querySelector(MODAL_SELECTOR)) return [];

    const out = [];
    document.querySelectorAll(MODAL_SELECTOR).forEach((m) => {
      if (m.closest && m.closest('#da-unified-panel')) return;
      const style = getComputedStyle(m);
      if (style.display === 'none' || style.visibility === 'hidden') return;

      const titleEl = m.querySelector('.ant-modal-title, .el-dialog__title');
      const title = titleEl ? titleEl.textContent.trim() : '';

      const headers = Array.from(m.querySelectorAll('thead th')).map((th) => th.textContent.trim());
      const rows = Array.from(m.querySelectorAll('tbody tr')).map((tr) =>
        Array.from(tr.querySelectorAll('td')).map((td) => td.textContent.trim())
      );

      const pagEl = m.querySelector('.ant-pagination-total-text, .el-pagination__total');
      const pagText = pagEl ? pagEl.textContent.trim() : '';
      const totalMatch = pagText.match(/(\d+)/);
      const totalJobs = totalMatch ? Number(totalMatch[1]) : rows.length;

      let detectedBatchId = null;
      if (rows[0] && rows[0].length >= 3) {
        const candidate = rows[0][2] || '';
        if (/^\d{4,}$/.test(candidate)) detectedBatchId = candidate;
      }

      if (title || rows.length > 0) {
        out.push({ title, headers, totalJobs, rowCount: rows.length, detectedBatchId, pagText });
        if (detectedBatchId && totalJobs !== null) {
          saveBatchCount(detectedBatchId, totalJobs, 'DOM Modal');
        }
      }
    });

    return out;
  }

  const TASK_HEADER_RE = /^\s*(任务\s*ID|Task\s*ID|taskId|ID\s*nhiệm\s*vụ|Mã\s*nhiệm\s*vụ|id)\s*$/i;
  const BATCH_HEADER_RE = /^\s*(lô\s*id|batch\s*id|batchId|批次\s*ID|lô)\s*$/i;
  const TABLE_SELECTOR = '.ant-table, .el-table, .n-data-table';
  const ROW_SELECTOR = '.ant-table-tbody tr, .el-table__body tbody tr, .n-data-table-tbody tr';

  // Vị trí cột "任务ID" trong bảng (-1 nếu không có)
  function taskColumnIndex(tableEl) {
    if (!tableEl) return -1;
    const heads = Array.from(tableEl.querySelectorAll('thead th')).map((th) => (th.textContent || '').trim());
    return heads.findIndex((h) => TASK_HEADER_RE.test(h));
  }

  // Vị trí cột theo tiêu đề (-1 nếu không có)
  function columnIndexOf(tableEl, re) {
    if (!tableEl) return -1;
    const heads = Array.from(tableEl.querySelectorAll('thead th')).map((th) => (th.textContent || '').trim());
    return heads.findIndex((h) => re.test(h));
  }

  function readVisibleBatchIds() {
    const rows = document.querySelectorAll(ROW_SELECTOR);
    const ids = [];
    const idxCache = new Map();
    rows.forEach((tr) => {
      if (tr.closest('.ant-modal, .el-dialog')) return;
      const table = tr.closest(TABLE_SELECTOR);
      if (!idxCache.has(table)) idxCache.set(table, columnIndexOf(table, BATCH_HEADER_RE));
      const batchIdx = idxCache.get(table);
      if (batchIdx === -1) return; // bảng không có cột Lô: không gắn badge
      const cell = tr.querySelectorAll('td')[batchIdx];
      if (!cell) return;
      const m = (cell.textContent || '').trim().match(/^(\d{4,8})$/);
      if (m) ids.push({ cell, batchId: m[1] });
    });
    return ids;
  }

  // Nút "Tổng quan" trong hàng (cột Xem); nếu không có thì dùng link ID
  function findOverviewTrigger(tr, idTarget) {
    const cands = Array.from(tr.querySelectorAll('button, a, [role="button"], span, div'));
    const hit = cands.find((el) => {
      if (el.children.length > 1) return false;
      return /^\s*Tổng quan/.test(el.textContent || '');
    });
    if (hit) return hit.closest('button, a, [role="button"]') || hit;
    return idTarget;
  }

  // Danh sách Task ID đang hiển thị trên bảng, kèm phần tử để bấm mở tổng quan
  function readTaskRows() {
    const out = [];
    document.querySelectorAll(TABLE_SELECTOR).forEach((table) => {
      if (table.closest('.ant-modal, .el-dialog')) return;
      const idx = taskColumnIndex(table);
      if (idx === -1) return;
      table.querySelectorAll(ROW_SELECTOR).forEach((tr) => {
        const td = tr.querySelectorAll('td')[idx];
        if (!td) return;
        const taskId = (td.textContent || '').trim();
        if (!/^\d{4,8}$/.test(taskId)) return;
        const idTarget = td.querySelector('a') || td;
        out.push({ taskId, target: findOverviewTrigger(tr, idTarget) });
      });
    });
    return out;
  }

  function waitFor(fn, timeoutMs) {
    return new Promise((resolve) => {
      const t0 = Date.now();
      const tick = () => {
        let v = null;
        try { v = fn(); } catch (e) {}
        if (v) return resolve(v);
        if (Date.now() - t0 > timeoutMs) return resolve(null);
        setTimeout(tick, 150);
      };
      tick();
    });
  }

  function findTaskOverviewModal(taskId) {
    const re = new RegExp('Tổng quan nhiệm vụ\\s*' + taskId + '(?!\\d)');
    const wraps = document.querySelectorAll('.ant-modal-wrap, .el-dialog__wrapper, [role="dialog"], .n-modal-container, .n-modal');
    for (const m of wraps) {
      const style = getComputedStyle(m);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      if (re.test(m.textContent || '')) return m;
    }
    return null;
  }

  // Ghép "nhãn" (chữ) với "giá trị" (số hoặc số / số) theo thứ tự xuất hiện trong modal
  function parseOverviewPairs(modal) {
    const pairs = [];
    let pending = '';
    for (const el of modal.querySelectorAll('*')) {
      if (el.children.length) continue;
      if (el.closest('.ant-tabs, .el-tabs, [role="tablist"], .ant-modal-header, .el-dialog__header, .ant-modal-title, .el-dialog__title, .ant-modal-close, [class*="watermark" i]')) continue;
      const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!t || /hw_|kuandeng/i.test(t)) continue;
      if (/^\d+(\s*\/\s*\d+)*$/.test(t)) {
        if (pending) {
          pairs.push({ label: pending, value: t });
          pending = '';
        }
      } else if (/[A-Za-zÀ-ỹ\u3400-\u9fff]/.test(t)) {
        pending = pending ? pending + ' ' + t : t;
      }
    }
    return pairs;
  }

  // Tách "A / B / C" và "1 / 2 / 3" thành từng trạng thái
  function toStats(pairs) {
    const out = [];
    for (const p of pairs) {
      const names = p.label.split('/').map((x) => x.trim()).filter(Boolean);
      const vals = p.value.split('/').map((x) => x.trim());
      if (names.length === vals.length) {
        names.forEach((n, i) => out.push({ name: n, count: Number(vals[i]) }));
      } else {
        out.push({ name: p.label, count: p.value });
      }
    }
    return out;
  }

  async function lookupOneTask(taskId) {
    const row = readTaskRows().find((r) => r.taskId === taskId);
    if (!row) {
      return { taskId, error: 'Không thấy task này trên bảng hiện tại. Hãy tìm task trong bảng rồi thử lại.' };
    }

    let modal = findTaskOverviewModal(taskId);
    if (!modal) {
      row.target.click();
      modal = await waitFor(() => findTaskOverviewModal(taskId), 8000);
    }
    if (!modal) return { taskId, error: 'Không mở được màn hình tổng quan của task.' };

    // Số liệu có thể tải chậm, đợi đến khi có cặp nhãn / giá trị
    await waitFor(() => parseOverviewPairs(modal).length > 0, 4000);
    const stats = toStats(parseOverviewPairs(modal));

    const closeBtn = modal.querySelector('.ant-modal-close, .el-dialog__headerbtn, [aria-label="Close"], [aria-label="close"]');
    if (closeBtn) closeBtn.click();
    await waitFor(() => !findTaskOverviewModal(taskId), 3000);

    if (!stats.length) return { taskId, error: 'Không đọc được số liệu trong màn hình tổng quan.' };
    return { taskId, stats };
  }

  async function lookupTasks(ids) {
    const out = [];
    for (const id of ids || []) {
      out.push(await lookupOneTask(String(id).trim()));
    }
    return out;
  }

  // ===== Tra cứu job theo đúng thao tác trên nền tảng =====
  // 1) nhập vào ô tìm  2) bấm Tìm kiếm  3) tìm hàng khớp  4) bấm Tổng quan  5) đọc số liệu theo trạng thái

  function setNativeValue(input, value) {
    const proto = Object.getPrototypeOf(input);
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(input, value);
    else input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function findSearchButton() {
    return Array.from(document.querySelectorAll('button, [role="button"]')).find((b) => {
      const r = b.getBoundingClientRect();
      return r.width > 0 && /^\s*Tìm kiếm\s*$/.test(b.textContent || '') && !b.closest('.ant-modal, .el-dialog, #da-unified-panel');
    }) || null;
  }

  // Ô nhập nằm cùng khối với nút Tìm kiếm: số → ô "Vui lòng nhập ID", chữ → ô "Vui lòng nhập từ khóa"
  function findSearchInput(query) {
    const btn = findSearchButton();
    if (!btn) return null;
    const isId = /^\d{4,8}$/.test(query);
    let cur = btn;
    for (let up = 0; up < 6 && cur; up++, cur = cur.parentElement) {
      const inputs = Array.from(cur.querySelectorAll('input')).filter((i) => {
        const r = i.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && !['checkbox', 'radio', 'hidden'].includes(i.type);
      });
      if (!inputs.length) continue;
      const pref = inputs.find((i) => (isId ? /\bID\b/i : /từ khóa/i).test(i.placeholder || ''));
      return pref || inputs[0];
    }
    return null;
  }

  // Tìm hàng khớp: ưu tiên ô ID đúng bằng từ khóa, sau đó tên job chứa từ khóa
  function findJobRow(query) {
    const needle = query.toLowerCase();
    const tables = Array.from(document.querySelectorAll(TABLE_SELECTOR))
      .filter((t) => !t.closest('.ant-modal, .el-dialog'));
    const rowsOf = (t) => Array.from(t.querySelectorAll(ROW_SELECTOR));

    for (const pass of ['id', 'name']) {
      for (const table of tables) {
        const idx = taskColumnIndex(table);
        for (const tr of rowsOf(table)) {
          const cells = Array.from(tr.querySelectorAll('td')).map((td) => (td.textContent || '').trim());
          let id = idx >= 0 && cells[idx] ? cells[idx] : '';
          if (!/^\d{4,8}$/.test(id)) {
            const m = (tr.textContent || '').match(/\b\d{4,8}\b/);
            id = m ? m[0] : '';
          }
          if (!id) continue;
          const hit = pass === 'id'
            ? id === query
            : cells.some((c) => c.toLowerCase().includes(needle));
          if (hit) return { row: tr, id };
        }
      }
    }
    return null;
  }

  // Đọc số liệu: lấy các đoạn text trong modal theo thứ tự; nhãn là chữ, giá trị là số và "/"
  function parseOverviewText(modal) {
    const tokens = [];
    const walker = document.createTreeWalker(modal, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const t = (node.nodeValue || '').replace(/\s+/g, ' ').trim();
      if (!t) continue;
      if (/\d{4}\/\d{2}\/\d{2}|BridgeScale|^\d{1,2}:\d{2}(:\d{2})?$/i.test(t)) continue;
      tokens.push(t);
    }

    const startIdx = tokens.findIndex((t) => /^Tổng quan Lô$/i.test(t));
    // Bỏ các đoạn tiêu đề tab (Tổng quan Lô / Tổng quan Số khung) và tiêu đề modal
    const list = tokens.slice(startIdx >= 0 ? startIdx + 1 : 0).filter((t) => !/^Tổng quan/i.test(t));

    const out = [];
    let label = [];
    let value = [];
    const flush = () => {
      if (label.length && value.length) {
        const nums = value.join(' ').match(/\d+/g) || [];
        if (nums.length) out.push({ name: label.join(' '), count: nums.join(' / ') });
      }
      label = [];
      value = [];
    };
    for (const t of list) {
      if (/^[\d\s\/]+$/.test(t)) {
        value.push(t);
      } else if (/[A-Za-zÀ-ỹ]/.test(t)) {
        if (value.length) flush();
        label.push(t);
      }
    }
    flush();
    return out;
  }

  // Tìm mục menu theo nội dung chữ (ô menu n-menu-item-content hoặc link router); không giới hạn số phần tử con
  function findSidebarItem(text) {
    const cands = Array.from(document.querySelectorAll('.n-menu-item-content, a[href], a'))
      .filter((el) => (el.textContent || '').replace(/\s+/g, ' ').trim() === text);
    return cands.find((el) => el.getBoundingClientRect().width > 0) || cands[0] || null;
  }

  // Trang Nhiệm vụ Chú thích 2D: đường dẫn /anno-main/task/index và link menu đang chọn (aria-current="page") có tên "Nhiệm vụ Chú thích 2D"
  function onTaskListPage() {
    if (location.pathname === '/anno-main/task/index') return true;
    const active = document.querySelector('a[aria-current="page"], a.router-link-exact-active');
    return !!active && (active.textContent || '').replace(/\s+/g, ' ').trim() === 'Nhiệm vụ Chú thích 2D';
  }

  function taskListReady() {
    return onTaskListPage() && !!findSearchButton();
  }

  async function ensureTaskListPage() {
    if (taskListReady()) return true;
    let item = findSidebarItem('Nhiệm vụ Chú thích 2D');
    if (!item) {
      const parent = findSidebarItem('Quản lý Nhiệm vụ 2D');
      if (parent) {
        parent.click();
        await waitFor(() => findSidebarItem('Nhiệm vụ Chú thích 2D'), 2000);
      }
      item = findSidebarItem('Nhiệm vụ Chú thích 2D');
    }
    if (!item) {
      // Không thấy mục menu: đổi trang bằng router của ứng dụng (không tải lại trang nên tra cứu không bị mất)
      history.pushState({}, '', '/anno-main/task/index');
      window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
      return (await waitFor(taskListReady, 10000)) ? true : 'no-menu';
    }
    const clickable = item.closest('.n-menu-item-content, .n-menu-item, li, a') || item;
    clickable.click();
    return (await waitFor(taskListReady, 10000)) ? true : 'no-search';
  }

  // Chỉ 4 cặp trạng thái cần đọc (tên đã tách theo " / ")
  const STATUS_RENAME = {
    'chờ chú thích': 'Chờ gán nhãn',
    'đang thực hiện': 'Đang gán nhãn',
    'chờ xem xét': 'Chờ nhận QC1',
    'đang xem xét': 'Đang QC1',
    'chờ kiểm tra chất lượng': 'Chờ nhận QC2',
    'đang kiểm tra chất lượng': 'Đang QC2',
    'nghiệm thu từ chối': 'Nghiệm thu từ chối',
    'chờ nghiệm thu': 'Chờ nghiệm thu',
    'đang nghiệm thu': 'Đang nghiệm thu'
  };
  const normStatus = (name) => String(name).replace(/\s+/g, ' ').trim().toLowerCase();

  // Tách "Chờ chú thích / Đang thực hiện: 200 / 0" thành từng trạng thái, chỉ giữ 4 cặp cần đọc, bỏ trạng thái bằng 0
  function expandStats(pairs) {
    const out = [];
    for (const p of pairs) {
      const names = p.name.split('/').map((x) => x.trim()).filter(Boolean);
      const vals = String(p.count).split('/').map((x) => Number(x.trim()));
      if (names.length !== vals.length) continue;
      names.forEach((n, i) => {
        const key = normStatus(n);
        if (!Object.prototype.hasOwnProperty.call(STATUS_RENAME, key)) return;
        out.push({ name: STATUS_RENAME[key], count: vals[i] });
      });
    }
    const rows = out.filter((st) => st.count > 0);
    // Nghiệm thu từ chối (nếu có) luôn đứng đầu
    return [...rows.filter((st) => st.name === 'Nghiệm thu từ chối'), ...rows.filter((st) => st.name !== 'Nghiệm thu từ chối')];
  }

  // ===== Tra cứu bằng API (ID job) =====
  // Trường trong data của POST /api/task/statistics ↔ trạng thái hiển thị
  const STAT_FIELDS = [
    ['Nghiệm thu từ chối', 'rejectCount'],
    ['Chờ gán nhãn', 'unAnnoCount'],
    ['Đang gán nhãn', 'annoCount'],
    ['Chờ nhận QC1', 'unAuditCount'],
    ['Đang QC1', 'auditCount'],
    ['Chờ nhận QC2', 'unCheckCount'],
    ['Đang QC2', 'checkCount'],
    ['Chờ nghiệm thu', 'unVerifyCount'],
    ['Đang nghiệm thu', 'verifyCount']
  ];

  // Gọi thống kê qua interceptor (chạy trong trang, dùng đúng header xác thực)
  function fetchTaskData(taskId, page) {
    const type = page ? 'QUERY_TASK_BATCHES' : 'QUERY_TASK_STATS';
    return new Promise((resolve, reject) => {
      const requestId = 's_' + Date.now() + '_' + Math.random().toString(36).slice(2);
      const onMsg = (e) => {
        const d = e.data;
        if (e.source !== window || !d || d.source !== 'DA_JOB_EXT' || d.type !== type + '_RESULT') return;
        if (!d.payload || d.payload.requestId !== requestId) return;
        window.removeEventListener('message', onMsg);
        clearTimeout(timer);
        const p = d.payload;
        if (p.error) return reject(new Error('API lỗi: ' + p.error));
        if (!p.data) {
          const m = p.message || '';
          if (m.includes('任务不存在')) return reject(new Error('Job không tồn tại'));
          if (m.includes('校验失败')) return reject(new Error('Hết phiên đăng nhập, hãy tải lại trang'));
          return reject(new Error('API lỗi: ' + (m || p.status)));
        }
        resolve(p.data);
      };
      const timer = setTimeout(() => {
        window.removeEventListener('message', onMsg);
        reject(new Error('API lỗi: hết thời gian chờ'));
      }, 10000);
      window.addEventListener('message', onMsg);
      window.postMessage({ source: 'DA_JOB_EXT_CMD', type, requestId, taskId: String(taskId), page }, '*');
    });
  }

  // Lô đang chờ có thể vẫn chứa tên tài khoản của bước trước.
  const activeStages = [
    [/^(?:标注中|正在标注|Đang thực hiện|Đang gán nhãn)$/i, 'anno', 'Gán nhãn'],
    [/^(?:审核中|正在审核|一审中|Đang xem xét|Đang QC1)$/i, 'audit', 'QC1'],
    [/^(?:质检中|正在质检|二审中|Đang kiểm tra chất lượng|Đang QC2)$/i, 'check', 'QC2']
  ];

  async function lookupAccounts(taskId, cancelled) {
    const seen = new Set();
    const accounts = activeStages.map(() => new Map());
    for (let page = 1; ; page++) {
      if (cancelled()) return [];
      const { list, total } = await fetchTaskData(taskId, page);
      if (!Array.isArray(list) || !Number.isSafeInteger(Number(total))) {
        throw new Error('Không đọc được danh sách lô');
      }
      const before = seen.size;
      for (const row of list) {
        if (String(row.taskId) !== String(taskId) || row.id == null) throw new Error('Dữ liệu lô không khớp ID');
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        const index = activeStages.findIndex(([pattern]) => pattern.test(String(row.statusDesc).trim()));
        if (index < 0) continue;
        const prefix = activeStages[index][1];
        const name = String(row[prefix + 'TrueName'] ?? '').trim();
        const login = String(row[prefix + 'UserName'] ?? '').trim();
        // Hai tài khoản có thể trùng tên hiển thị.
        const key = row[prefix + 'UserId'] ?? (login || name);
        const counts = accounts[index];
        const account = counts.get(key) || { name: login || 'Chưa rõ tài khoản', count: 0 };
        if (name) account.name = name;
        account.count++;
        counts.set(key, account);
      }
      if (seen.size >= Number(total)) break;
      if (seen.size === before) throw new Error('Danh sách lô chưa đầy đủ, hãy thử lại');
    }
    return accounts.flatMap((counts, i) => Array.from(counts.values(), account =>
      ({ stage: activeStages[i][2], ...account })));
  }

  async function lookupJob(query) {
    const q = String(query || '').trim();
    if (!q) return { query: q, error: 'Chưa nhập tên job hoặc ID' };

    if (/^\d{4,8}$/.test(q)) {
      try {
        const d = await fetchTaskData(q);
        const stats = STAT_FIELDS
          .map(([name, key]) => ({ name, count: Number(d[key]) || 0 }))
          .filter((st) => st.count > 0);
        if (!stats.length) return { query: q, taskId: q, error: 'Không còn job ở trạng thái nào' };
        return { query: q, taskId: q, stats };
      } catch (e) {
        return { query: q, taskId: q, error: e.message };
      }
    }

    // Chỉ tra cứu bằng ID (đã xử lý ở nhánh API phía trên)
    return { query: q, error: 'Chỉ nhận ID job (4–8 chữ số)' };
    const ready = await ensureTaskListPage();
    if (ready !== true) {
      const why = ready === 'no-menu' ? 'không thấy mục "Nhiệm vụ Chú thích 2D" trong menu bên trái' : 'đã mở menu nhưng chưa thấy ô tìm kiếm';
      return { query: q, error: 'Không mở được trang Nhiệm vụ Chú thích 2D: ' + why };
    }

    const input = findSearchInput(q);
    if (!input) return { query: q, error: 'Không tìm thấy ô tìm kiếm trên trang' };
    setNativeValue(input, q);

    const btn = findSearchButton();
    if (!btn) return { query: q, error: 'Không tìm thấy nút Tìm kiếm' };
    btn.click();

    const hit = await waitFor(() => findJobRow(q), 8000);
    if (!hit) return { query: q, error: 'Không thấy job trong kết quả tìm kiếm' };

    const trigger = findOverviewTrigger(hit.row, null);
    if (!trigger) return { query: q, taskId: hit.id, error: 'Không thấy nút Tổng quan trong hàng' };
    trigger.click();

    // Chỉ nhận modal đang hiển thị và đã có số liệu (bỏ qua modal cũ còn sót trong DOM)
    const modal = await waitFor(() => {
      const m = findTaskOverviewModal(hit.id);
      return m && parseOverviewText(m).length > 0 ? m : null;
    }, 8000);
    if (!modal) return { query: q, taskId: hit.id, error: 'Không đọc được số liệu Tổng quan' };
    const stats = expandStats(parseOverviewText(modal));

    const closeBtn = modal.querySelector('.n-base-close, .ant-modal-close, .el-dialog__headerbtn, [aria-label="Close"], [aria-label="close"]');
    if (closeBtn) closeBtn.click();
    else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    await waitFor(() => !findTaskOverviewModal(hit.id), 3000);

    if (!stats.length) return { query: q, taskId: hit.id, error: 'Không đọc được số liệu, hoặc mọi trạng thái đều 0' };
    return { query: q, taskId: hit.id, stats };
  }

  function createBadge() {
    const badge = document.createElement('span');
    badge.className = BADGE_CLASS;
    Object.assign(badge.style, BADGE_BASE_STYLE);
    badge.title = 'Bấm để đọc số lượng job của lô';
    badge.addEventListener('click', async (e) => {
      e.stopPropagation();
      // Đọc batchId từ dataset vì hàng bảng có thể bị tái sử dụng cho lô khác
      const id = badge.dataset.batch;
      if (!id) return;
      badge.textContent = '...';
      delete badge.dataset.err;
      const res = await queryBatchJobsViaPage(id);
      if (res.error) badge.dataset.err = '1';
      annotateTableRows();
    });
    return badge;
  }

  function annotateTableRows() {
    for (const { cell, batchId } of readVisibleBatchIds()) {
      let badge = cell.querySelector('.' + BADGE_CLASS);
      if (!badge) {
        badge = createBadge();
        cell.appendChild(badge);
      }
      badge.dataset.batch = batchId;

      const info = state.batchCounts[batchId];
      let text;
      let st;
      if (info) {
        text = `${info.count} job`;
        st = 'ok';
      } else if (badge.dataset.err) {
        text = 'Cần bấm Chi tiết 1 lần';
        st = 'warn';
      } else {
        text = 'Đọc job';
        st = 'idle';
      }

      // Chỉ ghi DOM khi giá trị thực sự đổi
      if (badge.textContent !== text) badge.textContent = text;
      if (badge.dataset.st !== st) {
        Object.assign(badge.style, BADGE_STYLES[st]);
        badge.dataset.st = st;
      }
    }
  }

  window.__daJobController = {
    queryBatches: async (ids) => {
      const out = [];
      for (const id of ids || []) {
        out.push(await queryBatchJobsViaPage(id));
      }
      return out;
    },
    lookupTasks: (ids) => lookupTasks(ids),
    lookupJob: (q) => lookupJob(q),
    lookupAccounts,
    getState: () => ({
      learnedApi: state.learnedApi,
      batchCounts: { ...state.batchCounts }
    })
  };

  // Chỉ theo dõi thêm/bớt node; bỏ qua mọi thay đổi do extension tự tạo
  const observer = new MutationObserver((records) => {
    for (const r of records) {
      const t = r.target;
      const el = t.nodeType === 1 ? t : t.parentElement;
      if (el && el.closest && el.closest(OWN_SELECTOR)) continue;
      scheduleAnnotate();
      return;
    }
  });

  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
    readOpenModalJobInfo();
    annotateTableRows();
    emitStateToPanel();
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg) return;
    if (msg.type === 'TOGGLE_PANEL') {
      if (window.__daPanelController) {
        window.__daPanelController.toggle();
      }
      sendResponse({ ok: true });
      return true;
    }
    if (msg.type === 'GET_STATE') {
      sendResponse({
        url: location.href,
        learnedApi: state.learnedApi,
        batchCounts: state.batchCounts,
        modals: readOpenModalJobInfo(),
        visibleBatchIds: readVisibleBatchIds().map((x) => x.batchId),
        recentLogs: state.recentLogs.slice(0, 8)
      });
      return true;
    }
    if (msg.type === 'LOOKUP_TASKS') {
      (async () => {
        sendResponse({ results: await lookupTasks(msg.taskIds || []) });
      })();
      return true;
    }
    if (msg.type === 'QUERY_BATCHES') {
      (async () => {
        const out = [];
        for (const id of msg.batchIds || []) {
          out.push(await queryBatchJobsViaPage(id));
        }
        sendResponse({ results: out });
      })();
      return true;
    }
  });
})();

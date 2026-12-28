let currentTabId = null;
let lastBatchCounts = {};

function renderSaved(counts) {
  lastBatchCounts = counts || {};
  const savedEl = document.getElementById('savedList');
  const entries = Object.entries(lastBatchCounts).reverse();
  if (!entries.length) {
    savedEl.textContent = 'Chưa có dữ liệu. Hãy mở tab Lô và bấm "Chi tiết" 1 lần.';
    return;
  }
  savedEl.innerHTML = entries
    .map(([id, info]) => `<div>Lô <b>${id}</b>: <b>${info.count}</b> job <span class="muted">(${info.source})</span></div>`)
    .join('');
}

document.addEventListener('DOMContentLoaded', async () => {
  const statusEl = document.getElementById('status');
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) {
    statusEl.textContent = 'Không tìm thấy tab đang mở.';
    return;
  }
  currentTabId = tab.id;

  const toggleBtn = document.getElementById('togglePanelBtn');
  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      if (!currentTabId) return;
      chrome.tabs.sendMessage(currentTabId, { type: 'TOGGLE_PANEL' }, () => {
        void chrome.runtime.lastError;
      });
    });
  }

  chrome.tabs.sendMessage(currentTabId, { type: 'GET_STATE' }, (resp) => {
    if (chrome.runtime.lastError || !resp) {
      statusEl.textContent = 'Hãy mở trang Data Annotation (10.154.0.145) rồi tải lại trang.';
      return;
    }
    statusEl.textContent = resp.learnedApi
      ? 'Đã học API Chi tiết lô — sẵn sàng tra cứu mọi Lô ID.'
      : 'Chưa học API — bấm "Chi tiết" của 1 lô trên trang để kích hoạt.';
    renderSaved(resp.batchCounts);
  });

  document.getElementById('queryBtn').addEventListener('click', () => {
    const raw = document.getElementById('batchInput').value || '';
    const batchIds = raw.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
    if (!batchIds.length || !currentTabId) return;

    const outEl = document.getElementById('queryOut');
    outEl.style.display = 'block';
    outEl.textContent = 'Đang đọc...';

    chrome.tabs.sendMessage(currentTabId, { type: 'QUERY_BATCHES', batchIds }, (resp) => {
      if (chrome.runtime.lastError || !resp) {
        outEl.textContent = 'Lỗi kết nối với trang.';
        return;
      }
      outEl.innerHTML = (resp.results || [])
        .map((r) => (r.error ? `Lô ${r.batchId}: ${r.error}` : `Lô <b>${r.batchId}</b>: <b>${r.jobCount}</b> job`))
        .join('<br/>');

      chrome.tabs.sendMessage(currentTabId, { type: 'GET_STATE' }, (st) => {
        if (st && st.batchCounts) renderSaved(st.batchCounts);
      });
    });
  });

  document.getElementById('copyBtn').addEventListener('click', async () => {
    const lines = ['batchId,jobCount,source,updatedAt'];
    for (const [id, info] of Object.entries(lastBatchCounts)) {
      lines.push(`${id},${info.count},${info.source},${info.updatedAt}`);
    }
    await navigator.clipboard.writeText(lines.join('\n'));
    document.getElementById('copyBtn').textContent = 'Đã copy!';
    setTimeout(() => {
      document.getElementById('copyBtn').textContent = 'Copy CSV';
    }, 1500);
  });
});

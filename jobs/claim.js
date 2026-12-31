(() => {
  'use strict';

  const accountPattern = /[^\s]+?\s*[-–]\s*(?:标注员|审核员|质检员|QC\s*1|Gán nhãn)$/i;
  const isQC = account => /[-–]\s*(?:审核员|质检员|QC\s*1)$/i.test(account);
  const directQC = account => /[-–]\s*(?:质检员|QC\s*1)$/i.test(account);
  function requestedCount(account, value, all) {
    if (!accountPattern.test(account)) throw Error('Không xác định được tài khoản gán nhãn hoặc QC1.');
    if (all) return isQC(account) ? Infinity : 3;
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < 1) throw Error('Nhập số job nguyên dương.');
    if (!isQC(account) && n > 3) throw Error('Tài khoản gán nhãn được nhận tối đa 3 job.');
    return n;
  }

  function quotaReached(message) {
    const text = String(message || '').trim();
    if (/未提交的?批次(?:数|数量)?\s*达到\s*\d+\s*个[，,\s]*不能再领取/.test(text)) return true;
    if (/rate limit|too many requests|频繁|限流|quá nhanh|quá nhiều yêu cầu/i.test(text)) return false;
    return /(?:đạt|đủ|hết|vượt|chạm).{0,30}(?:hạn mức|giới hạn|tối đa)|(?:hạn mức|giới hạn).{0,20}(?:đã đầy|đã hết)|(?:达到|已达|超过|超出|已到).{0,20}(?:上限|最大|限制)|(?:数量|额度|名额|上限).{0,5}已满|最多(?:只能|可)?领取|(?:quota|limit).{0,15}(?:reached|exceeded|full)|(?:reached|exceeded).{0,25}(?:limit|quota)/i.test(text);
  }

  const quotaLabel = 'Đã nhận đủ giới hạn';
  function showOutcome(status, id, account, outcome, progress) {
    if (outcome !== quotaLabel || isQC(account)) {
      status.textContent = progress + ' · ' + outcome;
      return;
    }
    const title = status.ownerDocument.createElement('strong');
    title.textContent = 'ID ' + id + ' · ' + quotaLabel;
    status.replaceChildren(title, ' (còn 3 job)');
  }

  async function runClaims({ limit, stopped, claim, report, account }) {
    if (stopped()) return 'Đã dừng';
    const response = await claim();
    const results = response.results || [response];
    const count = results.filter(r => r.ok).length;
    report(count);
    const errors = results.filter(r => !r.ok && !quotaReached(r.message));
    if (errors.length) throw Error([...new Set(errors.map(r => r.message || 'Nền tảng không xác nhận nhận job.'))].join(' · '));
    if (results.some(r => !r.ok)) return count ? 'Đã chạm giới hạn nhận lô' : quotaLabel;
    if (count !== limit) throw Error('Kiểm tra Lô 2D của tôi trước khi thử lại.');
    return count === 3 && !isQC(account) ? quotaLabel : 'Đã nhận đủ số lượng';
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { requestedCount, runClaims, isQC, showOutcome };
    return;
  }

  const $ = id => document.getElementById(id);
  function currentAccount(doc = document) {
    const header = doc.querySelector('header,.n-layout-header,.navbar,.app-header');
    const text = header?.innerText || doc.body?.innerText.slice(0,1500) || '';
    return text.split('\n').map(line => line.trim()).find(line => accountPattern.test(line)) || '';
  }
  window.__daAccount = currentAccount;

  function claimPort(task) {
    return new Promise((resolve,reject) => {
      function receive(e) {
        if (e.source !== window || e.origin !== location.origin || e.data?.type !== 'DA_CLAIM_PORT' ||
            e.data.task !== task || !e.ports[0]) return;
        clearTimeout(timer);
        window.removeEventListener('message',receive);
        resolve(e.ports[0]);
      }
      const timer = setTimeout(() => {
        window.removeEventListener('message',receive);
        reject(Error('Hãy tải lại trang để bật nhận bài.'));
      },2500);
      window.addEventListener('message',receive);
    });
  }
  function claimGroup(port, stopped, submitting, reading) {
    return new Promise((resolve,reject) => {
      const timeout = () => reject(Error('Kiểm tra Lô 2D của tôi trước khi thử lại.'));
      let timer = setTimeout(timeout,23000);
      port.onmessage = e => {
        clearTimeout(timer);
        if (e.data.page || e.data.ready || e.data.verifying) timer=setTimeout(timeout,23000);
        if (e.data.verifying) return;
        if (e.data.page) return reading?.(e.data.page);
        if (e.data.ready) {
          if (stopped()) {
            clearTimeout(timer);
            return reject(Error('Đã dừng trước khi nhận.'));
          }
          submitting(e.data);
          port.postMessage('submit');
          return;
        }
        clearTimeout(timer);
        resolve(e.data);
      };
      port.postMessage('claim');
    });
  }

  function mount() {
    const input = $('da-claim-id');
    if (!input || $('da-claim-row')) return;
    const section = document.createElement('div');
    section.id = 'da-claim-row';
    section.style.cssText = 'color:#cbd5e1;';
    section.innerHTML = `
      <div style="display:flex;align-items:center;gap:6px">
        <select id="da-claim-mode" aria-label="Cách nhận job" style="flex:1;min-width:0;padding:5px 8px;border-radius:6px;background:#1e293b;color:white;border:1px solid #475569;font-size:12px">
          <option value="all" selected>Nhận tối đa</option>
          <option value="count">Nhận số lượng</option>
        </select>
        <input id="da-claim-count" type="text" inputmode="numeric" autocomplete="off" aria-label="Số job cần nhận" value="3" style="width:54px;text-align:center;box-sizing:border-box;padding:5px 4px;border-radius:5px;background:#1e293b;color:white;border:1px solid #475569;font-size:12px">
        <button type="button" id="da-claim" style="min-width:68px;background:#047857;color:white;border:none;border-radius:6px;padding:6px 4px;font-size:12px;font-weight:600;cursor:pointer">Nhận</button>
      </div>
      <div role="status" id="da-claim-status" style="color:#93c5fd;line-height:1.45;overflow-wrap:anywhere"></div>`;
    input.after(section);
    const qty = $('da-claim-count');
    qty.hidden = true;
    qty.oninput = () => { qty.value = qty.value.replace(/\D/g, ''); };
    const mode = $('da-claim-mode'), button = $('da-claim'), status = $('da-claim-status');
    mode.onchange = () => { qty.hidden = mode.value === 'all'; };
    let running = false, cancel = false, lastAccount = null;
    function sync() {
      if (running) return;
      if (!$('da-unified-panel').getClientRects().length) return;
      const account = currentAccount();
      if (account !== lastAccount) {
        lastAccount = account;
        const qc = isQC(account);
        mode.value = 'all';
        qty.hidden = true;
        qty.value = '3';
        qty.max = qc ? '' : '3';
        input.value = '';
        status.textContent = '';
      }
    }
    input.addEventListener('focus', event => {
      sync();
      if (event.isTrusted && !running && isQC(lastAccount) && !directQC(lastAccount)) window.__daPrepareQC();
    });
    let prepareTimer;
    input.addEventListener('input', event => {
      clearTimeout(prepareTimer);
      if (!event.isTrusted || running || !isQC(lastAccount) || directQC(lastAccount)) return;
      prepareTimer = setTimeout(() => {
        if (!running && !document.hidden && input.getClientRects().length && /^\d{4,8}$/.test(input.value.trim()))
          window.__daPrepareQC(input.value.trim());
      },180);
    });
    sync();
    setInterval(sync, 1200);

    button.onclick = async event => {
      if (!event.isTrusted) return;
      if (running) {
        cancel = true;
        button.disabled = true;
        button.textContent = 'Đang dừng';
        return;
      }
      const id = input.value.trim();
      if (!/^\d{4,8}$/.test(id)) {
        status.textContent = 'Nhập một ID từ 4 đến 8 chữ số ở ô trên để nhận job.';
        return;
      }
      const account = currentAccount();
      clearTimeout(prepareTimer);
      const startedAt = performance.now();
      let count = 0, port;
      try {
        const limit = requestedCount(account, qty.value, mode.value === 'all');
        running = true;
        cancel = false;
        input.disabled = qty.disabled = mode.disabled = true;
        button.textContent = 'Dừng';
        button.style.background = '#b91c1c';
        const stopped = () => cancel || account !== currentAccount() || document.hidden || input.value.trim() !== id || !section.getClientRects().length;
        const progress = () => 'ID ' + id + ' · Đã nhận ' + count + (limit === Infinity ? '' : '/' + limit) + ' job';
        status.textContent = progress() + '…';
        if (directQC(account)) {
          port = await claimPort(id);
          const result = await claimGroup(port, stopped, ({size})=>{
            button.disabled = true;
            button.textContent = 'Đang nhận';
            status.textContent = 'ID ' + id + ' · Đang nhận ' + size + ' lô…';
          },page=>{
            status.textContent = 'ID ' + id + ' · Đang tìm lô QC1 qua API · Trang ' + page;
          });
          if (!result.batches) throw Error(result.message || 'Không xác nhận được kết quả QC1.');
          count = result.batches.length;
          status.textContent = progress() + (count && count<=10 ? ' · Lô '+result.batches.join(', ') : '') + ' · ' + result.message;
          return;
        }
        if (isQC(account)) {
          const {batches, outcome} = await window.__daClaimQC({
            id, limit, stopped, sameAccount: doc => currentAccount(doc) === account,
            report: n => { count = n; status.textContent = progress() + '…'; },
            submitting: n => {
              button.disabled = true;
              status.textContent = 'ID ' + id + ' · Đang xác nhận ' + n + ' lô…';
            }
          });
          if (!batches) {
            status.textContent = progress() + ' · ' + outcome;
            return;
          }
          count = batches.length;
          status.textContent = progress() + (count === 1 ? ' · Lô ' + batches[0] :
            count === limit ? ' · Đã nhận đủ số lượng' : ' · Nền tảng đã xác nhận');
          return;
        }
        port = await claimPort(id);
        const outcome = await runClaims({
          account, limit, stopped, claim: () => claimGroup(port, stopped, () => {
            button.disabled = true;
            button.textContent = 'Đang nhận';
            status.textContent = 'ID ' + id + ' · Đang nhận ' + limit + ' lô…';
          }),
          report: n => { count = n; status.textContent = progress() + '…'; }
        });
        showOutcome(status, id, account, outcome, count ? progress() : 'ID ' + id);
      } catch (err) {
        status.textContent = 'ID ' + id + ' · ' + (count ? 'Đã nhận ' + count + ' job. ' : '') + err.message;
      } finally {
        port?.postMessage('stop');
        port?.close();
        if (running) status.append(' · ' + ((performance.now()-startedAt)/1000).toFixed(2) + ' s');
        running = false;
        input.disabled = qty.disabled = mode.disabled = button.disabled = false;
        button.textContent = 'Nhận';
        button.style.background = '#047857';
        sync();
      }
    };
  }
  mount();
})();

(() => {
  'use strict';
  const all = (root, css) => Array.from(root.querySelectorAll(css));
  const text = el => el.textContent.replace(/\s+/g,' ').trim();
  const button = (root, label) => all(root,'button').find(b => text(b) === label && b.getClientRects().length);
  const group = (root, kind) => all(root, '[role="'+kind+'"], label, .n-'+kind + (kind==='radio'?', .n-radio-button':''))
    .filter(el => el.matches('[role="'+kind+'"],.n-'+kind) || (kind==='radio' && el.matches('.n-radio-button')) || el.querySelector('input[type="'+kind+'"]'));
  const marked = el => el.matches('[aria-checked=true],.n-checkbox--checked,.n-radio-button--checked,.is-checked') ||
    !!el.querySelector('input:checked,[aria-checked=true]');
  const enabled = el => el && !el.matches(':disabled,[aria-disabled=true],.n-checkbox--disabled,.is-disabled');
  // React to rendered changes, with a timer for navigation, cancellation and CSS-only updates.
  function waitForUI(getDoc, read, stopped, error, timeout) {
    return new Promise((resolve,reject)=>{
      const end = Date.now()+timeout;
      let timer, current, queued=false, finished=false;
      const observer = new MutationObserver(()=>{
        if (queued || finished) return;
        queued=true;
        queueMicrotask(check);
      });
      function finish(fn,value) {
        finished=true;
        observer.disconnect();
        clearTimeout(timer);
        fn(value);
      }
      function check() {
        if (finished) return;
        queued=false;
        clearTimeout(timer);
        try {
          if (stopped()) throw Error('Đã dừng.');
          const doc=getDoc();
          if (current!==doc) {
            observer.disconnect();
            current=doc;
            if (doc) observer.observe(doc,{childList:true,subtree:true,characterData:true,
              attributes:true,attributeFilter:['class','disabled','aria-checked','aria-disabled']});
          }
          const value=read();
          if (value) return finish(resolve,value);
          const left=end-Date.now();
          if (left<=0) return error===null ? finish(resolve,null) : finish(reject,Error(error));
          timer=setTimeout(check,Math.min(150,left));
        } catch (err) { finish(reject,err); }
      }
      check();
    });
  }

  function selectBatches(items, limit) {
    if (limit !== Infinity && (!Number.isSafeInteger(limit) || limit < 1)) throw Error('Số lượng không hợp lệ.');
    if (items.some(x => x.checked)) throw Error('Đã có lô được chọn trước. Đã dừng để tránh nhận nhầm.');
    return items.filter(x => x.enabled).slice(0,limit);
  }
  function collectedIds(message, expected) {
    const match = message.match(/Thu thập lấy mẫu lô thành công\s*Lô\s*ID\s*[:：]([\s\S]+)/i);
    if (!match) return null;
    const ids = [...new Set(match[1].match(/\d+/g) || [])];
    if (!ids.length || !ids.every(id=>expected.includes(id))) return null;
    return ids;
  }
  // A helper may still be loading when the first list is already usable.
  // Only the primary list and actual submissions may block the next group.
  async function runPages(options, pages) {
    const [primary,...helpers] = pages;
    const peers = [];
    let finished = false;
    try {
      for (const page of helpers) {
        page.open().then(()=>{
          if (!finished) peers.push(page);
        },()=>{ /* The primary page can still claim these rows. */ });
      }
      await primary.open();
      return await runRows({...options,...primary,peers});
    } finally {
      finished = true;
    }
  }
  async function runRows({id, limit, stopped, report, read, next, take, peers=[]}) {
    if (!/^\d{4,8}$/.test(id) || (limit !== Infinity && (!Number.isSafeInteger(limit) || limit<1))) throw Error('ID hoặc số lượng không hợp lệ.');
    const done = new Set();
    while (!stopped()) {
      const rows = await read(done);
      const candidates = new Map();
      for (const row of rows) {
        if (row.task === id && /^\d+$/.test(row.key) && row.action && !done.has(row.key))
          candidates.set(row.key,row);
        if (candidates.size >= Math.min(limit-done.size,1+peers.length)) break;
      }
      if (stopped()) break;
      if (!candidates.size) {
        if (!await next()) return 'Không còn dòng có nút Nhận';
        for (const page of peers) page.advance();
        continue;
      }
      // A dialog and its success notice belong to one document only.
      const [first,...rest] = candidates.values();
      const group = [{item:first,take}];
      const snapshots = await Promise.all(rest.map((_,i)=>peers[i].read(done)));
      for (const [i, target] of rest.entries()) {
        const item = snapshots[i].find(row => row.task===id && row.key===target.key && row.action);
        if (!item) break;
        group.push({item,take:peers[i].take});
      }
      if (stopped()) break;
      const results = await Promise.allSettled(group.map(async job => {
        await job.take(job.item);
        done.add(job.item.key);
        report(done.size);
      }));
      const failed = results.find(r=>r.status==='rejected');
      if (failed) throw failed.reason;
      if (done.size===limit) return 'Đã nhận đủ số lượng';
    }
    return 'Đã dừng';
  }
  async function claimQC(options, collect = collectQC, single = claimRows) {
    if (options.stopped()) return {outcome:'Đã dừng'};
    const batches = await collect(options);
    // Only an unavailable collection action returns null. Never retry a submission.
    if (batches !== null) return {batches};
    if (options.stopped()) return {outcome:'Đã dừng'};
    return {outcome:await single(options)};
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { selectBatches, collectedIds, runRows, runPages, claimQC, waitForUI };
    return;
  }
  // Preload read-only views only. Search, selection and submission require Nhận.
  let prepared = {};
  function discard() {
    clearTimeout(prepared.timer);
    prepared.index?.remove();
    prepared.batch?.remove();
    prepared = {};
  }
  window.addEventListener('pagehide',discard);
  const batchUrl = id => '/anno-main/task/batch?taskId='+encodeURIComponent(id);
  window.__daPrepareQC = id => {
    if (document.hidden) return;
    if (!prepared.index && location.pathname !== '/anno-main/task/index') {
      prepared.index = makeFrame('/anno-main/task/index');
      document.body.appendChild(prepared.index);
    }
    if (id && prepared.id !== id && !onBatchPage(id)) {
      prepared.batch?.remove();
      prepared.id = id;
      prepared.batch = makeFrame(batchUrl(id));
      document.body.appendChild(prepared.batch);
    }
    clearTimeout(prepared.timer);
    prepared.timer = setTimeout(discard,15000);
  };
  window.__daClaimQC = async options => {
    if (options.stopped()) { discard(); return {outcome:'Đã dừng'}; }
    window.__daPrepareQC(options.id);
    const {index,batch,timer} = prepared;
    clearTimeout(timer);
    prepared = {};
    try { return await claimQC({...options, batchFrame:batch, indexFrame:index}); }
    finally { batch?.remove(); index?.remove(); }
  };

  function onBatchPage(id) {
    return location.pathname==='/anno-main/task/batch' && new URLSearchParams(location.search).get('taskId')===id;
  }

  // Increase the page size only in our private frame. Leave user filters untouched.
  async function expandList(doc, active) {
    const size = doc.querySelector('.n-pagination .n-select');
    const current = Number(size?.textContent.match(/(\d+)\s*\/\s*page/i)?.[1]);
    const total = Number(doc.querySelector('.n-pagination')?.textContent.match(/Tổng\s*(\d+)/i)?.[1]);
    if (!current || current >= 200 || total<=current || !active()) return;
    const control = size.querySelector('.n-base-selection') || size;
    control.click();
    const option = await waitForUI(()=>doc,()=>all(doc,'.n-base-select-option')
      .find(el=>/^200\s*\/\s*page$/i.test(text(el)) && el.getClientRects().length),()=>!active(),null,300);
    if (!option) { control.click(); return; }
    option.click();
    await waitForUI(()=>doc,()=>doc.querySelectorAll('.n-data-table tbody tr').length>current,
      ()=>!active(),null,1200);
  }

  function makeFrame(src) {
    const frame = document.createElement('iframe');
    frame.style.cssText = 'position:fixed;left:-4000px;top:0;width:1920px;height:1080px;pointer-events:none;opacity:0';
    frame.setAttribute('aria-hidden','true');
    frame.tabIndex = -1;
    frame.src = src;
    return frame;
  }

  async function claimRows(options) {
    const frames = [];
    const pages = Array.from({length:Math.min(3,options.limit)}, (_,i) => {
      const direct = i===0 && onBatchPage(options.id);
      const frame = direct ? null : (i===0 && options.batchFrame) ||
        makeFrame(batchUrl(options.id));
      if (frame && frame!==options.batchFrame) frames.push(frame);
      return batchPage(options,frame,i>0);
    });
    try {
      return await runPages(options,pages);
    } finally {
      frames.forEach(frame=>frame.remove());
    }
  }

  function batchPage(options,frame,helper) {
    const {id, stopped, sameAccount} = options;
    let doc;
    const direct = !frame;
    const pageDoc = () => direct ? document : frame.contentDocument;
    const active = () => !stopped() && pageDoc()===doc && sameAccount(doc);
    const until = (read,error,submitted=false) =>
      waitForUI(pageDoc,read,()=>!submitted && (stopped() || (frame && !frame.isConnected)),error,12000);
    function rows(done, target) {
      if (doc.querySelector('.n-spin--show,.el-loading-mask:not([style*="display: none"]),.ant-spin-spinning')) return;
      for (const table of all(doc,'.n-data-table,.el-table,.ant-table')) {
        const heads = all(table,'thead th').map(h=>text(h).toLowerCase());
        const task = heads.indexOf('taskid'), key = heads.indexOf('id'), name = heads.indexOf('taskname');
        if (task<0 || key<0 || name<0) continue;
        let first;
        const available = [];
        for (const row of all(table,'tbody tr')) {
          if (!row.cells[task] || !row.cells[key] || !row.cells[name]) continue;
          const batchId=text(row.cells[key]);
          if (text(row.cells[task])!==id) continue;
          first ??= {task:id,key:batchId};
          if (!done && !target) return [first];
          if (done?.has(batchId) || (target && target!==batchId) || !/^\d+$/.test(batchId)) continue;
          const action = button(row,'Nhận');
          if (enabled(action)) {
            available.push({task:id,key:batchId,name:text(row.cells[name]),action});
          }
        }
        if (available.length) return available;
        if (first) return [first];
        if (table.querySelector('.n-empty,.el-table__empty-text,.ant-empty')) return [];
      }
    }
    const read = done=>until(()=>rows(done),'Không đọc được danh sách lô của ID '+id+'.');
    async function next() {
      const pages = doc.querySelector('.n-pagination,.el-pagination,.ant-pagination');
      if (!pages) return false;
      const arrow = pages.querySelector('.btn-next,.ant-pagination-next button') ||
        all(pages,'.n-pagination-item--button').at(-1);
      if (!enabled(arrow) || arrow.matches('.n-pagination-item--disabled')) return false;
      const first = rows()?.[0]?.key;
      if (!first || !active()) return false;
      arrow.click();
      await until(()=>{const key=rows()?.[0]?.key;return key && key!==first;},'Không thể chuyển trang danh sách lô.');
      return true;
    }
    const messages = () => all(doc,'[role=dialog],.n-dialog,.n-notification,.n-message,.el-message,.ant-message-notice,.n-popconfirm');
    async function take(item) {
      if (!active() || !item.action.isConnected || !item.name) throw Error('Đã dừng trước khi nhận.');
      const previous = new Set(messages());
      item.action.click();
      const ok = await until(()=>{
        const dialog = messages().find(el=>!previous.has(el) && text(el).includes('Xác nhận nhận') &&
          text(el).includes(item.name) && button(el,'Hủy') && button(el,'OK'));
        const confirm = dialog && button(dialog,'OK');
        return enabled(confirm) && confirm;
      },'Không xác định được hộp nhận lô '+item.key+'.');
      if (!active() || !enabled(ok) || !rows(null,item.key)?.some(r=>r.task===id && r.key===item.key && r.action===item.action))
        throw Error('Dữ liệu lô thay đổi. Đã dừng trước khi nhận.');
      messages().forEach(m=>previous.add(m));
      ok.click();
      await until(()=>{
        for (const m of messages()) {
          if (previous.has(m)) continue;
          const msg = text(m);
          if (m.matches('.n-message--error,.n-message--warning,.el-message--error') || /thất bại|失败|không thể/i.test(msg)) throw Error(msg);
          if (/thành công|成功|success/i.test(msg)) return true;
        }
      },'Chưa rõ kết quả lô '+item.key+'. Kiểm tra Lô 2D của tôi trước khi thử lại.',true);
    }
    async function open() {
      if (!direct && !frame.isConnected) document.body.appendChild(frame);
      doc = await until(()=>{
        const page=pageDoc();
        if (!page?.body) return;
        if (page.querySelector('input[type=password]')) throw Error('Danh sách lô yêu cầu đăng nhập. Mở Danh sách Lô 2D của ID này.');
        return sameAccount(page) && page;
      },'Không xác nhận được tài khoản trên Danh sách Lô 2D.').catch(err=>{
        if (stopped()) throw err;
        const d=pageDoc();
        throw Error(err.message+' '+d?.location.pathname+' · '+d?.querySelectorAll('tbody tr').length+' dòng.');
      });
      if (!direct) {
        const firstPage = await read(new Set());
        if (firstPage.filter(item=>item.action).length < options.limit) {
          await expandList(doc,active);
        }
      }
    }
    if (!helper) return {open,read,next,take};
    let advancing = false;
    return {
      open, take,
      read: done => !advancing && active() ? rows(done) || [] : [],
      advance() {
        if (advancing || !active()) return;
        advancing = true;
        next().catch(()=>false).finally(()=>{ advancing=false; });
      }
    };
  }

  async function collectQC({id, limit, stopped, sameAccount, submitting, indexFrame}) {
    const frame = indexFrame || makeFrame('/anno-main/task/index');
    let sent = false;
    const direct = location.pathname === '/anno-main/task/index';
    const wait = (read,error,timeout=9000) =>
      waitForUI(()=>direct ? document : frame.contentDocument,read,()=>!sent && stopped(),error,timeout);
    try {
      if (!direct && !frame.isConnected) document.body.appendChild(frame);
      const input = await wait(() => {
        const page = direct ? document : frame.contentDocument;
        if (!page) return;
        const search = button(page,'Tìm kiếm');
        if (!search) return;
        for (let parent = search.parentElement; parent; parent=parent.parentElement) {
          const inputs = all(parent,'input').filter(el=>el.getClientRects().length &&
            !el.closest('#da-unified-panel') && !['hidden','radio','checkbox'].includes(el.type));
          if (inputs.length) return inputs.find(el=>/\bID\b/i.test(el.placeholder || el.closest('.n-input')?.innerText || '')) || inputs[0];
        }
      },
      'Không mở được bộ lọc ID trên Nhiệm vụ Chú thích 2D.');
      const doc = input.ownerDocument;
      const notices = () => all(doc,'[role=dialog],.n-notification,.n-dialog,.n-message--success,.el-message--success,.ant-message-success');
      if (notices().some(el=>button(el,'Xác nhận và thu thập'))) throw Error('Hãy đóng hộp thu thập đang mở trước khi nhận.');
      await wait(() => sameAccount(doc),'Tài khoản trên trang nhiệm vụ không khớp với QC hiện tại.');
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value').set.call(input,id);
      input.dispatchEvent(new Event('input',{bubbles:true}));
      input.dispatchEvent(new Event('change',{bubbles:true}));
      await Promise.resolve();
      const search = await wait(() => {
        const action = button(doc,'Tìm kiếm');
        return input.value===id && enabled(action) && action;
      },'Không tìm được nút Tìm kiếm.');
      search.click();
      const rowForId = () => all(doc,'tbody tr').find(row => {
        const table = row.closest('.n-data-table,.el-table,.ant-table') || row.closest('table');
        const index = all(table,'thead th').findIndex(th => text(th).toLowerCase()==='id');
        return text(row.cells[index<0?1:index] || row)===id;
      });
      // A completed empty search is conclusive. Do not spend the whole timeout on it.
      const result = await wait(()=>rowForId() ||
        (!doc.querySelector('.n-spin--show,.ant-spin-spinning') &&
          all(doc,'.n-data-table .n-empty,.ant-table .ant-empty,.el-table__empty-text').find(el=>el.getClientRects().length)),null);
      if (!result || !rowForId()) return null;
      const collect = button(rowForId(),'Thu thập lô');
      if (!sameAccount(doc) || input.value!==id || stopped()) throw Error('Đã dừng trước khi nhận.');
      if (!enabled(collect)) return null;
      collect.click();
      const dialog = await wait(() => all(doc,'[role=dialog],.n-modal,.el-dialog,.n-card,.ant-modal').find(d =>
        text(d).includes('Thu thập lấy mẫu lô') && button(d,'Xác nhận và thu thập')),
        'Không mở được hộp thu thập QC.');
      const radio = label => group(dialog,'radio').find(el=>text(el).toLowerCase()===label) ||
        all(dialog,'span,div').find(el=>!el.children.length && text(el).toLowerCase()===label);
      const manual = await wait(()=>radio('thủ công'),'Thiếu chế độ Thủ công.');
      manual.click();
      const any = await wait(()=>radio('tất cả'),'Không có bộ lọc Tất cả.');
      if (!marked(any)) any.click();
      const list = () => {
        const items = new Map();
        for (const el of group(dialog,'checkbox')) {
          const key = text(el).match(/^Lô\s*(\d+)$/)?.[1];
          if (key && !items.has(key)) items.set(key,{key,el,checked:marked(el),enabled:enabled(el)});
        }
        return [...items.values()];
      };
      await wait(()=>list().length,'Không có lô QC để chọn.',4500);
      const chosen = selectBatches(list(),limit);
      if (!chosen.length) throw Error('Không còn lô có thể nhận.');
      for (const item of chosen) {
        item.el.click();
        await Promise.resolve();
      }
      const confirm = await wait(()=>{
        const selected = list().filter(x=>x.checked);
        const ok = button(dialog,'Xác nhận và thu thập');
        return enabled(ok) && selected.length===chosen.length &&
          selected.every((x,i)=>x.key===chosen[i].key) && ok;
      },'Số lô được chọn không khớp. Chưa gửi yêu cầu.',2000);
      if (!sameAccount(doc) || !rowForId() || input.value!==id || stopped()) throw Error('Đã dừng trước khi nhận.');
      submitting(chosen.length);
      const previous = new Set(notices());
      sent = true;
      confirm.click();
      const expected = chosen.map(x=>x.key);
      return await wait(()=>{
        const err = doc.querySelector('.n-message--error,.el-message--error,.ant-message-error,.n-message--warning');
        if (err) throw Error(text(err));
        for (const notice of notices()) {
          if (previous.has(notice)) continue;
          const ids = collectedIds(text(notice), expected);
          if (ids) return ids;
        }
      },'Chưa xác minh được kết quả. Kiểm tra Lô 2D của tôi trước khi thử lại.',12000);
    } finally {
      frame.remove();
    }
  };
})();

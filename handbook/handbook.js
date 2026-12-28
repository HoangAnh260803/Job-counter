(function () {
  'use strict';

  // Chỉ chạy ở trang chính; dữ liệu do handbook-data.js cung cấp
  if (window !== window.top) return;
  if (window.__daHandbook) return;

  const K1 = 1.2;
  const B = 0.75;
  const MAX_RESULTS = 8;

  // Từ dừng tiếng Việt (đã bỏ dấu) và tiếng Anh; giúp kết quả chính xác hơn
  const STOP = new Set([
    'va', 'cua', 'la', 'co', 'cac', 'cho', 'duoc', 'mot', 'trong', 'voi', 'hoac', 'nay', 'khi',
    'thi', 'de', 'khong', 'nhung', 'theo', 'tu', 'den', 'tren', 'duoi', 've', 'se', 'da', 'bi',
    'the', 'and', 'of', 'to', 'in', 'an', 'is', 'on', 'or'
  ]);

  // Bỏ dấu và chuyển thường để "quá" khớp với "qua", "đèn" khớp với "den"
  function fold(s) {
    return String(s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .toLowerCase();
  }

  function tokenize(text) {
    const f = fold(text);
    const out = [];
    const words = f.match(/[a-z0-9]+/g) || [];
    for (const w of words) {
      if (STOP.has(w)) continue;
      if (w.length >= 2 || /\d/.test(w)) out.push(w);
    }
    // Chữ Hán: lấy từng ký tự và bigram để khớp cụm từ
    const runs = f.match(/[\u3400-\u9fff]+/g) || [];
    for (const run of runs) {
      for (let i = 0; i < run.length; i++) {
        out.push(run[i]);
        if (i + 1 < run.length) out.push(run.slice(i, i + 2));
      }
    }
    return out;
  }

  const chunks = Array.isArray(window.__daHandbookChunks) ? window.__daHandbookChunks : [];
  const docs = [];
  const df = new Map();
  let totalLen = 0;

  for (const c of chunks) {
    const tf = new Map();
    // Tiêu đề được tính gấp đôi để kết quả theo mục được ưu tiên
    const toks = tokenize(c.text).concat(tokenize(c.path), tokenize(c.path));
    for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
    for (const t of tf.keys()) df.set(t, (df.get(t) || 0) + 1);
    docs.push({ tf, len: toks.length });
    totalLen += toks.length;
  }

  const N = docs.length;
  const avgLen = N ? totalLen / N : 1;

  function idf(term) {
    const n = df.get(term) || 0;
    return Math.log(1 + (N - n + 0.5) / (n + 0.5));
  }

  function makeSnippet(text, queryTerms) {
    const f = fold(text);
    let idx = -1;
    for (const t of queryTerms) {
      const i = f.indexOf(t);
      if (i !== -1 && (idx === -1 || i < idx)) idx = i;
    }
    const start = idx === -1 ? 0 : Math.max(0, idx - 90);
    let snip = text.slice(start, start + 260).replace(/\s+/g, ' ').trim();
    if (start > 0) snip = '… ' + snip;
    if (start + 260 < text.length) snip = snip + ' …';
    return snip;
  }

  // Gộp các đoạn cùng một tiêu đề thành một mục đầy đủ
  const sections = new Map();
  chunks.forEach((c) => {
    if (!c.path) return; // đoạn không có tiêu đề (trang bìa, lịch sử sửa đổi) giữ nguyên từng đoạn
    let sec = sections.get(c.path);
    if (!sec) {
      sec = { path: c.path, text: '' };
      sections.set(c.path, sec);
    }
    sec.text = sec.text ? sec.text + '\n' + c.text : c.text;
  });

  function search(query, limit) {
    const max = limit || MAX_RESULTS;
    const qTerms = Array.from(new Set(tokenize(query)));
    if (!qTerms.length || !N) return [];

    const scored = [];
    for (let i = 0; i < docs.length; i++) {
      const d = docs[i];
      let score = 0;
      for (const t of qTerms) {
        const f = d.tf.get(t);
        if (!f) continue;
        const norm = f * (K1 + 1) / (f + K1 * (1 - B + B * d.len / avgLen));
        score += idf(t) * norm;
      }
      if (score > 0) scored.push({ i, score });
    }
    scored.sort((a, b) => b.score - a.score);

    // Mỗi mục chỉ xuất hiện một lần, lấy đoạn khớp nhất
    const seen = new Set();
    const picked = [];
    for (const s of scored) {
      const c = chunks[s.i];
      const key = c.path || ('#' + c.id);
      if (seen.has(key)) continue;
      seen.add(key);
      picked.push(s);
      if (picked.length >= max) break;
    }

    return picked.map((s) => {
      const c = chunks[s.i];
      const sec = c.path ? sections.get(c.path) : null;
      return {
        id: c.id,
        path: c.path,
        text: sec ? sec.text : c.text,
        score: s.score,
        snippet: makeSnippet(c.text, qTerms)
      };
    });
  }

  // Danh sách nhóm để duyệt theo tab: mỗi nhóm có các quy tắc theo thứ tự trong file
  function getGroups() {
    const map = new Map();
    for (const c of chunks) {
      if (!map.has(c.path)) map.set(c.path, { name: c.path, rules: [] });
      const m = c.text.match(/^\[STT ([^\]]*)\]\s*([\s\S]*)$/);
      const stt = m ? m[1] : '';
      const body = m ? m[2] : c.text;
      const zhIdx = body.indexOf('\nZH: ');
      const vi = zhIdx >= 0 ? body.slice(0, zhIdx) : body;
      const zh = zhIdx >= 0 ? body.slice(zhIdx + 5) : '';
      map.get(c.path).rules.push({ stt, vi, zh });
    }
    return Array.from(map.values());
  }

  const groups = getGroups();

  window.__daHandbook = {
    search,
    fold,
    groups,
    size: groups.length,
    rules: N
  };
})();

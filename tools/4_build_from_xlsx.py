# Tạo handbook-data.js từ file Excel "Phân nhóm quy tắc gán nhãn" (15 sheet nhóm).
# Mỗi sheet nhóm = 1 mục trong sổ tay. Sheet "Mục lục" và "Tất cả" bị bỏ qua.
# Cách dùng: python3 tools/4_build_from_xlsx.py <đường_dẫn_xlsx>
import sys, json, os, datetime
import openpyxl

SKIP = {'Mục lục', 'Tất cả'}
src = sys.argv[1]
out_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'handbook', 'handbook-data.js')

wb = openpyxl.load_workbook(src, data_only=True)
chunks = []
groups = 0
for ws in wb.worksheets:
    if ws.title in SKIP:
        continue
    rows = [r for r in ws.iter_rows(values_only=True) if any(c not in (None, '') for c in r)]
    if not rows:
        continue
    hdr = [str(c).strip() if c else '' for c in rows[0]]
    groups += 1
    for r in rows[1:]:
        d = dict(zip(hdr, r))
        vi = str(d.get('Bản dịch tiếng Việt') or '').strip()
        zh = str(d.get('原文（中文）') or '').strip()
        stt = d.get('STT')
        if not vi and not zh:
            continue
        stt = str(stt).strip() if stt is not None else ''
        text = f"[STT {stt}] {vi}" + (f"\nZH: {zh}" if zh else '')
        chunks.append({'id': len(chunks), 'path': ws.title, 'text': text, 'part': 1, 'parts': 1})

today = datetime.date.today().isoformat()
js = ("// Sổ tay tra cứu: sinh từ 'Phan_nhom_quy_tac_gan_nhan.xlsx' (" + today + ")\n"
      "window.__daHandbookChunks = " + json.dumps(chunks, ensure_ascii=False) + ";\n")
open(out_path, 'w', encoding='utf-8').write(js)
print(f"OK: {groups} nhóm, {len(chunks)} quy tắc -> {os.path.normpath(out_path)}")

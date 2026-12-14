// Revit MCP — © 2026 Rita (Rirychh)
// SPDX-License-Identifier: MIT
/** 兩版圖紙 PDF 的向量比對腳本（PyMuPDF）。由 tools/sheetCompare.ts 寫到暫存資料夾後執行。 */
export const PDF_COMPARE_PY = String.raw `
import sys, json, os, re, hashlib
from collections import Counter
import fitz

args = json.loads(open(sys.argv[1], encoding="utf-8").read())
ignore = [re.compile(p) for p in args.get("ignore", [])]
dpi = int(args.get("dpi", 100))
out_dir = args.get("out")
PT2MM = 25.4 / 72

def words(page):
    res = Counter()
    pos = {}
    for w in page.get_text("words"):
        t = w[4]
        if any(r.search(t) for r in ignore):
            continue
        k = (round(w[0]), round(w[1]), t)
        res[k] += 1
        pos[k] = fitz.Rect(w[:4])
    return res, pos

def paths(page):
    res = Counter()
    rects = {}
    for d in page.get_drawings():
        parts = []
        for it in d.get("items", []):
            parts.append(it[0] + ":" + ",".join("%.1f,%.1f" % (p.x, p.y) for p in it[1:] if hasattr(p, "x"))
                         + ",".join("%.1f,%.1f,%.1f,%.1f" % (r.x0, r.y0, r.x1, r.y1) for r in it[1:] if isinstance(r, fitz.Rect)))
        sig = "|".join(parts) + "#%s#%s#%s" % (d.get("color"), d.get("fill"), round(d.get("width") or 0, 2))
        k = hashlib.md5(sig.encode()).hexdigest()
        res[k] += 1
        rects[k] = fitz.Rect(d["rect"])
    return res, rects

def merge(rs, pad=4):
    rs = [fitz.Rect(r.x0 - pad, r.y0 - pad, r.x1 + pad, r.y1 + pad) for r in rs if not r.is_empty or r.width or r.height]
    changed = True
    while changed:
        changed = False
        out = []
        for r in rs:
            for o in out:
                if o.intersects(r):
                    o |= r
                    changed = True
                    break
            else:
                out.append(fitz.Rect(r))
        rs = out
    return rs

def compare(old_path, new_path, key):
    a, b = fitz.open(old_path), fitz.open(new_path)
    rep = {"key": key, "old": old_path, "new": new_path, "pages": []}
    png_done = None
    for i in range(max(a.page_count, b.page_count)):
        if i >= a.page_count or i >= b.page_count:
            rep["pages"].append({"page": i + 1, "status": "added" if i >= a.page_count else "removed"})
            continue
        pa, pb = a[i], b[i]
        pr = {"page": i + 1}
        if abs(pa.rect.width - pb.rect.width) > 1 or abs(pa.rect.height - pb.rect.height) > 1:
            pr["sizeChanged"] = [[round(pa.rect.width * PT2MM), round(pa.rect.height * PT2MM)], [round(pb.rect.width * PT2MM), round(pb.rect.height * PT2MM)]]
        wa, wpa = words(pa); wb, wpb = words(pb)
        da, dra = paths(pa); db, drb = paths(pb)
        t_add = list((wb - wa).elements()); t_rem = list((wa - wb).elements())
        d_add = list((db - da).elements()); d_rem = list((da - db).elements())
        regions = merge([wpb[k] for k in t_add] + [wpa[k] for k in t_rem] + [drb[k] for k in d_add] + [dra[k] for k in d_rem])
        pr["status"] = "same" if not (t_add or t_rem or d_add or d_rem or "sizeChanged" in pr) else "changed"
        pr["textAdded"] = [k[2] for k in t_add][:40]
        pr["textRemoved"] = [k[2] for k in t_rem][:40]
        pr["drawingsAdded"] = len(d_add); pr["drawingsRemoved"] = len(d_rem)
        pr["regionsMm"] = [[round(r.x0 * PT2MM), round(r.y0 * PT2MM), round(r.x1 * PT2MM), round(r.y1 * PT2MM)] for r in regions][:60]
        if pr["status"] == "changed" and out_dir:
            for r in regions:
                pb.draw_rect(r, color=(1, 0, 0), width=2)
            for k in t_rem:
                pb.draw_rect(wpa[k], color=(0, 0.3, 1), width=1)
            png = os.path.join(out_dir, re.sub(r'[\\/:*?"<>|]', "_", key) + ("_p%d" % (i + 1) if b.page_count > 1 else "") + "_diff.png")
            pb.get_pixmap(dpi=dpi).save(png)
            pr["png"] = png
        rep["pages"].append(pr)
    statuses = {p["status"] for p in rep["pages"]}
    rep["status"] = "same" if statuses == {"same"} else "changed"
    return rep

result = []
for key, old, new in args["pairs"]:
    try:
        result.append(compare(old, new, key))
    except Exception as e:
        result.append({"key": key, "old": old, "new": new, "status": "error", "error": str(e)})
print(json.dumps(result, ensure_ascii=False))
`;
//# sourceMappingURL=pdfCompare.py.js.map
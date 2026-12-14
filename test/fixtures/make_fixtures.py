# 產生 test_file_tools.mjs 用的小型 DXF 樣本（需要 ezdxf）。產出的 .dxf 已放進 repo，平常不用重跑。
import ezdxf, os
here = os.path.dirname(os.path.abspath(__file__))
doc = ezdxf.new("R2010", setup=True)
doc.header["$INSUNITS"] = 4
msp = doc.modelspace()
for name in ("A-WALL", "A-ROOM", "A-DIM", "A-DOOR"):
    doc.layers.add(name)
msp.add_line((0, 0), (3000, 0), dxfattribs={"layer": "A-WALL"})
msp.add_line((0, 0), (0, 4000), dxfattribs={"layer": "A-WALL"})
msp.add_lwpolyline([(0, 0), (5000, 0), (5000, 4000), (0, 4000)], close=True, dxfattribs={"layer": "A-ROOM"})
# 半圓弧邊：(0,0)->(2000,0) 凸度 1 ＝ 半徑 1000 的半圓
msp.add_lwpolyline([(0, 0, 0, 0, 1), (2000, 0, 0, 0, 0)], format="xyseb", close=True, dxfattribs={"layer": "A-ROOM"})
blk = doc.blocks.new("D-90")
blk.add_line((0, 0), (900, 0))
blk.add_attdef("TYPE", (0, 0))
for i, t in enumerate(["D1", "D1", "D2"]):
    ins = msp.add_blockref("D-90", (i * 2000, 0), dxfattribs={"layer": "A-DOOR"})
    ins.add_attrib("TYPE", t, (i * 2000, 0))
d1 = msp.add_linear_dim(base=(0, -500), p1=(0, 0), p2=(3000, 0), dxfattribs={"layer": "A-DIM"}); d1.render()
d2 = msp.add_linear_dim(base=(0, -800), p1=(0, 0), p2=(3000, 0), text="3200", dxfattribs={"layer": "A-DIM"}); d2.render()
d3 = msp.add_linear_dim(base=(0, -1100), p1=(0, 0), p2=(3000, 0), text="300", dxfattribs={"layer": "A-DIM"}); d3.render()
d4 = msp.add_linear_dim(base=(0, -1400), p1=(0, 0), p2=(3000, 0), text="<> (淨寬)", dxfattribs={"layer": "A-DIM"}); d4.render()
msp.add_text("客廳 LIVING", dxfattribs={"layer": "A-ROOM", "insert": (1000, 1000)})
doc.saveas(os.path.join(here, "sample.dxf"))
print("ok")

# 兩版出圖 PDF（需要 PyMuPDF）：A101 有改（線移動、文字改、日期不同），A102 只有日期不同，A103 只在新版
import fitz
def sheet(path, num, moved, note, date):
    d = fitz.open(); p = d.new_page(width=842, height=595)
    p.draw_rect(fitz.Rect(20, 20, 822, 575), width=1)
    p.draw_line((100, 100), (400 + (50 if moved else 0), 100), width=0.5)
    p.insert_text((600, 560), num, fontsize=12)
    p.insert_text((600, 545), date, fontsize=8)
    p.insert_text((100, 300), note, fontsize=10)
    d.save(path)
for v, date in (("v1", "2026/12/01"), ("v2", "2026/12/14")):
    os.makedirs(os.path.join(here, "pdf", v), exist_ok=True)
    sheet(os.path.join(here, "pdf", v, "A101_PLAN.pdf"), "A101", v == "v2", "NOTE-A" if v == "v1" else "NOTE-B", date)
    sheet(os.path.join(here, "pdf", v, "A102_SECTION.pdf"), "A102", False, "SAME", date)
os.rename(os.path.join(here, "pdf", "v2", "A101_PLAN.pdf"), os.path.join(here, "pdf", "v2", "A101_PLAN-REV.pdf"))
sheet(os.path.join(here, "pdf", "v2", "A103_DETAIL.pdf"), "A103", False, "NEW", "2026/12/14")
print("pdf ok")

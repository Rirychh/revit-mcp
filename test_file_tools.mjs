/**
 * 不需要 Revit 的檔案工具回歸測試（固定樣本 → 固定答案；改規則後跑這支，全部通過才用）。
 *   node test_file_tools.mjs
 * 樣本在 test/fixtures（由 make_fixtures.py 產生，已放進 repo）。
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtempSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

process.env.REVIT_MCP_MODE = "full";
process.env.REVIT_MCP_TOOLSETS = "all";
const { createServer } = await import("./dist/server.js");
const server = createServer();
const [a, b] = InMemoryTransport.createLinkedPair();
await server.connect(a);
const client = new Client({ name: "test", version: "1" });
await client.connect(b);

const F = (p) => join(process.cwd(), "test", "fixtures", p);
const call = async (name, args) => {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content.map((c) => c.text).join("");
  if (r.isError || text.startsWith("Error:")) throw new Error(text);
  return JSON.parse(text);
};
let pass = 0, fail = 0;
const check = (label, cond, got) => { if (cond) { pass++; console.log(`  PASS  ${label}`); } else { fail++; console.log(`  FAIL  ${label}  → ${JSON.stringify(got)}`); } };
const near = (x, y, tol = 1e-3) => Math.abs(x - y) <= tol;

// ── IFC ──
{
  const s = await call("revit_ifc_query", { path: F("sample.ifc"), mode: "summary" });
  check("IFC 結構與單位", s.schema === "IFC2X3" && s.lengthUnit === "millimetre", s);
  check("IFC 元件數（2 牆 1 門）", s.elements === 3, s.byType);
  const e = await call("revit_ifc_query", { path: F("sample.ifc"), mode: "elements", types: ["WallStandardCase"], fields: ["FireRating", "Material"] });
  const w1 = e.elements.find((x) => x.tag === "W1");
  check("\\X2\\ 中文解碼", w1?.name === "外牆 RC200", w1);
  check("屬性值中文", w1?.FireRating === "1小時", w1);
  check("類型屬性帶到元件", w1?.Material === "RC" && w1?.typeName === "RC200", w1);
  const w2 = e.elements.find((x) => x.tag === "W2");
  check("字串內的分號與 '' 不切斷實體", w2?.name === "Wall; with semicolon ' quote", w2);
  const sum = await call("revit_ifc_query", { path: F("sample.ifc"), mode: "sum", types: ["IfcWallStandardCase"], sumKey: "NetSideArea", groupBy: "storey" });
  check("數量依樓層加總", sum.total === 20 && sum.groups.find((g) => g.group === "1F")?.total === 12.5, sum.groups);
  const wh = await call("revit_ifc_query", { path: F("sample.ifc"), mode: "elements", where: [{ key: "IsExternal", op: "=", value: true }] });
  check("where 條件", wh.matched === 1 && wh.elements[0].tag === "W1", wh);
}

// ── DXF ──
{
  const s = await call("revit_cad_takeoff", { path: F("sample.dxf"), mode: "summary" });
  check("DXF 單位 mm", s.units === "mm", s.units);
  const m = await call("revit_cad_takeoff", { path: F("sample.dxf"), mode: "measure", layers: ["A-WALL", "A-ROOM"] });
  const wall = m.layers.find((l) => l.layer === "A-WALL"), room = m.layers.find((l) => l.layer === "A-ROOM");
  check("牆線總長 7000", near(wall?.length, 7000), wall);
  // 矩形 20,000,000 ＋ 半徑 1000 半圓 π×1000²/2
  check("封閉面積含凸度弧", near(room?.closedArea, 20_000_000 + Math.PI * 1e6 / 2, 0.01), room);
  check("凸度弧長", near(room?.length, 18000 + 2000 + Math.PI * 1000, 0.01), room);
  const bl = await call("revit_cad_takeoff", { path: F("sample.dxf"), mode: "blocks", attrTag: "TYPE" });
  const d1 = bl.rows.find((r) => r.key === "D-90 [TYPE=D1]");
  check("圖塊依屬性分組", d1?.count === 2 && bl.totalInserts === 3, bl.rows);
  const dm = await call("revit_cad_takeoff", { path: F("sample.dxf"), mode: "dimensions" });
  check("假尺寸：抓到 3200，<> 與 300（cm 換算）不算", dm.dimensions === 4 && dm.overridden === 1 && dm.items[0].shownValue === 3200, dm);
  const tx = await call("revit_cad_takeoff", { path: F("sample.dxf"), mode: "text", query: "客廳" });
  check("中文文字搜尋", tx.matched === 1, tx);
}

// ── PDF 比對 ──
{
  const out = mkdtempSync(join(tmpdir(), "cmp-test-"));
  const r = await call("revit_compare_sheet_pdfs", { oldPath: F("pdf/v1"), newPath: F("pdf/v2"), outFolder: out });
  check("向量比對可用", r.method === "vector", r.method + " " + (r.note ?? ""));
  check("A101 有變動（圖名改了也用圖號配對）", r.changed.some((x) => x.key === "A101"), r.changed);
  check("A102 只有日期不同 → 沒變動", r.same.includes("A102"), r);
  check("A103 新增", r.addedSheets.includes("A103_DETAIL.pdf"), r.addedSheets);
  const a101 = r.changed.find((x) => x.key === "A101")?.pages?.[0];
  check("回報改掉的文字", a101?.textAdded?.includes("NOTE-B") && a101?.textRemoved?.includes("NOTE-A"), a101);
  check("輸出標註 PNG", Boolean(a101?.png) && existsSync(a101.png), a101?.png);
  const h = await call("revit_compare_sheet_pdfs", { oldPath: F("pdf/v1"), newPath: F("pdf/v2"), method: "hash" });
  check("雜湊退路：A101 有變動", h.method === "hash" && h.changed.some((x) => x.key === "A101"), h);
}

// ── DWG 轉 DXF（sample.dwg 由 sample.dxf 經 LibreDWG dxf2dwg 產生）──
{
  const out = mkdtempSync(join(tmpdir(), "dwg-test-"));
  const pv = await call("revit_dwg_to_dxf", { path: F("sample.dwg"), outFolder: out });
  check("DWG 轉檔預覽不寫檔", pv.preview === true && !existsSync(join(out, "sample.dxf")), pv);
  if (!pv.converter) {
    console.log("  SKIP  這台電腦沒有 DWG 轉檔程式（scripts/install-libredwg.ps1），略過實際轉檔測試");
  } else {
    const r = await call("revit_dwg_to_dxf", { path: F("sample.dwg"), outFolder: out, apply: true });
    check("DWG 轉檔成功", r.converted === 1 && existsSync(join(out, "sample.dxf")), r);
    const again = await call("revit_dwg_to_dxf", { path: F("sample.dwg"), outFolder: out, apply: true });
    check("已有 DXF 預設略過", again.skipped === 1, again);
    const m = await call("revit_cad_takeoff", { path: F("sample.dwg"), mode: "measure", layers: ["A-*"] });
    const room = m.layers.find((l) => l.layer === "A-ROOM");
    check("直接給 DWG 算量＝DXF 原值", near(room?.length, 18000 + 2000 + Math.PI * 1000, 0.01) && near(room?.closedArea, 20_000_000 + Math.PI * 1e6 / 2, 0.01), room);
  }
}

// ── Rhino：DXF → 3dm → 算量 → 3dm → DXF，數值不變 ──
{
  const out = mkdtempSync(join(tmpdir(), "rh-test-"));
  const pv = await call("revit_rhino_convert", { path: F("sample.dxf"), outFolder: out });
  check("Rhino 轉檔預覽不寫檔", pv.preview === true && !existsSync(join(out, "sample.3dm")), pv);
  const c = await call("revit_rhino_convert", { path: F("sample.dxf"), outFolder: out, apply: true });
  check("DXF → 3dm（圖塊保留）", c.status === "converted" && c.blockRefs === 3 && c.blocks === 1, c);
  const m = await call("revit_rhino_takeoff", { path: join(out, "sample.3dm"), mode: "measure" });
  const room = m.layers.find((l) => l.layer === "A-ROOM"), wall = m.layers.find((l) => l.layer === "A-WALL");
  check("3dm 弧段精確（長度、面積與 DXF 相同）", near(room?.length, 18000 + 2000 + Math.PI * 1000, 0.01) && near(room?.closedArea, 20_000_000 + Math.PI * 1e6 / 2, 0.01) && m.approxCurves === 0, room);
  check("3dm 單位與牆長", m.units === "Millimeters" && near(wall?.length, 7000), m.units);
  const b = await call("revit_rhino_takeoff", { path: join(out, "sample.3dm"), mode: "blocks" });
  check("3dm 圖塊數", b.rows.find((r) => r.key === "D-90")?.count === 3, b.rows);
  const back = join(out, "back"), d = await call("revit_rhino_convert", { path: join(out, "sample.3dm"), outFolder: back, apply: true });
  check("3dm → DXF", d.status === "converted" && d.approx === 0, d);
  const m2 = await call("revit_cad_takeoff", { path: join(back, "sample.dxf"), mode: "measure", layers: ["A-*"] });
  const room2 = m2.layers.find((l) => l.layer === "A-ROOM");
  check("來回轉換後數值不變", near(room2?.length, room?.length, 0.001) && near(room2?.closedArea, room?.closedArea, 0.01), room2);
  const t = await call("revit_cad_takeoff", { path: join(back, "sample.dxf"), mode: "text", query: "客廳" });
  check("中文文字經 3dm 來回後仍可搜尋（Big5）", t.matched === 1, t);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

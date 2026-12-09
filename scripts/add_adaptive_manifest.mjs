// 把自適應元件三支工具加進兩份 tools-manifest.json（已存在就略過）
import fs from "node:fs";
const files = [
  "C:/Users/Administrator/revit-mcp/tools-manifest.json",
  "C:/Users/Administrator/revit-mcp-addin-src/tools-manifest.json",
];
const pt = { type: "array", items: { type: "number" } };
const entries = [
  { name: "revit_build_adaptive_family", method: "POST", route: "/families/adaptive/build",
    summary: "用自適應樣板建族群：N 點分 rows 列、每列連 spline／polyline，Loft 成曲面／實體或單列 Cap 成面板；存 .rfa、可載入並放一個實例。apply=false 只試做。",
    readOnly: false, destructive: false, notes: "扭轉緞帶、帶狀量體、四點帷幕面板；點來源可用 revit_element_edges。",
    input_schema: { type: "object", properties: { name: { type: "string" }, folder: { type: "string" }, pointsMm: { type: "array", items: pt }, rows: { type: "integer" }, closedRows: { type: "boolean" }, curve: { type: "string" }, form: { type: "string" }, material: { type: "string" }, template: { type: "string" }, loadIntoProject: { type: "boolean" }, place: { type: "boolean" }, apply: { type: "boolean" } }, required: ["name", "pointsMm"] } },
  { name: "revit_place_adaptive_components", method: "POST", route: "/families/adaptive/place",
    summary: "依點座標放自適應實例（點數與順序要跟族群一致），可設實例參數；整批一個交易，有失敗就全部回滾。apply=false 只試做。",
    readOnly: false, destructive: false, notes: "",
    input_schema: { type: "object", properties: { familyName: { type: "string" }, typeName: { type: "string" }, instances: { type: "array" }, apply: { type: "boolean" } }, required: ["familyName", "instances"] } },
  { name: "revit_adaptive_points", method: "POST", route: "/families/adaptive/points",
    summary: "讀自適應實例的放置點座標（mm，依點編號）。唯讀。",
    readOnly: true, destructive: false, notes: "",
    input_schema: { type: "object", properties: { elementId: { type: "integer" }, elementIds: { type: "array", items: { type: "integer" } } } } },
].map(e => ({ name: e.name, method: e.method, route: e.route, summary: e.summary, readOnly: e.readOnly, destructive: e.destructive,
  exposedTo: ["panel", "mcp"], pathParams: [], tsTool: e.name, tsCoverage: "covered", notes: e.notes, input_schema: e.input_schema }));

for (const f of files) {
  const raw = fs.readFileSync(f, "utf8").replace(/^\uFEFF/, "");
  const j = JSON.parse(raw);
  const arr = j.tools;
  let at = arr.findIndex(t => t.name === "revit_set_sweep_profile");
  if (at < 0) at = arr.length - 1;
  let added = 0;
  for (const e of entries) {
    if (arr.some(t => t.name === e.name)) continue;
    arr.splice(++at, 0, e); added++;
  }
  fs.writeFileSync(f, JSON.stringify(j, null, 2) + "\n", "utf8");
  console.log(f, "added", added, "total", arr.length);
}

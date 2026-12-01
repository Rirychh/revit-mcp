// 精簡模式實測（不設 REVIT_MCP_MODE，靠 rules.json）：搜尋命中率＋真實 Revit 唯讀／預檢呼叫。結果寫 test_meta_search_out.txt（UTF-8）
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const env = { ...process.env, REVIT_MCP_AUDIT: "off", REVIT_MCP_NO_UPDATE: "1" }; delete env.REVIT_MCP_MODE;
const c = new Client({ name: "t", version: "1" });
await c.connect(new StdioClientTransport({ command: process.execPath, args: [join(here, "dist", "index.js")], env, stderr: "pipe" }));
const out = [];
const log = (s) => out.push(s);
const { tools } = await c.listTools();
log(`tools=${tools.length} chars=${JSON.stringify(tools).length}`);
const call = async (name, args) => { const r = await c.callTool({ name, arguments: args }); return { err: !!r.isError, text: r.content.map(x => x.text ?? "").join("\n") }; };
// [使用者可能的說法, 期望工具]
const cases = [
  ["wall", "revit_create_walls"], ["牆", "revit_create_walls"], ["door window", "revit_place_doors_windows"], ["門窗", "revit_place_doors_windows"],
  ["sheet", "revit_create_sheet"], ["圖紙", "revit_create_sheet"], ["tag room", "revit_tag_rooms"], ["房間 標籤", "revit_tag_rooms"],
  ["dimension", "revit_create_dimension"], ["尺寸", "revit_create_dimension"], ["schedule", "revit_create_schedule"], ["明細表", "revit_create_schedule"],
  ["export pdf", "revit_export_sheets_pdf"], ["匯出 PDF", "revit_export_sheets_pdf"], ["warnings", "revit_list_warnings"], ["警告", "revit_list_warnings"],
  ["purge", "revit_purge_all"], ["清除", "revit_purge_all"], ["clash", "revit_check_clashes"], ["碰撞", "revit_check_clashes"],
  ["section box", "revit_set_section_box"], ["剖面框", "revit_set_section_box"], ["view template", "revit_apply_view_template"], ["視圖樣板", "revit_apply_view_template"], ["匯出明細表", "revit_export_schedule"], ["建立樓梯", "revit_create_stairs"],
  ["rooms", "revit_list_rooms"], ["房間", "revit_list_rooms"], ["parameter", "revit_batch_set_parameters"], ["參數", "revit_batch_set_parameters"],
  ["text note", "revit_add_text_notes"], ["文字", "revit_add_text_notes"], ["sync central", "revit_sync_with_central"], ["同步", "revit_sync_with_central"],
  ["floor", "revit_create_floors"], ["樓板", "revit_create_floors"], ["material", "revit_materials"], ["材料", "revit_materials"],
];
let hit1 = 0, hit5 = 0;
for (const [q, want] of cases) {
  const r = await call("revit_find_tools", { query: q, limit: 15 });
  const names = [...r.text.matchAll(/^- (revit_[a-z0-9_]+)/gm)].map(m => m[1]);
  const rank = names.indexOf(want) + 1;
  if (rank === 1) hit1++; if (rank >= 1 && rank <= 5) hit5++;
  log(`${rank >= 1 && rank <= 5 ? "✔" : "✘"} 「${q}」→ ${want} 排第 ${rank || "（沒找到）"}；前三：${names.slice(0, 3).join(", ") || "無"}`);
}
log(`\n命中第一 ${hit1}/${cases.length}，前五 ${hit5}/${cases.length}\n`);
for (const [n, a] of [["revit_call_read", { name: "revit_list_warnings", args: { limit: 3 } }], ["revit_call_read", { name: "revit_list_rooms", args: { limit: 3 } }],
  ["revit_call_tool", { name: "revit_create_floors", args: { apply: false } }]]) {
  const t0 = Date.now(); const r = await call(n, a);
  log(`=== ${n} ${JSON.stringify(a)} ${Date.now() - t0}ms isError=${r.err}\n${r.text.slice(0, 700)}\n`);
}
await c.close();
writeFileSync(join(here, "test_meta_search_out.txt"), out.join("\n"), "utf8");

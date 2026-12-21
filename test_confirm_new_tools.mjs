// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT

/**
 * 確認門檻（confirmGuard）對 feat/adaptive 帶進來的新工具的回歸測試：
 *   revit_build_sheet_set、revit_align_viewports、revit_export_sheet_set、revit_qc_report、
 *   revit_resolve_warnings（unplaced-rooms）、revit_family_constraints、
 *   revit_place_adaptive、revit_edit_adaptive_points
 *
 * 不需要真的 Revit：假 add-in HTTP server 依路由回預檢結果，走真實的 stdio MCP。
 *
 *   node test_confirm_new_tools.mjs
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const PORT = 49611;
const appData = fs.mkdtempSync(path.join(os.tmpdir(), "revit-mcp-confirm-"));
const cfgDir = path.join(appData, "revit-mcp");
fs.mkdirSync(cfgDir, { recursive: true });
const token = crypto.randomBytes(32).toString("hex");
fs.writeFileSync(path.join(cfgDir, `port-${PORT}.token`), token, "utf8");

// 預檢回應：照各 handler 的實際欄位
const preview = (url, body) => {
  switch (url) {
    case "/sheets/build-set": return { applied: false, toCreate: body.sheets?.[0]?.number === "BIG" ? 40 : 2, toUpdate: body.sheets?.[0]?.number === "BIG" ? 20 : 1, plan: [] };
    case "/sheets/align-viewports": return { applied: false, reference: body.referenceSheet, match: "viewType", toMove: body.sheetNumbers.length, moves: [], skipped: [] };
    case "/sheets/export-set": return { applied: false, sheetCount: body.select?.numbers?.length ?? 3, files: [] };
    case "/adaptive/place": return { applied: false, toPlace: body.instances?.length ?? 120, batches: 1, skipped: [] };
    case "/adaptive/edit-points": return { applied: false, toEdit: body.instanceIds.length, changes: [], skipped: [] };
    case "/warnings/resolve": return { applied: false, plannedCount: 2, summary: [{ kind: "unplaced-rooms", count: 2 }],
      actions: [{ Kind: "unplaced-rooms", ElementId: 11, Action: "delete", Detail: "101 A（未放置）" },
                { Kind: "unplaced-rooms", ElementId: 12, Action: "delete", Detail: "102 B（未放置）" }], skippedCount: 0, skipped: [], failed: [] };
    case "/families/constraints": return { applied: false, profileEdges: 4, types: ["A"], flexTest: true };
    default: return { applied: false };
  }
};

const received = [];
const srv = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const send = (status, obj) => { res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }); res.end(JSON.stringify(obj)); };
    if (req.headers["x-revit-mcp-token"] !== token) return send(401, { success: false, error: "Unauthorized" });
    const url = req.url.split("?")[0];
    if (url === "/ping") return send(200, { success: true, data: { server: "revit-mcp-addin", port: PORT, pid: 1 } });
    if (url === "/info") return send(200, { success: true, data: {
      server: "revit-mcp-addin", port: PORT, pid: 1, revitVersion: "2024", revitBuild: "x", username: "t",
      activeDocument: "Tower.rvt", activeDocumentPath: "C:\\Tower.rvt", activeView: "1F", documents: ["C:\\Tower.rvt"] } });
    const body = raw ? JSON.parse(raw) : {};
    received.push({ method: req.method, url, body });
    if (url === "/qc/report") return send(200, { success: true, data: { total: 999, groups: [] } });
    if (body.apply !== true) return send(200, { success: true, data: preview(url, body) });
    return send(200, { success: true, data: { applied: true, ok: 1 } });
  });
});
await new Promise((r) => srv.listen(PORT, "127.0.0.1", r));

const t = new StdioClientTransport({
  command: process.execPath, args: ["dist/index.js"], stderr: "ignore",
  env: { ...process.env, LOCALAPPDATA: appData, REVIT_PORT_RANGE_START: String(PORT), REVIT_PORT_RANGE_COUNT: "1" },
});
const c = new Client({ name: "test-confirm", version: "1" });
await c.connect(t);

let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { ok ? pass++ : fail++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `\n        ${detail}`}`); };
const textOf = (r) => (r.content ?? []).map((x) => x.text).join("\n");
const codeIn = (r) => textOf(r).match(/confirm:"([0-9a-f]{8})"/)?.[1];
const applied = () => received.filter((x) => x.body.apply === true);

const tools = new Map((await c.listTools()).tools.map((x) => [x.name, x]));
const WRITE = ["revit_build_sheet_set", "revit_align_viewports", "revit_export_sheet_set", "revit_resolve_warnings",
  "revit_family_constraints", "revit_place_adaptive", "revit_edit_adaptive_points"];
for (const n of WRITE) {
  const p = tools.get(n)?.inputSchema?.properties ?? {};
  check(`${n}：有 confirm 與 document 參數`, Boolean(p.confirm && p.document), Object.keys(p).join(","));
}
check("revit_qc_report 唯讀：不加 confirm", tools.has("revit_qc_report") && !tools.get("revit_qc_report").inputSchema.properties?.confirm);

/** 預檢 → 需要確認碼 → 不帶碼 apply 被擋 → 帶碼 apply 放行。 */
async function gated(label, name, args, expectWhy) {
  received.length = 0;
  const pre = await c.callTool({ name, arguments: { ...args, apply: false } });
  const code = codeIn(pre);
  check(`${label}：預檢附確認碼`, Boolean(code) && textOf(pre).includes(expectWhy), textOf(pre).slice(-300));
  const held = await c.callTool({ name, arguments: { ...args, apply: true } });
  check(`${label}：沒帶碼的 apply 被擋，模型沒送寫入`, applied().length === 0 && textOf(held).includes("需要使用者確認"), textOf(held).slice(-200));
  const wrong = await c.callTool({ name, arguments: { ...args, apply: true, confirm: "zzzzzz" } });
  check(`${label}：碼不對也擋`, applied().length === 0 && textOf(wrong).includes("對不上"), textOf(wrong).slice(-200));
  await c.callTool({ name, arguments: { ...args, apply: true, confirm: code } });
  check(`${label}：帶對的碼才送 apply=true`, applied().length === 1, JSON.stringify(applied()));
}

/** 小量：預檢不附碼，apply 直接送出。 */
async function passes(label, name, args) {
  received.length = 0;
  const pre = await c.callTool({ name, arguments: { ...args, apply: false } });
  check(`${label}：小量預檢不要確認碼`, !codeIn(pre), textOf(pre).slice(-200));
  await c.callTool({ name, arguments: { ...args, apply: true } });
  check(`${label}：小量 apply 直接送出`, applied().length === 1, JSON.stringify(received));
}

await gated("build_sheet_set 60 張（toCreate+toUpdate）", "revit_build_sheet_set", { sheets: [{ number: "BIG", name: "x" }] }, "影響約 60 個元件");
await passes("build_sheet_set 3 張", "revit_build_sheet_set", { sheets: [{ number: "A1", name: "x" }] });
await gated("align_viewports 60 張", "revit_align_viewports",
  { referenceSheet: "A1", sheetNumbers: Array.from({ length: 60 }, (_, i) => `A${i + 2}`) }, "影響約 60 個元件");
await gated("place_adaptive 120 個（toPlace）", "revit_place_adaptive", { type: "Panel", csvPath: "C:\\x.csv" }, "影響約 120 個元件");
await passes("place_adaptive 2 個", "revit_place_adaptive",
  { type: "Panel", instances: [{ pointsMm: [[0, 0, 0]] }, { pointsMm: [[1, 0, 0]] }] });
await gated("edit_adaptive_points 60 個（instanceIds）", "revit_edit_adaptive_points",
  { instanceIds: Array.from({ length: 60 }, (_, i) => i + 1), moves: [{ index: 0, dzMm: 10 }] }, "影響約 60 個元件");
await gated("resolve_warnings unplaced-rooms 刪 2 間", "revit_resolve_warnings", { kinds: ["unplaced-rooms"] }, "會刪除 2 個元件");
// export_sheet_set 會覆蓋同名檔，manifest 標 destructive：張數少也要確認碼
await gated("export_sheet_set 3 張（破壞性）", "revit_export_sheet_set", { select: { numbers: ["A1", "A2", "A3"] }, root: "C:\\out" }, "破壞性工具");
// 實測抓到：60 張匯出沒被擋（sheetCount 沒被算進影響數量）
await gated("export_sheet_set 60 張（sheetCount）", "revit_export_sheet_set",
  { select: { numbers: Array.from({ length: 60 }, (_, i) => `G${i + 1}`) }, root: "C:\\out" }, "影響約 60 個元件");
await passes("family_constraints", "revit_family_constraints", { name: "P1" });

received.length = 0;
const qc = await c.callTool({ name: "revit_qc_report", arguments: {} });
check("qc_report 唯讀：total=999 也不擋", received.length === 1 && !textOf(qc).includes("需要使用者確認"), textOf(qc).slice(-200));

await c.close();
srv.close();
fs.rmSync(appData, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

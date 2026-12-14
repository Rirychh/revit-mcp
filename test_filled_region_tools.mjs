// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT

/**
 * revit_get_filled_region_boundaries／revit_edit_filled_region_boundary 的 MCP 層測試：
 * 參數形狀、送到 add-in 的路由與內容、預檢不寫入、確認門檻不擋小量修改。
 * 不需要真的 Revit：假 add-in HTTP server 回各路由的預檢結果，走真實的 stdio MCP。
 *
 *   node test_filled_region_tools.mjs
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const PORT = 49613;
const appData = fs.mkdtempSync(path.join(os.tmpdir(), "revit-mcp-fr-"));
const cfgDir = path.join(appData, "revit-mcp");
fs.mkdirSync(cfgDir, { recursive: true });
const token = crypto.randomBytes(32).toString("hex");
fs.writeFileSync(path.join(cfgDir, `port-${PORT}.token`), token, "utf8");

const received = [];
const srv = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const send = (status, obj) => { res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }); res.end(JSON.stringify(obj)); };
    if (req.headers["x-revit-mcp-token"] !== token) return send(401, { success: false, error: "Unauthorized" });
    const [url, query = ""] = req.url.split("?");
    if (url === "/ping") return send(200, { success: true, data: { server: "revit-mcp-addin", port: PORT, pid: 1 } });
    if (url === "/info") return send(200, { success: true, data: {
      server: "revit-mcp-addin", port: PORT, pid: 1, revitVersion: "2025", revitBuild: "x", username: "t",
      activeDocument: "Ballpark.rvt", activeDocumentPath: "C:\\Ballpark.rvt", activeView: "1FL", documents: ["C:\\Ballpark.rvt"] } });
    const body = raw ? JSON.parse(raw) : {};
    received.push({ method: req.method, url, query: Object.fromEntries(new URLSearchParams(query)), body });
    if (url === "/filled-regions/boundary") return send(200, { success: true, data: { count: 1, regions: [{ id: 6841672, loops: [] }] } });
    if (url === "/filled-regions/edit-boundary") {
      if (body.apply !== true) return send(200, { success: true, data: { preflight: true, plan: { strategy: "sketch", keepsElementId: true }, validatedByRevit: true, blocked: [] } });
      return send(200, { success: true, data: { applied: true, strategy: "sketch", elementId: body.elementId, keptElementId: true } });
    }
    if (url === "/annotations/draw-order") {
      if (body.apply !== true) return send(200, { success: true, data: { preflight: true, count: body.elementIds.length, before: [{ id: body.elementIds[0], fromTop: 5, of: 9 }], after: [{ id: body.elementIds[0], fromTop: 0, of: 9 }], skipped: [] } });
      return send(200, { success: true, data: { applied: true, count: body.elementIds.length, elementIds: body.elementIds } });
    }
    if (url === "/selection") return send(200, { success: true, data: { selected: body.elementIds.length, zoomed: true, activeView: "出圖 1FL" } });
    return send(404, { success: false, error: "no route " + url });
  });
});
await new Promise((r) => srv.listen(PORT, "127.0.0.1", r));

const t = new StdioClientTransport({
  command: process.execPath, args: ["dist/index.js"], stderr: "ignore",
  env: { ...process.env, LOCALAPPDATA: appData, REVIT_MCP_MODE: "full", REVIT_PORT_RANGE_START: String(PORT), REVIT_PORT_RANGE_COUNT: "1" },
});
const c = new Client({ name: "test-filled-region", version: "1" });
await c.connect(t);

let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { ok ? pass++ : fail++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `\n        ${detail}`}`); };
const textOf = (r) => (r.content ?? []).map((x) => x.text).join("\n");
const last = () => received[received.length - 1];

const tools = new Map((await c.listTools()).tools.map((x) => [x.name, x]));
const get = tools.get("revit_get_filled_region_boundaries");
const edit = tools.get("revit_edit_filled_region_boundary");
check("兩支工具都有註冊", Boolean(get && edit));
check("讀取工具標成唯讀、沒有 confirm", get?.annotations?.readOnlyHint === true && !get?.inputSchema?.properties?.confirm);
const ep = edit?.inputSchema?.properties ?? {};
check("編輯工具有 elementId／loops／replaceLoops／strategy／apply／document／confirm",
  ["elementId", "loops", "replaceLoops", "strategy", "apply", "document", "confirm"].every((k) => k in ep), Object.keys(ep).join(","));
check("編輯工具說明有寫 id 會變", /id 會變/.test(edit?.description ?? ""));

// 讀取：ids 轉成逗號字串放 query，document 一起帶
received.length = 0;
await c.callTool({ name: "revit_get_filled_region_boundaries", arguments: { document: "Ballpark", ids: [6841672, 5], maxSegMm: 500 } });
check("讀取打 GET /filled-regions/boundary、ids 逗號分隔",
  last()?.method === "GET" && last()?.url === "/filled-regions/boundary" && last()?.query.ids === "6841672,5" && last()?.query.maxSegMm === "500" && last()?.query.document === "Ballpark",
  JSON.stringify(last()));
received.length = 0;
const none = await c.callTool({ name: "revit_get_filled_region_boundaries", arguments: {} });
check("讀取沒給 ids／viewId 時不送請求", received.length === 0 && textOf(none).includes("ids 或 viewId"), textOf(none));

// 編輯：參數檢查
const loop = [[0, 0], [10000, 0], [10000, 8000, 12000, 4000], [0, 8000]];
received.length = 0;
const neither = await c.callTool({ name: "revit_edit_filled_region_boundary", arguments: { elementId: 6841672 } });
check("沒給 loops／replaceLoops 時不送請求", received.length === 0 && textOf(neither).includes("loops 或 replaceLoops"), textOf(neither));
const both = await c.callTool({ name: "revit_edit_filled_region_boundary", arguments: { elementId: 6841672, loops: [loop], replaceLoops: [{ index: 0, loop }] } });
check("loops 和 replaceLoops 同時給時不送請求", received.length === 0 && textOf(both).includes("擇一"), textOf(both));
const badVtx = await c.callTool({ name: "revit_edit_filled_region_boundary", arguments: { elementId: 6841672, loops: [[[0, 0, 1], [1, 1], [2, 0]]] } });
check("頂點不是 [x,y] 或 [x,y,mx,my] 時被擋", received.length === 0 && (badVtx.isError || /頂點|vertex|Invalid/i.test(textOf(badVtx))), textOf(badVtx).slice(0, 200));

// 預檢：送 apply=false、預設 strategy=auto，弧線頂點原樣轉交
received.length = 0;
const pre = await c.callTool({ name: "revit_edit_filled_region_boundary", arguments: { document: "Ballpark", elementId: 6841672, replaceLoops: [{ index: 0, loop }] } });
check("預檢打 POST /filled-regions/edit-boundary、apply=false、strategy=auto",
  last()?.method === "POST" && last()?.url === "/filled-regions/edit-boundary" && last()?.body.apply === false && last()?.body.strategy === "auto",
  JSON.stringify(last()));
check("預檢轉交弧線頂點 [x,y,mx,my]", JSON.stringify(last()?.body.replaceLoops?.[0]?.loop?.[2]) === "[10000,8000,12000,4000]", JSON.stringify(last()?.body));
check("預檢小量修改不要確認碼", !/confirm:"[0-9a-f]{6}"/.test(textOf(pre)), textOf(pre).slice(-200));

// 執行：小量、非破壞性 → 確認門檻不擋
received.length = 0;
const run = await c.callTool({ name: "revit_edit_filled_region_boundary", arguments: { document: "Ballpark", elementId: 6841672, replaceLoops: [{ index: 0, loop }], apply: true } });
check("apply=true 直接送出一次寫入", received.filter((x) => x.body.apply === true).length === 1 && textOf(run).includes("keptElementId"), textOf(run).slice(-300));

// 繪製順序
const dro = tools.get("revit_set_draw_order");
check("revit_set_draw_order 有註冊、有 viewId／elementIds／action／apply／confirm",
  ["viewId", "elementIds", "action", "apply", "confirm"].every((k) => k in (dro?.inputSchema?.properties ?? {})), Object.keys(dro?.inputSchema?.properties ?? {}).join(","));
received.length = 0;
const badAct = await c.callTool({ name: "revit_set_draw_order", arguments: { viewId: 5830102, elementIds: [6850980], action: "top" } });
check("action 不在清單時被擋、不送請求", received.length === 0 && (badAct.isError || /Invalid|enum/i.test(textOf(badAct))), textOf(badAct).slice(0, 200));
const dpre = await c.callTool({ name: "revit_set_draw_order", arguments: { document: "Ballpark", viewId: 5830102, elementIds: [6850980], action: "bringToFront" } });
check("繪製順序預檢打 POST /annotations/draw-order、apply=false",
  last()?.url === "/annotations/draw-order" && last()?.body.apply === false && last()?.body.action === "bringToFront" && textOf(dpre).includes("fromTop"), JSON.stringify(last()));
received.length = 0;
await c.callTool({ name: "revit_set_draw_order", arguments: { document: "Ballpark", viewId: 5830102, elementIds: [6850980], action: "bringToFront", apply: true } });
check("繪製順序 apply=true 直接送出（單一元件不需確認碼）", received.filter((x) => x.body.apply === true).length === 1, JSON.stringify(received));

// 選取：viewId 原樣轉交
received.length = 0;
await c.callTool({ name: "revit_select_elements", arguments: { document: "Ballpark", elementIds: [6850980], zoom: true, viewId: 5830102 } });
check("revit_select_elements 轉交 viewId", last()?.url === "/selection" && last()?.body.viewId === 5830102 && last()?.body.zoom === true, JSON.stringify(last()));

await c.close();
srv.close();
fs.rmSync(appData, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

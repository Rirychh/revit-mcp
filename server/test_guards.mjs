// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT

/**
 * 逾時 header、早期建模工具的預檢、錯誤訊息、精簡模式、停用工具的回歸測試。
 *
 * 不需要真的 Revit：起一個假 add-in HTTP server（含 token 檔），LOCALAPPDATA 指到暫存資料夾，
 * 走真實的 stdio MCP。
 *
 *   node test_guards.mjs
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const PORT = 49600;
const appData = fs.mkdtempSync(path.join(os.tmpdir(), "revit-mcp-test-"));
const cfgDir = path.join(appData, "revit-mcp");
fs.mkdirSync(cfgDir, { recursive: true });
const token = crypto.randomBytes(32).toString("hex");
fs.writeFileSync(path.join(cfgDir, `port-${PORT}.token`), token, "utf8");

const received = [];
let oldAddin = false;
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
      activeDocument: "Tower.rvt", activeDocumentPath: "C:\\Tower.rvt", activeView: "1F", documents: ["C:\\Tower.rvt"],
      lastCrash: { kind: "midCall", when: "2026-12-15 09:00:00", pid: 42,
                   lastCall: "2026-12-15 08:59:58.120 START #7 http revit_export_views POST /export/views body(20)={}",
                   report: "C:\\journal\\crash-20261215-090000-pid42.txt" } } });
    const body = raw ? JSON.parse(raw) : {};
    received.push({ method: req.method, url, body, timeout: req.headers["x-revit-mcp-timeout-ms"],
                    client: req.headers["x-revit-mcp-client"], query: new URLSearchParams(req.url.split("?")[1] ?? "") });
    if (url === "/activity") return send(200, { success: true, data: { latestId: 9, count: 1, entries: [
      { id: 9, time: "2026-12-15 17:00:00", client: "grok 0.9", tool: "revit_create_walls", write: true, ok: true, error: null, ms: 820, args: "{\"apply\":true}" } ] } });
    if (url === "/preflight") {
      if (oldAddin) return send(200, { success: false, error: "Unknown route: POST /preflight" });
      return send(200, { success: true, data: { preflight: true, applied: false, request: body.body, counts: {}, checks: ["樓層「1F」存在。"] } });
    }
    if (url === "/elements/move") return send(500, { success: false, error: "Revit 已開始執行這個請求，但 17 秒內沒有完成，可能仍在進行。" });
    return send(200, { success: true, data: { id: 7, name: "X", familyName: "F", typeName: "T", levelName: "1F", created: 1, walls: [], ids: [], skipped: [] } });
  });
});
await new Promise((r) => srv.listen(PORT, "127.0.0.1", r));

async function connect(extraEnv = {}) {
  const t = new StdioClientTransport({
    command: process.execPath, args: ["dist/index.js"], stderr: "ignore",
    env: { ...process.env, LOCALAPPDATA: appData, REVIT_PORT_RANGE_START: String(PORT), REVIT_PORT_RANGE_COUNT: "1",
           REVIT_WRITE_TIMEOUT_MS: "20000", ...extraEnv },
  });
  const c = new Client({ name: "test", version: "1" });
  await c.connect(t);
  return c;
}
const textOf = (r) => (r.content ?? []).map((x) => x.text).join("\n");

let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { ok ? pass++ : fail++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `\n        ${detail}`}`); };

// ── 預設：全部工具 ──
let c = await connect();
let names = (await c.listTools()).tools.map((t) => t.name);
check("預設（full）載入全部工具", names.includes("revit_create_walls") && !names.includes("revit_find_tools") && names.length > 160, `count=${names.length}`);

received.length = 0;
let r = await c.callTool({ name: "revit_create_levels", arguments: { levels: [{ name: "2F", elevationMm: 3600 }] } });
let last = received.at(-1);
check("沒帶 apply：改打 /preflight，沒有打原路由", last?.url === "/preflight" && last.body.path === "/levels" && last.body.body.apply === false && !received.some((x) => x.url === "/levels"), JSON.stringify(last));
check("沒帶 apply：回應是預檢", textOf(r).includes("預檢") && textOf(r).includes("apply=true"), textOf(r).slice(0, 200));
check("帶逾時 header，且比 server 逾時短", Number(last?.timeout) === 17000, String(last?.timeout));

r = await c.callTool({ name: "revit_list_instances", arguments: {} });
check("list_instances 顯示上次閃退時正在跑的工具", textOf(r).includes("非正常結束") && textOf(r).includes("revit_export_views"), textOf(r).slice(0, 400));

r = await c.callTool({ name: "revit_modify_element", arguments: { elementId: 7, parameters: { 備註: "a" }, apply: true } });
last = received.at(-1);
check("modify_element apply=true 送到 add-in", last?.method === "PUT" && last.url === "/elements/7" && last.body.apply === true, JSON.stringify(last));
check("modify_element apply=true 回應是執行結果", textOf(r).includes("Modified element"), textOf(r).slice(0, 200));

oldAddin = true;
received.length = 0;
r = await c.callTool({ name: "revit_create_levels", arguments: { levels: [{ name: "2F", elevationMm: 3600 }] } });
check("舊版增益集：預檢不可用時報錯且不寫入", textOf(r).includes("版本較舊") && !received.some((x) => x.url === "/levels"), textOf(r).slice(0, 200));
oldAddin = false;

r = await c.callTool({ name: "revit_move_elements", arguments: { elementIds: [1], deltaMm: [100, 0, 0], apply: true } });
check("add-in 的錯誤訊息原樣回給 AI", textOf(r).includes("可能仍在進行") && !textOf(r).includes("Revit API error 500"), textOf(r).slice(0, 200));
r = await c.callTool({ name: "revit_recent_activity", arguments: { writes_only: true } });
last = received.at(-1);
check("活動紀錄：打 /activity 並帶篩選條件", last?.url === "/activity" && last.query.get("writesOnly") === "true" && last.query.get("limit") === "20", JSON.stringify({ url: last?.url, q: last?.query?.toString() }));
check("活動紀錄：列出其他 AI 做的修改", textOf(r).includes("[grok 0.9]") && textOf(r).includes("revit_create_walls"), textOf(r).slice(0, 200));
check("每個請求都帶呼叫端名稱 header", received.length > 0 && received.every((x) => decodeURIComponent(x.client ?? "") === "test 1"), JSON.stringify(received.map((x) => x.client)));
await c.close();

// ── 精簡模式：早期工具經 revit_call_tool 呼叫，預檢照常 ──
c = await connect({ REVIT_MCP_MODE: "meta" });
names = (await c.listTools()).tools.map((t) => t.name);
check("REVIT_MCP_MODE=meta：只列少數工具＋查找工具", !names.includes("revit_create_levels") && names.includes("revit_find_tools") && names.includes("revit_recent_activity") && names.length < 20, `count=${names.length}`);
received.length = 0;
r = await c.callTool({ name: "revit_call_tool", arguments: { name: "revit_create_levels", args: { levels: [{ name: "2F", elevationMm: 3600 }] } } });
last = received.at(-1);
check("精簡模式下沒帶 apply 仍只預檢", last?.url === "/preflight" && last.body.path === "/levels" && textOf(r).includes("預檢"), textOf(r).slice(0, 200));
check("精簡模式下同樣帶逾時 header", Number(last?.timeout) === 17000, String(last?.timeout));
await c.close();

// ── rules.json 停用工具 ──
fs.writeFileSync(path.join(cfgDir, "rules.json"), "\uFEFF" + JSON.stringify({ disabledTools: ["revit_ungroup_groups"] }), "utf8");
c = await connect();
names = (await c.listTools()).tools.map((t) => t.name);
check("rules.json disabledTools：工具不在清單", !names.includes("revit_ungroup_groups") && names.includes("revit_groups"));
await c.close();
c = await connect({ REVIT_MCP_MODE: "meta" });
r = await c.callTool({ name: "revit_call_tool", arguments: { name: "revit_ungroup_groups", args: { groupIds: [1] } } });
check("停用的工具在精簡模式也叫不到", r.isError === true && textOf(r).includes("沒有 revit_ungroup_groups"), textOf(r).slice(0, 120));
await c.close();

// ── 唯讀模式 ──
fs.writeFileSync(path.join(cfgDir, "rules.json"), "\uFEFF" + JSON.stringify({ readOnly: true }), "utf8");
c = await connect();
names = (await c.listTools()).tools.map((t) => t.name);
check("rules.json readOnly：寫入工具不在清單", !names.includes("revit_create_walls") && !names.includes("revit_delete_elements") && !names.includes("revit_modify_element"), `count=${names.length}`);
check("rules.json readOnly：查詢、截圖、切換實例仍在", names.includes("revit_list_elements") && names.includes("revit_screenshot_view") && names.includes("revit_use_instance") && names.includes("revit_open_document"));
await c.close();
c = await connect({ REVIT_MCP_MODE: "meta" });
names = (await c.listTools()).tools.map((t) => t.name);
check("唯讀＋精簡模式：沒有 revit_call_tool", !names.includes("revit_call_tool") && names.includes("revit_call_read"), names.join(","));
r = await c.callTool({ name: "revit_call_read", arguments: { name: "revit_create_walls", args: {} } });
check("唯讀＋精簡模式：revit_call_read 叫不到寫入工具", r.isError === true, textOf(r).slice(0, 120));
await c.close();
fs.writeFileSync(path.join(cfgDir, "rules.json"), "{}", "utf8");
c = await connect({ REVIT_MCP_READONLY: "1" });
names = (await c.listTools()).tools.map((t) => t.name);
check("REVIT_MCP_READONLY=1：寫入工具不在清單", !names.includes("revit_create_walls") && names.includes("revit_list_levels"));
await c.close();
c = await connect({ REVIT_MCP_READONLY: "0" });
names = (await c.listTools()).tools.map((t) => t.name);
check("REVIT_MCP_READONLY=0：環境變數優先，全部工具都在", names.includes("revit_create_walls"));
await c.close();

srv.close();
fs.rmSync(appData, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

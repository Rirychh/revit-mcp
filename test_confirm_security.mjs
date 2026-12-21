// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT

/**
 * 確認門檻（confirmGuard）的安全性測試：
 *   1. 確認碼算不出來：舊算法 sha256(工具+參數) 前 6 碼不再被接受。
 *   2. 確認碼綁定預檢：沒預檢過的碼、別組參數的碼都不認；用過一次就作廢。
 *   3. 破壞性工具照 destructiveHint 判斷：名稱比對抓不到的工具也要確認碼
 *      （revit_clear_model、revit_line_styles）；沒有預檢參數的破壞性工具（revit_export_ifc）
 *      第一次呼叫不送出。
 *   4. 每支 manifest destructive=true 的工具都有 confirm 參數。
 *
 * 不需要真的 Revit：假 add-in HTTP server，走真實的 stdio MCP。
 *
 *   node test_confirm_security.mjs
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const PORT = 49613;
const appData = fs.mkdtempSync(path.join(os.tmpdir(), "revit-mcp-confirm-sec-"));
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
    const url = req.url.split("?")[0];
    if (url === "/ping") return send(200, { success: true, data: { server: "revit-mcp-addin", port: PORT, pid: 1 } });
    if (url === "/info") return send(200, { success: true, data: {
      server: "revit-mcp-addin", port: PORT, pid: 1, revitVersion: "2024", revitBuild: "x", username: "t",
      activeDocument: "Tower.rvt", activeDocumentPath: "C:\\Tower.rvt", activeView: "1F", documents: ["C:\\Tower.rvt"] } });
    const body = raw ? JSON.parse(raw) : {};
    received.push({ method: req.method, url, body });
    if (body.apply === false) return send(200, { success: true, data: { applied: false, count: 3 } });
    return send(200, { success: true, data: { applied: true, ok: 1 } });
  });
});
await new Promise((r) => srv.listen(PORT, "127.0.0.1", r));

const t = new StdioClientTransport({
  command: process.execPath, args: ["dist/index.js"], stderr: "ignore",
  env: { ...process.env, LOCALAPPDATA: appData, REVIT_PORT_RANGE_START: String(PORT), REVIT_PORT_RANGE_COUNT: "1" },
});
const c = new Client({ name: "test-confirm-sec", version: "1" });
await c.connect(t);

let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { ok ? pass++ : fail++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `\n        ${detail}`}`); };
const textOf = (r) => (r.content ?? []).map((x) => x.text).join("\n");
const codeIn = (r) => textOf(r).match(/confirm:"([0-9a-f]{8})"/)?.[1];
const writes = () => received.filter((x) => x.body.apply === true || (x.url === "/export/ifc"));

// 舊版確認碼的算法（稽核 A1）：任何人都能從工具名稱與參數算出來
const stable = (v) => Array.isArray(v) ? `[${v.map(stable).join(",")}]`
  : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`
  : JSON.stringify(v ?? null);
const oldCode = (tool, args) => crypto.createHash("sha256").update(tool + "\n" + stable(args)).digest("hex").slice(0, 6);

// ── 4. manifest destructive 的工具都有 confirm 參數 ──
const manifest = JSON.parse(fs.readFileSync("tools-manifest.json", "utf8"));
const mtools = Array.isArray(manifest) ? manifest : (manifest.tools ?? Object.values(manifest));
const listed = new Map((await c.listTools()).tools.map((x) => [x.name, x]));
const destructive = mtools.filter((x) => x.destructive).map((x) => x.name);
const noConfirm = destructive.filter((n) => listed.has(n) && !listed.get(n).inputSchema?.properties?.confirm);
const notHint = destructive.filter((n) => listed.has(n) && listed.get(n).annotations?.destructiveHint !== true);
check(`manifest 的 ${destructive.length} 支破壞性工具都有 confirm 參數`, noConfirm.length === 0, noConfirm.join(","));
check("manifest 的破壞性工具都標 destructiveHint", notHint.length === 0, notHint.join(","));

// ── 1. 舊算法的碼不再被接受（revit_delete_elements，名稱比對本來就抓得到）──
received.length = 0;
const del = { elementIds: [1, 2, 3] };
await c.callTool({ name: "revit_delete_elements", arguments: { ...del, apply: false } });
const forged = await c.callTool({ name: "revit_delete_elements", arguments: { ...del, apply: true, confirm: oldCode("revit_delete_elements", del) } });
check("舊算法算出的碼被擋", writes().length === 0 && textOf(forged).includes("對不上"), textOf(forged).slice(-200));

// ── 2. 綁定預檢、只能用一次 ──
received.length = 0;
const pre = await c.callTool({ name: "revit_delete_elements", arguments: { ...del, apply: false } });
const code = codeIn(pre);
check("預檢附 8 碼確認碼", Boolean(code), textOf(pre).slice(-200));
const other = await c.callTool({ name: "revit_delete_elements", arguments: { elementIds: [9], apply: true, confirm: code } });
check("別組參數拿這個碼被擋", writes().length === 0 && textOf(other).includes("需要使用者確認"), textOf(other).slice(-200));
await c.callTool({ name: "revit_delete_elements", arguments: { ...del, apply: true, confirm: code } });
check("同組參數帶碼放行一次", writes().length === 1, JSON.stringify(writes()));
const again = await c.callTool({ name: "revit_delete_elements", arguments: { ...del, apply: true, confirm: code } });
check("同一個碼第二次被擋（只能用一次）", writes().length === 1 && textOf(again).includes("對不上"), textOf(again).slice(-200));

// 兩次預檢發出的碼不同（帶隨機值）
const p1 = codeIn(await c.callTool({ name: "revit_delete_elements", arguments: { elementIds: [7], apply: false } }));
const a1 = await c.callTool({ name: "revit_delete_elements", arguments: { elementIds: [7], apply: true, confirm: p1 } });
const p2 = codeIn(await c.callTool({ name: "revit_delete_elements", arguments: { elementIds: [7], apply: false } }));
check("同參數兩次預檢的碼不同", Boolean(p1 && p2 && p1 !== p2), `${p1} ${p2} ${textOf(a1).slice(-80)}`);

// 沒預檢直接 apply：自動預檢、不送出寫入，給的碼可用
received.length = 0;
const direct = await c.callTool({ name: "revit_delete_elements", arguments: { elementIds: [5], apply: true } });
const dcode = codeIn(direct);
check("沒預檢的 apply 被擋並附碼", writes().length === 0 && Boolean(dcode), textOf(direct).slice(-200));
await c.callTool({ name: "revit_delete_elements", arguments: { elementIds: [5], apply: true, confirm: dcode } });
check("帶自動預檢給的碼放行", writes().length === 1, JSON.stringify(writes()));

// 連錯 5 次後原碼作廢
received.length = 0;
const p5 = codeIn(await c.callTool({ name: "revit_delete_elements", arguments: { elementIds: [8], apply: false } }));
for (let i = 0; i < 5; i++) await c.callTool({ name: "revit_delete_elements", arguments: { elementIds: [8], apply: true, confirm: "00000000" } });
await c.callTool({ name: "revit_delete_elements", arguments: { elementIds: [8], apply: true, confirm: p5 } });
check("連錯 5 次後原碼不能用", writes().length === 0, JSON.stringify(writes()));

// ── 3. 名稱比對抓不到的破壞性工具 ──
for (const [name, args] of [["revit_clear_model", { categories: ["Walls"] }], ["revit_line_styles", { action: "delete", names: ["x"] }]]) {
  received.length = 0;
  const held = await c.callTool({ name, arguments: { ...args, apply: true } });
  const k = codeIn(held);
  check(`${name}：apply 沒帶碼被擋`, writes().length === 0 && Boolean(k) && textOf(held).includes("破壞性工具"), textOf(held).slice(-200));
  await c.callTool({ name, arguments: { ...args, apply: true, confirm: k } });
  check(`${name}：帶碼放行`, writes().length === 1, JSON.stringify(writes()));
}

// 沒有預檢參數的破壞性工具（revit_export_ifc）
received.length = 0;
const ifc = await c.callTool({ name: "revit_export_ifc", arguments: { outputPath: "C:\\out\\a.ifc" } });
const icode = codeIn(ifc);
check("export_ifc 第一次呼叫不送出、附碼", received.filter((x) => x.url === "/export/ifc").length === 0 && Boolean(icode) && textOf(ifc).includes("沒有預檢模式"), textOf(ifc).slice(-200));
await c.callTool({ name: "revit_export_ifc", arguments: { outputPath: "C:\\out\\a.ifc", confirm: icode } });
check("export_ifc 帶碼才送出", received.filter((x) => x.url === "/export/ifc").length === 1, JSON.stringify(received));
await c.callTool({ name: "revit_export_ifc", arguments: { outputPath: "C:\\out\\a.ifc", confirm: icode } });
check("export_ifc 同一個碼不能再用", received.filter((x) => x.url === "/export/ifc").length === 1, JSON.stringify(received));

await c.close();
srv.close();
fs.rmSync(appData, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

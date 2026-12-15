// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT
//
// ask_grok：沒金鑰不列出；有金鑰時把 prompt＋context 送到 xAI 相容端點並回傳答案（用假的 xAI 伺服器測）。

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const appData = fs.mkdtempSync(path.join(os.tmpdir(), "revit-mcp-grok-"));
const got = [];
const srv = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    got.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(raw || "{}") });
    const bad = req.headers.authorization !== "Bearer test-key";
    res.writeHead(bad ? 401 : 200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(bad ? { error: "bad key" } : { choices: [{ message: { role: "assistant", content: "建議先檢查樓層高度。" } }] }));
  });
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${srv.address().port}/v1`;

async function connect(extraEnv = {}) {
  const env = { ...process.env, LOCALAPPDATA: appData, REVIT_PORT_RANGE_START: "1", REVIT_PORT_RANGE_COUNT: "1", XAI_BASE_URL: base, GEMINI_BASE_URL: base, ...extraEnv };
  for (const k of ["XAI_API_KEY", "GEMINI_API_KEY"]) { delete env[k]; if (extraEnv[k]) env[k] = extraEnv[k]; }
  const c = new Client({ name: "test", version: "1" });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"], stderr: "ignore", env }));
  return c;
}
const textOf = (r) => (r.content ?? []).map((x) => x.text).join("\n");
let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { ok ? pass++ : fail++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `\n        ${detail}`}`); };

let c = await connect();
check("沒有金鑰：不列出 ask_grok", !(await c.listTools()).tools.some((t) => t.name === "ask_grok"));
await c.close();

c = await connect({ XAI_API_KEY: "test-key" });
check("有金鑰：列出 ask_grok", (await c.listTools()).tools.some((t) => t.name === "ask_grok"));
let r = await c.callTool({ name: "ask_grok", arguments: { prompt: "這層樓高合理嗎？", context: "1F 3600mm" } });
const last = got.at(-1);
check("送到 /chat/completions、帶 Bearer 金鑰與預設模型", last?.url === "/v1/chat/completions" && last.auth === "Bearer test-key" && last.body.model === "grok-4.5", JSON.stringify(last));
check("prompt 與 context 都送出", last?.body.messages?.at(-1)?.content.includes("這層樓高合理嗎？") && last.body.messages.at(-1).content.includes("1F 3600mm"));
check("回傳 Grok 的回答", textOf(r).includes("建議先檢查樓層高度") && !r.isError, textOf(r));
await c.close();

fs.mkdirSync(path.join(appData, "revit-mcp"), { recursive: true });
fs.writeFileSync(path.join(appData, "revit-mcp", "xai-key.txt"), "wrong-key\n");
c = await connect({ REVIT_MCP_MODE: "meta" });
check("金鑰檔也可以；精簡模式同樣列出", (await c.listTools()).tools.some((t) => t.name === "ask_grok"));
r = await c.callTool({ name: "ask_grok", arguments: { prompt: "hi" } });
check("API 錯誤原樣回報", r.isError === true && textOf(r).includes("401"), textOf(r));
await c.close();

// ── Gemini：同一套，換金鑰與預設模型 ──
c = await connect({ GEMINI_API_KEY: "test-key" });
let names = (await c.listTools()).tools.map((t) => t.name);
check("Gemini 金鑰：列出 ask_gemini", names.includes("ask_gemini"));
r = await c.callTool({ name: "ask_gemini", arguments: { prompt: "第二意見？" } });
const g = got.at(-1);
check("ask_gemini 用 gemini-2.5-pro、帶 Bearer 金鑰", g?.body.model === "gemini-2.5-pro" && g.auth === "Bearer test-key" && g.url === "/v1/chat/completions", JSON.stringify(g));
check("ask_gemini 回傳答案並標明 Gemini", textOf(r).includes("【Gemini（gemini-2.5-pro）的回答】"), textOf(r));
await c.close();

srv.close();
fs.rmSync(appData, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

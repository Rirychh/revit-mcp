// 精簡模式實測：連真的 Revit，只做唯讀呼叫與 apply=false 預檢。用法：node test_meta_live.mjs calls.json
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const calls = JSON.parse(readFileSync(process.argv[2], "utf8"));
const t = new StdioClientTransport({ command: process.execPath, args: [join(here, "dist", "index.js")],
  env: { ...process.env, REVIT_MCP_MODE: "meta", REVIT_MCP_AUDIT: "off", REVIT_MCP_NO_UPDATE: "1" }, stderr: "pipe" });
const c = new Client({ name: "live-test", version: "1" });
await c.connect(t);
const { tools } = await c.listTools();
console.log(`tools=${tools.length} chars=${JSON.stringify(tools).length}`);
for (const [name, args] of calls) {
  const t0 = Date.now();
  const r = await c.callTool({ name, arguments: args });
  const text = r.content.map((x) => x.text ?? "").join("\n");
  console.log(`\n=== ${name} ${JSON.stringify(args)} (${Date.now() - t0} ms) isError=${!!r.isError}\n${text.slice(0, 1500)}`);
}
await c.close();

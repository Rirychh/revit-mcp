import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
const repo = process.argv[2];
async function run(mode) {
  const t = new StdioClientTransport({ command: "node", args: [repo + "/dist/index.js"], env: { ...process.env, REVIT_MCP_MODE: mode, REVIT_MCP_AUDIT: "off" }, stderr: "pipe" });
  const c = new Client({ name: "t", version: "1" }); await c.connect(t);
  const { tools } = await c.listTools();
  const chars = JSON.stringify(tools).length;
  console.log(`[${mode}] tools=${tools.length} listChars=${chars}`);
  if (mode === "meta") {
    console.log(tools.map(x => x.name).join(", "));
    const show = async (n, a) => { const r = await c.callTool({ name: n, arguments: a }); console.log(`--- ${n} ${JSON.stringify(a)} isError=${!!r.isError}\n` + r.content[0].text.slice(0, 600)); };
    await show("revit_find_tools", { query: "wall dimension" });
    await show("revit_find_tools", { query: "明細表", limit: 5 });
    await show("revit_find_tools", { query: "export" });
    await show("revit_describe_tool", { name: "revit_create_wall_dimension_chains" });
    await show("revit_call_read", { name: "revit_create_walls", args: {} });
    await show("revit_call_tool", { name: "revit_create_walls", args: { bogus: 1 } });
    await show("revit_call_read", { name: "revit_list_levels", args: {} });
    await show("revit_call_tool", { name: "revit_nope", args: {} });
  }
  await c.close();
}
await run("full"); await run("meta");

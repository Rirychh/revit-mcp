#!/usr/bin/env node
/**
 * revit-mcp-server
 *
 * MCP Server (stdio) that connects Claude to a running Autodesk Revit instance
 * via the RevitMcpAddin HTTP server (127.0.0.1:48884, token-authenticated —
 * see services/token.ts).
 *
 * 工具清單的單一事實源是 tools-manifest.json（由 revit-mcp-addin-src 的 build
 * 複製過來，與 add-in 那份 byte-identical）。每個 add-in 路由在 manifest 的
 * tools[] 裡剛好一筆；這裡註冊的工具名稱必須與 manifest 一致。
 * 比對方式：`node verify_tools.mjs`（跑 tools/list 後機械比對，不需要 Revit 開著）。
 * manifest 之外另有 revit_list_instances / revit_use_instance 兩支，是 MCP 端的
 * 多實例探測工具，刻意沒有對應路由。
 *
 * Multi-instance: each Revit binds the first free port from 48884 upwards, so
 * several Revits can run side by side. This server discovers them by probing
 * /info across that range, auto-selects when only one is running, and lets the
 * caller switch targets with revit_use_instance. Setting REVIT_PORT pins this
 * server to one instance and disables switching.
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.js";
import { applyPendingAddins, checkForUpdateInBackground } from "./services/autoUpdate.js";
const server = createServer();
async function main() {
    applyPendingAddins(); // 先前 Revit 開著沒換成的 add-in，Revit 關了就換上
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error("[revit-mcp-server] Running via stdio — waiting for Claude...");
    checkForUpdateInBackground(); // 背景比對分享區安裝包，有新版就換（下次重開生效）
}
main().catch((err) => {
    console.error("[revit-mcp-server] Fatal error:", err);
    process.exit(1);
});
//# sourceMappingURL=index.js.map
#!/usr/bin/env node
/**
 * revit-mcp-server
 *
 * MCP Server (stdio) that connects Claude to a running Autodesk Revit instance
 * via the RevitMcpAddin HTTP server (127.0.0.1:48884, token-authenticated —
 * see services/token.ts).
 *
 * Tools exposed:
 *   Elements : revit_list_elements, revit_get_element, revit_create_element,
 *              revit_modify_element, revit_list_levels, revit_list_rooms
 *   Views    : revit_list_views, revit_create_view, revit_screenshot_view
 *   Export   : revit_export_ifc, revit_export_schedule
 *   Instances: revit_list_instances, revit_use_instance
 *
 * Multi-instance: each Revit binds the first free port from 48884 upwards, so
 * several Revits can run side by side. This server discovers them by probing
 * /info across that range, auto-selects when only one is running, and lets the
 * caller switch targets with revit_use_instance. Setting REVIT_PORT pins this
 * server to one instance and disables switching.
 */

import { McpServer }          from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerElementTools }  from "./tools/elements.js";
import { registerViewTools }     from "./tools/views.js";
import { registerExportTools }   from "./tools/export.js";
import { registerInstanceTools } from "./tools/instances.js";
import { registerAnnotationTools } from "./tools/annotations.js";
import { registerFamilyTools }   from "./tools/families.js";
import { registerSheetTools }    from "./tools/sheets.js";
import { registerBuildTools }    from "./tools/build.js";
import { registerLinkedTools }   from "./tools/linked.js";
import { registerSiteTools }     from "./tools/site.js";
import { registerDocTools }      from "./tools/docs.js";
import { installTargetGuard }    from "./services/targetGuard.js";
import { registerViewSettingsTools } from "./tools/viewSettings.js";
import { registerQcTools }       from "./tools/qc.js";

const server = new McpServer({
  name:    "revit-mcp-server",
  version: "1.0.0",
});

// 必須在註冊工具前：會改模型的工具一律加 document 參數與多 Revit 防呆
installTargetGuard(server);

registerInstanceTools(server);
registerElementTools(server);
registerViewTools(server);
registerExportTools(server);
registerAnnotationTools(server);
registerFamilyTools(server);
registerSheetTools(server);
registerBuildTools(server);
registerLinkedTools(server);
registerSiteTools(server);
registerDocTools(server);
registerViewSettingsTools(server);
registerQcTools(server);

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("[revit-mcp-server] Running via stdio — waiting for Claude...");
}

main().catch((err) => {
  console.error("[revit-mcp-server] Fatal error:", err);
  process.exit(1);
});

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
export {};
//# sourceMappingURL=index.d.ts.map
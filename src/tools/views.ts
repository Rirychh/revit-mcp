import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { revitRequest } from "../services/revitClient.js";
import { ResponseFormat } from "../constants.js";
import type { ViewDto, ScreenshotResult } from "../types.js";

export function registerViewTools(server: McpServer): void {

  // ── revit_list_views ─────────────────────────────────────────────────────
  server.registerTool(
    "revit_list_views",
    {
      title: "List Revit Views",
      description: `List views in the active Revit model.

Supported viewType values: FloorPlan, Section, Elevation, ThreeD, CeilingPlan, AreaPlan, DraftingView, Legend.
Leave viewType empty to list all views.

Args:
  - viewType (string, optional): Filter by view type
  - response_format: "markdown" or "json"`,
      inputSchema: z.object({
        viewType:        z.string().optional().describe("Filter by view type, e.g. FloorPlan / Section / ThreeD"),
        response_format: z.nativeEnum(ResponseFormat).default(ResponseFormat.MARKDOWN),
      }).strict(),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ viewType, response_format }) => {
      try {
        const views = await revitRequest<ViewDto[]>("get", "/views", { viewType });

        let text: string;
        if (response_format === ResponseFormat.JSON) {
          text = JSON.stringify(views, null, 2);
        } else {
          text = [
            `# Revit Views${viewType ? ` — ${viewType}` : ""} (${views.length})`, "",
            ...views.map(v =>
              `- **[${v.id}] ${v.name}** — ${v.viewType}${v.levelName ? `  |  ${v.levelName}` : ""}  |  1:${v.scale}`)
          ].join("\n");
        }
        return { content: [{ type: "text", text }], structuredContent: { views } as unknown as Record<string, unknown> };
      } catch (e) {
        return { content: [{ type: "text", text: `Error: ${e instanceof Error ? e.message : e}` }] };
      }
    }
  );

  // ── revit_create_view ────────────────────────────────────────────────────
  server.registerTool(
    "revit_create_view",
    {
      title: "Create Revit View",
      description: `Create a new view in the active Revit model.

Supported viewType: FloorPlan, Section, 3D.

Args:
  - viewType (string): Type of view to create — "FloorPlan", "Section", or "3D"
  - levelName (string, optional): Required for FloorPlan — the level to create the plan for
  - name (string, optional): Custom name for the new view`,
      inputSchema: z.object({
        viewType:  z.enum(["FloorPlan", "Section", "3D"]).describe("Type of view"),
        levelName: z.string().optional().describe("Level name (required for FloorPlan)"),
        name:      z.string().optional().describe("Custom view name"),
      }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (params) => {
      try {
        const view = await revitRequest<ViewDto>("post", "/views", undefined, params);
        const text = `✅ Created view [${view.id}]: **${view.name}** (${view.viewType})`;
        return { content: [{ type: "text", text }], structuredContent: view as unknown as Record<string, unknown> };
      } catch (e) {
        return { content: [{ type: "text", text: `Error: ${e instanceof Error ? e.message : e}` }] };
      }
    }
  );

  // ── revit_screenshot_view ────────────────────────────────────────────────
  server.registerTool(
    "revit_screenshot_view",
    {
      title: "Screenshot Revit View",
      description: `Export a PNG screenshot of a specific Revit view to a temp file.

Use revit_list_views first to get the view ID.
The screenshot is saved at 150 DPI / 2048 px and the file path is returned.

Args:
  - viewId (number): The Revit View Element ID`,
      inputSchema: z.object({
        viewId: z.number().int().describe("Revit View Element ID"),
      }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ viewId }) => {
      try {
        const result = await revitRequest<ScreenshotResult>("get", `/views/${viewId}/screenshot`);
        const text = [
          `✅ Screenshot saved: **${result.viewName}**`,
          `- Path: \`${result.filePath}\``,
          `- Size: ${result.width} × ${result.height} px`,
        ].join("\n");
        return { content: [{ type: "text", text }], structuredContent: result as unknown as Record<string, unknown> };
      } catch (e) {
        return { content: [{ type: "text", text: `Error: ${e instanceof Error ? e.message : e}` }] };
      }
    }
  );
}

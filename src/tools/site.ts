import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { revitRequest } from "../services/revitClient.js";

interface PropertyLineAltResult {
  applied: boolean;
  name: string;
  source: string;
  lineStyle: string;
  vertexCount: number;
  areaM2: number;
  perimeterM: number;
  selfIntersecting: boolean;
  crossings: number[][];
  verticesMm: number[][];
  replaced: number;
  curveIds: number[];
  groupId: number;
  groupName?: string;
  warnings: string[];
}

export function registerSiteTools(server: McpServer): void {
  // ── revit_create_property_line ──────────────────────────────────────────
  server.registerTool(
    "revit_create_property_line",
    {
      title: "Create Property Line (substitute)",
      description: `Draw a site property line as a closed loop of model lines on a dedicated "地界線" line style, grouped as a model group.

Revit 2024's API has no public PropertyLine.Create, so a native property line cannot be made from code. This tool draws a substitute instead: model lines with a red dash-dot line style (created if missing), grouped as "地界線_<name>". The area (㎡) and perimeter (m) go into the Comments of every line and of the group. A native property-line tag or bearing table is not available.

Boundary source, pick one:
  - points: vertices [[x,y],...] in mm, project internal coordinates (same as revit_list_elements)
  - layer (+ optional cadLink): take the longest closed polyline on that layer of a linked/imported CAD file
    (falls back to chaining loose straight lines on that layer)

Run with apply=false first: it returns vertex count, area, perimeter, self-intersection check and the resolved vertices.
apply=true creates the lines in one transaction. With replace=true (default) an earlier property line of the same name is removed first.

Args:
  - points (number[][], optional): [[x,y],...] mm
  - cadLink (string, optional): part of the CAD link name, e.g. "2629_基地圖"
  - layer (string, optional): CAD layer name, e.g. "S-SITE_BOUNDARY"
  - name (string): label, default "基地"
  - lineStyleName (string): default "地界線"
  - elevationMm (number): Z of the lines, default 0
  - group (boolean): default true
  - replace (boolean): default true
  - apply (boolean): default false (preview)`,
      inputSchema: z.object({
        points:        z.array(z.array(z.number()).min(2).max(3)).min(3).optional().describe("Vertices [[x,y],...] in mm"),
        cadLink:       z.string().optional().describe("Part of the CAD link/import name"),
        layer:         z.string().optional().describe("CAD layer holding the boundary"),
        name:          z.string().default("基地").describe("Label used in group name and comments"),
        lineStyleName: z.string().default("地界線").describe("Line style (subcategory of Lines)"),
        colorRgb:      z.array(z.number().int().min(0).max(255)).length(3).optional().describe("Line style colour when it is created"),
        lineWeight:    z.number().int().min(1).max(16).optional().describe("Projection line weight when the style is created"),
        elevationMm:   z.number().default(0).describe("Elevation of the lines in mm"),
        group:         z.boolean().default(true),
        replace:       z.boolean().default(true),
        apply:         z.boolean().default(false).describe("false = preview, true = create"),
      }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        if (!args.points && !args.layer)
          return { content: [{ type: "text", text: "Error: 請提供 points 或 layer 其中之一。" }] };
        const r = await revitRequest<PropertyLineAltResult>("post", "/site/property-line", undefined, args);
        const lines = [
          `# 地界線（替代元素）— ${r.applied ? "已建立" : "預覽"}`,
          `- 名稱：${r.name}　來源：${r.source}　線型：${r.lineStyle}`,
          `- 頂點：${r.vertexCount}　面積：${r.areaM2} ㎡　周長：${r.perimeterM} m`,
          `- 自相交：${r.selfIntersecting ? `是 ✘（${r.crossings.map(c => c.join("×")).join(", ")}）` : "否 ✔"}`,
        ];
        if (r.applied) {
          lines.push(`- 模型線：${r.curveIds.length} 條${r.replaced ? `（取代舊線 ${r.replaced} 條）` : ""}`);
          if (r.groupId) lines.push(`- 群組：${r.groupName}（id ${r.groupId}）`);
        } else {
          lines.push(`- 頂點（mm）：${r.verticesMm.map(v => `(${v[0]}, ${v[1]})`).join(" ")}`);
          lines.push(`\n> 這是預覽。確認後加 apply=true 才會建立。`);
        }
        if (r.warnings.length) lines.push(`- 警告：${r.warnings.join("; ")}`);
        return { content: [{ type: "text", text: lines.join("\n") }], structuredContent: r as unknown as Record<string, unknown> };
      } catch (e) {
        return { content: [{ type: "text", text: `Error: ${e instanceof Error ? e.message : e}` }] };
      }
    }
  );
}

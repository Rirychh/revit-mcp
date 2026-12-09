// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT
import { z } from "zod";
import { revitRequest } from "../services/revitClient.js";
/**
 * 自適應元件（adaptive component）：建族群、放實例、讀放置點。
 * 點一律 [x,y,z] mm、專案內部座標；點的順序＝自適應點編號。
 */
const LONG = 600_000;
const ok = (o) => ({ content: [{ type: "text", text: JSON.stringify(o, null, 2) }] });
const errOut = (e) => ({ content: [{ type: "text", text: `Error: ${e instanceof Error ? e.message : e}` }], isError: true });
const pt3 = z.array(z.number()).length(3);
export function registerAdaptiveTools(server) {
    server.registerTool("revit_build_adaptive_family", {
        title: "Build an adaptive component family (ribbon, loft, panel)",
        description: `Create an adaptive Generic Model family from N points: the points become adaptive placement points 1..N in array order, split into rows (row 1 first). Each row is joined by a curve (spline through points, or polyline), optionally closed, then the rows are lofted.
form: surface = loft of the rows as a surface (twisted ribbons, bands; rows ≥ 2); solid = loft of closed rows (closedRows=true); cap = one closed row filled as a panel (rows=1, e.g. a 4-point curtain panel); none = points and curves only.
pointsMm are project internal coordinates (mm), e.g. sampled from revit_element_edges of an imported mass; the family stores the same shape around its origin, and place=true puts one instance back at pointsMm. Use revit_place_adaptive_components to place more instances (same point count and order).
material sets a type material parameter 「材質」. Template defaults to the Generic Model Adaptive template (公制一般模型自適應／Metric Generic Model Adaptive).
apply=false (default) builds in a throwaway family document and rolls back; nothing is saved or loaded.`,
        inputSchema: z.object({
            document: z.string().optional(),
            name: z.string().min(1).describe("Family name = file name"),
            folder: z.string().optional().describe("Folder for the .rfa; default %TEMP%\\mcp_adaptive_families. For 2437 use the project 03 族群元件 folder"),
            pointsMm: z.array(pt3).min(3).describe("[[x,y,z],...] mm; count must divide evenly by rows"),
            rows: z.number().int().min(1).default(2).describe("Number of rows (profiles); ribbon edges = 2"),
            closedRows: z.boolean().default(false).describe("Close each row (last point back to first, straight segment)"),
            curve: z.enum(["spline", "polyline"]).default("spline"),
            form: z.enum(["surface", "solid", "cap", "none"]).optional().describe("Default: cap when rows=1, else surface"),
            material: z.string().optional(),
            template: z.string().optional(),
            loadIntoProject: z.boolean().default(true),
            place: z.boolean().default(false).describe("Also place one instance at pointsMm"),
            apply: z.boolean().default(false),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, async (a) => { try {
        return ok(await revitRequest("post", "/families/adaptive/build", undefined, a, LONG));
    }
    catch (e) {
        return errOut(e);
    } });
    server.registerTool("revit_place_adaptive_components", {
        title: "Place adaptive component instances by points",
        description: `Place instances of a loaded adaptive family. Each instance gives points [[x,y,z],...] mm in project internal coordinates, in the family's adaptive point order (count must match), plus optional instance parameters (length values in mm).
Typical use: one 4-point panel per grid cell along a ribbon, or one ribbon instance per band. All instances are placed in one transaction; any failure rolls back the whole batch.
apply=false (default) places and rolls back, reporting how many would be created and which failed.`,
        inputSchema: z.object({
            document: z.string().optional(),
            familyName: z.string().min(1),
            typeName: z.string().optional(),
            instances: z.array(z.object({
                points: z.array(pt3).min(1),
                parameters: z.record(z.union([z.string(), z.number()])).optional(),
            }).strict()).min(1),
            apply: z.boolean().default(false),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, async (a) => { try {
        return ok(await revitRequest("post", "/families/adaptive/place", undefined, a, LONG));
    }
    catch (e) {
        return errOut(e);
    } });
    server.registerTool("revit_adaptive_points", {
        title: "Read placement points of adaptive instances",
        description: `Read the adaptive placement point positions ([x,y,z] mm, project internal coordinates, in point-number order) of one or more adaptive component instances. Read-only. Use it to check a placed ribbon/panel or to copy points into revit_place_adaptive_components.`,
        inputSchema: z.object({
            document: z.string().optional(),
            elementId: z.number().int().optional(),
            elementIds: z.array(z.number().int()).optional(),
        }).strict(),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (a) => { try {
        return ok(await revitRequest("post", "/families/adaptive/points", undefined, a, LONG));
    }
    catch (e) {
        return errOut(e);
    } });
}
//# sourceMappingURL=adaptive.js.map
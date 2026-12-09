import { z } from "zod";
import { revitRequest } from "../services/revitClient.js";
import { applyArg } from "../services/preflight.js";
/**
 * 2026-11-25 新增（2437 外殼作業時缺的能力）：跨檔複製、就地改樓板外框、
 * 查接合／安全刪除、Revit 連結卸載與重載。關檔的 switchActive 在 docs.ts 的 revit_close_document。
 * 對應 add-in：Handlers/ExtraOpsHandler.cs。
 */
const LONG = 600_000;
const txt = (o) => ({ content: [{ type: "text", text: JSON.stringify(o, null, 2) }] });
const err = (e) => ({ content: [{ type: "text", text: `Error: ${e instanceof Error ? e.message : e}` }] });
const docArg = z.string().optional().describe("Target document: title or part of its path. Omit = active document");
const pt = z.array(z.number()).min(2).max(2);
/** 迴圈頂點：[x,y] = 到下一點直線；[x,y,mx,my] = 到下一點畫弧線、通過 (mx,my)。 */
const vtx = z.array(z.number()).refine((a) => a.length === 2 || a.length === 4, "vertex must be [x,y] or [x,y,mx,my]");
export function registerExtraOpsTools(server) {
    server.registerTool("revit_copy_between_documents", {
        title: "Copy Elements Between Documents",
        description: `Copy elements from one open document into another (same Revit session), like Ctrl+C → Paste Aligned to Same Place, without touching the UI.
alignment "internal" (default) keeps internal coordinates; "shared" maps through both documents' shared coordinates. offsetMm adds a shift.
Same-named types use the target document's types. autoCorrect (default true) compares the copies' bounding box with the expected one and moves them back if Revit shifted them (e.g. a mass re-hosted to a level at another elevation).
apply=false (default) previews the elements and the expected bounding box; apply=true copies in one transaction in the target document.`,
        inputSchema: z.object({
            sourceDocument: z.string().describe("Source document title or path fragment"),
            targetDocument: z.string().describe("Target document title or path fragment"),
            elementIds: z.array(z.number().int()).min(1).max(5000).describe("Element ids in the source document"),
            alignment: z.enum(["internal", "shared"]).default("internal"),
            offsetMm: z.array(z.number()).min(2).max(3).optional().describe("[dx, dy, dz] mm added after alignment"),
            autoCorrect: z.boolean().default(true),
            apply: applyArg,
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, async (a) => {
        try {
            return txt(await revitRequest("post", "/elements/copy-between", undefined, a, LONG));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_edit_floor_boundary", {
        title: "Edit Floor Boundary",
        description: `Replace a floor's sketch boundary in place (Edit Boundary), keeping its element id, type, level, offset, hosted elements and tags.
outer: new outer loop [[x,y],...] in mm (internal coordinates, same as revit_get_floor_boundaries). openings: new inner loops; omit to keep the floor's existing openings (keepOpenings=true).
replaceOpening {near?:[x,y], loop:[[x,y],...]}: replace only the opening loop nearest to near (or to the new loop) and keep the outer boundary and other openings with their original curves (arcs stay arcs); outer is then not needed.
Arcs: a vertex [x,y,mx,my] makes the segment from that vertex to the next a true arc through (mx,my) (use the arc's midpoint) — do not approximate arcs with many short lines.
Revit warnings raised while editing the sketch are dismissed automatically (never a modal dialog); errors cancel the edit and are reported.
apply=false (default) reports old/new outer area and how many openings remain; apply=true edits the sketch.`,
        inputSchema: z.object({
            document: docArg,
            floorId: z.number().int(),
            outer: z.array(vtx).min(2).optional(),
            replaceOpening: z.object({ near: pt.optional(), loop: z.array(vtx).min(2) }).optional(),
            openings: z.array(z.array(vtx).min(2)).optional(),
            keepOpenings: z.boolean().default(true),
            minSegmentMm: z.number().positive().default(2),
            apply: applyArg,
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (a) => {
        try {
            return txt(await revitRequest("post", "/floors/edit-boundary", undefined, a, LONG));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_list_joined", {
        title: "List Joined / Dependent Elements",
        description: `Read-only: for each element, list the elements it is geometry-joined with (Join Geometry) and its dependent elements by category (hosted doors, openings, tags, sketch lines…).
Use it when a delete or move fails with "Can't keep elements joined" to see what is attached.`,
        inputSchema: z.object({
            document: docArg,
            ids: z.array(z.number().int()).min(1).max(200),
        }).strict(),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (a) => {
        try {
            return txt(await revitRequest("get", "/geometry/joined", { document: a.document, ids: a.ids.join(",") }, undefined, LONG));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_delete_elements_safe", {
        title: "Delete Elements (auto-unjoin)",
        description: `Delete elements after unjoining their geometry joins; Revit errors that have a default resolution (e.g. "Can't keep elements joined") are resolved instead of rolling back.
Pinned elements and elements inside groups are skipped. apply=false (default) lists each element's joined partners and dependents that would go with it; apply=true deletes in one transaction.`,
        inputSchema: z.object({
            document: docArg,
            elementIds: z.array(z.number().int()).min(1).max(2000),
            unjoin: z.boolean().default(true),
            apply: applyArg,
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    }, async (a) => {
        try {
            return txt(await revitRequest("post", "/elements/delete-safe", undefined, a, LONG));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_link_load", {
        title: "Unload / Reload Revit Link",
        description: `Unload, reload, or reload-from-path a Revit link (RVT) in a document.
link: link name fragment, or a link instance / type id. In a workshared host, unload is local (for me only) unless forAllUsers=true.
Unloading a link lets you open that file in the same Revit session; reload afterwards.
apply=false (default) reports the current state.`,
        inputSchema: z.object({
            document: docArg,
            link: z.string().describe("Link name fragment or link instance/type id"),
            action: z.enum(["unload", "reload", "reloadFrom"]),
            path: z.string().optional().describe("reloadFrom: full path of the .rvt"),
            forAllUsers: z.boolean().default(false),
            apply: applyArg,
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (a) => {
        try {
            return txt(await revitRequest("post", "/links/load", undefined, a, LONG));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_import_mass", {
        title: "Import CAD/3D File as Mass",
        description: `Create an in-project mass from a 3D file (.3dm, .sat, .skp, .dwg/.dxf): a new conceptual-mass family is made from the Metric Mass template, the file is imported into it origin-to-origin, the family is loaded and one instance is placed at the project origin.
Use it to bring a Rhino surface model in as a mass so curtain systems / walls / roofs by face can be built on it. .3dm needs Revit 2024+.
familyName defaults to the file name; if a family of that name exists it is reloaded (overwritten). replaceIds: old mass instances to delete in the same step.
apply=false (default) previews the file size, template and what would be replaced. Large files can take minutes.`,
        inputSchema: z.object({
            document: docArg,
            path: z.string().describe("Full path of the .3dm/.sat/.skp/.dwg file"),
            familyName: z.string().optional(),
            unit: z.enum(["mm", "cm", "m", "ft", "in", "default"]).default("mm"),
            replaceIds: z.array(z.number().int()).optional().describe("Old mass instance ids to delete after placing the new one"),
            templatePath: z.string().optional().describe("Mass family template (.rft); default: Metric Mass.rft of this Revit"),
            apply: applyArg,
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, async (a) => {
        try {
            return txt(await revitRequest("post", "/mass/import", undefined, a, 1_800_000));
        }
        catch (e) {
            return err(e);
        }
    });
}
//# sourceMappingURL=extraOps.js.map
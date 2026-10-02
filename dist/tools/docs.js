import { z } from "zod";
import { revitRequest } from "../services/revitClient.js";
const LONG = 600_000;
const txt = (o) => ({ content: [{ type: "text", text: JSON.stringify(o, null, 2) }] });
const err = (e) => ({ content: [{ type: "text", text: `Error: ${e instanceof Error ? e.message : e}` }] });
const docArg = z.string().optional().describe("Target document: title or part of its path. Omit = active document");
export function registerDocTools(server) {
    server.registerTool("revit_document_info", {
        title: "Document Info",
        description: `Report one open document (by title/path fragment, or the active one): path, unsaved changes, workshared, Revit links (loaded or not), project base point shared coordinates (TWD97 m, angle to true north), and the list of open documents.`,
        inputSchema: z.object({ document: docArg }).strict(),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async ({ document }) => {
        try {
            return txt(await revitRequest("get", "/documents/info", { document }));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_save_document", {
        title: "Save Document",
        description: `Save an open document in place (Ctrl+S equivalent), by title/path fragment; does not need to be the active document.
Workshared local files are saved locally only — this never synchronizes with central. Refuses a central model itself and never-saved documents.`,
        inputSchema: z.object({ document: docArg }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async ({ document }) => {
        try {
            return txt(await revitRequest("post", "/documents/save", undefined, { document }, LONG));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_activate_document", {
        title: "Activate Document",
        description: `Make an already-open document the active one, so the other revit_* tools act on it.`,
        inputSchema: z.object({ document: z.string().describe("Title or path fragment of an open document") }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async ({ document }) => {
        try {
            return txt(await revitRequest("post", "/documents/activate", undefined, { document }, LONG));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_link_revit", {
        title: "Link Revit Model",
        description: `Link a .rvt into a document (default placement origin-to-origin; "shared" = by shared coordinates), optionally acquire its shared coordinates.
Revit refuses to link a file that is open in the same session: closeIfOpen=true closes it first, only when it has no unsaved changes.
Reuses an existing link of the same file instead of placing a second copy.`,
        inputSchema: z.object({
            document: docArg,
            path: z.string().describe("Full path of the .rvt to link"),
            placement: z.enum(["origin", "shared"]).default("origin"),
            acquireCoordinates: z.boolean().default(false),
            closeIfOpen: z.boolean().default(false),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (a) => {
        try {
            return txt(await revitRequest("post", "/links/revit", undefined, a, LONG));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_clear_model", {
        title: "Clear Model Elements",
        description: `Delete model element instances (walls, floors, doors, furniture, rooms, model groups, site, mass…) from a document — e.g. the sample building that ships inside a project template. Views, sheets, levels, grids, annotations and types are kept.
apply=false (default) only counts per category; apply=true deletes in one transaction, auto-resolving Revit errors and dismissing warnings.
Optional categories: list of OST_ names to restrict the set.`,
        inputSchema: z.object({
            document: docArg,
            categories: z.array(z.string()).optional(),
            apply: z.boolean().default(false),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    }, async (a) => {
        try {
            return txt(await revitRequest("post", "/documents/clear-model", undefined, a, LONG));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_open_document", {
        title: "Open Document",
        description: `Open a .rvt (local path or UNC network path) in the running Revit and make it the active document. If it is already open it is simply activated.
Opening never closes or saves any other open document. Large models can take a few minutes.`,
        inputSchema: z.object({
            path: z.string().describe("Full path of the .rvt to open"),
            audit: z.boolean().default(false).describe("Open with Audit"),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (a) => {
        try {
            return txt(await revitRequest("post", "/documents/open", undefined, a, LONG));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_list_design_options", {
        title: "List Design Options",
        description: `List design option sets and their options in a document: ids, names, which is primary, which is the ACTIVE option, and how many model elements each option (and the main model) holds.
Revit's API cannot create option sets/options, switch the active option, or move elements between options; those are UI-only. Elements created through revit_* tools land in the currently active option.`,
        inputSchema: z.object({ document: docArg }).strict(),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async ({ document }) => {
        try {
            return txt(await revitRequest("get", "/design-options", { document }));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_select_elements", {
        title: "Select Elements",
        description: `Select elements by id in the Revit window of the ACTIVE document (replaces the current selection), optionally zooming to them.
Use before a UI-only command such as Manage > Design Options > Add to Set.`,
        inputSchema: z.object({
            document: docArg,
            elementIds: z.array(z.number().int()).min(1).max(5000),
            zoom: z.boolean().default(false),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (a) => {
        try {
            return txt(await revitRequest("post", "/selection", undefined, a, LONG));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_mass_boxes", {
        title: "Create Mass Boxes",
        description: `Create conceptual masses (one Metric Mass family per box: extruded rectangle or polygon loop) in a project, optionally creating/updating levels and adding mass floors so floor areas are reported.
Coordinates mm in project internal coordinates; zMin/zMax are absolute elevations. replace=true (default) deletes same-named mass families first.
Instances land in the currently active design option.`,
        inputSchema: z.object({
            document: docArg,
            boxes: z.array(z.object({
                name: z.string().describe("Family name, unique per box"),
                comment: z.string().optional(),
                xMin: z.number().optional(), yMin: z.number().optional(),
                xMax: z.number().optional(), yMax: z.number().optional(),
                loop: z.array(z.array(z.number()).length(2)).optional().describe("Polygon [[x,y],...] mm; overrides the rectangle"),
                zMin: z.number(), zMax: z.number(),
                massFloors: z.array(z.string()).optional().describe("Level names to cut mass floors at"),
            })).min(1),
            levels: z.array(z.object({ name: z.string(), elevationMm: z.number() })).optional(),
            familyFolder: z.string().optional(),
            replace: z.boolean().default(true),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, async (a) => {
        try {
            return txt(await revitRequest("post", "/mass/boxes", undefined, a, LONG));
        }
        catch (e) {
            return err(e);
        }
    });
}
//# sourceMappingURL=docs.js.map
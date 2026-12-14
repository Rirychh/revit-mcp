import { z } from "zod";
import { revitRequest } from "../services/revitClient.js";
import { applyArg } from "../services/preflight.js";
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
Reuses an existing link of the same file instead of placing a second copy.
Before linking it checks the file is reachable and that free RAM >= max(4096 MB, 3 × file size); otherwise it refuses (a large link on low memory can crash Revit). Save/sync first. worksets="none" links with all worksets closed (much less memory). force=true skips the checks.`,
        inputSchema: z.object({
            document: docArg,
            path: z.string().describe("Full path of the .rvt to link"),
            placement: z.enum(["origin", "shared"]).default("origin"),
            acquireCoordinates: z.boolean().default(false),
            closeIfOpen: z.boolean().default(false),
            worksets: z.enum(["all", "none"]).default("all").describe("all = open worksets as in central; none = close all worksets (less memory)"),
            minFreeRamMb: z.number().int().positive().optional().describe("refuse when free RAM (MB) is below this; default max(4096, 3 × file size)"),
            force: z.boolean().default(false).describe("skip the reachability / memory checks"),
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
Opening never closes or saves any other open document. Large models can take a few minutes.
Central (workshared) files: by default (local="auto") a NEW LOCAL copy is created first, like Revit's "Create New Local", and that local is opened — default path My Documents\\{name}_{Revit user}.rvt. If that file already exists it is kept and a timestamped new local is made instead (overwriteLocal=true deletes and recreates it). local="none" opens the central file itself (do not save on it).
An existing stale local of the same model is never reused automatically; to update an already-open local use revit_reload_latest.`,
        inputSchema: z.object({
            path: z.string().describe("Full path of the .rvt to open"),
            audit: z.boolean().default(false).describe("Open with Audit"),
            local: z.enum(["auto", "new", "none"]).default("auto").describe("central files: auto/new = create new local and open it; none = open central itself"),
            localPath: z.string().optional().describe("full path for the new local; default My Documents\\{name}_{user}.rvt"),
            localFolder: z.string().optional().describe("folder for the new local (file name stays {name}_{user}.rvt)"),
            overwriteLocal: z.boolean().default(false).describe("delete and recreate an existing local of the same name (refused while it is open)"),
            worksets: z.enum(["all", "none"]).default("all").describe("none = open with all worksets closed (less memory)"),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, async (a) => {
        try {
            return txt(await revitRequest("post", "/documents/open", undefined, a, LONG));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_undo_history", {
        title: "Undo History",
        description: `List the active document's undo / redo stack as seen by the add-in: step name, whether an MCP call made it (byMcp) or the user did it in Revit, time, and the last undo event. undo[0] is the next step Undo would revert.
Only steps since the add-in loaded (or since the last sync / reload latest, which clear Revit's own undo list) are known.`,
        inputSchema: z.object({
            document: docArg,
            limit: z.number().int().min(1).max(50).default(15).describe("entries to list per stack"),
        }).strict(),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async ({ document, limit }) => {
        try {
            return txt(await revitRequest("get", "/undo/history", { document, limit }));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_undo", {
        title: "Undo / Redo (Revit Ctrl+Z / Ctrl+Y)",
        description: `Undo (or redo=true: redo) the last steps of the ACTIVE document, exactly like Revit's Undo button — use it to reverse an MCP change that turned out wrong (e.g. a mistaken delete).
apply=false (default) previews which steps would be reverted; apply=true runs them one at a time and confirms each from Revit's own undo event.
By default refuses when a step to revert was done by the user in Revit (not by MCP); pass allowUserActions=true only when the user asked for that.
Limits: only the active document; only steps since the add-in loaded / last sync; Revit must be idle (no command or dialog open), and the active view must allow undo (Revit greys out Undo on some sheet views — switch to a plan view if it is refused). Syncing with central clears Revit's undo list, so undo before syncing.`,
        inputSchema: z.object({
            document: docArg,
            steps: z.number().int().min(1).max(20).default(1).describe("how many steps to undo / redo"),
            redo: z.boolean().default(false).describe("true = redo instead of undo"),
            allowUserActions: z.boolean().default(false).describe("also revert steps the user did in Revit"),
            apply: applyArg,
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, async ({ document, steps, redo, allowUserActions, apply }) => {
        try {
            const hist = (h) => h?.data ?? h;
            const h0 = hist(await revitRequest("get", "/undo/history", { document, limit: Math.max(steps, 5) }));
            const stack = (redo ? h0.redo : h0.undo) ?? [];
            const planned = stack.slice(0, steps);
            const blocked = planned.filter((s) => !s.byMcp);
            const verb = redo ? "redo" : "undo";
            if (!apply) {
                return txt({
                    preview: true, op: verb, document: h0.document, requested: steps,
                    willRevert: planned, available: redo ? h0.redoCount : h0.undoCount,
                    blockedByUserActions: !allowUserActions && blocked.length > 0 ? blocked : undefined,
                    trackedSince: h0.trackedSince,
                    note: planned.length < steps
                        ? `Only ${planned.length} step(s) are known; older ones must be undone in Revit by hand.`
                        : "Run again with apply=true to execute.",
                });
            }
            if (planned.length === 0)
                return err(`Nothing to ${verb} (no known steps since ${h0.trackedSince}).`);
            const done = [];
            for (const step of planned) {
                const r = hist(await revitRequest("post", "/undo", undefined, { document, redo, expectSeq: step.seq, allowUserActions }, LONG));
                const before = r?.eventSeqBefore ?? 0;
                const want = redo ? "TransactionRedone" : "TransactionUndone";
                let ev = null;
                for (let i = 0; i < 60 && !ev; i++) {
                    await new Promise((res) => setTimeout(res, 300));
                    const h = hist(await revitRequest("get", "/undo/history", { document, limit: 1 }));
                    if ((h?.lastEvent?.seq ?? 0) > before && h.lastEvent.op === want)
                        ev = h.lastEvent;
                }
                if (!ev) {
                    return txt({ applied: done.length > 0, op: verb, completed: done, stoppedAt: step,
                        error: `Revit did not report the ${verb} within 18 s — it may be busy or a dialog is open. Check the model before retrying.` });
                }
                done.push({ step: step.name, seq: step.seq, revitReported: ev.names });
            }
            return txt({ applied: true, op: verb, completed: done,
                note: `${done.length} step(s) ${redo ? "redone" : "undone"}. Use revit_undo with redo=${!redo} to reverse.` });
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_reload_latest", {
        title: "Reload Latest (from central)",
        description: `Reload Latest for a workshared LOCAL file: pull changes others have synchronized to central into this local, without sending your own changes and without saving (Collaborate > Reload Latest).
Use it before editing a local that was opened from an older copy. Refuses non-workshared documents and the central file itself. To send your changes use revit_sync_with_central.`,
        inputSchema: z.object({ document: docArg }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async ({ document }) => {
        try {
            return txt(await revitRequest("post", "/documents/reload-latest", undefined, { document }, LONG));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_save_as_central", {
        title: "Save As New Central (rename / move a central model)",
        description: `另存並設為中央檔（檔案 > 另存新檔 > 選項 >「另存後使此成為中央模型」）。用來把工作共用中央檔改名或搬位置。
document 可以是該模型的本機檔或中央檔本身；path 是新中央檔完整路徑（.rvt）。舊中央檔不刪不動。
apply=false（預設）只預檢：目前路徑、舊中央、新路徑是否已存在、資料夾是否存在、有無未存變更、其他開著的模型中哪些連結指向舊中央檔。
apply=true 執行後，目前開著的文件會變成新中央檔本身：要先關閉，再用 revit_open_document 從新中央檔建本機檔；其他模型指向舊中央的連結用 revit_link_load（reload-from-path）改指新檔。同事的舊本機檔不能再同步，執行前先請大家同步並放掉權限。
目標檔已存在時拒絕，除非 overwrite=true。`,
        inputSchema: z.object({
            document: docArg,
            path: z.string().describe("新中央檔完整路徑（.rvt，可用 UNC 網路路徑）"),
            overwrite: z.boolean().default(false).describe("目標檔已存在時覆蓋"),
            maximumBackups: z.number().int().min(1).max(100).optional().describe("備份數上限，預設 20"),
            apply: z.boolean().default(false).describe("false=預檢(不存檔),true=執行"),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, async (a) => {
        try {
            return txt(await revitRequest("post", "/documents/save-as-central", undefined, a, LONG));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_list_design_options", {
        title: "List Design Options",
        description: `List design option sets and their options in a document: ids, names, which is primary, which is the ACTIVE option, and how many model elements each option (and the main model) holds.
Revit's API cannot create option sets/options, or switch the active option; those are UI-only. To move elements into the active option use revit_move_to_design_option. Elements created through revit_* tools land in the currently active option.`,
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
    server.registerTool("revit_move_to_design_option", {
        title: "Move Elements Into Active Design Option",
        description: `Move model elements into the design option that is currently ACTIVE (the user switches it in Revit's status-bar Design Options dropdown; the API cannot).
Works like the UI "Add to Set": copies each element in place (copies land in the active option), then deletes the originals, in one transaction that rolls back on any error.
Element ids change; tags/dimensions hosted on the originals are deleted with them. Grids, levels, reference planes, view-specific elements (detail lines, annotations), pinned and grouped elements are skipped with a reason.
apply=false (default) reports target option, count to move, skips and how many tags/dimensions would be lost. Check the active option with revit_list_design_options first.`,
        inputSchema: z.object({
            document: docArg,
            elementIds: z.array(z.number().int()).min(1).max(5000),
            apply: z.boolean().default(false).describe("false=預檢(不改模型),true=執行"),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    }, async (a) => {
        try {
            return txt(await revitRequest("post", "/design-options/move", undefined, a, LONG));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_add_to_design_option", {
        title: "Add Elements To Design Option (native Add to Set)",
        description: `Put model elements into a design option with Revit's own "Manage > Design Options > Add to Set" command — no need to switch the active option first.
Selects the elements, posts the command, then (when optionName is given) ticks only that option in the dialog via UI Automation and presses OK. If the dialog can't be handled unambiguously it is left open for the user.
Grids/levels/reference planes, view-specific and grouped elements are skipped with a reason. apply=false (default) only reports what would be added.
Afterwards check with revit_list_design_options. Prefer this over revit_move_to_design_option.`,
        inputSchema: z.object({
            document: docArg,
            elementIds: z.array(z.number().int()).min(1).max(5000),
            optionName: z.string().optional().describe("目標選項名稱（例：結構）；省略=對話框留給使用者勾選"),
            apply: z.boolean().default(false).describe("false=預檢(不改模型),true=執行"),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, async ({ optionName, ...a }) => {
        try {
            const r = await revitRequest("post", "/design-options/add-to-set", undefined, a, LONG);
            if (!a.apply || !optionName)
                return txt(r);
            const pid = r?.data?.pid ?? r?.pid;
            if (!pid)
                return txt({ revit: r, dialog: "拿不到 Revit pid，對話框請手動處理" });
            const { execFile } = await import("node:child_process");
            const { fileURLToPath } = await import("node:url");
            const path = await import("node:path");
            const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../scripts/add-to-set-dialog.ps1");
            const dialog = await new Promise((res) => execFile("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, "-RevitPid", String(pid), "-Option", optionName], { timeout: 40_000, windowsHide: true }, (e, so, se) => res((so || "").trim() || (e ? `error: ${e.message} ${se}` : ""))));
            let parsed = dialog;
            try {
                parsed = JSON.parse(dialog);
            }
            catch { }
            return txt({ revit: r, dialog: parsed });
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
            viewId: z.number().int().optional().describe("Open this view first, then select/zoom. Omitted: if all elements belong to one view (detail items, filled regions…) that view is opened"),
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
    server.registerTool("revit_select_category", {
        title: "Select All Of A Category",
        description: `Select every element of one or more categories in the ACTIVE document — whole project, or only what is visible in one view — optionally limited to one level.
Typical use: select all structural columns, then the user runs Manage > Design Options > Add to Set (UI-only; the API cannot move elements into an option).
Elements already in a design option are skipped by default (excludeInOptions).
apply=false (default) only reports the count per level; apply=true makes the selection in the Revit window.`,
        inputSchema: z.object({
            categories: z.array(z.string()).min(1).describe("OST_ names (OST_StructuralColumns) or display names (結構柱)"),
            viewId: z.number().int().optional().describe("Only elements visible in this view; omit = whole project"),
            levelName: z.string().optional(),
            excludeInOptions: z.boolean().default(true),
            zoom: z.boolean().default(false),
            apply: z.boolean().default(false),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (a) => {
        try {
            return txt(await revitRequest("post", "/selection/category", undefined, a, LONG));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_cad_wall_diff", {
        title: "Compare CAD Walls With Revit Walls (and build missing ones)",
        description: `Compare the wall lines of a DWG linked/imported into a plan view with the Revit walls visible in that view.
Reads the CAD geometry straight from Revit (already in model coordinates — no DXF export, no alignment), keeps layers whose name contains one of 'layers' (default ["WALL"]), pairs parallel double lines into centerlines + thickness, then reports:
  - newWalls: CAD walls with no visible Revit wall within matchTolMm (CAD has it, Revit doesn't)
  - obsoleteWalls: visible Revit walls with < 30% of their length near CAD wall lines (Revit has it, CAD doesn't)
  - partialWalls: Revit walls 30–85% covered, with the uncovered stretches (often a door opening — check before trimming)
Only walls VISIBLE in the view are considered, so walls hidden on purpose are never listed.
apply=false (default) changes nothing. apply=true creates the newWalls on the view's level: wallTypeName if given, otherwise the basic wall type whose width is closest to each CAD thickness; height = heightMm or the median height of this level's visible walls.
It never deletes anything — confirm obsoleteWalls with the user, then use revit_delete_elements.
Use region (mm) to work one zone at a time on big floors.`,
        inputSchema: z.object({
            viewId: z.number().int().describe("Plan view that shows the DWG (the DWG may be view-specific)"),
            cadName: z.string().optional().describe("Substring of the DWG name; omit = every DWG in the view"),
            layers: z.array(z.string()).optional().describe("Layer-name keywords, default [\"WALL\"]"),
            region: z.object({ minX: z.number(), minY: z.number(), maxX: z.number(), maxY: z.number() }).optional(),
            minThicknessMm: z.number().default(70),
            maxThicknessMm: z.number().default(650),
            angleTolDeg: z.number().default(1.0),
            matchTolMm: z.number().default(300),
            minLengthMm: z.number().default(300),
            maxResults: z.number().int().default(200),
            apply: z.boolean().default(false),
            wallTypeName: z.string().optional(),
            heightMm: z.number().optional(),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, async (a) => {
        try {
            return txt(await revitRequest("post", "/cad/wall-diff", undefined, a, LONG));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_cad_door_diff", {
        title: "Compare CAD Doors With Revit Doors",
        description: `Compare the door blocks of a DWG linked/imported into a plan view with the Revit doors visible in that view. Read-only.
Reads the CAD geometry straight from Revit (model coordinates), keeps layers whose name contains one of 'layers' (default ["DOOR"]) and not any of 'excludeLayers' (e.g. "$0$" to drop xref layers), clusters lines/arcs within gapMm into one door each, then reports:
  - cadOnly: CAD doors with no Revit door inside their box (+matchTolMm)
  - revitOnly: Revit doors with no CAD door block nearby
  - duplicates: Revit doors of the same type within dupTolMm of each other
Use region (mm) to work one zone at a time. Delete with revit_delete_elements after the user confirms.`,
        inputSchema: z.object({
            viewId: z.number().int().describe("Plan view that shows the DWG"),
            cadName: z.string().optional().describe("Substring of the DWG name; omit = every DWG in the view"),
            layers: z.array(z.string()).optional().describe("Layer-name keywords, default [\"DOOR\"]"),
            excludeLayers: z.array(z.string()).optional().describe("Skip layers containing these, e.g. [\"$0$\"]"),
            region: z.object({ minX: z.number(), minY: z.number(), maxX: z.number(), maxY: z.number() }).optional(),
            gapMm: z.number().default(150),
            minSizeMm: z.number().default(600),
            maxSizeMm: z.number().default(6000),
            matchTolMm: z.number().default(500),
            dupTolMm: z.number().default(100),
            maxResults: z.number().int().default(200),
        }).strict(),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (a) => {
        try {
            return txt(await revitRequest("post", "/cad/door-diff", undefined, a, LONG));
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
            apply: applyArg,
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
    server.registerTool("revit_list_documents", {
        title: "List Open Documents",
        description: `List every open, non-linked document: title, path, whether it is the active one, whether it has unsaved changes, whether it is a family file, whether it is workshared.
Use it to get the exact title for revit_close_document / revit_activate_document.`,
        inputSchema: z.object({}).strict(),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async () => {
        try {
            return txt(await revitRequest("get", "/documents"));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_close_document", {
        title: "Close Document",
        description: `Close an open document.
⚠ 這是破壞性操作：force=true 會丟棄所有未存檔的變更且無法復原。dryRun=true（預設）只回報將關閉什麼；確認後才用 dryRun=false 真的關閉。
title must be EXACTLY Document.Title or Document.PathName (no substring matching) — get it from revit_list_documents.
Args:
  - title: exact document title or full path
  - save: save before closing (default false)
  - force: discard unsaved changes (default false)
  - dryRun: true = preview (default); false = actually close
  - switchActive: close the active document by switching to another open document first`,
        inputSchema: z.object({
            title: z.string().min(1).describe("Exact Document.Title or full path"),
            save: z.boolean().default(false),
            force: z.boolean().default(false),
            dryRun: z.boolean().default(true),
            switchActive: z.boolean().default(false).describe("If the target is the active document, first switch to another open document, then close it"),
            switchTo: z.string().optional().describe("With switchActive: title fragment of the document to switch to (default: first other open document)"),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    }, async (a) => {
        try {
            return txt(await revitRequest("post", "/documents/close", undefined, a, LONG));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_sync_status", {
        title: "Worksharing Status",
        description: `Report worksharing status of the active document: whether it is workshared, the central file path, the current user, and whether there are unsaved changes.
Call this before revit_sync_with_central.`,
        inputSchema: z.object({}).strict(),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async () => {
        try {
            return txt(await revitRequest("get", "/sync/status"));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_sync_with_central", {
        title: "Synchronize with Central",
        description: `Synchronize a workshared model with its central file, optionally saving the local file and relinquishing borrowed worksets.
⚠⚠ 這是最危險的一支：apply=true 會直接寫入中央模型，變更對團隊所有人立即可見，而且無法復原（沒有 undo）。
一定要先用 apply=false 看它會做什麼、並明確向使用者取得同意後才執行。先用 revit_sync_status 確認這個檔真的是工作共用的本機檔。
Args:
  - apply: false = 只回報將做什麼（預設）；true = 真的同步寫入中央檔
  - comment: sync comment
  - relinquish: relinquish all borrowed worksets after sync (default true)
  - compact: compact the central file (slower, default false)
  - saveLocalBefore / saveLocalAfter: save the local file before / after sync (default true)`,
        inputSchema: z.object({
            apply: z.boolean().default(false),
            comment: z.string().default(""),
            relinquish: z.boolean().default(true),
            compact: z.boolean().default(false),
            saveLocalBefore: z.boolean().default(true),
            saveLocalAfter: z.boolean().default(true),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    }, async (a) => {
        try {
            return txt(await revitRequest("post", "/sync", undefined, a, 30 * 60 * 1000));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_link_cad", {
        title: "Link CAD (DWG) files",
        description: `Link DWG files into the floor plan of a given level.
apply=false（預設）只預檢，回報請求內容；確認路徑與樓層後用 apply=true 連結。
Args:
  - document: target document keyword; omit = active document
  - paths: full paths of the DWGs to link
  - level: which level's floor plan to link into
  - thisViewOnly: visible in that view only (default false)
  - pin: pin the link after placing (default true)
  - apply: false = preflight only (default); true = link`,
        inputSchema: z.object({
            document: docArg,
            paths: z.array(z.string().min(1)).min(1).describe("Full paths of the DWG files"),
            level: z.string().optional().describe("Level whose floor plan the CAD is linked into"),
            thisViewOnly: z.boolean().default(false),
            pin: z.boolean().default(true),
            apply: applyArg,
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, async (a) => {
        try {
            return txt(await revitRequest("post", "/links/cad", undefined, a, LONG));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_move_link", {
        title: "Move a Revit link instance",
        description: `Move one Revit link instance, and optionally acquire its shared coordinates / set the project base point elevation.
apply=false（預設）只預檢，回報請求內容；確認後用 apply=true 執行。
nameContains must match EXACTLY ONE link, otherwise the handler refuses (deliberate protection against moving the wrong link).
Args:
  - document: target document keyword; omit = active document
  - nameContains: link name keyword, must match exactly one link
  - dxMm / dyMm / dzMm: translation in mm (default 0)
  - acquireCoordinates: acquire shared coordinates from the link (default false)
  - setElevationM: set the project base point elevation (m)
  - bySharedCoordinates: true＝依共用座標放置（等同 Revit「依共用座標」定位），dx/dy/dz 忽略；回報實際位移與旋轉角
  - apply: false = preflight only (default); true = execute`,
        inputSchema: z.object({
            document: docArg,
            nameContains: z.string().optional().describe("Link name keyword; must match exactly one link"),
            dxMm: z.number().default(0),
            dyMm: z.number().default(0),
            dzMm: z.number().default(0),
            acquireCoordinates: z.boolean().default(false),
            setElevationM: z.number().optional(),
            bySharedCoordinates: z.boolean().default(false).describe("true＝依共用座標放置連結（忽略 dx/dy/dz）"),
            apply: applyArg,
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, async (a) => {
        try {
            return txt(await revitRequest("post", "/links/move", undefined, a, LONG));
        }
        catch (e) {
            return err(e);
        }
    });
}
//# sourceMappingURL=docs.js.map
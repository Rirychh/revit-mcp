import { z } from "zod";
import { revitRequest } from "../services/revitClient.js";
const ok = (d) => ({ content: [{ type: "text", text: "```json\n" + JSON.stringify(d, null, 2) + "\n```" }], structuredContent: d });
const errOut = (e) => ({ content: [{ type: "text", text: `Error: ${e instanceof Error ? e.message : e}` }] });
const docArg = z.string().optional().describe("目標文件名關鍵字；省略＝作用中文件");
const LONG = 30 * 60 * 1000;
export function registerSiteTools(server) {
    // ── revit_get_property_lines ────────────────────────────────────────────
    server.registerTool("revit_get_property_lines", {
        title: "Read native Property Line geometry",
        description: `Read every native Revit property line (地界線) in the active model: its curves in order, arcs tessellated to maxSegMm, plus one chained point list (chain) and whether it closes.
Coordinates are mm, internal coordinates (same as revit_list_elements / revit_create_floors), so chain can be fed straight to revit_create_floors as an outer boundary.`,
        inputSchema: z.object({
            maxSegMm: z.number().positive().optional().describe("Max chord length when tessellating arcs (default 2000)"),
        }).strict(),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (a) => {
        try {
            return ok(await revitRequest("get", "/site/property-lines", a, undefined, LONG));
        }
        catch (e) {
            return errOut(e);
        }
    });
    // ── revit_get_floor_boundaries ──────────────────────────────────────────
    server.registerTool("revit_get_floor_boundaries", {
        title: "Read floor sketch boundaries",
        description: `Read the sketch boundary loops of floors, by ids and/or levelName (max 500 floors).
Each floor returns its loops as point lists in mm (internal coordinates, same as revit_create_floors), arcs tessellated to maxSegMm, with areaM2 per loop — the largest loop is the outer boundary, the rest are openings. Also returns type, level, offset and created/demolished phase.
Use it to reuse a floor outline as an opening or boundary for revit_create_floors.`,
        inputSchema: z.object({
            ids: z.array(z.number().int()).optional().describe("Floor element ids"),
            levelName: z.string().optional().describe("Only floors on this level"),
            maxSegMm: z.number().positive().optional().describe("Max chord length for arcs (default 2000)"),
        }).strict(),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (a) => {
        if (!a.ids?.length && !a.levelName)
            return errOut("需要 ids 或 levelName");
        const q = { levelName: a.levelName, maxSegMm: a.maxSegMm };
        if (a.ids?.length)
            q.ids = a.ids.join(",");
        try {
            return ok(await revitRequest("get", "/floors/boundary", q, undefined, LONG));
        }
        catch (e) {
            return errOut(e);
        }
    });
    // ── revit_create_toposolid ──────────────────────────────────────────────
    server.registerTool("revit_create_toposolid", {
        title: "Create Toposolid (地形實體)",
        description: `Create a Toposolid (地形實體, Revit 2024+) — use this for site / ground, not revit_create_floors.
Boundary, pick one:
  - outer: [[x,y],...] mm, internal coordinates (same as revit_create_floors); openings: inner loops cut out
  - fromPropertyLine=true: use the model's property line (地界線) chained into one closed loop
cutByIds: after creating, apply Cut Geometry (切割幾何) so these elements (floors, walls, masses…) cut the toposolid — e.g. the building's lowest floors to remove its footprint. Elements that cannot cut are listed in cutFailed.
apply=false (default) is a preflight: level, type, point count, area and the available ToposolidTypes, no change. apply=true creates it in one transaction.`,
        inputSchema: z.object({
            levelName: z.string().min(1).describe("Level to host the toposolid"),
            outer: z.array(z.array(z.number()).min(2).max(3)).min(3).optional().describe("Outer boundary [[x,y],...] mm"),
            openings: z.array(z.array(z.array(z.number()).min(2).max(3)).min(3)).optional().describe("Inner loops to cut out"),
            fromPropertyLine: z.boolean().default(false).describe("Use the model's property line as the outer boundary"),
            typeName: z.string().optional().describe("ToposolidType name (or part of it); omit = first available"),
            heightOffsetMm: z.number().default(0).describe("Height offset from level, mm"),
            cutByIds: z.array(z.number().int()).optional().describe("Elements that should cut the toposolid (Cut Geometry)"),
            minSegmentMm: z.number().positive().default(2).describe("Drop edges shorter than this"),
            apply: z.boolean().default(false).describe("false = preflight, true = create"),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, async (a) => {
        if (!a.fromPropertyLine && !a.outer)
            return errOut("需要 outer 或 fromPropertyLine=true");
        try {
            return ok(await revitRequest("post", "/site/toposolid", undefined, a, LONG));
        }
        catch (e) {
            return errOut(e);
        }
    });
    // ── revit_edit_toposolid ────────────────────────────────────────────────
    server.registerTool("revit_edit_toposolid", {
        title: "Edit Toposolid shape / cut",
        description: `Edit an existing Toposolid (地形實體): add elevation points (形狀編輯) and/or make elements cut it (切割幾何).
points: [[x,y,z],...] mm — x,y internal coordinates, z = top height RELATIVE TO THE TOPOSOLID'S LEVEL in mm (e.g. GL=0 and design elevation 101.26 m with GL=100.00 m → z=1260). Points outside the toposolid or inside an opening fail and are listed in pointFailed.
resetShape: clear existing shape points first. cutByIds: elements (floors, walls…) that cut the toposolid.
apply=false (default) = preflight; apply=true edits in one transaction and returns top/bottom Z.`,
        inputSchema: z.object({
            id: z.number().int().describe("Toposolid element id"),
            points: z.array(z.array(z.number()).length(3)).optional().describe("[[x,y,z],...] mm, z relative to level"),
            resetShape: z.boolean().default(false),
            cutByIds: z.array(z.number().int()).optional(),
            apply: z.boolean().default(false),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, async (a) => {
        try {
            return ok(await revitRequest("post", "/site/toposolid/edit", undefined, a, LONG));
        }
        catch (e) {
            return errOut(e);
        }
    });
    // ── revit_floor_shape_points ────────────────────────────────────────────
    server.registerTool("revit_floor_shape_points", {
        title: "Floor shape points (sloped floor)",
        description: `樓板形狀編輯（修改子元素），用來把平樓板做成斜板／不規則坡面，仍然是「樓板」品類、照常進樓板面積明細表（面積為水平投影）。
points: [[x,y,zMm],...] — x,y 為內部座標 mm（同 revit_create_floors）；zMm = 頂面高程，相對樓板所在樓層（mm）。例：1FL 樓層高程 +2000、要做到 +1300 → zMm = -700。
點距離既有形狀頂點（含邊界角點）≤ vertexTolMm（預設 50）時改該頂點高程；其餘點在樓板內新增。點在外框外或開口內列在 failed，不影響其他點。
resetShape=true 先清掉既有形狀點。做坡面時把邊界每個角點都給高程，中間再加點。
apply=false（預設）只預檢：回報會改幾個頂點、新增幾點、哪些點在樓板外；apply=true 在一個交易內執行。
相近：地形實體的高程點用 revit_edit_toposolid。`,
        inputSchema: z.object({
            floorId: z.number().int().describe("Floor element id"),
            points: z.array(z.array(z.number()).length(3)).optional().describe("[[x,y,zMm],...] mm, zMm relative to the floor's level"),
            resetShape: z.boolean().default(false),
            vertexTolMm: z.number().positive().default(50),
            apply: z.boolean().default(false),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, async (a) => {
        try {
            return ok(await revitRequest("post", "/floors/shape-points", undefined, a, LONG));
        }
        catch (e) {
            return errOut(e);
        }
    });
    // ── revit_toposolid_type ────────────────────────────────────────────────
    server.registerTool("revit_toposolid_type", {
        title: "Toposolid type: thickness + variable layer",
        description: `Duplicate a ToposolidType (地形實體類型), set its total thickness and mark the thickest core layer as Variable (可變) so the bottom stays flat while the top follows shape points. Optionally assign the new type to toposolids.
With a variable layer the bottom sits at (level + offset − thicknessMm); e.g. thicknessMm 300 on GL → bottom fixed at GL−300.
apply=false (default) = preflight (shows source layers); apply=true creates/updates the type and assigns it.`,
        inputSchema: z.object({
            sourceType: z.string().optional().describe("Source ToposolidType name; omit = first"),
            newName: z.string().optional().describe("New type name; reused if it exists"),
            thicknessMm: z.number().positive().optional().describe("Total thickness mm"),
            variable: z.boolean().default(true),
            assignToIds: z.array(z.number().int()).optional().describe("Toposolid ids to switch to the new type"),
            apply: z.boolean().default(false),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (a) => {
        try {
            return ok(await revitRequest("post", "/site/toposolid/type", undefined, a, LONG));
        }
        catch (e) {
            return errOut(e);
        }
    });
    // ── revit_create_property_line ──────────────────────────────────────────
    server.registerTool("revit_create_property_line", {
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
            points: z.array(z.array(z.number()).min(2).max(3)).min(3).optional().describe("Vertices [[x,y],...] in mm"),
            cadLink: z.string().optional().describe("Part of the CAD link/import name"),
            layer: z.string().optional().describe("CAD layer holding the boundary"),
            name: z.string().default("基地").describe("Label used in group name and comments"),
            lineStyleName: z.string().default("地界線").describe("Line style (subcategory of Lines)"),
            colorRgb: z.array(z.number().int().min(0).max(255)).length(3).optional().describe("Line style colour when it is created"),
            lineWeight: z.number().int().min(1).max(16).optional().describe("Projection line weight when the style is created"),
            elevationMm: z.number().default(0).describe("Elevation of the lines in mm"),
            group: z.boolean().default(true),
            replace: z.boolean().default(true),
            apply: z.boolean().default(false).describe("false = preview, true = create"),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (args) => {
        try {
            if (!args.points && !args.layer)
                return { content: [{ type: "text", text: "Error: 請提供 points 或 layer 其中之一。" }] };
            const r = await revitRequest("post", "/site/property-line", undefined, args);
            const lines = [
                `# 地界線（替代元素）— ${r.applied ? "已建立" : "預覽"}`,
                `- 名稱：${r.name}　來源：${r.source}　線型：${r.lineStyle}`,
                `- 頂點：${r.vertexCount}　面積：${r.areaM2} ㎡　周長：${r.perimeterM} m`,
                `- 自相交：${r.selfIntersecting ? `是 ✘（${r.crossings.map(c => c.join("×")).join(", ")}）` : "否 ✔"}`,
            ];
            if (r.applied) {
                lines.push(`- 模型線：${r.curveIds.length} 條${r.replaced ? `（取代舊線 ${r.replaced} 條）` : ""}`);
                if (r.groupId)
                    lines.push(`- 群組：${r.groupName}（id ${r.groupId}）`);
            }
            else {
                lines.push(`- 頂點（mm）：${r.verticesMm.map(v => `(${v[0]}, ${v[1]})`).join(" ")}`);
                lines.push(`\n> 這是預覽。確認後加 apply=true 才會建立。`);
            }
            if (r.warnings.length)
                lines.push(`- 警告：${r.warnings.join("; ")}`);
            return { content: [{ type: "text", text: lines.join("\n") }], structuredContent: r };
        }
        catch (e) {
            return { content: [{ type: "text", text: `Error: ${e instanceof Error ? e.message : e}` }] };
        }
    });
    // ── revit_simplify_site ──────────────────────────────────────────────────
    server.registerTool("revit_simplify_site", {
        title: "Simplify site model (DirectShape + Toposolid)",
        description: `基地模精簡：DirectShape 共平面三角面合併＋Toposolid 格網減點，用來把動輒數十萬面的基地模拉回可操作的量。
⚠ apply=true 會重建幾何並直接寫入模型，原始三角面無法還原（Ctrl+Z 以外沒有退路）—— 先用 apply=false 預檢並向使用者確認，大模型建議先存檔。
每次呼叫（含預檢）都會把進度寫到 %TEMP%\\mcp_site_simplify.log。大模型可能跑很久（本工具逾時設 30 分鐘）。
Args:
  - document: 目標文件名關鍵字；省略＝作用中文件
  - applicationId: 只處理這個 applicationId 的 DirectShape（預設 2629_RiR_site）
  - angleDeg / distMm: 共平面判定的角度（預設 1 度）與距離（預設 5mm）容差
  - topoCellM: Toposolid 減點格網邊長（m，預設 45）；<=0 ＝跳過地形
  - limit: 最多處理幾個元素；0 ＝不限（預設 0）
  - apply: false = 預檢（只回報將精簡什麼，不改模型）；確認後再用 true 執行`,
        inputSchema: z.object({
            document: docArg,
            applicationId: z.string().default("2629_RiR_site"),
            angleDeg: z.number().default(1),
            distMm: z.number().default(5),
            topoCellM: z.number().default(45),
            limit: z.number().int().min(0).default(0),
            apply: z.boolean().default(false),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    }, async (a) => { try {
        return ok(await revitRequest("post", "/site/simplify", undefined, a, LONG));
    }
    catch (e) {
        return errOut(e);
    } });
    // ── revit_site_directshapes ──────────────────────────────────────────────
    server.registerTool("revit_site_directshapes", {
        title: "Query / delete site DirectShape elements",
        description: `查詢（apply=false，唯讀）或刪除（apply=true）符合條件的 DirectShape 基地模元素。
⚠ apply=true 會直接刪除所有符合條件的 DirectShape，沒有第二層確認，Ctrl+Z 以外無法還原。務必先用 apply=false 看清單。
⚠⚠ 範圍過濾是 all-or-nothing：minX / minY / maxX / maxY 必須四個都給才生效。只給三個的話 handler 會整段忽略範圍過濾 ——
在 apply=true 下那就等於「刪掉全部符合其他條件的元素」。本工具因此在送出前自行檢查：只給一部分就直接擋下不送請求。
另外注意此路由的 applicationId 沒有預設值：什麼過濾條件都不給就是「全部」。
Args:
  - document: 目標文件名關鍵字；省略＝作用中文件
  - applicationId / dataIdPrefix / commentPrefix / nameContains: 過濾條件
  - minX / minY / maxX / maxY: 範圍過濾（mm），四個都要給
  - limit: 最多回報／處理幾個（預設 200）
  - apply: false = 只查詢（預設）；true = 刪除符合的元素`,
        inputSchema: z.object({
            document: docArg,
            applicationId: z.string().optional(),
            dataIdPrefix: z.string().optional(),
            commentPrefix: z.string().optional(),
            nameContains: z.string().optional(),
            minX: z.number().optional(), minY: z.number().optional(),
            maxX: z.number().optional(), maxY: z.number().optional(),
            limit: z.number().int().min(1).default(200),
            apply: z.boolean().default(false),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    }, async (a) => {
        const bounds = [a.minX, a.minY, a.maxX, a.maxY];
        const given = bounds.filter((v) => v !== undefined).length;
        if (given > 0 && given < 4)
            return errOut("範圍過濾必須 minX / minY / maxX / maxY 四個都給。" +
                "只給一部分的話 Revit 端會整段忽略範圍過濾，apply=true 時會變成「全部刪」—— 所以這裡直接擋下，不送請求。");
        try {
            return ok(await revitRequest("post", "/site/directshapes", undefined, a, LONG));
        }
        catch (e) {
            return errOut(e);
        }
    });
    // ── revit_draw_cad_lines ─────────────────────────────────────────────────
    server.registerTool("revit_draw_cad_lines", {
        title: "Draw CAD polylines as Revit model lines",
        description: `把外部轉出的 CAD 折線座標畫成 Revit 模型線，每條線的註解寫成 CAD:{tag}|{style}，方便整批辨識與取代。
⚠ 這支會刪東西：replace 預設 true，會先刪掉所有註解以 CAD:{tag}| 開頭的既有 CurveElement；removeCadLinks 還會刪掉名稱符合的 CADLinkType。
apply=true 才會真的寫入／刪除；先用 apply=false 預檢並向使用者確認 tag 與 removeCadLinks。
Args:
  - document: 目標文件名關鍵字；省略＝作用中文件
  - elevationMm: 模型線高程（mm，預設 0）
  - tag: 註解標籤，用來辨識／取代這批線（預設 "cad"）
  - replace: 先刪掉同 tag 的既有線（預設 true）
  - styles: [{name, rgb?, weight?, dash?}] 線型式定義，不存在就建立
  - curves: [{pts: [[x,y],...], style?, closed?}]（mm）；少於 2 點的會被跳過
  - removeCadLinks: 要一併刪除的 CADLinkType 名稱關鍵字
  - apply: false = 預檢（不改模型）；確認後再用 true 執行`,
        inputSchema: z.object({
            document: docArg,
            elevationMm: z.number().default(0),
            tag: z.string().default("cad"),
            replace: z.boolean().default(true),
            styles: z.array(z.object({
                name: z.string().min(1),
                rgb: z.array(z.number().int().min(0).max(255)).length(3).optional().describe("顏色；省略＝灰 128,128,128"),
                weight: z.number().int().optional().describe("線寬；省略＝1"),
                dash: z.string().optional().describe("虛線樣式關鍵字，以 | 分隔，比對 LinePatternElement 名稱"),
            }).strict()).optional(),
            curves: z.array(z.object({
                style: z.string().optional(),
                pts: z.array(z.array(z.number()).length(2)).min(2).describe("折線點 [[x,y],...]（mm）"),
                closed: z.boolean().default(false),
            }).strict()).optional(),
            removeCadLinks: z.array(z.string()).optional(),
            apply: z.boolean().default(false),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    }, async (a) => { try {
        return ok(await revitRequest("post", "/lines/draw", undefined, a, LONG));
    }
    catch (e) {
        return errOut(e);
    } });
    // ── revit_edit_property_line ───────────────────────────────────────────
    server.registerTool("revit_edit_property_line", {
        title: "Edit native Property Line sketch",
        description: `Edit a native Revit property line (地界線) through its sketch (SketchEditScope), keeping the native element, its tags and area.
mode=inspect: list the sketch curves with their curveId, loop, kind, start/end (and mid/radius for arcs) in mm internal coordinates, and whether Revit allows sketch editing (sketchEditingSupported).
mode=replace: delete removeCurveIds and add new segments; each add item {start:[x,y], end:[x,y], mid?:[x,y]} in mm, mid makes a 3-point arc.
apply=false (default) only checks: the ids belong to the sketch, segments can be built, and the result closes (openEnds lists dangling ends). apply=true runs it as one sketch edit; it refuses when the result is open.
Workshared models: the property line must be editable by you. Only sketched property lines work, not table-based ones.`,
        inputSchema: z.object({
            document: docArg,
            propertyLineId: z.number().int().optional().describe("Needed only when the model has more than one property line"),
            mode: z.enum(["inspect", "replace"]).default("inspect"),
            removeCurveIds: z.array(z.number().int()).optional().describe("Sketch curve ids to delete (from mode=inspect)"),
            add: z.array(z.object({
                start: z.array(z.number()).length(2),
                end: z.array(z.number()).length(2),
                mid: z.array(z.number()).length(2).optional().describe("A point on the arc; omit for a straight line"),
            }).strict()).optional(),
            apply: z.boolean().default(false).describe("false = check only, true = edit"),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    }, async (a) => { try {
        return ok(await revitRequest("post", "/site/property-line/edit", undefined, a, LONG));
    }
    catch (e) {
        return errOut(e);
    } });
    // ── revit_sweep_solid ──────────────────────────────────────────────────
    server.registerTool("revit_sweep_solid", {
        title: "Sweep a closed profile along a path (DirectShape)",
        description: `Sweep a closed profile along a path and create it as a DirectShape (category Floors by default). Use it to rebuild an in-place sweep (stands, curbs, bowls) with a new profile, since the Revit API cannot edit in-place families.
Profile: profile [[u,v],...] in mm (one loop, or [[[u,v],...],...] for several), u = horizontal and perpendicular to the path, v = up, origin = path start; or profileFamily "Family: Type" to read a loaded profile family.
Path: pathPoints [[x,y,z?],...] mm internal coordinates (pathZMm when z is omitted), or pathCurveIds of model/detail lines (chained by endpoints, 1 mm tolerance).
side left|right picks which side of the travel direction +u points to; reverse flips the path; offsetUMm/offsetVMm shift the profile.
If the whole path cannot be swept (sharp polyline corners), each segment is swept and unioned; when the union fails the solids stay separate and warnings say so.
apply=false (default) only builds the geometry and reports volume and z range; apply=true creates the DirectShape. The original element is not touched.`,
        inputSchema: z.object({
            document: docArg,
            profile: z.array(z.any()).optional().describe("[[u,v],...] mm, or a list of loops"),
            profileFamily: z.string().optional().describe("\"Family: Type\" of a loaded profile family; used when profile is omitted"),
            pathPoints: z.array(z.array(z.number()).min(2).max(3)).min(2).optional(),
            pathZMm: z.number().optional().describe("Elevation for pathPoints without z (mm)"),
            pathCurveIds: z.array(z.number().int()).optional(),
            side: z.enum(["left", "right"]).default("left"),
            reverse: z.boolean().default(false),
            offsetUMm: z.number().default(0),
            offsetVMm: z.number().default(0),
            category: z.enum(["Floors", "GenericModel", "Stairs", "Roofs", "Walls"]).default("Floors"),
            name: z.string().optional(),
            apply: z.boolean().default(false).describe("false = compute only, true = create"),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, async (a) => { try {
        return ok(await revitRequest("post", "/model/sweep-solid", undefined, a, LONG));
    }
    catch (e) {
        return errOut(e);
    } });
    // ── revit_element_edges ────────────────────────────────────────────────
    server.registerTool("revit_element_edges", {
        title: "Read the solid edges of an element (read-only)",
        description: `Read the real geometry edges of any element, including in-place families that the API cannot edit, so their lines can be reused (for example as the path of revit_build_sweep_family).
Filters: zMinMm/zMaxMm (edge touches that elevation band), horizontalOnly, minLengthMm, and a plan box minX/minY/maxX/maxY (an edge counts when one end is inside). Returns start/end (mid for curves) in mm internal coordinates, plus the element bounding box.`,
        inputSchema: z.object({
            document: docArg,
            elementId: z.number().int(),
            zMinMm: z.number().optional(),
            zMaxMm: z.number().optional(),
            horizontalOnly: z.boolean().default(false),
            minLengthMm: z.number().default(0),
            minX: z.number().optional(), minY: z.number().optional(), maxX: z.number().optional(), maxY: z.number().optional(),
            limit: z.number().int().min(1).max(2000).default(300),
        }).strict(),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (a) => { try {
        return ok(await revitRequest("post", "/elements/edges", undefined, a, LONG));
    }
    catch (e) {
        return errOut(e);
    } });
    // ── revit_build_sweep_family ───────────────────────────────────────────
    server.registerTool("revit_build_sweep_family", {
        title: "Build a loadable sweep family (Generic Model) along a path",
        description: `Create a loadable Generic Model family whose sweep follows a path in project coordinates and uses a profile family (.rfa), save it as folder\\name.rfa, load it and place one instance at the project origin on levelName.
Use it to replace an in-place sweep (stands, curbs) so that later profile changes can be made with revit_set_sweep_profile instead of the in-place editor.
pathPoints [[x,y],...] mm internal coordinates at pathZMm (project elevation); the profile sits at the path start. profileAngleDeg / flipHorizontal / flipVertical set the sweep's profile orientation when Revit exposes those parameters (warnings say otherwise).
levelName defaults to the level nearest elevation 0; the family geometry is offset so it lands at pathZMm. Template defaults to 公制一般模型.rft / Metric Generic Model.rft.
apply=false (default) builds the sweep in a throwaway family document and rolls it back; nothing is saved or loaded.`,
        inputSchema: z.object({
            document: docArg,
            name: z.string().min(1).describe("Family name = file name"),
            folder: z.string().optional().describe("Folder for the .rfa; default %TEMP%\\mcp_sweep_families"),
            profileFamilyPath: z.string().min(5),
            pathPoints: z.array(z.array(z.number()).length(2)).min(2),
            pathZMm: z.number().default(0),
            levelName: z.string().optional(),
            template: z.string().optional(),
            profileAngleDeg: z.number().optional(),
            flipHorizontal: z.boolean().optional(),
            flipVertical: z.boolean().optional(),
            place: z.boolean().default(true),
            apply: z.boolean().default(false),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, async (a) => { try {
        return ok(await revitRequest("post", "/families/sweep/build", undefined, a, LONG));
    }
    catch (e) {
        return errOut(e);
    } });
    // ── revit_set_sweep_profile ────────────────────────────────────────────
    server.registerTool("revit_set_sweep_profile", {
        title: "Replace the profile of sweeps in a loadable family",
        description: `Open a loadable family of the project, replace the profile of its sweeps with profileFamilyPath (.rfa), optionally set profileAngleDeg / flipHorizontal / flipVertical, and reload the family keeping project parameter values.
sweepIds limits which sweeps change (ids inside the family, listed in the result). In-place families are refused: the Revit API cannot edit them; rebuild them first with revit_build_sweep_family.
apply=false (default) tries the change and rolls it back, reporting before/after profile names.`,
        inputSchema: z.object({
            document: docArg,
            familyName: z.string().min(1),
            profileFamilyPath: z.string().optional(),
            sweepIds: z.array(z.number().int()).optional(),
            profileAngleDeg: z.number().optional(),
            flipHorizontal: z.boolean().optional(),
            flipVertical: z.boolean().optional(),
            apply: z.boolean().default(false),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    }, async (a) => { try {
        return ok(await revitRequest("post", "/families/sweep/profile", undefined, a, LONG));
    }
    catch (e) {
        return errOut(e);
    } });
    // ── revit_create_extrusion_roof ────────────────────────────────────────
    server.registerTool("revit_create_extrusion_roof", {
        title: "Extrusion roofs along a polyline (stepped stands, folded plates)",
        description: `For each straight segment of pathPoints, create one extrusion roof: the open profile sits in a vertical plane at the segment start, perpendicular to the segment, and is extruded along the whole segment.
Use it for stepped stands or folded plates that walls must attach their tops to (walls cannot attach to Generic Model families).
pathPoints [[x,y],...] mm internal coordinates at pathZMm; profile [[u,v],...] mm open polyline = roof top surface, u positive = right-hand side of the travel direction, v up from pathZMm. Roof thickness comes from roofType.
extendStartMm / extendEndMm lengthen each segment at both ends (for corners). cutOutline trims every roof to the outside of a plan polygon (vertical opening), which removes the overruns where segments meet at an angle. levelName defaults to the level nearest pathZMm.
apply=false (default) builds and rolls back; any failure rolls back everything.`,
        inputSchema: z.object({
            document: docArg,
            pathPoints: z.array(z.array(z.number()).length(2)).min(2),
            profile: z.array(z.array(z.number()).length(2)).min(2),
            pathZMm: z.number().default(0),
            levelName: z.string().optional(),
            roofType: z.string().optional(),
            extendStartMm: z.number().default(0),
            extendEndMm: z.number().default(0),
            cutOutline: z.array(z.array(z.number()).length(2)).min(3).optional().describe("Plan polygon (mm); the part of each roof inside it is removed with a vertical opening, e.g. the field side of the stand front edge"),
            apply: z.boolean().default(false),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, async (a) => { try {
        return ok(await revitRequest("post", "/model/extrusion-roof", undefined, a, LONG));
    }
    catch (e) {
        return errOut(e);
    } });
}
//# sourceMappingURL=site.js.map
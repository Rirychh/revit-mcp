import { z } from "zod";
import { revitRequest } from "../services/revitClient.js";
const ok = (d) => ({ content: [{ type: "text", text: "```json\n" + JSON.stringify(d, null, 2) + "\n```" }], structuredContent: d });
const err = (e) => ({ content: [{ type: "text", text: `Error: ${e instanceof Error ? e.message : e}` }] });
const R = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const W = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const D = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };
const LONG = 5 * 60 * 1000;
/** GET：陣列參數轉成逗號分隔字串放進 query。 */
const q = (a, join = []) => Object.fromEntries(Object.entries(a).filter(([, v]) => v !== undefined).map(([k, v]) => [k, join.includes(k) && Array.isArray(v) ? v.join(",") : v]));
export function registerViewAnnotTools(server) {
    server.registerTool("revit_set_view_range", {
        title: "Set view range",
        description: "平面視圖的「視圖範圍」：cutMm 剖切面、topMm 頂部、bottomMm 底部、depthMm 視圖深度，都是相對各自所屬樓層的偏移（mm）。\napply=false（預設）回報每張視圖目前的視圖範圍；只給要改的值，apply=true 寫入。被視圖樣板鎖定的視圖會列在 notApplied。",
        inputSchema: z.object({
            "viewIds": z.array(z.number().int()).min(1).max(500).describe("視圖 id（也可以是視圖樣板 id）"),
            "cutMm": z.number().describe("剖切面偏移（mm）").optional(),
            "topMm": z.number().describe("頂部偏移（mm）").optional(),
            "bottomMm": z.number().describe("底部偏移（mm）").optional(),
            "depthMm": z.number().describe("視圖深度偏移（mm）").optional(),
            "apply": z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/views/range", undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_set_view_display", {
        title: "Set view display",
        description: "設定視圖顯示：detailLevel（coarse／medium／fine）、displayStyle（wireframe／hiddenLine／shaded／shadedWithEdges／consistentColors／realistic）、\ndiscipline（architectural／structural／mechanical／electrical／plumbing／coordination）、scopeBox（範圍框名稱；\"none\" 取消）。\n比例與名稱請用 revit_update_view_properties。被視圖樣板鎖定的項目會列在 notApplied。apply=false（預設）回報目前值；apply=true 寫入。",
        inputSchema: z.object({
            "viewIds": z.array(z.number().int()).min(1).max(500).describe("視圖 id（也可以是視圖樣板 id）"),
            "detailLevel": z.enum(["coarse", "medium", "fine"]).describe("詳細等級").optional(),
            "displayStyle": z.enum(["wireframe", "hiddenLine", "shaded", "shadedWithEdges", "consistentColors", "realistic"]).describe("視覺樣式").optional(),
            "discipline": z.enum(["architectural", "structural", "mechanical", "electrical", "plumbing", "coordination"]).describe("專業").optional(),
            "scopeBox": z.string().describe("範圍框名稱；\"none\" 取消").optional(),
            "apply": z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/views/display", undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_create_view_filter", {
        title: "Create view filter",
        description: "建立「視圖篩選器」並套用：categories 品類（例如 Walls、Doors），parameter 參數名稱（須是這些品類共同可篩選的參數，找不到會列出可用的），\noperator：文字值用 equals／notEquals／contains／notContains／beginsWith；數值用 equals／notEquals／greater／greaterOrEqual／less／lessOrEqual。\n數值長度請加 valueUnit:\"mm\"（面積 \"m2\"）。viewIds 套到哪些視圖（可以是視圖樣板）；visible=false 隱藏符合的元件；colorRgb [r,g,b] 實心填色；halftone；lineWeight 1–16。\n同名篩選器已存在時直接沿用（只做套用）。套了視圖樣板的視圖請改套到樣板。apply=false（預設）只預檢。",
        inputSchema: z.object({
            "name": z.string().describe("篩選器名稱"),
            "categories": z.array(z.string()).min(1).describe("品類（例如 Walls、Doors、Rooms）"),
            "parameter": z.string().describe("參數名稱").optional(),
            "operator": z.enum(["equals", "notEquals", "contains", "notContains", "beginsWith", "greater", "greaterOrEqual", "less", "lessOrEqual"]).describe("條件").default("equals"),
            "value": z.union([z.string(), z.number(), z.number().int()]).describe("比較值").optional(),
            "valueUnit": z.enum(["none", "mm", "m2", "m3"]).describe("數值單位").default("none"),
            "viewIds": z.array(z.number().int()).describe("要套用的視圖或視圖樣板").optional(),
            "visible": z.boolean().describe("符合的元件是否顯示").default(true),
            "colorRgb": z.array(z.number().int()).min(3).max(3).describe("[r, g, b]").optional(),
            "halftone": z.boolean().describe("半色調").optional(),
            "cutFillRgb": z.array(z.number().int()).length(3).describe("只設剖切填滿（實心）顏色 [r,g,b]，投影面不變").optional(),
            "projectionLineRgb": z.array(z.number().int()).length(3).describe("投影線顏色 [r,g,b]").optional(),
            "cutLineWeight": z.number().int().min(1).max(16).describe("剖切線寬 1–16").optional(),
            "resetOverrides": z.boolean().describe("true＝以這次給的覆寫整組取代（沒給的項目會清掉）").optional(),
            "lineWeight": z.number().int().describe("投影線寬 1–16").optional(),
            "apply": z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/views/filters", undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_create_view_template", {
        title: "Create view template",
        description: "從現有視圖的設定建立視圖樣板（等同「從目前視圖建立樣板」），再用 revit_apply_view_template 套到其他視圖。apply=false（預設）只預檢。",
        inputSchema: z.object({
            "viewId": z.number().int().describe("來源視圖"),
            "name": z.string().describe("樣板名稱"),
            "apply": z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/views/template-from-view", undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_set_visibility", {
        title: "Set visibility",
        description: "視圖中的隱藏與隔離：\n- 暫時（不影響出圖、可重設）：isolate／hide（elementIds）、isolateCategories／hideCategories（categories）、resetTemporary。\n- 永久（在此視圖隱藏圖元）：hidePermanent／unhidePermanent（elementIds）。\n整個品類永久隱藏請用 revit_set_category_visibility。apply=false（預設）只預檢。",
        inputSchema: z.object({
            "viewId": z.number().int().describe("視圖 id"),
            "action": z.enum(["isolate", "hide", "isolateCategories", "hideCategories", "resetTemporary", "hidePermanent", "unhidePermanent"]).describe("動作"),
            "elementIds": z.array(z.number().int()).describe("元件 id").optional(),
            "categories": z.array(z.string()).describe("品類").optional(),
            "apply": z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/views/visibility", undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_set_section_box", {
        title: "Set section box",
        description: "設定 3D 視圖的剖面框：elementIds 框住這些元件（外擴 marginMm），或 minMm／maxMm 指定 [x,y,z]（mm）；off:true 關閉剖面框。apply=false（預設）只預檢。",
        inputSchema: z.object({
            "viewId": z.number().int().describe("3D 視圖 id"),
            "elementIds": z.array(z.number().int()).describe("框住這些元件").optional(),
            "minMm": z.array(z.number()).min(3).max(3).describe("[x,y,z]").optional(),
            "maxMm": z.array(z.number()).min(3).max(3).describe("[x,y,z]").optional(),
            "marginMm": z.number().describe("外擴（mm）").default(500),
            "off": z.boolean().describe("關閉剖面框").default(false),
            "apply": z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/views/section-box", undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_create_elevations", {
        title: "Create elevations",
        description: "建立立面：在 planViewId 的平面上、pointMm=[x,y] 放立面標記（要放在建築外側，立面才看得到整面外牆），faces 指定要哪幾向立面（north／east／south／west，省略＝四向）。\nnorth＝北向立面：看建築北側外牆，視線朝南；其餘類推。namePrefix 給定時視圖命名為「前綴＋方向」。立面的裁剪範圍用 revit_crop_view 或在 Revit 調整。apply=false（預設）只預檢。",
        inputSchema: z.object({
            "planViewId": z.number().int().describe("放標記的平面視圖"),
            "pointMm": z.array(z.number()).min(2).max(2).describe("[x, y]（mm）"),
            "faces": z.array(z.enum(["north", "east", "south", "west"])).describe("立面方向").optional(),
            "scale": z.number().int().describe("比例分母").default(100),
            "namePrefix": z.string().describe("視圖名稱前綴").optional(),
            "apply": z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/views/elevations", undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_create_callout", {
        title: "Create callout",
        description: "建立詳圖索引（callout）：在 parentViewId 上用 rectUv 框出範圍（座標用視圖平面 uv（mm）：u＝視圖右方、v＝視圖上方；平面視圖的 uv 就是模型 X、Y，圖紙上是圖紙 mm。），可指定 name 與 scale。apply=false（預設）只預檢。",
        inputSchema: z.object({
            "parentViewId": z.number().int().describe("母視圖 id"),
            "rectUv": z.array(z.number()).min(4).max(4).describe("[u0, v0, u1, v1]（視圖平面座標 mm）"),
            "name": z.string().describe("視圖名稱").optional(),
            "scale": z.number().int().describe("比例分母").optional(),
            "apply": z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/views/callout", undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_add_text_notes", {
        title: "Add text notes",
        description: "放文字註記：viewId 可以是平面、剖面、立面、詳圖、製圖視圖或圖紙；notes 每筆 text 與 pointUv，widthMm 為圖紙上的換行寬度。座標用視圖平面 uv（mm）：u＝視圖右方、v＝視圖上方；平面視圖的 uv 就是模型 X、Y，圖紙上是圖紙 mm。apply=false（預設）只預檢並列出可用文字類型。",
        inputSchema: z.object({
            "viewId": z.number().int().describe("視圖或圖紙 id"),
            "notes": z.array(z.object({ "text": z.string().describe("文字"), "pointUv": z.array(z.number()).min(2).max(2).describe("視圖平面座標 [u, v]（mm）：u＝視圖右方、v＝視圖上方；平面視圖等於模型 X、Y；圖紙上是圖紙 mm"), "widthMm": z.number().describe("換行寬度（圖紙 mm）").optional() }).strict()).min(1).max(500).describe("文字"),
            "textType": z.string().describe("文字類型").optional(),
            "apply": z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/annotations/text", undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_add_spot_elevations", {
        title: "Add spot elevations",
        description: "放高程點：items 每筆 elementId（樓板、屋頂、天花等主體），可加 pointMm=[x,y] 指定點位（投影到頂面），省略取外框中心。hasLeader 帶引線。apply=false（預設）回報投影到的點位。",
        inputSchema: z.object({
            "viewId": z.number().int().describe("平面、剖面或立面視圖"),
            "items": z.array(z.object({ "elementId": z.number().int(), "pointMm": z.array(z.number()).min(2).max(2).describe("[x, y]（mm）").optional() }).strict()).min(1).describe("要標的元件"),
            "hasLeader": z.boolean().describe("帶引線").default(true),
            "apply": z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/annotations/spot-elevations", undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_add_filled_regions", {
        title: "Add filled regions",
        description: "畫填滿區域：regions 每個是封閉折線，或 {outer, holes} 外框加挖空（例：白色區域挖掉樓板範圍，遮住沒有樓板的部分）。座標用視圖平面 uv（mm）：u＝視圖右方、v＝視圖上方；平面視圖的 uv 就是模型 X、Y，圖紙上是圖紙 mm。regionType 填滿區域類型名稱；lineStyle 邊界線型（例 \"<不可見線>\"）。apply=false（預設）只預檢並列出可用類型。",
        inputSchema: z.object({
            "viewId": z.number().int().describe("視圖 id"),
            "regions": z.array(z.union([
                z.array(z.array(z.number()).min(2).max(2).describe("[u, v]")).min(3).describe("封閉折線 [[u,v],...]（視圖平面座標 mm）"),
                z.object({
                    "outer": z.array(z.array(z.number()).min(2).max(2)).min(3).describe("外框 [[u,v],...]"),
                    "holes": z.array(z.array(z.array(z.number()).min(2).max(2)).min(3)).describe("挖空的封閉折線，不可互相重疊或超出外框").optional(),
                }).strict(),
            ])).min(1).describe("區域"),
            "regionType": z.string().describe("填滿區域類型").optional(),
            "lineStyle": z.string().describe("邊界線型名稱，例 \"<不可見線>\"；省略＝Revit 預設").optional(),
            "apply": z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/annotations/filled-regions", undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    } });
    // 迴圈頂點：[x,y] = 到下一點直線；[x,y,mx,my] = 到下一點畫弧線、通過 (mx,my)（與 revit_edit_floor_boundary 相同）
    const vtx = z.array(z.number()).refine((p) => p.length === 2 || p.length === 4, "頂點要是 [x,y] 或 [x,y,mx,my]");
    const frLoop = z.array(vtx).min(2);
    server.registerTool("revit_get_filled_region_boundaries", {
        title: "Read filled region boundaries",
        description: `讀填滿區域／遮罩區域（FilledRegion）的邊界（唯讀）。ids 或 viewId 擇一（viewId＝該視圖內全部，最多 300 個）。
每個區域回傳：類型、isMasking、所屬視圖、淨面積 netAreaM2、外框 bboxMm、邊界線型、工作集、釘選、sketchEditable（Revit 是否允許就地編輯草圖）。
每個迴圈（loops）：index、role（outer 外框／hole 挖空）、areaM2、vertices（可直接放進 revit_edit_filled_region_boundary 的 loops／replaceLoops；弧線是 [x,y,mx,my]）、points（弧線依 maxSegMm 細分的點）、curves（原始曲線 kind Line/Arc、端點、弧中點與半徑）。
座標 mm、內部座標（平面視圖等於模型 X、Y）；視圖不是水平時回 [x,y,z] 且不能用編輯工具。`,
        inputSchema: z.object({
            "document": z.string().optional().describe("目標文件名或路徑關鍵字；省略＝作用中文件"),
            "ids": z.array(z.number().int()).min(1).max(300).optional().describe("填滿區域 id"),
            "viewId": z.number().int().optional().describe("視圖 id：列出這個視圖的全部填滿區域；和 ids 一起給時只留屬於這個視圖的"),
            "maxSegMm": z.number().positive().optional().describe("弧線細分的最大弦長（mm，預設 2000），只影響 points"),
        }).strict(), annotations: R,
    }, async (a) => {
        if (!a.ids?.length && !a.viewId)
            return err("需要 ids 或 viewId");
        try {
            return ok(await revitRequest("get", "/filled-regions/boundary", q(a, ["ids"]), undefined, LONG));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_edit_filled_region_boundary", {
        title: "Edit filled region boundary",
        description: `改填滿區域／遮罩區域的邊界（不動其他元件）。座標 mm、內部座標，格式同 revit_get_filled_region_boundaries 的 vertices。
loops：全部迴圈整組取代（外框＋挖空）。replaceLoops [{index, loop}]：只換指定 index 的迴圈，其他迴圈保留原曲線（弧線不會被打斷）。兩者擇一。
做法 strategy：
- auto（預設）：Revit 允許編輯草圖就就地改，元件 id 不變；不允許或失敗（已取消、模型不變）就改用 recreate。
- sketch：只用草圖編輯，不行就報錯。
- recreate：同一交易內用新邊界建一個新的（同類型、同視圖、同種填滿／遮罩），複製邊界線型、工作集、可寫參數、視圖覆寫、隱藏、釘選、繪製順序，再刪掉舊的。元件 id 會變：回報 newElementId，參照舊元件的尺寸／標籤會跟著消失（預檢 lostOnRecreate 會列出）。在群組內的不能重建。
apply=false（預設）預檢：回報會用哪種做法（keepsElementId）、前後淨面積與外框，並在會回滾的交易裡讓 Revit 試建一次（validatedByRevit／revitError），模型不變。apply=true 執行，單一交易，任何錯誤整批回滾。
工作共用：區域或草圖線被他人借用時不執行。只支援水平視圖（平面、天花、製圖…）。`,
        inputSchema: z.object({
            "document": z.string().optional().describe("目標文件名或路徑關鍵字；省略＝作用中文件"),
            "elementId": z.number().int().describe("填滿區域或遮罩區域 id"),
            "loops": z.array(frLoop).min(1).optional().describe("新的全部迴圈 [[[x,y] 或 [x,y,mx,my], ...], ...]（mm）"),
            "replaceLoops": z.array(z.object({ "index": z.number().int().min(0).describe("迴圈 index（revit_get_filled_region_boundaries 的 loops[].index）"), "loop": frLoop }).strict()).min(1).optional().describe("只換這些迴圈"),
            "strategy": z.enum(["auto", "sketch", "recreate"]).default("auto").describe("auto＝能保留 id 就保留；sketch＝只就地改；recreate＝重建（id 會變）"),
            "minSegmentMm": z.number().positive().default(2).describe("比這短的邊會被併掉（mm）"),
            "apply": z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
        }).strict(), annotations: W,
    }, async (a) => {
        if (!a.loops?.length && !a.replaceLoops?.length)
            return err("需要 loops 或 replaceLoops");
        if (a.loops?.length && a.replaceLoops?.length)
            return err("loops 和 replaceLoops 只能擇一");
        try {
            return ok(await revitRequest("post", "/filled-regions/edit-boundary", undefined, a, LONG));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_set_draw_order", {
        title: "Set detail draw order",
        description: `調整詳圖元件、填滿區域、遮罩區域、詳圖線等的繪製順序（Revit「排列」）：
action：bringToFront 移到最上層、sendToBack 移到最下層、bringForward 上移一層、sendBackward 下移一層。
元件要在 viewId 這個視圖裡看得到；不符合的列在 skipped。
apply=false（預設）在會回滾的交易裡實際做一次，回報前後位置 before／after（fromTop：0＝最上層，of＝視圖內詳圖元件總數；Revit 2024 以上才有），模型不變。apply=true 執行，單一交易。`,
        inputSchema: z.object({
            "document": z.string().optional().describe("目標文件名或路徑關鍵字；省略＝作用中文件"),
            "viewId": z.number().int().describe("元件所在的視圖 id"),
            "elementIds": z.array(z.number().int()).min(1).max(500).describe("要調整的元件 id"),
            "action": z.enum(["bringToFront", "sendToBack", "bringForward", "sendBackward"]).describe("移到最上層／最下層／上移一層／下移一層"),
            "apply": z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/annotations/draw-order", undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_place_detail_components", {
        title: "Place detail components",
        description: "放詳圖元件：familyType 用「族群: 類型」（找不到會列出已載入的詳圖元件；沒載入的先用 revit_load_families），items 每筆 pointUv 與 rotationDeg。座標用視圖平面 uv（mm）：u＝視圖右方、v＝視圖上方；平面視圖的 uv 就是模型 X、Y，圖紙上是圖紙 mm。apply=false（預設）只預檢。",
        inputSchema: z.object({
            "viewId": z.number().int().describe("視圖 id"),
            "familyType": z.string().describe("詳圖元件「族群: 類型」"),
            "items": z.array(z.object({ "pointUv": z.array(z.number()).min(2).max(2).describe("視圖平面座標 [u, v]（mm）：u＝視圖右方、v＝視圖上方；平面視圖等於模型 X、Y；圖紙上是圖紙 mm"), "rotationDeg": z.number().describe("旋轉角（度）").optional() }).strict()).min(1).describe("位置"),
            "apply": z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/annotations/detail-components", undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_tag_rooms", {
        title: "Tag rooms",
        description: "放房間標籤：roomIds 指定房間，省略＝這張平面所在樓層、還沒有標籤的房間；標籤放在房間位置點。tagType 房間標籤「族群: 類型」。apply=false（預設）只預檢。",
        inputSchema: z.object({
            "viewId": z.number().int().describe("平面視圖 id"),
            "roomIds": z.array(z.number().int()).describe("房間 id").optional(),
            "tagType": z.string().describe("房間標籤「族群: 類型」").optional(),
            "apply": z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/annotations/room-tags", undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_add_revision_clouds", {
        title: "Add revision clouds",
        description: "畫修訂雲形線：rectsUv 每個 [u0,v0,u1,v1]（圖紙上是圖紙 mm，視圖上是視圖平面 mm）。revisionId 用既有修訂（revit_list_revisions），\n或 newRevision {description, date, issuedBy, issuedTo} 新建一筆。已發佈的修訂不能再加。雲形線的說明文字可接著用 revit_annotate_revision_clouds。apply=false（預設）只預檢。",
        inputSchema: z.object({
            "viewId": z.number().int().describe("圖紙或視圖 id"),
            "rectsUv": z.array(z.array(z.number()).min(4).max(4).describe("[u0, v0, u1, v1]（視圖平面座標 mm）")).min(1).describe("矩形"),
            "revisionId": z.number().int().describe("既有修訂 id").optional(),
            "newRevision": z.object({ "description": z.string(), "date": z.string().optional(), "issuedBy": z.string().optional(), "issuedTo": z.string().optional() }).strict().optional(),
            "apply": z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/revisions/clouds", undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    } });
}
//# sourceMappingURL=viewAnnot.js.map
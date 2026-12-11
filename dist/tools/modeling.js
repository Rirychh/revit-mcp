import { z } from "zod";
import { revitRequest } from "../services/revitClient.js";
const ok = (d) => ({ content: [{ type: "text", text: "```json\n" + JSON.stringify(d, null, 2) + "\n```" }], structuredContent: d });
const err = (e) => ({ content: [{ type: "text", text: `Error: ${e instanceof Error ? e.message : e}` }] });
const W = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const LONG = 5 * 60 * 1000;
const Pt2 = z.array(z.number()).length(2).describe("[x, y] mm");
const Pt3 = z.array(z.number()).min(2).max(3).describe("[x, y, z] mm；缺 z 時為 0");
const Line2 = z.object({ start: Pt2, end: Pt2 }).strict();
const call = (path) => async (a) => {
    try {
        return ok(await revitRequest("post", path, undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    }
};
export function registerModelingTools(server) {
    server.registerTool("revit_create_grids", {
        title: "Create grids",
        description: `建立網格線：直線（start/end）或多段網格（points 折線，≥3 點，建成 MultiSegmentGrid，各段直線）。名稱已存在的會跳過。
apply=false（預設）只預檢；apply=true 單一交易建立，任何錯誤整批回滾。
Args:
  - grids: [{ name?, start:[x,y], end:[x,y] } 或 { name?, points:[[x,y],...] }]（mm）
  - apply: false = 預檢；true = 建立`,
        inputSchema: z.object({
            grids: z.array(z.object({ name: z.string().optional(), start: Pt2.optional(), end: Pt2.optional(), points: z.array(Pt2).min(2).max(200).optional().describe("折線頂點；≥3 點建成多段網格") }).strict()
                .refine(g => (g.start && g.end) || (g.points && g.points.length >= 2), { message: "每條網格要給 start+end，或給 points" })).min(1).max(300),
            apply: z.boolean().default(false),
        }).strict(), annotations: W,
    }, call("/grids"));
    server.registerTool("revit_align_grids_to_cad", {
        title: "Align grids to CAD",
        description: `依平面視圖中的 DWG（連結或匯入）調整直線網格：每條網格找方向差 ≤ maxAngleDeg、垂直距離 ≤ maxOffsetMm 的最近 CAD 直線，旋轉＋平移對齊（網格長度、名稱不變；釘選的網格會暫時解除再釘回）。
有兩條相近 CAD 線的網格標為 ambiguous、不會動；弧形網格略過。
apply=false（預設）回報每條網格的旋轉角（度）與偏移（mm）；apply=true 單一交易執行。
先用 revit_link_cad 把網格 DWG 連進該視圖；layers 填網格圖層關鍵字可避免抓到牆線。`,
        inputSchema: z.object({
            viewId: z.number().int().describe("放有 DWG 的平面視圖"),
            cadName: z.string().optional().describe("DWG 名稱關鍵字"),
            layers: z.array(z.string()).optional().describe("網格圖層名稱關鍵字，例 [\"GRID\",\"AXIS\"]"),
            gridNames: z.array(z.string()).optional().describe("只處理這些網格；省略=全部"),
            maxAngleDeg: z.number().default(5),
            maxOffsetMm: z.number().default(5000),
            minLengthMm: z.number().default(3000),
            apply: z.boolean().default(false),
        }).strict(), annotations: W,
    }, call("/grids/align-to-cad"));
    server.registerTool("revit_create_floor_from_walls", {
        title: "Create floor from walls",
        description: `用一組牆圍出的區域建樓板（例：連續壁內建筏基）。牆可以交叉、T 接、有短缺口，不必首尾相接；弧牆保留弧線。
做法：定位線求交切段 → 懸空端點在 gapToleranceMm 內接到最近的線 → 剪掉懸空段 → 取外輪廓（boundary=outer）或最大單一區（largest）。
牆用 elementIds，或 useSelection=true 取 Revit 目前選取。face：location（預設，用牆定位線）| inner | outer（再偏移半個牆厚）。
apply=false（預設）回報讀到／沒讀到的牆、用到的牆、面積、周長；不閉合時列懸空端點。apply=true 單一交易建立。`,
        inputSchema: z.object({
            elementIds: z.array(z.number().int()).optional(),
            useSelection: z.boolean().default(false),
            levelName: z.string().min(1),
            heightOffsetMm: z.number().default(0).describe("樓板頂面相對樓層的偏移"),
            floorTypeName: z.string().optional(),
            face: z.enum(["location", "inner", "outer"]).default("location"),
            boundary: z.enum(["outer", "largest"]).default("outer"),
            gapToleranceMm: z.number().default(1500),
            structural: z.boolean().default(false),
            apply: z.boolean().default(false),
        }).strict(), annotations: W,
    }, call("/floors/from-walls"));
    server.registerTool("revit_create_structural_framing", {
        title: "Create structural framing (beams)",
        description: `建立結構梁：每支由 start、end 兩點（mm）定義。模型裡要先有結構框架族群（沒有就先用 revit_load_families）。
apply=false（預設）只預檢；apply=true 單一交易建立。
Args:
  - beams: [{ start:[x,y,z], end:[x,y,z], level? }]
  - familyType: 「族群: 類型」或類型名（省略取第一個；找不到時回傳可用清單）
  - level: 預設參考樓層名（各支可另外指定）
  - apply: false = 預檢；true = 建立`,
        inputSchema: z.object({
            beams: z.array(z.object({ start: Pt3, end: Pt3, level: z.string().optional() }).strict()).min(1).max(500),
            familyType: z.string().optional(),
            level: z.string().optional(),
            apply: z.boolean().default(false),
        }).strict(), annotations: W,
    }, call("/structural-framing"));
    server.registerTool("revit_create_rooms", {
        title: "Create rooms",
        description: `在指定樓層的點位建立房間，可設名稱與編號。點不在封閉邊界內時會建出「未封閉」房間（面積 0），結果裡的 enclosed 會標出來。
apply=false（預設）只預檢；apply=true 單一交易建立。
Args:
  - rooms: [{ level?, point:[x,y], name?, number? }]
  - level: 預設樓層名（各房間可另外指定）
  - apply: false = 預檢；true = 建立`,
        inputSchema: z.object({
            rooms: z.array(z.object({ level: z.string().optional(), point: Pt2, name: z.string().optional(), number: z.string().optional() }).strict()).min(1).max(500),
            level: z.string().optional(),
            apply: z.boolean().default(false),
        }).strict(), annotations: W,
    }, call("/rooms/create"));
    server.registerTool("revit_create_room_separation", {
        title: "Create room separation lines",
        description: `建立房間分隔線（畫在樓層高程上）。給 viewId 就畫在該平面視圖；只給 level 時用該樓層的第一個平面視圖。
apply=false（預設）只預檢；apply=true 建立。注意：分隔線與牆重疊會產生警告，可用 revit_resolve_warnings 處理。
Args:
  - lines: [{ start:[x,y], end:[x,y] }]（mm）
  - viewId: 平面視圖 id
  - level: 樓層名（沒給 viewId 時用）
  - apply: false = 預檢；true = 建立`,
        inputSchema: z.object({
            lines: z.array(Line2).min(1).max(1000),
            viewId: z.number().int().optional(),
            level: z.string().optional(),
            apply: z.boolean().default(false),
        }).strict(), annotations: W,
    }, call("/rooms/separation"));
    server.registerTool("revit_create_detail_lines", {
        title: "Create detail lines",
        description: `在指定視圖畫詳圖線（視圖專屬）。
座標：平面、製圖、圖例視圖用專案平面座標 [x,y]；剖面、立面視圖的 [x,y] 是視圖平面上的 (右, 上) 座標，原點為視圖原點。
apply=false（預設）只預檢；apply=true 建立。
Args:
  - viewId: 視圖 id（不可為 3D 或樣板）
  - lines: [{ start:[x,y], end:[x,y] }]（mm）
  - lineStyle: 線型名稱（例如「<中線>」；找不到時回傳可用清單）
  - apply: false = 預檢；true = 建立`,
        inputSchema: z.object({
            viewId: z.number().int(),
            lines: z.array(Line2).min(1).max(2000),
            lineStyle: z.string().optional(),
            apply: z.boolean().default(false),
        }).strict(), annotations: W,
    }, call("/detail-lines"));
    server.registerTool("revit_create_schedule", {
        title: "Create schedule",
        description: `建立明細表並加入欄位。欄位名稱用 Revit 介面上的顯示名（例如「族群與類型」「數量」「樓層」）。
apply=false（預設）只預檢：回傳這個品類所有可用欄位名稱，以及哪些要求的欄位不存在。有欄位不存在時 apply=true 不會建立。
建好後可用 revit_export_schedule 匯出。
Args:
  - category: 品類（OST_ 名稱、英文別名或品類顯示名）
  - name: 明細表名稱（不可與既有的重複）
  - fields: 欄位顯示名清單（依序加入）
  - apply: false = 預檢；true = 建立`,
        inputSchema: z.object({
            category: z.string().min(1),
            name: z.string().min(1),
            fields: z.array(z.string()).default([]),
            apply: z.boolean().default(false),
        }).strict(), annotations: W,
    }, call("/schedules"));
    server.registerTool("revit_mirror_elements", {
        title: "Mirror elements",
        description: `鏡射元件（預設保留原件、產生鏡射複本）。群組內、已釘選、Revit 不允許鏡射的元件會跳過。
鏡射面：axis="y" 為通過 origin、平行 Y 軸的鉛直面（左右翻）；axis="x" 為平行 X 軸（上下翻）；也可直接給 plane。origin 省略 = 所選元件邊界框中心。
apply=false（預設）只預檢；apply=true 執行，回傳新元件 id。
Args:
  - ids: 元件 id
  - axis: "x"｜"y"（預設 y）
  - origin: [x,y]（mm）
  - plane: { origin:[x,y,z], normal:[x,y,z] }（給了就忽略 axis/origin）
  - copy: true = 保留原件（預設）；false = 只翻轉原件
  - apply: false = 預檢；true = 執行`,
        inputSchema: z.object({
            ids: z.array(z.number().int()).min(1),
            axis: z.enum(["x", "y"]).default("y"),
            origin: Pt2.optional(),
            plane: z.object({ origin: Pt3, normal: z.array(z.number()).length(3) }).strict().optional(),
            copy: z.boolean().default(true),
            apply: z.boolean().default(false),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, call("/elements/mirror"));
    server.registerTool("revit_color_by_parameter", {
        title: "Color elements by parameter value",
        description: `依參數值在視圖中上色：同一個值同一個顏色（線色＋實心填滿），只改這個視圖的元件覆寫，不改元件本身。參數先找實例、再找類型。
apply=false（預設）只預檢，回傳每個值的數量與顏色（legend）。apply=true 套用。要還原用 revit_clear_view_overrides。
注意：視圖若套用的樣板鎖住 V/G，元件覆寫仍可設定，但品類層級設定不受影響。
Args:
  - viewId: 視圖 id（省略 = 作用中視圖）
  - category: 品類
  - parameter: 參數名稱（介面顯示名，例如「類型」「防火時效」）
  - apply: false = 預檢；true = 套用`,
        inputSchema: z.object({
            viewId: z.number().int().optional(),
            category: z.string().min(1),
            parameter: z.string().min(1),
            apply: z.boolean().default(false),
        }).strict(), annotations: W,
    }, call("/views/color-by-parameter"));
    server.registerTool("revit_clear_view_overrides", {
        title: "Clear element overrides in a view",
        description: `清除視圖中元件的圖形覆寫（例如 revit_color_by_parameter 上的顏色）。只處理目前真的有覆寫的元件。
ids 與 category 都省略 = 清除這個視圖中所有元件的覆寫（包括使用者手動設定的），請先看預檢數量。
apply=false（預設）只預檢；apply=true 執行。
Args:
  - viewId: 視圖 id（省略 = 作用中視圖）
  - ids: 只清這些元件
  - category: 只清這個品類
  - apply: false = 預檢；true = 執行`,
        inputSchema: z.object({
            viewId: z.number().int().optional(),
            ids: z.array(z.number().int()).optional(),
            category: z.string().optional(),
            apply: z.boolean().default(false),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    }, call("/views/clear-overrides"));
    server.registerTool("revit_set_view_overrides", {
        title: "Set element overrides in view",
        description: `設定視圖中指定元件的圖形覆寫：halftone（淡顯）與 lineColor（投影／切割線色）。只改這個視圖，保留元件原有的其他覆寫。
例：當層沒有樓板範圍的牆、柱改淡顯。要還原用 revit_clear_view_overrides。
apply=false（預設）只預檢；apply=true 執行。
Args:
  - viewId: 視圖 id（省略 = 作用中視圖）
  - ids: 元件 id
  - halftone: true 淡顯／false 取消
  - lineColor: [r,g,b]
  - apply: false = 預檢；true = 執行`,
        inputSchema: z.object({
            viewId: z.number().int().optional(),
            ids: z.array(z.number().int()).min(1),
            halftone: z.boolean().optional(),
            lineColor: z.array(z.number().int().min(0).max(255)).length(3).optional(),
            apply: z.boolean().default(false),
        }).strict(), annotations: W,
    }, call("/views/set-overrides"));
    server.registerTool("revit_load_families", {
        title: "Load families from .rfa",
        description: `從 .rfa 檔載入族群到作用中專案。可給檔案清單或資料夾（只取該層，略過 *.0001.rfa 備份檔），一次最多 200 個。
overwrite=false（預設）：專案已有同名族群就跳過。overwrite=true 會重新載入並覆蓋既有族群的類型參數值。
apply=false（預設）只預檢：逐檔回報 load／reload／skip 與原因。apply=true 單一交易載入，任何錯誤整批回滾。
Args:
  - paths: .rfa 完整路徑清單
  - folder: 資料夾路徑
  - overwrite: 是否覆蓋同名族群（預設 false）
  - apply: false = 預檢；true = 載入`,
        inputSchema: z.object({
            paths: z.array(z.string()).optional(),
            folder: z.string().optional(),
            overwrite: z.boolean().default(false),
            apply: z.boolean().default(false),
        }).strict(), annotations: W,
    }, call("/families/load"));
    server.registerTool("revit_place_adaptive", {
        title: "Place adaptive components",
        description: `依點位批次放置自適應元件（例如 4 點面板）。每個實例的點數要等於族的放置點數，依放置點編號排序。
只放置，不建立自適應族；族要先載入專案（沒有就先用 revit_load_families）。
coords="shared" 時把共用座標換成內部座標。分批提交，整次包在一個可復原群組，任一批失敗整次回復。
apply=false（預設）只預檢：回報族的放置點數、要放幾個、哪些點數不符。apply=true 寫入。
Args:
  - type: 自適應類型名稱或「族:類型」
  - family: 族名（類型名重複時用）
  - instances: [{ pointsMm:[[x,y,z],...], params?:{參數:值}, flip? }]
  - csvPath: 改用 CSV（欄 x1,y1,z1,x2,…；可加 flip、param:參數名）
  - coords: "internal"（預設）｜"shared"
  - batchSize: 每批幾個實例（預設 200）
  - apply: false = 預檢；true = 寫入`,
        inputSchema: z.object({
            family: z.string().optional(),
            type: z.string().min(1),
            instances: z.array(z.object({
                pointsMm: z.array(Pt3).min(1),
                params: z.record(z.string(), z.unknown()).optional(),
                flip: z.boolean().optional(),
            }).strict()).optional(),
            csvPath: z.string().optional(),
            coords: z.enum(["internal", "shared"]).default("internal"),
            batchSize: z.number().int().min(1).default(200),
            apply: z.boolean().default(false),
        }).strict(), annotations: W,
    }, call("/adaptive/place"));
    server.registerTool("revit_edit_adaptive_points", {
        title: "Edit adaptive component points",
        description: `改自適應元件的放置點。兩種方式擇一：
- pointsMm：整組取代（只能給一個實例）
- moves：依點編號（從 0 起）位移 dx/dy/dz（mm），可套到多個實例
群組內實例跳過。整次包在一個可復原群組。
apply=false（預設）只預檢：回報每點目前與改後座標。apply=true 寫入。
Args:
  - instanceIds: 自適應元件 id
  - pointsMm: [[x,y,z],...]
  - moves: [{ index, dxMm?, dyMm?, dzMm? }]
  - coords: "internal"（預設）｜"shared"
  - apply: false = 預檢；true = 寫入`,
        inputSchema: z.object({
            instanceIds: z.array(z.number().int()).min(1),
            pointsMm: z.array(Pt3).optional(),
            moves: z.array(z.object({
                index: z.number().int().min(0),
                dxMm: z.number().optional(),
                dyMm: z.number().optional(),
                dzMm: z.number().optional(),
            }).strict()).optional(),
            coords: z.enum(["internal", "shared"]).default("internal"),
            apply: z.boolean().default(false),
        }).strict(), annotations: W,
    }, call("/adaptive/edit-points"));
}
//# sourceMappingURL=modeling.js.map
import { z } from "zod";
import { existsSync, statSync, mkdirSync, mkdtempSync } from "node:fs";
import { join, basename, extname, dirname } from "node:path";
import { tmpdir } from "node:os";
import { open3dm, walk, segments, segLength, segExact, closedArea, unitsOf, layerNames, isCurve, blockName } from "../services/rhino.js";
import { rhinoToDxf, dxfToRhino } from "../services/rhinoConvert.js";
import { readDxf, layerMatcher } from "../services/dxfReader.js";
import { convertDwg } from "./cadFile.js";
const txt = (o) => ({ content: [{ type: "text", text: typeof o === "string" ? o : JSON.stringify(o, null, 2) }] });
const fail = (m) => ({ ...txt(`Error: ${m}`), isError: true });
const r3 = (n) => Math.round(n * 1000) / 1000;
export function registerRhinoFileTools(server) {
    server.registerTool("revit_rhino_takeoff", {
        title: "Rhino .3dm takeoff (no Rhino needed)",
        description: `直接讀 Rhino .3dm（Rhino 5–8）算數字，不需要開 Rhino。
mode：
- summary：單位、圖層數、物件類型統計、各圖層的物件數／曲線總長／封閉曲線面積／圖塊數／實體數
- measure：指定圖層的曲線總長、封閉曲線面積與個數
- blocks：圖塊引用數量表（依圖塊名稱，可依圖層分開）
- text：搜尋文字點（TextDot）。一般文字物件（Text）rhino3dm 讀不到內容，只計數。
explode=true 時圖塊展開後一起計算長度與面積（預設 false：圖塊只計數）。layers 可用萬用字元（"建物*"、"*::道路"）。
弧與直線精確計算；NURBS 曲線用取樣，回報 approxCurves 數。長度單位照檔案單位，面積為單位平方。`,
        inputSchema: z.object({
            path: z.string().describe(".3dm 完整路徑"),
            mode: z.enum(["summary", "measure", "blocks", "text"]).default("summary"),
            layers: z.array(z.string()).optional(),
            explode: z.boolean().default(false),
            byLayer: z.boolean().default(false),
            query: z.string().optional(),
            limit: z.number().int().min(1).max(5000).default(300),
        }).strict(),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (a) => {
        try {
            if (!existsSync(a.path))
                return fail(`找不到檔案：${a.path}`);
            const { rh, doc, ms, cached } = await open3dm(a.path);
            const inLayer = layerMatcher(a.layers);
            const meta = { file: a.path, units: unitsOf(rh, doc), loadMs: ms, cached, layerTable: layerNames(doc).length,
                blockDefinitions: doc.instanceDefinitions().count };
            const per = new Map(), types = new Map();
            const blocks = new Map(), dots = [];
            let approx = 0;
            walk(rh, doc, a.explode && a.mode !== "blocks", ({ geom, type, layer }) => {
                if (!inLayer(layer))
                    return;
                types.set(type, (types.get(type) ?? 0) + 1);
                const s = per.get(layer) ?? { objects: 0, curves: 0, length: 0, closed: 0, closedArea: 0, blocks: 0, solids: 0, meshes: 0, textDots: 0 };
                s.objects++;
                if (isCurve(type) && geom && a.mode !== "blocks" && a.mode !== "text") {
                    const seg = segments(rh, geom);
                    if (!segExact(seg))
                        approx++;
                    s.curves++;
                    s.length += segLength(seg);
                    // 非平面的封閉曲線算的是投影到其平均平面的面積
                    if (geom.isClosed === true) {
                        s.closed++;
                        s.closedArea += closedArea(seg);
                    }
                }
                else if (type === "InstanceReference") {
                    s.blocks++;
                    const k = blockName(doc, geom) + (a.byLayer ? ` @${layer}` : "");
                    blocks.set(k, (blocks.get(k) ?? 0) + 1);
                }
                else if (type === "Extrusion" || type === "Brep" || type === "SubD")
                    s.solids++;
                else if (type === "Mesh")
                    s.meshes++;
                else if (type === "TextDot") {
                    s.textDots++;
                    if (a.mode === "text" && (geom.text ?? "").toLowerCase().includes((a.query ?? "").toLowerCase()))
                        dots.push({ text: geom.text, layer, at: geom.point.map(r3) });
                }
                per.set(layer, s);
            });
            const rows = [...per].sort((x, y) => y[1].objects - x[1].objects).slice(0, a.limit)
                .map(([layer, s]) => ({ layer, ...s, length: r3(s.length), closedArea: r3(s.closedArea) }));
            if (a.mode === "summary")
                return txt({ ...meta, objectTypes: Object.fromEntries(types), approxCurves: approx, layers: rows });
            if (a.mode === "measure") {
                const tot = rows.reduce((t, r) => ({ length: t.length + r.length, closedArea: t.closedArea + r.closedArea, closed: t.closed + r.closed }), { length: 0, closedArea: 0, closed: 0 });
                return txt({ ...meta, total: { length: r3(tot.length), closedArea: r3(tot.closedArea), closedCurves: tot.closed }, approxCurves: approx,
                    layers: rows.map(({ layer, curves, length, closed, closedArea }) => ({ layer, curves, length, closed, closedArea })),
                    note: "封閉面積為各封閉曲線自己的面積加總，重疊或巢狀的框會重複計算。" });
            }
            if (a.mode === "blocks") {
                const list = [...blocks].sort((x, y) => y[1] - x[1]).slice(0, a.limit).map(([key, count]) => ({ key, count }));
                return txt({ ...meta, totalRefs: [...blocks.values()].reduce((s, n) => s + n, 0), kinds: blocks.size, rows: list });
            }
            return txt({ ...meta, textObjects: types.get("Text") ?? 0, matched: dots.length, items: dots.slice(0, a.limit),
                note: types.get("Text") ? "一般文字物件（Text）的內容 rhino3dm 讀不到，只有文字點（TextDot）可搜尋。" : undefined });
        }
        catch (e) {
            return fail(e instanceof Error ? e.message : String(e));
        }
    });
    server.registerTool("revit_rhino_convert", {
        title: "Convert Rhino .3dm ⇄ DXF/DWG (no Rhino needed)",
        description: `Rhino 與 CAD 互轉，不需要開 Rhino／AutoCAD。方向依來源副檔名：
- .3dm → .dxf：圖層與顏色保留（R12 只有 9 色，取最接近的色號）；曲線（直線、弧、聚合線精確，NURBS 取樣）；文字點→TEXT；網格→3DFACE；
  實體（Extrusion／Brep）依 solids：edges＝輸出邊線（預設）、mesh＝輸出檔案內存的顯示網格（沒有時改輸出邊線）、skip＝略過；圖塊展開到實際位置。
- .dxf／.dwg → .3dm：圖層、顏色、單位保留；直線、聚合線（含弧段）、圓、弧以精確 NURBS 表示；SPLINE 有控制點時精確轉換；文字→文字點；
  圖塊保留為 Rhino 圖塊（explodeBlocks=true 改成展開）；尺寸標註、填充不轉。DWG 先自動轉 DXF（需要 LibreDWG 或 ODA，見 revit_dwg_to_dxf）。
- rhinoVersion：輸出 3dm 版本，預設 7（Rhino 7、8 都能開）
- outFolder：不給就放在原檔旁邊；overwrite 預設 false；apply=false（預設）只回報會輸出到哪裡
只會新增檔案，不改動原檔。`,
        inputSchema: z.object({
            path: z.string().describe(".3dm、.dxf 或 .dwg"),
            outFolder: z.string().optional(),
            overwrite: z.boolean().default(false),
            apply: z.boolean().default(false),
            layers: z.array(z.string()).optional().describe("3dm → dxf：只輸出這些圖層（萬用字元）"),
            solids: z.enum(["edges", "mesh", "skip"]).default("edges"),
            meshes: z.boolean().default(true).describe("3dm → dxf：網格物件是否輸出"),
            textHeight: z.number().positive().optional().describe("3dm → dxf：文字高（檔案單位），預設依單位"),
            rhinoVersion: z.union([z.literal(7), z.literal(8)]).default(7),
            explodeBlocks: z.boolean().default(false),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (a) => {
        try {
            if (!existsSync(a.path))
                return fail(`找不到檔案：${a.path}`);
            const ext = extname(a.path).toLowerCase();
            if (![".3dm", ".dxf", ".dwg"].includes(ext))
                return fail("只支援 .3dm、.dxf、.dwg。");
            const toExt = ext === ".3dm" ? ".dxf" : ".3dm";
            const outDir = a.outFolder ?? dirname(a.path);
            const out = join(outDir, basename(a.path, ext) + toExt);
            if (out.toLowerCase() === a.path.toLowerCase())
                return fail("輸出檔與來源相同。");
            const exists = existsSync(out);
            if (!a.apply)
                return txt({ preview: true, from: a.path, to: out,
                    action: exists && !a.overwrite ? "略過（已有同名檔，overwrite=true 才覆寫）" : exists ? "覆寫" : "新增", next: "確認後帶 apply=true 執行。" });
            if (exists && !a.overwrite)
                return txt({ status: "skipped", to: out, reason: "已有同名檔" });
            mkdirSync(outDir, { recursive: true });
            const t0 = Date.now();
            if (ext === ".3dm") {
                const { doc } = await open3dm(a.path);
                const r = await rhinoToDxf(doc, out, { solids: a.solids, meshes: a.meshes, textHeight: a.textHeight, layers: a.layers?.length ? layerMatcher(a.layers) : undefined });
                return txt({ status: "converted", from: a.path, to: out, ms: Date.now() - t0, sizeKb: Math.round(statSync(out).size / 1024), ...r,
                    note: r.approx ? `${r.approx} 條曲線（NURBS 或非水平的弧）以取樣折線輸出。` : undefined });
            }
            const dxf = ext === ".dwg" ? convertDwg(a.path, mkdtempSync(join(tmpdir(), "revit-mcp-dwg-"))).dxf : a.path;
            const r = await dxfToRhino(readDxf(dxf), out, { version: a.rhinoVersion, explodeBlocks: a.explodeBlocks });
            return txt({ status: "converted", from: a.path, to: out, rhinoVersion: a.rhinoVersion, ms: Date.now() - t0, sizeKb: Math.round(statSync(out).size / 1024), ...r });
        }
        catch (e) {
            return fail(e instanceof Error ? e.message : String(e));
        }
    });
}
//# sourceMappingURL=rhinoFile.js.map
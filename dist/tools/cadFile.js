import { z } from "zod";
import { existsSync, readdirSync, mkdtempSync, mkdirSync, statSync } from "node:fs";
import { join, basename, extname, dirname } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { readDxf, lengthOf, areaOf, textOf, val, num, unitName, layerMatcher } from "../services/dxfReader.js";
const txt = (o) => ({ content: [{ type: "text", text: typeof o === "string" ? o : JSON.stringify(o, null, 2) }] });
const fail = (m) => ({ ...txt(`Error: ${m}`), isError: true });
const r3 = (n) => Math.round(n * 1000) / 1000;
/**
 * 找 DWG→DXF 轉檔程式，順序：環境變數 REVIT_MCP_DWG2DXF → ODA File Converter → LibreDWG dwg2dxf。
 * LibreDWG（GNU，GPLv3）免安裝：scripts/install-libredwg.ps1 會下載官方 release、核對 SHA-256，
 * 解壓到 %LOCALAPPDATA%\revit-mcp\tools\libredwg-<版本>。這裡只把它當外部程式呼叫，不連結它的程式碼。
 */
export function findDwgConverter() {
    const env = process.env.REVIT_MCP_DWG2DXF;
    if (env && existsSync(env))
        return { kind: /oda/i.test(basename(env)) ? "oda" : /dwg2dxf/i.test(basename(env)) ? "libredwg" : "custom", exe: env };
    const roots = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]].filter(Boolean).map((p) => join(p, "ODA"));
    for (const r of roots) {
        if (!existsSync(r))
            continue;
        for (const d of readdirSync(r).sort().reverse()) {
            const exe = join(r, d, "ODAFileConverter.exe");
            if (existsSync(exe))
                return { kind: "oda", exe };
        }
    }
    const tools = join(process.env.LOCALAPPDATA ?? "", "revit-mcp", "tools");
    if (existsSync(tools)) {
        for (const d of readdirSync(tools).filter((n) => /^libredwg/i.test(n)).sort().reverse()) {
            const exe = join(tools, d, "dwg2dxf.exe");
            if (existsSync(exe))
                return { kind: "libredwg", exe };
        }
    }
    for (const dir of (process.env.PATH ?? "").split(";")) {
        const exe = join(dir, "dwg2dxf.exe");
        if (dir && existsSync(exe))
            return { kind: "libredwg", exe };
    }
    return null;
}
export const NO_CONVERTER = "這台電腦沒有 DWG 轉 DXF 的程式。可選：(1) 執行 revit-mcp 資料夾裡的 scripts\\install-libredwg.ps1（免費、免安裝，約 13 MB）；" +
    "(2) 安裝免費的 ODA File Converter（opendesign.com）；(3) 在 AutoCAD 另存成 DXF；" +
    "(4) 圖已連結進開著的 Revit 時，改用 revit_cad_extract。";
/** 把一個 DWG 轉成 DXF 存到 outDir，回傳 DXF 路徑與轉檔程式的訊息。 */
export function convertDwg(dwg, outDir, conv = findDwgConverter()) {
    if (!conv)
        throw new Error(NO_CONVERTER);
    const dxf = join(outDir, basename(dwg, extname(dwg)) + ".dxf");
    let log = "";
    try {
        if (conv.kind === "oda") {
            // 參數：輸入資料夾 輸出資料夾 版本 格式 遞迴 稽核 篩選
            execFileSync(conv.exe, [dirname(dwg), outDir, "ACAD2018", "DXF", "0", "1", basename(dwg)], { timeout: 300_000, windowsHide: true });
        }
        else {
            // dwg2dxf 把警告寫到 stderr，成功時 exit 0
            log = execFileSync(conv.exe, ["-y", "-o", dxf, dwg], { timeout: 300_000, windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) ?? "";
        }
    }
    catch (e) {
        const err = e;
        throw new Error(`轉檔失敗（${conv.kind}）：${String(err.stderr ?? err.message ?? e).trim().split("\n").slice(-3).join(" ")}`);
    }
    if (!existsSync(dxf))
        throw new Error(`轉檔程式（${conv.kind}）沒有產生 ${dxf}。`);
    return { dxf, converter: conv, log };
}
function dwgToDxf(dwg) {
    return convertDwg(dwg, mkdtempSync(join(tmpdir(), "revit-mcp-dwg-"))).dxf;
}
const cache = new Map();
function load(path) {
    const st = statSync(path);
    const key = `${path}|${st.mtimeMs}`;
    const hit = cache.get(key);
    if (hit)
        return { doc: hit, source: path };
    const ext = extname(path).toLowerCase();
    if (ext !== ".dwg" && ext !== ".dxf")
        throw new Error("只支援 .dxf 與 .dwg。");
    const dxf = ext === ".dwg" ? dwgToDxf(path) : path;
    const doc = readDxf(dxf);
    cache.set(key, doc);
    while (cache.size > 3)
        cache.delete(cache.keys().next().value);
    return { doc, source: dxf };
}
/** 尺寸顯示文字裡的數字；"<>" 代表顯示實測值。 */
export function dimCheck(e, tolerance) {
    let measured = num(e, 42, NaN);
    if (!Number.isFinite(measured)) {
        // 有些程式不寫實測值（42），線性／對齊尺寸用定義點自己算
        const kind = num(e, 70) & 7, dx = num(e, 14) - num(e, 13), dy = num(e, 24) - num(e, 23);
        if (kind === 1)
            measured = Math.hypot(dx, dy);
        else if (kind === 0) {
            const r = (num(e, 50) * Math.PI) / 180;
            measured = Math.abs(dx * Math.cos(r) + dy * Math.sin(r));
        }
    }
    const raw = (val(e, 1) ?? "").trim();
    if (!raw || raw === "<>" || !Number.isFinite(measured))
        return null;
    const shown = raw.replace(/\\[A-Za-z][^;]*;/g, "").replace(/[{}]/g, "");
    if (shown.includes("<>"))
        return null; // 前後綴文字＋實測值，不算改寫
    const m = /-?\d+(?:[.,]\d+)?/.exec(shown.replace(/,(?=\d{3}\b)/g, ""));
    if (!m)
        return { measured, shown, shownValue: null, reason: "以文字取代尺寸值（沒有數字）" };
    const sv = Number(m[0].replace(",", "."));
    // 容許單位換算（mm↔cm↔m）造成的十進位倍數
    const ok = [1, 10, 100, 1000, 0.1, 0.01, 0.001].some((f) => Math.abs(sv - measured * f) <= Math.max(tolerance * f, 1e-9));
    return ok ? null : { measured, shown, shownValue: sv, reason: "顯示值與實測值不符" };
}
export function registerCadFileTools(server) {
    registerDwgToDxf(server);
    server.registerTool("revit_cad_takeoff", {
        title: "CAD takeoff / BOM / dimension audit from DXF or DWG (no Revit needed)",
        description: `直接讀 DXF（有 DWG 轉檔程式〔LibreDWG 或 ODA〕時也可直接給 DWG，會自動轉檔）算數字，不需要開 Revit／AutoCAD。數字全由幾何算出，不靠看圖估。
mode：
- summary：圖檔版本、單位、各圖層的物件數、曲線總長、封閉面積、圖塊數
- blocks：圖塊數量表（BOM），可依圖層分開；attrTag 指定屬性標籤時再依屬性值分組（例如門型號）
- measure：指定圖層的曲線總長、封閉圖形面積與個數（例：牆線長、房間框面積）
- dimensions：假尺寸檢查——標註文字被改寫成與實測值不同的尺寸（容許 mm／cm／m 換算）
- text：搜尋文字（TEXT／MTEXT／圖塊屬性），回傳內容、圖層與座標
layers 可用萬用字元（A-WALL*、*門*）。只算模型空間；圖塊內的線不展開計長（圖塊用 blocks 計數）。長度／面積單位照圖檔 $INSUNITS。
圖已連結進開著的 Revit 時，也可用 revit_cad_extract／revit_cad_wall_diff 做 Revit 與 CAD 比對。`,
        inputSchema: z.object({
            path: z.string().describe(".dxf 或 .dwg 完整路徑"),
            mode: z.enum(["summary", "blocks", "measure", "dimensions", "text"]).default("summary"),
            layers: z.array(z.string()).optional(),
            byLayer: z.boolean().default(false).describe("blocks：依圖層分開計數"),
            attrTag: z.string().optional().describe("blocks：依這個圖塊屬性的值分組"),
            blockFilter: z.string().optional().describe("blocks：圖塊名稱萬用字元"),
            query: z.string().optional().describe("text：要找的文字（不分大小寫，部分符合）"),
            tolerance: z.number().min(0).default(0.5).describe("dimensions：容許差（圖檔單位）"),
            limit: z.number().int().min(1).max(5000).default(300),
        }).strict(),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (a) => {
        try {
            if (!existsSync(a.path))
                return fail(`找不到檔案：${a.path}`);
            const { doc, source } = load(a.path);
            const inLayer = layerMatcher(a.layers);
            const model = doc.entities.filter((e) => !e.paper);
            const meta = { file: a.path, convertedFrom: source !== a.path ? source : undefined, version: doc.version, encoding: doc.encoding, units: unitName(doc.insUnits) };
            if (a.mode === "summary") {
                const per = new Map();
                for (const e of model) {
                    if (!inLayer(e.layer))
                        continue;
                    const s = per.get(e.layer) ?? { entities: 0, length: 0, closedArea: 0, closed: 0, blocks: 0, texts: 0 };
                    s.entities++;
                    s.length += lengthOf(e);
                    const ar = areaOf(e);
                    if (ar != null) {
                        s.closedArea += ar;
                        s.closed++;
                    }
                    if (e.type === "INSERT")
                        s.blocks++;
                    if (textOf(e) != null)
                        s.texts++;
                    per.set(e.layer, s);
                }
                const types = new Map();
                for (const e of model)
                    types.set(e.type, (types.get(e.type) ?? 0) + 1);
                const layers = [...per].sort((x, y) => y[1].entities - x[1].entities).slice(0, a.limit)
                    .map(([layer, s]) => ({ layer, ...s, length: r3(s.length), closedArea: r3(s.closedArea) }));
                return txt({ ...meta, modelEntities: model.length, paperEntities: doc.entities.length - model.length,
                    layerTable: doc.layers.length, blockDefinitions: doc.blocks.size, entityTypes: Object.fromEntries(types), layers });
            }
            if (a.mode === "blocks") {
                const bf = a.blockFilter ? layerMatcher([a.blockFilter]) : () => true;
                const groups = new Map();
                for (const e of model) {
                    if (e.type !== "INSERT" || !inLayer(e.layer))
                        continue;
                    const name = val(e, 2)?.trim() ?? "?";
                    if (!bf(name))
                        continue;
                    let key = name;
                    if (a.byLayer)
                        key += ` @${e.layer}`;
                    if (a.attrTag) {
                        const at = (e.sub ?? []).find((s) => s.type === "ATTRIB" && (val(s, 2) ?? "").trim().toLowerCase() === a.attrTag.toLowerCase());
                        key += ` [${a.attrTag}=${at ? textOf(at) : "(無)"}]`;
                    }
                    groups.set(key, (groups.get(key) ?? 0) + 1);
                }
                const rows = [...groups].sort((x, y) => y[1] - x[1]).slice(0, a.limit).map(([key, count]) => ({ key, count }));
                return txt({ ...meta, totalInserts: [...groups.values()].reduce((s, n) => s + n, 0), kinds: groups.size, rows });
            }
            if (a.mode === "measure") {
                if (!a.layers?.length)
                    return fail("measure 模式要給 layers。");
                const per = new Map();
                for (const e of model) {
                    if (!inLayer(e.layer))
                        continue;
                    const L = lengthOf(e), ar = areaOf(e);
                    if (!L && ar == null)
                        continue;
                    const s = per.get(e.layer) ?? { length: 0, curves: 0, closedArea: 0, closed: 0 };
                    if (L) {
                        s.length += L;
                        s.curves++;
                    }
                    if (ar != null) {
                        s.closedArea += ar;
                        s.closed++;
                    }
                    per.set(e.layer, s);
                }
                const rows = [...per].map(([layer, s]) => ({ layer, ...s, length: r3(s.length), closedArea: r3(s.closedArea) }));
                const tot = rows.reduce((t, r) => ({ length: t.length + r.length, closedArea: t.closedArea + r.closedArea, closed: t.closed + r.closed }), { length: 0, closedArea: 0, closed: 0 });
                return txt({ ...meta, total: { length: r3(tot.length), closedArea: r3(tot.closedArea), closedShapes: tot.closed }, layers: rows,
                    note: "面積為封閉聚合線／圓各自面積加總，重疊或巢狀的框會重複計算。" });
            }
            if (a.mode === "dimensions") {
                const dims = model.filter((e) => e.type === "DIMENSION" && inLayer(e.layer));
                const bad = [];
                for (const e of dims) {
                    const c = dimCheck(e, a.tolerance);
                    if (c)
                        bad.push({ handle: val(e, 5)?.trim(), layer: e.layer, ...c, measured: r3(c.measured), at: [r3(num(e, 11)), r3(num(e, 21))] });
                }
                return txt({ ...meta, dimensions: dims.length, overridden: bad.length, items: bad.slice(0, a.limit) });
            }
            // text
            const q = (a.query ?? "").toLowerCase();
            const hits = [];
            for (const e of model) {
                if (!inLayer(e.layer))
                    continue;
                const t = textOf(e);
                if (t != null && t.toLowerCase().includes(q))
                    hits.push({ text: t, layer: e.layer, type: e.type, at: [r3(num(e, 10)), r3(num(e, 20))] });
                for (const s of e.sub ?? []) {
                    const st = textOf(s);
                    if (st != null && st.toLowerCase().includes(q))
                        hits.push({ text: st, layer: s.layer, type: s.type, at: [r3(num(s, 10)), r3(num(s, 20))], block: val(e, 2)?.trim() });
                }
            }
            return txt({ ...meta, matched: hits.length, items: hits.slice(0, a.limit) });
        }
        catch (e) {
            return fail(e instanceof Error ? e.message : String(e));
        }
    });
}
/** revit_dwg_to_dxf：DWG 批次轉 DXF（不需要 AutoCAD／Revit）。 */
function registerDwgToDxf(server) {
    server.registerTool("revit_dwg_to_dxf", {
        title: "Convert DWG to DXF (no AutoCAD needed)",
        description: `把 DWG 轉成 DXF，可給單一檔案或整個資料夾（批次）。不需要 AutoCAD 或 Revit。
轉檔程式依序找：環境變數 REVIT_MCP_DWG2DXF、ODA File Converter、LibreDWG dwg2dxf（scripts\\install-libredwg.ps1 可一鍵安裝）。
- outFolder：輸出資料夾；不給就放在原檔旁邊
- overwrite：已有同名 DXF 時是否覆寫（預設 false＝略過）
- apply：false（預設）只列出會轉哪些檔、輸出到哪裡；true 才實際轉檔
只會新增 DXF 檔，不會改動原本的 DWG。轉好的 DXF 可直接給 revit_cad_takeoff 算量。`,
        inputSchema: z.object({
            path: z.string().describe("DWG 檔或含 DWG 的資料夾"),
            outFolder: z.string().optional(),
            recursive: z.boolean().default(false).describe("資料夾模式時是否含子資料夾"),
            overwrite: z.boolean().default(false),
            apply: z.boolean().default(false),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (a) => {
        try {
            if (!existsSync(a.path))
                return fail(`找不到：${a.path}`);
            const list = [];
            const walk = (dir) => {
                for (const n of readdirSync(dir)) {
                    const p = join(dir, n);
                    if (statSync(p).isDirectory()) {
                        if (a.recursive)
                            walk(p);
                    }
                    else if (extname(n).toLowerCase() === ".dwg")
                        list.push(p);
                }
            };
            if (statSync(a.path).isDirectory())
                walk(a.path);
            else if (extname(a.path).toLowerCase() === ".dwg")
                list.push(a.path);
            if (!list.length)
                return fail("沒有找到 .dwg 檔。");
            const conv = findDwgConverter();
            const plan = list.map((src) => {
                const outDir = a.outFolder ?? dirname(src);
                const dxf = join(outDir, basename(src, extname(src)) + ".dxf");
                return { src, outDir, dxf, exists: existsSync(dxf) };
            });
            if (!a.apply) {
                return txt({ preview: true, converter: conv ?? null, note: conv ? undefined : NO_CONVERTER,
                    files: plan.map((p) => ({ dwg: p.src, dxf: p.dxf, action: p.exists && !a.overwrite ? "略過（已有 DXF）" : p.exists ? "覆寫" : "新增" })),
                    next: "確認後帶 apply=true 執行。" });
            }
            if (!conv)
                return fail(NO_CONVERTER);
            const results = [];
            for (const p of plan) {
                if (p.exists && !a.overwrite) {
                    results.push({ dwg: p.src, dxf: p.dxf, status: "skipped" });
                    continue;
                }
                mkdirSync(p.outDir, { recursive: true });
                const t0 = Date.now();
                try {
                    convertDwg(p.src, p.outDir, conv);
                    results.push({ dwg: p.src, dxf: p.dxf, status: "converted", ms: Date.now() - t0, sizeKb: Math.round(statSync(p.dxf).size / 1024) });
                }
                catch (e) {
                    results.push({ dwg: p.src, dxf: p.dxf, status: "failed", error: e instanceof Error ? e.message : String(e) });
                }
            }
            const n = (s) => results.filter((r) => r.status === s).length;
            return txt({ converter: conv, converted: n("converted"), skipped: n("skipped"), failed: n("failed"), results });
        }
        catch (e) {
            return fail(e instanceof Error ? e.message : String(e));
        }
    });
}
//# sourceMappingURL=cadFile.js.map
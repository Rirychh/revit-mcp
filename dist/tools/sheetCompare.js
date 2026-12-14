import { z } from "zod";
import { existsSync, readdirSync, statSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { join, basename, extname } from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import { PDF_COMPARE_PY } from "../services/pdfCompare.py.js";
const txt = (o) => ({ content: [{ type: "text", text: typeof o === "string" ? o : JSON.stringify(o, null, 2) }] });
const fail = (m) => ({ ...txt(`Error: ${m}`), isError: true });
// 出圖日期、列印時間這類每次都不同的字預設不算變動
const DEFAULT_IGNORE = [String.raw `^\d{2,4}[./-]\d{1,2}[./-]\d{1,2}$`, String.raw `^\d{1,2}:\d{2}(:\d{2})?$`];
const listPdfs = (p) => statSync(p).isDirectory()
    ? readdirSync(p).filter((f) => extname(f).toLowerCase() === ".pdf").map((f) => join(p, f))
    : [p];
/** 先比完整檔名，對不到再用「第一個分隔符前的圖號」配對（圖名改了也對得到）。 */
export function pairUp(oldFiles, newFiles, separator) {
    const stem = (f) => basename(f, extname(f));
    const num = (f) => { const s = stem(f); const k = s.indexOf(separator); return k > 0 ? s.slice(0, k) : s; };
    const pairs = [], usedOld = new Set(), usedNew = new Set();
    for (const by of [stem, num]) {
        const m = new Map(oldFiles.filter((f) => !usedOld.has(f)).map((f) => [by(f), f]));
        for (const n of newFiles) {
            if (usedNew.has(n))
                continue;
            const o = m.get(by(n));
            if (o && !usedOld.has(o)) {
                pairs.push([num(n), o, n]);
                usedOld.add(o);
                usedNew.add(n);
            }
        }
    }
    return { pairs, removed: oldFiles.filter((f) => !usedOld.has(f)), added: newFiles.filter((f) => !usedNew.has(f)) };
}
/** 退路：解開所有 stream 後做雜湊（去掉 /CreationDate、/ModDate、/ID 等每次都變的欄位）。 */
export function pdfFingerprint(file) {
    const buf = readFileSync(file);
    const h = createHash("sha256");
    const parts = [];
    let i = 0;
    for (;;) {
        const s = buf.indexOf("stream", i, "latin1");
        if (s < 0)
            break;
        let start = s + 6;
        if (buf[start] === 0x0d)
            start++;
        if (buf[start] === 0x0a)
            start++;
        const e = buf.indexOf("endstream", start, "latin1");
        if (e < 0)
            break;
        const raw = buf.subarray(start, e);
        let data;
        try {
            data = inflateSync(raw);
        }
        catch {
            data = raw;
        }
        parts.push(createHash("sha1").update(data).digest("hex"));
        i = e + 9;
    }
    parts.sort().forEach((p) => h.update(p));
    return h.digest("hex");
}
function runPython(script, argFile) {
    const py = process.env.REVIT_MCP_PYTHON || "python";
    return new Promise((resolve, reject) => {
        execFile(py, [script, argFile], { timeout: 30 * 60 * 1000, maxBuffer: 64 * 1024 * 1024, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: "utf-8" } }, (err, stdout, stderr) => err ? reject(new Error(stderr?.trim() || err.message)) : resolve(stdout));
    });
}
export function registerSheetCompareTools(server) {
    server.registerTool("revit_compare_sheet_pdfs", {
        title: "Compare two sets of sheet PDFs (no Revit needed)",
        description: `比對兩次出圖的 PDF（例如 revit_export_sheets_pdf 匯出的上一版與這一版），逐張回報有無變動與變動範圍。不需要開 Revit。
配對：先比完整檔名，對不到再用圖號（檔名第一個 separator 前的部分）。
有 Python＋PyMuPDF 時：比對文字與向量線條，回報新增／刪除的文字、變動的線條數、變動範圍（圖紙座標 mm，左上角為原點），
並在 outFolder 輸出新版圖紙加紅框（新增／變動）與藍框（刪除的文字）的 PNG。
沒有時：只用內容雜湊判斷「有變動／沒變動」（method=hash）。
出圖日期、時間這類每次都會變的字預設忽略，可用 ignore 加正規表示式。`,
        inputSchema: z.object({
            oldPath: z.string().describe("上一版：PDF 資料夾或單一 PDF"),
            newPath: z.string().describe("這一版：PDF 資料夾或單一 PDF"),
            outFolder: z.string().optional().describe("標註 PNG 輸出資料夾（不給就只回報不出圖）"),
            separator: z.string().default("_").describe("檔名裡圖號與圖名的分隔符"),
            dpi: z.number().int().min(36).max(300).default(100),
            ignore: z.array(z.string()).optional().describe("額外要忽略的文字（正規表示式，比對單字）"),
            method: z.enum(["auto", "vector", "hash"]).default("auto"),
        }).strict(),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (a) => {
        try {
            for (const p of [a.oldPath, a.newPath])
                if (!existsSync(p))
                    return fail(`找不到：${p}`);
            const { pairs, added, removed } = pairUp(listPdfs(a.oldPath), listPdfs(a.newPath), a.separator);
            if (!pairs.length)
                return fail("兩邊沒有對得上的 PDF（檔名與圖號都不同）。");
            let method = a.method === "hash" ? "hash" : "vector";
            let sheets = [];
            let fallbackReason;
            if (method === "vector") {
                try {
                    const dir = mkdtempSync(join(tmpdir(), "revit-mcp-cmp-"));
                    const script = join(dir, "pdf_compare.py"), argFile = join(dir, "args.json");
                    writeFileSync(script, PDF_COMPARE_PY, "utf8");
                    if (a.outFolder)
                        mkdirSync(a.outFolder, { recursive: true });
                    writeFileSync(argFile, JSON.stringify({ pairs, out: a.outFolder ?? null, dpi: a.dpi, ignore: [...DEFAULT_IGNORE, ...(a.ignore ?? [])] }), "utf8");
                    sheets = JSON.parse(await runPython(script, argFile));
                }
                catch (e) {
                    if (a.method === "vector")
                        return fail(`向量比對需要 Python 與 PyMuPDF（pip install pymupdf）：${e instanceof Error ? e.message : e}`);
                    method = "hash";
                    fallbackReason = `沒有可用的 Python＋PyMuPDF，改用雜湊比對（${(e instanceof Error ? e.message : String(e)).split("\n").pop()}）`;
                }
            }
            if (method === "hash") {
                sheets = pairs.map(([key, o, n]) => ({ key, old: o, new: n, status: pdfFingerprint(o) === pdfFingerprint(n) ? "same" : "changed" }));
            }
            const count = (s) => sheets.filter((x) => x.status === s).length;
            return txt({
                method, note: fallbackReason,
                summary: { compared: pairs.length, changed: count("changed"), same: count("same"), errors: count("error"), added: added.length, removed: removed.length },
                changed: sheets.filter((x) => x.status !== "same"),
                same: sheets.filter((x) => x.status === "same").map((x) => x.key),
                addedSheets: added.map((f) => basename(f)), removedSheets: removed.map((f) => basename(f)),
            });
        }
        catch (e) {
            return fail(e instanceof Error ? e.message : String(e));
        }
    });
}
//# sourceMappingURL=sheetCompare.js.map
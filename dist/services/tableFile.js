// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { inflateRawSync } from "node:zlib";
export function readTable(path, sheet, headerRow) {
    const ext = extname(path).toLowerCase();
    const bytes = readFileSync(path);
    let grid;
    let sheetName;
    let sheets;
    if (ext === ".xlsx" || ext === ".xlsm")
        ({ grid, sheetName, sheets } = readXlsx(bytes, sheet));
    else if (ext === ".xls")
        throw new Error("不支援舊版 .xls，請在 Excel 另存為 .xlsx 或 .csv。");
    else
        grid = parseDelimited(decodeText(bytes), ext === ".tsv" ? "\t" : undefined);
    return toTable(grid, headerRow, sheetName, sheets);
}
function toTable(grid, headerRow, sheet, sheets) {
    const nonEmpty = (r) => r.some((c) => c.trim() !== "");
    const h = headerRow && headerRow > 0 ? headerRow - 1 : grid.findIndex(nonEmpty);
    if (h < 0 || !grid[h])
        return { headers: [], rows: [], sheet, sheets };
    const seen = new Map();
    const headers = grid[h].map((x, i) => {
        let n = x.trim() || `欄${i + 1}`;
        const k = seen.get(n) ?? 0;
        seen.set(n, k + 1);
        if (k)
            n = `${n}#${k + 1}`;
        return n;
    });
    const rows = grid.slice(h + 1).filter(nonEmpty).map((r) => Object.fromEntries(headers.map((name, i) => [name, (r[i] ?? "").trim()])));
    return { headers, rows, sheet, sheets };
}
export function decodeText(bytes) {
    let t = new TextDecoder("utf-8").decode(bytes);
    if (t.includes("�")) {
        try {
            t = new TextDecoder("big5").decode(bytes);
        }
        catch { /* 沒有 Big5 解碼器 */ }
    }
    return t.replace(/^﻿/, "");
}
export function parseDelimited(text, delim) {
    if (!delim) {
        const first = text.split(/\r?\n/, 1)[0] ?? "";
        delim = (first.match(/\t/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? "\t" : ",";
    }
    const rows = [];
    let row = [];
    let cell = "";
    let q = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (q) {
            if (ch === '"') {
                if (text[i + 1] === '"') {
                    cell += '"';
                    i++;
                }
                else
                    q = false;
            }
            else
                cell += ch;
        }
        else if (ch === '"' && cell === "")
            q = true;
        else if (ch === delim) {
            row.push(cell);
            cell = "";
        }
        else if (ch === "\n" || ch === "\r") {
            if (ch === "\r" && text[i + 1] === "\n")
                i++;
            row.push(cell);
            rows.push(row);
            row = [];
            cell = "";
        }
        else
            cell += ch;
    }
    if (cell !== "" || row.length) {
        row.push(cell);
        rows.push(row);
    }
    return rows;
}
// ── xlsx ──────────────────────────────────────────────
function unzip(buf) {
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--)
        if (buf.readUInt32LE(i) === 0x06054b50) {
            eocd = i;
            break;
        }
    if (eocd < 0)
        throw new Error("不是有效的 .xlsx（找不到 zip 目錄）。檔案若在 Excel 開著也可以讀，但需先存檔。");
    const count = buf.readUInt16LE(eocd + 10);
    let p = buf.readUInt32LE(eocd + 16);
    const out = new Map();
    for (let n = 0; n < count; n++) {
        if (buf.readUInt32LE(p) !== 0x02014b50)
            break;
        const method = buf.readUInt16LE(p + 10);
        const csize = buf.readUInt32LE(p + 20);
        const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
        const local = buf.readUInt32LE(p + 42);
        const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
        const lNameLen = buf.readUInt16LE(local + 26), lExtraLen = buf.readUInt16LE(local + 28);
        const start = local + 30 + lNameLen + lExtraLen;
        const data = buf.subarray(start, start + csize);
        if (method === 0)
            out.set(name, data);
        else if (method === 8)
            out.set(name, inflateRawSync(data));
        p += 46 + nameLen + extraLen + commentLen;
    }
    return out;
}
const ent = (s) => s.replace(/&(lt|gt|amp|quot|apos|#x[0-9a-f]+|#\d+);/gi, (_, e) => e === "lt" ? "<" : e === "gt" ? ">" : e === "amp" ? "&" : e === "quot" ? '"' : e === "apos" ? "'"
    : e[1] === "x" || e[1] === "X" ? String.fromCodePoint(parseInt(e.slice(2), 16)) : String.fromCodePoint(parseInt(e.slice(1), 10)));
const textOf = (xml) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => ent(m[1])).join("");
function colIndex(ref) {
    const letters = ref.match(/^[A-Z]+/i)?.[0].toUpperCase() ?? "A";
    let n = 0;
    for (const ch of letters)
        n = n * 26 + (ch.charCodeAt(0) - 64);
    return n - 1;
}
function readXlsx(buf, sheet) {
    const files = unzip(buf);
    const get = (n) => files.get(n)?.toString("utf8");
    const wb = get("xl/workbook.xml");
    if (!wb)
        throw new Error("不是有效的 .xlsx（缺 workbook.xml）。");
    const rels = get("xl/_rels/workbook.xml.rels") ?? "";
    const relMap = new Map([...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => {
        const id = m[0].match(/\bId="([^"]+)"/)?.[1] ?? "";
        const target = m[0].match(/\bTarget="([^"]+)"/)?.[1] ?? "";
        return [id, target.startsWith("/") ? target.slice(1) : `xl/${target}`];
    }));
    const list = [...wb.matchAll(/<sheet\b[^>]*>/g)].map((m) => ({
        name: ent(m[0].match(/\bname="([^"]*)"/)?.[1] ?? ""),
        rid: m[0].match(/\br:id="([^"]+)"/)?.[1] ?? m[0].match(/\bid="([^"]+)"/)?.[1] ?? "",
    }));
    if (!list.length)
        throw new Error(".xlsx 裡沒有工作表。");
    let pick = list[0];
    if (typeof sheet === "number")
        pick = list[sheet - 1] ?? (() => { throw new Error(`沒有第 ${sheet} 個工作表；共有：${list.map((s) => s.name).join("、")}`); })();
    else if (sheet)
        pick = list.find((s) => s.name === sheet) ?? list.find((s) => s.name.includes(sheet))
            ?? (() => { throw new Error(`找不到工作表「${sheet}」；共有：${list.map((s) => s.name).join("、")}`); })();
    const xml = get(relMap.get(pick.rid) ?? "") ?? get(`xl/worksheets/sheet${list.indexOf(pick) + 1}.xml`);
    if (!xml)
        throw new Error(`讀不到工作表「${pick.name}」。`);
    const sst = [...(get("xl/sharedStrings.xml") ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]));
    const grid = [];
    for (const rm of xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
        const r = Number(rm[0].match(/\br="(\d+)"/)?.[1] ?? grid.length + 1) - 1;
        const row = [];
        for (const cm of (rm[1] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
            const attrs = cm[1];
            const body = cm[2] ?? "";
            const ref = attrs.match(/\br="([A-Z]+\d+)"/i)?.[1];
            const t = attrs.match(/\bt="([^"]+)"/)?.[1];
            const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
            let val = "";
            if (t === "s")
                val = sst[Number(v)] ?? "";
            else if (t === "inlineStr")
                val = textOf(body);
            else if (t === "b")
                val = v === "1" ? "TRUE" : "FALSE";
            else
                val = v != null ? ent(v) : "";
            row[ref ? colIndex(ref) : row.length] = val;
        }
        grid[r] = Array.from(row, (x) => x ?? "");
    }
    return { grid: Array.from(grid, (x) => x ?? []), sheetName: pick.name, sheets: list.map((s) => s.name) };
}
//# sourceMappingURL=tableFile.js.map
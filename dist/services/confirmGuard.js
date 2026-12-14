// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
/**
 * 大量／破壞性修改的確認門檻（參考 Loopi：刪除、取代或一次改超過 50 個元件前先問）。
 *
 * 規則（會改模型的工具，apply=true 或 dryRun=false 時檢查）：
 *  1. 破壞性工具（刪除、清除、取代、換類型、解散群組、同步中央…）一律要確認碼。
 *  2. 影響元件數超過門檻（預設 50）要確認碼。元件數取兩者較大值：
 *     - 參數裡的元件清單長度（elementIds、ids、updates…，含 pipeline 各步驟；表格列 rows 不算）
 *     - 同一組參數預檢時回報的數量（total、count、changes 清單…）
 *  3. 預檢結果需要確認時，回應最後附上確認碼；apply=true 時帶 confirm:"<碼>" 才執行。
 *     沒先預檢就直接 apply：自動先跑一次預檢、回報並附確認碼，模型不變。
 *  4. 確認碼綁定「工具＋參數內容」：參數改了就要重新預檢；30 分鐘失效。
 *
 * 設定：%LOCALAPPDATA%\revit-mcp\rules.json
 *   "confirmThreshold": 50     // 0 = 不看數量
 *   "confirmDestructive": true // false = 破壞性工具不強制
 * 環境變數 REVIT_MCP_CONFIRM=off 整個關閉。
 *
 * 數量是從參數與預檢回報推估的；工具的預檢沒有回報數量時只看參數裡的 id 清單。
 */
const DESTRUCTIVE = /(^|_)(delete|purge|replace|swap|change_type|ungroup|sync_with_central|close_document)(_|$)/;
const SYNC = /sync_with_central/;
const SKIP = new Set(["revit_list_instances", "revit_use_instance", "revit_toolsets",
    "revit_find_tools", "revit_describe_tool", "revit_call_read", "revit_call_tool"]);
const TTL_MS = 30 * 60 * 1000;
function loadRules() {
    const r = { threshold: 50, destructive: true, off: (process.env.REVIT_MCP_CONFIRM ?? "").toLowerCase() === "off" };
    try {
        const base = process.env.LOCALAPPDATA;
        if (base) {
            const cfg = JSON.parse(readFileSync(join(base, "revit-mcp", "rules.json"), "utf8").replace(/^﻿/, ""));
            if (typeof cfg?.confirmThreshold === "number" && cfg.confirmThreshold >= 0)
                r.threshold = cfg.confirmThreshold;
            if (cfg?.confirmThreshold === false)
                r.threshold = 0;
            if (cfg?.confirmDestructive === false)
                r.destructive = false;
        }
    }
    catch { /* 沒有 rules.json */ }
    return r;
}
const RULES = loadRules();
/** 預檢紀錄：fingerprint → 預檢回報的數量與時間。 */
const previews = new Map();
function stable(v) {
    if (Array.isArray(v))
        return `[${v.map(stable).join(",")}]`;
    if (v && typeof v === "object")
        return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`;
    return JSON.stringify(v ?? null);
}
const MODE_KEYS = new Set(["apply", "dryRun", "confirm", "document"]);
function fingerprint(tool, args) {
    const strip = (v) => {
        if (Array.isArray(v))
            return v.map(strip);
        if (v && typeof v === "object")
            return Object.fromEntries(Object.entries(v).filter(([k]) => !MODE_KEYS.has(k)).map(([k, x]) => [k, strip(x)]));
        return v;
    };
    return createHash("sha256").update(tool + "\n" + stable(strip(args))).digest("hex");
}
const codeOf = (fp) => fp.slice(0, 6);
// rows（表格列）、items 不算：表格大多數列可能對不到或沒變更，實際數量看預檢回報
// sheets／sheetnumbers：revit_build_sheet_set、revit_align_viewports；instanceids：revit_edit_adaptive_points
const LIST_KEY = /^(elementids|ids|elements|updates|targets|instances|instanceids|viewids|sheetids|sheets|sheetnumbers)$/i;
/** 參數裡 id 清單的最大長度（巢狀，含 pipeline steps）。 */
function argCount(v, depth = 0) {
    if (depth > 6 || v == null || typeof v !== "object")
        return 0;
    let best = 0;
    if (Array.isArray(v)) {
        for (const x of v)
            best = Math.max(best, argCount(x, depth + 1));
        return best;
    }
    for (const [k, x] of Object.entries(v)) {
        if (Array.isArray(x) && LIST_KEY.test(k))
            best = Math.max(best, x.length);
        best = Math.max(best, argCount(x, depth + 1));
    }
    return best;
}
// plannedcount：revit_resolve_warnings；tomove／toplace／toedit：revit_align_viewports、revit_place_adaptive、revit_edit_adaptive_points
// sheetcount：revit_export_sheet_set（選到幾張圖紙；可能覆蓋同名檔）
const COUNT_KEY = /^(total|count|affected\w*|matched\w*|elementcount|todelete\w*|deletecount|wouldchange|changecount|plannedcount|tomove|toplace|toedit|sheetcount)$/i;
const ARR_KEY = /^(changes|elements|todelete|deleted|targets|items|affected)$/i;
// 同一層的「新建＋更新」要相加（revit_build_sheet_set 的 toCreate／toUpdate）
const SUM_KEY = /^(tocreate|toupdate)$/i;
/** 預檢動作清單裡 action="delete" 的筆數（revit_resolve_warnings 的 actions[]，含 unplaced-rooms）。 */
const deleteActions = (arr) => arr.filter((x) => x && typeof x === "object" &&
    String(x.action ?? x.Action ?? "").toLowerCase() === "delete").length;
/** 從預檢回應推估影響數量與刪除數量。 */
function resultCount(res) {
    let n = 0, deleted = 0;
    const walk = (v, depth) => {
        if (depth > 4 || v == null || typeof v !== "object")
            return;
        if (Array.isArray(v)) {
            for (const x of v.slice(0, 50))
                walk(x, depth + 1);
            return;
        }
        const o = v;
        // ChangeTracker 的 documents[].added/modified/deleted.count
        if (Array.isArray(o.documents)) {
            for (const d of o.documents) {
                const a = d?.added?.count ?? 0, m = d?.modified?.count ?? 0, x = d?.deleted?.count ?? 0;
                n = Math.max(n, a + m + x);
                deleted = Math.max(deleted, x);
            }
        }
        let sum = 0;
        for (const [k, x] of Object.entries(o)) {
            if (typeof x === "number" && COUNT_KEY.test(k))
                n = Math.max(n, x);
            if (typeof x === "number" && SUM_KEY.test(k))
                sum += x;
            if (Array.isArray(x) && ARR_KEY.test(k))
                n = Math.max(n, x.length);
            if (Array.isArray(x))
                deleted = Math.max(deleted, deleteActions(x));
            if (/^(deleted|todelete)\w*$/i.test(k))
                deleted = Math.max(deleted, typeof x === "number" ? x : Array.isArray(x) ? x.length : 0);
            walk(x, depth + 1);
        }
        n = Math.max(n, sum);
    };
    if (res?.structuredContent)
        walk(res.structuredContent, 0);
    for (const c of res?.content ?? []) {
        if (c?.type !== "text" || typeof c.text !== "string")
            continue;
        for (const chunk of jsonChunks(c.text))
            walk(chunk, 0);
    }
    return { n, deleted };
}
function jsonChunks(t) {
    const out = [];
    const tryParse = (s) => { try {
        out.push(JSON.parse(s));
    }
    catch { /* 不是 JSON */ } };
    const trimmed = t.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("["))
        tryParse(trimmed);
    for (const m of t.matchAll(/```json\s*([\s\S]*?)```/g))
        tryParse(m[1]);
    return out;
}
const isApply = (a) => a.apply === true || a.dryRun === false;
const isPreview = (a) => a.apply === false || a.dryRun === true;
function previewArgs(schemaKeys, a) {
    if (schemaKeys.has("apply"))
        return { ...a, apply: false };
    if (schemaKeys.has("dryRun"))
        return { ...a, dryRun: true };
    return null;
}
function schemaKeysOf(schema) {
    const shape = typeof schema?._def?.shape === "function" ? schema._def.shape() : schema?.shape ?? schema;
    return new Set(shape && typeof shape === "object" ? Object.keys(shape) : []);
}
function syncNote() {
    const now = new Date();
    const file = process.env.LOCALAPPDATA
        ? join(process.env.LOCALAPPDATA, "revit-mcp", "audit", `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}.jsonl`)
        : "";
    let today = 0;
    try {
        if (file && existsSync(file)) {
            const d = now.toISOString().slice(0, 10);
            today = readFileSync(file, "utf8").split("\n").filter((l) => l.includes(`"time":"${d}`) && l.includes(`"mode":"apply"`)).length;
        }
    }
    catch { /* 讀不到就不寫數字 */ }
    return `\n⚠ 與中央同步後，Revit 會清除復原紀錄，Ctrl+Z 無法回到同步前的狀態。` +
        (file ? `\n本機寫入稽核紀錄：${file}（今天 apply 寫入 ${today} 筆），同步前可先核對。` : "");
}
function hold(fp, tool, why, preview) {
    const code = codeOf(fp);
    const msg = `⏸ 需要使用者確認才能執行（${why.join("；")}）。模型沒有變更。` +
        (SYNC.test(tool) ? syncNote() : "") +
        `\n請先把上面的預檢結果給使用者看，取得同意後再呼叫一次同樣的參數，加 apply=true 與 confirm:"${code}"。`;
    const content = [...(preview?.content ?? []), { type: "text", text: msg }];
    return { ...(preview ?? {}), content, isError: false };
}
/**
 * 必須在 installAuditContext 之後、installTargetGuard 之前安裝
 * （執行時順序：稽核 → 確認門檻 → 多 Revit 防呆 → 工具本身）。
 */
export function installConfirmGuard(server) {
    if (RULES.off)
        return;
    const inner = server.registerTool.bind(server);
    server.registerTool = (name, config, cb) => {
        if (SKIP.has(name) || config?.annotations?.readOnlyHint === true || config?.inputSchema === undefined)
            return inner(name, config, cb);
        const keys = schemaKeysOf(config.inputSchema);
        const destructive = RULES.destructive && DESTRUCTIVE.test(name);
        const confirmField = z.string().optional()
            .describe("確認碼：大量或破壞性修改的預檢結果會給一組碼，使用者同意後 apply=true 時帶上");
        const inputSchema = typeof config.inputSchema.extend === "function"
            ? config.inputSchema.extend({ confirm: confirmField })
            : { ...config.inputSchema, confirm: confirmField };
        const wrapped = async (args, extra) => {
            const { confirm, ...rest } = (args ?? {});
            const fp = fingerprint(name, rest);
            const now = Date.now();
            for (const [k, v] of previews)
                if (now - v.at > TTL_MS)
                    previews.delete(k);
            // 預檢：照常執行，記下數量；需要確認時在結果後附確認碼。
            if (!isApply(rest)) {
                const res = await cb(rest, extra);
                if (isPreview(rest) && !res?.isError) {
                    const rc = resultCount(res);
                    const n = Math.max(rc.n, argCount(rest));
                    previews.set(fp, { n, deleted: rc.deleted, at: now });
                    const why = reasons(n, rc.deleted);
                    if (why.length)
                        return { ...res, content: [...(res?.content ?? []), { type: "text", text: `需要使用者確認（${why.join("；")}）。` + (SYNC.test(name) ? syncNote() : "") +
                                        `\n使用者同意後，用同樣參數加 apply=true 與 confirm:"${codeOf(fp)}" 執行。` }] };
                }
                return res;
            }
            // 執行：確認碼對得上就放行。
            if (typeof confirm === "string" && confirm.trim().toLowerCase() === codeOf(fp))
                return cb(rest, extra);
            const seen = previews.get(fp);
            let n = argCount(rest), deleted = 0, preview;
            if (seen) {
                n = Math.max(n, seen.n);
                deleted = seen.deleted;
            }
            else if (destructive || RULES.threshold > 0) {
                const pa = previewArgs(keys, rest);
                if (pa) {
                    preview = await cb(pa, extra);
                    if (preview?.isError)
                        return preview;
                    const rc = resultCount(preview);
                    n = Math.max(n, rc.n);
                    deleted = rc.deleted;
                    previews.set(fp, { n, deleted, at: now });
                }
            }
            const why = reasons(n, deleted);
            if (!why.length)
                return cb(rest, extra);
            if (typeof confirm === "string" && confirm.trim())
                why.push(`確認碼 "${confirm}" 對不上（參數有改過就要重新預檢）`);
            return hold(fp, name, why, preview);
        };
        function reasons(n, deleted) {
            const why = [];
            if (destructive)
                why.push(SYNC.test(name) ? "同步中央" : "刪除／取代類工具");
            else if (deleted > 0)
                why.push(`會刪除 ${deleted} 個元件`);
            if (RULES.threshold > 0 && n > RULES.threshold)
                why.push(`影響約 ${n} 個元件，超過門檻 ${RULES.threshold}`);
            return why;
        }
        return inner(name, { ...config, inputSchema }, wrapped);
    };
}
//# sourceMappingURL=confirmGuard.js.map
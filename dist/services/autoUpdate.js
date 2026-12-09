/**
 * 自動更新（同事電腦用）
 *
 * 啟動後在背景比對分享區「RevitMCP安裝包(不要刪)」第一層的 RevitMCP安裝包_v<版本>.zip
 * 與本機 version.txt。分享區較新就：
 *   1. 把 zip 複製到暫存資料夾並解壓
 *   2. 備份目前的 server，再把 payload\mcp 蓋到 server（下次重開 Claude Desktop 生效）
 *   3. Revit add-in：Revit 沒開就直接換 dll；Revit 開著（dll 被鎖）就先放到 pending\，
 *      之後 MCP server 啟動時若 Revit 已關閉再換上
 * 不在公司網路、分享區讀不到時直接略過，不影響啟動。
 * 只在安裝版（%LOCALAPPDATA%\Jiudian\RevitMCP 或 Rirychh\RevitMCP）執行；開發用的 repo 不會被更新。
 * 關閉：環境變數 REVIT_MCP_NO_UPDATE=1。測試：REVIT_MCP_UPDATE_SOURCE、REVIT_MCP_INSTALL_DIR、REVIT_MCP_ADDINS_ROOT。
 * 紀錄：<安裝資料夾>\update.log
 *
 * 只用 Node 內建模組，避免更新過程動到 node_modules。
 */
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
const DEFAULT_SOURCE = "\\\\data.bioarch.com.tw\\Share\\99 同仁檔案分享專區(每周二凌晨刪除檔案)\\334 鄭佩洵\\RevitMCP安裝包(不要刪)";
const REVIT_YEARS = [2022, 2023, 2024, 2025, 2026, 2027];
const ZIP_RE = /^RevitMCP安裝包_v(\d+\.\d+\.\d+)\.zip$/i;
function parseVer(s) {
    const m = s ? /(\d+)\.(\d+)\.(\d+)/.exec(s) : null;
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
function cmpVer(a, b) {
    for (let i = 0; i < 3; i++)
        if (a[i] !== b[i])
            return a[i] - b[i];
    return 0;
}
const vs = (v) => (v ? v.join(".") : "?");
/** dist\services\autoUpdate.js → <安裝資料夾>（server 的上一層）；不是安裝版就回傳 null */
function installDir() {
    if (process.env.REVIT_MCP_NO_UPDATE === "1")
        return null;
    if (process.env.REVIT_MCP_INSTALL_DIR)
        return process.env.REVIT_MCP_INSTALL_DIR;
    const here = path.dirname(fileURLToPath(import.meta.url));
    const dir = path.resolve(here, "..", "..", "..");
    const normalized = dir.replace(/\//g, "\\").toLowerCase();
    // 公司版裝在 Jiudian\RevitMCP，公開版裝在 Rirychh\RevitMCP
    if (!normalized.endsWith("\\jiudian\\revitmcp") && !normalized.endsWith("\\rirychh\\revitmcp"))
        return null;
    if (!fs.existsSync(path.join(dir, "version.txt")))
        return null;
    return dir;
}
function addinsRoot() {
    return process.env.REVIT_MCP_ADDINS_ROOT
        ?? path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "Autodesk", "Revit", "Addins");
}
function log(dir, msg) {
    const line = `${new Date().toISOString()} ${msg}`;
    console.error(`[revit-mcp update] ${msg}`);
    try {
        fs.appendFileSync(path.join(dir, "update.log"), line + "\r\n", "utf8");
    }
    catch { /* ignore */ }
}
function withTimeout(p, ms, what) {
    return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`${what} 逾時（${ms / 1000} 秒）`)), ms);
        p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
    });
}
/** 把 add-in dll 換上；dll 被 Revit 鎖住就放 pending\，回傳 'replaced' | 'pending' */
function placeAddin(srcDll, dllDir) {
    const target = path.join(dllDir, "RevitMcpAddin.dll");
    try {
        fs.copyFileSync(srcDll, target);
        return "replaced";
    }
    catch {
        const pend = path.join(dllDir, "pending");
        fs.mkdirSync(pend, { recursive: true });
        fs.copyFileSync(srcDll, path.join(pend, "RevitMcpAddin.dll"));
        return "pending";
    }
}
/** 啟動時（同步、只動本機檔）：把之前因 Revit 開著而暫放的 add-in 換上 */
export function applyPendingAddins() {
    const dir = installDir();
    if (!dir)
        return;
    for (const y of REVIT_YEARS) {
        const dllDir = path.join(addinsRoot(), String(y), "RevitMcpAddin");
        const pending = path.join(dllDir, "pending", "RevitMcpAddin.dll");
        if (!fs.existsSync(pending))
            continue;
        try {
            fs.copyFileSync(pending, path.join(dllDir, "RevitMcpAddin.dll"));
            fs.rmSync(path.join(dllDir, "pending"), { recursive: true, force: true });
            log(dir, `Revit ${y} add-in 已換成新版（先前 Revit 開著暫存的檔案）`);
        }
        catch {
            /* Revit 還開著，下次再換 */
        }
    }
}
/** 遞迴複製（不用 fs.cpSync：新版 Node 在 Windows 上遇到中文路徑會整個程序當掉） */
function copyDir(src, dst) {
    fs.mkdirSync(dst, { recursive: true });
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
        const s = path.join(src, e.name), d = path.join(dst, e.name);
        if (e.isDirectory())
            copyDir(s, d);
        else if (e.isFile())
            fs.copyFileSync(s, d);
    }
}
function expandZip(zip, dest) {
    // .NET ZipFile 比 Expand-Archive 快很多（node_modules 有上千個小檔）
    const q = (s) => s.replace(/'/g, "''");
    const ps = `Add-Type -AssemblyName System.IO.Compression.FileSystem; ` +
        `[IO.Compression.ZipFile]::ExtractToDirectory('${q(zip)}', '${q(dest)}')`;
    return new Promise((resolve, reject) => {
        execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", ps], { windowsHide: true, timeout: 180_000 }, (err, _out, stderr) => (err ? reject(new Error(stderr?.trim() || err.message)) : resolve()));
    });
}
function findPayload(root, depth = 0) {
    if (fs.existsSync(path.join(root, "payload", "mcp", "dist", "index.js")))
        return path.join(root, "payload");
    if (depth >= 2)
        return null;
    for (const e of fs.readdirSync(root, { withFileTypes: true })) {
        if (!e.isDirectory())
            continue;
        const r = findPayload(path.join(root, e.name), depth + 1);
        if (r)
            return r;
    }
    return null;
}
/** 同時開多個 Claude 視窗／帳號時，只讓一個 server 做更新 */
function takeLock(dir) {
    const lock = path.join(dir, "update.lock");
    try {
        const st = fs.statSync(lock);
        if (Date.now() - st.mtimeMs < 15 * 60_000)
            return null;
        fs.rmSync(lock, { force: true });
    }
    catch { /* 沒有鎖 */ }
    try {
        fs.writeFileSync(lock, String(process.pid), { flag: "wx" });
        return () => { try {
            fs.rmSync(lock, { force: true });
        }
        catch { /* ignore */ } };
    }
    catch {
        return null;
    }
}
async function runUpdate(dir) {
    const source = process.env.REVIT_MCP_UPDATE_SOURCE ?? DEFAULT_SOURCE;
    let names;
    try {
        names = await withTimeout(fsp.readdir(source), 5000, "讀取分享區");
    }
    catch (e) {
        log(dir, `略過（讀不到分享區：${e.message}）`);
        return;
    }
    let best = null;
    for (const n of names) {
        const m = ZIP_RE.exec(n);
        const v = m ? parseVer(m[1]) : null;
        if (v && (!best || cmpVer(v, best.ver) > 0))
            best = { ver: v, name: n };
    }
    const cur = parseVer(fs.readFileSync(path.join(dir, "version.txt"), "utf8"));
    if (!best || !cur || cmpVer(best.ver, cur) <= 0)
        return;
    const release = takeLock(dir);
    if (!release) {
        log(dir, "另一個 Claude 視窗正在更新，這次略過");
        return;
    }
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "revitmcp-update-"));
    try {
        log(dir, `發現新版 ${vs(cur)} → ${vs(best.ver)}，開始下載`);
        const zip = path.join(work, "pkg.zip");
        await withTimeout(fsp.copyFile(path.join(source, best.name), zip), 300_000, "下載安裝包");
        const ex = path.join(work, "x");
        await expandZip(zip, ex);
        const payload = findPayload(ex);
        if (!payload)
            throw new Error("安裝包裡找不到 payload\\mcp\\dist\\index.js");
        const pv = parseVer(fs.readFileSync(path.join(payload, "version.txt"), "utf8"));
        if (!pv || cmpVer(pv, best.ver) !== 0)
            throw new Error(`安裝包內 version.txt（${vs(pv)}）與檔名版本不符`);
        // server：先備份，失敗就還原
        const srv = path.join(dir, "server");
        const bak = path.join(dir, "backup", "server");
        fs.rmSync(bak, { recursive: true, force: true });
        fs.mkdirSync(path.dirname(bak), { recursive: true });
        copyDir(srv, bak);
        try {
            copyDir(path.join(payload, "mcp"), srv);
        }
        catch (e) {
            copyDir(bak, srv);
            throw new Error(`更新 server 失敗，已還原：${e.message}`);
        }
        // add-in
        const res = [];
        for (const y of REVIT_YEARS) {
            const dllDir = path.join(addinsRoot(), String(y), "RevitMcpAddin");
            const src = path.join(payload, "addin", String(y), "RevitMcpAddin.dll");
            if (!fs.existsSync(path.join(dllDir, "RevitMcpAddin.dll")) || !fs.existsSync(src))
                continue;
            res.push(`${y}:${placeAddin(src, dllDir) === "replaced" ? "已換" : "待 Revit 關閉後換"}`);
        }
        fs.copyFileSync(path.join(payload, "version.txt"), path.join(dir, "version.txt"));
        log(dir, `已更新到 ${vs(best.ver)}（server 下次開 Claude Desktop 生效；add-in ${res.join("、") || "無"}）`);
    }
    catch (e) {
        log(dir, `更新失敗，沿用 ${vs(cur)}：${e.message}`);
    }
    finally {
        release();
        fs.rmSync(work, { recursive: true, force: true });
    }
}
/** 背景檢查，不擋 server 啟動 */
export function checkForUpdateInBackground() {
    const dir = installDir();
    if (!dir)
        return;
    setTimeout(() => { void runUpdate(dir).catch(() => { }); }, 5000).unref();
}
/** 測試用：直接等更新跑完 */
export async function runUpdateNow() {
    const dir = installDir();
    if (dir)
        await runUpdate(dir);
}
//# sourceMappingURL=autoUpdate.js.map
#!/usr/bin/env node
// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT
/**
 * revit-cli：用指令列呼叫 Revit MCP 的同一套工具，不經 Claude。
 * 參考 anomalyco/baku 的作法（同一套工具同時提供 MCP 與 CLI，另有常駐程序減少啟動成本）。
 *
 *   node dist/cli.js list [關鍵字]              列出工具（名稱＋第一行說明）
 *   node dist/cli.js describe <工具>            看參數 schema
 *   node dist/cli.js call <工具> [JSON|@檔案]   呼叫一支工具，例：call revit_list_levels "{}"
 *   node dist/cli.js run <pipeline.json> [--apply] [--label 名稱]
 *                                               跑 revit_run_pipeline；檔案是 steps 陣列或 {steps,label}
 *   node dist/cli.js daemon                     常駐（127.0.0.1 隨機埠＋token），之後的呼叫轉給它
 *   node dist/cli.js stop                       結束常駐程序
 * 共通旗標：--json 輸出原始 JSON（給腳本用）；--no-daemon 不轉給常駐程序。
 *
 * 安全：常駐程序只綁 127.0.0.1，每個請求要帶 token（存在 %LOCALAPPDATA%\revit-mcp\cli-daemon.json），
 * 帶 Origin header 的請求一律拒絕（擋瀏覽器網頁）。工具本身的預檢、確認碼、多 Revit 防呆、稽核紀錄照常運作。
 * 退出碼：0 成功；1 工具回報錯誤；2 用法錯誤。
 */
import { readFileSync, writeFileSync, mkdirSync, unlinkSync } from "node:fs";
import { createServer as createHttpServer, request as httpRequest } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { join, dirname } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
// CLI 一律看得到全部工具：不套精簡模式與工具分組（rules.json 的 disabledTools 仍然有效）
process.env.REVIT_MCP_MODE = "full";
process.env.REVIT_MCP_TOOLSETS = "all";
const STATE_FILE = join(process.env.LOCALAPPDATA ?? process.env.HOME ?? ".", "revit-mcp", "cli-daemon.json");
let clientPromise = null;
async function localClient() {
    if (!clientPromise)
        clientPromise = (async () => {
            const { createServer } = await import("./server.js");
            const server = createServer();
            const [a, b] = InMemoryTransport.createLinkedPair();
            await server.connect(a);
            const client = new Client({ name: "revit-cli", version: "1" });
            await client.connect(b);
            return client;
        })();
    return clientPromise;
}
async function op(kind, name, args) {
    const c = await localClient();
    if (kind === "list")
        return (await c.listTools()).tools;
    return c.callTool({ name: name, arguments: (args ?? {}) }, undefined, { timeout: 60 * 60 * 1000 });
}
function readState() {
    try {
        return JSON.parse(readFileSync(STATE_FILE, "utf8"));
    }
    catch {
        return null;
    }
}
function tokenOk(got, want) {
    const a = Buffer.from(got ?? ""), b = Buffer.from(want);
    return a.length === b.length && timingSafeEqual(a, b);
}
async function runDaemon() {
    const old = readState();
    if (old && (await ping(old))) {
        console.error(`常駐程序已在執行（pid ${old.pid}，埠 ${old.port}）。`);
        process.exit(0);
    }
    await localClient(); // 先暖機：載入工具、建立 server
    const token = randomBytes(24).toString("hex");
    const http = createHttpServer((req, res) => {
        const send = (code, body) => {
            res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
            res.end(JSON.stringify(body));
        };
        if (req.headers.origin)
            return send(403, { error: "origin not allowed" });
        if (!tokenOk(req.headers["x-revit-cli-token"], token))
            return send(401, { error: "bad token" });
        if (req.method !== "POST")
            return send(405, { error: "POST only" });
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", async () => {
            try {
                const msg = JSON.parse(Buffer.concat(chunks).toString("utf8"));
                if (msg.kind === "stop") {
                    send(200, { ok: true });
                    cleanup();
                    setTimeout(() => process.exit(0), 50);
                    return;
                }
                send(200, { ok: true, result: await op(msg.kind, msg.name, msg.args) });
            }
            catch (e) {
                send(500, { error: e instanceof Error ? e.message : String(e) });
            }
        });
    });
    http.listen(0, "127.0.0.1", () => {
        const addr = http.address();
        const port = typeof addr === "object" && addr ? addr.port : 0;
        mkdirSync(dirname(STATE_FILE), { recursive: true });
        writeFileSync(STATE_FILE, JSON.stringify({ port, token, pid: process.pid, started: new Date().toISOString() }), "utf8");
        console.error(`revit-cli 常駐中：127.0.0.1:${port}（pid ${process.pid}）。結束用 \`revit-cli stop\` 或 Ctrl+C。`);
    });
    const cleanup = () => { try {
        if (readState()?.pid === process.pid)
            unlinkSync(STATE_FILE);
    }
    catch { /* 已刪 */ } };
    process.on("SIGINT", () => { cleanup(); process.exit(0); });
    process.on("SIGTERM", () => { cleanup(); process.exit(0); });
    process.on("exit", cleanup);
}
function post(st, body, timeoutMs) {
    return new Promise((resolve, reject) => {
        const data = Buffer.from(JSON.stringify(body), "utf8");
        const req = httpRequest({
            host: "127.0.0.1", port: st.port, method: "POST", path: "/", timeout: timeoutMs,
            headers: { "Content-Type": "application/json; charset=utf-8", "Content-Length": data.length, "X-Revit-Cli-Token": st.token },
        }, (res) => {
            const chunks = [];
            res.on("data", (c) => chunks.push(c));
            res.on("end", () => { try {
                resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
            }
            catch (e) {
                reject(e);
            } });
        });
        req.on("timeout", () => req.destroy(new Error("daemon timeout")));
        req.on("error", reject);
        req.end(data);
    });
}
async function ping(st) {
    try {
        const r = await post(st, { kind: "list" }, 3000);
        return Boolean(r.ok);
    }
    catch {
        return false;
    }
}
/** 有常駐程序就轉給它，否則在本行程內直接跑。 */
async function dispatch(kind, name, args, useDaemon) {
    const st = useDaemon ? readState() : null;
    if (st) {
        try {
            const r = await post(st, { kind, name, args }, 60 * 60 * 1000);
            if (r.ok)
                return r.result;
            if (r.error && !/bad token/.test(r.error))
                throw new Error(r.error);
        }
        catch (e) {
            // 只有「根本連不上」才改在本行程重跑；逾時代表常駐程序可能已在執行，重跑會做兩次。
            if (!(e instanceof Error && /ECONNREFUSED/.test(e.message)))
                throw e;
        }
        try {
            unlinkSync(STATE_FILE);
        }
        catch { /* 舊狀態檔，常駐程序已不在 */ }
    }
    return op(kind, name, args);
}
// ── 指令 ───────────────────────────────────────────────────────────────────
function usage(msg) {
    if (msg)
        console.error(msg);
    console.error("用法：revit-cli list [關鍵字] | describe <工具> | call <工具> [JSON|@檔案] | run <pipeline.json> [--apply] [--label 名稱] | daemon | stop\n旗標：--json、--no-daemon");
    process.exit(2);
}
function parseArgs(raw) {
    if (!raw)
        return {};
    const text = raw.startsWith("@") ? readFileSync(raw.slice(1), "utf8").replace(/^﻿/, "") : raw;
    try {
        return JSON.parse(text);
    }
    catch (e) {
        usage(`參數不是合法 JSON：${e instanceof Error ? e.message : e}`);
    }
}
function printResult(r, json) {
    const text = (r.content ?? []).map((c) => c.text ?? "").join("\n");
    const failed = Boolean(r.isError) || /^Error:/.test(text.trim());
    console.log(json ? JSON.stringify(r, null, 2) : text);
    return failed ? 1 : 0;
}
async function main() {
    const argv = process.argv.slice(2);
    const flag = (f) => { const i = argv.indexOf(f); if (i < 0)
        return false; argv.splice(i, 1); return true; };
    const opt = (f) => { const i = argv.indexOf(f); if (i < 0)
        return undefined; const v = argv[i + 1]; argv.splice(i, 2); return v; };
    const json = flag("--json"), noDaemon = flag("--no-daemon");
    const [cmd, a1, a2] = argv;
    switch (cmd) {
        case "daemon": return runDaemon();
        case "stop": {
            const st = readState();
            if (!st) {
                console.error("沒有常駐程序。");
                return;
            }
            try {
                await post(st, { kind: "stop" }, 3000);
                console.error("已結束常駐程序。");
            }
            catch {
                try {
                    unlinkSync(STATE_FILE);
                }
                catch { /* */ }
                console.error("常駐程序已不在，清掉狀態檔。");
            }
            return;
        }
        case "list": {
            const tools = (await dispatch("list", undefined, undefined, !noDaemon));
            const kw = (a1 ?? "").toLowerCase();
            const hit = tools.filter((t) => !kw || t.name.includes(kw) || (t.description ?? "").toLowerCase().includes(kw));
            if (json)
                console.log(JSON.stringify(hit.map((t) => ({ name: t.name, description: t.description })), null, 2));
            else
                for (const t of hit)
                    console.log(`${t.name.padEnd(36)} ${(t.description ?? "").split("\n")[0].slice(0, 90)}`);
            console.error(`${hit.length} / ${tools.length} 支`);
            return;
        }
        case "describe": {
            if (!a1)
                usage("describe 要給工具名稱。");
            const tools = (await dispatch("list", undefined, undefined, !noDaemon));
            const t = tools.find((x) => x.name === a1);
            if (!t) {
                console.error(`沒有 ${a1}。用 revit-cli list ${a1.replace(/^revit_/, "")} 找相近的工具。`);
                process.exit(2);
            }
            console.log(json ? JSON.stringify(t, null, 2) : `${t.name}\n\n${t.description ?? ""}\n\n參數：\n${JSON.stringify(t.inputSchema, null, 2)}`);
            return;
        }
        case "call": {
            if (!a1)
                usage("call 要給工具名稱。");
            const r = (await dispatch("call", a1, parseArgs(a2), !noDaemon));
            process.exitCode = printResult(r, json);
            return;
        }
        case "run": {
            if (!a1)
                usage("run 要給 pipeline 檔案。");
            const apply = flag("--apply"), label = opt("--label");
            const spec = parseArgs("@" + a1);
            const steps = Array.isArray(spec) ? spec : spec.steps;
            if (!Array.isArray(steps))
                usage("pipeline 檔要是 steps 陣列，或含 steps 的物件。");
            const fileLabel = Array.isArray(spec) ? undefined : spec.label;
            const args = { steps, apply };
            if (label ?? fileLabel)
                args.label = label ?? fileLabel;
            for (const k of ["document", "confirm"])
                if (!Array.isArray(spec) && spec[k])
                    args[k] = spec[k];
            if (!apply)
                console.error("預檢模式（apply=false）：整組跑完後回滾，模型不變。確認後加 --apply。");
            const r = (await dispatch("call", "revit_run_pipeline", args, !noDaemon));
            process.exitCode = printResult(r, json);
            return;
        }
        default: usage(cmd ? `不認得的指令：${cmd}` : undefined);
    }
}
main().then(() => {
    // 非常駐模式：工具跑完就結束（in-memory server 會讓事件迴圈一直掛著）
    if (process.argv[2] !== "daemon")
        setTimeout(() => process.exit(process.exitCode ?? 0), 10);
}).catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
//# sourceMappingURL=cli.js.map
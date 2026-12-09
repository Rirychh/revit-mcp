// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { revitRequest } from "../services/revitClient.js";
import { PORT_RANGE_START, PORT_RANGE_COUNT } from "../constants.js";
/**
 * revit_save_pipeline_button：把一組跑通的 revit_run_pipeline 步驟存成 pyRevit 按鈕。
 * （參考 BIG BIM AI 大師班「AI agent vs 腳本」：同樣的操作確定後改用按鈕重播，不再經過 AI。）
 *
 * 產出：<extensionsDir>\RevitMCP.extension\RevitMCP.tab\<panel>.panel\<名稱>.pushbutton\
 *   script.py      按下後：問輸入值 → 背景執行緒送 /pipeline 預檢 → 對話框列出會改幾個元件
 *                  → 按「是」才 apply=true（一筆復原）→ 對話框回報結果
 *   pipeline.json  步驟內容（可手動修改）
 *   bundle.yaml    按鈕標題與說明
 *
 * 為什麼用背景執行緒：add-in 的路由要排進 Revit 主執行緒執行，按鈕腳本本身也在主執行緒；
 * 腳本若同步等待 HTTP 回應會互等卡死。腳本只負責問輸入值，HTTP 交給背景執行緒，主執行緒立刻放開。
 */
const stepSchema = z.object({
    tool: z.string().regex(/^revit_[a-z0-9_]+$/),
    args: z.record(z.unknown()).optional(),
}).strict();
const inputSchema = z.object({
    name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).describe("輸入名稱；步驟參數用 \"{{input.名稱}}\" 引用"),
    prompt: z.string().describe("按下按鈕時問使用者的問題"),
    type: z.enum(["string", "number"]).default("string"),
    default: z.union([z.string(), z.number()]).optional().describe("預設值；verify 時也用這個值"),
}).strict();
function defaultExtensionsDir() {
    try {
        const base = process.env.LOCALAPPDATA;
        if (base) {
            const cfg = JSON.parse(readFileSync(join(base, "revit-mcp", "rules.json"), "utf8").replace(/^﻿/, ""));
            if (typeof cfg?.pyrevitExtensionsDir === "string" && cfg.pyrevitExtensionsDir)
                return cfg.pyrevitExtensionsDir;
        }
    }
    catch { /* 沒有 rules.json */ }
    return join(process.env.APPDATA ?? "", "pyRevit", "Extensions");
}
const safeName = (s) => s.replace(/[\\/:*?"<>|.]/g, "_").trim();
function substitute(v, inputs) {
    if (typeof v === "string") {
        const whole = v.match(/^\{\{input\.([A-Za-z_][A-Za-z0-9_]*)\}\}$/);
        if (whole && whole[1] in inputs)
            return inputs[whole[1]];
        return v.replace(/\{\{input\.([A-Za-z_][A-Za-z0-9_]*)\}\}/g, (m, k) => (k in inputs ? String(inputs[k]) : m));
    }
    if (Array.isArray(v))
        return v.map((x) => substitute(x, inputs));
    if (v && typeof v === "object")
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, substitute(x, inputs)]));
    return v;
}
const yamlStr = (s) => JSON.stringify(s); // JSON 字串是合法的 YAML 雙引號字串
export function scriptPy(title) {
    return `# -*- coding: utf-8 -*-
# 由 Revit MCP（revit_save_pipeline_button）產生。步驟在同資料夾的 pipeline.json。
# 流程：問輸入值 → 背景送預檢 → 對話框確認 → 執行（Revit 復原清單一筆）。
__persistentengine__ = True
import io, json, os
import clr
clr.AddReference("System")
clr.AddReference("System.Windows.Forms")
from System import Uri
from System.IO import StreamReader
from System.Net import HttpWebRequest, WebException
from System.Text import Encoding
from System.Threading import Thread, ThreadStart, ApartmentState
from System.Diagnostics import Process
from System.Windows.Forms import MessageBox, MessageBoxButtons, MessageBoxIcon, DialogResult

TITLE = ${JSON.stringify(title)}
HERE = os.path.dirname(__file__)
PORT_START, PORT_COUNT = ${PORT_RANGE_START}, ${PORT_RANGE_COUNT}

with io.open(os.path.join(HERE, "pipeline.json"), encoding="utf-8") as f:
    SPEC = json.load(f)

def token_paths(port):
    base = os.environ.get("LOCALAPPDATA", "")
    name = "port-{0}.token".format(port)
    return [os.path.join(base, "revit-mcp", name),
            os.path.join(base, "Packages", "Claude_pzs8sxrjxfjjc", "LocalCache", "Local", "revit-mcp", name)]

def read_tokens(port):
    out = []
    for p in token_paths(port):
        if os.path.exists(p):
            try:
                with io.open(p, encoding="utf-8") as f:
                    t = f.read().strip()
                if t:
                    out.append((os.path.getmtime(p), t))
            except Exception:
                pass
    out.sort(reverse=True)
    return [t for _, t in out]

def http(port, token, method, path, body=None, timeout_ms=600000):
    req = HttpWebRequest.Create(Uri("http://127.0.0.1:{0}{1}".format(port, path)))
    req.Method = method
    req.Timeout = timeout_ms
    req.ReadWriteTimeout = timeout_ms
    req.Headers.Add("X-Revit-Mcp-Token", token)
    req.Headers.Add("X-Revit-Mcp-Timeout-Ms", str(timeout_ms - 5000))
    if body is not None:
        data = Encoding.UTF8.GetBytes(json.dumps(body, ensure_ascii=False))
        req.ContentType = "application/json; charset=utf-8"
        req.ContentLength = data.Length
        s = req.GetRequestStream(); s.Write(data, 0, data.Length); s.Close()
    try:
        resp = req.GetResponse()
    except WebException as e:
        if e.Response is None:
            raise
        resp = e.Response
    rd = StreamReader(resp.GetResponseStream(), Encoding.UTF8)
    text = rd.ReadToEnd(); rd.Close(); resp.Close()
    return json.loads(text)

def find_self():
    """回傳這個 Revit 行程的 (port, token)。/ping 在監聽執行緒回答，不會跟主執行緒互等。"""
    pid = Process.GetCurrentProcess().Id
    for port in range(PORT_START, PORT_START + PORT_COUNT):
        for tok in read_tokens(port):
            try:
                r = http(port, tok, "GET", "/ping", timeout_ms=1500)
                if r.get("success") and (r.get("data") or {}).get("pid") == pid:
                    return port, tok
            except Exception:
                pass
    return None, None

def substitute(v, inputs):
    if isinstance(v, dict):
        return dict((k, substitute(x, inputs)) for k, x in v.items())
    if isinstance(v, list):
        return [substitute(x, inputs) for x in v]
    try:
        is_text = isinstance(v, basestring)
    except NameError:
        is_text = isinstance(v, str)
    if is_text:
        for k, val in inputs.items():
            tag = "{{input." + k + "}}"
            if v == tag:
                return val
            if tag in v:
                v = v.replace(tag, u"{0}".format(val))
    return v

def counts(resp):
    added = modified = deleted = 0
    ch = resp.get("changes") or {}
    for d in ch.get("documents") or []:
        added += (d.get("added") or {}).get("count", 0)
        modified += (d.get("modified") or {}).get("count", 0)
        deleted += (d.get("deleted") or {}).get("count", 0)
    return added, modified, deleted

def log(name, obj):
    try:
        d = os.path.join(os.environ.get("LOCALAPPDATA", ""), "revit-mcp", "buttons")
        if not os.path.isdir(d):
            os.makedirs(d)
        with io.open(os.path.join(d, name + ".log.json"), "w", encoding="utf-8") as f:
            f.write(json.dumps(obj, ensure_ascii=False, indent=1))
    except Exception:
        pass

def worker(port, token, steps, label):
    try:
        pre = http(port, token, "POST", "/pipeline", {"steps": steps, "apply": False, "label": label})
        log("last_preview", pre)
        if not pre.get("success"):
            MessageBox.Show(u"預檢失敗，模型沒有變更：\\n\\n{0}".format(pre.get("error")), TITLE, MessageBoxButtons.OK, MessageBoxIcon.Warning)
            return
        a, m, d = counts(pre)
        msg = u"預檢完成（模型沒有變更）。\\n\\n共 {0} 個步驟\\n會新增 {1}、修改 {2}、刪除 {3} 個元件。\\n\\n要執行嗎？執行後在 Revit 復原清單只占一筆。".format(len(steps), a, m, d)
        if MessageBox.Show(msg, TITLE, MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes:
            return
        res = http(port, token, "POST", "/pipeline", {"steps": steps, "apply": True, "label": label})
        log("last_apply", res)
        if res.get("success"):
            a, m, d = counts(res)
            MessageBox.Show(u"完成：新增 {0}、修改 {1}、刪除 {2} 個元件。\\n要還原請在 Revit 按一次 Ctrl+Z（復原「{3}」）。".format(a, m, d, label), TITLE, MessageBoxButtons.OK, MessageBoxIcon.Information)
        else:
            MessageBox.Show(u"執行失敗，已整組回滾、模型沒有變更：\\n\\n{0}".format(res.get("error")), TITLE, MessageBoxButtons.OK, MessageBoxIcon.Warning)
    except Exception as e:
        MessageBox.Show(u"無法連到 Revit MCP add-in：{0}".format(e), TITLE, MessageBoxButtons.OK, MessageBoxIcon.Error)

def main():
    from pyrevit import forms
    inputs = {}
    for spec in SPEC.get("inputs") or []:
        default = spec.get("default")
        val = forms.ask_for_string(default=u"" if default is None else u"{0}".format(default),
                                   prompt=spec.get("prompt") or spec["name"], title=TITLE)
        if val is None:
            return
        if spec.get("type") == "number":
            try:
                val = float(val)
                if val == int(val):
                    val = int(val)
            except ValueError:
                forms.alert(u"「{0}」要填數字。".format(spec.get("prompt") or spec["name"]), title=TITLE)
                return
        inputs[spec["name"]] = val
    port, token = find_self()
    if port is None:
        forms.alert(u"找不到這個 Revit 的 Revit MCP add-in（沒有載入，或 token 檔不在）。", title=TITLE)
        return
    steps = substitute(SPEC["steps"], inputs)
    label = SPEC.get("label") or TITLE
    t = Thread(ThreadStart(lambda: worker(port, token, steps, label)))
    t.SetApartmentState(ApartmentState.STA)
    t.IsBackground = True
    t.Start()

main()
`;
}
export function registerPipelineButtonTools(server) {
    server.registerTool("revit_save_pipeline_button", {
        title: "Save a pipeline as a pyRevit button",
        description: `把一組 revit_run_pipeline 步驟存成 pyRevit 按鈕，之後在 Revit 按按鈕重播，不經過 AI。
- steps／label 與 revit_run_pipeline 相同；先用 revit_run_pipeline 跑通再存。
- inputs：按下按鈕時要問的值，步驟參數寫 "{{input.名稱}}" 引用（例如樓層、高度）。
- 按鈕執行時一樣先預檢、跳對話框顯示會新增／修改／刪除幾個元件，按「是」才執行，Revit 復原清單只占一筆。
- verify=true（預設）：存檔前用 inputs 的預設值在 Revit 跑一次預檢（模型不變）；預檢失敗就不存。
- 位置：extensionsDir（預設 rules.json 的 pyrevitExtensionsDir，否則 %APPDATA%\\pyRevit\\Extensions）\\RevitMCP.extension\\RevitMCP.tab\\<panel>.panel\\<name>.pushbutton。
  第一次建立 RevitMCP.extension 後要在 pyRevit 按 Reload；extensionsDir 不在 pyRevit 的擴充路徑清單裡時，要先在 pyRevit 設定加入。
- apply=false（預設）只回報會寫哪些檔；apply=true 才寫入。同名按鈕要 overwrite=true 才覆蓋。`,
        inputSchema: z.object({
            name: z.string().min(1).max(40).describe("按鈕名稱（也是資料夾名稱）"),
            steps: z.array(stepSchema).min(1).max(50).describe("同 revit_run_pipeline 的 steps"),
            label: z.string().max(80).optional().describe("Revit 復原清單上顯示的名稱；預設用 name"),
            tooltip: z.string().max(300).optional().describe("滑鼠移到按鈕上的說明"),
            inputs: z.array(inputSchema).max(10).optional(),
            panel: z.string().default("Pipelines").describe("放在哪個面板"),
            extensionsDir: z.string().optional().describe("pyRevit 擴充資料夾"),
            verify: z.boolean().default(true).describe("存檔前在 Revit 跑一次預檢"),
            overwrite: z.boolean().default(false),
            apply: z.boolean().default(false).describe("false＝只回報會寫哪些檔；true＝寫入"),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (a) => {
        try {
            const dir = join(a.extensionsDir ?? defaultExtensionsDir(), "RevitMCP.extension", "RevitMCP.tab", `${safeName(a.panel)}.panel`, `${safeName(a.name)}.pushbutton`);
            const exists = existsSync(join(dir, "script.py"));
            if (exists && !a.overwrite)
                throw new Error(`已經有同名按鈕：${dir}。要覆蓋請加 overwrite=true。`);
            const used = new Set();
            JSON.stringify(a.steps).replace(/\{\{input\.([A-Za-z_][A-Za-z0-9_]*)\}\}/g, (_, k) => { used.add(k); return ""; });
            const declared = new Set((a.inputs ?? []).map((i) => i.name));
            const undeclared = [...used].filter((k) => !declared.has(k));
            if (undeclared.length)
                throw new Error(`步驟引用了沒有宣告的輸入：${undeclared.join("、")}。請在 inputs 加上。`);
            let verify = "略過（verify=false）";
            if (a.verify) {
                const noDefault = (a.inputs ?? []).filter((i) => i.default === undefined).map((i) => i.name);
                if (noDefault.length)
                    verify = `略過：輸入 ${noDefault.join("、")} 沒有預設值，無法試跑。`;
                else {
                    const vals = Object.fromEntries((a.inputs ?? []).map((i) => [i.name, i.type === "number" ? Number(i.default) : i.default]));
                    const steps = substitute(a.steps, vals);
                    const r = await revitRequest("post", "/pipeline", undefined, { steps, apply: false, label: a.label ?? a.name }, 600_000);
                    verify = { ok: true, note: "預檢通過（已回滾，模型沒有變更）", result: r };
                }
            }
            const spec = { name: a.name, label: a.label ?? a.name, inputs: a.inputs ?? [], steps: a.steps,
                created: new Date().toISOString(), generator: "revit-mcp revit_save_pipeline_button" };
            const files = {
                "script.py": scriptPy(a.name),
                "pipeline.json": JSON.stringify(spec, null, 2),
                "bundle.yaml": `title: ${yamlStr(a.name)}\ntooltip: ${yamlStr(a.tooltip ?? `Revit MCP 串接（${a.steps.length} 步）：先預檢、確認後執行，一筆復原。`)}\nauthor: "Revit MCP"\n`,
            };
            if (!a.apply)
                return { content: [{ type: "text", text: JSON.stringify({
                                preview: true, folder: dir, overwrite: exists, files: Object.keys(files), inputs: spec.inputs, verify,
                                next: "確認後加 apply=true 寫入；第一次建立 RevitMCP.extension 後要在 pyRevit 按 Reload。",
                            }, null, 2) }] };
            mkdirSync(dir, { recursive: true });
            for (const [n, c] of Object.entries(files))
                writeFileSync(join(dir, n), c, "utf8");
            return { content: [{ type: "text", text: JSON.stringify({
                            written: true, folder: dir, files: Object.keys(files), verify,
                            next: "在 pyRevit 按 Reload，按鈕會出現在 RevitMCP 頁籤的「" + a.panel + "」面板。",
                        }, null, 2) }] };
        }
        catch (e) {
            return { content: [{ type: "text", text: `Error: ${e instanceof Error ? e.message : e}` }], isError: true };
        }
    });
}
//# sourceMappingURL=pipelineButton.js.map
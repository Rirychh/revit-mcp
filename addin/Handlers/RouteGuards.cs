// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT

using Autodesk.Revit.DB;
using Autodesk.Revit.UI;
using Newtonsoft.Json.Linq;
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;

namespace RevitMcpAddin.Handlers
{
    /// <summary>
    /// 規則設定：%LOCALAPPDATA%\revit-mcp\rules.json（沒有這個檔就用預設值）。
    /// {
    ///   "disabledTools": ["revit_ungroup_groups"],   停用的工具（MCP 與 Revit 內對話面板都擋）
    ///   "legacyPreview": true,                       早期建模工具沒帶 apply=true 時只預檢
    ///   "checkOwnership": true,                      工作共用模型：元件被別人借用時先擋下
    ///   "readOnly": false                            唯讀模式：擋下所有會改模型或寫檔的請求（預檢照常）
    /// }
    /// 檔案修改後下次呼叫即生效（依修改時間重讀）。MCP server 端只在啟動時讀 disabledTools
    /// 來決定工具清單，所以改了 disabledTools 之後要重開 MCP 客戶端才會從清單消失；
    /// add-in 這邊則是立刻擋。
    /// </summary>
    internal static class Rules
    {
        public static readonly string FilePath = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "revit-mcp", "rules.json");

        private static JObject _cfg = new JObject();
        private static DateTime _stamp = DateTime.MinValue;
        private static readonly object _lock = new object();

        private static JObject Cfg
        {
            get
            {
                lock (_lock)
                {
                    try
                    {
                        if (!File.Exists(FilePath)) { _cfg = new JObject(); _stamp = DateTime.MinValue; return _cfg; }
                        var t = File.GetLastWriteTimeUtc(FilePath);
                        if (t != _stamp) { _cfg = JObject.Parse(File.ReadAllText(FilePath)); _stamp = t; }
                    }
                    catch { _cfg = new JObject(); }
                    return _cfg;
                }
            }
        }

        private static bool Flag(string key, bool dflt)
        {
            var v = Cfg[key];
            return v != null && v.Type == JTokenType.Boolean ? (bool)v : dflt;
        }

        public static bool IsDisabled(string tool) =>
            Cfg["disabledTools"] is JArray a && a.Any(v => string.Equals(v.ToString(), tool, StringComparison.Ordinal));

        public static bool LegacyPreview => Flag("legacyPreview", true);
        public static bool CheckOwnership => Flag("checkOwnership", true);
        public static bool ReadOnly => Flag("readOnly", false);
    }

    /// <summary>
    /// 進到各 Handler 之前的共用檢查。HTTP（MCP server）與 Revit 內對話面板都走
    /// RevitHttpServer.Route，所以放在這裡兩邊都涵蓋。
    /// Check 回 null＝放行；回字串＝直接當作回應（不進 Handler、不開交易）。
    /// </summary>
    internal static class RouteGuards
    {
        private sealed class ToolRef
        {
            public string Name = "", Method = "";
            public bool ReadOnly;
            public bool HasApply, HasDryRun;
            public Regex Pattern = new Regex("^$");
        }

        private static List<ToolRef>? _index;
        private static readonly object _lock = new object();

        /// <summary>由內嵌的 tools-manifest.json 建立「方法＋路徑 → 工具名稱」對照。</summary>
        private static List<ToolRef> Index()
        {
            lock (_lock)
            {
                if (_index != null) return _index;
                var list = new List<ToolRef>();
                foreach (var t in ((JArray)Ai.RevitTools.Manifest()["tools"]!).Cast<JObject>())
                {
                    var route = t["route"]!.ToString();
                    var props = t["input_schema"]?["properties"] as JObject;
                    var rx = "^" + Regex.Replace(Regex.Escape(route), @"\\\{[^}]+\}", "[^/]+") + "$";
                    list.Add(new ToolRef
                    {
                        Name = t["name"]!.ToString(),
                        Method = t["method"]!.ToString().ToUpperInvariant(),
                        ReadOnly = (bool?)t["readOnly"] ?? false,
                        HasApply = props?["apply"] != null,
                        HasDryRun = props?["dryRun"] != null,
                        Pattern = new Regex(rx, RegexOptions.CultureInvariant),
                    });
                }
                // 沒有 {placeholder} 的路由優先（/elements/rotate 要先於 /elements/{id}）。
                _index = list.OrderBy(r => r.Pattern.ToString().Contains("[^/]+") ? 1 : 0).ToList();
                return _index;
            }
        }

        private static ToolRef? Find(string method, string path)
        {
            try { return Index().FirstOrDefault(r => r.Method == method && r.Pattern.IsMatch(path)); }
            catch { return null; }   // manifest 讀不到時不擋路，維持原本行為
        }

        private static string? ToolFor(string method, string path) => Find(method, path)?.Name;

        /// <summary>依 method＋path 查工具名稱（給呼叫日誌用）；查不到回 null。</summary>
        public static string? ToolName(string method, string path) => ToolFor(method, path);

        /// <summary>依工具名稱判斷會不會改模型（給活動紀錄用）；manifest 查不到當成會改。</summary>
        public static bool IsWriteTool(string name)
        {
            try
            {
                var t = Index().FirstOrDefault(r => r.Name == name);
                return t == null || !t.ReadOnly;
            }
            catch { return true; }
        }

        /// <summary>
        /// 這個請求會不會改模型：用來決定要不要做「相同請求尚未結束就不重複排入」的保護。
        /// 唯讀工具（包含用 POST 帶查詢條件的）可以同時送好幾個一樣的，不該被擋。
        /// manifest 裡找不到的路由，非 GET 一律當成會改模型。
        /// </summary>
        public static bool IsWrite(string method, string path)
        {
            if (method == "GET" || path == "/preflight") return false;
            var t = Find(method, path);
            return t == null || !t.ReadOnly;
        }

        /// <summary>
        /// 早期的建模工具：Handler 本身沒有預檢開關，呼叫就寫入。
        /// 這裡統一補上：沒帶 apply=true 就只回報請求內容，不進 Handler。
        /// </summary>
        private static readonly HashSet<string> LegacyWriters = new HashSet<string>(StringComparer.Ordinal)
        {
            "revit_create_element", "revit_modify_element", "revit_create_view",
            "revit_create_levels", "revit_create_walls", "revit_create_floors", "revit_create_columns",
            "revit_mass_boxes", "revit_link_cad", "revit_move_link",
        };

        /// <summary>會「就地修改指定元件」的工具，以及請求裡放元件 id 的欄位。</summary>
        private static readonly Dictionary<string, string[]> OwnedIdFields = new Dictionary<string, string[]>(StringComparer.Ordinal)
        {
            ["revit_move_elements"] = new[] { "elementIds" },
            ["revit_rotate_elements"] = new[] { "ids" },
            ["revit_mirror_elements"] = new[] { "ids" },
            ["revit_change_type"] = new[] { "elementIds" },
            ["revit_batch_set_parameters"] = new[] { "updates" },
            ["revit_delete_elements"] = new[] { "elementIds" },
            ["revit_ungroup_groups"] = new[] { "groupIds" },
            ["revit_join_geometry"] = new[] { "elementIds", "pairs" },
            ["revit_snap_elements_to_grid"] = new[] { "elementIds" },
            ["revit_align_elements_upright"] = new[] { "ids" },
            ["revit_set_phases"] = new[] { "elementIds" },
            ["revit_attach_walls"] = new[] { "wallIds" },
            ["revit_modify_element"] = new string[0],   // id 在路徑上
        };

        public static string? Check(UIApplication uiApp, string method, string path, string body)
        {
            var tool = ToolFor(method, path);
            if (tool == null) return null;

            if (Rules.IsDisabled(tool))
                return PortUtil.Fail($"工具 {tool} 已在規則設定停用（{Rules.FilePath} 的 disabledTools）。");

            JObject req;
            try { req = string.IsNullOrWhiteSpace(body) ? new JObject() : JObject.Parse(body); }
            catch
            {
                // 內容不是 JSON 物件：交給 Handler 自己回報格式錯誤（唯讀模式下會改模型的工具直接擋）
                if (Rules.ReadOnly && IsWriteTool(tool) && !ReadOnlyAllowed.Contains(tool))
                    return ReadOnlyFail(tool, "會改模型");
                return null;
            }

            if (Rules.ReadOnly)
            {
                var why = ReadOnlyBlock(Find(method, path)!, req);
                if (why != null) return ReadOnlyFail(tool, why);
            }

            var doc = uiApp.ActiveUIDocument?.Document;

            if (doc != null && Rules.CheckOwnership && OwnedIdFields.TryGetValue(tool, out var fields))
            {
                var blocked = OwnedByOthers(doc, tool, path, req, fields);
                if (blocked != null) return blocked;
            }

            if (Rules.LegacyPreview && LegacyWriters.Contains(tool) && !((bool?)req["apply"] ?? false))
                return LegacyPreflight(doc, tool, path, req);

            return null;
        }

        /// <summary>
        /// 唯讀模式仍放行的寫入類工具：只切換或開啟文件、改選取、輸出暫存截圖，或整批回滾，不改模型內容。
        /// </summary>
        private static readonly HashSet<string> ReadOnlyAllowed = new HashSet<string>(StringComparer.Ordinal)
        {
            "revit_open_document", "revit_activate_document", "revit_select_elements",
            "revit_screenshot_view", "revit_labeled_snapshot",
        };

        /// <summary>唯讀工具裡會把結果寫到指定路徑的參數；唯讀模式下有給就擋。</summary>
        private static readonly string[] OutputPathKeys = { "csvPath", "folder", "outputPath", "outputDir", "outputFolder", "savePath" };

        /// <summary>唯讀模式：回 null＝放行；回字串＝擋下的原因。預檢（apply 不是 true、dryRun 不是 false）照常放行。</summary>
        private static string? ReadOnlyBlock(ToolRef t, JObject req)
        {
            if (t.ReadOnly)
            {
                foreach (var k in OutputPathKeys)
                    if (req[k] is JToken v && v.Type == JTokenType.String && !string.IsNullOrWhiteSpace((string?)v))
                        return $"會寫檔到 {k} 指定的路徑";
                return null;
            }
            if (ReadOnlyAllowed.Contains(t.Name)) return null;
            if (t.HasApply)
            {
                bool apply = req["apply"]?.Type == JTokenType.Boolean && (bool)req["apply"]!;
                // 早期建模工具在 legacyPreview 關閉時，沒帶 apply 也會寫入
                if (LegacyWriters.Contains(t.Name) && !Rules.LegacyPreview && req["apply"] == null) apply = true;
                return apply ? "apply=true 會改模型" : null;
            }
            if (t.HasDryRun)
            {
                bool dry = req["dryRun"]?.Type != JTokenType.Boolean || (bool)req["dryRun"]!;
                return dry ? null : "dryRun=false 會改模型";
            }
            return "會改模型或寫檔，且沒有預檢模式";
        }

        private static string ReadOnlyFail(string tool, string why) =>
            PortUtil.Fail($"唯讀模式：{tool} {why}，已擋下。要解除請把 {Rules.FilePath} 的 readOnly 改成 false。");

        /// <summary>
        /// POST /preflight：{ method, path, body }。只給早期建模工具用，回報「會做什麼」而不執行。
        /// MCP server 的 apply=false 走這條路由而不是原路由：舊版 add-in 沒有這條路由會回
        /// Unknown route，server 就知道不能預檢；若直接把 apply=false 送到原路由，舊版會照樣寫入。
        /// rules.json 關閉 legacyPreview 時回 preflight=false，由 server 照舊行為直接執行。
        /// </summary>
        public static string Preflight(UIApplication uiApp, string body)
        {
            JObject env;
            try { env = JObject.Parse(body); }
            catch { return PortUtil.Fail("/preflight 的內容必須是 { method, path, body }。"); }

            var m = ((string?)env["method"] ?? "").ToUpperInvariant();
            var p = (string?)env["path"] ?? "";
            var tool = ToolFor(m, p);
            if (tool == null || !LegacyWriters.Contains(tool))
                return PortUtil.Fail($"/preflight 只支援早期建模工具，{m} {p} 不在其中（其他工具自己有 apply／dryRun）。");

            var inner = env["body"] as JObject ?? new JObject();
            inner["apply"] = false;
            var res = Check(uiApp, m, p, inner.ToString(Newtonsoft.Json.Formatting.None));
            return res ?? PortUtil.Ok(new { preflight = false, tool, note = "rules.json 的 legacyPreview 為 false，這支工具不預檢。" });
        }

        // ── 工作共用：被別人借用的元件 ─────────────────────────────

        private static string? OwnedByOthers(Document doc, string tool, string path, JObject req, string[] fields)
        {
            if (!doc.IsWorkshared) return null;
            // 鏡射預設保留原件（copy=true）：原件不變，不需要擁有權。
            if (tool == "revit_mirror_elements" && ((bool?)req["copy"] ?? true)) return null;

            var ids = new HashSet<long>();
            if (tool == "revit_modify_element" &&
                long.TryParse(path.Substring(path.LastIndexOf('/') + 1), out var pid)) ids.Add(pid);
            foreach (var f in fields) Collect(req[f], ids);
            if (ids.Count == 0) return null;

            var owned = new List<object>();
            var owners = new List<string>();
            foreach (var id in ids)
            {
                try
                {
                    var eid = ElementIdCompat.NewId(id);
                    if (doc.GetElement(eid) == null) continue;   // 不存在的 id 交給 Handler 回報
                    if (WorksharingUtils.GetCheckoutStatus(doc, eid, out string owner) == CheckoutStatus.OwnedByOtherUser)
                    {
                        owned.Add(new { elementId = id, owner });
                        if (!string.IsNullOrEmpty(owner) && !owners.Contains(owner)) owners.Add(owner);
                    }
                }
                catch { }
            }
            if (owned.Count == 0) return null;

            var who = string.Join("、", owners);
            return Newtonsoft.Json.JsonConvert.SerializeObject(new
            {
                success = false,
                data = new { ownedByOthers = owned.Take(200), total = owned.Count },
                error = $"有 {owned.Count} 個元件被其他使用者借用中（{who}），沒有執行，模型沒有變更。" +
                        "請對方與中央同步並放棄借用後再試，或把這些元件從清單拿掉。" +
                        "（借用狀態取自本機快取；先「重新載入最新」會比較準。）",
            });
        }

        private static void Collect(JToken? t, HashSet<long> ids)
        {
            if (t == null) return;
            if (t.Type == JTokenType.Integer) { ids.Add((long)t); return; }
            if (t is JObject o) { Collect(o["elementId"], ids); return; }
            if (t is JArray a) foreach (var x in a) Collect(x, ids);
        }

        // ── 早期建模工具的預檢 ───────────────────────────────────

        private static string LegacyPreflight(Document? doc, string tool, string path, JObject req)
        {
            var echo = (JObject)req.DeepClone();
            echo.Remove("apply");

            // 陣列欄位的筆數（牆的迴圈數、樓板數、標高數…）
            var counts = new JObject();
            foreach (var p in echo.Properties())
                if (p.Value is JArray arr) counts[p.Name] = arr.Count;

            var checks = new List<string>();
            if (doc == null) checks.Add("目前沒有作用中的文件。");
            else if (!string.IsNullOrWhiteSpace((string?)echo["document"]))
                checks.Add("請求指定了 document；預檢不對該文件做樓層檢查。");
            else
            {
                foreach (var key in new[] { "levelName", "level" })
                {
                    var name = (string?)echo[key];
                    if (string.IsNullOrWhiteSpace(name)) continue;
                    bool found = new FilteredElementCollector(doc).OfClass(typeof(Level)).Cast<Level>().Any(l => l.Name == name);
                    checks.Add(found ? $"樓層「{name}」存在。" : $"找不到樓層「{name}」（用 revit_list_levels 查正確名稱）。");
                }

                if (tool == "revit_modify_element")
                {
                    long.TryParse(path.Substring(path.LastIndexOf('/') + 1), out var id);
                    var el = doc.GetElement(ElementIdCompat.NewId(id));
                    if (el == null) checks.Add($"找不到元件 {id}。");
                    else if (echo["parameters"] is JObject ps)
                    {
                        var now = new JObject();
                        foreach (var p in ps.Properties())
                        {
                            var prm = el.LookupParameter(p.Name);
                            now[p.Name] = prm == null ? "（找不到這個參數）"
                                        : prm.IsReadOnly ? "（唯讀）" + (prm.AsValueString() ?? prm.AsString())
                                        : (prm.AsValueString() ?? prm.AsString());
                        }
                        echo["currentValues"] = now;
                    }
                }
            }

            return PortUtil.Ok(new
            {
                preflight = true,
                applied = false,
                tool,
                request = echo,
                counts,
                checks,
                note = "預檢：模型沒有變更。這支工具的預檢只回報請求內容、筆數與上列檢查，不做幾何或類型驗證；" +
                       "確認後加 apply=true 執行（單一交易，失敗整批回滾）。",
            });
        }
    }
}

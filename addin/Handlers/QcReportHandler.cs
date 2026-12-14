// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT

using System.IO;
using System.Net;
using System.Text;
using Autodesk.Revit.DB;
using Autodesk.Revit.DB.Architecture;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace RevitMcpAddin.Handlers
{
    /// <summary>
    /// QC 報告：POST /qc/report
    /// 跑一組檢查（警告、重複元件、房間、CAD／連結、圖紙），回傳摘要；給 folder 時另寫 HTML、JSON、CSV。
    /// 全程不改模型。compareTo 給上一份 JSON 時，列出警告數增減。
    /// 可自動修正的項目交給 revit_resolve_warnings（含 kinds:["unplaced-rooms"]）。
    /// </summary>
    public class QcReportHandler
    {
        private readonly Document _doc;
        public QcReportHandler(Document doc) => _doc = doc;

        private static string Ok(object data) => JsonConvert.SerializeObject(new { success = true, data, error = (string?)null });
        private static string Fail(string msg) => JsonConvert.SerializeObject(new { success = false, data = (object?)null, error = msg });

        private static readonly string[] AllChecks = { "warnings", "duplicates", "rooms", "cad", "sheets" };

        private class Issue
        {
            public string Check = "", Kind = "", Detail = "", Level = "", Workset = "";
            public long Id;
            public bool Grouped;
        }

        private string LevelOf(Element? e)
        {
            try { return e != null && e.LevelId != ElementId.InvalidElementId ? _doc.GetElement(e.LevelId)?.Name ?? "" : ""; }
            catch { return ""; }
        }
        private string WorksetOf(Element? e)
        {
            if (e == null || !_doc.IsWorkshared) return "";
            try { return _doc.GetWorksetTable().GetWorkset(e.WorksetId)?.Name ?? ""; } catch { return ""; }
        }
        private static bool InGroup(Element? e) => e != null && e.GroupId != ElementId.InvalidElementId;

        private Issue Make(string check, string kind, Element? e, string detail) => new Issue
        {
            Check = check, Kind = kind, Id = e?.Id.Value ?? 0, Detail = detail,
            Level = LevelOf(e), Workset = WorksetOf(e), Grouped = InGroup(e),
        };

        // ── POST /qc/report { checks?, folder?, compareTo?, limit?:200, genericRoomNames?:["房間","Room"], discussionPrefix?:"其他" } ──
        public string Report(string body)
        {
            var r = string.IsNullOrWhiteSpace(body) ? new JObject() : JObject.Parse(body);
            var checks = (r["checks"] as JArray)?.Select(t => (string)t!).ToList() ?? AllChecks.ToList();
            var badCheck = checks.Where(c => !AllChecks.Contains(c)).ToList();
            if (badCheck.Count > 0) return Fail($"不認得的檢查：{string.Join("、", badCheck)}。可用：{string.Join("、", AllChecks)}");
            int limit = (int?)r["limit"] ?? 200;
            var generic = (r["genericRoomNames"] as JArray)?.Select(t => (string)t!).ToList() ?? new List<string> { "房間", "Room" };
            string discussPrefix = (string?)r["discussionPrefix"] ?? "其他";
            string? folder = (string?)r["folder"];
            string? compareTo = (string?)r["compareTo"];

            var issues = new List<Issue>();
            var all = _doc.GetWarnings().ToList();
            object? warningSummary = null;

            if (checks.Contains("warnings"))
            {
                var groups = all.GroupBy(w => w.GetDescriptionText())
                    .Select(g => new { description = g.Key, count = g.Count(), autoFix = WarningsHandler.KindOf(g.First()) })
                    .OrderByDescending(g => g.count).ToList();
                var byLevel = new Dictionary<string, int>(); var byWorkset = new Dictionary<string, int>();
                foreach (var w in all)
                {
                    var e = w.GetFailingElements().Select(_doc.GetElement).FirstOrDefault(x => x != null);
                    string lv = LevelOf(e); if (lv == "") lv = "（無樓層）";
                    byLevel[lv] = byLevel.TryGetValue(lv, out var a) ? a + 1 : 1;
                    if (_doc.IsWorkshared)
                    {
                        string ws = WorksetOf(e); if (ws == "") ws = "（無）";
                        byWorkset[ws] = byWorkset.TryGetValue(ws, out var b) ? b + 1 : 1;
                    }
                }
                warningSummary = new
                {
                    total = all.Count,
                    autoFixable = all.Count(w => WarningsHandler.KindOf(w) != null),
                    groups,
                    byLevel = byLevel.OrderByDescending(k => k.Value).Select(k => new { level = k.Key, count = k.Value }),
                    byWorkset = byWorkset.OrderByDescending(k => k.Value).Select(k => new { workset = k.Key, count = k.Value }),
                };
            }

            if (checks.Contains("duplicates"))
            {
                var dupGuid = BuiltInFailures.OverlapFailures.DuplicateInstances.Guid;
                foreach (var w in all.Where(w => w.GetFailureDefinitionId().Guid == dupGuid))
                {
                    var ids = w.GetFailingElements().Concat(w.GetAdditionalElements()).Distinct().ToList();
                    foreach (var id in ids)
                    {
                        var e = _doc.GetElement(id);
                        issues.Add(Make("duplicates", "重複實例", e, $"{e?.Category?.Name}｜{e?.Name}｜同組 {string.Join("/", ids.Select(i => i.Value))}"));
                    }
                }
            }

            if (checks.Contains("rooms"))
            {
                var rooms = new FilteredElementCollector(_doc).OfCategory(BuiltInCategory.OST_Rooms)
                    .WhereElementIsNotElementType().OfType<Room>().ToList();
                foreach (var rm in rooms)
                {
                    string label = $"{rm.Number} {rm.Name}".Trim();
                    if (rm.Location == null) { issues.Add(Make("rooms", "未放置", rm, label)); continue; }
                    if (rm.Area <= 0) issues.Add(Make("rooms", "未封閉或重複", rm, label));
                    string nm = rm.get_Parameter(BuiltInParameter.ROOM_NAME)?.AsString() ?? "";
                    if (generic.Contains(nm.Trim())) issues.Add(Make("rooms", "名稱未命名", rm, label));
                    if (string.IsNullOrWhiteSpace(rm.Number)) issues.Add(Make("rooms", "缺編號", rm, label));
                }
            }

            if (checks.Contains("cad"))
            {
                foreach (var ii in new FilteredElementCollector(_doc).OfClass(typeof(ImportInstance)).Cast<ImportInstance>())
                {
                    string nm = ii.Category?.Name ?? ii.Name;
                    if (!ii.IsLinked) issues.Add(Make("cad", "CAD 是匯入不是連結", ii, nm));
                    else if (!ii.Pinned) issues.Add(Make("cad", "CAD 連結未釘住", ii, nm));
                }
                foreach (var li in new FilteredElementCollector(_doc).OfClass(typeof(RevitLinkInstance)).Cast<RevitLinkInstance>())
                    if (!li.Pinned) issues.Add(Make("cad", "Revit 連結未釘住", li, li.Name));
            }

            if (checks.Contains("sheets") && discussPrefix != "")
            {
                foreach (var s in new FilteredElementCollector(_doc).OfClass(typeof(ViewSheet)).Cast<ViewSheet>().Where(s => !s.IsPlaceholder))
                    if (s.SheetNumber.StartsWith(discussPrefix) && (s.get_Parameter(BuiltInParameter.SHEET_SCHEDULED)?.AsInteger() ?? 0) == 1)
                        issues.Add(Make("sheets", $"「{discussPrefix}」開頭但顯示在圖紙清單", s, $"{s.SheetNumber} {s.Name}"));
            }

            var counts = issues.GroupBy(i => (i.Check, i.Kind)).Select(g => new { check = g.Key.Check, kind = g.Key.Kind, count = g.Count() }).ToList();

            // 和上一份比
            object? delta = null;
            if (!string.IsNullOrWhiteSpace(compareTo))
            {
                try
                {
                    var prev = JObject.Parse(File.ReadAllText(compareTo!, Encoding.UTF8));
                    int prevTotal = (int?)prev["warnings"]?["total"] ?? 0;
                    var prevCounts = (prev["counts"] as JArray ?? new JArray())
                        .ToDictionary(t => $"{t["check"]}|{t["kind"]}", t => (int?)t["count"] ?? 0);
                    delta = new
                    {
                        previous = compareTo, previousAt = (string?)prev["generatedAt"],
                        warnings = all.Count - prevTotal,
                        items = counts.Select(c => new { c.check, c.kind, now = c.count,
                            change = c.count - (prevCounts.TryGetValue($"{c.check}|{c.kind}", out var pc) ? pc : 0) }),
                    };
                }
                catch (Exception ex) { delta = new { error = "讀上一份報告失敗：" + ex.Message }; }
            }

            string model = Path.GetFileNameWithoutExtension(_doc.PathName ?? _doc.Title);
            string at = DateTime.Now.ToString("yyyy-MM-dd HH:mm");
            var result = new JObject
            {
                ["model"] = model, ["generatedAt"] = at, ["checks"] = new JArray(checks),
                ["warnings"] = warningSummary == null ? null : JToken.FromObject(warningSummary),
                ["counts"] = JToken.FromObject(counts),
                ["issues"] = JToken.FromObject(issues.Take(limit).Select(i => new { i.Check, i.Kind, i.Id, i.Detail, i.Level, i.Workset, i.Grouped })),
                ["issueTotal"] = issues.Count,
                ["compare"] = delta == null ? null : JToken.FromObject(delta),
                ["fixWith"] = "可自動修正的用 revit_resolve_warnings（未放置房間：kinds:[\"unplaced-rooms\"]），先 apply=false 預檢",
            };

            if (!string.IsNullOrWhiteSpace(folder))
            {
                try
                {
                    Directory.CreateDirectory(folder!);
                    string stem = Path.Combine(folder!, $"QC_{Safe(model)}_{DateTime.Now:yyyyMMdd_HHmm}");
                    var full = (JObject)result.DeepClone();
                    full["issues"] = JToken.FromObject(issues.Select(i => new { i.Check, i.Kind, i.Id, i.Detail, i.Level, i.Workset, i.Grouped }));
                    File.WriteAllText(stem + ".json", full.ToString(Formatting.Indented), new UTF8Encoding(false));
                    File.WriteAllText(stem + ".csv", Csv(issues), new UTF8Encoding(true));
                    File.WriteAllText(stem + ".html", Html(model, at, warningSummary, counts.Select(c => (c.check, c.kind, c.count)).ToList(), issues, delta), new UTF8Encoding(false));
                    result["files"] = new JArray(stem + ".html", stem + ".json", stem + ".csv");
                }
                catch (Exception ex) { result["fileError"] = "寫報告檔失敗：" + ex.Message; }
            }
            return Ok(result);
        }

        private static string Safe(string s) => new string(s.Select(c => Path.GetInvalidFileNameChars().Contains(c) ? '_' : c).ToArray());
        private static string Q(string s) => "\"" + (s ?? "").Replace("\"", "\"\"") + "\"";

        private static string Csv(List<Issue> issues)
        {
            var sb = new StringBuilder("檢查,類別,元件ID,說明,樓層,工作集,群組內\n");
            foreach (var i in issues)
                sb.AppendLine(string.Join(",", Q(i.Check), Q(i.Kind), i.Id.ToString(), Q(i.Detail), Q(i.Level), Q(i.Workset), i.Grouped ? "Y" : ""));
            return sb.ToString();
        }

        private static string Html(string model, string at, object? warnings, List<(string check, string kind, int count)> counts, List<Issue> issues, object? delta)
        {
            string E(string s) => WebUtility.HtmlEncode(s ?? "");
            var w = warnings == null ? null : JObject.FromObject(warnings);
            var sb = new StringBuilder();
            sb.Append("<!DOCTYPE html><html lang='zh-Hant'><head><meta charset='utf-8'><title>QC ").Append(E(model)).Append("</title>");
            sb.Append("<style>body{font-family:'Microsoft JhengHei',sans-serif;margin:24px;color:#222}h1{font-size:20px}h2{font-size:16px;margin-top:28px}" +
                      "table{border-collapse:collapse;margin:8px 0}td,th{border:1px solid #ccc;padding:4px 8px;font-size:13px;text-align:left}" +
                      "th{background:#f2f2f2}.n{text-align:right}.up{color:#b00}.down{color:#070}</style></head><body>");
            sb.Append("<h1>QC 報告：").Append(E(model)).Append("</h1><p>").Append(E(at)).Append("</p>");

            if (w != null)
            {
                sb.Append("<h2>警告 ").Append((int?)w["total"] ?? 0).Append(" 則（可自動修正 ").Append((int?)w["autoFixable"] ?? 0).Append("）</h2>");
                sb.Append("<table><tr><th>描述</th><th>數量</th><th>可自動修正</th></tr>");
                foreach (var g in (w["groups"] as JArray ?? new JArray()).Take(30))
                    sb.Append("<tr><td>").Append(E((string?)g["description"] ?? "")).Append("</td><td class='n'>").Append((int?)g["count"])
                      .Append("</td><td>").Append(E((string?)g["autoFix"] ?? "")).Append("</td></tr>");
                sb.Append("</table><table><tr><th>樓層</th><th>警告數</th></tr>");
                foreach (var g in (w["byLevel"] as JArray ?? new JArray()).Take(30))
                    sb.Append("<tr><td>").Append(E((string?)g["level"] ?? "")).Append("</td><td class='n'>").Append((int?)g["count"]).Append("</td></tr>");
                sb.Append("</table>");
            }

            sb.Append("<h2>檢查項目</h2><table><tr><th>檢查</th><th>類別</th><th>數量</th></tr>");
            foreach (var c in counts) sb.Append("<tr><td>").Append(E(c.check)).Append("</td><td>").Append(E(c.kind)).Append("</td><td class='n'>").Append(c.count).Append("</td></tr>");
            sb.Append("</table>");

            if (delta != null)
            {
                var d = JObject.FromObject(delta);
                if (d["error"] != null) sb.Append("<p>").Append(E((string?)d["error"] ?? "")).Append("</p>");
                else
                {
                    int dw = (int?)d["warnings"] ?? 0;
                    sb.Append("<h2>和上一份比（").Append(E((string?)d["previousAt"] ?? "")).Append("）</h2><p>警告 <span class='")
                      .Append(dw > 0 ? "up" : "down").Append("'>").Append(dw > 0 ? "+" : "").Append(dw).Append("</span></p>");
                }
            }

            sb.Append("<h2>明細（").Append(issues.Count).Append(" 筆）</h2><table><tr><th>檢查</th><th>類別</th><th>元件ID</th><th>說明</th><th>樓層</th><th>工作集</th><th>群組內</th></tr>");
            foreach (var i in issues.Take(2000))
                sb.Append("<tr><td>").Append(E(i.Check)).Append("</td><td>").Append(E(i.Kind)).Append("</td><td class='n'>").Append(i.Id)
                  .Append("</td><td>").Append(E(i.Detail)).Append("</td><td>").Append(E(i.Level)).Append("</td><td>").Append(E(i.Workset))
                  .Append("</td><td>").Append(i.Grouped ? "是" : "").Append("</td></tr>");
            sb.Append("</table></body></html>");
            return sb.ToString();
        }
    }
}

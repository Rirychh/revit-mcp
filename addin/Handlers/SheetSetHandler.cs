// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT

using System.IO;
using System.Text;
using Autodesk.Revit.DB;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace RevitMcpAddin.Handlers
{
    /// <summary>
    /// 圖紙批次（v1.8）：
    ///   POST /sheets/build-set        — 建圖紙（已存在只更新）、放視圖、對齊基準圖紙、填圖紙與圖框參數
    ///   POST /sheets/align-viewports  — 把多張圖紙的視埠中心對齊到一張基準圖紙
    /// 兩支都預設 apply=false（只預檢）。apply=true 時整次包成一個 TransactionGroup「MCP: 工具名」，
    /// 任何錯誤就整次回復，revit_undo 一步可復原。
    /// 圖號以「其他」開頭的圖紙（討論用），自動取消「顯示在圖紙清單中」。
    /// </summary>
    public class SheetSetHandler
    {
        private const double FT = 304.8;
        private const string DiscussionPrefix = "其他";
        private readonly Document _doc;
        public SheetSetHandler(Document doc) => _doc = doc;

        private static string Ok(object data) => JsonConvert.SerializeObject(new { success = true, data, error = (string?)null });
        private static string Fail(string msg) => JsonConvert.SerializeObject(new { success = false, data = (object?)null, error = msg });
        private static JObject Parse(string body) => string.IsNullOrWhiteSpace(body) ? new JObject() : JObject.Parse(body);

        private static string TypeName(Element? e) =>
            e?.get_Parameter(BuiltInParameter.SYMBOL_NAME_PARAM)?.AsString() ?? e?.Name ?? "";

        private Dictionary<string, ViewSheet> SheetsByNumber() =>
            new FilteredElementCollector(_doc).OfClass(typeof(ViewSheet)).Cast<ViewSheet>()
                .Where(s => !s.IsPlaceholder)
                .GroupBy(s => s.SheetNumber).ToDictionary(g => g.Key, g => g.First());

        private List<FamilySymbol> TitleBlockTypes() =>
            new FilteredElementCollector(_doc).OfClass(typeof(FamilySymbol))
                .OfCategory(BuiltInCategory.OST_TitleBlocks).Cast<FamilySymbol>().ToList();

        private FamilyInstance? TitleBlockOn(ViewSheet s) =>
            new FilteredElementCollector(_doc, s.Id).OfCategory(BuiltInCategory.OST_TitleBlocks)
                .WhereElementIsNotElementType().OfType<FamilyInstance>().FirstOrDefault();

        private FamilySymbol? FindTitleBlock(List<FamilySymbol> all, string name) =>
            all.FirstOrDefault(t => $"{t.FamilyName}:{TypeName(t)}" == name)
            ?? all.FirstOrDefault(t => TypeName(t) == name)
            ?? all.FirstOrDefault(t => t.FamilyName == name);

        private static XYZ Mm(double x, double y) => new XYZ(x / FT, y / FT, 0);
        private static double[] ToMm(XYZ p) => new[] { Math.Round(p.X * FT, 1), Math.Round(p.Y * FT, 1) };

        /// <summary>圖紙中心（mm）：有圖框用圖框外框，否則用圖紙 Outline。</summary>
        private XYZ SheetCenter(ViewSheet s)
        {
            var tb = TitleBlockOn(s);
            var bb = tb?.get_BoundingBox(s);
            if (bb != null) return (bb.Min + bb.Max) / 2;
            var o = s.Outline;
            return new XYZ((o.Min.U + o.Max.U) / 2, (o.Min.V + o.Max.V) / 2, 0);
        }

        // ── 視圖解析 ────────────────────────────────────────────
        private Dictionary<string, List<View>>? _viewsByName;
        private View? ResolveView(JToken spec, out string? why)
        {
            why = null;
            long id = (long?)spec["viewId"] ?? 0;
            if (id > 0)
            {
                if (_doc.GetElement(ElementIdCompat.NewId(id)) is View byId && !byId.IsTemplate) return byId;
                why = $"找不到視圖 id {id}"; return null;
            }
            string name = (string?)spec["view"] ?? "";
            if (name == "") { why = "需要 view（視圖名稱）或 viewId"; return null; }
            _viewsByName ??= new FilteredElementCollector(_doc).OfClass(typeof(View)).Cast<View>()
                .Where(v => !v.IsTemplate && v is not ViewSheet)
                .GroupBy(v => v.Name).ToDictionary(g => g.Key, g => g.ToList());
            if (!_viewsByName.TryGetValue(name, out var list)) { why = $"找不到視圖「{name}」"; return null; }
            if (list.Count > 1) { why = $"視圖名稱「{name}」有 {list.Count} 個，請改用 viewId"; return null; }
            return list[0];
        }

        /// <summary>視圖已經在別張圖紙上？明細表、圖例可以重複放，不算。</summary>
        private static bool PlacedElsewhere(View v) =>
            v is not ViewSchedule && v.ViewType != ViewType.Legend
#if REVIT2023_OR_GREATER
            && v.GetPlacementOnSheetStatus() == ViewPlacementOnSheetStatus.CompletelyPlaced;
#else
            // Revit 2022 沒有 GetPlacementOnSheetStatus：改查有沒有視埠指向這個視圖。
            && new FilteredElementCollector(v.Document).OfClass(typeof(Viewport))
                   .Cast<Viewport>().Any(vp => vp.ViewId == v.Id);
#endif

        // ── 參數 ────────────────────────────────────────────────
        /// <summary>寫一個參數。值是字串時，數值參數用 SetValueString（專案單位）。回傳 null＝成功，否則是原因。</summary>
        private static string? SetParam(Element e, string name, JToken val, bool apply)
        {
            var p = e.LookupParameter(name);
            if (p == null) return "找不到參數";
            if (p.IsReadOnly) return "參數唯讀";
            if (!apply) return null;
            switch (p.StorageType)
            {
                case StorageType.String:
                    return p.Set(val.Type == JTokenType.Null ? "" : val.ToString()) ? null : "寫入失敗";
                case StorageType.Integer:
                    if (val.Type == JTokenType.Boolean) return p.Set((bool)val ? 1 : 0) ? null : "寫入失敗";
                    if (val.Type == JTokenType.Integer) return p.Set((int)val) ? null : "寫入失敗";
                    return p.SetValueString(val.ToString()) ? null : "值無法轉成整數";
                case StorageType.Double:
                    return p.SetValueString(val.ToString()) ? null : "值無法依專案單位轉換";
                default:
                    return "此參數型別（ElementId）不支援，請在 Revit 手動設定";
            }
        }

        private static IEnumerable<(string name, JToken val)> Pairs(JToken? obj) =>
            obj is JObject o ? o.Properties().Select(p => (p.Name, p.Value)) : Enumerable.Empty<(string, JToken)>();

        // ── CSV ─────────────────────────────────────────────────
        // 欄位：number,name,titleBlock,view,xMm,yMm，另可加 sheet:參數名、tb:參數名；同一圖號多列＝放多個視圖。
        private static List<string> SplitCsvLine(string line)
        {
            var cells = new List<string>(); var sb = new StringBuilder(); bool q = false;
            for (int i = 0; i < line.Length; i++)
            {
                char c = line[i];
                if (q) { if (c == '"') { if (i + 1 < line.Length && line[i + 1] == '"') { sb.Append('"'); i++; } else q = false; } else sb.Append(c); }
                else if (c == '"') q = true;
                else if (c == ',') { cells.Add(sb.ToString()); sb.Clear(); }
                else sb.Append(c);
            }
            cells.Add(sb.ToString());
            return cells.Select(s => s.Trim()).ToList();
        }

        private static JArray SheetsFromCsv(string path)
        {
            var lines = File.ReadAllLines(path, Encoding.UTF8).Where(l => l.Trim() != "").ToList();
            if (lines.Count < 2) throw new InvalidDataException("CSV 至少要有標題列與一列資料。");
            var head = SplitCsvLine(lines[0].TrimStart('﻿'));
            int Col(string n) => head.FindIndex(h => string.Equals(h, n, StringComparison.OrdinalIgnoreCase));
            int cN = Col("number"), cName = Col("name"), cTb = Col("titleBlock"), cV = Col("view"), cX = Col("xMm"), cY = Col("yMm");
            if (cN < 0 || cName < 0) throw new InvalidDataException("CSV 需要 number 與 name 欄。");
            var map = new Dictionary<string, JObject>(); var order = new List<string>();
            foreach (var line in lines.Skip(1))
            {
                var c = SplitCsvLine(line);
                string Get(int i) => i >= 0 && i < c.Count ? c[i] : "";
                string num = Get(cN); if (num == "") continue;
                if (!map.TryGetValue(num, out var s))
                {
                    s = new JObject { ["number"] = num, ["name"] = Get(cName), ["views"] = new JArray(),
                                      ["sheetParams"] = new JObject(), ["titleBlockParams"] = new JObject() };
                    if (Get(cTb) != "") s["titleBlock"] = Get(cTb);
                    map[num] = s; order.Add(num);
                }
                if (Get(cV) != "")
                {
                    var v = new JObject { ["view"] = Get(cV) };
                    if (double.TryParse(Get(cX), out var x)) v["xMm"] = x;
                    if (double.TryParse(Get(cY), out var y)) v["yMm"] = y;
                    ((JArray)s["views"]!).Add(v);
                }
                for (int i = 0; i < head.Count; i++)
                {
                    if (Get(i) == "") continue;
                    if (head[i].StartsWith("sheet:")) s["sheetParams"]![head[i].Substring(6)] = Get(i);
                    else if (head[i].StartsWith("tb:")) s["titleBlockParams"]![head[i].Substring(3)] = Get(i);
                }
            }
            return new JArray(order.Select(n => map[n]));
        }

        // ── 在 TransactionGroup + Transaction 裡跑，錯誤整次回復 ──
        private string? RunInGroup(string groupName, Action<List<string>> work, out List<string> warnings)
        {
            warnings = new List<string>();
            var notes = new List<string>();
            using var tg = new TransactionGroup(_doc, "MCP: " + groupName);
            tg.Start();
            using (var tx = new Transaction(_doc, groupName))
            {
                var pre = new RollbackOnError();
                var opts = tx.GetFailureHandlingOptions();
                opts.SetFailuresPreprocessor(pre);
                opts.SetClearAfterRollback(true);
                tx.SetFailureHandlingOptions(opts);
                tx.Start();
                try { work(notes); }
                catch (Exception ex) { tx.RollBack(); tg.RollBack(); return ex.Message; }
                var st = tx.Commit();
                warnings.AddRange(pre.SwallowedWarnings);
                if (pre.HadError || st != TransactionStatus.Committed)
                {
                    if (tg.HasStarted()) tg.RollBack();
                    return "Revit 回報錯誤，已整次回復：" + string.Join("；", pre.Errors);
                }
            }
            tg.Assimilate();
            warnings.AddRange(notes);
            return null;
        }

        // ── POST /sheets/build-set ──────────────────────────────
        // { sheets:[{number,name,titleBlock?,views:[{view|viewId,xMm?,yMm?}],sheetParams?,titleBlockParams?}],
        //   csvPath?, alignTo?, ifViewPlaced?: "skip"|"duplicateDependent", apply }
        public string BuildSet(string body)
        {
            var r = Parse(body);
            bool apply = (bool?)r["apply"] ?? false;
            string ifPlaced = (string?)r["ifViewPlaced"] ?? "skip";
            if (ifPlaced != "skip" && ifPlaced != "duplicateDependent") return Fail("ifViewPlaced 只能是 skip 或 duplicateDependent。");

            JArray specs;
            string? csv = (string?)r["csvPath"];
            try { specs = !string.IsNullOrWhiteSpace(csv) ? SheetsFromCsv(csv!) : (r["sheets"] as JArray ?? new JArray()); }
            catch (Exception ex) { return Fail("讀 CSV 失敗：" + ex.Message); }
            if (specs.Count == 0) return Fail("需要 sheets 或 csvPath。");

            var existing = SheetsByNumber();
            var tbTypes = TitleBlockTypes();

            // 基準圖紙的視埠位置，依視圖類型取第一個
            Dictionary<ViewType, XYZ>? refPos = null;
            string? alignTo = (string?)r["alignTo"];
            if (!string.IsNullOrWhiteSpace(alignTo))
            {
                if (!existing.TryGetValue(alignTo!, out var refSheet)) return Fail($"找不到基準圖紙 {alignTo}。");
                refPos = new Dictionary<ViewType, XYZ>();
                foreach (var vpId in refSheet.GetAllViewports())
                    if (_doc.GetElement(vpId) is Viewport vp && _doc.GetElement(vp.ViewId) is View rv && !refPos.ContainsKey(rv.ViewType))
                        refPos[rv.ViewType] = vp.GetBoxCenter();
            }

            // 新圖紙預設圖框：既有圖紙最常用的，否則第一個
            var defaultTb = existing.Values.Select(TitleBlockOn).Where(t => t != null)
                .GroupBy(t => t!.Symbol.Id.Value).OrderByDescending(g => g.Count())
                .Select(g => g.First()!.Symbol).FirstOrDefault() ?? tbTypes.FirstOrDefault();

            var plan = new List<Plan>();
            var errors = new List<string>();
            var seen = new HashSet<string>();
            var claimed = new HashSet<long>(); // 同一次呼叫裡被放過的視圖
            foreach (var js in specs)
            {
                string number = (string?)js["number"] ?? "", name = (string?)js["name"] ?? "";
                if (number == "") { errors.Add("有一筆缺 number，已略過"); continue; }
                if (!seen.Add(number)) { errors.Add($"{number}：圖號重複出現，只處理第一筆"); continue; }
                var p = new Plan { Number = number, Name = name };
                existing.TryGetValue(number, out p.Sheet);

                string tbName = (string?)js["titleBlock"] ?? "";
                if (tbName != "")
                {
                    p.TitleBlock = FindTitleBlock(tbTypes, tbName);
                    if (p.TitleBlock == null) { errors.Add($"{number}：找不到圖框「{tbName}」"); continue; }
                }
                else if (p.Sheet == null) p.TitleBlock = defaultTb;
                if (p.Sheet == null && name == "") { errors.Add($"{number}：新圖紙需要 name"); continue; }

                foreach (var jv in (js["views"] as JArray) ?? new JArray())
                {
                    var v = ResolveView(jv, out var why);
                    if (v == null) { p.Skipped.Add(why!); continue; }
                    bool elsewhere = PlacedElsewhere(v) || claimed.Contains(v.Id.Value);
                    if (p.Sheet != null && p.Sheet.GetAllPlacedViews().Contains(v.Id)) { p.Skipped.Add($"{v.Name}：已在這張圖紙上"); continue; }
                    if (elsewhere && ifPlaced == "skip") { p.Skipped.Add($"{v.Name}：已放在其他圖紙（ifViewPlaced=skip）"); continue; }
                    if (elsewhere && !v.CanViewBeDuplicated(ViewDuplicateOption.AsDependent)) { p.Skipped.Add($"{v.Name}：已放在其他圖紙，且不能複製成相依視圖"); continue; }
                    if (!elsewhere) claimed.Add(v.Id.Value);

                    XYZ? pos = null; string src;
                    if (jv["xMm"] != null && jv["yMm"] != null) { pos = Mm((double)jv["xMm"]!, (double)jv["yMm"]!); src = "指定座標"; }
                    else if (refPos != null && refPos.TryGetValue(v.ViewType, out var rp)) { pos = rp; src = $"對齊 {alignTo}"; }
                    else src = "圖紙中心";
                    p.Views.Add(new PlaceItem { View = v, Pos = pos, Source = src, Duplicate = elsewhere });
                }
                p.SheetParams = Pairs(js["sheetParams"]).ToList();
                p.TbParams = Pairs(js["titleBlockParams"]).ToList();
                plan.Add(p);
            }

            // 預檢：參數能不能寫（新圖紙用一張既有圖紙／同類型圖框當樣本）
            var sampleSheet = existing.Values.FirstOrDefault();
            foreach (var p in plan)
            {
                Element? sEl = p.Sheet ?? (Element?)sampleSheet;
                foreach (var (n, v) in p.SheetParams)
                {
                    var why = sEl == null ? null : SetParam(sEl, n, v, false);
                    p.ParamCheck.Add(new { target = "圖紙", param = n, value = v.ToString(), ok = why == null, reason = sEl == null ? "沒有樣本圖紙可檢查，建立後才知道" : why });
                }
                var tbEl = p.Sheet != null ? TitleBlockOn(p.Sheet)
                    : existing.Values.Select(TitleBlockOn).FirstOrDefault(t => t != null && p.TitleBlock != null && t.Symbol.Id == p.TitleBlock.Id);
                foreach (var (n, v) in p.TbParams)
                {
                    var why = tbEl == null ? null : SetParam(tbEl, n, v, false);
                    p.ParamCheck.Add(new { target = "圖框", param = n, value = v.ToString(), ok = why == null, reason = tbEl == null ? "沒有同類型圖框可檢查，建立後才知道" : why });
                }
            }

            object Summary(Plan p) => new
            {
                number = p.Number, name = p.Name,
                action = p.Sheet == null ? "新建" : "更新",
                titleBlock = p.TitleBlock == null ? null : $"{p.TitleBlock.FamilyName}:{TypeName(p.TitleBlock)}",
                hideFromSheetList = p.Number.StartsWith(DiscussionPrefix),
                views = p.Views.Select(i => new { view = i.View.Name, viewType = i.View.ViewType.ToString(), position = i.Source,
                                                  atMm = i.Pos == null ? null : ToMm(i.Pos), duplicateAsDependent = i.Duplicate }),
                skipped = p.Skipped, parameters = p.ParamCheck,
            };

            if (!apply)
                return Ok(new { applied = false, toCreate = plan.Count(p => p.Sheet == null), toUpdate = plan.Count(p => p.Sheet != null),
                                viewsToPlace = plan.Sum(p => p.Views.Count), sheets = plan.Select(Summary), errors });

            var results = new List<object>();
            var err = RunInGroup("revit_build_sheet_set", notes =>
            {
                foreach (var p in plan)
                {
                    var res = new List<object>(); var paramFail = new List<string>();
                    var s = p.Sheet;
                    if (s == null)
                    {
                        if (p.TitleBlock != null && !p.TitleBlock.IsActive) p.TitleBlock.Activate();
                        s = ViewSheet.Create(_doc, p.TitleBlock?.Id ?? ElementId.InvalidElementId);
                        s.SheetNumber = p.Number;
                    }
                    else if (p.TitleBlock != null && TitleBlockOn(s) is FamilyInstance cur && cur.Symbol.Id != p.TitleBlock.Id)
                    {
                        if (!p.TitleBlock.IsActive) p.TitleBlock.Activate();
                        cur.Symbol = p.TitleBlock;
                    }
                    if (p.Name != "" && s.Name != p.Name) s.Name = p.Name;
                    if (p.Number.StartsWith(DiscussionPrefix))
                        s.get_Parameter(BuiltInParameter.SHEET_SCHEDULED)?.Set(0);
                    _doc.Regenerate();

                    var center = SheetCenter(s);
                    foreach (var it in p.Views)
                    {
                        var v = it.View;
                        if (it.Duplicate)
                        {
                            var dupId = v.Duplicate(ViewDuplicateOption.AsDependent);
                            v = (View)_doc.GetElement(dupId);
                        }
                        var at = it.Pos ?? center;
                        if (v is ViewSchedule)
                        {
                            var ssi = ScheduleSheetInstance.Create(_doc, s.Id, v.Id, at);
                            res.Add(new { view = v.Name, ok = true, scheduleInstanceId = ssi.Id.Value });
                            continue;
                        }
                        if (!Viewport.CanAddViewToSheet(_doc, s.Id, v.Id)) { res.Add(new { view = v.Name, ok = false, reason = "Revit 不允許放到這張圖紙" }); continue; }
                        var vp = Viewport.Create(_doc, s.Id, v.Id, at);
                        _doc.Regenerate();
                        vp.SetBoxCenter(at); // Create 的點不一定等於外框中心，再設一次
                        res.Add(new { view = v.Name, ok = true, viewportId = vp.Id.Value, duplicated = it.Duplicate, atMm = ToMm(vp.GetBoxCenter()) });
                    }

                    foreach (var (n, val) in p.SheetParams)
                    { var why = SetParam(s, n, val, true); if (why != null) paramFail.Add($"圖紙「{n}」：{why}"); }
                    var tb = TitleBlockOn(s);
                    foreach (var (n, val) in p.TbParams)
                    {
                        if (tb == null) { paramFail.Add($"圖框「{n}」：這張圖紙沒有圖框"); continue; }
                        var why = SetParam(tb, n, val, true); if (why != null) paramFail.Add($"圖框「{n}」：{why}");
                    }
                    results.Add(new { number = p.Number, name = s.Name, sheetId = s.Id.Value, created = p.Sheet == null,
                                      viewports = res, skipped = p.Skipped, parameterErrors = paramFail });
                }
            }, out var warnings);
            if (err != null) return Fail(err);
            return Ok(new { applied = true, sheets = results, errors, warnings, undo = "revit_undo 可一步復原「MCP: revit_build_sheet_set」" });
        }

        // ── POST /sheets/align-viewports ────────────────────────
        // { referenceSheet, sheetNumbers:[...], match?: "viewType"|"order", toleranceMm?: 0.5, apply }
        public string AlignViewports(string body)
        {
            var r = Parse(body);
            bool apply = (bool?)r["apply"] ?? false;
            string refNum = (string?)r["referenceSheet"] ?? "";
            string match = (string?)r["match"] ?? "viewType";
            double tol = (double?)r["toleranceMm"] ?? 0.5;
            if (match != "viewType" && match != "order") return Fail("match 只能是 viewType 或 order。");
            var nums = ((r["sheetNumbers"] as JArray) ?? new JArray()).Select(t => (string)t!).ToList();
            if (refNum == "" || nums.Count == 0) return Fail("需要 referenceSheet 與 sheetNumbers。");

            var map = SheetsByNumber();
            if (!map.TryGetValue(refNum, out var refSheet)) return Fail($"找不到基準圖紙 {refNum}。");
            List<(Viewport vp, View v)> Vps(ViewSheet s) => s.GetAllViewports()
                .Select(id => _doc.GetElement(id) as Viewport).Where(vp => vp != null)
                .Select(vp => (vp!, (View)_doc.GetElement(vp!.ViewId)))
                .Where(t => t.Item2.ViewType != ViewType.Legend)   // 圖例常放角落，不對齊
                .OrderBy(t => t.Item1.Id.Value).ToList();
            var refs = Vps(refSheet);
            if (refs.Count == 0) return Fail($"基準圖紙 {refNum} 上沒有可對齊的視埠。");

            var moves = new List<(Viewport vp, XYZ to)>(); var report = new List<object>(); var skipped = new List<string>();
            foreach (var n in nums.Where(n => n != refNum))
            {
                if (!map.TryGetValue(n, out var s)) { skipped.Add($"{n}：找不到圖紙"); continue; }
                var mine = Vps(s);
                for (int i = 0; i < mine.Count; i++)
                {
                    var (vp, v) = mine[i];
                    XYZ? target = match == "order"
                        ? (i < refs.Count ? refs[i].vp.GetBoxCenter() : null)
                        : refs.Where(t => t.v.ViewType == v.ViewType).Select(t => t.vp.GetBoxCenter()).FirstOrDefault();
                    if (target == null) { skipped.Add($"{n} {v.Name}：基準圖紙沒有可配對的視埠"); continue; }
                    var cur = vp.GetBoxCenter();
                    double d = cur.DistanceTo(target) * FT;
                    if (d < tol) continue;
                    moves.Add((vp, target));
                    report.Add(new { sheet = n, view = v.Name, fromMm = ToMm(cur), toMm = ToMm(target), distanceMm = Math.Round(d, 1) });
                }
            }
            if (!apply) return Ok(new { applied = false, reference = refNum, match, toMove = report.Count, moves = report, skipped });
            if (moves.Count == 0) return Ok(new { applied = true, moved = 0, skipped });

            var err = RunInGroup("revit_align_viewports", _ => { foreach (var (vp, to) in moves) vp.SetBoxCenter(to); }, out var warnings);
            if (err != null) return Fail(err);
            return Ok(new { applied = true, moved = moves.Count, moves = report, skipped, warnings,
                            undo = "revit_undo 可一步復原「MCP: revit_align_viewports」" });
        }

        private class Plan
        {
            public string Number = "", Name = "";
            public ViewSheet? Sheet;
            public FamilySymbol? TitleBlock;
            public List<PlaceItem> Views = new();
            public List<string> Skipped = new();
            public List<(string, JToken)> SheetParams = new(), TbParams = new();
            public List<object> ParamCheck = new();
        }
        private class PlaceItem { public View View = null!; public XYZ? Pos; public string Source = ""; public bool Duplicate; }
    }
}

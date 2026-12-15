// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT

using System.IO;
using Autodesk.Revit.DB;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using static RevitMcpAddin.Handlers.PortUtil;

namespace RevitMcpAddin.Handlers
{
    /// <summary>
    /// 族群編輯器參數化：POST /families/constraints
    /// 在輪廓族（或其他有平面視圖的 2D 族）裡建參考平面、長度參數、標籤尺寸、EQ，
    /// 用「落在哪兩個參考平面交點」描述輪廓頂點，水平／垂直邊自動對齊並上鎖到所在平面，
    /// 建類型後逐一切換做彎曲測試，存成 .rfa（覆寫前先備份），可選擇載入專案。
    /// 預設 apply=false 只預檢。族檔修改存檔後不在 revit_undo 範圍內；載入專案那一步包成「MCP: revit_family_constraints」。
    /// </summary>
    public class FamilyConstraintsHandler
    {
        private const double FT = 304.8;
        private readonly Document _doc;
        public FamilyConstraintsHandler(Document doc) => _doc = doc;

        private static string Ok(object data) => JsonConvert.SerializeObject(new { success = true, data, error = (string?)null });
        private static string Fail(string msg) => JsonConvert.SerializeObject(new { success = false, data = (object?)null, error = msg });

        private class PlaneSpec { public string Name = ""; public bool IsX; public double Mm; }
        private class ParamSpec { public string Name = ""; public bool Instance; public double? ValueMm; public string? Formula; }
        private class DimSpec { public List<string> Between = new(); public string? Label; public bool Equal; }

        // ── POST /families/constraints ───────────────────────────
        // { name, folder?, source?(.rfa), template?,
        //   xPlanes:[{name, offsetMm, from?:"origin"|planeName}], yPlanes:[...],
        //   parameters:[{name, instance?, valueMm?, formula?}],
        //   dimensions:[{between:[p1,p2,...], label?, equal?}],
        //   profile:[[xPlane,yPlane], ...],
        //   types:[{name, values:{param: mm}}], flexTest?:true, load?:true, apply }
        public string Build(string body)
        {
            var r = string.IsNullOrWhiteSpace(body) ? new JObject() : JObject.Parse(body);
            bool apply = (bool?)r["apply"] ?? false;
            bool flex = (bool?)r["flexTest"] ?? true;
            bool load = (bool?)r["load"] ?? true;
            string? source = (string?)r["source"];
            string name = ((string?)r["name"] ?? (source != null ? Path.GetFileNameWithoutExtension(source) : "")).Trim();
            if (name == "" || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) return Fail("name 必填，且不能含檔名不允許的字元。");
            if (source != null && !File.Exists(source)) return Fail($"找不到 source 族檔 {source}。");
            if (source == null) name = Naming.Prefixed(name, "profile");
            string folder = (string?)r["folder"] ?? (source != null ? Path.GetDirectoryName(source)! :
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "revit-mcp", "profiles"));
            string savePath = Path.Combine(folder, name + ".rfa");

            // 參考平面：依 from 鏈算出絕對座標（mm），origin＝0
            var planes = new Dictionary<string, PlaneSpec>();
            string? err = ReadPlanes(r["xPlanes"], true, planes) ?? ReadPlanes(r["yPlanes"], false, planes);
            if (err != null) return Fail(err);

            var pars = ((r["parameters"] as JArray) ?? new JArray()).Select(t => new ParamSpec
            {
                Name = (string?)t["name"] ?? "", Instance = (bool?)t["instance"] ?? false,
                ValueMm = (double?)t["valueMm"], Formula = (string?)t["formula"],
            }).ToList();
            if (pars.Any(p => p.Name == "")) return Fail("parameters 每筆都要有 name。");

            var dims = ((r["dimensions"] as JArray) ?? new JArray()).Select(t => new DimSpec
            {
                Between = ((t["between"] as JArray) ?? new JArray()).Select(x => (string)x!).ToList(),
                Label = (string?)t["label"], Equal = (bool?)t["equal"] ?? false,
            }).ToList();
            foreach (var d in dims)
            {
                if (d.Between.Count < 2) return Fail("dimensions.between 至少兩個參考平面。");
                var miss = d.Between.FirstOrDefault(n => !planes.ContainsKey(n));
                if (miss != null) return Fail($"尺寸用到的參考平面「{miss}」沒有定義。");
                if (d.Between.Select(n => planes[n].IsX).Distinct().Count() > 1) return Fail($"尺寸 {string.Join("-", d.Between)} 混用了垂直與水平平面。");
                if (d.Label != null && d.Between.Count > 2) return Fail($"尺寸 {string.Join("-", d.Between)} 是多段尺寸，不能綁標籤；請拆成兩兩一段，或用 equal。");
                if (d.Label != null && pars.All(p => p.Name != d.Label)) return Fail($"尺寸標籤「{d.Label}」不在 parameters 裡。");
            }

            var profile = new List<(string x, string y)>();
            foreach (var v in (r["profile"] as JArray) ?? new JArray())
            {
                var a = v as JArray;
                if (a == null || a.Count != 2) return Fail("profile 每個頂點寫成 [垂直平面名, 水平平面名]。");
                string px = (string)a[0]!, py = (string)a[1]!;
                if (!planes.TryGetValue(px, out var sx) || !sx.IsX) return Fail($"頂點的垂直平面「{px}」沒有定義（要在 xPlanes）。");
                if (!planes.TryGetValue(py, out var sy) || sy.IsX) return Fail($"頂點的水平平面「{py}」沒有定義（要在 yPlanes）。");
                profile.Add((px, py));
            }
            if (source == null && profile.Count < 3) return Fail("新族需要 profile（至少 3 個頂點，首尾自動相接）。");
            int sloped = 0;
            for (int i = 0; i < profile.Count; i++)
            {
                var a = profile[i]; var b = profile[(i + 1) % profile.Count];
                if (a.x != b.x && a.y != b.y) sloped++;
                if (a.x == b.x && a.y == b.y) return Fail($"第 {i} 與第 {i + 1} 個頂點相同。");
            }

            var types = ((r["types"] as JArray) ?? new JArray()).Select(t => (
                name: (string?)t["name"] ?? "",
                values: ((t["values"] as JObject)?.Properties() ?? Enumerable.Empty<JProperty>()).ToDictionary(p => p.Name, p => (double)p.Value))).ToList();
            foreach (var t in types)
            {
                if (t.name == "") return Fail("types 每筆都要有 name。");
                var miss = t.values.Keys.FirstOrDefault(k => pars.All(p => p.Name != k));
                if (miss != null) return Fail($"類型「{t.name}」用到未定義的參數「{miss}」。");
            }

            bool existsInProject = new FilteredElementCollector(_doc).OfClass(typeof(Family)).Cast<Family>().Any(f => f.Name == name);
            var notes = new List<string>();
            if (sloped > 0) notes.Add($"有 {sloped} 條斜邊：斜邊不會上鎖，改參數時要靠端點相接跟著動，彎曲測試會檢查但不保證形狀正確");
            var plan = new
            {
                name, savePath, overwriteFile = File.Exists(savePath), source,
                planes = planes.Values.Select(p => new { p.Name, orientation = p.IsX ? "垂直" : "水平", atMm = p.Mm }),
                parameters = pars.Select(p => new { p.Name, p.Instance, p.ValueMm, p.Formula }),
                dimensions = dims.Select(d => new { between = d.Between, d.Label, d.Equal }),
                profileEdges = profile.Count, types = types.Select(t => t.name), flexTest = flex,
                load, replacesFamilyInProject = load && existsInProject, notes,
            };
            if (!apply) return Ok(new { applied = false, plan });

            // ── 建族 ─────────────────────────────────────────────
            Document? fdoc = null;
            var flexResult = new List<(string type, bool ok, List<string> errors)>();
            string? backup = null;
            try
            {
                if (source != null) fdoc = _doc.Application.OpenDocumentFile(source);
                else fdoc = _doc.Application.NewFamilyDocument(FindProfileTemplate((string?)r["template"]));
                if (!fdoc.IsFamilyDocument) throw new InvalidOperationException("source 不是族檔。");
                var view = new FilteredElementCollector(fdoc).OfClass(typeof(ViewPlan)).Cast<ViewPlan>().FirstOrDefault(v => !v.IsTemplate)
                           ?? throw new InvalidOperationException("族檔裡找不到平面視圖。");
                var fm = fdoc.FamilyManager;
                var made = new Dictionary<string, ReferencePlane>();

                var res = RunTx(fdoc, "MCP 族群參數化", () =>
                {
                    if (fm.CurrentType == null) fm.NewType(name);
                    double ext = (planes.Values.Select(p => Math.Abs(p.Mm)).DefaultIfEmpty(0).Max() + 500) / FT;

                    // 參考平面（名稱已存在就沿用）
                    var existing = new FilteredElementCollector(fdoc).OfClass(typeof(ReferencePlane)).Cast<ReferencePlane>().ToList();
                    foreach (var p in planes.Values)
                    {
                        var hit = existing.FirstOrDefault(e => e.Name == p.Name);
                        if (hit != null) { made[p.Name] = hit; continue; }
                        double c = p.Mm / FT;
                        var rp = p.IsX
                            ? fdoc.FamilyCreate.NewReferencePlane(new XYZ(c, -ext, 0), new XYZ(c, ext, 0), XYZ.BasisZ, view)
                            : fdoc.FamilyCreate.NewReferencePlane(new XYZ(-ext, c, 0), new XYZ(ext, c, 0), XYZ.BasisZ, view);
                        rp.Name = p.Name;
                        made[p.Name] = rp;
                    }

                    // 輪廓線，水平／垂直邊鎖到所在平面
                    for (int i = 0; i < profile.Count; i++)
                    {
                        var a = profile[i]; var b = profile[(i + 1) % profile.Count];
                        var pa = new XYZ(planes[a.x].Mm / FT, planes[a.y].Mm / FT, 0);
                        var pb = new XYZ(planes[b.x].Mm / FT, planes[b.y].Mm / FT, 0);
                        var dc = fdoc.FamilyCreate.NewDetailCurve(view, Line.CreateBound(pa, pb));
                        string? lockTo = a.x == b.x ? a.x : a.y == b.y ? a.y : null;
                        if (lockTo != null) fdoc.FamilyCreate.NewAlignment(view, made[lockTo].GetReference(), dc.GeometryCurve.Reference);
                    }

                    // 參數
                    var fps = new Dictionary<string, FamilyParameter>();
                    foreach (var p in pars)
                        fps[p.Name] = fm.get_Parameter(p.Name) ?? fm.AddParameter(p.Name, GroupTypeId.Constraints, SpecTypeId.Length, p.Instance);

                    // 尺寸與標籤：參數值先設成目前距離，綁標籤時幾何不會跳
                    double off = 0;
                    foreach (var d in dims)
                    {
                        var ra = new ReferenceArray();
                        foreach (var n in d.Between) ra.Append(made[n].GetReference());
                        var coords = d.Between.Select(n => planes[n].Mm / FT).ToList();
                        off += 300 / FT;
                        Line dl = planes[d.Between[0]].IsX
                            ? Line.CreateBound(new XYZ(coords.Min() - 1, -ext + off, 0), new XYZ(coords.Max() + 1, -ext + off, 0))
                            : Line.CreateBound(new XYZ(-ext + off, coords.Min() - 1, 0), new XYZ(-ext + off, coords.Max() + 1, 0));
                        var dim = fdoc.FamilyCreate.NewDimension(view, dl, ra);
                        if (d.Equal && d.Between.Count > 2) dim.AreSegmentsEqual = true;
                        if (d.Label != null)
                        {
                            var fp = fps[d.Label];
                            double dist = Math.Abs(coords[1] - coords[0]);
                            fm.Set(fp, dist);
                            dim.FamilyLabel = fp;
                        }
                    }

                    // 指定的值與公式
                    foreach (var p in pars)
                    {
                        if (p.ValueMm != null) fm.Set(fps[p.Name], p.ValueMm.Value / FT);
                        if (!string.IsNullOrWhiteSpace(p.Formula)) fm.SetFormula(fps[p.Name], p.Formula);
                    }

                    // 類型
                    foreach (var t in types)
                    {
                        var ft = fm.Types.Cast<FamilyType>().FirstOrDefault(x => x.Name == t.name);
                        if (ft != null) fm.CurrentType = ft; else fm.NewType(t.name);
                        foreach (var kv in t.values) fm.Set(fps[kv.Key], kv.Value / FT);
                    }
                });
                if (!res.committed) throw new InvalidOperationException("建立約束失敗：" + string.Join("；", res.errors));

                // 彎曲測試：逐一切換類型並重生，失敗的類型列出來
                if (flex)
                {
                    foreach (FamilyType ft in fm.Types)
                    {
                        if (string.IsNullOrWhiteSpace(ft.Name)) continue;
                        var tr = RunTx(fdoc, "MCP 彎曲測試 " + ft.Name, () => { fm.CurrentType = ft; fdoc.Regenerate(); });
                        flexResult.Add((ft.Name, tr.committed, tr.errors));
                    }
                    var bad = flexResult.Where(f => !f.ok).ToList();
                    if (bad.Count > 0)
                        throw new InvalidOperationException("彎曲測試失敗，族檔沒有存：" + string.Join("；", bad.Select(f => f.type + "：" + string.Join("、", f.errors))));
                }

                Directory.CreateDirectory(folder);
                if (File.Exists(savePath))
                {
                    backup = savePath + ".bak_" + DateTime.Now.ToString("yyyyMMddHHmmss");
                    File.Copy(savePath, backup);
                }
                if (source != null && string.Equals(Path.GetFullPath(source), Path.GetFullPath(savePath), StringComparison.OrdinalIgnoreCase))
                    fdoc.Save();
                else
                    fdoc.SaveAs(savePath, new SaveAsOptions { OverwriteExistingFile = true });
            }
            catch (Exception ex) { return Fail("族群參數化失敗、族檔與專案都沒有變更：" + ex.Message); }
            finally { try { fdoc?.Close(false); } catch { } }

            if (!load) return Ok(new { applied = true, savedTo = savePath, backup, loaded = false, flex = flexResult.Select(f => new { f.type, f.ok }), plan });

            long famId = 0; var typeNames = new List<string>();
            using (var tg = new TransactionGroup(_doc, "MCP: revit_family_constraints"))
            {
                tg.Start();
                var lr = RunTx(_doc, "MCP 載入參數化族", () =>
                {
                    Family? fam = null;
                    if (!_doc.LoadFamily(savePath, FamilyLoad.Overwrite, out fam) || fam == null)
                        fam = new FilteredElementCollector(_doc).OfClass(typeof(Family)).Cast<Family>().FirstOrDefault(f => f.Name == name);
                    if (fam != null)
                    {
                        famId = fam.Id.Value;
                        typeNames.AddRange(fam.GetFamilySymbolIds().Select(id => _doc.GetElement(id).Name));
                    }
                });
                if (!lr.committed) { tg.RollBack(); return Fail($"族檔已存到 {savePath}，但載入專案失敗、專案沒有變更：" + string.Join("；", lr.errors)); }
                tg.Assimilate();
            }
            return Ok(new { applied = true, savedTo = savePath, backup, loaded = true, familyId = famId, types = typeNames, flex = flexResult.Select(f => new { f.type, f.ok }), plan,
                            undo = "revit_undo 可復原載入；族檔本身的修改要用 backup 還原" });
        }

        private static string? ReadPlanes(JToken? arr, bool isX, Dictionary<string, PlaneSpec> into)
        {
            foreach (var t in (arr as JArray) ?? new JArray())
            {
                string n = (string?)t["name"] ?? "";
                if (n == "" || n == "origin") return "參考平面要有 name，且不能叫 origin。";
                if (into.ContainsKey(n)) return $"參考平面名稱「{n}」重複。";
                string from = (string?)t["from"] ?? "origin";
                double baseMm = 0;
                if (from != "origin")
                {
                    if (!into.TryGetValue(from, out var f)) return $"參考平面「{n}」的 from「{from}」要先定義。";
                    if (f.IsX != isX) return $"參考平面「{n}」的 from「{from}」方向不同。";
                    baseMm = f.Mm;
                }
                into[n] = new PlaneSpec { Name = n, IsX = isX, Mm = baseMm + ((double?)t["offsetMm"] ?? 0) };
            }
            return null;
        }

        private string FindProfileTemplate(string? tpl)
        {
            if (!string.IsNullOrWhiteSpace(tpl) && File.Exists(tpl)) return tpl!;
            var root = _doc.Application.FamilyTemplatePath;
            var names = new List<string>();
            if (!string.IsNullOrWhiteSpace(tpl)) names.Add(tpl!.EndsWith(".rft", StringComparison.OrdinalIgnoreCase) ? tpl! : tpl + ".rft");
            names.AddRange(new[] { "公制輪廓.rft", "Metric Profile.rft", "Profile.rft" });
            var dirs = new List<string>();
            if (Directory.Exists(root)) { dirs.Add(root); var par = Directory.GetParent(root)?.FullName; if (par != null) dirs.Add(par); }
            foreach (var n in names)
                foreach (var d in dirs)
                {
                    var hit = Directory.GetFiles(d, n, SearchOption.AllDirectories).FirstOrDefault();
                    if (hit != null) return hit;
                }
            throw new FileNotFoundException($"找不到族樣板（公制輪廓.rft／Metric Profile.rft），樣板資料夾：{root}。可用 template 指定完整路徑。");
        }
    }
}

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
    /// 出圖批次匯出（v1.9）：POST /sheets/export-set
    /// 依 Revit 圖紙集、圖紙類別參數或圖號挑圖紙，一次匯出 PDF 與 DWG，
    /// 資料夾與檔名照樣板產生，並在輸出資料夾寫 _匯出紀錄.csv。
    /// 預設 apply=false 只預檢；不改模型，所以不進 revit_undo。
    /// 樣板可用：{number} {name} {rev}（目前修訂）{date}／{yyyyMMdd}（今天）{content}（呼叫時給的內容）。
    /// </summary>
    public class SheetExportHandler
    {
        private readonly Document _doc;
        public SheetExportHandler(Document doc) => _doc = doc;

        private static string Ok(object data) => JsonConvert.SerializeObject(new { success = true, data, error = (string?)null });
        private static string Fail(string msg) => JsonConvert.SerializeObject(new { success = false, data = (object?)null, error = msg });
        private static JObject Parse(string body) => string.IsNullOrWhiteSpace(body) ? new JObject() : JObject.Parse(body);

        private static List<string> Strings(JToken? t) =>
            t == null ? new List<string>()
            : t.Type == JTokenType.Array ? t.Select(x => x.ToString()).Where(s => s != "").ToList()
            : new List<string> { t.ToString() };

        private static readonly char[] Bad = Path.GetInvalidFileNameChars();
        private static string Safe(string s) => new string(s.Select(c => Bad.Contains(c) ? '_' : c).ToArray()).Trim();

        private static string Fill(string tpl, ViewSheet? s, string content, string today)
        {
            var r = tpl.Replace("{yyyyMMdd}", today).Replace("{date}", today).Replace("{content}", content);
            if (s != null)
                r = r.Replace("{number}", s.SheetNumber).Replace("{name}", s.Name)
                     .Replace("{rev}", s.get_Parameter(BuiltInParameter.SHEET_CURRENT_REVISION)?.AsString() ?? "");
            return r;
        }

        // ── 挑圖紙 ───────────────────────────────────────────────
        private List<ViewSheet> Select(JObject sel, List<string> notes, out string? error)
        {
            error = null;
            var all = new FilteredElementCollector(_doc).OfClass(typeof(ViewSheet)).Cast<ViewSheet>()
                .Where(s => !s.IsPlaceholder).ToList();
            IEnumerable<ViewSheet> q = all;
            bool any = false;

            string? setName = (string?)sel["sheetSet"];
            if (!string.IsNullOrWhiteSpace(setName))
            {
                any = true;
                var vss = new FilteredElementCollector(_doc).OfClass(typeof(ViewSheetSet)).Cast<ViewSheetSet>()
                    .FirstOrDefault(v => v.Name == setName);
                if (vss == null)
                {
                    var names = new FilteredElementCollector(_doc).OfClass(typeof(ViewSheetSet)).Cast<ViewSheetSet>().Select(v => v.Name);
                    error = $"找不到圖紙集「{setName}」。專案裡有：{string.Join("、", names)}"; return new();
                }
                var ids = new HashSet<long>();
                foreach (View v in vss.Views) if (v is ViewSheet) ids.Add(v.Id.Value);
                q = q.Where(s => ids.Contains(s.Id.Value));
            }

            string catParam = (string?)sel["categoryParam"] ?? "圖紙類別";
            var cats = Strings(sel["category"]);
            if (cats.Count > 0)
            {
                any = true;
                if (all.Count > 0 && all[0].LookupParameter(catParam) == null)
                    notes.Add($"圖紙上找不到參數「{catParam}」，category 篩選會選不到任何圖紙");
                q = q.Where(s => cats.Contains(s.LookupParameter(catParam)?.AsString() ?? ""));
            }

            var nums = Strings(sel["numbers"]);
            if (nums.Count > 0)
            {
                any = true;
                var have = new HashSet<string>(all.Select(s => s.SheetNumber));
                foreach (var n in nums.Where(n => !have.Contains(n))) notes.Add($"{n}：找不到圖紙");
                q = q.Where(s => nums.Contains(s.SheetNumber));
            }
            if (!any) { error = "select 至少要給 sheetSet、category 或 numbers 其中一個。"; return new(); }

            if (sel["exclude"] is JObject ex)
            {
                var exCats = Strings(ex["category"]); var exNums = Strings(ex["numbers"]);
                q = q.Where(s => !exNums.Contains(s.SheetNumber) && !exCats.Contains(s.LookupParameter(catParam)?.AsString() ?? ""));
            }
            if ((bool?)sel["inSheetListOnly"] ?? false)
                q = q.Where(s => (s.get_Parameter(BuiltInParameter.SHEET_SCHEDULED)?.AsInteger() ?? 1) == 1);

            return q.OrderBy(s => s.SheetNumber).ToList();
        }

        private static PDFExportOptions PdfOptions(JObject p)
        {
            var o = new PDFExportOptions { Combine = true, StopOnError = false };
            switch ((string?)p["color"] ?? "color")
            {
                case "gray": o.ColorDepth = ColorDepthType.GrayScale; break;
                case "bw": o.ColorDepth = ColorDepthType.BlackLine; break;
                default: o.ColorDepth = ColorDepthType.Color; break;
            }
            switch ((string?)p["rasterQuality"] ?? "high")
            {
                case "low": o.RasterQuality = RasterQualityType.Low; break;
                case "medium": o.RasterQuality = RasterQualityType.Medium; break;
                case "presentation": o.RasterQuality = RasterQualityType.Presentation; break;
                default: o.RasterQuality = RasterQualityType.High; break;
            }
            o.HideCropBoundaries = (bool?)p["hideCropBoundaries"] ?? true;
            o.HideReferencePlane = (bool?)p["hideReferencePlane"] ?? true;
            o.HideScopeBoxes = (bool?)p["hideScopeBoxes"] ?? true;
            o.HideUnreferencedViewTags = (bool?)p["hideUnreferencedViewTags"] ?? false;
            o.MaskCoincidentLines = (bool?)p["maskCoincidentLines"] ?? false;
            return o;
        }

        // ── POST /sheets/export-set ──────────────────────────────
        // { select:{sheetSet?, category?, categoryParam?, numbers?, exclude?:{category?,numbers?}, inSheetListOnly?},
        //   formats:["pdf","dwg"], root, folderName?:"{yyyyMMdd}_{content}", content?, fileName?:"{number}_{name}",
        //   pdf?:{combine?, combinedName?, color?, rasterQuality?, hide*?}, dwg?:{setupName?, mergedViews?:true},
        //   overwrite?:false, apply }
        public string ExportSet(string body)
        {
            var r = Parse(body);
            bool apply = (bool?)r["apply"] ?? false;
            bool overwrite = (bool?)r["overwrite"] ?? false;
            var formats = Strings(r["formats"]).Select(f => f.ToLowerInvariant()).Distinct().ToList();
            if (formats.Count == 0) formats.Add("pdf");
            if (formats.Any(f => f != "pdf" && f != "dwg")) return Fail("formats 只能是 pdf、dwg。");
            string root = (string?)r["root"] ?? "";
            if (root == "") return Fail("需要 root（輸出根目錄）。");

            var notes = new List<string>();
            var sheets = Select(r["select"] as JObject ?? new JObject(), notes, out var selErr);
            if (selErr != null) return Fail(selErr);
            if (sheets.Count == 0) return Fail("沒有符合條件的圖紙。" + string.Join("；", notes));

            string today = DateTime.Now.ToString("yyyyMMdd");
            string content = (string?)r["content"] ?? "";
            string folderTpl = (string?)r["folderName"] ?? "{yyyyMMdd}_{content}";
            if (folderTpl.Contains("{content}") && content == "") return Fail("folderName 用到 {content}，請給 content（例如「都審平面」）。");
            string folder = Path.Combine(root, Safe(Fill(folderTpl, null, content, today)));
            string fileTpl = (string?)r["fileName"] ?? "{number}_{name}";

            var pdfCfg = r["pdf"] as JObject ?? new JObject();
            var dwgCfg = r["dwg"] as JObject ?? new JObject();
            bool combine = formats.Contains("pdf") && ((bool?)pdfCfg["combine"] ?? false);
            string combinedName = Safe(Fill((string?)pdfCfg["combinedName"] ?? "{yyyyMMdd}_{content}", null, content, today));

            var setups = BaseExportOptions.GetPredefinedSetupNames(_doc).ToList();
            string? setup = (string?)dwgCfg["setupName"];
            if (formats.Contains("dwg") && setup != null && !setups.Contains(setup))
                return Fail($"找不到 DWG 匯出設定「{setup}」。可用：{string.Join("、", setups)}");
            if (formats.Contains("dwg") && setup == null)
                notes.Add("沒指定 DWG 匯出設定，會用 Revit 預設值；建議用專案裡設好圖層、線型與原點的匯出設定");

            // 每張每格式一筆
            var jobs = new List<Job>();
            var dupNames = new HashSet<string>();
            foreach (var s in sheets)
            {
                string baseName = Safe(Fill(fileTpl, s, content, today));
                if (baseName == "") baseName = Safe(s.SheetNumber);
                if (!dupNames.Add(baseName)) notes.Add($"{s.SheetNumber}：檔名「{baseName}」和另一張重複，會被覆蓋，請改 fileName 樣板");
                foreach (var f in formats)
                {
                    if (f == "pdf" && combine) continue;
                    var path = Path.Combine(folder, baseName + "." + f);
                    jobs.Add(new Job { Sheet = s, Format = f, BaseName = baseName, Path = path,
                                       Skip = File.Exists(path) && !overwrite ? "檔案已存在（overwrite=false）" : null });
                }
            }
            string? combinedPath = combine ? Path.Combine(folder, combinedName + ".pdf") : null;
            bool combinedSkip = combinedPath != null && File.Exists(combinedPath) && !overwrite;

            if (!apply)
                return Ok(new
                {
                    applied = false, folder, folderExists = Directory.Exists(folder), formats,
                    sheetCount = sheets.Count,
                    files = jobs.Select(j => new { sheet = j.Sheet.SheetNumber, name = j.Sheet.Name, format = j.Format, file = System.IO.Path.GetFileName(j.Path), skip = j.Skip }),
                    combinedPdf = combinedPath == null ? null : new { file = System.IO.Path.GetFileName(combinedPath), skip = combinedSkip ? "檔案已存在（overwrite=false）" : null },
                    dwgSetup = setup ?? "（Revit 預設）", availableDwgSetups = setups, notes,
                });

            Directory.CreateDirectory(folder);
            var log = new List<string[]>();
            void Log(ViewSheet? s, string fmt, string file, bool ok, string why) =>
                log.Add(new[] { s?.SheetNumber ?? "(合併)", s?.Name ?? "", file, fmt, ok ? "成功" : "失敗", why, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") });

            // PDF
            if (formats.Contains("pdf"))
            {
                if (combine)
                {
                    if (combinedSkip) Log(null, "pdf", System.IO.Path.GetFileName(combinedPath!), false, "檔案已存在（overwrite=false）");
                    else
                    {
                        try
                        {
                            if (File.Exists(combinedPath!)) File.Delete(combinedPath!);
                            var o = PdfOptions(pdfCfg); o.FileName = combinedName;
                            bool ok = _doc.Export(folder, sheets.Select(s => s.Id).ToList(), o);
                            Log(null, "pdf", combinedName + ".pdf", ok && File.Exists(combinedPath!), ok ? "" : "Export 回傳 false");
                        }
                        catch (Exception ex) { Log(null, "pdf", combinedName + ".pdf", false, ex.Message); }
                    }
                }
                foreach (var j in jobs.Where(j => j.Format == "pdf"))
                {
                    if (j.Skip != null) { Log(j.Sheet, "pdf", System.IO.Path.GetFileName(j.Path), false, j.Skip); continue; }
                    try
                    {
                        if (File.Exists(j.Path)) File.Delete(j.Path);
                        var o = PdfOptions(pdfCfg); o.FileName = j.BaseName;
                        bool ok = _doc.Export(folder, new List<ElementId> { j.Sheet.Id }, o);
                        Log(j.Sheet, "pdf", System.IO.Path.GetFileName(j.Path), ok && File.Exists(j.Path), ok ? "" : "Export 回傳 false");
                    }
                    catch (Exception ex) { Log(j.Sheet, "pdf", System.IO.Path.GetFileName(j.Path), false, ex.Message); }
                }
            }

            // DWG：逐張匯出；Revit 實際產生的檔名若和樣板不同，改名成樣板檔名
            if (formats.Contains("dwg"))
            {
                foreach (var j in jobs.Where(j => j.Format == "dwg"))
                {
                    if (j.Skip != null) { Log(j.Sheet, "dwg", System.IO.Path.GetFileName(j.Path), false, j.Skip); continue; }
                    try
                    {
                        if (File.Exists(j.Path)) File.Delete(j.Path);
                        var opt = setup != null ? DWGExportOptions.GetPredefinedOptions(_doc, setup) : new DWGExportOptions();
                        opt.MergedViews = (bool?)dwgCfg["mergedViews"] ?? true;
                        var before = new HashSet<string>(Directory.GetFiles(folder, "*.dwg"), StringComparer.OrdinalIgnoreCase);
                        bool ok = _doc.Export(folder, j.BaseName, new List<ElementId> { j.Sheet.Id }, opt);
                        var made = Directory.GetFiles(folder, "*.dwg").Where(f => !before.Contains(f)).ToList();
                        string why = ok ? "" : "Export 回傳 false";
                        if (ok && !File.Exists(j.Path) && made.Count == 1) { File.Move(made[0], j.Path); why = $"Revit 產生的檔名是 {System.IO.Path.GetFileName(made[0])}，已改名"; }
                        else if (ok && !File.Exists(j.Path) && made.Count > 1) why = $"Revit 產生了 {made.Count} 個檔（可能是 mergedViews=false 的外部參考）：{string.Join("、", made.Select(System.IO.Path.GetFileName))}";
                        Log(j.Sheet, "dwg", System.IO.Path.GetFileName(j.Path), ok && File.Exists(j.Path), why);
                    }
                    catch (Exception ex) { Log(j.Sheet, "dwg", System.IO.Path.GetFileName(j.Path), false, ex.Message); }
                }
            }

            // 匯出紀錄（UTF-8 BOM，Excel 直接開中文不亂碼；同一資料夾累加）
            string logPath = Path.Combine(folder, "_匯出紀錄.csv");
            try
            {
                var sb = new StringBuilder();
                if (!File.Exists(logPath)) sb.AppendLine("圖號,圖名,檔名,格式,結果,說明,時間");
                foreach (var row in log) sb.AppendLine(string.Join(",", row.Select(c => "\"" + c.Replace("\"", "\"\"") + "\"")));
                File.AppendAllText(logPath, sb.ToString(), new UTF8Encoding(true));
            }
            catch (Exception ex) { notes.Add("寫匯出紀錄失敗：" + ex.Message); }

            int okCount = log.Count(l => l[4] == "成功");
            return Ok(new
            {
                applied = true, folder, exported = okCount, failed = log.Count - okCount,
                files = log.Select(l => new { sheet = l[0], file = l[2], format = l[3], ok = l[4] == "成功", note = l[5] }),
                log = logPath, notes,
            });
        }

        private class Job
        {
            public ViewSheet Sheet = null!;
            public string Format = "", BaseName = "", Path = "";
            public string? Skip;
        }
    }
}

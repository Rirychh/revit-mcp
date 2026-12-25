using Autodesk.Revit.DB;
using Autodesk.Revit.UI;
using static RevitMcpAddin.Handlers.PortUtil;

namespace RevitMcpAddin.Handlers
{
    /// <summary>
    /// POST /annotations/draw-order {document, viewId, elementIds, action, apply}
    /// 調整詳圖元件／填滿區域／遮罩區域／詳圖線等的繪製順序（排列 → 移到最上層／最下層／上移一層／下移一層）。
    /// action：bringToFront｜sendToBack｜bringForward｜sendBackward。
    /// apply=false：在會回滾的交易裡實際做一次，回報前後順序（fromTop：0＝最上層），模型不變。
    /// 前後順序需要 Revit 2024 以上（GetDrawOrderForDetails）；較舊版本照樣能調整，只是不回報位置。
    /// </summary>
    public class DetailDrawOrderHandler
    {
        private readonly UIApplication _uiApp;
        public DetailDrawOrderHandler(UIApplication uiApp) => _uiApp = uiApp;

        private static readonly string[] Actions = { "bringtofront", "sendtoback", "bringforward", "sendbackward" };

        public string DrawOrder(string body)
        {
            try { return Core(body); }
            catch (Exception ex) { return Fail("調整繪製順序失敗，模型沒有變更：" + ex.Message.Split('\n')[0]); }
        }

        private string Core(string body)
        {
            var r = Body(body);
            bool apply = (bool?)r["apply"] ?? false;
            string action = ((string?)r["action"] ?? "").Trim();
            string act = action.ToLowerInvariant();
            if (!Actions.Contains(act)) return Fail("action 要是 bringToFront、sendToBack、bringForward 或 sendBackward。");
            var doc = FilledRegionBoundaryHandler.ResolveDoc(_uiApp, (string?)r["document"]);
            long vid = (long?)r["viewId"] ?? 0;
            if (Get(doc, vid) is not View view || view.IsTemplate) return Fail($"找不到視圖 {vid}（不能是視圖樣板）。");

            var ids = Ids(r["elementIds"]);
            if (ids.Count == 0) return Fail("需要 elementIds。");
            var ok = new List<ElementId>(); var skipped = new List<object>();
            foreach (var i in ids.Distinct())
            {
                var el = Get(doc, i);
                if (el == null) { skipped.Add(new { id = i, reason = "找不到元件" }); continue; }
                bool isDetail = false;
                try { isDetail = DetailElementOrderUtils.IsDetailElement(doc, view, el.Id); } catch { }
                if (!isDetail) { skipped.Add(new { id = i, reason = "不是這個視圖裡、參與繪製順序的詳圖元件（或在視圖裡看不到）", category = el.Category?.Name }); continue; }
                ok.Add(el.Id);
            }
            if (ok.Count == 0) return Fail("沒有可調整的元件：" + Newtonsoft.Json.JsonConvert.SerializeObject(skipped));

            var before = Positions(doc, view, ok);
            var col = new Collect();
            using var t = new Transaction(doc, "MCP 調整繪製順序");
            var fo = t.GetFailureHandlingOptions();
            fo.SetFailuresPreprocessor(col); fo.SetClearAfterRollback(true); fo.SetForcedModalHandling(false);
            t.SetFailureHandlingOptions(fo);
            try
            {
                t.Start();
                switch (act)
                {
                    case "bringtofront": DetailElementOrderUtils.BringToFront(doc, view, ok); break;
                    case "sendtoback": DetailElementOrderUtils.SendToBack(doc, view, ok); break;
                    case "bringforward": DetailElementOrderUtils.BringForward(doc, view, ok); break;
                    case "sendbackward": DetailElementOrderUtils.SendBackward(doc, view, ok); break;
                }
                doc.Regenerate();
                var after = Positions(doc, view, ok);
                if (!apply)
                {
                    t.RollBack();
                    return Ok(new { preflight = true, document = doc.Title, view = view.Name, action, count = ok.Count, before, after, skipped });
                }
                var st = t.Commit();
                if (st != TransactionStatus.Committed || col.Errors.Count > 0)
                    return Fail("交易未提交（" + st + "），模型沒有變更：" + string.Join("；", col.Errors));
                return Ok(new { applied = true, document = doc.Title, view = view.Name, action, count = ok.Count, elementIds = ok.Select(i => i.Value).ToList(), before, after, skipped });
            }
            catch (Exception ex)
            {
                if (t.GetStatus() == TransactionStatus.Started) t.RollBack();
                return Fail("調整繪製順序失敗，模型沒有變更：" + ex.Message.Split('\n')[0]);
            }
        }

        /// <summary>每個元件在視圖詳圖繪製順序中的位置：fromTop 0＝最上層；of＝視圖內參與排序的詳圖元件總數。</summary>
        private static object Positions(Document doc, View view, List<ElementId> ids)
        {
#if REVIT2024_OR_GREATER
            try
            {
                var all = new FilteredElementCollector(doc, view.Id).WhereElementIsNotElementType().ToElementIds()
                    .Where(id => { try { return DetailElementOrderUtils.IsDetailElement(doc, view, id); } catch { return false; } }).ToHashSet();
                foreach (var i in ids) all.Add(i);
                var order = DetailElementOrderUtils.GetDrawOrderForDetails(view, all).ToList(); // 由下到上
                int n = order.Count;
                return ids.Select(i => { int at = order.IndexOf(i); return (object)new { id = i.Value, fromTop = at < 0 ? (int?)null : n - 1 - at, of = n }; }).ToList();
            }
            catch (Exception ex) { return "讀不到繪製順序：" + ex.Message.Split('\n')[0]; }
#else
            return "Revit 2024 以前無法讀取繪製順序位置";
#endif
        }

        private class Collect : IFailuresPreprocessor
        {
            public List<string> Errors = new();
            public FailureProcessingResult PreprocessFailures(FailuresAccessor fa)
            {
                foreach (var f in fa.GetFailureMessages())
                {
                    if (f.GetSeverity() == FailureSeverity.Warning) fa.DeleteWarning(f);
                    else Errors.Add(f.GetDescriptionText());
                }
                return Errors.Count > 0 ? FailureProcessingResult.ProceedWithRollBack : FailureProcessingResult.Continue;
            }
        }
    }
}

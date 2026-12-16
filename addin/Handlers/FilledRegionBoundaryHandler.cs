using System.Collections.Specialized;
using Autodesk.Revit.DB;
using Autodesk.Revit.UI;
using Newtonsoft.Json.Linq;
using static RevitMcpAddin.Handlers.PortUtil;

namespace RevitMcpAddin.Handlers
{
    /// <summary>
    /// 填滿區域／遮罩區域（FilledRegion）的邊界：
    ///   GET  /filled-regions/boundary?ids=1,2&amp;viewId=&amp;maxSegMm=&amp;document=   讀邊界（唯讀）
    ///   POST /filled-regions/edit-boundary                                       改邊界
    /// 改邊界有兩種做法：
    ///   sketch   — 用 SketchEditScope 編輯它的草圖，元件 id、參數、繪製順序都不變（Revit 不一定允許）。
    ///   recreate — 同一交易內用新邊界建一個新的（同類型、同視圖），複製線型、工作集、可寫參數、
    ///              視圖覆寫、隱藏、釘選、繪製順序，再刪掉舊的；元件 id 會變，回報 newElementId。
    ///   auto（預設）— 草圖可編輯就用 sketch，失敗（已取消、模型不變）或不支援就改用 recreate。
    /// 座標：mm、內部座標，只支援視圖方向為 Z 的視圖（平面、天花、製圖、詳圖平面…）。
    /// 頂點格式與 revit_edit_floor_boundary 相同：[x,y] 到下一點直線；[x,y,mx,my] 到下一點畫弧線、通過 (mx,my)。
    /// </summary>
    public class FilledRegionBoundaryHandler
    {
        private readonly UIApplication _uiApp;
        public FilledRegionBoundaryHandler(UIApplication uiApp) => _uiApp = uiApp;
        private const double MM = 304.8;

        private Document Resolve(string? key) => ResolveDoc(_uiApp, key);

        /// <summary>依檔名或路徑關鍵字找開啟中的專案文件；省略＝作用中文件。</summary>
        internal static Document ResolveDoc(UIApplication _uiApp, string? key)
        {
            var docs = _uiApp.Application.Documents.Cast<Document>().Where(d => !d.IsLinked && !d.IsFamilyDocument).ToList();
            if (string.IsNullOrWhiteSpace(key))
                return _uiApp.ActiveUIDocument?.Document ?? throw new InvalidOperationException("No active Revit document.");
            var hit = docs.FirstOrDefault(d => string.Equals(d.Title, key, StringComparison.OrdinalIgnoreCase))
                   ?? docs.FirstOrDefault(d => (d.Title ?? "").IndexOf(key!, StringComparison.OrdinalIgnoreCase) >= 0)
                   ?? docs.FirstOrDefault(d => (d.PathName ?? "").IndexOf(key!, StringComparison.OrdinalIgnoreCase) >= 0);
            return hit ?? throw new ArgumentException($"找不到開啟中的文件：{key}（開啟中：{string.Join(", ", docs.Select(d => d.Title))}）");
        }

        // ── 讀邊界 ───────────────────────────────────────────────
        public string List(NameValueCollection qs)
        {
            try
            {
                var doc = Resolve(qs["document"]);
                double maxSeg = double.TryParse(qs["maxSegMm"], out var m) && m > 10 ? m : 2000;
                var ids = (qs["ids"] ?? "").Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries)
                    .Select(s => long.TryParse(s.Trim(), out var v) ? v : -1).Where(v => v > 0).ToList();
                long viewId = long.TryParse(qs["viewId"], out var vv) ? vv : 0;
                if (ids.Count == 0 && viewId <= 0) return Fail("需要 ids 或 viewId。");

                var regions = new List<FilledRegion>(); var missing = new List<long>();
                if (ids.Count > 0)
                    foreach (var i in ids) { if (Get(doc, i) is FilledRegion fr) regions.Add(fr); else missing.Add(i); }
                else
                {
                    if (Get(doc, viewId) is not View v) return Fail($"找不到視圖 {viewId}。");
                    regions = new FilteredElementCollector(doc).OfClass(typeof(FilledRegion)).Cast<FilledRegion>()
                        .Where(f => f.OwnerViewId == v.Id).ToList();
                }
                if (viewId > 0 && ids.Count > 0) regions = regions.Where(f => f.OwnerViewId.Value == viewId).ToList();
                var rows = regions.Take(300).Select(f => Describe(doc, f, maxSeg, true)).ToList();
                return Ok(new { document = doc.Title, count = rows.Count, total = regions.Count, regions = rows, missing });
            }
            catch (Exception ex) { return Fail("讀取填滿區域邊界失敗：" + ex.Message.Split('\n')[0]); }
        }

        private object Describe(Document doc, FilledRegion f, double maxSegMm, bool withCurves)
        {
            var view = doc.GetElement(f.OwnerViewId) as View;
            bool horizontal = view != null && IsHorizontal(view);
            var loops = f.GetBoundaries().Select(cl => cl.ToList()).ToList();
            var roles = Roles(loops);
            var styles = SketchCurves(doc, f).GroupBy(c => c.LineStyle?.Name ?? "?").Select(g => new { lineStyle = g.Key, curves = g.Count() }).ToList();
            var outLoops = loops.Select((l, i) =>
            {
                var kinds = l.GroupBy(c => c is Line ? "Line" : c is Arc ? "Arc" : c.GetType().Name).ToDictionary(g => g.Key, g => g.Count());
                return new
                {
                    index = i,
                    role = roles[i] ? "hole" : "outer",
                    areaM2 = Math.Round(LoopCurves.AreaM2(l), 2),
                    curveCount = l.Count,
                    curveKinds = kinds,
                    // 可直接當 revit_edit_filled_region_boundary 的 loops 用（非直線／弧線的曲線已細分成直線）
                    vertices = horizontal ? Vertices(l) : null,
                    points = Tess(l, maxSegMm, horizontal),
                    curves = withCurves && l.Count <= 400 ? l.Select(c => (object)new
                    {
                        kind = c is Line ? "Line" : c is Arc ? "Arc" : c.GetType().Name,
                        start = P(c.GetEndPoint(0), horizontal),
                        end = P(c.GetEndPoint(1), horizontal),
                        mid = c is Arc ? P(c.Evaluate(0.5, true), horizontal) : null,
                        radiusMm = c is Arc a ? Math.Round(a.Radius * MM, 1) : (double?)null,
                        lengthMm = Math.Round(c.Length * MM, 1),
                    }).ToList() : null,
                };
            }).ToList();
            double net = loops.Select((l, i) => roles[i] ? -LoopCurves.AreaM2(l) : LoopCurves.AreaM2(l)).Sum();
            var sk = SketchOf(doc, f);
            bool? sketchEditable = null;
            if (sk != null) { try { using var probe = new SketchEditScope(doc, "probe"); sketchEditable = probe.IsSketchEditingSupported(sk.Id); } catch { sketchEditable = false; } }
            return new
            {
                id = f.Id.Value,
                type = doc.GetElement(f.GetTypeId())?.Name,
                typeId = f.GetTypeId().Value,
                isMasking = f.IsMasking,
                viewId = f.OwnerViewId.Value,
                viewName = view?.Name,
                viewType = view?.ViewType.ToString(),
                coordinates = horizontal ? "internal [x,y] mm" : "internal [x,y,z] mm（視圖不是水平的，不能用 edit 工具）",
                netAreaM2 = Math.Round(net, 2),
                bboxMm = BBox(loops, horizontal),
                lineStyles = styles,
                workset = doc.IsWorkshared ? doc.GetWorksetTable().GetWorkset(f.WorksetId)?.Name : null,
                pinned = f.Pinned,
                inGroup = f.GroupId != ElementId.InvalidElementId,
                sketchId = sk?.Id.Value,
                sketchEditable,
                loops = outLoops,
            };
        }

        // ── 改邊界 ───────────────────────────────────────────────
        // {document, elementId, loops?:[[vtx]], replaceLoops?:[{index, loop}], strategy:"auto"|"sketch"|"recreate", minSegmentMm=2, apply}
        public string Edit(string body)
        {
            try { return EditCore(body); }
            catch (Exception ex) { return Fail("編輯填滿區域邊界失敗，模型沒有變更：" + ex.Message.Split('\n')[0]); }
        }

        private string EditCore(string body)
        {
            var r = Body(body);
            bool apply = (bool?)r["apply"] ?? false;
            string strategy = ((string?)r["strategy"] ?? "auto").Trim().ToLowerInvariant();
            if (strategy is not ("auto" or "sketch" or "recreate")) return Fail("strategy 只能是 auto、sketch 或 recreate。");
            var doc = Resolve((string?)r["document"]);
            long eid = (long?)r["elementId"] ?? 0;
            if (Get(doc, eid) is not FilledRegion fr) return Fail($"找不到填滿區域 {eid}（要是填滿區域或遮罩區域）。");
            if (doc.GetElement(fr.OwnerViewId) is not View view) return Fail("這個填滿區域不屬於任何視圖（族群內的模型填滿區域不支援）。");
            if (!IsHorizontal(view)) return Fail($"視圖「{view.Name}」不是水平視圖（視圖方向不是 Z），目前只支援平面類視圖。");

            var oldLoops = fr.GetBoundaries().Select(cl => cl.ToList()).ToList();
            if (oldLoops.Count == 0) return Fail("讀不到這個填滿區域的邊界。");
            double z = oldLoops[0][0].GetEndPoint(0).Z;
            double minSeg = ((double?)r["minSegmentMm"] ?? 2.0) / MM;

            // 新迴圈：loops 整組取代；replaceLoops 只換指定 index，其餘保留原曲線（弧線不會被打斷）
            List<List<Curve>> newLoops;
            var replaced = new List<int>();
            try
            {
                if (r["replaceLoops"] is JArray rl && rl.Count > 0)
                {
                    newLoops = oldLoops.Select(l => l.Select(c => c.Clone()).ToList()).ToList();
                    foreach (var it in rl)
                    {
                        int idx = (int?)it["index"] ?? -1;
                        if (idx < 0 || idx >= oldLoops.Count) return Fail($"replaceLoops 的 index {idx} 不存在（共 {oldLoops.Count} 個迴圈，見 revit_get_filled_region_boundaries）。");
                        newLoops[idx] = LoopCurves.Build(it["loop"], z, minSeg);
                        replaced.Add(idx);
                    }
                }
                else if (r["loops"] is JArray la && la.Count > 0)
                    newLoops = la.Select(t => LoopCurves.Build(t, z, minSeg)).ToList();
                else return Fail("需要 loops（全部迴圈）或 replaceLoops（只換指定迴圈）。");
            }
            catch (Exception ex) { return Fail(ex.Message); }

            var oldRoles = Roles(oldLoops); var newRoles = Roles(newLoops);
            double Net(List<List<Curve>> ls, bool[] roles) => ls.Select((l, i) => roles[i] ? -LoopCurves.AreaM2(l) : LoopCurves.AreaM2(l)).Sum();

            var sk = SketchOf(doc, fr);
            bool sketchOk = false;
            if (sk != null) { try { using var probe = new SketchEditScope(doc, "probe"); sketchOk = probe.IsSketchEditingSupported(sk.Id); } catch { } }
            if (strategy == "sketch" && !sketchOk) return Fail("Revit 不允許用 API 編輯這個填滿區域的草圖（找不到草圖或 IsSketchEditingSupported=false）；改用 strategy=recreate（元件 id 會變）。");
            string planned = strategy == "recreate" || !sketchOk ? "recreate" : "sketch";

            // 重建會失去的東西：參照這個元件的尺寸、標籤等（草圖本身與草圖線除外）
            var sketchParts = new HashSet<long>();
            if (sk != null) { sketchParts.Add(sk.Id.Value); foreach (var id in sk.GetAllElements()) sketchParts.Add(id.Value); try { sketchParts.Add(sk.SketchPlane.Id.Value); } catch { } }
            var dependents = fr.GetDependentElements(null).Where(id => id != fr.Id && !sketchParts.Contains(id.Value))
                .Select(id => doc.GetElement(id)).Where(e => e != null && e is not ElementType && e is not SketchPlane)
                .Select(e => new { id = e!.Id.Value, kind = e.Category?.Name ?? e.GetType().Name }).Take(50).ToList();

            // 工作共用：借不到就不做
            var blocked = new List<object>();
            var want = new List<ElementId> { fr.Id };
            if (sk != null) { want.Add(sk.Id); want.AddRange(sk.GetAllElements()); }
            if (doc.IsWorkshared)
                foreach (var id in want)
                {
                    var st = WorksharingUtils.GetCheckoutStatus(doc, id, out string owner);
                    var upd = WorksharingUtils.GetModelUpdatesStatus(doc, id);
                    if (st == CheckoutStatus.OwnedByOtherUser || upd == ModelUpdatesStatus.UpdatedInCentral || upd == ModelUpdatesStatus.DeletedInCentral)
                        blocked.Add(new { id = id.Value, element = doc.GetElement(id)?.GetType().Name, checkout = st.ToString(), owner, modelUpdates = upd.ToString() });
                }

            var plan = new
            {
                document = doc.Title,
                elementId = eid,
                view = view.Name,
                type = doc.GetElement(fr.GetTypeId())?.Name,
                isMasking = fr.IsMasking,
                strategy = planned,
                keepsElementId = planned == "sketch",
                fallbackToRecreate = strategy == "auto" && planned == "sketch",
                before = new { loops = oldLoops.Count, holes = oldRoles.Count(h => h), netAreaM2 = Math.Round(Net(oldLoops, oldRoles), 2), bboxMm = BBox(oldLoops, true) },
                after = new { loops = newLoops.Count, holes = newRoles.Count(h => h), netAreaM2 = Math.Round(Net(newLoops, newRoles), 2), bboxMm = BBox(newLoops, true) },
                replacedLoops = replaced,
                lostOnRecreate = planned == "recreate" || strategy == "auto" ? dependents : null,
                inGroup = fr.GroupId != ElementId.InvalidElementId,
            };

            // 預檢：在會回滾的交易裡實際建一次新邊界，讓 Revit 驗證（自相交、不封閉等），模型不變
            var trial = TrialCreate(doc, fr, view, newLoops);
            if (!apply) return Ok(new { preflight = true, plan, validatedByRevit = trial.ok, revitError = trial.error, blocked });
            if (!trial.ok) return Fail("新邊界 Revit 不接受，未執行：" + trial.error);
            if (blocked.Count > 0) return Fail("填滿區域或草圖線無法編輯（被他人借用或中央檔有較新版本），沒有變更：" + Newtonsoft.Json.JsonConvert.SerializeObject(blocked.Take(20)));
            if (doc.IsWorkshared) { try { WorksharingUtils.CheckoutElements(doc, want); } catch { } }

            string? sketchError = null;
            if (planned == "sketch")
            {
                var sres = EditSketch(doc, fr, sk!, view, newLoops);
                if (sres.ok)
                {
                    var after = fr.GetBoundaries().Select(cl => cl.ToList()).ToList();
                    var ar = Roles(after);
                    return Ok(new { applied = true, strategy = "sketch", elementId = eid, keptElementId = true, plan,
                                    result = new { loops = after.Count, netAreaM2 = Math.Round(Net(after, ar), 2), bboxMm = BBox(after, true) }, notes = sres.notes });
                }
                sketchError = sres.error;
                if (strategy == "sketch") return Fail("草圖編輯失敗，已取消、模型沒有變更：" + sketchError);
            }
            if (fr.GroupId != ElementId.InvalidElementId) return Fail("這個填滿區域在群組內，不能用重建方式修改（先解散群組或在群組編輯中處理）。" + (sketchError != null ? "草圖編輯失敗原因：" + sketchError : ""));

            var rres = Recreate(doc, fr, view, newLoops);
            if (!rres.ok) return Fail("重建填滿區域失敗，已整批回滾、模型沒有變更：" + rres.error + (sketchError != null ? "（先前草圖編輯也失敗：" + sketchError + "）" : ""));
            var nfr = (FilledRegion)doc.GetElement(ElementIdCompat.NewId(rres.newId));
            var nl = nfr.GetBoundaries().Select(cl => cl.ToList()).ToList(); var nr = Roles(nl);
            return Ok(new
            {
                applied = true, strategy = "recreate", keptElementId = false,
                oldElementId = eid, newElementId = rres.newId, deletedIds = new[] { eid },
                plan, sketchError,
                result = new { loops = nl.Count, netAreaM2 = Math.Round(Net(nl, nr), 2), bboxMm = BBox(nl, true) },
                copied = rres.copied, notes = rres.notes,
            });
        }

        // ── 草圖編輯（保留 id）──────────────────────────────────
        private (bool ok, string? error, List<string> notes) EditSketch(Document doc, FilledRegion fr, Sketch sk, View view, List<List<Curve>> newLoops)
        {
            var notes = new List<string>();
            var ses = new SketchEditScope(doc, "MCP 編輯填滿區域邊界");
            try
            {
                ses.Start(sk.Id);
                var pre = new Collect();
                using (var t = new Transaction(doc, "MCP 填滿區域草圖線"))
                {
                    Attach(t, pre);
                    t.Start();
                    var olds = sk.GetAllElements().Select(id => doc.GetElement(id)).OfType<CurveElement>().ToList();
                    var tmpl = olds.FirstOrDefault();
                    var style = olds.GroupBy(c => c.LineStyle?.Id.Value ?? -1).OrderByDescending(g => g.Count()).FirstOrDefault()?.First().LineStyle;
                    if (olds.Select(o => o.LineStyle?.Id.Value ?? -1).Distinct().Count() > 1)
                        notes.Add("原邊界有多種線型，新邊界統一用最多的「" + style?.Name + "」。");
                    // 與樓板外框相同做法：先刪舊草圖線再畫新的；刪不掉的（被其他元件參照）改幾何重用。
                    // 不先改幾何重用：草圖線彼此接合，逐條改幾何會把相鄰的線拖走。
                    var reuse = new List<CurveElement>();
                    foreach (var o in olds)
                    {
                        if (o.Pinned) { try { o.Pinned = false; } catch { } }
                        try { doc.Delete(o.Id); } catch { reuse.Add(o); }
                    }
                    foreach (var c in newLoops.SelectMany(l => l))
                    {
                        var hit = reuse.FirstOrDefault(o => SameKind(o.GeometryCurve, c));
                        if (hit != null) { reuse.Remove(hit); hit.SetGeometryCurve(c, false); continue; }
                        var ce = NewSketchCurve(doc, sk, view, c, tmpl);
                        if (style != null) { try { ce.LineStyle = style; } catch { } }
                    }
                    if (reuse.Count > 0) { t.RollBack(); ses.Cancel(); return (false, $"有 {reuse.Count} 條舊草圖線刪不掉、也無法改成新邊界", notes); }
                    var st = t.Commit();
                    if (st != TransactionStatus.Committed) { if (ses.IsActive) ses.Cancel(); return (false, "草圖線交易未提交（" + st + "）：" + string.Join("；", pre.Errors), notes); }
                }
                var fin = new Collect();
                ses.Commit(fin);
                if (fin.Errors.Count > 0) return (false, string.Join("；", fin.Errors), notes);
                notes.AddRange(pre.Warnings.Concat(fin.Warnings).Select(w => "已略過警告：" + w));
                return (true, null, notes);
            }
            catch (Exception ex)
            {
                try { if (ses.IsActive) ses.Cancel(); } catch { }
                return (false, ex.Message.Split('\n')[0], notes);
            }
        }

        private static bool SameKind(Curve a, Curve b) => (a is Line && b is Line) || (a is Arc && b is Arc && a.IsBound && b.IsBound);

        private static CurveElement NewSketchCurve(Document doc, Sketch sk, View view, Curve c, CurveElement? tmpl)
        {
            if (tmpl is DetailCurve)
            {
                try { return doc.Create.NewDetailCurve(view, c); } catch { }
            }
            return doc.Create.NewModelCurve(c, sk.SketchPlane);
        }

        // ── 重建（id 會變）──────────────────────────────────────
        private (bool ok, string? error, long newId, object? copied, List<string> notes) Recreate(Document doc, FilledRegion fr, View view, List<List<Curve>> newLoops)
        {
            var notes = new List<string>();
            var col = new Collect();
            object? copied = null; long newId = 0;
            // 繪製順序：舊元件上面還有幾個詳圖元件（2024 起才讀得到）
            int above = -1;
#if REVIT2024_OR_GREATER
            try
            {
                var details = new FilteredElementCollector(doc, view.Id).WhereElementIsNotElementType().ToElementIds()
                    .Where(id => DetailElementOrderUtils.IsDetailElement(doc, view, id)).ToHashSet();
                if (details.Contains(fr.Id))
                {
                    var order = DetailElementOrderUtils.GetDrawOrderForDetails(view, details).ToList(); // 由下到上
                    int at = order.IndexOf(fr.Id);
                    if (at >= 0) above = order.Count - 1 - at;
                }
            }
            catch (Exception ex) { notes.Add("讀不到繪製順序：" + ex.Message.Split('\n')[0]); }
#endif
            using var t = new Transaction(doc, "MCP 修改填滿區域邊界（重建）");
            Attach(t, col);
            try
            {
                t.Start();
                var loops = newLoops.Select(l => CurveLoop.Create(l)).ToList();
                var typeId = fr.GetTypeId();
                FilledRegion nfr;
                nfr = CreateLike(doc, fr, view, loops);
                if (nfr.GetTypeId() != typeId) { try { nfr.ChangeTypeId(typeId); } catch (Exception ex) { notes.Add("新元件類型沒能設成原類型：" + ex.Message.Split('\n')[0]); } }

                // 線型：用原邊界最多的那種
                var olds = SketchCurves(doc, fr);
                var styleGroups = olds.GroupBy(c => c.LineStyle?.Id.Value ?? -1).OrderByDescending(g => g.Count()).ToList();
                string? lineStyle = null;
                if (styleGroups.Count > 0 && styleGroups[0].First().LineStyle is GraphicsStyle gs && FilledRegion.IsValidLineStyleIdForFilledRegion(doc, gs.Id))
                { nfr.SetLineStyleId(gs.Id); lineStyle = gs.Name; }
                if (styleGroups.Count > 1) notes.Add($"原邊界有 {styleGroups.Count} 種線型，新邊界統一用最多的「{lineStyle}」。");

                // 工作集與可寫參數
                int paramsCopied = 0; var paramFailed = new List<string>();
                var skip = new HashSet<long> { (long)BuiltInParameter.ELEM_TYPE_PARAM, (long)BuiltInParameter.ELEM_FAMILY_AND_TYPE_PARAM, (long)BuiltInParameter.ELEM_FAMILY_PARAM, (long)BuiltInParameter.ELEM_PARTITION_PARAM };
                if (doc.IsWorkshared)
                {
                    var wp = nfr.get_Parameter(BuiltInParameter.ELEM_PARTITION_PARAM);
                    if (wp != null && !wp.IsReadOnly && fr.WorksetId != nfr.WorksetId) { try { wp.Set(fr.WorksetId.IntegerValue); } catch (Exception ex) { paramFailed.Add("工作集：" + ex.Message.Split('\n')[0]); } }
                }
                foreach (Parameter p in fr.Parameters)
                {
                    if (p.IsReadOnly || !p.HasValue || p.StorageType == StorageType.None) continue;
                    if (p.Definition is InternalDefinition idf && skip.Contains((long)idf.BuiltInParameter)) continue;
                    var q = p.IsShared ? nfr.get_Parameter(p.GUID) : nfr.get_Parameter(p.Definition);
                    if (q == null || q.IsReadOnly) continue;
                    try
                    {
                        bool changed = p.StorageType switch
                        {
                            StorageType.String => (q.AsString() ?? "") != (p.AsString() ?? "") && q.Set(p.AsString() ?? ""),
                            StorageType.Integer => q.AsInteger() != p.AsInteger() && q.Set(p.AsInteger()),
                            StorageType.Double => Math.Abs(q.AsDouble() - p.AsDouble()) > 1e-9 && q.Set(p.AsDouble()),
                            StorageType.ElementId => q.AsElementId() != p.AsElementId() && q.Set(p.AsElementId()),
                            _ => false,
                        };
                        if (changed) paramsCopied++;
                    }
                    catch (Exception ex) { paramFailed.Add($"{p.Definition.Name}：{ex.Message.Split('\n')[0]}"); }
                }

                // 視圖覆寫、隱藏、釘選
                bool overrides = false, hidden = false;
                try { var ogs = view.GetElementOverrides(fr.Id); view.SetElementOverrides(nfr.Id, ogs); overrides = true; } catch { }
                try { if (fr.IsHidden(view)) { view.HideElements(new List<ElementId> { nfr.Id }); hidden = true; } } catch (Exception ex) { notes.Add("沒能隱藏新元件：" + ex.Message.Split('\n')[0]); }
                bool pinned = fr.Pinned;

                if (fr.Pinned) fr.Pinned = false;
                doc.Delete(fr.Id);
                if (pinned) nfr.Pinned = true;

                // 繪製順序：新元件預設在最上面，往下移回原位置
                string drawOrder = "新元件在繪製順序最上層（Revit 2024 以前無法讀取原順序）";
#if REVIT2024_OR_GREATER
                if (above == 0) drawOrder = "與原本相同（最上層）";
                else if (above > 0)
                {
                    try
                    {
                        if (above <= 500) { for (int k = 0; k < above; k++) DetailElementOrderUtils.SendBackward(doc, view, nfr.Id); drawOrder = $"已移回原位置（下移 {above} 層）"; }
                        else drawOrder = $"原本上面有 {above} 個詳圖元件，太多未自動調整；新元件在最上層";
                    }
                    catch (Exception ex) { drawOrder = "調整繪製順序失敗，新元件在最上層：" + ex.Message.Split('\n')[0]; }
                }
#endif
                var st = t.Commit();
                if (st != TransactionStatus.Committed || col.Errors.Count > 0)
                    return (false, "交易未提交（" + st + "）：" + string.Join("；", col.Errors), 0, null, notes);
                newId = nfr.Id.Value;
                copied = new { lineStyle, workset = doc.IsWorkshared ? doc.GetWorksetTable().GetWorkset(nfr.WorksetId)?.Name : null, parameters = paramsCopied, parameterFailures = paramFailed, viewOverrides = overrides, hiddenInView = hidden, pinned, drawOrder };
                notes.AddRange(col.Warnings.Select(w => "已略過警告：" + w));
                return (true, null, newId, copied, notes);
            }
            catch (Exception ex)
            {
                if (t.GetStatus() == TransactionStatus.Started) t.RollBack();
                return (false, ex.Message.Split('\n')[0] + (col.Errors.Count > 0 ? "；" + string.Join("；", col.Errors) : ""), 0, null, notes);
            }
        }

        /// <summary>在會回滾的交易裡用新邊界建一次，讓 Revit 驗證；模型不變。</summary>
        private static (bool ok, string? error) TrialCreate(Document doc, FilledRegion fr, View view, List<List<Curve>> newLoops)
        {
            var col = new Collect();
            using var t = new Transaction(doc, "MCP 預檢填滿區域");
            Attach(t, col);
            try
            {
                t.Start();
                var loops = newLoops.Select(l => CurveLoop.Create(l)).ToList();
                CreateLike(doc, fr, view, loops);
                doc.Regenerate();
                t.RollBack();
                return col.Errors.Count > 0 ? (false, string.Join("；", col.Errors)) : (true, null);
            }
            catch (Exception ex)
            {
                if (t.GetStatus() == TransactionStatus.Started) t.RollBack();
                return (false, ex.Message.Split('\n')[0]);
            }
        }

        /// <summary>建一個和 fr 同種（填滿／遮罩）、同類型、同視圖的新區域。2024 以前沒有 CreateMaskingRegion，用原類型建。</summary>
        private static FilledRegion CreateLike(Document doc, FilledRegion fr, View view, IList<CurveLoop> loops)
        {
#if REVIT2024_OR_GREATER
            if (fr.IsMasking) return FilledRegion.CreateMaskingRegion(doc, view.Id, loops);
#endif
            return FilledRegion.Create(doc, fr.GetTypeId(), view.Id, loops);
        }

        // ── 失敗處理：警告略過，錯誤收集並回滾，不跳對話框 ─────────
        private class Collect : IFailuresPreprocessor
        {
            public List<string> Errors = new(); public List<string> Warnings = new();
            public FailureProcessingResult PreprocessFailures(FailuresAccessor fa)
            {
                foreach (var f in fa.GetFailureMessages())
                {
                    if (f.GetSeverity() == FailureSeverity.Warning) { Warnings.Add(f.GetDescriptionText()); fa.DeleteWarning(f); }
                    else Errors.Add(f.GetDescriptionText());
                }
                return Errors.Count > 0 ? FailureProcessingResult.ProceedWithRollBack : FailureProcessingResult.Continue;
            }
        }

        private static void Attach(Transaction t, IFailuresPreprocessor pre)
        {
            var fo = t.GetFailureHandlingOptions();
            fo.SetFailuresPreprocessor(pre);
            fo.SetClearAfterRollback(true);
            fo.SetForcedModalHandling(false);
            t.SetFailureHandlingOptions(fo);
        }

        // ── 幾何小工具 ───────────────────────────────────────────
        private static bool IsHorizontal(View v)
        {
            try { return Math.Abs(Math.Abs(v.ViewDirection.Z) - 1) < 1e-6; } catch { return false; }
        }

        private static Sketch? SketchOf(Document doc, FilledRegion f)
        {
            try { var ids = f.GetDependentElements(new ElementClassFilter(typeof(Sketch))); return ids.Count > 0 ? doc.GetElement(ids[0]) as Sketch : null; }
            catch { return null; }
        }

        private static List<CurveElement> SketchCurves(Document doc, FilledRegion f)
        {
            var sk = SketchOf(doc, f);
            if (sk == null) return new List<CurveElement>();
            try { return sk.GetAllElements().Select(id => doc.GetElement(id)).OfType<CurveElement>().ToList(); }
            catch { return new List<CurveElement>(); }
        }

        /// <summary>每個迴圈是否為挖空：取迴圈上一點，被奇數個其他迴圈包住就是挖空。</summary>
        private static bool[] Roles(List<List<Curve>> loops)
        {
            var polys = loops.Select(l => l.SelectMany(c => c.Tessellate()).ToList()).ToList();
            var res = new bool[loops.Count];
            for (int i = 0; i < loops.Count; i++)
            {
                var c0 = loops[i][0]; var p = c0.Evaluate(0.5, true);
                int n = 0;
                for (int j = 0; j < loops.Count; j++) if (j != i && Inside(p, polys[j])) n++;
                res[i] = n % 2 == 1;
            }
            return res;
        }

        private static bool Inside(XYZ p, List<XYZ> poly)
        {
            bool c = false;
            for (int i = 0, j = poly.Count - 1; i < poly.Count; j = i++)
            {
                var a = poly[i]; var b = poly[j];
                if ((a.Y > p.Y) != (b.Y > p.Y) && p.X < (b.X - a.X) * (p.Y - a.Y) / (b.Y - a.Y) + a.X) c = !c;
            }
            return c;
        }

        private static List<double[]> Vertices(List<Curve> loop)
        {
            var r = new List<double[]>();
            foreach (var c in loop)
            {
                var s = c.GetEndPoint(0);
                if (c is Line) r.Add(new[] { R(s.X), R(s.Y) });
                else if (c is Arc && c.IsBound) { var m = c.Evaluate(0.5, true); r.Add(new[] { R(s.X), R(s.Y), R(m.X), R(m.Y) }); }
                else
                {
                    var ps = c.Tessellate();
                    for (int i = 0; i + 1 < ps.Count; i++) r.Add(new[] { R(ps[i].X), R(ps[i].Y) });
                }
            }
            return r;
        }

        private static List<double[]> Tess(List<Curve> loop, double maxSegMm, bool horizontal)
        {
            var pts = new List<double[]>();
            foreach (var c in loop)
            {
                int n = c is Line ? 1 : Math.Max(2, (int)Math.Ceiling(c.Length * MM / maxSegMm));
                for (int i = pts.Count == 0 ? 0 : 1; i <= n; i++) pts.Add(P(c.Evaluate((double)i / n, true), horizontal));
            }
            if (pts.Count > 1) pts.RemoveAt(pts.Count - 1); // 首尾相同
            return pts;
        }

        private static object BBox(List<List<Curve>> loops, bool horizontal)
        {
            var ps = loops.SelectMany(l => l.SelectMany(c => c.Tessellate())).ToList();
            if (ps.Count == 0) return new { };
            var min = new XYZ(ps.Min(p => p.X), ps.Min(p => p.Y), ps.Min(p => p.Z));
            var max = new XYZ(ps.Max(p => p.X), ps.Max(p => p.Y), ps.Max(p => p.Z));
            return new { min = P(min, horizontal), max = P(max, horizontal) };
        }

        private static double R(double ft) => Math.Round(ft * MM, 1);
        private static double[] P(XYZ p, bool horizontal) => horizontal ? new[] { R(p.X), R(p.Y) } : new[] { R(p.X), R(p.Y), R(p.Z) };
    }
}

// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT

using Newtonsoft.Json.Linq;

namespace RevitMcpAddin
{
    /// <summary>
    /// 最近的工具呼叫紀錄（只放記憶體，Revit 關掉就清空）。
    /// 讓同時接在同一個 Revit 上的 AI（Claude、Grok、面板…）查得到彼此剛做了什麼，
    /// 接手時不重做、不互相覆蓋。透過 GET /activity 讀取，不排進 Revit 主執行緒。
    /// </summary>
    public static class ActivityLog
    {
        private const int Max = 300;
        private const int ArgsPreview = 200;

        private sealed class Entry
        {
            public long Id;
            public DateTime Time;
            public string Client = "", Tool = "", Args = "";
            public bool Write, Ok;
            public string? Error;
            public long Ms;
        }

        private static readonly LinkedList<Entry> _items = new();
        private static readonly object _lock = new();
        private static long _seq;

        /// <summary>記一筆。client 是呼叫端名稱（MCP client 回報的名字，或「Revit 面板」）。</summary>
        public static void Record(string client, string tool, bool write, string? args, string resultJson, long ms)
        {
            try
            {
                bool ok = true;
                string? error = null;
                try
                {
                    var o = JObject.Parse(resultJson);
                    ok = (bool?)o["success"] ?? true;
                    if (!ok) error = Clip(o["error"]?.ToString() ?? "", 200);
                }
                catch { /* 不是 JSON 就當成功，照樣記 */ }
                Add(new Entry
                {
                    Time = DateTime.Now, Client = Clip(client, 60), Tool = tool, Write = write,
                    Args = Clip(OneLine(args ?? ""), ArgsPreview), Ok = ok, Error = error, Ms = ms,
                });
            }
            catch { }
        }

        /// <summary>例外結束的呼叫。</summary>
        public static void RecordError(string client, string tool, bool write, string? args, Exception ex, long ms)
        {
            try
            {
                Add(new Entry
                {
                    Time = DateTime.Now, Client = Clip(client, 60), Tool = tool, Write = write,
                    Args = Clip(OneLine(args ?? ""), ArgsPreview), Ok = false, Error = Clip(ex.Message, 200), Ms = ms,
                });
            }
            catch { }
        }

        /// <summary>由新到舊回傳。sinceId＞0 時只回比它新的。</summary>
        public static object Snapshot(int limit, bool writesOnly, long sinceId)
        {
            limit = Math.Max(1, Math.Min(100, limit));
            lock (_lock)
            {
                var list = _items.Reverse()
                    .Where(e => e.Id > sinceId && (!writesOnly || e.Write))
                    .Take(limit)
                    .Select(e => new
                    {
                        id = e.Id,
                        time = e.Time.ToString("yyyy-MM-dd HH:mm:ss"),
                        client = e.Client,
                        tool = e.Tool,
                        write = e.Write,
                        ok = e.Ok,
                        error = e.Error,
                        ms = e.Ms,
                        args = e.Args,
                    })
                    .ToList();
                return new { latestId = _seq, count = list.Count, entries = list };
            }
        }

        private static void Add(Entry e)
        {
            lock (_lock)
            {
                e.Id = ++_seq;
                _items.AddLast(e);
                while (_items.Count > Max) _items.RemoveFirst();
            }
        }

        private static string OneLine(string s) => s.Replace("\r", " ").Replace("\n", " ");
        private static string Clip(string s, int n) => s.Length <= n ? s : s.Substring(0, n) + "…";
    }
}

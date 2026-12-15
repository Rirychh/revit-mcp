// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT

using System.Diagnostics;
using System.IO;
using System.Text;

namespace RevitMcpAddin
{
    /// <summary>
    /// 閃退追查用的呼叫日誌。
    ///
    /// 每個在 Revit 主緒執行的工作，開始前先寫一行 START 並立刻寫到磁碟，結束後再寫一行 END。
    /// Revit 若在工作進行中閃退，日誌最後一行就會停在 START，看得出是哪個工具、帶了什麼參數。
    ///
    /// 檔案：%LOCALAPPDATA%\revit-mcp\journal\calls-{pid}.log（每個 Revit 行程一份，多開互不干擾）。
    /// Revit 正常關閉時最後寫一行 SHUTDOWN。下一次 Revit 啟動時掃描這個資料夾：行程已不在、
    /// 結尾沒有 SHUTDOWN 的檔案就是非正常結束，另存成 crash-{時間}-pid{pid}.txt，並由 /info 的 lastCrash 回報：
    ///   kind=midCall — 停在某個工具的 START，工具是頭號嫌疑；
    ///   kind=idle    — 工具都跑完了才結束，比較像 Revit 本身或其他外掛的問題。
    /// 超過 14 天的舊日誌與報告自動刪除。
    ///
    /// 日誌只寫在本機，任何 IO 錯誤都吞掉，不影響工具本身。
    /// </summary>
    public static class CallJournal
    {
        private const int KeepDays = 14;
        private const int BodyPreview = 300;
        private const long MaxBytes = 4 * 1024 * 1024;   // 單檔超過 4 MB 就換新檔，舊的留一份 .old

        public static readonly string Dir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "revit-mcp", "journal");

        private static readonly object _lock = new();
        private static string? _path;
        private static long _seq;

        /// <summary>上一次閃退的摘要（啟動時偵測到才有）；給 /info 回報。</summary>
        public static object? LastCrash { get; private set; }

        /// <summary>Revit 啟動後呼叫一次：先檢查之前的閃退，再開本行程的日誌。</summary>
        public static void Init(string revitVersion)
        {
            try
            {
                Directory.CreateDirectory(Dir);
                DetectPreviousCrashes();
                Cleanup();
                var pid = Process.GetCurrentProcess().Id;
                _path = Path.Combine(Dir, $"calls-{pid}.log");
                Append($"{Now()} SESSION pid={pid} revit={revitVersion} addin={typeof(CallJournal).Assembly.GetName().Version}");
            }
            catch { _path = null; }
        }

        /// <summary>工作開始：回傳序號給 End 用。</summary>
        /// source 為空字串＝不記（例如多實例探索的 /info，每幾秒一次只會洗版）。
        public static long Begin(string source, string label, string? body = null)
        {
            if (string.IsNullOrEmpty(source)) return 0;
            var id = Interlocked.Increment(ref _seq);
            var sb = new StringBuilder();
            sb.Append(Now()).Append(" START #").Append(id).Append(' ').Append(source).Append(' ').Append(OneLine(label));
            if (!string.IsNullOrEmpty(body))
                sb.Append(" body(").Append(body!.Length).Append(")=").Append(OneLine(Clip(body, BodyPreview)));
            Append(sb.ToString());
            return id;
        }

        /// <summary>工作結束（成功或例外）。</summary>
        public static void End(long id, long elapsedMs, Exception? error)
        {
            if (id == 0) return;
            var status = error == null ? "ok" : "error " + OneLine(Clip(error.GetType().Name + ": " + error.Message, 200));
            Append($"{Now()} END #{id} {elapsedMs}ms {status}");
        }

        /// <summary>Revit 正常關閉時呼叫：有這一行代表不是閃退。</summary>
        public static void Shutdown() => Append($"{Now()} SHUTDOWN");

        /// <summary>佇列中被取消（呼叫端逾時）的工作，也記一筆，方便對照。</summary>
        public static void Skipped(string source, string label)
        {
            if (!string.IsNullOrEmpty(source)) Append($"{Now()} SKIP {source} {OneLine(label)} (呼叫端已逾時取消)");
        }

        // ── 內部 ───────────────────────────────────────────────

        private static void Append(string line)
        {
            var path = _path;
            if (path == null) return;
            lock (_lock)
            {
                try
                {
                    var fi = new FileInfo(path);
                    if (fi.Exists && fi.Length > MaxBytes)
                    {
                        var old = path + ".old";
                        if (File.Exists(old)) File.Delete(old);
                        File.Move(path, old);
                    }
                    // WriteThrough + Flush(true)：閃退前寫下的那一行一定要落地。
                    using var fs = new FileStream(path, FileMode.Append, FileAccess.Write, FileShare.ReadWrite,
                                                  4096, FileOptions.WriteThrough);
                    var bytes = new UTF8Encoding(false).GetBytes(line + "\r\n");
                    fs.Write(bytes, 0, bytes.Length);
                    fs.Flush(true);
                }
                catch { /* 日誌失敗不影響工具 */ }
            }
        }

        private static void DetectPreviousCrashes()
        {
            (DateTime when, object info)? newest = null;

            foreach (var file in Directory.GetFiles(Dir, "calls-*.log"))
            {
                try
                {
                    var name = Path.GetFileNameWithoutExtension(file);           // calls-1234
                    if (!int.TryParse(name.Substring("calls-".Length), out var pid)) continue;
                    if (IsAlive(pid)) continue;                                   // 另一個還開著的 Revit

                    var lines = File.ReadAllLines(file, Encoding.UTF8);
                    var last = Array.FindLastIndex(lines, l => l.Contains(" START #") || l.Contains(" END #"));
                    var midCall = last >= 0 && lines[last].Contains(" START #");
                    var cleanExit = lines.Length > 0 && lines[lines.Length - 1].Contains(" SHUTDOWN");

                    var stamp = File.GetLastWriteTime(file);
                    var done = Path.Combine(Dir, $"{name}-{stamp:yyyyMMdd-HHmmss}.prev");
                    if (!cleanExit)
                    {
                        // 兩種非正常結束：
                        //  midCall  — 最後一筆 START 沒有 END：在執行這個工具時中止，工具是頭號嫌疑。
                        //  idle     — 工具都跑完了才中止：比較像 Revit 本身或其他外掛（例如 libcef.dll）的問題。
                        var kind = midCall ? "midCall" : "idle";
                        var tail = lines.Skip(Math.Max(0, lines.Length - 30)).ToArray();
                        var report = Path.Combine(Dir, $"crash-{stamp:yyyyMMdd-HHmmss}-pid{pid}.txt");
                        File.WriteAllLines(report, new[]
                        {
                            midCall
                                ? $"Revit (pid {pid}) 約在 {stamp:yyyy-MM-dd HH:mm:ss} 非正常結束，當時正在執行最後一筆 START（沒有對應的 END）。"
                                : $"Revit (pid {pid}) 約在 {stamp:yyyy-MM-dd HH:mm:ss} 之後非正常結束，當時沒有 MCP 工具在執行（最後一筆呼叫已結束）。",
                            "最後 30 行：",
                            "",
                        }.Concat(tail), new UTF8Encoding(false));

                        var info = new
                        {
                            kind,
                            when = stamp.ToString("yyyy-MM-dd HH:mm:ss"),
                            pid,
                            lastCall = last >= 0 ? lines[last] : null,
                            report,
                        };
                        if (newest == null || stamp > newest.Value.when) newest = (stamp, info);
                    }
                    File.Move(file, done);
                }
                catch { /* 單一檔案有問題就跳過 */ }
            }

            if (newest != null) LastCrash = newest.Value.info;
        }

        private static void Cleanup()
        {
            var limit = DateTime.Now.AddDays(-KeepDays);
            foreach (var f in Directory.GetFiles(Dir))
            {
                try
                {
                    if (f.EndsWith(".log", StringComparison.OrdinalIgnoreCase)) continue;   // 可能是開著的 Revit
                    if (File.GetLastWriteTime(f) < limit) File.Delete(f);
                }
                catch { }
            }
        }

        private static bool IsAlive(int pid)
        {
            // pid 可能被別的程式重用：只有名稱是 Revit 才算「還開著」
            try { var p = Process.GetProcessById(pid); return !p.HasExited && p.ProcessName.Equals("Revit", StringComparison.OrdinalIgnoreCase); }
            catch { return false; }
        }

        private static string Now() => DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff");

        private static string Clip(string s, int max) => s.Length <= max ? s : s.Substring(0, max) + "…";

        private static string OneLine(string s) => s.Replace("\r", " ").Replace("\n", " ");
    }
}

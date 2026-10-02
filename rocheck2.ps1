[Console]::OutputEncoding=[Text.Encoding]::UTF8
$dirs=@(
 '\\data.bioarch.com.tw\Public\工作區\專案\2026年\2600 開發中\2629 彰化商業銀行基隆倉庫危老重建案興建工程委託規劃設計監造技術服務案\07開發、競圖階段\13_3Dmodel\02_發展模型.圖說(同事工作模型)\0_PEIHSUN\2_PROGRAM 2_高層建築',
 '\\data.bioarch.com.tw\Public\工作區\專案\2026年\2600 開發中\2629 彰化商業銀行基隆倉庫危老重建案興建工程委託規劃設計監造技術服務案\07開發、競圖階段\11Revit'
)
foreach($d in $dirs){
  $t=Join-Path $d "_claude_write_test_$(Get-Random).tmp"
  try { [IO.File]::WriteAllText($t,'x'); "可寫入資料夾：$d"; [IO.File]::Delete($t) } catch { "不可寫入：$d → $($_.Exception.Message)" }
  Get-ChildItem -LiteralPath $d -Force | ? { $_.Name -match '\.rvt$|\.slog|backup|\.lck' } | select -First 12 | % { "   $($_.Name)  $($_.LastWriteTime)  RO=$($_.IsReadOnly)" }
}
"--- SMB open files from this PC:"
Get-SmbOpenFile -ErrorAction SilentlyContinue | select -First 3
openfiles /query /fo csv 2>$null | select -First 3

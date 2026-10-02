[Console]::OutputEncoding=[Text.Encoding]::UTF8
function J($r){ [Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray())|ConvertFrom-Json }
$dirty=@()
foreach($port in 48884,48885){
  try { $i=J (Invoke-WebRequest "http://localhost:$port/documents/info" -UseBasicParsing -TimeoutSec 30) } catch { "ABORT: $port 無回應"; exit 1 }
  $dirty += $i.data.openDocuments | ? IsModified | % { "${port}:$($_.Title)" }
}
if($dirty){ "ABORT: 仍有未存檔 → $($dirty -join ', ')"; exit 1 }
"全部已存，關閉 Revit"
Get-Process Revit | % { "close pid $($_.Id)"; [void]$_.CloseMainWindow() }
for($k=0;$k -lt 40;$k++){ if(-not (Get-Process Revit -ErrorAction SilentlyContinue)){ "Revit 已全部關閉"; exit 0 }; Start-Sleep 1 }
"仍有 Revit 未關閉：" + ((Get-Process Revit | % { "$($_.Id) $($_.MainWindowTitle)" }) -join ' | ')

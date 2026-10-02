[Console]::OutputEncoding=[Text.Encoding]::UTF8
function J($r){ [Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray())|ConvertFrom-Json }
foreach($port in 48884,48885){
  $base="http://localhost:$port"
  try { $i=J (Invoke-WebRequest "$base/documents/info" -UseBasicParsing -TimeoutSec 30) } catch { "$port : 無回應 $($_.Exception.Message)"; continue }
  foreach($d in $i.data.openDocuments){
    if(-not $d.IsModified){ "$port | $($d.Title) | 已存"; continue }
    $b=[Text.Encoding]::UTF8.GetBytes((@{document=$d.Title}|ConvertTo-Json -Compress))
    try { $r=J (Invoke-WebRequest -Method Post -Uri "$base/documents/save" -ContentType 'application/json; charset=utf-8' -Body $b -UseBasicParsing -TimeoutSec 240)
      if($r.success){ "$port | $($d.Title) | 存檔完成 | $($r.data.path)" } else { "$port | $($d.Title) | 失敗：$($r.error)" } }
    catch { $msg=$_.ErrorDetails.Message; if(-not $msg){$msg=$_.Exception.Message}; "$port | $($d.Title) | 失敗：$msg" }
  }
}

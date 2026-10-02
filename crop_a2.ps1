[Console]::OutputEncoding=[Text.Encoding]::UTF8
$base='http://localhost:48884'
function Call($m,$p,$o){ $b=[Text.Encoding]::UTF8.GetBytes(($o|ConvertTo-Json -Depth 5 -Compress)); $r=Invoke-WebRequest -Method $m -Uri "$base$p" -ContentType 'application/json; charset=utf-8' -Body $b -UseBasicParsing; [Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray())|ConvertFrom-Json }
$info=(Invoke-WebRequest "$base/info" -UseBasicParsing); $doc=([Text.Encoding]::UTF8.GetString($info.RawContentStream.ToArray())|ConvertFrom-Json).data.activeDocument
if($doc -notlike '*15F*'){ "ABORT: active doc = $doc"; exit 1 }
"doc = $doc"
$ids=5229168,5229158,5229038,5229048,5229058,5229068,5229078,5229088,5229098,5229108,5229118,5229128,5229138,5229148
foreach($id in $ids){
  $c=Call 'Post' '/views/crop' @{viewId=$id; mode='manual'; axis='both'; leftMm=-10000; rightMm=50000; bottomMm=-10000; topMm=48000; cropVisible=$false; apply=$true}
  $e=Call 'Put' "/elements/$id" @{parameters=@{'裁剪視圖'='1'}}
  "$id $($c.data.viewName) crop=$($c.success) active=$($e.data.parameters.'裁剪視圖') sheet=$($e.data.parameters.'圖紙號碼') err=$($c.error)$($e.error)"
}

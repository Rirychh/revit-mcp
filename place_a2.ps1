param([switch]$Apply)
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$map = [ordered]@{
 'A2-03'=5229168; 'A2-04'=5229158; 'A2-05'=5229038; 'A2-06'=5229048; 'A2-07'=5229058; 'A2-08'=5229068
 'A2-09'=5229078; 'A2-10'=5229088; 'A2-11'=5229098; 'A2-12'=5229108; 'A2-13'=5229118; 'A2-14'=5229128
 'A2-15'=5229148; 'A2-16'=5229138
}
foreach($k in $map.Keys){
  $b = @{ sheetNumber=$k; items=@(@{viewId=$map[$k]; xMm=390; yMm=310}); dryRun=(-not $Apply) } | ConvertTo-Json -Depth 4
  $r = Invoke-WebRequest -Method Post -Uri http://localhost:48884/sheets/place -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($b)) -UseBasicParsing
  $j = [Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray()) | ConvertFrom-Json
  if($Apply){ "$k placed=$($j.data.placed) $(($j.data.viewports|%{$_.name}) -join ',') warn=$($j.data.warnings -join ';')" }
  else { "$k will=$(($j.data.willPlace|%{$_.name}) -join ',') warn=$($j.data.warnings -join ';')" }
}

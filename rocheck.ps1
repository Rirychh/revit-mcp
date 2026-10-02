[Console]::OutputEncoding=[Text.Encoding]::UTF8
function J($r){ [Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray())|ConvertFrom-Json }
$paths=@()
foreach($port in 48884,48885){
  foreach($t in '2629_建築模型','建築量體檔_高層方案(15F)','2629_建築樣板','2629_量體方案B_側置塔樓'){
    try { $i=J (Invoke-WebRequest "http://localhost:$port/documents/info?document=$([uri]::EscapeDataString($t))" -UseBasicParsing -TimeoutSec 20); if($i.success){ $paths += [pscustomobject]@{port=$port;title=$t;path=$i.data.path} } } catch {}
  }
}
foreach($p in $paths){
  $f=Get-Item -LiteralPath $p.path -ErrorAction SilentlyContinue
  $w='?'; try { $s=[IO.File]::Open($p.path,'Open','ReadWrite','ReadWrite'); $s.Close(); $w='可寫入' } catch { $w='無法寫入：'+$_.Exception.InnerException.Message }
  "$($p.port) | $($p.title) | RO屬性=$($f.IsReadOnly) | $w | $($f.LastWriteTime) | $($p.path)"
}

$share=(Get-ChildItem '\\data.bioarch.com.tw\Share' -Directory | ? Name -like '99*' | select -First 1).FullName
$pkg=Join-Path $share ('334 ' + [char]0x912D + [char]0x4F69 + [char]0x6D35)
$pkg=(Get-ChildItem $pkg -Directory | ? Name -like 'RevitMCP*').FullName
$f=(Get-ChildItem $pkg -File -Filter *.txt | ? Length -gt 1000).FullName
Copy-Item $f "$f.bak_$(Get-Date -Format yyyyMMdd_HHmmss)"
$add=[IO.File]::ReadAllText('C:\Users\Administrator\revit-mcp\note_add.txt',[Text.Encoding]::UTF8)
$t=[IO.File]::ReadAllText($f,[Text.Encoding]::UTF8).TrimEnd() + "`r`n`r`n" + $add.Trim() + "`r`n"
[IO.File]::WriteAllText($f,$t,(New-Object Text.UTF8Encoding $true))
"ok"

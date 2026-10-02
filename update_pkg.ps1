$ErrorActionPreference='Stop'
Add-Type -A System.IO.Compression, System.IO.Compression.FileSystem
$share=(Get-ChildItem '\\data.bioarch.com.tw\Share' -Directory | ? Name -like '99*' | select -First 1).FullName
$pkg=Join-Path $share ('334 ' + [char]0x912D + [char]0x4F69 + [char]0x6D35)
$pkg=(Get-ChildItem $pkg -Directory | ? Name -like 'RevitMCP*').FullName
$zip=Join-Path $pkg 'revit-mcp-server.zip'
$stamp=Get-Date -Format yyyyMMdd
$old=Join-Path $pkg ("_" + [char]0x820A + [char]0x7248 + "_$stamp")
New-Item -ItemType Directory -Force $old | Out-Null
Copy-Item $zip (Join-Path $old 'revit-mcp-server.zip') -Force
$tmp="$env:TEMP\revit-mcp-server_$stamp.zip"; Copy-Item $zip $tmp -Force
$z=[IO.Compression.ZipFile]::Open($tmp,'Update')
$prefix='revit-mcp/revit-mcp-server/dist/'
$del=@($z.Entries | ? { $_.FullName.StartsWith($prefix) }); foreach($e in $del){ $e.Delete() }
$dist='C:\Users\Administrator\revit-mcp\dist'
$n=0
Get-ChildItem $dist -Recurse -File | % {
  $rel=$_.FullName.Substring($dist.Length+1).Replace('\','/')
  [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($z,$_.FullName,$prefix+$rel); $n++
}
$z.Dispose()
Copy-Item $tmp $zip -Force
"updated $zip with $n dist files; old copy in $old"
$z=[IO.Compression.ZipFile]::OpenRead($zip); ($z.Entries | ? { $_.FullName -match 'targetGuard.js$|sheets.js$' } | % { "$($_.FullName) $($_.Length)" }); $z.Dispose()

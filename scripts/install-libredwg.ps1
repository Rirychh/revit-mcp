# 安裝 LibreDWG（DWG 轉 DXF 用，GNU 專案，GPLv3）到 %LOCALAPPDATA%\revit-mcp\tools\libredwg-<版本>
# 免系統管理員權限、不改登錄檔。下載官方 GitHub release，核對官方公布的 SHA-256 後才解壓。
# 用法：powershell -ExecutionPolicy Bypass -File install-libredwg.ps1 [-Version 0.15]
param([string]$Version = "0.15")
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$base  = "https://github.com/LibreDWG/libredwg/releases/download/$Version"
$name  = "libredwg-$Version-win64.zip"
$tools = Join-Path $env:LOCALAPPDATA "revit-mcp\tools"
$dest  = Join-Path $tools "libredwg-$Version"
if (Test-Path (Join-Path $dest "dwg2dxf.exe")) { Write-Host "已安裝：$dest"; exit 0 }
New-Item -ItemType Directory -Force $tools | Out-Null
$zip = Join-Path $tools $name
Write-Host "下載 $name ..."
Invoke-WebRequest "$base/$name" -OutFile $zip -UseBasicParsing
$sums = (Invoke-WebRequest "$base/dist.sha256" -UseBasicParsing).Content
if ($sums -is [byte[]]) { $sums = [Text.Encoding]::UTF8.GetString($sums) }
$want = ($sums -split "`n" | Where-Object { $_ -match [regex]::Escape($name) } | ForEach-Object { ($_ -split "\s+")[0] }) | Select-Object -First 1
$got  = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
if (-not $want -or $want.ToLower() -ne $got) {
  Remove-Item $zip -Force
  throw "SHA-256 不符（官方 $want／下載 $got），已刪除下載檔，未安裝。"
}
Expand-Archive $zip $dest -Force
Remove-Item $zip -Force
& (Join-Path $dest "dwg2dxf.exe") --version
Write-Host "完成：$dest（SHA-256 已核對）。Revit MCP 的 revit_dwg_to_dxf／revit_cad_takeoff 會自動使用。"

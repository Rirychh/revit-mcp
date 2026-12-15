# Revit MCP — © 2026 Rita (Rirychh)
# https://github.com/Rirychh/revit-mcp
# SPDX-License-Identifier: MIT

param([string[]]$Versions = @("2022","2023","2024","2025","2026","2027"))
# 一次編譯所有 Revit 版本。輸出：bin\Revit<ver>\Release\<tfm>\RevitMcpAddin.dll
$dotnet = Join-Path $env:LOCALAPPDATA "Microsoft\dotnet10\dotnet.exe"
if (-not (Test-Path $dotnet)) { $dotnet = "dotnet" }

# 確認有 .NET 10 以上的 SDK：沒有的話舊 SDK 會丟出看不懂的 CS1617（/langversion:14），先講清楚
$sdks = @(& $dotnet --list-sdks 2>$null)
$hasNet10 = $sdks | Where-Object { $_ -match '^(\d+)\.' -and [int]$Matches[1] -ge 10 }
if (-not $hasNet10) {
  Write-Host "[ERROR] 需要 .NET 10 以上的 SDK（增益集用 C# 14），這台電腦找到的 SDK：" -ForegroundColor Red
  if ($sdks.Count) { $sdks | ForEach-Object { Write-Host "        $_" } } else { Write-Host "        （沒有，或找不到 dotnet）" }
  Write-Host "        安裝：winget install Microsoft.DotNet.SDK.10，裝好後開新視窗再跑一次。" -ForegroundColor Yellow
  exit 1
}
$env:DOTNET_CLI_UI_LANGUAGE = "en"
$proj = Join-Path $PSScriptRoot "RevitMcpAddin.csproj"
$ok = @(); $bad = @()
foreach ($v in $Versions) {
    $log = & $dotnet build $proj -c Release "-p:RevitVersion=$v" --nologo -v q -clp:"ErrorsOnly;NoSummary" 2>&1
    if ($LASTEXITCODE -eq 0) { $ok += $v; Write-Output "[OK]   Revit $v" }
    else {
        $bad += $v; Write-Output "[FAIL] Revit $v"
        $log | Select-String "error" | ForEach-Object { $_.Line -replace [regex]::Escape($PSScriptRoot + "\"), "" } |
            Sort-Object -Unique | Select-Object -First 40 | ForEach-Object { "       $_" }
    }
}
Write-Output ("OK: " + ($ok -join ",") + "   FAIL: " + ($bad -join ","))
if ($bad.Count) { exit 1 }

"dns: " + (try { ([Net.Dns]::GetHostAddresses('data.bioarch.com.tw') | % IPAddressToString) -join ',' } catch { 'FAIL ' + $_.Exception.Message })
"internet: " + (Test-NetConnection 1.1.1.1 -Port 443 -InformationLevel Quiet -WarningAction SilentlyContinue)
Get-NetAdapter | ? Status -eq 'Up' | % { "nic up: $($_.Name) $($_.LinkSpeed)" }
Get-NetIPConfiguration | ? IPv4DefaultGateway | % { "ip: $($_.IPv4Address.IPAddress) gw: $($_.IPv4DefaultGateway.NextHop)" }

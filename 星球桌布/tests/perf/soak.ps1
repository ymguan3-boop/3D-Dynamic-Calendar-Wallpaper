# 8-hour stability soak: every Interval seconds append one CSV line with private memory per group,
# the host process id (a change means the host restarted), Edge window count and whether /ping answers.
param([int]$Hours = 8, [int]$Interval = 600, [string]$Out = (Join-Path $PSScriptRoot 'soak.csv'))
$root = Join-Path $env:LOCALAPPDATA 'PlanetWallpaper'
if (-not (Test-Path $Out)) { 'time,wallpaperMB,managerMB,hostMB,hostPid,edgeProcs,ping,handlesHost' | Set-Content -Encoding ascii $Out }
$end = (Get-Date).AddHours($Hours)
while ((Get-Date) -lt $end) {
  $procs = Get-CimInstance Win32_Process -Filter "name='msedge.exe' or name='powershell.exe'"
  $wall = 0; $man = 0; $host_ = 0; $hostPid = 0; $edge = 0; $handles = 0
  foreach ($p in $procs) {
    $cl = [string]$p.CommandLine; if (-not $cl.Contains($root)) { continue }
    $pm = (Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue)
    if (-not $pm) { continue }
    if ($p.Name -eq 'powershell.exe' -and $cl -match 'lpw\.ps1' -and $cl -match '-Action start') { $host_ += $pm.PrivateMemorySize64; $hostPid = $p.ProcessId; $handles = $pm.HandleCount }
    elseif ($cl -match 'edge-profile') { $wall += $pm.PrivateMemorySize64; $edge++ }
    elseif ($cl -match 'control-profile') { $man += $pm.PrivateMemorySize64; $edge++ }
  }
  $ping = try { (Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:47826/ping' -TimeoutSec 5).Content -eq 'ok' } catch { $false }
  '{0:s},{1:N1},{2:N1},{3:N1},{4},{5},{6},{7}' -f (Get-Date), ($wall / 1MB), ($man / 1MB), ($host_ / 1MB), $hostPid, $edge, $ping, $handles | Add-Content -Encoding ascii $Out
  Start-Sleep -Seconds $Interval
}

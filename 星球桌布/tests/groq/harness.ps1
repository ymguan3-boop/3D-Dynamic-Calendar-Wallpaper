# Groq live test harness: compiles the host + PlanetAi.cs and calls PlanetAi.Handle directly (no server, no wallpaper).
# The DPAPI-encrypted key file is copied into a private temp folder, used only by the application code, and deleted afterwards.
# The key is never read or printed by this script. The user's installed settings are not touched.
#   -Source  folder that contains lpw.ps1 and PlanetAi.cs (the installer folder of the version under test)
#   -Calls   JSON file: [ { "path": "/ai/cloud", "body": { ... }, "label": "..." }, ... ]
#   -Out     JSON result file
param([Parameter(Mandatory)][string]$Source, [Parameter(Mandatory)][string]$Calls, [Parameter(Mandatory)][string]$Out, [int]$PauseSec = 0)
$ErrorActionPreference = 'Stop'
$key = Join-Path $env:LOCALAPPDATA 'PlanetWallpaper\groq-key.dat'
if (-not (Test-Path $key)) { throw 'no saved Groq key' }

$t = [IO.File]::ReadAllText((Join-Path $Source 'lpw.ps1'), [Text.Encoding]::UTF8)
$a = $t.IndexOf("`$lpwSource = @'"); $a = $t.IndexOf("`n", $a) + 1; $b = $t.IndexOf("`n'@", $a)
$lines = ($t.Substring($a, $b - $a) + "`n" + [IO.File]::ReadAllText((Join-Path $Source 'PlanetAi.cs'), [Text.Encoding]::UTF8) + "`n" + $(if (Test-Path (Join-Path $Source 'PlanetMemory.cs')) { [IO.File]::ReadAllText((Join-Path $Source 'PlanetMemory.cs'), [Text.Encoding]::UTF8) } else { '' })) -split "`r?`n"
$usings = @($lines | Where-Object { $_ -match '^using [A-Za-z0-9_.]+;\s*$' } | ForEach-Object { $_.Trim() } | Sort-Object -Unique)
$code = @($lines | Where-Object { $_ -notmatch '^using [A-Za-z0-9_.]+;\s*$' })
Add-Type -TypeDefinition (($usings + $code) -join "`n") -ReferencedAssemblies System.Security, System.Web.Extensions
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$dir = Join-Path $env:TEMP ('planet-groq-test-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force $dir | Out-Null
$results = @()
try {
  Copy-Item $key (Join-Path $dir 'groq-key.dat')
  Set-Content (Join-Path $dir 'princess-chat.html') 'test'
  [PlanetAi]::Configure($dir, $false, $false, $true, '')
  $log = Join-Path $dir 'wallpaper-log.txt'
  function Invoke-Ai([string]$path, [string]$json) {
    $script:payload = $json
    $reader = [Func[int, string]] { param($max) if ($script:payload.Length -gt $max) { $null } else { $script:payload } }
    $r = [PlanetAi]::Handle('POST', $path, [string[]]@(), $reader, $log)
    return @{ code = $r.Code; body = [Text.Encoding]::UTF8.GetString($r.Body) }
  }
  [void](Invoke-Ai '/ai/mode' '{"mode":"personal","consent":true}')
  [void](Invoke-Ai '/ai/settings' '{"cloudStt":true,"consent":true}')
  $list = Get-Content -LiteralPath $Calls -Raw -Encoding UTF8 | ConvertFrom-Json
  $n = 0
  foreach ($c in $list) {
    if ($n -gt 0 -and $PauseSec -gt 0) { Start-Sleep -Seconds $PauseSec }
    $n++
    if ($c.wavFile) { $json = (@{ audio = [Convert]::ToBase64String([IO.File]::ReadAllBytes($c.wavFile)) } | ConvertTo-Json -Compress) }
    else { $json = ($c.body | ConvertTo-Json -Compress -Depth 6) }
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $r = Invoke-Ai $c.path $json
    $results += [pscustomobject]@{ label = $c.label; code = $r.code; ms = [int]$sw.Elapsed.TotalMilliseconds; body = $r.body }
  }
  $results += [pscustomobject]@{ label = 'service-log'; code = 0; ms = 0; body = ((Get-Content (Join-Path $dir 'ai-log.txt') | ForEach-Object { $_.Substring(20) } | Where-Object { $_ -match '^cloud|^mode|^stt' }) -join ' | ') }
} finally {
  Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
  [IO.File]::WriteAllText($Out, (ConvertTo-Json @($results) -Depth 4), (New-Object Text.UTF8Encoding $false))
}
"done: $($results.Count) results, temp folder removed: $(-not (Test-Path $dir))"

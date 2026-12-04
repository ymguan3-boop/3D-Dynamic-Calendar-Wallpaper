# 記憶推理：記憶裡「每天幾點做什麼」會透過 /ai/feed 交給桌布；記憶或推理關閉時不給。只用暫存資料夾。
param([string]$Dir = (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)))
$t = [IO.File]::ReadAllText((Join-Path $Dir 'installer\lpw.ps1'), [Text.Encoding]::UTF8)
$a = $t.IndexOf("`$lpwSource = @'"); $a = $t.IndexOf("`n", $a) + 1; $b = $t.IndexOf("`n'@", $a)
$src = $t.Substring($a, $b - $a)
foreach ($f in 'PlanetAi.cs', 'PlanetMemory.cs') { $src += "`n" + [IO.File]::ReadAllText((Join-Path $Dir "installer\$f"), [Text.Encoding]::UTF8) }
$lines = $src -split "`r?`n"
$usings = @($lines | Where-Object { $_ -match '^using [A-Za-z0-9_.]+;\s*$' } | ForEach-Object { $_.Trim() } | Sort-Object -Unique)
$code = @($lines | Where-Object { $_ -notmatch '^using [A-Za-z0-9_.]+;\s*$' })
if (-not ('PlanetAi' -as [type])) { Add-Type -TypeDefinition (($usings + $code) -join "`n") -ReferencedAssemblies System.Security, System.Web.Extensions }

$script:pass = 0; $script:fail = @()
function Test-Check($name, $ok) { if ($ok) { $script:pass++ } else { $script:fail += $name } }
$tmp = Join-Path $env:TEMP ('planet-routine-test-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force $tmp | Out-Null
$log = Join-Path $tmp 'wallpaper-log.txt'
function Invoke-Ai([string]$method, [string]$path, [string]$json) {
  $script:payload = $json
  $reader = [Func[int, string]] { param($max) $script:payload }
  $r = [PlanetAi]::Handle($method, $path, [string[]]@(), $reader, $log)
  $body = [Text.Encoding]::UTF8.GetString($r.Body)
  return @{ code = $r.Code; body = $body; json = ($body | ConvertFrom-Json) }
}
function Wait-Cache { [PlanetAi].GetField('routineAt', [Reflection.BindingFlags]'NonPublic,Static').SetValue($null, [DateTime]::MinValue) }
try {
  Set-Content (Join-Path $tmp 'princess-chat.html') 'test'
  [PlanetAi]::Configure($tmp, $false, $false, $false, '')
  foreach ($t in '每天晚上9點要吃藥', '我喜歡喝珍珠奶茶', '每天都要開心', '每日早上八點半量血壓') { $null = Invoke-Ai 'POST' '/ai/memory/add' (@{ text = $t } | ConvertTo-Json -Compress) }
  Wait-Cache; $f = Invoke-Ai 'GET' '/ai/feed' ''
  $r = @($f.json.care.routines)
  Test-Check 'feed.ok' ($f.code -eq 200 -and $f.json.care.infer -eq $true)
  Test-Check 'feed.routines' ($r.Count -eq 2 -and $r -contains '每天晚上9點要吃藥' -and $r -contains '每日早上八點半量血壓')
  $null = Invoke-Ai 'POST' '/ai/settings' '{"careInfer":false}'
  Test-Check 'infer.off' ((Invoke-Ai 'GET' '/ai/feed' '').json.care.infer -eq $false)
  $null = Invoke-Ai 'POST' '/ai/settings' '{"careInfer":true,"memEnabled":false}'
  Wait-Cache; Test-Check 'mem.off' (@((Invoke-Ai 'GET' '/ai/feed' '').json.care.routines).Count -eq 0)
} finally { Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue }
"routine-feed: pass $($script:pass) fail $($script:fail.Count) $($script:fail -join ',')"
if ($script:fail.Count) { exit 1 }

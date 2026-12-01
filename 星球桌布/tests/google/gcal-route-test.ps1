# Google 行事曆同步：服務路由、閘道與政策測試。不連 Google（不做權杖交換），只用暫存資料夾，不碰已安裝的設定。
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
$tmp = Join-Path $env:TEMP ('planet-gcal-test-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force $tmp | Out-Null
$log = Join-Path $tmp 'wallpaper-log.txt'
function Invoke-Ai([string]$path, [string]$json) {
  $script:payload = $json
  $reader = [Func[int, string]] { param($max) $script:payload }
  $r = [PlanetAi]::Handle('POST', $path, [string[]]@(), $reader, $log)
  $body = [Text.Encoding]::UTF8.GetString($r.Body)
  return @{ code = $r.Code; body = $body; json = ($body | ConvertFrom-Json) }
}
try {
  Set-Content (Join-Path $tmp 'princess-chat.html') 'test'
  # 1. 政策不允許雲端：狀態顯示鎖定，不能存用戶端、不能開自動同步
  [PlanetAi]::Configure($tmp, $false, $false, $false, '')
  $s = Invoke-Ai '/ai/google/status' '{}'
  Test-Check 'policy.status' ($s.code -eq 200 -and $s.json.allowed -eq $false)
  Test-Check 'policy.client' ((Invoke-Ai '/ai/google/client' '{"id":"123456789-abcdefghijklmn.apps.googleusercontent.com","secret":"GOCSPX-abcdefghijk"}').code -eq 403)
  Test-Check 'policy.on' ((Invoke-Ai '/ai/settings' '{"gcalOn":true}').code -eq 403)

  # 2. 允許雲端
  [PlanetAi]::Configure($tmp, $false, $false, $true, '')
  $s = Invoke-Ai '/ai/google/status' '{}'
  Test-Check 'status.fresh' ($s.json.allowed -and -not $s.json.hasClient -and -not $s.json.connected -and $s.json.redirect -eq 'http://127.0.0.1:47826/oauth/google')
  Test-Check 'client.badId' ((Invoke-Ai '/ai/google/client' '{"id":"https://evil.example/x","secret":"GOCSPX-abcdefghijk"}').code -eq 400)
  Test-Check 'client.badSecret' ((Invoke-Ai '/ai/google/client' '{"id":"123456789-abcdefghijklmn.apps.googleusercontent.com","secret":"a b<script>"}').code -eq 400)
  Test-Check 'connect.noClient' ((Invoke-Ai '/ai/google/connect' '{}').code -eq 400)
  $c = Invoke-Ai '/ai/google/client' '{"id":"123456789-abcdefghijklmn.apps.googleusercontent.com","secret":"GOCSPX-secretvalue123"}'
  Test-Check 'client.saved' ($c.code -eq 200 -and $c.json.hasClient)
  $raw = [IO.File]::ReadAllText((Join-Path $tmp 'gcal-client.dat'))
  Test-Check 'client.encrypted' ($raw.StartsWith("PWDP1") -and -not $raw.Contains('secretvalue') -and -not $raw.Contains('abcdefghijklmn'))

  # 3. 產生 Google 登入網址：PKCE、state、只要行事曆活動權限、回到本機
  $g = Invoke-Ai '/ai/google/connect' '{}'
  $go = [string]$g.json.go
  Test-Check 'connect.url' ($go.StartsWith('https://accounts.google.com/o/oauth2/v2/auth?') -and $go.Contains('code_challenge_method=S256') -and
    $go.Contains('redirect_uri=http%3A%2F%2F127.0.0.1%3A47826%2Foauth%2Fgoogle') -and $go.Contains('scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fcalendar.events&') -and
    $go.Contains('access_type=offline') -and -not $go.Contains('secret'))
  $state = [regex]::Match($go, 'state=([0-9a-f]+)').Groups[1].Value

  # 4. 回傳網址：state 不對不交換權杖；state 對但使用者取消，state 用過就作廢
  $r = [PlanetAi]::GoogleCallback('/oauth/google?state=deadbeef&code=abc')
  $txt = [Text.Encoding]::UTF8.GetString($r.Body)
  Test-Check 'callback.badState' ($txt.Contains('已過期') -and $r.Type.StartsWith('text/html') -and -not (Test-Path (Join-Path $tmp 'gcal-token.dat')))
  $r = [PlanetAi]::GoogleCallback("/oauth/google?state=$state&error=access_denied")
  Test-Check 'callback.denied' ([Text.Encoding]::UTF8.GetString($r.Body).Contains('沒有完成授權（access_denied）'))
  $r = [PlanetAi]::GoogleCallback("/oauth/google?state=$state&code=abc")
  Test-Check 'callback.stateOnce' ([Text.Encoding]::UTF8.GetString($r.Body).Contains('已過期'))
  $r = [PlanetAi]::GoogleCallback('/oauth/google?state=%3Cscript%3E&error=%3Cb%3E')
  Test-Check 'callback.noHtmlInjection' (-not [Text.Encoding]::UTF8.GetString($r.Body).Contains('<script>'))

  # 5. 沒有連接就同步：照實回報，不寫任何東西
  $s = Invoke-Ai '/ai/google/sync' '{}'
  Test-Check 'sync.notConnected' ($s.code -eq 200 -and $s.json.error -eq 'not_connected' -and -not $s.json.preview)
  Test-Check 'settings.dir' ((Invoke-Ai '/ai/settings' '{"gcalDir":"import"}').json.settings.gcalDir -eq 'import')
  Test-Check 'settings.dirBad' ((Invoke-Ai '/ai/settings' '{"gcalDir":"everything"}').json.settings.gcalDir -eq 'import')
  $d = Invoke-Ai '/ai/google/disconnect' '{}'
  Test-Check 'disconnect' ($d.code -eq 200 -and -not $d.json.connected -and -not $d.json.on)

  # 6. 閘道：Google 跳回來的網址可以進來；其他跨站請求與沒有工作階段的 API 仍擋下
  $nav = [string[]]@('Host: 127.0.0.1:47826', 'Sec-Fetch-Site: cross-site', 'Sec-Fetch-Mode: navigate')
  Test-Check 'gate.callback' ($null -eq [PlanetAi]::Gate('GET', '/oauth/google', $nav))
  Test-Check 'gate.callbackPost' ($null -ne [PlanetAi]::Gate('POST', '/oauth/google', $nav))
  Test-Check 'gate.callbackHost' ($null -ne [PlanetAi]::Gate('GET', '/oauth/google', [string[]]@('Host: evil.example', 'Sec-Fetch-Mode: navigate')))
  Test-Check 'gate.apiNoSession' ([PlanetAi]::Gate('POST', '/ai/google/connect', [string[]]@('Host: 127.0.0.1:47826', 'Sec-Fetch-Site: same-origin')) -eq 'session')
  Test-Check 'gate.apiCrossSite' ($null -ne [PlanetAi]::Gate('POST', '/ai/google/sync', [string[]]@('Host: 127.0.0.1:47826', 'Sec-Fetch-Site: cross-site', "X-Planet-Session: $([PlanetAi]::SessionToken)")))
  # 7. 紀錄檔只有狀態代碼，沒有網址、金鑰或行程
  $ai = [IO.File]::ReadAllText((Join-Path $tmp 'ai-log.txt'))
  Test-Check 'log.clean' (-not $ai.Contains('secretvalue') -and -not $ai.Contains('accounts.google') -and $ai.Contains('gcal.client_saved'))
} finally { Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue }
[ordered]@{ pass = $script:pass; fail = $script:fail } | ConvertTo-Json -Compress

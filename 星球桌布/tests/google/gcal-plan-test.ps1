# Google 行事曆同步：三方比對（桌布、Google、上次同步紀錄）的規則測試。不連 Google，只測 PlanetAi.GcalPlan。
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
function Get-Plan($local, $google, $map, $twoWay = $true) {
  $r = [PlanetAi]::GcalPlan((ConvertTo-Json -InputObject @($local) -Depth 5 -Compress), (ConvertTo-Json -InputObject @($google) -Depth 5 -Compress), ($map | ConvertTo-Json -Depth 5 -Compress), '2026-11-24', '2027-03-01', $twoWay, 'T')
  return ($r | ConvertFrom-Json)
}
function New-Ev($id, $date, $time, $title, $u) { $e = [ordered]@{ id = $id; date = $date; time = $time; title = $title }; if ($u) { $e.u = $u; $e.dur = 60 }; return $e }

# 1. 第一次同步：相同的行程直接配對，不重複；Google 獨有的匯入桌布；桌布獨有的上傳 Google
$p = Get-Plan @((New-Ev 'a' '2026-12-05' '10:00' '縣政府查核'), (New-Ev 'b' '2026-12-07' '' '回診')) @((New-Ev 'g1' '2026-12-05' '10:00' '縣政府查核' 'e1'), (New-Ev 'g2' '2026-12-06' '14:00' '看牙' 'e2')) @{}
Test-Check 'first.link' ($p.map.a.g -eq 'g1' -and $p.map.a.s -eq $true)
Test-Check 'first.import' ($p.counts.toWallpaper -eq 1 -and @($p.localOps)[0].v.title -eq '看牙' -and @($p.localOps)[0].v.color -eq '#4a78c2')
Test-Check 'first.upload' ($p.counts.toGoogle -eq 1 -and @($p.googleOps)[0].lid -eq 'b' -and @($p.googleOps)[0].time -eq '')
Test-Check 'first.noDelete' ($p.counts.delWallpaper -eq 0 -and $p.counts.delGoogle -eq 0)

$m = @{ a = @{ g = 'g1'; h = '2026-12-05|10:00|縣政府查核'; u = 'e1'; d = '2026-12-05'; s = $true }; c = @{ g = 'g2'; h = '2026-12-06|14:00|看牙'; u = 'e2'; d = '2026-12-06'; s = $true } }
$L = @((New-Ev 'a' '2026-12-05' '10:00' '縣政府查核'), (New-Ev 'c' '2026-12-06' '14:00' '看牙'))
$G = @((New-Ev 'g1' '2026-12-05' '10:00' '縣政府查核' 'e1'), (New-Ev 'g2' '2026-12-06' '14:00' '看牙' 'e2'))
# 2. 兩邊都沒變：什麼都不做
$p = Get-Plan $L $G $m
Test-Check 'idle' (@($p.localOps).Count -eq 0 -and @($p.googleOps).Count -eq 0)
# 3. Google 改了時間：更新桌布
$p = Get-Plan $L @((New-Ev 'g1' '2026-12-05' '15:00' '縣政府查核' 'e1b'), $G[1]) $m
Test-Check 'google.changed' ($p.counts.updWallpaper -eq 1 -and @($p.localOps)[0].v.time -eq '15:00' -and $p.map.a.u -eq 'e1b')
# 4. 桌布改了名稱：更新 Google，保留原本的長度
$p = Get-Plan @((New-Ev 'a' '2026-12-05' '10:00' '縣政府稽核'), $L[1]) $G $m
Test-Check 'local.changed' ($p.counts.updGoogle -eq 1 -and @($p.googleOps)[0].gid -eq 'g1' -and @($p.googleOps)[0].dur -eq 60 -and $p.map.a.h -eq '2026-12-05|10:00|縣政府稽核')
# 5. 桌布刪除、Google 沒動：刪除 Google
$p = Get-Plan @($L[1]) $G $m
Test-Check 'local.deleted' ($p.counts.delGoogle -eq 1 -and @($p.googleOps)[0].gid -eq 'g1' -and -not $p.map.a)
# 6. Google 刪除、桌布沒動：從桌布移除
$p = Get-Plan $L @($G[1]) $m
Test-Check 'google.deleted' ($p.counts.delWallpaper -eq 1 -and @($p.localOps)[0].v.id -eq 'a' -and @($p.googleOps).Count -eq 0)
# 7. 兩邊都改：以 Google 為準並計為衝突
$p = Get-Plan @((New-Ev 'a' '2026-12-05' '10:00' '查核A'), $L[1]) @((New-Ev 'g1' '2026-12-05' '10:00' '查核G' 'e1c'), $G[1]) $m
Test-Check 'conflict' ($p.conflicts -eq 1 -and @($p.localOps)[0].v.title -eq '查核G' -and @($p.googleOps).Count -eq 0)
# 8. 桌布刪除但 Google 同時改過：保留 Google 的版本，重新匯入
$p = Get-Plan @($L[1]) @((New-Ev 'g1' '2026-12-05' '11:00' '縣政府查核' 'e1d'), $G[1]) $m
Test-Check 'delete.vs.edit' ($p.counts.delGoogle -eq 0 -and $p.counts.toWallpaper -eq 1)
# 9. 上次匯入的行程還沒寫進桌布（桌布沒套用）：再送一次，不能誤刪 Google
$m2 = @{ a = $m.a; c = @{ g = 'g2'; h = '2026-12-06|14:00|看牙'; u = 'e2'; d = '2026-12-06'; s = $false } }
$p = Get-Plan @($L[0]) $G $m2
Test-Check 'unseen.retry' ($p.counts.delGoogle -eq 0 -and $p.counts.toWallpaper -eq 1 -and @($p.localOps)[0].v.id -eq 'c')
# 10. 只匯入模式：桌布獨有的不上傳；桌布刪掉的 Google 行程不再匯入，也不刪 Google
$p = Get-Plan @((New-Ev 'a' '2026-12-05' '10:00' '縣政府查核'), (New-Ev 'z' '2026-12-09' '' '私人')) $G @{ a = $m.a; c = $m.c } $false
Test-Check 'import.noUpload' ($p.counts.toGoogle -eq 0 -and $p.counts.delGoogle -eq 0)
Test-Check 'import.tombstone' ($p.map.c.x -eq $true -and $p.counts.toWallpaper -eq 0)
$p = Get-Plan @($L[0]) $G @{ a = $m.a; c = $p.map.c } $false
Test-Check 'import.tombstone.stays' ($p.counts.toWallpaper -eq 0 -and $p.map.c.x -eq $true)
# 11. 同步範圍外的舊行程：保留紀錄，不刪任何一邊
$old = @{ g = 'g9'; h = '2026-01-02|09:00|舊會議'; u = 'e9'; d = '2026-01-02'; s = $true }
$p = Get-Plan @((New-Ev 'o' '2026-01-02' '09:00' '舊會議')) @() @{ o = $old }
Test-Check 'outside.window' (@($p.localOps).Count -eq 0 -and @($p.googleOps).Count -eq 0 -and $p.map.o.g -eq 'g9')
# 12. 一次刪很多：標記為需要確認
$many = @{}; $gl = @(); 1..10 | ForEach-Object { $many["l$_"] = @{ g = "g$_"; h = "2026-12-1$($_ % 9)|09:00|會議$_"; u = "e$_"; d = '2026-12-10'; s = $true }; $gl += (New-Ev "g$_" '2026-12-10' '09:00' "會議$_" "e$_") }
$p = Get-Plan @() $gl $many
Test-Check 'risky' ($p.risky -eq $true -and $p.counts.delGoogle -eq 10)
# 13. 行程被移到同步範圍外後，桌布與 Google 都不會被誤刪
$p = Get-Plan @((New-Ev 'a' '2026-12-05' '10:00' '縣政府查核')) @() @{ a = @{ g = 'g1'; h = '2026-12-05|10:00|縣政府查核'; u = 'e1'; d = '2027-06-01'; s = $true } }
Test-Check 'moved.outside' (@($p.localOps).Count -eq 0 -and @($p.googleOps).Count -eq 0)

# 14. Google 活動與桌布格式互轉（含時區、整天、取消、過長名稱）
$bf = [Reflection.BindingFlags]'NonPublic,Static'
$js = New-Object System.Web.Script.Serialization.JavaScriptSerializer
function Get-Local($j) { [PlanetAi].GetMethod('GToLocal', $bf).Invoke($null, @(, $js.Deserialize($j, [Collections.Generic.Dictionary[string, object]]))) }
$e = Get-Local '{"id":"x1","etag":"\"e\"","status":"confirmed","summary":"與廠商談合約","start":{"dateTime":"2026-12-03T10:00:00+08:00"},"end":{"dateTime":"2026-12-03T11:30:00+08:00"}}'
Test-Check 'g2l.timed' ($e['date'] -eq '2026-12-03' -and $e['time'] -eq '10:00' -and $e['dur'] -eq 90 -and $e['title'] -eq '與廠商談合約')
$e = Get-Local '{"id":"x2","etag":"e","summary":"出差","start":{"dateTime":"2026-12-03T02:00:00Z"},"end":{"dateTime":"2026-12-03T03:00:00Z"}}'
Test-Check 'g2l.utc' ($e['date'] -eq '2026-12-03' -and $e['time'] -eq '10:00')
$e = Get-Local '{"id":"x3","etag":"e","summary":"","start":{"date":"2026-12-04"},"end":{"date":"2026-12-05"}}'
Test-Check 'g2l.allday' ($e['date'] -eq '2026-12-04' -and $e['time'] -eq '' -and $e['title'] -eq '（無標題）')
Test-Check 'g2l.cancelled' ($null -eq (Get-Local '{"id":"x4","status":"cancelled","start":{"date":"2026-12-04"}}'))
$e = Get-Local ('{"id":"x5","etag":"e","summary":"<b>' + ('長' * 60) + '</b>","start":{"date":"2026-12-04"}}')
Test-Check 'g2l.clean' ($e['title'].Length -eq 40 -and -not $e['title'].Contains('<'))
$f = [PlanetAi].GetMethod('GFromLocal', $bf)
$o = $f.Invoke($null, @('2026-12-03', '10:00', '台北開會', 90))
Test-Check 'l2g.timed' ($o['start']['dateTime'] -eq '2026-12-03T10:00:00+08:00' -and $o['end']['dateTime'] -eq '2026-12-03T11:30:00+08:00' -and $o['summary'] -eq '台北開會')
$o = $f.Invoke($null, @('2026-12-31', '', '跨年', 0))
Test-Check 'l2g.allday' ($o['start']['date'] -eq '2026-12-31' -and $o['end']['date'] -eq '2027-01-01')

[ordered]@{ pass = $script:pass; fail = $script:fail } | ConvertTo-Json -Compress

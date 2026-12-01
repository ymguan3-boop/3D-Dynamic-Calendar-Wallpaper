# 記憶保存期限測試（合成資料、暫存資料夾）：直接編譯 installer\PlanetMemory.cs 操作真的加密記憶檔。
# 檢查：永久保存不刪；1 個月 / 1 年 / 自訂天數只刪超過期限的內容；固定記憶（S）永遠不刪；重新載入後結果一致。
param([string]$Dir = (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)))
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition ([IO.File]::ReadAllText((Join-Path $Dir 'installer\PlanetMemory.cs'), [Text.Encoding]::UTF8)) -ReferencedAssemblies System.Security, System.Web.Extensions
$tmp = Join-Path $env:TEMP ('planet-keep-test-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force $tmp | Out-Null
$checks = [ordered]@{}
function Check($name, $ok, $detail) { $checks[$name] = [ordered]@{ pass = [bool]$ok; detail = "$detail" } }
function L([string[]]$t) { $l = New-Object 'System.Collections.Generic.List[string]'; foreach ($x in $t) { $l.Add($x) }; return ,$l }
function Count { return [PlanetMemory]::Stats()['items'] }
try {
  [PlanetMemory]::KeepDays = 0
  [PlanetMemory]::Init($tmp)
  # 各種年紀的記憶：今天、20 天、45 天、200 天、400 天前；另有一則 400 天前的固定記憶
  [void][PlanetMemory]::AddBatch((L @('今天說的喜好：喜歡喝熱可可')), 'A', 0)
  [void][PlanetMemory]::AddBatch((L @('二十天前：喜歡藍色')), 'B', 20)
  [void][PlanetMemory]::AddBatch((L @('四十五天前：想去花蓮')), 'B', 45)
  [void][PlanetMemory]::AddBatch((L @('兩百天前：在學吉他')), 'A', 200)
  [void][PlanetMemory]::AddBatch((L @('四百天前：喜歡下雨天')), 'B', 400)
  [void][PlanetMemory]::AddBatch((L @('四百天前的固定記憶：生日是三月十四日')), 'S', 400)
  Check 'setup_six_items' ((Count) -eq 6) (Count)

  [void][PlanetMemory]::Maintain($false)
  Check 'forever_keeps_all' ((Count) -eq 6) (Count)

  [PlanetMemory]::KeepDays = 365
  $r = [PlanetMemory]::Maintain($false)
  Check 'one_year_removes_only_older' (((Count) -eq 5) -and ($r['aged'] -eq 1)) "items=$(Count) aged=$($r['aged'])"

  [PlanetMemory]::KeepDays = 90
  $r = [PlanetMemory]::Maintain($false)
  Check 'custom_90_days' (((Count) -eq 4) -and ($r['aged'] -eq 1)) "items=$(Count) aged=$($r['aged'])"

  [PlanetMemory]::KeepDays = 30
  $r = [PlanetMemory]::Maintain($false)
  $left = @([PlanetMemory]::List($null, $null, 0, 50)['items'] | ForEach-Object { $_['text'] })
  Check 'one_month_removes_45_days' (((Count) -eq 3) -and ($r['aged'] -eq 1)) ($left -join ' / ')
  Check 'pinned_never_removed' (($left -join '|') -match '生日是三月十四日') ($left -join ' / ')
  Check 'recent_kept' ((($left -join '|') -match '熱可可') -and (($left -join '|') -match '藍色')) ($left -join ' / ')

  # 重新載入（模擬重開機）：刪掉的不會從備份回來
  [PlanetMemory]::Init($tmp)
  Check 'persisted_after_reload' ((Count) -eq 3) (Count)
  $bak = [IO.File]::ReadAllBytes((Join-Path $tmp 'memory\memory.bak')).Length -gt 0
  Check 'backup_written' $bak ''

  # 改回永久保存：不再刪除
  [PlanetMemory]::KeepDays = 0
  [void][PlanetMemory]::AddBatch((L @('一千天前：喜歡貓')), 'B', 1000)
  [void][PlanetMemory]::Maintain($false)
  Check 'forever_again_keeps_old' ((Count) -eq 4) (Count)
} finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
$fail = @($checks.Keys | Where-Object { -not $checks[$_].pass })
[ordered]@{ pass = ($fail.Count -eq 0); failed = $fail; checks = $checks } | ConvertTo-Json -Depth 4

# T04 long-term memory test (synthetic data only, temp folder, real 5/10/15/20 MB thresholds).
# Compiles installer\PlanetMemory.cs and drives it directly. Prints one JSON object with every check.
param([string]$Dir = (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)), [string]$Out = '')
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition ([IO.File]::ReadAllText((Join-Path $Dir 'installer\PlanetMemory.cs'), [Text.Encoding]::UTF8)) -ReferencedAssemblies System.Security, System.Web.Extensions
$tmp = Join-Path $env:TEMP ('planet-mem-test-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force $tmp | Out-Null
$log = New-Object System.Collections.Generic.List[string]
[PlanetMemory]::Log = [Action[string]] { param($m) $log.Add($m) }
$checks = [ordered]@{}; $steps = @()
function Check($name, $ok, $detail) { $checks[$name] = [ordered]@{ pass = [bool]$ok; detail = $detail } }
$rnd = New-Object Random 20261130
function RandText([int]$n) { $c = New-Object char[] $n; for ($i = 0; $i -lt $n; $i++) { $c[$i] = [char](0x4E00 + $rnd.Next(0, 20000)) }; return New-Object string (,$c) }
function Batch([int]$count, [int]$len, [string]$cat, [int]$age) { $l = New-Object 'System.Collections.Generic.List[string]'; for ($i = 0; $i -lt $count; $i++) { $l.Add((RandText $len)) }; return [PlanetMemory]::AddBatch($l, $cat, $age) }
function Snap($label) { $s = [PlanetMemory]::Stats(); $script:steps += [ordered]@{ step = $label; diskMB = [math]::Round($s['diskBytes'] / 1MB, 2); rawMB = [math]::Round($s['uncompressedBytes'] / 1MB, 2); items = $s['items']; S = $s['byCategory']['S']; A = $s['byCategory']['A']; B = $s['byCategory']['B']; C = $s['byCategory']['C']; D = $s['byCategory']['D'] }; return $s }
try {
  [PlanetMemory]::Init($tmp)
  # --- basic behaviour ---
  $secret = '測試用合成機密字串ZQX-7781'
  $r1 = [PlanetMemory]::Add("我的生日是三月十四日，$secret", $null, 'user', $true)
  Check 'classify_birthday_as_S' ([PlanetMemory]::Stats()['byCategory']['S'] -eq 1) $r1['id']
  [void][PlanetMemory]::Add('我喜歡喝無糖綠茶', $null, 'user', $true)
  $dup = [PlanetMemory]::Add('我喜歡喝無糖綠茶！', $null, 'user', $true)
  Check 'dedupe_on_write' ($dup['merged'] -eq $true) ($dup.Keys -join ',')
  $con = [PlanetMemory]::Add('我不喜歡喝無糖綠茶', $null, 'user', $true)
  Check 'conflict_needs_user' ($con.ContainsKey('conflict')) ($con.Keys -join ',')
  $rec = [PlanetMemory]::Recall('綠茶', 3)
  Check 'recall_relevant' ($rec.Count -ge 1 -and $rec[0]['text'] -match '綠茶') $rec.Count
  $bytes = [IO.File]::ReadAllBytes((Join-Path $tmp 'memory\memory.dat'))
  $asText = [Text.Encoding]::UTF8.GetString($bytes)
  Check 'encrypted_on_disk' (($asText -notmatch '綠茶') -and ($asText -notmatch 'ZQX-7781') -and $asText.StartsWith('PWMEM1') -and -not ($bytes[6] -eq 0x1f -and $bytes[7] -eq 0x8b)) 'header PWMEM1, no plaintext, no visible gzip header'
  # delete: gone from recall, from the main file and from the backup
  $del = [PlanetMemory]::Delete($r1['id'], $false)
  [PlanetMemory]::Init($tmp)
  $afterDel = [PlanetMemory]::Recall('生日 三月十四日', 5)
  Remove-Item (Join-Path $tmp 'memory\memory.dat') -Force
  [PlanetMemory]::Init($tmp)
  $fromBak = [PlanetMemory]::Recall('生日 三月十四日', 5)
  Check 'delete_not_recalled_even_from_backup' ($del -eq 1 -and $afterDel.Count -eq 0 -and $fromBak.Count -eq 0 -and [PlanetMemory]::Stats()['items'] -ge 2) "deleted=$del afterRestart=$($afterDel.Count) backupOnly=$($fromBak.Count)"
  # corrupted main file: last valid copy is used
  [void][PlanetMemory]::Add('我家的貓叫做麻糬', 'A', 'user', $true)
  [IO.File]::WriteAllBytes((Join-Path $tmp 'memory\memory.dat'), [byte[]](1..64))
  [PlanetMemory]::Init($tmp)
  Check 'recover_from_backup_after_corruption' ([PlanetMemory]::Stats()['items'] -ge 2 -and $log.Contains('memory.recovered_from_backup')) ([PlanetMemory]::Stats()['items'])
  [void][PlanetMemory]::Delete($null, $true)

  # --- thresholds with real sizes ---
  $pinned = @('結婚紀念日是六月一日', '對花生過敏，千萬別忘', '媽媽生日是九月九日')
  foreach ($p in $pinned) { [void][PlanetMemory]::Add($p, 'S', 'user', $true) }
  [void](Batch 300 40 'D' 10)                                     # expired temporary notes
  [void](Batch 200 30 'C' 20)                                     # repeated small talk
  $null = Snap 'start'
  $age = 60; $dupDone = $false
  while ([PlanetMemory]::DiskBytes() -lt 11MB) {
    [void](Batch 1500 300 'B' $age); $age--; $null = Snap ('B batch, age ' + ($age + 1) + ' days')
    if (-not $dupDone -and [PlanetMemory]::DiskBytes() -ge 5MB) {
      # 200 copies of the same greeting written past the de-duplication check (as an old file might contain)
      $same = New-Object 'System.Collections.Generic.List[string]'; for ($i = 0; $i -lt 200; $i++) { $same.Add('早安呀今天也要加油喔') }
      [void][PlanetMemory]::AddBatch($same, 'B', 2); $dupDone = $true
      # 寫入後超過 5 MB 會自動整理：200 則相同內容應合併成 1 則，次數累計 200
      $same1 = @([PlanetMemory]::List($null, 'B', 0, 100000)['items'] | Where-Object { $_['text'] -eq '早安呀今天也要加油喔' })
      Check 'dedupe_at_5MB' ($same1.Count -eq 1 -and $same1[0]['count'] -ge 200) ("copies=" + $same1.Count + " count=" + $same1[0]['count'] + (" at {0:N1} MB" -f ([PlanetMemory]::DiskBytes() / 1MB)))
    }
  }
  $s10 = Snap 'after crossing 10 MB'
  Check 'expired_D_removed' ($s10['byCategory']['D'] -eq 0) ($s10['byCategory']['D'])
  $bItems = [PlanetMemory]::List($null, 'B', 0, 100000)['items']
  $oldRaw = @($bItems | Where-Object { $_['source'] -ne 'summary' -and [DateTime]::Parse($_['created']).ToUniversalTime() -lt [DateTime]::UtcNow.AddDays(-14) }).Count
  $digests = @($bItems | Where-Object { $_['source'] -eq 'summary' }).Count
  Check 'old_chat_summarised_at_10MB' ($oldRaw -eq 0 -and $digests -gt 0) ("old unsummarised=$oldRaw digests=$digests" + (" disk {0:N1} MB" -f ($s10['diskBytes'] / 1MB)))
  # important memories: cannot be summarised or evicted, so the cap must refuse new writes
  $guard = 0
  while (-not [PlanetMemory]::Stats()['full'] -and $guard -lt 40) { [void](Batch 1500 300 'A' 1); $guard++; $null = Snap 'A batch' }
  $full = [PlanetMemory]::Add('這是一則新的一般記憶', 'B', 'user', $true)
  $sFull = Snap 'cap reached'
  Check 'cap_refuses_writes' ($full['error'] -eq 'memory_full' -and $sFull['diskBytes'] -le [PlanetMemory]::Cap) ("error=" + $full['error'] + (" disk {0:N1} MB" -f ($sFull['diskBytes'] / 1MB)))
  $left = [PlanetMemory]::List($null, 'S', 0, 50)['total']
  Check 'S_memories_kept' ($left -eq $pinned.Count) $left
  Check 'B_and_C_evicted_first' ($sFull['byCategory']['B'] -eq 0 -and $sFull['byCategory']['C'] -eq 0) ("B=" + $sFull['byCategory']['B'] + " C=" + $sFull['byCategory']['C'])
  [PlanetMemory]::Init($tmp)
  $re = Snap 'restart'
  Check 'restart_keeps_state' ($re['items'] -eq $sFull['items']) ("$($re['items']) vs $($sFull['items'])")
  $leak = @($log | Where-Object { $_ -match '綠茶|麻糬|ZQX|紀念日|過敏' })
  Check 'logs_have_no_content' ($leak.Count -eq 0) ($log | Select-Object -Unique)
  $exp = [PlanetMemory]::Export('long-pass-phrase-123')
  Check 'export_is_encrypted' ($exp -match 'AES-256-CBC' -and $exp -notmatch '紀念日|過敏') ("{0:N1} MB" -f ($exp.Length / 1MB))
} finally {
  $result = [ordered]@{ passed = @($checks.Values | Where-Object { $_.pass }).Count; total = $checks.Count; checks = $checks; steps = $steps; log = @($log | Select-Object -Unique) }
  $json = ConvertTo-Json $result -Depth 5
  if ($Out) { [IO.File]::WriteAllText($Out, $json, (New-Object Text.UTF8Encoding $false)) }
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
  "passed $($result.passed) / $($result.total); temp removed: $(-not (Test-Path $tmp))"
}

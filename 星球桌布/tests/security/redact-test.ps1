# Outgoing-text redaction test (synthetic values only). Compiles the service and calls PlanetAi.Redact.
param([string]$Dir = (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)))
$t = [IO.File]::ReadAllText((Join-Path $Dir 'installer\lpw.ps1'), [Text.Encoding]::UTF8)
$a = $t.IndexOf("`$lpwSource = @'"); $a = $t.IndexOf("`n", $a) + 1; $b = $t.IndexOf("`n'@", $a)
$src = $t.Substring($a, $b - $a); foreach ($f in 'PlanetAi.cs', 'PlanetMemory.cs') { $src += "`n" + [IO.File]::ReadAllText((Join-Path $Dir "installer\$f"), [Text.Encoding]::UTF8) }
$lines = $src -split "`r?`n"
$usings = @($lines | Where-Object { $_ -match '^using [A-Za-z0-9_.]+;\s*$' } | ForEach-Object { $_.Trim() } | Sort-Object -Unique)
Add-Type -TypeDefinition (($usings + @($lines | Where-Object { $_ -notmatch '^using [A-Za-z0-9_.]+;\s*$' })) -join "`n") -ReferencedAssemblies System.Security, System.Web.Extensions
$cases = @(
  @{ text = [string]::Concat([char]0x6211, 'A123456789'); hits = 1 },
  @{ text = 'call 0912-345-678 or 02-27654321'; hits = 2 },
  @{ text = 'key gsk_abcdefghijklmnopqrstuvwx and sk-ABCDEFGHIJKLMNOPQRST'; hits = 2 },
  @{ text = 'mail test.user@example.com'; hits = 1 },
  @{ text = 'card 4111 1111 1111 1111'; hits = 1 },
  @{ text = 'tomorrow 3pm meeting, room 301'; hits = 0 }
)
$pass = 0
foreach ($c in $cases) { $h = 0; $out = [PlanetAi]::Redact($c.text, [ref]$h); $ok = $h -eq $c.hits; if ($ok) { $pass++ }; "{0}  hits={1} expected={2}  -> {3}" -f $(if ($ok) { 'PASS' } else { 'FAIL' }), $h, $c.hits, $out }
"redaction: $pass / $($cases.Count)"

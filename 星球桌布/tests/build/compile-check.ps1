# Compile the wallpaper host (lpw.ps1 embedded C#) together with installer\*.cs, exactly as lpw.ps1 does at start-up.
param([string]$Dir = (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)))
$t = [IO.File]::ReadAllText((Join-Path $Dir 'installer\lpw.ps1'), [Text.Encoding]::UTF8)
$a = $t.IndexOf("`$lpwSource = @'"); $a = $t.IndexOf("`n", $a) + 1
$b = $t.IndexOf("`n'@", $a)
$src = $t.Substring($a, $b - $a)
foreach ($f in 'PlanetAi.cs', 'PlanetMemory.cs') { $src += "`n" + [IO.File]::ReadAllText((Join-Path $Dir "installer\$f"), [Text.Encoding]::UTF8) }
$lines = $src -split "`r?`n"
$usings = @($lines | Where-Object { $_ -match '^using [A-Za-z0-9_.]+;\s*$' } | ForEach-Object { $_.Trim() } | Sort-Object -Unique)
$code = @($lines | Where-Object { $_ -notmatch '^using [A-Za-z0-9_.]+;\s*$' })
try { Add-Type -TypeDefinition (($usings + $code) -join "`n") -ReferencedAssemblies System.Security, System.Web.Extensions -ErrorAction Stop; 'COMPILED' }
catch { 'FAILED'; $_.Exception.Errors | Select-Object -First 20 | ForEach-Object { "$($_.Line): $($_.ErrorText)" } }

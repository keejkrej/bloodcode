# The browser panel with a real page, on demo data: as a user and as an agent, see desktop/src/shell/live_preview.blood.
param([Parameter(Mandatory)][string]$Package, [Parameter(Mandatory)][string]$Out)
. "$PSScriptRoot\lib\app.ps1"
$port = 48731
$app = Join-Path $Package 'app\Bloodcode.exe'
New-Item -ItemType Directory -Force "$Out\up" | Out-Null
Set-Content -LiteralPath "$Out\up\one.txt" one
Set-Content -LiteralPath "$Out\up\two.txt" two
# A way out of the thread's folder, which an agent may not take.
New-Item -ItemType SymbolicLink -Force -Path "$Out\up\out.txt" -Target "$env:SystemRoot\System32\drivers\etc\hosts" | Out-Null
$page = Start-Process node -ArgumentList "`"$PSScriptRoot\..\..\..\desktop\src\shell\preview_page.mjs`"", $port -PassThru -NoNewWindow -RedirectStandardOutput "$Out\page.log"
try {
  Wait-For 'test page' { (Get-Content -LiteralPath "$Out\page.log" -Raw) -match 'ready' } 20 $page | Out-Null
  # Out of sight, as on a computer in use, and then in front of the screen's pictures.
  foreach ($seen in $false, $true) {
    $shots = (New-Item -ItemType Directory -Force "$Out\$(if ($seen) { 'seen' } else { 'unseen' })").FullName
    Copy-Item -Recurse "$Out\up" "$shots\up"
    $env:BLOODCODE_TEST_SEEN = if ($seen) { '1' } else { $null }
    # The check puts its folder into JSON as it is.
    $p = Start-Process -FilePath $app -ArgumentList '--base-dir', "`"$shots\home`"", '--preview-test', "`"$($shots -replace '\\', '/')`"", '--project', "http://127.0.0.1:$port/" -PassThru -RedirectStandardError "$shots\app.log" -RedirectStandardOutput "$shots\app.out"
    $null = $p.Handle
    for ($i = 1; $i -le 150 -and -not $p.HasExited; $i++) { Start-Sleep -Seconds 1; if ($seen -and $i -le 40) { try { Save-Screen ("$shots\screen-{0:d2}.png" -f $i) } catch { Write-Output "no picture: $_" } } }
    if (-not $p.HasExited) { $p.Kill(); throw 'It does not end.' }
    $told = Get-Content -LiteralPath "$shots\app.log" -Raw
    Write-Output $told
    if ($told -match '(?m)^FAIL') { throw 'A step failed.' }
    if ($told -notmatch '(?m)^ok   the browser panel closes') { throw 'The check did not reach its end.' }
    if ($told -notmatch '(?m)^ok   a film of the page: (.+?)\r?$') { throw 'No film.' }
    Move-Item -LiteralPath $Matches[1] "$shots\page-film.mp4"
    Pass "the panel works $(if ($seen) { 'on the screen' } else { 'out of sight' }), and the film is there"
  }
  if ((Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$port/cookies").Content -notmatch '^\[""') { throw 'Cookies came with the first visit.' }
  Pass 'the first visit brought no cookies'
} finally {
  $env:BLOODCODE_TEST_SEEN = $null
  if (-not $page.HasExited) { $page.Kill() }
}

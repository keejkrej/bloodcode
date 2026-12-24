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
  # The check puts this folder into JSON as it is.
  $run = Invoke-App $app @('--base-dir', "$Out\home", '--preview-test', ($Out -replace '\\', '/'), '--project', "http://127.0.0.1:$port/") $Out 150
  Write-Output $run.Out $run.Err
  if ($run.Err -match '(?m)^FAIL') { throw 'A step failed.' }
  if ($run.Err -notmatch '(?m)^ok   the browser panel closes') { throw 'The check did not reach its end.' }
  if ($run.Err -notmatch '(?m)^ok   a film of the page: (.+?)\r?$') { throw 'No film.' }
  Move-Item -LiteralPath $Matches[1] "$Out\page-film.mp4"
  Pass 'the film is there'
  if ((Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$port/cookies").Content -notmatch '^\[""') { throw 'Cookies came with the first visit.' }
  Pass 'the first visit brought no cookies'
} finally { if (-not $page.HasExited) { $page.Kill() } }

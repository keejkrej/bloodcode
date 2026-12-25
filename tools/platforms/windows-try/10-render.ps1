# The command-line modes write to the caller, and demo screens are drawn without a window.
param([Parameter(Mandatory)][string]$Package, [Parameter(Mandatory)][string]$Out)
. "$PSScriptRoot\lib\app.ps1"
$app = Join-Path $Package 'app\Bloodcode.exe'
$r = Invoke-App $app @('--states') $Out
if ($r.ExitCode -ne 0 -or $r.Out -notmatch '(?m)^home\r?$') { throw "--states ended with $($r.ExitCode): $($r.Out) $($r.Err)" }
$states = $r.Out -split '\r?\n' | Where-Object { $_ }
Pass "--states lists $($states.Count) screens"
$r = Invoke-App $app @('--headless-render', "$Out\none.png", '--state', 'no-such-state') $Out
if ($r.ExitCode -ne 1 -or $r.Err -notmatch 'could not draw') { throw "An unknown state gave $($r.ExitCode): $($r.Err)" }
Pass 'an unknown state is refused with a message'
foreach ($state in @('home', 'home-light', 'changes', 'settings', 'appearance', 'terminal', 'fleet', 'palette', 'environments', 'narrow',
    'menu', 'panel-editors', 'panel-details', 'set-voice', 'keybindings', 'typography-list', 'care-about', 'care-welcome', 'care-maintenance', 'chat-markdown', 'account-out', 'access', 'code-projects', 'code-action', 'work', 'browser-menu', 'code-worktrees',
    'hub-list', 'hub-pull', 'hub-issue', 'usage-limits', 'usage-cost', 'palette-folders', 'set-tools')) {
  if ($state -replace '-light$' -notin $states) { continue }
  $png = Join-Path $Out "$state.png"
  $r = Invoke-App $app @('--headless-render', $png, '--state', $state) $Out
  if ($r.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $png)) { throw "$state ended with $($r.ExitCode): $($r.Err)" }
  $colors = Measure-Colors $png
  if ($colors -lt 12) { throw "$state has only $colors colors." }
  Pass "$state, $colors colors"
}

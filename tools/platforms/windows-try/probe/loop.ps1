# Probe: builds loop.c with Blood's own window code, as it is or changed, and runs it for $Minutes.
param([string]$Variant, [int]$Minutes = 5)
$ErrorActionPreference = 'Continue'
$out = (New-Item -ItemType Directory -Force "$PSScriptRoot\..\..\..\..\out\results").FullName
Set-Location $out
curl.exe -sSL -o "$env:RUNNER_TEMP\b.tgz" https://github.com/anomalyco/blood/archive/refs/tags/v0.0.20.tar.gz
if ((Get-FileHash "$env:RUNNER_TEMP\b.tgz").Hash -ne 'ee48197252905f41114dc404829003abcb0844068f9421e1e322a24b44e2b949') { throw 'not the expected file' }
& "$env:SystemRoot\System32\tar.exe" -xf "$env:RUNNER_TEMP\b.tgz" -C $env:RUNNER_TEMP blood-0.0.20/pkg/ui
$ui = "$env:RUNNER_TEMP\blood-0.0.20\pkg\ui"
function Edit([string]$File, [string]$From, [string]$To) {
  $text = [IO.File]::ReadAllText("$ui\win\$File")
  if (-not $text.Contains($From)) { throw "$File has no $From" }
  [IO.File]::WriteAllText("$ui\win\$File", $text.Replace($From, $To))
}
$wait = '(void)WaitForSingleObject(g->fence_ev, INFINITE);'
if ($Variant -match 'patched') { Edit 'd3d12_win.c' $wait 'for (int i_ = 0; i_ < 50 && ID3D12Fence_GetCompletedValue(g->fence) < val; i_++) (void)WaitForSingleObject(g->fence_ev, 100u);' }
if ($Variant -match 'idle') {
  Edit 'd3d12_win.c' 'void ui_gpu_destroy(UiGpu *g) {' "void ui_gpu_idle(UiGpu *g) { if (g) wait_gpu_idle(g); }`nvoid ui_gpu_destroy(UiGpu *g) {"
  Edit 'shell_win.c' "    release_dcomp(s);`n`n    if (s->gpu) {" "    extern void ui_gpu_idle(UiGpu *g);`n    ui_gpu_idle(s->gpu);`n    release_dcomp(s);`n`n    if (s->gpu) {"
}
if ($Variant -match 'after') {
  Edit 'shell_win.c' "    release_dcomp(s);`n`n    if (s->gpu) {`n        ui_gpu_destroy(s->gpu);`n        s->gpu = NULL;`n    }" "    if (s->gpu) {`n        ui_gpu_destroy(s->gpu);`n        s->gpu = NULL;`n    }`n    release_dcomp(s);"
}
& clang -std=c23 -O1 -g -gcodeview -w -DWIN32_LEAN_AND_MEAN -DNOMINMAX -DUNICODE -D_UNICODE -DCOBJMACROS -D_CRT_SECURE_NO_WARNINGS "-I$ui\win" "-I$ui\mac" "-I$ui" `
  "$PSScriptRoot\loop.c" "$ui\win\d3d12_win.c" "$ui\win\shell_win.c" "$ui\win\text_win.c" "$ui\win\uia_win.c" -o loop.exe `
  -ld3d12 -ldxgi -ldwrite -ldcomp -ldwmapi -limm32 -lole32 -loleaut32 -ldxguid -luser32 -lgdi32 -luiautomationcore -lshell32 2>&1 | Select-Object -Last 30
if ($LASTEXITCODE) { exit 1 }
@'
.symfix
.reload
~*kv 40
uf d3d10warp!Task_DMA_Start
!handle 0 f Event
!handle 0 f Semaphore
!handle 0 0
qd
'@ | Set-Content stacks.cdb -Encoding ASCII
$env:BLOOD_UI_FORCE_WARP = '1'
$cdb = "${env:ProgramFiles(x86)}\Windows Kits\10\Debuggers\x64\cdb.exe"
foreach ($mode in 0, 1, 2, 3) {
  $end = [DateTime]::UtcNow.AddMinutes($Minutes); $runs = 0; $hangs = 0
  while ([DateTime]::UtcNow -lt $end) {
    $runs++
    & .\loop.exe 300 $cdb $mode > "run-$mode-$runs.txt" 2>&1
    $code = $LASTEXITCODE
    if ($code -eq 7) { $hangs++ }
    "mode $mode run ${runs}: exit code $code; $(Select-String -Path "run-$mode-$runs.txt" -Pattern '^HANG|closed after|longest|no window' | Select-Object -Last 2 | ForEach-Object Line | Join-String -Separator '; ')"
    if ($code -ne 7 -or $hangs -gt 1) { Remove-Item "run-$mode-$runs.txt" }
  }
  "== $Variant, mode $mode`: $hangs hangs in $runs runs of 300 windows"
}

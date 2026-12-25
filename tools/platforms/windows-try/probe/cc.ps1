# Probe: what Microsoft's own headers and clang say to each C file of the app.
$ErrorActionPreference = 'Continue'
$root = (Resolve-Path "$PSScriptRoot\..\..\..\..").Path
$script = Get-Content -Raw "$root\tools\platforms\sysroot-windows.sh"
$version = [regex]::Match($script, 'microsoft\.web\.webview2\.([0-9.]+)\.nupkg').Groups[1].Value
curl.exe -sSL -o "$env:RUNNER_TEMP\w.zip" "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg"
New-Item -ItemType Directory -Force "$env:RUNNER_TEMP\w" | Out-Null
& "$env:SystemRoot\System32\tar.exe" -xf "$env:RUNNER_TEMP\w.zip" -C "$env:RUNNER_TEMP\w" build/native/include/WebView2.h
Copy-Item "$env:RUNNER_TEMP\w\build\native\include\WebView2.h" "$root\desktop\src\shell\"
$package = Get-Content -Raw "$root\desktop\package.blood"
$files = [regex]::Matches([regex]::Match($package, 'windows: Link \{\s*c_sources: \[([^\]]*)\]').Groups[1].Value, '"([^"]+)"') | ForEach-Object { $_.Groups[1].Value }
foreach ($f in $files) {
  "=== $f"
  & clang -c -std=c23 -Wall -Wextra -DUNICODE -D_UNICODE -DCOBJMACROS -D__INTRIN_H -include emmintrin.h -ferror-limit=0 "$root\desktop\$f" -o "$env:RUNNER_TEMP\x.obj" 2>&1 | Select-Object -First 150
  "exit $LASTEXITCODE"
}

@echo off
rem Runs the tests of the named folders with Blood 0.0.21 and this machine's Visual Studio. usage: tests.cmd FOLDER...
rem What they say is also in out\results\tests-FIRST_FOLDER.log.
setlocal
for /f "usebackq delims=" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "VS=%%i"
call "%VS%\VC\Auxiliary\Build\vcvars64.bat" || exit /b 1
set "PATH=%ProgramFiles%\NASM;%PATH%"
set "BLOODCODE_TEST=%*"
set "RESULTS=%~dp0..\..\..\..\out\results"
if not exist "%RESULTS%" mkdir "%RESULTS%"
set "LOG=%1"
set "LOG=%RESULTS%\tests-%LOG:/=-%.log"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\..\build.ps1" > "%LOG%" 2>&1
set "CODE=%ERRORLEVEL%"
type "%LOG%"
exit /b %CODE%

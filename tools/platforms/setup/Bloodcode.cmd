@echo off
rem Starts the server, which opens the browser. If one is already running, shows how to open that one.
title Bloodcode
set "server=%USERPROFILE%\.bloodcode\bin\bloodcode.exe"
"%server%"
if errorlevel 1 "%server%" pair
pause

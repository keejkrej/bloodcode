; The Windows installer, for the current user only. It unpacks the checked package and lets the package's own
; install.ps1 put the server and the app into %USERPROFILE%\.bloodcode\bin, then adds a Start menu entry for the app,
; the bloodcode:// links and an uninstaller. An installation that opened the browser becomes the app this way too.
; The data in %USERPROFILE%\.bloodcode stays when Bloodcode is uninstalled. Made by build.sh. /S runs it silently.
; Exit code 2: not installed, and the programs are as they were. 3: installed, but the background service was not updated.
Unicode true
!include MUI2.nsh
!include LogicLib.nsh
!include x64.nsh

Name "Bloodcode"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\Bloodcode"
RequestExecutionLevel user
SetCompressor /SOLID lzma
ManifestDPIAware true
BrandingText "Bloodcode ${VERSION} (unofficial)"
VIProductVersion "${VERSION}.0"
VIAddVersionKey ProductName "Bloodcode"
VIAddVersionKey ProductVersion "${VERSION}"
VIAddVersionKey FileVersion "${VERSION}"
VIAddVersionKey FileDescription "Bloodcode installer"
VIAddVersionKey LegalCopyright "Unofficial. Not made or supported by the makers of T3 Code."

!define LINKS "Software\Classes\bloodcode"
!define BIN "$PROFILE\.bloodcode\bin"
!define APP "${BIN}\app\Bloodcode.exe"
!define POWERSHELL '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File'
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Bloodcode"
!define MUI_ICON "bloodcode.ico"
!define MUI_UNICON "bloodcode.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_NOAUTOCLOSE
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Open Bloodcode"
!define MUI_FINISHPAGE_RUN_FUNCTION Start
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "Bloodcode needs 64-bit Windows." /SD IDOK
    Abort
  ${EndIf}
FunctionEnd

Function Start
  ExecShell "" "$SMPROGRAMS\Bloodcode.lnk"
FunctionEnd

; Ends the app and a server started by hand, which cannot be replaced while they run. Leaves "no" in $0 when
; something goes on running. Without a person, nothing is ended by force.
!macro STOP un
Function ${un}Stop
  InitPluginsDir
  File "/oname=$PLUGINSDIR\stop.ps1" "stop.ps1"
  ; PowerShell 7 leaves its own modules here, which Windows PowerShell cannot load.
  System::Call 'kernel32::SetEnvironmentVariable(t "PSModulePath", p 0)'
  nsExec::ExecToLog '${POWERSHELL} "$PLUGINSDIR\stop.ps1" -Folder "${BIN}" -Support "$INSTDIR" -Check'
  Pop $0
  ${If} $0 != 3
    Return
  ${EndIf}
  MessageBox MB_ICONINFORMATION|MB_OKCANCEL "Bloodcode is open. It has to close now, and agents that work in it stop." /SD IDOK IDOK close
  StrCpy $0 "no"
  Return
  close:
  nsExec::ExecToLog '${POWERSHELL} "$PLUGINSDIR\stop.ps1" -Folder "${BIN}" -Support "$INSTDIR"'
  Pop $0
  ${If} $0 == 0
    Return
  ${EndIf}
  MessageBox MB_ICONEXCLAMATION|MB_YESNO "Bloodcode or its server is still running. End it now?" /SD IDNO IDYES force
  StrCpy $0 "no"
  Return
  force:
  nsExec::ExecToLog '${POWERSHELL} "$PLUGINSDIR\stop.ps1" -Folder "${BIN}" -Support "$INSTDIR" -Force'
  Pop $0
  ${If} $0 != 0
    StrCpy $0 "no"
  ${EndIf}
FunctionEnd
!macroend
!insertmacro STOP ""
!insertmacro STOP "un."

Section
  Call Stop
  ${If} $0 == "no"
    SetErrorLevel 2
    MessageBox MB_ICONSTOP "Bloodcode is still running, so nothing was changed. Close it and run this installer again." /SD IDOK
    Abort
  ${EndIf}
  SetOutPath "$PLUGINSDIR\package"
  File /r "${PACKAGE}/*"
  SetOutPath "$PLUGINSDIR"
  nsExec::ExecToLog '${POWERSHELL} "$PLUGINSDIR\package\install.ps1"'
  Pop $0
  ${If} $0 != 0
    SetErrorLevel 2
    MessageBox MB_ICONSTOP "Bloodcode could not be installed. The details show the reason." /SD IDOK
    Abort
  ${EndIf}

  ; A background service runs its own copy of the program. Update it, but never set one up.
  ${If} ${FileExists} "$LOCALAPPDATA\bloodcode\bloodcode-task.xml"
    DetailPrint "Updating the background service. This can take a few minutes."
    nsExec::ExecToLog '"$PROFILE\.bloodcode\bin\bloodcode.exe" service install'
    Pop $0
    ${If} $0 != 0
      SetErrorLevel 3
      MessageBox MB_ICONEXCLAMATION "Bloodcode was installed, but its background service still runs the old version. The details show the reason. To try again, run: bloodcode service install" /SD IDOK
    ${EndIf}
  ${EndIf}

  SetOutPath "$INSTDIR"
  ; The version for the browser had these.
  Delete "Bloodcode.cmd"
  Delete "bloodcode.ico"
  WriteUninstaller "$INSTDIR\uninstall.exe"
  SetOutPath "$PROFILE"
  CreateShortcut "$SMPROGRAMS\Bloodcode.lnk" "${APP}"
  WriteRegStr HKCU "${LINKS}" "" "URL:Bloodcode"
  WriteRegStr HKCU "${LINKS}" "URL Protocol" ""
  WriteRegStr HKCU "${LINKS}\DefaultIcon" "" '"${APP}",0'
  WriteRegStr HKCU "${LINKS}\shell\open\command" "" '"${APP}" "%1"'
  WriteRegStr HKCU "${KEY}" DisplayName "Bloodcode"
  WriteRegStr HKCU "${KEY}" DisplayVersion "${VERSION}"
  WriteRegStr HKCU "${KEY}" DisplayIcon "${APP}"
  WriteRegStr HKCU "${KEY}" UninstallString '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "${KEY}" QuietUninstallString '"$INSTDIR\uninstall.exe" /S'
  WriteRegDWORD HKCU "${KEY}" NoModify 1
  WriteRegDWORD HKCU "${KEY}" NoRepair 1
SectionEnd

Section Uninstall
  StrCpy $1 "${BIN}"
  ${If} ${FileExists} "$1\.bloodcode-server-v1"
    Call un.Stop
    ${If} $0 == "no"
      SetErrorLevel 2
      MessageBox MB_ICONSTOP "Bloodcode is still running, so nothing was removed. Close it and try again." /SD IDOK
      Abort
    ${EndIf}
    ; Does nothing when there is no background service.
    ${If} ${FileExists} "$1\bloodcode.exe"
      nsExec::ExecToLog '"$1\bloodcode.exe" service uninstall'
      Pop $0
      ${If} $0 != 0
        MessageBox MB_ICONEXCLAMATION|MB_YESNO|MB_DEFBUTTON2 "The background service could not be checked or removed. The details show the reason. Remove Bloodcode anyway? A scheduled task named bloodcode may remain." /SD IDNO IDYES anyway
        SetErrorLevel 2
        Abort
        anyway:
      ${EndIf}
    ${EndIf}
    ; A running program cannot be deleted. Find that out before removing the rest.
    ClearErrors
    Delete "$1\bloodcode.exe"
    ${If} ${Errors}
      SetErrorLevel 2
      MessageBox MB_ICONSTOP "Bloodcode is still running. Close its window and try again." /SD IDOK
      Abort
    ${EndIf}
    RMDir /r "$1"
    ${If} ${FileExists} "$1\*.*"
      ; Without its mark, the installer would take the rest of the folder for something else.
      FileOpen $2 "$1\.bloodcode-server-v1" w
      FileWrite $2 "Bloodcode server"
      FileClose $2
      SetErrorLevel 2
      MessageBox MB_ICONSTOP "Something still uses the folder $1. Close it and try again." /SD IDOK
      Abort
    ${EndIf}
  ${EndIf}
  ; The previous programs that updates kept.
  FindFirst $2 $3 "$PROFILE\.bloodcode\.install.*"
  ${DoWhile} $3 != ""
    ${If} ${FileExists} "$PROFILE\.bloodcode\$3\previous\.bloodcode-server-v1"
      RMDir /r "$PROFILE\.bloodcode\$3\previous"
      RMDir "$PROFILE\.bloodcode\$3"
    ${EndIf}
    FindNext $2 $3
  ${Loop}
  FindClose $2
  Delete "$SMPROGRAMS\Bloodcode.lnk"
  ReadRegStr $0 HKCU "${LINKS}\shell\open\command" ""
  ${If} $0 == '"${APP}" "%1"'
    DeleteRegKey HKCU "${LINKS}"
  ${EndIf}
  ; The name under which the app's notifications were shown.
  DeleteRegKey HKCU "Software\Classes\AppUserModelId\Bloodcode"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${KEY}"
SectionEnd

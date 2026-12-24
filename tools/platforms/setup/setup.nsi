; The Windows installer, for the current user only. It unpacks the checked package and lets the package's own
; install.ps1 put the server into %USERPROFILE%\.bloodcode\bin, then adds a Start menu entry and an uninstaller.
; The data in %USERPROFILE%\.bloodcode stays when Bloodcode is uninstalled. Made by build.sh. /S runs it silently.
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

!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Bloodcode"
!define MUI_ICON "bloodcode.ico"
!define MUI_UNICON "bloodcode.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_NOAUTOCLOSE
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Start Bloodcode and open it in the browser"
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

Section
  InitPluginsDir
  SetOutPath "$PLUGINSDIR\package"
  File /r "${PACKAGE}/*"
  SetOutPath "$PLUGINSDIR"
  ; PowerShell 7 leaves its own modules here, which Windows PowerShell cannot load.
  System::Call 'kernel32::SetEnvironmentVariable(t "PSModulePath", p 0)'
  nsExec::ExecToLog '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\package\install.ps1"'
  Pop $0
  ${If} $0 != 0
    SetErrorLevel 2
    MessageBox MB_ICONSTOP "Bloodcode could not be installed. If it is running, close its window and try again. The details show the reason." /SD IDOK
    Abort
  ${EndIf}

  SetOutPath "$INSTDIR"
  File "Bloodcode.cmd"
  File "bloodcode.ico"
  WriteUninstaller "$INSTDIR\uninstall.exe"
  SetOutPath "$PROFILE"
  CreateShortcut "$SMPROGRAMS\Bloodcode.lnk" "$INSTDIR\Bloodcode.cmd" "" "$INSTDIR\bloodcode.ico"
  WriteRegStr HKCU "${KEY}" DisplayName "Bloodcode"
  WriteRegStr HKCU "${KEY}" DisplayVersion "${VERSION}"
  WriteRegStr HKCU "${KEY}" DisplayIcon "$INSTDIR\bloodcode.ico"
  WriteRegStr HKCU "${KEY}" UninstallString '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "${KEY}" QuietUninstallString '"$INSTDIR\uninstall.exe" /S'
  WriteRegDWORD HKCU "${KEY}" NoModify 1
  WriteRegDWORD HKCU "${KEY}" NoRepair 1
SectionEnd

Section Uninstall
  StrCpy $1 "$PROFILE\.bloodcode\bin"
  ${If} ${FileExists} "$1\.bloodcode-server-v1"
    ; Does nothing when there is no background service.
    nsExec::ExecToLog '"$1\bloodcode.exe" service uninstall'
    Pop $0
    ${If} $0 != 0
      SetErrorLevel 2
      MessageBox MB_ICONSTOP "The background service could not be removed, so nothing was uninstalled. The details show the reason." /SD IDOK
      Abort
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
  ${EndIf}
  Delete "$SMPROGRAMS\Bloodcode.lnk"
  Delete "$INSTDIR\Bloodcode.cmd"
  Delete "$INSTDIR\bloodcode.ico"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${KEY}"
SectionEnd

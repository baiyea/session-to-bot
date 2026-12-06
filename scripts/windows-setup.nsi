; Temporary installer scope probe for Issue 7
Unicode true
RequestExecutionLevel user
SetCompressor /SOLID lzma
!include "MUI2.nsh"
!include "x64.nsh"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APPID}"
!define RETAINED "Software\${APPID}\RetainedDirectory"
!define ICON "$INSTDIR\app\dist\tray\assets\tray.ico"
Name "SessionToBot"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\SessionToBot Desktop"
InstallDirRegKey HKCU "${KEY}" "InstallLocation"
VIProductVersion "${VERSION}.0"
VIAddVersionKey ProductName "SessionToBot"
VIAddVersionKey ProductVersion "${VERSION}"
VIAddVersionKey FileDescription "SessionToBot Setup"
VIAddVersionKey FileVersion "${VERSION}"
VIAddVersionKey LegalCopyright "SessionToBot contributors"

!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TEXT "将为当前 Windows 用户安装 SessionToBot ${VERSION}。$\r$\n$\r$\n安装前请先从系统托盘退出旧版。机器人配置和消息记录会保留。"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\SessionToBot.exe"
!define MUI_FINISHPAGE_RUN_NOTCHECKED
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

!macro Fail reason
  MessageBox MB_ICONSTOP|MB_OK "${reason}" /SD IDOK
  SetErrorLevel 1
  Abort
!macroend

; Never terminate another instance or silently skip an in-use executable.
!macro CheckUnlocked file
  ${If} ${FileExists} "$INSTDIR\${file}"
    ClearErrors
    FileOpen $1 "$INSTDIR\${file}" a
    ${If} ${Errors}
      !insertmacro Fail "程序文件正在使用或无法写入。请从系统托盘退出 SessionToBot，然后重试。"
    ${EndIf}
    FileClose $1
  ${EndIf}
!macroend

; Directories are listed after their contents. Never recursively delete them.
!macro PayloadFile path
  !ifdef REMOVE_PAYLOAD
    Delete "${path}"
    IfFileExists "${path}" remove_failed
  !else
    IfFileExists "${path}" collision
  !endif
!macroend

!macro PayloadDir path
  !ifdef REMOVE_PAYLOAD
    RMDir "${path}"
  !else
    IfFileExists "${path}\." +2
    IfFileExists "${path}" collision
  !endif
!macroend

Function .onInit
  ${IfNot} ${RunningX64}
    !insertmacro Fail "需要 64 位 Windows。"
  ${EndIf}
FunctionEnd

Section
  SetShellVarContext current
  ReadRegStr $0 HKCU "${KEY}" "InstallLocation"
  ${If} $0 == ""
    ReadRegStr $0 HKCU "${RETAINED}" "Path"
    StrCmp $0 $INSTDIR check_payload
    ; Refuse to overwrite a portable copy or unrelated files.
    FindFirst $1 $2 "$INSTDIR\*"
    ${DoWhile} $2 != ""
      ${If} $2 != "."
      ${AndIf} $2 != ".."
        FindClose $1
        !insertmacro Fail "请选择空文件夹，避免覆盖已有文件。"
      ${EndIf}
      FindNext $1 $2
    ${Loop}
    FindClose $1
  ${ElseIf} $0 != $INSTDIR
    !insertmacro Fail "升级请选择原安装目录 $0。更换目录前请先卸载旧版。"
  ${Else}
    !insertmacro CheckUnlocked "SessionToBot.exe"
    !insertmacro CheckUnlocked "app\node_modules\@trayjs\win32-x64\bin\tray.exe"
    ; The previous uninstaller knows the previous build's exact file list.
    ; Run a private copy with _?= so ExecWait waits for the actual cleanup.
    InitPluginsDir
    ClearErrors
    CopyFiles /SILENT "$INSTDIR\Uninstall.exe" "$PLUGINSDIR"
    IfErrors upgrade_failed
    ExecWait '"$PLUGINSDIR\Uninstall.exe" /S _?=$INSTDIR' $1
    IfErrors upgrade_failed
    StrCmp $1 0 +2
    Goto upgrade_failed
    ReadRegStr $0 HKCU "${KEY}" "InstallLocation"
    StrCmp $0 "" +2
    Goto upgrade_failed
  ${EndIf}

check_payload:
  IfFileExists "$INSTDIR\Uninstall.exe" collision
  !include "payload.nsh"
  ClearErrors
  SetOutPath "$INSTDIR"
  SetOverwrite on
  AllowSkipFiles off
  File /r "SessionToBot\*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  SetOutPath "$INSTDIR"
  CreateShortCut "$SMPROGRAMS\SessionToBot.lnk" "$INSTDIR\SessionToBot.exe" "" "${ICON}"
  CreateShortCut "$DESKTOP\SessionToBot.lnk" "$INSTDIR\SessionToBot.exe" "" "${ICON}"
  WriteRegStr HKCU "${KEY}" "DisplayName" "SessionToBot"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "${ICON}"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
  ${If} ${Errors}
    !insertmacro Fail "安装未完成，请检查目录权限和可用空间后重试。"
  ${EndIf}
  DeleteRegKey HKCU "${RETAINED}"
  DeleteRegKey /ifempty HKCU "Software\${APPID}"
  Goto installed
upgrade_failed:
  !insertmacro Fail "无法清理旧版。请检查卸载器、目录权限和文件占用后重试。"
collision:
  !insertmacro Fail "目录中有文件与安装包重名。请先移走冲突文件，避免覆盖。"
installed:
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  ReadRegStr $0 HKCU "${KEY}" "InstallLocation"
  ${If} $0 != $INSTDIR
    !insertmacro Fail "该目录与当前用户的安装记录不符。"
  ${EndIf}
  !insertmacro CheckUnlocked "SessionToBot.exe"
  !insertmacro CheckUnlocked "app\node_modules\@trayjs\win32-x64\bin\tray.exe"
  !define REMOVE_PAYLOAD
  !include "payload.nsh"
  Delete "$DESKTOP\SessionToBot.lnk"
  Delete "$SMPROGRAMS\SessionToBot.lnk"
  DeleteRegKey HKCU "${KEY}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  ; Allow reinstall over retained user files only in the known directory,
  ; and only after checking every new payload path for collisions.
  IfFileExists "$INSTDIR\." 0 uninstalled
  WriteRegStr HKCU "${RETAINED}" "Path" "$INSTDIR"
  Goto uninstalled
remove_failed:
  !insertmacro Fail "无法删除程序文件。请关闭占用文件的程序后重试。"
uninstalled:
SectionEnd

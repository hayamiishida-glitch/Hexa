; Hexa Studio Custom NSIS Installer Script
; Flow:
;   1. Welcome & License
;   2. Destination Folder
;   3. Step 1 of 2: Open-Source ASIO Driver Setup (FlexASIO — MIT License)
;      -> Installs FlexASIO FIRST when user clicks Install
;   4. Step 2 of 2: Hexa Studio Application & Native VST/Audio Engine
;   5. Silent fallback (/S auto-updater): ensures FlexASIO is present if missing

!ifndef BUILD_UNINSTALLER

!include "LogicLib.nsh"
!include "nsDialogs.nsh"
!include "WinMessages.nsh"

!ifndef HEXA_FLEXASIO_EXE
  !ifdef PROJECT_DIR
    !define HEXA_FLEXASIO_EXE "${PROJECT_DIR}\native\asio-driver\FlexASIO-Setup.exe"
  !else
    !define HEXA_FLEXASIO_EXE "native\asio-driver\FlexASIO-Setup.exe"
  !endif
!endif

!if /FileExists "${HEXA_FLEXASIO_EXE}"
  !define HEXA_HAS_FLEXASIO 1
!endif

!ifndef HEXA_VCREDIST_EXE
  !ifdef PROJECT_DIR
    !define HEXA_VCREDIST_EXE "${PROJECT_DIR}\native\runtime\vc_redist.x64.exe"
  !else
    !define HEXA_VCREDIST_EXE "native\runtime\vc_redist.x64.exe"
  !endif
!endif

!if /FileExists "${HEXA_VCREDIST_EXE}"
  !define HEXA_HAS_VCREDIST 1
!endif

Var HexaAsioDialog
Var HexaAsioInstallChk
Var HexaAsioConfigChk
Var HexaAsioInstallEnabled
Var HexaAsioConfigEnabled
Var HexaAsioHandled
Var HexaAsioStatus
Var HexaAsioDetectedText

!macro customHeader
  !ifndef MUI_WELCOMEPAGE_TITLE
    !define MUI_WELCOMEPAGE_TITLE "Welcome to Hexa Studio Setup"
  !endif
  !ifndef MUI_WELCOMEPAGE_TEXT
    !define MUI_WELCOMEPAGE_TEXT "Hexa is a low-latency Digital Audio Workstation with native VST3/VST2 and ASIO audio support.$\r$\n$\r$\nSetup Sequence:$\r$\n  1. Install FlexASIO (MIT Open-Source ASIO Driver)$\r$\n  2. Install Hexa Studio Desktop + Native Audio Engine$\r$\n$\r$\nClick Next to continue."
  !endif
  !ifndef MUI_FINISHPAGE_TITLE
    !define MUI_FINISHPAGE_TITLE "Hexa Studio is Ready"
  !endif
  !ifndef MUI_FINISHPAGE_TEXT
    !define MUI_FINISHPAGE_TEXT "FlexASIO (open-source ASIO audio driver) and Hexa Studio have been installed on your computer.$\r$\n$\r$\nOpen Settings > Audio inside Hexa anytime to pick ASIO or your audio interface.$\r$\n$\r$\nClick Finish to close Setup."
  !endif
  !ifndef MUI_FINISHPAGE_RUN_TEXT
    !define MUI_FINISHPAGE_RUN_TEXT "Launch Hexa Studio"
  !endif
!macroend

!macro customInit
  StrCpy $HexaAsioInstallEnabled ${BST_CHECKED}
  StrCpy $HexaAsioConfigEnabled ${BST_CHECKED}
  StrCpy $HexaAsioHandled "0"
  StrCpy $HexaAsioStatus "Pending"

  ; Detect installed ASIO drivers (64-bit registry view)
  ReadRegStr $0 HKLM "SOFTWARE\ASIO\FlexASIO" "CLSID"
  ${If} $0 != ""
    StrCpy $HexaAsioDetectedText "Detected: FlexASIO is already registered on this PC (Setup can update/verify it)."
  ${Else}
    EnumRegKey $1 HKLM "SOFTWARE\ASIO" 0
    ${If} $1 != ""
      StrCpy $HexaAsioDetectedText "Detected ASIO driver: $1. FlexASIO will also be installed as a universal driver."
    ${Else}
      StrCpy $HexaAsioDetectedText "No ASIO driver detected on this PC. Installing FlexASIO first is recommended."
    ${EndIf}
  ${EndIf}
!macroend

!macro customPageAfterChangeDir
  Function hexaAsioPageCreate
    !insertmacro MUI_HEADER_TEXT "ASIO Low-Latency Audio Driver" "Step 1 of 2 — Install open-source FlexASIO before installing Hexa"

    nsDialogs::Create 1018
    Pop $HexaAsioDialog
    ${If} $HexaAsioDialog == error
      Abort
    ${EndIf}

    ; Set primary forward button text to "Install"
    GetDlgItem $0 $HWNDPARENT 1
    ${If} $0 != 0
      SendMessage $0 ${WM_SETTEXT} 0 "STR:&Install"
    ${EndIf}

    ${NSD_CreateLabel} 0 0 100% 24u "Hexa Studio uses ASIO for direct, ultra-low-latency audio and third-party VST3/VST2 processing. FlexASIO will be installed first before Hexa setup begins."
    Pop $0

    ${NSD_CreateGroupBox} 0 28u 100% 30u "System ASIO Status"
    Pop $0
    ${NSD_CreateLabel} 8u 40u 94% 14u "$HexaAsioDetectedText"
    Pop $0

    ${NSD_CreateGroupBox} 0 64u 100% 58u "Driver Setup (Runs Before Hexa)"
    Pop $0

    ${NSD_CreateCheckbox} 8u 77u 94% 14u "Install FlexASIO Driver first (Open-Source MIT — Recommended)"
    Pop $HexaAsioInstallChk
    ${NSD_SetState} $HexaAsioInstallChk $HexaAsioInstallEnabled

    ${NSD_CreateCheckbox} 8u 93u 94% 14u "Configure low-latency WASAPI defaults (creates FlexASIO.toml if missing)"
    Pop $HexaAsioConfigChk
    ${NSD_SetState} $HexaAsioConfigChk $HexaAsioConfigEnabled

    ${NSD_CreateLabel} 8u 109u 94% 10u "Clicking Install runs FlexASIO setup first, then immediately installs Hexa."
    Pop $0

    ${NSD_CreateLabel} 0 128u 100% 12u "Driver: FlexASIO by Etienne Dechamps (github.com/dechamps/FlexASIO, MIT License)"
    Pop $0

    nsDialogs::Show
  FunctionEnd

  Function hexaAsioPageLeave
    ${NSD_GetState} $HexaAsioInstallChk $HexaAsioInstallEnabled
    ${NSD_GetState} $HexaAsioConfigChk $HexaAsioConfigEnabled
    StrCpy $HexaAsioHandled "1"

    ; Ensure Microsoft VC++ 2015-2022 x64 Runtime is present before ASIO / VST hosts
    !ifdef HEXA_HAS_VCREDIST
      ReadRegDWORD $3 HKLM "SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64" "Installed"
      ${If} $3 != 1
        InitPluginsDir
        File "/oname=$PLUGINSDIR\vc_redist.x64.exe" "${HEXA_VCREDIST_EXE}"
        ExecWait '"$PLUGINSDIR\vc_redist.x64.exe" /install /quiet /norestart' $4
      ${EndIf}
    !endif

    ${If} $HexaAsioInstallEnabled == ${BST_CHECKED}
      !ifdef HEXA_HAS_FLEXASIO
        InitPluginsDir
        File "/oname=$PLUGINSDIR\FlexASIO-Setup.exe" "${HEXA_FLEXASIO_EXE}"
        ExecWait '"$PLUGINSDIR\FlexASIO-Setup.exe" /SILENT /SUPPRESSMSGBOXES /NORESTART /SP-' $0
        ${If} $0 == 0
          StrCpy $HexaAsioStatus "FlexASIO installed first cleanly (exit code 0)."
        ${Else}
          StrCpy $HexaAsioStatus "FlexASIO setup finished with exit code $0; proceeding to Hexa install."
        ${EndIf}
      !else
        StrCpy $HexaAsioStatus "FlexASIO bundle was not present in this build; continuing Hexa install."
      !endif
    ${Else}
      StrCpy $HexaAsioStatus "Skipped FlexASIO installation per user selection."
    ${EndIf}

    ${If} $HexaAsioConfigEnabled == ${BST_CHECKED}
      ${If} ${FileExists} "$PROFILE\FlexASIO.toml"
        ; Preserve existing user FlexASIO configuration
      ${Else}
        ClearErrors
        FileOpen $2 "$PROFILE\FlexASIO.toml" w
        ${If} $2 != ""
          FileWrite $2 '# Hexa Studio starter FlexASIO configuration$\r$\n'
          FileWrite $2 'backend = "Windows WASAPI"$\r$\n'
          FileWrite $2 'bufferSizeSamples = 256$\r$\n'
          FileWrite $2 '$\r$\n[input]$\r$\n'
          FileWrite $2 'wasapiExclusiveMode = false$\r$\n'
          FileWrite $2 '$\r$\n[output]$\r$\n'
          FileWrite $2 'wasapiExclusiveMode = false$\r$\n'
          FileClose $2
        ${EndIf}
      ${EndIf}
    ${EndIf}
  FunctionEnd

  Page custom hexaAsioPageCreate hexaAsioPageLeave
!macroend

!macro customInstall
  ; Handle silent (/S) auto-update installs where custom wizard pages were skipped
  ${If} $HexaAsioHandled == "0"
    !ifdef HEXA_HAS_VCREDIST
      ReadRegDWORD $3 HKLM "SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64" "Installed"
      ${If} $3 != 1
        DetailPrint "Installing Microsoft VC++ 2015-2022 x64 Runtime..."
        InitPluginsDir
        File "/oname=$PLUGINSDIR\vc_redist.x64.exe" "${HEXA_VCREDIST_EXE}"
        ExecWait '"$PLUGINSDIR\vc_redist.x64.exe" /install /quiet /norestart' $4
      ${EndIf}
    !endif

    ReadRegStr $1 HKLM "SOFTWARE\ASIO\FlexASIO" "CLSID"
    ${If} $1 == ""
      !ifdef HEXA_HAS_FLEXASIO
        DetailPrint "Installing bundled FlexASIO driver (open-source MIT)..."
        InitPluginsDir
        File "/oname=$PLUGINSDIR\FlexASIO-Setup.exe" "${HEXA_FLEXASIO_EXE}"
        ExecWait '"$PLUGINSDIR\FlexASIO-Setup.exe" /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /SP-' $0
        StrCpy $HexaAsioStatus "FlexASIO installed in silent mode (exit code $0)."
      !else
        StrCpy $HexaAsioStatus "FlexASIO not bundled in silent installer."
      !endif
    ${Else}
      StrCpy $HexaAsioStatus "FlexASIO already registered on system."
    ${EndIf}
    StrCpy $HexaAsioHandled "1"
  ${EndIf}

  DetailPrint "ASIO Audio Driver: $HexaAsioStatus"
!macroend

!endif

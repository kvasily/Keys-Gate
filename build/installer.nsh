; Key's Gate: an "Updates" page in the Windows installer, after the folder page. Its box starts
; ticked. The choice is saved for the current user under HKCU\Software\KeysGate (CheckUpdates) and
; read by the app on its first start (src/main/updater.ts installerUpdateChoice); after that the
; setting lives in Tools > Terminal Options. Silent updates skip the page and change nothing.

!ifndef BUILD_UNINSTALLER
  !include nsDialogs.nsh

  Var kgUpdatesBox
  ; "1" or "0" once the page was shown; empty when it was skipped.
  Var kgCheckUpdates

  ; The functions are defined inside the macro because this file is included before the helpers
  ; they use (isUpdated, the page header); the macro is expanded where the pages are declared.
  !macro customPageAfterChangeDir
  Page custom kgUpdatesPageShow kgUpdatesPageLeave

  Function kgUpdatesPageShow
    ${if} ${isUpdated}
      Abort
    ${endif}
    !insertmacro MUI_HEADER_TEXT "Updates" "Choose whether ${PRODUCT_NAME} looks for new versions."
    nsDialogs::Create 1018
    Pop $0
    ${if} $0 == error
      Abort
    ${endif}
    ${NSD_CreateCheckbox} 0 0 100% 12u "Check for updates automatically when the app starts"
    Pop $kgUpdatesBox
    ${if} $kgCheckUpdates != "0"
      ${NSD_Check} $kgUpdatesBox
    ${endif}
    ${NSD_CreateLabel} 0 20u 100% 40u "Nothing is downloaded without asking. Without an internet connection the check is skipped quietly. You can change this later in Tools > Terminal Options."
    Pop $0
    nsDialogs::Show
  FunctionEnd

  Function kgUpdatesPageLeave
    ${NSD_GetState} $kgUpdatesBox $0
    ${if} $0 == ${BST_CHECKED}
      StrCpy $kgCheckUpdates "1"
    ${else}
      StrCpy $kgCheckUpdates "0"
    ${endif}
  FunctionEnd
  !macroend

  !macro customInstall
    ${if} $kgCheckUpdates != ""
      WriteRegDWORD HKCU "Software\KeysGate" "CheckUpdates" $kgCheckUpdates
    ${endif}
  !macroend
!endif

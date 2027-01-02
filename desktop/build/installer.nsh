!macro customInit
  ; Detect existing installation and offer update instead of fresh install
  ReadRegStr $R0 SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}" "UninstallString"
  ${If} $R0 != ""
    ReadRegStr $R1 SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}" "DisplayVersion"
    ; $INSTDIR is the folder of the old version already (initMultiUser). It was read here once more from a key where
    ; nobody writes it, which left it empty: harmless with pages, but a silent install would have used the empty name.
    ; Not when the program updates itself: the person has just agreed to it there. A silent install takes OK,
    ; or it would wait for ever behind a question that nobody expects.
    ${IfNot} ${isUpdated}
      MessageBox MB_OKCANCEL|MB_ICONINFORMATION "Whisperio $R1 is already installed.$\r$\n$\r$\nClick OK to update to the latest version." /SD IDOK IDOK doUpdate
      Abort
    ${EndIf}
    doUpdate:
  ${EndIf}
!macroend

; An update from the program goes where the old version is, without the page that asks for whom to install.
!macro customInstallMode
  !ifndef BUILD_UNINSTALLER
    ${If} ${isUpdated}
    ${AndIf} $hasPerUserInstallation == "1"
    ${AndIf} $hasPerMachineInstallation == "0"
      StrCpy $isForceCurrentInstall "1"
    ${EndIf}
  !endif
!macroend

; There is no customInstall on purpose. The last page starts the app for the person (electron-builder's StartApp), and
; after a silent install nothing starts, unless --force-run asks for it. Code of ours that should have started it here
; never ran: it looked at $R9, and every check like ${isUpdated} writes over $R9.

!macro customUnInstall
  ; Clean up autostart registry entry that Electron may have created
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Whisperio"
  ; Also clean up legacy entry from older installs
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "WhisperIO"
!macroend

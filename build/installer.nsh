; Extra steps for the Koprik installer (electron-builder NSIS).
!macro customUnInstall
  ; On a real uninstall (not an update), remove "Start Koprik when Windows starts".
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Koprik"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "Koprik"
  ${endIf}
!macroend

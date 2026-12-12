!macro customPageAfterChangeDir
  !include StrContains.nsh

  Function SkipDirectoryForUpgrade
    ReadRegStr $0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${If} $0 != ""
      StrCpy $INSTDIR $0
      Abort
    ${EndIf}
  FunctionEnd

  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipDirectoryForUpgrade
  !insertmacro MUI_PAGE_DIRECTORY

  Function PrepareFreshInstallDirectory
    ReadRegStr $0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${If} $0 == ""
      ${StrContains} $0 "${APP_FILENAME}" $INSTDIR
      ${If} $0 == ""
        StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
      ${EndIf}
    ${EndIf}
  FunctionEnd

  # NSIS commits the directory page's selection before the install-files page.
  !define MUI_PAGE_CUSTOMFUNCTION_PRE PrepareFreshInstallDirectory
!macroend

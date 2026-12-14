@echo off
rem Runs the KeysGate command line (see "keysgate --help"). Set KEYSGATE_APP to KeysGate.exe if this
rem script can't find it. A batch file waits for the app, so its output and exit status come back here.
setlocal
set "FLAGS=--disable-gpu --log-level=3"
if defined KEYSGATE_APP (
  "%KEYSGATE_APP%" %FLAGS% --cli %*
) else if exist "%~dp0..\node_modules\electron\dist\electron.exe" (
  "%~dp0..\node_modules\electron\dist\electron.exe" "%~dp0.." %FLAGS% --cli %*
) else if exist "%~dp0..\..\KeysGate.exe" (
  "%~dp0..\..\KeysGate.exe" %FLAGS% --cli %*
) else (
  echo keysgate: can't find KeysGate.exe. Set KEYSGATE_APP to its path. 1>&2
  exit /b 1
)
exit /b %ERRORLEVEL%

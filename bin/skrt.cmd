@echo off
rem Runs the SecureKeyRT command line (see "skrt --help"). Set SKRT_APP to SecureKeyRT.exe if this
rem script can't find it. A batch file waits for the app, so its output and exit status come back here.
setlocal
set "FLAGS=--disable-gpu --log-level=3"
if defined SKRT_APP (
  "%SKRT_APP%" %FLAGS% --cli %*
) else if exist "%~dp0..\node_modules\electron\dist\electron.exe" (
  "%~dp0..\node_modules\electron\dist\electron.exe" "%~dp0.." %FLAGS% --cli %*
) else if exist "%~dp0..\..\SecureKeyRT.exe" (
  "%~dp0..\..\SecureKeyRT.exe" %FLAGS% --cli %*
) else (
  echo skrt: can't find SecureKeyRT.exe. Set SKRT_APP to its path. 1>&2
  exit /b 1
)
exit /b %ERRORLEVEL%

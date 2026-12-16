@echo off
rem PSheetHero starten: lokaler Server + Browser (Chrome oder Edge empfohlen)
cd /d "%~dp0"
set PORT=8765
where node >nul 2>nul
if %errorlevel%==0 (
  start "" http://localhost:%PORT%/
  node tools\serve.mjs %PORT%
  goto :eof
)
where py >nul 2>nul
if %errorlevel%==0 (
  start "" http://localhost:%PORT%/
  py -m http.server %PORT% --bind 127.0.0.1
  goto :eof
)
where python >nul 2>nul
if %errorlevel%==0 (
  start "" http://localhost:%PORT%/
  python -m http.server %PORT% --bind 127.0.0.1
  goto :eof
)
echo Weder Node.js noch Python gefunden. Bitte eines davon installieren (nodejs.org oder python.org).
pause

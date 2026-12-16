@echo off
rem PSheetHero starten: lokaler Server + Browser (Chrome oder Edge empfohlen)
cd /d "%~dp0"
set PORT=8765
where node >nul 2>nul
if %errorlevel%==0 (
  rem Einmalig: Claude-SDK für die Werkstatt (KI-Prüfung) installieren
  if not exist node_modules\@anthropic-ai\sdk (
    echo Installiere Abhaengigkeiten fuer die Werkstatt ...
    call npm ci --omit=dev --no-audit --no-fund --fetch-retries=1 --fetch-timeout=20000 || echo Hinweis: Abhaengigkeiten nicht installiert, KI-Pruefung erst nach npm install.
  )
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

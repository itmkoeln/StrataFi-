@echo off
setlocal enabledelayedexpansion
title StrataFi Controller — Self-Hosted MikroTik Cluster

cd /d "%~dp0\.."

set STRATAFI_PORT=3000
set STRATAFI_HOST=0.0.0.0
set NODE_ENV=production

echo ============================================================
echo   StrataFi Controller fuer Windows
echo   Lokale Web-Oberflaeche: http://localhost:%STRATAFI_PORT%
echo ============================================================
echo.

where node >nul 2>nul
if %errorlevel% neq 0 (
    echo [FEHLER] Node.js 22+ wurde nicht gefunden.
    echo Bitte installieren Sie Node.js LTS von https://nodejs.org/
    pause
    exit /b 1
)

if not exist "node_modules" (
    echo [1/3] Installiere Abhaengigkeiten...
    call npm install
    if %errorlevel% neq 0 (
        echo [FEHLER] npm install fehlgeschlagen.
        pause
        exit /b 1
    )
)

if not exist "dist\index.html" (
    echo [2/3] Erstelle Produktions-Build der Web-Oberflaeche...
    call npm run build
    if %errorlevel% neq 0 (
        echo [FEHLER] Build fehlgeschlagen.
        pause
        exit /b 1
    )
)

echo [3/3] Starte lokalen StrataFi Controller auf Port %STRATAFI_PORT%...
start "" cmd /c "timeout /t 2 /nobreak >nul && start http://localhost:%STRATAFI_PORT%"
npx tsx server.ts

pause

@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Install the free Node.js LTS Windows Installer from https://nodejs.org/en/download
  echo Then reopen this shortcut. No Python or npm install is needed.
  pause
  exit /b 1
)
node "scripts\crypto\desktop.js" start
if errorlevel 1 pause
endlocal

@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js LTS from https://nodejs.org/en/download
  pause
  exit /b 1
)
node "scripts\crypto\desktop.js" open
if errorlevel 1 pause
endlocal

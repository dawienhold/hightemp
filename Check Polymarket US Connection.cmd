@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Install Node.js 22 or newer, then reopen this shortcut.
  pause
  exit /b 1
)
echo Checks Polymarket US account access once. Both prompts hide what you type.
node "scripts\crypto-live\check-connection.js"
set "CHECK_STATUS=%errorlevel%"
pause
exit /b %CHECK_STATUS%

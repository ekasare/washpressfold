@echo off
title Wash Press and Fold Laundromat server
cd /d "%~dp0"
where node >nul 2>nul || (
  echo Node.js is not installed. Download it from https://nodejs.org and run this again.
  pause
  exit /b 1
)
echo Starting Wash Press and Fold... keep this window open while using the website.
echo Website:  http://localhost:3000
echo Staff:    http://localhost:3000/admin.html
echo.
start "" /b cmd /c "timeout /t 2 /nobreak >nul & start "" http://localhost:3000"
node server.js
pause

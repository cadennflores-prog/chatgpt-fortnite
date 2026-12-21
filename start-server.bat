@echo off
title Dropzone Royale - game server
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Download the LTS version from https://nodejs.org , install it, then run this file again.
  pause
  exit /b 1
)
echo Starting the game server. Keep this window open while people play.
echo Open http://localhost:8080 on this PC to play.
echo.
node server.js
echo.
echo The server stopped.
pause

@echo off
title Dropzone Royale - server + internet link
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Download the LTS version from https://nodejs.org , install it, then run this file again.
  pause
  exit /b 1
)
where cloudflared >nul 2>nul
if errorlevel 1 (
  echo cloudflared is not installed. It is a free tool that gives your PC a public https link, no account needed.
  echo Download cloudflared-windows-amd64.exe from https://github.com/cloudflare/cloudflared/releases/latest
  echo rename it to cloudflared.exe and put it in this folder, then run this file again.
  pause
  exit /b 1
)
set TRUST_PROXY=1
start "Dropzone Royale server" cmd /k node server.js
timeout /t 2 >nul
echo.
echo Look for the line  https://something.trycloudflare.com  below. Send that link to your friends - everyone opens it to play together.
echo Keep both windows open while you play.
echo.
cloudflared tunnel --url http://localhost:8080
pause

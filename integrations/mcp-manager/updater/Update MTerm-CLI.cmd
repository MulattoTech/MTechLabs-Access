@echo off
rem Starts the updater from the newest code on GitHub. Without internet it uses the code that is here.
rem The brackets make Windows read all of it first, because the update can replace this file too.
title Update MTerm-CLI
cd /d "%~dp0"
rem Without options: the window. It has no terminal of its own. Options keep the text mode below.
if "%~1"=="" if exist window.ps1 (
  start "" conhost.exe --headless "C:\Program Files\PowerShell\7\pwsh.exe" -NoProfile -File "%~dp0window.ps1"
  exit /b
)
(
  git fetch -q origin main 2>nul
  git cat-file -e origin/main:integrations/mcp-manager/updater/update.mjs 2>nul && git checkout -q -B main origin/main 2>nul
  "C:\Program Files\nodejs\node.exe" update.mjs %*
  echo.
  pause
  exit /b
)

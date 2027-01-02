@echo off
rem Starts the updater from the newest code on GitHub. Without internet it uses the code that is here.
rem The brackets make Windows read all of it first, because the update can replace this file too.
title Update MTerm-CLI
cd /d "%~dp0"
(
  git fetch -q origin main 2>nul
  git cat-file -e origin/main:integrations/mcp-manager/updater/update.mjs 2>nul && git checkout -q -B main origin/main 2>nul
  "C:\Program Files\nodejs\node.exe" update.mjs %*
  echo.
  pause
  exit /b
)

@echo off
title PharmaCode Studio — Desktop App Launcher
cd /d "%~dp0"

:: Start local studio backend silently if port 4173 is not yet listening
powershell -NoProfile -Command "$c = Get-NetTCPConnection -LocalPort 4173 -ErrorAction SilentlyContinue; if (-not $c) { Start-Process -FilePath 'python' -ArgumentList '-u','server.py' -WorkingDirectory '%~dp0' -WindowStyle Hidden; Start-Sleep -Seconds 1 }"

:: Prefer Microsoft Edge or Google Chrome in standalone Desktop App window (maximized)
set "CHROME_EXE=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
set "EDGE_EXE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
set "EDGE_EXE64=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"

if exist "%CHROME_EXE%" (
  start "" "%CHROME_EXE%" "--app=http://127.0.0.1:4173/?source=desktop" "--start-maximized"
) else if exist "%EDGE_EXE64%" (
  start "" "%EDGE_EXE64%" "--app=http://127.0.0.1:4173/?source=desktop" "--start-maximized"
) else if exist "%EDGE_EXE%" (
  start "" "%EDGE_EXE%" "--app=http://127.0.0.1:4173/?source=desktop" "--start-maximized"
) else (
  start "" "http://127.0.0.1:4173/"
)

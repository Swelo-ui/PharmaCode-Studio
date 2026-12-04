@echo off
title PharmaCode PDF Teaching Studio
cd /d "%~dp0"
echo Starting PharmaCode PDF Teaching Studio on http://127.0.0.1:4173 ...
start "" "http://127.0.0.1:4173/"
python server.py
pause

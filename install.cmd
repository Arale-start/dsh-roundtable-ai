@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/Arale-start/dsh-roundtable-ai/main/install.ps1 | iex"
echo.
pause

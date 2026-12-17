@echo off
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0dkp.ps1" start
if errorlevel 1 pause

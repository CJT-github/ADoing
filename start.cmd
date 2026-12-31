@echo off
cd /d "%~dp0"
if exist "src-tauri\target\release\adoing.exe" (
  start "" "src-tauri\target\release\adoing.exe"
  exit /b
)
call npm run desktop
if errorlevel 1 pause

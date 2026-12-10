@echo off
setlocal EnableExtensions
title Force Restart - Shilpi AI Agent
echo.
echo ==================================================
echo   SAFE RESTART - SHILPI SERVICES
echo ==================================================
echo.

set "RESTART_OLLAMA=0"
set "STOP_ONLY=0"
set "DRY_RUN=0"

:parse_args
if "%~1"=="" goto :args_done
if /I "%~1"=="/all" set "RESTART_OLLAMA=1"
if /I "%~1"=="/stop" set "STOP_ONLY=1"
if /I "%~1"=="/dry-run" set "DRY_RUN=1"
if /I "%~1"=="--dry-run" set "DRY_RUN=1"
shift
goto :parse_args

:args_done
if "%RESTART_OLLAMA%"=="1" goto :stop_ollama
echo [1/4] Keeping existing Ollama instance - pass /all to restart Ollama too...
goto :stop_services

:stop_ollama
echo [1/4] Stopping Ollama...
if "%DRY_RUN%"=="1" goto :stop_services
taskkill /F /IM ollama.exe >NUL 2>&1
taskkill /F /IM "ollama app.exe" >NUL 2>&1
taskkill /F /IM "Ollama Helper.exe" >NUL 2>&1

:stop_services
echo [2/4] Stopping Shilpi Python API and Electron Desktop Processes...
if "%DRY_RUN%"=="1" goto :wait_ports
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0frontend\desktop\scripts\stop-shilpi-services.ps1"

:wait_ports
echo [3/4] Waiting 2 seconds for ports to release...
if "%DRY_RUN%"=="1" goto :maybe_start
timeout /t 2 /nobreak >NUL

:maybe_start
if "%STOP_ONLY%"=="1" goto :stopped_only
echo [4/4] Starting fresh Shilpi backend and desktop app...
if "%DRY_RUN%"=="1" goto :dry_complete
endlocal
set "OLLAMA_VULKAN=1"
set "ELECTRON_RUN_AS_NODE="
call "%~dp0start-all.bat"
goto :eof

:stopped_only
echo [4/4] Stop-only requested; skipping startup.
endlocal
goto :eof

:dry_complete
echo [DRY-RUN] Syntax and argument parsing OK.
endlocal
goto :eof

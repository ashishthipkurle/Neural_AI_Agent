@echo off
title Force Restart - Shilpi AI Agent
echo.
echo ==================================================
echo   SAFE RESTART - SHILPI SERVICES
echo ==================================================
echo.

set OLLAMA_VULKAN=1
set ELECTRON_RUN_AS_NODE=

if /I "%~1"=="/all" (
    echo [1/4] Stopping Ollama...
    taskkill /F /IM ollama.exe >NUL 2>&1
    taskkill /F /IM "ollama app.exe" >NUL 2>&1
    taskkill /F /IM "Ollama Helper.exe" >NUL 2>&1
) else (
    echo [1/4] Keeping existing Ollama instance (pass /all to restart Ollama too)...
)

echo [2/4] Stopping Shilpi Python API & Electron Desktop Processes...
powershell -NoProfile -Command ^
  "$ports = 8000,5173,8765;" ^
  "$portPids = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -in $ports } | Select-Object -ExpandProperty OwningProcess -Unique;" ^
  "$procPids = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'agent\.api_server|agent\.acp_server|electron-vite|neural-ai-agent|My AI Agent\\\\desktop' } | Select-Object -ExpandProperty ProcessId;" ^
  "$targets = @($portPids + $procPids | Where-Object { $_ -and $_ -ne $PID } | Sort-Object -Unique);" ^
  "foreach ($id in $targets) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }"

echo [3/4] Waiting 2 seconds for ports to release...
timeout /t 2 /nobreak > nul

echo [4/4] Starting fresh Shilpi backend & desktop app...
call "%~dp0start-all.bat"

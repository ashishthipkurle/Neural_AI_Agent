@echo off
title Neural AI Agent - All Servers
echo ============================================
echo   Starting AI Agent Services
echo ============================================
echo.

:: Enable AMD/Vulkan GPU acceleration for Ollama and clear Electron node-mode override
set "OLLAMA_VULKAN=1"
set "ELECTRON_RUN_AS_NODE="
if /I "%~1"=="/dry-run" goto :dry_done

:: Start Ollama LLM server (GPU-accelerated via Vulkan)
echo [1/3] Checking Ollama LLM server...
tasklist /FI "IMAGENAME eq ollama.exe" 2>NUL | find /I "ollama.exe" >NUL
if errorlevel 1 (
    echo Starting Ollama with Vulkan GPU support...
    start "" "%LOCALAPPDATA%\Programs\Ollama\ollama.exe" serve
    timeout /t 5 /nobreak > nul
) else (
    echo Ollama already running.
)

:: Kill existing sessions to prevent port conflicts
echo [2/3] Cleaning up old processes...
taskkill /FI "WINDOWTITLE eq Python API Server" /F >NUL 2>&1
taskkill /FI "WINDOWTITLE eq React Frontend" /F >NUL 2>&1
taskkill /FI "WINDOWTITLE eq INDRA Service" /F >NUL 2>&1
timeout /t 2 /nobreak > nul

:: Start Python API server in new window
echo [3/3] Starting Python API server (Indra) on port 8000...
start "Python API Server" /D "%~dp0backend" cmd /k "set OLLAMA_VULKAN=1 && python -m agent.api_server"

:: Wait a moment for Python to start
timeout /t 5 /nobreak > nul

:: Start React frontend in new window (Python backend is managed by the terminal above)
echo Starting React frontend on port 5173...
start "React Frontend" /D "%~dp0frontend\desktop" cmd /k "set SHILPI_NO_AUTO_BACKEND=1 && npm run dev"

echo.
echo ============================================
echo   All servers starting...
echo ============================================
echo.
echo   Ollama LLM:    http://localhost:11434 (Vulkan GPU)
echo   Python API:    http://localhost:8000
echo   React UI:      http://localhost:5173
echo.
echo Open http://localhost:5173 in your browser!
echo.
pause
goto :eof

:dry_done
echo [DRY-RUN] start-all.bat syntax OK.
goto :eof

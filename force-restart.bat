@echo off
setlocal EnableExtensions
set "ROOT_DIR=%~dp0"
title Force Restart - Shilpi AI Agent
echo.
echo ==================================================
echo   SAFE RESTART - SHILPI SERVICES
echo ==================================================
echo.

set "RESTART_OLLAMA=0"
set "MODE=restart"
set "DRY_RUN=0"

:parse_args
if "%~1"=="" goto :args_done
if /I "%~1"=="/all" set "RESTART_OLLAMA=1" & goto :next_arg
if /I "%~1"=="/stop" set "MODE=stop" & goto :next_arg
if /I "%~1"=="/start" set "MODE=restart" & goto :next_arg
if /I "%~1"=="/backend" set "MODE=backend" & goto :next_arg
if /I "%~1"=="/frontend" set "MODE=frontend" & goto :next_arg
if /I "%~1"=="/manual" set "MODE=manual" & goto :next_arg
if /I "%~1"=="/benchmark" set "MODE=benchmark" & goto :next_arg
if /I "%~1"=="/bench" set "MODE=benchmark" & goto :next_arg
if /I "%~1"=="/test" set "MODE=test" & goto :next_arg
if /I "%~1"=="/deps" set "MODE=deps" & goto :next_arg
if /I "%~1"=="/dry-run" set "DRY_RUN=1" & goto :next_arg
if /I "%~1"=="--dry-run" set "DRY_RUN=1" & goto :next_arg
if /I "%~1"=="/help" set "MODE=help" & goto :next_arg
if /I "%~1"=="-h" set "MODE=help" & goto :next_arg
if /I "%~1"=="/?" set "MODE=help" & goto :next_arg
echo [WARN] Unknown option ignored: %~1
:next_arg
shift /1
goto :parse_args

:args_done
if /I "%MODE%"=="help" goto :show_help
if /I "%MODE%"=="benchmark" goto :run_benchmark
if /I "%MODE%"=="test" goto :run_tests
if /I "%MODE%"=="deps" goto :run_deps
if /I "%MODE%"=="backend" goto :run_backend
if /I "%MODE%"=="frontend" goto :run_frontend
if /I "%MODE%"=="manual" goto :run_manual
goto :stop_or_restart

:check_python_deps
set "CAND=%~1"
if "%CAND%"=="" goto :eof
if not exist "%CAND%" goto :eof
"%CAND%" -c "import cv2, fastapi, uvicorn" >NUL 2>&1
if not errorlevel 1 set "PY_EXE=%CAND%"
goto :eof

:resolve_python
set "PY_EXE="
if exist "%ROOT_DIR%backend\venv\Scripts\python.exe" call :check_python_deps "%ROOT_DIR%backend\venv\Scripts\python.exe"
if not defined PY_EXE if exist "%ROOT_DIR%.venv\Scripts\python.exe" call :check_python_deps "%ROOT_DIR%.venv\Scripts\python.exe"
if not defined PY_EXE if defined CONDA_PREFIX call :check_python_deps "%CONDA_PREFIX%\python.exe"
if not defined PY_EXE call :check_python_deps "D:\CLASS\Artificial Intelligence\Anaconda\python.exe"
if not defined PY_EXE call :check_python_deps "%USERPROFILE%\anaconda3\python.exe"
if not defined PY_EXE call :check_python_deps "%LOCALAPPDATA%\anaconda3\python.exe"
if not defined PY_EXE call :check_python_deps "%USERPROFILE%\miniconda3\python.exe"
if defined PY_EXE goto :eof
where python >"%TEMP%\shilpi_where_py.txt" 2>NUL
if not exist "%TEMP%\shilpi_where_py.txt" goto :resolve_fallback
set "FIRST_PY="
set /p FIRST_PY=<"%TEMP%\shilpi_where_py.txt"
del /Q "%TEMP%\shilpi_where_py.txt" >NUL 2>&1
if defined FIRST_PY call :check_python_deps "%FIRST_PY%"
:resolve_fallback
if not defined PY_EXE set "PY_EXE=python"
goto :eof

:show_help
echo Usage: force-restart.bat [MODE] [/all] [/dry-run]
echo.
echo   default      Safe restart: stop active Shilpi/Indra services and launch start-all.bat
echo   /all         Also stop Ollama before restarting; combine with /stop to stop Ollama too
echo   /stop        Stop running Python API and Electron desktop processes cleanly
echo   /backend     Run Python backend manually with OLLAMA_VULKAN=1
echo   /frontend    Run desktop frontend manually with SHILPI_NO_AUTO_BACKEND=1
echo   /manual      Launch backend and desktop frontend in two separate terminal windows
echo   /benchmark   Run Indra Computer Use hardware benchmark
echo   /bench       Alias for /benchmark
echo   /test        Run Indra Computer Use, Whisper STT, and UI detector regression tests
echo   /deps        Install Python dependencies from backend\requirements.txt
echo   /dry-run     Validate command selection and resolved tools without making changes
echo   /help        Show this help message
echo.
endlocal
goto :eof

:stop_or_restart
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
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT_DIR%frontend\desktop\scripts\stop-shilpi-services.ps1"

:wait_ports
echo [3/4] Waiting 2 seconds for ports to release...
if "%DRY_RUN%"=="1" goto :maybe_start
timeout /t 2 /nobreak >NUL

:maybe_start
if /I "%MODE%"=="stop" goto :stopped_only
echo [4/4] Starting fresh Shilpi backend and desktop app...
if "%DRY_RUN%"=="1" goto :dry_complete
call :resolve_python
set "START_BAT=%ROOT_DIR%start-all.bat"
endlocal & set "OLLAMA_VULKAN=1" & set "ELECTRON_RUN_AS_NODE=" & set "SHILPI_PYTHON=%PY_EXE%" & call "%START_BAT%"
goto :eof

:stopped_only
echo [4/4] Stop-only requested; skipping startup.
if "%DRY_RUN%"=="1" goto :dry_complete
endlocal
goto :eof

:run_backend
call :resolve_python
echo [MODE] Manual Backend Startup - Vulkan GPU enabled
echo        Python: %PY_EXE%
echo        Dir:    %ROOT_DIR%backend
if "%DRY_RUN%"=="1" goto :dry_complete
set "OLLAMA_VULKAN=1"
set "ELECTRON_RUN_AS_NODE="
pushd "%ROOT_DIR%backend"
"%PY_EXE%" -m agent.api_server
set "EXIT_CODE=%ERRORLEVEL%"
popd
endlocal & exit /b %EXIT_CODE%

:run_frontend
echo [MODE] Manual Desktop Frontend Startup - external backend
echo        Dir:    %ROOT_DIR%frontend\desktop
if "%DRY_RUN%"=="1" goto :dry_complete
set "SHILPI_NO_AUTO_BACKEND=1"
set "ELECTRON_RUN_AS_NODE="
pushd "%ROOT_DIR%frontend\desktop"
call npm run dev
set "EXIT_CODE=%ERRORLEVEL%"
popd
endlocal & exit /b %EXIT_CODE%

:run_manual
call :resolve_python
echo [MODE] Manual Dual-Window Startup - Backend plus Desktop Frontend
echo        Python: %PY_EXE%
echo        Root:   %ROOT_DIR%
if "%DRY_RUN%"=="1" goto :dry_complete
set "OLLAMA_VULKAN=1"
set "ELECTRON_RUN_AS_NODE="
start "Python API Server" /D "%ROOT_DIR%backend" cmd /k "set OLLAMA_VULKAN=1 && "%PY_EXE%" -m agent.api_server"
timeout /t 5 /nobreak >NUL
start "React Frontend" /D "%ROOT_DIR%frontend\desktop" cmd /k "set SHILPI_NO_AUTO_BACKEND=1 && npm run dev"
endlocal
goto :eof

:run_benchmark
call :resolve_python
echo [MODE] Indra Computer Use Benchmark Suite
echo        Python: %PY_EXE%
echo        Script: %ROOT_DIR%backend\agent\computer_use\benchmark.py
if "%DRY_RUN%"=="1" goto :dry_complete
pushd "%ROOT_DIR%"
"%PY_EXE%" "%ROOT_DIR%backend\agent\computer_use\benchmark.py"
set "EXIT_CODE=%ERRORLEVEL%"
popd
endlocal & exit /b %EXIT_CODE%

:run_tests
call :resolve_python
echo [MODE] Indra Computer Use plus Voice Regression Suite
echo        Python: %PY_EXE%
echo        Root:   %ROOT_DIR%
if "%DRY_RUN%"=="1" goto :dry_complete
pushd "%ROOT_DIR%"
"%PY_EXE%" -m pytest tests/unit/test_computer_use_batch1.py tests/unit/test_computer_use_batch2.py tests/unit/test_computer_use_batch3.py tests/unit/test_computer_use_batch4.py tests/unit/test_computer_use_batch5_acceptance.py tests/unit/test_computer_use_batch6_polish.py tests/unit/test_computer_use_batch7_demo_livecam.py tests/unit/test_computer_use_batch8_skydive_parity.py tests/unit/test_computer_use_batch9_freefall_full.py tests/unit/test_whisper_stt.py tests/legacy/test_ui_detector.py tests/legacy/test_advanced_input.py tests/unit/test_voice_session_idle_reset.py tests/unit/test_intent_mission_routing.py tests/unit/test_mission_noncoding_routing.py -v
set "EXIT_CODE=%ERRORLEVEL%"
popd
endlocal & exit /b %EXIT_CODE%

:run_deps
call :resolve_python
echo [MODE] Install Python Backend Requirements
echo        Python: %PY_EXE%
echo        Reqs:   %ROOT_DIR%backend\requirements.txt
if "%DRY_RUN%"=="1" goto :dry_complete
"%PY_EXE%" -m pip install -r "%ROOT_DIR%backend\requirements.txt"
set "EXIT_CODE=%ERRORLEVEL%"
endlocal & exit /b %EXIT_CODE%

:dry_complete
echo [DRY-RUN] Syntax and argument parsing OK.
echo [DRY-RUN] Mode=%MODE% RESTART_OLLAMA=%RESTART_OLLAMA% ROOT_DIR=%ROOT_DIR% PY_EXE=%PY_EXE%
endlocal
goto :eof

@echo off
setlocal
title 108.sheep Dev Server (localhost:5173)
cd /d "%~dp0"

netstat -ano | findstr /R /C:":5173 .*LISTENING" >nul 2>&1
if %errorlevel%==0 goto already_running

echo [108.sheep] Starting Vite dev server at http://localhost:5173/ ...
echo [108.sheep] Press Ctrl+C or close this window to stop.
echo.
call npm.cmd run dev -- --port 5173 --host localhost --strictPort --open
echo.
echo [108.sheep] Server exited with code %errorlevel%.
pause
exit /b %errorlevel%

:already_running
echo [108.sheep] Server is already running at http://localhost:5173/
start "" "http://localhost:5173/"
echo.
pause
exit /b 0

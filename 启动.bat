@echo off
setlocal
cd /d "%~dp0"

set "NODE_EXE=node"
if exist "tools\node\node.exe" set "NODE_EXE=%CD%\tools\node\node.exe"
where node >nul 2>&1
if not exist "tools\node\node.exe" if errorlevel 1 (
  echo [ERROR] Node.js not found. Install Node.js 22 or place a portable runtime at tools\node\node.exe
  pause
  exit /b 1
)

netstat -ano | findstr ":8787 " | findstr "LISTENING" >nul 2>&1
if errorlevel 1 (
  echo Starting Longyuan leader-stock screener...
  start "Longyuan Server" /min "%NODE_EXE%" "server.js"
) else (
  echo Service already running on port 8787.
)

timeout /t 2 /nobreak >nul
start "" "http://127.0.0.1:8787"
exit /b 0

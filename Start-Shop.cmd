@echo off
setlocal
cd /d "%~dp0" || exit /b 1
node -e "process.exit(process.versions.node.split('.')[0] === '24' ? 0 : 1)" >nul 2>&1
if errorlevel 1 (
  echo Install Node.js 24 from https://nodejs.org/ and try again.
  goto :failed
)
if not exist "node_modules\fflate\package.json" (
  echo Dependencies are missing. Run npm ci in this folder.
  goto :failed
)
if /i "%~1"=="--demo" goto :demo
chcp 65001 >nul
set "LOCAL_ARGS=--open"
if not "%~1"=="" if /i not "%~1"=="--new" if /i not "%~1"=="--stop" exit /b 2
if /i "%~1"=="--new" set "LOCAL_ARGS=--new --open"
if /i "%~1"=="--stop" set "LOCAL_ARGS=--stop"
node scripts/local.mjs %LOCAL_ARGS%
if errorlevel 1 goto :failed
exit /b 0
:demo
call "%~dp0Start-Demo.cmd"
exit /b %errorlevel%
:failed
pause
exit /b 1

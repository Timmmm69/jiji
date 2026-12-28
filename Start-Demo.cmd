@echo off
setlocal
cd /d "%~dp0" || exit /b 1
node -e "process.exit(process.versions.node.split('.')[0] === '24' ? 0 : 1)" >nul 2>&1
if errorlevel 1 (
  echo Install Node.js 24 from https://nodejs.org/ and try again.
  goto :failed
)
if not exist "node_modules\fflate\package.json" (
  echo Dependencies are missing. Use the complete Shop.zip or run npm ci in the source folder.
  goto :failed
)
set "SHOP_DATA_DIR=%CD%\.data\demo"
set "SHOP_TG_BRIDGE="
set "SHOP_MODE=demo"
set "SHOP_OWNER_PASSWORD="
set "PORT=3000"
node scripts/manage.mjs demo
if errorlevel 1 goto :failed
node server/index.mjs
if errorlevel 1 goto :failed
exit /b 0
:failed
pause
exit /b 1

@echo off
setlocal
pushd "%~dp0"
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Node.js 22 or newer is required.
  popd
  exit /b 1
)
if not exist "node_modules\express\package.json" (
  echo Install dependencies first: npm ci
  popd
  exit /b 1
)
node server/index.js
set "QWEN_EXIT=%errorlevel%"
popd
exit /b %QWEN_EXIT%

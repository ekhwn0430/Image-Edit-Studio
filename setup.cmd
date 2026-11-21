@echo off
setlocal
set "QWEN_PWSH="
for /f "delims=" %%P in ('where pwsh.exe 2^>nul') do if not defined QWEN_PWSH set "QWEN_PWSH=%%P"
if not defined QWEN_PWSH set "QWEN_PWSH=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\native\powershell\pwsh.exe"
if not exist "%QWEN_PWSH%" (
  echo PowerShell 7 is required. Install: winget install --id Microsoft.PowerShell --exact
  exit /b 1
)
"%QWEN_PWSH%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1" %*
exit /b %errorlevel%

@echo off
setlocal DisableDelayedExpansion
set "NoDefaultCurrentDirectoryInExePath=1"
cd /d "%SystemRoot%" || exit /b 1
where.exe py.exe >nul 2>nul
if not errorlevel 1 (
  py.exe -3 -I "%~dp0local-explorer.py"
  if errorlevel 1 pause
  exit /b
)
where.exe python.exe >nul 2>nul
if not errorlevel 1 (
  python.exe -I "%~dp0local-explorer.py"
  if errorlevel 1 pause
  exit /b
)
echo Python 3.10 or later is required for Explorer mode.
echo You can still open video-frame-picker.html directly for offline frame capture.
pause

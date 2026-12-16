@echo off
setlocal DisableDelayedExpansion
set "NoDefaultCurrentDirectoryInExePath=1"
if not exist "%~dp0runtime\python.exe" (
  echo Bundled runtime not found. Extract the entire Windows x64 portable ZIP.
  echo You can still open video-frame-picker.html directly for frame capture.
  pause
  exit /b 1
)
"%~dp0runtime\python.exe" -I -X utf8 "%~dp0local-explorer.py"
if errorlevel 1 (
  echo The local app did not start successfully.
  pause
  exit /b 1
)
exit /b 0

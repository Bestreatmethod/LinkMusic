@echo off
chcp 65001 >nul
cd /d "%~dp0"

set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"
for /d %%D in ("%USERPROFILE%\.workbuddy\binaries\node\versions\*") do (
  if exist "%%D\npm.cmd" set "PATH=%%D;%PATH%"
)

echo Starting Link Music ...
call npm run tauri dev
echo.
echo Link Music exited. Press any key to close.
pause >nul

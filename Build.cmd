@echo off
rem Builds the lightweight Windows companion and installer. The website is hosted separately on Ubuntu.
setlocal
cd /d "%~dp0"
echo === 1/2  The Windows companion (Grey Signal.exe) ===
call "app\build.cmd" || goto :fail
echo.
echo === 2/2  The per-user installer ===
powershell -NoProfile -ExecutionPolicy Bypass -File installer\build-msi.ps1 || goto :fail
echo.
echo Done. Double-click "Grey Signal Setup.msi" to install the PC pairing app.
pause
exit /b 0
:fail
echo.
echo Build failed - see the messages above.
pause
exit /b 1

@echo off
rem Builds dist\Grey Signal.exe (pairing UI + tray + PC telemetry). The Windows compiler is built in; no Node needed.
setlocal
cd /d "%~dp0"
set CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe
if not exist "%CSC%" (echo Could not find the Windows C# compiler. & exit /b 1)
if not exist build mkdir build
if not exist ..\dist mkdir ..\dist

if not exist build\logo.ico (
  "%CSC%" /nologo /target:exe /out:build\make-icon.exe /r:System.Drawing.dll src\make-icon.cs || exit /b 1
  build\make-icon.exe "..\brand\Logo.png" build\logo.ico || exit /b 1
)
copy /y build\logo.ico ..\dist\logo.ico >nul
copy /y extras.template.json ..\dist\extras.template.json >nul

"%CSC%" /nologo /target:winexe /optimize+ /platform:x64 /win32icon:build\logo.ico /out:"..\dist\Grey Signal.exe" ^
  /r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Management.dll ^
  /r:System.Web.Extensions.dll /r:System.Net.Http.dll ^
  src\Core.cs src\App.cs || exit /b 1
echo Built: dist\Grey Signal.exe (Windows companion; website runs on the Ubuntu VPS)

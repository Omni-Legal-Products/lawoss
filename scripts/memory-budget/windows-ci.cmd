@echo off
setlocal
set "VSCMD_START_DIR=%CD%"
rem Use the native compiler for the runner including hosted ARM64.
for /f "usebackq tokens=*" %%V in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -property installationPath`) do set "VSROOT=%%V"
if not defined VSROOT exit /b 1
call "%VSROOT%\Common7\Tools\VsDevCmd.bat" -no_logo -arch=%~2
if errorlevel 1 exit /b 1
if not defined VCToolsInstallDir exit /b 1
node --test scripts/memory-budget/memory.test.mjs
if errorlevel 1 exit /b 1
node scripts/memory-budget/windows-ci.mjs "%~1" "%~2"
exit /b %errorlevel%

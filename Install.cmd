@echo off
setlocal
pushd "%~dp0" || exit /b 1
where node.exe >nul 2>nul
if errorlevel 1 goto no_node
echo Codex Status Lite for Windows
echo Setup prepares the UI and registers a per-user sign-in startup entry.
echo The UI comes from GitHub or a local official usage-monitor.zip.
echo Cockpit Tools is required. Account switches may trigger a quota query.
echo See INSTALL.md for the full guide in Chinese.
choice.exe /C YN /N /M "Install now? [Y/N] "
if errorlevel 2 goto cancel
if errorlevel 1 goto install
goto cancel
:install
node.exe setup.mjs --install
set "rc=%errorlevel%"
goto done
:no_node
echo Install Node.js 24.2 or newer and run this file again.
set "rc=1"
goto done
:cancel
echo Cancelled. No installation was started.
set "rc=0"
:done
popd
pause
exit /b %rc%

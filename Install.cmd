@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0" || exit /b 1
where node.exe >nul 2>nul
if errorlevel 1 goto no_node
echo Codex Status Lite for Windows
echo 此操作会准备界面资源，安装到当前用户目录，并设置登录自启。
echo 首次装配需要从 GitHub 下载上游界面，或将原版 usage-monitor.zip 放在本目录。
echo 监控器需要 Cockpit Tools；检测到账号切换时可能向 Cockpit 请求更新额度。
choice /C YN /N /M "确认安装？[Y/N] "
if errorlevel 2 goto cancel
if errorlevel 1 goto install
goto cancel
:install
node.exe setup.mjs --install
set "rc=%errorlevel%"
goto done
:no_node
echo 请先安装 Node.js 24.2 或更高版本，然后重新打开安装程序。
set "rc=1"
goto done
:cancel
echo 已取消，未执行安装。
set "rc=0"
:done
popd
pause
exit /b %rc%

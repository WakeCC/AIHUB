@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================
echo   AIHUB (MuseHub) Windows 安装包一键打包工具
echo ============================================
echo.
echo [1/2] 正在执行 npm.cmd run dist:win ...
call npm.cmd run dist:win
if errorlevel 1 (
    echo.
    echo [失败] 打包过程中出现错误，请检查上方日志输出。
    pause
    exit /b 1
)
echo.
echo [2/2] 打包完成！正在打开输出目录 dist-installer ...
if exist "%~dp0dist-installer" (
    explorer.exe "%~dp0dist-installer"
) else (
    echo 未找到 dist-installer 目录，请手动检查构建输出。
)
echo.
pause

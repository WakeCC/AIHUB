@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ========================================================
echo   AIHUB (MuseHub) 一键安装并启动工具 (内置国内高速镜像)
echo ========================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
    echo [错误] 未检测到 Node.js，请先安装 Node.js 20+ (推荐 v22 LTS)：
    echo        https://nodejs.org/zh-cn/
    echo.
    pause
    exit /b 1
)

if not exist "%~dp0node_modules\electron" (
    echo [1/2] 首次运行，正在使用国内高速镜像安装依赖与 Electron ...
    set "ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/"
    set "ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/"
    call npm.cmd install --registry=https://registry.npmmirror.com --no-audit --no-fund
    if errorlevel 1 (
        echo.
        echo [重试] 国内镜像安装遇到波动，尝试官方源安装...
        call npm.cmd install --no-audit --no-fund
        if errorlevel 1 (
            echo [失败] 依赖安装失败，请检查网络连接或代理设置。
            pause
            exit /b 1
        )
    )
    echo.
)

echo [2/2] 正在启动 AIHUB ...
start "" "%~dp0node_modules\.bin\electron.cmd" .

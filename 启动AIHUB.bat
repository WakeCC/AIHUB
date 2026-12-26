@echo off
cd /d "%~dp0"
echo Starting AIHUB...
start "" "%~dp0node_modules\.bin\electron.cmd" .

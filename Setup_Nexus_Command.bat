@echo off
chcp 65001 >nul
title Nexus Command - Setup
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
    echo Node.js 22.22 or newer is required: https://nodejs.org
    echo Hace falta Node.js 22.22 o superior: https://nodejs.org
    pause
    exit /b 1
)
node scripts\setup.mjs
pause

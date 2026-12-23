@echo off
setlocal EnableExtensions
chcp 65001 >nul
title Detener Nexus Command

cd /d "%~dp0"

echo ============================================================
echo   NEXUS COMMAND - Deteniendo servicios locales...
echo ============================================================
echo.

set "FRONTEND_PORT=5173"
if exist ".env" for /f "tokens=1,2 delims==" %%a in ('findstr /b "FRONTEND_PORT=" .env') do set "%%a=%%b"
echo [1/2] Cerrando Frontend (Vite en puerto %FRONTEND_PORT%)...
taskkill /FI "WINDOWTITLE eq Nexus Command Frontend (Vite)*" /T /F >nul 2>&1
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort %FRONTEND_PORT% -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | Where-Object { (Get-CimInstance Win32_Process -Filter \"ProcessId=$_\").CommandLine -like '*vite*' } | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }" >nul 2>&1
echo       Frontend detenido.

echo [2/2] Deteniendo contenedores Docker (conservando todos tus datos)...
docker compose stop
if errorlevel 1 (
    echo [AVISO] Docker no estaba activo o ya estaba detenido.
) else (
    echo       Contenedores detenidos correctamente (PostgreSQL y n8n guardados).
)

echo.
echo ============================================================
echo   Listo. Todos los servicios de Nexus Command estan apagados.
echo ============================================================
if /I not "%~1"=="--no-pause" pause
exit /b 0

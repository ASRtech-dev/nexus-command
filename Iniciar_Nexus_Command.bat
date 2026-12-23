@echo off
setlocal EnableExtensions EnableDelayedExpansion
chcp 65001 >nul
title Nexus Command - Lanzador

cd /d "%~dp0"

echo ============================================================
echo   NEXUS COMMAND - Inicio Rapido (100%% Local / $0)
echo ============================================================
echo.

REM --- 1. Verificar archivo .env ---
if exist ".env" goto env_ok
echo Primera vez: se abre el asistente de instalacion.
where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Hace falta Node.js 20.19 o superior: https://nodejs.org
    pause
    exit /b 1
)
node scripts\setup.mjs
if errorlevel 1 (
    pause
    exit /b 1
)
:env_ok
set "FRONTEND_PORT=5173"
set "BACKEND_PORT=8000"
set "N8N_HOST_PORT=5679"
for /f "tokens=1,2 delims==" %%a in ('findstr /b "FRONTEND_PORT= BACKEND_PORT= N8N_HOST_PORT=" .env') do set "%%a=%%b"

REM --- 2. Verificar que Docker Desktop este en marcha ---
echo [1/5] Comprobando Docker Desktop...
docker info >nul 2>&1
if not errorlevel 1 goto docker_ready

echo [INFO] Docker Desktop no responde. Intentando iniciarlo...
if exist "%ProgramFiles%\Docker\Docker\Docker Desktop.exe" (
    start "" "%ProgramFiles%\Docker\Docker\Docker Desktop.exe"
)
set /a DOCKER_WAIT=0
:wait_docker
ping -n 4 127.0.0.1 >nul
docker info >nul 2>&1
if not errorlevel 1 goto docker_ready
set /a DOCKER_WAIT+=3
if !DOCKER_WAIT! GEQ 60 (
    echo [ERROR] Docker Desktop tardo demasiado en iniciar.
    echo         Abre Docker Desktop manualmente, espera a que este en verde y vuelve a abrir este .bat.
    pause
    exit /b 1
)
echo        Esperando a Docker Desktop (!DOCKER_WAIT!s / 60s)...
goto wait_docker

:docker_ready
echo       Docker Desktop OK.

REM --- 3. Levantar contenedores (la primera vez construye la imagen del backend) ---
echo [2/5] Iniciando contenedores Docker (PostgreSQL + pgvector, Backend, n8n)...
if /I "%~1"=="--rebuild" (
    echo [INFO] Reconstruyendo imagen del backend...
    docker compose up -d --build
) else (
    docker compose up -d
)
if errorlevel 1 (
    echo [ERROR] No se pudieron iniciar los contenedores Docker.
    pause
    exit /b 1
)

REM --- 4. Esperar a que el Backend responda ---
echo [3/5] Esperando a que el Backend (puerto %BACKEND_PORT%) y n8n (puerto %N8N_HOST_PORT%) esten listos...
set /a API_WAIT=0
:wait_api
curl.exe -sf --max-time 3 http://127.0.0.1:%BACKEND_PORT%/api/v1/health >nul 2>&1
if not errorlevel 1 goto api_ready
set /a API_WAIT+=2
if !API_WAIT! GEQ 90 (
    echo [ERROR] El Backend no respondio en 90 segundos.
    echo         Puedes revisar los logs con: docker compose logs backend
    pause
    exit /b 1
)
ping -n 3 127.0.0.1 >nul
goto wait_api

:api_ready
echo       Backend FastAPI OK (http://127.0.0.1:%BACKEND_PORT%).

set /a N8N_WAIT=0
:wait_n8n
curl.exe -sf --max-time 3 http://127.0.0.1:%N8N_HOST_PORT%/healthz >nul 2>&1
if not errorlevel 1 goto n8n_ready
set /a N8N_WAIT+=2
if !N8N_WAIT! GEQ 20 (
    echo [AVISO] n8n sigue arrancando en segundo plano (http://localhost:%N8N_HOST_PORT%).
    goto n8n_done
)
ping -n 3 127.0.0.1 >nul
goto wait_n8n

:n8n_ready
echo       n8n Local OK (http://localhost:%N8N_HOST_PORT%).
:n8n_done

REM --- 5. Verificar dependencias y arrancar Frontend (Vite) ---
echo [4/5] Comprobando Frontend React (puerto %FRONTEND_PORT%)...
where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js no esta instalado o no esta en el PATH.
    pause
    exit /b 1
)

if exist "node_modules" goto deps_ok
echo [INFO] Instalando dependencias npm por primera vez...
call npm.cmd install
if errorlevel 1 (
    echo [ERROR] Fallo npm install.
    pause
    exit /b 1
)

:deps_ok
curl.exe -sf --max-time 3 http://localhost:%FRONTEND_PORT% >nul 2>&1
if not errorlevel 1 (
    echo       Frontend ya estaba encendido en http://localhost:%FRONTEND_PORT%.
    goto frontend_ready
)

echo       Lanzando servidor Vite en ventana secundaria...
start "Nexus Command Frontend (Vite)" /D "%~dp0" cmd /k npm.cmd run dev

set /a UI_WAIT=0
:wait_ui
ping -n 3 127.0.0.1 >nul
curl.exe -sf --max-time 3 http://localhost:%FRONTEND_PORT% >nul 2>&1
if not errorlevel 1 goto frontend_ready
set /a UI_WAIT+=2
if !UI_WAIT! GEQ 30 (
    echo [AVISO] Vite tardo mas de 30s en responder; revisa la ventana "Nexus Command Frontend (Vite)".
    goto open_app
)
goto wait_ui

:frontend_ready
echo       Frontend React OK (http://localhost:%FRONTEND_PORT%).

:open_app
echo [5/5] Abriendo Nexus Command en tu navegador...
start "" "http://localhost:%FRONTEND_PORT%"

:menu
echo.
echo ============================================================
echo   NEXUS COMMAND ESTA LISTO
echo ============================================================
echo   App Web:       http://localhost:%FRONTEND_PORT%
echo   Swagger API:   http://127.0.0.1:%BACKEND_PORT%/docs
echo   n8n Local:     http://localhost:%N8N_HOST_PORT%
echo ============================================================
echo   [1] Abrir App Nexus Command en el navegador
echo   [2] Abrir Backend Swagger API / Sandbox PII
echo   [3] Abrir n8n Local (puerto %N8N_HOST_PORT%)
echo   [4] Comprobar la instalacion
echo   [5] Detener todo (Frontend + Docker) y salir
echo   [0] Cerrar esta ventana (deja la app funcionando)
echo ============================================================
choice /C 123450 /N /M "Elige una opcion [0-5]: "

if errorlevel 6 goto exit_keep
if errorlevel 5 goto stop_all
if errorlevel 4 goto run_check
if errorlevel 3 goto open_n8n
if errorlevel 2 goto open_swagger
if errorlevel 1 goto open_web
goto menu

:open_web
start "" "http://localhost:%FRONTEND_PORT%"
goto menu

:open_swagger
start "" "http://127.0.0.1:%BACKEND_PORT%/docs"
goto menu

:open_n8n
start "" "http://localhost:%N8N_HOST_PORT%"
goto menu

:run_check
echo.
echo Comprobando la instalacion...
call npm.cmd run setup:check
echo.
pause
goto menu

:stop_all
echo.
call "%~dp0Detener_Nexus_Command.bat" --no-pause
exit /b 0

:exit_keep
echo.
echo Nexus Command sigue ejecutandose en segundo plano.
echo Cuando quieras apagarlo, haz doble clic en Detener_Nexus_Command.bat.
ping -n 4 127.0.0.1 >nul
exit /b 0

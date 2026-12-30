@echo off
cd /d "%~dp0"
title Calories Card
if not exist "app.py" goto nozip
if exist "venv\Scripts\python.exe" goto check
set "PY="
py -3 -c "import sys" >nul 2>nul && set "PY=py -3"
if not defined PY python -c "import sys" >nul 2>nul && set "PY=python"
if not defined PY goto nopython
echo Creating venv, please wait...
%PY% -m venv venv
if not exist "venv\Scripts\python.exe" goto failed
:check
"venv\Scripts\python.exe" -c "import flask, requests, cryptography" >nul 2>nul
if not errorlevel 1 goto run
echo Installing packages, please wait...
"venv\Scripts\python.exe" -m pip install --disable-pip-version-check --no-index --find-links=wheels -r requirements.txt
if not errorlevel 1 goto run
"venv\Scripts\python.exe" -m pip install --disable-pip-version-check --timeout 120 --retries 10 -r requirements.txt
if errorlevel 1 goto failed
:run
"venv\Scripts\python.exe" app.py --https
goto end
:nozip
echo [ERROR 1] Please extract the ZIP first, then run this file again.
goto end
:nopython
echo [ERROR 2] Python not found. Install it from https://www.python.org/downloads/
echo           and check "Add python.exe to PATH" during setup.
goto end
:failed
echo [ERROR 3] Setup failed. Please take a screenshot of this window.
:end
pause

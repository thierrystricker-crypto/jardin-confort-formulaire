@echo off
rem Clic droit -> Executer en tant qu'administrateur.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0installer-tache.ps1"
echo.
pause

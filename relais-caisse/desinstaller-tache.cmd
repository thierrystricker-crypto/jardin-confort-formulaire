@echo off
rem Clic droit -> Executer en tant qu'administrateur.
rem Arrete et retire la tache. La config (jeton) et le journal sont CONSERVES.
powershell -NoProfile -ExecutionPolicy Bypass -Command "Stop-ScheduledTask -TaskPath '\JardinConfort\' -TaskName 'RelaisCaisse' -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskPath '\JardinConfort\' -TaskName 'RelaisCaisse' -Confirm:$false; 'Tache retiree. Config et journal conserves dans %ProgramData%\JardinConfort\relais-caisse.'"
echo.
pause

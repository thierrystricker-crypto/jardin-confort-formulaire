@echo off
rem Tests du relais contre le FAUX pilote : aucun terminal, aucun simulateur, aucun argent.
rem Utilise des ports de test et un dossier temporaire ; ne touche pas a la vraie config.
cd /d "%~dp0"
"%ProgramFiles%\nodejs\node.exe" test\scenario.js
echo.
pause

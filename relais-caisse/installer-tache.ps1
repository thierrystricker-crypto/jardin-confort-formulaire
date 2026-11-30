# Installe le relais de caisse comme tache planifiee Windows (compte SYSTEM).
# A lancer EN ADMINISTRATEUR, via installer-tache.cmd. Relancable sans risque.
#   1. dossier de config %ProgramData%\JardinConfort\relais-caisse, reserve a SYSTEM
#      et aux Administrateurs (le jeton y est) ;
#   2. config creee depuis le modele avec un jeton neuf si elle n'existe pas, puis verifiee ;
#   3. tache \JardinConfort\RelaisCaisse : au demarrage de Windows, et toutes les
#      5 minutes si le relais s'est arrete (une seule instance a la fois).
# N'ouvre AUCUN port dans le pare-feu : le relais n'ecoute que sur 127.0.0.1.

$ErrorActionPreference = 'Stop'
$code = Split-Path -Parent $MyInvocation.MyCommand.Path
$node = Join-Path $env:ProgramFiles 'nodejs\node.exe'
$conf = Join-Path $env:ProgramData 'JardinConfort\relais-caisse'
$cfg  = Join-Path $conf 'config.json'
$relais = Join-Path $code 'relais.js'

if (-not (Test-Path $node)) { throw "Node introuvable : $node" }
New-Item -ItemType Directory -Force -Path $conf | Out-Null
# SID plutot que noms (Windows en francais) : S-1-5-18 = SYSTEM, S-1-5-32-544 = Administrateurs
& icacls $conf /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null

& $node $relais --creer-config $cfg
& $node $relais --verifier $cfg
if ($LASTEXITCODE -ne 0) {
  Write-Host ''
  Write-Host "Complete $cfg (voir LISEZ-MOI.md), puis relance installer-tache.cmd." -ForegroundColor Yellow
  exit 1
}

$action    = New-ScheduledTaskAction -Execute $node -Argument "`"$relais`" `"$cfg`"" -WorkingDirectory $code
$demarrage = New-ScheduledTaskTrigger -AtStartup
$veille    = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5)
$reglages  = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
               -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable `
               -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$compte    = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskPath '\JardinConfort\' -TaskName 'RelaisCaisse' -Action $action `
  -Trigger @($demarrage, $veille) -Settings $reglages -Principal $compte -Force | Out-Null
Start-ScheduledTask -TaskPath '\JardinConfort\' -TaskName 'RelaisCaisse'
Start-Sleep -Seconds 3
$t = Get-ScheduledTask -TaskPath '\JardinConfort\' -TaskName 'RelaisCaisse'
Write-Host ''
Write-Host "Tache \JardinConfort\RelaisCaisse : $($t.State)" -ForegroundColor Green
Write-Host "Journal : $conf\journal"

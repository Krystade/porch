# Registers the hidden "PorchRecorder" Scheduled Task: starts at logon, restarts every minute if it stops.
# Run once after ring-login: powershell -ExecutionPolicy Bypass -File recorder\install-task.ps1
$ErrorActionPreference = 'Stop'
$dir = $PSScriptRoot
$node = (Get-Command node).Source
$tsx = Join-Path $dir '..\node_modules\tsx\dist\cli.mjs' | Resolve-Path
# conhost --headless: no console window (a plain node action would open one at every logon)
$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless `"$node`" `"$tsx`" src\main.ts" -WorkingDirectory $dir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'PorchRecorder' -Action $action -Trigger $trigger -Settings $settings -Description 'Porch: Ring doorbell recorder' -Force | Out-Null
Start-ScheduledTask -TaskName 'PorchRecorder'
Write-Host 'PorchRecorder registered and started. Log: recorder\.secrets\recorder.log'

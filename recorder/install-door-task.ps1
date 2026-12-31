# Only needed once, and after a change to door-trial.ts, keep-running.ts or the task itself. Everything else loads with
# `npm -w recorder run door-update`, no admin rights needed.
# Registers the hidden "PorchDoor" Scheduled Task: the front-door unlock (src\door-trial.ts keeps src\door-watch.ts going), kept running on its own.
# - Without admin rights it runs while this user is signed in (a locked screen is fine) and starts at logon.
# - From an elevated PowerShell it also runs before anyone signs in, like PorchRecorder (S4U, at startup).
# - Either way a repeating 5-minute trigger starts it again if it ever stops; the watcher holds its own
#   single-instance lock, so an extra copy exits at once.
#   powershell -ExecutionPolicy Bypass -File recorder\install-door-task.ps1
$ErrorActionPreference = 'Stop'
$dir = $PSScriptRoot
$node = (Get-Command node).Source
$tsx = Join-Path $dir '..\node_modules\tsx\dist\cli.mjs' | Resolve-Path
$me = "$env:USERDOMAIN\$env:USERNAME"
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

# The same saved ffmpeg path as the recorder's task.
& $node $tsx (Join-Path $dir 'src\save-ffmpeg.ts')
if ($LASTEXITCODE -ne 0) { throw 'ffmpeg not found: install it (winget install Gyan.FFmpeg) or set FFMPEG, then run this again.' }

$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless `"$node`" `"$tsx`" src\door-trial.ts" -WorkingDirectory $dir
$triggers = @(
  (New-ScheduledTaskTrigger -AtLogOn -User $me),
  (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5))
)
if ($admin) { $triggers += New-ScheduledTaskTrigger -AtStartup }
$logon = if ($admin) { 'S4U' } else { 'Interactive' }
$principal = New-ScheduledTaskPrincipal -UserId $me -LogonType $logon -RunLevel Limited
# Priority 4 is normal; the default, 7, would let a game slow the face check down.
$settings = New-ScheduledTaskSettingsSet -Priority 4 -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -DontStopOnIdleEnd -MultipleInstances IgnoreNew

# Ending the task ends conhost, but its node child can outlive it.
if (Get-ScheduledTask -TaskName 'PorchDoor' -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName 'PorchDoor' }
$repo = (Resolve-Path (Join-Path $dir '..')).Path
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
  Where-Object { $_.CommandLine -match 'src\\door-(trial|watch)\.ts' -and $_.CommandLine -like "*$repo*" } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

Register-ScheduledTask -TaskName 'PorchDoor' -Action $action -Trigger $triggers -Principal $principal -Settings $settings `
  -Description 'Porch: front-door unlock' -Force | Out-Null
Start-ScheduledTask -TaskName 'PorchDoor'
Write-Host "PorchDoor registered and started ($logon). Log: recorder\.secrets\door-trial.log"

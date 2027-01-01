# Registers the hidden "PorchRecorder" Scheduled Task.
# - Runs at startup whether or not anyone is signed in (S4U: no stored password), so a reboot after a shutdown or a
#   Windows update brings the recorder back without a logon.
# - Starts it again if it ever stops: a repeating 5-minute trigger with "ignore new instance" relaunches it when it
#   isn't running (Task Scheduler's restart-on-failure doesn't fire on a non-zero exit code), plus restart-on-failure.
#   The recorder holds a single-instance lock, so an extra copy exits at once.
# - Saves ffmpeg's full path in config.json first, so the task doesn't depend on this user's environment.
# Only needed once, and after a change to recorder-keep.ts, keep-running.ts or the task itself. Everything else loads with
# `npm -w recorder run recorder-update`, no admin rights needed.
# Run from an elevated PowerShell, after ring-login:
#   powershell -ExecutionPolicy Bypass -File recorder\install-task.ps1
$ErrorActionPreference = 'Stop'
$dir = $PSScriptRoot
$node = (Get-Command node).Source
$tsx = Join-Path $dir '..\node_modules\tsx\dist\cli.mjs' | Resolve-Path
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { throw 'Run this from an elevated PowerShell: a task that runs without a logon (S4U) needs it.' }

# Without a logon (S4U) the task may not get this user's LOCALAPPDATA or PATH, which is how winget's ffmpeg is found.
# Find it now, as this user, and save the full path in .secrets\config.json (ffmpegPath reads it first).
& $node $tsx (Join-Path $dir 'src\save-ffmpeg.ts')
if ($LASTEXITCODE -ne 0) { throw 'ffmpeg not found: install it (winget install Gyan.FFmpeg) or set FFMPEG, then run this again.' }

# conhost --headless: no console window, even if the task is ever switched to run only when signed in.
$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless `"$node`" `"$tsx`" src\recorder-keep.ts" -WorkingDirectory $dir
$triggers = @(
  (New-ScheduledTaskTrigger -AtStartup),
  (New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"),
  # No RepetitionDuration: repeats indefinitely.
  (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5))
)
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType S4U -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -DontStopOnIdleEnd -MultipleInstances IgnoreNew

# Stop the running copy first: ending the task ends conhost, but its node child can outlive it, and recorders from
# before the single-instance lock would run alongside the new one.
if (Get-ScheduledTask -TaskName 'PorchRecorder' -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName 'PorchRecorder' }
$repo = (Resolve-Path (Join-Path $dir '..')).Path
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
  Where-Object { ($_.CommandLine -like '*src\main.ts*' -or $_.CommandLine -like '*src\recorder-keep.ts*') -and $_.CommandLine -like "*$repo*" } |
  # The keeper first, or it would start the recorder again. The recorder ends by itself once its keeper is gone.
  Sort-Object { $_.CommandLine -notlike '*src\recorder-keep.ts*' } |
  ForEach-Object { Write-Host "Stopping the old recorder (pid $($_.ProcessId))"; Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

Register-ScheduledTask -TaskName 'PorchRecorder' -Action $action -Trigger $triggers -Principal $principal -Settings $settings `
  -Description 'Porch: Ring doorbell recorder' -Force | Out-Null
Start-ScheduledTask -TaskName 'PorchRecorder'
Write-Host 'PorchRecorder registered and started (at startup, signed in or not). Log: recorder\.secrets\recorder.log'

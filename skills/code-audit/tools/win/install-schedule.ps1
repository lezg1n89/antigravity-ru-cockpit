# Registers (or removes) the nightly code-audit as a Windows Scheduled Task -- the Windows
# replacement for launchd/cron on macOS.
#
# ASCII-ONLY BY DESIGN -- see the header of toast.ps1 for the cp1251 reason.
#
# THIS SCRIPT CHANGES PERSISTENT SYSTEM STATE (a scheduled task under your user account).
# It needs no administrator rights, and it registers under HKCU only. Run it yourself after
# reading it; -DryRun prints exactly what would be registered and touches nothing.
#
#   .\install-schedule.ps1 -Project C:\code\proj1,C:\code\proj2 -DryRun
#   .\install-schedule.ps1 -Project C:\code\proj1 -At 03:00 -Budget 6000k
#   .\install-schedule.ps1 -Uninstall
#
# Settings chosen deliberately:
#   -WakeToRun                  wake the machine at 03:00 (the macOS pmset/caffeinate combo).
#   -DontStopIfGoingOnBatteries do not kill a running multi-hour audit on unplug.
#   -StartWhenAvailable         machine was off at 03:00 -> run at the next opportunity,
#                               instead of silently skipping the night.
#   -MultipleInstances IgnoreNew a long run must not be joined by tomorrow's run.
#   LogonType Interactive       runs in the logged-on session, so the toast alarm is visible
#                               and claude sees the same profile as an interactive run.
# Staying awake DURING the run is not a scheduler setting -- see win/keep-awake.ps1.
param(
  [string[]]$Project,
  [string]$At = '03:00',
  [string]$TaskName = 'ClaudeNightlyCodeAudit',
  [string]$Budget = '6000k',
  [int]$TimeLimitHours = 8,
  [string]$BashExe = 'C:\Program Files\Git\bin\bash.exe',
  [switch]$DryRun,
  [switch]$Uninstall
)
$ErrorActionPreference = 'Stop'

if ($Uninstall) {
  $existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($null -eq $existing) {
    Write-Output "Task '$TaskName' is not registered -- nothing to remove."
    exit 0
  }
  if ($DryRun) {
    Write-Output "DRY-RUN: would unregister task '$TaskName'."
    exit 0
  }
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  Write-Output "Task '$TaskName' removed."
  exit 0
}

if (-not $Project -or $Project.Count -eq 0) {
  Write-Error "At least one -Project path is required (or use -Uninstall)."
  exit 2
}

# Bare `bash` on PATH is WSL, which has a different $HOME and no Git Bash tooling. Refuse
# loudly rather than register a task that would fail every night in a confusing way.
if (-not (Test-Path -LiteralPath $BashExe)) {
  Write-Error "Git Bash not found at '$BashExe'. Pass -BashExe with the real path. (Bare 'bash' on PATH is WSL -- not usable here.)"
  exit 2
}

function ConvertTo-MsysPath([string]$p) {
  $full = (Resolve-Path -LiteralPath $p).Path
  if ($full -match '^([A-Za-z]):\\(.*)$') {
    return '/' + $Matches[1].ToLower() + '/' + ($Matches[2] -replace '\\', '/')
  }
  return ($full -replace '\\', '/')
}

$wrapper = Join-Path $PSScriptRoot '..\nightly-review-windows.sh'
if (-not (Test-Path -LiteralPath $wrapper)) {
  Write-Error "Wrapper not found: $wrapper"
  exit 2
}
$wrapperMsys = ConvertTo-MsysPath $wrapper

$projMsys = @()
foreach ($p in $Project) {
  if (-not (Test-Path -LiteralPath $p)) {
    Write-Error "Project path does not exist: $p"
    exit 2
  }
  $m = ConvertTo-MsysPath $p
  # Paths are embedded into a single-quoted bash string below; a quote in the path would
  # break out of it. Refuse instead of building a command that means something else.
  if ($m.Contains("'") -or $Budget.Contains("'")) {
    Write-Error "Single quotes are not supported in project paths or budget: $m"
    exit 2
  }
  $projMsys += $m
}

# NIGHTLY_LOG is passed EXPLICITLY rather than left to the wrapper's tty heuristic: a task
# started by the scheduler can still own a hidden console, which makes `! -t 1` false and
# would drop the whole night's output on the floor. Naming the file removes the guesswork.
$logMsys = ConvertTo-MsysPath $env:USERPROFILE
$logMsys = "$logMsys/nightly-review.log"
if ($logMsys.Contains("'")) {
  Write-Error "Single quotes are not supported in the log path: $logMsys"
  exit 2
}

$inner = "NIGHTLY_BUDGET='$Budget' NIGHTLY_LOG='$logMsys' exec '$wrapperMsys'"
foreach ($m in $projMsys) { $inner += " '$m'" }
$arguments = '-c "' + $inner + '"'

$trigger = New-ScheduledTaskTrigger -Daily -At (Get-Date $At)
$action = New-ScheduledTaskAction -Execute $BashExe -Argument $arguments
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -WakeToRun `
  -ExecutionTimeLimit (New-TimeSpan -Hours $TimeLimitHours) `
  -MultipleInstances IgnoreNew
# Default task priority is 7 (below normal) and throttles I/O for a run that reads whole
# repositories. 5 = normal-ish without competing with foreground work.
$settings.Priority = 5
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited

Write-Output "Task name : $TaskName"
Write-Output "Runs at   : $At daily (wake-to-run, resumes if machine was off)"
Write-Output "Execute   : $BashExe"
Write-Output "Arguments : $arguments"
Write-Output "Time limit: $TimeLimitHours h"
Write-Output "Log       : $logMsys (passed explicitly, appended every run)"

if ($DryRun) {
  Write-Output ''
  Write-Output 'DRY-RUN: nothing was registered.'
  exit 0
}

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger `
  -Settings $settings -Principal $principal `
  -Description 'Nightly code-audit (report-only) via Claude Code. See skills/code-audit/tools/nightly-review.sh' `
  -Force | Out-Null

Write-Output ''
Write-Output "Registered. Verify:  Get-ScheduledTask -TaskName $TaskName | Get-ScheduledTaskInfo"
Write-Output "Run once now:        Start-ScheduledTask -TaskName $TaskName"
Write-Output "Remove:              .\install-schedule.ps1 -Uninstall"

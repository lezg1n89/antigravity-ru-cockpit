# Windows counterpart of `caffeinate -i -w <pid>` for nightly-review.sh.
#
# WHY THIS EXISTS AND WHY THE SCHEDULER CANNOT DO IT
# Task Scheduler can only WAKE the machine to start a task (WakeToRun) and refuse to stop it
# on battery. It has no "do not fall asleep WHILE running" setting at all. A multi-hour audit
# would idle-sleep midway, the run would be cut off, and the morning briefing would say
# "audit did not finish" with no readable cause. SetThreadExecutionState is the actual
# mechanism, and the assertion lives as long as the thread that made it -- hence a small
# background process that holds it and clears it on exit.
#
# Mirrors the macOS shape on purpose: a background assertion bound to the caller's PID, so it
# dies together with the run instead of leaking a permanent no-sleep state onto the machine.
#
# ASCII-ONLY BY DESIGN -- see the header of toast.ps1 for the cp1251 reason.
#
# Usage (from Git Bash; $$ is the MSYS pid, Windows needs /proc/$$/winpid):
#   powershell -NoProfile -ExecutionPolicy Bypass -File keep-awake.ps1 -TargetPid <winpid> &
param(
  [Parameter(Mandatory = $true)][int]$TargetPid,
  [int]$PollSeconds = 15
)
$ErrorActionPreference = 'Stop'

Add-Type -Namespace Win32 -Name Power -MemberDefinition @'
[DllImport("kernel32.dll", SetLastError = true)]
public static extern uint SetThreadExecutionState(uint esFlags);
'@

# ES_CONTINUOUS (0x80000000) = keep the assertion until cleared, not just once.
# ES_SYSTEM_REQUIRED (0x00000001) = system stays awake. Display is deliberately NOT held:
# `caffeinate -i` keeps the machine, not the screen, alive.
$ES_CONTINUOUS = [uint32]2147483648
$ES_SYSTEM_REQUIRED = [uint32]1
$ES_KEEP_AWAKE = [uint32]($ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED)

# Return value is the PREVIOUS state; 0 means the call failed. Report loudly instead of
# pretending the machine is being held awake.
$prev = [Win32.Power]::SetThreadExecutionState($ES_KEEP_AWAKE)
if ($prev -eq 0) {
  Write-Output 'KEEPAWAKE_FAIL: SetThreadExecutionState returned 0'
  exit 1
}
Write-Output "KEEPAWAKE_ON pid=$TargetPid"

try {
  while ($true) {
    $p = Get-Process -Id $TargetPid -ErrorAction SilentlyContinue
    if (-not $p) { break }
    Start-Sleep -Seconds $PollSeconds
  }
}
finally {
  # Drop the assertion no matter how we leave, so a crashed run cannot leave the machine
  # permanently unable to sleep.
  [Win32.Power]::SetThreadExecutionState($ES_CONTINUOUS) | Out-Null
}
Write-Output 'KEEPAWAKE_OFF'
exit 0

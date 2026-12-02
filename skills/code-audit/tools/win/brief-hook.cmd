@echo off
REM Windows launcher for the morning-brief SessionStart hook.
REM
REM WHY A .cmd WRAPPER (same trap as guards/run-guards.cmd):
REM   Claude Code on Windows auto-prepends "bash" to any hook command whose text
REM   contains ".sh". A bare "bash" resolves through PATH to System32\bash.exe --
REM   the WSL launcher, not Git Bash. Keeping ".sh" out of the hook command line
REM   avoids the auto-prepend; cmd.exe then calls Git Bash by absolute path.
REM
REM Silent by design: prints only when the nightly audit has findings or an error.
REM Never fails the session -- a broken brief must not block work, so exit is always 0.
REM
REM JUSTIFIED-BY: Windows + Claude Code's .sh auto-prepend + Git Bash absent from PATH
REM   ahead of System32. If any stops holding, settings.json can call brief-hook.sh direct.

setlocal
set "HOOK_DIR=%~dp0"
set "GIT_BASH=C:\Program Files\Git\bin\bash.exe"

if not exist "%GIT_BASH%" exit /b 0

"%GIT_BASH%" "%HOOK_DIR%..\brief-hook.sh"
exit /b 0

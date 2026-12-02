<#
.SYNOPSIS
  Безопасная настройка защитных списков deny / ask поверх режима Turbo в Antigravity 2.0 (Windows 11).

.DESCRIPTION
  - Проверяет, что окно Antigravity закрыто (чтобы приложение не затёрло config.json из памяти).
  - Сохраняет заводскую резервную копию config.json.orig.bak при первом запуске.
  - Очищает старые одноразовые команды скачивания changelog.md из allow.
  - Добавляет согласованные списки deny (ключи ~/.hh, ~/.ssh, ~/.claude, .git/) и ask (удаление, force-push, реестр, службы, установщики) без шумных сетевых проверок.
  - Поддерживает режимы -Check (проверка без изменений) и -Restore (полный откат из бэкапа).
#>
[CmdletBinding()]
param(
  [string]$ConfigPath = "",
  [switch]$Check,
  [switch]$Restore,
  [switch]$Force,
  [string]$UserProfileOverride = ""
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$effectiveProfile = if ($UserProfileOverride) { $UserProfileOverride } else { $env:USERPROFILE }
$targetConfig = if ($ConfigPath) {
  [System.IO.Path]::GetFullPath($ConfigPath)
} else {
  Join-Path $effectiveProfile ".gemini\config\config.json"
}

$bakPath = "$targetConfig.orig.bak"
$stagedPath = "$targetConfig.staged"

Write-Host "=== Защитные правила разрешений Antigravity 2.0 (поверх режима Turbo) ==="
Write-Host "Файл настроек: $targetConfig"

if (-not (Test-Path -LiteralPath $targetConfig)) {
  throw "Файл настроек не найден: $targetConfig"
}

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

# Нормализуем домашнюю папку под формат правил Antigravity на Windows (без буквы диска C:, прямые слэши /)
$normUserDir = (($effectiveProfile -replace '^[A-Za-z]:', '') -replace '\\', '/').TrimEnd('/')

$desiredDeny = @(
  "read_file($normUserDir/.hh)",
  "read_file($normUserDir/.ssh)",
  "read_file($normUserDir/.claude/.credentials.json)",
  "write_file($normUserDir/.claude)",
  "write_file(.git/)"
)

$desiredAsk = @(
  "command(rm -rf)",
  "command(rmdir /s)",
  "command(rd /s)",
  "command(del /s)",
  "command(regex:.*(Remove-Item|\bri\b).*-Recurse.*)",
  "command(git push --force)",
  "command(git push -f)",
  "command(regex:git push .*(--force|-f)\b.*)",
  "command(git reset --hard)",
  "command(git clean -f)",
  "command(git clean -fd)",
  "command(git clean -fdx)",
  "command(reg add)",
  "command(reg delete)",
  "command(reg import)",
  "command(schtasks)",
  "command(regex:.*Register-ScheduledTask.*)",
  "command(sc.exe)",
  "command(regex:.*(Set-Service|New-Service|Remove-Service).*)",
  "command(winget)",
  "command(choco)",
  "command(msiexec)",
  "command(npm install -g)"
)

$rawJson = [System.IO.File]::ReadAllText($targetConfig, [System.Text.Encoding]::UTF8)
$cfg = $rawJson | ConvertFrom-Json

if ($Check) {
  $grants = $cfg.userSettings.globalPermissionGrants
  $denyCnt = if ($grants -and $grants.deny) { @($grants.deny).Count } else { 0 }
  $askCnt = if ($grants -and $grants.ask) { @($grants.ask).Count } else { 0 }
  $allowCnt = if ($grants -and $grants.allow) { @($grants.allow).Count } else { 0 }
  $hasBak = if (Test-Path -LiteralPath $bakPath) { "ДА ($bakPath)" } else { "НЕТ" }
  Write-Host "Текущих правил deny: $denyCnt | ask: $askCnt | allow: $allowCnt"
  Write-Host "Резервная копия: $hasBak"
  Write-Host "[Готово] Проверка завершена без изменения файлов."
  exit 0
}

if (-not $Force -and (-not $ConfigPath)) {
  $running = @(Get-Process -Name "Antigravity" -ErrorAction SilentlyContinue)
  if ($running.Count -gt 0) {
    Write-Host "[!] Обнаружено запущенных процессов Antigravity.exe: $($running.Count)." -ForegroundColor Yellow
    $answer = Read-Host "Закрыть Antigravity сейчас для безопасного обновления config.json? [y/N]"
    if ($answer -match '^(y|yes|д|да)$') {
      foreach ($p in $running) {
        try { [void]$p.CloseMainWindow() } catch {}
      }
      Write-Host "[*] Ожидание завершения всех процессов Antigravity.exe (до 10 секунд)..." -ForegroundColor Gray
      $deadline = (Get-Date).AddSeconds(10)
      while ((Get-Date) -lt $deadline) {
        $left = @(Get-Process -Name "Antigravity" -ErrorAction SilentlyContinue)
        if ($left.Count -eq 0) { break }
        Start-Sleep -Milliseconds 500
      }
      $stillRunning = @(Get-Process -Name "Antigravity" -ErrorAction SilentlyContinue)
      if ($stillRunning.Count -gt 0) {
        throw "Фоновый процесс Antigravity.exe всё ещё активен ($($stillRunning.Count)). Закройте значок в трее и повторите запуск."
      }
    } else {
      throw "Окно Antigravity сейчас запущено (процессов: $($running.Count)). Закройте Antigravity перед запуском скрипта, чтобы приложение не перезаписало config.json из памяти."
    }
  }
} elseif (-not $Force -and $ConfigPath) {
  $running = @(Get-Process -Name "Antigravity" -ErrorAction SilentlyContinue)
  if ($running.Count -gt 0) {
    throw "Окно Antigravity сейчас запущено (процессов: $($running.Count)). Закройте Antigravity перед запуском скрипта (или передайте -Force для теста)."
  }
}

if ($Restore) {
  if (-not (Test-Path -LiteralPath $bakPath)) {
    throw "Резервная копия не найдена: $bakPath"
  }
  $bakContent = [System.IO.File]::ReadAllText($bakPath, [System.Text.Encoding]::UTF8)
  $null = $bakContent | ConvertFrom-Json
  [System.IO.File]::WriteAllText($stagedPath, $bakContent, $utf8NoBom)
  Move-Item -LiteralPath $stagedPath -Destination $targetConfig -Force
  Write-Host "[Готово] Настройки восстановлены из резервной копии: $bakPath"
  exit 0
}

if (-not (Test-Path -LiteralPath $bakPath)) {
  [System.IO.File]::WriteAllText($bakPath, $rawJson, $utf8NoBom)
  Write-Host "Создана резервная копия исходного файла: $bakPath"
}

if (-not $cfg.PSObject.Properties["userSettings"] -or $null -eq $cfg.userSettings) {
  $cfg | Add-Member -MemberType NoteProperty -Name "userSettings" -Value ([PSCustomObject]@{}) -Force
}

if (-not $cfg.userSettings.PSObject.Properties["globalPermissionGrants"] -or $null -eq $cfg.userSettings.globalPermissionGrants) {
  $cfg.userSettings | Add-Member -MemberType NoteProperty -Name "globalPermissionGrants" -Value ([PSCustomObject]@{}) -Force
}

$grantsObj = $cfg.userSettings.globalPermissionGrants

# 1. В allow убираем только старые одноразовые команды скачивания changelog.md, сохраняя возможные пользовательские правила
$allowList = [System.Collections.Generic.List[string]]::new()
if ($grantsObj.PSObject.Properties["allow"] -and $null -ne $grantsObj.allow) {
  foreach ($a in @($grantsObj.allow)) {
    $as = [string]$a
    if ($as -and ($as -notmatch "antigravity\.google/docs/changelog\.md")) {
      [void]$allowList.Add($as)
    }
  }
}

# 2. Объединяем существующие правила deny и ask с нашими без дубликатов
$existingDeny = if ($grantsObj.PSObject.Properties["deny"] -and $null -ne $grantsObj.deny) { @($grantsObj.deny) } else { @() }
$mergedDeny = [System.Collections.Generic.List[string]]::new()
foreach ($item in ($existingDeny + $desiredDeny)) {
  $s = [string]$item
  if ($s -and -not $mergedDeny.Contains($s)) { [void]$mergedDeny.Add($s) }
}

$existingAsk = if ($grantsObj.PSObject.Properties["ask"] -and $null -ne $grantsObj.ask) { @($grantsObj.ask) } else { @() }
$mergedAsk = [System.Collections.Generic.List[string]]::new()
foreach ($item in ($existingAsk + $desiredAsk)) {
  $s = [string]$item
  if ($s -and -not $mergedAsk.Contains($s)) { [void]$mergedAsk.Add($s) }
}

$grantsObj | Add-Member -MemberType NoteProperty -Name "allow" -Value ([string[]]$allowList.ToArray()) -Force
$grantsObj | Add-Member -MemberType NoteProperty -Name "deny" -Value ([string[]]$mergedDeny.ToArray()) -Force
$grantsObj | Add-Member -MemberType NoteProperty -Name "ask" -Value ([string[]]$mergedAsk.ToArray()) -Force

$newJson = ($cfg | ConvertTo-Json -Depth 20) + "`n"
$null = $newJson | ConvertFrom-Json

[System.IO.File]::WriteAllText($stagedPath, $newJson, $utf8NoBom)
Move-Item -LiteralPath $stagedPath -Destination $targetConfig -Force

Write-Host "Записано правил deny: $($mergedDeny.Count) | ask: $($mergedAsk.Count) | allow: $($allowList.Count)"
Write-Host "[Готово] Защитные правила успешно применены к $targetConfig"

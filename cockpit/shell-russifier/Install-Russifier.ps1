<#
.SYNOPSIS
  Локальный установщик русификатора оболочки Antigravity 2.0 и строки Пульта над чатом (F-24..F-26).

.DESCRIPTION
  Безопасно проверяет закрытие процесса Antigravity.exe, создаёт заводской бэкап
  app.asar.orig.<version>.bak + .sha256, проверяет синтаксис всех модифицируемых JS через vm.Script
  и атомарно подменяет app.asar через app.asar.staged. Никаких скачиваний из интернета.

.PARAMETER Restore
  Мгновенный возврат 100% заводского app.asar из резервной копии с проверкой SHA-256.

.PARAMETER Check
  Проверка статуса установки и целостности бэкапа без изменения файлов.

.PARAMETER AppPath
  Явный путь к папке установки Antigravity или напрямую к файлу app.asar.

.PARAMETER Force
  Принудительный запуск без интерактивного подтверждения (используйте осторожно).

.EXAMPLE
  .\Install-Russifier.ps1
  .\Install-Russifier.ps1 -Check
  .\Install-Russifier.ps1 -Restore
  .\Install-Russifier.ps1 -AppPath "D:\Apps\Antigravity"
#>
[CmdletBinding()]
param(
  [switch]$Restore,
  [switch]$Check,
  [string]$AppPath = '',
  [string]$PermissionsConfigPath = '',
  [switch]$SkipPermissions,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$PatcherPath = Join-Path $ScriptDir 'patcher.mjs'
$SafePermsPath = Join-Path $ScriptDir 'Apply-SafePermissions.ps1'
$NodeModulesAsar = Join-Path $ScriptDir 'node_modules\@electron\asar'

Write-Host '=== Русификатор оболочки Antigravity 2.0 + строка Пульта над чатом ===' -ForegroundColor Cyan

# 1. Проверка наличия Node.js
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Error 'Не найден Node.js (требуется Node 20+). Установите Node.js и повторите запуск.'
  exit 1
}

# 2. Проверка локальных зависимостей (@electron/asar)
if (-not (Test-Path $NodeModulesAsar)) {
  Write-Host '[*] Не найдена папка node_modules/@electron/asar. Выполните локально "npm install" в папке shell-russifier.' -ForegroundColor Yellow
  $npmCmd = Get-Command npm -ErrorAction SilentlyContinue
  if ($npmCmd) {
    Push-Location $ScriptDir
    try {
      & npm install --no-audit --no-fund
      if ($LASTEXITCODE -ne 0) {
        throw 'Команда npm install завершилась с ошибкой.'
      }
    } finally {
      Pop-Location
    }
  } else {
    Write-Error 'npm не найден. Установите зависимости в папке shell-russifier вручную.'
    exit 1
  }
}

# 3. Проверка запущенного Antigravity.exe (кроме режима -Check и если -AppPath указывает на сторонний тестовый .asar)
$isModifyingLiveApp = (-not $Check) -and (-not ($AppPath -and $AppPath.ToLower().EndsWith('.asar')))
if ($isModifyingLiveApp) {
  $procs = @(Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue)
  if ($procs.Count -gt 0) {
    Write-Host "[!] Обнаружено запущенных процессов Antigravity.exe: $($procs.Count)." -ForegroundColor Yellow
    if ($Force) {
      Write-Host '[*] Передан флаг -Force: отправляю штатный сигнал закрытия окна (CloseMainWindow)...' -ForegroundColor Yellow
      foreach ($p in $procs) {
        try { [void]$p.CloseMainWindow() } catch {}
      }
      Start-Sleep -Seconds 3
    } else {
      $answer = Read-Host 'Закрыть Antigravity сейчас для безопасного обновления app.asar? [y/N]'
      if ($answer -match '^(y|yes|д|да)$') {
        foreach ($p in $procs) {
          try { [void]$p.CloseMainWindow() } catch {}
        }
        Write-Host '[*] Ожидание завершения Antigravity.exe (до 10 секунд)...' -ForegroundColor Gray
        $deadline = (Get-Date).AddSeconds(10)
        while ((Get-Date) -lt $deadline) {
          $left = @(Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue)
          if ($left.Count -eq 0) { break }
          Start-Sleep -Milliseconds 500
        }
      } else {
        Write-Host '[Отмена] Закройте Antigravity вручную и запустите скрипт снова.' -ForegroundColor Yellow
        exit 2
      }
    }

    $remaining = @(Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue)
    if ($remaining.Count -gt 0) {
      Write-Error 'Процесс Antigravity.exe всё ещё запущен. Закройте программу (включая значок в трее) и повторите попытку.'
      exit 1
    }
  }
}

# 4. Формирование аргументов для patcher.mjs
$nodeArgs = @($PatcherPath)
if ($Restore) { $nodeArgs += '--restore' }
if ($Check) { $nodeArgs += '--check' }
if ($Force) { $nodeArgs += '--force' }
if ($AppPath) {
  $nodeArgs += '--app-path'
  $nodeArgs += $AppPath
}

& node @nodeArgs
$code = $LASTEXITCODE

if ($code -eq 0) {
  $shouldManagePerms = (-not $SkipPermissions) -and (Test-Path -LiteralPath $SafePermsPath) -and ($isModifyingLiveApp -or [bool]$PermissionsConfigPath)
  $targetPermsConfig = if ($PermissionsConfigPath) { $PermissionsConfigPath } else { Join-Path $env:USERPROFILE '.gemini\config\config.json' }

  if ($Restore) {
    Write-Host '[Готово] Заводской английский интерфейс Antigravity 2.0 восстановлен.' -ForegroundColor Green
  } elseif ($Check) {
    if ((-not $SkipPermissions) -and (Test-Path -LiteralPath $SafePermsPath) -and (-not $AppPath -or $PermissionsConfigPath) -and (Test-Path -LiteralPath $targetPermsConfig)) {
      & $SafePermsPath -ConfigPath $targetPermsConfig -Check
    }
    Write-Host '[Готово] Проверка завершена без изменения файлов.' -ForegroundColor Green
  } else {
    if ($shouldManagePerms -and (Test-Path -LiteralPath $targetPermsConfig)) {
      Write-Host ''
      & $SafePermsPath -ConfigPath $targetPermsConfig -Force
    }
    Write-Host '[Готово] Русификация, закрепление Пульта и защитные правила успешно установлены. Можно запускать Antigravity!' -ForegroundColor Green
  }
} else {
  Write-Host "[Ошибка] patcher.mjs завершился с кодом $code." -ForegroundColor Red
}

exit $code

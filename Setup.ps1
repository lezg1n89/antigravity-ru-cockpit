<#
.SYNOPSIS
  Универсальный модульный установщик Русского Командного Пульта, русификатора и окружения Antigravity 2.0 (Windows 11).

.DESCRIPTION
  Позволяет установить всю сборку целиком одной командой или выбрать отдельные модули:
  -OnlyCockpit    : только плагин «Русский Командный Пульт» (antigravity-ru-cockpit)
  -OnlyPlugins    : только плагины из папки plugins/ (можно ограничить через -PluginNames core-boosters,context7)
  -OnlySkills     : только независимые навыки из папки skills/ в ~/.agents/skills
  -OnlyRussifier  : только русификатор окна Antigravity (shell-russifier)
  -ApplyRussifier : применить патч русификации app.asar сразу после копирования (требует закрытого Antigravity)
#>
[CmdletBinding()]
param(
  [switch]$OnlyCockpit,
  [switch]$OnlyPlugins,
  [switch]$OnlySkills,
  [switch]$OnlyRussifier,
  [string[]]$PluginNames = @(),
  [switch]$ApplyRussifier,
  [switch]$SkipNpmInstall
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$TargetGeminiConfig = Join-Path $env:USERPROFILE '.gemini\config'
$TargetPluginsDir = Join-Path $TargetGeminiConfig 'plugins'
$TargetAgentsSkills = Join-Path $env:USERPROFILE '.agents\skills'
$TargetScratchRepo = Join-Path $env:USERPROFILE '.gemini\antigravity\scratch\antigravity-ru-cockpit'

$installAll = -not ($OnlyCockpit -or $OnlyPlugins -or $OnlySkills -or $OnlyRussifier)
$doCockpit = $installAll -or $OnlyCockpit
$doPlugins = $installAll -or $OnlyPlugins
$doSkills = $installAll -or $OnlySkills
$doRussifierCopy = $installAll -or $OnlyRussifier -or $ApplyRussifier

Write-Host '=== Установка окружения Antigravity 2.0 (antigravity-ru-cockpit) ===' -ForegroundColor Cyan
Write-Host "Профиль пользователя: $env:USERPROFILE"

function Invoke-RobocopySafe([string]$Src, [string]$Dst) {
  New-Item -ItemType Directory -Force -Path $Dst | Out-Null
  $null = robocopy $Src $Dst /E /R:2 /W:1 /MT:8 /NFL /NDL /NJH /NJS
  if ($LASTEXITCODE -ge 8) {
    throw "Ошибка robocopy ($Src -> $Dst), код $LASTEXITCODE."
  }
}

if ($doCockpit) {
  Write-Host '[1] Установка плагина «Русский Командный Пульт» (antigravity-ru-cockpit)...' -ForegroundColor Yellow
  $srcCockpitPlugin = Join-Path $RepoRoot 'cockpit\plugin'
  $dstCockpitPlugin = Join-Path $TargetPluginsDir 'antigravity-ru-cockpit'
  Invoke-RobocopySafe $srcCockpitPlugin $dstCockpitPlugin
  if (-not $SkipNpmInstall -and -not (Test-Path -LiteralPath (Join-Path $dstCockpitPlugin 'node_modules'))) {
    Write-Host '    Установка зависимостей плагина (npm install --omit=dev)...' -ForegroundColor DarkCyan
    Push-Location $dstCockpitPlugin
    try { npm install --omit=dev --no-audit --no-fund } finally { Pop-Location }
  }
}

if ($doRussifierCopy) {
  Write-Host '[2] Копирование репозитория Пульта и русификатора оболочки в scratch/antigravity-ru-cockpit...' -ForegroundColor Yellow
  Invoke-RobocopySafe (Join-Path $RepoRoot 'cockpit') $TargetScratchRepo
  $russDir = Join-Path $TargetScratchRepo 'shell-russifier'
  if (-not $SkipNpmInstall -and -not (Test-Path -LiteralPath (Join-Path $russDir 'node_modules'))) {
    Write-Host '    Установка зависимостей русификатора (npm install --omit=dev)...' -ForegroundColor DarkCyan
    Push-Location $russDir
    try { npm install --omit=dev --no-audit --no-fund } finally { Pop-Location }
  }
}

if ($doPlugins) {
  Write-Host '[3] Установка выбранных плагинов в ~/.gemini/config/plugins...' -ForegroundColor Yellow
  $srcPluginsRoot = Join-Path $RepoRoot 'plugins'
  $available = Get-ChildItem -Path $srcPluginsRoot -Directory | Select-Object -ExpandProperty Name
  $selected = if ($PluginNames.Count -gt 0) { $PluginNames } else { $available }
  foreach ($pn in $selected) {
    $srcP = Join-Path $srcPluginsRoot $pn
    if (Test-Path -LiteralPath $srcP) {
      Write-Host "    + плагин $pn"
      Invoke-RobocopySafe $srcP (Join-Path $TargetPluginsDir $pn)
    } else {
      Write-Warning "Плагин $pn не найден в папке plugins/"
    }
  }
}

if ($doSkills) {
  Write-Host '[4] Установка пользовательских навыков в ~/.agents/skills...' -ForegroundColor Yellow
  $srcSkillsRoot = Join-Path $RepoRoot 'skills'
  if (Test-Path -LiteralPath $srcSkillsRoot) {
    Invoke-RobocopySafe $srcSkillsRoot $TargetAgentsSkills
  }
}

$targetConfigJson = Join-Path $TargetGeminiConfig 'config.json'
$srcExampleConfig = Join-Path $RepoRoot 'config\config.example.json'
if ($installAll -and -not (Test-Path -LiteralPath $targetConfigJson) -and (Test-Path -LiteralPath $srcExampleConfig)) {
  New-Item -ItemType Directory -Force -Path $TargetGeminiConfig | Out-Null
  $userShort = Split-Path -Leaf $env:USERPROFILE
  $rawCfg = [System.IO.File]::ReadAllText($srcExampleConfig, [System.Text.Encoding]::UTF8)
  $adaptedCfg = $rawCfg -replace '<USER>', $userShort
  [System.IO.File]::WriteAllText($targetConfigJson, $adaptedCfg, (New-Object System.Text.UTF8Encoding($false)))
}

if ($doRussifierCopy) {
  $safePerms = Join-Path $TargetScratchRepo 'shell-russifier\Apply-SafePermissions.ps1'
  if (Test-Path -LiteralPath $safePerms) {
    & $safePerms -ConfigPath $targetConfigJson -Force
  }
}

$russifierScript = Join-Path $TargetScratchRepo 'shell-russifier\Install-Russifier.ps1'
if (($ApplyRussifier -or $OnlyRussifier) -and (Test-Path -LiteralPath $russifierScript)) {
  Write-Host '[5] Применение русификатора окна Antigravity...' -ForegroundColor Yellow
  & $russifierScript
} else {
  Write-Host ''
  Write-Host '[Готово] Выбранные модули установлены!' -ForegroundColor Green
  if (Test-Path -LiteralPath $russifierScript) {
    Write-Host 'Чтобы включить русский интерфейс окна, кнопку RU | EN и строку над чатом, закройте Antigravity и выполните:' -ForegroundColor Cyan
    Write-Host "& `"$russifierScript`""
  }
}

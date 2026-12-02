# Windows counterpart of macOS `osascript display notification` for nightly-review.sh.
# Shows a toast that lands in the Action Center and survives until the morning.
#
# ASCII-ONLY BY DESIGN. PowerShell 5.1 reads a .ps1 without a BOM using the system ANSI
# codepage (cp1251 here), so any Cyrillic literal in this file would arrive mangled and
# break the parser before anything runs. The caller therefore hands us base64 of UTF-8
# text -- the command line stays pure ASCII and the encoding question disappears.
#
# Usage (from Git Bash):
#   powershell -NoProfile -ExecutionPolicy Bypass -File toast.ps1 \
#     -TitleB64 "$(printf '%s' 'title' | base64 -w0)" \
#     -MessageB64 "$(printf '%s' 'text' | base64 -w0)"
#
# Exit 0 = shown, 1 = failed (caller treats failure as non-fatal: the morning briefing
# file stays the primary channel, the toast is the loud one).
param(
  [Parameter(Mandatory = $true)][string]$TitleB64,
  [Parameter(Mandatory = $true)][string]$MessageB64,
  # Optional base64 of a URI opened when the toast is clicked (e.g. file:///C:/.../brief.md).
  # Base64 again, not a plain string: a project path may contain non-ASCII, and PowerShell 5.1
  # mangles non-ASCII arguments the same way it mangles non-ASCII script bodies.
  [string]$LaunchUriB64 = ''
)
$ErrorActionPreference = 'Stop'

function ConvertFrom-B64([string]$s) {
  [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($s))
}

try {
  $title = ConvertFrom-B64 $TitleB64
  $message = ConvertFrom-B64 $MessageB64

  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  $tpl = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent(
    [Windows.UI.Notifications.ToastTemplateType]::ToastText02)
  $texts = $tpl.GetElementsByTagName('text')
  $texts.Item(0).AppendChild($tpl.CreateTextNode($title)) | Out-Null
  $texts.Item(1).AppendChild($tpl.CreateTextNode($message)) | Out-Null

  # Click action. Without it the toast is inert: clicking only dismisses it, which reads as
  # "the notification is broken". activationType=protocol makes Windows itself open the URI,
  # so it works even though we borrow PowerShell's AUMID (a COM activator would need a real
  # registered app). Protocol activation is also why the target must be a URI, not a path.
  if ($LaunchUriB64) {
    $uri = ConvertFrom-B64 $LaunchUriB64
    $root = $tpl.SelectSingleNode('/toast')
    $root.SetAttribute('activationType', 'protocol')
    $root.SetAttribute('launch', $uri)
  }

  $toast = New-Object Windows.UI.Notifications.ToastNotification $tpl
  # Built-in AUMID of Windows PowerShell. A toast needs a registered app id; using our own
  # unregistered string would make Show() a silent no-op.
  $aumid = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
  [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($aumid).Show($toast)
  Write-Output 'TOAST_OK'
  exit 0
}
catch {
  Write-Output ('TOAST_FAIL: ' + $_.Exception.Message)
  exit 1
}

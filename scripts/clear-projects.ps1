$ErrorActionPreference = 'Continue'

# Ensure MarkFlow is not running so storage is unlocked
Get-Process -Name 'markflow','MarkFlow' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 800

$root = Join-Path $env:LOCALAPPDATA 'com.exchangemd.app\EBWebView\Default'
if (-not (Test-Path $root)) {
  Write-Host "WebView profile not found: $root"
  exit 0
}

$targets = @(
  (Join-Path $root 'Local Storage'),
  (Join-Path $root 'Session Storage'),
  (Join-Path $root 'IndexedDB')
)

foreach ($t in $targets) {
  if (Test-Path $t) {
    Write-Host "Removing $t"
    Remove-Item -LiteralPath $t -Recurse -Force -ErrorAction SilentlyContinue
  } else {
    Write-Host "Skip missing $t"
  }
}

Write-Host 'Cleared MarkFlow WebView local data (projects / session / appearance cache).'

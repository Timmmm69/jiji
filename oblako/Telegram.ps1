# Read-only checks against the deployed Telegram application.
$ErrorActionPreference = 'Stop'
$protected = Join-Path $env:LOCALAPPDATA 'OblakoMG/serverless.dpapi'
$cli = Join-Path $PSScriptRoot 'node_modules/@tgcloud/cli/bin/tgcloud.js'
$prior = $env:TGCLOUD_TOKEN
Push-Location -LiteralPath (Join-Path $PSScriptRoot 'telegram')
try {
    $value = (Get-Content -LiteralPath $protected -Raw).Trim() | ConvertTo-SecureString
    $env:TGCLOUD_TOKEN = [Net.NetworkCredential]::new('', $value).Password
    if (-not $env:TGCLOUD_TOKEN.StartsWith('app9258878039:')) { throw 'Wrong Telegram application.' }
    if (-not (Test-Path -LiteralPath '.tgcloud/state.json')) {
        node $cli fetch
        if ($LASTEXITCODE -ne 0) { throw 'Cannot read Telegram deployment.' }
    }
    node $cli status
    if ($LASTEXITCODE -ne 0) { throw 'Cannot read Telegram status.' }
    node (Join-Path $PSScriptRoot 'check-menu.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Could not verify Telegram menus.' }
} finally {
    $env:TGCLOUD_TOKEN = $prior
    Pop-Location
}

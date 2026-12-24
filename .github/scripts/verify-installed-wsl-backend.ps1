param(
    [Parameter(Mandatory = $true)][string] $InstallDirectory,
    [Parameter(Mandatory = $true)][ValidatePattern('^ExodusFixture-[A-Za-z0-9-]+$')][string] $Distro,
    [Parameter(Mandatory = $true)][ValidatePattern('^/tmp/exodus-fixture-[A-Za-z0-9-]+$')][string] $FixtureHome,
    [Parameter(Mandatory = $true)][ValidatePattern('^[a-f0-9]{64}$')][string] $ExpectedArchiveSha,
    [Parameter(Mandatory = $true)][ValidatePattern('^[a-f0-9]{64}$')][string] $InstallerSha,
    [Parameter(Mandatory = $true)][ValidatePattern('^[a-f0-9]{40}$')][string] $ProductSha,
    [Parameter(Mandatory = $true)][ValidateSet('cold-install', 'restart', 'same-version-replacement')][string] $Phase,
    [Parameter(Mandatory = $true)][string] $ReceiptPath,
    [string] $PreviousReceiptPath = ''
)

$ErrorActionPreference = 'Stop'
$resources = Join-Path (Resolve-Path -LiteralPath $InstallDirectory) 'resources'
$archive = Join-Path $resources 'wsl-runtime.tar.gz'
$witness = Join-Path $PSScriptRoot 'wsl_release_witness.py'

# Independent expectation: the digest of the unique CLI entry inside the archive whose
# bytes match the build's recorded digest. The installer's readiness marker is not trusted.
$python = Get-Command python3 -ErrorAction SilentlyContinue
if ($null -eq $python) { $python = Get-Command python -ErrorAction SilentlyContinue }
if ($null -eq $python) { throw 'NOT_VERIFIED: python3 is required for the independent WSL witness.' }
$expectedJson = & $python.Source $witness expect --archive $archive --expected-archive-sha $ExpectedArchiveSha --sidecar "$archive.sha256"
if ($LASTEXITCODE -ne 0) {
    throw 'NOT_VERIFIED: the installed WSL archive is not the expected verified product artifact.'
}
$expected = ($expectedJson | Out-String) | ConvertFrom-Json
if ($expected.archiveSha256 -cne $ExpectedArchiveSha -or $expected.cliEntrySha256 -cnotmatch '^[a-f0-9]{64}$') {
    throw 'NOT_VERIFIED: independent CLI entry expectation is malformed.'
}

$wsl = Join-Path $env:SystemRoot 'System32\wsl.exe'
$distros = ((& $wsl --list --verbose | Out-String) -replace '\u0000', '')
if ($LASTEXITCODE -ne 0 -or $distros -notmatch "(?m)^\s*\*?\s*$([regex]::Escape($Distro))\s+\S+\s+2\s*$") {
    throw 'NOT_VERIFIED: load a dedicated WSL2 fixture distribution under the test Windows user.'
}

$receiptName = [IO.Path]::GetFileName($ReceiptPath)
$linuxReceipt = "$FixtureHome/receipts/$receiptName"
$probeArgs = @(
    '--distribution', $Distro, '--exec', 'python3', '-', 'probe',
    '--home', $FixtureHome,
    '--archive-sha', $ExpectedArchiveSha,
    '--expected-cli-sha', $expected.cliEntrySha256,
    '--installer-sha', $InstallerSha,
    '--product', $ProductSha,
    '--phase', $Phase,
    '--out', $linuxReceipt
)
if ($Phase -ne 'cold-install') {
    if (-not $PreviousReceiptPath) { throw 'NOT_VERIFIED: this phase needs the previous phase receipt.' }
    $previousName = [IO.Path]::GetFileName($PreviousReceiptPath)
    $linuxPrevious = "$FixtureHome/receipts/$previousName"
    & $wsl --distribution $Distro --exec mkdir -p "$FixtureHome/receipts"
    Get-Content -LiteralPath $PreviousReceiptPath -Raw | & $wsl --distribution $Distro --exec dd "of=$linuxPrevious" status=none
    if ($LASTEXITCODE -ne 0) { throw 'NOT_VERIFIED: could not stage the previous phase receipt.' }
    $probeArgs += @('--previous-receipt', $linuxPrevious)
} else {
    & $wsl --distribution $Distro --exec mkdir -p "$FixtureHome/receipts"
}

# Feed the reviewed probe over stdin so the distro needs no copy of the harness.
(Get-Content -LiteralPath $witness -Raw) -replace "`r", '' | & $wsl @probeArgs
if ($LASTEXITCODE -ne 0) {
    throw 'NOT_VERIFIED: the isolated installation has not demonstrated a live WSL Host matching the verified archive.'
}

$parent = Split-Path -Parent $ReceiptPath
if ($parent) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
& $wsl --distribution $Distro --exec cat $linuxReceipt | Set-Content -LiteralPath $ReceiptPath -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw 'NOT_VERIFIED: could not collect the WSL receipt.' }
$receipt = Get-Content -LiteralPath $ReceiptPath -Raw | ConvertFrom-Json
if ($receipt.result -cne 'PASS' -or $receipt.phase -cne $Phase -or
    $receipt.archiveSha256 -cne $ExpectedArchiveSha -or
    $receipt.expectedCliEntrySha256 -cne $expected.cliEntrySha256 -or
    $receipt.runningExecutableSha256 -cne $expected.cliEntrySha256) {
    throw 'NOT_VERIFIED: collected WSL receipt does not match the independent expectation.'
}
Write-Output "WSL receipt $Phase`: archive=$ExpectedArchiveSha cli=$($expected.cliEntrySha256)"

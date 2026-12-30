param(
    [Parameter(Mandatory = $true)][ValidatePattern('^[a-f0-9]{40}$')][string] $ProductSha,
    # Directory holding candidate/ and replacement/ installers, each with its nsis receipt,
    # plus the two Linux CLI archives whose bytes the installers embed.
    [Parameter(Mandatory = $true)][string] $ArtifactDirectory,
    [Parameter(Mandatory = $true)][string] $ReceiptDirectory
)

# Installed Windows + WSL2 release witness for one exact candidate:
# cold install, app restart, and same-version replacement with a changed WSL archive.
# Every phase leaves a receipt written by wsl_release_witness.py, which compares the live
# WSL Host executable with the unique CLI entry of the verified archive.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false

function Fail([string] $Stage) {
    Write-Output "NOT_VERIFIED stage=$Stage"
    exit 1
}

if ($env:RUNNER_OS -ne 'Windows' -or $env:RUNNER_ARCH -ne 'X64') { Fail 'wsl-windows-x64-runner' }
$wsl = Join-Path $env:SystemRoot 'System32\wsl.exe'
$distro = 'ExodusFixture-release'
$fixtureHome = '/tmp/exodus-fixture-release'
New-Item -ItemType Directory -Force -Path $ReceiptDirectory | Out-Null

function Read-Candidate([string] $Name) {
    $dir = Join-Path $ArtifactDirectory $Name
    $receipt = Get-Content -LiteralPath (Join-Path $dir 'nsis-witness.json') -Raw | ConvertFrom-Json
    if ($receipt.product -cne $ProductSha -or $receipt.sha256 -cnotmatch '^[a-f0-9]{64}$' -or
        $receipt.archiveSha256 -cnotmatch '^[a-f0-9]{64}$' -or $receipt.cliEntrySha256 -cnotmatch '^[a-f0-9]{64}$') {
        throw "Unexpected $Name receipt."
    }
    $installer = Join-Path $dir $receipt.file
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $installer).Hash.ToLowerInvariant() -cne $receipt.sha256) {
        throw "$Name installer digest mismatch."
    }
    return @{ Installer = $installer; Receipt = $receipt }
}

$stage = 'wsl-artifact-receipts'
try {
    $candidate = Read-Candidate 'candidate'
    $replacement = Read-Candidate 'replacement'
    if ($candidate.Receipt.archiveSha256 -ceq $replacement.Receipt.archiveSha256) {
        throw 'Replacement must embed a different WSL archive.'
    }
    # Recompute each CLI expectation from the transferred Linux CLI archive itself.
    $python = (Get-Command python -ErrorAction Stop).Source
    foreach ($pair in @(@('candidate', $candidate), @('replacement', $replacement))) {
        $archive = Join-Path (Join-Path $ArtifactDirectory $pair[0]) 'wsl-runtime.tar.gz'
        $json = & $python (Join-Path $PSScriptRoot 'wsl_release_witness.py') expect --archive $archive `
            --expected-archive-sha $pair[1].Receipt.archiveSha256 | ConvertFrom-Json
        if ($LASTEXITCODE -ne 0 -or $json.cliEntrySha256 -cne $pair[1].Receipt.cliEntrySha256) {
            throw "$($pair[0]) CLI entry expectation mismatch."
        }
    }
} catch { Fail $stage }

$stage = 'wsl2-fixture-distro'
try {
    # Import a dedicated WSL2 distro from the Ubuntu image cached on the hosted runner.
    $images = @(Get-ChildItem -Path (Join-Path $env:RUNNER_TEMP 'wsl-rootfs') -File -ErrorAction Stop |
        Where-Object { $_.Name -match '\.tar(\.gz)?$' })
    if ($images.Count -ne 1) { throw 'Expected one WSL rootfs image.' }
    $existing = ((& $wsl --list --quiet | Out-String) -replace '\u0000', '')
    if ($existing -match [regex]::Escape($distro)) { & $wsl --unregister $distro | Out-Null }
    $location = Join-Path $env:RUNNER_TEMP 'wsl-fixture-distro'
    New-Item -ItemType Directory -Force -Path $location | Out-Null
    & $wsl --import $distro $location $images[0].FullName --version 2
    if ($LASTEXITCODE -ne 0) { throw 'WSL import failed.' }
    $listed = ((& $wsl --list --verbose | Out-String) -replace '\u0000', '')
    if ($listed -notmatch "(?m)^\s*\*?\s*$distro\s+\S+\s+2\s*$") { throw 'Fixture distro is not WSL2.' }
    # Write the profile inside Linux. A PowerShell text pipeline appends CRLF to stdin.
    & $wsl --distribution $distro --user root --exec sh -c 'printf "export EXODUS_HOME=%s\n" "$1" > /etc/profile.d/exodus-fixture.sh' sh $fixtureHome
    if ($LASTEXITCODE -ne 0) { throw 'Failed to write the fixture login profile.' }
    & $wsl --distribution $distro --exec mkdir -p $fixtureHome
    if ($LASTEXITCODE -ne 0) { throw 'Failed to create the fixture home.' }
    $seen = (& $wsl --distribution $distro --exec bash -lc 'printenv EXODUS_HOME' | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or $seen -cne $fixtureHome) { throw "Fixture EXODUS_HOME not visible to login shell: $seen" }
} catch { Write-Output $_.Exception.Message; Fail $stage }

$work = Join-Path $env:RUNNER_TEMP 'exodus-wsl-journey'
New-Item -ItemType Directory -Force -Path $work | Out-Null
$stage = 'wsl-journey-driver'
& node (Join-Path $PSScriptRoot 'verify-installed-wsl-journey.mjs') `
    --candidate-installer $candidate.Installer --candidate-installer-sha $candidate.Receipt.sha256 `
    --candidate-archive-sha $candidate.Receipt.archiveSha256 `
    --replacement-installer $replacement.Installer --replacement-installer-sha $replacement.Receipt.sha256 `
    --replacement-archive-sha $replacement.Receipt.archiveSha256 `
    --product $ProductSha --distro $distro --fixture-home $fixtureHome `
    --work $work --receipts $ReceiptDirectory --witness (Join-Path $PSScriptRoot 'verify-installed-wsl-backend.ps1')
if ($LASTEXITCODE -ne 0) { Fail $stage }

$receipts = @(Get-ChildItem -LiteralPath $ReceiptDirectory -Filter 'wsl-*.json' -File)
if ($receipts.Count -ne 3) { Fail 'wsl-receipt-count' }
Write-Output 'PASS: WSL2 cold install, restart and same-version replacement match the verified archive CLI entry.'

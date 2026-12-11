param(
    [Parameter(Mandatory = $true)][string] $ProductSha,
    [Parameter(Mandatory = $true)][string] $ArtifactDirectory
)

$ErrorActionPreference = 'Stop'
$DebugPreference = 'SilentlyContinue'
$VerbosePreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'
$InformationPreference = 'SilentlyContinue'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows' -or $env:RUNNER_ARCH -ne 'X64') {
    Write-Output 'NOT_VERIFIED stage=windows-hosted-runner-prerequisites fixtureRequests=0'
    exit 1
}

function Set-ScratchAcl([string] $Path, [Security.Principal.SecurityIdentifier] $AccountSid, [bool] $Inherit, [bool] $Writable) {
    $userMask = if ($Writable) { 'M' } else { 'RX' }
    $userFlags = if ($Inherit) { '(OI)(CI)' } else { '' }
    $grant = '*{0}:{1}{2}' -f $AccountSid.Value, $userFlags, $userMask
    $icacls = Join-Path $env:SystemRoot 'System32\icacls.exe'
    & $icacls $Path /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' $grant /Q 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not grant the fixture ACL.' }
    & $icacls $Path /inheritancelevel:r /Q 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not remove inherited entries from the fixture ACL.' }

    $acl = Get-Acl -LiteralPath $Path
    $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
    $full = [int][Security.AccessControl.FileSystemRights]::FullControl
    $read = [int][Security.AccessControl.FileSystemRights]::ReadAndExecute
    $modify = [int][Security.AccessControl.FileSystemRights]::Modify
    $withoutSync = -bnot [int][Security.AccessControl.FileSystemRights]::Synchronize
    $container = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
    $direct = [Security.AccessControl.InheritanceFlags]::None
    if (-not $acl.AreAccessRulesProtected -or $rules.Count -ne 3) { throw 'Unexpected fixture ACL shape.' }
    foreach ($required in @('S-1-5-18', 'S-1-5-32-544', $AccountSid.Value)) {
        $matching = @($rules | Where-Object { $_.IdentityReference.Value -ceq $required })
        if ($matching.Count -ne 1) { throw 'Unexpected fixture ACL principal.' }
        $ace = $matching[0]
        $isFixture = $required -ceq $AccountSid.Value
        $rights = if (-not $isFixture) { $full } elseif ($Writable) { $modify } else { $read }
        $inheritance = if (-not $isFixture -or $Inherit) { $container } else { $direct }
        if ($ace.IsInherited -or $ace.AccessControlType -ne 'Allow' -or $ace.InheritanceFlags -ne $inheritance -or
            $ace.PropagationFlags -ne 'None' -or (([int]$ace.FileSystemRights -band $withoutSync) -ne ($rights -band $withoutSync))) {
            throw 'Unexpected fixture ACL permissions.'
        }
    }
}

$account = $null
$password = $null
$childStarted = $false
$journeyVerified = $false
$cleanupVerified = $false
$stage = 'windows-runner-admin-token'
try {
    $runner = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
    if (-not $runner.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Runner is not elevated.' }

    $stage = 'windows-local-accounts-module'
    if ($PSVersionTable.PSEdition -ne 'Desktop' -or -not [Environment]::Is64BitProcess) { throw 'Expected inbox 64-bit Windows PowerShell.' }
    $localAccounts = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\Modules\Microsoft.PowerShell.LocalAccounts\Microsoft.PowerShell.LocalAccounts.psd1'
    Import-Module -Name $localAccounts -ErrorAction Stop

    $stage = 'windows-fixture-collision-check'
    $suffix = [Guid]::NewGuid().ToString('N').Substring(0, 12)
    $root = Join-Path ($env:SystemDrive + '\') "exo-$suffix"
    $inputs = Join-Path $root 'inputs'
    $work = Join-Path $root 'work'
    $userName = "exo-$suffix"
    $out = Join-Path $env:RUNNER_TEMP "exo-$suffix.stdout"
    $err = Join-Path $env:RUNNER_TEMP "exo-$suffix.stderr"
    if ((Test-Path -LiteralPath $root) -or (Get-LocalUser -Name $userName -ErrorAction SilentlyContinue)) { throw 'Fixture already exists.' }

    $stage = 'windows-fixture-secret-init'
    $random = New-Object byte[] 24
    $generator = [Security.Cryptography.RandomNumberGenerator]::Create()
    $password = [Security.SecureString]::new()
    try {
        $generator.GetBytes($random)
        foreach ($character in 'Ax9!'.ToCharArray()) { $password.AppendChar($character) }
        $hex = '0123456789abcdef'
        foreach ($value in $random) {
            $password.AppendChar($hex[$value -shr 4])
            $password.AppendChar($hex[$value -band 15])
        }
        $password.MakeReadOnly()
    } finally {
        [Array]::Clear($random, 0, $random.Length)
        $generator.Dispose()
    }

    $stage = 'windows-local-user-create'
    $account = New-LocalUser -Name $userName -Password $password -Description 'Disposable native desktop CI fixture'
    if ($account.SID.Value -cnotmatch '^S-1-5-21-(?:\d+-){3}\d+$') { throw 'Expected a new local user SID.' }
    $credential = [PSCredential]::new(".\$userName", $password)

    $stage = 'windows-local-users-membership'
    $users = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-545')
    # Do not enumerate unrelated group members. Only accept the exact already-member result.
    try {
        Add-LocalGroupMember -SID $users -Member $account -Confirm:$false -ErrorAction Stop
    } catch {
        if ($_.FullyQualifiedErrorId -cne 'MemberExists,Microsoft.PowerShell.Commands.AddLocalGroupMemberCommand') { throw }
    }

    $stage = 'windows-scratch-root-acl'
    New-Item -ItemType Directory -Path $root | Out-Null
    Set-ScratchAcl $root $account.SID $false $false
    $stage = 'windows-scratch-inputs-acl'
    New-Item -ItemType Directory -Path $inputs | Out-Null
    Set-ScratchAcl $inputs $account.SID $true $false
    $stage = 'windows-scratch-work-acl'
    New-Item -ItemType Directory -Path $work | Out-Null
    Set-ScratchAcl $work $account.SID $true $true
    $stage = 'windows-stage-reviewed-inputs'
    $installer = @(Get-ChildItem -LiteralPath $ArtifactDirectory -File -Filter 'Exodus-*-x64.exe')
    if ($installer.Count -ne 1) { throw 'Expected a single native x64 NSIS artifact.' }
    $digest = (Get-FileHash -Algorithm SHA256 -LiteralPath $installer[0].FullName).Hash
    Copy-Item -LiteralPath $installer[0].FullName -Destination (Join-Path $inputs 'setup.exe')
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $inputs 'setup.exe')).Hash -ne $digest) { throw 'Staged installer differs.' }
    Write-Output "Unsigned native x64 NSIS SHA-256: $digest"
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'verify-installed-windows-journey.mjs') -Destination $inputs
    $nodeExe = (node -p 'process.execPath' | Select-Object -Last 1)
    if ($LASTEXITCODE -ne 0) { throw 'Could not resolve pinned Node.' }
    Copy-Item -LiteralPath $nodeExe -Destination (Join-Path $inputs 'node.exe')
    # Pass reviewed JS over stdin; inbox Windows PowerShell's native argument quoting would strip JS quotes.
    $playwright = ('process.stdout.write(require.resolve("./apps/server/node_modules/playwright-core/package.json"));' | & $nodeExe - 2>$null | Select-Object -Last 1)
    if ($LASTEXITCODE -ne 0) { throw 'Could not resolve locked Playwright.' }
    $modules = New-Item -ItemType Directory -Path (Join-Path $inputs 'node_modules')
    Copy-Item -LiteralPath (Split-Path -Parent $playwright) -Destination (Join-Path $modules.FullName 'playwright-core') -Recurse
    # Reuse the existing product test fixture; the standard user does not need checkout access.
    $bundle = @'
require("./scripts/node_modules/esbuild").buildSync({
  entryPoints: ["./apps/server/test/testkit/model/localModelEndpoint.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node26",
  outfile: process.argv[2],
  banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);' },
});
'@
    $bundle | & $nodeExe - (Join-Path $inputs 'local-model-endpoint.mjs') 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not stage the fixed local model fixture.' }

    $stage = 'windows-start-standard-user'
    $launcher = Join-Path $inputs 'node.exe'
    $harness = Join-Path $inputs 'verify-installed-windows-journey.mjs'
    # Password stays in a PSCredential, not a command line, environment, disk file or log.
    $child = Start-Process -FilePath $launcher -ArgumentList ('"{0}" {1} {2} "{3}"' -f $harness, $account.SID.Value, $ProductSha, $work) -Credential $credential -LoadUserProfile -UseNewEnvironment -WorkingDirectory $work -RedirectStandardOutput $out -RedirectStandardError $err -PassThru
    $childStarted = $true
    if (-not $child.WaitForExit(420000)) {
        $child.Kill()
        throw 'Standard-user test timed out.'
    }
    $ok = 'PASS: Standard-user NSIS install, OS-sandboxed Windows renderer, restricted Pi first send, native Host quit and persisted reopen.'
    $pass = @(Get-Content -LiteralPath $out | Where-Object { $_ -ceq $ok })
    $allowedStages = @(
        'standard-user-token', 'windows-production-renderer', 'windows-renderer-os-sandbox',
        'windows-interactive-session', 'windows-nsis-per-user-install', 'windows-synthetic-fixture',
        'windows-installed-launch', 'windows-packaged-identity', 'windows-native-owned-host',
        'windows-installed-window', 'windows-normal-quit', 'windows-owned-host-exit',
        'windows-seed-unbound-main', 'windows-open-first-bot', 'windows-first-send-fill',
        'windows-first-send-click', 'windows-first-user-projection', 'windows-first-reply',
        'windows-reopen-bot', 'windows-persisted-reopen'
    )
    $failure = @(Get-Content -LiteralPath $err | Where-Object {
        $_ -cmatch '^NOT_VERIFIED stage=([a-z-]+) fixtureRequests=[0-9]{1,2}$' -and $allowedStages -ccontains $Matches[1]
    })
    if ($child.ExitCode -ne 0 -or $pass.Count -ne 1 -or $failure.Count -ne 0) {
        if ($failure.Count -gt 0) {
            $failure[0] | Write-Output
            $stage = $null
        }
        throw 'Installed Windows acceptance checks were not satisfied.'
    }
    $journeyVerified = $true
} catch {
    # Emit only source-defined stage and allowlisted reason, never raw native errors.
    $reason = if ($_.Exception -is [System.Management.Automation.CommandNotFoundException]) { 'command-unavailable' }
        elseif ($_.Exception -is [TypeLoadException]) { 'module-type-unavailable' }
        elseif ($_.CategoryInfo.Category -eq 'PermissionDenied') { 'access-denied' }
        else { 'operation-failed' }
    if ($stage) {
        if ($childStarted) { Write-Output "NOT_VERIFIED stage=$stage fixtureRequests=unknown" }
        else { Write-Output "NOT_VERIFIED stage=$stage fixtureRequests=0" }
        Write-Output "WINDOWS_WITNESS_REASON stage=$stage category=$reason"
    }
} finally {
    try {
        if ($account) {
            $exactSid = $account.SID
            # Delete only the exact test identity. Query and recognize only authoritative absence.
            Remove-LocalUser -SID $exactSid -Confirm:$false -ErrorAction Stop
            try {
                Get-LocalUser -SID $exactSid -ErrorAction Stop | Out-Null
            } catch {
                if ($_.FullyQualifiedErrorId -cne 'UserNotFound,Microsoft.PowerShell.Commands.GetLocalUserCommand') { throw }
                $cleanupVerified = $true
            }
            if (-not $cleanupVerified) { throw 'Fixture account is still present.' }
        }
    } catch {
        Write-Output 'NOT_VERIFIED stage=windows-fixture-user-cleanup'
    } finally {
        if ($password) {
            try { $password.Dispose() }
            catch {
                $cleanupVerified = $false
                Write-Output 'NOT_VERIFIED stage=windows-fixture-secret-disposal'
            }
        }
    }
    # No privileged recursion into user-writable work. GitHub destroys this VM after the job.
}
if ($journeyVerified -and $cleanupVerified) {
    Write-Output $ok
    exit 0
}
exit 1

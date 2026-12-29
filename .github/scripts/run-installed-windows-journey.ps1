param(
    [Parameter(Mandatory = $true)][string] $ProductSha,
    [Parameter(Mandatory = $true)][string] $ArtifactDirectory,
    [Parameter(Mandatory = $true)][string] $VerifiedSystemRoot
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
    $icacls = Join-Path $VerifiedSystemRoot 'System32\icacls.exe'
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

    $stage = 'windows-local-accounts-shell'
    if ($PSVersionTable.PSEdition -cne 'Desktop' -or $PSVersionTable.PSVersion.Major -ne 5 -or
        $PSVersionTable.PSVersion.Minor -ne 1 -or -not [Environment]::Is64BitProcess) { throw 'Expected inbox 64-bit Windows PowerShell 5.1.' }

    $stage = 'windows-verified-system-root'
    $osRoot = [Environment]::GetFolderPath([Environment+SpecialFolder]::Windows)
    if ($VerifiedSystemRoot -notmatch '^[a-z]:\\Windows$' -or $VerifiedSystemRoot -ine $osRoot -or
        $PSHOME -ine (Join-Path $VerifiedSystemRoot 'System32\WindowsPowerShell\v1.0')) {
        throw 'Unexpected verified Windows system directory.'
    }

    $stage = 'windows-local-accounts-directory'
    $moduleName = 'Microsoft.PowerShell.LocalAccounts'
    $manifestName = "$moduleName.psd1"
    $modulesDirectory = Get-Item -LiteralPath (Join-Path $PSHOME 'Modules')
    $moduleDirectory = Get-Item -LiteralPath (Join-Path $modulesDirectory.FullName $moduleName)
    foreach ($entry in @($modulesDirectory, $moduleDirectory)) {
        if (-not $entry.PSIsContainer -or ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Expected a real inbox module directory.'
        }
    }

    # The inbox module may store its manifest directly or under a version directory.
    # Inspect only that exact system module directory; never use ambient PSModulePath.
    $stage = 'windows-local-accounts-manifest'
    $placements = @($moduleDirectory) + @(Get-ChildItem -LiteralPath $moduleDirectory.FullName -Directory -Force | Where-Object {
        $_.Name -cmatch '^\d+\.\d+(?:\.\d+){0,2}$'
    })
    $manifests = @()
    foreach ($placement in $placements) {
        if ($placement.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected redirected module directory.' }
        $candidateManifest = Join-Path $placement.FullName $manifestName
        if (-not (Test-Path -LiteralPath $candidateManifest)) { continue }
        $entry = Get-Item -LiteralPath $candidateManifest
        if ($entry.PSIsContainer -or ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Expected a real inbox manifest.'
        }
        $manifests += $entry
    }
    if ($manifests.Count -eq 0) {
        $stage = 'windows-local-accounts-manifest-missing'
        throw 'No inbox LocalAccounts manifest.'
    }
    if ($manifests.Count -ne 1) {
        $stage = 'windows-local-accounts-manifest-ambiguous'
        throw 'Expected one inbox LocalAccounts manifest.'
    }
    $manifest = $manifests[0]

    $stage = 'windows-local-accounts-import'
    $module = @(Import-Module -Name $manifest.FullName -PassThru -ErrorAction Stop)
    $stage = 'windows-local-accounts-exports'
    if ($module.Count -ne 1 -or $module[0].Name -cne $moduleName -or
        $module[0].ModuleBase -ine $manifest.DirectoryName) { throw 'Unexpected imported module.' }
    foreach ($cmdlet in @('New-LocalUser', 'Get-LocalUser', 'Remove-LocalUser', 'Add-LocalGroupMember')) {
        if (-not $module[0].ExportedCmdlets.ContainsKey($cmdlet)) { throw 'Required inbox account cmdlet missing.' }
    }
    $layout = if ($manifest.DirectoryName -ieq $moduleDirectory.FullName) { 'flat' } else { 'versioned' }
    Write-Output "WINDOWS_WITNESS_LOCAL_ACCOUNTS layout=$layout"

    $stage = 'windows-fixture-collision-check'
    $suffix = [Guid]::NewGuid().ToString('N').Substring(0, 12)
    $root = Join-Path ([IO.Path]::GetPathRoot($VerifiedSystemRoot)) "exo-$suffix"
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
    foreach ($script in @('verify-installed-windows-journey.mjs', 'windows-process-identity.mjs', 'windows-nsis-install.mjs', 'windows-journey-failure.mjs')) {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $script) -Destination $inputs
    }
    $stage = 'windows-process-probe-compile'
    # Build once with inbox .NET, before the fixture logs on. The ordinary user can read/execute
    # but cannot replace the probe or its reviewed inputs. No PowerShell/WMI in the probe path.
    $compiler = [CodeDom.Compiler.CompilerParameters]::new()
    $compiler.GenerateExecutable = $true
    $compiler.CompilerOptions = '/platform:x64 /optimize+'
    $null = $compiler.ReferencedAssemblies.Add('System.dll')
    $compiler.OutputAssembly = Join-Path $inputs 'windows-process-witness.exe'
    $provider = [Microsoft.CSharp.CSharpCodeProvider]::new()
    try {
        $source = Join-Path $PSScriptRoot 'windows-process-witness.cs'
        $build = $provider.CompileAssemblyFromFile($compiler, [string[]]@($source))
        if ($build.Errors.HasErrors -or -not (Test-Path -LiteralPath $compiler.OutputAssembly -PathType Leaf)) {
            throw 'Could not build the process witness.'
        }
    } finally {
        $provider.Dispose()
    }
    $stage = 'windows-stage-reviewed-inputs'
    $nodeExe = (node -p 'process.execPath' | Select-Object -Last 1)
    if ($LASTEXITCODE -ne 0) { throw 'Could not resolve pinned Node.' }
    Copy-Item -LiteralPath $nodeExe -Destination (Join-Path $inputs 'node.exe')
    $stage = 'windows-stage-fixture-dependencies'
    $stageFixture = Join-Path $PSScriptRoot 'stage-windows-journey-fixture.cjs'
    & $nodeExe $stageFixture $inputs 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not stage locked Playwright and the isolated HTTP fixture.' }

    $stage = 'windows-start-standard-user'
    $launcher = Join-Path $inputs 'node.exe'
    $harness = Join-Path $inputs 'verify-installed-windows-journey.mjs'
    # Keep the fresh environment; pass only the verified, nonsecret Windows root explicitly.
    # Password stays in a PSCredential, not a command line, environment, disk file or log.
    $child = Start-Process -FilePath $launcher -ArgumentList ('"{0}" {1} {2} "{3}" "{4}"' -f $harness, $account.SID.Value, $ProductSha, $work, $VerifiedSystemRoot) -Credential $credential -LoadUserProfile -UseNewEnvironment -WorkingDirectory $work -RedirectStandardOutput $out -RedirectStandardError $err -PassThru
    $childStarted = $true
    if (-not $child.WaitForExit(420000)) {
        $child.Kill()
        throw 'Standard-user test timed out.'
    }
    $ok = 'PASS: Standard-user NSIS install, OS-sandboxed Windows renderer, restricted Pi first send, native Host quit and persisted reopen.'
    $pass = @(Get-Content -LiteralPath $out | Where-Object { $_ -ceq $ok })
    $allowedStages = @(
        'standard-user-token', 'standard-user-token-platform', 'standard-user-token-platform-arch',
        'standard-user-token-system-root', 'standard-user-token-work-path', 'standard-user-token-work-realpath',
        'standard-user-token-product-pin', 'standard-user-token-expected-sid', 'standard-user-token-whoami-user',
        'standard-user-token-actual-sid', 'standard-user-token-whoami-groups', 'standard-user-token-users-group',
        'standard-user-token-interactive-group', 'standard-user-token-medium-integrity', 'standard-user-token-forbidden-group',
        'windows-interactive-session-query', 'windows-interactive-session-owner', 'windows-interactive-session-nonzero',
        'windows-production-renderer', 'windows-renderer-os-sandbox', 'windows-nsis-clean-target', 'windows-nsis-per-user-install',
        'windows-nsis-installed-executable', 'windows-nsis-installed-server', 'windows-nsis-native-payload',
        'windows-fixture-profile', 'windows-fixture-playwright', 'windows-fixture-http-module', 'windows-fixture-loopback', 'windows-fixture-config',
        'windows-installed-launch', 'windows-packaged-identity', 'windows-installed-profile', 'windows-installed-revision',
        'windows-installed-launcher-owner', 'windows-installed-browser-owner', 'windows-native-owned-host', 'windows-native-host-origin', 'windows-native-host-process',
        'windows-installed-window', 'windows-normal-browser-watch', 'windows-normal-quit', 'windows-normal-browser-exit', 'windows-normal-launcher-exit', 'windows-owned-host-exit',
        'windows-seed-unbound-main', 'windows-open-first-bot', 'windows-first-send-fill',
        'windows-first-send-click', 'windows-first-user-projection', 'windows-first-reply', 'windows-first-model-receipt', 'windows-first-history-receipt',
        'windows-reopen-bot', 'windows-persisted-reopen'
    )
    $stderrLines = @(Get-Content -LiteralPath $err)
    $failure = @($stderrLines | Where-Object {
        $_ -cmatch '^NOT_VERIFIED stage=([a-z-]+) fixtureRequests=[0-9]{1,2}$' -and $allowedStages -ccontains $Matches[1]
    })
    $tokenShape = @($stderrLines | Where-Object {
        $_ -cmatch '^WINDOWS_WITNESS_TOKEN_SHAPE users=(true|false) interactive=(true|false) medium=(true|false) forbidden=(true|false)$'
    })
    if ($tokenShape.Count -eq 1) { $tokenShape[0] | Write-Output }
    $queryFailure = @($stderrLines | Where-Object {
        $_ -cmatch '^WINDOWS_WITNESS_QUERY_FAILURE phase=(launch|open-process|birth|parent|session|owner|image|wait-identity|wait-exit|exit-code|response) category=(timeout|ENOENT|EACCES|EPERM|exit-failed|spawn-failed|native-query-failed|invalid-identity) code=-?[0-9]{1,10}$'
    })
    if ($queryFailure.Count -eq 1) { $queryFailure[0] | Write-Output }
    $ownershipFailure = @($stderrLines | Where-Object {
        $_ -cmatch '^WINDOWS_WITNESS_OWNERSHIP_FAILURE role=(launcher|browser|host) check=(observed|pid|parent|sid|session|image|reported-image|birth)$'
    })
    if ($ownershipFailure.Count -eq 1) { $ownershipFailure[0] | Write-Output }
    $installerResult = @($stderrLines | Where-Object {
        $_ -cmatch '^WINDOWS_WITNESS_NSIS_RESULT outcome=(ok|timeout|access-denied|not-found|spawn-error|signal|exit) status=(none|-?[0-9]{1,10}) errno=(none|-?[0-9]{1,10}) elapsedMs=[0-9]{1,6}$'
    })
    if ($installerResult.Count -eq 1) { $installerResult[0] | Write-Output }
    $fixtureReady = @($stderrLines | Where-Object { $_ -ceq 'WINDOWS_WITNESS_FIXTURE preflight=ready' })
    if ($fixtureReady.Count -eq 1) { $fixtureReady[0] | Write-Output }
    $detail = @($stderrLines | Where-Object {
        $_ -cmatch '^WINDOWS_WITNESS_FAILURE category=(EACCES|EADDRINUSE|EADDRNOTAVAIL|ECONNREFUSED|EEXIST|EINVAL|EIO|ENOENT|ENOSPC|ENOTDIR|EPERM|ETIMEDOUT|ERR_ASSERTION|ERR_DLOPEN_FAILED|ERR_INVALID_ARG_TYPE|ERR_MODULE_NOT_FOUND|ERR_SQLITE_ERROR|MODULE_NOT_FOUND|timeout|syntax|unexpected) errno=(none|-?[0-9]{1,10})$'
    })
    if ($detail.Count -eq 1) { $detail[0] | Write-Output }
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
    $failureId = ($_.FullyQualifiedErrorId -split ',', 2)[0]
    $reason = if ($_.Exception -is [System.Management.Automation.CommandNotFoundException]) { 'command-unavailable' }
        elseif ($_.Exception -is [TypeLoadException]) { 'module-type-unavailable' }
        elseif ($_.CategoryInfo.Category -eq 'PermissionDenied' -or $_.Exception -is [UnauthorizedAccessException]) { 'access-denied' }
        elseif ($stage -eq 'windows-local-accounts-directory' -and $_.CategoryInfo.Category -eq 'ObjectNotFound') { 'inbox-directory-unavailable' }
        elseif ($stage -eq 'windows-local-accounts-import' -and $failureId -ceq 'Modules_ModuleNotFound') { 'module-file-unavailable' }
        elseif ($stage -eq 'windows-local-accounts-import' -and $failureId -cin @('Modules_InvalidManifest', 'Modules_InvalidManifestFile')) { 'manifest-import-failed' }
        elseif ($stage -eq 'windows-local-accounts-import' -and $_.Exception -is [System.Management.Automation.PSSecurityException]) { 'module-policy-denied' }
        elseif ($stage -eq 'windows-local-accounts-import' -and $_.Exception -is [BadImageFormatException]) { 'module-image-invalid' }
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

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

# All probes and the installed journey use this one standard-user launch and wait.
# Windows PowerShell 5.1 may return a Process without a retained kernel handle
# for Start-Process -Credential/-RedirectStandard* (PowerShell #5421/#20866).
# Cache it while the child is held at its read-only, parent-released start gate.
function Invoke-StandardUserWitness([string] $Mode, [int] $DeadlineMs) {
    if ($Mode -cnotin @('installed', 'probe-zero', 'probe-nonzero', 'probe-timeout')) { throw 'Unexpected witness mode.' }
    $launcher = Join-Path $inputs 'node.exe'
    $harness = Join-Path $inputs 'verify-installed-windows-journey.mjs'
    $gate = Join-Path $inputs "supervisor-$Mode.ready"
    $output = Join-Path $env:RUNNER_TEMP "exo-$suffix-$Mode.stdout"
    $errors = Join-Path $env:RUNNER_TEMP "exo-$suffix-$Mode.stderr"
    foreach ($path in @($gate, $output, $errors)) {
        if (Test-Path -LiteralPath $path) { throw 'Unexpected pre-existing witness file.' }
    }

    $child = Start-Process -FilePath $launcher -ArgumentList ('"{0}" {1} {2} "{3}" "{4}" {5}' -f $harness, $account.SID.Value, $ProductSha, $work, $VerifiedSystemRoot, $Mode) -Credential $credential -LoadUserProfile -UseNewEnvironment -WorkingDirectory $work -RedirectStandardOutput $output -RedirectStandardError $errors -PassThru
    if ($Mode -ceq 'installed') {
        $script:childStarted = $true
        $script:stage = 'windows-standard-user-handle'
    }
    $held = $null
    $pinned = $false
    $stopped = $false
    $stopAttempted = $false
    $nativeExit = 'unknown'
    try {
        # Retain Process.SafeHandle immediately, rather than reopening a PID
        # after exit. Do not cast an unavailable ExitCode to [int] (zero).
        try {
            $held = $child.SafeHandle
            $pinned = $held -is [Microsoft.Win32.SafeHandles.SafeProcessHandle] -and -not $held.IsInvalid -and -not $held.IsClosed
        } catch { $pinned = $false }
        if (-not $pinned) {
            # No trusted termination handle: never kill a possibly reused PID.
            # The unreleased gate has its own deadline; do not run the product.
            $stopped = $child.WaitForExit(30000)
        } else {
            if ($Mode -ceq 'installed') { $script:stage = 'windows-wait-standard-user' }
            New-Item -ItemType File -Path $gate | Out-Null
            $stopped = $child.WaitForExit($DeadlineMs)
            if (-not $stopped) {
                $nativeExit = 'timeout'
                $stopAttempted = $true
                try {
                    if (-not $child.HasExited) { $child.Kill() }
                } catch {
                    if (-not $child.HasExited) { throw }
                }
                $stopped = $child.WaitForExit(5000)
            } else {
                try {
                    $actualCode = $child.ExitCode
                    if ($actualCode -is [int]) {
                        $nativeExit = $actualCode.ToString([Globalization.CultureInfo]::InvariantCulture)
                    }
                } catch {
                    # Continue to the bounded diagnostic parser, never infer zero.
                }
            }
        }
        return [pscustomobject]@{
            NativeExit = $nativeExit; Pinned = $pinned; Stopped = $stopped;
            Stdout = $output; Stderr = $errors
        }
    } finally {
        # If a setup/wait exception interrupted an owned launch, stop only
        # that still-pinned object. A missing handle never authorizes a kill.
        try {
            if ($pinned -and -not $stopped -and -not $stopAttempted -and -not $child.HasExited) {
                $child.Kill()
                $null = $child.WaitForExit(5000)
            }
        } finally {
            # Process owns the SafeHandle. Dispose only this original object.
            $child.Dispose()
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
    foreach ($script in @('verify-installed-windows-journey.mjs', 'windows-process-identity.mjs', 'windows-nsis-install.mjs', 'windows-journey-receipt.mjs')) {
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
    # Test the actual ordinary-user, redirected process contract in this same
    # hosted Windows VM before installing dependencies or invoking NSIS.
    $stage = 'windows-supervisor-preflight'
    foreach ($probeMode in @('probe-zero', 'probe-nonzero', 'probe-timeout')) {
        $expectedExit = switch ($probeMode) {
            'probe-zero' { '0' }
            'probe-nonzero' { '17' }
            'probe-timeout' { 'timeout' }
        }
        $probe = Invoke-StandardUserWitness $probeMode 30000
        $receipt = Join-Path $PSScriptRoot 'windows-journey-receipt.mjs'
        $probeReceipt = @()
        $probeParserExit = $null
        if ($probe.Stopped) {
            $probeReceipt = @(& $nodeExe $receipt $probe.Stdout $probe.Stderr $probe.NativeExit 2>$null)
            $probeParserExit = $LASTEXITCODE
        }
        if (-not $probe.Pinned -or -not $probe.Stopped -or $probe.NativeExit -cne $expectedExit) {
            # Parser output is limited to the same safe records used for the journey.
            $probeReceipt | Write-Output
            Write-Output "WINDOWS_WITNESS_SUPERVISOR mode=$probeMode outcome=failed code=$($probe.NativeExit)"
            throw 'The standard-user process supervisor did not preserve its exit status.'
        }
        $probeOut = @(Get-Content -LiteralPath $probe.Stdout)
        $probeErr = @(Get-Content -LiteralPath $probe.Stderr)
        $stdoutMarker = "WINDOWS_SUPERVISOR_PROBE mode=$probeMode"
        $stderrMarker = "WINDOWS_WITNESS_SUPERVISOR_PROBE mode=$probeMode"
        $exitMarker = "WINDOWS_WITNESS_EXIT code=$expectedExit boot=0 stage=windows-supervisor-probe"
        $expectedOutcome = if ($probeMode -ceq 'probe-timeout') { 'timeout' } else { 'failed' }
        $probeResult = "WINDOWS_WITNESS_CHILD_RESULT code=$expectedExit outcome=$expectedOutcome"
        # Even exit zero in this control is NOT an installed-journey pass.
        # Exercise the exact parent parser and its real native-argument path.
        if ($probeParserExit -ne 1 -or
            @($probeReceipt | Where-Object { $_ -ceq $probeResult }).Count -ne 1 -or
            @($probeReceipt | Where-Object { $_ -cmatch '^WINDOWS_WITNESS_LAST stage=windows-supervisor-probe boot=0 seq=[1-9][0-9]{0,5}$' }).Count -ne 1 -or
            @($probeOut | Where-Object { $_ -ceq $stdoutMarker }).Count -ne 1 -or
            @($probeErr | Where-Object { $_ -ceq $stderrMarker }).Count -ne 1 -or
            @($probeErr | Where-Object { $_ -ceq 'WINDOWS_WITNESS_TOKEN_SHAPE users=true interactive=true medium=true forbidden=false' }).Count -ne 1 -or
            @($probeErr | Where-Object { $_ -cmatch '^NOT_VERIFIED|^WINDOWS_WITNESS_FATAL' }).Count -ne 0 -or
            ($probeMode -cne 'probe-timeout' -and @($probeErr | Where-Object { $_ -ceq $exitMarker }).Count -ne 1)) {
            $probeReceipt | Write-Output
            throw 'The standard-user process supervisor did not preserve its exact probe logs.'
        }
        Write-Output "WINDOWS_WITNESS_SUPERVISOR mode=$probeMode outcome=verified code=$expectedExit"
    }

    $stage = 'windows-stage-fixture-dependencies'
    $stageFixture = Join-Path $PSScriptRoot 'stage-windows-journey-fixture.cjs'
    & $nodeExe $stageFixture $inputs 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not stage locked Playwright and the isolated HTTP fixture.' }

    $stage = 'windows-start-standard-user'
    $child = Invoke-StandardUserWitness 'installed' 420000
    $nativeExit = $child.NativeExit
    Write-Output "WINDOWS_WITNESS_CHILD_EXIT code=$nativeExit"
    $stage = 'windows-standard-user-receipt'
    if (-not $child.Stopped) { throw 'Standard-user process termination was not confirmed.' }
    $receiptExit = $null
    # The reviewed parser accepts only data from the runner-owned log files.
    # Use the same pinned Node and source as staging, never fixture-selected code.
    $receipt = Join-Path $PSScriptRoot 'windows-journey-receipt.mjs'
    $receiptLines = @(& $nodeExe $receipt $child.Stdout $child.Stderr $nativeExit 2>$null)
    $receiptExit = $LASTEXITCODE
    $receiptLines | Write-Output
    $verified = @($receiptLines | Where-Object { $_ -ceq 'WINDOWS_WITNESS_CHILD_RESULT code=0 outcome=verified' })
    if (-not $child.Pinned -or $nativeExit -cne '0' -or $receiptExit -ne 0 -or $verified.Count -ne 1) {
        throw 'Installed Windows acceptance checks were not satisfied.'
    }
    $journeyVerified = $true
} catch {
    # Emit only source-defined stage and allowlisted reason, never raw native errors.
    $failureId = ($_.FullyQualifiedErrorId -split ',', 2)[0]
    $reason = if ($_.Exception -is [System.Management.Automation.CommandNotFoundException]) { 'command-unavailable' }
        elseif ($_.Exception -is [TypeLoadException]) { 'module-type-unavailable' }
        elseif ($_.CategoryInfo.Category -eq 'PermissionDenied' -or $_.Exception -is [UnauthorizedAccessException]) { 'access-denied' }
        elseif ($stage -eq 'windows-standard-user-receipt' -and -not $child.Stopped) { 'termination-unconfirmed' }
        elseif ($stage -eq 'windows-standard-user-receipt' -and $nativeExit -ceq 'timeout') { 'timeout' }
        elseif ($stage -eq 'windows-standard-user-receipt' -and $nativeExit -ceq 'unknown') { 'exit-unavailable' }
        elseif ($stage -eq 'windows-standard-user-receipt' -and $receiptExit -eq 1) { 'rejected-receipt' }
        elseif ($stage -eq 'windows-standard-user-receipt' -and $receiptExit -eq 2) { 'unreadable-receipt' }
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
    Write-Output 'PASS: Standard-user NSIS install, OS-sandboxed Windows renderer, restricted Pi first send, native Host quit and persisted reopen.'
    exit 0
}
exit 1

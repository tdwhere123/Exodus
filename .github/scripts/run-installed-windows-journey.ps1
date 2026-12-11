param(
    [Parameter(Mandatory = $true)][string] $ProductSha,
    [Parameter(Mandatory = $true)][string] $ArtifactDirectory
)

$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows' -or $env:RUNNER_ARCH -ne 'X64') {
    throw 'Standard-user fixture requires an ephemeral GitHub-hosted Windows x64 VM.'
}
$runner = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $runner.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'NOT_VERIFIED stage=windows-runner-account-prerequisites fixtureRequests=0'
}
$suffix = [Guid]::NewGuid().ToString('N').Substring(0, 12)
$root = Join-Path "$env:SystemDrive\" "exo-$suffix"
$inputs = Join-Path $root 'inputs'
$work = Join-Path $root 'work'
$userName = "exo-$suffix"
$out = Join-Path $env:RUNNER_TEMP "exo-$suffix.stdout"
$err = Join-Path $env:RUNNER_TEMP "exo-$suffix.stderr"
$account = $null
$stage = 'windows-runner-account-prerequisites'
try {
    if ((Test-Path -LiteralPath $root) -or (Get-LocalUser -Name $userName -ErrorAction SilentlyContinue)) { throw 'Fixture already exists.' }
    $random = [Security.Cryptography.RandomNumberGenerator]::GetBytes(24)
    $password = ConvertTo-SecureString ("Ax9!" + [Convert]::ToHexString($random)) -AsPlainText -Force
    [Array]::Clear($random)
    $account = New-LocalUser -Name $userName -Password $password -Description 'Disposable native desktop CI fixture'
    $credential = [PSCredential]::new(".\$userName", $password)
    $users = 'S-1-5-32-545'
    if (-not (Get-LocalGroupMember -SID $users | Where-Object { $_.SID.Value -eq $account.SID.Value })) {
        Add-LocalGroupMember -SID $users -Member $account.SID
    }
    New-Item -ItemType Directory -Path $root | Out-Null

    function Grant-Scratch([string] $Path, [string] $Limit) {
        & "$env:SystemRoot\System32\icacls.exe" $Path /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' "*$($account.SID.Value):$Limit" /Q | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Could not constrain the scratch ACL.' }
    }
    # User may traverse root, read staged inputs, and modify only the work directory.
    Grant-Scratch $root '(RX)'
    New-Item -ItemType Directory -Path $inputs, $work | Out-Null
    Grant-Scratch $inputs '(OI)(CI)RX'
    Grant-Scratch $work '(OI)(CI)M'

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
    $playwright = (node -p 'require.resolve("./apps/server/node_modules/playwright-core/package.json")' | Select-Object -Last 1)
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
  outfile: process.argv[1],
  banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);' },
});
'@
    & $nodeExe -e $bundle (Join-Path $inputs 'local-model-endpoint.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Could not stage the fixed local model fixture.' }

    $stage = 'windows-start-standard-user'
    $launcher = Join-Path $inputs 'node.exe'
    $harness = Join-Path $inputs 'verify-installed-windows-journey.mjs'
    # Password stays in a PSCredential, not a command line, environment, disk file or log.
    $child = Start-Process -FilePath $launcher -ArgumentList ('"{0}" {1} {2} "{3}"' -f $harness, $account.SID.Value, $ProductSha, $work) -Credential $credential -LoadUserProfile -UseNewEnvironment -WorkingDirectory $work -RedirectStandardOutput $out -RedirectStandardError $err -PassThru
    if (-not $child.WaitForExit(420000)) {
        $child.Kill()
        throw 'Standard-user test timed out.'
    }
    $ok = 'PASS: Standard-user NSIS install, OS-sandboxed Windows renderer, restricted Pi first send, native Host quit and persisted reopen.'
    $pass = @(Get-Content -LiteralPath $out | Where-Object { $_ -ceq $ok })
    $failure = @(Get-Content -LiteralPath $err | Where-Object { $_ -cmatch '^NOT_VERIFIED stage=[a-z-]+ fixtureRequests=[0-9]+$' })
    if ($child.ExitCode -ne 0 -or $pass.Count -ne 1 -or $failure.Count -ne 0) {
        if ($failure.Count -gt 0) {
            $failure[0] | Write-Output
            $stage = $null
        }
        throw 'Installed Windows acceptance checks were not satisfied.'
    }
    Write-Output $ok
} catch {
    # Never emit raw native exceptions, paths, arguments or request contents.
    if ($stage) { Write-Output "NOT_VERIFIED stage=$stage fixtureRequests=0" }
    exit 1
} finally {
    if ($account) { Remove-LocalUser -SID $account.SID -ErrorAction SilentlyContinue }
    # No privileged recursion into user-writable work. GitHub destroys this VM after the job.
}

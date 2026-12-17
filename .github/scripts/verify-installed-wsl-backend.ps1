param(
    [Parameter(Mandatory = $true)][string] $InstallDirectory,
    [Parameter(Mandatory = $true)][ValidatePattern('^ExodusFixture-[A-Za-z0-9-]+$')][string] $Distro,
    [Parameter(Mandatory = $true)][ValidatePattern('^/tmp/exodus-fixture-[A-Za-z0-9-]+$')][string] $FixtureHome,
    [Parameter(Mandatory = $true)][ValidatePattern('^[a-f0-9]{64}$')][string] $ExpectedArchiveSha
)

$ErrorActionPreference = 'Stop'
$resources = Join-Path (Resolve-Path -LiteralPath $InstallDirectory) 'resources'
$archive = Join-Path $resources 'wsl-runtime.tar.gz'
$hashRecord = (Get-Content -LiteralPath "$archive.sha256" -Raw).Trim().ToLowerInvariant()
$actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash.ToLowerInvariant()
if ($actual -cne $ExpectedArchiveSha -or ($hashRecord -split '\s+')[0] -cne $actual) {
    throw 'Installed WSL archive does not match the expected product artifact.'
}

$wsl = Join-Path $env:SystemRoot 'System32\wsl.exe'
$distros = ((& $wsl --list --verbose | Out-String) -replace '\u0000', '')
if ($LASTEXITCODE -ne 0 -or $distros -notmatch "(?m)^\s*\*?\s*$([regex]::Escape($Distro))\s+\S+\s+2\s*$") {
    throw 'NOT_VERIFIED: load a dedicated WSL2 fixture distribution under the test Windows user.'
}
$probe = @'
set -eu
test "$(uname -m)" = x86_64
python3 - "$1" "$2" <<'PYTHON'
import hashlib, json, pathlib, sys
home = pathlib.Path(sys.argv[1])
digest = sys.argv[2]
runtime = home / "wsl-cli-runtime" / ("sha256-" + digest)
record = json.loads((home / "userdata" / "server-runtime.json").read_text())
assert record["version"] == 1 and isinstance(record["port"], int)
entry = runtime / "exodus"
assert pathlib.Path("/proc", str(record["pid"]), "exe").resolve() == entry.resolve(), "Not running the installed Linux Host"
ready_digest = (runtime / ".exodus-wsl-runtime-ready").read_text().strip()
with entry.open("rb") as f:
    assert hashlib.file_digest(f, "sha256").hexdigest() == ready_digest, "Staged executable differs from readiness record"
print("WSL Host witness: archive=%s pid=%s version=%s" % (digest, record["pid"], record.get("serverVersion", "unknown")))
PYTHON
'@
$probe = $probe -replace "`r", ''
$probe + "`n" | & $wsl --distribution $Distro --exec bash -s -- $FixtureHome $actual
if ($LASTEXITCODE -ne 0) {
    throw 'NOT_VERIFIED: the isolated installation has not demonstrated a matching live WSL Host.'
}

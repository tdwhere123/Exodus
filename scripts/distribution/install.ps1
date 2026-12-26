# Installs the Exodus CLI from a release archive on Windows. Needs
# only PowerShell 5.1+; no Node, npm, or compiler.
#
#   $env:EXODUS_RELEASE_BASE_URL = "<mirror-url>"; $env:EXODUS_VERSION = "<version>"; .\scripts\distribution\install.ps1
#
# Environment:
#   EXODUS_CHANNEL           release train to check: stable or preview
#                            (default: stable; preview is a maintainers' test train)
#   EXODUS_VERSION           required exact version to install
#   EXODUS_HOME               Exodus home directory (default: ~\.exodus-release)
#   EXODUS_INSTALL_BIN_DIR   where the `exodus` command goes (default: ~\.local\bin)
#   EXODUS_RELEASE_BASE_URL  required release mirror; Exodus does not use T3 GitHub
#   EXODUS_RELEASE_REPOSITORY optional owner/repo for later version discovery
#
# The archive is unpacked into $EXODUS_HOME\cli-runtime\versions\<version>, the
# same layout `exodus service install` uses, so the service reuses this download.
$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Fail([string] $message) {
  Write-Error "exodus install: $message"
  exit 1
}

function Get-FullInstallPath([string] $path) {
  if ($path.StartsWith('\??\')) { $path = '\\?\' + $path.Substring(4) }
  if ($path -match '^\\\\[?.]\\UNC\\') {
    $path = '\\' + $path.Substring(8)
  } elseif ($path -match '^\\\\[?.]\\') {
    $path = $path.Substring(4)
    if ($path -notmatch '^[A-Za-z]:\\') { throw "Cannot resolve device path: $path" }
  }
  return [IO.Path]::GetFullPath($path)
}

function Resolve-InstallPath([string] $path, [int] $links = 0, [switch] $mustExist) {
  $full = Get-FullInstallPath $path
  $parent = [IO.Path]::GetDirectoryName($full)
  if (-not $parent) { return $full }
  $parent = Resolve-InstallPath $parent $links
  $candidate = [IO.Path]::Combine($parent, [IO.Path]::GetFileName($full))
  try {
    $item = Get-Item -LiteralPath $candidate -Force
  } catch [System.Management.Automation.ItemNotFoundException] {
    if ($mustExist) { throw }
    return $candidate
  }
  if (-not ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $candidate }

  # Windows PowerShell exposes symlink and junction destinations via Target.
  $targets = @($item.Target)
  if ($links -ge 40 -or $targets.Count -ne 1 -or -not $targets[0]) {
    throw "Cannot resolve reparse point: $candidate"
  }
  $target = $targets[0]
  if (-not [IO.Path]::IsPathRooted($target)) { $target = [IO.Path]::Combine($parent, $target) }
  return Resolve-InstallPath $target ($links + 1) -mustExist
}

function Assert-InstallDestination([string] $path, [string[]] $protectedHomes) {
  $candidate = Resolve-InstallPath $path
  foreach ($root in $protectedHomes) {
    $prefix = $root.TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
    if ($path.Equals($root, [StringComparison]::OrdinalIgnoreCase) -or
        $path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) -or
        $candidate.Equals($root, [StringComparison]::OrdinalIgnoreCase) -or
        $candidate.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
      Fail "unsafe install destination: $path"
    }
  }
}

if (-not $env:EXODUS_RELEASE_BASE_URL) {
  Fail "EXODUS_RELEASE_BASE_URL is not set; Exodus does not download T3 Code GitHub releases."
}
$baseUrl = $env:EXODUS_RELEASE_BASE_URL.TrimEnd("/")
$exodusHome = if ($env:EXODUS_HOME) { $env:EXODUS_HOME } else { Join-Path $HOME ".exodus-release" }
$binDir = if ($env:EXODUS_INSTALL_BIN_DIR) { $env:EXODUS_INSTALL_BIN_DIR } else { Join-Path $HOME ".local\bin" }
# Use absolute paths for destination checks and launchers.
$exodusHome = Get-FullInstallPath ($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($exodusHome))
$binDir = Get-FullInstallPath ($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($binDir))

$terminal = -not [Console]::IsErrorRedirected -and $env:TERM -ne "dumb"
$interactive = $terminal -and $Host.UI.SupportsVirtualTerminal
if ($interactive) {
  # Legacy code pages may support ANSI escapes but not the logo or bar glyphs.
  $glyphs = -join [char[]](0x2588, 0x2580, 0x2584, 0x25A0, 0x00B7)
  $encoding = [Console]::Error.Encoding
  $interactive = $encoding.GetString($encoding.GetBytes($glyphs)) -eq $glyphs
}
$esc = [char]27
$reset = $bold = $muted = $accent = $green = ""
if ($interactive -and -not $env:NO_COLOR) {
  $reset = "$esc[0m"; $bold = "$esc[1m"; $muted = "$esc[2m"
  $accent = "$esc[94m"; $green = "$esc[32m"
}
function Step([string] $message) {
  if ($interactive) { [Console]::Error.Write("`r$esc[2K  $muted$message$reset") }
  else { [Console]::Error.WriteLine("  $message") }
}
function Draw-Download([long] $bytes, [long] $total) {
  if (-not $interactive) { return }
  $columns = [Console]::WindowWidth
  if ($columns -le 0) { $columns = 80 }
  if ($total -gt 0 -and $columns -ge 9) {
    $percent = [Math]::Min(100, [Math]::Floor($bytes * 100.0 / $total))
    $width = [Math]::Min(32, $columns - 8)
    $filled = [int][Math]::Floor($percent * $width / 100)
    $bar = ([string][char]0x25A0) * $filled
    $rest = ([string][char]0x00B7) * ($width - $filled)
    $sizes = ("  {0:F1} / {1:F1} MB" -f ($bytes / 1MB), ($total / 1MB))
    if ($width + 7 + $sizes.Length -ge $columns) { $sizes = "" }
    [Console]::Error.Write(("`r$esc[2K  $accent$bar$reset$muted$rest$reset {0,3}%" -f $percent) + "$muted$sizes$reset")
  } else {
    $line = if ($columns -ge 32) { "  Downloading  {0:F1} MB" -f ($bytes / 1MB) } else { "  {0:F1} MB" -f ($bytes / 1MB) }
    [Console]::Error.Write("`r$esc[2K" + $line.Substring(0, [Math]::Min($line.Length, $columns - 1)))
  }
}
# Waits 1, 2, then 4 s before retrying a 408, 429, 5xx, or network error (status 0).
# Retry-After is ignored so a throttled GitHub cannot stall the install for minutes.
function Wait-Retry([int] $status, [int] $attempt) {
  if ($attempt -ge 4 -or ($status -ge 400 -and $status -lt 500 -and $status -ne 408 -and $status -ne 429)) { return $false }
  Start-Sleep -Seconds ([Math]::Pow(2, $attempt - 1))
  return $true
}
function Invoke-Retrying([scriptblock] $request) {
  for ($attempt = 1; ; $attempt++) {
    try { return & $request }
    catch { if (-not (Wait-Retry ([int]$_.Exception.Response.StatusCode) $attempt)) { throw } }
  }
}
function Fetch([string] $uri, [string] $destination, [switch] $progress) {
  if (-not $progress -or -not $interactive) {
    $ProgressPreference = if ($progress -and $terminal) { "Continue" } else { "SilentlyContinue" }
    Invoke-Retrying { Invoke-WebRequest -Uri $uri -OutFile $destination -UseBasicParsing }
    return
  }
  Add-Type -AssemblyName System.Net.Http
  $client = New-Object System.Net.Http.HttpClient
  $response = $source = $file = $null
  try {
    for ($attempt = 1; ; $attempt++) {
      try { $response = $client.GetAsync($uri, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult() }
      catch { if (Wait-Retry 0 $attempt) { continue } throw }
      if ($response.IsSuccessStatusCode -or -not (Wait-Retry ([int]$response.StatusCode) $attempt)) { break }
      $response.Dispose()
    }
    $response.EnsureSuccessStatusCode() | Out-Null
    $source = $response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
    $file = [IO.File]::Create($destination)
    $buffer = New-Object byte[] 65536
    $bytes = 0L
    $clock = [Diagnostics.Stopwatch]::StartNew()
    Draw-Download 0 $response.Content.Headers.ContentLength
    while (($count = $source.Read($buffer, 0, $buffer.Length)) -gt 0) {
      $file.Write($buffer, 0, $count)
      $bytes += $count
      if ($clock.ElapsedMilliseconds -ge 100) {
        Draw-Download $bytes $response.Content.Headers.ContentLength
        $clock.Restart()
      }
    }
    Draw-Download $bytes $bytes
    [Console]::Error.WriteLine()
  } finally {
    if ($file) { $file.Dispose() }
    if ($source) { $source.Dispose() }
    if ($response) { $response.Dispose() }
    $client.Dispose()
  }
}
if ($interactive) {
  # Block characters are constructed so this file also loads correctly in PowerShell 5.1.
  $mark = @(
    "########## ######## ",
    "    ###       _##^  ",
    "    ###       ####_ ",
    "    ###    _     ###",
    "    ###    #######^ "
  )
  [Console]::Error.WriteLine()
  for ($i = 0; $i -lt $mark.Length; $i++) {
    $row = $mark[$i].Replace('#', [char]0x2588).Replace('^', [char]0x2580).Replace('_', [char]0x2584)
    $label = if ($i -eq 1) { "     ${bold}Exodus$reset" } elseif ($i -eq 2) { "     ${muted}CLI installer$reset" } else { "" }
    [Console]::Error.WriteLine("  $bold$row$reset$label")
  }
  [Console]::Error.WriteLine()
}
Step "Finding your release..."

# PROCESSOR_ARCHITEW6432 bypasses WOW64 emulation; 5.1 hosts can lack RuntimeInformation's required .NET version.
$rawArch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
$arch = switch ($rawArch) {
  "AMD64" { "x64" }
  "ARM64" { "arm64" }
  default { Fail "unsupported architecture $rawArch" }
}

$channel = if ($env:EXODUS_CHANNEL) { $env:EXODUS_CHANNEL } else { "stable" }
if (@("stable", "preview") -notcontains $channel) {
  Fail "EXODUS_CHANNEL must be stable or preview"
}
$version = $env:EXODUS_VERSION
if (-not $version) {
  Fail "EXODUS_VERSION is not set; set EXODUS_VERSION alongside EXODUS_RELEASE_BASE_URL (Exodus does not query GitHub releases)."
}
if ($version.EndsWith('.') -or $version.EndsWith(' ') -or
    $version.IndexOfAny([IO.Path]::GetInvalidFileNameChars()) -ge 0) {
  Fail "EXODUS_VERSION must be a single version name"
}
if ($version -match '-preview\.') {
  Write-Warning "exodus $version is a preview build. Preview builds are cut by maintainers from unreleased branches to exercise the release pipeline. They can be broken, receive no fixes, and are never offered as updates. Set EXODUS_CHANNEL=stable (the default) for a supported build."
  if ($channel -ne "preview" -and -not $env:EXODUS_VERSION) {
    Fail "refusing a preview build that was not explicitly requested"
  }
}

$stem = "exodus-$version-win32-$arch"
$archive = "$stem.zip"
$versionsDir = Join-Path $exodusHome "cli-runtime\versions"
$targetDir = Join-Path $versionsDir $version
$marker = Join-Path $targetDir ".install-complete"
$executable = Join-Path $targetDir "exodus.exe"
$launchers = Join-Path $exodusHome "cli-runtime\launchers"
$releaseSource = Join-Path $exodusHome "cli-runtime\release-source"
$repository = $env:EXODUS_RELEASE_REPOSITORY
if (($baseUrl + $repository) -match '[\r\n]') { Fail "release source values must be single-line" }
$shim = Join-Path $binDir "exodus.cmd"
$protectedHomes = @(".t3", ".pi", ".codex", ".claude") | ForEach-Object { Join-Path $HOME $_ }
$protectedHomes = $protectedHomes + @($protectedHomes | ForEach-Object { try { Resolve-InstallPath $_ } catch { $_ } })
foreach ($destination in @($exodusHome, (Join-Path $exodusHome "runtime"),
    (Join-Path $exodusHome "cli-runtime"), $versionsDir,
    $targetDir, $marker, $executable, $launchers, $releaseSource, $binDir, $shim)) {
  Assert-InstallDestination $destination $protectedHomes
}

if ((Test-Path -LiteralPath $marker) -and ((Get-Content -LiteralPath $marker -Raw).Trim() -eq $version)) {
  Step "Version $version is already downloaded."
} else {
  New-Item -ItemType Directory -Force -Path $versionsDir | Out-Null
  $staging = Join-Path $versionsDir (".staging-" + [System.IO.Path]::GetRandomFileName())
  New-Item -ItemType Directory -Path $staging | Out-Null
  try {
    if ($interactive) { [Console]::Error.Write("`r$esc[2K") }
    [Console]::Error.WriteLine("  ${muted}Installing$reset Exodus $bold$version$reset`n")
    Step "Downloading..."
    try {
      Fetch "$baseUrl/v$version/SHA256SUMS" (Join-Path $staging "SHA256SUMS")
    } catch {
      $status = $_.Exception.Response.StatusCode.value__
      if ($status -eq 404) {
        Fail "exodus $version has no release archive for win32-$arch; try installing with 'npm install -g @exodus/cli@$version'"
      }
      throw
    }
    Fetch "$baseUrl/v$version/$archive" (Join-Path $staging $archive) -progress

    Step "Verifying the download..."

    $expected = (Get-Content -LiteralPath (Join-Path $staging "SHA256SUMS") | Where-Object { $_ -match "\s\*?$([regex]::Escape($archive))$" } | Select-Object -First 1)
    if (-not $expected) { Fail "$archive is not listed in SHA256SUMS" }
    $expected = ($expected -split "\s+")[0].ToLowerInvariant()
    $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $staging $archive)).Hash.ToLowerInvariant()
    if ($actual -ne $expected) { Fail "checksum mismatch for $archive" }

    Step "Extracting Exodus..."
    # The archive module reads the global preference, not the caller's local scope.
    $savedProgress = $global:ProgressPreference
    try {
      $global:ProgressPreference = "SilentlyContinue"
      Expand-Archive -LiteralPath (Join-Path $staging $archive) -DestinationPath $staging -Force
    } finally { $global:ProgressPreference = $savedProgress }
    Get-ChildItem -LiteralPath (Join-Path $staging $stem) | ForEach-Object { Move-Item -LiteralPath $_.FullName -Destination $staging }
    Remove-Item -LiteralPath @((Join-Path $staging $stem), (Join-Path $staging $archive), (Join-Path $staging "SHA256SUMS")) -Recurse -Force

    & (Join-Path $staging "exodus.exe") --version | Out-Null
    if ($LASTEXITCODE -ne 0) { Fail "the downloaded executable does not run" }
    Set-Content -LiteralPath (Join-Path $staging ".install-complete") -Value $version -NoNewline

    if (Test-Path -LiteralPath $targetDir) { Remove-Item -LiteralPath $targetDir -Recurse -Force }
    Move-Item -LiteralPath $staging -Destination $targetDir
  } catch {
    if (Test-Path -LiteralPath $staging) { Remove-Item -LiteralPath $staging -Recurse -Force }
    throw
  }
}

Step "Setting up the exodus command..."
New-Item -ItemType Directory -Force -Path $binDir | Out-Null
# Replace only a shim that runs a version in this home; never the desktop app's or another exodus.
if (Test-Path -LiteralPath $shim) {
  $existingTarget = ""
  # The shim is UTF-8 without a BOM; Windows PowerShell 5.1 reads files as ANSI by default.
  # Only a shim exactly as written here counts; a user's wrapper that also runs exodus.exe does not.
  $existing = [System.IO.File]::ReadAllText($shim, [System.Text.Encoding]::UTF8)
  if ($existing -match '^@echo off\r?\n"([^"]+)" %\*\s*$') { $existingTarget = $Matches[1] }
  # Full paths, so a target like versions\..\other cannot pass as ours.
  $ownedPrefix = [System.IO.Path]::GetFullPath($versionsDir).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
  if ($existingTarget) { $existingTarget = [System.IO.Path]::GetFullPath($existingTarget) }
  # Exactly <version>\exodus.exe, never another program inside a version.
  $owned = $existingTarget.StartsWith($ownedPrefix, [System.StringComparison]::OrdinalIgnoreCase) -and
    ($existingTarget.Substring($ownedPrefix.Length) -match '^[^\\/]+\\exodus\.exe$')
  if (-not $owned) {
    Fail "another exodus is already at $shim. Remove it and run this again, or run $executable directly."
  }
}
# UTF-8 without a BOM: cmd.exe reads the shim as-is, and ASCII would corrupt
# non-ASCII characters in the user's home path.
[System.IO.File]::WriteAllText($shim, "@echo off`r`n`"$executable`" %*", (New-Object System.Text.UTF8Encoding $false))
# Pruning keeps what this shim points at; a background service cannot see $binDir otherwise.
$shimPath = (Resolve-Path -LiteralPath $shim).Path
if (-not ((Test-Path $launchers) -and ((Get-Content $launchers) -contains $shimPath))) {
  [System.IO.File]::AppendAllText($launchers, "$shimPath`r`n", (New-Object System.Text.UTF8Encoding $false))
}
$sourceChannel = if ($version -match '-preview\.') { "preview" } else { "stable" }
$sourceTemp = Join-Path $exodusHome ("cli-runtime\.release-source-" + [IO.Path]::GetRandomFileName())
[IO.File]::WriteAllText($sourceTemp, "$sourceChannel`n$baseUrl`n$repository`n", (New-Object Text.UTF8Encoding $false))
Move-Item -LiteralPath $sourceTemp -Destination $releaseSource -Force
if ($interactive) { [Console]::Error.Write("`r$esc[2K") }
[Console]::Error.WriteLine("  ${green}Installed Exodus $version$reset`n")
[Console]::Error.WriteLine("  Update source saved. Use exodus update, or exodus update <version> for a mirror without a release index.")
if ($binDir.Contains(";")) {
  # PATH would split the folder at the `;`, so name the command in full instead.
  Write-Host "  Run ${bold}& '$($shim.Replace("'", "''"))'$reset to get started.`n"
} else {
  # Either side may end in a separator. Trim only here: a drive root keeps its `\` for Join-Path.
  $added = ($env:PATH -split ";" | ForEach-Object { $_.TrimEnd('\', '/') }) -notcontains $binDir.TrimEnd('\', '/')
  # `irm | iex` runs in the user's own session, so exodus works in this window right away.
  # Last, so it never shadows another exodus.
  if ($added) { $env:Path = "$env:Path;$binDir" }
  # An exodus earlier on PATH runs instead, so name this one in full.
  $first = Get-Command exodus -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($first -and [System.IO.Path]::GetFullPath($first.Source) -ne [System.IO.Path]::GetFullPath($shimPath)) {
    Write-Host "  Another exodus at $($first.Source) runs first, so run ${bold}& '$($shim.Replace("'", "''"))'$reset to use this one.`n"
  } elseif ($added) {
    Write-Host "  Run ${bold}exodus$reset to get started. For new windows, add $binDir to your PATH.`n"
  } else {
    Write-Host "  Run ${bold}exodus$reset to use Exodus here, or ${bold}exodus up$reset to use it from your other devices.`n"
  }
}

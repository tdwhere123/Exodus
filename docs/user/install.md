# Install Exodus

Exodus runs coding agents on your computer and lets you control them from its
desktop, web, or mobile app. Set up the machine where the agents will work first.

## Requirements

You need an installed, authenticated provider before starting a thread. You can
launch Exodus and configure providers afterwards.

## Command line

From this repository, set `EXODUS_RELEASE_BASE_URL` to a release mirror and
`EXODUS_VERSION` to the exact version to install (Exodus does not download from
t3.codes or query GitHub release feeds):

```bash
EXODUS_RELEASE_BASE_URL=<mirror-url> EXODUS_VERSION=<version> ./scripts/distribution/install.sh
```

On Windows, in PowerShell:

```powershell
$env:EXODUS_RELEASE_BASE_URL = "<mirror-url>"
$env:EXODUS_VERSION = "<version>"
.\scripts\distribution\install.ps1
```

This installs the `exodus` command to `~/.local/bin`. If that folder is not on your
`PATH` yet, the installer says so and, for zsh, bash on Linux, and fish, prints
a command to add it. On Windows, `exodus` works in the same PowerShell window right
away; add the folder to your `PATH` for new windows. If an `exodus` that the
installer or the desktop app did not create is already there, it leaves that
one alone and stops. Both `EXODUS_RELEASE_BASE_URL` and `EXODUS_VERSION` are
required (pass `EXODUS_CHANNEL=preview` when installing a `-preview.` build).

| Task                                  | Command                                                                     |
| ------------------------------------- | --------------------------------------------------------------------------- |
| Start the server and open the web app | `exodus`                                                                    |
| Start the server without a browser    | `exodus serve`                                                              |
| Use it from your other devices        | `exodus up` ([details](./remote-access.md))                                 |
| Keep it running in the background     | `exodus service install` ([details](./background-service.md))               |
| Move to the newest release            | `exodus update`                                                             |
| Reclaim database space                | `exodus doctor` ([details](./background-service.md#reclaim-database-space)) |
| Remove it again                       | `exodus uninstall`                                                          |

Run `exodus help` or `exodus --help` for the full reference. To start in a new working
directory, use an explicit path such as `exodus ./my-project`. A bare directory name
is accepted only if it already exists.

If `exodus` or `exodus start` reports an already running server, run the `exodus pair`
command it names and open the pairing URL to connect to that server. Stop it
before starting a replacement, or use a different `--base-dir` for an
independent server.

To try Exodus once without installing it, run `npx @exodus/cli@latest` instead (needs
Node.js for `npx`). It offers to install the `exodus` command first. If you say no,
it asks again at the next minor release, and `npx @exodus/cli install` installs it later.
`npx @exodus/cli` always runs the version npm picked, even when `exodus` is installed. On
the nightly train, run your installed `exodus` (for example `exodus connect`), not
`npx @exodus/cli`, which runs the latest stable release.

### Intel Macs

There is no `exodus` CLI release archive for Intel Macs (build from source instead).
To run a server there, build it from a checkout of this repository with `vp`, which
provides the Node version it needs ([Install vp](../operations/development.md#first-checkout)):

```bash
vp i && vp run build:desktop
node apps/server/dist/bin.mjs
```

`exodus update` and the background service do not apply to a server run this way;
update it from your local checkout and rebuild.

## Desktop app

Build a desktop artifact locally from this repository or install from your internal
release mirror.

### Linux

AppImage and `.deb` artifacts are supported for x86_64 and ARM64. Check your
architecture with `uname -m`: for `x86_64`, choose a file ending in
`x86_64.AppImage` or `amd64.deb`; for `aarch64`, choose `arm64.AppImage` or
`arm64.deb`.

To launch an AppImage, open a terminal in its download folder. Replace
`Exodus.AppImage` below with the exact filename you built:

```bash
chmod +x ./Exodus.AppImage
./Exodus.AppImage
```

### The `exodus` command

The desktop app includes the `exodus` command-line tool. A new install sets it up
on first launch; after an update, or any time, choose **Install** next to
**exodus command** in **Settings → About**. On macOS and Linux it adds an `exodus`
link in `~/.local/bin` (or `~/bin`); on Windows it adds the app's command folder to
your `PATH`. Open a new terminal afterwards. If the folder is not on your
`PATH`, **Add to PATH** on the Welcome page or in **Settings → About** adds one
line to your shell's startup file. **Remove** takes it off, and the app does not
add it again. If you already have another `exodus`, it stays as it is.

### Windows Subsystem for Linux

Choose a WSL distro in **Settings → Sharing & access** to run agents and projects
there. Install Pi inside that distro. Exodus installs its own
server runtime there automatically; the first launch after an app update can
take longer.

### Open a project from a terminal

With the desktop app already running on the same machine:

```bash
exodus app
```

This opens a new thread for the current directory, adding the project if needed.
Pass a path, such as `exodus app ../my-project`, to open another directory. It requires
the desktop app, so a standalone server or an SSH session is not enough. If the
command cannot reach the app, start or update the desktop app and try again.

### Drop a folder on the sidebar

Drag one or more folders from Finder, Explorer, or your file manager onto the
sidebar. Each one opens as a project on this computer, the same as `exodus app`.
Files dropped on a thread still attach to that thread. Browsers do not share
folder paths, so in the web app use **Add project** instead.

## Mobile app

The mobile client connects to a server on another machine. Follow
[remote access](./remote-access.md) to link it through T3 Connect or a pairing URL.

If the app crashes during launch, open Settings → Diagnostics on the next launch
that succeeds. It lists startup crashes from the last 7 days with the error and
component stack that store crash reports leave out. Copy the report and review
it carefully before sharing, because error messages can quote values from the app.

## Providers

Open **Settings → Providers** in the web or desktop app, select the environment,
and enable Pi. Installation, login, and configuration belong to that
environment's machine, even when you connect from a phone or another computer.

| Provider | Install and authenticate                                                                                                                        |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Pi       | Install [Pi](./providers-pi.md#set-up-pi) with Node.js 22.19 or newer, then run `PI_CODING_AGENT_DIR=~/.exodus/pi/agent pi` and enter `/login`. |

Exodus stores Pi auth in `<Exodus base>/pi/agent`, separate from the host's `~/.pi`.
If your Exodus base or Pi instance uses a custom agent directory, set `PI_CODING_AGENT_DIR`
to that instance's agent directory when logging in.

The login command uses the `pi` on the server's `PATH`. Exodus runs its bundled Pi
by default. To use a separate executable, set **Binary path** in provider settings.

Exodus warns when a provider version has known compatibility problems with your
release. Check **Settings → Providers** on that environment for the recommended
version or range. When its package manager supports installing a specific version,
you can install the recommendation there. Otherwise use Pi's installer on the
environment's machine. An unlisted version is unverified.

When Pi is behind its latest release, its provider card shows the available
version. **Update now** runs the installer that owns the CLI (Homebrew, mise, or
a global npm, pnpm, Yarn, Bun, Volta, or Vite+ install), or `pi update` when Exodus
cannot tell. Exodus runs `mise upgrade` only for a tool your mise config
requests as `latest` when the provider's binary path is a mise shim or under the
tool's `installs/<tool>/latest` link; update a pinned version, or a path into
one version's directory, through mise yourself. Update a CLI installed with Nix
through Nix. Homebrew and Chocolatey installs compare against the version their
package manager offers, which can trail the npm release.

Add another provider instance for a separate account or configuration. Each
instance can have its own environment variables, such as API keys or a custom
base URL. Mark secret values as sensitive; after saving, Exodus does not display
their original values.

For provider-specific setup and accounts, see [Pi](./providers-pi.md).

### Provider check timeouts

If Pi works in its CLI but Exodus reports a timeout while checking it, allow
more time in the Exodus server's environment. For example, give Pi readiness checks
60 seconds:

```bash
EXODUS_PI_PROBE_TIMEOUT_MS=60000 exodus serve
```

For a remote environment, set this on the machine running the Exodus server. Keep it
in your launcher or service configuration to retain it across updates, then
restart the server. For systemd, add
`Environment=EXODUS_PI_PROBE_TIMEOUT_MS=60000` under `[Service]` in a service
override, reload systemd, and restart the service. Provider instances can also
set their own overrides in Settings → Providers.

Each variable extends that provider's readiness-probe deadlines; a phase whose
default is already longer keeps its default. Providers with several phases can
take longer than one deadline in total. Values must be whole milliseconds no
greater than 2147483647; unset or invalid values keep the defaults.

| Provider | Environment variable         |
| -------- | ---------------------------- |
| Pi       | `EXODUS_PI_PROBE_TIMEOUT_MS` |

Longer deadlines also take longer to report a stalled check. These overrides
cover readiness and discovery. Usage and config enrichment retain their own
shorter limits. Turn execution, package installation, update checks, and
shutdown limits keep their existing behavior.

## Next steps

- [Working with threads](./thread-sidebar.md): start tasks and organize parallel work.
- [Permission modes](./permission-modes.md): choose when agents ask before acting.
- [Remote access](./remote-access.md): connect from another device.
- [Running in the background](./background-service.md): keep a host available.
- [Updating Exodus](./updating.md): update the app and connected servers.

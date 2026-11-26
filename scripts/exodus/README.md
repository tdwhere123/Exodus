# Exodus on WSL2

From a checkout with the server and web bundles built, run the launcher with the repository's pinned Node on `PATH`.

```sh
scripts/exodus/start-exodus-wsl2.sh --dry-run
scripts/exodus/start-exodus-wsl2.sh
```

Open the pairing URL printed by `serve`. The launcher defaults to `127.0.0.1:3783` and `~/.exodus`. Set `EXODUS_HOST`, `EXODUS_PORT`, or `EXODUS_HOME` to override those values. Port `3773` requires `--allow-nonstandard-port`. The launcher rejects data directories that resolve inside `~/.t3`, including through symlinks.

`--dry-run` prints the command, managed environment values, and state paths as JSON. `--print-env` prints just the managed environment values. Both work before a bundle is available. The launched process gets Pi agent and session paths under `$EXODUS_HOME/pi/agent` by default. Set `EXODUS_PI_AGENT_DIR` or `PI_CODING_AGENT_DIR` to opt into another agent directory, with the Exodus variable taking precedence. Configured Exodus Pi provider instances manage their own overrides through provider settings.

## Systemd user service

In a WSL2 distribution running systemd, copy `exodus-server.service.template` to `~/.config/systemd/user/exodus-server.service`. Replace `@EXODUS_CHECKOUT@` with the absolute checkout path and `@NODE_BIN_DIR@` with the absolute directory containing the pinned `node`. Run these commands after saving the unit.

```sh
systemctl --user daemon-reload
systemctl --user enable --now exodus-server.service
journalctl --user -u exodus-server.service -e
```

Stop a manually started server for the same home before enabling the service. If you need a fresh pairing URL, run `node apps/server/dist/bin.mjs pair --base-dir "$HOME/.exodus"` from the checkout.

## Coexistence verification

Run from a built checkout outside the protected state directories, with Linux `strace` installed at `/usr/bin/strace`.

```sh
node scripts/exodus/verify-isolated-coexistence.ts
```

The verifier uses a fresh home under `/tmp`, a restricted child environment, synthetic T3 and Pi state, and two high loopback ports. It checks the environment descriptor, state database, ownership lock before and after `SIGTERM`, and runtime record cleanup. It compares the decoy trees and audits file syscalls for access to their contents, local environment files, or protected paths outside the fixture. The current server canonicalizes protected directory roots during startup. The verifier counts those metadata probes and rejects attempts to open or enumerate the decoys. It cleans up the temporary state and signals only its direct server child.

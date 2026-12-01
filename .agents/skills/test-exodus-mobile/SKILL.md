---
name: test-exodus-mobile
description: Verify the Exodus native iOS or Android client using available Device tools and the returned AgentDevice launcher, paired only to isolated development state. Use for affected native flows, native builds, or mobile pairing; ordinary web changes do not require a mobile run unless shared behavior is affected.
---

# Test Exodus Mobile

## Resolve the environment

Use the host's available `device_list` and `device_open` tools if provided.
Follow the returned `quickStart`, exact `agentDevice.command`, and every
`targetArgs` value. Take a fresh device screenshot before choosing coordinates.
If these capabilities or the required platform are absent, report the blocker
and mark native verification `NOT_VERIFIED`; do not pretend a browser viewport
proves native behavior.

Reuse the task's healthy isolated backend or start `vp run dev` from the
checkout root, retain its PID/session, and read its actual port/base directory.
Use only disposable worktree state and local programmable model endpoints.
Never use paid models or live user state. Read
[SQLite fixtures](../test-exodus-app/references/sqlite-fixtures.md) only if needed.

## Install or reuse the development client

Inspect `scripts/mobile/mobile-native-client.ts` and its current help first.
The repository entry is `vp run mobile:install <ios|android> <device-id>`.
Reuse a suitable already installed client or local cache where possible.
This command can build locally or dispatch the remote `Mobile Dev Client`
workflow depending on environment and flags. A request to verify a local app
does not itself authorize remote workflow dispatch, pushing a commit, publishing,
or paid device usage. Use a documented local-only path if available; otherwise
report the exact missing authorization before such an action.

For an already opened remote device session, preserve exact returned
session/config arguments; inspect command support rather than reconstructing
them. Do not log credentials or assume a cached build exists.

Start `vp run dev:client` from `apps/mobile` or reuse Metro belonging to this
checkout. Open its printed development-client URL with the returned launcher
and all target arguments. The device must reach both Metro and the isolated
backend. Use supported development chrome controls only when needed; do not
change product behavior for screenshots.

## Pair and exercise the flow

From the repository root:

```bash
.agents/skills/test-exodus-mobile/scripts/pair-client.sh \
  <server-port> <isolated-base-dir> <device-reachable-backend-origin> \
  "$agent_device_command" "${agent_device_target_args[@]}"
```

The helper mints a short-lived credential through the current source CLI and
opens the existing Add Environment route. Do not print the credential or
pairing URL. Choose an origin reachable from this particular device; loopback
on a remote device refers to that device, not this development host.

Confirm that the expected disposable environment is connected. Exercise the
actual affected screen, keyboard, focus, back navigation, network recovery, or
platform behavior. A screenshot demonstrates appearance; actions and state
observations demonstrate interaction. Record platform, device, app/build
identity, tested SHA, fixtures, results, and unavailable checks separately.

## Accessibility and cleanup

For affected native UI, `vp run mobile:audit` supports capture/compare/report.
Inspect its current help and use the exact launcher and target arguments.
Compare touched screens when there is a valid baseline; otherwise report the
captured state without claiming a regression comparison. Do not publish audit
artifacts or invoke an upload utility unless that delivery is authorized.

Retain the environment during iteration. At completion, remove this task's
disposable connection, close its AgentDevice/device session, and stop only
backend/Metro processes owned by this task. Native checks are not a universal
gate for unrelated web-only changes.

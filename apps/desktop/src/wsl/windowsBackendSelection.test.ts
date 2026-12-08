import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SynchronizedRef from "effect/SynchronizedRef";

import { DesktopWslDistroListError } from "./DesktopWslEnvironment.ts";
import {
  isLegacyDualBackend,
  isNativeOnlyWindowsPackage,
  nativeOnlyWslReason,
  selectPrimaryBackend,
  resolveWindowsBackendChoice,
  type WindowsBackendChoice,
} from "./windowsBackendSelection.ts";

const settings = { wslBackendEnabled: false, wslOnly: false, wslDistro: null };
const old = { isDefault: true, name: "CentOS", version: 1 } as const;
const debian = { isDefault: false, name: "Debian", version: 2 } as const;
const ubuntu = { isDefault: false, name: "Ubuntu", version: 2 } as const;

describe("Windows backend choice", () => {
  it.effect("uses packaged capability, not archive failure, to choose Windows in Auto", () =>
    Effect.gen(function* () {
      const wsl = {
        availability: Effect.die("native-only must not probe WSL"),
        probeDistros: Effect.die("native-only must not list distros"),
      };
      const nativeOnly = yield* isNativeOnlyWindowsPackage(
        Effect.succeed('{"exodusWindowsWslBundled":false}'),
      );
      assert.equal(nativeOnly, true);
      assert.equal(yield* isNativeOnlyWindowsPackage(Effect.succeed("{}")), false);
      assert.equal(yield* isNativeOnlyWindowsPackage(Effect.succeed("invalid")), false);
      assert.equal(
        yield* isNativeOnlyWindowsPackage(Effect.succeed('{"exodusWindowsWslBundled":true}')),
        false,
      );
      assert.deepEqual(yield* resolveWindowsBackendChoice("win32", settings, wsl, nativeOnly), {
        kind: "native",
      });
      assert.deepEqual(
        yield* resolveWindowsBackendChoice(
          "win32",
          { ...settings, windowsBackendMode: "wsl2" },
          wsl,
          nativeOnly,
        ),
        { kind: "unresolved", reason: nativeOnlyWslReason },
      );
    }),
  );

  it.effect(
    "chooses registered default WSL2 or deterministic registered alternative, never WSL1",
    () =>
      Effect.gen(function* () {
        const actual = (
          distros: ReadonlyArray<
            | typeof old
            | typeof debian
            | typeof ubuntu
            | (Omit<typeof ubuntu, "isDefault"> & { readonly isDefault: true })
          >,
        ) =>
          resolveWindowsBackendChoice("win32", settings, {
            availability: Effect.succeed("installed" as const),
            probeDistros: Effect.succeed(distros),
          });
        assert.deepEqual(yield* actual([old, ubuntu, debian]), { kind: "wsl2", distro: "Debian" });
        assert.deepEqual(yield* actual([debian, ubuntu, old]), { kind: "wsl2", distro: "Debian" });
        assert.deepEqual(yield* actual([debian, { ...ubuntu, isDefault: true }]), {
          kind: "wsl2",
          distro: "Ubuntu",
        });
        assert.deepEqual(yield* actual([old]), { kind: "native" });
        assert.deepEqual(yield* actual([]), { kind: "native" });
      }),
  );

  it.effect("never probes unsupported/explicit native, but preserves explicit missing WSL2", () =>
    Effect.gen(function* () {
      const unavailable = {
        availability: Effect.succeed("absent" as const),
        probeDistros: Effect.die("list never called"),
      };
      const shouldNotProbe = { ...unavailable, availability: Effect.die("WSL must not be probed") };
      assert.deepEqual(yield* resolveWindowsBackendChoice("darwin", settings, shouldNotProbe), {
        kind: "native",
      });
      assert.deepEqual(yield* resolveWindowsBackendChoice("win32", settings, unavailable), {
        kind: "native",
      });
      const legacyDual = { ...settings, wslBackendEnabled: true };
      assert.equal(isLegacyDualBackend(legacyDual), true);
      assert.deepEqual(yield* resolveWindowsBackendChoice("win32", legacyDual, shouldNotProbe), {
        kind: "native",
      });
      assert.deepEqual(
        yield* resolveWindowsBackendChoice(
          "win32",
          { ...settings, windowsBackendMode: "windows" },
          shouldNotProbe,
        ),
        { kind: "native" },
      );
      assert.deepEqual(
        yield* resolveWindowsBackendChoice(
          "win32",
          { ...settings, windowsBackendMode: "wsl2", wslDistro: "Missing" },
          unavailable,
        ),
        { kind: "wsl2", distro: "Missing" },
      );
    }),
  );

  it.effect("an inconclusive probe is not evidence to switch the active data store", () =>
    Effect.gen(function* () {
      const choice = yield* resolveWindowsBackendChoice("win32", settings, {
        availability: Effect.succeed("installed" as const),
        probeDistros: Effect.fail(new DesktopWslDistroListError({ reason: "timeout" })),
      });
      assert.equal(choice.kind, "unresolved");
      const registryFailed = yield* resolveWindowsBackendChoice("win32", settings, {
        availability: Effect.succeed("unknown"),
        probeDistros: Effect.die("Do not start an install stub"),
      });
      assert.equal(registryFailed.kind, "unresolved");
    }),
  );

  it.effect(
    "pins the first chosen distribution throughout the process across concurrent callers and restart",
    () =>
      Effect.gen(function* () {
        const state = {
          windowsBackendChoice: yield* SynchronizedRef.make<WindowsBackendChoice | null>(null),
        };
        let probes = 0;
        const wsl = {
          availability: Effect.succeed("installed" as const),
          probeDistros: Effect.sync(() => (++probes === 1 ? [debian] : [ubuntu])),
        };
        const primary = selectPrimaryBackend(
          "win32",
          { get: Effect.succeed(settings) },
          wsl,
          state,
        );
        const choices = yield* Effect.all([primary, primary], { concurrency: "unbounded" });
        assert.deepEqual(choices, [
          { kind: "wsl2", distro: "Debian" },
          { kind: "wsl2", distro: "Debian" },
        ]);
        assert.deepEqual(yield* primary, { kind: "wsl2", distro: "Debian" });
        assert.equal(probes, 1);
      }),
  );
});

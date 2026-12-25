import {
  layerBackendConfiguration,
  layerServerExposure,
  layerEnvironment,
} from "./DesktopBackendConfiguration.testkit.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { vi } from "vite-plus/test";

// The OS adapter is out of scope for these configuration tests; use a deterministic NAT fixture.
vi.mock("node:os", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:os")>()),
  networkInterfaces: () => ({}),
}));

import * as DesktopBackendConfiguration from "./DesktopBackendConfiguration.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopWslEnvironment from "../wsl/DesktopWslEnvironment.ts";
import * as DesktopWslServerTree from "../wsl/DesktopWslServerTree.ts";

interface PackagedWslHarnessContext {
  readonly baseDir: string;
  readonly archivePath: string;
  readonly hashPath: string;
  readonly archiveHash: string;
  readonly mountedAppRoot: string;
  readonly mountedEntryPath: string;
}

const withPackagedWslHarness = <A, E, R>(
  input: {
    readonly archiveHash: string;
    readonly primary?: boolean;
    readonly automaticPrimary?: boolean;
    readonly wsl: (
      context: PackagedWslHarnessContext,
    ) => DesktopWslEnvironment.DesktopWslEnvironmentTestStub;
    readonly forbidFallback?: string;
    readonly cleanupLegacy?: Effect.Effect<void>;
    readonly forbidCleanup?: string;
  },
  effect: (
    context: PackagedWslHarnessContext,
  ) => Effect.Effect<
    A,
    E,
    R | FileSystem.FileSystem | Path.Path | DesktopBackendConfiguration.DesktopBackendConfiguration
  >,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "t3-desktop-backend-config-test-",
    });
    const archivePath = path.join(baseDir, "wsl-runtime.tar.gz");
    const hashPath = `${archivePath}.sha256`;
    const mountedAppRoot = "/mnt/c/app.asar.unpacked";
    const mountedEntryPath = path.join(baseDir, "app.asar.unpacked/apps/server/dist/bin.mjs");
    yield* fileSystem.makeDirectory(path.dirname(mountedEntryPath), { recursive: true });
    yield* fileSystem.writeFileString(mountedEntryPath, "");
    yield* fileSystem.writeFileString(archivePath, "archive");
    yield* fileSystem.writeFileString(hashPath, `${input.archiveHash}\n`);

    const context = {
      baseDir,
      archivePath,
      hashPath,
      archiveHash: input.archiveHash,
      mountedAppRoot,
      mountedEntryPath,
    } satisfies PackagedWslHarnessContext;
    const layerServerTree = input.forbidFallback
      ? Layer.succeed(
          DesktopWslServerTree.DesktopWslServerTree,
          DesktopWslServerTree.DesktopWslServerTree.of({
            ensure: Effect.die(input.forbidFallback),
            cleanupLegacy: input.forbidCleanup
              ? Effect.die(input.forbidCleanup)
              : (input.cleanupLegacy ?? Effect.void),
          }),
        )
      : DesktopWslServerTree.layerTest({
          result: { ok: true, root: path.join(baseDir, "app.asar.unpacked") },
          cleanupLegacy: input.cleanupLegacy ?? Effect.void,
        });

    return yield* effect(context).pipe(
      Effect.provide(
        layerBackendConfiguration().pipe(
          Layer.provideMerge(layerServerExposure),
          Layer.provideMerge(
            DesktopAppSettings.layerTest({
              ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
              wslOnly: input.primary === true && !input.automaticPrimary,
              wslBackendEnabled: input.primary === true && !input.automaticPrimary,
            }),
          ),
          Layer.provideMerge(layerServerTree),
          Layer.provideMerge(
            DesktopWslEnvironment.layerTest({
              isAvailable: true,
              distros: [{ name: "Ubuntu", isDefault: true, version: 2 }],
              windowsToWslPath: () => Option.some(mountedAppRoot),
              getDistroIp: () => Option.some("172.27.0.99"),
              ...input.wsl(context),
            }),
          ),
          Layer.provideMerge(
            layerEnvironment(baseDir, {
              appPath: baseDir,
              platform: "win32",
              resourcesPath: baseDir,
            }),
          ),
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

describe("DesktopBackendLaunch", () => {
  it.effect.each(["auto", "explicit"] as const)(
    "resolvePrimary launches packaged WSL2 (%s) locally from the verified runtime cache",
    (mode) => {
      const observedArchives: Array<{
        windowsArchivePath: string;
        runtimeId: string;
        sha256: string;
        t3Home: string | null;
      }> = [];
      let probeCount = 0;
      let legacyCleanupCount = 0;
      const t3Home = "/home/test/.config/exodus";
      const linuxAppRoot = `${t3Home}/wsl-cli-runtime/1.2.3-x64`;
      const resolvedPath = "/home/test/.local/bin:/usr/bin:/bin";

      return withPackagedWslHarness(
        {
          primary: true,
          automaticPrimary: mode === "auto",
          archiveHash: "a".repeat(64),
          forbidFallback: "A valid WSL archive must not extract the Windows fallback",
          cleanupLegacy: Effect.sync(() => {
            legacyCleanupCount += 1;
          }),
          wsl: () => ({
            prepareRuntime: (_distro, archive, archiveT3Home) => {
              observedArchives.push({
                windowsArchivePath: archive.windowsPath,
                runtimeId: archive.runtimeId,
                sha256: archive.sha256,
                t3Home: archiveT3Home,
              });
              return { ok: true, linuxAppRoot };
            },
            probeRuntime: () => {
              probeCount += 1;
              return { ok: true, resolvedPath, t3Home };
            },
            getDistroIp: () => {
              throw new Error("Primary WSL may not look up a network address");
            },
            ensureNodePty: () => {
              throw new Error("the staged runtime must not probe for node-pty");
            },
          }),
        },
        ({ archiveHash, archivePath }) =>
          Effect.gen(function* () {
            const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
            const config = yield* configuration.resolvePrimary;

            assert.deepEqual(observedArchives, [
              {
                windowsArchivePath: archivePath,
                runtimeId: `sha256-${archiveHash}`,
                sha256: archiveHash,
                t3Home,
              },
            ]);
            assert.equal(probeCount, 1);
            assert.equal(config.entryPath, archivePath);
            assert.equal(config.executablePath, "wsl.exe");
            assert.equal(config.bootstrap.host, "127.0.0.1");
            assert.equal(config.httpBaseUrl.hostname, "127.0.0.1");
            assert.deepEqual(config.args, [
              "-d",
              "Ubuntu",
              "--cd",
              "~",
              "--exec",
              "env",
              `PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${resolvedPath}`,
              "EXODUS_TAILSCALE_SERVE=false",
              `EXODUS_HOME=${t3Home}`,
              `${linuxAppRoot}/exodus`,
              "--bootstrap-fd",
              "0",
              "--mode",
              "desktop",
              "--host",
              "127.0.0.1",
              "--port",
              String(config.bootstrap.port),
            ]);
            assert.notInclude(config.args, "/usr/bin/node");
            assert.equal(config.wslRuntimeId, `sha256-${archiveHash}`);
            assert.equal(config.wslT3Home, t3Home);
            assert.equal(legacyCleanupCount, 1);
            assert.isTrue(Option.isNone(config.preflightFailure));
            const names = (config.env.WSLENV ?? "").split(":");
            assert.include(names, "EXODUS_GOOGLE_OAUTH_CLIENT_ID");
            assert.include(names, "EXODUS_GMAIL_OAUTH_CLIENT_ID");
            assert.include(names, "EXODUS_CALENDAR_OAUTH_CLIENT_ID");
            assert.notInclude(names, "EXODUS_CALENDAR_OAUTH_CLIENT_SECRET");
            assert.equal(
              config.env.EXODUS_CALENDAR_OAUTH_CLIENT_ID,
              "calendar.apps.googleusercontent.com",
            );
            assert.notInclude(names, "EXODUS_GOOGLE_OAUTH_CLIENT_SECRET");
            assert.notInclude(names, "EXODUS_GMAIL_OAUTH_ACCESS_TOKEN");
            assert.equal(
              config.env.EXODUS_GOOGLE_OAUTH_CLIENT_ID,
              "profile.apps.googleusercontent.com",
            );
            assert.equal(
              config.env.EXODUS_GMAIL_OAUTH_CLIENT_ID,
              "mail.apps.googleusercontent.com",
            );
          }),
      ).pipe(
        Effect.provideService(HostProcess.Environment, {
          EXODUS_GOOGLE_OAUTH_CLIENT_ID: "profile.apps.googleusercontent.com",
          EXODUS_GMAIL_OAUTH_CLIENT_ID: "mail.apps.googleusercontent.com",
          EXODUS_CALENDAR_OAUTH_CLIENT_ID: "calendar.apps.googleusercontent.com",
          EXODUS_CALENDAR_OAUTH_CLIENT_SECRET: "not-a-real-secret",
          EXODUS_GOOGLE_OAUTH_CLIENT_SECRET: "not-a-real-secret",
          EXODUS_GMAIL_OAUTH_ACCESS_TOKEN: "not-a-real-token",
        }),
      );
    },
  );

  it.effect("resolveWsl changes the cache id when the packaged archive changes", () => {
    const firstHash = "a".repeat(64);
    const secondHash = "b".repeat(64);
    const observedRuntimeIds: string[] = [];
    return withPackagedWslHarness(
      {
        archiveHash: firstHash,
        wsl: () => ({
          prepareRuntime: (_distro, archive) => {
            observedRuntimeIds.push(archive.runtimeId);
            return { ok: true, linuxAppRoot: `/runtime/${archive.runtimeId}` };
          },
          ensureNodePty: () => ({
            ok: true,
            nodePath: "/usr/bin/node",
            resolvedPath: "/usr/bin:/bin",
            t3Home: null,
          }),
        }),
      },
      ({ hashPath, mountedAppRoot }) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
          const first = yield* configuration.resolveWsl({ port: 5000, distro: "Ubuntu" });
          yield* fileSystem.writeFileString(hashPath, secondHash);
          const second = yield* configuration.resolveWsl({ port: 5000, distro: "Ubuntu" });
          yield* fileSystem.writeFileString(hashPath, "not-a-sha256");
          const invalidIdentity = yield* configuration.resolveWsl({ port: 5000, distro: "Ubuntu" });

          assert.deepEqual(observedRuntimeIds, [`sha256-${firstHash}`, `sha256-${secondHash}`]);
          assert.equal(first.wslRuntimeId, observedRuntimeIds[0]);
          assert.include(first.args, `/runtime/sha256-${firstHash}/exodus`);
          assert.equal(second.wslRuntimeId, observedRuntimeIds[1]);
          assert.include(second.args, `/runtime/sha256-${secondHash}/exodus`);
          assert.isUndefined(invalidIdentity.wslRuntimeId);
          assert.include(invalidIdentity.args, "/usr/bin/node");
          assert.include(invalidIdentity.args, `${mountedAppRoot}/apps/server/dist/bin.mjs`);
        }),
    );
  });

  it.effect("resolveWsl falls back to the mounted runtime when archive staging fails", () => {
    const observedNodePtyRoots: string[] = [];
    return withPackagedWslHarness(
      {
        archiveHash: "b".repeat(64),
        wsl: () => ({
          prepareRuntime: () => ({ ok: false, reason: "archive is corrupt" }),
          ensureNodePty: (_distro, root) => {
            observedNodePtyRoots.push(root);
            return {
              ok: true,
              nodePath: "/usr/bin/node",
              resolvedPath: "/usr/bin:/bin",
              t3Home: null,
            };
          },
        }),
      },
      ({ mountedAppRoot, mountedEntryPath }) =>
        Effect.gen(function* () {
          const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
          const config = yield* configuration.resolveWsl({ port: 5000, distro: "Ubuntu" });

          assert.deepEqual(observedNodePtyRoots, [mountedAppRoot]);
          assert.equal(config.entryPath, mountedEntryPath);
          assert.include(config.args, "/usr/bin/node");
          assert.include(config.args, `${mountedAppRoot}/apps/server/dist/bin.mjs`);
          assert.isUndefined(config.wslRuntimeId);
          assert.isTrue(Option.isNone(config.preflightFailure));
        }),
    );
  });

  it.effect("resolveWsl does not stage a runtime when the login-shell probe fails", () => {
    const archiveHash = "c".repeat(64);
    const stagedAppRoot = `/home/test/.exodus/wsl-cli-runtime/sha256-${archiveHash}`;
    let probeCount = 0;
    const observedNodePtyRoots: string[] = [];
    return withPackagedWslHarness(
      {
        archiveHash,
        wsl: () => ({
          prepareRuntime: () => {
            throw new Error("a failed probe must not stage the runtime");
          },
          probeRuntime: () => {
            probeCount += 1;
            return { ok: false, reason: "WSL login-shell PATH could not be resolved" };
          },
          ensureNodePty: (_distro, root) => {
            observedNodePtyRoots.push(root);
            return {
              ok: true,
              nodePath: "/usr/bin/node",
              resolvedPath: "/usr/bin:/bin",
              t3Home: null,
            };
          },
        }),
      },
      ({ mountedAppRoot, mountedEntryPath }) =>
        Effect.gen(function* () {
          const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
          const config = yield* configuration.resolveWsl({ port: 5000, distro: "Ubuntu" });

          assert.equal(probeCount, 1);
          assert.deepEqual(observedNodePtyRoots, [mountedAppRoot]);
          assert.include(config.args, "/usr/bin/node");
          assert.include(config.args, `${mountedAppRoot}/apps/server/dist/bin.mjs`);
          assert.notInclude(config.args, `${stagedAppRoot}/exodus`);
          assert.equal(config.entryPath, mountedEntryPath);
          assert.isUndefined(config.wslRuntimeId);
          assert.isTrue(Option.isNone(config.preflightFailure));
        }),
    );
  });

  it.effect("resolveWsl keeps WSL retryable when the mounted fallback fails transiently", () => {
    const stagedAppRoot = "/home/test/.exodus/wsl-cli-runtime/cache";
    return withPackagedWslHarness(
      {
        archiveHash: "f".repeat(64),
        wsl: () => ({
          prepareRuntime: () => ({ ok: true, linuxAppRoot: stagedAppRoot }),
          probeRuntime: () => ({ ok: false, reason: "WSL login-shell PATH could not be resolved" }),
          ensureNodePty: () => ({
            ok: false,
            reason: "WSL backend preflight timed out while probing for Node.js.",
            fatal: false,
          }),
        }),
      },
      () =>
        Effect.gen(function* () {
          const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
          const config = yield* configuration.resolveWsl({ port: 5000, distro: "Ubuntu" });
          const failure = Option.getOrThrow(config.preflightFailure);

          assert.isFalse(failure.fatal);
          assert.equal(failure.retryLimit, 12);
          assert.include(failure.reason, "timed out");
        }),
    );
  });

  it.effect(
    "packaged WSL-primary requires a verified embedded archive instead of ambient Node",
    () =>
      withPackagedWslHarness(
        {
          primary: true,
          archiveHash: "a".repeat(64),
          forbidFallback: "Packaged WSL primary must not extract the mounted Windows tree",
          wsl: () => ({
            probeRuntime: () => ({
              ok: true,
              resolvedPath: "/usr/bin:/bin",
              t3Home: "/home/test/.exodus",
            }),
            prepareRuntime: () => ({ ok: false, reason: "Bundled runtime checksum mismatch" }),
            ensureNodePty: () => {
              throw new Error("Packaged primary must never use ambient node-pty");
            },
            getDistroIp: () => {
              throw new Error("Failed preflight need not start another process");
            },
          }),
        },
        ({ archivePath, hashPath }) =>
          Effect.gen(function* () {
            const config = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
            const fs = yield* FileSystem.FileSystem;
            const corrupt = yield* config.resolvePrimary;
            assert.include(Option.getOrThrow(corrupt.preflightFailure).reason, "checksum mismatch");
            yield* fs.writeFileString(hashPath, "invalid-sha");
            const noIdentity = yield* config.resolvePrimary;
            assert.include(
              Option.getOrThrow(noIdentity.preflightFailure).reason,
              "bundled Linux runtime",
            );
            yield* fs.remove(archivePath);
            const noPayload = yield* config.resolvePrimary;
            assert.include(
              Option.getOrThrow(noPayload.preflightFailure).reason,
              "bundled Linux runtime",
            );
            assert.equal(noPayload.executablePath, "wsl.exe");
          }),
      ),
  );

  it.effect(
    "packaged WSL-primary rejects a WSL 1 distro instead of silently selecting another",
    () =>
      withPackagedWslHarness(
        {
          primary: true,
          archiveHash: "a".repeat(64),
          forbidFallback: "WSL 1 must not use the Windows runtime",
          wsl: () => ({
            distros: [
              { name: "Legacy-Ubuntu", isDefault: true, version: 1 },
              { name: "Debian", isDefault: false, version: 2 },
            ],
            prepareRuntime: () => {
              throw new Error("WSL 1 must not unpack runtime");
            },
            getDistroIp: () => {
              throw new Error("WSL 1 must not start");
            },
          }),
        },
        () =>
          Effect.gen(function* () {
            const config = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
            const result = yield* config.resolvePrimary;
            assert.include(
              Option.getOrThrow(result.preflightFailure).reason,
              "Legacy-Ubuntu is WSL 1",
            );
            assert.equal(result.runningDistro, undefined);
            assert.notInclude(result.args, "Debian");
          }),
      ),
  );
});

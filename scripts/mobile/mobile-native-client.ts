import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Argument, Command, Flag } from "effect/cli";
import {
  NativeClientError,
  type NativePlatform,
  command,
  bundleId,
  roots,
  fingerprint,
  resolveDevice,
  digest,
  installedBinary,
  BuildLog,
} from "./native-device.ts";
export {
  type NativePlatform,
  NativeClientError,
  hashBundle,
  androidSdk,
  resolveAdb,
  installedBinary,
} from "./native-device.ts";
import { type ArtifactSource, resolveArtifact, prune } from "./native-artifact.ts";
export { type ArtifactSource, prebuildAndroid, resolveArtifact } from "./native-artifact.ts";

const NativeClientRecord = Schema.Struct({ fingerprint: Schema.String, binary: Schema.String });

const encodeRecord = Schema.encodeEffect(Schema.fromJsonString(NativeClientRecord));

const decodeRecord = Schema.decodeUnknownEffect(Schema.fromJsonString(NativeClientRecord));

const encodeOutput = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

export type NativeClientRecord = typeof NativeClientRecord.Type;

export type NativeClientStatus = "compatible" | "missing" | "unknown" | "stale";

export function clientStatus(
  fingerprint: string,
  binary: string | null,
  record: NativeClientRecord | null,
): NativeClientStatus {
  if (binary === null) return "missing";
  if (!record || record.binary !== binary) return "unknown";
  return record.fingerprint === fingerprint ? "compatible" : "stale";
}

/** Keep native sources stable during ensure, as with a normal build; endpoint checks reject detected edits. */
export const ensureClient = Effect.fn("ensureClient")(function* <E, R, E2, R2>(operations: {
  fingerprint: Effect.Effect<string, E, R>;
  installedBinary: Effect.Effect<string | null, E, R>;
  readRecord: Effect.Effect<NativeClientRecord | null, E, R>;
  install: (fingerprint: string) => Effect.Effect<ArtifactSource, E, R>;
  saveRecord: (record: NativeClientRecord) => Effect.Effect<void, E2, R2>;
}) {
  const fingerprint = yield* operations.fingerprint;
  const status = clientStatus(
    fingerprint,
    yield* operations.installedBinary,
    yield* operations.readRecord,
  );
  if (status === "compatible") {
    return { status, installed: false, fingerprint };
  }
  const source = yield* operations.install(fingerprint);
  const binary = yield* operations.installedBinary;
  if (binary === null)
    return yield* new NativeClientError({
      message: "Install finished but the development client is not on the device.",
    });
  yield* operations.saveRecord({ fingerprint, binary });
  return { status: "compatible" as const, installed: true, source, fingerprint };
});

const install = Effect.fn("nativeClient.install")(function* (
  platform: NativePlatform,
  device: string,
  file: string,
) {
  if (platform === "ios") {
    yield* command("xcrun", ["simctl", "install", device, file], true);
    return;
  }
  yield* command("adb", ["-s", device, "install", "-r", "-d", file]).pipe(
    Effect.catchTags({
      NativeClientError: (error) =>
        Effect.fail(
          error.message.includes("INSTALL_FAILED_UPDATE_INCOMPATIBLE")
            ? new NativeClientError({
                message: `The installed client has a different signature. Remove it with adb -s ${device} uninstall ${bundleId} (this clears its pairings), then run ensure again.`,
              })
            : error,
        ),
    }),
  );
  // Emulators reach Metro through 10.0.2.2; a phone on USB needs the port forwarded.
  if ((yield* command("adb", ["-s", device, "shell", "getprop", "ro.kernel.qemu"])) !== "1")
    yield* command("adb", ["-s", device, "reverse", "tcp:8081", "tcp:8081"]).pipe(Effect.ignore);
});

/**
 * Install into an agent-device session the caller already opened (a device pool, a cloud
 * provider, or a local device). A cache miss builds here, as for a local device: the device
 * only runs the client.
 */
const installIntoSession = Effect.fn("nativeClient.installIntoSession")(function* (
  home: string,
  platform: NativePlatform,
  session: string,
  abi: string,
  metro: string | undefined,
  config: string | undefined,
) {
  const started = yield* Clock.currentTimeMillis;
  const path = yield* Path.Path;
  const node = yield* HostProcess.ExecutablePath;
  const agentDevice = path.join(
    (yield* roots).repo,
    "scripts/node_modules/agent-device/bin/agent-device.mjs",
  );
  // agent-device scopes session ownership to the workspace (working directory) it runs in.
  const workspace = yield* HostProcess.WorkingDirectory;
  // A session behind a gateway (a device pool) is reachable only with the config that opened it.
  const target = ["--session", session, ...(config ? ["--config", config] : [])];
  // Daemon variables in the shell override the config; drop them so this lease stays the owner.
  const agentDeviceEnvironment = config
    ? ["AGENT_DEVICE_DAEMON_BASE_URL", "AGENT_DEVICE_DAEMON_AUTH_TOKEN", "AGENT_DEVICE_CONFIG"]
    : [];
  const deviceAbi = platform === "android" ? abi : null;
  const current = yield* fingerprint(platform);
  const local = yield* resolveArtifact(home, platform, deviceAbi, current);
  yield* Console.error(`Installing into agent-device session ${session}...`);
  yield* command(
    node,
    [agentDevice, "install", bundleId, local.file, ...target],
    true,
    workspace,
    agentDeviceEnvironment,
  );
  if (metro) {
    const url = encodeURIComponent(metro);
    yield* command(
      node,
      [
        agentDevice,
        "open",
        bundleId,
        `exodus-dev://expo-development-client/?url=${url}&disableOnboarding=1&disableFab=1&disableAutoLaunch=1`,
        ...target,
      ],
      true,
      workspace,
      agentDeviceEnvironment,
    );
  }
  const seconds = Math.round(((yield* Clock.currentTimeMillis) - started) / 1000);
  yield* Console.error(
    `Installed into session ${session} in ${seconds}s (${local.source}).${metro ? "" : " Open it with Metro: --metro http://<this-machine>:8081."}`,
  );
  yield* Console.log(
    yield* encodeOutput({
      status: "installed",
      source: local.source,
      fingerprint: current,
      session,
      seconds,
    }),
  );
});

const runOnDevice = Effect.fn("nativeClient.runOnDevice")(function* (
  platform: NativePlatform,
  mode: "check" | "ensure",
  requested: Option.Option<string>,
  started: number,
) {
  const target = yield* resolveDevice(platform, Option.getOrUndefined(requested));
  const device = target.id;
  yield* Console.error(`Device: ${target.label} (${device})`);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const environment = yield* HostProcess.Environment;
  const home = environment.HOME ?? environment.USERPROFILE;
  if (!home)
    return yield* new NativeClientError({
      message: "HOME or USERPROFILE must be set to store native client records.",
    });
  const cache = path.join(home, ".cache/exodus/native-clients");
  const recordPath = path.join(cache, platform, `${yield* digest(device)}.json`);
  // An iOS simulator build is arm64 for every device; an APK carries only the device's own ABI.
  const abi = Effect.gen(function* () {
    if (platform === "ios") return null;
    const value = yield* command("adb", ["-s", device, "shell", "getprop", "ro.product.cpu.abi"]);
    if (value !== "x86_64" && value !== "arm64-v8a")
      return yield* new NativeClientError({ message: `Unsupported Android ABI ${value}.` });
    return value;
  });
  const operations = {
    fingerprint: fingerprint(platform),
    installedBinary: installedBinary(platform, device),
    readRecord: fs.readFileString(recordPath).pipe(
      Effect.flatMap(decodeRecord),
      Effect.catchTags({ SchemaError: () => Effect.succeed(null) }),
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed(null),
      ),
    ),
    install: Effect.fn(function* (fingerprint: string) {
      const deviceAbi = yield* abi;
      const artifact = yield* resolveArtifact(home, platform, deviceAbi, fingerprint);
      yield* Console.error(`Installing on ${target.label}...`);
      yield* install(platform, device, artifact.file);
      return artifact.source;
    }),
    saveRecord: Effect.fn(function* (record: NativeClientRecord) {
      yield* fs.makeDirectory(path.dirname(recordPath), { recursive: true });
      yield* fs.writeFileString(recordPath, yield* encodeRecord(record));
    }),
  };
  if (mode === "check") {
    const current = yield* operations.fingerprint;
    const status = clientStatus(
      current,
      yield* operations.installedBinary,
      yield* operations.readRecord,
    );
    yield* Console.log(
      yield* encodeOutput({
        status,
        fingerprint: current,
        device,
        next:
          status === "compatible"
            ? "Start Metro with vp run dev:client"
            : `vp run mobile:install ${platform} ${device}`,
      }),
    );
    process.exitCode = status === "compatible" ? 0 : 2;
    return;
  }
  const logs = path.join(cache, "logs");
  yield* fs.makeDirectory(logs, { recursive: true });
  yield* prune(logs, "");
  const stamp = DateTime.formatIso(DateTime.makeUnsafe(started)).replaceAll(":", "-");
  const log = path.join(logs, `${stamp}-${platform}.log`);
  const result = yield* ensureClient(operations).pipe(
    Effect.provideService(BuildLog, environment.EXODUS_NATIVE_CLIENT_VERBOSE === "1" ? null : log),
  );
  const seconds = Math.round(((yield* Clock.currentTimeMillis) - started) / 1000);
  yield* Console.error(
    result.installed
      ? `Installed on ${target.label} in ${seconds}s (${result.source}). Next: start Metro with vp run dev:client.`
      : `${target.label} already has the client for this checkout. Next: start Metro with vp run dev:client.`,
  );
  yield* Console.log(yield* encodeOutput({ ...result, device, seconds }));
});

const main = Command.make(
  "mobile-native-client",
  {
    mode: Argument.Literals("mode", ["check", "ensure"]),
    platform: Argument.Literals("platform", ["ios", "android"]),
    device: Argument.String("device").pipe(Argument.optional),
    session: Flag.String("session").pipe(
      Flag.withDescription(
        "Install into this already-open agent-device session (a device pool, cloud, or remote host) instead of a local device.",
      ),
      Flag.optional,
    ),
    abi: Flag.Literals("abi", ["x86_64", "arm64-v8a"]).pipe(
      Flag.withDescription("Android ABI of the session's device (default x86_64)."),
      Flag.withDefault("x86_64" as const),
    ),
    metro: Flag.String("metro").pipe(
      Flag.withDescription("With --session, open the dev client against this Metro URL."),
      Flag.optional,
    ),
    config: Flag.String("config").pipe(
      Flag.withDescription(
        "With --session, the agent-device config the session was opened with (T3 Code's device_open returns it in targetArgs). Needed for a device pool behind a gateway.",
      ),
      Flag.optional,
    ),
    prepare: Flag.Boolean("prepare").pipe(
      Flag.withDescription(
        "Fetch or build the client for this checkout without a device (Android: for --abi). Run it before leasing a device: a build can outlast the lease.",
      ),
      Flag.withDefault(false),
    ),
    expectFingerprint: Flag.String("expect-fingerprint").pipe(
      Flag.withDescription(
        "With --prepare, fail before building unless the checkout's native fingerprint is this one.",
      ),
      Flag.optional,
    ),
  },
  Effect.fn("nativeClient.main")(function* ({
    mode,
    platform,
    device: requested,
    session,
    abi: sessionAbi,
    metro,
    config,
    prepare,
    expectFingerprint,
  }) {
    const started = yield* Clock.currentTimeMillis;
    if (prepare) {
      if (mode !== "ensure" || Option.isSome(requested) || Option.isSome(session))
        return yield* new NativeClientError({
          message: "--prepare needs no device; use it with ensure and no device id or --session.",
        });
      const environment = yield* HostProcess.Environment;
      const home = environment.HOME ?? environment.USERPROFILE;
      if (!home)
        return yield* new NativeClientError({ message: "HOME or USERPROFILE must be set." });
      const current = yield* fingerprint(platform);
      if (Option.isSome(expectFingerprint) && expectFingerprint.value !== current)
        return yield* new NativeClientError({
          message: `This checkout's ${platform} fingerprint is ${current}, not the expected ${expectFingerprint.value}: the caller has native changes this commit does not.`,
        });
      const artifact = yield* resolveArtifact(
        home,
        platform,
        platform === "android" ? sessionAbi : null,
        current,
      );
      yield* Console.error(
        `Client ready for ${platform} (${artifact.source}); lease a device and install.`,
      );
      return yield* Console.log(
        yield* encodeOutput({ status: "ready", source: artifact.source, fingerprint: current }),
      );
    }
    if (Option.isSome(session)) {
      if (mode !== "ensure" || Option.isSome(requested))
        return yield* new NativeClientError({
          message:
            "--session installs into an agent-device session; use it with ensure and no device id.",
        });
      const environment = yield* HostProcess.Environment;
      const home = environment.HOME ?? environment.USERPROFILE;
      if (!home)
        return yield* new NativeClientError({ message: "HOME or USERPROFILE must be set." });
      return yield* installIntoSession(
        home,
        platform,
        session.value,
        sessionAbi,
        Option.getOrUndefined(metro),
        Option.getOrUndefined(config),
      );
    }
    return yield* runOnDevice(platform, mode, requested, started);
  }),
);

if (import.meta.main) {
  Command.run(main, { version: "0.0.0" }).pipe(
    // Expected failures carry their next step; a stack trace only buries it.
    Effect.catchTags({
      NativeClientError: (error) =>
        Console.error(error.message).pipe(
          Effect.andThen(Effect.sync(() => (process.exitCode = 1))),
        ),
    }),
    Effect.scoped,
    Effect.provide([NodeServices.layer, NodeCrypto.layer]),
    NodeRuntime.runMain,
  );
}

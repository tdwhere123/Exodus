import * as HostProcess from "@exodus/shared/HostProcess";
import { isCommandAvailable, resolveSpawnCommand } from "@exodus/shared/shell";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export type NativePlatform = "ios" | "android";

const isNotLink = Schema.is(Schema.Struct({ code: Schema.Literal("EINVAL") }));

const decodeSimulators = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      devices: Schema.Record(
        Schema.String,
        Schema.Array(
          Schema.Struct({ udid: Schema.String, name: Schema.String, state: Schema.String }),
        ),
      ),
    }),
  ),
);

export class NativeClientError extends Schema.TaggedError<NativeClientError>()(
  "NativeClientError",
  { message: Schema.String },
) {}

export const digest = Effect.fn("nativeClient.digest")(function* (value: string | Uint8Array) {
  const crypto = yield* Digest.Digest;
  const bytes = yield* crypto.digest(
    Digest.sha256,
    typeof value === "string" ? new TextEncoder().encode(value) : value,
  );
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
});

/** Hash fixed-size chunks to bound memory, including resources and symlink targets. */
export const hashBundle = Effect.fn("hashBundle")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const entries: string[] = [];
  const visit = Effect.fn("mobile-native-client.visit")(function* (
    relative: string,
  ): Effect.fn.Return<void, FileSystemError, FileSystem.FileSystem | Digest.Digest> {
    const names = (yield* fs.readDirectory(path.join(root, relative))).sort((a, b) =>
      a.localeCompare(b, "en"),
    );
    for (const name of names) {
      const key = path.join(relative, name);
      const absolute = path.join(root, key);
      // FileSystem.stat follows links; readLink distinguishes them without following a cycle.
      const link = yield* fs.readLink(absolute).pipe(
        Effect.catchIf(
          (error) => isNotLink(error.reason.cause),
          () => Effect.succeed(null),
        ),
      );
      if (link !== null) {
        entries.push(`link:${key}:${link}`);
        continue;
      }
      const info = yield* fs.stat(absolute);
      if (info.type === "Directory") {
        entries.push(`directory:${key}`);
        yield* visit(key);
      } else {
        const chunks = yield* fs.stream(absolute, { chunkSize: 65536 }).pipe(
          Stream.mapEffect((chunk) => digest(chunk)),
          Stream.runCollect,
        );
        entries.push(`file:${key}:${yield* digest(chunks.join("\n"))}`);
      }
    }
  });
  yield* visit("");
  return yield* digest(entries.map((entry) => `${entry.length}:${entry}`).join(""));
});

type FileSystemError = import("effect/PlatformError").PlatformError;

export const bundleId = "com.exodus.exodus.dev";

export const roots = Effect.gen(function* () {
  const path = yield* Path.Path;
  const repo = yield* path.fromFileUrl(new URL("../../", import.meta.url));
  return { repo, mobile: path.join(repo, "apps/mobile") };
});

const collect = <E>(stream: Stream.Stream<Uint8Array, E>) =>
  stream.pipe(
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (a, b) => a + b,
    ),
  );

/** Gradle needs the SDK location; fall back to Android Studio's default install like the device host does. */
export const androidSdk = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const environment = yield* HostProcess.Environment;
  const home = environment.HOME ?? environment.USERPROFILE ?? "";
  const candidates = [
    environment.ANDROID_HOME?.trim(),
    environment.ANDROID_SDK_ROOT?.trim(),
    path.join(home, "Library", "Android", "sdk"),
    path.join(home, "Android", "Sdk"),
    path.join(environment.LOCALAPPDATA ?? path.join(home, "AppData", "Local"), "Android", "Sdk"),
  ];
  for (const sdk of candidates) {
    if (!sdk) continue;
    const platformTools = path.join(sdk, "platform-tools");
    if (yield* fs.exists(platformTools).pipe(Effect.orElseSucceed(() => false))) return sdk;
  }
  return undefined;
});

export const resolveAdb = Effect.gen(function* () {
  if (yield* isCommandAvailable("adb")) return "adb";
  const path = yield* Path.Path;
  const executable = (yield* HostProcess.Platform) === "win32" ? "adb.exe" : "adb";
  const sdk = yield* androidSdk;
  if (sdk) {
    const candidate = path.join(sdk, "platform-tools", executable);
    if (yield* isCommandAvailable(candidate)) return candidate;
  }
  return yield* new NativeClientError({
    message:
      "adb was not found on PATH, in ANDROID_HOME/ANDROID_SDK_ROOT, or in Android Studio's default SDK location. Install Android SDK platform-tools.",
  });
});

/** Build tool output goes to this file instead of the caller's terminal; null streams it. */
export const BuildLog = Context.Reference<string | null>("nativeClient/BuildLog", {
  defaultValue: () => null,
});

export const command = Effect.fn("nativeClient.command")(function* (
  program: string,
  args: string[],
  inherit = false,
  cwd?: string,
  withoutEnvironment: ReadonlyArray<string> = [],
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const environment = Object.fromEntries(
    Object.entries(yield* HostProcess.Environment).filter(
      ([name]) => !withoutEnvironment.includes(name),
    ),
  );
  const log = inherit ? yield* BuildLog : null;
  const spawn = yield* resolveSpawnCommand(program === "adb" ? yield* resolveAdb : program, args);
  const sdk = yield* androidSdk;
  const child = yield* spawner.spawn(
    ChildProcess.make(spawn.command, spawn.args, {
      shell: spawn.shell,
      cwd: cwd ?? (yield* roots).mobile,
      env: {
        ...environment,
        ...(sdk ? { ANDROID_HOME: sdk } : {}),
        APP_VARIANT: "development",
        MOBILE_VERSION_POLICY: "appVersion",
        EXODUS_IOS_PERSONAL_TEAM: "0",
        CI: "1",
        EXPO_NO_GIT_STATUS: "1",
        // macOS tar otherwise adds AppleDouble entries that change the extracted bundle.
        COPYFILE_DISABLE: "1",
      },
      stdin: "ignore",
      stdout: inherit && !log ? "inherit" : "pipe",
      stderr: inherit && !log ? "inherit" : "pipe",
    }),
  );
  if (log) {
    const fs = yield* FileSystem.FileSystem;
    const append = <E>(stream: Stream.Stream<Uint8Array, E>) =>
      stream.pipe(Stream.run(fs.sink(log, { flag: "a" })));
    const [, , code] = yield* Effect.all(
      [append(child.stdout), append(child.stderr), child.exitCode],
      { concurrency: "unbounded" },
    );
    if (code === 0) return "";
    const tail = (yield* fs.readFileString(log)).trimEnd().split("\n").slice(-40).join("\n");
    return yield* new NativeClientError({
      message: `${program} ${args[0]} failed (${code}). Last lines:\n${tail}\nFull log: ${log}`,
    });
  }
  const [stdout, stderr, code] = yield* Effect.all(
    [collect(child.stdout), collect(child.stderr), child.exitCode],
    { concurrency: "unbounded" },
  );
  if (code !== 0)
    return yield* new NativeClientError({
      message: `${program} ${args[0]} failed (${code}): ${stderr || "see build output"}`,
    });
  return stdout.trim();
}, Effect.scoped);

export const fingerprint = Effect.fn("nativeClient.fingerprint")(function* (
  platform: NativePlatform,
) {
  const output = yield* command(yield* HostProcess.ExecutablePath, [
    "--eval",
    // Same hash on every machine: generated native projects and config extra stay out so Mac and Linux share builds.
    `const f = require('expo/fingerprint'); f.createFingerprintAsync(process.cwd(), { platforms: [process.argv[1]], silent: true, ignorePaths: ['android/**', 'ios/**'], sourceSkips: f.DEFAULT_SOURCE_SKIPS | f.SourceSkips.ExpoConfigExtraSection }).then(fp => console.log('T3_NATIVE_FINGERPRINT=' + fp.hash)).catch(e => { console.error(e); process.exitCode = 1; });`,
    platform,
  ]);
  const hash = output
    .split("\n")
    .find((line) => line.startsWith("T3_NATIVE_FINGERPRINT="))
    ?.split("=")[1];
  if (!hash || !/^[a-f0-9]{40,64}$/.test(hash))
    return yield* new NativeClientError({ message: "Expo did not return a native fingerprint." });
  return hash;
});

const runtimeName = (runtime: string) =>
  runtime
    .replace(/^com\.apple\.CoreSimulator\.SimRuntime\./, "")
    .replace(/-(\d+)-(\d+)$/, " $1.$2");

/** Validate the named device, or pick the only booted one; otherwise list exact commands to choose from. */
export const resolveDevice = Effect.fn("nativeClient.resolveDevice")(function* (
  platform: NativePlatform,
  requested: string | undefined,
) {
  const choose = (candidates: ReadonlyArray<{ id: string; label: string }>, problem: string) =>
    new NativeClientError({
      message: [
        problem,
        ...candidates.map(
          ({ id, label }) => `  vp run mobile:install ${platform} ${id}   # ${label}`,
        ),
      ].join("\n"),
    });
  if (platform === "ios") {
    if ((yield* HostProcess.Platform) !== "darwin")
      return yield* new NativeClientError({
        message: "Run iOS installs on the Mac that hosts the simulator.",
      });
    // The shared iOS client is an arm64 simulator build; Intel simulators cannot run it.
    if ((yield* HostProcess.Architecture) !== "arm64")
      return yield* new NativeClientError({
        message: "mobile:install needs an Apple silicon Mac. Use vp run ios:dev on Intel Macs.",
      });
    const listing = yield* decodeSimulators(
      yield* command("xcrun", ["simctl", "list", "devices", "available", "--json"]),
    );
    const simulators = Object.entries(listing.devices).flatMap(([runtime, devices]) =>
      devices.map((device) => ({ ...device, label: `${device.name} (${runtimeName(runtime)})` })),
    );
    const booted = simulators
      .filter((simulator) => simulator.state === "Booted")
      .map(({ udid, label }) => ({ id: udid, label }));
    if (requested === undefined) {
      if (booted.length === 1) return booted[0]!;
      return yield* booted.length === 0
        ? new NativeClientError({
            message:
              "No iOS simulator is booted. Open one with device_open, or boot one: xcrun simctl boot <udid>",
          })
        : choose(booted, "Several iOS simulators are booted. Pick one:");
    }
    const simulator = simulators.find((entry) => entry.udid === requested);
    if (!simulator)
      return yield* choose(booted, `No available iOS simulator with UDID ${requested}. Booted:`);
    if (simulator.state !== "Booted")
      return yield* new NativeClientError({
        message: `Boot the selected simulator first: xcrun simctl boot ${requested}`,
      });
    return { id: simulator.udid, label: simulator.label };
  }
  const attached = (yield* command("adb", ["devices", "-l"]))
    .split("\n")
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length >= 2)
    .map(([id, state, ...details]) => ({
      id: id!,
      state: state!,
      label: details.find((detail) => detail.startsWith("model:"))?.slice(6) ?? id!,
    }));
  const ready = attached.filter((device) => device.state === "device");
  const device =
    requested === undefined ? ready : attached.filter((entry) => entry.id === requested);
  if (requested === undefined && ready.length !== 1)
    return yield* ready.length === 0
      ? new NativeClientError({
          message:
            "No Android emulator or phone is connected. Open one with device_open, or start an emulator.",
        })
      : choose(ready, "Several Android devices are connected. Pick one:");
  const selected = device[0];
  if (!selected)
    return yield* choose(ready, `Android device ${requested} is not connected. Ready:`);
  if (selected.state === "unauthorized")
    return yield* new NativeClientError({
      message: `Unlock ${selected.label} and accept the USB debugging prompt, then run this again.`,
    });
  if (selected.state !== "device")
    return yield* new NativeClientError({
      message: `Android device ${selected.id} is ${selected.state}, not ready.`,
    });
  const avd = selected.id.startsWith("emulator-")
    ? yield* command("adb", ["-s", selected.id, "emu", "avd", "name"]).pipe(
        Effect.map((output) => output.split("\n")[0]?.trim()),
        Effect.orElseSucceed(() => undefined),
      )
    : undefined;
  return { id: selected.id, label: avd || selected.label };
});

export const installedBinary = Effect.fn("installedBinary")(function* (
  platform: NativePlatform,
  device: string,
  run: typeof command = command,
) {
  if (platform === "ios") {
    const apps = yield* run("xcrun", ["simctl", "listapps", device]);
    if (!apps.includes(`"${bundleId}"`)) return null;
    return yield* hashBundle(
      yield* run("xcrun", ["simctl", "get_app_container", device, bundleId, "app"]),
    );
  }
  const installed = yield* run("adb", ["-s", device, "shell", "pm", "list", "packages", bundleId]);
  if (!installed.split("\n").some((line) => line.trim() === `package:${bundleId}`)) return null;
  const packages = yield* run("adb", ["-s", device, "shell", "pm", "path", bundleId]);
  const apks = packages
    .split("\n")
    .filter((line) => line.startsWith("package:"))
    .map((line) => line.slice(8).trim())
    .sort();
  if (apks.length === 0) return null;
  const hashes = yield* Effect.forEach(apks, (apk) =>
    Effect.gen(function* () {
      if (!/^\/[\w/+=.~-]+\.apk$/.test(apk))
        return yield* new NativeClientError({ message: "Unexpected installed APK path." });
      const hash = (yield* run("adb", ["-s", device, "shell", "sha256sum", apk])).split(/\s/)[0];
      if (!hash || !/^[a-f0-9]{64}$/.test(hash))
        return yield* new NativeClientError({ message: "Could not hash installed APK." });
      return hash;
    }),
  );
  return yield* digest(hashes.sort().join("\n"));
});

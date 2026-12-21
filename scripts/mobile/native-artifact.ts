import * as HostProcess from "@exodus/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import {
  command,
  NativeClientError,
  type NativePlatform,
  roots,
  fingerprint,
  BuildLog,
} from "./native-device.ts";

export type ArtifactSource = "local" | "remote" | "build";

/** Preserve input-invalidated Gradle/.cxx caches; exclude app/build because its tasks omit inputs. Ignore cache failures. */
export const prebuildAndroid = Effect.fn("nativeClient.prebuildAndroid")(function* <E, R>(
  mobile: string,
  prebuild: Effect.Effect<void, E, R>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const android = path.join(mobile, "android");
  // Sibling renames stay on one filesystem; interrupted runs leave this gitignored cache for next-run cleanup.
  const saved = path.join(mobile, ".android-cache");
  const caches = [".gradle", "app/.cxx"];
  const clear = fs.remove(saved, { recursive: true, force: true }).pipe(Effect.ignore);
  const move = (from: string, to: string) =>
    Effect.forEach(
      caches,
      (cache) =>
        Effect.gen(function* () {
          const source = path.join(from, cache);
          const target = path.join(to, cache);
          if (!(yield* fs.exists(source)) || (yield* fs.exists(target))) return;
          yield* fs.makeDirectory(path.dirname(target), { recursive: true });
          yield* fs.rename(source, target);
        }).pipe(Effect.ignore),
      { discard: true },
    );
  yield* Effect.acquireUseRelease(
    clear.pipe(Effect.andThen(move(android, saved))),
    () => prebuild,
    () => move(saved, android).pipe(Effect.andThen(clear)),
  );
});

const artifactNames = { ios: "T3CodeDev.app", android: "app-debug.apk" } as const;

const decodeEasBuilds = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Array(Schema.Struct({ artifacts: Schema.Struct({ buildUrl: Schema.String }) })),
  ),
);

// Build duration lives beside the artifact so hits can report the time they saved.
const sidecar = (directory: string) => `${directory}.json`;

const decodeSidecar = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ buildMs: Schema.Number })),
);

const readBuildMs = (directory: string) =>
  FileSystem.FileSystem.pipe(
    Effect.flatMap((fs) => fs.readFileString(sidecar(directory))),
    Effect.flatMap(decodeSidecar),
    Effect.map(({ buildMs }) => buildMs),
    Effect.orElseSucceed(() => 0),
  );

const writeBuildMs = (directory: string, buildMs: number) =>
  FileSystem.FileSystem.pipe(
    Effect.flatMap((fs) => fs.writeFileString(sidecar(directory), JSON.stringify({ buildMs }))),
    Effect.ignore,
  );

const publish = Effect.fn("nativeClient.publish")(function* (staging: string, target: string) {
  const fs = yield* FileSystem.FileSystem;
  // A concurrent ensure may have published the same fingerprint first; either copy is valid.
  if (yield* fs.exists(target)) return;
  yield* fs.rename(staging, target);
});

const easCli = "eas-cli@25.3.0";

/** Xcode builds iOS locally; without it (Linux, or a Mac with no Xcode) EAS builds in the cloud. */
const hasXcode = Effect.gen(function* () {
  if ((yield* HostProcess.Platform) !== "darwin") return false;
  return yield* command("xcrun", ["--find", "xcodebuild"]).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
});

/** Without Xcode, EAS builds the same simulator client from this checkout. */
const buildIosOnEas = Effect.fn("nativeClient.buildIosOnEas")(function* (staging: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // Fail before any work when neither builder is available.
  yield* command("npx", ["-y", easCli, "whoami"]).pipe(
    Effect.mapError(
      () =>
        new NativeClientError({
          message:
            "iOS builds need Xcode on macOS, or an EAS login (`npx eas-cli login`, or EXPO_TOKEN) to build in the cloud.",
        }),
    ),
  );
  yield* Console.error("No Xcode here; building the iOS simulator client on EAS (10-30 min).");
  const [build] = yield* decodeEasBuilds(
    yield* command("npx", [
      "-y",
      easCli,
      "build",
      "--platform",
      "ios",
      "--profile",
      "development-simulator",
      "--non-interactive",
      "--wait",
      "--json",
    ]),
  );
  if (!build) return yield* new NativeClientError({ message: "EAS returned no build." });
  const archive = path.join(staging, "eas-build.tar.gz");
  yield* command("curl", ["-fsSL", "--retry", "3", "-o", archive, build.artifacts.buildUrl]);
  yield* command("tar", ["-xzf", archive, "-C", staging]);
  yield* fs.remove(archive);
  const app = (yield* fs.readDirectory(staging)).find((name) => name.endsWith(".app"));
  if (!app) return yield* new NativeClientError({ message: "The EAS build archive has no .app." });
  if (app !== artifactNames.ios)
    yield* fs.rename(path.join(staging, app), path.join(staging, artifactNames.ios));
});

const build = Effect.fn("nativeClient.build")(function* (
  platform: NativePlatform,
  abi: string | null,
  target: string,
  expected: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { repo, mobile } = yield* roots;
  const tracked = yield* command("git", ["ls-files", `apps/mobile/${platform}`], false, repo);
  if (tracked)
    return yield* new NativeClientError({
      message: "Native directory contains tracked files; clean prebuild would overwrite them.",
    });
  const prebuild = command(
    "vp",
    ["exec", "expo", "prebuild", "--clean", "--platform", platform, "--no-install"],
    true,
  ).pipe(Effect.asVoid);
  const onEas = platform === "ios" && !(yield* hasXcode);
  if (platform === "android") yield* prebuildAndroid(mobile, prebuild);
  else if (!onEas) yield* prebuild;
  const staging = yield* fs.makeTempDirectory({
    directory: path.dirname(target),
    prefix: ".build-",
  });
  yield* Effect.gen(function* () {
    if (onEas) {
      yield* buildIosOnEas(staging);
    } else if (platform === "ios") {
      const output = yield* fs.makeTempDirectoryScoped({ prefix: "t3-native-client-" });
      yield* command("pod", ["install"], true, path.join(mobile, "ios"));
      // One device-independent arm64 simulator build installs on every iPhone and iPad simulator.
      yield* command(
        "xcrun",
        [
          "xcodebuild",
          "-workspace",
          path.join(mobile, "ios/T3CodeDev.xcworkspace"),
          "-scheme",
          "T3CodeDev",
          "-configuration",
          "Debug",
          "-destination",
          "generic/platform=iOS Simulator",
          "-derivedDataPath",
          output,
          "ARCHS=arm64",
          "ONLY_ACTIVE_ARCH=NO",
          "build",
        ],
        true,
      );
      yield* command("ditto", [
        path.join(output, "Build/Products/Debug-iphonesimulator", artifactNames.ios),
        path.join(staging, artifactNames.ios),
      ]);
    } else {
      const android = path.join(mobile, "android");
      yield* command(
        path.join(android, (yield* HostProcess.Platform) === "win32" ? "gradlew.bat" : "gradlew"),
        ["app:assembleDebug", `-PreactNativeArchitectures=${abi}`],
        true,
        android,
      );
      yield* fs.copyFile(
        path.join(android, "app/build/outputs/apk/debug", artifactNames.android),
        path.join(staging, artifactNames.android),
      );
    }
    // Native edits during the build would publish this binary under a fingerprint it doesn't match.
    if ((yield* fingerprint(platform)) !== expected)
      return yield* new NativeClientError({
        message: "Native inputs changed during the build, so it was discarded. Run this again.",
      });
    yield* publish(staging, target);
  }).pipe(
    Effect.scoped,
    Effect.ensuring(fs.remove(staging, { recursive: true, force: true }).pipe(Effect.ignore)),
  );
});

/** Keep the newest few fingerprints per platform; each artifact is a few hundred megabytes. */
export const prune = Effect.fn("nativeClient.prune")(
  function* (parent: string, keep: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const entries = yield* Effect.forEach(
      (yield* fs.readDirectory(parent)).filter(
        (name) => !name.startsWith(".") && !name.endsWith(".json"),
      ),
      (name) =>
        fs.stat(path.join(parent, name)).pipe(
          Effect.map((info) => ({
            name,
            modified: Option.getOrUndefined(info.mtime)?.getTime() ?? 0,
          })),
        ),
    );
    const stale = entries
      .filter(({ name }) => name !== keep)
      .sort((a, b) => b.modified - a.modified)
      .slice(2);
    yield* Effect.forEach(
      stale,
      ({ name }) =>
        fs
          .remove(path.join(parent, name), { recursive: true, force: true })
          .pipe(Effect.andThen(fs.remove(sidecar(path.join(parent, name)), { force: true }))),
      { discard: true },
    );
  },
  (effect) => Effect.ignore(effect),
);

/** Local artifact, then a build here. */
export const resolveArtifact = Effect.fn("nativeClient.resolveArtifact")(function* (
  home: string,
  platform: NativePlatform,
  abi: string | null,
  fingerprint: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const key = `${platform}/${abi ? `development-${abi}` : "development"}/${fingerprint}`;
  const directory = path.join(home, ".cache/exodus/native-clients/artifacts", key);
  const artifact = { directory, file: path.join(directory, artifactNames[platform]) };
  if (yield* fs.exists(artifact.file)) {
    yield* Console.error(`Using cached client ${key}.`);
    // Pruning keeps the most recently used, so a client another checkout is installing stays.
    const now = yield* Clock.currentTimeMillis;
    yield* fs.utimes(directory, now / 1000, now / 1000).pipe(Effect.ignore);
    return { ...artifact, source: "local" as const, buildMs: yield* readBuildMs(directory) };
  }
  yield* fs.makeDirectory(path.dirname(directory), { recursive: true });
  const log = yield* BuildLog;
  yield* Console.error(
    `No cached client for ${key}. Building it here once (5-15 min)${log ? `. Log: ${log}` : ""}`,
  );
  const started = yield* Clock.currentTimeMillis;
  yield* build(platform, abi, directory, fingerprint);
  yield* writeBuildMs(directory, (yield* Clock.currentTimeMillis) - started);
  yield* prune(path.dirname(directory), fingerprint);
  return { ...artifact, source: "build" as const, buildMs: 0 };
});

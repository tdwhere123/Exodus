import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

import {
  clearStaleGpuCaches,
  clearStaleGpuCachesSync,
  resolveUserDataPath,
} from "./DesktopUserData.ts";

it.effect("uses an Exodus userData directory and does not copy T3 Chromium state", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-profile-" });
    const source = path.join(directory, "t3code");
    const destination = path.join(directory, "exodus-release");
    const preview = path.join(directory, "exodus");
    yield* fs.makeDirectory(preview);
    yield* fs.writeFileString(path.join(preview, "Local State"), "previous preview profile");
    const state = '{"os_crypt":{"encrypted_key":"test-encrypted-key"}}';
    yield* fs.makeDirectory(path.join(source, "IndexedDB"), { recursive: true });
    yield* fs.writeFileString(path.join(source, "Local State"), state);
    yield* fs.writeFileString(path.join(source, "IndexedDB", "LOCK"), "T3 owns this database");
    const resolved = yield* resolveUserDataPath({
      appDataDirectory: directory,
      isDevelopment: false,
      platform: "win32",
    });
    assert.equal(resolved, destination);
    assert.equal(
      yield* fs.readFileString(path.join(preview, "Local State")),
      "previous preview profile",
    );
    assert.isFalse(yield* fs.exists(path.join(destination, "Local State")));
    assert.isFalse(yield* fs.exists(path.join(destination, "IndexedDB")));
    assert.equal(yield* fs.readFileString(path.join(source, "Local State")), state);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const gpuCacheDirectories = [
  "GPUCache",
  "GrShaderCache",
  "ShaderCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "GPUPersistentCache",
];

it.effect.each([
  { profile: "written by Electron 44.10.0", marker: "44.10.0" },
  { profile: "with no recorded Electron version", marker: undefined },
])("clears GPU caches $profile once when Electron 44.10.1 starts", ({ marker }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const userDataPath = yield* fs.makeTempDirectoryScoped({ prefix: "t3-v2-gpu-cache-" });
    for (const name of gpuCacheDirectories) {
      yield* fs.makeDirectory(path.join(userDataPath, name), { recursive: true });
      yield* fs.writeFileString(path.join(userDataPath, name, "data_0"), "44.10.0 shaders");
    }
    yield* fs.makeDirectory(path.join(userDataPath, "Local Storage"), { recursive: true });
    yield* fs.writeFileString(path.join(userDataPath, "Local Storage", "LOCK"), "profile");
    yield* fs.writeFileString(path.join(userDataPath, "Local State"), "profile");
    if (marker !== undefined) {
      yield* fs.writeFileString(path.join(userDataPath, "gpu-cache-electron-version"), marker);
    }

    yield* clearStaleGpuCaches({ userDataPath, electronVersion: "44.10.1" });

    const survivingCaches: Array<string> = [];
    for (const name of gpuCacheDirectories) {
      if (yield* fs.exists(path.join(userDataPath, name))) survivingCaches.push(name);
    }
    assert.deepStrictEqual(survivingCaches, []);
    assert.equal(
      yield* fs.readFileString(path.join(userDataPath, "Local Storage", "LOCK")),
      "profile",
    );
    assert.equal(yield* fs.readFileString(path.join(userDataPath, "Local State")), "profile");

    yield* fs.makeDirectory(path.join(userDataPath, "GPUCache"));
    yield* fs.writeFileString(path.join(userDataPath, "GPUCache", "data_0"), "44.10.1 shaders");
    yield* clearStaleGpuCaches({ userDataPath, electronVersion: "44.10.1" });
    assert.equal(
      yield* fs.readFileString(path.join(userDataPath, "GPUCache", "data_0")),
      "44.10.1 shaders",
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps GPU caches built on the first launch of a fresh install", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const appData = yield* fs.makeTempDirectoryScoped({ prefix: "t3-v2-fresh-" });
    const userDataPath = path.join(appData, "exodus");

    yield* clearStaleGpuCaches({ userDataPath, electronVersion: "44.10.1" });
    yield* fs.makeDirectory(path.join(userDataPath, "GPUCache"));
    yield* fs.writeFileString(path.join(userDataPath, "GPUCache", "data_0"), "44.10.1 shaders");
    yield* clearStaleGpuCaches({ userDataPath, electronVersion: "44.10.1" });

    assert.equal(
      yield* fs.readFileString(path.join(userDataPath, "GPUCache", "data_0")),
      "44.10.1 shaders",
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("retries on the next launch when a GPU cache cannot be removed", () =>
  Effect.gen(function* () {
    const writes: Array<string> = [];
    const fileSystem = FileSystem.makeNoop({
      remove: (path) =>
        Effect.fail(
          PlatformError.systemError({
            _tag: "PermissionDenied",
            module: "FileSystem",
            method: "remove",
            pathOrDescriptor: path,
          }),
        ),
      writeFileString: (path) =>
        Effect.sync(() => {
          writes.push(path);
        }),
    });

    yield* clearStaleGpuCaches({ userDataPath: "/profile", electronVersion: "44.10.1" }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
    );

    assert.deepStrictEqual(writes, []);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("prepares a fresh profile for sync GPU cache clearing", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const userDataPath = yield* fs.makeTempDirectoryScoped({ prefix: "t3-v2-gpu-sync-" });
    yield* fs.makeDirectory(path.join(userDataPath, "GPUCache"), { recursive: true });
    yield* fs.writeFileString(path.join(userDataPath, "GPUCache", "data_0"), "stale shaders");

    yield* clearStaleGpuCachesSync({ userDataPath, electronVersion: "44.10.1" }).pipe(
      Effect.provideService(Path.Path, path),
    );

    assert.isFalse(yield* fs.exists(path.join(userDataPath, "GPUCache")));
    assert.equal(
      yield* fs.readFileString(path.join(userDataPath, "gpu-cache-electron-version")),
      "44.10.1",
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "isolates Electron userData inside custom baseDir without touching appDataDirectory",
  () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const appDataDirectory = "/Users/alice/.config";
      const homeDirectory = "/Users/alice";
      const isolatedHome = "/tmp/exodus-fix-e-home";

      const devResolved = yield* resolveUserDataPath({
        appDataDirectory,
        isDevelopment: true,
        platform: "linux",
        homeDirectory,
        baseDir: isolatedHome,
      });
      assert.equal(devResolved, path.join(isolatedHome, "electron-userdata"));

      const releaseResolved = yield* resolveUserDataPath({
        appDataDirectory,
        isDevelopment: false,
        platform: "linux",
        homeDirectory,
        baseDir: isolatedHome,
      });
      assert.equal(releaseResolved, path.join(isolatedHome, "electron-userdata"));

      // Default release home must keep standard appDataDirectory paths unchanged.
      const defaultReleaseBaseDir = path.join(homeDirectory, ".exodus-release");
      assert.equal(
        yield* resolveUserDataPath({
          appDataDirectory,
          isDevelopment: false,
          platform: "linux",
          homeDirectory,
          baseDir: defaultReleaseBaseDir,
        }),
        path.join(appDataDirectory, "exodus-release"),
      );
      assert.equal(
        yield* resolveUserDataPath({
          appDataDirectory,
          isDevelopment: true,
          platform: "linux",
          homeDirectory,
          baseDir: defaultReleaseBaseDir,
        }),
        path.join(appDataDirectory, "exodus-dev"),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);

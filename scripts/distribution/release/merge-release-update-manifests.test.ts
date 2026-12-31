// @effect-diagnostics nodeBuiltinImport:off - Exact synthetic installer bytes for the release manifest boundary.
import * as NodeCrypto from "node:crypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { mergeReleaseUpdateManifestFiles } from "./merge-release-update-manifests.ts";

const manifest = (fileName: string) => `version: 1.2.3
files:
  - url: ${fileName}
    sha512: ${NodeCrypto.createHash("sha512").update("fixture").digest("base64")}
    size: 7
releaseDate: '2026-10-22T00:00:00.000Z'
`;

it.layer(NodeServices.layer)("merge release update manifests", (it) => {
  it.effect.each([
    { name: "a missing Linux arm64 feed", missing: "latest-linux-arm64.yml", bad: undefined },
    { name: "an absent AppImage", missing: "Exodus-arm64.AppImage", bad: undefined },
    { name: "an architecture mismatch", missing: undefined, bad: "arch" },
    { name: "a release version mismatch", missing: undefined, bad: "version" },
    { name: "a missing native feed", missing: "latest-native-win-arm64.yml", bad: undefined },
    { name: "legacy feed pointing to native", missing: undefined, bad: "legacy-cross" },
    { name: "native feed pointing to WSL2", missing: undefined, bad: "native-cross" },
    { name: "incorrect native installer digest", missing: undefined, bad: "digest" },
    { name: "incorrect WSL2 installer size", missing: undefined, bad: "size" },
    { name: "a different requested release version", missing: undefined, bad: "requested-version" },
  ])("rejects $name before merging any feed", ({ missing, bad }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const fixtures = [
        ["latest-mac.yml", "Exodus-1.2.3-arm64.zip"],
        ["latest-mac-x64.yml", "Exodus-1.2.3-x64.zip"],
        ["latest-win-arm64.yml", "Exodus-1.2.3-wsl2-arm64.exe"],
        ["latest-win-x64.yml", "Exodus-1.2.3-wsl2-x64.exe"],
        ["latest-native-win-arm64.yml", "Exodus-1.2.3-arm64.exe"],
        ["latest-native-win-x64.yml", "Exodus-1.2.3-x64.exe"],
        ["latest-linux.yml", "Exodus-x86_64.AppImage"],
        ["latest-linux-arm64.yml", "Exodus-arm64.AppImage"],
      ] as const;
      for (const [name, artifact] of fixtures) {
        let contents = manifest(artifact);
        if (name === "latest-linux-arm64.yml" && bad === "arch")
          contents = manifest("Exodus-x86_64.AppImage");
        if (name === "latest-linux-arm64.yml" && bad === "version")
          contents = contents.replace("version: 1.2.3", "version: 1.2.4");
        if (name === "latest-win-arm64.yml" && bad === "legacy-cross")
          contents = manifest("Exodus-1.2.3-arm64.exe");
        if (name === "latest-native-win-arm64.yml" && bad === "native-cross")
          contents = manifest("Exodus-1.2.3-wsl2-arm64.exe");
        if (name === "latest-native-win-arm64.yml" && bad === "digest")
          contents = contents.replace(/sha512: .+/, "sha512: broken");
        if (name === "latest-win-x64.yml" && bad === "size")
          contents = contents.replace("size: 7", "size: 8");
        if (name !== missing) yield* fs.writeFileString(path.join(root, name), contents);
        if (artifact !== missing) yield* fs.writeFileString(path.join(root, artifact), "fixture");
      }
      assert.equal(
        (yield* mergeReleaseUpdateManifestFiles(
          root,
          bad === "requested-version" ? "1.2.4" : "1.2.3",
        ).pipe(Effect.exit))._tag,
        "Failure",
      );
      assert.isTrue(yield* fs.exists(path.join(root, "latest-mac-x64.yml")));
      assert.isFalse(yield* fs.exists(path.join(root, "latest.yml")));
      assert.isFalse(yield* fs.exists(path.join(root, "latest-native.yml")));
    }),
  );
  it.effect("merges complete macOS and Windows architecture pairs", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const releaseAssetsDir = yield* fs.makeTempDirectoryScoped({
        prefix: "merge-release-update-manifests-",
      });
      const fixtures = {
        "latest-mac.yml": manifest("T3-Code-1.2.3-arm64.zip"),
        "latest-mac-x64.yml": manifest("T3-Code-1.2.3-x64.zip"),
        "latest-win-arm64.yml": manifest("Exodus-1.2.3-wsl2-arm64.exe"),
        "latest-win-x64.yml": manifest("Exodus-1.2.3-wsl2-x64.exe"),
        "latest-native-win-arm64.yml": manifest("Exodus-1.2.3-arm64.exe"),
        "latest-native-win-x64.yml": manifest("Exodus-1.2.3-x64.exe"),
        "latest-linux.yml": manifest("Exodus-x86_64.AppImage"),
        "latest-linux-arm64.yml": manifest("Exodus-arm64.AppImage"),
      };
      yield* Effect.forEach(Object.entries(fixtures), ([fileName, contents]) =>
        fs.writeFileString(path.join(releaseAssetsDir, fileName), contents),
      );
      for (const artifact of [
        "T3-Code-1.2.3-arm64.zip",
        "T3-Code-1.2.3-x64.zip",
        "Exodus-1.2.3-wsl2-arm64.exe",
        "Exodus-1.2.3-wsl2-x64.exe",
        "Exodus-1.2.3-arm64.exe",
        "Exodus-1.2.3-x64.exe",
        "Exodus-x86_64.AppImage",
        "Exodus-arm64.AppImage",
      ]) {
        yield* fs.writeFileString(path.join(releaseAssetsDir, artifact), "fixture");
      }

      yield* mergeReleaseUpdateManifestFiles(releaseAssetsDir, "1.2.3");

      const mac = yield* fs.readFileString(path.join(releaseAssetsDir, "latest-mac.yml"));
      const win = yield* fs.readFileString(path.join(releaseAssetsDir, "latest.yml"));
      assert.include(mac, "T3-Code-1.2.3-arm64.zip");
      assert.include(mac, "T3-Code-1.2.3-x64.zip");
      assert.include(win, "Exodus-1.2.3-wsl2-arm64.exe");
      assert.include(win, "Exodus-1.2.3-wsl2-x64.exe");
      assert.notInclude(win, "Exodus-1.2.3-arm64.exe");
      const native = yield* fs.readFileString(path.join(releaseAssetsDir, "latest-native.yml"));
      assert.include(native, "Exodus-1.2.3-arm64.exe");
      assert.include(native, "Exodus-1.2.3-x64.exe");
      assert.notInclude(native, "-wsl2-");
      assert.isFalse(yield* fs.exists(path.join(releaseAssetsDir, "latest-native-win-arm64.yml")));
      assert.isFalse(yield* fs.exists(path.join(releaseAssetsDir, "latest-native-win-x64.yml")));
      assert.isFalse(yield* fs.exists(path.join(releaseAssetsDir, "latest-mac-x64.yml")));
      assert.isFalse(yield* fs.exists(path.join(releaseAssetsDir, "latest-win-arm64.yml")));
      assert.isFalse(yield* fs.exists(path.join(releaseAssetsDir, "latest-win-x64.yml")));
    }),
  );

  it.effect.each([
    {
      platform: "macOS",
      fixtures: ["latest-mac.yml", "latest-win-arm64.yml", "latest-win-x64.yml"],
    },
    {
      platform: "macOS",
      fixtures: ["latest-mac-x64.yml", "latest-win-arm64.yml", "latest-win-x64.yml"],
    },
    {
      platform: "Windows",
      fixtures: ["latest-mac.yml", "latest-mac-x64.yml", "latest-win-arm64.yml"],
    },
    {
      platform: "Windows",
      fixtures: ["latest-mac.yml", "latest-mac-x64.yml", "latest-win-x64.yml"],
    },
  ] as const)("refuses a one-architecture $platform release", ({ platform, fixtures }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const releaseAssetsDir = yield* fs.makeTempDirectoryScoped({
        prefix: "merge-release-update-manifests-incomplete-",
      });
      yield* Effect.forEach(fixtures, (fileName) =>
        fs.writeFileString(path.join(releaseAssetsDir, fileName), manifest(fileName)),
      );

      const exit = yield* mergeReleaseUpdateManifestFiles(releaseAssetsDir).pipe(Effect.exit);

      assert.equal(exit._tag, "Failure");
      assert.include(String(exit), `Incomplete ${platform} updater manifests`);
    }),
  );
});

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import {
  recordReleaseSource,
  resolveReleaseSource,
} from "../../../src/platform/lifecycle/releaseSource.ts";

it.layer(NodeServices.layer)("installed release source", (it) => {
  it.effect("does not reinterpret corrupt installed metadata as an unconfigured source", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(path.join(root, "cli-runtime"));
      yield* fs.writeFileString(path.join(root, "cli-runtime", "release-source"), "partial\n");
      const error = yield* resolveReleaseSource(root).pipe(
        Effect.provideService(HostProcess.Environment, {}),
        Effect.flip,
      );
      assert.equal(error._tag, "InvalidReleaseSource");
      const override = yield* resolveReleaseSource(root).pipe(
        Effect.provideService(HostProcess.Environment, {
          EXODUS_RELEASE_BASE_URL: "http://127.0.0.1:1234/mirror",
        }),
      );
      assert.equal(override.baseUrl, "http://127.0.0.1:1234/mirror");
    }),
  );
  it.effect("retains the installed channel and source and permits explicit overrides", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* recordReleaseSource(root, {
        channel: "preview",
        baseUrl: "https://github.com/tdwhere123/Exodus/releases/download",
        repository: undefined,
      });
      const saved = yield* resolveReleaseSource(root).pipe(
        Effect.provideService(HostProcess.Environment, {}),
      );
      assert.deepEqual(saved, {
        channel: "preview",
        baseUrl: "https://github.com/tdwhere123/Exodus/releases/download",
        repository: "tdwhere123/Exodus",
      });
      const mirror = yield* resolveReleaseSource(root).pipe(
        Effect.provideService(HostProcess.Environment, {
          EXODUS_RELEASE_BASE_URL: "http://127.0.0.1:1234/mirror",
        }),
      );
      assert.equal(mirror.repository, undefined);
      assert.equal(mirror.baseUrl, "http://127.0.0.1:1234/mirror");
      const override = yield* resolveReleaseSource(root).pipe(
        Effect.provideService(HostProcess.Environment, {
          EXODUS_RELEASE_REPOSITORY: "local/releases",
        }),
      );
      assert.equal(override.repository, "local/releases");
    }),
  );
  it.effect("keeps a missing installation source unconfigured", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      assert.deepEqual(
        yield* resolveReleaseSource(root).pipe(Effect.provideService(HostProcess.Environment, {})),
        { baseUrl: undefined, repository: undefined, channel: undefined },
      );
    }),
  );
});

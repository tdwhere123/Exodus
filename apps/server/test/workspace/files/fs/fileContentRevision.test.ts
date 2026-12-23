import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { symlinksSupported } from "@exodus/shared/testing/symlinks";
import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import {
  withFileLock,
  WorkspaceFileConflictError,
} from "../../../../src/workspace/files/fs/fileContentRevision.ts";
import * as KnownWorkspaces from "../../../../src/workspace/files/fs/KnownWorkspaces.ts";
import * as WorkspaceEntries from "../../../../src/workspace/files/fs/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../../../../src/workspace/files/fs/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../../../../src/workspace/files/fs/WorkspacePaths.ts";
import { selfWritesSince } from "../../../../src/workspace/files/leases/selfWriteLog.ts";

const layerTest = WorkspaceFileSystem.layer.pipe(
  Layer.provide(
    Layer.mock(KnownWorkspaces.KnownWorkspaces)({
      assertContains: () => Effect.void,
    }),
  ),
  Layer.provide(WorkspacePaths.layer),
  Layer.provide(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
  Layer.provide(ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "be11-file-cas-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const isWorkspaceFileConflict = Schema.is(WorkspaceFileConflictError);

const run = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.provide(layerTest));

it.effect("returns a digest and rejects a concurrent writer that still holds the old one", () =>
  run(
    Effect.gen(function* () {
      const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "be11-cas-" });
      const started = yield* Clock.currentTimeMillis;
      yield* fs.writeFileString(path.join(cwd, "note.txt"), "one\n");
      const read = yield* files.readFile({ cwd, relativePath: "note.txt" });
      expect(read.digest).toHaveLength(64);
      expect(read.byteSize).toBe(4);

      const [left, right] = yield* Effect.all(
        [
          files
            .writeFile({
              cwd,
              relativePath: "note.txt",
              contents: "left\n",
              expectedDigest: read.digest,
            })
            .pipe(Effect.result),
          files
            .writeFile({
              cwd,
              relativePath: "note.txt",
              contents: "right\n",
              expectedDigest: read.digest,
            })
            .pipe(Effect.result),
        ],
        { concurrency: "unbounded" },
      );
      const results = [left, right];
      const succeeded = results.filter((result) => result._tag === "Success");
      const failed = results.filter((result) => result._tag === "Failure");
      expect(succeeded).toHaveLength(1);
      expect(failed).toHaveLength(1);
      const winner = succeeded[0];
      const loser = failed[0];
      if (winner === undefined || loser === undefined)
        return yield* Effect.die("missing write result");
      const conflict = loser.failure;
      expect(isWorkspaceFileConflict(conflict)).toBe(true);
      if (!isWorkspaceFileConflict(conflict)) return;
      expect(conflict.exists).toBe(true);
      expect(conflict.digest).toBe(winner.success.digest);
      expect(conflict.byteSize).toBe(winner.success.byteSize);

      const forced = yield* files.writeFile({
        cwd,
        relativePath: "note.txt",
        contents: "forced\n",
        expectedDigest: read.digest,
        forceOverwrite: true,
      });
      expect(yield* fs.readFileString(path.join(cwd, "note.txt"))).toBe("forced\n");
      expect(forced.digest).not.toBe(read.digest);
      expect(
        selfWritesSince(started).some(
          (write) => write.origin === "user" && write.relativePath === "note.txt",
        ),
      ).toBe(true);
    }),
  ),
);

it.effect.skipIf(!symlinksSupported)(
  "does not follow a symlink when the expected digest is stale",
  () =>
    run(
      Effect.gen(function* () {
        const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "be11-link-" });
        const outside = yield* fs.makeTempDirectoryScoped({ prefix: "be11-link-out-" });
        yield* fs.writeFileString(path.join(outside, "secret.txt"), "secret\n");
        yield* fs.symlink(path.join(outside, "secret.txt"), path.join(cwd, "secret.txt"));
        const error = yield* files
          .writeFile({
            cwd,
            relativePath: "secret.txt",
            contents: "nope\n",
            expectedDigest: "a".repeat(64),
            forceOverwrite: true,
          })
          .pipe(Effect.flip);
        expect(error).toBeInstanceOf(WorkspaceFileSystem.WorkspaceFilePathEscapeError);
        expect(yield* fs.readFileString(path.join(outside, "secret.txt"))).toBe("secret\n");
      }),
    ),
);

it.effect("creates a missing file once and never overwrites a recreated path", () =>
  run(
    Effect.gen(function* () {
      const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "be11-create-only-" });
      const attempts = yield* Effect.forEach(
        ["first", "second"],
        (contents) =>
          files
            .writeFile({ cwd, relativePath: "note.txt", contents, expectedAbsent: true })
            .pipe(Effect.result),
        { concurrency: "unbounded" },
      );
      expect(attempts.filter((result) => result._tag === "Success")).toHaveLength(1);
      const failure = attempts.find((result) => result._tag === "Failure");
      expect(failure?.failure).toMatchObject({ _tag: "WorkspaceFileConflictError", exists: true });
      const file = path.join(cwd, "note.txt");
      const output = yield* fs.readFileString(file);
      expect(output).toBe(attempts[0]?._tag === "Success" ? "first" : "second");
    }),
  ),
);

it.effect("queues binary replace and create with editor writes, skipping cancelled work", () =>
  run(
    Effect.gen(function* () {
      const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "file-owner-" });
      for (const kind of ["write", "create"] as const) {
        const relativePath = kind + ".txt";
        const absolute = path.join(yield* fs.realPath(cwd), relativePath);
        if (kind === "write") yield* fs.writeFileString(absolute, "original");
        const handle = yield* files.openBoundedBytes({ cwd, relativePath });
        const other = yield* files.openBoundedBytes({ cwd, relativePath: "unrelated.txt" });
        const release = Promise.withResolvers<void>();
        const owner = withFileLock(absolute, () => release.promise);
        try {
          const attempt = yield* Effect.forkChild(handle[kind](Buffer.from("wrong")), {
            startImmediately: true,
          });
          yield* other.write(Buffer.from("independent"));
          const snapshot = yield* fs.exists(absolute);
          expect(snapshot).toBe(kind === "write");
          if (snapshot) expect(yield* fs.readFileString(absolute)).toBe("original");
          yield* Fiber.interrupt(attempt);
          expect((yield* Fiber.await(attempt))._tag).toBe("Failure");
        } finally {
          release.resolve();
        }
        yield* Effect.promise(() => owner);
        yield* Effect.promise(() => withFileLock(absolute, async () => {}));
        expect(yield* fs.exists(absolute)).toBe(kind === "write");
        if (kind === "write") expect(yield* fs.readFileString(absolute)).toBe("original");
        yield* handle[kind](Buffer.from([0xef, 0xbb, 0xbf, 65]));
        yield* files.writeFile({ cwd, relativePath, contents: "B", forceOverwrite: true });
        expect(Array.from(yield* handle.read(10))).toEqual([0xef, 0xbb, 0xbf, 66]);
        yield* handle.write(Buffer.from("C"));
        expect(Array.from(yield* handle.read(10))).toEqual([67]);
      }
    }),
  ),
);

it.effect(
  "rejects writes that omit CAS preconditions and forceOverwrite without modifying disk",
  () =>
    run(
      Effect.gen(function* () {
        const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "be11-cas-required-" });

        // Existing file must not be silently overwritten.
        yield* fs.writeFileString(path.join(cwd, "existing.txt"), "original\n");
        const existingErr = yield* files
          .writeFile({ cwd, relativePath: "existing.txt", contents: "clobbered\n" })
          .pipe(Effect.flip);
        expect(isWorkspaceFileConflict(existingErr)).toBe(true);
        if (isWorkspaceFileConflict(existingErr)) {
          expect(existingErr.exists).toBe(true);
          expect(existingErr.digest).toHaveLength(64);
        }
        expect(yield* fs.readFileString(path.join(cwd, "existing.txt"))).toBe("original\n");

        // Missing file must not be silently created without expectedAbsent or forceOverwrite.
        const missingErr = yield* files
          .writeFile({ cwd, relativePath: "missing.txt", contents: "created\n" })
          .pipe(Effect.flip);
        expect(isWorkspaceFileConflict(missingErr)).toBe(true);
        if (isWorkspaceFileConflict(missingErr)) {
          expect(missingErr.exists).toBe(false);
        }
        expect(yield* fs.exists(path.join(cwd, "missing.txt"))).toBe(false);

        // expectedAbsent: true creates a new file cleanly.
        const created = yield* files.writeFile({
          cwd,
          relativePath: "missing.txt",
          contents: "created\n",
          expectedAbsent: true,
        });
        expect(created.digest).toHaveLength(64);
        expect(yield* fs.readFileString(path.join(cwd, "missing.txt"))).toBe("created\n");

        // Explicit forceOverwrite: true overwrites an existing file cleanly.
        yield* files.writeFile({
          cwd,
          relativePath: "existing.txt",
          contents: "forced\n",
          forceOverwrite: true,
        });
        expect(yield* fs.readFileString(path.join(cwd, "existing.txt"))).toBe("forced\n");
      }),
    ),
);

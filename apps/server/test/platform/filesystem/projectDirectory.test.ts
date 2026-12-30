import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@exodus/shared/HostProcess";
import { symlinksSupported } from "@exodus/shared/testing/symlinks";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { identifyProjectRoot } from "../../../src/platform/filesystem/projectDirectory.ts";

describe("identifyProjectRoot", () => {
  it.effect("identifies directories with spaces and Chinese names and resolves symlinks", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-project-dir-" });
      const unicodeDir = path.join(root, "我的 项目", "中文 目录");
      yield* fs.makeDirectory(unicodeDir, { recursive: true });

      const identified = yield* identifyProjectRoot(unicodeDir, fs);
      expect(identified.realPath).toBe(yield* fs.realPath(unicodeDir));
      expect(BigInt(identified.inode) > 0n).toBe(true);
      expect(BigInt(identified.device) >= 0n).toBe(true);

      if (symlinksSupported) {
        const alias = path.join(root, "项目 别名");
        yield* fs.symlink(unicodeDir, alias);
        const viaAlias = yield* identifyProjectRoot(alias, fs);
        expect(viaAlias).toEqual(identified);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "rejects missing FileSystem, empty, NUL, and network/device paths without probing disk",
    () =>
      Effect.gen(function* () {
        let realPathCalls = 0;
        const mockFs = FileSystem.makeNoop({
          realPath: (target) => {
            realPathCalls += 1;
            return Effect.succeed(target);
          },
        });

        expect(yield* Effect.flip(identifyProjectRoot("/tmp/ok", undefined))).toEqual({
          _tag: "configuration_unavailable",
        });

        for (const badPath of [
          "",
          "   ",
          "/tmp/bad\0dir",
          "\\\\server\\share\\repo",
          "//server/share/repo",
          "\\\\?\\C:\\Users\\Alice\\repo",
          "\\\\.\\pipe\\exodus",
        ]) {
          const err = yield* Effect.flip(identifyProjectRoot(badPath, mockFs));
          expect(err).toEqual({ _tag: "configuration_unavailable" });
        }
        expect(realPathCalls).toBe(0);
      }),
  );

  it.effect("enforces local drive paths on Windows and accepts spaces and Chinese names", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-project-dir-win-" });
      const sampleStat = yield* fs.lstat(root);
      const validDir = "C:\\Users\\Alice\\我的 项目\\笔记 目录";
      const winFs = FileSystem.makeNoop({
        realPath: (target) => Effect.succeed(target),
        lstat: () => Effect.succeed(sampleStat),
      });

      const ok = yield* identifyProjectRoot(validDir, winFs).pipe(
        Effect.provideService(HostProcess.Platform, "win32"),
      );
      expect(ok.realPath).toBe(validDir);

      for (const badWinPath of [
        "\\Users\\Alice\\repo",
        "C:repo",
        "C:",
        "C:\\Work\\CON.txt",
        "C:\\Work\\report.txt:stream",
        "\\\\server\\share\\repo",
      ]) {
        const err = yield* Effect.flip(
          identifyProjectRoot(badWinPath, winFs).pipe(
            Effect.provideService(HostProcess.Platform, "win32"),
          ),
        );
        expect(err).toEqual({ _tag: "configuration_unavailable" });
      }

      // Reject a local junction or symlink whose resolved target escapes to a UNC share.
      const escapingFs = FileSystem.makeNoop({
        realPath: () => Effect.succeed("\\\\server\\share\\secret"),
        lstat: () => Effect.succeed(sampleStat),
      });
      const escaped = yield* Effect.flip(
        identifyProjectRoot(validDir, escapingFs).pipe(
          Effect.provideService(HostProcess.Platform, "win32"),
        ),
      );
      expect(escaped).toEqual({ _tag: "configuration_unavailable" });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("rejects non-directories, unresolved links, and objects without safe identity", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-project-dir-obj-" });
      const filePath = path.join(root, "plain.txt");
      yield* fs.writeFileString(filePath, "content");
      const dirStat = yield* fs.lstat(root);

      expect(yield* Effect.flip(identifyProjectRoot(filePath, fs))).toEqual({
        _tag: "configuration_unavailable",
      });

      const unsafeStats: ReadonlyArray<FileSystem.File.Info> = [
        { ...dirStat, type: "SymbolicLink" },
        { ...dirStat, type: "FIFO" },
        { ...dirStat, type: "Socket" },
        { ...dirStat, type: "CharacterDevice" },
        { ...dirStat, type: "Unknown" },
        { ...dirStat, ino: Option.none() },
        { ...dirStat, ino: Option.some(0n) },
        { ...dirStat, ino: Option.some(-1n) },
        { ...dirStat, dev: -1n },
      ];

      for (const badStat of unsafeStats) {
        const mockFs = FileSystem.makeNoop({
          realPath: () => Effect.succeed(root),
          lstat: () => Effect.succeed(badStat),
        });
        expect(yield* Effect.flip(identifyProjectRoot(root, mockFs))).toEqual({
          _tag: "configuration_unavailable",
        });
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

import * as HostProcess from "@exodus/shared/HostProcess";
import {
  hasInvalidWindowsPathSyntax,
  isNetworkPath,
  isWindowsDrivePath,
} from "@exodus/shared/path";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

const unavailable = { _tag: "configuration_unavailable" } as const;

export const isUnsafeProjectPath = (value: string, windows: boolean) =>
  value.trim().length === 0 ||
  value.includes("\0") ||
  isNetworkPath(value) ||
  (windows && (!isWindowsDrivePath(value) || hasInvalidWindowsPathSyntax(value)));

export const identifyProjectRoot = Effect.fn("ProjectDirectory.identify")(function* (
  cwd: string,
  fileSystem: FileSystem.FileSystem | undefined,
) {
  const windows = yield* HostProcess.isWindows;
  if (fileSystem === undefined || isUnsafeProjectPath(cwd, windows)) {
    return yield* Effect.fail(unavailable);
  }
  const realPath = yield* fileSystem.realPath(cwd).pipe(Effect.mapError(() => unavailable));
  if (isUnsafeProjectPath(realPath, windows)) {
    return yield* Effect.fail(unavailable);
  }
  // A link substituted after realPath must not provide the directory identity.
  const stat = yield* fileSystem.lstat(realPath).pipe(Effect.mapError(() => unavailable));
  const birthtime = Option.isSome(stat.birthtime) ? stat.birthtime.value.getTime() : null;
  if (
    stat.type !== "Directory" ||
    Option.isNone(stat.ino) ||
    stat.ino.value <= 0n ||
    stat.dev < 0n ||
    (birthtime !== null && !Number.isFinite(birthtime))
  ) {
    return yield* Effect.fail(unavailable);
  }
  return {
    realPath,
    device: String(stat.dev),
    inode: String(stat.ino.value),
    birthtime,
  };
});

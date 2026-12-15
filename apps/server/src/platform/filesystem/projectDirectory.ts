import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
const unavailable = { _tag: "configuration_unavailable" } as const;
export const identifyProjectRoot = Effect.fn("ProjectDirectory.identify")(function* (
  cwd: string,
  fileSystem: FileSystem.FileSystem | undefined,
) {
  if (fileSystem === undefined) return yield* Effect.fail(unavailable);
  const realPath = yield* fileSystem.realPath(cwd).pipe(Effect.mapError(() => unavailable));
  const stat = yield* fileSystem.stat(realPath).pipe(Effect.mapError(() => unavailable));
  if (stat.type !== "Directory" || Option.isNone(stat.ino) || stat.ino.value === 0n) {
    return yield* Effect.fail(unavailable);
  }
  return {
    realPath,
    device: String(stat.dev),
    inode: String(stat.ino.value),
    birthtime: Option.isSome(stat.birthtime) ? stat.birthtime.value.getTime() : null,
  };
});

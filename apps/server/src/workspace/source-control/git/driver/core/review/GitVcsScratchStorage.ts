import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import type * as Scope from "effect/Scope";

import { GitCommandError } from "@exodus/contracts/workspace";
import {
  desktopCheckout,
  isDesktopManagedPlatform,
  isHostAbsolutePath,
  mapHostPathToContainer,
} from "../../../../../../platform/process/scope/desktopWorkspace.ts";
import type { GitVcsExec } from "../GitVcsExec.ts";

interface GitScratchDirectoryInput {
  readonly exec: GitVcsExec;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly hostPlatform: NodeJS.Platform;
  readonly cwd: string;
  readonly operation: string;
  readonly prefix: string;
}

const samePath = (path: Path.Path, left: string, right: string) =>
  path.relative(left, right) === "";

const resolveVerifiedDesktopGitDir = Effect.fn("GitVcsDriver.resolveVerifiedDesktopGitDir")(
  function* (input: GitScratchDirectoryInput) {
    const { exec, fileSystem, path, hostPlatform, cwd, operation } = input;
    const fail = (detail: string, cause?: unknown) =>
      new GitCommandError({
        operation,
        command: "git rev-parse --absolute-git-dir",
        cwd,
        detail,
        ...(cause === undefined ? {} : { cause }),
      });

    const realCwd = yield* fileSystem
      .realPath(cwd)
      .pipe(
        Effect.mapError((cause) => fail("Could not resolve the Git working directory.", cause)),
      );
    const rawGitDir = (yield* exec.runGitStdout(`${operation}.gitDir`, cwd, [
      "rev-parse",
      "--absolute-git-dir",
    ])).replace(/\r?\n$/, "");
    if (!rawGitDir || rawGitDir.includes("\0") || !isHostAbsolutePath(rawGitDir, hostPlatform)) {
      return yield* fail("Git returned an invalid private directory path.");
    }

    const [gitDirInfo, realGitDir] = yield* Effect.all([
      fileSystem.lstat(rawGitDir),
      fileSystem.realPath(rawGitDir),
    ]).pipe(Effect.mapError((cause) => fail("Could not verify the Git private directory.", cause)));
    if (gitDirInfo.type !== "Directory" || !samePath(path, rawGitDir, realGitDir)) {
      return yield* fail("Refusing to stage inside a symlinked or non-canonical Git directory.");
    }

    let allowed = samePath(path, realGitDir, path.join(realCwd, ".git"));
    const checkout = allowed ? undefined : desktopCheckout(realCwd, hostPlatform);
    if (checkout !== undefined) {
      const metadata = yield* Effect.all([
        fileSystem.lstat(checkout.metadata),
        fileSystem.realPath(checkout.metadata),
      ]).pipe(Effect.orElseSucceed(() => undefined));
      const entryName = path.basename(realGitDir);
      allowed =
        metadata !== undefined &&
        metadata[0].type === "Directory" &&
        samePath(path, checkout.metadata, metadata[1]) &&
        entryName !== "" &&
        entryName !== "." &&
        entryName !== ".." &&
        samePath(path, path.dirname(realGitDir), path.join(metadata[1], "worktrees"));
    }
    if (!allowed || !mapHostPathToContainer(realGitDir, cwd, realCwd, hostPlatform).ok) {
      return yield* fail(
        "Resolved Git private directory is outside the approved repository boundary.",
      );
    }
    return realGitDir;
  },
);

export const makeGitScratchDirectoryScoped = Effect.fn(
  "GitVcsDriver.makeGitScratchDirectoryScoped",
)(function* (
  input: GitScratchDirectoryInput,
): Effect.fn.Return<string, GitCommandError | PlatformError.PlatformError, Scope.Scope> {
  if (!isDesktopManagedPlatform(input.hostPlatform)) {
    return yield* input.fileSystem.makeTempDirectoryScoped({ prefix: input.prefix });
  }
  const directory = yield* resolveVerifiedDesktopGitDir(input);
  return yield* input.fileSystem.makeTempDirectoryScoped({ directory, prefix: input.prefix });
});

export function makeGitReviewIndexPathScoped(
  input: Omit<GitScratchDirectoryInput, "operation" | "prefix"> & { readonly isolated: boolean },
) {
  const prefix = `t3code-review-index-${process.pid}-`;
  if (!input.isolated && !isDesktopManagedPlatform(input.hostPlatform)) {
    return input.fileSystem.makeTempFileScoped({ prefix });
  }
  return makeGitScratchDirectoryScoped({
    ...input,
    operation: "GitVcsDriver.prepareReviewIndex",
    prefix,
  }).pipe(Effect.map((directory) => input.path.join(directory, "index")));
}

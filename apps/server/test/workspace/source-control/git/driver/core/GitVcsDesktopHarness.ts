// @effect-diagnostics nodeBuiltinImport:off -- Host path rewriting bridges simulated container /workspace paths to real temporary repos.
import * as NodePath from "node:path";
import { assert } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { PhysicalResourceAdmission } from "../../../../../../src/host/admission/resourceAdmission.ts";
import { makeGitVcsDriverCore } from "../../../../../../src/workspace/source-control/git/driver/GitVcsDriverCore.ts";
import { makeLaunchBroker } from "../../../../../host/admission/resourceAdmission.testkit.ts";
import { git, initRepoWithCommit, makeFailedHandle } from "../GitVcsDriverCoreHarness.ts";

export const initDesktopRepoWithWorktree = (root: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const repo = path.join(root, "repo");
    yield* fileSystem.makeDirectory(repo);
    const { initialBranch } = yield* initRepoWithCommit(repo);
    // Match the container image's global excludes so managed worktrees stay invisible to git status/add.
    yield* fileSystem.writeFileString(
      path.join(repo, ".git", "info", "exclude"),
      ".exodus-worktrees/\n",
      { flag: "a" },
    );
    const worktree = path.join(repo, ".exodus-worktrees", "repo", "feat-0123456789abcdef");
    yield* fileSystem.makeDirectory(path.dirname(worktree), { recursive: true });
    yield* git(repo, ["worktree", "add", "--quiet", "-b", "feat", worktree]);
    return { repo, worktree, initialBranch };
  });

export const makeDesktopContainerDriver = (
  workspaceRoot: string,
  options?: { readonly failWhen?: (gitArgs: readonly string[], env: NodeJS.ProcessEnv) => boolean },
) =>
  Effect.gen(function* () {
    const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
    const seenIndexPaths: string[] = [];
    const seenObjectDirs: string[] = [];
    const { broker } = yield* makeLaunchBroker({
      launch: () =>
        Effect.succeed({
          status: 200,
          directory: "exodus-op-desktop-git",
          containerId: "mac-ctr",
          reason: "launching",
        }),
      confirm: () =>
        Effect.succeed({
          status: 200,
          reason: "running",
          isolatedExec: { command: "docker-stub", args: ["exec", "-i", "mac-ctr"] },
        }),
    });
    const toHost = (value: string) =>
      value === "/workspace"
        ? workspaceRoot
        : value.startsWith("/workspace/")
          ? NodePath.join(workspaceRoot, value.slice("/workspace/".length))
          : value;
    const rewriteStdout = (stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>) =>
      stream.pipe(
        Stream.decodeText(),
        Stream.map((chunk) => chunk.replaceAll(workspaceRoot, "/workspace")),
        Stream.encodeText,
      );
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.gen(function* () {
        if (!ChildProcess.isStandardCommand(command) || command.command !== "docker-stub") {
          return yield* delegate.spawn(command);
        }
        const rawArgs = command.args.map(String);
        const gitIndex = rawArgs.indexOf("git");
        const envArgs = rawArgs.slice(4, gitIndex);
        const gitArgs = rawArgs.slice(gitIndex + 1).map(toHost);
        const hostEnv: NodeJS.ProcessEnv = { ...process.env };
        for (const entry of envArgs) {
          const eq = entry.indexOf("=");
          if (eq <= 0) continue;
          const key = entry.slice(0, eq);
          const value = entry.slice(eq + 1);
          if (key === "GIT_INDEX_FILE") {
            assert.isTrue(value.startsWith("/workspace/.git/"), `unexpected index: ${value}`);
            seenIndexPaths.push(value);
            hostEnv[key] = toHost(value);
          } else if (key === "GIT_OBJECT_DIRECTORY") {
            assert.isTrue(value.startsWith("/workspace/.git/"), `unexpected objects: ${value}`);
            seenObjectDirs.push(value);
            hostEnv[key] = toHost(value);
          } else if (key === "GIT_ALTERNATE_OBJECT_DIRECTORIES") {
            hostEnv[key] = value
              .split(":")
              .map((part) => {
                const unquoted = part.replace(/^"|"$/g, "");
                assert.isTrue(
                  unquoted.startsWith("/workspace/"),
                  `unexpected alternate: ${unquoted}`,
                );
                return toHost(unquoted);
              })
              .join(":");
          } else {
            hostEnv[key] = value;
          }
        }
        if (options?.failWhen?.(gitArgs, hostEnv)) {
          return makeFailedHandle("fatal: injected desktop git failure\n");
        }
        const handle = yield* delegate.spawn(
          ChildProcess.make("git", gitArgs, {
            cwd: command.options.cwd,
            env: hostEnv,
            extendEnv: false,
          }),
        );
        return ChildProcessSpawner.makeHandle({
          ...handle,
          stdout: rewriteStdout(handle.stdout),
        });
      }),
    );
    const driver = yield* makeGitVcsDriverCore().pipe(
      Effect.provideService(HostProcess.Platform, "darwin"),
      Effect.provideService(PhysicalResourceAdmission, broker),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    return { driver, seenIndexPaths, seenObjectDirs };
  });

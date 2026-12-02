// @effect-diagnostics nodeBuiltinImport:off - realpathSync.native resolves Windows 8.3 short names, which the Effect realPath does not.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@exodus/shared/HostProcess";
import { assert, it, describe } from "@effect/vitest";
import { afterAll, vi } from "vite-plus/test";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";
import { ChildProcess, ChildProcessSpawner, CommandLine } from "effect/process";

import { DEFAULT_SERVER_SETTINGS, type WorktreeSubmodules } from "@exodus/contracts/host";
import {
  GitCommandError,
  ReviewDiffPreviewInput,
  VcsRef,
  VcsListRefsResult,
  type ReviewDiffFileContentsInput,
  type ReviewDiffPreviewResult,
} from "@exodus/contracts/workspace";
import { ProjectId } from "@exodus/contracts/protocol/identity";
import {
  foreignSubprocessEnvironment,
  modelSubprocessEnvironment,
} from "@exodus/shared/testing/subprocessEnvironment";
import { symlinksSupported } from "@exodus/shared/testing/symlinks";
import * as ServerConfig from "../../../../../../src/platform/config/ServerConfig.ts";
import { makeGitVcsDriverCore } from "../../../../../../src/workspace/source-control/git/driver/GitVcsDriverCore.ts";
import { autoPullProjects } from "../../../../../../src/composition/startup/serverRuntimeStartup.ts";
import * as GitVcsDriver from "../../../../../../src/workspace/source-control/git/driver/GitVcsDriver.ts";
import { VcsAutomaticFetchInterval } from "../../../../../../src/workspace/source-control/git/status/VcsAutomaticFetchInterval.ts";

import {
  decodeVcsListRefsResult,
  decodeVcsRef,
  encodeGitCommandError,
  foreignGitEnvironment,
  git,
  gitHasReftable,
  gitWithStdin,
  initRepoWithCommit,
  layerServerConfig,
  layerTest,
  makeDriverReleasingLock,
  makeFailedHandle,
  makeNonRepositoryHandle,
  makeReviewDiffFileContentsInput,
  makeSuccessfulHandle,
  makeTmpDir,
  withGitFileProtocol,
  writeTextFile,
} from "../GitVcsDriverCoreHarness.ts";


it.layer(layerTest)('GitVcsDriver worktree integration', (it) => {
    it.effect("treats ref names that look like options as ref names", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const fileSystem = yield* FileSystem.FileSystem;
        const pathService = yield* Path.Path;
        const remote = yield* makeTmpDir("git-remote-");
        yield* git(remote, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "origin", remote]);
        yield* git(cwd, ["push", "origin", "HEAD:refs/heads/feature", "HEAD:refs/heads/-M"]);
        // Git refuses such branch names, but update-ref writes them, here tracking origin/feature.
        yield* git(cwd, ["update-ref", "refs/heads/-f", "HEAD"]);
        yield* git(cwd, ["config", "branch.-f.remote", "origin"]);
        yield* git(cwd, ["config", "branch.-f.merge", "refs/heads/feature"]);
        yield* git(cwd, ["branch", "keep"]);
        yield* writeTextFile(cwd, "README.md", "uncommitted work\n");
        const branches = yield* driver.listLocalBranchNames(cwd);
        const worktrees = yield* makeTmpDir("git-worktrees-");

        yield* driver.switchRef({ cwd, refName: "-f" }).pipe(Effect.flip);
        yield* driver.switchRef({ cwd, refName: "origin/feature" }).pipe(Effect.flip);
        yield* driver.createRef({ cwd, refName: "--list" }).pipe(Effect.flip);
        for (const [refName, newRefName] of [
          ["--detach", undefined],
          ["-M", undefined],
          ["-M", "renamed"],
          ["-D", "keep"],
          ["keep", "-M"],
          ["keep", "-D"],
        ] as const) {
          yield* driver
            .createWorktree({
              cwd,
              path: pathService.join(worktrees, "wt"),
              refName,
              ...(newRefName ? { newRefName } : {}),
            })
            .pipe(Effect.flip);
        }

        assert.equal(
          yield* fileSystem.readFileString(pathService.join(cwd, "README.md")),
          "uncommitted work\n",
        );
        assert.equal(yield* git(cwd, ["branch", "--show-current"]), initialBranch);
        assert.deepEqual(yield* driver.listLocalBranchNames(cwd), branches);
        assert.isFalse(yield* fileSystem.exists(pathService.join(worktrees, "wt")));

        yield* git(cwd, ["checkout", "-q", "keep"]);
        yield* git(cwd, ["checkout", "-q", initialBranch]);
        assert.equal((yield* driver.switchRef({ cwd, refName: "-" })).refName, "keep");
        const previous = yield* driver.createWorktree({
          cwd,
          path: pathService.join(worktrees, "previous"),
          refName: "-",
        });
        assert.equal(
          yield* git(previous.worktree.path, ["branch", "--show-current"]),
          initialBranch,
        );
        const fromPrevious = yield* driver.createWorktree({
          cwd,
          path: pathService.join(worktrees, "from-previous"),
          refName: "-",
          newRefName: "from-previous",
        });
        assert.equal(
          yield* git(fromPrevious.worktree.path, ["rev-parse", "HEAD"]),
          yield* git(cwd, ["rev-parse", initialBranch]),
        );
      }),
    );

  describe("worktree operations", () => {
    it.effect.each(["current", "legacy"] as const)(
      "preserves another creator's worktree on its new branch at the same path (%s)",
      (version) =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          const { initialBranch } = yield* initRepoWithCommit(cwd);
          const path = NodePath.join(yield* makeTmpDir("git-worktrees-"), "contested");
          const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
          const reachedAdd = yield* Deferred.make<void>();
          let paused = false;
          const spawner = ChildProcessSpawner.make((command) =>
            Effect.gen(function* () {
              if (
                ChildProcess.isStandardCommand(command) &&
                command.args.includes("worktree") &&
                command.args.includes("add")
              ) {
                if (command.args.includes("-h")) {
                  return version === "legacy"
                    ? makeFailedHandle("usage: git worktree add [--lock]")
                    : yield* delegate.spawn(command);
                }
                if (!paused) {
                  paused = true;
                  yield* Deferred.succeed(reachedAdd, undefined);
                  return yield* Effect.never;
                }
              }
              return yield* delegate.spawn(command);
            }),
          );
          const driver = yield* makeGitVcsDriverCore().pipe(
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Effect.provide(layerServerConfig),
          );
          const creator = yield* driver
            .createWorktree({
              cwd,
              path,
              refName: initialBranch,
              newRefName: "contested",
            })
            .pipe(Effect.forkChild);
          yield* Deferred.await(reachedAdd);
          yield* git(cwd, ["worktree", "add", "--", path, "contested"]);
          yield* writeTextFile(path, "owned-by-B.txt", "keep this work\n");
          yield* Fiber.interrupt(creator);
          assert.include(yield* git(cwd, ["worktree", "list", "--porcelain"]), path);
          assert.equal(yield* git(path, ["branch", "--show-current"]), "contested");
          assert.equal(
            yield* (yield* FileSystem.FileSystem).readFileString(
              NodePath.join(path, "owned-by-B.txt"),
            ),
            "keep this work\n",
          );
          const created = yield* driver.createWorktree({
            cwd,
            path: `${path}-retry`,
            refName: initialBranch,
            newRefName: "retry",
          });
          assert.equal(yield* git(created.worktree.path, ["branch", "--show-current"]), "retry");
          assert.notInclude(yield* git(cwd, ["worktree", "list", "--porcelain"]), "locked");
        }),
    );

    it.effect.each(["main", "linked"] as const)(
      "removes its worktree and branch when cancelled before the claim (%s)",
      (checkout) =>
        Effect.gen(function* () {
          const repo = yield* makeTmpDir();
          const { initialBranch } = yield* initRepoWithCommit(repo);
          const cwd =
            checkout === "main"
              ? repo
              : NodePath.join(yield* makeTmpDir("git-linked-"), "checkout");
          if (checkout === "linked") {
            yield* git(repo, ["config", "worktree.useRelativePaths", "true"]);
            yield* git(repo, ["worktree", "add", "--detach", cwd]);
          }
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const driver = yield* GitVcsDriver.GitVcsDriver;
          const worktreePath = path.join(yield* makeTmpDir("git-worktrees-"), "cancelled ü");
          const hookPath = path.join(repo, ".git/hooks/post-checkout");
          const connected = Promise.withResolvers<void>();
          const sockets = new Set<NodeNet.Socket>();
          const server = yield* Effect.acquireRelease(
            Effect.sync(() =>
              NodeNet.createServer((socket) => {
                sockets.add(socket);
                connected.resolve();
              }),
            ),
            (server) =>
              Effect.sync(() => {
                for (const socket of sockets) socket.destroy();
                server.close();
              }),
          );
          yield* Effect.promise(
            () =>
              new Promise<void>((resolve, reject) => {
                server.once("error", reject);
                server.listen(0, "127.0.0.1", resolve);
              }),
          );
          const address = server.address();
          assert.isTrue(address !== null && typeof address !== "string");
          if (address === null || typeof address === "string") return;
          const gate = path.join(cwd, "hook-gate.cjs");
          yield* fs.writeFileString(
            gate,
            `const s = require('node:net').connect(${address.port}, '127.0.0.1'); s.on('connect', () => process.stderr.write('Updating files:  50% (1/1000)\\n')); s.resume();`,
          );
          yield* writeTextFile(
            repo,
            ".git/hooks/post-checkout",
            `#!/bin/sh\nexec "${process.execPath.replaceAll("\\", "/")}" "${gate.replaceAll("\\", "/")}"\n`,
          );
          yield* fs.chmod(hookPath, 0o755);
          const hookStarted = yield* Deferred.make<void>();
          let claims = 0;
          const input = {
            cwd,
            path: worktreePath,
            refName: initialBranch,
            newRefName: "t3/cancel",
          };
          const worktrees = git(cwd, ["worktree", "list", "--porcelain"]);

          const cancelled = yield* driver
            .createWorktree(input, {
              progress: {
                onCheckoutProgress: ({ total }) =>
                  total === 1000 ? Deferred.succeed(hookStarted, undefined) : Effect.void,
                onWorktreeClaimed: () => Effect.sync(() => void claims++),
              },
            })
            .pipe(Effect.forkChild);
          yield* Deferred.await(hookStarted);
          yield* Effect.promise(() => connected.promise);
          assert.include(yield* worktrees, worktreePath);
          yield* Fiber.interrupt(cancelled);

          assert.equal(claims, 0);
          assert.notInclude(yield* worktrees, worktreePath);
          assert.equal(yield* git(cwd, ["branch", "--list", "t3/cancel"]), "");
          assert.isFalse(yield* fs.exists(worktreePath));

          // A retry gets the same path and branch, and a claimed worktree outlives a later cancel.
          yield* fs.remove(hookPath);
          const claimed = yield* Deferred.make<void>();
          const retry = yield* driver
            .createWorktree(input, {
              progress: { onWorktreeClaimed: () => Deferred.succeed(claimed, undefined) },
            })
            .pipe(Effect.forkChild);
          yield* Deferred.await(claimed);
          yield* Fiber.interrupt(retry);
          assert.include(yield* worktrees, worktreePath);
          assert.notInclude(yield* worktrees, "locked");
          assert.equal(yield* git(worktreePath, ["branch", "--show-current"]), "t3/cancel");
        }),
    );

    it.effect("uses parallel checkout without skipping filters or hooks", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const driver = yield* GitVcsDriver.GitVcsDriver;
        yield* git(cwd, ["config", "filter.test.smudge", "sed s/original/filtered/g"]);
        yield* writeTextFile(cwd, ".gitattributes", "asset.txt filter=test\n");
        yield* writeTextFile(cwd, "asset.txt", "original\n");
        yield* git(cwd, ["add", "."]);
        yield* git(cwd, ["commit", "-m", "filtered asset"]);
        yield* writeTextFile(
          cwd,
          ".git/hooks/post-checkout",
          "#!/bin/sh\ngit config checkout.workers > checkout-workers\nexit 0\n",
        );
        yield* fs.chmod(path.join(cwd, ".git/hooks/post-checkout"), 0o755);
        const worktreePath = path.join(yield* makeTmpDir("git-worktrees-"), "parallel");

        yield* driver.createWorktree({
          cwd,
          path: worktreePath,
          refName: initialBranch,
          newRefName: "feature/parallel",
          baseRefName: initialBranch,
        });

        assert.notInclude(yield* git(cwd, ["worktree", "list", "--porcelain"]), "locked");
        assert.equal(yield* fs.readFileString(path.join(worktreePath, "checkout-workers")), "0\n");
        assert.equal(yield* fs.readFileString(path.join(worktreePath, "asset.txt")), "filtered\n");
        assert.equal(
          yield* git(worktreePath, ["rev-parse", "HEAD"]),
          yield* git(cwd, ["rev-parse", "HEAD"]),
        );
        assert.equal(
          yield* git(cwd, ["config", "branch.feature/parallel.t3-merge-base"]),
          initialBranch,
        );
        for (const [configured, expected] of [
          ["1", "1"],
          ["", "0"],
        ] as const) {
          yield* git(cwd, ["config", "checkout.workers", configured]);
          const configuredPath = path.join(yield* makeTmpDir("git-worktrees-"), "configured");
          yield* driver.createWorktree({
            cwd,
            path: configuredPath,
            refName: initialBranch,
            newRefName: `feature/configured-${expected}`,
          });
          assert.equal(
            yield* fs.readFileString(path.join(configuredPath, "checkout-workers")),
            `${expected}\n`,
          );
        }
        yield* writeTextFile(
          cwd,
          ".git/hooks/post-checkout",
          '#!/bin/sh\ngit worktree unlock "$PWD" 2>/dev/null || :\ngit worktree lock --reason user-kept "$PWD"\n',
        );
        const lockedPath = path.join(yield* makeTmpDir("git-worktrees-"), "hook-locked");
        yield* driver.createWorktree({
          cwd,
          path: lockedPath,
          refName: initialBranch,
          newRefName: "feature/hook-locked",
        });
        assert.include(yield* git(cwd, ["worktree", "list", "--porcelain"]), "locked user-kept");
      }),
    );

    // regression: #27749 hooks inherited the driver's forced LC_ALL=C
    it.effect("runs post-checkout hooks under the server's own locale", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const serverLocale = (yield* HostProcess.Environment).LC_ALL ?? "unset";
        const seenLocale = path.join(yield* makeTmpDir("git-hook-locale-"), "lc-all");
        yield* writeTextFile(
          cwd,
          "hooks/post-checkout",
          `#!/bin/sh\necho "\${LC_ALL-unset}" > '${seenLocale}'\n[ "\${LC_ALL-unset}" = '${serverLocale}' ]\n`,
        );
        yield* fs.chmod(path.join(cwd, "hooks/post-checkout"), 0o755);
        yield* git(cwd, ["config", "core.hooksPath", path.join(cwd, "hooks")]);
        const worktreePath = path.join(yield* makeTmpDir("git-worktrees-"), "locale");

        const result = yield* driver
          .createWorktree({ cwd, path: worktreePath, refName: initialBranch, newRefName: "locale" })
          .pipe(Effect.result);

        assert.equal(
          (yield* fs.readFileString(seenLocale)).trim(),
          serverLocale,
          "post-checkout hook should see the server's LC_ALL",
        );
        assert.isTrue(Result.isSuccess(result), "worktree creation failed in the hook");
      }),
    );
    // regression: #25367 a checkout that writes over 1 MB to stderr failed on the output cap
    it.effect.each([false, true])(
      "creates the worktree when git worktree add writes over 1 MB (progress: %s)",
      (withProgress) =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          const { initialBranch } = yield* initRepoWithCommit(cwd);
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const driver = yield* GitVcsDriver.GitVcsDriver;
          yield* writeTextFile(
            cwd,
            ".git/hooks/post-checkout",
            "#!/bin/sh\nhead -c 1100000 /dev/zero | tr '\\0' x >&2\nexit 0\n",
          );
          yield* fs.chmod(path.join(cwd, ".git/hooks/post-checkout"), 0o755);
          const worktreePath = path.join(yield* makeTmpDir("git-worktrees-"), "noisy");

          const result = yield* driver
            .createWorktree(
              { cwd, path: worktreePath, refName: initialBranch, newRefName: "t3/noisy" },
              withProgress ? { progress: { onCheckoutProgress: () => Effect.void } } : undefined,
            )
            .pipe(Effect.result);

          assert.isTrue(
            Result.isSuccess(result),
            Result.isFailure(result) ? result.failure.message : "",
          );
          assert.equal(
            yield* git(worktreePath, ["rev-parse", "HEAD"]),
            yield* git(cwd, ["rev-parse", "HEAD"]),
          );
        }),
    );
    it.effect("refreshes a new worktree's index once its checkout second is over", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const driver = yield* GitVcsDriver.GitVcsDriver;
        for (let file = 0; file < 50; file++) {
          yield* writeTextFile(cwd, `src/file-${file}.txt`, `contents ${file}\n`);
        }
        yield* git(cwd, ["add", "."]);
        yield* git(cwd, ["commit", "-m", "more files"]);
        const worktreePath = path.join(yield* makeTmpDir("git-worktrees-"), "fresh");

        // The refresh waits on the clock that stamps the files.
        yield* TestClock.withLive(
          driver.createWorktree({
            cwd,
            path: worktreePath,
            refName: initialBranch,
            newRefName: "feature/fresh",
          }),
        );

        // Git re-reads every entry stamped in the index's own second or later.
        const indexPath = path.resolve(
          worktreePath,
          yield* git(worktreePath, ["rev-parse", "--git-path", "index"]),
        );
        const indexMtime = Option.getOrThrow((yield* fs.stat(indexPath)).mtime);
        const indexSecond = Math.floor(indexMtime.getTime() / 1000);
        const entrySeconds = Array.from(
          (yield* git(worktreePath, ["ls-files", "--debug"])).matchAll(/^ {2}mtime: (\d+):/gm),
          ([, seconds]) => Number(seconds),
        );
        assert.equal(entrySeconds.length, 51);
        assert.deepEqual(
          entrySeconds.filter((seconds) => seconds >= indexSecond),
          [],
        );
      }),
    );
    it.effect("returns the worktree when its index refresh fails", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const driver = yield* GitVcsDriver.GitVcsDriver;
        // Something else takes the new worktree's index lock as soon as its checkout ends.
        yield* writeTextFile(
          cwd,
          ".git/hooks/post-checkout",
          '#!/bin/sh\ntouch "$(git rev-parse --git-path index).lock"\n',
        );
        yield* fs.chmod(path.join(cwd, ".git/hooks/post-checkout"), 0o755);
        const worktreePath = path.join(yield* makeTmpDir("git-worktrees-"), "locked");

        const created = yield* driver.createWorktree({
          cwd,
          path: worktreePath,
          refName: initialBranch,
          newRefName: "feature/locked",
        });

        assert.equal(created.worktree.path, worktreePath);
        const indexPath = path.resolve(
          worktreePath,
          yield* git(worktreePath, ["rev-parse", "--git-path", "index"]),
        );
        assert.isTrue(yield* fs.exists(`${indexPath}.lock`));
      }),
    );
    it.effect.each(["commit", "short-commit", "tag", "revision"] as const)(
      "creates a worktree from a %s without recording it as a PR base",
      (kind) =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          yield* initRepoWithCommit(cwd);
          const commit = yield* git(cwd, ["rev-parse", "HEAD"]);
          yield* git(cwd, ["tag", "v1"]);
          const baseRef =
            kind === "commit"
              ? commit
              : kind === "short-commit"
                ? commit.slice(0, 12)
                : kind === "tag"
                  ? "v1"
                  : "HEAD~0";
          const path = yield* Path.Path;
          const worktreePath = path.join(yield* makeTmpDir("git-worktrees-"), "revision");
          const driver = yield* GitVcsDriver.GitVcsDriver;
          yield* driver.createWorktree({
            cwd,
            path: worktreePath,
            refName: baseRef,
            newRefName: "feature/revision",
            baseRefName: baseRef,
          });

          assert.equal(yield* git(worktreePath, ["rev-parse", "HEAD"]), commit);
          assert.equal(
            yield* driver.readConfigValue(cwd, "branch.feature/revision.t3-merge-base"),
            null,
          );
        }),
    );

    it.effect("explains a new branch that collides with an existing branch namespace", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        yield* git(cwd, ["branch", "werkstatt"]);
        const path = yield* Path.Path;
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const error = yield* driver
          .createWorktree({
            cwd,
            path: path.join(yield* makeTmpDir("git-worktrees-"), "conflict"),
            refName: initialBranch,
            newRefName: "werkstatt/baseline",
          })
          .pipe(Effect.flip);

        assert.equal(error._tag, "GitCommandError");
        assert.equal(error.operation, "GitVcsDriver.createWorktree.createBranch");
        assert.equal(error.reason, "ref_name_conflict");
      }),
    );

    // regression: #28354 a failed worktree add left its new branch behind and blocked retries
    it.effect("removes the new branch when the worktree cannot be added", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const path = yield* Path.Path;
        const occupiedPath = yield* makeTmpDir("git-worktrees-");
        yield* writeTextFile(occupiedPath, "existing.txt", "occupied\n");
        const driver = yield* GitVcsDriver.GitVcsDriver;

        const failed = yield* driver
          .createWorktree({
            cwd,
            path: occupiedPath,
            refName: initialBranch,
            newRefName: "t3/collide",
          })
          .pipe(Effect.result);

        assert.isTrue(Result.isFailure(failed));
        assert.equal(yield* git(cwd, ["branch", "--list", "t3/collide"]), "");
        const worktreePath = path.join(yield* makeTmpDir("git-worktrees-"), "retry");
        yield* driver.createWorktree({
          cwd,
          path: worktreePath,
          refName: initialBranch,
          newRefName: "t3/collide",
        });
        assert.equal(yield* git(worktreePath, ["branch", "--show-current"]), "t3/collide");
      }),
    );

    it.effect("creates parallel worktrees in one repository without racing on its config", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const remote = yield* makeTmpDir("git-remote-");
        yield* git(remote, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "origin", remote]);
        yield* git(cwd, ["push", "origin", initialBranch]);
        const path = yield* Path.Path;
        const worktrees = yield* makeTmpDir("git-worktrees-");

        // Git has no lock timeout for .git/config, which every worktree shares: a writer that
        // overlaps another fails, and a branch can then be left without its worktree.
        let configWriters = 0;
        let peakConfigWriters = 0;
        const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
        const countingSpawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            const args = ChildProcess.isStandardCommand(command) ? command.args.map(String) : [];
            const writesConfig =
              (args.includes("worktree") && args.includes("add") && args.includes("-b")) ||
              (args[0] === "branch" &&
                (args[1] === "-m" || args[1]?.startsWith("--set-upstream-to"))) ||
              (args[0] === "config" && !args[1]?.startsWith("-"));
            if (!writesConfig) return yield* delegate.spawn(command);
            configWriters += 1;
            peakConfigWriters = Math.max(peakConfigWriters, configWriters);
            const handle = yield* delegate.spawn(command);
            return ChildProcessSpawner.makeHandle({
              ...handle,
              exitCode: handle.exitCode.pipe(
                Effect.ensuring(Effect.sync(() => (configWriters -= 1))),
              ),
            });
          }),
        );
        const driver = yield* makeGitVcsDriverCore().pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, countingSpawner),
          Effect.provide(layerServerConfig),
        );
        const branches = Array.from({ length: 8 }, (_, index) => `feature/parallel-${index}`);

        yield* Effect.forEach(
          branches,
          (branch) =>
            driver.createWorktree({
              cwd,
              path: path.join(worktrees, branch.replace("/", "-")),
              refName: `origin/${initialBranch}`,
              newRefName: branch,
              baseRefName: `origin/${initialBranch}`,
            }),
          { concurrency: "unbounded" },
        );
        // Launches rename their temporary branch from inside the new worktree.
        yield* Effect.forEach(
          branches,
          (branch) =>
            driver.renameBranch({
              cwd: path.join(worktrees, branch.replace("/", "-")),
              oldBranch: branch,
              newBranch: `${branch}-renamed`,
              exactName: true,
            }),
          { concurrency: "unbounded" },
        );

        assert.equal(peakConfigWriters, 1);
        for (const branch of branches) {
          const renamed = `${branch}-renamed`;
          assert.equal(yield* git(cwd, ["config", `branch.${renamed}.remote`]), "origin");
          assert.equal(
            yield* git(cwd, ["config", `branch.${renamed}.t3-merge-base-ref`]),
            `refs/remotes/origin/${initialBranch}`,
          );
        }
      }),
    );

    it.effect("gives parallel renames to one generated name distinct branches", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const path = yield* Path.Path;
        const worktrees = yield* makeTmpDir("git-worktrees-");
        const driver = yield* GitVcsDriver.GitVcsDriver;
        // A multi-model send launches one worktree per model with the same message, so their
        // generated names often match and the renames can land together.
        const temporaryBranches = ["t3/aaaa1111", "t3/bbbb2222", "t3/cccc3333"];
        yield* Effect.forEach(temporaryBranches, (branch) =>
          driver.createWorktree({
            cwd,
            path: path.join(worktrees, branch.replace("/", "-")),
            refName: initialBranch,
            newRefName: branch,
          }),
        );

        const renamed = yield* Effect.forEach(
          temporaryBranches,
          (branch) =>
            driver.renameBranch({
              cwd: path.join(worktrees, branch.replace("/", "-")),
              oldBranch: branch,
              newBranch: "feat/add-search",
            }),
          { concurrency: "unbounded" },
        );

        assert.deepStrictEqual(renamed.map((result) => result.branch).toSorted(), [
          "feat/add-search",
          "feat/add-search-1",
          "feat/add-search-2",
        ]);
      }),
    );

    it.effect.each(["release/v2", "refs/heads/release/v2", "deadbeef"])(
      "records the branch name when creating a worktree from %s",
      (baseRef) =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          yield* initRepoWithCommit(cwd);
          const baseBranch = baseRef.replace(/^refs\/heads\//, "");
          yield* git(cwd, ["branch", baseBranch]);
          const path = yield* Path.Path;
          const driver = yield* GitVcsDriver.GitVcsDriver;
          yield* driver.createWorktree({
            cwd,
            path: path.join(yield* makeTmpDir("git-worktrees-"), "branch"),
            refName: baseRef,
            newRefName: "feature/branch",
            baseRefName: baseRef,
          });

          assert.equal(
            yield* driver.readConfigValue(cwd, "branch.feature/branch.t3-merge-base"),
            baseBranch,
          );
        }),
    );

    it.effect.each(["release/v2", "origin/release/v2", "refs/remotes/origin/release/v2"])(
      "records a remote-only PR base when creating a worktree from %s",
      (baseRef) =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          yield* initRepoWithCommit(cwd);
          const remote = yield* makeTmpDir("git-remote-");
          yield* git(remote, ["init", "--bare"]);
          yield* git(cwd, ["remote", "add", "origin", remote]);
          yield* git(cwd, ["push", "origin", "HEAD:refs/heads/release/v2"]);
          const commit = yield* git(cwd, ["rev-parse", "origin/release/v2"]);
          const path = yield* Path.Path;
          const driver = yield* GitVcsDriver.GitVcsDriver;
          const worktreePath = path.join(yield* makeTmpDir("git-worktrees-"), "remote");
          yield* driver.createWorktree({
            cwd,
            path: worktreePath,
            refName: commit,
            newRefName: "feature/remote",
            baseRefName: baseRef,
          });

          const preview = yield* driver.getReviewDiffPreview({ cwd: worktreePath });
          const comparisonBase = preview.sources.find(
            (source) => source.kind === "branch-range",
          )!.baseRef;
          assert.equal(
            yield* git(worktreePath, ["rev-parse", `${comparisonBase}^{commit}`]),
            commit,
          );
        }),
    );

    // NTFS rejects a newline in a file name, so there is nothing to preserve there.
    it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
      "preserves newline characters in worktree paths when listing refs",
      () =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          yield* initRepoWithCommit(cwd);
          const worktreesRoot = yield* makeTmpDir("git-vcs-driver-worktrees-");
          const pathService = yield* Path.Path;
          const worktreePath = pathService.join(worktreesRoot, "linked\nworktree");
          const driver = yield* GitVcsDriver.GitVcsDriver;

          yield* git(cwd, ["worktree", "add", "-b", "feature/newline-path", worktreePath]);

          const refs = yield* driver.listRefs({ cwd, refresh: true });
          const listedPath = refs.refs.find(
            (ref) => ref.name === "feature/newline-path",
          )?.worktreePath;

          if (typeof listedPath !== "string") {
            return assert.fail("expected the linked branch to include its worktree path");
          }
          assert.equal(
            NodeFS.realpathSync.native(listedPath),
            NodeFS.realpathSync.native(worktreePath),
          );
        }),
    );

    it.effect.each([
      ["recursive", false],
      ["recursive", true],
      ["top-level", false],
      ["top-level", true],
    ] as const)("finishes a slow submodule checkout (%s, progress: %s)", ([submodules, progress]) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const pathService = yield* Path.Path;

        const submoduleRepo = yield* makeTmpDir("git-submodule-");
        yield* initRepoWithCommit(submoduleRepo);
        yield* writeTextFile(submoduleRepo, ".gitattributes", "* text eol=lf\n");
        yield* writeTextFile(submoduleRepo, "SHARED.md", "# shared\n");
        yield* git(submoduleRepo, ["add", "."]);
        yield* git(submoduleRepo, ["commit", "-m", "shared"]);

        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        // A file URL transfers a pack like a network remote; a plain path hardlinks silently.
        yield* git(cwd, ["submodule", "add", NodeURL.pathToFileURL(submoduleRepo).href, "shared"]);
        yield* git(cwd, ["commit", "-m", "add submodule"]);
        const recordedHead = yield* git(submoduleRepo, ["rev-parse", "HEAD"]);
        yield* writeTextFile(submoduleRepo, "SHARED.md", "# newer remote default\n");
        yield* git(submoduleRepo, ["commit", "-am", "advance remote default"]);

        const updateStarted = yield* Deferred.make<void>();
        const releaseUpdate = yield* Deferred.make<void>();
        const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
        const spawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            if (
              ChildProcess.isStandardCommand(command) &&
              command.args[0] === "submodule" &&
              command.args[1] === "update"
            ) {
              yield* Deferred.succeed(updateStarted, undefined);
              yield* Deferred.await(releaseUpdate);
            }
            return yield* delegate.spawn(command);
          }),
        );
        const driver = yield* makeGitVcsDriverCore().pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provide(layerServerConfig),
        );
        const finished = yield* Ref.make<ReadonlyArray<{ ok: boolean; detail: string | null }>>([]);
        const lines = yield* Ref.make<ReadonlyArray<string>>([]);

        const worktreePath = pathService.join(
          yield* makeTmpDir("git-worktrees-"),
          "submodule-worktree",
        );
        const creation = yield* driver
          .createWorktree(
            {
              cwd,
              path: worktreePath,
              refName: initialBranch,
              newRefName: "feature/submodules",
            },
            {
              submodules,
              progress: {
                onSubmodulesFinished: (result) =>
                  Ref.update(finished, (items) => [...items, result]),
                ...(progress
                  ? {
                      onSubmoduleLine: (line: string) =>
                        Ref.update(lines, (items) => [...items, line]),
                    }
                  : {}),
              },
            },
          )
          .pipe(Effect.forkChild);
        yield* Deferred.await(updateStarted);
        yield* TestClock.adjust("6 minutes");
        yield* Deferred.succeed(releaseUpdate, undefined);
        yield* Fiber.join(creation);

        assert.deepEqual(yield* Ref.get(finished), [{ ok: true, detail: null }]);
        assert.equal(
          yield* fileSystem.exists(pathService.join(worktreePath, "shared", "SHARED.md")),
          true,
        );
        assert.equal(
          yield* git(pathService.join(worktreePath, "shared"), ["rev-parse", "HEAD"]),
          recordedHead,
        );
        assert.equal(yield* git(worktreePath, ["status", "--porcelain"]), "");
        assert.equal(
          yield* git(pathService.join(worktreePath, "shared"), ["status", "--porcelain"]),
          "",
        );
        if (progress) {
          assert.isTrue(
            (yield* Ref.get(lines)).some((line) => line.startsWith("Receiving objects")),
          );
        }
      }).pipe(withGitFileProtocol),
    );

    it.effect("sparse worktrees read .gitmodules and exodus.json from HEAD", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const pathService = yield* Path.Path;
        const submoduleRepo = yield* makeTmpDir("git-submodule-");
        yield* initRepoWithCommit(submoduleRepo);
        yield* writeTextFile(submoduleRepo, "SHARED.md", "# shared\n");
        yield* git(submoduleRepo, ["add", "."]);
        yield* git(submoduleRepo, ["commit", "-m", "shared"]);
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        yield* git(cwd, ["submodule", "add", NodeURL.pathToFileURL(submoduleRepo).href, "shared"]);
        yield* writeTextFile(cwd, "sparse-patterns.txt", "/shared/\n");
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const worktrees = yield* makeTmpDir("git-worktrees-");

        const createSparse = Effect.fn(function* (projectFile: string, branch: string) {
          yield* writeTextFile(cwd, "exodus.json", projectFile);
          yield* git(cwd, ["add", "."]);
          yield* git(cwd, ["commit", "-m", branch]);
          const sparsePath = pathService.join(worktrees, branch);
          // A relative path also covers the git commands that run inside the new worktree.
          yield* driver.createWorktree({
            cwd,
            path: pathService.relative(cwd, sparsePath),
            refName: initialBranch,
            newRefName: branch,
          });
          assert.isFalse(yield* fileSystem.exists(pathService.join(sparsePath, ".gitmodules")));
          assert.isFalse(yield* fileSystem.exists(pathService.join(sparsePath, "exodus.json")));
          return yield* fileSystem.exists(pathService.join(sparsePath, "shared", "SHARED.md"));
        });

        assert.isTrue(
          yield* createSparse(`{ "worktreeSparsePatternsPath": "sparse-patterns.txt" }`, "sparse"),
        );
        assert.isFalse(
          yield* createSparse(
            `{ "worktreeSparsePatternsPath": "sparse-patterns.txt", "worktreeSubmodules": "none" }`,
            "sparse-none",
          ),
        );
      }).pipe(withGitFileProtocol),
    );

    it.effect("still creates the worktree when submodule checkout fails", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const pathService = yield* Path.Path;

        const submoduleRepo = yield* makeTmpDir("git-submodule-");
        yield* initRepoWithCommit(submoduleRepo);

        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        yield* git(cwd, ["submodule", "add", NodeURL.pathToFileURL(submoduleRepo).href, "shared"]);
        yield* fileSystem.writeFileString(
          pathService.join(cwd, ".gitmodules"),
          (yield* fileSystem.readFileString(pathService.join(cwd, ".gitmodules"))) +
            '[submodule "missing"]\n\tpath = missing\n\turl = /nonexistent/repo.git\n',
        );
        yield* git(cwd, ["add", "."]);
        const gitlink = yield* git(cwd, ["rev-parse", "HEAD"]);
        yield* git(cwd, ["update-index", "--add", "--cacheinfo", `160000,${gitlink},missing`]);
        yield* git(cwd, ["commit", "-m", "add unreachable submodule"]);

        const worktreePath = pathService.join(
          yield* makeTmpDir("git-worktrees-"),
          "broken-submodule-worktree",
        );
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const finished = yield* Ref.make<ReadonlyArray<{ ok: boolean; detail: string | null }>>([]);
        const created = yield* driver.createWorktree(
          {
            cwd,
            path: worktreePath,
            refName: initialBranch,
            newRefName: "feature/broken-submodules",
          },
          {
            progress: {
              onSubmodulesFinished: (result) => Ref.update(finished, (items) => [...items, result]),
            },
          },
        );

        assert.equal(created.worktree.path, worktreePath);
        assert.equal(yield* fileSystem.exists(worktreePath), true);
        const results = yield* Ref.get(finished);
        assert.lengthOf(results, 1);
        assert.isFalse(results[0]!.ok);
        assert.include(results[0]!.detail, "GitVcsDriver.createWorktree.updateSubmodules");
        // A submodule that did clone must not be left as a bare gitdir that reads as modified.
        assert.equal(yield* git(worktreePath, ["status", "--porcelain"]), "");
      }).pipe(withGitFileProtocol),
    );

    it.effect("creates worktrees under the configured worktrees directory", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const pathService = yield* Path.Path;
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const worktreesDirectory = yield* makeTmpDir("custom-worktrees-");
        const driver = yield* GitVcsDriver.GitVcsDriver;

        const created = yield* driver.createWorktree(
          { cwd, path: null, refName: initialBranch, newRefName: "feature/custom-dir" },
          { worktreesDirectory },
        );
        assert.equal(
          pathService.dirname(created.worktree.path),
          pathService.join(worktreesDirectory, pathService.basename(cwd)),
        );
        assert.match(
          pathService.basename(created.worktree.path),
          /^feature-custom-dir-[0-9a-f]{16}$/,
        );
        assert.equal(yield* fileSystem.exists(created.worktree.path), true);

        yield* git(cwd, ["worktree", "remove", "--force", created.worktree.path]);
        yield* git(cwd, ["branch", "-D", "feature/custom-dir"]);
        yield* fileSystem.makeDirectory(created.worktree.path);
        const leftover = pathService.join(created.worktree.path, "notes.txt");
        yield* fileSystem.writeFileString(leftover, "my notes");
        const recreated = yield* driver.createWorktree(
          { cwd, path: null, refName: initialBranch, newRefName: "feature/custom-dir" },
          { worktreesDirectory },
        );
        assert.notEqual(recreated.worktree.path, created.worktree.path);
        assert.equal(
          yield* git(recreated.worktree.path, ["branch", "--show-current"]),
          "feature/custom-dir",
        );
        assert.deepEqual(yield* fileSystem.readDirectory(created.worktree.path), ["notes.txt"]);

        const error = yield* driver
          .createWorktree(
            { cwd, path: null, refName: initialBranch, newRefName: "feature/relative-dir" },
            { worktreesDirectory: "relative/worktrees" },
          )
          .pipe(Effect.flip);
        assert.match(error.detail, /must be an absolute folder on this machine/);

        const rootError = yield* driver
          .createWorktree(
            { cwd, path: null, refName: initialBranch, newRefName: "feature/root-dir" },
            { worktreesDirectory: "/" },
          )
          .pipe(Effect.flip);
        assert.match(rootError.detail, /not a drive root/);
      }),
    );

    it.effect(
      "keeps generated paths distinct across branch spellings and equal repository basenames",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* makeTmpDir();
          const worktreesDirectory = yield* makeTmpDir();
          const driver = yield* GitVcsDriver.GitVcsDriver;
          const paths = new Set<string>();
          for (const owner of ["one", "two"]) {
            const cwd = path.join(root, owner, "repository");
            yield* fs.makeDirectory(cwd, { recursive: true });
            const { initialBranch } = yield* initRepoWithCommit(cwd);
            for (const branch of ["feat/a", "feat-a"]) {
              const created = yield* driver.createWorktree(
                { cwd, path: null, refName: initialBranch, newRefName: branch },
                { worktreesDirectory },
              );
              paths.add(created.worktree.path);
              assert.equal(yield* git(created.worktree.path, ["branch", "--show-current"]), branch);
            }
          }
          assert.equal(paths.size, 4);
        }),
    );

    it.effect("keeps generated worktree folders short without changing long branch names", () =>
      Effect.gen(function* () {
        const pathService = yield* Path.Path;
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const worktreesDirectory = yield* makeTmpDir("custom-worktrees-");
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const folders = new Set<string>();
        const branches = [
          `feature/${"a".repeat(90)}/${"b".repeat(90)}/${"c".repeat(90)}`,
          `feature/${"a".repeat(90)}/${"b".repeat(90)}/${"d".repeat(90)}`,
          `feature/${"a".repeat(40)}/5fac`,
          `feature/${"a".repeat(40)}/18828`,
          `${"a".repeat(22)}😀/${"b".repeat(30)}`,
          "😀".repeat(60),
          "界".repeat(80),
          "z".repeat(40),
          "z".repeat(41),
        ];
        for (const branch of branches) {
          const created = yield* driver.createWorktree(
            { cwd, path: null, refName: initialBranch, newRefName: branch },
            { worktreesDirectory },
          );
          const folder = pathService.basename(created.worktree.path);
          assert.isAtMost(Buffer.byteLength(folder), 40);
          assert.equal(yield* git(created.worktree.path, ["branch", "--show-current"]), branch);
          assert.include(
            yield* git(cwd, ["-c", "core.quotePath=false", "worktree", "list", "--porcelain"]),
            `worktree ${created.worktree.path}`,
          );
          folders.add(folder);
        }
        assert.equal(folders.size, branches.length);
      }),
    );

    it.effect("resolves the submodule mode from the option, then exodus.json", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const pathService = yield* Path.Path;

        const nestedRepo = yield* makeTmpDir("git-nested-");
        yield* initRepoWithCommit(nestedRepo);
        yield* writeTextFile(nestedRepo, "NESTED.md", "# nested\n");
        yield* git(nestedRepo, ["add", "."]);
        yield* git(nestedRepo, ["commit", "-m", "nested"]);
        const innerRepo = yield* makeTmpDir("git-inner-");
        yield* initRepoWithCommit(innerRepo);
        yield* writeTextFile(innerRepo, "INNER.md", "# inner\n");
        yield* git(innerRepo, ["submodule", "add", nestedRepo, "nested"]);
        yield* git(innerRepo, ["add", "."]);
        yield* git(innerRepo, ["commit", "-m", "inner"]);

        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        yield* git(cwd, ["submodule", "add", innerRepo, "inner"]);
        yield* git(cwd, ["commit", "-m", "add submodule"]);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const worktreesDir = yield* makeTmpDir("git-worktrees-");

        const createWithMode = Effect.fn(function* (
          fileMode: WorktreeSubmodules,
          branch: string,
          submodules: WorktreeSubmodules | null = null,
        ) {
          yield* writeTextFile(cwd, "exodus.json", `{ "worktreeSubmodules": "${fileMode}" }`);
          yield* git(cwd, ["add", "exodus.json"]);
          yield* git(cwd, ["commit", "--allow-empty", "-m", `submodules: ${fileMode}`]);
          const worktreePath = pathService.join(worktreesDir, branch);
          const disabled = yield* Ref.make<"settings" | "exodus.json" | false>(false);
          yield* driver.createWorktree(
            { cwd, path: worktreePath, refName: initialBranch, newRefName: branch },
            {
              submodules,
              progress: { onSubmodulesDisabled: ({ source }) => Ref.set(disabled, source) },
            },
          );
          return {
            disabled: yield* Ref.get(disabled),
            inner: yield* fileSystem.exists(pathService.join(worktreePath, "inner", "INNER.md")),
            nested: yield* fileSystem.exists(
              pathService.join(worktreePath, "inner", "nested", "NESTED.md"),
            ),
          };
        });

        assert.deepEqual(yield* createWithMode("recursive", "recursive"), {
          disabled: false,
          inner: true,
          nested: true,
        });
        assert.deepEqual(yield* createWithMode("top-level", "top-level"), {
          disabled: false,
          inner: true,
          nested: false,
        });
        assert.deepEqual(yield* createWithMode("recursive", "setting-none", "none"), {
          disabled: "settings",
          inner: false,
          nested: false,
        });
        assert.deepEqual(yield* createWithMode("none", "setting-wins", "top-level"), {
          disabled: false,
          inner: true,
          nested: false,
        });
        assert.deepEqual(yield* createWithMode("none", "none"), {
          disabled: "exodus.json",
          inner: false,
          nested: false,
        });
      }).pipe(withGitFileProtocol),
    );

    it.effect("checks out only the exodus.json sparse patterns in a new worktree", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const pathService = yield* Path.Path;
        const repo = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(repo);
        yield* writeTextFile(repo, "src/app.ts", "export {};\n");
        yield* writeTextFile(repo, "assets/large.bin", "large\n");
        yield* writeTextFile(repo, "sparse-patterns.txt", "/*\n!/assets/\n");
        yield* writeTextFile(
          repo,
          "exodus.json",
          `{ "worktreeSparsePatternsPath": "./sparse-patterns.txt" }`,
        );
        yield* git(repo, ["add", "."]);
        yield* git(repo, ["commit", "-m", "sparse patterns"]);
        yield* git(repo, ["checkout", "-q", "-b", "previous"]);
        yield* git(repo, ["checkout", "-q", initialBranch]);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const worktrees = yield* makeTmpDir("git-worktrees-");
        // A project opened at a subdirectory still reads both files from the repository root.
        const cwd = pathService.join(repo, "src");

        const assertSparse = Effect.fn(function* (worktreePath: string, branch: string) {
          assert.isTrue(yield* fileSystem.exists(pathService.join(worktreePath, "src", "app.ts")));
          assert.isFalse(
            yield* fileSystem.exists(pathService.join(worktreePath, "assets", "large.bin")),
          );
          assert.equal(yield* git(worktreePath, ["sparse-checkout", "list"]), "/*\n!/assets/");
          assert.equal(yield* git(worktreePath, ["branch", "--show-current"]), branch);
        });

        const sparse = pathService.join(worktrees, "sparse");
        yield* driver.createWorktree({
          cwd,
          path: pathService.relative(cwd, sparse),
          refName: initialBranch,
          newRefName: "feature/sparse",
        });
        yield* assertSparse(sparse, "feature/sparse");

        const fromPrevious = pathService.join(worktrees, "from-previous");
        yield* driver.createWorktree({
          cwd,
          path: fromPrevious,
          refName: "-",
          newRefName: "feature/from-previous",
        });
        yield* assertSparse(fromPrevious, "feature/from-previous");
        assert.notInclude(yield* git(repo, ["worktree", "list", "--porcelain"]), "locked");

        // Only the sparse checkout runs the hook, so its failure removes the locked registration.
        yield* writeTextFile(repo, ".git/hooks/post-checkout", "#!/bin/sh\nexit 1\n");
        yield* fileSystem.chmod(pathService.join(repo, ".git/hooks/post-checkout"), 0o755);
        const failed = pathService.join(worktrees, "failed");
        yield* Effect.flip(
          driver.createWorktree({
            cwd,
            path: failed,
            refName: initialBranch,
            newRefName: "feature/failed",
          }),
        );
        assert.isFalse(yield* fileSystem.exists(failed));
        assert.notInclude(yield* git(repo, ["worktree", "list", "--porcelain"]), "feature/failed");
        assert.equal(yield* git(repo, ["branch", "--list", "feature/failed"]), "");
      }),
    );

    it.effect(
      "fails without a worktree when the exodus.json sparse pattern path is not a file",
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const pathService = yield* Path.Path;
          const cwd = yield* makeTmpDir();
          const { initialBranch } = yield* initRepoWithCommit(cwd);
          yield* writeTextFile(cwd, "patterns/keep.txt", "/*\n");
          const driver = yield* GitVcsDriver.GitVcsDriver;
          const worktrees = yield* makeTmpDir("git-worktrees-");
          for (const patternsPath of ["missing.txt", "patterns"]) {
            yield* writeTextFile(
              cwd,
              "exodus.json",
              JSON.stringify({ worktreeSparsePatternsPath: patternsPath }),
            );
            yield* git(cwd, ["add", "."]);
            yield* git(cwd, ["commit", "-m", "missing sparse patterns"]);
            const worktreePath = pathService.join(worktrees, patternsPath);

            const error = yield* Effect.flip(
              driver.createWorktree({
                cwd,
                path: worktreePath,
                refName: initialBranch,
                newRefName: `feature/${patternsPath}`,
              }),
            );

            assert.include(error.detail, patternsPath);
            assert.isFalse(yield* fileSystem.exists(worktreePath));
            assert.notInclude(yield* git(cwd, ["worktree", "list"]), worktreePath);
            assert.equal(yield* git(cwd, ["branch", "--list", `feature/${patternsPath}`]), "");
          }
        }),
    );

    it.effect("still creates the worktree when the base-ref config stays locked", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const pathService = yield* Path.Path;
        const fileSystem = yield* FileSystem.FileSystem;
        const worktreePath = pathService.join(yield* makeTmpDir("git-worktrees-"), "locked-config");
        yield* writeTextFile(cwd, ".git/config.lock", "");
        const driver = yield* GitVcsDriver.GitVcsDriver;

        // The base-ref write retries on the real clock before giving up.
        const created = yield* TestClock.withLive(
          driver.createWorktree({
            cwd,
            path: worktreePath,
            refName: initialBranch,
            newRefName: "feature/locked-config",
            baseRefName: initialBranch,
          }),
        );

        assert.deepEqual(created.worktree, {
          path: worktreePath,
          refName: "feature/locked-config",
        });
        assert.equal(
          yield* git(worktreePath, ["branch", "--show-current"]),
          "feature/locked-config",
        );
        assert.equal(
          yield* fileSystem.readFileString(pathService.join(worktreePath, "README.md")),
          "# test\n",
        );
        assert.equal(
          yield* driver.readConfigValue(worktreePath, "branch.feature/locked-config.t3-merge-base"),
          null,
        );
        assert.equal(yield* fileSystem.exists(pathService.join(cwd, ".git/config.lock")), true);
      }),
    );

    it.effect("reports a rename as done when Git moved the ref but kept the config locked", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        yield* initRepoWithCommit(cwd);
        yield* git(cwd, ["checkout", "-b", "t3/abcd1234"]);
        yield* writeTextFile(cwd, ".git/config.lock", "");
        const driver = yield* GitVcsDriver.GitVcsDriver;

        const renamed = yield* TestClock.withLive(
          driver.renameBranch({ cwd, oldBranch: "t3/abcd1234", newBranch: "t3/fix-login" }),
        );

        assert.equal(renamed.branch, "t3/fix-login");
        assert.equal(yield* git(cwd, ["branch", "--show-current"]), "t3/fix-login");
      }),
    );

    it.effect.each([false, true])(
      "cleans up links left by successful worktree removal, preserving ordinary files: %s",
      (keepFile) =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          const fileSystem = yield* FileSystem.FileSystem;
          const pathService = yield* Path.Path;
          const outside = yield* makeTmpDir("git-worktree-link-target-");
          yield* writeTextFile(outside, "keep.txt", "external target\n");
          const worktreePath = pathService.join(cwd, "leftover");
          const nested = pathService.join(worktreePath, "node_modules");
          yield* fileSystem.makeDirectory(nested, { recursive: true });
          yield* fileSystem.makeDirectory(pathService.join(worktreePath, "empty"));
          NodeFS.symlinkSync(outside, pathService.join(worktreePath, "linked"), "junction");
          NodeFS.symlinkSync(outside, pathService.join(nested, "pkg"), "junction");
          if (keepFile) {
            yield* writeTextFile(worktreePath, "notes/draft.txt", "new work\n");
          }

          // Git removes symlinks on Unix; simulate its successful Windows removal
          // leaving junctions behind so the cleanup is exercised on every platform.
          const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
          const spawner = ChildProcessSpawner.make((command) =>
            ChildProcess.isStandardCommand(command) &&
            command.args.join(" ").includes("worktree remove")
              ? Effect.succeed(makeSuccessfulHandle(""))
              : delegate.spawn(command),
          );
          const driver = yield* makeGitVcsDriverCore().pipe(
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Effect.provide(layerServerConfig),
          );

          yield* driver.removeWorktree({ cwd, path: worktreePath });

          assert.equal(
            yield* fileSystem.readFileString(pathService.join(outside, "keep.txt")),
            "external target\n",
          );
          if (keepFile) {
            assert.deepEqual(yield* fileSystem.readDirectory(worktreePath), ["notes"]);
            assert.equal(
              yield* fileSystem.readFileString(pathService.join(worktreePath, "notes/draft.txt")),
              "new work\n",
            );
          } else {
            assert.equal(yield* fileSystem.exists(worktreePath), false);
          }
        }),
    );

    it.effect("keeps a worktree whose untracked files status is configured to hide", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const pathService = yield* Path.Path;
        const worktreePath = pathService.join(yield* makeTmpDir("git-worktrees-"), "hidden");
        const driver = yield* GitVcsDriver.GitVcsDriver;
        yield* driver.createWorktree({
          cwd,
          path: worktreePath,
          refName: initialBranch,
          newRefName: "feature/hidden",
        });
        yield* git(cwd, ["config", "status.showUntrackedFiles", "no"]);
        yield* writeTextFile(worktreePath, "notes.txt", "draft\n");
        assert.equal(yield* git(worktreePath, ["status", "--porcelain"]), "");

        const result = yield* Effect.result(driver.removeWorktree({ cwd, path: worktreePath }));

        assert.isTrue(Result.isFailure(result));
        const fileSystem = yield* FileSystem.FileSystem;
        assert.equal(
          yield* fileSystem.readFileString(pathService.join(worktreePath, "notes.txt")),
          "draft\n",
        );
      }),
    );

    it.effect.skipIf(!symlinksSupported)(
      "removes a worktree whose .git file git-annex replaced with a symlink, keeping the symlink when refused",
      () =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          const { initialBranch } = yield* initRepoWithCommit(cwd);
          const pathService = yield* Path.Path;
          const worktreePath = pathService.join(yield* makeTmpDir("git-worktrees-"), "annexed");
          const driver = yield* GitVcsDriver.GitVcsDriver;
          yield* driver.createWorktree({
            cwd,
            path: worktreePath,
            refName: initialBranch,
            newRefName: "feature/annexed",
          });
          const gitFile = pathService.join(worktreePath, ".git");
          const adminDir = (yield* git(worktreePath, ["rev-parse", "--absolute-git-dir"])).trim();
          NodeFS.rmSync(gitFile);
          NodeFS.symlinkSync(adminDir, gitFile);
          yield* writeTextFile(worktreePath, "notes.txt", "draft\n");

          const refused = yield* Effect.result(driver.removeWorktree({ cwd, path: worktreePath }));

          assert.isTrue(Result.isFailure(refused));
          assert.isTrue(NodeFS.lstatSync(gitFile).isSymbolicLink());
          assert.equal(NodeFS.realpathSync(gitFile), NodeFS.realpathSync(adminDir));
          NodeFS.rmSync(pathService.join(worktreePath, "notes.txt"));

          yield* driver.removeWorktree({ cwd, path: worktreePath });

          assert.isFalse(NodeFS.existsSync(worktreePath));
          assert.isFalse(NodeFS.existsSync(adminDir));
        }),
    );

    it.effect("leaves a folder alone that only shares the worktree's short name", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const pathService = yield* Path.Path;
        const fileSystem = yield* FileSystem.FileSystem;
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const worktreePath = pathService.join(yield* makeTmpDir("git-worktrees-"), "short");
        yield* driver.createWorktree({
          cwd,
          path: worktreePath,
          refName: initialBranch,
          newRefName: "feature/short",
        });
        // Unrelated to the worktree, but resolving "short" against cwd lands here.
        const outside = yield* makeTmpDir("git-worktree-link-target-");
        const unrelated = pathService.join(cwd, "short");
        NodeFS.mkdirSync(unrelated);
        NodeFS.symlinkSync(outside, pathService.join(unrelated, "linked"), "junction");

        yield* Effect.result(driver.removeWorktree({ cwd, path: "short" }));

        assert.isTrue(NodeFS.lstatSync(pathService.join(unrelated, "linked")).isSymbolicLink());
        assert.equal(yield* fileSystem.exists(worktreePath), true);
      }),
    );

    it.effect("force-removes a worktree without deleting what its junctions point to", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        yield* writeTextFile(cwd, ".gitignore", "node_modules\n");
        yield* git(cwd, ["add", ".gitignore"]);
        yield* git(cwd, ["commit", "-m", "ignore node_modules"]);
        const fileSystem = yield* FileSystem.FileSystem;
        const pathService = yield* Path.Path;
        const outside = yield* makeTmpDir("git-worktree-link-target-");
        yield* writeTextFile(outside, "keep.txt", "keep\n");
        const worktreePath = pathService.join(yield* makeTmpDir("git-worktrees-"), "linked");
        const driver = yield* GitVcsDriver.GitVcsDriver;
        yield* driver.createWorktree({
          cwd,
          path: worktreePath,
          refName: initialBranch,
          newRefName: "feature/linked",
        });
        // Junctions on Windows, the way pnpm links packages; symlinks elsewhere.
        NodeFS.mkdirSync(pathService.join(worktreePath, "node_modules"));
        NodeFS.symlinkSync(
          outside,
          pathService.join(worktreePath, "node_modules", "dep"),
          "junction",
        );
        NodeFS.symlinkSync(outside, pathService.join(worktreePath, "shared"), "junction");

        yield* driver.removeWorktree({ cwd, path: worktreePath, force: true });

        assert.deepEqual(NodeFS.readdirSync(pathService.dirname(worktreePath)), []);
        assert.equal(
          yield* fileSystem.readFileString(pathService.join(outside, "keep.txt")),
          "keep\n",
        );
      }),
    );

    it.effect("keeps the junctions of a worktree that git refuses to remove", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        yield* writeTextFile(cwd, ".gitignore", "node_modules\n");
        yield* git(cwd, ["add", ".gitignore"]);
        yield* git(cwd, ["commit", "-m", "ignore node_modules"]);
        const pathService = yield* Path.Path;
        const outside = yield* makeTmpDir("git-worktree-link-target-");
        const worktreePath = pathService.join(yield* makeTmpDir("git-worktrees-"), "linked");
        const driver = yield* GitVcsDriver.GitVcsDriver;
        yield* driver.createWorktree({
          cwd,
          path: worktreePath,
          refName: initialBranch,
          newRefName: "feature/linked",
        });
        const link = pathService.join(worktreePath, "node_modules");
        NodeFS.symlinkSync(outside, link, "junction");
        yield* writeTextFile(worktreePath, "notes.txt", "draft\n");

        const result = yield* Effect.result(driver.removeWorktree({ cwd, path: worktreePath }));

        assert.isTrue(Result.isFailure(result));
        assert.isTrue(NodeFS.lstatSync(link).isSymbolicLink());
        assert.deepEqual(NodeFS.readdirSync(pathService.dirname(worktreePath)), ["linked"]);
      }),
    );

    it.effect("prunes stale registrations when removing an already-gone worktree", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const pathService = yield* Path.Path;
        const fileSystem = yield* FileSystem.FileSystem;
        const worktreesRoot = yield* makeTmpDir("git-worktrees-");
        const stalePath = pathService.join(worktreesRoot, "stale");
        const driver = yield* GitVcsDriver.GitVcsDriver;

        yield* driver.createWorktree({
          cwd,
          path: stalePath,
          refName: initialBranch,
          newRefName: "feature/stale",
        });
        yield* fileSystem.remove(stalePath, { recursive: true });

        yield* driver.removeWorktree({
          cwd,
          path: pathService.join(worktreesRoot, "never-registered"),
        });

        const registered = yield* git(cwd, ["worktree", "list", "--porcelain"]);
        assert.notInclude(registered, "stale");
      }),
    );
  });

  describe("remote operations", () => {
    it.effect.each([
      {
        configuration: "ordinary",
        fetchRefspecs: ["+refs/heads/*:refs/remotes/origin/*"],
        addsMapping: false,
      },
      {
        configuration: "restricted",
        fetchRefspecs: [
          "+refs/heads/main:refs/remotes/origin/main",
          "+refs/heads/team/*:refs/remotes/origin/team/*",
          "+refs/heads/release/release-*:refs/remotes/origin/release/release-*",
        ],
        addsMapping: true,
      },
    ])(
      "sets a fetched branch's upstream with $configuration fetch configuration",
      ({ fetchRefspecs, addsMapping }) =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          yield* initRepoWithCommit(cwd);
          const remote = yield* makeTmpDir("git-remote-");
          yield* git(remote, ["init", "--bare"]);
          yield* git(cwd, ["remote", "add", "origin", remote]);
          yield* git(cwd, ["config", "--unset-all", "remote.origin.fetch"]);
          for (const refspec of fetchRefspecs) {
            yield* git(cwd, ["config", "--add", "remote.origin.fetch", refspec]);
          }
          const remoteBranch = "feature/example-change";
          const branch = "review/example-change";
          const mapping = `+refs/heads/${remoteBranch}*:refs/remotes/origin/${remoteBranch}*`;
          yield* git(cwd, [
            "push",
            remote,
            "HEAD:refs/heads/main",
            `HEAD:refs/heads/${remoteBranch}`,
          ]);
          const driver = yield* GitVcsDriver.GitVcsDriver;
          yield* driver.fetchRemoteTrackingBranch({ cwd, remoteName: "origin", remoteBranch });
          yield* git(cwd, ["checkout", "--no-track", "-b", branch, `origin/${remoteBranch}`]);

          const input = { cwd, branch, remoteName: "origin", remoteBranch };
          yield* driver.setBranchUpstream(input);
          yield* driver.setBranchUpstream(input);

          assert.equal(
            yield* git(cwd, ["rev-parse", "--abbrev-ref", `${branch}@{upstream}`]),
            `origin/${remoteBranch}`,
          );
          assert.equal(yield* git(cwd, ["config", `branch.${branch}.remote`]), "origin");
          assert.equal(
            yield* git(cwd, ["config", `branch.${branch}.merge`]),
            `refs/heads/${remoteBranch}`,
          );
          assert.deepEqual(
            (yield* git(cwd, ["config", "--get-all", "remote.origin.fetch"])).split("\n"),
            addsMapping ? [...fetchRefspecs, mapping] : fetchRefspecs,
          );
          // A merged PR's head is deleted; later fetches of the remote must keep working.
          yield* git(remote, ["--git-dir", remote, "branch", "-D", remoteBranch]);
          yield* git(cwd, ["fetch", "origin"]);
        }),
    );

    it.effect("creates a worktree from the latest fetched remote commit", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const remote = yield* makeTmpDir("git-remote-");
        const peer = yield* makeTmpDir("git-peer-");
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        yield* git(remote, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "origin", remote]);
        yield* git(cwd, ["push", "-u", "origin", initialBranch]);
        yield* git(remote, ["--git-dir=.", "symbolic-ref", "HEAD", `refs/heads/${initialBranch}`]);
        const beforeFetch = yield* git(cwd, ["rev-parse", `refs/remotes/origin/${initialBranch}`]);

        yield* git(peer, ["clone", remote, "."]);
        yield* git(peer, ["config", "user.email", "test@test.com"]);
        yield* git(peer, ["config", "user.name", "Test"]);
        yield* writeTextFile(peer, "remote-change.txt", "remote\n");
        yield* git(peer, ["add", "remote-change.txt"]);
        yield* git(peer, ["commit", "-m", "remote change"]);
        yield* git(peer, ["push", "origin", initialBranch]);
        const remoteHead = yield* git(peer, ["rev-parse", "HEAD"]);
        assert.notEqual(beforeFetch, remoteHead);

        yield* git(peer, ["push", "origin", "HEAD:refs/heads/unrelated"]);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        yield* driver.fetchRemote({
          cwd,
          remoteName: "origin",
          refName: `origin/${initialBranch}`,
        });
        assert.isFalse(
          yield* driver.remoteBranchExists({ cwd, remoteName: "origin", refName: "unrelated" }),
        );

        assert.equal(
          yield* driver.remoteBranchExists({
            cwd,
            remoteName: "origin",
            refName: initialBranch,
          }),
          true,
        );
        assert.equal(
          yield* driver.remoteBranchExists({
            cwd,
            remoteName: "origin",
            refName: "local-only",
          }),
          false,
        );

        const resolvedBase = yield* driver.resolveRemoteTrackingCommit({
          cwd,
          refName: initialBranch,
          fallbackRemoteName: "origin",
        });
        const explicitlyResolvedBase = yield* driver.resolveRemoteTrackingCommit({
          cwd,
          refName: `origin/${initialBranch}`,
          fallbackRemoteName: "origin",
        });

        assert.deepEqual(resolvedBase, {
          commitSha: remoteHead,
          remoteRefName: `origin/${initialBranch}`,
        });
        assert.deepEqual(explicitlyResolvedBase, resolvedBase);
        assert.equal(yield* git(cwd, ["rev-parse", initialBranch]), beforeFetch);

        const pathService = yield* Path.Path;
        const worktreePath = pathService.join(
          yield* makeTmpDir("git-fetched-worktrees-"),
          "fetched-origin",
        );
        yield* driver.createWorktree({
          cwd,
          path: worktreePath,
          refName: resolvedBase.commitSha,
          newRefName: "t3code/fetched-origin",
          baseRefName: resolvedBase.remoteRefName,
        });

        assert.equal(yield* git(worktreePath, ["rev-parse", "HEAD"]), remoteHead);
        const preview = yield* driver.getReviewDiffPreview({ cwd: worktreePath });
        const comparisonBase = preview.sources.find(
          (source) => source.kind === "branch-range",
        )!.baseRef;
        assert.equal(
          yield* git(worktreePath, ["rev-parse", `${comparisonBase}^{commit}`]),
          remoteHead,
        );
        assert.equal(
          yield* driver.readConfigValue(worktreePath, "branch.t3code/fetched-origin.remote"),
          null,
        );
        const status = yield* driver.statusDetails(worktreePath);
        assert.equal(status.aheadCount, 0);
        assert.equal(status.aheadOfDefaultCount, 0);

        yield* driver.fetchRemote({ cwd, remoteName: "origin", refName: "local-only" });
        assert.isTrue(
          yield* driver.remoteBranchExists({ cwd, remoteName: "origin", refName: "unrelated" }),
        );
      }),
    );

    it.effect("fetches the selected worktree base for Changes", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const fork = yield* makeTmpDir("git-fork-");
        const source = yield* makeTmpDir("git-source-");
        yield* initRepoWithCommit(cwd);
        yield* git(cwd, ["branch", "-M", "stable"]);
        yield* git(fork, ["init", "--bare"]);
        yield* git(source, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "origin", fork]);
        yield* git(cwd, ["remote", "add", "upstream", source]);
        yield* git(cwd, ["push", "origin", "stable"]);
        yield* git(cwd, ["push", "-u", "upstream", "stable:release"]);
        const localHead = yield* git(cwd, ["rev-parse", "HEAD"]);

        yield* writeTextFile(cwd, "fork.txt", "fork-only work\n");
        yield* git(cwd, ["add", "fork.txt"]);
        yield* git(cwd, ["commit", "-m", "fork work"]);
        yield* git(cwd, ["push", "origin", "HEAD:refs/heads/release"]);
        yield* git(cwd, ["reset", "--hard", localHead]);

        // Advance the source without updating this checkout's tracking refs.
        yield* writeTextFile(cwd, "upstream.txt", "upstream-only work\n");
        yield* git(cwd, ["add", "upstream.txt"]);
        yield* git(cwd, ["commit", "-m", "source advance"]);
        const remoteHead = yield* git(cwd, ["rev-parse", "HEAD"]);
        yield* git(source, ["--git-dir=.", "fetch", cwd, "stable:refs/heads/release"]);
        yield* git(cwd, ["reset", "--hard", localHead]);
        const driver = yield* GitVcsDriver.GitVcsDriver;

        const fetched = yield* driver.fetchWorktreeBaseCommit({ cwd, refName: "stable" });
        assert.deepEqual(fetched, {
          commitSha: remoteHead,
          remoteRefName: "upstream/release",
        });
        yield* git(cwd, ["update-ref", "-d", "refs/remotes/upstream/release"]);
        assert.deepEqual(
          yield* driver.fetchWorktreeBaseCommit({ cwd, refName: "upstream/release" }),
          { commitSha: remoteHead, remoteRefName: "upstream/release" },
        );
        yield* git(cwd, ["branch", "--unset-upstream", "stable"]);
        assert.deepEqual(yield* driver.fetchWorktreeBaseCommit({ cwd, refName: "stable" }), {
          commitSha: localHead,
          remoteRefName: "origin/stable",
        });
        assert.equal(yield* git(cwd, ["rev-parse", "stable"]), localHead);

        const path = yield* Path.Path;
        const worktreePath = path.join(yield* makeTmpDir("git-worktrees-"), "feature");
        yield* driver.createWorktree({
          cwd,
          path: worktreePath,
          refName: fetched!.commitSha,
          newRefName: "feature/from-upstream",
          baseRefName: `refs/remotes/${fetched!.remoteRefName}`,
        });
        assert.equal(yield* git(worktreePath, ["rev-parse", "HEAD"]), remoteHead);
        yield* writeTextFile(worktreePath, "feature.txt", "feature work\n");
        yield* git(worktreePath, ["add", "feature.txt"]);
        yield* git(worktreePath, ["commit", "-m", "feature work"]);

        const preview = yield* driver.getReviewDiffPreview({ cwd: worktreePath });
        const changes = preview.sources.find((source) => source.kind === "branch-range")!;
        assert.deepStrictEqual(changes.files, [
          {
            path: "feature.txt",
            previousPath: null,
            changeType: "new",
            additions: 1,
            deletions: 0,
          },
        ]);
        assert.include(changes.diff, "+feature work");
        assert.notInclude(changes.diff, "upstream-only work");
        const status = yield* driver.statusDetailsLocal(worktreePath, {
          includeBranchChanges: true,
        });
        assert.strictEqual(status.aheadCount, 1);
        assert.strictEqual(status.branchChanges?.insertions, 1);
        assert.strictEqual(status.branchChanges?.deletions, 0);
        // gh pr create consumes this setting verbatim as the hosted target branch.
        assert.equal(
          yield* driver.readConfigValue(worktreePath, "branch.feature/from-upstream.t3-merge-base"),
          "release",
        );
        assert.equal(changes.baseRef, "upstream/release");
      }),
    );

    it.effect("does not use a deleted remote worktree base's stale tracking commit", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const remote = yield* makeTmpDir("git-remote-");
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        yield* git(remote, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "origin", remote]);
        yield* git(cwd, ["push", "-u", "origin", `${initialBranch}:release`]);
        yield* git(remote, ["--git-dir=.", "update-ref", "-d", "refs/heads/release"]);
        const driver = yield* GitVcsDriver.GitVcsDriver;

        assert.equal(
          yield* git(cwd, ["rev-parse", "refs/remotes/origin/release"]),
          yield* git(cwd, ["rev-parse", "HEAD"]),
        );
        assert.isNull(yield* driver.fetchWorktreeBaseCommit({ cwd, refName: initialBranch }));
        yield* git(cwd, ["remote", "remove", "origin"]);
        assert.isNull(yield* driver.fetchWorktreeBaseCommit({ cwd, refName: initialBranch }));
      }),
    );

    it.effect("fetches a worktree base without downloading tags", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const remote = yield* makeTmpDir("git-remote-");
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        yield* git(remote, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "origin", remote]);
        yield* git(cwd, ["push", "-u", "origin", initialBranch]);
        const localHead = yield* git(cwd, ["rev-parse", "HEAD"]);
        yield* git(cwd, ["commit", "--allow-empty", "-m", "tagged release"]);
        const remoteHead = yield* git(cwd, ["rev-parse", "HEAD"]);
        yield* git(cwd, ["tag", "v1"]);
        yield* git(cwd, ["push", "origin", initialBranch, "v1"]);
        yield* git(cwd, ["tag", "-d", "v1"]);
        yield* git(cwd, ["reset", "--hard", localHead]);
        yield* git(cwd, ["update-ref", "-d", `refs/remotes/origin/${initialBranch}`]);
        const driver = yield* GitVcsDriver.GitVcsDriver;

        assert.deepEqual(yield* driver.fetchWorktreeBaseCommit({ cwd, refName: initialBranch }), {
          commitSha: remoteHead,
          remoteRefName: `origin/${initialBranch}`,
        });
        assert.equal(yield* git(cwd, ["tag", "--list", "v1"]), "");
      }),
    );

    it.effect("fetches the remote a caller already resolved for the worktree base", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const remote = yield* makeTmpDir("git-remote-");
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        yield* git(remote, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "origin", remote]);
        yield* git(cwd, ["push", "origin", initialBranch]);
        const head = yield* git(cwd, ["rev-parse", "HEAD"]);
        const driver = yield* GitVcsDriver.GitVcsDriver;

        assert.isNull(yield* driver.fetchWorktreeBaseCommit({ cwd, refName: "unpublished" }));
        assert.deepEqual(
          yield* driver.fetchWorktreeBaseCommit({
            cwd,
            refName: "unpublished",
            remote: { remoteName: "origin", branchName: initialBranch },
          }),
          { commitSha: head, remoteRefName: `origin/${initialBranch}` },
        );
      }),
    );

    it.effect("fails instead of falling back when the worktree base remote is unreachable", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        yield* git(cwd, ["remote", "add", "origin", `${cwd}/missing.git`]);
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const error = yield* driver
          .fetchWorktreeBaseCommit({ cwd, refName: initialBranch })
          .pipe(Effect.flip);
        assert.equal(error._tag, "GitCommandError");
      }),
    );

    it.effect.each([false, true])(
      "pushes with upstream setup and skips when already up to date (autoSetupMerge=%s)",
      (autoSetupMerge) =>
        Effect.gen(function* () {
          const cwd = yield* makeTmpDir();
          const remote = yield* makeTmpDir("git-remote-");
          const { initialBranch } = yield* initRepoWithCommit(cwd);
          if (autoSetupMerge) {
            yield* git(cwd, ["config", "branch.autoSetupMerge", "always"]);
          }
          yield* git(remote, ["init", "--bare"]);
          yield* git(cwd, ["remote", "add", "origin", remote]);
          yield* (yield* GitVcsDriver.GitVcsDriver).createRef({
            cwd,
            refName: "feature/push",
          });
          yield* (yield* GitVcsDriver.GitVcsDriver).switchRef({
            cwd,
            refName: "feature/push",
          });
          yield* writeTextFile(cwd, "feature.txt", "feature\n");
          yield* git(cwd, ["add", "-A"]);
          yield* (yield* GitVcsDriver.GitVcsDriver).commit(cwd, "Add feature", "");

          const driver = yield* GitVcsDriver.GitVcsDriver;
          if (autoSetupMerge) {
            assert.equal(yield* driver.readConfigValue(cwd, "branch.feature/push.remote"), ".");
            assert.equal(
              yield* driver.readConfigValue(cwd, "branch.feature/push.merge"),
              `refs/heads/${initialBranch}`,
            );
          }

          const pushed = yield* (yield* GitVcsDriver.GitVcsDriver).pushCurrentBranch(cwd, null);
          assert.deepInclude(pushed, {
            status: "pushed",
            branch: "feature/push",
            setUpstream: true,
          });
          assert.equal(
            yield* git(cwd, ["rev-parse", "--abbrev-ref", "@{upstream}"]),
            "origin/feature/push",
          );

          if (autoSetupMerge) {
            assert.equal(
              yield* driver.readConfigValue(cwd, "branch.feature/push.t3-merge-base"),
              initialBranch,
            );
            assert.equal(
              yield* driver.readConfigValue(cwd, "branch.feature/push.t3-merge-base-ref"),
              `refs/heads/${initialBranch}`,
            );
          }

          const skipped = yield* (yield* GitVcsDriver.GitVcsDriver).pushCurrentBranch(cwd, null);
          assert.deepInclude(skipped, {
            status: "skipped_up_to_date",
            branch: "feature/push",
          });
        }),
    );
  });
});

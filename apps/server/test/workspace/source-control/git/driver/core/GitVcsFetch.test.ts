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
  gitVcsDriverCoreFixtureSh,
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


it.effect("retries a fetch that lost a ref update to another Git process", () =>
  Effect.gen(function* () {
    const attempts = yield* Ref.make(0);
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.gen(function* () {
        if (!ChildProcess.isStandardCommand(command))
          return yield* Effect.die("expected Git command");
        if (command.args[0] !== "fetch") return makeNonRepositoryHandle();
        const attempt = yield* Ref.updateAndGet(attempts, (count) => count + 1);
        if (attempt > 1) return makeSuccessfulHandle("");
        return ChildProcessSpawner.makeHandle({
          ...makeNonRepositoryHandle(),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(1)),
          stderr: Stream.encodeText(
            Stream.make(
              "error: fetching ref refs/remotes/origin/main failed: incorrect old value provided",
            ),
          ),
        });
      }),
    );
    const driver = yield* makeGitVcsDriverCore().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    const cwd = yield* makeTmpDir();
    yield* driver.fetchRemote({ cwd, remoteName: "origin", refName: "main" });
    assert.equal(yield* Ref.get(attempts), 2);
  }).pipe(
    Effect.provide(
      layerServerConfig.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.effect("does not fetch for status when the branch tracks a local branch", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fetches: Array<ReadonlyArray<string>> = [];
      const spawner = ChildProcessSpawner.make((command) => {
        if (ChildProcess.isStandardCommand(command) && command.args.includes("fetch")) {
          fetches.push(command.args.map(String));
        }
        return delegate.spawn(command);
      });
      const driver = yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      const cwd = yield* makeTmpDir();
      const remote = yield* makeTmpDir("git-vcs-driver-remote-");
      yield* initRepoWithCommit(cwd);
      yield* git(remote, ["init", "--bare"]);
      yield* git(cwd, ["remote", "add", "feature", remote]);
      yield* git(cwd, ["branch", "feature/base"]);
      yield* git(cwd, ["checkout", "-b", "stacked", "--track", "feature/base"]);

      const status = yield* driver.statusDetailsRemote(cwd);

      assert.equal(status.upstreamRef, "feature/base");
      assert.deepStrictEqual(fetches, []);
    }),
  ).pipe(Effect.provide(layerTest)),
);

it.effect("does not fetch for status when the automatic fetch interval is zero", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fetches: Array<ReadonlyArray<string>> = [];
      const spawner = ChildProcessSpawner.make((command) => {
        if (ChildProcess.isStandardCommand(command) && command.args.includes("fetch")) {
          fetches.push(command.args.map(String));
        }
        return delegate.spawn(command);
      });
      const driver = yield* makeGitVcsDriverCore().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(VcsAutomaticFetchInterval, Effect.succeed(Duration.zero)),
      );
      const cwd = yield* makeTmpDir();
      const remote = yield* makeTmpDir("git-vcs-driver-remote-");
      const { initialBranch } = yield* initRepoWithCommit(cwd);
      yield* git(remote, ["init", "--bare"]);
      yield* git(cwd, ["remote", "add", "origin", remote]);
      yield* git(cwd, ["push", "--set-upstream", "origin", initialBranch]);

      yield* driver.statusDetails(cwd);
      const status = yield* driver.statusDetailsRemote(cwd);

      assert.equal(status.upstreamRef, `origin/${initialBranch}`);
      assert.deepStrictEqual(fetches, []);
    }),
  ).pipe(Effect.provide(layerTest)),
);

it.effect("lets a worktree checkout that is still working run past five minutes", () =>
  Effect.gen(function* () {
    const checkoutStarted = yield* Deferred.make<void>();
    const checkoutFinished = yield* Deferred.make<void>();
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.gen(function* () {
        if (!ChildProcess.isStandardCommand(command))
          return yield* Effect.die("expected Git command");
        if (!command.args.includes("worktree") || command.args.includes("-h"))
          return makeSuccessfulHandle("");
        yield* Deferred.succeed(checkoutStarted, undefined);
        return ChildProcessSpawner.makeHandle({
          ...makeSuccessfulHandle(""),
          exitCode: Deferred.await(checkoutFinished).pipe(
            Effect.as(ChildProcessSpawner.ExitCode(0)),
          ),
          stderr: Stream.encodeText(
            Stream.concat(
              Stream.make("Updating files:  40% (49052/122629)\n"),
              Stream.fromEffect(
                Deferred.await(checkoutFinished).pipe(
                  Effect.as("Updating files: 100% (122629/122629), done.\n"),
                ),
              ),
            ),
          ),
        });
      }),
    );
    const driver = yield* makeGitVcsDriverCore().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    const path = yield* Path.Path;
    const cwd = yield* makeTmpDir();
    const worktreePath = path.join(cwd, "worktree");

    const creation = yield* driver
      .createWorktree({ cwd, refName: "main", newRefName: "t3/slow-checkout", path: worktreePath })
      .pipe(Effect.forkChild);
    yield* Deferred.await(checkoutStarted);
    yield* TestClock.adjust("6 minutes");
    yield* Deferred.succeed(checkoutFinished, undefined);

    const result = yield* Fiber.join(creation);
    assert.equal(result.worktree.path, worktreePath);
    assert.equal(result.worktree.refName, "t3/slow-checkout");
  }).pipe(
    Effect.provide(
      layerServerConfig.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.effect("cancels a slow submodule checkout without reporting best-effort success", () =>
  Effect.gen(function* () {
    const updateStarted = yield* Deferred.make<void>();
    const updateStopped = yield* Deferred.make<void>();
    const finished = yield* Ref.make<ReadonlyArray<{ ok: boolean; detail: string | null }>>([]);
    const claimed = yield* Ref.make<string | null>(null);
    const spawner = ChildProcessSpawner.make((command) => {
      if (
        ChildProcess.isStandardCommand(command) &&
        command.args[0] === "submodule" &&
        command.args[1] === "update"
      ) {
        return Effect.acquireRelease(
          Effect.succeed(
            ChildProcessSpawner.makeHandle({
              ...makeSuccessfulHandle(""),
              exitCode: Deferred.succeed(updateStarted, undefined).pipe(
                Effect.andThen(Effect.never),
              ),
            }),
          ),
          () => Deferred.succeed(updateStopped, undefined),
        );
      }
      return Effect.succeed(makeSuccessfulHandle(""));
    });
    const driver = yield* makeGitVcsDriverCore().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    const cwd = yield* makeTmpDir();
    const path = yield* Path.Path;
    const worktreePath = path.join(cwd, "worktree");
    yield* writeTextFile(worktreePath, ".gitmodules", "");
    const creation = yield* driver
      .createWorktree(
        { cwd, refName: "main", newRefName: "bugfix/cancel-submodules", path: worktreePath },
        {
          progress: {
            onWorktreeClaimed: (value) => Ref.set(claimed, value),
            onSubmodulesFinished: (result) => Ref.update(finished, (items) => [...items, result]),
          },
        },
      )
      .pipe(Effect.forkChild);
    yield* Deferred.await(updateStarted);
    yield* TestClock.adjust("6 minutes");
    yield* Fiber.interrupt(creation);
    const exit = yield* Fiber.await(creation);
    assert.isTrue(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause));
    assert.isTrue(yield* Deferred.isDone(updateStopped));
    assert.equal(yield* Ref.get(claimed), worktreePath);
    assert.isEmpty(yield* Ref.get(finished));
  }).pipe(
    Effect.provide(
      layerServerConfig.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

// regression: #18537 the fetch before creating a worktree outgrew the 30s default
it.effect.each(["healthy", "hung"] as const)("bounds a %s remote fetch at five minutes", (fetch) =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const finished = yield* Deferred.make<void>();
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.succeed(
        ChildProcess.isStandardCommand(command) && command.args[0] === "fetch"
          ? ChildProcessSpawner.makeHandle({
              ...makeSuccessfulHandle(""),
              exitCode: Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Deferred.await(finished)),
                Effect.as(ChildProcessSpawner.ExitCode(0)),
              ),
            })
          : makeNonRepositoryHandle(),
      ),
    );
    const driver = yield* makeGitVcsDriverCore().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    const fetching = yield* driver
      .fetchRemote({ cwd: yield* makeTmpDir(), remoteName: "origin" })
      .pipe(Effect.result, Effect.forkChild({ startImmediately: true }));
    yield* Deferred.await(started);
    yield* TestClock.adjust("31 seconds");
    if (fetch === "healthy") yield* Deferred.succeed(finished, undefined);
    else {
      yield* TestClock.adjust("268 seconds");
      assert.isUndefined(fetching.pollUnsafe());
      yield* TestClock.adjust("1 second");
    }

    const result = yield* Fiber.join(fetching);
    assert.equal(
      Result.isFailure(result) ? result.failure.detail : "fetched",
      fetch === "healthy" ? "fetched" : "Git command timed out.",
    );
  }).pipe(
    Effect.provide(
      layerServerConfig.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.layer(layerTest)("GitVcsDriver fetch integration", (it) => {
    it.effect("leaves FETCH_HEAD to the user's own pulls in background upstream fetches", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const remote = yield* makeTmpDir("git-vcs-driver-remote-");
        const updater = yield* makeTmpDir("git-vcs-driver-updater-");
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        yield* git(remote, ["init", "--bare"]);
        yield* git(cwd, ["remote", "add", "origin", remote]);
        yield* git(cwd, ["push", "-u", "origin", initialBranch]);

        yield* git(updater, ["clone", remote, "."]);
        yield* git(updater, ["config", "user.email", "test@test.com"]);
        yield* git(updater, ["config", "user.name", "Test"]);
        yield* writeTextFile(updater, "remote.txt", "remote\n");
        yield* git(updater, ["add", "remote.txt"]);
        yield* git(updater, ["commit", "-m", "remote commit"]);
        yield* git(updater, ["push", "origin", initialBranch]);
        const fetchHeadPath = (yield* Path.Path).join(cwd, ".git", "FETCH_HEAD");
        assert.equal(NodeFS.existsSync(fetchHeadPath), false);

        const status = yield* (yield* GitVcsDriver.GitVcsDriver).statusDetailsRemote(cwd);

        assert.equal(status.behindCount, 1);
        assert.equal(
          NodeFS.existsSync(fetchHeadPath),
          false,
          "background status fetch wrote .git/FETCH_HEAD, which an overlapping `git pull` merges from",
        );
      }),
    );

    // Cutting a transfer short takes a shell `upload-pack` wrapper.
    describe.skipIf(HostProcess.Platform.defaultValue() === "win32")(
      "background upstream fetch objects",
      () => {
        it.effect.each([
          { transfer: "cut short", unpackLimit: "1", behindCount: 0 },
          { transfer: "complete as a pack", unpackLimit: "1", behindCount: 1 },
          { transfer: "complete as loose objects", unpackLimit: "100", behindCount: 1 },
          { transfer: "followed by a push", unpackLimit: "100", behindCount: 0 },
        ] as const)(
          "leaves only finished objects after a background upstream fetch that is $transfer",
          ({ transfer, unpackLimit, behindCount }) =>
            Effect.gen(function* () {
              const path = yield* Path.Path;
              const cwd = yield* makeTmpDir();
              const remote = yield* makeTmpDir("git-vcs-driver-remote-");
              const updater = yield* makeTmpDir("git-vcs-driver-updater-");
              const { initialBranch } = yield* initRepoWithCommit(cwd);
              yield* git(remote, ["init", "--bare"]);
              yield* git(cwd, ["remote", "add", "origin", remote]);
              yield* git(cwd, ["push", "-u", "origin", initialBranch]);

              yield* git(updater, ["clone", remote, "."]);
              yield* git(updater, ["config", "user.email", "test@test.com"]);
              yield* git(updater, ["config", "user.name", "Test"]);
              const incompressible = new Uint8Array(150_000);
              for (let index = 0, state = 1; index < incompressible.length; index++) {
                state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
                incompressible[index] = state >>> 16;
              }
              NodeFS.writeFileSync(path.join(updater, "remote.bin"), incompressible);
              yield* git(updater, ["add", "remote.bin"]);
              yield* git(updater, ["commit", "-m", "remote commit"]);
              yield* git(updater, ["push", "origin", initialBranch]);
              NodeFS.writeFileSync(path.join(updater, "pushed.bin"), incompressible.reverse());
              yield* git(updater, ["add", "pushed.bin"]);
              yield* git(updater, ["commit", "-m", "pushed between connections"]);
              yield* git(updater, ["push", "origin", "HEAD:refs/pending/push"]);

              // The first transfer is whole and the branch may move right after it. The fetch
              // that moves the refs then meets a remote its download did not see, and must not
              // point a ref at the push: nothing has put those objects in the repository.
              const served = path.join(remote, "served");
              if (transfer === "cut short") NodeFS.writeFileSync(served, "");
              const push =
                transfer === "followed by a push"
                  ? `git --git-dir='${remote}' update-ref refs/heads/${initialBranch} refs/pending/push;`
                  : "";
              const later =
                transfer === "followed by a push" ? "" : "| dd bs=1 count=50000 2>/dev/null";
              yield* git(cwd, [
                "config",
                "remote.origin.uploadpack",
                `f() { if [ -e '${served}' ]; then git upload-pack "$@" ${later}; else : > '${served}'; git upload-pack "$@"; ${push} fi; }; f`,
              ]);
              yield* git(cwd, ["config", "fetch.unpackLimit", unpackLimit]);
              const objects = path.join(cwd, ".git", "objects");
              NodeFS.writeFileSync(path.join(objects, "pack", "tmp_pack_other"), "another fetch");

              const status = yield* (yield* GitVcsDriver.GitVcsDriver).statusDetailsRemote(cwd);

              assert.equal(status.behindCount, behindCount);
              assert.deepEqual(
                [...NodeFS.readdirSync(objects), ...NodeFS.readdirSync(path.join(objects, "pack"))]
                  .filter((name) => name.startsWith("tmp_"))
                  .toSorted(),
                ["tmp_pack_other"],
              );
            }),
        );
      },
    );

    it.effect("uses origin HEAD for default-branch detection with a non-origin upstream", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const origin = yield* makeTmpDir("git-vcs-driver-origin-");
        const upstream = yield* makeTmpDir("git-vcs-driver-upstream-");
        yield* initRepoWithCommit(cwd);
        yield* git(origin, ["init", "--bare"]);
        yield* git(upstream, ["init", "--bare"]);
        yield* git(cwd, ["branch", "-M", "main"]);
        yield* git(cwd, ["remote", "add", "origin", origin]);
        yield* git(cwd, ["remote", "add", "upstream", upstream]);
        yield* git(cwd, ["push", "origin", "main"]);
        yield* git(cwd, ["push", "upstream", "main"]);
        yield* git(cwd, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
        yield* git(cwd, ["checkout", "-b", "release"]);
        yield* writeTextFile(cwd, "release.txt", "release\n");
        yield* git(cwd, ["add", "release.txt"]);
        yield* git(cwd, ["commit", "-m", "release commit"]);
        yield* git(cwd, ["push", "-u", "upstream", "release"]);
        yield* git(cwd, [
          "symbolic-ref",
          "refs/remotes/upstream/HEAD",
          "refs/remotes/upstream/release",
        ]);

        const status = yield* (yield* GitVcsDriver.GitVcsDriver).statusDetailsRemote(cwd);

        assert.equal(status.branch, "release");
        assert.equal(status.upstreamRef, "upstream/release");
        assert.equal(status.isDefaultBranch, false);
      }),
    );

    it.effect("does not report a default branch the remote deleted after the clone", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const remote = yield* makeTmpDir("git-vcs-driver-origin-");
        yield* initRepoWithCommit(cwd);
        yield* git(remote, ["init", "--bare"]);
        yield* git(cwd, ["branch", "-M", "development"]);
        yield* git(cwd, ["remote", "add", "origin", remote]);
        yield* git(cwd, ["push", "origin", "development", "development:main"]);
        yield* git(cwd, ["remote", "set-head", "origin", "development"]);
        yield* git(remote, ["--git-dir=.", "symbolic-ref", "HEAD", "refs/heads/main"]);
        yield* git(cwd, ["push", "origin", "--delete", "development"]);
        yield* git(cwd, ["fetch", "--prune", "origin"]);

        const driver = yield* GitVcsDriver.GitVcsDriver;
        const defaultBranch = yield* driver.resolveDefaultBranchName(cwd, "origin");

        assert.notEqual(defaultBranch, "development");
        for (const refName of ["origin/HEAD", "HEAD~1", "main^", "@{-1}", "-", ":/fix"])
          assert.isNull(yield* driver.resolveWorktreeBaseRemote({ cwd, refName }));
        assert.deepEqual(
          yield* driver.resolveWorktreeBaseRemote({ cwd, refName: "feature/a\u00a0b" }),
          { remoteName: "origin", branchName: "feature/a\u00a0b" },
        );
      }),
    );

    it.effect.each(["checkout", "bare-backed worktree"] as const)(
      "uses the only remote's HEAD for default-branch detection without origin in a %s",
      (layout) =>
        Effect.gen(function* () {
          const driver = yield* GitVcsDriver.GitVcsDriver;
          const path = yield* Path.Path;
          const source = yield* makeTmpDir();
          const remote = yield* makeTmpDir("git-vcs-driver-github-");
          yield* initRepoWithCommit(source);
          yield* git(remote, ["init", "--bare"]);
          yield* git(source, ["branch", "-M", "trunk"]);
          yield* git(source, ["remote", "add", "github", remote]);
          yield* git(source, ["push", "-u", "github", "trunk"]);
          let cwd = source;
          if (layout === "bare-backed worktree") {
            const container = yield* makeTmpDir("git-vcs-driver-bare-");
            const gitDirArgs = ["--git-dir", path.join(container, "repo.git")];
            cwd = path.join(container, "trunk");
            yield* git(container, ["init", "--bare", "repo.git"]);
            yield* git(container, [...gitDirArgs, "config", "user.email", "test@test.com"]);
            yield* git(container, [...gitDirArgs, "config", "user.name", "Test"]);
            yield* git(container, [...gitDirArgs, "remote", "add", "github", remote]);
            yield* git(container, [...gitDirArgs, "fetch", "github"]);
            yield* git(container, [
              ...gitDirArgs,
              "worktree",
              "add",
              "--track",
              "-b",
              "trunk",
              cwd,
              "github/trunk",
            ]);
          }
          yield* git(cwd, [
            "symbolic-ref",
            "refs/remotes/github/HEAD",
            "refs/remotes/github/trunk",
          ]);

          assert.isTrue((yield* driver.statusDetailsLocal(cwd)).isDefaultBranch);
          const remoteStatus = yield* driver.statusDetailsRemote(cwd);
          assert.equal(remoteStatus.defaultBranch, "trunk");
          assert.isTrue(remoteStatus.isDefaultBranch);

          yield* git(cwd, ["remote", "add", "origin", remote]);
          assert.isNull((yield* driver.statusDetailsRemote(cwd)).defaultBranch);
        }),
    );

    it.effect("makes background upstream status fetches non-interactive", () =>
      Effect.gen(function* () {
        const cwd = yield* makeTmpDir();
        const tempDir = yield* makeTmpDir("git-vcs-driver-ssh-env-");
        const { initialBranch } = yield* initRepoWithCommit(cwd);
        const fileSystem = yield* FileSystem.FileSystem;
        const pathService = yield* Path.Path;
        const sshLogPath = pathService.join(tempDir, "ssh-env.txt");
        const sshWrapperPath = yield* pathService.fromFileUrl(
          gitVcsDriverCoreFixtureSh,
        );

        yield* git(cwd, ["remote", "add", "origin", "ssh://example.invalid/repo.git"]);
        yield* git(cwd, ["update-ref", `refs/remotes/origin/${initialBranch}`, "HEAD"]);
        yield* git(cwd, ["branch", "--set-upstream-to", `origin/${initialBranch}`]);

        yield* Effect.gen(function* () {
          yield* (yield* GitVcsDriver.GitVcsDriver).statusDetails(cwd);

          assert.deepEqual((yield* fileSystem.readFileString(sshLogPath)).trim().split(/\r?\n/), [
            "GCM_INTERACTIVE=never",
            "GIT_ASKPASS=",
            "GIT_TERMINAL_PROMPT=0",
            "SSH_ASKPASS=",
            "SSH_ASKPASS_REQUIRE=never",
          ]);
        }).pipe(
          Effect.provideService(HostProcess.Environment, {
            ...(yield* HostProcess.Environment),
            GIT_SSH: sshWrapperPath,
            GCM_INTERACTIVE: "always",
            GIT_ASKPASS: "git-askpass",
            GIT_TERMINAL_PROMPT: "1",
            SSH_ASKPASS: "ssh-askpass",
            SSH_ASKPASS_REQUIRE: "force",
            // Must not start with EXODUS_, which VcsProcess scrubs from git subprocesses.
            VCS_TEST_SSH_ASKPASS_LOG: sshLogPath,
          }),
        );
      }),
    );

});

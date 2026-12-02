import { layerWorkspaceThreadRecords } from "../../../../../src/composition/runtime/runtimePorts.ts";
import { WorkspaceTextGeneration } from "../../../../../src/workspace/source-control/forge/workspaceTextGeneration.ts";
import * as BackgroundPolicy from "../../../../../src/host/perception/BackgroundPolicy.ts";
import * as VcsStatusBroadcaster from "../../../../../src/workspace/source-control/git/status/VcsStatusBroadcaster.ts";
import {
  SourceControlProviderKind,
  GitCommandError,
  SourceControlProviderError as SourceControlProviderFailure,
  TextGenerationError,
  type PullRequestActionInput,
  type ChangeRequest,
  type GitActionProgressEvent,
  type GitPreparePullRequestThreadInput,
} from "@exodus/contracts/workspace";
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeChildProcess from "node:child_process";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as HostProcess from "@exodus/shared/HostProcess";
import { ChildProcessSpawner } from "effect/process";
import { expect } from "vite-plus/test";
import type { ModelSelection } from "@exodus/contracts/execution";

import { DEFAULT_SERVER_SETTINGS } from "@exodus/contracts/host";
import {
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as TextGeneration from "../../../../../src/execution/provider/text-generation/TextGeneration.ts";
import { fromRunner, decodeJsonReply } from "@exodus/provider-core/server/textGenerationOperations";
import * as GitVcsDriver from "../../../../../src/workspace/source-control/git/driver/GitVcsDriver.ts";
import * as VcsProcess from "../../../../../src/workspace/source-control/git/driver/VcsProcess.ts";
import * as VcsDriverRegistry from "../../../../../src/workspace/source-control/git/driver/VcsDriverRegistry.ts";
import * as VcsProjectConfig from "../../../../../src/workspace/source-control/git/driver/VcsProjectConfig.ts";
import * as GitWorkflowService from "../../../../../src/workspace/source-control/git/workflows/GitWorkflowService.ts";
import type {
  SourceControlProvider,
  SourceControlRefSelector,
} from "@exodus/source-control-core/server/SourceControlProvider";
import * as SourceControlProviderRegistry from "../../../../../src/workspace/source-control/forge/SourceControlProviderRegistry.ts";
import * as ServerConfig from "../../../../../src/platform/config/ServerConfig.ts";
import * as ProjectionStore from "../../../../../src/execution/engine/projection/ProjectionStore.ts";
import * as ProjectStore from "../../../../../src/workspace/project/store/ProjectStore.ts";
import * as PullRequestService from "../../../../../src/workspace/source-control/pull-request/core/PullRequestService.ts";
import * as SqlitePersistence from "../../../../../src/platform/sqlite/Sqlite.ts";
import * as ProjectSetupScriptRunner from "../../../../../src/workspace/project/worktrees/ProjectSetupScriptRunner.ts";
import * as ServerSettings from "../../../../../src/host/settings/serverSettings.ts";
import * as GitManager from "../../../../../src/workspace/source-control/git/workflows/GitManager.ts";

import {
  asThreadId,
  configureRemote,
  configureVisibleRemoteUrlWithLocalRewrite,
  createBareRemote,
  createFakeSourceControlProvider,
  createTextGeneration,
  created,
  initRepo,
  layerGitManagerTest,
  listed,
  listedSelectors,
  makeDirectory,
  makeManager,
  makeTempDir,
  preparePullRequestThread,
  removePath,
  runGit,
  runStackedAction,
  type FakeChangeRequest,
} from "./GitManagerHarness.ts";


it.layer(layerGitManagerTest)('GitManager status lookup', (it) => {
  it.effect("branch PR lookup notifies linked threads when draft status changes", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/draft-status"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/draft-status"]);
      const drafts = [false, true, true, false, false, true];
      const pullRequest: FakeChangeRequest = {
        number: 1,
        title: "Draft status",
        url: "https://github.com/pingdotgg/codething-mvp/pull/1",
        baseRefName: "main",
        headRefName: "feature/draft-status",
        state: "open",
      };
      const { manager } = yield* makeManager({
        providerScenario: {
          prListSequence: [
            ...drafts.map((isDraft) => [{ ...pullRequest, isDraft }]),
            [
              {
                ...pullRequest,
                number: 2,
                url: "https://github.com/pingdotgg/codething-mvp/pull/2",
                state: "merged",
              },
            ],
          ],
        },
      });
      const changes = yield* manager.subscribePullRequestStateChanges;
      for (const isDraft of drafts) {
        const pr = yield* manager.branchPullRequest(
          { cwd: repoDir, branch: "feature/draft-status" },
          { refresh: true },
        );
        expect(pr?.isDraft === true).toBe(isDraft);
      }
      // A different PR ends collection without waiting on a background stream consumer.
      yield* manager.branchPullRequest(
        { cwd: repoDir, branch: "feature/draft-status" },
        { refresh: true },
      );
      const events = yield* Stream.runCollect(
        changes.pipe(Stream.takeUntil((event) => event.number === 2, { excludeLast: true })),
      );
      expect(events).toEqual([
        { host: "github.com", repository: "pingdotgg/codething-mvp", number: 1 },
        { host: "github.com", repository: "pingdotgg/codething-mvp", number: 1 },
        { host: "github.com", repository: "pingdotgg/codething-mvp", number: 1 },
      ]);
    }),
  );

  it.effect("a settled branch PR is rechecked only when the branch moves or every 15 minutes", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/settled"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/settled"]);
      const pullRequest = (number: number, state: "open" | "merged"): FakeChangeRequest => ({
        number,
        title: "Settled",
        url: `https://github.com/pingdotgg/codething-mvp/pull/${number}`,
        baseRefName: "main",
        headRefName: "feature/settled",
        state,
        updatedAt: `2026-04-0${number}T15:00:00Z`,
      });
      const gitCommands: string[] = [];
      const { manager } = yield* makeManager({
        gitCommands,
        providerScenario: {
          prListSequence: [
            [pullRequest(1, "merged")],
            [pullRequest(1, "merged")],
            [pullRequest(1, "merged")],
          ],
          prListOtherwise: [pullRequest(2, "open")],
        },
      });
      const lookup = manager.branchPullRequest({ cwd: repoDir, branch: "feature/settled" });
      const freshLookups = () => gitCommands.filter((args) => args === "remote").length;

      expect((yield* lookup)?.state).toBe("merged");
      gitCommands.length = 0;
      expect((yield* lookup)?.state).toBe("merged");
      expect((yield* lookup)?.state).toBe("merged");
      expect(gitCommands.map((args) => args.split(" ", 1)[0]).toSorted()).toEqual([
        "config",
        "config",
        "for-each-ref",
        "for-each-ref",
      ]);
      expect(freshLookups()).toBe(0);
      gitCommands.length = 0;
      yield* manager.branchPullRequest(
        { cwd: repoDir, branch: "feature/settled" },
        { confirmTerminal: false },
      );
      expect(gitCommands).toEqual([]);

      NodeFS.writeFileSync(NodePath.join(repoDir, "settled.txt"), "new work\n");
      yield* runGit(repoDir, ["add", "settled.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "New work"]);
      gitCommands.length = 0;
      expect((yield* lookup)?.state).toBe("merged");
      expect(freshLookups()).toBe(1);
      gitCommands.length = 0;
      yield* lookup;
      expect(freshLookups()).toBe(0);

      // Remembered git state expires after 5 minutes; that rereads git without a recheck.
      yield* TestClock.adjust("10 minutes");
      gitCommands.length = 0;
      expect((yield* lookup)?.state).toBe("merged");
      expect(freshLookups()).toBe(1);

      yield* TestClock.adjust("5 minutes");
      gitCommands.length = 0;
      expect((yield* lookup)?.state).toBe("merged");
      expect(freshLookups()).toBe(2);

      // A new PR from the reused branch shows on the next host query.
      yield* TestClock.adjust("5 minutes");
      expect((yield* lookup)?.number).toBe(2);
    }),
  );

  it.effect("branch PR lookup uses a saved tracked branch without changing checkout", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/saved-branch"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/saved-branch"]);
      yield* runGit(repoDir, ["checkout", "main"]);

      const { manager } = yield* makeManager({
        providerScenario: {
          prListSequence: [
            [
              {
                number: 216,
                title: "Saved branch PR",
                url: "https://github.com/pingdotgg/t3code/pull/216",
                baseRefName: "main",
                headRefName: "feature/saved-branch",
                headSha: "a".repeat(40),
                state: "open",
                updatedAt: "2026-04-03T15:00:00Z",
              },
            ],
          ],
        },
      });

      const pullRequest = yield* manager.branchPullRequest({
        cwd: repoDir,
        branch: "feature/saved-branch",
      });

      expect(pullRequest).toMatchObject({
        number: 216,
        title: "Saved branch PR",
        url: "https://github.com/pingdotgg/t3code/pull/216",
        baseRef: "main",
        headRef: "feature/saved-branch",
        headSha: "a".repeat(40),
        state: "open",
        closedAt: null,
        mergedAt: null,
        updatedAt: "2026-04-03T15:00:00.000Z",
      });
      expect((yield* runGit(repoDir, ["branch", "--show-current"])).stdout.trim()).toBe("main");
    }),
  );

  it.effect("branch PR lookup uses the default branch from a non-origin remote", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "upstream", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "upstream", "main"]);
      yield* runGit(repoDir, ["checkout", "-b", "develop"]);
      yield* runGit(repoDir, ["push", "-u", "upstream", "develop"]);
      yield* runGit(remoteDir, ["--git-dir=.", "symbolic-ref", "HEAD", "refs/heads/develop"]);
      yield* runGit(repoDir, ["remote", "set-head", "upstream", "develop"]);

      const { manager } = yield* makeManager({
        providerScenario: {
          prListSequence: [
            [
              {
                number: 221,
                title: "Merged main PR",
                url: "https://github.com/pingdotgg/codething-mvp/pull/221",
                baseRefName: "develop",
                headRefName: "main",
                state: "merged",
                mergedAt: "2026-04-07T15:00:00Z",
                updatedAt: "2026-04-08T15:00:00Z",
              },
            ],
          ],
        },
      });

      const pullRequest = yield* manager.branchPullRequest({ cwd: repoDir, branch: "main" });

      expect(pullRequest).toMatchObject({
        state: "merged",
        closedAt: null,
        mergedAt: "2026-04-07T15:00:00Z",
        updatedAt: "2026-04-08T15:00:00.000Z",
      });
    }),
  );

  it.effect("branch PR lookup uses the saved name after the local branch is deleted", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/deleted-local-branch"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/deleted-local-branch"]);
      yield* runGit(repoDir, ["checkout", "main"]);
      yield* runGit(repoDir, ["branch", "-D", "feature/deleted-local-branch"]);
      yield* runGit(repoDir, ["branch", "feature/deleted-local-branch/child"]);
      yield* runGit(repoDir, [
        "branch",
        "--set-upstream-to",
        "origin/main",
        "feature/deleted-local-branch/child",
      ]);

      const { manager, providerCalls } = yield* makeManager({
        providerScenario: {
          prListSequence: [
            [
              {
                number: 217,
                title: "Deleted local branch PR",
                url: "https://github.com/pingdotgg/t3code/pull/217",
                baseRefName: "main",
                headRefName: "feature/deleted-local-branch",
                state: "merged",
                updatedAt: "2026-04-04T15:00:00Z",
              },
            ],
          ],
        },
      });

      const pullRequest = yield* manager.branchPullRequest({
        cwd: repoDir,
        branch: "feature/deleted-local-branch",
      });

      expect(pullRequest).toMatchObject({
        state: "merged",
        closedAt: null,
        mergedAt: null,
        updatedAt: "2026-04-04T15:00:00.000Z",
      });
      expect(listedSelectors(providerCalls).includes("feature/deleted-local-branch")).toBe(true);
    }),
  );

  it.effect("branch PR lookup recovers a deleted fork branch from its remote-tracking ref", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const originDir = yield* createBareRemote();
      const forkDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* configureRemote(repoDir, "team/fork", forkDir, "team/fork");
      yield* runGit(repoDir, ["checkout", "-b", "feature/deleted-fork-branch"]);
      yield* runGit(repoDir, ["push", "-u", "team/fork", "feature/deleted-fork-branch"]);
      yield* runGit(repoDir, ["checkout", "main"]);
      yield* runGit(repoDir, ["branch", "-D", "feature/deleted-fork-branch"]);
      yield* configureVisibleRemoteUrlWithLocalRewrite(
        repoDir,
        "origin",
        "git@github.com:pingdotgg/codething-mvp.git",
        originDir,
      );
      yield* configureVisibleRemoteUrlWithLocalRewrite(
        repoDir,
        "team/fork",
        "git@github.com:contributor/codething-mvp.git",
        forkDir,
      );

      const { manager, providerCalls } = yield* makeManager({
        providerScenario: {
          prListByHeadSelector: {
            "feature/deleted-fork-branch": [
              {
                number: 218,
                title: "Deleted fork branch PR",
                url: "https://github.com/pingdotgg/codething-mvp/pull/218",
                baseRefName: "main",
                headRefName: "feature/deleted-fork-branch",
                state: "merged",
                updatedAt: "2026-04-05T15:00:00Z",
                isCrossRepository: true,
                headRepositoryNameWithOwner: "contributor/codething-mvp",
                headRepositoryOwnerLogin: "contributor",
              },
            ],
          },
        },
      });

      const pullRequest = yield* manager.branchPullRequest({
        cwd: repoDir,
        branch: "feature/deleted-fork-branch",
      });

      expect(pullRequest).toMatchObject({
        state: "merged",
        closedAt: null,
        mergedAt: null,
        updatedAt: "2026-04-05T15:00:00.000Z",
      });
      expect(
        listed(providerCalls).some(
          (call) => call.headSelector === "feature/deleted-fork-branch" && call.state === "all",
        ),
      ).toBe(true);
      expect(
        listedSelectors(providerCalls).some((selector) => selector.startsWith("contributor:")),
      ).toBe(false);
    }),
  );

  it.effect("branch PR lookup rejects ambiguous deleted-branch remote refs", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const originDir = yield* createBareRemote();
      const forkDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
      yield* runGit(repoDir, ["remote", "add", "fork", forkDir]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/ambiguous-remote"]);
      yield* runGit(repoDir, ["push", "origin", "feature/ambiguous-remote"]);
      yield* runGit(repoDir, ["push", "fork", "feature/ambiguous-remote"]);
      yield* runGit(repoDir, ["checkout", "main"]);
      yield* runGit(repoDir, ["branch", "-D", "feature/ambiguous-remote"]);
      const { manager, providerCalls } = yield* makeManager();

      const error = yield* manager
        .branchPullRequest({ cwd: repoDir, branch: "feature/ambiguous-remote" })
        .pipe(Effect.flip);

      expect(error).toMatchObject({
        _tag: "GitManagerError",
        detail: "Multiple remotes track feature/ambiguous-remote. Its pull request is ambiguous.",
      });
      expect(providerCalls).toHaveLength(0);
    }),
  );

  it.effect("finds a fork PR for a branch pushed without an upstream", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const originDir = yield* createBareRemote();
      const forkDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["remote", "add", "fork", forkDir]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/no-upstream-fork"]);
      yield* runGit(repoDir, ["push", "fork", "feature/no-upstream-fork"]);
      yield* configureVisibleRemoteUrlWithLocalRewrite(
        repoDir,
        "origin",
        "git@github.com:pingdotgg/codething-mvp.git",
        originDir,
      );
      yield* configureVisibleRemoteUrlWithLocalRewrite(
        repoDir,
        "fork",
        "git@github.com:contributor/codething-mvp.git",
        forkDir,
      );

      const providerScenario: FakeProviderScenario = {
        prListByHeadSelector: {
          "feature/no-upstream-fork": [
            {
              number: 40,
              title: "Another fork's PR",
              url: "https://github.com/pingdotgg/codething-mvp/pull/40",
              baseRefName: "main",
              headRefName: "feature/no-upstream-fork",
              state: "open",
              isCrossRepository: true,
              headRepositoryNameWithOwner: "someone-else/codething-mvp",
              headRepositoryOwnerLogin: "someone-else",
            },
            {
              number: 41,
              title: "Our fork's PR",
              url: "https://github.com/pingdotgg/codething-mvp/pull/41",
              baseRefName: "main",
              headRefName: "feature/no-upstream-fork",
              state: "open",
              isCrossRepository: true,
              headRepositoryNameWithOwner: "contributor/codething-mvp",
              headRepositoryOwnerLogin: "contributor",
            },
          ],
        },
      };
      const { manager } = yield* makeManager({ providerScenario });

      const pullRequest = yield* manager.branchPullRequest({
        cwd: repoDir,
        branch: "feature/no-upstream-fork",
      });
      expect(pullRequest?.number).toBe(41);
      expect((yield* manager.status({ cwd: repoDir })).pr?.number).toBe(41);

      yield* runGit(repoDir, ["commit", "--allow-empty", "-m", "Continue feature"]);
      const localHead = yield* runGit(repoDir, ["rev-parse", "HEAD"]);
      const pushedHead = yield* runGit(repoDir, [
        "rev-parse",
        "refs/remotes/fork/feature/no-upstream-fork",
      ]);
      expect(localHead.stdout.trim()).not.toBe(pushedHead.stdout.trim());
      const { manager: aheadManager } = yield* makeManager({ providerScenario });
      expect(
        (yield* aheadManager.branchPullRequest({
          cwd: repoDir,
          branch: "feature/no-upstream-fork",
        }))?.number,
      ).toBe(41);
      expect((yield* aheadManager.status({ cwd: repoDir })).pr?.number).toBe(41);

      yield* runGit(repoDir, ["config", "branch.feature/no-upstream-fork.remote", "origin"]);
      const upstream = yield* runGit(repoDir, [
        "for-each-ref",
        "--format=%(upstream:short)",
        "refs/heads/feature/no-upstream-fork",
      ]);
      expect(upstream.stdout.trim()).toBe("");
      const { manager: staleRemoteManager } = yield* makeManager({ providerScenario });
      expect(
        (yield* staleRemoteManager.branchPullRequest({
          cwd: repoDir,
          branch: "feature/no-upstream-fork",
        }))?.number,
      ).toBe(41);

      yield* runGit(repoDir, ["config", "--unset", "branch.feature/no-upstream-fork.remote"]);
      yield* runGit(repoDir, ["checkout", "-b", "diverged-push", "main"]);
      yield* runGit(repoDir, ["commit", "--allow-empty", "-m", "Rewrite fork head"]);
      yield* runGit(repoDir, [
        "push",
        "--force",
        "fork",
        "HEAD:refs/heads/feature/no-upstream-fork",
      ]);
      yield* runGit(repoDir, ["checkout", "feature/no-upstream-fork"]);
      const { manager: divergedManager } = yield* makeManager({ providerScenario });
      expect(
        yield* divergedManager.branchPullRequest({
          cwd: repoDir,
          branch: "feature/no-upstream-fork",
        }),
      ).toBeNull();
    }),
  );

  it.effect("prefers an exact fork ref but does not guess between equal refs", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const originDir = yield* createBareRemote();
      const firstForkDir = yield* createBareRemote();
      const secondForkDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["remote", "add", "first-fork", firstForkDir]);
      yield* runGit(repoDir, ["remote", "add", "second-fork", secondForkDir]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/ambiguous-fork"]);
      yield* runGit(repoDir, ["push", "first-fork", "feature/ambiguous-fork"]);
      yield* configureVisibleRemoteUrlWithLocalRewrite(
        repoDir,
        "origin",
        "git@github.com:pingdotgg/codething-mvp.git",
        originDir,
      );
      yield* configureVisibleRemoteUrlWithLocalRewrite(
        repoDir,
        "first-fork",
        "git@github.com:contributor/codething-mvp.git",
        firstForkDir,
      );
      yield* configureVisibleRemoteUrlWithLocalRewrite(
        repoDir,
        "second-fork",
        "git@github.com:someone-else/codething-mvp.git",
        secondForkDir,
      );

      const providerScenario: FakeProviderScenario = {
        prListByHeadSelector: {
          "feature/ambiguous-fork": [
            {
              number: 41,
              title: "One fork's PR",
              url: "https://github.com/pingdotgg/codething-mvp/pull/41",
              baseRefName: "main",
              headRefName: "feature/ambiguous-fork",
              state: "open",
              isCrossRepository: true,
              headRepositoryNameWithOwner: "contributor/codething-mvp",
              headRepositoryOwnerLogin: "contributor",
            },
          ],
        },
      };
      const { manager: singleRemoteManager } = yield* makeManager({ providerScenario });
      expect(
        (yield* singleRemoteManager.branchPullRequest({
          cwd: repoDir,
          branch: "feature/ambiguous-fork",
        }))?.number,
      ).toBe(41);

      yield* runGit(repoDir, ["push", "second-fork", "feature/ambiguous-fork"]);
      const { manager } = yield* makeManager({ providerScenario });
      expect(
        yield* manager.branchPullRequest({ cwd: repoDir, branch: "feature/ambiguous-fork" }),
      ).toBeNull();

      yield* runGit(repoDir, ["commit", "--allow-empty", "-m", "Continue feature"]);
      yield* runGit(repoDir, ["push", "first-fork", "feature/ambiguous-fork"]);
      const { manager: exactManager } = yield* makeManager({ providerScenario });
      expect(
        (yield* exactManager.branchPullRequest({
          cwd: repoDir,
          branch: "feature/ambiguous-fork",
        }))?.number,
      ).toBe(41);
    }),
  );

  it.effect("does not guess a fork when an ancestry probe fails", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const originDir = yield* createBareRemote();
      const forkDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["remote", "add", "fork", forkDir]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/failed-probe"]);
      yield* runGit(repoDir, ["push", "fork", "feature/failed-probe"]);
      yield* runGit(repoDir, ["push", "origin", "feature/failed-probe"]);
      yield* runGit(repoDir, ["commit", "--allow-empty", "-m", "Local work"]);
      const treeOid = (yield* runGit(repoDir, ["rev-parse", "HEAD^{tree}"])).stdout.trim();
      yield* runGit(repoDir, ["update-ref", "refs/remotes/origin/feature/failed-probe", treeOid]);
      const forkProbe = yield* runGit(
        repoDir,
        ["merge-base", "--is-ancestor", "refs/remotes/fork/feature/failed-probe", "HEAD"],
        true,
      );
      expect(forkProbe.exitCode).toBe(0);
      const originProbe = yield* runGit(
        repoDir,
        ["merge-base", "--is-ancestor", "refs/remotes/origin/feature/failed-probe", "HEAD"],
        true,
      );
      expect(originProbe.exitCode).not.toBe(0);
      expect(originProbe.exitCode).not.toBe(1);
      yield* configureVisibleRemoteUrlWithLocalRewrite(
        repoDir,
        "origin",
        "git@github.com:pingdotgg/codething-mvp.git",
        originDir,
      );
      yield* configureVisibleRemoteUrlWithLocalRewrite(
        repoDir,
        "fork",
        "git@github.com:contributor/codething-mvp.git",
        forkDir,
      );

      const providerScenario: FakeProviderScenario = {
        prListByHeadSelector: {
          "feature/failed-probe": [
            {
              number: 43,
              title: "Failed probe PR",
              url: "https://github.com/pingdotgg/codething-mvp/pull/43",
              baseRefName: "main",
              headRefName: "feature/failed-probe",
              state: "open",
              isCrossRepository: true,
              headRepositoryNameWithOwner: "contributor/codething-mvp",
              headRepositoryOwnerLogin: "contributor",
            },
          ],
        },
      };
      const { manager } = yield* makeManager({ providerScenario });
      expect(
        yield* manager.branchPullRequest({ cwd: repoDir, branch: "feature/failed-probe" }),
      ).toBeNull();
    }),
  );

  it.effect("finds a fork PR when the remote name contains a slash", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const originDir = yield* createBareRemote();
      const forkDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["remote", "add", "team/fork", forkDir]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/slash-remote"]);
      yield* runGit(repoDir, ["push", "team/fork", "feature/slash-remote"]);
      yield* configureVisibleRemoteUrlWithLocalRewrite(
        repoDir,
        "origin",
        "git@github.com:pingdotgg/codething-mvp.git",
        originDir,
      );
      yield* configureVisibleRemoteUrlWithLocalRewrite(
        repoDir,
        "team/fork",
        "git@github.com:contributor/codething-mvp.git",
        forkDir,
      );

      const { manager } = yield* makeManager({
        providerScenario: {
          prListByHeadSelector: {
            "feature/slash-remote": [
              {
                number: 42,
                title: "Slash remote PR",
                url: "https://github.com/pingdotgg/codething-mvp/pull/42",
                baseRefName: "main",
                headRefName: "feature/slash-remote",
                state: "open",
                isCrossRepository: true,
                headRepositoryNameWithOwner: "contributor/codething-mvp",
                headRepositoryOwnerLogin: "contributor",
              },
            ],
          },
        },
      });

      expect(
        (yield* manager.branchPullRequest({ cwd: repoDir, branch: "feature/slash-remote" }))
          ?.number,
      ).toBe(42);
    }),
  );

  it.effect("branch PR lookup does not reuse a cached PR after the remote is repointed", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const originalRemoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", originalRemoteDir]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/repointed-lookup"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/repointed-lookup"]);
      yield* configureVisibleRemoteUrlWithLocalRewrite(
        repoDir,
        "origin",
        "git@github.com:old-owner/old-repository.git",
        originalRemoteDir,
      );
      const { manager, providerCalls } = yield* makeManager({
        providerScenario: {
          prListSequence: [
            [
              {
                number: 219,
                title: "Old repository PR",
                url: "https://github.com/old-owner/old-repository/pull/219",
                baseRefName: "main",
                headRefName: "feature/repointed-lookup",
                state: "merged",
                updatedAt: "2026-04-06T15:00:00Z",
              },
            ],
            [],
          ],
        },
      });

      const first = yield* manager.branchPullRequest({
        cwd: repoDir,
        branch: "feature/repointed-lookup",
      });
      expect(first?.state).toBe("merged");

      const replacementRemoteDir = yield* createBareRemote();
      yield* configureVisibleRemoteUrlWithLocalRewrite(
        repoDir,
        "origin",
        "git@github.com:new-owner/new-repository.git",
        replacementRemoteDir,
      );

      const second = yield* manager.branchPullRequest({
        cwd: repoDir,
        branch: "feature/repointed-lookup",
      });

      expect(second).toBeNull();
      expect(listed(providerCalls)).toHaveLength(2);
    }),
  );

  it.effect(
    "branch PR lookup reads remotes, branch remote config, and remote URLs at most once per lookup",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("t3code-git-manager-");
        yield* initRepo(repoDir);
        const remoteDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
        yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
        yield* runGit(repoDir, ["remote", "set-head", "origin", "main"]);
        yield* configureVisibleRemoteUrlWithLocalRewrite(
          repoDir,
          "origin",
          "https://github.com/pingdotgg/t3code.git",
          remoteDir,
        );
        yield* runGit(repoDir, ["checkout", "-b", "feature/no-upstream"]);
        NodeFS.writeFileSync(NodePath.join(repoDir, "feature.txt"), "local work\n");
        yield* runGit(repoDir, ["add", "feature.txt"]);
        yield* runGit(repoDir, ["commit", "-m", "Local work"]);

        const gitCommands: string[] = [];
        const { manager, providerCalls } = yield* makeManager({
          gitCommands,
          providerScenario: {
            prListByHeadSelector: {
              "feature/no-upstream": [
                {
                  number: 409,
                  title: "Fork PR",
                  url: "https://github.com/pingdotgg/t3code/pull/409",
                  baseRefName: "main",
                  headRefName: "feature/no-upstream",
                  state: "open",
                  headRepositoryNameWithOwner: "contributor/t3code",
                  headRepositoryOwnerLogin: "contributor",
                },
              ],
              "feature/fork-no-upstream": [
                {
                  number: 410,
                  title: "Warm fork PR",
                  url: "https://github.com/pingdotgg/t3code/pull/410",
                  baseRefName: "main",
                  headRefName: "feature/fork-no-upstream",
                  state: "open",
                  headRepositoryNameWithOwner: "contributor/t3code",
                  headRepositoryOwnerLogin: "contributor",
                },
              ],
            },
          },
        });

        const countMatching = (predicate: (cmd: string) => boolean) =>
          gitCommands.filter(predicate).length;

        const unpublished = yield* manager.branchPullRequest({
          cwd: repoDir,
          branch: "feature/no-upstream",
        });
        expect(unpublished).toBeNull();
        expect(listed(providerCalls)).toHaveLength(0);
        expect(countMatching((cmd) => cmd === "remote")).toBe(1);
        expect(
          countMatching((cmd) => cmd === "config --get branch.feature/no-upstream.remote"),
        ).toBe(1);
        expect(countMatching((cmd) => cmd === "config --get-all remote.origin.url")).toBe(1);
        expect(gitCommands.length).toBeLessThanOrEqual(9);

        // Unpublished refresh lookup does not query the provider, so it keeps the 9-git budget.
        gitCommands.length = 0;
        expect(
          yield* manager.branchPullRequest(
            { cwd: repoDir, branch: "feature/no-upstream" },
            { refresh: true },
          ),
        ).toBeNull();
        expect(countMatching((cmd) => cmd === "remote")).toBe(1);
        expect(
          countMatching((cmd) => cmd === "config --get branch.feature/no-upstream.remote"),
        ).toBe(1);
        expect(countMatching((cmd) => cmd === "config --get-all remote.origin.url")).toBe(1);
        expect(gitCommands.length).toBeLessThanOrEqual(9);

        // External remote added while remembered remotes TTL (<5m) is still warm must still be seen
        // by the loader on a default (!freshGitState) lookup for another branch, with one git remote.
        const forkDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "fork", forkDir]);
        yield* configureVisibleRemoteUrlWithLocalRewrite(
          repoDir,
          "fork",
          "https://github.com/contributor/t3code.git",
          forkDir,
        );
        yield* runGit(repoDir, ["checkout", "-b", "feature/fork-no-upstream"]);
        NodeFS.writeFileSync(NodePath.join(repoDir, "fork-only.txt"), "fork work\n");
        yield* runGit(repoDir, ["add", "fork-only.txt"]);
        yield* runGit(repoDir, ["commit", "-m", "Fork work"]);
        yield* runGit(repoDir, ["push", "fork", "feature/fork-no-upstream"]);
        yield* TestClock.adjust("2 minutes");
        gitCommands.length = 0;

        const warmForkPr = yield* manager.branchPullRequest({
          cwd: repoDir,
          branch: "feature/fork-no-upstream",
        });
        expect(warmForkPr?.number).toBe(410);
        expect(countMatching((cmd) => cmd === "remote")).toBe(1);
        expect(
          countMatching((cmd) => cmd === "config --get branch.feature/fork-no-upstream.remote"),
        ).toBe(1);
        expect(countMatching((cmd) => cmd === "config --get-all remote.origin.url")).toBe(1);
        // Fork URL is cold in the TTL map, so post-provider identity re-reads it to catch repoints.
        expect(countMatching((cmd) => cmd === "config --get-all remote.fork.url")).toBe(2);

        // Published refresh lookup re-reads remote URLs after querying the provider so external
        // remote repoints during the network call are still caught.
        yield* runGit(repoDir, ["checkout", "feature/no-upstream"]);
        yield* runGit(repoDir, ["push", "-u", "fork", "feature/no-upstream"]);
        gitCommands.length = 0;

        const forkPr = yield* manager.branchPullRequest(
          { cwd: repoDir, branch: "feature/no-upstream" },
          { refresh: true },
        );
        expect(forkPr?.number).toBe(409);
        expect(listedSelectors(providerCalls)).toContain("feature/no-upstream");
        expect(countMatching((cmd) => cmd === "remote")).toBe(1);
        expect(
          countMatching((cmd) => cmd === "config --get branch.feature/no-upstream.remote"),
        ).toBe(1);
        expect(countMatching((cmd) => cmd === "config --get-all remote.origin.url")).toBe(2);
        expect(countMatching((cmd) => cmd === "config --get-all remote.fork.url")).toBe(2);
      }),
  );

  it.effect(
    "branch PR lookup drops its per-lookup memo when invalidateStatus bumps the epoch mid-lookup",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("t3code-git-manager-");
        yield* initRepo(repoDir);
        const originalRemoteDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "origin", originalRemoteDir]);
        yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
        yield* configureVisibleRemoteUrlWithLocalRewrite(
          repoDir,
          "origin",
          "git@github.com:old-owner/old-repository.git",
          originalRemoteDir,
        );
        yield* runGit(repoDir, ["checkout", "-b", "feature/mid-lookup-epoch"]);
        NodeFS.writeFileSync(NodePath.join(repoDir, "epoch.txt"), "change\n");
        yield* runGit(repoDir, ["add", "epoch.txt"]);
        yield* runGit(repoDir, ["commit", "-m", "Epoch test"]);

        const replacementRemoteDir = yield* createBareRemote();
        const gitCommands: string[] = [];
        const gate = {
          matches: (args: ReadonlyArray<string>) =>
            args[0] === "for-each-ref" &&
            args.includes("refs/heads/feature/mid-lookup-epoch") &&
            args.some((arg) => arg.startsWith("refs/remotes/")),
          reached: yield* Deferred.make<void>(),
          release: yield* Deferred.make<void>(),
        };
        const { manager } = yield* makeManager({
          gitCommands,
          gitSpawnGate: gate,
          providerScenario: {
            prListByHeadSelector: {
              "feature/mid-lookup-epoch": [
                {
                  number: 512,
                  title: "New repo PR",
                  url: "https://github.com/new-owner/new-repository/pull/512",
                  baseRefName: "main",
                  headRefName: "feature/mid-lookup-epoch",
                  state: "open",
                  headRepositoryNameWithOwner: "new-owner/new-repository",
                  headRepositoryOwnerLogin: "new-owner",
                },
              ],
            },
          },
        });

        const inFlight = yield* Effect.forkChild(
          manager.branchPullRequest({ cwd: repoDir, branch: "feature/mid-lookup-epoch" }),
        );
        yield* Deferred.await(gate.reached);

        // After resolveBranchHeadContext has already read origin's old URL into the per-lookup memo,
        // repoint origin, publish the branch, and bump the lookup epoch via invalidateStatus.
        yield* configureVisibleRemoteUrlWithLocalRewrite(
          repoDir,
          "origin",
          "git@github.com:new-owner/new-repository.git",
          replacementRemoteDir,
        );
        yield* runGit(repoDir, ["push", "-u", "origin", "feature/mid-lookup-epoch"]);
        yield* manager.invalidateStatus(repoDir);
        gitCommands.length = 0;
        yield* Deferred.succeed(gate.release, undefined);

        const raced = yield* Fiber.join(inFlight);
        expect(raced?.number).toBe(512);
        expect(raced?.repositoryKey).toBe("github.com/new-owner/new-repository");
        expect(gitCommands).toContain("config --get-all remote.origin.url");
      }),
  );

  it.effect(
    "default branch PR lookup re-reads origin URL after a provider query to catch mid-query repoints",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("t3code-git-manager-");
        yield* initRepo(repoDir);
        const originalRemoteDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "origin", originalRemoteDir]);
        yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
        yield* configureVisibleRemoteUrlWithLocalRewrite(
          repoDir,
          "origin",
          "git@github.com:old-owner/old-repository.git",
          originalRemoteDir,
        );
        yield* runGit(repoDir, ["checkout", "-b", "feature/mid-provider-repoint"]);
        NodeFS.writeFileSync(NodePath.join(repoDir, "repoint.txt"), "change\n");
        yield* runGit(repoDir, ["add", "repoint.txt"]);
        yield* runGit(repoDir, ["commit", "-m", "Repoint test"]);
        yield* runGit(repoDir, ["push", "-u", "origin", "feature/mid-provider-repoint"]);

        const replacementRemoteDir = yield* createBareRemote();
        const providerReached = yield* Deferred.make<void>();
        const providerRelease = yield* Deferred.make<void>();
        const { service: github } = createFakeSourceControlProvider({
          prListSequence: [
            [
              {
                number: 511,
                title: "Old repo PR",
                url: "https://github.com/old-owner/old-repository/pull/511",
                baseRefName: "main",
                headRefName: "feature/mid-provider-repoint",
                state: "open",
                headRepositoryNameWithOwner: "old-owner/old-repository",
                headRepositoryOwnerLogin: "old-owner",
              },
            ],
            [
              {
                number: 513,
                title: "New repo PR",
                url: "https://github.com/new-owner/new-repository/pull/513",
                baseRefName: "main",
                headRefName: "feature/mid-provider-repoint",
                state: "open",
                headRepositoryNameWithOwner: "new-owner/new-repository",
                headRepositoryOwnerLogin: "new-owner",
              },
            ],
          ],
        });
        let providerCallCount = 0;
        const { manager } = yield* makeManager({
          sourceControlProvider: {
            ...github,
            listChangeRequests: (input) =>
              Effect.gen(function* () {
                providerCallCount += 1;
                if (providerCallCount === 1) {
                  yield* Deferred.succeed(providerReached, undefined);
                  yield* Deferred.await(providerRelease);
                }
                return yield* github.listChangeRequests(input);
              }),
          },
        });

        const inFlight = yield* Effect.forkChild(
          manager.branchPullRequest({ cwd: repoDir, branch: "feature/mid-provider-repoint" }),
        );
        yield* Deferred.await(providerReached);

        yield* configureVisibleRemoteUrlWithLocalRewrite(
          repoDir,
          "origin",
          "git@github.com:new-owner/new-repository.git",
          replacementRemoteDir,
        );
        yield* Deferred.succeed(providerRelease, undefined);

        const raced = yield* Fiber.join(inFlight);
        expect(providerCallCount).toBe(2);
        expect(raced?.number).toBe(513);
        expect(raced?.repositoryKey).toBe("github.com/new-owner/new-repository");
      }),
  );

  // regression: #8600 settle threads server-side
  it.effect("branch PR lookup propagates provider failures", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/lookup-failure"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/lookup-failure"]);
      yield* runGit(repoDir, ["checkout", "main"]);

      const { manager, providerCalls } = yield* makeManager({
        providerScenario: {
          failWith: "The host is signed out.",
        },
      });

      const error = yield* manager
        .branchPullRequest({ cwd: repoDir, branch: "feature/lookup-failure" })
        .pipe(Effect.flip);

      expect(error._tag).toBe("SourceControlProviderError");
      const refreshError = yield* manager
        .branchPullRequest({ cwd: repoDir, branch: "feature/lookup-failure" }, { refresh: true })
        .pipe(Effect.flip);
      expect(refreshError._tag).toBe("SourceControlProviderError");
      expect(listed(providerCalls)).toHaveLength(1);
    }),
  );

  it.effect("status finds a merged PR after its remote branch was deleted", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/merged-branch-deleted"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/merged-branch-deleted"]);

      // Deleting a merged head removes its tracking ref but leaves remote/merge config proving publication.
      yield* runGit(repoDir, ["push", "origin", "--delete", "feature/merged-branch-deleted"]);
      const configuredRemote = yield* runGit(repoDir, [
        "config",
        "--get",
        "branch.feature/merged-branch-deleted.remote",
      ]);
      const configuredMerge = yield* runGit(repoDir, [
        "config",
        "--get",
        "branch.feature/merged-branch-deleted.merge",
      ]);
      const trackingRef = yield* runGit(repoDir, [
        "for-each-ref",
        "--format=%(refname)",
        "refs/remotes/origin/feature/merged-branch-deleted",
      ]);
      expect(configuredRemote.stdout.trim()).toBe("origin");
      expect(configuredMerge.stdout.trim()).toBe("refs/heads/feature/merged-branch-deleted");
      expect(trackingRef.stdout.trim()).toBe("");

      const { manager, providerCalls } = yield* makeManager({
        providerScenario: {
          prListSequence: [
            [
              {
                number: 215,
                title: "Merged branch was deleted",
                url: "https://github.com/pingdotgg/t3code/pull/215",
                baseRefName: "main",
                headRefName: "feature/merged-branch-deleted",
                state: "merged",
                mergedAt: "2026-04-02T15:00:00Z",
                updatedAt: "2026-04-02T15:00:00Z",
              },
            ],
          ],
        },
      });

      const status = yield* manager.status({ cwd: repoDir });

      expect(status.hasUpstream).toBe(false);
      expect(status.pr).toEqual({
        number: 215,
        title: "Merged branch was deleted",
        url: "https://github.com/pingdotgg/t3code/pull/215",
        baseRef: "main",
        headRef: "feature/merged-branch-deleted",
        state: "merged",
        updatedAt: "2026-04-02T15:00:00.000Z",
      });
      expect(listed(providerCalls).length).toBeGreaterThan(0);
    }),
  );

  function squashMergeIntoRemoteMain(repoDir: string, branch: string) {
    return Effect.gen(function* () {
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["checkout", "-b", branch]);
      NodeFS.writeFileSync(NodePath.join(repoDir, "squash.txt"), "one\ntwo\n");
      yield* runGit(repoDir, ["add", "squash.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Feature work"]);
      yield* runGit(repoDir, ["push", "-u", "origin", branch]);
      // The host squash-merges: a new commit on main with the branch's tree, not the branch's commit.
      const squash = yield* runGit(repoDir, [
        "commit-tree",
        "HEAD^{tree}",
        "-p",
        "origin/main",
        "-m",
        "Feature work (#217)",
      ]);
      yield* runGit(repoDir, ["push", "origin", `${squash.stdout.trim()}:refs/heads/main`]);
      return (yield* runGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
    });
  }

  const squashMergedPr = (branch: string, headSha: string): FakeChangeRequest => ({
    number: 217,
    title: "Feature work",
    url: "https://github.com/pingdotgg/t3code/pull/217",
    baseRefName: "main",
    headRefName: branch,
    headSha,
    state: "merged",
    mergedAt: "2026-04-02T15:00:00Z",
    updatedAt: "2026-04-02T15:00:00Z",
  });

  it.effect("status reports nothing to ship after a squash merge deleted the remote branch", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      const branch = "feature/squash-deleted";
      const headSha = yield* squashMergeIntoRemoteMain(repoDir, branch);
      yield* runGit(repoDir, ["push", "origin", "--delete", branch]);
      yield* runGit(repoDir, ["fetch", "--prune", "origin"]);

      const { manager } = yield* makeManager({
        providerScenario: { prListSequence: [[squashMergedPr(branch, headSha)]] },
      });

      const status = yield* manager.status({ cwd: repoDir });

      expect(status.pr?.state).toBe("merged");
      expect(status.hasUpstream).toBe(false);
      expect({
        aheadCount: status.aheadCount,
        aheadOfDefaultCount: status.aheadOfDefaultCount,
      }).toEqual({ aheadCount: 0, aheadOfDefaultCount: 0 });
    }),
  );

  it.effect("status reports nothing to ship after a squash merge kept the remote branch", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      const branch = "feature/squash-kept";
      const headSha = yield* squashMergeIntoRemoteMain(repoDir, branch);
      yield* runGit(repoDir, ["fetch", "--prune", "origin"]);

      const { manager } = yield* makeManager({
        providerScenario: { prListSequence: [[squashMergedPr(branch, headSha)]] },
      });

      const status = yield* manager.status({ cwd: repoDir });

      expect(status.pr?.state).toBe("merged");
      expect(status.hasUpstream).toBe(true);
      expect({
        aheadCount: status.aheadCount,
        aheadOfDefaultCount: status.aheadOfDefaultCount,
      }).toEqual({ aheadCount: 0, aheadOfDefaultCount: 0 });
    }),
  );

  it.effect("status still reports work to ship for a commit added after a squash merge", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      const branch = "feature/squash-follow-up";
      const headSha = yield* squashMergeIntoRemoteMain(repoDir, branch);
      NodeFS.writeFileSync(NodePath.join(repoDir, "follow-up.txt"), "after merge\n");
      yield* runGit(repoDir, ["add", "follow-up.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Follow-up work"]);
      yield* runGit(repoDir, ["fetch", "--prune", "origin"]);

      const { manager } = yield* makeManager({
        providerScenario: { prListSequence: [[squashMergedPr(branch, headSha)]] },
      });

      const status = yield* manager.status({ cwd: repoDir });

      expect(status.pr?.state).toBe("merged");
      expect(status.aheadCount).toBe(1);
      expect(status.aheadOfDefaultCount).toBe(2);
    }),
  );

  it.effect("status still reports work against main after a merge into another base", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const initialSha = (yield* runGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      const branch = "feature/release-only";
      const headSha = yield* squashMergeIntoRemoteMain(repoDir, branch);
      // Move the merge to release and leave main without it.
      const squashSha = (yield* runGit(repoDir, ["rev-parse", "origin/main"])).stdout.trim();
      yield* runGit(repoDir, ["push", "origin", `${squashSha}:refs/heads/release`]);
      yield* runGit(repoDir, ["push", "--force", "origin", `${initialSha}:refs/heads/main`]);
      yield* runGit(repoDir, ["fetch", "origin"]);

      const { manager } = yield* makeManager({
        providerScenario: {
          prListSequence: [[{ ...squashMergedPr(branch, headSha), baseRefName: "release" }]],
        },
      });

      const status = yield* manager.status({ cwd: repoDir });

      expect(status.pr?.state).toBe("merged");
      expect(status.aheadOfDefaultCount).toBe(1);
    }),
  );

  it.effect("status keeps a squash-merged branch shipped when a later PR lookup fails", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      const branch = "feature/squash-lookup-fails";
      const headSha = yield* squashMergeIntoRemoteMain(repoDir, branch);
      yield* runGit(repoDir, ["push", "origin", "--delete", branch]);
      yield* runGit(repoDir, ["fetch", "--prune", "origin"]);

      const { manager } = yield* makeManager({
        providerScenario: {
          prListSequence: [[squashMergedPr(branch, headSha)]],
          failWith: "Rate limited",
          failAfterCalls: 1,
        },
      });

      const first = yield* manager.status({ cwd: repoDir });
      yield* manager.invalidateStatus(repoDir);
      const second = yield* manager.status({ cwd: repoDir });

      expect(first.aheadOfDefaultCount).toBe(0);
      expect(second.pr?.state).toBe("merged");
      expect({
        aheadCount: second.aheadCount,
        aheadOfDefaultCount: second.aheadOfDefaultCount,
      }).toEqual({ aheadCount: 0, aheadOfDefaultCount: 0 });
    }),
  );

  it.effect("status keeps real divergence for a squash-merged branch that tracks its base", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      const branch = "feature/squash-tracks-main";
      const headSha = yield* squashMergeIntoRemoteMain(repoDir, branch);
      yield* runGit(repoDir, ["fetch", "origin"]);
      yield* runGit(repoDir, ["branch", "--set-upstream-to", "origin/main"]);

      const { manager } = yield* makeManager({
        providerScenario: { prListSequence: [[squashMergedPr(branch, headSha)]] },
      });

      const status = yield* manager.status({ cwd: repoDir });

      expect(status.pr?.state).toBe("merged");
      expect({ aheadCount: status.aheadCount, behindCount: status.behindCount }).toEqual({
        aheadCount: 1,
        behindCount: 1,
      });
    }),
  );

  it.effect("status reports nothing to ship after a squash merge into a non-origin default", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["branch", "-m", "develop"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "upstream", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "upstream", "develop"]);
      yield* runGit(repoDir, ["remote", "set-head", "upstream", "develop"]);
      const branch = "feature/squash-develop";
      yield* runGit(repoDir, ["checkout", "-b", branch]);
      NodeFS.writeFileSync(NodePath.join(repoDir, "squash.txt"), "one\ntwo\n");
      yield* runGit(repoDir, ["add", "squash.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Feature work"]);
      yield* runGit(repoDir, ["push", "-u", "upstream", branch]);
      const headSha = (yield* runGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
      const squash = yield* runGit(repoDir, [
        "commit-tree",
        "HEAD^{tree}",
        "-p",
        "upstream/develop",
        "-m",
        "Feature work (#217)",
      ]);
      yield* runGit(repoDir, ["push", "upstream", `${squash.stdout.trim()}:refs/heads/develop`]);
      yield* runGit(repoDir, ["fetch", "upstream"]);

      const { manager } = yield* makeManager({
        providerScenario: {
          prListSequence: [[{ ...squashMergedPr(branch, headSha), baseRefName: "develop" }]],
        },
      });

      const status = yield* manager.status({ cwd: repoDir });

      expect(status.pr?.state).toBe("merged");
      expect({
        aheadCount: status.aheadCount,
        aheadOfDefaultCount: status.aheadOfDefaultCount,
      }).toEqual({ aheadCount: 0, aheadOfDefaultCount: 0 });
    }),
  );

  it.effect("distinguishes Enterprise forks with the same head branch", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const originDir = yield* createBareRemote();
      const forkDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["remote", "add", "fork", forkDir]);
      yield* runGit(repoDir, ["checkout", "-b", "feature"]);
      yield* runGit(repoDir, ["push", "-u", "fork", "feature"]);
      yield* configureVisibleRemoteUrlWithLocalRewrite(
        repoDir,
        "origin",
        "git@github.example.com:team/repository.git",
        originDir,
      );
      yield* configureVisibleRemoteUrlWithLocalRewrite(
        repoDir,
        "fork",
        "git@github.example.com:alice/repository.git",
        forkDir,
      );
      const output: FakeChangeRequest[] = [
        {
          number: 2,
          title: "Another fork",
          url: "https://github.example.com/team/repository/pull/2",
          baseRefName: "main",
          headRefName: "feature",
          state: "open",
          updatedAt: "2026-04-08T15:00:00Z",
          isCrossRepository: true,
          headRepositoryNameWithOwner: "bob/repository",
          headRepositoryOwnerLogin: "bob",
        },
        {
          number: 1,
          title: "This fork",
          url: "https://github.example.com/team/repository/pull/1",
          baseRefName: "main",
          headRefName: "feature",
          state: "open",
          updatedAt: "2026-04-07T15:00:00Z",
          isCrossRepository: true,
          headRepositoryNameWithOwner: "alice/repository",
          headRepositoryOwnerLogin: "alice",
        },
      ];
      const { manager } = yield* makeManager({
        providerScenario: {
          prListByHeadSelector: {
            feature: output,
          },
        },
      });
      expect(yield* manager.branchPullRequest({ cwd: repoDir, branch: "feature" })).toMatchObject({
        number: 1,
        repositoryKey: "github.example.com/team/repository",
      });
    }),
  );

  it.effect("finds a fork branch's open PR past a full page of other forks' PRs", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const originDir = yield* createBareRemote();
      const forkDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["remote", "add", "fork", forkDir]);
      yield* runGit(repoDir, ["checkout", "-b", "feature"]);
      yield* runGit(repoDir, ["push", "-u", "fork", "feature"]);
      yield* configureVisibleRemoteUrlWithLocalRewrite(
        repoDir,
        "origin",
        "git@github.com:team/repository.git",
        originDir,
      );
      yield* configureVisibleRemoteUrlWithLocalRewrite(
        repoDir,
        "fork",
        "git@github.com:alice/repository.git",
        forkDir,
      );
      const otherForks: FakeChangeRequest[] = Array.from({ length: 100 }, (_, index) => ({
        number: 200 - index,
        title: "Update docs",
        url: `https://github.com/team/repository/pull/${200 - index}`,
        baseRefName: "main",
        headRefName: "feature",
        state: "open",
        isCrossRepository: true,
        headRepositoryNameWithOwner: `fork-${index + 1}/repository`,
        headRepositoryOwnerLogin: `fork-${index + 1}`,
      }));
      const { manager, providerCalls } = yield* makeManager({
        providerScenario: {
          prListSequenceByHeadSelector: { feature: [otherForks, otherForks] },
          prListByHeadSelector: {
            "alice:feature": [
              {
                number: 1,
                title: "This fork",
                url: "https://github.com/team/repository/pull/1",
                baseRefName: "main",
                headRefName: "feature",
                state: "open",
                isCrossRepository: true,
                headRepositoryNameWithOwner: "alice/repository",
                headRepositoryOwnerLogin: "alice",
              },
            ],
          },
        },
      });

      expect(yield* manager.branchPullRequest({ cwd: repoDir, branch: "feature" })).toMatchObject({
        number: 1,
        state: "open",
      });
      expect(listed(providerCalls).map((call) => [call.headSelector, call.state])).toEqual([
        ["feature", "all"],
        ["alice:feature", "open"],
      ]);
    }),
  );

  it.effect.each([
    { remoteUrl: "git@gitlab.com:Group/Subgroup/Fork.git", setUpstream: true },
    { remoteUrl: "git@gitlab.com:Group/Subgroup/Fork.git", setUpstream: false },
    { remoteUrl: "https://gitlab.com/Group/Subgroup/Fork.git", setUpstream: true },
    { remoteUrl: "https://gitlab.com/Group/Subgroup/Fork.git", setUpstream: false },
  ] as const)(
    "matches nested-group forks for $remoteUrl/$setUpstream",
    ({ remoteUrl, setUpstream }) =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("t3code-git-manager-");
        yield* initRepo(repoDir);
        const originDir = yield* createBareRemote();
        const forkDir = yield* createBareRemote();
        const branch = "feature/NestedGroups";
        yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
        yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
        yield* runGit(repoDir, ["remote", "add", "fork", forkDir]);
        yield* runGit(repoDir, ["checkout", "-b", branch]);
        yield* runGit(repoDir, ["push", ...(setUpstream ? ["-u"] : []), "fork", branch]);
        const upstream = yield* runGit(repoDir, [
          "for-each-ref",
          "--format=%(upstream:short)",
          `refs/heads/${branch}`,
        ]);
        expect(upstream.stdout.trim()).toBe(setUpstream ? `fork/${branch}` : "");
        yield* configureVisibleRemoteUrlWithLocalRewrite(
          repoDir,
          "origin",
          "git@gitlab.com:Group/Upstream/Repository.git",
          originDir,
        );
        yield* configureVisibleRemoteUrlWithLocalRewrite(repoDir, "fork", remoteUrl, forkDir);
        const { manager, providerCalls } = yield* makeManager({
          providerScenario: {
            kind: "gitlab",
            headBranchProbe: null,
            prListOtherwise: [
              {
                number: 2,
                title: "Another subgroup's fork",
                url: "https://gitlab.com/Group/Upstream/Repository/-/merge_requests/2",
                baseRefName: "main",
                headRefName: branch,
                updatedAt: "2026-04-08T15:00:00Z",
                isCrossRepository: true,
                headRepositoryNameWithOwner: "Group/Other/Fork",
                headRepositoryOwnerLogin: "Group",
              },
              {
                number: 1,
                title: "This subgroup's fork",
                url: "https://gitlab.com/Group/Upstream/Repository/-/merge_requests/1",
                baseRefName: "main",
                headRefName: branch,
                updatedAt: "2026-04-07T15:00:00Z",
                isCrossRepository: true,
                headRepositoryNameWithOwner: "Group/Subgroup/Fork",
                headRepositoryOwnerLogin: "Group",
              },
            ],
          },
        });

        expect(yield* manager.branchPullRequest({ cwd: repoDir, branch })).toMatchObject({
          number: 1,
          repositoryKey: "gitlab.com/group/upstream/repository",
        });
        expect(listed(providerCalls).length).toBeGreaterThan(0);
        for (const call of listed(providerCalls)) {
          expect(call.headSelector.endsWith(branch)).toBe(true);
          expect(call.state).toBe("all");
        }
      }),
  );

  it.effect(
    "status ignores unrelated fork PRs when the current branch tracks the same repository",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("t3code-git-manager-");
        yield* initRepo(repoDir);
        const remoteDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
        yield* runGit(repoDir, ["push", "-u", "origin", "main"]);

        const { manager } = yield* makeManager({
          providerScenario: {
            prListSequence: [
              [
                {
                  number: 1661,
                  title: "Fork PR from main",
                  url: "https://github.com/pingdotgg/t3code/pull/1661",
                  baseRefName: "main",
                  headRefName: "main",
                  state: "open",
                  updatedAt: "2026-04-01T15:00:00Z",
                  isCrossRepository: true,
                  headRepositoryNameWithOwner: "lnieuwenhuis/t3code",
                  headRepositoryOwnerLogin: "lnieuwenhuis",
                },
              ],
            ],
          },
        });

        const status = yield* manager.status({ cwd: repoDir });
        expect(status.refName).toBe("main");
        expect(status.pr).toBeNull();
      }),
  );

  it.effect("status detects cross-repo PRs from the upstream remote URL owner", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const forkDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "fork-seed", forkDir]);
      // Origin is the base repository; a lone remote would be the base itself.
      yield* runGit(repoDir, [
        "remote",
        "add",
        "origin",
        "git@github.com:pingdotgg/codething-mvp.git",
      ]);
      yield* runGit(repoDir, ["checkout", "-b", "statemachine"]);
      NodeFS.writeFileSync(NodePath.join(repoDir, "fork-pr.txt"), "fork pr\n");
      yield* runGit(repoDir, ["add", "fork-pr.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Fork PR branch"]);
      yield* runGit(repoDir, ["push", "-u", "fork-seed", "statemachine"]);
      yield* runGit(repoDir, ["checkout", "-b", "t3code/pr-488/statemachine"]);
      yield* runGit(repoDir, ["branch", "--set-upstream-to", "fork-seed/statemachine"]);
      yield* configureVisibleRemoteUrlWithLocalRewrite(
        repoDir,
        "fork-seed",
        "git@github.com:jasonLaster/codething-mvp.git",
        forkDir,
      );

      const { manager, providerCalls } = yield* makeManager({
        providerScenario: {
          prListSequence: [
            [
              {
                number: 488,
                title: "Rebase this PR on latest main",
                url: "https://github.com/pingdotgg/codething-mvp/pull/488",
                baseRefName: "main",
                headRefName: "statemachine",
                state: "open",
                updatedAt: "2026-03-10T07:00:00Z",
                isCrossRepository: true,
                headRepositoryNameWithOwner: "jasonLaster/codething-mvp",
                headRepositoryOwnerLogin: "jasonLaster",
              },
            ],
          ],
        },
      });

      const status = yield* manager.status({ cwd: repoDir });
      expect(status.refName).toBe("t3code/pr-488/statemachine");
      expect(status.pr).toEqual({
        number: 488,
        title: "Rebase this PR on latest main",
        url: "https://github.com/pingdotgg/codething-mvp/pull/488",
        baseRef: "main",
        headRef: "statemachine",
        state: "open",
        updatedAt: "2026-03-10T07:00:00.000Z",
      });
      expect(providerCalls).toContainEqual({
        operation: "listChangeRequests",
        headSelector: "statemachine",
        state: "all",
        limit: 100,
      });
    }),
  );

  it.effect("status preserves a fork PR whose head is named after the default branch", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const originDir = yield* createBareRemote();
      const forkDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["remote", "set-head", "origin", "main"]);
      yield* runGit(repoDir, ["remote", "add", "fork-seed", forkDir]);
      yield* runGit(repoDir, ["push", "fork-seed", "main"]);
      yield* runGit(repoDir, ["checkout", "-b", "t3code/pr-777/main"]);
      yield* runGit(repoDir, ["branch", "--set-upstream-to", "fork-seed/main"]);
      yield* configureVisibleRemoteUrlWithLocalRewrite(
        repoDir,
        "fork-seed",
        "git@github.com:contributor/codething-mvp.git",
        forkDir,
      );

      const { manager, providerCalls } = yield* makeManager({
        providerScenario: {
          prListByHeadSelector: {
            "contributor:main": [
              {
                number: 777,
                title: "Fork PR from main",
                url: "https://github.com/pingdotgg/codething-mvp/pull/777",
                baseRefName: "main",
                headRefName: "main",
                state: "open",
                updatedAt: "2026-03-10T07:00:00Z",
                isCrossRepository: true,
                headRepositoryNameWithOwner: "contributor/codething-mvp",
                headRepositoryOwnerLogin: "contributor",
              },
            ],
          },
        },
      });

      const status = yield* manager.status({ cwd: repoDir });
      expect(status.refName).toBe("t3code/pr-777/main");
      expect(status.pr).toEqual({
        number: 777,
        title: "Fork PR from main",
        url: "https://github.com/pingdotgg/codething-mvp/pull/777",
        baseRef: "main",
        headRef: "main",
        state: "open",
        updatedAt: "2026-03-10T07:00:00.000Z",
      });
      expect(providerCalls).toContainEqual({
        operation: "listChangeRequests",
        headSelector: "contributor:main",
        state: "all",
        limit: 100,
      });
    }),
  );

  it.effect(
    "status ignores synthetic local branch aliases when the upstream remote name contains slashes",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("t3code-git-manager-");
        yield* initRepo(repoDir);
        const originDir = yield* createBareRemote();
        const upstreamDir = yield* createBareRemote();
        yield* configureRemote(repoDir, "origin", originDir, "origin");
        yield* configureRemote(repoDir, "my-org/upstream", upstreamDir, "my-org/upstream");

        yield* runGit(repoDir, ["checkout", "-b", "effect-atom"]);
        yield* runGit(repoDir, ["push", "-u", "origin", "effect-atom"]);
        yield* runGit(repoDir, ["push", "-u", "my-org/upstream", "effect-atom"]);
        yield* configureVisibleRemoteUrlWithLocalRewrite(
          repoDir,
          "origin",
          "git@github.com:pingdotgg/codething-mvp.git",
          originDir,
        );
        yield* runGit(repoDir, ["config", "remote.origin.pushurl", originDir]);
        yield* configureVisibleRemoteUrlWithLocalRewrite(
          repoDir,
          "my-org/upstream",
          "ssh://git@github.com/pingdotgg/codething-mvp.git",
          upstreamDir,
        );
        yield* runGit(repoDir, ["config", "remote.my-org/upstream.pushurl", upstreamDir]);
        yield* runGit(repoDir, ["checkout", "main"]);
        yield* runGit(repoDir, ["branch", "-D", "effect-atom"]);
        yield* runGit(repoDir, ["checkout", "--track", "my-org/upstream/effect-atom"]);

        const { manager, providerCalls } = yield* makeManager({
          providerScenario: {
            prListByHeadSelector: {
              "effect-atom": [
                {
                  number: 1618,
                  title: "Correct PR",
                  url: "https://github.com/pingdotgg/t3code/pull/1618",
                  baseRefName: "main",
                  headRefName: "effect-atom",
                  state: "open",
                  updatedAt: "2026-03-01T10:00:00Z",
                },
              ],
              "upstream/effect-atom": [
                {
                  number: 1518,
                  title: "Wrong PR",
                  url: "https://github.com/pingdotgg/t3code/pull/1518",
                  baseRefName: "main",
                  headRefName: "upstream/effect-atom",
                  state: "open",
                  updatedAt: "2026-04-01T10:00:00Z",
                },
              ],
            },
          },
        });

        const status = yield* manager.status({ cwd: repoDir });
        expect(status.refName).toBe("upstream/effect-atom");
        expect(status.pr).toEqual({
          number: 1618,
          title: "Correct PR",
          url: "https://github.com/pingdotgg/t3code/pull/1618",
          baseRef: "main",
          headRef: "effect-atom",
          state: "open",
          updatedAt: "2026-03-01T10:00:00.000Z",
        });
        expect(listedSelectors(providerCalls).includes("upstream/effect-atom")).toBe(false);
        expect(listedSelectors(providerCalls).includes("pingdotgg:upstream/effect-atom")).toBe(
          false,
        );
        expect(
          listedSelectors(providerCalls).includes("my-org/upstream:upstream/effect-atom"),
        ).toBe(false);
      }),
  );

  it.effect("status hides merged PRs on the default branch", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);

      const { manager } = yield* makeManager({
        providerScenario: {
          prListSequence: [
            [
              {
                number: 23,
                title: "Merged PR",
                url: "https://github.com/pingdotgg/codething-mvp/pull/23",
                baseRefName: "feature/status-default-branch-target",
                headRefName: "main",
                state: "merged",
                mergedAt: "2026-01-30T10:00:00Z",
                updatedAt: "2026-01-30T10:00:00Z",
              },
            ],
          ],
        },
      });

      const status = yield* manager.status({ cwd: repoDir });
      expect(status.refName).toBe("main");
      expect(status.pr).toBeNull();
    }),
  );

  it.effect("status does not inherit a merged PR from a feature branch's default upstream", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["remote", "set-head", "origin", "main"]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/from-main", "origin/main"]);

      const { manager, providerCalls } = yield* makeManager({
        providerScenario: {
          prListSequence: [
            [
              {
                number: 54,
                title: "Reverse merge from main",
                url: "https://github.com/pingdotgg/codething-mvp/pull/54",
                baseRefName: "je-filter-list",
                headRefName: "main",
                state: "merged",
                mergedAt: "2023-09-28T03:21:10Z",
                updatedAt: "2023-09-28T03:21:10Z",
              },
            ],
          ],
        },
      });

      const status = yield* manager.status({ cwd: repoDir });
      expect(status.refName).toBe("feature/from-main");
      expect(status.pr).toBeNull();
      expect(listed(providerCalls).length > 0).toBe(false);
    }),
  );

  it.effect("branch PR lookup in a fork checkout follows the branch's own published ref", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const forkDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", forkDir]);
      yield* runGit(repoDir, [
        "remote",
        "add",
        "upstream",
        "git@github.com:pingdotgg/codething-mvp.git",
      ]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["remote", "set-head", "origin", "main"]);
      // What a new worktree thread gets: its start point as upstream, nothing published.
      yield* runGit(repoDir, ["branch", "--track", "t3code/new-thread", "origin/main"]);
      yield* runGit(repoDir, ["branch", "--track", "feature/published", "origin/main"]);
      yield* runGit(repoDir, ["branch", "--track", "t3code/pr-300/main", "origin/main"]);
      yield* runGit(repoDir, ["branch", "--track", "feature/fork-merged", "origin/main"]);
      yield* runGit(repoDir, ["branch", "--track", "feature/fork-open", "origin/main"]);
      yield* runGit(repoDir, [
        "push",
        "origin",
        "feature/published",
        "feature/fork-merged",
        "feature/fork-open",
      ]);
      yield* configureVisibleRemoteUrlWithLocalRewrite(
        repoDir,
        "origin",
        "git@github.com:contributor/codething-mvp.git",
        forkDir,
      );

      const forkPullRequest = {
        baseRefName: "main",
        isCrossRepository: true,
        headRepositoryNameWithOwner: "contributor/codething-mvp",
        headRepositoryOwnerLogin: "contributor",
      } as const;
      const { service, calls } = createFakeSourceControlProvider({
        prListByRepository: {
          "contributor/codething-mvp": [
            {
              number: 12,
              title: "Merged inside the fork",
              url: "https://github.com/contributor/codething-mvp/pull/12",
              baseRefName: "main",
              headRefName: "feature/fork-merged",
              state: "merged",
              isCrossRepository: false,
              headRepositoryNameWithOwner: "contributor/codething-mvp",
              headRepositoryOwnerLogin: "contributor",
            },
            {
              number: 13,
              title: "Open inside the fork",
              url: "https://github.com/contributor/codething-mvp/pull/13",
              baseRefName: "main",
              headRefName: "feature/fork-open",
              state: "open",
              isCrossRepository: false,
              headRepositoryNameWithOwner: "contributor/codething-mvp",
              headRepositoryOwnerLogin: "contributor",
            },
          ],
        },
        prListByHeadSelector: {
          "contributor:main": [
            {
              ...forkPullRequest,
              number: 300,
              title: "Fork main",
              url: "https://github.com/pingdotgg/codething-mvp/pull/300",
              headRefName: "main",
              state: "merged",
            },
          ],
          "feature/published": [
            {
              ...forkPullRequest,
              number: 224,
              title: "Fork feature",
              url: "https://github.com/pingdotgg/codething-mvp/pull/224",
              headRefName: "feature/published",
              state: "open",
            },
          ],
        },
      });
      const { manager } = yield* makeManager({
        sourceControlProvider: {
          ...service,
          createsChangeRequestsIn: ({ repository }) =>
            Effect.succeed(repository === "pingdotgg/codething-mvp"),
        },
      });

      const unpublished = yield* manager.branchPullRequest({
        cwd: repoDir,
        branch: "t3code/new-thread",
      });
      expect(unpublished).toBeNull();
      expect(listedSelectors(calls)).toEqual([]);

      const published = yield* manager.branchPullRequest({
        cwd: repoDir,
        branch: "feature/published",
      });
      expect(published?.number).toBe(224);

      const pullRequestWorktree = yield* manager.branchPullRequest({
        cwd: repoDir,
        branch: "t3code/pr-300/main",
      });
      expect(pullRequestWorktree?.number).toBe(300);

      // Status keeps searching upstream only, so Create PR there stays available.
      expect(
        yield* manager.branchPullRequest({ cwd: repoDir, branch: "feature/fork-merged" }),
      ).toBeNull();
      // Cleanup also accepts a pull request merged inside the fork.
      const mergedInFork = yield* manager.branchPullRequest(
        { cwd: repoDir, branch: "feature/fork-merged" },
        { refresh: true, includeHeadRepository: true },
      );
      expect(mergedInFork).toMatchObject({
        number: 12,
        state: "merged",
        repositoryKey: "github.com/contributor/codething-mvp",
      });
      expect(
        yield* manager.branchPullRequest(
          { cwd: repoDir, branch: "feature/fork-open" },
          { refresh: true, includeHeadRepository: true },
        ),
      ).toBeNull();
    }),
  );

  it.effect("branch PR lookup ignores the PR of a local branch the branch tracks", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["remote", "set-head", "origin", "main"]);
      yield* runGit(repoDir, ["checkout", "-b", "develop"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "develop"]);
      // `--track` from a local branch, or `branch.autoSetupMerge=always`, records remote ".".
      yield* runGit(repoDir, ["checkout", "-b", "feature/local-base", "--track", "develop"]);

      const { manager, providerCalls } = yield* makeManager({
        providerScenario: {
          prListByHeadSelector: {
            develop: [
              {
                number: 61,
                title: "Release develop",
                url: "https://github.com/pingdotgg/codething-mvp/pull/61",
                baseRefName: "main",
                headRefName: "develop",
                state: "open",
                updatedAt: "2026-05-01T10:00:00Z",
              },
            ],
            // Someone else's branch of the same name; this one was never pushed.
            "feature/local-base": [
              {
                number: 62,
                title: "Another local base",
                url: "https://github.com/pingdotgg/codething-mvp/pull/62",
                baseRefName: "main",
                headRefName: "feature/local-base",
                state: "open",
                updatedAt: "2026-05-01T10:00:00Z",
              },
            ],
          },
        },
      });

      const status = yield* manager.status({ cwd: repoDir });
      expect(status.refName).toBe("feature/local-base");
      expect(status.pr).toBeNull();
      expect(listedSelectors(providerCalls).includes("develop")).toBe(false);

      const branchPullRequest = yield* manager.branchPullRequest({
        cwd: repoDir,
        branch: "feature/local-base",
      });
      expect(branchPullRequest).toBeNull();
    }),
  );

  it.effect(
    "status does not inherit a release PR from a worktree's non-default base upstream",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("t3code-git-manager-");
        yield* initRepo(repoDir);
        const remoteDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
        yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
        yield* runGit(repoDir, ["push", "origin", "main:dev"]);
        yield* runGit(repoDir, ["fetch", "origin"]);
        yield* runGit(repoDir, ["remote", "set-head", "origin", "main"]);
        yield* runGit(repoDir, ["checkout", "-b", "feature/from-dev", "origin/dev"]);
        yield* runGit(repoDir, ["config", "branch.feature/from-dev.t3-merge-base", "dev"]);

        const { manager, providerCalls } = yield* makeManager({
          providerScenario: {
            prListByHeadSelector: {
              dev: [
                {
                  number: 49,
                  title: "Release dev to main",
                  url: "https://github.com/pingdotgg/codething-mvp/pull/49",
                  baseRefName: "main",
                  headRefName: "dev",
                  state: "merged",
                  updatedAt: "2026-08-20T10:00:00Z",
                },
              ],
            },
          },
        });

        const status = yield* manager.status({ cwd: repoDir });
        expect(status.refName).toBe("feature/from-dev");
        expect(status.pr).toBeNull();
        expect(listedSelectors(providerCalls).includes("dev")).toBe(false);
      }),
  );

  it.effect("status finds a PR pushed under the branch's own name despite a default upstream", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["remote", "set-head", "origin", "main"]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/pushed-plain", "origin/main"]);
      yield* runGit(repoDir, ["push", "origin", "feature/pushed-plain"]);

      const { manager, providerCalls } = yield* makeManager({
        providerScenario: {
          prListByHeadSelector: {
            "feature/pushed-plain": [
              {
                number: 88,
                title: "Pushed without -u",
                url: "https://github.com/pingdotgg/codething-mvp/pull/88",
                baseRefName: "main",
                headRefName: "feature/pushed-plain",
                state: "open",
                updatedAt: "2026-05-01T10:00:00Z",
              },
            ],
          },
        },
      });

      const status = yield* manager.status({ cwd: repoDir });
      expect(status.refName).toBe("feature/pushed-plain");
      expect(status.pr?.number).toBe(88);
      expect(listedSelectors(providerCalls).includes("main")).toBe(false);
    }),
  );

  it.effect(
    "status finds a fork PR pushed under the branch's own name despite a default upstream",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("t3code-git-manager-");
        yield* initRepo(repoDir);
        const originDir = yield* createBareRemote();
        const forkDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
        yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
        yield* runGit(repoDir, ["remote", "set-head", "origin", "main"]);
        yield* configureRemote(repoDir, "team/fork", forkDir, "team/fork");
        yield* runGit(repoDir, ["checkout", "-b", "feature/fork-plain", "origin/main"]);
        yield* runGit(repoDir, ["push", "team/fork", "feature/fork-plain"]);
        yield* configureVisibleRemoteUrlWithLocalRewrite(
          repoDir,
          "origin",
          "git@github.com:pingdotgg/codething-mvp.git",
          originDir,
        );
        yield* configureVisibleRemoteUrlWithLocalRewrite(
          repoDir,
          "team/fork",
          "git@github.com:contributor/codething-mvp.git",
          forkDir,
        );

        const { manager, providerCalls } = yield* makeManager({
          providerScenario: {
            prListByHeadSelector: {
              "feature/fork-plain": [
                {
                  number: 89,
                  title: "Fork PR pushed without -u",
                  url: "https://github.com/pingdotgg/codething-mvp/pull/89",
                  baseRefName: "main",
                  headRefName: "feature/fork-plain",
                  state: "open",
                  updatedAt: "2026-05-01T10:00:00Z",
                  isCrossRepository: true,
                  headRepositoryNameWithOwner: "contributor/codething-mvp",
                  headRepositoryOwnerLogin: "contributor",
                },
              ],
            },
          },
        });

        const status = yield* manager.status({ cwd: repoDir });
        expect(status.pr?.number).toBe(89);
        expect(listedSelectors(providerCalls).includes("feature/fork-plain")).toBe(true);
        expect(
          listedSelectors(providerCalls).some((selector) => selector.startsWith("contributor:")),
        ).toBe(false);
        expect(listedSelectors(providerCalls).includes("main")).toBe(false);
      }),
  );

  it.effect("status prefers open PR when merged PR has newer updatedAt", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/status-open-over-merged"]);
      yield* runGit(repoDir, [
        "remote",
        "add",
        "origin",
        "https://github.com/pingdotgg/codething-mvp.git",
      ]);

      const { manager } = yield* makeManager({
        providerScenario: {
          prListSequence: [
            [
              {
                number: 45,
                title: "Merged PR",
                url: "https://github.com/pingdotgg/codething-mvp/pull/45",
                baseRefName: "main",
                headRefName: "feature/status-open-over-merged",
                state: "merged",
                mergedAt: "2026-01-31T10:00:00Z",
                updatedAt: "2026-02-01T10:00:00Z",
              },
              {
                number: 46,
                title: "Open PR",
                url: "https://github.com/pingdotgg/codething-mvp/pull/46",
                baseRefName: "main",
                headRefName: "feature/status-open-over-merged",
                state: "open",
                updatedAt: "2026-01-30T10:00:00Z",
              },
            ],
          ],
        },
      });

      const status = yield* manager.status({ cwd: repoDir });
      expect(status.refName).toBe("feature/status-open-over-merged");
      expect(status.pr).toEqual({
        number: 46,
        title: "Open PR",
        url: "https://github.com/pingdotgg/codething-mvp/pull/46",
        baseRef: "main",
        headRef: "feature/status-open-over-merged",
        state: "open",
        updatedAt: "2026-01-30T10:00:00.000Z",
      });
    }),
  );

  it.effect("status keeps the last known PR when a later lookup fails", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("t3code-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/pr-sticky"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/pr-sticky"]);

      const existingPr = {
        number: 214,
        title: "Sticky PR",
        url: "https://github.com/pingdotgg/codething-mvp/pull/214",
        baseRefName: "main",
        headRefName: "feature/pr-sticky",
      };
      const { manager } = yield* makeManager({
        providerScenario: {
          prListSequence: [[existingPr]],
          failWith: "The host is signed out.",
          failAfterCalls: 1,
        },
      });

      const first = yield* manager.status({ cwd: repoDir });
      expect(first.pr?.number).toBe(214);

      yield* manager.invalidateStatus(repoDir);
      const second = yield* manager.status({ cwd: repoDir });
      expect(second.pr?.number).toBe(214);
    }),
  );

  it.effect(
    "status does not reuse a stale PR after the branch is retargeted to a different upstream",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("t3code-git-manager-");
        yield* initRepo(repoDir);
        yield* runGit(repoDir, ["checkout", "-b", "feature/pr-retarget"]);

        const originRemote = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "origin", originRemote]);
        yield* runGit(repoDir, ["push", "-u", "origin", "feature/pr-retarget"]);

        const existingPr = {
          number: 214,
          title: "Sticky PR",
          url: "https://github.com/pingdotgg/codething-mvp/pull/214",
          baseRefName: "main",
          headRefName: "feature/pr-retarget",
        };
        const { manager } = yield* makeManager({
          providerScenario: {
            prListSequence: [[existingPr]],
            failWith: "The host is signed out.",
            failAfterCalls: 1,
          },
        });

        const first = yield* manager.status({ cwd: repoDir });
        expect(first.pr?.number).toBe(214);

        const forkRemote = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "fork", forkRemote]);
        yield* runGit(repoDir, ["push", "fork", "feature/pr-retarget"]);
        yield* runGit(repoDir, [
          "branch",
          "--set-upstream-to=fork/feature/pr-retarget",
          "feature/pr-retarget",
        ]);

        yield* manager.invalidateStatus(repoDir);
        const second = yield* manager.status({ cwd: repoDir });
        expect(second.pr).toBeNull();
      }),
  );
});

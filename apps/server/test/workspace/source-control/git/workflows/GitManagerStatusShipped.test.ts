// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { expect } from "vite-plus/test";

import * as GitManager from "../../../../../src/workspace/source-control/git/workflows/GitManager.ts";

import { createBareRemote, initRepo, layerGitManagerTest, listed, makeManager, makeTempDir, runGit, type FakeChangeRequest } from "./GitManagerHarness.ts";

it.layer(layerGitManagerTest)('GitManager status shipped', (it) => {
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
});

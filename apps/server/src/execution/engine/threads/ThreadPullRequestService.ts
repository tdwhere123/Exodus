import { CommandId, type ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationProjectShell,
  PullRequestSummary,
  ThreadLinkedPullRequest,
} from "@exodus/contracts/workspace";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadShell,
} from "@exodus/contracts/execution";
import { makeDrainableWorker } from "@exodus/shared/DrainableWorker";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as BackgroundPolicy from "../../../host/perception/BackgroundPolicy.ts";
import * as GitManager from "../../../workspace/source-control/git/workflows/GitManager.ts";
import * as GitVcsDriver from "../../../workspace/source-control/git/driver/GitVcsDriver.ts";
import * as ProjectStore from "../../../workspace/project/store/ProjectStore.ts";
import * as PullRequestService from "../../../workspace/source-control/pull-request/core/PullRequestService.ts";
import { makeLinkedThreadsChangeDetector } from "../../../workspace/source-control/pull-request/core/linkedThreads.ts";
import * as RepositoryIdentityResolver from "../../../workspace/project/store/RepositoryIdentityResolver.ts";
import { forkParked } from "../../../platform/lifecycle/serverActivation.ts";
import { sourceControlDefinitions } from "../../../workspace/source-control/forge/sourceControlDefinitions.ts";
import { type DueSweepController, registerDueSweep } from "../policy/dueSchedule.ts";
import { makeNoPullRequestRechecks } from "../policy/noPullRequestRechecks.ts";
import {
  threadPullRequestKeysEqual,
  threadPullRequestsOf,
} from "../../../workspace/source-control/forge/threadPullRequests.ts";
import { ThreadLinkWrites } from "../commands/thread/threadLinks.ts";
import * as Orchestrator from "../commands/router/Orchestrator.ts";
import type { PullRequestThread } from "../projection/codecs.ts";
import { ProjectionStoreV2 } from "../projection/ProjectionStore.ts";

class ThreadPullRequestServiceV2 extends Context.Service<
  ThreadPullRequestServiceV2,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly drain: Effect.Effect<void>;
  }
>()(
  "@exodus/server/execution/engine/threads/ThreadPullRequestService/ThreadPullRequestServiceV2",
) {}

function samePullRequest(
  left: ThreadLinkedPullRequest | null | undefined,
  right: ThreadLinkedPullRequest | null,
): boolean {
  if (left == null || right === null) return left == null && right === null;
  return (
    left.projectId === right.projectId &&
    left.repository.toLowerCase() === right.repository.toLowerCase() &&
    left.number === right.number &&
    left.url === right.url
  );
}

function pullRequestPredatesThread(
  pullRequest: Pick<PullRequestSummary, "state" | "closedAt" | "mergedAt">,
  createdAt: DateTime.Utc,
): boolean {
  const terminalAt =
    pullRequest.state === "merged"
      ? pullRequest.mergedAt
      : pullRequest.state === "closed"
        ? pullRequest.closedAt
        : null;
  return terminalAt != null && Date.parse(terminalAt) < DateTime.toEpochMillis(createdAt);
}

function pullRequestMatchesProject(
  pullRequest: GitManager.GitBranchPullRequest,
  project: OrchestrationProjectShell,
): boolean {
  return (
    pullRequest.repositoryKey !== null &&
    project.repositoryIdentity != null &&
    sourceControlDefinitions.canonicalRepositoryKey(pullRequest.repositoryKey) ===
      sourceControlDefinitions.canonicalRepositoryKey(project.repositoryIdentity.canonicalKey)
  );
}

const resolveProjectForPullRequestDiscovery = Effect.fn(
  "ThreadPullRequestServiceV2.resolveProject",
)(function* (
  project: OrchestrationProjectShell,
  repositoryIdentities: RepositoryIdentityResolver.RepositoryIdentityResolver["Service"],
  options?: { readonly refresh?: boolean },
) {
  // Post-turn discovery refreshes 15-minute identity caches because agents may add remotes.
  const repositoryIdentity = yield* repositoryIdentities.resolve(project.workspaceRoot, {
    refresh: options?.refresh ?? false,
  });
  return {
    project: { ...project, repositoryIdentity },
    repository: sourceControlDefinitions.repositorySelector(repositoryIdentity),
  };
});

export function projectWorkspaceMatchesSnapshot(
  currentProject: Option.Option<Pick<OrchestrationProjectShell, "workspaceRoot">>,
  expectedWorkspaceRoot: string,
): boolean {
  return (
    Option.isSome(currentProject) && currentProject.value.workspaceRoot === expectedWorkspaceRoot
  );
}

const BACKFILL_ATTEMPTS = 5;
const REPOSITORY_LOOKUP_CONCURRENCY = 4;

interface RefreshRequest {
  readonly threadId: ThreadId | null;
  readonly refresh: boolean;
  readonly backfill?: boolean;
}

export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const writeThreadLink = yield* ThreadLinkWrites;
  const projections = yield* ProjectionStoreV2;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const git = yield* GitManager.GitManager;
  const pullRequests = yield* PullRequestService.PullRequestService;
  const repositoryIdentities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const random = yield* SecureRandom.SecureRandom;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
  const pendingBackfill = new Map<ThreadId, number>();
  const noPullRequestRechecks = makeNoPullRequestRechecks();
  let lastComputedDueAtMs = Number.POSITIVE_INFINITY;
  let dueController: DueSweepController | null = null;
  let didInitialBackfill = false;

  const finishBackfill = (threads: ReadonlyArray<Pick<OrchestrationV2ThreadShell, "id">>) => {
    for (const thread of threads) pendingBackfill.delete(thread.id);
  };
  const failBackfill = (threads: ReadonlyArray<Pick<OrchestrationV2ThreadShell, "id">>) => {
    for (const thread of threads) {
      const remaining = pendingBackfill.get(thread.id);
      if (remaining === undefined) continue;
      if (remaining <= 1) pendingBackfill.delete(thread.id);
      else pendingBackfill.set(thread.id, remaining - 1);
    }
  };

  const readThreadSnapshot = ({ threadId, backfill }: RefreshRequest) =>
    projections.getPullRequestSnapshot(
      threadId === null ? { unsettledOnly: !(backfill || pendingBackfill.size > 0) } : { threadId },
    );

  // The tracked repositories a thread changed each have their own branch, so an open pull
  // request there is linked like one the thread opened. Only a thread's own events ask: the
  // sweep would query the host for every repository of every thread each minute.
  const linkRepositoryPullRequests = Effect.fn(
    "ThreadPullRequestServiceV2.linkRepositoryPullRequests",
  )(function* (
    thread: Pick<
      OrchestrationV2ThreadShell,
      "id" | "worktreePath" | "branch" | "archivedAt" | "pullRequests" | "linkedPullRequest"
    >,
    project: OrchestrationProjectShell,
    refresh: boolean,
  ) {
    const tracked = project.trackedFolders ?? [];
    if (tracked.length === 0 || thread.archivedAt !== null) return;
    const { checkpointScopes } = yield* projections.getCheckpointContext(thread.id);
    const cwds = new Set(
      checkpointScopes.flatMap((scope) =>
        typeof scope.repositoryPath === "string" &&
        tracked.some((folder) => folder.path === scope.repositoryPath)
          ? [scope.cwd]
          : [],
      ),
    );
    yield* Effect.forEach(
      cwds,
      (cwd) =>
        Effect.gen(function* () {
          const local = yield* git.localStatus({ cwd });
          if (!local.isRepo || local.refName === null || local.isDefaultRef) return;
          // A worktree thread's repositories are on its branch. A scope recorded before the
          // thread moved still names the shared checkout, whose branch is someone else's.
          if (thread.worktreePath !== null && local.refName !== thread.branch) return;
          const detected = yield* git.branchPullRequest(
            { cwd, branch: local.refName },
            { refresh, confirmTerminal: false },
          );
          if (detected === null || detected.state !== "open") return;
          const key = sourceControlDefinitions.parseChangeRequestUrl(detected.url)?.link;
          // A link the user removed from a stack stays as a tombstone and is not added back.
          if (
            key === undefined ||
            threadPullRequestsOf(thread).some((link) => threadPullRequestKeysEqual(link, key))
          ) {
            return;
          }
          const uuid = yield* random.uuidV4();
          yield* writeThreadLink({
            type: "thread.pull-request.link",
            commandId: CommandId.make(`server:thread-repository-pull-request:${thread.id}:${uuid}`),
            threadId: thread.id,
            host: key.host,
            repository: key.repository,
            number: key.number,
            url: detected.url,
            source: "created",
          });
        }).pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.logWarning("repository pull request lookup failed", {
                threadId: thread.id,
                cwd,
                cause: Cause.pretty(cause),
              }),
          ),
        ),
      { concurrency: REPOSITORY_LOOKUP_CONCURRENCY, discard: true },
    );
  });

  const planBranchThreadUpdate = Effect.fn("ThreadPullRequestServiceV2.planBranchThreadUpdate")(
    function* (
      thread: PullRequestThread,
      detected: GitManager.GitBranchPullRequest | null,
      detectedReference: ThreadLinkedPullRequest | null,
      dropsHistorical: boolean,
      isHistorical: boolean,
    ) {
      let branchPullRequest = dropsHistorical && isHistorical ? null : detectedReference;
      if (
        branchPullRequest === null &&
        thread.branch !== null &&
        thread.worktreePath === null &&
        thread.branchPullRequest != null
      ) {
        const previous = yield* pullRequests.summary(thread.branchPullRequest, {
          recoverTransientFailure: false,
        });
        if (
          previous.headBranch === thread.branch &&
          (previous.state === "merged" || previous.state === "closed")
        ) {
          branchPullRequest = thread.branchPullRequest;
        }
      }
      let replacement: ThreadLinkedPullRequest | undefined;
      if (
        (thread.pullRequests ?? []).length === 0 &&
        thread.linkedPullRequest != null &&
        detected?.state === "open" &&
        detectedReference !== null &&
        !samePullRequest(thread.linkedPullRequest, detectedReference)
      ) {
        const linked = yield* pullRequests.summary(thread.linkedPullRequest, {
          recoverTransientFailure: false,
        });
        if (linked.state === "merged" || linked.state === "closed") {
          replacement = detectedReference;
        }
      }
      if (
        samePullRequest(thread.branchPullRequest, branchPullRequest) &&
        replacement === undefined
      ) {
        pendingBackfill.delete(thread.id);
        return null;
      }
      return { thread, branchPullRequest, replacement };
    },
    (effect, thread) =>
      effect.pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) =>
            Effect.logWarning("thread pull request discovery failed", {
              threadId: thread.id,
              cause: Cause.pretty(cause),
            }).pipe(
              Effect.tap(() => Effect.sync(() => failBackfill([thread]))),
              Effect.as(null),
            ),
        ),
      ),
  );

  const dispatchBranchGroupUpdates = Effect.fnUntraced(function* (input: {
    readonly project: OrchestrationProjectShell;
    readonly first: PullRequestThread;
    readonly cwd: string;
    readonly detected: GitManager.GitBranchPullRequest | null;
    readonly snapshotSequence: number;
    readonly updates: ReadonlyArray<{
      readonly thread: PullRequestThread;
      readonly branchPullRequest: ThreadLinkedPullRequest | null;
      readonly replacement: ThreadLinkedPullRequest | undefined;
    }>;
  }) {
    const { project, first, cwd, detected, snapshotSequence, updates } = input;
    if (detected !== null && first.branch !== null) {
      const current = yield* git.branchPullRequest(
        { cwd, branch: first.branch },
        { freshGitState: true },
      );
      const currentIdentity = yield* repositoryIdentities.resolve(project.workspaceRoot, {
        refresh: true,
      });
      if (
        current === null ||
        current.number !== detected.number ||
        current.url !== detected.url ||
        current.state !== detected.state ||
        current.repositoryKey !== detected.repositoryKey ||
        !pullRequestMatchesProject(current, {
          ...project,
          repositoryIdentity: currentIdentity,
        })
      ) {
        return failBackfill(updates.map((update) => update.thread));
      }
    }

    yield* Effect.forEach(
      updates,
      ({ thread, branchPullRequest, replacement }) =>
        Effect.gen(function* () {
          const currentProject = yield* projectStore.getShell(project.id);
          if (!projectWorkspaceMatchesSnapshot(currentProject, project.workspaceRoot)) {
            return failBackfill([thread]);
          }
          const uuid = yield* random.uuidV4();
          yield* writeThreadLink({
            type: "thread.pull-request.sync",
            commandId: CommandId.make(`server:thread-pull-request:${thread.id}:${uuid}`),
            threadId: thread.id,
            projectId: project.id,
            snapshotSequence,
            expected: {
              workspaceRoot: project.workspaceRoot,
              branch: thread.branch,
              worktreePath: thread.worktreePath,
              linkedPullRequest: thread.linkedPullRequest ?? null,
              branchPullRequest: thread.branchPullRequest ?? null,
            },
            branchPullRequest,
            ...(replacement === undefined ? {} : { linkedPullRequest: replacement }),
          });
          pendingBackfill.delete(thread.id);
        }).pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.logWarning("thread pull request update failed", {
                threadId: thread.id,
                cause: Cause.pretty(cause),
              }).pipe(Effect.tap(() => Effect.sync(() => failBackfill([thread])))),
          ),
        ),
      { discard: true },
    );
  });

  const synchronizeBranchGroup = Effect.fnUntraced(function* (input: {
    readonly key: string;
    readonly group: ReadonlyArray<PullRequestThread>;
    readonly projects: ReadonlyMap<OrchestrationProjectShell["id"], OrchestrationProjectShell>;
    readonly snapshotSequence: number;
    readonly nowMs: number;
    readonly refresh: boolean;
    readonly skipGroup: boolean;
  }) {
    const { key, group, projects, snapshotSequence, nowMs, refresh } = input;
    const first = group[0]!;
    const project = projects.get(first.projectId);
    if (project === undefined) return finishBackfill(group);
    if (input.skipGroup) return;
    const { project: resolvedProject, repository } = yield* resolveProjectForPullRequestDiscovery(
      project,
      repositoryIdentities,
      { refresh },
    );
    if (first.branch !== null && repository === null) return finishBackfill(group);
    const cwd =
      first.worktreePath !== null &&
      (yield* fileSystem
        .exists(path.join(first.worktreePath, ".git"))
        .pipe(Effect.orElseSucceed(() => true)))
        ? first.worktreePath
        : project.workspaceRoot;
    const detected =
      first.branch === null
        ? null
        : yield* git.branchPullRequest(
            { cwd, branch: first.branch },
            { refresh, confirmTerminal: false },
          );
    if (first.branch !== null) noPullRequestRechecks.record(key, nowMs, detected !== null);
    if (detected !== null && !pullRequestMatchesProject(detected, resolvedProject)) {
      return finishBackfill(group);
    }
    const detectedReference =
      detected !== null && repository !== null
        ? {
            projectId: project.id,
            repository,
            number: detected.number,
            url: detected.url,
          }
        : null;
    const isHistoricalFor = (thread: (typeof group)[number]) =>
      detected !== null &&
      pullRequestPredatesThread(detected, thread.createdAt) &&
      !samePullRequest(thread.branchPullRequest, detectedReference);
    const dropsHistorical =
      detected !== null &&
      first.branch !== null &&
      group.some(isHistoricalFor) &&
      !(yield* git.checkedOutPullRequest({ cwd, branch: first.branch, url: detected.url }));

    const plans = yield* Effect.forEach(group, (thread) =>
      planBranchThreadUpdate(
        thread,
        detected,
        detectedReference,
        dropsHistorical,
        isHistoricalFor(thread),
      ),
    );
    const updates = plans.filter((plan) => plan !== null);
    if (updates.length === 0) return;

    yield* dispatchBranchGroupUpdates({
      project,
      first,
      cwd,
      detected,
      snapshotSequence,
      updates,
    });
  });

  const synchronize = Effect.fn("ThreadPullRequestServiceV2.synchronize")(function* (
    request: RefreshRequest,
  ) {
    const [threadSnapshot, projectShells] = yield* Effect.all([
      readThreadSnapshot(request),
      projectStore.listShells(),
    ]);
    const snapshotThreads =
      request.threadId === null
        ? threadSnapshot.threads.filter(
            (thread) => thread.lineage.relationshipToParent !== "subagent",
          )
        : threadSnapshot.threads;
    const projects = new Map(projectShells.map((project) => [project.id, project]));
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    if (request.backfill) {
      for (const thread of snapshotThreads) {
        if (
          (thread.settledOverride === "settled" || thread.settledAt !== null) &&
          thread.branchPullRequest == null
        ) {
          pendingBackfill.set(thread.id, BACKFILL_ATTEMPTS);
        }
      }
    }
    const visibleThreadIds = new Set(
      snapshotThreads.filter((thread) => thread.branch !== null).map((thread) => thread.id),
    );
    const checkedIds = request.threadId === null ? [...pendingBackfill.keys()] : [request.threadId];
    for (const threadId of checkedIds) {
      if (!visibleThreadIds.has(threadId)) pendingBackfill.delete(threadId);
    }
    const threads = snapshotThreads.filter(
      (thread) =>
        thread.archivedAt === null &&
        ((thread.settledOverride !== "settled" && thread.settledAt === null) ||
          request.threadId !== null ||
          pendingBackfill.has(thread.id)) &&
        (thread.branch !== null || thread.branchPullRequest != null),
    );
    const groups = Map.groupBy(threads, (thread) =>
      JSON.stringify([thread.projectId, thread.worktreePath, thread.branch]),
    );
    const scheduled = new Map(
      request.threadId !== null
        ? []
        : [...groups].filter(
            ([, group]) =>
              group[0]!.branch !== null &&
              group.every(
                (thread) => thread.branchPullRequest == null && !pendingBackfill.has(thread.id),
              ),
          ),
    );
    const scheduledBranches = Array.from(scheduled, ([key, group]) => ({
      key,
      activityAtMs: Math.max(...group.map((thread) => DateTime.toEpochMillis(thread.updatedAt))),
    }));
    const scheduledLookups = noPullRequestRechecks.select(nowMs, scheduledBranches);

    yield* Effect.forEach(
      groups,
      ([key, group]) =>
        synchronizeBranchGroup({
          key,
          group,
          projects,
          snapshotSequence: threadSnapshot.snapshotSequence,
          nowMs,
          refresh: request.refresh,
          skipGroup: scheduled.has(key) && !scheduledLookups.has(key),
        }).pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.logWarning("thread branch pull request lookup failed", {
                threadIds: group.map((thread) => thread.id),
                cause: Cause.pretty(cause),
              }).pipe(Effect.tap(() => Effect.sync(() => failBackfill(group)))),
          ),
        ),
      { concurrency: 32, discard: true },
    );

    const requested =
      request.threadId === null
        ? undefined
        : snapshotThreads.find((thread) => thread.id === request.threadId);
    const requestedProject =
      requested === undefined ? undefined : projects.get(requested.projectId);
    if (requested !== undefined && requestedProject !== undefined) {
      yield* linkRepositoryPullRequests(requested, requestedProject, request.refresh).pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) =>
            Effect.logWarning("repository pull request discovery failed", {
              threadId: requested.id,
              cause: Cause.pretty(cause),
            }),
        ),
      );
    }
    if (request.threadId === null) {
      noPullRequestRechecks.retain(groups);
      if (projectShells.length === 0 || threads.length === 0) {
        lastComputedDueAtMs = Number.POSITIVE_INFINITY;
      } else if (
        pendingBackfill.size > 0 ||
        [...groups.keys()].some((key) => !scheduled.has(key))
      ) {
        lastComputedDueAtMs = nowMs + 60_000;
      } else {
        lastComputedDueAtMs = noPullRequestRechecks.nextDueAtMs(nowMs, scheduledBranches);
      }
    }
  });

  // At most one queued request per thread, so a turn end's events share one lookup.
  // A request after that lookup starts queues another, so later host changes are still read.
  const queuedThreadRequests = new Map<ThreadId, { threadId: ThreadId; refresh: boolean }>();

  const worker = yield* makeDrainableWorker((request: RefreshRequest) =>
    Effect.suspend(() => {
      if (request.threadId !== null) queuedThreadRequests.delete(request.threadId);
      return synchronize(request);
    }).pipe(
      Effect.provideService(GitVcsDriver.BackgroundGitWork, true),
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logWarning("thread pull request refresh failed", {
            cause: Cause.pretty(cause),
          }),
      ),
    ),
  );

  const wakeParkedSweep = () =>
    dueController !== null && !Number.isFinite(lastComputedDueAtMs)
      ? dueController.wakeNow
      : Effect.void;

  const enqueueThread = (threadId: ThreadId, refresh: boolean) =>
    Effect.suspend(() => {
      const queued = queuedThreadRequests.get(threadId);
      if (queued !== undefined) {
        queued.refresh ||= refresh;
        return wakeParkedSweep();
      }
      const request = { threadId, refresh };
      queuedThreadRequests.set(threadId, request);
      return worker.enqueue(request).pipe(Effect.andThen(wakeParkedSweep()));
    });

  const linkedThreadsChange = makeLinkedThreadsChangeDetector();
  // A running linked thread can reorder its answers on every event, so reorders refresh readers at
  // most once per 10s, the cadence clients used to poll at.
  const linkedThreadReorders = yield* Queue.dropping<void>(1);

  const notifyLinkedThreads = (event: OrchestrationV2DomainEvent) => {
    switch (linkedThreadsChange(event)) {
      case "changed":
        return pullRequests.notifyLinkedThreadsChanged;
      case "reordered":
        return Queue.offer(linkedThreadReorders, undefined).pipe(Effect.asVoid);
      case null:
        return Effect.void;
    }
  };

  const processEvent = (event: OrchestrationV2DomainEvent) =>
    Effect.andThen(notifyLinkedThreads(event), refreshForEvent(event));

  const refreshForEvent = (event: OrchestrationV2DomainEvent) => {
    switch (event.type) {
      case "thread.created":
      case "thread.unarchived":
      case "thread.metadata-updated":
        return enqueueThread(event.threadId, false);
      case "thread.unsettled":
      case "checkpoint.captured":
        return enqueueThread(event.threadId, true);
      case "run.updated":
        if (
          event.payload.status === "completed" ||
          event.payload.status === "failed" ||
          event.payload.status === "cancelled" ||
          event.payload.status === "interrupted"
        ) {
          return enqueueThread(event.threadId, true);
        }
        break;
    }
    return Effect.void;
  };

  const start: ThreadPullRequestServiceV2["Service"]["start"] = Effect.fn(
    "ThreadPullRequestServiceV2.start",
  )(function* () {
    yield* forkParked(Stream.runForEach(orchestrator.streamDomainEvents, processEvent));
    yield* forkParked(
      Queue.take(linkedThreadReorders).pipe(
        Effect.andThen(pullRequests.notifyLinkedThreadsChanged),
        Effect.andThen(Effect.sleep("10 seconds")),
        Effect.forever,
      ),
    );
    const isOpportunistic = Effect.suspend(() => backgroundPolicy.shouldRunOpportunisticWork).pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        () => Effect.succeed(false),
      ),
    );
    dueController = yield* registerDueSweep({
      name: "thread-pull-request",
      errorMessage: "thread pull request sweep failed",
      run: Effect.gen(function* () {
        if (!didInitialBackfill) {
          didInitialBackfill = true;
          yield* worker.enqueue({ threadId: null, refresh: false, backfill: true });
          yield* worker.drain;
          return (yield* isOpportunistic) ? lastComputedDueAtMs : Number.POSITIVE_INFINITY;
        }
        if (!(yield* isOpportunistic)) {
          return Number.POSITIVE_INFINITY;
        }
        if ((yield* projectStore.listShells()).length === 0) {
          return Number.POSITIVE_INFINITY;
        }
        yield* worker.enqueue({ threadId: null, refresh: false });
        yield* worker.drain;
        return (yield* isOpportunistic) ? lastComputedDueAtMs : Number.POSITIVE_INFINITY;
      }),
    });
  });

  return { start, drain: worker.drain } satisfies ThreadPullRequestServiceV2["Service"];
});

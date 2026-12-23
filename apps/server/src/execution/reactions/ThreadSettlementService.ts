import { InternalCommandWrites } from "../kernel/writeAuthority.ts";
import {
  backgroundWorkHoldsCompletion,
  turnItemUpdateCanEndBackgroundWork,
} from "@exodus/shared/executionPendingBackgroundWork";
import { resolveProjectScripts, settleProjectScript } from "@exodus/shared/projectScripts";
import { resolveProjectSettings } from "@exodus/shared/projectSettings";
import { visibleThreadPullRequests } from "@exodus/shared/threadPullRequests";
import type { OrchestrationProjectShell } from "@exodus/contracts/workspace";
import { CommandId, type ThreadId } from "@exodus/contracts/protocol/identity";
import { isExecutionWorkActive, type ExecutionDomainEvent } from "@exodus/contracts/execution";
import { makeDrainableWorker } from "@exodus/shared/DrainableWorker";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as GitManager from "../../workspace/source-control/git/workflows/GitManager.ts";
import * as ProjectSetupScriptRunner from "../../workspace/project/worktrees/ProjectSetupScriptRunner.ts";
import * as PullRequestService from "../../workspace/source-control/pull-request/core/PullRequestService.ts";
import * as ServerSettings from "../../host/settings/serverSettings.ts";
import { forkParked } from "../../platform/lifecycle/serverActivation.ts";
import * as TerminalManager from "../../workspace/terminal/Manager.ts";
import * as GitVcsDriver from "../../workspace/source-control/git/driver/GitVcsDriver.ts";
import * as ProjectStore from "../../workspace/project/store/ProjectStore.ts";
import {
  legacyThreadPullRequestKey,
  threadPullRequestKeyOf,
} from "../../workspace/source-control/forge/threadPullRequests.ts";
import { sourceControlDefinitions } from "../../workspace/source-control/forge/sourceControlDefinitions.ts";
import {
  type DueSweepController,
  registerDueSweep,
} from "../../workspace/source-control/schedule/dueSchedule.ts";
import { makeNoPullRequestRechecks } from "../../workspace/source-control/pull-request/sync/noPullRequestRechecks.ts";
import { QUIET_SYNC_INTERVAL_MS } from "../../workspace/source-control/pull-request/sync/pullRequestSyncHelpers.ts";
import {
  autoSettlementConfigured,
  autoSettlementSettingsKey,
} from "../policy/settlementSettings.ts";
import {
  ACTIVE_SETTLEMENT_RETRY_MS,
  branchPullRequestKey,
  isAutoSettlementCandidate,
  isSnoozed,
  nextSettlementDueAtMs,
  pullRequestMatchesProject,
  quietPullRequestReadKey,
  resolveAutoSettlementAt,
  threadActivityAtMs,
  threadHasQueuedTurnStart,
  toMillis,
  type SettlementPullRequest,
  QUIET_AFTER_MS,
} from "./threadSettlementHelpers.ts";
import { EventSinkV2, liveDomainEvents } from "../commit/EventSink.ts";
import * as ProjectionStore from "../projection/ProjectionStore.ts";

export {
  autoSettlementSettingsKey,
  isAutoSettlementCandidate,
  isSnoozed,
  resolveAutoSettlementAt,
  threadHasQueuedTurnStart,
  type SettlementPullRequest,
};

export class ThreadSettlementServiceV2 extends Context.Service<
  ThreadSettlementServiceV2,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly drain: Effect.Effect<void>;
  }
>()("@exodus/server/execution/reactions/ThreadSettlementService/ThreadSettlementServiceV2") {}

export const make = Effect.gen(function* () {
  const writeCommand = yield* InternalCommandWrites;
  const eventSink = yield* EventSinkV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const git = yield* GitManager.GitManager;
  const pullRequests = yield* PullRequestService.PullRequestService;
  const random = yield* SecureRandom.SecureRandom;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const terminals = yield* TerminalManager.TerminalManager;
  const projectScripts = yield* ProjectSetupScriptRunner.ProjectSetupScriptRunner;

  const shellClosedThreads = new Set<ThreadId>();
  const quietOpenReadAt = new Map<string, number>();
  let quietPausedAtMs = Number.NEGATIVE_INFINITY;
  const pauseQuietReads = Effect.fn("ThreadSettlementServiceV2.pauseQuietReads")(function* () {
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    quietPausedAtMs = nowMs;
    const hadQuietOpen = quietOpenReadAt.size > 0;
    quietOpenReadAt.clear();
    if (hadQuietOpen) {
      lastComputedDueAtMs = Math.min(lastComputedDueAtMs, nowMs + ACTIVE_SETTLEMENT_RETRY_MS);
      yield* rescheduleDueFromEvent();
    }
  });
  const settleActionRunAt = new Map<ThreadId, number>();
  const noPullRequestRechecks = makeNoPullRequestRechecks();

  let lastComputedDueAtMs = Number.POSITIVE_INFINITY;
  let dueController: DueSweepController | null = null;

  const resolveLookupCwds = Effect.fnUntraced(function* (
    candidates: ReadonlyArray<ProjectionStore.ProjectionSettlementCandidate>,
    projects: ReadonlyMap<
      ProjectionStore.ProjectionSettlementCandidate["projectId"],
      OrchestrationProjectShell
    >,
  ) {
    const lookupCwdByThreadId = new Map<string, string>();
    yield* Effect.forEach(
      candidates,
      (thread) =>
        Effect.gen(function* () {
          const project = projects.get(thread.projectId);
          if (project === undefined || thread.branch === null) return;
          lookupCwdByThreadId.set(
            thread.id,
            thread.worktreePath !== null &&
              (yield* fileSystem
                .exists(path.join(thread.worktreePath, ".git"))
                .pipe(Effect.orElseSucceed(() => true)))
              ? thread.worktreePath
              : project.workspaceRoot,
          );
        }),
      { concurrency: 8, discard: true },
    );
    return lookupCwdByThreadId;
  });

  const makeLookupKey = (
    thread: ProjectionStore.ProjectionSettlementCandidate,
    lookupCwdByThreadId: ReadonlyMap<string, string>,
  ) => {
    const reference = thread.linkedPullRequest ?? thread.branchPullRequest;
    if (reference != null) {
      return JSON.stringify([
        thread.linkedPullRequest != null ? "linked" : "branch-reference",
        reference.projectId,
        reference.repository,
        reference.number,
        lookupCwdByThreadId.get(thread.id),
        thread.branch,
      ]);
    }
    if (thread.branch === null) return JSON.stringify(["none", thread.id]);
    const cwd = lookupCwdByThreadId.get(thread.id);
    return JSON.stringify(
      cwd === undefined ? ["missing-project", thread.id] : ["branch", cwd, thread.branch],
    );
  };

  const settleThreadRecord = Effect.fnUntraced(
    function* (
      thread: ProjectionStore.ProjectionSettlementCandidate,
      pullRequest: SettlementPullRequest | null,
    ) {
      if (thread.lineage.relationshipToParent === "subagent") {
        if (yield* terminals.hasActiveSubprocess({ threadId: thread.id })) return null;
        const uuid = yield* random.uuidV4();
        yield* writeCommand({
          type: "thread.auto-settle",
          commandId: CommandId.make(`server:auto-settle:${thread.id}:${uuid}`),
          threadId: thread.id,
          snapshotAt: thread.updatedAt,
        });
        return null;
      }
      const currentSettings = resolveProjectSettings(
        yield* settingsService.getSettings,
        thread.projectId,
      ).settings;
      const decisionNow = yield* DateTime.now;
      const settledAt = resolveAutoSettlementAt({
        thread,
        pullRequest,
        nowMs: DateTime.toEpochMillis(decisionNow),
        autoSettleAfterDays: currentSettings.sidebarAutoSettleAfterDays,
        autoSettleOnMerge: currentSettings.sidebarAutoSettleOnMerge,
        autoSettleKeepPullRequests: currentSettings.sidebarAutoSettleKeepPullRequests,
      });
      if (settledAt === null) return thread;
      if (yield* terminals.hasActiveSubprocess({ threadId: thread.id })) return null;
      const uuid = yield* random.uuidV4();
      yield* writeCommand({
        type: "thread.auto-settle",
        commandId: CommandId.make(`server:auto-settle:${thread.id}:${uuid}`),
        threadId: thread.id,
        snapshotAt: thread.updatedAt,
        settledAt,
      });
      return null;
    },
    (effect, thread) =>
      effect.pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) =>
            Effect.logWarning("automatic thread settlement skipped", {
              threadId: thread.id,
              cause: Cause.pretty(cause),
            }).pipe(Effect.as(null)),
        ),
      ),
  );

  const ownedByAnotherThread = (
    pullRequest: GitManager.GitBranchPullRequest | null,
    explicitlyLinked: ReadonlySet<string>,
  ) => {
    if (pullRequest === null || pullRequest.state === "open") return false;
    const key = branchPullRequestKey(pullRequest);
    return key !== null && explicitlyLinked.has(key);
  };

  const wouldGroupSettle = Effect.fnUntraced(function* (
    group: ReadonlyArray<ProjectionStore.ProjectionSettlementCandidate>,
    pullRequest: SettlementPullRequest,
  ) {
    const currentSettings = yield* settingsService.getSettings;
    const decisionNow = yield* DateTime.now;
    return group.some((thread) => {
      const { settings: s } = resolveProjectSettings(currentSettings, thread.projectId);
      return (
        resolveAutoSettlementAt({
          thread,
          pullRequest,
          nowMs: DateTime.toEpochMillis(decisionNow),
          autoSettleAfterDays: s.sidebarAutoSettleAfterDays,
          autoSettleOnMerge: s.sidebarAutoSettleOnMerge,
          autoSettleKeepPullRequests: s.sidebarAutoSettleKeepPullRequests,
        }) !== null
      );
    });
  });

  const resolveGroupPullRequest = Effect.fnUntraced(function* (input: {
    readonly group: ReadonlyArray<ProjectionStore.ProjectionSettlementCandidate>;
    readonly mergedPullRequest: PullRequestService.PullRequestMergeEvent | null;
    readonly nowMs: number;
    readonly projects: ReadonlyMap<
      ProjectionStore.ProjectionSettlementCandidate["projectId"],
      OrchestrationProjectShell
    >;
    readonly lookupCwdByThreadId: ReadonlyMap<string, string>;
    readonly explicitlyLinked: ReadonlySet<string>;
    readonly deferred: ReadonlySet<ThreadId>;
    readonly scheduledLookups: ReadonlySet<string> | null;
  }) {
    const { group, mergedPullRequest, nowMs, projects, lookupCwdByThreadId, explicitlyLinked } =
      input;
    const thread = group[0]!;
    const reference = thread.linkedPullRequest ?? thread.branchPullRequest;
    if (
      thread.linkedPullRequest == null &&
      reference != null &&
      explicitlyLinked.has(threadPullRequestKeyOf(legacyThreadPullRequestKey(reference)))
    ) {
      return undefined;
    }
    if (reference != null) {
      const matchesMerge =
        mergedPullRequest !== null &&
        reference.projectId === mergedPullRequest.projectId &&
        reference.repository.toLowerCase() === mergedPullRequest.repository.toLowerCase() &&
        reference.number === mergedPullRequest.number;
      if (!matchesMerge && !projects.has(reference.projectId)) {
        return yield* Effect.die(new Error("linked pull request project not found"));
      }
      const readKey = quietPullRequestReadKey(reference);
      const shellClosed = group.filter((member) => shellClosedThreads.delete(member.id)).length > 0;
      if (shellClosed) quietOpenReadAt.delete(readKey);
      else if (!matchesMerge && quietOpenReadAt.has(readKey)) {
        return { state: "open", closedAt: null, mergedAt: null } satisfies SettlementPullRequest;
      }
      const summary = matchesMerge
        ? ({
            state: "merged",
            closedAt: null,
            mergedAt: mergedPullRequest.mergedAt,
          } satisfies SettlementPullRequest)
        : yield* pullRequests.summary(
            {
              projectId: reference.projectId,
              repository: reference.repository,
              number: reference.number,
            },
            { recoverTransientFailure: false, bypassCache: shellClosed },
          );
      if (
        "updatedAt" in summary &&
        summary.state === "open" &&
        nowMs - quietPausedAtMs >= QUIET_SYNC_INTERVAL_MS &&
        nowMs - Date.parse(summary.updatedAt) >= QUIET_AFTER_MS
      ) {
        quietOpenReadAt.set(readKey, nowMs);
      }
      const terminal = {
        state: summary.state,
        closedAt: summary.closedAt ?? null,
        mergedAt: summary.mergedAt ?? null,
      } satisfies SettlementPullRequest;
      const cwd = lookupCwdByThreadId.get(thread.id);
      if (summary.state !== "open" && thread.branch !== null && cwd !== undefined) {
        if (!(yield* wouldGroupSettle(group, terminal))) return undefined;
        const current = yield* git.branchPullRequest(
          { cwd, branch: thread.branch },
          { refresh: true },
        );
        const project = projects.get(thread.projectId);
        if (
          current?.state === "open" &&
          project !== undefined &&
          pullRequestMatchesProject(current, project)
        ) {
          return current;
        }
      }
      return terminal;
    }
    if (thread.branch === null) return null;
    const cwd = lookupCwdByThreadId.get(thread.id);
    if (cwd === undefined) return yield* Effect.die(new Error("thread project not found"));
    const refresh = group.filter((member) => shellClosedThreads.delete(member.id)).length > 0;
    const key = makeLookupKey(thread, lookupCwdByThreadId);
    const hasDeferred = group.some((member) => input.deferred.has(member.id));
    if (
      input.scheduledLookups !== null &&
      !refresh &&
      !hasDeferred &&
      !input.scheduledLookups.has(key)
    ) {
      return undefined;
    }
    const remembered = yield* git.branchPullRequest(
      { cwd, branch: thread.branch },
      { refresh, confirmTerminal: false },
    );
    noPullRequestRechecks.record(key, nowMs, remembered !== null);
    if (refresh || remembered === null || remembered.state === "open") {
      return ownedByAnotherThread(remembered, explicitlyLinked) ? undefined : remembered;
    }
    if (
      !hasDeferred &&
      (ownedByAnotherThread(remembered, explicitlyLinked) ||
        !(yield* wouldGroupSettle(group, remembered)))
    ) {
      return undefined;
    }
    const fresh = yield* git.branchPullRequest(
      { cwd, branch: thread.branch },
      { freshGitState: true },
    );
    return ownedByAnotherThread(fresh, explicitlyLinked) ? undefined : fresh;
  });

  const processLookupGroups = Effect.fnUntraced(function* (input: {
    readonly groups: ReadonlyMap<string, Array<ProjectionStore.ProjectionSettlementCandidate>>;
    readonly mergedPullRequest: PullRequestService.PullRequestMergeEvent | null;
    readonly nowMs: number;
    readonly projects: ReadonlyMap<
      ProjectionStore.ProjectionSettlementCandidate["projectId"],
      OrchestrationProjectShell
    >;
    readonly lookupCwdByThreadId: ReadonlyMap<string, string>;
    readonly explicitlyLinked: ReadonlySet<string>;
    readonly deferred: ReadonlySet<ThreadId>;
    readonly scheduledLookups: ReadonlySet<string> | null;
  }) {
    let failedGroups = false;
    const settleDeferred = (group: ReadonlyArray<ProjectionStore.ProjectionSettlementCandidate>) =>
      Effect.forEach(
        group.filter((thread) => input.deferred.has(thread.id)),
        (thread) => settleThreadRecord(thread, null),
        { discard: true },
      );
    yield* Effect.forEach(
      input.groups.values(),
      (group) =>
        Effect.gen(function* () {
          const pullRequest = yield* resolveGroupPullRequest({ ...input, group }).pipe(
            Effect.catchIf(
              (error) => error._tag === "GitCommandError" && error.reason === "not_a_repository",
              () => Effect.void,
            ),
          );
          if (pullRequest === undefined) return yield* settleDeferred(group);
          yield* Effect.forEach(
            group,
            (thread) =>
              settleThreadRecord(
                thread,
                input.deferred.has(thread.id) && pullRequest?.state !== "open" ? null : pullRequest,
              ),
            { discard: true },
          );
        }).pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.sync(() => {
                failedGroups = true;
              }).pipe(
                Effect.andThen(
                  Effect.logWarning("automatic thread settlement skipped", {
                    threadIds: group.map((thread) => thread.id),
                    cause: Cause.pretty(cause),
                  }),
                ),
                Effect.andThen(settleDeferred(group)),
              ),
          ),
        ),
      { concurrency: 8, discard: true },
    );
    return failedGroups;
  });

  const sweep = Effect.fn("ThreadSettlementServiceV2.sweep")(function* (
    mergedPullRequest: PullRequestService.PullRequestMergeEvent | null,
    threadId?: ThreadId,
  ) {
    if (mergedPullRequest !== null) yield* pauseQuietReads();
    const settings = yield* settingsService.getSettings;
    const automaticSettlementEnabled = autoSettlementConfigured(settings);
    const threads = yield* projections.getSettlementCandidates(threadId);
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    for (const [key, readAtMs] of quietOpenReadAt) {
      if (nowMs - readAtMs >= QUIET_SYNC_INTERVAL_MS) quietOpenReadAt.delete(key);
    }
    if (threads.length === 0) {
      if (threadId === undefined) {
        lastComputedDueAtMs = Number.POSITIVE_INFINITY;
        noPullRequestRechecks.retain(new Map());
      }
      return;
    }
    const projectShells = yield* projectStore.listShells();
    const projects = new Map(projectShells.map((project) => [project.id, project]));
    const candidates = threads.filter(
      (thread) =>
        (automaticSettlementEnabled || thread.lineage.relationshipToParent === "subagent") &&
        isAutoSettlementCandidate(thread, nowMs),
    );
    const deferred = new Set<ThreadId>();
    const settledOrSkipped = yield* Effect.forEach(
      candidates,
      (thread) => {
        if (thread.lineage.relationshipToParent === "subagent") {
          return settleThreadRecord(thread, null);
        }
        const projectSettings = resolveProjectSettings(settings, thread.projectId).settings;
        const settledAt = resolveAutoSettlementAt({
          thread,
          pullRequest: null,
          nowMs,
          autoSettleAfterDays: projectSettings.sidebarAutoSettleAfterDays,
          autoSettleOnMerge: projectSettings.sidebarAutoSettleOnMerge,
          autoSettleKeepPullRequests: projectSettings.sidebarAutoSettleKeepPullRequests,
        });
        if (settledAt === null) return Effect.succeed(thread);
        if (
          projectSettings.sidebarAutoSettleKeepPullRequests &&
          thread.branch !== null &&
          visibleThreadPullRequests(thread.pullRequests ?? []).length === 0
        ) {
          deferred.add(thread.id);
          return Effect.succeed(thread);
        }
        return settleThreadRecord(thread, null);
      },
      { concurrency: 8 },
    );
    const lookupCandidates = settledOrSkipped
      .filter((thread) => thread !== null)
      .filter((thread) => visibleThreadPullRequests(thread.pullRequests ?? []).length === 0)
      .filter(
        (thread) =>
          thread.branch !== null ||
          thread.linkedPullRequest != null ||
          thread.branchPullRequest != null,
      );
    const lookupCwdByThreadId = yield* resolveLookupCwds(lookupCandidates, projects);
    if (mergedPullRequest !== null) {
      const cwds = [...new Set(lookupCwdByThreadId.values())];
      yield* Effect.forEach(cwds, (cwd) => git.invalidateStatus(cwd), {
        concurrency: 8,
        discard: true,
      });
    }
    const groups = Map.groupBy(lookupCandidates, (t) => makeLookupKey(t, lookupCwdByThreadId));
    const explicitlyLinked = new Set(
      groups.size === 0
        ? []
        : (yield* projections.getThreadsWithPullRequests(undefined, {
            includeArchived: true,
          })).flatMap((thread) =>
            visibleThreadPullRequests(thread.pullRequests ?? []).map(threadPullRequestKeyOf),
          ),
    );
    const scheduledBranches = [...groups]
      .filter(
        ([key, group]) =>
          key.startsWith('["branch",') && !group.some((member) => deferred.has(member.id)),
      )
      .map(([key, group]) => ({
        key,
        activityAtMs: Math.max(...group.map(threadActivityAtMs)),
      }));
    const scheduledLookups =
      mergedPullRequest !== null || threadId !== undefined
        ? null
        : noPullRequestRechecks.select(nowMs, scheduledBranches);
    const failedGroups = yield* processLookupGroups({
      groups,
      mergedPullRequest,
      nowMs,
      projects,
      lookupCwdByThreadId,
      explicitlyLinked,
      deferred,
      scheduledLookups,
    });
    if (threadId === undefined) {
      noPullRequestRechecks.retain(groups);
      lastComputedDueAtMs = nextSettlementDueAtMs({
        threads,
        nowMs,
        settings,
        quietOpenReadAt,
        quietPausedAtMs,
        noPullRequestRechecks,
        scheduledBranches,
        retryNextTick: failedGroups,
      });
    }
  });

  const runSweep = (
    mergedPullRequest: PullRequestService.PullRequestMergeEvent | null,
    threadId?: ThreadId,
  ) =>
    sweep(mergedPullRequest, threadId).pipe(
      Effect.provideService(GitVcsDriver.BackgroundGitWork, true),
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logWarning("automatic thread settlement sweep failed", {
            cause: Cause.pretty(cause),
          }),
      ),
    );
  let fullSweepPending = false;
  const fullSweeps = yield* makeDrainableWorker(() => {
    fullSweepPending = false;
    return runSweep(null);
  });
  const enqueueFullSweep = () =>
    Effect.suspend(() => {
      if (fullSweepPending) return Effect.void;
      fullSweepPending = true;
      return fullSweeps.enqueue(undefined);
    });
  const rescheduleDueFromEvent = () =>
    dueController === null ? Effect.void : dueController.reschedule(lastComputedDueAtMs);

  const threadSweeps = yield* FiberSet.make<void>();
  const threadSweepSlots = yield* Semaphore.make(8);
  const threadSweepStates = new Map<ThreadId, "queued" | "running" | "rerun">();
  const sweepThread = (
    threadId: ThreadId,
  ): Effect.Effect<void, Effect.Error<ReturnType<typeof runSweep>>> =>
    Effect.sync(() => threadSweepStates.set(threadId, "running")).pipe(
      Effect.andThen(runSweep(null, threadId)),
      threadSweepSlots.withPermits(1),
      Effect.andThen(
        Effect.suspend(() => {
          if (threadSweepStates.get(threadId) === "rerun") return sweepThread(threadId);
          threadSweepStates.delete(threadId);
          return Effect.void;
        }),
      ),
    );
  const enqueueThread = (threadId: ThreadId) =>
    Effect.suspend(() => {
      const wake = dueController === null ? Effect.void : dueController.wakeNow;
      const state = threadSweepStates.get(threadId);
      if (state === "running") threadSweepStates.set(threadId, "rerun");
      if (state !== undefined) return Effect.void;
      threadSweepStates.set(threadId, "queued");
      return sweepThread(threadId).pipe(
        FiberSet.run(threadSweeps),
        Effect.andThen(!Number.isFinite(lastComputedDueAtMs) ? wake : Effect.void),
        Effect.asVoid,
      );
    });

  const cleanUpSettledThread = Effect.fn("ThreadSettlementServiceV2.cleanUpSettledThread")(
    function* (threadId: ThreadId) {
      const settled = yield* projections.getThread(threadId);
      if (settled.deletedAt !== null || settled.settledOverride !== "settled") return;
      yield* terminals.closeOnSettle({ threadId });
      const worktreePath = settled.worktreePath;
      if (worktreePath === null) return;
      if (!(yield* fileSystem.exists(worktreePath))) {
        const project =
          settled.projectId === null
            ? undefined
            : Option.getOrUndefined(yield* projectStore.getShell(settled.projectId));
        if (
          project !== undefined &&
          settleProjectScript(resolveProjectScripts(yield* settingsService.getSettings, project))
        ) {
          yield* Effect.logWarning(
            "settle script skipped: the thread's worktree no longer exists",
            { threadId, worktreePath },
          );
        }
        return;
      }
      const thread = yield* projections.getThread(threadId);
      if (thread.deletedAt !== null || thread.settledOverride !== "settled") return;
      const settledAtMs = toMillis(thread.settledAt);
      if (settledAtMs === null || settleActionRunAt.get(threadId) === settledAtMs) return;
      if (
        thread.lineage.relationshipToParent === "subagent" &&
        thread.lineage.parentThreadId !== null
      ) {
        const parent = yield* projections.getThread(thread.lineage.parentThreadId).pipe(
          Effect.catchTags({
            ProjectionStoreThreadNotFoundError: () => Effect.succeed(null),
          }),
        );
        if (parent?.worktreePath === worktreePath) return;
      }
      if (thread.projectId === null) return;
      const run = yield* projectScripts.runForThread({
        threadId,
        projectId: thread.projectId,
        worktreePath,
        trigger: "settle",
        observeCompletion: {},
      });
      settleActionRunAt.set(threadId, settledAtMs);
      if (run.status === "started" && run.completion) {
        yield* run.completion.pipe(Effect.forkDetach);
      }
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) =>
            Effect.logWarning("cleaning up a settled thread failed", {
              threadId,
              cause: Cause.pretty(cause),
            }),
        ),
      ),
  );

  const processEvent = (event: ExecutionDomainEvent) => {
    switch (event.type) {
      case "thread.settled":
        return cleanUpSettledThread(event.threadId).pipe(Effect.andThen(enqueueFullSweep()));
      case "thread.archived":
      case "thread.deleted":
      case "thread.unsettled":
      case "thread.unarchived":
      case "thread.created":
      case "thread.snoozed":
      case "thread.unsnoozed":
        return enqueueFullSweep().pipe(Effect.andThen(rescheduleDueFromEvent()));
      case "thread.pull-request-link-updated":
      case "thread.pull-request-synced":
      case "thread.issue-synced":
      case "provider-session.detached":
      case "run.background-work-cancelled":
        return enqueueThread(event.threadId);
      case "subagent.updated":
        return isExecutionWorkActive(event.payload.status)
          ? Effect.void
          : enqueueThread(event.threadId);
      case "provider-thread.updated":
        return backgroundWorkHoldsCompletion(event.payload.pendingBackgroundTasks ?? [])
          ? Effect.void
          : enqueueThread(event.threadId);
      case "turn-item.updated": {
        const item = event.payload;
        if (
          item.type === "command_execution" &&
          !isExecutionWorkActive(item.status) &&
          sourceControlDefinitions.definitions.some(
            (definition) => definition.changeRequestCloseCommand?.test(item.input) === true,
          )
        ) {
          shellClosedThreads.add(event.threadId);
        }
        return turnItemUpdateCanEndBackgroundWork(item)
          ? enqueueThread(event.threadId)
          : Effect.void;
      }
      case "provider-session.updated":
        return event.payload.status !== "starting" && event.payload.status !== "running"
          ? enqueueThread(event.threadId)
          : Effect.void;
      case "run.updated":
        return ["completed", "interrupted", "failed", "cancelled", "rolled_back"].includes(
          event.payload.status,
        )
          ? enqueueThread(event.threadId)
          : Effect.void;
      default:
        return Effect.void;
    }
  };

  const start: ThreadSettlementServiceV2["Service"]["start"] = Effect.fn(
    "ThreadSettlementServiceV2.start",
  )(function* () {
    dueController = yield* registerDueSweep({
      name: "thread-settlement",
      errorMessage: "automatic thread settlement sweep failed",
      run: enqueueFullSweep().pipe(
        Effect.andThen(fullSweeps.drain),
        Effect.andThen(Effect.sync(() => lastComputedDueAtMs)),
      ),
    });
    const settingsChanges = yield* settingsService.subscribeChanges;
    const mergedPullRequests = yield* pullRequests.subscribeMerges;
    const events = liveDomainEvents(eventSink);
    const initialSettings = yield* settingsService.getSettings.pipe(Effect.orDie);
    let lastSettlementSettings = autoSettlementSettingsKey(initialSettings);
    yield* forkParked(
      Stream.runForEach(settingsChanges, (settings) => {
        const key = autoSettlementSettingsKey(settings);
        if (key === lastSettlementSettings) return Effect.void;
        lastSettlementSettings = key;
        return enqueueFullSweep().pipe(
          Effect.andThen(fullSweeps.drain),
          Effect.andThen(rescheduleDueFromEvent()),
        );
      }),
    );
    yield* forkParked(
      Stream.runForEach(mergedPullRequests, (event) =>
        runSweep(event).pipe(Effect.andThen(rescheduleDueFromEvent())),
      ),
    );
    yield* forkParked(Stream.runForEach(pullRequests.subscribeRefreshes, pauseQuietReads));
    yield* forkParked(
      Stream.runForEach(events, processEvent).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Thread settlement event stream failed", { cause }),
        ),
      ),
    );
  });

  return {
    start,
    drain: Effect.andThen(fullSweeps.drain, FiberSet.awaitEmpty(threadSweeps)),
  } satisfies ThreadSettlementServiceV2["Service"];
});

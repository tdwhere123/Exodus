import type { MessageId, ProjectId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
} from "@exodus/contracts/execution";
import type {
  OrchestratorMcpFailure,
  OrchestratorMcpThreadListInput,
  OrchestratorMcpThreadListResult,
  OrchestratorMcpThreadReadInput,
  OrchestratorMcpThreadReadResult,
  OrchestratorMcpThreadTimelineItem,
} from "@exodus/contracts/protocol/mcp";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as ExodusMcpAccess from "../../../access/session/McpAccess.ts";
import {
  hasEphemeralWorkerExecutionBinding,
  isNonWakingWorkerSubagent,
} from "../../../execution/engine/commands/thread/runtimeRequests.ts";
import { inheritedRunFork } from "../../../execution/engine/projection/ProjectionStore.ts";
import * as ThreadManagementService from "../../../execution/engine/threads/ThreadManagementService.ts";
import { isSnoozed } from "../../../execution/engine/reactions/ThreadSettlementService.ts";
import type { makeCallerContext } from "../access/callerContext.ts";
import type { McpInvocationScope, McpThreadInvocationScope } from "../../../protocol/command/McpInvocationContext.ts";
import {
  errorMessage,
  failure,
  threadManagementFailure,
  threadNotFound,
  unavailable,
} from "../access/threadAccess.ts";
import {
  DEFAULT_THREAD_ITEM_MAX_CHARS,
  DEFAULT_THREAD_LIST_LIMIT,
  DEFAULT_THREAD_READ_LIMIT,
  DEFAULT_THREAD_RUN_LIMIT,
  LIVE_LISTED_THREAD_STATUSES,
  listItemFromShell,
  listedThreadStatus,
  threadDetail,
  threadRun,
  threadSettlement,
  timelineItemsWithinBudget,
  isHumanRuntimeRequestItem,
} from "./threadTimeline.ts";

type ThreadReadManagement = Pick<
  ThreadManagementService.ThreadManagementService["Service"],
  | "getThreadShell"
  | "getProjectThreadRecords"
  | "getRunCount"
  | "findThreadLineage"
  | "listProjectThreads"
  | "listActiveShellIndex"
  | "getShellSnapshot"
  | "getTimelinePage"
  | "getThreadRecords"
>;

interface ThreadReadDependencies {
  readonly threadManagement: ThreadReadManagement;
  readonly callerContext: Pick<
    ReturnType<typeof makeCallerContext>,
    "loadCaller" | "resolveProjectTarget"
  >;
  readonly requireProject: (projectId: ProjectId) => Effect.Effect<unknown, OrchestratorMcpFailure>;
  readonly acknowledgeReadTaskResults: (input: {
    readonly scope: McpThreadInvocationScope;
    readonly parent: Pick<OrchestrationV2ThreadProjection, "thread">;
    readonly target: Pick<
      OrchestrationV2ThreadProjection,
      "thread" | "runs" | "providerTurns" | "contextTransfers"
    >;
    readonly items: ReadonlyArray<OrchestratorMcpThreadTimelineItem>;
    readonly returnedRunIds: ReadonlySet<RunId | null>;
    readonly readPastEnd: boolean;
  }) => Effect.Effect<void, OrchestratorMcpFailure>;
}

const workerRequestSources = Effect.fn("OrchestratorMcpService.workerRequestSources")(function* (
  threads: ThreadReadManagement,
  target: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">,
  rows: OrchestrationV2ThreadProjection["visibleTurnItems"],
) {
  const sources = new Set(
    rows
      .filter(({ item }) => isHumanRuntimeRequestItem(item))
      .map(({ sourceThreadId }) => sourceThreadId),
  );
  return new Set(
    yield* Effect.filter(sources, (sourceId) =>
      Effect.gen(function* () {
        if (yield* hasEphemeralWorkerExecutionBinding(sourceId)) return true;
        const source =
          sourceId === target.thread.id
            ? target
            : yield* threads.getThreadRecords(sourceId, ["runs"]);
        const parentId = source.thread.lineage.parentThreadId;
        if (parentId === null) return false;
        const { subagents } = yield* threads.getThreadRecords(parentId, ["subagents"]);
        return isNonWakingWorkerSubagent({
          childThreadId: sourceId,
          forkedFrom: source.thread.forkedFrom,
          parentSubagents: subagents,
          taskIds: source.runs.flatMap((run) => run.delegatedTaskId ?? []),
        });
      }).pipe(Effect.mapError(unavailable)),
    ),
  );
});

export const makeThreadRead = ({
  threadManagement,
  callerContext,
  requireProject,
  acknowledgeReadTaskResults,
}: ThreadReadDependencies) => {
  const loadReadableThread = Effect.fn("OrchestratorMcpService.loadReadableThread")(function* (
    scope: McpInvocationScope,
    threadId: ThreadId,
    runLimit: number,
  ) {
    const { parent } = yield* callerContext.loadCaller(scope, []);
    const shell = yield* threadManagement
      .getThreadShell(threadId, { includeInheritedItems: false })
      .pipe(Effect.mapError(threadManagementFailure));
    if (shell === null || shell.deletedAt !== null) {
      return yield* threadNotFound(
        threadManagement,
        scope,
        threadId,
        `Thread ${threadId} is no longer available.`,
      );
    }
    yield* ExodusMcpAccess.authorizeTarget(scope, {
      threadId,
      projectId: shell.projectId,
    });
    const input = { projectId: shell.projectId, threadId };
    // Acknowledging a caller's child-task result matches it against every run and transfer.
    if (
      parent !== undefined &&
      shell.lineage.parentThreadId === parent.thread.id &&
      shell.lineage.relationshipToParent === "subagent"
    ) {
      const target = yield* threadManagement
        .getProjectThreadRecords(input, [
          "runs",
          "providerTurns",
          "runtimeRequests",
          "contextTransfers",
        ])
        .pipe(Effect.mapError(threadManagementFailure));
      return { parent, target, shell, runCount: target.runs.length } as const;
    }
    // Long threads hold thousands of runs; the read shows only the recent and active ones.
    const [records, runCount] = yield* Effect.all([
      threadManagement.getProjectThreadRecords(input, ["runs", "runtimeRequests"], {
        latestRunLimit: runLimit,
        runStatuses: ThreadManagementService.ACTIVE_RUN_STATUSES,
        runtimeRequestStatuses: ["pending"],
      }),
      threadManagement.getRunCount(threadId),
    ]).pipe(Effect.mapError(threadManagementFailure));
    const { providerTurns } = yield* threadManagement
      .getProjectThreadRecords(input, ["providerTurns"], {
        providerTurnAttemptIds: records.runs.flatMap((run) => run.activeAttemptId ?? []),
      })
      .pipe(Effect.mapError(threadManagementFailure));
    const target = { ...records, providerTurns, contextTransfers: [] };
    return { parent, target, shell, runCount } as const;
  });

  const resolveAuthorizedAncestry = Effect.fn("OrchestratorMcpService.resolveAuthorizedAncestry")(
    function* (
      scope: McpInvocationScope,
      thread: Pick<OrchestrationV2ThreadShell, "id" | "projectId" | "forkedFrom" | "lineage">,
    ) {
      if (scope.thread === undefined) return { sourceProjects: undefined, parentVisible: true };
      const readAncestor = (threadId: ThreadId) =>
        threadManagement.findThreadLineage(threadId).pipe(Effect.mapError(unavailable));
      const sourceVisible = ({
        id,
        projectId,
      }: Pick<OrchestrationV2ThreadShell, "id" | "projectId">) =>
        ExodusMcpAccess.targetVisible(scope, { threadId: id, projectId });
      const sourceProjects = new Map<ThreadId, ProjectId>([[thread.id, thread.projectId]]);
      const seen = new Set([thread.id]);
      let sourceId = inheritedRunFork(thread)?.threadId ?? null;
      while (sourceId !== null && !seen.has(sourceId)) {
        seen.add(sourceId);
        const source = yield* readAncestor(sourceId);
        if (source === null) break;
        if (yield* sourceVisible(source)) sourceProjects.set(source.id, source.projectId);
        sourceId = source.fork?.threadId ?? null;
      }
      const parentId = thread.lineage.parentThreadId;
      const parent =
        parentId !== null && !seen.has(parentId) ? yield* readAncestor(parentId) : null;
      const parentVisible =
        parentId === null ||
        sourceProjects.has(parentId) ||
        (parent !== null && (yield* sourceVisible(parent)));
      return { sourceProjects, parentVisible };
    },
  );

  // Shares OrchestratorMcpService.listThreads's span while loading a bounded page of thread shells.
  const loadListThreadPage = Effect.fnUntraced(function* (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadListInput,
    projectId: ProjectId | null,
    nowMs: number,
  ) {
    const listFailure = (error: unknown) =>
      failure("orchestration_error", `Unable to list threads: ${errorMessage(error)}`);
    const projectThreads = yield* Effect.filter(
      yield* threadManagement
        .listProjectThreads({
          projectId: projectId ?? undefined,
          includeSubagents: input.includeSubagents !== false,
        })
        .pipe(Effect.mapError(listFailure)),
      ({ id, projectId }) => ExodusMcpAccess.targetVisible(scope, { threadId: id, projectId }),
    );
    // An empty list is no filter: clients that fill every optional field send `[]`.
    const statuses =
      input.statuses === undefined || input.statuses.length === 0 ? null : new Set(input.statuses);
    const titleContains = input.titleContains?.toLocaleLowerCase();
    // A live status needs a source the index's mayBeLive covers, so a live-only filter
    // skips building shells for every thread that cannot match.
    const mayBeLiveIds =
      statuses !== null && [...statuses].every((status) => LIVE_LISTED_THREAD_STATUSES.has(status))
        ? new Set(
            (yield* threadManagement
              .listActiveShellIndex()
              .pipe(Effect.mapError(listFailure))).flatMap((entry) =>
              entry.mayBeLive ? [entry.id] : [],
            ),
          )
        : null;
    const candidates = projectThreads
      .filter((thread) => mayBeLiveIds === null || mayBeLiveIds.has(thread.id))
      .filter(
        (thread) =>
          input.settled === undefined || threadSettlement(thread).settled === input.settled,
      )
      .filter(
        (thread) =>
          titleContains === undefined || thread.title.toLocaleLowerCase().includes(titleContains),
      )
      // Only a snooze that ends later can hold, so the rest skip building a shell.
      .filter(
        (thread) =>
          input.snoozed !== true ||
          (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs),
      );
    // Shells are the costly part, so build them only for the threads the page needs.
    const shellsOf = (
      threads: ReadonlyArray<Pick<OrchestrationV2ThreadShell, "id" | "projectId">>,
    ) =>
      threads.length === 0
        ? Effect.succeed([])
        : threadManagement
            .getShellSnapshot({
              location: "active",
              threadIds: threads.map(({ id }) => id),
              includeInheritedItems: scope.thread === undefined,
            })
            .pipe(
              Effect.map((snapshot) => {
                const shellsById = new Map(snapshot.threads.map((shell) => [shell.id, shell]));
                return threads.flatMap(({ id, projectId }) => {
                  const shell = shellsById.get(id);
                  return shell?.projectId === projectId ? [shell] : [];
                });
              }),
              Effect.mapError(listFailure),
            );
    const cursor = input.cursor ?? 0;
    const limit = input.limit ?? DEFAULT_THREAD_LIST_LIMIT;
    if (statuses === null && input.snoozed === undefined) {
      return {
        page: yield* shellsOf(candidates.slice(cursor, cursor + limit)),
        total: candidates.length,
        cursor,
        limit,
      };
    }
    // Status and snooze state are derived from the shell.
    const filtered = (yield* shellsOf(candidates))
      .filter((thread) => statuses === null || statuses.has(listedThreadStatus(thread)))
      .filter(
        (thread) => input.snoozed === undefined || isSnoozed(thread, nowMs) === input.snoozed,
      );
    return {
      page: filtered.slice(cursor, cursor + limit),
      total: filtered.length,
      cursor,
      limit,
    };
  });

  // Shares OrchestratorMcpService.readThread's span while loading message rows for timeline items.
  const loadTimelineMessages = Effect.fnUntraced(function* (
    shellId: ThreadId,
    items: ReadonlyArray<OrchestrationV2ThreadProjection["visibleTurnItems"][number]>,
    sourceProjects: ReadonlyMap<ThreadId, ProjectId> | undefined,
  ) {
    const messageIdsByThread = new Map<ThreadId, Array<MessageId>>();
    for (const row of items) {
      if (row.item.type !== "user_message" && row.item.type !== "assistant_message") continue;
      const ids = messageIdsByThread.get(row.sourceThreadId) ?? [];
      ids.push(row.item.messageId);
      messageIdsByThread.set(row.sourceThreadId, ids);
    }
    const sourceMessages = yield* Effect.forEach(
      [...messageIdsByThread],
      ([threadId, messageIds]) =>
        Effect.gen(function* () {
          const projectId = threadId === shellId ? undefined : sourceProjects?.get(threadId);
          const records =
            projectId === undefined
              ? yield* threadManagement.getThreadRecords(threadId, ["messages"], { messageIds })
              : yield* threadManagement.getProjectThreadRecords(
                  { threadId, projectId },
                  ["messages"],
                  { messageIds },
                );
          return [threadId, records.messages] as const;
        }).pipe(Effect.mapError(threadManagementFailure)),
      { concurrency: 1 },
    );
    return new Map(sourceMessages);
  });

  const listThreads = Effect.fn("OrchestratorMcpService.listThreads")(function* (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadListInput,
  ) {
    const { parent } = yield* callerContext.loadCaller(scope, []);
    const projectId = input.allProjects
      ? null
      : yield* callerContext.resolveProjectTarget(
          parent,
          input.projectId,
          "Pass projectId, or allProjects: true for every project. This MCP client is not running inside an Exodus thread.",
        );
    if (!input.allProjects && input.projectId !== undefined) {
      yield* requireProject(input.projectId);
    }
    if (input.allProjects) {
      if (parent !== undefined) {
        yield* ExodusMcpAccess.assertAllProjectsList(scope, parent.thread.projectId);
      }
    } else if (projectId !== null) {
      yield* ExodusMcpAccess.authorizeTarget(scope, { projectId });
    }
    const nowMs = yield* Clock.currentTimeMillis;
    const { page, total, cursor, limit } = yield* loadListThreadPage(
      scope,
      input,
      projectId,
      nowMs,
    );
    const nextCursor = cursor + limit < total ? cursor + limit : null;
    const threads = yield* Effect.forEach(page, (shell) =>
      Effect.gen(function* () {
        const { sourceProjects, parentVisible } = yield* resolveAuthorizedAncestry(scope, shell);
        const item = listItemFromShell(scope, shell, nowMs);
        const itemCount =
          sourceProjects !== undefined && inheritedRunFork(shell) !== null
            ? (yield* threadManagement
                .getTimelinePage(shell.id, { sourceProjects, limit: 0 })
                .pipe(Effect.mapError(unavailable))).totalItems
            : item.itemCount;
        return {
          ...item,
          itemCount,
          ...(parentVisible ? {} : { parentThreadId: null, relationshipToParent: null }),
        };
      }),
    );
    return {
      projectId,
      currentThreadId: parent?.thread.id ?? null,
      threads,
      nextCursor,
      total,
    } satisfies OrchestratorMcpThreadListResult;
  });

  const readThread = Effect.fn("OrchestratorMcpService.readThread")(function* (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadReadInput,
  ) {
    const runLimit = input.runLimit ?? DEFAULT_THREAD_RUN_LIMIT;
    const { parent, target, shell, runCount } = yield* loadReadableThread(
      scope,
      input.threadId,
      runLimit,
    );
    const maxChars = input.maxCharsPerItem ?? DEFAULT_THREAD_ITEM_MAX_CHARS;
    // Client callers (the CLI) page forward from a cursorless read.
    const newestFirst =
      input.beforePosition !== undefined ||
      (input.afterPosition === undefined &&
        (scope.thread !== undefined || scope.client?.linked === true));
    const { sourceProjects, parentVisible } = yield* resolveAuthorizedAncestry(
      scope,
      target.thread,
    );
    const timeline = yield* threadManagement
      .getTimelinePage(input.threadId, {
        ...(input.afterPosition === undefined ? {} : { afterPosition: input.afterPosition }),
        ...(newestFirst
          ? { beforePosition: input.beforePosition ?? Number.POSITIVE_INFINITY }
          : {}),
        limit: input.limit ?? DEFAULT_THREAD_READ_LIMIT,
        view: input.view ?? "messages",
        ...(sourceProjects === undefined ? {} : { sourceProjects }),
        ...(input.itemId === undefined ? {} : { itemId: input.itemId }),
      })
      .pipe(Effect.mapError(sourceProjects === undefined ? threadManagementFailure : unavailable));
    const messagesByThreadId = yield* loadTimelineMessages(
      shell.id,
      timeline.items,
      sourceProjects,
    );
    const workerSourceIds = yield* workerRequestSources(threadManagement, target, timeline.items);
    const detail = threadDetail(
      scope,
      target,
      runCount,
      timeline.totalItems,
      shell,
      yield* Clock.currentTimeMillis,
      input.afterPosition === undefined &&
        input.itemId === undefined &&
        (input.beforePosition === undefined || input.beforePosition >= timeline.totalItems),
    );
    const thread = parentVisible
      ? detail
      : { ...detail, parentThreadId: null, relationshipToParent: null };
    const recentRuns = target.runs
      .toSorted((left, right) => right.ordinal - left.ordinal)
      .slice(0, runLimit)
      .map((run) => threadRun(target, run));
    const { items, start } = timelineItemsWithinBudget(
      { thread, recentRuns, nextPosition: null, hasMore: false, earlierPosition: null },
      timeline.items.map((row) => ({
        row,
        maxChars,
        messagesByThreadId,
        redactRuntimeRequest: workerSourceIds.has(row.sourceThreadId),
        ...(input.itemId === undefined ? {} : { textOffset: input.textOffset ?? 0 }),
      })),
      newestFirst,
    );
    const page = timeline.items.slice(start, start + items.length);
    const returnedRunIds = new Set(
      page.filter((row) => row.sourceThreadId === target.thread.id).map((row) => row.item.runId),
    );
    // A read past the end of an item's text shows the agent nothing to acknowledge.
    const readPastEnd = (input.textOffset ?? 0) > 0 && items.every((item) => !item.text);
    if (parent !== undefined && scope.thread !== undefined) {
      yield* acknowledgeReadTaskResults({
        scope: scope as McpThreadInvocationScope,
        parent,
        target,
        items,
        returnedRunIds,
        readPastEnd,
      });
    }
    return {
      thread,
      recentRuns,
      items,
      nextPosition: items.at(-1)?.position ?? null,
      hasMore: timeline.hasMore || (!newestFirst && items.length < timeline.items.length),
      earlierPosition: timeline.hasEarlier || start > 0 ? (items[0]?.position ?? null) : null,
    } satisfies OrchestratorMcpThreadReadResult;
  });

  return {
    listThreads,
    readThread,
  };
};

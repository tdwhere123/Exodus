import type { ProjectId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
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
import * as Effect from "effect/Effect";

import * as ExodusMcpAccess from "../../../access/session/McpAccess.ts";
import {
  inheritedRunFork,
  type ProjectionStoreV2,
} from "../../../execution/engine/projection/ProjectionStore.ts";
import * as ThreadManagementService from "../../../execution/engine/threads/ThreadManagementService.ts";
import type { makeCallerContext } from "../access/callerContext.ts";
import type {
  McpInvocationScope,
  McpThreadInvocationScope,
} from "../../../protocol/command/McpInvocationContext.ts";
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
  listItemFromShell,
  threadDetail,
  threadRun,
  timelineItemsWithinBudget,
} from "./threadTimeline.ts";

type ThreadReadManagement = Pick<
  ThreadManagementService.ThreadManagementService["Service"],
  | "getThreadShell"
  | "listProjectThreadPage"
  | "getReadableThread"
  | "getTimelineMessages"
  | "workerRuntimeRequestSourceIds"
>;

interface ThreadReadDependencies {
  readonly projections: Pick<ProjectionStoreV2["Service"], "findThreadLineage" | "getTimelinePage">;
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

const loadAuthorizedReadableThread = Effect.fn(
  "OrchestratorMcpService.loadAuthorizedReadableThread",
)(function* (
  threadManagement: ThreadReadManagement,
  scope: McpInvocationScope,
  threadId: ThreadId,
  runLimit: number,
  parentThreadId: ThreadId | undefined,
) {
  const metadata = yield* threadManagement
    .getThreadShell(threadId, { includeInheritedItems: false })
    .pipe(Effect.mapError(threadManagementFailure));
  if (metadata === null || metadata.deletedAt !== null) {
    return yield* threadNotFound(
      threadManagement,
      scope,
      threadId,
      `Thread ${threadId} is no longer available.`,
    );
  }
  yield* ExodusMcpAccess.authorizeTarget(scope, {
    threadId: threadId,
    projectId: metadata.projectId,
  });
  const readable = yield* threadManagement
    .getReadableThread({
      threadId: threadId,
      authorizedProjectId: metadata.projectId,
      runLimit,
      ...(parentThreadId === undefined ? {} : { parentThreadId }),
    })
    .pipe(Effect.mapError(threadManagementFailure));
  if (readable === null) {
    return yield* threadNotFound(
      threadManagement,
      scope,
      threadId,
      `Thread ${threadId} is no longer available.`,
    );
  }
  return readable;
});

const resolveAuthorizedAncestry = Effect.fn("OrchestratorMcpService.resolveAuthorizedAncestry")(
  function* (
    projections: ThreadReadDependencies["projections"],
    scope: McpInvocationScope,
    thread: Pick<OrchestrationV2ThreadShell, "id" | "projectId" | "forkedFrom" | "lineage">,
  ) {
    if (scope.thread === undefined) return { sourceProjects: undefined, parentVisible: true };
    const readAncestor = (threadId: ThreadId) =>
      projections.findThreadLineage(threadId).pipe(Effect.mapError(unavailable));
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
    const parent = parentId !== null && !seen.has(parentId) ? yield* readAncestor(parentId) : null;
    const parentVisible =
      parentId === null ||
      sourceProjects.has(parentId) ||
      (parent !== null && (yield* sourceVisible(parent)));
    return { sourceProjects, parentVisible };
  },
);

const listScopedThreads = (deps: ThreadReadDependencies) =>
  Effect.fn("OrchestratorMcpService.listThreads")(function* (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadListInput,
  ) {
    const { parent } = yield* deps.callerContext.loadCaller(scope, []);
    const projectId = input.allProjects
      ? null
      : yield* deps.callerContext.resolveProjectTarget(
          parent,
          input.projectId,
          "Pass projectId, or allProjects: true for every project. This MCP client is not running inside an Exodus thread.",
        );
    if (!input.allProjects && input.projectId !== undefined) {
      yield* deps.requireProject(input.projectId);
    }
    if (input.allProjects) {
      if (parent !== undefined) {
        yield* ExodusMcpAccess.assertAllProjectsList(scope, parent.thread.projectId);
      }
    } else if (projectId !== null) {
      yield* ExodusMcpAccess.authorizeTarget(scope, { projectId });
    }
    const nowMs = yield* Clock.currentTimeMillis;
    const { page, total, cursor, limit } = yield* deps.threadManagement
      .listProjectThreadPage({
        projectId: projectId ?? undefined,
        includeSubagents: input.includeSubagents !== false,
        statuses: input.statuses,
        titleContains: input.titleContains,
        settled: input.settled,
        snoozed: input.snoozed,
        cursor: input.cursor ?? 0,
        limit: input.limit ?? DEFAULT_THREAD_LIST_LIMIT,
        nowMs,
        includeInheritedItems: scope.thread === undefined,
        isVisible: ({ id, projectId: listedProjectId }) =>
          ExodusMcpAccess.targetVisible(scope, { threadId: id, projectId: listedProjectId }),
      })
      .pipe(
        Effect.mapError((error) =>
          failure("orchestration_error", `Unable to list threads: ${errorMessage(error)}`),
        ),
      );
    const nextCursor = cursor + limit < total ? cursor + limit : null;
    const threads = yield* Effect.forEach(page, (shell) =>
      Effect.gen(function* () {
        const { sourceProjects, parentVisible } = yield* resolveAuthorizedAncestry(
          deps.projections,
          scope,
          shell,
        );
        const item = listItemFromShell(scope, shell, nowMs);
        const itemCount =
          sourceProjects !== undefined && inheritedRunFork(shell) !== null
            ? (yield* deps.projections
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

const readScopedThread = (deps: ThreadReadDependencies) =>
  Effect.fn("OrchestratorMcpService.readThread")(function* (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadReadInput,
  ) {
    const runLimit = input.runLimit ?? DEFAULT_THREAD_RUN_LIMIT;
    const { parent } = yield* deps.callerContext.loadCaller(scope, []);
    const readable = yield* loadAuthorizedReadableThread(
      deps.threadManagement,
      scope,
      input.threadId,
      runLimit,
      parent?.thread.id,
    );
    const { shell, target, runCount } = readable;
    const maxChars = input.maxCharsPerItem ?? DEFAULT_THREAD_ITEM_MAX_CHARS;
    const newestFirst =
      input.beforePosition !== undefined ||
      (input.afterPosition === undefined &&
        (scope.thread !== undefined || scope.client?.linked === true));
    const { sourceProjects, parentVisible } = yield* resolveAuthorizedAncestry(
      deps.projections,
      scope,
      target.thread,
    );
    const timeline = yield* deps.projections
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
      .pipe(
        Effect.mapError(() =>
          sourceProjects === undefined
            ? failure(
                "orchestration_error",
                `Failed to load orchestration projection for thread ${input.threadId}.`,
              )
            : unavailable(),
        ),
      );
    const messagesByThreadId = yield* deps.threadManagement
      .getTimelineMessages({
        projectId: shell.projectId,
        shellId: shell.id,
        items: timeline.items,
        sourceProjects,
      })
      .pipe(Effect.mapError(threadManagementFailure));
    const workerSourceIds = yield* deps.threadManagement
      .workerRuntimeRequestSourceIds(target, timeline.items)
      .pipe(Effect.mapError(unavailable));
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
    const readPastEnd = (input.textOffset ?? 0) > 0 && items.every((item) => !item.text);
    if (parent !== undefined && scope.thread !== undefined) {
      yield* deps.acknowledgeReadTaskResults({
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

export const makeThreadRead = (deps: ThreadReadDependencies) => ({
  listThreads: listScopedThreads(deps),
  readThread: readScopedThread(deps),
});

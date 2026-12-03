import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
  ProviderInteractionMode,
  RuntimeMode,
} from "@exodus/contracts/execution";
import {
  ProjectId,
  ProviderInstanceId,
  RunId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import {
  makeThreadListPage,
  makeThreadReadQueries,
} from "../../../../src/execution/engine/threads/management/ThreadQueryService.ts";
import * as ThreadManagement from "../../../../src/execution/engine/threads/ThreadManagementService.ts";

const EPOCH = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");

export const liveThreadShell = (
  id: ThreadId,
  modes: {
    readonly runtimeMode?: RuntimeMode;
    readonly interactionMode?: ProviderInteractionMode;
    readonly activeRunId?: RunId | null;
  } = {},
): OrchestrationV2ThreadShell => {
  const providerInstanceId = ProviderInstanceId.make("codex");
  return {
    id,
    projectId: ProjectId.make("project:mcp-test"),
    title: id,
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
    runtimeMode: modes.runtimeMode ?? "full-access",
    interactionMode: modes.interactionMode ?? "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
    activeProviderThreadId: null,
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    latestRunId: null,
    activeRunId: modes.activeRunId === undefined ? RunId.make("run:mcp-test") : modes.activeRunId,
    status: "running",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: EPOCH,
    updatedAt: EPOCH,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
};

export const liveThreadsLayer = Layer.mock(ThreadManagement.ThreadManagementService)({
  getThreadShell: (threadId) => Effect.succeed(liveThreadShell(threadId)),
});

export const idleThreadProjection = (
  shell: OrchestrationV2ThreadShell,
): OrchestrationV2ThreadProjection => {
  const {
    status: _status,
    activeRunId: _activeRunId,
    latestRunId: _latestRunId,
    pendingRuntimeRequest: _pendingRuntimeRequest,
    latestVisibleMessage: _latestVisibleMessage,
    latestUserMessageAt: _latestUserMessageAt,
    hasActionableProposedPlan: _hasActionableProposedPlan,
    itemCount: _itemCount,
    visibleItemCount: _visibleItemCount,
    lastVisitedAt,
    ...thread
  } = shell;
  return {
    thread: { ...thread, lastVisitedAt: lastVisitedAt ?? null },
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: shell.updatedAt,
  };
};

/** Fills list/read TM methods tests still mock as primitives. */
export const withThreadOwnerQueries = <
  T extends Partial<ThreadManagement.ThreadManagementService["Service"]>,
>(
  impl: T,
): T => {
  const fromProject =
    impl.getProjectThreadRecords === undefined
      ? undefined
      : (((threadId, fields, filter) =>
          impl.getProjectThreadRecords!({ threadId } as never, fields, filter)) as NonNullable<
          T["getThreadRecords"]
        >);
  const getThreadRecords = impl.getThreadRecords ?? fromProject;
  const getProjectThreadRecords =
    impl.getProjectThreadRecords ??
    (getThreadRecords === undefined
      ? undefined
      : (((input, fields, filter) => getThreadRecords(input.threadId, fields, filter)) as NonNullable<
          T["getProjectThreadRecords"]
        >));
  const getThreadShell =
    impl.getThreadShell ??
    (getThreadRecords === undefined
      ? undefined
      : ((id) =>
          getThreadRecords(id, []).pipe(
            Effect.map((records) => records.thread),
            Effect.orElseSucceed(() => null),
          )) as NonNullable<T["getThreadShell"]>);
  const reads =
    getThreadRecords === undefined || getProjectThreadRecords === undefined
      ? {}
      : makeThreadReadQueries({
          orchestrator: {
            getThreadShell: getThreadShell ?? (() => Effect.succeed(null)),
            getRunCount: impl.getRunCount ?? (() => Effect.succeed(0)),
            getThreadRecords,
            delegatedTaskResultPending:
              impl.delegatedTaskResultPending ?? (() => Effect.succeed(false)),
            getThreadEventSequence:
              impl.getThreadEventSequence ?? (() => Effect.succeed(0)),
            streamStoredEventsFrom:
              impl.streamStoredEventsFrom ?? (() => Stream.empty),
          } as never,
          getProjectThreadRecords,
          getThreadRecords,
        });
  const listPage =
    impl.listProjectThreads === undefined || impl.getShellSnapshot === undefined
      ? {}
      : makeThreadListPage({
          listProjectThreads: impl.listProjectThreads,
          listActiveShellIndex: impl.listActiveShellIndex ?? (() => Effect.succeed([])),
          getShellSnapshot: impl.getShellSnapshot,
        });
  return { ...impl, ...listPage, ...reads };
};

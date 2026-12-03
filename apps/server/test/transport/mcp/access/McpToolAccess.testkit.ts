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
import {
  makeCancelAppOwnedDelegatedTask,
  makeRequestDelegatedTask,
  withDelegatedTaskWakePolicy,
} from "../../../../src/execution/engine/threads/management/threadDelegation.ts";
import * as ThreadManagement from "../../../../src/execution/engine/threads/ThreadManagementService.ts";

const EPOCH = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
const TEST_PROJECT_ID = ProjectId.make("project:mcp-test");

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
    projectId: TEST_PROJECT_ID,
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

type ThreadOwner = ThreadManagement.ThreadManagementService["Service"];
type ThreadRecordArgs = Parameters<ThreadOwner["getThreadRecords"]>;
type ProjectRecordArgs = Parameters<ThreadOwner["getProjectThreadRecords"]>;

/** Fills list/read TM methods tests still mock as primitives. */
export const withThreadOwnerQueries = (impl: Partial<ThreadOwner>): Partial<ThreadOwner> => {
  const threadRecords = impl.getThreadRecords;
  const projectRecords = impl.getProjectThreadRecords;
  const getThreadRecords =
    threadRecords === undefined && projectRecords === undefined
      ? undefined
      : (
          threadId: ThreadRecordArgs[0],
          fields: ThreadRecordArgs[1],
          filter?: ThreadRecordArgs[2],
        ) =>
          Effect.gen(function* () {
            if (threadRecords !== undefined) {
              return yield* threadRecords(threadId, fields, filter);
            }
            return yield* projectRecords!(
              {
                projectId: TEST_PROJECT_ID,
                threadId,
              },
              fields,
              filter,
            );
          });
  const getProjectThreadRecords =
    projectRecords ??
    (threadRecords === undefined
      ? undefined
      : (
          input: ProjectRecordArgs[0],
          fields: ProjectRecordArgs[1],
          filter?: ProjectRecordArgs[2],
        ) =>
          threadRecords(input.threadId, fields, filter).pipe(
            Effect.mapError(
              (cause) =>
                new ThreadManagement.ThreadManagementProjectionLoadError({
                  projectId: input.projectId,
                  threadId: input.threadId,
                  cause,
                }),
            ),
          ));
  const getThreadShell =
    impl.getThreadShell ??
    (getThreadRecords === undefined
      ? undefined
      : (id: ThreadId) =>
          getThreadRecords(id, []).pipe(
            Effect.map((records): OrchestrationV2ThreadShell => ({
              ...liveThreadShell(id),
              ...records.thread,
            })),
            Effect.orElseSucceed(() => null),
          ));
  const reads =
    getThreadRecords === undefined || getProjectThreadRecords === undefined
      ? undefined
      : makeThreadReadQueries({
          orchestrator: {
            getThreadShell: getThreadShell ?? (() => Effect.succeed(null)),
            getRunCount: impl.getRunCount ?? (() => Effect.succeed(0)),
            getThreadRecords,
            delegatedTaskResultPending:
              impl.delegatedTaskResultPending ?? (() => Effect.succeed(false)),
            getThreadEventSequence: impl.getThreadEventSequence ?? (() => Effect.succeed(0)),
            streamStoredEventsFrom: impl.streamStoredEventsFrom ?? (() => Stream.empty),
          },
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
  const requestDelegatedTask =
    impl.requestDelegatedTask ??
    (impl.dispatch === undefined
      ? undefined
      : makeRequestDelegatedTask({ dispatch: impl.dispatch }));
  const loadDelegatedTaskView = impl.loadDelegatedTaskView ?? reads?.loadDelegatedTaskView;
  const cancelAppOwnedDelegatedTask =
    impl.cancelAppOwnedDelegatedTask ??
    (impl.dispatch === undefined ||
    loadDelegatedTaskView === undefined ||
    impl.getThreadRecords === undefined
      ? undefined
      : makeCancelAppOwnedDelegatedTask({
          dispatch: impl.dispatch,
          orchestrator: {
            getThreadRecords: impl.getThreadRecords,
            getThreadShell: impl.getThreadShell ?? getThreadShell ?? (() => Effect.succeed(null)),
            listAppOwnedChildThreadIds:
              impl.listAppOwnedChildThreadIds ?? (() => Effect.succeed([])),
            cancelDelegatedTask: impl.cancelDelegatedTask ?? (() => Effect.void),
          },
          loadDelegatedTaskView,
        }));
  const wait = impl.waitForDelegatedTask ?? reads?.waitForDelegatedTask;
  const waitForDelegatedTask =
    wait === undefined || impl.dispatch === undefined || impl.getThreadRecords === undefined
      ? wait
      : withDelegatedTaskWakePolicy(
          {
            dispatch: impl.dispatch,
            orchestrator: { getThreadRecords: impl.getThreadRecords },
          },
          wait,
        );
  return {
    ...impl,
    ...listPage,
    ...reads,
    ...(requestDelegatedTask === undefined ? {} : { requestDelegatedTask }),
    ...(cancelAppOwnedDelegatedTask === undefined ? {} : { cancelAppOwnedDelegatedTask }),
    ...(waitForDelegatedTask === undefined ? {} : { waitForDelegatedTask }),
  };
};

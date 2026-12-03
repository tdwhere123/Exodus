import {
  isDelegatedAppThread,
  isListedThreadLineage,
  ProviderRequestKind,
  type OrchestrationV2Run,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadShell,
} from "@exodus/contracts/execution";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@exodus/contracts/content";
import type {
  MessageId,
  NodeId,
  ProjectId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Schema from "effect/Schema";
import { threadTranscriptHeader } from "@exodus/shared/threadTranscript";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type * as Orchestrator from "../../commands/router/Orchestrator.ts";
import type {
  ProjectionRecordField,
  ProjectionRecordFilter,
  ProjectionRecords,
} from "../../projection/ProjectionStore.ts";
import {
  hasEphemeralWorkerExecutionBinding,
  isNonWakingWorkerSubagent,
} from "../../commands/thread/runtimeRequests.ts";
import {
  SUBAGENT_RESULT_TURN_ITEM_TYPES,
  delegatedTaskProgress,
  delegatedTaskReportRuns,
} from "@exodus/provider-core/server/subagentProjection";
import {
  delegatedTaskAwaitsWork,
  delegatedTaskResultRun,
  delegatedTaskRun,
  delegatedTaskRuns,
  latestTerminalResultRun,
} from "../../policy/messages/RestartBackgroundNote.ts";
import * as ServerEnvironment from "../../../../host/connection/endpoints/ServerEnvironment.ts";
import { projectedRowEncodedBytes } from "../../history/threadHistoryPaging.ts";
import { projectTurnItemForDetail } from "../../history/WireProjection.ts";
import {
  ThreadTranscriptTooLargeError,
  ThreadManagementThreadNotFoundError,
  ThreadManagementProjectionLoadError,
  ThreadManagementProjectThreadsListError,
  type ThreadManagementDelegatedTaskView,
  type ThreadManagementError,
  type ThreadManagementServiceShape,
} from "./threadManagementTypes.ts";
import {
  ACTIVE_RUN_STATUSES,
  isHumanRuntimeRequestItem,
  isTerminalRunStatus,
  LIVE_LISTED_THREAD_STATUSES,
  listedShellStatus,
  shellIsSnoozed,
  threadIsSettled,
} from "./threadManagementProjection.ts";

const matchesThreadListFilter = (
  thread: Parameters<typeof isDelegatedAppThread>[0] & {
    readonly lineage: Parameters<typeof isListedThreadLineage>[0];
  },
  input: {
    readonly includeSubagents: boolean;
    readonly excludeLocalSubagents?: boolean;
  },
): boolean => {
  if (thread.lineage.sideChat === true) return false;
  if (!input.includeSubagents) {
    return isListedThreadLineage(thread.lineage) && !isDelegatedAppThread(thread);
  }
  return input.excludeLocalSubagents !== true || thread.lineage.relationshipToParent !== "subagent";
};

export const makeThreadQueries = Effect.fnUntraced(function* ({
  orchestrator,
}: {
  readonly orchestrator: Orchestrator.OrchestratorV2["Service"];
}) {
  // Full-thread exports can otherwise hold every SQLite reader and stall ordinary thread opens.
  const transcriptExportPermits = yield* Semaphore.make(2);
  const getThreadTranscript = Effect.fn("orchestrationV2.threadManagement.getThreadTranscript")(
    function* (threadId: ThreadId) {
      const byteFloor = yield* orchestrator.getTranscriptByteFloor(
        threadId,
        PROVIDER_SEND_TURN_MAX_FILE_BYTES,
      );
      if (byteFloor > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
        return yield* new ThreadTranscriptTooLargeError({ threadId });
      }
      const { projection } = yield* orchestrator.getThreadSnapshot(threadId);
      const environment = yield* ServerEnvironment.ServerEnvironmentIdentity;
      const transcript = {
        threadId: projection.thread.id,
        title: projection.thread.title,
        updatedAt: projection.updatedAt,
        items: projection.visibleTurnItems,
      };
      let sizeBytes = Buffer.byteLength(
        threadTranscriptHeader(yield* environment.getEnvironmentId, transcript),
        "utf8",
      );
      if (sizeBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
        return yield* new ThreadTranscriptTooLargeError({ threadId });
      }
      for (const row of transcript.items) {
        sizeBytes += projectedRowEncodedBytes(row) + 1;
        if (sizeBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
          return yield* new ThreadTranscriptTooLargeError({ threadId });
        }
      }
      return transcript;
    },
    transcriptExportPermits.withPermits(1),
  );
  const getProjectThreadRecords: ThreadManagementServiceShape["getProjectThreadRecords"] = (
    input,
    fields,
    filter,
  ) =>
    orchestrator.getThreadRecords(input.threadId, fields, filter).pipe(
      Effect.mapError(
        (cause) =>
          new ThreadManagementProjectionLoadError({
            projectId: input.projectId,
            threadId: input.threadId,
            cause,
          }),
      ),
      Effect.filterOrFail(
        (projection) =>
          projection.thread.projectId === input.projectId && projection.thread.deletedAt === null,
        (_projection) =>
          new ThreadManagementThreadNotFoundError({
            projectId: input.projectId,
            threadId: input.threadId,
          }),
      ),
    );

  const listProjectThreads: ThreadManagementServiceShape["listProjectThreads"] = (input) =>
    orchestrator.listActiveThreads(input.projectId).pipe(
      Effect.mapError(
        (cause) =>
          new ThreadManagementProjectThreadsListError({
            projectId: input.projectId,
            cause,
          }),
      ),
      Effect.map((threads) =>
        threads
          .filter((thread) => matchesThreadListFilter(thread, input))
          .toSorted(
            (left, right) =>
              DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt) ||
              right.id.localeCompare(left.id),
          ),
      ),
    );

  const getTurnItem: ThreadManagementServiceShape["getTurnItem"] = Effect.fn(
    "ThreadManagementService.getTurnItem",
  )(function (input) {
    return orchestrator
      .getTurnItem(input)
      .pipe(
        Effect.map((item) => ({ item: item === null ? null : projectTurnItemForDetail(item) })),
      );
  });
  const listPage = makeThreadListPage({
    listProjectThreads,
    listActiveShellIndex: orchestrator.listActiveShellIndex,
    getShellSnapshot: orchestrator.getShellSnapshot,
  });
  const reads = makeThreadReadQueries({
    orchestrator,
    getProjectThreadRecords,
    getThreadRecords: orchestrator.getThreadRecords,
  });
  return {
    getThreadTranscript,
    getProjectThreadRecords,
    listProjectThreads,
    getTurnItem,
    ...listPage,
    ...reads,
  };
});

const listFailure = (cause: unknown) => new ThreadManagementProjectThreadsListError({ cause });

export const makeThreadListPage = ({
  listProjectThreads,
  listActiveShellIndex,
  getShellSnapshot,
}: {
  readonly listProjectThreads: ThreadManagementServiceShape["listProjectThreads"];
  readonly listActiveShellIndex: ThreadManagementServiceShape["listActiveShellIndex"];
  readonly getShellSnapshot: ThreadManagementServiceShape["getShellSnapshot"];
}) => {
  const shellsOf = Effect.fnUntraced(function* (
    threads: ReadonlyArray<
      Pick<{ readonly id: ThreadId; readonly projectId: ProjectId }, "id" | "projectId">
    >,
    includeInheritedItems: boolean,
  ) {
    if (threads.length === 0) return [];
    const snapshot = yield* getShellSnapshot({
      location: "active",
      threadIds: threads.map(({ id }) => id),
      includeInheritedItems,
    }).pipe(Effect.mapError(listFailure));
    const shellsById = new Map(snapshot.threads.map((shell) => [shell.id, shell]));
    return threads.flatMap(({ id, projectId }) => {
      const shell = shellsById.get(id);
      return shell?.projectId === projectId ? [shell] : [];
    });
  });

  const listProjectThreadPage: ThreadManagementServiceShape["listProjectThreadPage"] = Effect.fn(
    "ThreadManagementService.listProjectThreadPage",
  )(function* (input) {
    const projectThreads = yield* Effect.filter(
      yield* listProjectThreads({
        projectId: input.projectId,
        includeSubagents: input.includeSubagents,
        ...(input.excludeLocalSubagents === true ? { excludeLocalSubagents: true } : {}),
      }),
      (thread) => input.isVisible(thread),
    );
    const statuses =
      input.statuses === undefined || input.statuses.length === 0 ? null : new Set(input.statuses);
    const titleContains = input.titleContains?.toLocaleLowerCase();
    const mayBeLiveIds =
      statuses !== null && [...statuses].every((status) => LIVE_LISTED_THREAD_STATUSES.has(status))
        ? new Set(
            (yield* listActiveShellIndex().pipe(Effect.mapError(listFailure))).flatMap((entry) =>
              entry.mayBeLive ? [entry.id] : [],
            ),
          )
        : null;
    const candidates = projectThreads
      .filter((thread) => mayBeLiveIds === null || mayBeLiveIds.has(thread.id))
      .filter((thread) => input.settled === undefined || threadIsSettled(thread) === input.settled)
      .filter(
        (thread) =>
          titleContains === undefined || thread.title.toLocaleLowerCase().includes(titleContains),
      )
      .filter(
        (thread) =>
          input.snoozed !== true ||
          (thread.snoozedUntil != null &&
            DateTime.toEpochMillis(thread.snoozedUntil) > input.nowMs),
      );
    if (statuses === null && input.snoozed === undefined) {
      return {
        page: yield* shellsOf(
          candidates.slice(input.cursor, input.cursor + input.limit),
          input.includeInheritedItems,
        ),
        total: candidates.length,
        cursor: input.cursor,
        limit: input.limit,
      };
    }
    const filtered = (yield* shellsOf(candidates, input.includeInheritedItems))
      .filter((thread) => statuses === null || statuses.has(listedShellStatus(thread)))
      .filter(
        (thread) =>
          input.snoozed === undefined || shellIsSnoozed(thread, input.nowMs) === input.snoozed,
      );
    return {
      page: filtered.slice(input.cursor, input.cursor + input.limit),
      total: filtered.length,
      cursor: input.cursor,
      limit: input.limit,
    };
  });

  return { listProjectThreadPage };
};

type ThreadRecordLookup = <K extends ProjectionRecordField>(
  threadId: ThreadId,
  fields: ReadonlyArray<K>,
  filter?: ProjectionRecordFilter,
) => Effect.Effect<ProjectionRecords<K>, Orchestrator.OrchestratorV2Error | ThreadManagementError>;

type ThreadReadError = Orchestrator.OrchestratorV2Error | ThreadManagementError;

type ThreadReadQueryDeps = {
  readonly orchestrator: {
    readonly getThreadShell: (
      threadId: ThreadId,
      options?: { readonly includeInheritedItems?: boolean },
    ) => Effect.Effect<OrchestrationV2ThreadShell | null, ThreadReadError>;
    readonly getRunCount: (threadId: ThreadId) => Effect.Effect<number, ThreadReadError>;
    readonly getThreadRecords: ThreadRecordLookup;
    readonly delegatedTaskResultPending: (
      childThreadId: ThreadId,
      taskId?: NodeId,
    ) => Effect.Effect<boolean, ThreadReadError>;
    readonly getThreadEventSequence: (threadId: ThreadId) => Effect.Effect<number, ThreadReadError>;
    readonly streamStoredEventsFrom: Orchestrator.OrchestratorV2["Service"]["streamStoredEventsFrom"];
  };
  readonly getProjectThreadRecords: ThreadManagementServiceShape["getProjectThreadRecords"];
  readonly getThreadRecords: ThreadRecordLookup;
};

export const makeThreadReadQueries = (deps: ThreadReadQueryDeps) => ({
  getReadableThread: makeGetReadableThread(deps),
  getTimelineMessages: makeGetTimelineMessages(deps),
  workerRuntimeRequestSourceIds: makeWorkerRuntimeRequestSourceIds(deps),
  loadDelegatedTaskView: makeLoadDelegatedTaskView(deps),
  waitForDelegatedTask: makeWaitForDelegatedTask(deps),
});

const makeGetReadableThread = ({
  orchestrator,
  getProjectThreadRecords,
}: ThreadReadQueryDeps): ThreadManagementServiceShape["getReadableThread"] =>
  Effect.fn("ThreadManagementService.getReadableThread")(function* (input) {
    const shell = yield* orchestrator
      .getThreadShell(input.threadId, { includeInheritedItems: false })
      .pipe(
        Effect.mapError(
          (cause) =>
            new ThreadManagementProjectionLoadError({
              threadId: input.threadId,
              cause,
            }),
        ),
      );
    if (shell === null || shell.deletedAt !== null) return null;
    const includeAllRuns =
      input.parentThreadId !== undefined &&
      shell.lineage.parentThreadId === input.parentThreadId &&
      shell.lineage.relationshipToParent === "subagent";
    const recordsInput = { projectId: shell.projectId, threadId: input.threadId };
    const projectionError = (cause: unknown) =>
      new ThreadManagementProjectionLoadError({
        projectId: shell.projectId,
        threadId: input.threadId,
        cause,
      });
    if (includeAllRuns) {
      const target = yield* getProjectThreadRecords(recordsInput, [
        "runs",
        "providerTurns",
        "runtimeRequests",
        "contextTransfers",
      ]);
      return { shell, target, runCount: target.runs.length };
    }
    const [records, runCount] = yield* Effect.all([
      getProjectThreadRecords(recordsInput, ["runs", "runtimeRequests"], {
        latestRunLimit: input.runLimit,
        runStatuses: ACTIVE_RUN_STATUSES,
        runtimeRequestStatuses: ["pending"],
      }),
      orchestrator.getRunCount(input.threadId).pipe(Effect.mapError(projectionError)),
    ]);
    const { providerTurns } = yield* getProjectThreadRecords(recordsInput, ["providerTurns"], {
      providerTurnAttemptIds: records.runs.flatMap((run) => run.activeAttemptId ?? []),
    });
    return {
      shell,
      target: { ...records, providerTurns, contextTransfers: [] },
      runCount,
    };
  });

const makeGetTimelineMessages = ({
  getProjectThreadRecords,
  getThreadRecords,
}: ThreadReadQueryDeps): ThreadManagementServiceShape["getTimelineMessages"] =>
  Effect.fn("ThreadManagementService.getTimelineMessages")(function* (input) {
    const messageIdsByThread = new Map<ThreadId, Array<MessageId>>();
    for (const row of input.items) {
      if (row.item.type !== "user_message" && row.item.type !== "assistant_message") continue;
      const ids = messageIdsByThread.get(row.sourceThreadId) ?? [];
      ids.push(row.item.messageId);
      messageIdsByThread.set(row.sourceThreadId, ids);
    }
    const sourceMessages = yield* Effect.forEach(
      [...messageIdsByThread],
      ([threadId, messageIds]) =>
        Effect.gen(function* () {
          const projectId =
            threadId === input.shellId ? undefined : input.sourceProjects?.get(threadId);
          const records =
            projectId === undefined
              ? yield* getThreadRecords(threadId, ["messages"], { messageIds }).pipe(
                  Effect.mapError(
                    (cause) =>
                      new ThreadManagementProjectionLoadError({
                        projectId: input.projectId,
                        threadId,
                        cause,
                      }),
                  ),
                )
              : yield* getProjectThreadRecords({ threadId, projectId }, ["messages"], {
                  messageIds,
                });
          return [threadId, records.messages] as const;
        }),
      { concurrency: 1 },
    );
    return new Map(sourceMessages);
  });

const makeWorkerRuntimeRequestSourceIds = ({
  getThreadRecords,
}: ThreadReadQueryDeps): ThreadManagementServiceShape["workerRuntimeRequestSourceIds"] =>
  Effect.fn("ThreadManagementService.workerRuntimeRequestSourceIds")(function* (target, rows) {
    const sources = new Set(
      rows
        .filter(({ item }) => isHumanRuntimeRequestItem(item))
        .map(({ sourceThreadId }) => sourceThreadId),
    );
    return new Set(
      yield* Effect.filter(sources, (sourceId) =>
        Effect.gen(function* () {
          const loadError = (cause: unknown) =>
            new ThreadManagementProjectionLoadError({
              projectId: target.thread.projectId,
              threadId: sourceId,
              cause,
            });
          if (yield* hasEphemeralWorkerExecutionBinding(sourceId).pipe(Effect.mapError(loadError)))
            return true;
          const source =
            sourceId === target.thread.id
              ? target
              : yield* getThreadRecords(sourceId, ["runs"]).pipe(Effect.mapError(loadError));
          const parentId = source.thread.lineage.parentThreadId;
          if (parentId === null) return false;
          const { subagents } = yield* getThreadRecords(parentId, ["subagents"]).pipe(
            Effect.mapError(loadError),
          );
          return isNonWakingWorkerSubagent({
            childThreadId: sourceId,
            forkedFrom: source.thread.forkedFrom,
            parentSubagents: subagents,
            taskIds: source.runs.flatMap((run) => run.delegatedTaskId ?? []),
          });
        }),
      ),
    );
  });

const makeLoadDelegatedTaskView = ({
  orchestrator,
  getThreadRecords,
}: ThreadReadQueryDeps): ThreadManagementServiceShape["loadDelegatedTaskView"] =>
  Effect.fn("ThreadManagementService.loadDelegatedTaskView")(function* (input) {
    const parentRecords = yield* getThreadRecords(input.parentThreadId, ["subagents"], {
      subagentIds: [input.taskId],
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ThreadManagementProjectionLoadError({
            threadId: input.parentThreadId,
            cause,
          }),
      ),
    );
    const loadError = (threadId: ThreadId) => (cause: unknown) =>
      new ThreadManagementProjectionLoadError({
        projectId: parentRecords.thread.projectId,
        threadId,
        cause,
      });
    const { subagents } = parentRecords;
    const task = subagents.find(
      (candidate) =>
        candidate.id === input.taskId &&
        candidate.origin === "app_owned" &&
        candidate.threadId === input.parentThreadId,
    );
    if (task === undefined || (task.childThreadId === null && task.remoteChild === undefined)) {
      return null;
    }
    const childThreadId = task.childThreadId;
    if (childThreadId === null) return { task, childThreadId };
    const childControls = yield* getThreadRecords(
      childThreadId,
      [
        "runs",
        "messages",
        "contextTransfers",
        "subagents",
        "providerThreads",
        "providerTurns",
        "runtimeRequests",
        "nodes",
      ],
      { messageRoles: ["user"], omitSettledLeafNodes: true, omitSettledSubagents: true },
    ).pipe(Effect.mapError(loadError(childThreadId)));
    const childRun = delegatedTaskRun(childControls, task);
    const progress = delegatedTaskProgress(childControls);
    const followupRuns =
      childRun?.delegatedTaskId === task.id ? delegatedTaskRuns(childControls, task.id) : undefined;
    const taskResultRun =
      followupRuns === undefined ? progress.resultRun : delegatedTaskResultRun(followupRuns);
    const taskWorkState =
      followupRuns === undefined
        ? progress.state
        : !isTerminalRunStatus(taskResultRun?.status ?? "running")
          ? "working"
          : delegatedTaskAwaitsWork(followupRuns, childControls)
            ? "waiting_for_children"
            : "result_available";
    const heldForRestart =
      task.result === null &&
      taskWorkState === "result_available" &&
      (yield* orchestrator
        .delegatedTaskResultPending(childThreadId, childRun?.delegatedTaskId)
        .pipe(Effect.mapError(loadError(childThreadId))));
    const reportRuns =
      task.result === null && taskResultRun !== undefined
        ? delegatedTaskReportRuns(childControls, taskResultRun)
        : [];
    const terminalRun = latestTerminalResultRun(
      childControls,
      childRun,
      heldForRestart ? taskResultRun : undefined,
    );
    const resultRunIds = [
      ...new Set(
        [taskResultRun?.id, terminalRun?.id, ...reportRuns.map((run) => run.id)].filter(
          (id): id is RunId => id !== undefined,
        ),
      ),
    ];
    const resultRecords = yield* getThreadRecords(childThreadId, ["messages", "turnItems"], {
      messageRoles: ["assistant"],
      messageRunIds: resultRunIds,
      turnItemRunIds: resultRunIds,
      turnItemTypes: SUBAGENT_RESULT_TURN_ITEM_TYPES,
    }).pipe(Effect.mapError(loadError(childThreadId)));
    return {
      task,
      childThreadId,
      childControls,
      resultRecords,
      childRun,
      taskResultRun,
      taskWorkState,
      heldForRestart,
      terminalRun,
      reportRuns,
    };
  });

const TASK_WAKE_EVENTS = [
  { thread: "parent", eventType: "subagent.updated" },
  { thread: "child", eventType: "run.updated" },
  { thread: "child", eventType: "subagent.updated" },
  { thread: "child", eventType: "provider-thread.updated" },
  { thread: "child", eventType: "runtime-request.updated" },
] as const;

const isApprovalRequestKind = Schema.is(ProviderRequestKind);

const isEndedTaskStatus = (
  status: OrchestrationV2Subagent["status"] | OrchestrationV2Run["status"],
) =>
  status === "completed" ||
  status === "failed" ||
  status === "cancelled" ||
  status === "interrupted";

const delegatedTaskWaitEnded = (view: ThreadManagementDelegatedTaskView): boolean => {
  if (view.childControls === undefined || view.childThreadId === null) {
    return view.task.result !== null || isEndedTaskStatus(view.task.status);
  }
  const child = view.childControls;
  const terminal =
    view.task.result !== null ||
    (view.taskWorkState === "result_available" &&
      isEndedTaskStatus(view.taskResultRun?.status ?? "running"));
  const pendingQuestion = child.runtimeRequests.some(
    (request) =>
      request.kind === "user_input" &&
      request.status === "pending" &&
      request.responseCapability.type === "live",
  );
  if (terminal || pendingQuestion) return true;
  const taskRunIds = new Set(
    child.runs
      .filter(
        (run) =>
          !isTerminalRunStatus(run.status) &&
          (run.delegatedTaskId === view.task.id ||
            (run.delegatedTaskId === undefined && run.id === view.childRun?.id)),
      )
      .map((run) => run.id),
  );
  return child.runtimeRequests.some((request) => {
    if (
      request.status !== "pending" ||
      request.responseCapability.type !== "live" ||
      !isApprovalRequestKind(request.kind)
    ) {
      return false;
    }
    const runId = child.nodes.find((node) => node.id === request.nodeId)?.runId;
    return runId !== undefined && runId !== null && taskRunIds.has(runId);
  });
};

export const makeWaitForDelegatedTask = (
  deps: ThreadReadQueryDeps,
): ThreadManagementServiceShape["waitForDelegatedTask"] => {
  const load = makeLoadDelegatedTaskView(deps);
  const streamStoredEventsFrom = deps.orchestrator.streamStoredEventsFrom;
  return Effect.fn("ThreadManagementService.waitForDelegatedTask")(function* (input) {
    const loadError = (cause: unknown) =>
      new ThreadManagementProjectionLoadError({
        threadId: input.parentThreadId,
        cause,
      });
    const afterSequence = yield* deps.orchestrator
      .getThreadEventSequence(input.parentThreadId)
      .pipe(Effect.mapError(loadError));
    const initial = yield* load(input);
    if (initial === null || delegatedTaskWaitEnded(initial)) {
      return { view: initial, timedOut: false };
    }
    const childThreadId = initial.childThreadId;
    const wakeEvents =
      childThreadId === null
        ? TASK_WAKE_EVENTS.filter(({ thread }) => thread === "parent")
        : TASK_WAKE_EVENTS;
    const waited = yield* Stream.mergeAll(
      wakeEvents.map(({ thread, eventType }) =>
        streamStoredEventsFrom({
          threadId:
            thread === "parent" || childThreadId === null ? input.parentThreadId : childThreadId,
          afterSequence,
          eventType,
        }).pipe(
          Stream.filter(
            ({ event }) =>
              thread === "child" ||
              event.type !== "subagent.updated" ||
              event.payload.id === input.taskId,
          ),
        ),
      ),
      { concurrency: "unbounded" },
    ).pipe(
      Stream.mapError(loadError),
      Stream.mapEffect(() => load(input)),
      Stream.filter((view) => view !== null && delegatedTaskWaitEnded(view)),
      Stream.runHead,
      Effect.timeoutOption(Duration.millis(input.timeoutMs)),
    );
    if (Option.isNone(waited)) return { view: yield* load(input), timedOut: true };
    return { view: Option.getOrElse(waited.value, () => initial), timedOut: false };
  });
};

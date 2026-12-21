import type { WorkspaceThreadSnapshot } from "../../../workspace/project/store/workspaceThreadPorts.ts";
import { ProviderInstanceId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  ExecutionThreadProjection,
  ExecutionThreadShell,
  ExecutionTurnItem,
} from "@exodus/contracts/execution";
import {
  deriveBlockedOnThreadWait,
  derivePendingBackgroundWork,
} from "@exodus/shared/executionPendingBackgroundWork";
import { threadErrorSummary } from "@exodus/shared/executionThreadError";
import { normalizeProjectPathForComparison } from "@exodus/shared/path";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import {
  decodeNullableTimestamp,
  decodeProviderThreadPayload,
  decodeRuntimeRequestPayload,
  decodeThreadPayload,
  decodeTurnItemPayload,
  type PayloadRow,
} from "../codecs.ts";
import { ProjectionStoreReadError, type ProjectionStoreV2Error } from "../errors.ts";
import type {
  makeShellRowQueries,
  ShellItemCountRow,
  ShellPendingTurnItemRow,
  ShellRunItemCountRow,
  ShellRunRow,
  ShellThreadRow,
  WaitingCardRow,
} from "./shellRowQueries.ts";
import {
  activeProviderGoalForShell,
  linkCardStillAsks,
  mergeWaitingCardPendingInput,
  pendingRuntimeRequestSummary,
  providerInstanceHistoryForShell,
  shellForkSourceIds,
  shellFromState,
  shellStatusFromStoredRunStatus,
  visibleItemCountForShell,
  type ShellRun,
  type ShellSnapshotOptions,
  type ShellThreadState,
} from "./shellState.ts";

export const decodeWaitingCards = Effect.fn("ProjectionStore.decodeWaitingCards")(function* (
  row: WaitingCardRow,
) {
  const latestUserAuthoredMessageAt = decodeNullableTimestamp(row.latest_user_authored_message_at);
  const waitingCards = [
    row.pending_secret_request_payload_json === null
      ? null
      : yield* decodeTurnItemPayload(row.pending_secret_request_payload_json),
    row.pending_link_request_payload_json === null
      ? null
      : yield* decodeTurnItemPayload(row.pending_link_request_payload_json),
  ]
    .filter((item) => item !== null)
    .filter(
      (item) =>
        item.type !== "link_request" || linkCardStillAsks(item, latestUserAuthoredMessageAt),
    );
  return { waitingCards, latestUserAuthoredMessageAt };
});

export const shellSnapshotReadError = (cause: unknown) =>
  new ProjectionStoreReadError({ threadId: ThreadId.make("thread:shell"), cause });

function runMapsByThreadId(input: {
  readonly runRows: ReadonlyArray<ShellRunRow>;
  readonly itemCountRows: ReadonlyArray<ShellRunItemCountRow>;
}) {
  const runsByThreadId = new Map<ThreadId, Map<RunId, ShellRun>>();
  for (const row of input.runRows) {
    const threadId = ThreadId.make(row.thread_id);
    const runId = RunId.make(row.run_id);
    const existing = runsByThreadId.get(threadId) ?? new Map<RunId, ShellRun>();
    existing.set(runId, {
      ordinal: row.ordinal,
      rolledBackAt: decodeNullableTimestamp(row.rolled_back_at),
    });
    runsByThreadId.set(threadId, existing);
  }
  const itemCountsByThreadId = new Map<ThreadId, Map<RunId, number>>();
  for (const row of input.itemCountRows) {
    const threadId = ThreadId.make(row.thread_id);
    const runId = RunId.make(row.run_id);
    const existing = itemCountsByThreadId.get(threadId) ?? new Map<RunId, number>();
    existing.set(runId, row.item_count);
    itemCountsByThreadId.set(threadId, existing);
  }
  return { runsByThreadId, itemCountsByThreadId };
}

function shellItemCountMap(rows: ReadonlyArray<ShellItemCountRow>) {
  return new Map(
    rows.map(
      (row) =>
        [
          ThreadId.make(row.thread_id),
          { itemCount: row.item_count, runlessItemCount: row.runless_item_count },
        ] as const,
    ),
  );
}

type ShellQueryDeps = {
  readonly sql: SqlClient.SqlClient;
  readonly shellRows: ReturnType<typeof makeShellRowQueries>;
  readonly schemaVersion: number;
};

const pendingBackgroundDataByThreadId = Effect.fn(
  "ProjectionStore.pendingBackgroundDataByThreadId",
)(function* (input: {
  readonly providerThreadRows: ReadonlyArray<PayloadRow & { readonly thread_id: string }>;
  readonly pendingTurnItemRows: ReadonlyArray<ShellPendingTurnItemRow>;
}) {
  const providerThreadsByThreadId = new Map<
    ThreadId,
    Array<ExecutionThreadProjection["providerThreads"][number]>
  >();
  for (const row of input.providerThreadRows) {
    const providerThread = yield* decodeProviderThreadPayload(row.payload_json);
    const threadId =
      row.thread_id.length > 0 ? ThreadId.make(row.thread_id) : providerThread.appThreadId;
    if (threadId === null) {
      continue;
    }
    const existing = providerThreadsByThreadId.get(threadId) ?? [];
    existing.push(providerThread);
    providerThreadsByThreadId.set(threadId, existing);
  }

  const pendingTurnItemsByThreadId = new Map<ThreadId, Array<ExecutionTurnItem>>();
  for (const row of input.pendingTurnItemRows) {
    const turnItem = {
      ...(yield* decodeTurnItemPayload(row.payload_json)),
      ...(row.owning_provider_instance_id === null
        ? {}
        : {
            owningProviderInstanceId: ProviderInstanceId.make(row.owning_provider_instance_id),
          }),
    };
    const threadId = ThreadId.make(row.thread_id);
    const existing = pendingTurnItemsByThreadId.get(threadId) ?? [];
    existing.push(turnItem);
    pendingTurnItemsByThreadId.set(threadId, existing);
  }

  return { providerThreadsByThreadId, pendingTurnItemsByThreadId };
});

// Decode the visible run inside the enclosing shell read span.
const decodePresentedRun = Effect.fnUntraced(function* (row: ShellThreadRow) {
  let terminalFailureItem =
    row.terminal_failure_payload_json === null
      ? null
      : yield* decodeTurnItemPayload(row.terminal_failure_payload_json);
  let latestRunId = row.latest_run_id === null ? null : RunId.make(row.latest_run_id);
  let latestRunStatus = shellStatusFromStoredRunStatus(row.latest_run_status);
  let latestRunRequestedAt = decodeNullableTimestamp(row.latest_run_requested_at);
  let latestRunStartedAt = decodeNullableTimestamp(row.latest_run_started_at);
  let latestRunCompletedAt = decodeNullableTimestamp(row.latest_run_completed_at);
  let latestRunStopRequested = row.latest_run_stop_requested === 1;
  let latestRunBackgroundWake = row.latest_run_background_wake === 1;
  if (row.blocking_run_id !== null && row.blocking_failure_payload_json !== null) {
    const blockingFailure = yield* decodeTurnItemPayload(row.blocking_failure_payload_json).pipe(
      Effect.orElseSucceed(() => null),
    );
    const blocksQueue =
      threadErrorSummary(
        blockingFailure?.type === "error" ? blockingFailure.failure : null,
        row.last_error,
      ).lastErrorClass === "usage_limit";
    if (blocksQueue && blockingFailure !== null) {
      terminalFailureItem = blockingFailure;
      latestRunId = RunId.make(row.blocking_run_id);
      latestRunStopRequested = row.blocking_run_stop_requested === 1;
      latestRunBackgroundWake = row.blocking_run_background_wake === 1;
      latestRunStatus = "failed";
      latestRunRequestedAt = decodeNullableTimestamp(row.blocking_run_requested_at);
      latestRunStartedAt = decodeNullableTimestamp(row.blocking_run_started_at);
      latestRunCompletedAt = decodeNullableTimestamp(row.blocking_run_completed_at);
    }
  }
  return {
    terminalFailureItem,
    latestRunId,
    latestRunStatus,
    latestRunRequestedAt,
    latestRunStartedAt,
    latestRunCompletedAt,
    latestRunStopRequested,
    latestRunBackgroundWake,
  };
});

const shellThreadStateFromRow =
  /* Runs once per shell row; the enclosing snapshot or thread read owns the span. */
  Effect.fnUntraced(function* (input: {
    readonly row: ShellThreadRow;
    readonly runsByThreadId: ReadonlyMap<ThreadId, Map<RunId, ShellRun>>;
    readonly itemCountsByThreadId: ReadonlyMap<ThreadId, Map<RunId, number>>;
    readonly shellItemCountsByThreadId: ReadonlyMap<
      ThreadId,
      { readonly itemCount: number; readonly runlessItemCount: number }
    >;
    readonly providerThreadsByThreadId: ReadonlyMap<
      ThreadId,
      ReadonlyArray<ExecutionThreadProjection["providerThreads"][number]>
    >;
    readonly pendingTurnItemsByThreadId: ReadonlyMap<ThreadId, ReadonlyArray<ExecutionTurnItem>>;
  }) {
    const {
      row,
      runsByThreadId,
      itemCountsByThreadId,
      shellItemCountsByThreadId,
      providerThreadsByThreadId,
      pendingTurnItemsByThreadId,
    } = input;
    const thread = yield* decodeThreadPayload(row.payload_json);
    const { waitingCards, latestUserAuthoredMessageAt } = yield* decodeWaitingCards(row);
    const pendingRuntimeRequest = mergeWaitingCardPendingInput(
      row.pending_request_payload_json !== null
        ? pendingRuntimeRequestSummary(
            yield* decodeRuntimeRequestPayload(row.pending_request_payload_json),
          )
        : null,
      waitingCards,
    );
    const {
      terminalFailureItem,
      latestRunId,
      latestRunStatus,
      latestRunRequestedAt,
      latestRunStartedAt,
      latestRunCompletedAt,
      latestRunStopRequested,
      latestRunBackgroundWake,
    } = yield* decodePresentedRun(row);
    const pendingBackgroundTasks = derivePendingBackgroundWork({
      latestRun:
        latestRunId === null || latestRunStatus === "idle"
          ? null
          : {
              id: latestRunId,
              ordinal: 0,
              status: latestRunStatus,
            },
      providerThreads: providerThreadsByThreadId.get(thread.id) ?? [],
      turnItems: pendingTurnItemsByThreadId.get(thread.id) ?? [],
      activeProviderThreadId: thread.activeProviderThreadId,
      hasActiveRun: row.active_run_id !== null,
      pullRequests: thread.pullRequests,
    });
    return {
      thread,
      ...(row.paused_queued_count == null ? {} : { pausedQueuedCount: row.paused_queued_count }),
      latestRunId,
      latestRunStatus,
      latestRunRequestedAt,
      latestRunStartedAt,
      latestRunCompletedAt,
      latestRunStopRequested,
      latestRunBackgroundWake,
      activeRunId: row.active_run_id === null ? null : RunId.make(row.active_run_id),
      blockedOnThreadWait: deriveBlockedOnThreadWait({
        activeRun:
          row.active_run_id === null || row.active_run_status !== "running"
            ? null
            : { id: RunId.make(row.active_run_id), status: "running" },
        turnItems: pendingTurnItemsByThreadId.get(thread.id) ?? [],
      }),
      activityRunStartedAt: decodeNullableTimestamp(row.activity_run_started_at),
      activityRunStatus:
        row.activity_run_status === "preparing" ||
        row.activity_run_status === "starting" ||
        row.activity_run_status === "running" ||
        row.activity_run_status === "waiting"
          ? row.activity_run_status
          : null,
      ...threadErrorSummary(
        terminalFailureItem?.type === "error" ? terminalFailureItem.failure : null,
        row.last_error,
      ),
      pendingRuntimeRequest,
      latestUserMessageAt: decodeNullableTimestamp(row.latest_user_message_at),
      latestUserAuthoredMessageAt,
      pendingBackgroundTasks,
      providerInstanceHistory: providerInstanceHistoryForShell({
        threadId: thread.id,
        providerThreads: providerThreadsByThreadId.get(thread.id) ?? [],
      }),
      goal: activeProviderGoalForShell(
        providerThreadsByThreadId.get(thread.id) ?? [],
        thread.activeProviderThreadId,
      ),
      itemCount: shellItemCountsByThreadId.get(thread.id)?.itemCount ?? 0,
      runlessItemCount: shellItemCountsByThreadId.get(thread.id)?.runlessItemCount ?? 0,
      updatedAt: thread.updatedAt,
      runsById: runsByThreadId.get(ThreadId.make(row.thread_id)) ?? new Map(),
      itemCountByRunId: itemCountsByThreadId.get(ThreadId.make(row.thread_id)) ?? new Map(),
    } satisfies ShellThreadState;
  });

function makeSnapshotReader({ sql, shellRows }: ShellQueryDeps) {
  const {
    selectShellThreadRows,
    selectShellRunRows,
    selectShellRunItemCounts,
    selectShellItemCounts,
    selectShellProviderThreadRows,
    selectShellPendingTurnItemRows,
  } = shellRows;
  const readShellSnapshotRows = Effect.fn("ProjectionStore.readShellSnapshotRows")(function* (
    options: ShellSnapshotOptions | undefined,
  ) {
    const worktreeKey =
      options?.worktreePath === undefined
        ? undefined
        : normalizeProjectPathForComparison(options.worktreePath);
    const targetThreadRows = (yield* selectShellThreadRows(undefined, options)).filter(
      (row) =>
        worktreeKey === undefined ||
        (row.worktree_path !== null &&
          normalizeProjectPathForComparison(row.worktree_path) === worktreeKey),
    );
    const targetThreadIds = new Set(targetThreadRows.map((row) => ThreadId.make(row.thread_id)));
    const rowsByThreadId = new Map(
      targetThreadRows.map((row) => [ThreadId.make(row.thread_id), row] as const),
    );
    const includeInheritedItems = options?.includeInheritedItems !== false;
    const pendingSourceIds = includeInheritedItems
      ? targetThreadRows.flatMap((row) =>
          row.forked_from_run_source_thread_id === null
            ? []
            : [ThreadId.make(row.forked_from_run_source_thread_id)],
        )
      : [];
    while (pendingSourceIds.length > 0) {
      const sourceId = pendingSourceIds.pop();
      if (sourceId === undefined || rowsByThreadId.has(sourceId)) continue;
      const source = (yield* selectShellThreadRows(sourceId, { includeDeleted: true }))[0];
      if (source === undefined) continue;
      rowsByThreadId.set(sourceId, source);
      if (source.forked_from_run_source_thread_id !== null) {
        pendingSourceIds.push(ThreadId.make(source.forked_from_run_source_thread_id));
      }
    }
    const threadRows = [...rowsByThreadId.values()];
    const threadIds = [...rowsByThreadId.keys()];
    const forkSourceIds = includeInheritedItems ? shellForkSourceIds(threadRows) : [];
    const readForThreadIds = <A, E>(
      read: (ids: ReadonlyArray<ThreadId>) => Effect.Effect<ReadonlyArray<A>, E>,
      ids: ReadonlyArray<ThreadId> = threadIds,
    ) => (ids.length === 0 ? Effect.succeed([] as ReadonlyArray<A>) : read(ids));
    const [
      runRows,
      itemCountRows,
      shellItemCountRows,
      sequenceRows,
      providerThreadRows,
      pendingTurnItemRows,
    ] = yield* Effect.all([
      readForThreadIds(selectShellRunRows, forkSourceIds),
      readForThreadIds(selectShellRunItemCounts, forkSourceIds),
      readForThreadIds(selectShellItemCounts),
      sql<{ readonly snapshot_sequence: number | null }>`
        SELECT MAX(sequence) AS snapshot_sequence
        FROM exodus_domain_events
        WHERE application_event_version = 2
          AND aggregate_kind = 'thread'
      `,
      readForThreadIds(selectShellProviderThreadRows),
      readForThreadIds((ids) =>
        selectShellPendingTurnItemRows(
          ids,
          threadRows.flatMap((row) =>
            row.active_run_id !== null && row.active_run_status === "running"
              ? [row.active_run_id]
              : [],
          ),
        ),
      ),
    ]);
    return {
      targetThreadIds,
      includeInheritedItems,
      threadRows,
      runRows,
      itemCountRows,
      shellItemCountRows,
      sequenceRows,
      providerThreadRows,
      pendingTurnItemRows,
    };
  });
  return readShellSnapshotRows;
}

function makeThreadShellReader({ sql, shellRows }: ShellQueryDeps) {
  const {
    selectShellThreadRows,
    selectShellRunRows,
    selectShellRunItemCounts,
    selectShellItemCounts,
    selectShellProviderThreadRows,
    selectShellPendingTurnItemRows,
  } = shellRows;
  const getThreadShell = (
    threadId: ThreadId,
    options?: Pick<ShellSnapshotOptions, "includeInheritedItems">,
  ): Effect.Effect<ExecutionThreadShell | null, ProjectionStoreV2Error> =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const rowsByThreadId = new Map<ThreadId, ShellThreadRow>();
          const pending: Array<ThreadId> = [threadId];
          while (pending.length > 0) {
            const nextId = pending.pop();
            if (nextId === undefined || rowsByThreadId.has(nextId)) {
              continue;
            }
            const rows = yield* selectShellThreadRows(nextId, {
              includeDeleted: nextId !== threadId,
            });
            const row = rows[0];
            if (row === undefined) {
              continue;
            }
            rowsByThreadId.set(nextId, row);
            if (
              options?.includeInheritedItems !== false &&
              row.forked_from_run_source_thread_id !== null
            ) {
              pending.push(ThreadId.make(row.forked_from_run_source_thread_id));
            }
          }
          if (!rowsByThreadId.has(threadId)) {
            return null;
          }

          const threadIds = [...rowsByThreadId.keys()];
          const forkSourceIds =
            options?.includeInheritedItems === false
              ? []
              : shellForkSourceIds([...rowsByThreadId.values()]);
          const [
            runRows,
            itemCountRows,
            shellItemCountRows,
            providerThreadRows,
            pendingTurnItemRows,
          ] = yield* Effect.all([
            forkSourceIds.length === 0
              ? Effect.succeed([] as ReadonlyArray<ShellRunRow>)
              : selectShellRunRows(forkSourceIds),
            forkSourceIds.length === 0
              ? Effect.succeed([] as ReadonlyArray<ShellRunItemCountRow>)
              : selectShellRunItemCounts(forkSourceIds),
            selectShellItemCounts(threadIds),
            selectShellProviderThreadRows(threadIds),
            selectShellPendingTurnItemRows(
              threadIds,
              [...rowsByThreadId.values()].flatMap((row) =>
                row.active_run_id !== null && row.active_run_status === "running"
                  ? [row.active_run_id]
                  : [],
              ),
            ),
          ]);
          const { runsByThreadId, itemCountsByThreadId } = runMapsByThreadId({
            runRows,
            itemCountRows,
          });
          const shellItemCountsByThreadId = shellItemCountMap(shellItemCountRows);
          const { providerThreadsByThreadId, pendingTurnItemsByThreadId } =
            yield* pendingBackgroundDataByThreadId({ providerThreadRows, pendingTurnItemRows });

          const states = yield* Effect.forEach([...rowsByThreadId.values()], (row) =>
            shellThreadStateFromRow({
              row,
              runsByThreadId,
              itemCountsByThreadId,
              shellItemCountsByThreadId,
              providerThreadsByThreadId,
              pendingTurnItemsByThreadId,
            }),
          );
          const statesByThreadId = new Map(states.map((state) => [state.thread.id, state]));
          const state = statesByThreadId.get(threadId);
          if (state === undefined) {
            return null;
          }
          return shellFromState({
            state,
            visibleItemCount: visibleItemCountForShell({ threadId, statesByThreadId }),
          });
        }),
      )
      .pipe(Effect.mapError((cause) => new ProjectionStoreReadError({ threadId, cause })));

  return getThreadShell;
}

export function makeShellQueries(deps: ShellQueryDeps) {
  const { sql, schemaVersion } = deps;
  const readShellSnapshotRows = makeSnapshotReader(deps);
  const getThreadShell = makeThreadShellReader(deps);
  const decodeShellSnapshot = Effect.fn("ProjectionStore.decodeShellSnapshot")(function* ({
    targetThreadIds,
    includeInheritedItems,
    threadRows,
    runRows,
    itemCountRows,
    shellItemCountRows,
    sequenceRows,
    providerThreadRows,
    pendingTurnItemRows,
  }: Effect.Success<ReturnType<typeof readShellSnapshotRows>>) {
    const { runsByThreadId, itemCountsByThreadId } = runMapsByThreadId({
      runRows,
      itemCountRows,
    });
    const shellItemCountsByThreadId = shellItemCountMap(shellItemCountRows);
    const { providerThreadsByThreadId, pendingTurnItemsByThreadId } =
      yield* pendingBackgroundDataByThreadId({ providerThreadRows, pendingTurnItemRows });
    const states = yield* Effect.forEach(threadRows, (row) =>
      shellThreadStateFromRow({
        row,
        runsByThreadId,
        itemCountsByThreadId,
        shellItemCountsByThreadId,
        providerThreadsByThreadId,
        pendingTurnItemsByThreadId,
      }),
    );
    const statesByThreadId = new Map(states.map((state) => [state.thread.id, state]));

    const shells = states
      .filter((state) => targetThreadIds.has(state.thread.id))
      .map((state) =>
        shellFromState({
          state,
          visibleItemCount: includeInheritedItems
            ? visibleItemCountForShell({
                threadId: state.thread.id,
                statesByThreadId,
              })
            : state.itemCount,
        }),
      );

    return {
      schemaVersion,
      snapshotSequence: sequenceRows[0]?.snapshot_sequence ?? 0,
      threads: shells.filter((thread) => thread.archivedAt === null),
      archivedThreads: shells.filter((thread) => thread.archivedAt !== null),
    };
  }, Effect.mapError(shellSnapshotReadError));

  const readShellSnapshot = (
    options?: ShellSnapshotOptions,
  ): Effect.Effect<
    Effect.Effect<WorkspaceThreadSnapshot, ProjectionStoreV2Error>,
    ProjectionStoreV2Error
  > =>
    readShellSnapshotRows(options).pipe(
      Effect.mapError(shellSnapshotReadError),
      Effect.map(decodeShellSnapshot),
    );

  const getShellSnapshot = (
    options?: ShellSnapshotOptions,
  ): Effect.Effect<WorkspaceThreadSnapshot, ProjectionStoreV2Error> =>
    sql
      .withTransaction(readShellSnapshotRows(options))
      .pipe(Effect.mapError(shellSnapshotReadError), Effect.flatMap(decodeShellSnapshot));

  return {
    pendingBackgroundDataByThreadId,
    shellThreadStateFromRow,
    readShellSnapshot,
    getShellSnapshot,
    getThreadShell,
  };
}

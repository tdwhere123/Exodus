import {
  CommandId,
  type RunId,
  type ThreadId,
  type ProviderThreadId,
} from "@exodus/contracts/protocol/identity";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2RestartCancelledBackgroundWork as Work,
  type OrchestrationV2Run,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import type * as EffectOutbox from "../journal/EffectOutbox.ts";
import type * as EventSink from "../commit/EventSink.ts";
import {
  awaitingProviderThreadId,
  cancelledRosterTaskWork,
  cancelledTurnItemWork,
  latestStartedRun,
  mergeRestartCancelledBackgroundWork,
} from "../policy/messages/RestartBackgroundNote.ts";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@exodus/provider-core/server/ProviderAdapter";
import {
  endOrphanedNativeSubagent,
  endRunlessRootTurns,
} from "@exodus/provider-core/server/subagentProjection";
import type * as ProjectionStore from "../projection/ProjectionStore.ts";
import type { LiveSessionEntry } from "./liveSessionEntry.ts";

export const ProviderSessionReleaseReason = Schema.Literals([
  "idle_timeout",
  "runtime_error",
  "manual_shutdown",
  "server_shutdown",
]);
export type ProviderSessionReleaseReason = typeof ProviderSessionReleaseReason.Type;

// Tool calls that only a live provider process can end.
const releasedToolCallTypes: ReadonlyArray<OrchestrationV2TurnItem["type"]> = [
  "command_execution",
  "dynamic_tool",
];
const lostWorkItemTypes: ReadonlyArray<OrchestrationV2TurnItem["type"]> = [
  ...releasedToolCallTypes,
  "subagent",
];
const lostTurnItemStatuses: ReadonlyArray<OrchestrationV2TurnItem["status"]> = [
  "interrupted",
  "failed",
  "cancelled",
];
const activeTurnItemStatuses: ReadonlyArray<OrchestrationV2TurnItem["status"]> = [
  "pending",
  "running",
  "waiting",
];

type ReleaseEventBase = {
  readonly threadId: ThreadId;
  readonly driver: OrchestrationV2DomainEvent["driver"];
  readonly occurredAt: DateTime.Utc;
};
type ReleaseNode = Extract<
  OrchestrationV2DomainEvent,
  { readonly type: "node.updated" }
>["payload"];
const releasedRuntimeStatus = (r: ProviderSessionReleaseReason) =>
  r === "runtime_error" ? ("failed" as const) : ("cancelled" as const);
const releasedNodeEvent = (
  id: OrchestrationV2DomainEvent["id"],
  common: ReleaseEventBase,
  node: ReleaseNode,
  status: "failed" | "cancelled" | "interrupted",
): OrchestrationV2DomainEvent => ({
  ...common,
  id,
  type: "node.updated",
  ...(node.runId === null ? {} : { runId: node.runId }),
  nodeId: node.id,
  payload: { ...node, status, completedAt: common.occurredAt },
});
const releasedTurnItemEvent = (
  id: OrchestrationV2DomainEvent["id"],
  common: ReleaseEventBase,
  item: OrchestrationV2TurnItem,
  status: "failed" | "cancelled" | "interrupted",
): OrchestrationV2DomainEvent => ({
  ...common,
  id,
  type: "turn-item.updated",
  ...(item.runId === null ? {} : { runId: item.runId }),
  ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
  payload: { ...item, status, completedAt: common.occurredAt, updatedAt: common.occurredAt },
});

function releaseStatusFor(
  r: ProviderSessionReleaseReason,
): OrchestrationV2ProviderSession["status"] {
  return r === "runtime_error" ? "error" : "stopped";
}
function releasedRuntimeRequestStatusFor(
  r: ProviderSessionReleaseReason,
): OrchestrationV2RuntimeRequest["status"] {
  return r === "manual_shutdown" || r === "server_shutdown" ? "cancelled" : "expired";
}

interface SessionRecordServices {
  readonly projectionStore: ProjectionStore.ProjectionStoreV2["Service"];
  readonly eventSink: EventSink.EventSinkV2["Service"];
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
}

export const writeProviderSessionEvents = Effect.fn(
  "ProviderSessionManager.writeProviderSessionEvents",
)(function* (
  services: SessionRecordServices,
  input: {
    readonly runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime;
    readonly threadIds: Iterable<ThreadId>;
    readonly type: "provider-session.attached" | "provider-session.updated";
    readonly payload: OrchestrationV2ProviderSession;
  },
) {
  const now = yield* DateTime.now;
  const events = yield* Effect.forEach(input.threadIds, (threadId) =>
    services.idAllocator.allocate
      .event({ threadId, providerSessionId: input.runtime.providerSessionId })
      .pipe(
        Effect.map((id): OrchestrationV2DomainEvent => ({
          id,
          type: input.type,
          threadId,
          driver: input.runtime.driver,
          providerInstanceId: input.runtime.instanceId,
          occurredAt: now,
          payload: input.payload,
        })),
      ),
  );
  if (events.length > 0) yield* services.eventSink.write({ events });
});

const writeReleasedSessionEvents = Effect.fn("ProviderSessionManager.writeReleasedSessionEvents")(
  function* (
    services: SessionRecordServices,
    input: {
      readonly entry: LiveSessionEntry;
      readonly reason: ProviderSessionReleaseReason;
      readonly detail?: string;
    },
  ) {
    const now = yield* DateTime.now;
    yield* writeProviderSessionEvents(services, {
      runtime: input.entry.runtime,
      threadIds: input.entry.attachedThreadIds,
      type: "provider-session.updated",
      payload: {
        ...input.entry.runtime.providerSession,
        status: releaseStatusFor(input.reason),
        ...(input.entry.runtime.providerSession.extensionStatuses === undefined
          ? {}
          : { extensionStatuses: [] }),
        updatedAt: now,
        lastError:
          input.reason === "runtime_error" ? (input.detail ?? "Provider runtime failed.") : null,
      },
    });
  },
);

// A detach removes its thread before releasing, but that thread's records still need releasing.
const releasedThreadIds = (input: {
  readonly entry: LiveSessionEntry;
  readonly detachedThreadId?: ThreadId;
}) => {
  const threadIds = new Set(input.entry.attachedThreadIds);
  if (input.detachedThreadId !== undefined) threadIds.add(input.detachedThreadId);
  return threadIds;
};

const writeReleasedRuntimeRequestEvents = Effect.fn(
  "ProviderSessionManager.writeReleasedRuntimeRequestEvents",
)(function* (
  services: SessionRecordServices,
  input: {
    readonly entry: LiveSessionEntry;
    readonly reason: ProviderSessionReleaseReason;
    readonly releasedAt: DateTime.Utc;
    readonly detachedThreadId?: ThreadId;
  },
) {
  const providerSessionId = input.entry.runtime.providerSessionId;
  const now = yield* DateTime.now;
  const status = releasedRuntimeRequestStatusFor(input.reason);
  const reason =
    input.reason === "runtime_error"
      ? "Provider session failed before this runtime request was resolved."
      : "Provider session was closed before this runtime request was resolved.";

  const events: Array<OrchestrationV2DomainEvent> = [];
  for (const threadId of releasedThreadIds(input)) {
    const { runtimeRequests } = yield* services.projectionStore.getThreadRecords(
      threadId,
      ["runtimeRequests"],
      { runtimeRequestStatuses: ["pending"] },
    );
    const releasedRequests = runtimeRequests.filter(
      (r) =>
        r.status === "pending" &&
        r.responseCapability.type === "live" &&
        r.responseCapability.providerSessionId === providerSessionId &&
        DateTime.isLessThanOrEqualTo(r.createdAt, input.releasedAt) &&
        // Shutdown reconciliation decides which questions can survive the lost callback.
        !(input.reason === "server_shutdown" && r.kind === "user_input"),
    );
    if (releasedRequests.length === 0) continue;
    const records = yield* services.projectionStore.getThreadRecords(
      threadId,
      ["nodes", "turnItems"],
      {
        nodeIds: releasedRequests.map((r) => r.nodeId),
        turnItemRequestIds: releasedRequests.map((r) => r.id),
        turnItemTypes: ["approval_request", "user_input_request"],
      },
    );
    const base = { threadId, driver: input.entry.runtime.driver, occurredAt: now } as const;
    const nextId = () => services.idAllocator.allocate.event({ threadId, providerSessionId });
    const terminal = releasedRuntimeStatus(input.reason);
    for (const request of releasedRequests) {
      events.push({
        ...base,
        id: yield* nextId(),
        type: "runtime-request.updated",
        nodeId: request.nodeId,
        payload: {
          ...request,
          status,
          responseCapability: { type: "not_resumable", reason },
          resolvedAt: now,
        },
      });
      const node = records.nodes.find((n) => n.id === request.nodeId);
      if (node !== undefined) events.push(releasedNodeEvent(yield* nextId(), base, node, terminal));
      const item = records.turnItems.find(
        (t) =>
          (t.type === "approval_request" || t.type === "user_input_request") &&
          t.requestId === request.id,
      );
      if (item !== undefined)
        events.push(releasedTurnItemEvent(yield* nextId(), base, item, terminal));
    }
  }
  if (events.length > 0) yield* services.eventSink.write({ events });
});

// Read the session's provider threads as soon as it leaves the live map, before a
// replacement reports its own tasks. Keep OpenCode's background work: its background
// subagents share a server and can outlive the session.
export const readReleasedProviderThreads = Effect.fn(
  "ProviderSessionManager.readReleasedProviderThreads",
)(
  function* (
    services: SessionRecordServices,
    input: {
      readonly entry: LiveSessionEntry;
      readonly reason: ProviderSessionReleaseReason;
      readonly detachedThreadId?: ThreadId;
    },
  ) {
    if (
      input.reason === "server_shutdown" ||
      input.entry.runtime.backgroundTasksEndWithProcess !== true
    ) {
      return [];
    }
    const providerSessionId = input.entry.runtime.providerSessionId;
    const released = [];
    for (const threadId of releasedThreadIds(input)) {
      const { providerThreads } = yield* services.projectionStore.getThreadRecords(threadId, [
        "providerThreads",
      ]);
      const sessionThreads = providerThreads.filter(
        (p) => p.providerSessionId === providerSessionId,
      );
      // Read before subscribers fail: a run's consumer may end this work first.
      const openItems =
        input.reason === "runtime_error" && sessionThreads.length > 0
          ? (yield* services.projectionStore.getThreadRecords(threadId, ["turnItems"], {
              turnItemTypes: lostWorkItemTypes,
              turnItemStatuses: activeTurnItemStatuses,
            })).turnItems
          : [];
      for (const pt of sessionThreads) {
        const noteLost = input.reason === "runtime_error" && pt.ownerNodeId === null;
        const tasks = pt.pendingBackgroundTasks ?? [];
        released.push({
          threadId,
          providerSessionId,
          providerThreadId: pt.id,
          driver: pt.driver,
          taskIds: new Set(tasks.map((t) => t.taskId)),
          lostTasks: noteLost ? tasks : [],
          lostItems: noteLost
            ? openItems.filter(
                (i) =>
                  i.providerThreadId === pt.id &&
                  (i.type !== "subagent" || i.origin === "provider_native"),
              )
            : [],
        });
      }
    }
    return released;
  },
  (effect, _services, input) =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("orchestration-v2.provider-session-release-roster-read-failed", {
          providerSessionId: input.entry.runtime.providerSessionId,
          cause,
        }).pipe(Effect.as([])),
      ),
    ),
);
type ReleasedProviderThread = Effect.Success<
  ReturnType<typeof readReleasedProviderThreads>
>[number];

// Dead processes cannot report task endings; stale rosters keep threads Waiting.
const writeReleasedRosterEvents = Effect.fn("ProviderSessionManager.writeReleasedRosterEvents")(
  function* (
    services: SessionRecordServices,
    { threadId, providerSessionId, providerThreadId, taskIds }: ReleasedProviderThread,
  ) {
    if (taskIds.size === 0) return;
    for (let attempt = 0; attempt < 3; attempt++) {
      const { providerThreads } = yield* services.projectionStore.getThreadRecords(threadId, [
        "providerThreads",
      ]);
      const providerThread = providerThreads.find((c) => c.id === providerThreadId);
      const tasks = providerThread?.pendingBackgroundTasks ?? [];
      const remaining = tasks.filter((t) => !taskIds.has(t.taskId));
      if (providerThread === undefined || remaining.length === tasks.length) return;
      const now = yield* DateTime.now;
      const { committed } = yield* services.eventSink.writeIfProviderThreadUnchanged({
        expected: providerThread,
        events: [
          {
            id: yield* services.idAllocator.allocate.event({ threadId, providerSessionId }),
            type: "provider-thread.updated",
            threadId,
            driver: providerThread.driver,
            providerInstanceId: providerThread.providerInstanceId,
            occurredAt: now,
            payload: { ...providerThread, pendingBackgroundTasks: remaining, updatedAt: now },
          },
        ],
      });
      if (committed) return;
    }
    yield* Effect.logWarning("orchestration-v2.provider-session-release-roster-conflict", {
      providerSessionId,
      providerThreadId,
    });
  },
);

const runReleaseConflictLoop = Effect.fnUntraced(function* <
  Pending,
  ReadError,
  ReadServices,
  WriteError,
  WriteServices,
>(
  readPending: Effect.Effect<ReadonlyArray<Pending>, ReadError, ReadServices>,
  writePass: (pending: ReadonlyArray<Pending>) => Effect.Effect<void, WriteError, WriteServices>,
  onConflict: (remaining: number) => Effect.Effect<void>,
) {
  let pending = yield* readPending;
  for (let pass = 0; pass < 3 && pending.length > 0; pass++) {
    yield* writePass(pending);
    pending = yield* readPending;
  }
  if (pending.length > 0) yield* onConflict(pending.length);
});

// Tool calls the dead process started never report an end either, and run finalization
// keeps them open for a late result. Items started after the release belong to a
// replacement session.
export const writeReleasedToolCallEvents = Effect.fn(
  "ProviderSessionManager.writeReleasedToolCallEvents",
)(function* (
  services: SessionRecordServices,
  released: ReleasedProviderThread,
  releasedAt: DateTime.Utc,
) {
  const { threadId, providerSessionId, providerThreadId, driver } = released;
  const readCutOff = services.projectionStore
    .getThreadRecords(threadId, ["turnItems"], {
      turnItemTypes: releasedToolCallTypes,
      turnItemStatuses: activeTurnItemStatuses,
    })
    .pipe(
      Effect.map((projection) =>
        projection.turnItems.filter(
          (item) =>
            item.providerThreadId === providerThreadId &&
            DateTime.isLessThanOrEqualTo(item.startedAt ?? item.updatedAt, releasedAt),
        ),
      ),
    );
  // One write per item: a late completion from the dead session's queued events rejects
  // only the interrupt of its own item, and that item then is no longer open. Read again
  // after each pass: queued events can also store more cut-off items.
  const nextId = () => services.idAllocator.allocate.event({ threadId, providerSessionId });
  yield* runReleaseConflictLoop(
    readCutOff,
    Effect.fnUntraced(function* (pending) {
      const { nodes } = yield* services.projectionStore.getThreadRecords(threadId, ["nodes"], {
        nodeIds: pending.flatMap((item) => (item.nodeId === null ? [] : [item.nodeId])),
      });
      for (const item of pending) {
        const now = yield* DateTime.now;
        const common = { threadId, driver, occurredAt: now } as const;
        const node = nodes.find((candidate) => candidate.id === item.nodeId);
        const events: Array<OrchestrationV2DomainEvent> = [];
        if (node !== undefined && isOrchestrationV2WorkActive(node.status)) {
          events.push(releasedNodeEvent(yield* nextId(), common, node, "interrupted"));
        }
        events.push(releasedTurnItemEvent(yield* nextId(), common, item, "interrupted"));
        yield* services.eventSink.writeIfTurnItemUnchanged({ expected: item, events });
      }
    }),
    (openToolCalls) =>
      Effect.logWarning("orchestration-v2.provider-session-release-tool-call-conflict", {
        providerSessionId,
        providerThreadId,
        openToolCalls,
      }),
  );
});

// Background native subagents die with the process too, often after their run completed,
// so run finalization does not end them. One started or resumed after the release belongs
// to a replacement session.
export const writeReleasedSubagentEvents = Effect.fn(
  "ProviderSessionManager.writeReleasedSubagentEvents",
)(function* (
  services: SessionRecordServices,
  released: ReleasedProviderThread,
  releasedAt: DateTime.Utc,
) {
  const { threadId, providerSessionId, providerThreadId, driver } = released;
  let cachedTurnItems: ReadonlyArray<OrchestrationV2TurnItem> = [];
  const readCutOff = services.projectionStore
    .getThreadRecords(threadId, ["subagents", "turnItems"], {
      omitSettledSubagents: true,
      turnItemTypes: ["subagent"],
      turnItemStatuses: activeTurnItemStatuses,
    })
    .pipe(
      Effect.map(({ subagents, turnItems }) => {
        cachedTurnItems = turnItems;
        return subagents.filter((subagent) => {
          if (
            subagent.origin !== "provider_native" ||
            subagent.driver !== driver ||
            !isOrchestrationV2WorkActive(subagent.status) ||
            DateTime.isGreaterThan(subagent.startedAt ?? subagent.updatedAt, releasedAt)
          ) {
            return false;
          }
          // Record and item are written together; a record without a live item lost its end.
          const item = turnItems.find((c) => c.type === "subagent" && c.subagentId === subagent.id);
          return item === undefined || item.providerThreadId === providerThreadId;
        });
      }),
    );
  const allocateEventId = () =>
    services.idAllocator.allocate.event({ threadId, providerSessionId });
  yield* runReleaseConflictLoop(
    readCutOff,
    Effect.fnUntraced(function* (subagents) {
      const { nodes } = yield* services.projectionStore.getThreadRecords(threadId, ["nodes"], {
        nodeIds: subagents.map((subagent) => subagent.id),
      });
      const projection = { subagents, turnItems: cachedTurnItems, nodes };
      for (const subagent of subagents) {
        const now = yield* DateTime.now;
        const events = yield* endOrphanedNativeSubagent({
          projection,
          subagentId: subagent.id,
          status: "interrupted",
          now,
          emitted: [],
          allocateEventId,
        });
        if (subagent.childThreadId !== null) {
          const child = yield* services.projectionStore
            .getThreadRecords(subagent.childThreadId, ["nodes", "providerTurns", "turnItems"], {
              turnItemRunIds: [null],
              turnItemStatuses: activeTurnItemStatuses,
            })
            .pipe(
              Effect.catchTags({
                ProjectionStoreThreadNotFoundError: () => Effect.succeed(null),
              }),
            );
          if (child !== null) {
            events.push(
              ...(yield* endRunlessRootTurns({
                threadId: subagent.childThreadId,
                providerInstanceId: subagent.providerInstanceId,
                projection: child,
                status: "interrupted",
                now,
                emitted: events,
                allocateEventId,
              })),
            );
          }
        }
        // A late update from the dead session's queued events or a resume rejects only this write.
        yield* services.eventSink.writeIfSubagentUnchanged({ expected: subagent, events });
      }
    }),
    (openSubagents) =>
      Effect.logWarning("orchestration-v2.provider-session-release-subagent-conflict", {
        providerSessionId,
        providerThreadId,
        openSubagents,
      }),
  );
});

// Like restart recovery: an unexpected exit records the work it cancelled on the run that
// started it and wakes that run, so the agent restarts awaited work instead of waiting on it.
export const writeReleasedWorkNote = Effect.fn("ProviderSessionManager.writeReleasedWorkNote")(
  function* (
    services: SessionRecordServices,
    released: Pick<
      ReleasedProviderThread,
      "threadId" | "providerSessionId" | "providerThreadId" | "lostTasks" | "lostItems"
    >,
  ) {
    const { threadId, providerSessionId, lostTasks, lostItems } = released;
    if (lostTasks.length === 0 && lostItems.length === 0) return;
    const { runs, turnItems } = yield* services.projectionStore.getThreadRecords(
      threadId,
      ["runs", "turnItems"],
      { turnItemTypes: lostWorkItemTypes, turnItemStatuses: lostTurnItemStatuses },
    );
    // Either this release or the run's consumer ended it; a late completion means it finished.
    const lostItemIds = new Set(lostItems.map((item) => item.id));
    const workByRun = new Map<RunId, { run: OrchestrationV2Run; work: Array<Work> }>();
    const addWork = (pid: ProviderThreadId | null | undefined, work: Work | undefined) => {
      if (pid == null || work === undefined) return;
      const run = latestStartedRun(runs, pid);
      if (run === undefined) return;
      const entry = workByRun.get(run.id) ?? { run, work: [] };
      entry.work.push(work);
      workByRun.set(run.id, entry);
    };
    for (const task of lostTasks) addWork(released.providerThreadId, cancelledRosterTaskWork(task));
    for (const item of turnItems) {
      if (lostItemIds.has(item.id))
        addWork(awaitingProviderThreadId(item, runs), cancelledTurnItemWork(item));
    }
    if (workByRun.size === 0) return;
    const now = yield* DateTime.now;
    const values = [...workByRun.values()];
    const events = yield* Effect.forEach(values, ({ run, work }) =>
      services.idAllocator.allocate.event({ threadId, providerSessionId }).pipe(
        Effect.map((id): OrchestrationV2DomainEvent => ({
          id,
          type: "run.background-work-cancelled",
          threadId,
          runId: run.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: {
            runId: run.id,
            restartCancelledBackgroundWork: mergeRestartCancelledBackgroundWork(
              run.restartCancelledBackgroundWork ?? [],
              work,
            ),
          },
        })),
      ),
    );
    const effects = values.map(({ run }): EffectOutbox.PendingOrchestrationEffectV2 => ({
      id: `effect:restart-continuation:${run.id}`,
      commandId: CommandId.make(`command:provider-exit-continuation:${run.id}`),
      threadId,
      request: {
        type: "provider-runtime.continue",
        sourceRunId: run.id,
        cause: "provider_exit",
      },
    }));
    yield* services.eventSink.writeWithEffects({ events, effects });
  },
);

const writeReleasedBackgroundWorkEvents = (
  services: SessionRecordServices,
  released: ReadonlyArray<ReleasedProviderThread>,
  releasedAt: DateTime.Utc,
) =>
  Effect.forEach(
    released,
    (providerThread) =>
      writeReleasedRosterEvents(services, providerThread).pipe(
        Effect.andThen(writeReleasedToolCallEvents(services, providerThread, releasedAt)),
        Effect.andThen(writeReleasedSubagentEvents(services, providerThread, releasedAt)),
        Effect.andThen(writeReleasedWorkNote(services, providerThread)),
      ),
    { discard: true },
  );

export const writeReleaseRecords = (
  services: SessionRecordServices,
  input: {
    readonly entry: LiveSessionEntry;
    readonly reason: ProviderSessionReleaseReason;
    readonly detail?: string;
    readonly releasedProviderThreads: ReadonlyArray<ReleasedProviderThread>;
    readonly releasedAt: DateTime.Utc;
    readonly detachedThreadId?: ThreadId;
    readonly replaced: boolean;
  },
) =>
  Effect.all(
    [
      input.replaced
        ? Effect.succeed(Exit.void)
        : Effect.exit(writeReleasedSessionEvents(services, input)),
      Effect.exit(
        writeReleasedRuntimeRequestEvents(services, input).pipe(
          input.entry.requestEventPermit.withPermits(1),
        ),
      ),
      Effect.exit(
        writeReleasedBackgroundWorkEvents(
          services,
          input.releasedProviderThreads,
          input.releasedAt,
        ),
      ),
    ],
    { concurrency: 1 },
  ).pipe(Effect.flatMap(Exit.asVoidAll));

import type {
  ModelSelection,
  OrchestrationV2AppThread,
  OrchestrationV2Command,
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2ServerCommand,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import {
  latestExecutedRun,
  latestRootProviderFailure,
  usageLimitBlockedRun,
} from "@exodus/shared/orchestrationV2ThreadError";
import { recordThreadOpen } from "@exodus/shared/paletteSearch";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Ref from "effect/Ref";

import type {
  CommandDispatchPlan,
  OrchestratorV2DispatchResult,
} from "../../../kernel/commandPlan.ts";
import type { ThreadCommandExecutor } from "../../../kernel/ThreadCommandExecutor.ts";
import type { PendingExecutionEffect } from "../../../outbox/EffectOutbox.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import { emitCommandEvent, loadCommandProjection, makeCommandEvent } from "../router/context.ts";
import {
  mapDispatchError,
  mapProjectionError,
  OrchestratorDispatchError,
  OrchestratorProjectionError,
  type OrchestratorV2Error,
} from "../../../kernel/commandErrors.ts";
import { emitProviderSessionDetaches, liveProviderSessionsForIds } from "./threadMetadata.ts";

const organizationWriteKinds = [
  "thread.visit",
  "thread.pin",
  "thread.unpin",
  "thread.pin.reorder",
  "thread.active.reorder",
  "thread.tag.set",
  "thread.mark-unread",
] as const satisfies ReadonlyArray<OrchestrationV2ServerCommand["type"]>;
const organizationWriteKindSet: ReadonlySet<string> = new Set(organizationWriteKinds);

export type ThreadOrganizationWrite = Extract<
  OrchestrationV2ServerCommand,
  { readonly type: (typeof organizationWriteKinds)[number] }
>;

export const isThreadOrganizationWrite = (
  command: OrchestrationV2ServerCommand,
): command is ThreadOrganizationWrite => organizationWriteKindSet.has(command.type);

export class ThreadOrganizationWrites extends Context.Service<
  ThreadOrganizationWrites,
  (
    command: ThreadOrganizationWrite,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>
>()(
  "@exodus/server/execution/engine/commands/thread/threadOrganization/ThreadOrganizationWrites",
) {}

export type ThreadAvailabilityMutationCommand = Extract<
  OrchestrationV2ServerCommand,
  {
    readonly type:
      | "thread.settle"
      | "thread.unsettle"
      | "thread.snooze"
      | "thread.unsnooze"
      | "thread.auto-settle.set";
  }
>;

type ThreadOrganizationMutationCommand =
  | ThreadAvailabilityMutationCommand
  | Exclude<ThreadOrganizationWrite, { readonly type: "thread.visit" }>;

const rejectDispatch = (
  command: Pick<OrchestrationV2ServerCommand, "commandId" | "type">,
  cause: string,
) =>
  new OrchestratorDispatchError({
    commandId: command.commandId,
    commandType: command.type,
    cause,
  });

/**
 * The provider's latest run stopped on its usage limit and nothing ran after it.
 * With `now` (automatic starts), a run on another provider since does not lift
 * a reported reset still in the future; an unknown reset is lifted, as transient 429s are.
 */
export function usageLimitHoldsQueue(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "turnItems" | "providerSessions">,
  providerInstanceId: ModelSelection["instanceId"],
  now?: DateTime.Utc,
): boolean {
  let latestSession: OrchestrationV2ThreadProjection["providerSessions"][number] | undefined;
  for (const session of projection.providerSessions) {
    if (
      session.providerInstanceId === providerInstanceId &&
      (latestSession === undefined ||
        DateTime.isGreaterThan(session.updatedAt, latestSession.updatedAt))
    ) {
      latestSession = session;
    }
  }
  const limited = usageLimitBlockedRun(
    projection.runs.filter((run) => run.providerInstanceId === providerInstanceId),
    projection.turnItems,
    latestSession?.lastError ?? null,
  );
  if (limited === null) return false;
  if (latestExecutedRun(projection.runs)?.id === limited.id) return true;
  if (now === undefined) return false;
  const resetAt = latestRootProviderFailure(limited, projection.turnItems)?.resetAt;
  return resetAt != null && Date.parse(resetAt) > DateTime.toEpochMillis(now);
}

function applyOrganizationMutation(
  thread: OrchestrationV2AppThread,
  command: ThreadOrganizationMutationCommand,
  now: DateTime.Utc,
  restoredUnsettledAt: DateTime.Utc | null | undefined,
  snoozedUntil: DateTime.Utc | null,
  markUnreadVisitedAt: DateTime.Utc | null,
): OrchestrationV2AppThread {
  switch (command.type) {
    case "thread.settle": {
      const wasPinned = thread.pinnedAt != null;
      const alreadySettled =
        thread.settledOverride === "settled" && thread.settledAt !== null && !wasPinned;
      return {
        ...thread,
        settledOverride: "settled",
        settledAt: alreadySettled ? thread.settledAt : (command.settledAt ?? now),
        // Settled threads refuse recovery, so an armed resume would stay hidden until un-settled.
        limitRecovery: thread.limitRecovery
          ? { ...thread.limitRecovery, autoResume: false, snooze: false }
          : thread.limitRecovery,
        unsettledAt: null,
        pinnedAt: null,
        pinOrderKey: null,
        activeOrderKey: null,
        snoozedUntil: null,
        snoozedAt: null,
        updatedAt:
          alreadySettled && thread.snoozedUntil == null && thread.snoozedAt == null
            ? thread.updatedAt
            : now,
      };
    }
    case "thread.unsettle": {
      const alreadyPinnedActive = thread.settledOverride === "active";
      return {
        ...thread,
        settledOverride: "active",
        settledAt: null,
        unsettledAt: alreadyPinnedActive
          ? (thread.unsettledAt ?? null)
          : restoredUnsettledAt === undefined
            ? now
            : restoredUnsettledAt,
        updatedAt: alreadyPinnedActive ? thread.updatedAt : now,
      };
    }
    case "thread.snooze":
      // Re-snoozing acknowledges the latest wake even at the same time; commandId deduplicates retries.
      return {
        ...thread,
        snoozedUntil,
        limitRecovery: thread.limitRecovery ? { ...thread.limitRecovery, snooze: false } : null,
        snoozedAt: now,
        updatedAt: now,
      };
    case "thread.unsnooze": {
      const alreadyAwake = thread.snoozedUntil == null;
      return {
        ...thread,
        snoozedUntil: null,
        snoozedAt: null,
        lastSnoozeWakeAt: alreadyAwake ? thread.lastSnoozeWakeAt : now,
        updatedAt: alreadyAwake ? thread.updatedAt : now,
      };
    }
    case "thread.auto-settle.set": {
      const unchanged = command.enabled === (thread.autoSettleDisabledAt == null);
      return {
        ...thread,
        autoSettleDisabledAt: command.enabled ? null : (thread.autoSettleDisabledAt ?? now),
        updatedAt: unchanged ? thread.updatedAt : now,
      };
    }
    case "thread.pin": {
      const alreadyPinned = thread.pinnedAt != null;
      const promotes = thread.settledOverride === "settled" || thread.snoozedUntil != null;
      return {
        ...thread,
        pinnedAt: alreadyPinned ? thread.pinnedAt : now,
        ...(alreadyPinned || command.orderKey === undefined
          ? {}
          : { pinOrderKey: command.orderKey }),
        settledOverride: thread.settledOverride === "settled" ? "active" : thread.settledOverride,
        settledAt: thread.settledOverride === "settled" ? null : thread.settledAt,
        ...(thread.settledOverride === "settled" ? { unsettledAt: now } : {}),
        snoozedUntil: null,
        snoozedAt: null,
        lastSnoozeWakeAt: thread.snoozedUntil == null ? thread.lastSnoozeWakeAt : now,
        updatedAt: alreadyPinned && !promotes ? thread.updatedAt : now,
      };
    }
    case "thread.unpin": {
      const alreadyUnpinned = thread.pinnedAt == null;
      return {
        ...thread,
        pinnedAt: null,
        pinOrderKey: null,
        updatedAt: alreadyUnpinned ? thread.updatedAt : now,
      };
    }
    case "thread.pin.reorder": {
      const keyUnchanged = thread.pinOrderKey === command.orderKey;
      return {
        ...thread,
        pinOrderKey: command.orderKey,
        updatedAt: keyUnchanged ? thread.updatedAt : now,
      };
    }
    case "thread.active.reorder":
      return { ...thread, activeOrderKey: command.orderKey, updatedAt: thread.updatedAt };
    case "thread.tag.set": {
      const current = thread.tags ?? [];
      return {
        ...thread,
        tags: command.tagged
          ? current.includes(command.tag)
            ? current
            : [...current, command.tag]
          : current.filter((tag) => tag !== command.tag),
      };
    }
    case "thread.mark-unread": {
      // Retire the wake before rewinding the visit, preserving its settlement timer.
      const snoozeExpired =
        thread.snoozedUntil != null &&
        DateTime.toEpochMillis(thread.snoozedUntil) <= DateTime.toEpochMillis(now);
      return {
        ...thread,
        lastVisitedAt: markUnreadVisitedAt,
        ...(snoozeExpired
          ? { snoozedUntil: null, snoozedAt: null, lastSnoozeWakeAt: thread.snoozedUntil }
          : {}),
      };
    }
  }
}

function organizationEventType(command: ThreadOrganizationMutationCommand) {
  switch (command.type) {
    case "thread.settle":
      return "thread.settled" as const;
    case "thread.unsettle":
      return "thread.unsettled" as const;
    case "thread.snooze":
      return "thread.snoozed" as const;
    case "thread.unsnooze":
      return "thread.unsnoozed" as const;
    case "thread.auto-settle.set":
      return "thread.auto-settle-set" as const;
    case "thread.pin":
      return "thread.pinned" as const;
    case "thread.unpin":
      return "thread.unpinned" as const;
    case "thread.pin.reorder":
      return "thread.pin-reordered" as const;
    case "thread.active.reorder":
      return "thread.active-reordered" as const;
    case "thread.tag.set":
      return "thread.tags-updated" as const;
    case "thread.mark-unread":
      return "thread.marked-unread" as const;
  }
}

export interface ThreadOrganizationCommandDeps {
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly dispatchRuntimeRequestRespond: (
    command: Extract<OrchestrationV2Command, { readonly type: "runtime-request.respond" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingExecutionEffect>>,
  ) => Effect.Effect<void, OrchestratorV2Error>;
  readonly dispatchQueuedRunCancel: (
    command: Extract<OrchestrationV2Command, { readonly type: "queued-run.cancel" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    disposes?: "wake" | "cohort",
  ) => Effect.Effect<void, OrchestratorV2Error>;
  readonly closePendingLinkRequests: (input: {
    readonly command: OrchestrationV2ServerCommand;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly threadId: ThreadId;
    readonly now: DateTime.Utc;
  }) => Effect.Effect<void, OrchestratorV2Error>;
}

export function makeThreadOrganizationCommands(deps: ThreadOrganizationCommandDeps) {
  const {
    projectionStore,
    idAllocator,
    dispatchRuntimeRequestRespond,
    dispatchQueuedRunCancel,
    closePendingLinkRequests,
  } = deps;

  const validateAndPrepareSettle = Effect.fnUntraced(function* (
    command: Extract<ThreadOrganizationMutationCommand, { readonly type: "thread.settle" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingExecutionEffect>>,
  ) {
    const projection = yield* loadCommandProjection(projectionStore, command, [
      "runs",
      "runtimeRequests",
    ]);
    if (
      command.expectedLatestRunId !== undefined &&
      projection.runs.reduce<OrchestrationV2Run | undefined>(
        (latest, run) => (latest === undefined || run.ordinal > latest.ordinal ? run : latest),
        undefined,
      )?.id !== command.expectedLatestRunId
    ) {
      return yield* rejectDispatch(command, "The thread received another run before settlement.");
    }
    const queuedMessages = yield* projectionStore
      .getMessagesById(
        command.threadId,
        projection.runs.filter((run) => run.status === "queued").map((run) => run.userMessageId),
      )
      .pipe(mapDispatchError(command));
    const automaticMessageIds = new Set(
      [...queuedMessages.values()]
        .filter(
          (message) =>
            message.role === "user" &&
            (message.createdBy !== "user" ||
              message.scheduledTaskId !== undefined ||
              message.notification !== undefined ||
              message.delegatedCompletion !== undefined),
        )
        .map((message) => message.id),
    );
    const automaticQueuedRuns = projection.runs.filter(
      (run) => run.status === "queued" && automaticMessageIds.has(run.userMessageId),
    );
    const runningRunExists = projection.runs.some((run) =>
      ["preparing", "starting", "running", "waiting"].includes(run.status),
    );
    const queuedMessageExists = projection.runs.some(
      (run) => run.status === "queued" && !automaticQueuedRuns.includes(run),
    );
    const pendingRequests = projection.runtimeRequests.filter(
      (request) => request.status === "pending",
    );
    const blockingRequestExists = pendingRequests.some(
      (request) => request.kind !== "user_input" || request.responseCapability.type !== "message",
    );
    const blocker = blockingRequestExists
      ? "is waiting on an approval or question. Answer it before settling."
      : runningRunExists
        ? "is still running. Stop it before settling."
        : queuedMessageExists
          ? "has a queued message. Send it or remove it from the queue before settling."
          : null;
    if (blocker !== null) {
      return yield* rejectDispatch(command, `Thread ${command.threadId} ${blocker}`);
    }

    for (const request of pendingRequests) {
      yield* dispatchRuntimeRequestRespond(
        {
          type: "runtime-request.respond",
          commandId: command.commandId,
          threadId: command.threadId,
          requestId: request.id,
          decision: "cancel",
        },
        events,
        effects,
      );
    }
    for (const run of automaticQueuedRuns) {
      yield* dispatchQueuedRunCancel(
        {
          type: "queued-run.cancel",
          commandId: command.commandId,
          threadId: command.threadId,
          runId: run.id,
          expectedRevision: run.queueRevision ?? 0,
        },
        events,
        "cohort",
      );
    }
  });

  const validateThreadSnooze = Effect.fnUntraced(function* (
    command: Extract<ThreadOrganizationMutationCommand, { readonly type: "thread.snooze" }>,
    now: DateTime.Utc,
  ) {
    const projection = yield* loadCommandProjection(
      projectionStore,
      command,
      ["runs", "runtimeRequests"],
      { turnItemTypes: [] },
    );
    const parsedSnoozedUntil = DateTime.make(command.snoozedUntil);
    if (
      Option.isNone(parsedSnoozedUntil) ||
      DateTime.toEpochMillis(parsedSnoozedUntil.value) <= DateTime.toEpochMillis(now)
    ) {
      return yield* rejectDispatch(
        command,
        `Thread ${command.threadId} snooze wake time ${command.snoozedUntil} is not in the future.`,
      );
    }
    if (
      projection.runtimeRequests.some(
        (request) => request.status === "pending" && request.kind !== "user_input",
      )
    ) {
      return yield* rejectDispatch(
        command,
        `Thread ${command.threadId} has a pending approval and cannot be snoozed.`,
      );
    }
    const queuedRuns = projection.runs.filter((run) => run.status === "queued");
    const queuedMessages =
      queuedRuns.length === 0
        ? []
        : (yield* loadCommandProjection(projectionStore, command, ["messages"], {
            messageIds: queuedRuns.map((run) => run.userMessageId),
          })).messages;
    const automaticMessageIds = new Set(
      queuedMessages
        .filter(
          (message) =>
            message.notification !== undefined || message.delegatedCompletion !== undefined,
        )
        .map((message) => message.id),
    );
    const userRuns = queuedRuns.filter((run) => !automaticMessageIds.has(run.userMessageId));
    // User work waiting behind a usage limit cannot start until the reset or the user acts.
    const latest = latestExecutedRun(projection.runs);
    const limitRecords =
      userRuns.length === 0 || latest?.status !== "failed"
        ? null
        : yield* loadCommandProjection(
            projectionStore,
            command,
            ["turnItems", "providerSessions"],
            {
              turnItemTypes: ["error"],
              turnItemRunIds: [latest.id],
            },
          );
    const heldBehindLimit =
      limitRecords !== null &&
      userRuns.every((run) =>
        usageLimitHoldsQueue({ ...limitRecords, runs: projection.runs }, run.providerInstanceId),
      );
    if (userRuns.length > 0 && !heldBehindLimit) {
      return yield* rejectDispatch(
        command,
        `Thread ${command.threadId} has a queued run and cannot be snoozed.`,
      );
    }
    return parsedSnoozedUntil.value;
  });

  const dispatchThreadAvailabilityMutation = Effect.fnUntraced(function* (
    command: ThreadAvailabilityMutationCommand,
    thread: OrchestrationV2AppThread,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingExecutionEffect>>,
  ) {
    if (thread.archivedAt !== null) {
      return yield* rejectDispatch(command, `Thread ${command.threadId} is archived.`);
    }

    if (command.type === "thread.settle") {
      yield* validateAndPrepareSettle(command, events, effects);
    }

    // Settlement rejects active or blocked runs; serialized commands prevent starts racing detach.
    const providerContext =
      command.type === "thread.settle"
        ? yield* projectionStore
            .getThreadProviderContext(command.threadId, undefined)
            .pipe(mapDispatchError(command))
        : null;
    const liveSessions = liveProviderSessionsForIds(
      providerContext?.providerSessions ?? [],
      new Set((providerContext?.providerSessions ?? []).map((session) => session.id)),
    );

    const now = yield* DateTime.now;
    let restoredUnsettledAt: DateTime.Utc | null | undefined;
    if (command.type === "thread.unsettle" && command.restoreUnsettledAt !== undefined) {
      const parsed =
        command.restoreUnsettledAt === null
          ? Option.some(null)
          : DateTime.make(command.restoreUnsettledAt);
      if (Option.isNone(parsed)) {
        return yield* rejectDispatch(
          command,
          `Thread ${command.threadId} unsettle anchor ${command.restoreUnsettledAt} is not a valid time.`,
        );
      }
      restoredUnsettledAt = parsed.value;
    }
    const snoozedUntil =
      command.type === "thread.snooze" ? yield* validateThreadSnooze(command, now) : null;

    const updatedThread = applyOrganizationMutation(
      thread,
      command,
      now,
      restoredUnsettledAt,
      snoozedUntil,
      null,
    );
    yield* emitCommandEvent(
      idAllocator,
      events,
      command,
    )({
      type: organizationEventType(command),
      threadId: command.threadId,
      providerInstanceId: updatedThread.providerInstanceId,
      occurredAt: now,
      payload: updatedThread,
    });

    if (command.type === "thread.settle") {
      yield* closePendingLinkRequests({ command, events, threadId: command.threadId, now });
      if (liveSessions.length > 0) {
        yield* emitProviderSessionDetaches({
          idAllocator,
          command,
          liveSessions,
          reason: "Thread settled.",
          now,
          events,
          effects,
        });
      }
    }
  });

  return dispatchThreadAvailabilityMutation;
}

const planThreadVisit = Effect.fn("ThreadOrganizationWrites.planVisit")(function* (
  command: Extract<ThreadOrganizationWrite, { readonly type: "thread.visit" }>,
  thread: OrchestrationV2AppThread,
) {
  const visitedAt = DateTime.make(command.visitedAt);
  if (Option.isNone(visitedAt)) {
    return yield* rejectDispatch(
      command,
      `Thread ${command.threadId} visit time ${command.visitedAt} is not a valid timestamp.`,
    );
  }
  const movesForward =
    thread.lastVisitedAt === null ||
    DateTime.toEpochMillis(visitedAt.value) > DateTime.toEpochMillis(thread.lastVisitedAt);
  const occurredAt = yield* DateTime.now;
  const opens = command.opened
    ? recordThreadOpen(
        thread.opens ?? null,
        DateTime.toEpochMillis(occurredAt),
        command.searchQuery,
      )
    : null;
  if (!movesForward && opens === null) return null;
  // Viewing a thread changes read state only. Loading its transcript, bumping
  // updatedAt, or copying the thread into the event makes a read receipt scale with it.
  return {
    type: "thread.visit-recorded",
    threadId: command.threadId,
    providerInstanceId: thread.providerInstanceId,
    occurredAt,
    payload: {
      lastVisitedAt: movesForward ? visitedAt.value : thread.lastVisitedAt,
      ...(opens ? { opens } : {}),
    },
  } satisfies Omit<
    Extract<OrchestrationV2DomainEvent, { readonly type: "thread.visit-recorded" }>,
    "id"
  >;
});

export function makeThreadOrganizationWrites({
  projectionStore,
  idAllocator,
  threadDispatch,
  commit,
}: Pick<ThreadOrganizationCommandDeps, "idAllocator"> & {
  readonly projectionStore: Pick<ProjectionStoreV2["Service"], "getThread" | "getThreadShell">;
  readonly threadDispatch: Pick<ThreadCommandExecutor["Service"], "withLock">;
  readonly commit: (
    command: ThreadOrganizationWrite,
    plan: Effect.Effect<CommandDispatchPlan, OrchestratorV2Error>,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
}) {
  const plan = Effect.fn("ThreadOrganizationWrites.plan")(function* (
    command: ThreadOrganizationWrite,
  ): Effect.fn.Return<CommandDispatchPlan, OrchestratorV2Error> {
    const thread = yield* projectionStore
      .getThread(command.threadId)
      .pipe(mapProjectionError(command.threadId));
    if (thread.deletedAt !== null) {
      return yield* rejectDispatch(command, `Thread ${command.threadId} is deleted.`);
    }
    const oneEvent = <Event extends OrchestrationV2DomainEvent>(event: Omit<Event, "id">) =>
      makeCommandEvent<Event>(idAllocator, command, event).pipe(
        Effect.map((created) => ({ events: [created], effects: [] })),
      );

    if (command.type === "thread.visit") {
      const event = yield* planThreadVisit(command, thread);
      return event === null ? { events: [], effects: [] } : yield* oneEvent(event);
    }

    if (
      command.type !== "thread.tag.set" &&
      command.type !== "thread.mark-unread" &&
      thread.archivedAt !== null
    ) {
      return yield* rejectDispatch(command, `Thread ${command.threadId} is archived.`);
    }
    // Reject reorder after unpin so a raced request cannot restore a cleared pin.
    if (command.type === "thread.pin.reorder" && thread.pinnedAt == null) {
      return yield* rejectDispatch(
        command,
        `Thread ${command.threadId} is not pinned and cannot be reordered.`,
      );
    }
    if (
      command.type === "thread.active.reorder" &&
      (thread.pinnedAt != null || thread.settledOverride === "settled")
    ) {
      return yield* rejectDispatch(
        command,
        `Thread ${command.threadId} is not active and cannot be reordered.`,
      );
    }

    const now = yield* DateTime.now;
    let markUnreadVisitedAt: DateTime.Utc | null = null;
    if (command.type === "thread.mark-unread") {
      const shell = yield* projectionStore
        .getThreadShell(command.threadId)
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
          ),
        );
      const latestRunCompletedAt = shell?.latestRunCompletedAt ?? null;
      if (latestRunCompletedAt === null) {
        return yield* rejectDispatch(
          command,
          `Thread ${command.threadId} has no completed run to mark unread.`,
        );
      }
      markUnreadVisitedAt = DateTime.subtract(latestRunCompletedAt, { milliseconds: 1 });
    }

    const updatedThread = applyOrganizationMutation(
      thread,
      command,
      now,
      undefined,
      null,
      markUnreadVisitedAt,
    );
    return yield* oneEvent({
      type: organizationEventType(command),
      threadId: command.threadId,
      providerInstanceId: updatedThread.providerInstanceId,
      occurredAt: now,
      payload: updatedThread,
    });
  });

  return ThreadOrganizationWrites.of((command) =>
    threadDispatch.withLock(command.threadId, commit(command, plan(command))),
  );
}

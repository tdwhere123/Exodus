import {
  PositiveInt,
  BindingId,
  BotId,
  DeliveryId,
  EntityVersion,
  WorkAttemptId,
  type IsoDateTime,
  type NodeId,
  type ProjectId,
  type RunId,
  type ThreadId,
  type WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { CommandError } from "@exodus/contracts/protocol/command";
import type { ExecutionSnapshotId } from "@exodus/contracts/execution";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import type {
  RemoteRunLocator,
  WorkAttemptTerminalOutcome,
  WorkCompletionWake,
  WorkDeliveryKind,
  WorkDeliveryProjection,
  WorkItem,
  WorkLaunchMode,
  WorkOrigin,
  WorkTargetEnvironmentId,
  WorkWaitingReason,
  WorkWorkspaceStrategy,
} from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export type WorkStateError = Extract<
  CommandError,
  {
    readonly _tag:
      | "configuration_unavailable"
      | "target_invalidated"
      | "version_conflict"
      | "permission_denied"
      | "internal_fault";
  }
>;

export type WorkAttemptRecord = import("@exodus/contracts/work").WorkAttempt;

const decodePositiveInt = Schema.decodeUnknownSync(PositiveInt);
const INITIAL_VERSION = EntityVersion.make(1);
const INITIAL_ORDINAL = decodePositiveInt(1);

const nextVersion = (version: EntityVersion): EntityVersion => EntityVersion.make(version + 1);

const failState = <E extends WorkStateError>(error: E) => Effect.fail(error);

function isTerminalWorkItemStatus(status: WorkItem["status"]): boolean {
  return status === "completed" || status === "cancelled" || status === "rejected";
}

function isActiveWorkAttemptPhase(phase: WorkAttemptRecord["phase"]): boolean {
  return phase !== "result_committed";
}

const workItemStatusTransitions: Record<WorkItem["status"], ReadonlySet<WorkItem["status"]>> = {
  open: new Set(["running", "completed", "waiting", "cancelled", "rejected"]),
  running: new Set(["completed", "waiting", "cancelled"]),
  waiting: new Set(["open", "running", "completed", "cancelled", "rejected"]),
  completed: new Set(),
  cancelled: new Set(),
  rejected: new Set(),
};

function canTransitionWorkItemStatus(from: WorkItem["status"], to: WorkItem["status"]): boolean {
  return workItemStatusTransitions[from].has(to);
}

function validateVersion(
  expectedVersion: EntityVersion | null | undefined,
  actualVersion: EntityVersion,
): Effect.Effect<void, WorkStateError> {
  if (
    expectedVersion !== undefined &&
    expectedVersion !== null &&
    expectedVersion !== actualVersion
  ) {
    return failState({
      _tag: "version_conflict",
      expectedVersion,
      actualVersion,
    });
  }
  return Effect.void;
}

function validateLaunchParameters(input: {
  readonly launchMode: WorkLaunchMode;
  readonly parentRunId: RunId | null;
  readonly delegatedTaskId: NodeId | null;
}): Effect.Effect<void, WorkStateError> {
  const isDelegated = input.launchMode === "parent_run_delegation";
  if ((input.parentRunId !== null) !== isDelegated) {
    return failState({ _tag: "configuration_unavailable" });
  }
  if (input.delegatedTaskId !== null && !isDelegated) {
    return failState({ _tag: "configuration_unavailable" });
  }
  return Effect.void;
}

function mergeSourceRefs(
  existing: ReadonlyArray<SourceRevisionRef>,
  additions: ReadonlyArray<SourceRevisionRef>,
): ReadonlyArray<SourceRevisionRef> {
  if (additions.length === 0) return existing;
  const seen = new Set(existing.map((ref) => `${ref.sourceId}:${ref.revision}`));
  const merged = [...existing];
  for (const ref of additions) {
    const key = `${ref.sourceId}:${ref.revision}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(ref);
    }
  }
  return merged;
}

function makeDeliveryRecord(input: {
  readonly deliveryId: DeliveryId;
  readonly workItem: WorkItem;
  readonly attemptId: WorkAttemptId;
  readonly kind: WorkDeliveryKind;
  readonly result: SourceRevisionRef | null;
  readonly publishedAt: IsoDateTime;
}): WorkDeliveryProjection {
  return {
    deliveryId: input.deliveryId,
    workItemId: input.workItem.workItemId,
    attemptId: input.attemptId,
    // Delivery target is always the immutable origin captured when the WorkItem was created.
    targetConversationId: input.workItem.origin.conversationId,
    targetBindingId: input.workItem.origin.bindingId,
    kind: input.kind,
    result: input.result,
    publishedAt: input.publishedAt,
    uiDeliveredAt: null,
    userViewedAt: null,
    observedByRunId: null,
    observedAt: null,
    version: INITIAL_VERSION,
  };
}

function copyWorkItemBaseFields(item: WorkItem) {
  return {
    workItemId: item.workItemId,
    title: item.title,
    goal: item.goal,
    completionCondition: item.completionCondition,
    origin: item.origin,
    responsibleBotId: item.responsibleBotId,
    projectId: item.projectId,
    currentAttemptId: item.currentAttemptId,
    result: item.result,
    artifacts: item.artifacts,
    ...(item.causalRootId !== undefined ? { causalRootId: item.causalRootId } : {}),
    ...(item.causalDepth !== undefined ? { causalDepth: item.causalDepth } : {}),
    ...(item.targetEnvironmentId !== undefined
      ? { targetEnvironmentId: item.targetEnvironmentId }
      : {}),
    ...(item.remoteProjectId !== undefined ? { remoteProjectId: item.remoteProjectId } : {}),
    ...(item.workspaceStrategy !== undefined ? { workspaceStrategy: item.workspaceStrategy } : {}),
    createdAt: item.createdAt,
  };
}

function withWorkItemStatus(
  item: WorkItem,
  status: Exclude<WorkItem["status"], "waiting" | "rejected">,
  updates: {
    readonly currentAttemptId?: WorkAttemptId | null;
    readonly result?: SourceRevisionRef | null;
    readonly artifacts?: ReadonlyArray<SourceRevisionRef>;
    readonly now: IsoDateTime;
  },
): WorkItem {
  return {
    ...copyWorkItemBaseFields(item),
    currentAttemptId:
      updates.currentAttemptId === undefined ? item.currentAttemptId : updates.currentAttemptId,
    result: updates.result === undefined ? item.result : updates.result,
    artifacts: updates.artifacts ?? item.artifacts,
    status,
    version: nextVersion(item.version),
    updatedAt: updates.now,
  };
}

function withWaitingWorkItemStatus(
  item: WorkItem,
  waitingReason: WorkWaitingReason,
  now: IsoDateTime,
): WorkItem {
  return {
    ...copyWorkItemBaseFields(item),
    status: "waiting",
    waitingReason,
    version: nextVersion(item.version),
    updatedAt: now,
  };
}

function resolveNonArchivedTerminalOutcome(input: {
  readonly workItem: WorkItem;
  readonly attemptId: WorkAttemptId;
  readonly otherAttempts: ReadonlyArray<WorkAttemptRecord>;
  readonly outcome: WorkAttemptTerminalOutcome;
  readonly result: SourceRevisionRef | null;
  readonly artifacts: ReadonlyArray<SourceRevisionRef>;
  readonly deliveryId: DeliveryId;
  readonly now: IsoDateTime;
}) {
  const { workItem, attemptId, outcome, now } = input;
  if (outcome === "completed") {
    const nextWorkItem = withWorkItemStatus(workItem, "completed", {
      result: input.result ?? workItem.result,
      artifacts: mergeSourceRefs(workItem.artifacts, input.artifacts),
      now,
    });
    const delivery = makeDeliveryRecord({
      deliveryId: input.deliveryId,
      workItem: nextWorkItem,
      attemptId,
      kind: "result_published",
      result: input.result,
      publishedAt: now,
    });
    return { workItem: nextWorkItem, workItemChanged: true, delivery };
  }

  const hasOtherActiveAttempt = input.otherAttempts.some(
    (candidate) =>
      candidate.workItemId === workItem.workItemId &&
      candidate.attemptId !== attemptId &&
      candidate.phase !== "dispatch_unknown" &&
      isActiveWorkAttemptPhase(candidate.phase),
  );
  if (hasOtherActiveAttempt) {
    return { workItem, workItemChanged: false, delivery: null };
  }

  const waitingReason: WorkWaitingReason = outcome === "unknown" ? "unknown_outcome" : "failed";
  const nextWorkItem = {
    ...withWaitingWorkItemStatus(workItem, waitingReason, now),
    result: input.result,
    artifacts: mergeSourceRefs(workItem.artifacts, input.artifacts),
  };
  const delivery = makeDeliveryRecord({
    deliveryId: input.deliveryId,
    workItem: nextWorkItem,
    attemptId,
    kind: input.result === null ? "waiting_notice" : "result_published",
    result: input.result,
    publishedAt: now,
  });
  return { workItem: nextWorkItem, workItemChanged: true, delivery };
}

interface AttemptRecordInput {
  readonly attemptId: WorkAttemptId;
  readonly workItemId: WorkItemId;
  readonly attemptOrdinal: typeof PositiveInt.Type;
  readonly bindingId: BindingId;
  readonly childThreadId: ThreadId;
  readonly launchMode: WorkLaunchMode;
  readonly parentRunId: RunId | null;
  readonly delegatedTaskId: NodeId | null;
  readonly executionSnapshotId?: ExecutionSnapshotId | null;
  readonly targetEnvironmentId?: WorkTargetEnvironmentId;
  readonly remoteProjectId?: ProjectId | null;
  readonly workspaceStrategy?: WorkWorkspaceStrategy;
  readonly dispatchReceiptKey?: string | null;
  readonly remoteRun?: RemoteRunLocator | null;
  readonly completionWake?: WorkCompletionWake;
  readonly now: IsoDateTime;
}

interface InitialWorkItemFieldsInput {
  readonly workItemId: WorkItemId;
  readonly title?: string | null;
  readonly goal: string;
  readonly completionCondition: string;
  readonly origin: WorkOrigin;
  readonly responsibleBotId: BotId;
  readonly projectId: ProjectId | null;
  readonly causalRootId?: string | null;
  readonly causalDepth?: number;
  readonly targetEnvironmentId?: WorkTargetEnvironmentId;
  readonly remoteProjectId?: ProjectId | null;
  readonly workspaceStrategy?: WorkWorkspaceStrategy;
  readonly now: IsoDateTime;
}

type InitialWorkAttemptInput = Omit<AttemptRecordInput, "workItemId" | "attemptOrdinal">;

function buildAttemptRecord(input: AttemptRecordInput): WorkAttemptRecord {
  return {
    attemptId: input.attemptId,
    workItemId: input.workItemId,
    attemptOrdinal: input.attemptOrdinal,
    bindingId: input.bindingId,
    childThreadId: input.childThreadId,
    launchMode: input.launchMode,
    parentRunId: input.parentRunId,
    delegatedTaskId: input.delegatedTaskId,
    runId: null,
    executionSnapshotId: input.executionSnapshotId ?? null,
    phase: "accepted",
    terminalOutcome: null,
    result: null,
    failureReason: null,
    isArchivedLateResult: false,
    ...(input.targetEnvironmentId === undefined
      ? {}
      : { targetEnvironmentId: input.targetEnvironmentId }),
    ...(input.remoteProjectId === undefined ? {} : { remoteProjectId: input.remoteProjectId }),
    ...(input.workspaceStrategy === undefined
      ? {}
      : { workspaceStrategy: input.workspaceStrategy }),
    ...(input.dispatchReceiptKey === undefined
      ? {}
      : { dispatchReceiptKey: input.dispatchReceiptKey }),
    ...(input.remoteRun === undefined ? {} : { remoteRun: input.remoteRun }),
    ...(input.completionWake === undefined ? {} : { completionWake: input.completionWake }),
    version: INITIAL_VERSION,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

function buildInitialWorkItemBase(
  input: InitialWorkItemFieldsInput & { readonly currentAttemptId: WorkAttemptId | null },
) {
  const trimmedTitle = input.title?.trim();
  const title = trimmedTitle && trimmedTitle.length > 0 ? trimmedTitle : null;
  return {
    workItemId: input.workItemId,
    title,
    goal: input.goal.trim(),
    completionCondition: input.completionCondition.trim(),
    origin: input.origin,
    responsibleBotId: input.responsibleBotId,
    projectId: input.projectId,
    ...(input.causalRootId !== undefined ? { causalRootId: input.causalRootId } : {}),
    ...(input.causalDepth !== undefined ? { causalDepth: input.causalDepth } : {}),
    ...(input.targetEnvironmentId === undefined
      ? {}
      : { targetEnvironmentId: input.targetEnvironmentId }),
    ...(input.remoteProjectId === undefined ? {} : { remoteProjectId: input.remoteProjectId }),
    ...(input.workspaceStrategy === undefined
      ? {}
      : { workspaceStrategy: input.workspaceStrategy }),
    currentAttemptId: input.currentAttemptId,
    result: null,
    artifacts: [],
    version: INITIAL_VERSION,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

export const createInitialWorkState = Effect.fn("ExodusWorkState.createInitial")(function* (
  input: InitialWorkItemFieldsInput & InitialWorkAttemptInput,
) {
  yield* validateLaunchParameters(input);
  const workItem: WorkItem = {
    ...buildInitialWorkItemBase({ ...input, currentAttemptId: input.attemptId }),
    status: "open",
  };
  const attempt = buildAttemptRecord({ ...input, attemptOrdinal: INITIAL_ORDINAL });
  return { workItem, attempt };
});

export function createWaitingWorkItemState(
  input: InitialWorkItemFieldsInput & { readonly waitingReason: WorkWaitingReason },
): WorkItem {
  return {
    ...buildInitialWorkItemBase({ ...input, currentAttemptId: null }),
    status: "waiting",
    waitingReason: input.waitingReason,
  };
}

export const resumeWaitingWorkItemForProjectGrant = Effect.fn(
  "ExodusWorkState.resumeWaitingForProjectGrant",
)(function* (
  input: InitialWorkAttemptInput & {
    readonly workItem: WorkItem;
    readonly existingAttempts: ReadonlyArray<WorkAttemptRecord>;
    readonly waitingReason?: WorkWaitingReason;
  },
) {
  const { workItem, existingAttempts, now } = input;
  if (
    workItem.status !== "waiting" ||
    workItem.waitingReason !== (input.waitingReason ?? "project_grant_approval") ||
    workItem.currentAttemptId !== null ||
    existingAttempts.length > 0
  ) {
    return yield* failState({ _tag: "target_invalidated" });
  }
  yield* validateLaunchParameters(input);
  const attempt = buildAttemptRecord({
    ...input,
    workItemId: workItem.workItemId,
    attemptOrdinal: INITIAL_ORDINAL,
  });
  const nextWorkItem = withWorkItemStatus(workItem, "running", {
    currentAttemptId: input.attemptId,
    now,
  });
  return { workItem: nextWorkItem, attempt };
});

export const rejectWorkItemForProjectGrant = Effect.fn("ExodusWorkState.rejectForProjectGrant")(
  function* (input: {
    readonly workItem: WorkItem;
    readonly reason?: string | null;
    readonly now: IsoDateTime;
  }) {
    const { workItem, now } = input;
    if (
      workItem.status !== "waiting" ||
      workItem.waitingReason !== "project_grant_approval" ||
      !canTransitionWorkItemStatus(workItem.status, "rejected")
    ) {
      return yield* failState({ _tag: "target_invalidated" });
    }
    const trimmedReason = input.reason?.trim();
    const rejectionReason =
      trimmedReason && trimmedReason.length > 0
        ? trimmedReason
        : "Project access request rejected by user";
    const nextWorkItem: WorkItem = {
      ...copyWorkItemBaseFields(workItem),
      status: "rejected",
      rejectionReason,
      version: nextVersion(workItem.version),
      updatedAt: now,
    };
    return { workItem: nextWorkItem };
  },
);

export const markAttemptDispatchUnknown = Effect.fn("ExodusWorkState.markDispatchUnknown")(
  function* (attempt: WorkAttemptRecord, now: IsoDateTime) {
    if (attempt.phase === "result_committed" || attempt.phase === "result_pending") {
      return yield* failState({ _tag: "target_invalidated" });
    }
    if (attempt.phase === "dispatch_unknown") {
      return { attempt, changed: false };
    }
    return {
      attempt: {
        ...attempt,
        phase: "dispatch_unknown" as const,
        version: nextVersion(attempt.version),
        updatedAt: now,
      },
      changed: true,
    };
  },
);

export const attachAttemptRunId = Effect.fn("ExodusWorkState.attachRunId")(function* (input: {
  readonly workItem: WorkItem;
  readonly attempt: WorkAttemptRecord;
  readonly runId: RunId;
  readonly delegatedTaskId?: NodeId;
  readonly executionSnapshotId?: ExecutionSnapshotId | null;
  readonly now: IsoDateTime;
}) {
  const { workItem, attempt, runId, now } = input;
  if (attempt.workItemId !== workItem.workItemId) {
    return yield* failState({ _tag: "target_invalidated" });
  }
  if (
    input.delegatedTaskId !== undefined &&
    (attempt.launchMode !== "parent_run_delegation" ||
      (attempt.delegatedTaskId !== null && attempt.delegatedTaskId !== input.delegatedTaskId))
  ) {
    return yield* failState({ _tag: "target_invalidated" });
  }
  if (attempt.runId === runId) {
    return { workItem, attempt, workItemChanged: false, attemptChanged: false };
  }
  if (attempt.runId !== null || attempt.phase === "result_committed") {
    return yield* failState({ _tag: "target_invalidated" });
  }
  const nextAttempt: WorkAttemptRecord = {
    ...attempt,
    runId,
    delegatedTaskId: input.delegatedTaskId ?? attempt.delegatedTaskId,
    executionSnapshotId: input.executionSnapshotId ?? attempt.executionSnapshotId,
    phase: "result_pending",
    version: nextVersion(attempt.version),
    updatedAt: now,
  };
  const shouldActivate =
    workItem.currentAttemptId === attempt.attemptId &&
    !isTerminalWorkItemStatus(workItem.status) &&
    workItem.status !== "running" &&
    canTransitionWorkItemStatus(workItem.status, "running");
  const nextWorkItem = shouldActivate ? withWorkItemStatus(workItem, "running", { now }) : workItem;
  return {
    workItem: nextWorkItem,
    attempt: nextAttempt,
    workItemChanged: shouldActivate,
    attemptChanged: true,
  };
});

export const commitAttemptTerminalOutcome = Effect.fn("ExodusWorkState.commitTerminal")(
  function* (input: {
    readonly workItem: WorkItem;
    readonly attempt: WorkAttemptRecord;
    readonly otherAttempts: ReadonlyArray<WorkAttemptRecord>;
    readonly outcome: WorkAttemptTerminalOutcome;
    readonly result: SourceRevisionRef | null;
    readonly artifacts?: ReadonlyArray<SourceRevisionRef>;
    readonly failureReason?: string | null;
    readonly deliveryId: DeliveryId;
    readonly now: IsoDateTime;
  }) {
    const { workItem, attempt, otherAttempts, outcome, now } = input;
    if (attempt.workItemId !== workItem.workItemId || attempt.phase === "result_committed") {
      return yield* failState({ _tag: "target_invalidated" });
    }
    const trimmedReason = input.failureReason?.trim();
    const failureReason =
      outcome === "completed"
        ? null
        : trimmedReason && trimmedReason.length > 0
          ? trimmedReason
          : null;
    const isSupersededOrTerminal =
      attempt.attemptId !== workItem.currentAttemptId || isTerminalWorkItemStatus(workItem.status);

    const nextAttempt: WorkAttemptRecord = {
      ...attempt,
      phase: "result_committed",
      terminalOutcome: outcome,
      result: input.result,
      failureReason,
      isArchivedLateResult: isSupersededOrTerminal,
      version: nextVersion(attempt.version),
      updatedAt: now,
    };

    if (isSupersededOrTerminal) {
      const current = otherAttempts.find(
        (candidate) => candidate.attemptId === workItem.currentAttemptId,
      );
      const currentOutcome = current?.terminalOutcome;
      const shouldWait =
        (workItem.status === "running" || workItem.status === "open") &&
        (currentOutcome === "failed" ||
          currentOutcome === "interrupted" ||
          currentOutcome === "unknown") &&
        !otherAttempts.some(
          (candidate) =>
            candidate.attemptId !== attempt.attemptId && isActiveWorkAttemptPhase(candidate.phase),
        );
      const delivery = makeDeliveryRecord({
        deliveryId: input.deliveryId,
        workItem,
        attemptId: attempt.attemptId,
        kind: "archived_late_result",
        result: input.result,
        publishedAt: now,
      });
      return {
        workItem: shouldWait
          ? withWaitingWorkItemStatus(
              workItem,
              currentOutcome === "unknown" ? "unknown_outcome" : "failed",
              now,
            )
          : workItem,
        workItemChanged: shouldWait,
        attempt: nextAttempt,
        delivery,
      };
    }

    const resolved = resolveNonArchivedTerminalOutcome({
      workItem,
      attemptId: attempt.attemptId,
      otherAttempts,
      outcome,
      result: input.result,
      artifacts: input.artifacts ?? [],
      deliveryId: input.deliveryId,
      now,
    });
    return {
      ...resolved,
      attempt: nextAttempt,
    };
  },
);

export const markWorkItemWaitingUserDecision = Effect.fn("ExodusWorkState.waitUserDecision")(
  function* (input: {
    readonly workItem: WorkItem;
    readonly expectedVersion?: EntityVersion | null;
    readonly pending?: boolean;
    readonly now: IsoDateTime;
  }) {
    const { workItem, now } = input;
    yield* validateVersion(input.expectedVersion, workItem.version);
    if (isTerminalWorkItemStatus(workItem.status)) {
      return yield* failState({ _tag: "target_invalidated" });
    }
    if (input.pending === false) {
      return workItem.status === "waiting" && workItem.waitingReason === "user_decision"
        ? { workItem: withWorkItemStatus(workItem, "running", { now }), changed: true }
        : { workItem, changed: false };
    }
    if (workItem.status === "waiting" && workItem.waitingReason === "user_decision") {
      return { workItem, changed: false };
    }
    return { workItem: withWaitingWorkItemStatus(workItem, "user_decision", now), changed: true };
  },
);

export const cancelWorkItem = Effect.fn("ExodusWorkState.cancelWorkItem")(function* (input: {
  readonly workItem: WorkItem;
  readonly currentAttempt: WorkAttemptRecord | null;
  readonly expectedVersion?: EntityVersion | null;
  readonly deliveryId?: DeliveryId | null;
  readonly now: IsoDateTime;
}) {
  const { workItem, currentAttempt, now } = input;
  yield* validateVersion(input.expectedVersion, workItem.version);
  if (
    isTerminalWorkItemStatus(workItem.status) ||
    !canTransitionWorkItemStatus(workItem.status, "cancelled")
  ) {
    return yield* failState({ _tag: "target_invalidated" });
  }
  const nextWorkItem = withWorkItemStatus(workItem, "cancelled", { now });
  const delivery =
    currentAttempt !== null && input.deliveryId !== undefined && input.deliveryId !== null
      ? makeDeliveryRecord({
          deliveryId: input.deliveryId,
          workItem: nextWorkItem,
          attemptId: currentAttempt.attemptId,
          kind: "cancelled_notice",
          result: null,
          publishedAt: now,
        })
      : null;
  return { workItem: nextWorkItem, cancelledAttempt: currentAttempt, delivery };
});

export const appendRetryAttempt = Effect.fn("ExodusWorkState.appendRetryAttempt")(function* (
  input: InitialWorkAttemptInput & {
    readonly workItem: WorkItem;
    readonly existingAttempts: ReadonlyArray<WorkAttemptRecord>;
    readonly expectedVersion?: EntityVersion | null;
  },
) {
  const { workItem, existingAttempts, now } = input;
  yield* validateVersion(input.expectedVersion, workItem.version);
  if (
    workItem.currentAttemptId === null ||
    (workItem.status === "waiting" && workItem.waitingReason === "project_grant_approval") ||
    isTerminalWorkItemStatus(workItem.status) ||
    !canTransitionWorkItemStatus(workItem.status, "open") ||
    !existingAttempts.some(
      (attempt) =>
        attempt.workItemId === workItem.workItemId &&
        attempt.attemptId === workItem.currentAttemptId,
    )
  ) {
    return yield* failState({ _tag: "target_invalidated" });
  }
  if (
    existingAttempts.some(
      (attempt) =>
        attempt.workItemId === workItem.workItemId &&
        isActiveWorkAttemptPhase(attempt.phase) &&
        !(
          attempt.phase === "dispatch_unknown" &&
          (attempt.attemptId !== workItem.currentAttemptId ||
            (workItem.status === "waiting" && workItem.waitingReason === "unknown_outcome"))
        ),
    )
  ) {
    return yield* failState({ _tag: "target_invalidated" });
  }
  yield* validateLaunchParameters({
    launchMode: input.launchMode,
    parentRunId: input.parentRunId,
    delegatedTaskId: input.delegatedTaskId,
  });
  const maxOrdinal = existingAttempts.reduce(
    (highest, attempt) =>
      attempt.workItemId === workItem.workItemId
        ? Math.max(highest, attempt.attemptOrdinal)
        : highest,
    0,
  );
  const attempt = buildAttemptRecord({
    attemptId: input.attemptId,
    workItemId: workItem.workItemId,
    attemptOrdinal: PositiveInt.make(maxOrdinal + 1),
    bindingId: input.bindingId,
    childThreadId: input.childThreadId,
    launchMode: input.launchMode,
    parentRunId: input.parentRunId,
    delegatedTaskId: input.delegatedTaskId,
    ...(input.workspaceStrategy === undefined ? {} : { workspaceStrategy: input.workspaceStrategy }),
    ...(input.executionSnapshotId === undefined
      ? {}
      : { executionSnapshotId: input.executionSnapshotId }),
    now,
  });
  const nextWorkItem = withWorkItemStatus(workItem, "open", {
    currentAttemptId: input.attemptId,
    now,
  });
  return { workItem: nextWorkItem, attempt };
});

export function waitForUnknownDispatch(
  workItem: WorkItem,
  attemptId: WorkAttemptId,
  now: IsoDateTime,
  deliveryId: DeliveryId,
) {
  if (
    workItem.currentAttemptId !== attemptId ||
    isTerminalWorkItemStatus(workItem.status) ||
    (workItem.status === "waiting" && workItem.waitingReason === "unknown_outcome")
  ) {
    return { workItem, delivery: null };
  }
  const next = withWaitingWorkItemStatus(workItem, "unknown_outcome", now);
  return {
    workItem: next,
    delivery: makeDeliveryRecord({
      deliveryId,
      workItem: next,
      attemptId,
      kind: "waiting_notice",
      result: null,
      publishedAt: now,
    }),
  };
}

export const markDeliveryUiDelivered = Effect.fn("ExodusWorkState.markUiDelivered")(function* (
  delivery: WorkDeliveryProjection,
  input: {
    readonly expectedVersion?: EntityVersion | null;
    readonly deliveredAt: IsoDateTime;
  },
) {
  yield* validateVersion(input.expectedVersion, delivery.version);
  if (delivery.uiDeliveredAt !== null) {
    return { delivery, changed: false };
  }
  return {
    delivery: {
      ...delivery,
      uiDeliveredAt: input.deliveredAt,
      version: nextVersion(delivery.version),
    },
    changed: true,
  };
});

export const markDeliveryUserViewed = Effect.fn("ExodusWorkState.markUserViewed")(function* (
  delivery: WorkDeliveryProjection,
  input: {
    readonly expectedVersion?: EntityVersion | null;
    readonly viewedAt: IsoDateTime;
  },
) {
  yield* validateVersion(input.expectedVersion, delivery.version);
  if (delivery.userViewedAt !== null) {
    return { delivery, changed: false };
  }
  return {
    delivery: {
      ...delivery,
      userViewedAt: input.viewedAt,
      version: nextVersion(delivery.version),
    },
    changed: true,
  };
});

export const recordDeliveryParentRunObservation = Effect.fn(
  "ExodusWorkState.recordParentRunObservation",
)(function* (
  delivery: WorkDeliveryProjection,
  input: {
    readonly expectedVersion?: EntityVersion | null;
    readonly runId: RunId;
    readonly observedAt: IsoDateTime;
  },
) {
  if (typeof input.runId !== "string" || input.runId.trim().length === 0) {
    return yield* failState({ _tag: "configuration_unavailable" });
  }
  yield* validateVersion(input.expectedVersion, delivery.version);
  if (delivery.observedByRunId === input.runId) {
    return { delivery, changed: false };
  }
  if (delivery.observedByRunId !== null) {
    return yield* failState({ _tag: "target_invalidated" });
  }
  return {
    delivery: {
      ...delivery,
      observedByRunId: input.runId,
      observedAt: input.observedAt,
      version: nextVersion(delivery.version),
    },
    changed: true,
  };
});

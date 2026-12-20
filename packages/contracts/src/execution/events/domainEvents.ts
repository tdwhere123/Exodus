import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  CommandId,
  EventId,
  NodeId,
  NonNegativeInt,
  RunId,
  ThreadId,
} from "../../protocol/identity/baseSchemas.ts";
import {
  ProviderDriverKind,
  ProviderInstanceId,
} from "../../protocol/identity/providerInstance.ts";
import { ThreadPullRequestLink } from "../../workspace/source-control/pull-request/threadPullRequest.ts";
import { ExecutionRunBackgroundWorkCancelled, ExecutionSubagent } from "../records/delegation.ts";
import { ExecutionContextTransfer, ExecutionLastTitleRegeneration } from "../records/primitives.ts";
import {
  ExecutionContextHandoff,
  ExecutionNode,
  ExecutionProviderSession,
  ExecutionProviderSessionDetached,
  ExecutionProviderThread,
  ExecutionProviderTurn,
  ExecutionRun,
  ExecutionRunAttempt,
  ExecutionRunOutputSubmitted,
  ExecutionRuntimeRequest,
} from "../records/runs.ts";
import {
  ExecutionAppThread,
  ExecutionCheckpoint,
  ExecutionCheckpointRollbackRequest,
  ExecutionCheckpointScope,
  ExecutionConversationMessage,
  ExecutionQueuePause,
  ExecutionThreadVisit,
} from "../records/threads.ts";
import { ExecutionTurnItem, ExecutionTurnItemJson } from "../records/timeline.ts";

const ExecutionEventBase = Schema.Struct({
  id: EventId,
  threadId: ThreadId,
  runId: Schema.optional(RunId),
  nodeId: Schema.optional(NodeId),
  driver: Schema.optional(ProviderDriverKind),
  providerInstanceId: Schema.optional(ProviderInstanceId),
  occurredAt: Schema.DateTimeUtc,
});

const ExecutionThreadUpdateType = Schema.Literals([
  "thread.archived",
  "thread.unarchived",
  "thread.deleted",
  "thread.settled",
  "thread.unsettled",
  "thread.snoozed",
  "thread.unsnoozed",
  "thread.pinned",
  "thread.auto-settle-set",
  "thread.unpinned",
  "thread.pin-reordered",
  "thread.active-reordered",
  "thread.tags-updated",
  "thread.visited",
  "thread.marked-unread",
  "thread.metadata-updated",
  "thread.pull-request-synced",
  "thread.issue-synced",
  "thread.runtime-mode-updated",
  "thread.interaction-mode-updated",
  "thread.model-selection-updated",
  "thread.provider-switched",
]);

export const ExecutionDomainEvent = Schema.Union([
  Schema.Struct({
    ...ExecutionEventBase.fields,
    type: Schema.Literal("thread.created"),
    payload: ExecutionAppThread,
  }),
  Schema.Struct({
    ...ExecutionEventBase.fields,
    type: ExecutionThreadUpdateType,
    payload: ExecutionAppThread,
  }),
  Schema.Struct({
    ...ExecutionEventBase.fields,
    type: Schema.Literal("thread.pull-request-link-updated"),
    payload: ThreadPullRequestLink,
  }),
  Schema.Struct({
    ...ExecutionEventBase.fields,
    type: Schema.Literal("thread.visit-recorded"),
    payload: ExecutionThreadVisit,
  }),
  Schema.Struct({
    ...ExecutionEventBase.fields,
    type: Schema.Literal("thread.queue-pause-updated"),
    resumedRunIds: Schema.optionalKey(Schema.Array(RunId)),
    payload: ExecutionQueuePause,
  }),
  Schema.Struct({
    ...ExecutionEventBase.fields,
    type: Schema.Literal("run.created"),
    payload: ExecutionRun,
  }),
  Schema.Struct({
    ...ExecutionEventBase.fields,
    type: Schema.Literal("run.updated"),
    queuedRunStartTarget: Schema.optionalKey(Schema.Literal(true)),
    payload: ExecutionRun,
  }),
  Schema.Struct({
    ...ExecutionEventBase.fields,
    type: Schema.Literal("run.background-work-cancelled"),
    payload: ExecutionRunBackgroundWorkCancelled,
  }),
  Schema.Struct({
    ...ExecutionEventBase.fields,
    type: Schema.Literal("run.output-submitted"),
    payload: ExecutionRunOutputSubmitted,
  }),
  Schema.Struct({
    ...ExecutionEventBase.fields,
    type: Schema.Literal("run-attempt.created"),
    payload: ExecutionRunAttempt,
  }),
  Schema.Struct({
    ...ExecutionEventBase.fields,
    type: Schema.Literal("run-attempt.updated"),
    payload: ExecutionRunAttempt,
  }),
  Schema.Struct({
    ...ExecutionEventBase.fields,
    type: Schema.Literal("node.updated"),
    payload: ExecutionNode,
  }),
  Schema.Struct({
    ...ExecutionEventBase.fields,
    type: Schema.Literal("subagent.updated"),
    payload: ExecutionSubagent,
  }),
  Schema.Struct({
    ...ExecutionEventBase.fields,
    type: Schema.Literals(["provider-session.attached", "provider-session.updated"]),
    payload: ExecutionProviderSession,
  }),
  Schema.Struct({
    ...ExecutionEventBase.fields,
    type: Schema.Literal("provider-session.detached"),
    payload: ExecutionProviderSessionDetached,
  }),
  Schema.Struct({
    ...ExecutionEventBase.fields,
    type: Schema.Literal("provider-thread.updated"),
    payload: ExecutionProviderThread,
  }),
  Schema.Struct({
    ...ExecutionEventBase.fields,
    type: Schema.Literal("provider-turn.updated"),
    payload: ExecutionProviderTurn,
  }),
  Schema.Struct({
    ...ExecutionEventBase.fields,
    type: Schema.Literal("runtime-request.updated"),
    payload: ExecutionRuntimeRequest,
  }),
  Schema.Struct({
    ...ExecutionEventBase.fields,
    type: Schema.Literal("message.updated"),
    payload: ExecutionConversationMessage,
  }),
  Schema.Struct({
    ...ExecutionEventBase.fields,
    type: Schema.Literal("turn-item.updated"),
    payload: ExecutionTurnItem,
  }),
  Schema.Struct({
    ...ExecutionEventBase.fields,
    type: Schema.Literal("checkpoint-scope.created"),
    payload: ExecutionCheckpointScope,
  }),
  Schema.Struct({
    ...ExecutionEventBase.fields,
    type: Schema.Literal("checkpoint.captured"),
    payload: ExecutionCheckpoint,
  }),
  Schema.Struct({
    ...ExecutionEventBase.fields,
    type: Schema.Literal("checkpoint.rollback-requested"),
    payload: ExecutionCheckpointRollbackRequest,
  }),
  Schema.Struct({
    ...ExecutionEventBase.fields,
    type: Schema.Literal("context-handoff.updated"),
    payload: ExecutionContextHandoff,
  }),
  Schema.Struct({
    ...ExecutionEventBase.fields,
    type: Schema.Literal("context-transfer.created"),
    payload: ExecutionContextTransfer,
  }),
  Schema.Struct({
    ...ExecutionEventBase.fields,
    type: Schema.Literal("context-transfer.updated"),
    payload: ExecutionContextTransfer,
  }),
]);
export type ExecutionDomainEvent = typeof ExecutionDomainEvent.Type;

export const ExecutionStoredEvent = Schema.Struct({
  sequence: NonNegativeInt,
  commandId: Schema.NullOr(CommandId),
  event: ExecutionDomainEvent,
});
export type ExecutionStoredEvent = typeof ExecutionStoredEvent.Type;

export const knownDomainEventTypes: ReadonlySet<string> = new Set(
  ExecutionDomainEvent.members.flatMap((member) => {
    const type = member.fields.type;
    return "literals" in type ? type.literals : [type.literal];
  }),
);

export function isKnownExecutionEventType(type: string): boolean {
  return knownDomainEventTypes.has(type);
}

export const ExecutionAppThreadJson = ExecutionAppThread.mapFields((fields) => ({
  ...fields,
  createdAt: Schema.DateTimeUtcFromString,
  updatedAt: Schema.DateTimeUtcFromString,
  archivedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  settledAt: Schema.NullOr(Schema.DateTimeUtcFromString).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  unsettledAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtcFromString)),
  snoozedUntil: Schema.optional(Schema.NullOr(Schema.DateTimeUtcFromString)),
  snoozedAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtcFromString)),
  lastSnoozeWakeAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtcFromString)),
  pinnedAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtcFromString)),
  autoSettleDisabledAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtcFromString)),
  lastVisitedAt: Schema.NullOr(Schema.DateTimeUtcFromString).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  titleRegeneration: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        requestId: CommandId,
        startedAt: Schema.DateTimeUtcFromString,
      }),
    ),
  ),
  lastTitleRegeneration: Schema.optional(
    Schema.NullOr(
      ExecutionLastTitleRegeneration.mapFields((fields) => ({
        ...fields,
        completedAt: Schema.DateTimeUtcFromString,
      })),
    ),
  ),
  deletedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
}));
export type ExecutionAppThreadJson = typeof ExecutionAppThreadJson.Type;

export const ExecutionThreadVisitJson = Schema.Struct({
  lastVisitedAt: ExecutionAppThreadJson.fields.lastVisitedAt,
  opens: ExecutionAppThreadJson.fields.opens,
});

export const ExecutionRunJson = ExecutionRun.mapFields((fields) => ({
  ...fields,
  requestedAt: Schema.DateTimeUtcFromString,
  startedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  completedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  workStartedAt: Schema.optional(Schema.DateTimeUtcFromString),
}));
export type ExecutionRunJson = typeof ExecutionRunJson.Type;

export const ExecutionRunAttemptJson = ExecutionRunAttempt.mapFields((fields) => ({
  ...fields,
  startedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  completedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
}));
export type ExecutionRunAttemptJson = typeof ExecutionRunAttemptJson.Type;

export const ExecutionNodeJson = ExecutionNode.mapFields((fields) => ({
  ...fields,
  startedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  completedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
}));
export type ExecutionNodeJson = typeof ExecutionNodeJson.Type;

export const ExecutionSubagentJson = ExecutionSubagent.mapFields((fields) => ({
  ...fields,
  startedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  completedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  updatedAt: Schema.DateTimeUtcFromString,
}));
export type ExecutionSubagentJson = typeof ExecutionSubagentJson.Type;

export const ExecutionCheckpointScopeJson = ExecutionCheckpointScope.mapFields((fields) => ({
  ...fields,
  createdAt: Schema.DateTimeUtcFromString,
}));
export type ExecutionCheckpointScopeJson = typeof ExecutionCheckpointScopeJson.Type;

export const ExecutionProviderSessionJson = ExecutionProviderSession.mapFields((fields) => ({
  ...fields,
  createdAt: Schema.DateTimeUtcFromString,
  updatedAt: Schema.DateTimeUtcFromString,
}));
export type ExecutionProviderSessionJson = typeof ExecutionProviderSessionJson.Type;

export const ExecutionProviderSessionDetachedJson = ExecutionProviderSessionDetached.mapFields(
  (fields) => ({
    ...fields,
    detachedAt: Schema.DateTimeUtcFromString,
  }),
);
export type ExecutionProviderSessionDetachedJson = typeof ExecutionProviderSessionDetachedJson.Type;

export const ExecutionProviderThreadJson = ExecutionProviderThread.mapFields((fields) => ({
  ...fields,
  createdAt: Schema.DateTimeUtcFromString,
  updatedAt: Schema.DateTimeUtcFromString,
}));
export type ExecutionProviderThreadJson = typeof ExecutionProviderThreadJson.Type;

export const ExecutionContextHandoffJson = ExecutionContextHandoff.mapFields((fields) => ({
  ...fields,
  createdAt: Schema.DateTimeUtcFromString,
  updatedAt: Schema.DateTimeUtcFromString,
}));
export type ExecutionContextHandoffJson = typeof ExecutionContextHandoffJson.Type;

export const ExecutionContextTransferJson = ExecutionContextTransfer.mapFields((fields) => ({
  ...fields,
  createdAt: Schema.DateTimeUtcFromString,
  updatedAt: Schema.DateTimeUtcFromString,
  consumedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
}));
export type ExecutionContextTransferJson = typeof ExecutionContextTransferJson.Type;

export const ExecutionProviderTurnJson = ExecutionProviderTurn.mapFields((fields) => ({
  ...fields,
  startedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  completedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
}));
export type ExecutionProviderTurnJson = typeof ExecutionProviderTurnJson.Type;

export const ExecutionRuntimeRequestJson = ExecutionRuntimeRequest.mapFields((fields) => ({
  ...fields,
  createdAt: Schema.DateTimeUtcFromString,
  resolvedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
}));
export type ExecutionRuntimeRequestJson = typeof ExecutionRuntimeRequestJson.Type;

export const ExecutionConversationMessageJson = ExecutionConversationMessage.mapFields(
  (fields) => ({
    ...fields,
    createdAt: Schema.DateTimeUtcFromString,
    updatedAt: Schema.DateTimeUtcFromString,
  }),
);
export type ExecutionConversationMessageJson = typeof ExecutionConversationMessageJson.Type;

export const ExecutionCheckpointJson = ExecutionCheckpoint.mapFields((fields) => ({
  ...fields,
  capturedAt: Schema.DateTimeUtcFromString,
}));
export type ExecutionCheckpointJson = typeof ExecutionCheckpointJson.Type;

export const ExecutionCheckpointRollbackRequestJson = ExecutionCheckpointRollbackRequest.mapFields(
  (fields) => ({
    ...fields,
    requestedAt: Schema.DateTimeUtcFromString,
  }),
);

const ExecutionJsonEventBaseFields = {
  ...ExecutionEventBase.fields,
  occurredAt: Schema.DateTimeUtcFromString,
} as const;

export const ExecutionDomainEventJson = Schema.Union([
  Schema.Struct({
    ...ExecutionJsonEventBaseFields,
    type: Schema.Literal("thread.created"),
    payload: ExecutionAppThreadJson,
  }),
  Schema.Struct({
    ...ExecutionJsonEventBaseFields,
    type: ExecutionThreadUpdateType,
    payload: ExecutionAppThreadJson,
  }),
  Schema.Struct({
    ...ExecutionJsonEventBaseFields,
    type: Schema.Literal("thread.pull-request-link-updated"),
    payload: ThreadPullRequestLink,
  }),
  Schema.Struct({
    ...ExecutionJsonEventBaseFields,
    type: Schema.Literal("thread.visit-recorded"),
    payload: ExecutionThreadVisitJson,
  }),
  Schema.Struct({
    ...ExecutionJsonEventBaseFields,
    type: Schema.Literal("thread.queue-pause-updated"),
    resumedRunIds: Schema.optionalKey(Schema.Array(RunId)),
    payload: ExecutionQueuePause,
  }),
  Schema.Struct({
    ...ExecutionJsonEventBaseFields,
    type: Schema.Literal("run.created"),
    payload: ExecutionRunJson,
  }),
  Schema.Struct({
    ...ExecutionJsonEventBaseFields,
    type: Schema.Literal("run.updated"),
    queuedRunStartTarget: Schema.optionalKey(Schema.Literal(true)),
    payload: ExecutionRunJson,
  }),
  Schema.Struct({
    ...ExecutionJsonEventBaseFields,
    type: Schema.Literal("run.background-work-cancelled"),
    payload: ExecutionRunBackgroundWorkCancelled,
  }),
  Schema.Struct({
    ...ExecutionJsonEventBaseFields,
    type: Schema.Literal("run.output-submitted"),
    payload: ExecutionRunOutputSubmitted,
  }),
  Schema.Struct({
    ...ExecutionJsonEventBaseFields,
    type: Schema.Literal("run-attempt.created"),
    payload: ExecutionRunAttemptJson,
  }),
  Schema.Struct({
    ...ExecutionJsonEventBaseFields,
    type: Schema.Literal("run-attempt.updated"),
    payload: ExecutionRunAttemptJson,
  }),
  Schema.Struct({
    ...ExecutionJsonEventBaseFields,
    type: Schema.Literal("node.updated"),
    payload: ExecutionNodeJson,
  }),
  Schema.Struct({
    ...ExecutionJsonEventBaseFields,
    type: Schema.Literal("subagent.updated"),
    payload: ExecutionSubagentJson,
  }),
  Schema.Struct({
    ...ExecutionJsonEventBaseFields,
    type: Schema.Literals(["provider-session.attached", "provider-session.updated"]),
    payload: ExecutionProviderSessionJson,
  }),
  Schema.Struct({
    ...ExecutionJsonEventBaseFields,
    type: Schema.Literal("provider-session.detached"),
    payload: ExecutionProviderSessionDetachedJson,
  }),
  Schema.Struct({
    ...ExecutionJsonEventBaseFields,
    type: Schema.Literal("provider-thread.updated"),
    payload: ExecutionProviderThreadJson,
  }),
  Schema.Struct({
    ...ExecutionJsonEventBaseFields,
    type: Schema.Literal("provider-turn.updated"),
    payload: ExecutionProviderTurnJson,
  }),
  Schema.Struct({
    ...ExecutionJsonEventBaseFields,
    type: Schema.Literal("runtime-request.updated"),
    payload: ExecutionRuntimeRequestJson,
  }),
  Schema.Struct({
    ...ExecutionJsonEventBaseFields,
    type: Schema.Literal("message.updated"),
    payload: ExecutionConversationMessageJson,
  }),
  Schema.Struct({
    ...ExecutionJsonEventBaseFields,
    type: Schema.Literal("turn-item.updated"),
    payload: ExecutionTurnItemJson,
  }),
  Schema.Struct({
    ...ExecutionJsonEventBaseFields,
    type: Schema.Literal("checkpoint-scope.created"),
    payload: ExecutionCheckpointScopeJson,
  }),
  Schema.Struct({
    ...ExecutionJsonEventBaseFields,
    type: Schema.Literal("checkpoint.captured"),
    payload: ExecutionCheckpointJson,
  }),
  Schema.Struct({
    ...ExecutionJsonEventBaseFields,
    type: Schema.Literal("checkpoint.rollback-requested"),
    payload: ExecutionCheckpointRollbackRequestJson,
  }),
  Schema.Struct({
    ...ExecutionJsonEventBaseFields,
    type: Schema.Literal("context-handoff.updated"),
    payload: ExecutionContextHandoffJson,
  }),
  Schema.Struct({
    ...ExecutionJsonEventBaseFields,
    type: Schema.Literal("context-transfer.created"),
    payload: ExecutionContextTransferJson,
  }),
  Schema.Struct({
    ...ExecutionJsonEventBaseFields,
    type: Schema.Literal("context-transfer.updated"),
    payload: ExecutionContextTransferJson,
  }),
]);
export type ExecutionDomainEventJson = typeof ExecutionDomainEventJson.Type;

import type { CommandId, OrchestrationV2DomainEvent, RunId, ThreadId } from "@exodus/contracts";
import type { DomainEvent, ExecutionSnapshotId } from "@exodus/contracts/exodus";
import * as Context from "effect/Context";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

export interface CommandExecutionAssociation {
  readonly snapshotId: ExecutionSnapshotId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
}

interface TransactionParticipants {
  readonly onEventApplied: (
    sql: SqlClient.SqlClient,
    event: OrchestrationV2DomainEvent,
  ) => Effect.Effect<void, unknown>;
  readonly onCommandExecutionAssociate: (
    sql: SqlClient.SqlClient,
    execution: CommandExecutionAssociation,
  ) => Effect.Effect<boolean, unknown>;
  readonly onProjectPromoted: (
    sql: SqlClient.SqlClient,
    threadId: ThreadId,
    commandId: CommandId,
    acceptedAt: DateTime.Utc,
  ) => Effect.Effect<ReadonlyArray<DomainEvent>, unknown>;
}

export const EventSinkTransactionParticipants = Context.Reference<TransactionParticipants>(
  "@exodus/server/orchestration-v2/EventSinkTransactionParticipants",
  {
    defaultValue: () => ({
      onEventApplied: () => Effect.void,
      onCommandExecutionAssociate: () => Effect.succeed(true),
      onProjectPromoted: () => Effect.succeed([]),
    }),
  },
);

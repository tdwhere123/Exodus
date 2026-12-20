import type { EventSinkV2Error } from "./commandJournalErrors.ts";
import type { CommandId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  ExecutionSnapshotId,
  OrchestrationV2DomainEvent,
  OrchestrationV2StoredEvent,
} from "@exodus/contracts/execution";
import type * as DateTime from "effect/DateTime";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";
import type { PendingExecutionEffect, ExecutionOutboxShape } from "../outbox/EffectOutbox.ts";
import type { ThreadCommandReceipt } from "./CommandReceiptStore.ts";

// The journal adapter commits events, effects and their receipt on one connection.
// The kernel decides replay and advancement; the adapter owns atomic persistence.
export interface CommandJournal {
  readonly commitCommand: (input: {
    readonly resultProof?: ThreadCommandReceipt["resultProof"];
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
    readonly commandType: string;
    readonly acceptedAt: DateTime.Utc;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
    readonly effects: ReadonlyArray<PendingExecutionEffect>;
    readonly execution?: {
      readonly snapshotId: ExecutionSnapshotId;
      readonly runId: RunId;
      readonly threadId: ThreadId;
    };
    readonly cancelUnsettledEffects?: Omit<
      Parameters<ExecutionOutboxShape["cancelUnsettled"]>[0],
      "threadId"
    >;
    readonly updateDelegatedCompletionOnlyRunId?: RunId;
  }) => Effect.Effect<
    {
      readonly receipt: ThreadCommandReceipt;
      readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
      readonly committed: boolean;
      readonly cancelledEffectCount: number;
    },
    EventSinkV2Error
  >;
  readonly commitRejectedCommand: (input: {
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
    readonly commandType: string;
    readonly rejectedAt: DateTime.Utc;
    readonly error: string;
  }) => Effect.Effect<ThreadCommandReceipt, EventSinkV2Error>;
  readonly latestSequence: (input?: {
    readonly threadId?: ThreadId;
  }) => Effect.Effect<number, EventSinkV2Error>;
  readonly readByCommandId: (input: {
    readonly commandId: CommandId;
  }) => Stream.Stream<OrchestrationV2StoredEvent, EventSinkV2Error>;
}

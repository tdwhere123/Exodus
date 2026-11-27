import type { InternalFault } from "@exodus/contracts/protocol/command";
import type { MessageId, ThreadId } from "@exodus/contracts/protocol/identity";
import type { ExecutionSnapshot } from "@exodus/contracts/execution";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { SchemaError } from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";

import type { OrchestrationEventStoreError } from "../../../../platform/sqlite/Errors.ts";
import type { ContextReferenceMaterial } from "../../../context/contextMaterial.ts";
import type { EventSinkV2Error } from "../../commit/EventSink.ts";

export class TurnStartSettlementParticipant extends Context.Service<
  TurnStartSettlementParticipant,
  {
    readonly settleNativeFork: (
      threadId: ThreadId,
      strict: boolean,
    ) => <A, E>(
      write: Effect.Effect<A, E>,
    ) => Effect.Effect<
      A,
      E | EventSinkV2Error | SqlError | SchemaError | OrchestrationEventStoreError
    >;
  }
>()(
  "@exodus/server/execution/engine/execution/turn-start/turnStartParticipants/TurnStartSettlementParticipant",
) {}

export class TurnStartContextParticipant extends Context.Service<
  TurnStartContextParticipant,
  {
    readonly readTurnReferences: (input: {
      readonly snapshot: ExecutionSnapshot;
      readonly threadId: ThreadId;
      readonly userMessageId: MessageId;
    }) => Effect.Effect<ReadonlyArray<ContextReferenceMaterial>, InternalFault>;
  }
>()(
  "@exodus/server/execution/engine/execution/turn-start/turnStartParticipants/TurnStartContextParticipant",
) {}

export const mergeRoomRefs = (
  roomContext: TurnStartContextParticipant["Service"] | undefined,
  snapshot: ExecutionSnapshot | undefined,
  compact: boolean,
  turnInput: { readonly threadId: ThreadId; readonly message: { readonly messageId: MessageId } },
  existing: ReadonlyArray<ContextReferenceMaterial>,
) =>
  roomContext === undefined || snapshot === undefined || compact
    ? Effect.succeed(existing)
    : roomContext
        .readTurnReferences({
          snapshot,
          threadId: turnInput.threadId,
          userMessageId: turnInput.message.messageId,
        })
        .pipe(Effect.map((refs) => (refs.length === 0 ? existing : [...existing, ...refs])));

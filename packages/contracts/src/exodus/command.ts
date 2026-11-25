import * as Schema from "effect/Schema";

import { IsoDateTime, PositiveInt, TrimmedNonEmptyString } from "../identity/baseSchemas.ts";
import { BotId, ReceiptId, RequestId } from "./ids.ts";
import { PersonaDocumentTooLargeError, PersonaIntegrityError } from "./persona.ts";

export const CommandEnvelope = Schema.Struct({
  // This is the sole idempotency key. The host fingerprints the decoded command and payload.
  requestId: RequestId,
  // Null means the operation has no version precondition, as in creation.
  expectedVersion: Schema.NullOr(PositiveInt),
  command: TrimmedNonEmptyString,
  payload: Schema.Json,
});
export type CommandEnvelope = typeof CommandEnvelope.Type;

export const InternalFault = Schema.TaggedStruct("internal_fault", {});
export type InternalFault = typeof InternalFault.Type;

export const CommandError = Schema.Union([
  Schema.TaggedStruct("configuration_unavailable", {}),
  Schema.TaggedStruct("target_invalidated", {
    detail: Schema.optionalKey(
      Schema.TaggedStruct("room_coordinator_unavailable", {
        botId: BotId,
        reason: Schema.Literal("coordinator_not_active"),
      }),
    ),
  }),
  Schema.TaggedStruct("version_conflict", {
    expectedVersion: PositiveInt,
    actualVersion: PositiveInt,
  }),
  Schema.TaggedStruct("request_conflict", { requestId: RequestId }),
  Schema.TaggedStruct("permission_denied", {}),
  Schema.TaggedStruct("unknown_outcome", { requestId: RequestId }),
  PersonaDocumentTooLargeError,
  PersonaIntegrityError,
  InternalFault,
]);
export type CommandError = typeof CommandError.Type;

export const CommandOutcome = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("success"), value: Schema.Json }),
  Schema.Struct({ kind: Schema.Literal("error"), error: CommandError }),
]);
export type CommandOutcome = typeof CommandOutcome.Type;

export const CommandReceipt = Schema.Struct({
  requestId: RequestId,
  receiptId: ReceiptId,
  outcome: CommandOutcome,
  createdAt: IsoDateTime,
});
export type CommandReceipt = typeof CommandReceipt.Type;

import * as Schema from "effect/Schema";

import { IsoDateTime, PositiveInt, TrimmedNonEmptyString } from "../identity/baseSchemas.ts";
import { BotId, ReceiptId, RequestId } from "./ids.ts";
import { PersonaDocumentTooLargeError, PersonaIntegrityError } from "./persona.ts";
import {
  RichActionId,
  RichComponentId,
  RichViewId,
  RichViewInvalidActionReason,
  RichViewInvalidationReason,
  RichViewPermissionDenyReason,
} from "./rich-content/identifiers.ts";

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
  Schema.TaggedStruct("configuration_unavailable", {
    detail: Schema.optionalKey(
      Schema.TaggedStruct("rich_view_invalid_action", {
        viewId: RichViewId,
        componentId: RichComponentId,
        reason: RichViewInvalidActionReason,
      }),
    ),
  }),
  Schema.TaggedStruct("target_invalidated", {
    detail: Schema.optionalKey(
      Schema.Union([
        Schema.TaggedStruct("room_coordinator_unavailable", {
          botId: BotId,
          reason: Schema.Literal("coordinator_not_active"),
        }),
        Schema.TaggedStruct("rich_view_invalidated", {
          viewId: RichViewId,
          reason: RichViewInvalidationReason,
        }),
      ]),
    ),
  }),
  Schema.TaggedStruct("version_conflict", {
    expectedVersion: PositiveInt,
    actualVersion: PositiveInt,
  }),
  Schema.TaggedStruct("request_conflict", {
    requestId: RequestId,
    detail: Schema.optionalKey(
      Schema.TaggedStruct("rich_view_action_conflict", {
        actionId: RichActionId,
        viewId: RichViewId,
      }),
    ),
  }),
  Schema.TaggedStruct("permission_denied", {
    detail: Schema.optionalKey(
      Schema.TaggedStruct("rich_view_permission_denied", {
        viewId: RichViewId,
        reason: RichViewPermissionDenyReason,
      }),
    ),
  }),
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

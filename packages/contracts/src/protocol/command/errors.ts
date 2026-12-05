import * as Schema from "effect/Schema";

import { PositiveInt } from "../identity/baseSchemas.ts";
import { BotId, RequestId } from "../identity/ids.ts";
import { PersonaDocumentTooLargeError, PersonaIntegrityError } from "../../bot/persona/persona.ts";
import { ConversationReadCursorInvalidDetail } from "../../conversation/read-cursor/readCursor.ts";
import {
  RichActionId,
  RichComponentId,
  RichViewId,
  RichViewInvalidActionReason,
  RichViewInvalidationReason,
  RichViewPermissionDenyReason,
} from "../../content/rich/identifiers.ts";
import { InternalFault } from "./primitives.ts";

const ConfigurationUnavailable = Schema.TaggedStruct("configuration_unavailable", {
  message: Schema.optionalKey(Schema.String),
  detail: Schema.optionalKey(
    Schema.Union([
      Schema.TaggedStruct("rich_view_invalid_action", {
        viewId: RichViewId,
        componentId: RichComponentId,
        reason: RichViewInvalidActionReason,
      }),
      Schema.TaggedStruct("unsupported", { sourceKind: Schema.String }),
      Schema.TaggedStruct("model_readiness", {
        reason: Schema.Literals([
          "unconfigured",
          "provider_unavailable",
          "model_unavailable",
          "effort_unavailable",
        ]),
      }),
    ]),
  ),
});
export const TargetInvalidated = Schema.TaggedStruct("target_invalidated", {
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
      ConversationReadCursorInvalidDetail,
    ]),
  ),
});
export const VersionConflict = Schema.TaggedStruct("version_conflict", {
  expectedVersion: PositiveInt,
  actualVersion: PositiveInt,
});
const RequestConflict = Schema.TaggedStruct("request_conflict", {
  requestId: RequestId,
  detail: Schema.optionalKey(
    Schema.TaggedStruct("rich_view_action_conflict", {
      actionId: RichActionId,
      viewId: RichViewId,
    }),
  ),
});
export const PermissionDenied = Schema.TaggedStruct("permission_denied", {
  detail: Schema.optionalKey(
    Schema.TaggedStruct("rich_view_permission_denied", {
      viewId: RichViewId,
      reason: RichViewPermissionDenyReason,
    }),
  ),
});
export const UnknownOutcome = Schema.TaggedStruct("unknown_outcome", { requestId: RequestId });

const admissionErrors = [ConfigurationUnavailable, RequestConflict, InternalFault] as const;

const commandBusinessErrors = <const Errors extends ReadonlyArray<Schema.Top>>(...errors: Errors) =>
  Schema.Union([...admissionErrors, ...errors] as const);

export const commandPolicy = <const Errors extends ReadonlyArray<Schema.Top>>(...errors: Errors) =>
  ({
    requiresHumanPrincipal: false,
    businessError: commandBusinessErrors(...errors),
  }) as const;

export const humanCommandPolicy = <const Errors extends ReadonlyArray<Schema.Top>>(
  ...errors: Errors
) =>
  ({
    requiresHumanPrincipal: true,
    businessError: commandBusinessErrors(PermissionDenied, ...errors),
  }) as const;

export const CommandError = commandBusinessErrors(
  TargetInvalidated,
  VersionConflict,
  PermissionDenied,
  UnknownOutcome,
  PersonaDocumentTooLargeError,
  PersonaIntegrityError,
);
export type CommandError = typeof CommandError.Type;

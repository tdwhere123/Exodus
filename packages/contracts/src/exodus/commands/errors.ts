import * as Schema from "effect/Schema";

import { PositiveInt } from "../../identity/baseSchemas.ts";
import { BotId, RequestId } from "../ids.ts";
import { PersonaDocumentTooLargeError, PersonaIntegrityError } from "../persona.ts";
import {
  RichActionId,
  RichComponentId,
  RichViewId,
  RichViewInvalidActionReason,
  RichViewInvalidationReason,
  RichViewPermissionDenyReason,
} from "../rich-content/identifiers.ts";
import { InternalFault } from "./primitives.ts";

export const CommandError = Schema.Union([
  Schema.TaggedStruct("configuration_unavailable", {
    detail: Schema.optionalKey(
      Schema.Union([
        Schema.TaggedStruct("rich_view_invalid_action", {
          viewId: RichViewId,
          componentId: RichComponentId,
          reason: RichViewInvalidActionReason,
        }),
        Schema.TaggedStruct("unsupported", { sourceKind: Schema.String }),
      ]),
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

import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "../../protocol/identity/baseSchemas.ts";
import { AuthorizationDenyReason } from "../../access/authorization.ts";

export const RichViewActionCommand = "rich_view.action";
export type RichViewActionCommand = typeof RichViewActionCommand;

export const RichViewId = TrimmedNonEmptyString.check(Schema.isMaxLength(256)).pipe(
  Schema.brand("ExodusRichViewId"),
);
export type RichViewId = typeof RichViewId.Type;

export const RichActionId = TrimmedNonEmptyString.check(Schema.isMaxLength(256)).pipe(
  Schema.brand("ExodusRichActionId"),
);
export type RichActionId = typeof RichActionId.Type;

export const RichComponentId = TrimmedNonEmptyString.check(Schema.isMaxLength(128)).pipe(
  Schema.brand("ExodusRichComponentId"),
);
export type RichComponentId = typeof RichComponentId.Type;

export const RichViewInvalidationReason = Schema.Literals([
  "view_missing",
  "view_deleted",
  "view_invalidated",
  "author_bot_inactive",
  "author_bot_deleted",
  "room_membership_denied",
  "project_grant_revoked",
  "binding_invalidated",
  "conversation_unreachable",
]);
export type RichViewInvalidationReason = typeof RichViewInvalidationReason.Type;

export const RichViewPermissionDenyReason = Schema.Union([
  AuthorizationDenyReason,
  Schema.Literal("conversation_unreachable"),
  Schema.Literal("work_item_unavailable"),
]);
export type RichViewPermissionDenyReason = typeof RichViewPermissionDenyReason.Type;

export const RichViewInvalidActionReason = Schema.Literals([
  "component_not_found",
  "component_not_interactive",
  "invalid_selection",
  "invalid_form_values",
]);
export type RichViewInvalidActionReason = typeof RichViewInvalidActionReason.Type;

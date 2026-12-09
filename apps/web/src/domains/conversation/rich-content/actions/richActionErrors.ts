import type {
  RichViewActionError,
  RichViewInvalidActionReason,
  RichViewInvalidationReason,
  RichViewPermissionDenyReason,
} from "@exodus/contracts/content";
import type { CommandError } from "@exodus/contracts/protocol/command";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

export type RichActionErrorClass =
  | "invalidated_or_expired"
  | "unauthorized"
  | "version_conflict"
  | "duplicate";

export type RichActionErrorKind = RichActionErrorClass | "invalid_action" | "unexpected";

export type RichActionRecoveryHint =
  | "reload"
  | "permission_denied"
  | "already_applied"
  | "edit_and_retry"
  | "retry";

export interface ClassifiedRichActionError {
  readonly errorClass: RichActionErrorKind;
  readonly recoveryHint: RichActionRecoveryHint;
  readonly canRetryWithCurrentInput: boolean;
  readonly shouldReloadView: boolean;
  readonly preserveDraftInput: boolean;
  readonly title: string;
  readonly description: string;
  readonly guidance: string;
  readonly reasonCode?: string | undefined;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function unwrapCandidateError(error: unknown, depth = 0): unknown {
  if (depth > 4) return error;
  const record = asRecord(error);
  if (record === null) return error;
  if (typeof record._tag === "string") return record;
  if (typeof record.code === "string") return record;
  if ("error" in record && record.error !== undefined) {
    return unwrapCandidateError(record.error, depth + 1);
  }
  if ("cause" in record && record.cause !== undefined) {
    return unwrapCandidateError(record.cause, depth + 1);
  }
  return error;
}

function describeInvalidationReason(
  reason: RichViewInvalidationReason | string | undefined,
  resolve: MessageResolver,
): { readonly title: string; readonly description: string } {
  switch (reason) {
    case "author_bot_deleted":
      return {
        title: resolve(msg("Author Bot unavailable")),
        description: resolve(msg("The Bot that created this card has been deleted.")),
      };
    case "author_bot_inactive":
      return {
        title: resolve(msg("Author Bot is inactive")),
        description: resolve(msg("The Bot that created this card is currently inactive.")),
      };
    case "project_grant_revoked":
      return {
        title: resolve(msg("Project access revoked")),
        description: resolve(msg("Project permission for this card has been revoked.")),
      };
    case "room_membership_denied":
      return {
        title: resolve(msg("Room access changed")),
        description: resolve(msg("Membership required for this card is no longer active.")),
      };
    case "view_deleted":
      return {
        title: resolve(msg("Card removed")),
        description: resolve(msg("This interactive card was deleted.")),
      };
    case "binding_invalidated":
      return {
        title: resolve(msg("Session context changed")),
        description: resolve(msg("This card belonged to an earlier session binding.")),
      };
    case "conversation_unreachable":
      return {
        title: resolve(msg("Conversation unavailable")),
        description: resolve(msg("The conversation for this card is no longer reachable.")),
      };
    default:
      return {
        title: resolve(msg("This card has expired")),
        description: resolve(msg("This view is no longer active and cannot accept submissions.")),
      };
  }
}

function describePermissionReason(
  reason: RichViewPermissionDenyReason | string | undefined,
  resolve: MessageResolver,
): string {
  switch (reason) {
    case "project_grant_revoked":
    case "project_grant_missing":
      return resolve(msg("Project permission required for this action is missing or revoked."));
    case "room_membership_denied":
      return resolve(msg("Active Room membership is required to submit this action."));
    case "source_scope_denied":
      return resolve(
        msg("Access to a referenced source was denied or its revision is no longer valid."),
      );
    case "bot_not_active":
      return resolve(msg("The assigned Bot is not active to handle this action."));
    case "cross_conversation_denied":
    case "worker_scope_denied":
    case "fork_scope_denied":
      return resolve(msg("This action cannot be executed outside its authorized scope."));
    default:
      return resolve(msg("You do not have permission to perform this action."));
  }
}

function describeInvalidActionReason(
  reason: RichViewInvalidActionReason | string | undefined,
  resolve: MessageResolver,
): string {
  switch (reason) {
    case "invalid_selection":
      return resolve(msg("The selected options do not satisfy the required selection bounds."));
    case "invalid_form_values":
      return resolve(msg("One or more form values failed validation."));
    case "component_not_interactive":
      return resolve(msg("This component does not allow that action."));
    case "component_not_found":
      return resolve(msg("The target component could not be found in this view."));
    default:
      return resolve(msg("Check your inputs and try submitting again."));
  }
}

function classifyInvalidated(
  reason: RichViewInvalidationReason | string | undefined,
  resolve: MessageResolver,
): ClassifiedRichActionError {
  const copy = describeInvalidationReason(reason, resolve);
  return {
    errorClass: "invalidated_or_expired",
    recoveryHint: "reload",
    canRetryWithCurrentInput: false,
    shouldReloadView: true,
    preserveDraftInput: true,
    title: copy.title,
    description: copy.description,
    guidance: resolve(msg("Reload the conversation view to check for updated content.")),
    ...(reason !== undefined ? { reasonCode: reason } : {}),
  };
}

function classifyUnauthorized(
  reason: RichViewPermissionDenyReason | string | undefined,
  resolve: MessageResolver,
): ClassifiedRichActionError {
  return {
    errorClass: "unauthorized",
    recoveryHint: "permission_denied",
    canRetryWithCurrentInput: false,
    shouldReloadView: false,
    preserveDraftInput: true,
    title: resolve(msg("Permission denied")),
    description: describePermissionReason(reason, resolve),
    guidance: resolve(
      msg("Request or restore access permissions before submitting this card again."),
    ),
    ...(reason !== undefined ? { reasonCode: reason } : {}),
  };
}

function classifyVersionConflict(
  expectedVersion: number | undefined,
  actualVersion: number | undefined,
  resolve: MessageResolver,
): ClassifiedRichActionError {
  const description =
    expectedVersion !== undefined && actualVersion !== undefined
      ? resolve(
          msg(
            "This card changed on the server (latest version {expected}, submitted version {actual}).",
            { expected: expectedVersion, actual: actualVersion },
          ),
        )
      : resolve(msg("This card was updated after it opened, so your submission is out of date."));
  return {
    errorClass: "version_conflict",
    recoveryHint: "reload",
    canRetryWithCurrentInput: false,
    shouldReloadView: true,
    preserveDraftInput: true,
    title: resolve(msg("View version conflict")),
    description,
    guidance: resolve(
      msg("Reload the latest view before submitting again. Your current selections are preserved."),
    ),
    reasonCode: "version_conflict",
  };
}

function classifyDuplicate(
  payloadConflict: boolean,
  reasonCode: string,
  resolve: MessageResolver,
): ClassifiedRichActionError {
  if (payloadConflict) {
    return {
      errorClass: "duplicate",
      recoveryHint: "already_applied",
      canRetryWithCurrentInput: false,
      shouldReloadView: false,
      preserveDraftInput: true,
      title: resolve(msg("Duplicate action ID with different input")),
      description: resolve(
        msg("This action identifier was already recorded with different values."),
      ),
      guidance: resolve(msg("Reload the view before submitting a new response.")),
      reasonCode,
    };
  }
  return {
    errorClass: "duplicate",
    recoveryHint: "already_applied",
    canRetryWithCurrentInput: false,
    shouldReloadView: false,
    preserveDraftInput: true,
    title: resolve(msg("Action already applied")),
    description: resolve(
      msg("This response was already received and recorded, so it was not applied twice."),
    ),
    guidance: resolve(msg("No further submission is needed.")),
    reasonCode,
  };
}

export function classifyRichActionError(
  error: unknown,
  resolve: MessageResolver = m,
): ClassifiedRichActionError {
  const unwrapped = unwrapCandidateError(error);
  if (typeof unwrapped === "string") {
    switch (unwrapped) {
      case "invalidated_or_expired":
      case "invalidated":
      case "expired":
      case "view_invalidated":
      case "target_invalidated":
        return classifyInvalidated(undefined, resolve);
      case "unauthorized":
      case "permission_denied":
      case "forbidden":
        return classifyUnauthorized(undefined, resolve);
      case "version_conflict":
        return classifyVersionConflict(undefined, undefined, resolve);
      case "duplicate":
      case "duplicate_action":
      case "request_conflict":
        return classifyDuplicate(false, unwrapped, resolve);
      case "action_payload_conflict":
        return classifyDuplicate(true, unwrapped, resolve);
      default:
        break;
    }
  }

  const record = asRecord(unwrapped);
  const tag =
    typeof record?._tag === "string"
      ? record._tag
      : typeof record?.code === "string"
        ? record.code
        : undefined;

  if (tag !== undefined) {
    switch (tag as RichViewActionError["_tag"] | CommandError["_tag"] | RichActionErrorClass) {
      case "view_invalidated":
      case "invalidated_or_expired":
        return classifyInvalidated(
          typeof record?.reason === "string" ? record.reason : undefined,
          resolve,
        );
      case "target_invalidated": {
        const detail = asRecord(record?.detail);
        const reason = typeof detail?.reason === "string" ? detail.reason : undefined;
        return classifyInvalidated(reason, resolve);
      }
      case "permission_denied":
      case "unauthorized": {
        const detail = asRecord(record?.detail);
        const reason =
          typeof record?.reason === "string"
            ? record.reason
            : typeof detail?.reason === "string"
              ? detail.reason
              : undefined;
        return classifyUnauthorized(reason, resolve);
      }
      case "version_conflict":
        return classifyVersionConflict(
          typeof record?.expectedVersion === "number" ? record.expectedVersion : undefined,
          typeof record?.actualVersion === "number" ? record.actualVersion : undefined,
          resolve,
        );
      case "duplicate_action":
      case "duplicate":
        return classifyDuplicate(false, tag, resolve);
      case "action_payload_conflict":
        return classifyDuplicate(true, tag, resolve);
      case "request_conflict": {
        const detail = asRecord(record?.detail);
        const detailTag = typeof detail?._tag === "string" ? detail._tag : tag;
        return classifyDuplicate(false, detailTag, resolve);
      }
      case "invalid_action":
        return {
          errorClass: "invalid_action",
          recoveryHint: "edit_and_retry",
          canRetryWithCurrentInput: true,
          shouldReloadView: false,
          preserveDraftInput: true,
          title: resolve(msg("Submission rejected")),
          description: describeInvalidActionReason(
            typeof record?.reason === "string" ? record.reason : undefined,
            resolve,
          ),
          guidance: resolve(msg("Adjust your response and submit again.")),
          reasonCode: typeof record?.reason === "string" ? record.reason : tag,
        };
      case "configuration_unavailable": {
        const detail = asRecord(record?.detail);
        if (detail?._tag === "rich_view_invalid_action") {
          return {
            errorClass: "invalid_action",
            recoveryHint: "edit_and_retry",
            canRetryWithCurrentInput: true,
            shouldReloadView: false,
            preserveDraftInput: true,
            title: resolve(msg("Submission rejected")),
            description: describeInvalidActionReason(
              typeof detail.reason === "string" ? detail.reason : undefined,
              resolve,
            ),
            guidance: resolve(msg("Adjust your response and submit again.")),
            reasonCode: typeof detail.reason === "string" ? detail.reason : tag,
          };
        }
        break;
      }
      case "unknown_outcome":
        return {
          errorClass: "unexpected",
          recoveryHint: "retry",
          canRetryWithCurrentInput: true,
          shouldReloadView: false,
          preserveDraftInput: true,
          title: resolve(msg("Could not confirm this response was saved")),
          description: resolve(
            msg(
              "The server may have received it. Retry to check the same response without submitting it twice.",
            ),
          ),
          guidance: resolve(msg("Your input is kept here while you reconnect.")),
          reasonCode: tag,
        };
      default:
        break;
    }
  }

  return {
    errorClass: "unexpected",
    recoveryHint: "retry",
    canRetryWithCurrentInput: true,
    shouldReloadView: false,
    preserveDraftInput: true,
    title: resolve(msg("Could not submit response")),
    description:
      unwrapped instanceof Error && unwrapped.message.trim().length > 0
        ? unwrapped.message
        : resolve(msg("An unexpected error interrupted submission.")),
    guidance: resolve(msg("Your selections have been kept. Try submitting again.")),
  };
}

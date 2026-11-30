import { errorDisplayMessage } from "@exodus/client-runtime/host/diagnostics";
import type { AtomCommandResult } from "@exodus/client-runtime/transport/rpc";
import type {
  ForkBringBackConclusionResult,
  ForkCreateResult,
  ForkCreateSuccess,
  ForkMode,
  ForkProjection,
  ForkStatus,
  ForkUpdateModelOverrideResult,
} from "@exodus/contracts/conversation";
import type { CommandError, CommandReceipt } from "@exodus/contracts/protocol/command";
import type {
  BindingId,
  BotId,
  ConversationId,
  PiModelSelection,
  ProjectId,
  RequestId,
} from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";

export type ForkDispatchInput =
  | CommandReceipt
  | AtomCommandResult<CommandReceipt, unknown>
  | undefined;

export type ForkCreateClassificationInput =
  | ForkDispatchInput
  | ForkCreateResult
  | ForkProjection
  | Error
  | unknown;

export type ForkCutPointDisabledReason =
  | "streaming_in_progress"
  | "uncommitted_turn"
  | "binding_invalidated"
  | "bot_inactive"
  | "room_fork_not_supported"
  | "origin_fork_not_active"
  | "origin_unavailable"
  | "cross_project_requires_summary"
  | "project_grant_required";

export type ForkCreateFailureClassification =
  | {
      readonly kind: "native_fork_failed";
      readonly reasonCode:
        | "native_fork_failed"
        | "native_fork_unavailable"
        | "unclosed_cut_point"
        | "unprovable_session_boundary"
        | "missing_native_session"
        | "provider_mismatch"
        | "target_invalidated";
      readonly message: string;
      readonly detail: string | null;
      readonly canContinueWithSummary: true;
    }
  | {
      readonly kind: "cross_project_requires_summary";
      readonly originConversationId: ConversationId;
      readonly originBindingId: BindingId;
      readonly originProjectId: ProjectId | null;
      readonly targetProjectId: ProjectId | null;
      readonly message: string;
      readonly detail: string | null;
      readonly canContinueWithSummary: true;
    }
  | {
      readonly kind: "project_grant_required";
      readonly botId: BotId;
      readonly projectId: ProjectId;
      readonly message: string;
      readonly detail: string | null;
      readonly canContinueWithSummary: false;
    }
  | {
      readonly kind: "room_not_supported";
      readonly conversationId: ConversationId;
      readonly message: string;
      readonly detail: string | null;
      readonly canContinueWithSummary: false;
    }
  | {
      readonly kind: "unknown_outcome";
      readonly requestId: RequestId | null;
      readonly message: string;
      readonly detail: string | null;
      readonly canContinueWithSummary: false;
    }
  | {
      readonly kind: "error";
      readonly errorTag: string;
      readonly message: string;
      readonly detail: string | null;
      readonly canContinueWithSummary: boolean;
    };

export type ForkCreateOutcome =
  | { readonly kind: "created"; readonly result: ForkCreateSuccess }
  | ForkCreateFailureClassification;

export type ForkBringBackOutcome =
  | { readonly kind: "brought_back"; readonly result: ForkBringBackConclusionResult }
  | { readonly kind: "error"; readonly errorTag: string; readonly message: string };

export type ForkModelOverrideOutcome =
  | { readonly kind: "updated"; readonly result: ForkUpdateModelOverrideResult }
  | { readonly kind: "error"; readonly errorTag: string; readonly message: string };

const FORK_CUT_POINT_REASON_MESSAGES: Readonly<Record<ForkCutPointDisabledReason, string>> = {
  streaming_in_progress: msg("Wait for the active turn to finish before forking from here."),
  uncommitted_turn: msg("Only finalized turns with a completed run can be forked."),
  binding_invalidated: msg("This conversation binding is no longer valid."),
  bot_inactive: msg("This Bot is inactive and cannot open a Fork."),
  room_fork_not_supported: msg("Room conversations do not support forked branches."),
  origin_fork_not_active: msg("This Fork must be active before creating a nested branch."),
  origin_unavailable: msg("Origin conversation is unavailable."),
  cross_project_requires_summary: msg(
    "Cross-project forks cannot preserve a native session. Continue with summary instead.",
  ),
  project_grant_required: msg("Active project access approval is required for this project."),
};

const FORK_COMMAND_ERROR_MESSAGES: Readonly<Record<CommandError["_tag"], string>> = {
  version_conflict: msg("Fork state changed elsewhere. Refresh and try again."),
  target_invalidated: msg("Native fork target could not be proved or was invalidated."),
  permission_denied: msg("Permission denied for this Fork operation."),
  configuration_unavailable: msg("Fork runtime or model configuration is unavailable."),
  request_conflict: msg("A conflicting Fork request is already in flight."),
  unknown_outcome: msg("Fork request outcome is unknown. Check status before retrying."),
  PersonaDocumentTooLargeError: msg("Persona document exceeds the maximum allowed size."),
  PersonaIntegrityError: msg("Persona document failed integrity verification."),
  internal_fault: msg("Server reported an internal error."),
};

export function formatForkModelLabel(
  selection: PiModelSelection | null,
  fallbackLabel?: string,
): string {
  if (selection === null) return fallbackLabel ?? m(msg("No model configured"));
  return selection.effort ? `${selection.model} (${selection.effort})` : selection.model;
}

export function formatForkStatusLabel(status: ForkStatus): string {
  switch (status) {
    case "pending_native_fork":
      return m(msg("Ready to start"));
    case "active":
      return m(msg("Active"));
    case "failed":
      return m(msg("Failed"));
    case "archived":
      return m(msg("Archived"));
  }
}

export function formatForkModeLabel(mode: ForkMode): string {
  return mode === "native_fork" ? m(msg("Native branch")) : m(msg("Summary continuation"));
}

export function formatForkDisabledReason(reason: ForkCutPointDisabledReason): string {
  return m(FORK_CUT_POINT_REASON_MESSAGES[reason]);
}

const isCommandReceipt = (value: unknown): value is CommandReceipt =>
  typeof value === "object" &&
  value !== null &&
  "receiptId" in value &&
  "command" in value &&
  "outcome" in value;

const isAtomResult = (value: unknown): value is AtomCommandResult<CommandReceipt, unknown> =>
  typeof value === "object" &&
  value !== null &&
  "_tag" in value &&
  (value._tag === "Success" || value._tag === "Failure");

const isForkProjection = (value: unknown): value is ForkProjection =>
  typeof value === "object" &&
  value !== null &&
  "forkConversationId" in value &&
  "status" in value &&
  "mode" in value;

const isForkCreateResult = (value: unknown): value is ForkCreateResult =>
  typeof value === "object" &&
  value !== null &&
  "kind" in value &&
  (value.kind === "created" ||
    value.kind === "room_fork_not_supported" ||
    value.kind === "cross_project_requires_summary_continuation" ||
    value.kind === "project_grant_required");

function classifyNativeReasonDetail(reason: string): {
  readonly reasonCode: Extract<
    ForkCreateFailureClassification,
    { readonly kind: "native_fork_failed" }
  >["reasonCode"];
  readonly message: string;
} {
  switch (reason) {
    case "unclosed_cut_point":
      return {
        reasonCode: "unclosed_cut_point",
        message: m(msg("Cut point is not closed yet, so a native Fork cannot start.")),
      };
    case "unprovable_session_boundary":
      return {
        reasonCode: "unprovable_session_boundary",
        message: m(msg("Native session boundary could not be proved for this cut point.")),
      };
    case "missing_native_session":
      return {
        reasonCode: "missing_native_session",
        message: m(msg("The source native session file is missing or unavailable.")),
      };
    case "provider_mismatch":
      return {
        reasonCode: "provider_mismatch",
        message: m(msg("Provider mismatch prevented a native Fork.")),
      };
    case "native_fork_unavailable":
      return {
        reasonCode: "native_fork_unavailable",
        message: m(msg("Native Fork is unavailable for this session.")),
      };
    default:
      return {
        reasonCode: "native_fork_failed",
        message: m(msg("Native Fork failed while preparing the branch session.")),
      };
  }
}

function classifyCreateResultValue(value: ForkCreateResult): ForkCreateOutcome {
  switch (value.kind) {
    case "created":
      if (value.fork.status === "failed") {
        return {
          kind: "native_fork_failed",
          reasonCode: "native_fork_failed",
          message: m(msg("Native Fork failed during branch initialization.")),
          detail: value.fork.failureReason,
          canContinueWithSummary: true,
        };
      }
      return { kind: "created", result: value };
    case "cross_project_requires_summary_continuation":
      return {
        kind: "cross_project_requires_summary",
        originConversationId: value.originConversationId,
        originBindingId: value.originBindingId,
        originProjectId: value.originProjectId,
        targetProjectId: value.targetProjectId,
        message: formatForkDisabledReason("cross_project_requires_summary"),
        detail: value.message,
        canContinueWithSummary: true,
      };
    case "project_grant_required":
      return {
        kind: "project_grant_required",
        botId: value.botId,
        projectId: value.projectId,
        message: formatForkDisabledReason("project_grant_required"),
        detail: value.message,
        canContinueWithSummary: false,
      };
    case "room_fork_not_supported":
      return {
        kind: "room_not_supported",
        conversationId: value.conversationId,
        message: formatForkDisabledReason("room_fork_not_supported"),
        detail: value.message,
        canContinueWithSummary: false,
      };
  }
}

function classifyCommandErrorForCreate(error: CommandError): ForkCreateFailureClassification {
  if (error._tag === "unknown_outcome") {
    return {
      kind: "unknown_outcome",
      requestId: error.requestId,
      message: m(FORK_COMMAND_ERROR_MESSAGES.unknown_outcome),
      detail: null,
      canContinueWithSummary: false,
    };
  }
  if (error._tag === "target_invalidated") {
    return {
      kind: "native_fork_failed",
      reasonCode: "target_invalidated",
      message: m(FORK_COMMAND_ERROR_MESSAGES.target_invalidated),
      detail: null,
      canContinueWithSummary: true,
    };
  }
  if (error._tag === "configuration_unavailable") {
    return {
      kind: "error",
      errorTag: error._tag,
      message: m(FORK_COMMAND_ERROR_MESSAGES.configuration_unavailable),
      detail: null,
      canContinueWithSummary: true,
    };
  }
  return {
    kind: "error",
    errorTag: error._tag,
    message: m(FORK_COMMAND_ERROR_MESSAGES[error._tag]),
    detail: null,
    canContinueWithSummary: false,
  };
}

export function classifyForkCreateOutcome(raw: ForkCreateClassificationInput): ForkCreateOutcome {
  if (raw === undefined) {
    return {
      kind: "error",
      errorTag: "no_receipt",
      message: m(msg("No confirmation receipt was received for this Fork.")),
      detail: null,
      canContinueWithSummary: true,
    };
  }
  if (isForkProjection(raw)) {
    if (raw.status === "failed") {
      const classified = classifyNativeReasonDetail(raw.failureReason ?? "native_fork_failed");
      return {
        kind: "native_fork_failed",
        reasonCode: classified.reasonCode,
        message: classified.message,
        detail: raw.failureReason,
        canContinueWithSummary: true,
      };
    }
    return {
      kind: "error",
      errorTag: "fork_not_failed",
      message: m(msg("Fork is not in a failed state.")),
      detail: null,
      canContinueWithSummary: false,
    };
  }
  if (isForkCreateResult(raw)) {
    return classifyCreateResultValue(raw);
  }
  if (isCommandReceipt(raw)) {
    if (raw.outcome.kind === "error") {
      return classifyCommandErrorForCreate(raw.outcome.error);
    }
    if (isForkCreateResult(raw.outcome.value)) {
      return classifyCreateResultValue(raw.outcome.value);
    }
    return {
      kind: "error",
      errorTag: "unexpected_receipt",
      message: m(msg("Received an unexpected Fork response. Try again.")),
      detail: null,
      canContinueWithSummary: false,
    };
  }
  if (isAtomResult(raw)) {
    if (raw._tag === "Success") return classifyForkCreateOutcome(raw.value);
    return classifyForkCreateOutcome(Cause.squash(raw.cause));
  }

  if (
    typeof raw === "object" &&
    raw !== null &&
    "reason" in raw &&
    typeof raw.reason === "string"
  ) {
    const detail =
      "detail" in raw && typeof raw.detail === "string" ? raw.detail : errorDisplayMessage(raw, m);
    if (raw.reason === "cross_project_requires_summary_continuation") {
      return {
        kind: "native_fork_failed",
        reasonCode: "native_fork_unavailable",
        message: formatForkDisabledReason("cross_project_requires_summary"),
        detail,
        canContinueWithSummary: true,
      };
    }
    if (
      raw.reason === "native_fork_failed" ||
      raw.reason === "native_fork_unavailable" ||
      raw.reason === "unclosed_cut_point" ||
      raw.reason === "unprovable_session_boundary" ||
      raw.reason === "missing_native_session" ||
      raw.reason === "provider_mismatch"
    ) {
      const classified = classifyNativeReasonDetail(raw.reason);
      return {
        kind: "native_fork_failed",
        reasonCode: classified.reasonCode,
        message: classified.message,
        detail,
        canContinueWithSummary: true,
      };
    }
    if (
      "commandError" in raw &&
      typeof raw.commandError === "object" &&
      raw.commandError !== null &&
      "_tag" in raw.commandError
    ) {
      return classifyCommandErrorForCreate(raw.commandError as CommandError);
    }
  }

  if (
    typeof raw === "object" &&
    raw !== null &&
    "_tag" in raw &&
    typeof raw._tag === "string" &&
    raw._tag in FORK_COMMAND_ERROR_MESSAGES
  ) {
    return classifyCommandErrorForCreate(raw as CommandError);
  }

  const translated = errorDisplayMessage(raw, m);
  return {
    kind: "error",
    errorTag: "transport_error",
    message: translated ?? m(msg("Fork creation failed. Try again or continue with summary.")),
    detail: translated,
    canContinueWithSummary: true,
  };
}

export function classifyForkCreateFailure(
  raw: ForkCreateClassificationInput,
): ForkCreateFailureClassification | null {
  const outcome = classifyForkCreateOutcome(raw);
  return outcome.kind === "created" ? null : outcome;
}

function classifyGenericReceiptError(
  raw: ForkDispatchInput,
  fallbackMessage: string,
): {
  readonly errorTag: string;
  readonly message: string;
} {
  if (raw === undefined) {
    return {
      errorTag: "no_receipt",
      message: m(msg("No confirmation receipt was received.")),
    };
  }
  if (isCommandReceipt(raw) && raw.outcome.kind === "error") {
    return {
      errorTag: raw.outcome.error._tag,
      message: m(FORK_COMMAND_ERROR_MESSAGES[raw.outcome.error._tag]),
    };
  }
  if (isAtomResult(raw) && raw._tag === "Failure") {
    const squashed = Cause.squash(raw.cause);
    const errorTag =
      typeof squashed === "object" && squashed !== null && "_tag" in squashed
        ? String(squashed._tag)
        : "transport_error";
    return {
      errorTag,
      message: errorDisplayMessage(squashed, m) ?? fallbackMessage,
    };
  }
  return { errorTag: "unexpected_receipt", message: fallbackMessage };
}

export function classifyForkBringBackDispatchResult(raw: ForkDispatchInput): ForkBringBackOutcome {
  if (isAtomResult(raw) && raw._tag === "Success") {
    return classifyForkBringBackDispatchResult(raw.value);
  }
  if (isCommandReceipt(raw) && raw.outcome.kind === "success") {
    const value = raw.outcome.value as Partial<ForkBringBackConclusionResult> | undefined;
    if (value?.kind === "brought_back" && value.zeroWake === true && value.record !== undefined) {
      return { kind: "brought_back", result: value as ForkBringBackConclusionResult };
    }
  }
  return {
    kind: "error",
    ...classifyGenericReceiptError(raw, m(msg("Could not bring back conclusion. Try again."))),
  };
}

export function classifyForkModelOverrideDispatchResult(
  raw: ForkDispatchInput,
): ForkModelOverrideOutcome {
  if (isAtomResult(raw) && raw._tag === "Success") {
    return classifyForkModelOverrideDispatchResult(raw.value);
  }
  if (isCommandReceipt(raw) && raw.outcome.kind === "success") {
    const value = raw.outcome.value as Partial<ForkUpdateModelOverrideResult> | undefined;
    if (value?.kind === "updated" && value.fork !== undefined) {
      return { kind: "updated", result: value as ForkUpdateModelOverrideResult };
    }
  }
  return {
    kind: "error",
    ...classifyGenericReceiptError(raw, m(msg("Could not update Fork model override."))),
  };
}

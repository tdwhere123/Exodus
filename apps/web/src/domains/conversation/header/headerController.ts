import { selectPendingProjectGrantRequestForMainSwitch } from "@exodus/client-runtime/access";
import { selectBotById } from "@exodus/client-runtime/bot";
import {
  formatRestartSummaryConfirmationPreview,
  makeSegmentConfirmRestartSummaryEnvelope,
  makeSegmentOpenNewEnvelope,
  makeSegmentRestartEnvelope,
  makeSegmentRestoreEnvelope,
  makeSegmentSwitchProjectEnvelope,
  selectCurrentSegmentBindingForBot,
  selectMainConversationForBot,
  selectMainPointerForBot,
  selectProjectSwitchTargetState,
  selectRestorableSegmentsForBot,
  type CurrentSegmentBindingView,
  type RestartSummaryConfirmationView,
} from "@exodus/client-runtime/conversation";
import { errorDisplayMessage } from "@exodus/client-runtime/host/diagnostics";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type {
  CompactionId,
  RestartSummaryConfirmationCardL1,
  SegmentRestartMode,
} from "@exodus/contracts/conversation";
import type {
  CommandEnvelope,
  CommandError,
  CommandReceipt,
} from "@exodus/contracts/protocol/command";
import {
  RequestId,
  type BindingId,
  type BotId,
  type ConversationId,
  type EntityVersion,
  type ProjectId,
} from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import { isMacPlatform } from "@exodus/shared/keybindings";
import * as Cause from "effect/Cause";
import { msg } from "gt-react";

import { randomUUID } from "~/host/identity/clientIds";
import { m } from "~/i18n/messages";

import type {
  ConversationHeaderProjection,
  HeaderCurrentProject,
  HeaderProjectLike,
  HeaderProjectOption,
  HeaderRestorableSegment,
  ProjectGrantRequiredOutcome,
  SegmentActionUnavailableOutcome,
  SegmentCommandTag,
  SegmentDispatchInput,
  SegmentDispatchOutcome,
  SegmentPlanResult,
  SegmentReceiptValue,
} from "./headerTypes";

const SEGMENT_ERROR_MESSAGES: Readonly<Record<CommandError["_tag"], string>> = {
  version_conflict: msg("Conversation segment changed elsewhere. Refresh and try again."),
  target_invalidated: msg("This conversation segment is no longer valid."),
  permission_denied: msg("Permission denied for this segment operation."),
  configuration_unavailable: msg("Project or segment configuration is unavailable."),
  request_conflict: msg("A conflicting segment request is already in flight."),
  unknown_outcome: msg("Outcome is unknown. Check segment status before retrying."),
  PersonaDocumentTooLargeError: msg("Persona document exceeds the maximum allowed size."),
  PersonaIntegrityError: msg("Persona document failed integrity verification."),
  internal_fault: msg("Server reported an internal error."),
};

const makeReqId = (requestId?: string): RequestId => RequestId.make(requestId ?? randomUUID());

export function getHeaderSearchShortcut(platform?: string): string {
  const resolved = platform ?? (typeof navigator !== "undefined" ? navigator.platform : "");
  return isMacPlatform(resolved) ? "⌘F" : "Ctrl+F";
}

export function projectConversationHeaderState(input: {
  readonly domainState: DomainProjectionState;
  readonly botId: BotId;
  readonly projects?: ReadonlyArray<HeaderProjectLike> | undefined;
}): ConversationHeaderProjection {
  const projects = input.projects ?? [];
  const scratchIds = new Set(projects.filter((p) => p.isScratch === true).map((p) => p.id));
  const visibleProjects = projects.filter((p) => p.isScratch !== true);
  const projectById = new Map(visibleProjects.map((p) => [p.id, p]));

  const bot = selectBotById(input.domainState, input.botId) ?? null;
  const mainConversation = selectMainConversationForBot(input.domainState, input.botId);
  const currentSegment = selectCurrentSegmentBindingForBot(input.domainState, input.botId);
  const conversationId =
    currentSegment?.conversation.conversationId ?? mainConversation?.conversationId ?? null;
  const expectedVersion = currentSegment?.currentBinding.version ?? null;

  const rawProjectId = currentSegment?.binding.projectId ?? null;
  const currentProjectId =
    rawProjectId !== null && scratchIds.has(rawProjectId) ? null : rawProjectId;
  const matchedCurrent = currentProjectId === null ? undefined : projectById.get(currentProjectId);
  const currentProject: HeaderCurrentProject | null =
    currentProjectId === null
      ? null
      : {
          id: currentProjectId,
          title: matchedCurrent?.title ?? String(currentProjectId),
          workspaceRoot: matchedCurrent?.workspaceRoot ?? null,
        };

  const projectOptions = visibleProjects
    .filter((project) => project.archivedAt == null || project.id === currentProjectId)
    .map((project): HeaderProjectOption => {
      const targetState = selectProjectSwitchTargetState(
        input.domainState,
        input.botId,
        project.id,
      );
      return {
        projectId: project.id,
        title: project.title,
        workspaceRoot: project.workspaceRoot ?? null,
        isCurrent: project.id === currentProjectId,
        hasGrant: !targetState.requiresGrantPrompt,
        requiresGrantPrompt: targetState.requiresGrantPrompt,
        grant: targetState.grant,
        pendingGrantRequest: selectPendingProjectGrantRequestForMainSwitch(
          input.domainState,
          input.botId,
          project.id,
          conversationId ?? undefined,
        ),
        existingValidBindingId: targetState.existingValidBinding?.bindingId ?? null,
      };
    })
    .toSorted(
      (left, right) =>
        Number(right.hasGrant) - Number(left.hasGrant) ||
        left.title.localeCompare(right.title) ||
        left.projectId.localeCompare(right.projectId),
    );

  const restorableSegments = selectRestorableSegmentsForBot(input.domainState, input.botId)
    .map((binding): HeaderRestorableSegment => {
      const projectId =
        binding.projectId !== null && scratchIds.has(binding.projectId) ? null : binding.projectId;
      const targetState = selectProjectSwitchTargetState(input.domainState, input.botId, projectId);
      return {
        bindingId: binding.bindingId,
        generation: binding.generation,
        projectId,
        projectTitle:
          projectId === null ? null : (projectById.get(projectId)?.title ?? String(projectId)),
        createdAt: binding.createdAt,
        updatedAt: binding.updatedAt,
        requiresGrantPrompt: targetState.requiresGrantPrompt,
        pendingGrantRequest:
          projectId === null
            ? null
            : selectPendingProjectGrantRequestForMainSwitch(
                input.domainState,
                input.botId,
                projectId,
                conversationId ?? undefined,
              ),
      };
    })
    .toSorted((left, right) => right.generation - left.generation);

  const canManageSegments = bot !== null && bot.lifecycle === "active" && conversationId !== null;
  return {
    bot,
    botId: input.botId,
    conversationId,
    currentSegment,
    expectedVersion,
    currentProjectId,
    currentProject,
    projectOptions,
    restorableSegments,
    canManageSegments,
    canRestart:
      canManageSegments && currentSegment !== null && currentSegment.binding.status === "valid",
    isProjectless: currentProject === null,
  };
}

function resolveSegmentTargetGate<K extends SegmentCommandTag>(input: {
  readonly domainState: DomainProjectionState;
  readonly botId: BotId;
  readonly projectId: ProjectId | null;
  readonly conversationIdFallback?: ConversationId | undefined;
  readonly currentSegment: CurrentSegmentBindingView | null;
  readonly buildEnvelope: (expectedVersion: EntityVersion | null) => CommandEnvelope<K>;
}): SegmentPlanResult<K> {
  const bot = selectBotById(input.domainState, input.botId);
  if (bot !== undefined && bot.lifecycle !== "active") {
    return { kind: "unavailable", reason: "bot_inactive" };
  }
  const conversationId =
    input.currentSegment?.conversation.conversationId ??
    selectMainConversationForBot(input.domainState, input.botId)?.conversationId ??
    input.conversationIdFallback ??
    null;
  if (!input.currentSegment && selectMainPointerForBot(input.domainState, input.botId)) {
    return { kind: "unavailable", reason: "source_segment_changed" };
  }
  const targetState = selectProjectSwitchTargetState(
    input.domainState,
    input.botId,
    input.projectId,
  );
  if (targetState.requiresGrantPrompt && input.projectId !== null) {
    return {
      kind: "grantRequired",
      botId: input.botId,
      projectId: input.projectId,
      conversationId,
      currentBindingId: input.currentSegment?.binding.bindingId ?? null,
      pointerVersion: input.currentSegment?.currentBinding.version ?? null,
      pendingRequest: selectPendingProjectGrantRequestForMainSwitch(
        input.domainState,
        input.botId,
        input.projectId,
        conversationId ?? undefined,
      ),
    };
  }
  if (!targetState.eligible) {
    return { kind: "unavailable", reason: "no_main_conversation" };
  }
  const expectedVersion = input.currentSegment?.currentBinding.version ?? null;
  return {
    kind: "envelope",
    expectedVersion,
    targetState,
    envelope: input.buildEnvelope(expectedVersion),
  };
}

export function buildSwitchProjectPlan(input: {
  readonly domainState: DomainProjectionState;
  readonly botId: BotId;
  readonly projectId: ProjectId | null;
  readonly matterId?: string | null;
  readonly createNew?: boolean | undefined;
  readonly requestId?: string | undefined;
}): SegmentPlanResult<"segment.switchProject"> {
  const currentSegment = selectCurrentSegmentBindingForBot(input.domainState, input.botId);
  return resolveSegmentTargetGate({
    domainState: input.domainState,
    botId: input.botId,
    projectId: input.projectId,
    currentSegment,
    buildEnvelope: (expectedVersion) =>
      makeSegmentSwitchProjectEnvelope({
        ...(input.matterId === undefined ? {} : { matterId: input.matterId }),
        requestId: makeReqId(input.requestId),
        botId: input.botId,
        projectId: input.projectId,
        ...(input.createNew === undefined ? {} : { createNew: input.createNew }),
        expectedVersion,
      }),
  });
}

export function buildOpenNewSegmentPlan(input: {
  readonly domainState: DomainProjectionState;
  readonly botId: BotId;
  readonly projectId?: ProjectId | null | undefined;
  readonly requestId?: string | undefined;
}): SegmentPlanResult<"segment.openNew"> {
  const currentSegment = selectCurrentSegmentBindingForBot(input.domainState, input.botId);
  const projectId =
    input.projectId !== undefined ? input.projectId : (currentSegment?.binding.projectId ?? null);
  return resolveSegmentTargetGate({
    domainState: input.domainState,
    botId: input.botId,
    projectId,
    currentSegment,
    buildEnvelope: (expectedVersion) =>
      makeSegmentOpenNewEnvelope({
        requestId: makeReqId(input.requestId),
        botId: input.botId,
        projectId,
        expectedVersion,
      }),
  });
}

export function buildRestoreSegmentPlan(input: {
  readonly domainState: DomainProjectionState;
  readonly botId: BotId;
  readonly bindingId: BindingId;
  readonly requestId?: string | undefined;
}): SegmentPlanResult<"segment.restore"> {
  const restorable = selectRestorableSegmentsForBot(input.domainState, input.botId).find(
    (binding) => binding.bindingId === input.bindingId,
  );
  if (restorable === undefined) {
    return { kind: "unavailable", reason: "segment_not_restorable" };
  }
  const currentSegment = selectCurrentSegmentBindingForBot(input.domainState, input.botId);
  return resolveSegmentTargetGate({
    domainState: input.domainState,
    botId: input.botId,
    projectId: restorable.projectId,
    conversationIdFallback: restorable.conversationId ?? undefined,
    currentSegment,
    buildEnvelope: (expectedVersion) =>
      makeSegmentRestoreEnvelope({
        requestId: makeReqId(input.requestId),
        botId: input.botId,
        bindingId: input.bindingId,
        expectedVersion,
      }),
  });
}

export function buildRestartSegmentPlan(input: {
  readonly domainState: DomainProjectionState;
  readonly botId: BotId;
  readonly mode?: SegmentRestartMode | undefined;
  readonly requestId?: string | undefined;
}): SegmentPlanResult<"segment.restart"> {
  const currentSegment = selectCurrentSegmentBindingForBot(input.domainState, input.botId);
  if (currentSegment === null || currentSegment.binding.status !== "valid") {
    return { kind: "unavailable", reason: "no_valid_segment" };
  }
  return resolveSegmentTargetGate({
    domainState: input.domainState,
    botId: input.botId,
    projectId: currentSegment.binding.projectId,
    currentSegment,
    buildEnvelope: (expectedVersion) =>
      makeSegmentRestartEnvelope({
        requestId: makeReqId(input.requestId),
        botId: input.botId,
        ...(input.mode === undefined ? {} : { mode: input.mode }),
        expectedVersion,
      }),
  });
}

export function buildConfirmRestartSummaryPlan(input: {
  readonly domainState: DomainProjectionState;
  readonly botId: BotId;
  readonly sourceBindingId: BindingId;
  readonly compactionId: CompactionId | null;
  readonly includeRecentHistory: boolean;
  readonly explicitSources?: ReadonlyArray<SourceRevisionRef> | undefined;
  readonly requestId?: string | undefined;
}): SegmentPlanResult<"segment.confirmRestartSummary"> {
  const currentSegment = selectCurrentSegmentBindingForBot(input.domainState, input.botId);
  if (
    currentSegment === null ||
    currentSegment.binding.status !== "valid" ||
    currentSegment.binding.bindingId !== input.sourceBindingId
  ) {
    return { kind: "unavailable", reason: "source_segment_changed" };
  }
  return resolveSegmentTargetGate({
    domainState: input.domainState,
    botId: input.botId,
    projectId: currentSegment.binding.projectId,
    currentSegment,
    buildEnvelope: (expectedVersion) =>
      makeSegmentConfirmRestartSummaryEnvelope({
        requestId: makeReqId(input.requestId),
        botId: input.botId,
        sourceBindingId: input.sourceBindingId,
        compactionId: input.compactionId,
        includeRecentHistory: input.includeRecentHistory,
        ...(input.explicitSources === undefined ? {} : { explicitSources: input.explicitSources }),
        expectedVersion,
      }),
  });
}

export function previewRestartSummaryCard(
  card: RestartSummaryConfirmationCardL1,
): RestartSummaryConfirmationView {
  return formatRestartSummaryConfirmationPreview(card);
}

export function formatSegmentCommandError(error: CommandError): string {
  return m(SEGMENT_ERROR_MESSAGES[error._tag]);
}

export function formatSegmentUnavailableReason(
  reason: SegmentActionUnavailableOutcome["reason"],
): string {
  switch (reason) {
    case "bot_inactive":
      return m(msg("This Bot is not active."));
    case "no_main_conversation":
      return m(msg("Main conversation is unavailable."));
    case "no_valid_segment":
      return m(msg("No active valid segment to restart."));
    case "segment_not_restorable":
      return m(msg("The selected segment is no longer available to restore."));
    case "source_segment_changed":
      return m(msg("The active segment changed before restart was confirmed."));
  }
}

export function toHeaderGrantBlocker(
  outcome: Extract<SegmentDispatchOutcome, { kind: "grantRequired" | "grantPending" }>,
  conversationId: ConversationId | null = null,
): ProjectGrantRequiredOutcome {
  if (outcome.kind === "grantPending" && outcome.request.projectId !== null) {
    return {
      kind: "grantRequired",
      botId: outcome.request.botId,
      projectId: outcome.request.projectId,
      conversationId: outcome.request.conversationId,
      currentBindingId: outcome.currentBindingId,
      pendingRequest: outcome.request,
    };
  }
  const fallbackProjectId =
    outcome.kind === "grantPending"
      ? (outcome.request.projectId ?? ("" as ProjectId))
      : outcome.projectId;
  return {
    kind: "grantRequired",
    botId: outcome.kind === "grantPending" ? outcome.request.botId : outcome.botId,
    projectId: fallbackProjectId,
    conversationId:
      outcome.kind === "grantPending" ? outcome.request.conversationId : conversationId,
    currentBindingId: outcome.currentBindingId,
    pendingRequest: outcome.kind === "grantPending" ? outcome.request : null,
  };
}

const isCommandReceipt = (value: unknown): value is CommandReceipt =>
  typeof value === "object" &&
  value !== null &&
  "receiptId" in value &&
  "command" in value &&
  "outcome" in value;

const isSegmentDispatchOutcome = (value: unknown): value is SegmentDispatchOutcome =>
  typeof value === "object" &&
  value !== null &&
  "kind" in value &&
  (value.kind === "switched" ||
    value.kind === "restartSummaryConfirmation" ||
    value.kind === "grantRequired" ||
    value.kind === "grantPending" ||
    value.kind === "error");

function classifySegmentReceipt(receipt: CommandReceipt): SegmentDispatchOutcome {
  if (receipt.outcome.kind === "error") {
    return {
      kind: "error",
      errorTag: receipt.outcome.error._tag,
      message: formatSegmentCommandError(receipt.outcome.error),
    };
  }
  const value = receipt.outcome.value as SegmentReceiptValue;
  if (typeof value === "object" && value !== null && "kind" in value) {
    switch (value.kind) {
      case "switched":
        return { kind: "switched", result: value };
      case "restart_summary_confirmation":
        return {
          kind: "restartSummaryConfirmation",
          card: value,
          preview: formatRestartSummaryConfirmationPreview(value),
        };
      case "project_grant_required":
        return {
          kind: "grantRequired",
          botId: value.botId,
          projectId: value.projectId,
          currentBindingId: value.currentBindingId,
          grantRequestId: value.grantRequestId ?? null,
        };
      case "project_grant_pending":
        return {
          kind: "grantPending",
          request: value.request,
          currentBindingId: value.currentBindingId,
        };
    }
  }
  return {
    kind: "error",
    errorTag: "unexpected_receipt",
    message: m(msg("Received an unexpected segment response. Try again.")),
  };
}

export async function dispatchSegmentEnvelope(
  dispatch: (envelope: CommandEnvelope) => Promise<SegmentDispatchInput>,
  envelope: CommandEnvelope,
  failureMessage: string,
): Promise<SegmentDispatchOutcome> {
  try {
    return classifySegmentDispatchResult(await dispatch(envelope));
  } catch (error) {
    return {
      kind: "error",
      errorTag: "dispatch_failed",
      message:
        error instanceof Error && error.message.trim().length > 0 ? error.message : failureMessage,
    };
  }
}

export function classifySegmentDispatchResult(raw: SegmentDispatchInput): SegmentDispatchOutcome {
  if (raw === undefined) {
    return {
      kind: "error",
      errorTag: "no_receipt",
      message: m(msg("No confirmation receipt was received.")),
    };
  }
  if (isSegmentDispatchOutcome(raw)) return raw;
  if (isCommandReceipt(raw)) return classifySegmentReceipt(raw);
  if (raw._tag === "Success") return classifySegmentReceipt(raw.value);

  const squashed = Cause.squash(raw.cause);
  const translated = errorDisplayMessage(squashed, m);
  const errorTag =
    typeof squashed === "object" && squashed !== null && "_tag" in squashed
      ? String(squashed._tag)
      : "transport_error";
  return {
    kind: "error",
    errorTag,
    message: translated ?? m(msg("Request failed. Try again.")),
  };
}

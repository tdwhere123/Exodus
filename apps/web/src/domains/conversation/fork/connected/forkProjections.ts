import { isForkInteractionAvailable } from "~/domains/interaction/composer/composerSendState";
import { selectBotById } from "@exodus/client-runtime/bot";
import { selectForkById, selectForkEffectiveModel } from "@exodus/client-runtime/conversation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type {
  ForkAnchorL1,
  ForkMode,
  ForkProjection,
  ForkStatus,
  TimelineWindowItem,
} from "@exodus/contracts/conversation";
import type { ExecutionThreadProjection } from "@exodus/contracts/execution";
import {
  Revision,
  SourceId,
  type Bot,
  type ConversationId,
  type ExecutionBindingProjection,
  type MessageId,
  type PiModelSelection,
  type ProjectId,
  type RunId,
  type TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";

import {
  classifyForkCreateFailure,
  formatForkModeLabel,
  formatForkModelLabel,
  formatForkStatusLabel,
  type ForkCreateFailureClassification,
} from "./forkOutcomes";

export interface ForkProjectLike {
  readonly id: ProjectId;
  readonly title: string;
  readonly isScratch?: boolean | undefined;
}

export interface ForkModelOption {
  readonly selection: PiModelSelection;
  readonly label: string;
}

export interface ForkBringBackCandidate {
  readonly turnItemId: TurnItemId;
  readonly messageId: MessageId;
  readonly citedSource: SourceRevisionRef;
  readonly excerpt: string;
  readonly createdAt: string;
}

export interface ForkLayerProjection {
  readonly fork: ForkProjection | null;
  readonly bot: Bot | null;
  readonly botName: string;
  readonly binding: ExecutionBindingProjection | null;
  readonly originLabel: string;
  readonly projectTitle: string | null;
  readonly effectiveModel: PiModelSelection | null;
  readonly modelLabel: string;
  readonly isModelOverridden: boolean;
  readonly modeLabel: string;
  readonly statusLabel: string;
  readonly isPendingNativeFork: boolean;
  readonly isFailed: boolean;
  readonly isArchived: boolean;
  readonly isReadOnly: boolean;
  readonly canContinueWithSummary: boolean;
  readonly canSend: boolean;
  readonly canUpdateModelOverride: boolean;
  readonly canBringBack: boolean;
  readonly failure: ForkCreateFailureClassification | null;
  readonly bringBackCandidates: readonly ForkBringBackCandidate[];
}

export interface ForkAnchorCardProjection {
  readonly anchorId: ForkAnchorL1["anchorId"];
  readonly forkConversationId: ConversationId;
  readonly branchRailNodeId: string;
  readonly title: string;
  readonly turnCount: number | null;
  readonly mode: ForkMode;
  readonly status: ForkStatus;
  readonly modeLabel: string;
  readonly statusLabel: string;
  readonly effectiveModel: PiModelSelection | null;
  readonly modelLabel: string;
  readonly isModelOverridden: boolean;
  readonly originCutRunId: RunId | null;
  readonly displayOrder: number;
}

function toForkBranchRailNodeId(
  anchor: Pick<ForkAnchorL1, "forkConversationId" | "anchorId">,
): string {
  return `fork:${anchor.forkConversationId}:${anchor.anchorId}`;
}

function buildForkReplyCitedSource(messageId: MessageId): SourceRevisionRef {
  return {
    sourceId: SourceId.make(`main-reply:${messageId}`),
    revision: Revision.make(1),
  };
}

export function extractForkBringBackCandidates(
  items: ReadonlyArray<TimelineWindowItem>,
): ReadonlyArray<ForkBringBackCandidate> {
  const candidates: ForkBringBackCandidate[] = [];
  for (const row of items) {
    const turn = row.item;
    if (
      turn.type !== "assistant_message" ||
      turn.streaming ||
      turn.status !== "completed" ||
      turn.phase === "partial_answer" ||
      turn.phase === "commentary"
    ) {
      continue;
    }
    const excerpt = (turn.text || row.textPreview).trim();
    if (excerpt.length === 0) continue;
    candidates.push({
      turnItemId: row.turnItemId,
      messageId: turn.messageId,
      citedSource: buildForkReplyCitedSource(turn.messageId),
      excerpt,
      createdAt: row.createdAt,
    });
  }
  return candidates;
}

export function projectForkLayerState(input: {
  readonly domainState: DomainProjectionState;
  readonly forkConversationId: ConversationId;
  readonly projects?: ReadonlyArray<ForkProjectLike> | undefined;
  readonly forkTimelineItems?: ReadonlyArray<TimelineWindowItem> | undefined;
}): ForkLayerProjection {
  const fork = selectForkById(input.domainState, input.forkConversationId);
  const bot = fork === null ? null : (selectBotById(input.domainState, fork.botId) ?? null);
  const binding = fork === null ? null : (input.domainState.bindings[fork.bindingId] ?? null);
  const originConversation =
    fork === null ? null : (input.domainState.conversations[fork.originConversationId] ?? null);
  const originFork =
    originConversation?.kind === "fork"
      ? selectForkById(input.domainState, originConversation.conversationId)
      : null;
  const originBot =
    originConversation !== null && originConversation.kind !== "room"
      ? (selectBotById(input.domainState, originConversation.botId) ?? null)
      : null;

  const projectTitle =
    input.projects?.find((project) => !project.isScratch && project.id === fork?.projectId)
      ?.title ?? null;

  const effectiveModel =
    fork === null ? null : selectForkEffectiveModel(input.domainState, input.forkConversationId);
  const isModelOverridden = fork !== null && fork.modelOverride !== null;
  const isFailed = fork !== null && fork.status === "failed";
  const isArchived = fork !== null && fork.status === "archived";
  const isPendingNativeFork = fork !== null && fork.status === "pending_native_fork";
  const available = isForkInteractionAvailable(fork, bot);
  const isReadOnly =
    fork !== null &&
    (isArchived || binding?.status === "invalidated" || bot?.lifecycle !== "active");
  const failure = fork !== null && isFailed ? classifyForkCreateFailure(fork) : null;

  return {
    fork,
    bot,
    botName: bot?.name ?? m(msg("Assistant")),
    binding,
    originLabel:
      originConversation?.kind === "fork"
        ? (originFork?.title ?? m(msg("Fork branch")))
        : (originBot?.name ?? bot?.name ?? m(msg("Origin conversation"))),
    projectTitle,
    effectiveModel,
    modelLabel: formatForkModelLabel(effectiveModel),
    isModelOverridden,
    modeLabel: fork === null ? m(msg("Branch")) : formatForkModeLabel(fork.mode),
    statusLabel:
      fork === null
        ? m(msg("Unavailable"))
        : isReadOnly
          ? m(msg("Read-only history"))
          : formatForkStatusLabel(fork.status),
    isPendingNativeFork,
    isFailed,
    isArchived,
    isReadOnly,
    canContinueWithSummary:
      failure?.canContinueWithSummary === true &&
      !isReadOnly &&
      binding?.status === "valid" &&
      bot?.lifecycle === "active",
    canSend: available && binding?.status === "valid",
    canUpdateModelOverride: available && !isReadOnly,
    canBringBack: available && fork?.status === "active" && binding?.status === "valid",
    failure,
    bringBackCandidates: extractForkBringBackCandidates(input.forkTimelineItems ?? []),
  };
}

export function projectForkAnchorCardState(input: {
  readonly anchor: ForkAnchorL1;
  readonly domainState?: DomainProjectionState | null | undefined;
  readonly turnCount?: number | undefined;
  readonly forkThread?: Pick<ExecutionThreadProjection, "runs"> | null | undefined;
  readonly fallbackModelLabel?: string | undefined;
}): ForkAnchorCardProjection {
  const { anchor, domainState } = input;
  const fork = domainState ? selectForkById(domainState, anchor.forkConversationId) : null;
  const bot = domainState ? (selectBotById(domainState, anchor.botId) ?? null) : null;
  const effectiveModel = domainState
    ? (selectForkEffectiveModel(domainState, anchor.forkConversationId) ??
      bot?.defaultModel ??
      null)
    : null;

  const status = fork?.status ?? anchor.status;
  const mode = fork?.mode ?? anchor.mode;
  // Main anchors do not subscribe to the child thread. Missing evidence is not an empty Fork.
  const derivedTurns =
    input.turnCount ??
    input.forkThread?.runs.filter((run) => run.status !== "rolled_back").length ??
    null;

  return {
    anchorId: anchor.anchorId,
    forkConversationId: anchor.forkConversationId,
    branchRailNodeId: toForkBranchRailNodeId(anchor),
    title: fork?.title ?? anchor.title,
    turnCount: derivedTurns,
    mode,
    status,
    modeLabel: formatForkModeLabel(mode),
    statusLabel: formatForkStatusLabel(status),
    effectiveModel,
    modelLabel: formatForkModelLabel(
      effectiveModel,
      input.fallbackModelLabel ?? m(msg("Inherited model")),
    ),
    isModelOverridden: fork !== null && fork.modelOverride !== null,
    originCutRunId: fork?.originCutRunId ?? anchor.originCutRunId,
    displayOrder: fork?.originDisplayOrder ?? anchor.displayOrder,
  };
}

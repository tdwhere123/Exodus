import type {
  ProjectId,
  BotId,
  BotProjectGrant,
  Conversation,
  ConversationId,
  CurrentExecutionBinding,
  ExecutionBindingProjection,
} from "@exodus/contracts/protocol/identity";
import type { RestartSummaryConfirmationCardL1 } from "@exodus/contracts/conversation";

import {
  selectMainActiveProjectGrant,
  selectMainBindingForBot,
  selectMainConversationForBot,
} from "../main/selectors.ts";
import {
  currentBindingKey,
  type DomainProjectionState,
} from "../../protocol/projection/projectionReducer.ts";

export interface CurrentSegmentBindingView {
  readonly conversation: Conversation;
  readonly currentBinding: CurrentExecutionBinding;
  readonly binding: ExecutionBindingProjection;
}

export interface ProjectSwitchTargetState {
  readonly eligible: boolean;
  readonly requiresGrantPrompt: boolean;
  readonly grant: BotProjectGrant | null;
  readonly currentBinding: ExecutionBindingProjection | null;
  readonly existingValidBinding: ExecutionBindingProjection | null;
}

export interface RestartSummaryConfirmationView {
  readonly sourceBindingId: RestartSummaryConfirmationCardL1["sourceBindingId"];
  readonly projectId: RestartSummaryConfirmationCardL1["projectId"];
  readonly compactionId: RestartSummaryConfirmationCardL1["compactionId"];
  readonly compactionSummaryPreview: string | null;
  readonly constituentSourceCount: number;
  readonly explicitSourceCount: number;
  readonly recentTurnCount: number;
  readonly hasBlockedSources: boolean;
  readonly blockedReason: string | null;
  readonly defaultMode: RestartSummaryConfirmationCardL1["defaultMode"];
}

export function selectSegmentBindingsForConversation(
  state: DomainProjectionState,
  conversationId: ConversationId,
): ReadonlyArray<ExecutionBindingProjection> {
  return Object.values(state.bindings)
    .filter(
      (binding) =>
        binding.conversationId === conversationId &&
        (binding.kind === "bot_main" || binding.kind === "bot_fork"),
    )
    .sort(
      (left, right) =>
        left.generation - right.generation ||
        left.createdAt.localeCompare(right.createdAt) ||
        left.bindingId.localeCompare(right.bindingId),
    );
}

export function selectCurrentSegmentBindingForBot(
  state: DomainProjectionState,
  botId: BotId,
): CurrentSegmentBindingView | null {
  const mainBinding = selectMainBindingForBot(state, botId);
  if (mainBinding === null) return null;
  const conversation = state.conversations[mainBinding.conversationId];
  const current =
    state.currentBindings[
      currentBindingKey({ kind: "conversation", conversationId: mainBinding.conversationId })
    ];
  const binding = state.bindings[mainBinding.bindingId];
  if (conversation === undefined || current === undefined || binding === undefined) {
    return null;
  }
  return {
    conversation,
    currentBinding: current,
    binding,
  };
}

export function selectRestorableSegmentsForBot(
  state: DomainProjectionState,
  botId: BotId,
): ReadonlyArray<ExecutionBindingProjection> {
  const conversation = selectMainConversationForBot(state, botId);
  if (conversation === null) return [];
  const current = selectCurrentSegmentBindingForBot(state, botId);
  const currentId = current?.binding.bindingId ?? null;
  return selectSegmentBindingsForConversation(state, conversation.conversationId).filter(
    (binding) => binding.status === "valid" && binding.bindingId !== currentId,
  );
}

export function selectProjectSwitchTargetState(
  state: DomainProjectionState,
  botId: BotId,
  projectId: ProjectId | null,
): ProjectSwitchTargetState {
  const conversation = selectMainConversationForBot(state, botId);
  const current = selectCurrentSegmentBindingForBot(state, botId);
  const grant = projectId === null ? null : selectMainActiveProjectGrant(state, botId, projectId);
  const requiresGrantPrompt = projectId !== null && grant === null;
  const existingValidBinding =
    conversation === null
      ? null
      : ([...selectSegmentBindingsForConversation(state, conversation.conversationId)]
          .reverse()
          .find((binding) => binding.status === "valid" && binding.projectId === projectId) ??
        null);

  return {
    eligible: !requiresGrantPrompt && conversation !== null,
    requiresGrantPrompt,
    grant,
    currentBinding: current?.binding ?? null,
    existingValidBinding,
  };
}

export function formatRestartSummaryConfirmationPreview(
  card: RestartSummaryConfirmationCardL1,
): RestartSummaryConfirmationView {
  return {
    sourceBindingId: card.sourceBindingId,
    projectId: card.projectId,
    compactionId: card.compactionId,
    compactionSummaryPreview: card.compactionSummaryPreview,
    constituentSourceCount: card.constituentSources.length,
    explicitSourceCount: card.explicitSources.length,
    recentTurnCount: card.recentTurnCount,
    hasBlockedSources: card.hasBlockedSources,
    blockedReason: card.blockedReason,
    defaultMode: card.defaultMode,
  };
}

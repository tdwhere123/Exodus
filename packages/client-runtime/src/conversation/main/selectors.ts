import type {
  ProjectId,
  BotId,
  BotProjectGrant,
  Conversation,
  ConversationId,
  CurrentExecutionBinding,
  ExecutionBindingProjection,
} from "@exodus/contracts/protocol/identity";
import type { BotModelReadiness } from "@exodus/contracts/bot";
import type { MainBindingView, MainConversation } from "@exodus/contracts/conversation";
import type { DomainProjectionSnapshot } from "@exodus/contracts/protocol/projection";

import { selectBotById, selectBotModelReadiness } from "../../bot/identity/selectors.ts";
import {
  currentBindingKey,
  type DomainProjectionState,
  canReadRegisteredProject,
  grantKey,
} from "../../protocol/projection/projectionReducer.ts";

function isMainConversation(conversation: Conversation): conversation is MainConversation {
  return conversation.kind === "main";
}

export function selectMainConversation(
  conversations: ReadonlyArray<Conversation>,
  botId: BotId,
): MainConversation | null {
  for (const conversation of conversations) {
    if (isMainConversation(conversation) && conversation.botId === botId) {
      return conversation;
    }
  }
  return null;
}

export function toMainBindingView(
  binding: Omit<
    Pick<
      ExecutionBindingProjection,
      | "botId"
      | "conversationId"
      | "bindingId"
      | "generation"
      | "threadId"
      | "projectId"
      | "matterId"
      | "status"
      | "invalidationReason"
      | "version"
    >,
    "conversationId"
  > & { readonly conversationId: ConversationId },
  isInternalScratchProject?: (projectId: ProjectId) => boolean,
): MainBindingView {
  const projectId =
    binding.projectId === null || isInternalScratchProject?.(binding.projectId) === true
      ? null
      : binding.projectId;
  return {
    botId: binding.botId,
    conversationId: binding.conversationId,
    bindingId: binding.bindingId,
    generation: binding.generation,
    threadId: binding.threadId,
    projectId,
    ...(binding.matterId === undefined ? {} : { matterId: binding.matterId }),
    status: binding.status,
    invalidationReason: binding.invalidationReason,
    version: binding.version,
  };
}

export function findCurrentMainBinding(
  currentBindings: ReadonlyArray<CurrentExecutionBinding>,
  bindings: ReadonlyArray<ExecutionBindingProjection>,
  conversationId: ConversationId,
  isInternalScratchProject?: (projectId: ProjectId) => boolean,
): MainBindingView | null {
  const pointer = currentBindings.find(
    (entry) => entry.scope.kind === "conversation" && entry.scope.conversationId === conversationId,
  );
  if (pointer === undefined) return null;
  const binding = bindings.find(
    (entry) =>
      entry.bindingId === pointer.bindingId &&
      entry.kind === "bot_main" &&
      entry.conversationId === conversationId,
  );
  return binding === undefined
    ? null
    : toMainBindingView(
        { ...binding, conversationId, version: pointer.version },
        isInternalScratchProject,
      );
}

export function selectMainBindingFromSnapshot(
  snapshot: Pick<DomainProjectionSnapshot, "conversations" | "currentBindings" | "bindings">,
  botId: BotId,
  isInternalScratchProject?: (projectId: ProjectId) => boolean,
): MainBindingView | null {
  const conversation = selectMainConversation(snapshot.conversations, botId);
  if (conversation === null) return null;
  return findCurrentMainBinding(
    snapshot.currentBindings,
    snapshot.bindings,
    conversation.conversationId,
    isInternalScratchProject,
  );
}

export type MainSendEligibility =
  | {
      readonly eligible: true;
      readonly botId: BotId;
      readonly projectId: ProjectId | null;
      readonly binding: MainBindingView | null;
      readonly modelReadiness: BotModelReadiness | null;
    }
  | {
      readonly eligible: false;
      readonly reason:
        | "bot_missing"
        | "bot_not_active"
        | "model_unready"
        | "binding_invalidated"
        | "project_grant_required";
      readonly botId: BotId;
      readonly projectId: ProjectId | null;
      readonly binding: MainBindingView | null;
      readonly modelReadiness: BotModelReadiness | null;
    };

export function selectMainConversationForBot(
  state: DomainProjectionState,
  botId: BotId,
): MainConversation | null {
  return selectMainConversation(Object.values(state.conversations), botId);
}

export function selectMainPointerForBot(state: DomainProjectionState, botId: BotId) {
  const conversation = selectMainConversationForBot(state, botId);
  return conversation
    ? state.currentBindings[
        currentBindingKey({ kind: "conversation", conversationId: conversation.conversationId })
      ]
    : undefined;
}

export function selectMainSendTarget(state: DomainProjectionState, botId: BotId) {
  return { botId, expectedVersion: selectMainPointerForBot(state, botId)?.version ?? null };
}

export function selectMainBindingForBot(
  state: DomainProjectionState,
  botId: BotId,
  isInternalScratchProject?: (projectId: ProjectId) => boolean,
): MainBindingView | null {
  const current = selectMainPointerForBot(state, botId);
  if (current?.scope.kind !== "conversation") return null;
  const binding = state.bindings[current.bindingId];
  if (
    binding === undefined ||
    binding.kind !== "bot_main" ||
    binding.botId !== botId ||
    binding.conversationId !== current.scope.conversationId
  ) {
    return null;
  }
  return toMainBindingView(
    { ...binding, conversationId: current.scope.conversationId, version: current.version },
    isInternalScratchProject,
  );
}

export function selectMainActiveProjectGrant(
  state: DomainProjectionState,
  botId: BotId,
  projectId: ProjectId | null,
): BotProjectGrant | null {
  if (projectId === null) return null;
  const grant = state.grants[grantKey(botId, projectId)];
  return grant?.status === "active" ? grant : null;
}

export function selectMainSendEligibility(
  state: DomainProjectionState,
  botId: BotId,
  isInternalScratchProject?: (projectId: ProjectId) => boolean,
): MainSendEligibility {
  const bot = selectBotById(state, botId);
  const binding = selectMainBindingForBot(state, botId, isInternalScratchProject);
  const storedReadiness = state.botReadiness[botId] ?? null;
  const modelReadiness =
    bot === undefined
      ? storedReadiness
      : selectBotModelReadiness(
          bot,
          undefined,
          storedReadiness === null ? undefined : { fallbackReadiness: storedReadiness },
        );
  const projectId = binding?.projectId ?? null;

  if (bot === undefined) {
    return { eligible: false, reason: "bot_missing", botId, projectId, binding, modelReadiness };
  }
  if (bot.lifecycle !== "active") {
    return { eligible: false, reason: "bot_not_active", botId, projectId, binding, modelReadiness };
  }
  if (modelReadiness?.status === "unready") {
    return { eligible: false, reason: "model_unready", botId, projectId, binding, modelReadiness };
  }
  if (binding !== null && binding.status === "invalidated") {
    return {
      eligible: false,
      reason: "binding_invalidated",
      botId,
      projectId,
      binding,
      modelReadiness,
    };
  }
  if (projectId !== null && !canReadRegisteredProject(state, botId, projectId)) {
    return {
      eligible: false,
      reason: "project_grant_required",
      botId,
      projectId,
      binding,
      modelReadiness,
    };
  }
  return { eligible: true, botId, projectId, binding, modelReadiness };
}

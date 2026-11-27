import type { ProjectId, BotId, BotProjectGrant } from "@exodus/contracts/protocol/identity";
import type { BotModelReadiness } from "@exodus/contracts/bot";
import {
  selectMainConversation,
  toMainBindingView,
  type MainBindingView,
  type MainConversation,
} from "@exodus/contracts/conversation";

import { selectBotById, selectBotModelReadiness } from "../../bot/identity/selectors.ts";
import { currentBindingKey, type DomainProjectionState, grantKey } from "../../protocol/projection/projectionReducer.ts";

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

export function selectMainBindingForBot(
  state: DomainProjectionState,
  botId: BotId,
  isInternalScratchProject?: (projectId: ProjectId) => boolean,
): MainBindingView | null {
  const conversation = selectMainConversationForBot(state, botId);
  if (conversation === null) return null;
  const current =
    state.currentBindings[
      currentBindingKey({ kind: "conversation", conversationId: conversation.conversationId })
    ];
  if (current === undefined) return null;
  const binding = state.bindings[current.bindingId];
  if (
    binding === undefined ||
    binding.kind !== "bot_main" ||
    binding.conversationId !== conversation.conversationId
  ) {
    return null;
  }
  return toMainBindingView(
    { ...binding, conversationId: conversation.conversationId, version: current.version },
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
  if (projectId !== null && selectMainActiveProjectGrant(state, botId, projectId) === null) {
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

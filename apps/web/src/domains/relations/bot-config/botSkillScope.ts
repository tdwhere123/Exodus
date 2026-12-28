import { canReadRegisteredProject } from "@exodus/client-runtime/protocol/projection";
import { selectForkById, selectForkEffectiveModel } from "@exodus/client-runtime/conversation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type {
  Bot,
  ConversationId,
  PiModelSelection,
  ProjectId,
} from "@exodus/contracts/protocol/identity";

export interface BotSkillScope {
  readonly projectId: ProjectId | null;
  readonly modelSelection: PiModelSelection | null;
}

/** A Fork's execution scope is not the parent Bot's currently active workspace. */
export function resolveBotSkillScope(input: {
  readonly state: DomainProjectionState;
  readonly bot: Pick<Bot, "botId" | "defaultModel">;
  readonly mainProjectId: ProjectId | null;
  readonly forkId?: ConversationId | undefined;
  readonly isScratch?: ((projectId: ProjectId) => boolean) | undefined;
}): BotSkillScope | null {
  if (input.forkId === undefined) {
    if (
      input.mainProjectId !== null &&
      !canReadRegisteredProject(input.state, input.bot.botId, input.mainProjectId)
    ) {
      return null;
    }
    return { projectId: input.mainProjectId, modelSelection: input.bot.defaultModel };
  }
  const fork = selectForkById(input.state, input.forkId);
  if (!fork || fork.botId !== input.bot.botId || fork.status !== "active") return null;
  const binding = input.state.bindings[fork.bindingId];
  if (
    !binding ||
    binding.status !== "valid" ||
    binding.kind !== "bot_fork" ||
    binding.botId !== input.bot.botId ||
    binding.conversationId !== input.forkId ||
    binding.projectId !== fork.projectId
  )
    return null;
  const projectId =
    fork.projectId !== null && input.isScratch?.(fork.projectId) ? null : fork.projectId;
  if (projectId !== null && !canReadRegisteredProject(input.state, input.bot.botId, projectId)) {
    return null;
  }
  return {
    projectId,
    modelSelection: selectForkEffectiveModel(input.state, input.forkId),
  };
}

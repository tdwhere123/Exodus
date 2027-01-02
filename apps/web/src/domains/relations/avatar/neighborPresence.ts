import { msg } from "gt-react";
import type { ComposerSendState } from "@exodus/client-runtime/conversation/composer";
import { selectBotPresence, type BotPresenceSummary } from "@exodus/client-runtime/bot";
import { selectMainBindingForBot } from "@exodus/client-runtime/conversation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useQuietThreadShells } from "~/environments/entities";

import type { PortraitActivity } from "~/ui/motion/PortraitStage";

/** null means no credible activity, including unknown, failure and lifecycle transitions. */
export function neighborActivity(
  presence: BotPresenceSummary | null | undefined,
  scope: "main" | "neighbor" = "main",
): PortraitActivity | null {
  if (presence?.bot.lifecycle !== "active") return null;
  const main = presence.mainConversation;
  if (main.state === "unknown" || main.state === "invalidated" || main.state === "failed") {
    return null;
  }
  if (main.state === "waiting") return "waiting";
  if (main.state === "active") return main.isRunning ? "thinking" : "waiting";
  if (scope === "neighbor") {
    if (presence.dimensions.pendingAttention.hasPending) return "waiting";
    if (presence.dimensions.backgroundWork.runningCount > 0) return "working";
    if (presence.dimensions.backgroundWork.hasFailure) return null;
  }
  // Unread and new outcomes are attention markers, not evidence of current activity.
  return "idle";
}

/** Scope the quiet shell to the current Main binding, never another Host or a Fork. */
export function useMainBotPresence(
  environmentId: EnvironmentId | null,
  domainState: DomainProjectionState,
  botId: BotId | null,
  ready: boolean,
): BotPresenceSummary | null {
  const binding = botId === null ? null : selectMainBindingForBot(domainState, botId);
  const threads = useQuietThreadShells(
    environmentId !== null && binding && ready
      ? { environmentId, threadIds: [binding.threadId] }
      : null,
  );
  if (!ready || botId === null || environmentId === null) return null;
  const thread = threads.find(
    (shell) => shell.environmentId === environmentId && shell.id === binding?.threadId,
  );
  return (
    selectBotPresence({
      domainState,
      botId,
      threads: thread ? [thread] : [],
      attentionItems: [],
    }) ?? null
  );
}

function statusMessage({ bot, mainConversation }: BotPresenceSummary) {
  if (bot.lifecycle === "archived") return msg("Archived");
  if (bot.lifecycle === "deleting") return msg("Deleting…");
  if (bot.lifecycle === "deleted") return msg("Deleted");
  switch (mainConversation.state) {
    case "active":
      return mainConversation.isRunning
        ? msg("Replying")
        : msg("{count} queued", { count: mainConversation.queuedCount });
    case "waiting":
      return msg("Waiting");
    case "failed":
      return msg("Last turn failed");
    case "invalidated":
      return msg("Binding invalidated");
    case "unbound":
    case "idle":
      return null;
    case "unknown":
      return msg("Unknown");
  }
}

/** Shared Main caption semantics: local send state never claims a running turn. */
export function mainPresenceFeedback(
  presence: BotPresenceSummary | null,
  projectionReady: boolean,
  sendPhase: ComposerSendState["phase"] | undefined,
) {
  const state =
    presence?.bot.lifecycle === "active"
      ? presence.mainConversation.state
      : presence?.bot.lifecycle;
  const replying = state === "active" && presence?.mainConversation.isRunning;
  if (
    (!projectionReady || state === "unknown" || state === "idle" || state === "unbound") &&
    sendPhase === "sending"
  ) {
    return { state: "sending", message: msg("Sending…"), replying: false };
  }
  if (
    !projectionReady ||
    (state === "unknown" && (sendPhase === "accepted_running" || sendPhase === "accepted_queued"))
  ) {
    return { state: "loading", message: msg("Loading conversation state…"), replying: false };
  }
  return {
    state: state ?? "unknown",
    message: presence ? statusMessage(presence) : msg("Unknown"),
    replying,
  };
}

import { selectBotPresence, type BotPresenceSummary } from "@exodus/client-runtime/bot";
import { selectMainBindingForBot } from "@exodus/client-runtime/conversation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { msg, useMessages } from "gt-react";

import { useQuietThreadShells } from "~/environments/entities";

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

export function MainConversationStatus({
  environmentId,
  domainState,
  botId,
}: {
  readonly environmentId: EnvironmentId;
  readonly domainState: DomainProjectionState;
  readonly botId: BotId;
}) {
  const resolve = useMessages();
  const binding = selectMainBindingForBot(domainState, botId);
  const thread = useQuietThreadShells().find(
    (shell) => shell.environmentId === environmentId && shell.id === binding?.threadId,
  );
  // Only Main owns this caption. A running Fork, Room or Worker is not a reply here.
  const presence = selectBotPresence({
    domainState,
    botId,
    threads: thread ? [thread] : [],
    attentionItems: [],
  });
  const state =
    presence?.bot.lifecycle === "active"
      ? presence.mainConversation.state
      : presence?.bot.lifecycle;
  const replying = state === "active" && presence?.mainConversation.isRunning;
  const message = presence ? statusMessage(presence) : msg("Unknown");
  if (!message) return null;
  return (
    <span data-presence-state={state ?? "unknown"} data-replying={replying || undefined}>
      {resolve(message)}
    </span>
  );
}

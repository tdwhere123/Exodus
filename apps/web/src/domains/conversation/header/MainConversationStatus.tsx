import { selectBotPresence, type BotPresenceSummary } from "@exodus/client-runtime/bot";
import {
  selectMainBindingForBot,
  selectMainConversationForBot,
} from "@exodus/client-runtime/conversation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { msg, useMessages } from "gt-react";
import { useSyncExternalStore } from "react";
import { getComposerSendScope } from "@exodus/client-runtime/conversation/composer";
import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";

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
  projectionReady = true,
}: {
  readonly environmentId: EnvironmentId;
  readonly domainState: DomainProjectionState;
  readonly botId: BotId;
  readonly projectionReady?: boolean;
}) {
  const resolve = useMessages();
  const binding = selectMainBindingForBot(domainState, botId);
  const conversation = selectMainConversationForBot(domainState, botId);
  const scope = getComposerSendScope(environmentId, conversation?.conversationId ?? null);
  const store = defaultInteractionTargetStore;
  const readSend = () => store.getComposerSendState(scope);
  const send = useSyncExternalStore(
    (listener) => store.subscribeSendState(scope, listener),
    readSend,
    readSend,
  );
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
  // A local frozen submission is a real sending event, not a claim about a Bot run.
  // Keep the authoritative waiting/running/failed status when it is already available.
  if (
    (!projectionReady || state === "unknown" || state === "idle" || state === "unbound") &&
    send?.phase === "sending"
  ) {
    return <span data-presence-state="sending">{resolve(msg("Sending…"))}</span>;
  }
  if (
    !projectionReady ||
    (state === "unknown" &&
      (send?.phase === "accepted_running" || send?.phase === "accepted_queued"))
  ) {
    return <span data-presence-state="loading">{resolve(msg("Loading conversation state…"))}</span>;
  }
  const message = presence ? statusMessage(presence) : msg("Unknown");
  if (!message) return null;
  return (
    <span data-presence-state={state ?? "unknown"} data-replying={replying || undefined}>
      {resolve(message)}
    </span>
  );
}

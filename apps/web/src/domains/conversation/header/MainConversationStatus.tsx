import { type BotPresenceSummary } from "@exodus/client-runtime/bot";
import { selectMainConversationForBot } from "@exodus/client-runtime/conversation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { ActivityBreathLine } from "~/ui/motion/ActivityShimmer";
import { useMessages } from "gt-react";
import { useSyncExternalStore } from "react";
import { getComposerSendScope } from "@exodus/client-runtime/conversation/composer";
import { mainPresenceFeedback } from "~/domains/relations/avatar/neighborPresence";
import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";

export function MainConversationStatus({
  environmentId,
  domainState,
  botId,
  projectionReady = true,
  presence,
}: {
  readonly environmentId: EnvironmentId;
  readonly domainState: DomainProjectionState;
  readonly botId: BotId;
  readonly projectionReady?: boolean;
  readonly presence: BotPresenceSummary | null;
}) {
  const resolve = useMessages();
  const conversation = selectMainConversationForBot(domainState, botId);
  const scope = getComposerSendScope(environmentId, conversation?.conversationId ?? null);
  const store = defaultInteractionTargetStore;
  const readSend = () => store.getComposerSendState(scope);
  const send = useSyncExternalStore(
    (listener) => store.subscribeSendState(scope, listener),
    readSend,
    readSend,
  );
  const { state, message, replying } = mainPresenceFeedback(presence, projectionReady, send?.phase);
  if (!message) return null;
  return (
    <span data-presence-state={state} data-replying={replying || undefined}>
      {resolve(message)}
      {replying ? <ActivityBreathLine /> : null}
    </span>
  );
}

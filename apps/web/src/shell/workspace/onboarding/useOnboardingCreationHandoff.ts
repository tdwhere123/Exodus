import { selectMainConversationForBot } from "@exodus/client-runtime/conversation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { BotId, ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { OnboardingCreateEvent } from "~/domains/relations/onboarding/ConnectedOnboardingFlow";

interface AttemptBase {
  readonly environmentId: EnvironmentId;
  readonly owner: string | null;
  readonly requestId: string;
  readonly canFocus: () => boolean;
}
type Attempt = AttemptBase &
  (
    | { readonly phase: "creating" }
    | {
        readonly phase: "accepted";
        readonly botId: BotId;
        readonly conversationId?: ConversationId | undefined;
      }
    | {
        readonly phase: "preparing";
        readonly botId: BotId;
        readonly conversationId: ConversationId;
      }
  );

export function projectedCreatedMain(
  state: DomainProjectionState,
  botId: BotId,
  expectedConversationId: ConversationId | undefined,
): ConversationId | null {
  if (state.bots[botId]?.lifecycle !== "active") return null;
  const main = selectMainConversationForBot(state, botId);
  return main &&
    (expectedConversationId === undefined || main.conversationId === expectedConversationId)
    ? main.conversationId
    : null;
}

/** Holds first-launch presentation across either receipt/projection ordering.
 * Only an accepted create + matching projected Main can initiate its handoff. */
export function useOnboardingCreationHandoff({
  environmentId,
  owner,
  domainState,
  ready,
  captureFocus,
  getActiveConversation,
  activeConversationId,
  focusConversation,
  selectDefaultConversation,
  onEntered,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly owner: string | null;
  readonly domainState: DomainProjectionState;
  readonly ready: boolean;
  readonly captureFocus: () => () => boolean;
  readonly getActiveConversation: () => ConversationId | null;
  readonly activeConversationId: ConversationId | null;
  readonly focusConversation: (conversationId: ConversationId) => void;
  readonly selectDefaultConversation: (conversationId: ConversationId) => void;
  readonly onEntered: (botId: BotId) => void;
}) {
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const published = useRef<Attempt | null>(null);
  const current =
    attempt?.environmentId === environmentId && attempt.owner === owner ? attempt : null;
  const superseded =
    current?.phase === "preparing" &&
    activeConversationId !== null &&
    activeConversationId !== current.conversationId;
  if ((attempt !== null && current === null) || superseded) setAttempt(null);
  const projected =
    current?.phase === "accepted" && ready
      ? projectedCreatedMain(domainState, current.botId, current.conversationId)
      : null;

  const enter = useEffectEvent(
    (accepted: Extract<Attempt, { phase: "accepted" }>, conversationId: ConversationId) => {
      // Explicit navigation by the owner during the request always wins. The
      // ordinary initial default selection is only needed when no target exists.
      if (accepted.canFocus()) {
        focusConversation(conversationId);
      } else if (getActiveConversation() === null) {
        selectDefaultConversation(conversationId);
      } else if (getActiveConversation() !== conversationId) {
        // A different explicit route owns the workspace now. Do not cover it
        // or focus the newly created Bot behind the owner's back.
        setAttempt((previous) => (previous === accepted ? null : previous));
        return;
      }
      setAttempt((previous) =>
        previous === accepted ? { ...accepted, phase: "preparing", conversationId } : previous,
      );
    },
  );

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- the real projected Main is ready; select it before revealing the workspace
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- complete the visual handoff only after updating the external interaction target store
    if (current?.phase === "accepted" && projected !== null) enter(current, projected);
  }, [current, projected]);

  const onCreationEvent = (event: OnboardingCreateEvent) => {
    if (environmentId === null) return;
    if (event.kind === "started") {
      setAttempt({
        phase: "creating",
        requestId: event.requestId,
        environmentId,
        owner,
        canFocus: captureFocus(),
      });
      return;
    }
    setAttempt((previous) => {
      if (
        previous?.phase !== "creating" ||
        previous.environmentId !== environmentId ||
        previous.owner !== owner ||
        previous.requestId !== event.requestId
      )
        return previous;
      if (event.kind === "failed") return null;
      return {
        ...previous,
        phase: "accepted",
        botId: event.botId,
        conversationId: event.conversationId,
      };
    });
  };

  const preparingConversationId =
    !superseded && current?.phase === "preparing" ? current.conversationId : null;
  const onWorkspacePrepared = (conversationId: ConversationId) => {
    if (
      preparingConversationId !== conversationId ||
      current?.phase !== "preparing" ||
      published.current === current
    )
      return;
    published.current = current;
    setAttempt((previous) => (previous === current ? null : previous));
    onEntered(current.botId);
  };
  return {
    holdCreationPresentation: current !== null && !superseded,
    preparingConversationId,
    onCreationEvent,
    onWorkspacePrepared,
  };
}

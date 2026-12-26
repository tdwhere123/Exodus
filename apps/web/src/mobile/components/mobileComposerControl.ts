import {
  executeComposerControl,
  getComposerControlScope,
  type ComposerControlKind,
  type InteractionTargetStore,
} from "@exodus/client-runtime/conversation/composer";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type {
  BotId,
  ConversationId,
  EnvironmentId,
  RoomId,
} from "@exodus/contracts/protocol/identity";
import { useEffect, useSyncExternalStore } from "react";

import type { useExodusDispatchCommand } from "~/environments/exodus";

type ControlOwner = {
  store: InteractionTargetStore;
  environmentId: EnvironmentId | null;
  conversationId: ConversationId | null;
  roomId: RoomId | null;
  dispatch: ReturnType<typeof useExodusDispatchCommand> | undefined;
};

export function useMobileComposerControl(
  owner: ControlOwner,
  botId: BotId | null,
  kind: ComposerControlKind,
  botVersion?: number,
) {
  const { store, environmentId, conversationId, roomId, dispatch } = owner;
  const session = store.getSession();
  const scope = getComposerControlScope(environmentId, conversationId, roomId, botId, kind);
  const state = useSyncExternalStore(
    (listener) => store.subscribeSendState(scope, listener),
    () => store.getComposerSendState(scope),
  );
  const pending = state?.phase === "sending" || state?.phase === "unknown";
  const confirmed = pending ? state.submission?.confirmedModelVersion : undefined;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- retire the persisted command when the Bot projection reaches its accepted version
  useEffect(() => {
    if (
      confirmed !== undefined &&
      botVersion !== undefined &&
      botVersion >= confirmed &&
      store.getComposerSendState(scope) === state
    ) {
      store.setComposerSendState(scope, { phase: "idle" });
    }
  }, [botVersion, confirmed, state, store, scope]);
  const run = (envelope: CommandEnvelope | null) => {
    if (
      !dispatch ||
      !environmentId ||
      !conversationId ||
      !envelope ||
      store.getSession() !== session ||
      store.getComposerSendState(scope) !== state
    )
      return;
    return executeComposerControl({
      store,
      scope,
      environmentId,
      conversationId,
      envelope,
      dispatch: (command) => dispatch(environmentId, command),
    });
  };
  return {
    pending,
    state,
    run: dispatch && !pending ? run : undefined,
    retry:
      dispatch && state?.phase === "unknown"
        ? () => void run(state.submission.envelope)
        : undefined,
  };
}

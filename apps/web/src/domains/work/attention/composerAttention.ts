import {
  executeComposerControl,
  getComposerControlScope,
  getComposerSendScope,
  retryComposerSend,
  type ComposerDispatchHandler,
  type InteractionTargetStore,
} from "@exodus/client-runtime/conversation/composer";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { PendingAttentionItem } from "@exodus/client-runtime/work";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Equal from "effect/Equal";
import { useSyncExternalStoreWithSelector } from "use-sync-external-store/with-selector";

type Request = NonNullable<PendingAttentionItem["composerRequest"]>;
type Scope = Omit<Request, "requestId">;

function composerScopes(
  environmentId: EnvironmentId,
  domain: Pick<DomainProjectionState, "conversations" | "rooms" | "roomMembers">,
) {
  const scopes: Scope[] = [];
  for (const conversation of Object.values(domain.conversations)) {
    const { conversationId } = conversation;
    const botId = conversation.kind === "room" ? null : conversation.botId;
    scopes.push({
      environmentId,
      conversationId,
      botId,
      operation: "send",
      scope: getComposerSendScope(environmentId, conversationId),
    });
    if (conversation.kind !== "main") continue;
    for (const operation of ["stop", "queue", "model"] as const) {
      scopes.push({
        environmentId,
        conversationId,
        botId,
        operation,
        scope: getComposerControlScope(environmentId, conversationId, null, botId, operation),
      });
    }
  }
  for (const { roomId, botId } of Object.values(domain.roomMembers)) {
    const conversationId = domain.rooms[roomId]?.conversationId;
    if (!conversationId) continue;
    for (const operation of ["stop", "queue"] as const) {
      scopes.push({
        environmentId,
        conversationId,
        botId,
        operation,
        scope: getComposerControlScope(environmentId, conversationId, roomId, botId, operation),
      });
    }
  }
  return scopes;
}

export function useComposerAttention(
  store: InteractionTargetStore,
  environmentId: EnvironmentId | null,
  domain: DomainProjectionState,
) {
  const { conversations, rooms, roomMembers } = domain;
  const scopes = environmentId
    ? composerScopes(environmentId, { conversations, rooms, roomMembers })
    : [];
  return useSyncExternalStoreWithSelector<Request[], Request[]>(
    (notify) => {
      const cleanup = scopes.map(({ scope }) => store.subscribeSendState(scope, notify));
      return () => cleanup.forEach((cancel) => cancel());
    },
    (): Request[] => {
      if (!environmentId || !store.canSend(environmentId)) return [];
      const requests: Request[] = [];
      for (const target of scopes) {
        const state = store.getComposerSendState(target.scope);
        if (
          state?.phase !== "unknown" ||
          state.submission.conversationId !== target.conversationId ||
          state.submission.confirmedModelVersion !== undefined
        )
          continue;
        requests.push({ ...target, requestId: state.requestId });
      }
      return requests;
    },
    undefined,
    (requests) => requests,
    Equal.equals,
  );
}

export async function retryAttentionRequest(
  store: InteractionTargetStore,
  request: Request,
  dispatch: ComposerDispatchHandler,
) {
  const { scope, environmentId, conversationId, requestId } = request;
  const state = store.getComposerSendState(scope);
  if (
    !store.canSend(environmentId) ||
    state?.phase !== "unknown" ||
    state.requestId !== requestId ||
    state.submission.conversationId !== conversationId
  )
    return false;
  if (request.operation === "send") {
    return (await retryComposerSend(store, scope, dispatch))?.accepted === true;
  }
  await executeComposerControl({
    store,
    scope,
    environmentId,
    conversationId,
    envelope: state.submission.envelope,
    dispatch,
  });
  return store.getComposerSendState(scope)?.phase === "idle";
}

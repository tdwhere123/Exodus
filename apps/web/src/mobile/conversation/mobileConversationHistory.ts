import { useAtomValue } from "@effect/atom-react";
import {
  mergeRoomHistoryIntoProjection,
  selectSegmentBindingsForConversation,
  selectConversationReadState,
} from "@exodus/client-runtime/conversation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { threadKey } from "@exodus/client-runtime/protocol/identity";
import { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "~/connection/catalog";
import { environmentSession } from "~/environments/access";
import {
  useRoomHistoryWindow,
  liveItemsAtom,
  useTimelineQueries,
  timelineHistoryEpoch,
  timelineRetentionKey,
  timelineSessionPermissionKey,
  useTimelineWindow,
} from "~/domains/conversation/timeline/ConversationTimelineView";
import type { ResolvedMobileConversationTarget } from "./target";

const IDLE_SESSION = Atom.make(null);
const IDLE_GENERATION = Atom.make(0);
const IDLE_ENVIRONMENT = EnvironmentId.make("mobile-idle");
const IDLE_CONVERSATION = ConversationId.make("mobile-idle");

/** Mobile consumes the same permission-scoped, paged history windows as the desktop timeline. */
export function useMobileConversationHistory(input: {
  readonly environmentId: EnvironmentId | null;
  readonly target: ResolvedMobileConversationTarget;
  readonly state: DomainProjectionState;
  readonly ready: boolean;
}) {
  const { environmentId, target, state, ready } = input;
  const session = useAtomValue(
    environmentId ? environmentSession.sessionStateAtom(environmentId) : IDLE_SESSION,
  );
  const generation = useAtomValue(
    environmentId ? environmentCatalog.sessionGenerationAtom(environmentId) : IDLE_GENERATION,
  );
  const retentionKey =
    environmentId && session?._tag === "Success"
      ? timelineRetentionKey({
          environmentId,
          environmentGeneration: generation,
          sessionPermissions: timelineSessionPermissionKey(session.value),
        })
      : null;
  const queries = useTimelineQueries(
    environmentId ?? IDLE_ENVIRONMENT,
    target.conversationId ?? IDLE_CONVERSATION,
  );
  const bindings = target.conversationId
    ? selectSegmentBindingsForConversation(state, target.conversationId)
    : [];
  const liveItems = useAtomValue(
    liveItemsAtom(
      JSON.stringify({
        activeBindingId:
          bindings.find((binding) => binding.threadId === target.threadId)?.bindingId ?? null,
        bindings:
          ready && environmentId && target.kind === "main"
            ? bindings.map(({ bindingId, threadId }) => [
                bindingId,
                threadKey({ environmentId, threadId }),
              ])
            : [],
      }),
    ),
  );
  const readState =
    ready && target.conversationId
      ? selectConversationReadState(state, target.conversationId)
      : null;
  const native = useTimelineWindow({
    conversationId: target.conversationId ?? IDLE_CONVERSATION,
    enabled: ready && target.kind === "main" && target.conversationId !== null,
    visible: ready && target.kind === "main",
    queries,
    liveItems,
    committed: readState?.cursor ?? null,
    retentionKey,
    historyEpoch: timelineHistoryEpoch(bindings),
  });
  const room = useRoomHistoryWindow({
    environmentId: environmentId ?? IDLE_ENVIRONMENT,
    roomId: target.roomId,
    roomNextSeq: target.roomId ? (state.rooms[target.roomId]?.nextSeq ?? null) : null,
    liveRoomMessages: state.roomMessages,
    streamId: state.cursor?.streamId ?? null,
    retentionKey,
    visible: ready && target.kind === "room",
    readRoomHistory: queries.roomHistory,
  });
  return {
    queries,
    retentionKey,
    nativeWindow: native.window,
    readState,
    cursorItem: native.cursorItem,
    isViewingHistory:
      target.kind === "room"
        ? room.mode === "anchored" || room.hasNewer
        : native.window.mode === "anchored" || native.window.hasNewer,
    isReadBlocked: () =>
      target.kind === "room"
        ? room.pending !== null || room.failed !== null
        : native.isReadBlocked(),
    returnToLatest: () => {
      if (target.kind === "room") room.returnToLatest();
      else void native.run({ kind: "latest" });
    },
    openAnchor: (
      anchor: import("~/domains/conversation/timeline/ConversationTimelineView").TimelineAnchorTarget,
    ) => {
      if ("roomMessageKey" in anchor) {
        if (target.kind !== "room" || target.roomId === null) return;
        try {
          const key: unknown = JSON.parse(anchor.roomMessageKey);
          if (
            Array.isArray(key) &&
            key[0] === target.roomId &&
            Number.isSafeInteger(key[1]) &&
            key[1] >= 1
          )
            room.jumpToSeq(key[1]);
        } catch {
          /* Invalid room anchor has no navigation target. */
        }
      } else if (target.kind === "main") void native.run({ kind: "jump", target: anchor });
    },
    roomState: target.roomId ? mergeRoomHistoryIntoProjection(state, target.roomId, room) : state,
    history:
      target.kind === "room"
        ? {
            hasOlder: room.hasOlder,
            loading: room.pending !== null,
            failed: room.failed !== null,
            loadOlder: room.loadOlder,
            retry: room.retry,
          }
        : {
            hasOlder: native.window.hasOlder,
            loading:
              native.pending !== null ||
              (target.conversationId !== null &&
                native.window.items.length === 0 &&
                !native.settled &&
                native.failed === null),
            failed: native.failed !== null,
            loadOlder: () => {
              void native.run({ kind: "older" });
            },
            retry: () => {
              void native.run(native.failed ?? { kind: "latest" });
            },
          },
  };
}

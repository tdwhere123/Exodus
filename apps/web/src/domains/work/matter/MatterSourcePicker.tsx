import { makeTimelineRoomHistoryRequest } from "@exodus/client-runtime/conversation/timeline";
import type { ConversationId, EnvironmentId, RoomId } from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import { T } from "gt-react";
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTimelineQueries } from "~/domains/conversation/timeline/ConversationTimelineView";
import { useActiveInteractionTarget } from "~/domains/interaction/target/useInteractionTarget";
import { useExodusDomainProjection } from "~/environments/exodus";
import { SpaceStoreContext } from "~/space/spaceStore";
import { Button } from "~/ui/primitives/button";
import { OrganizeMessage } from "./MatterTimeline";

interface Choice {
  source: SourceRevisionRef;
  text: string;
}

export function MatterSourcePicker({ environmentId }: { environmentId: EnvironmentId }) {
  const store = useContext(SpaceStoreContext);
  const { viewConversationId } = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
  const activeTarget = useActiveInteractionTarget();
  const conversationId = viewConversationId ?? activeTarget?.conversationId;
  const projection = useExodusDomainProjection(environmentId, ["conversations"]);
  const conversation = conversationId && projection.state.conversations[conversationId];
  if (!conversation || projection.status !== "ready") return null;
  return (
    <RecentMessages
      key={conversation.conversationId}
      environmentId={environmentId}
      conversationId={conversation.conversationId}
      roomId={conversation.kind === "room" ? conversation.roomId : null}
    />
  );
}

function RecentMessages({
  environmentId,
  conversationId,
  roomId,
}: {
  environmentId: EnvironmentId;
  conversationId: ConversationId;
  roomId: RoomId | null;
}) {
  const store = useContext(SpaceStoreContext);
  const queries = useTimelineQueries(environmentId, conversationId);
  const request = useRef<AbortController | null>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- abort the pending history read when this conversation unmounts
  useEffect(() => () => request.current?.abort(), []);
  const [choices, setChoices] = useState<Choice[] | "loading" | "failed" | null>(null);
  const [selected, setSelected] = useState<Choice | null>(null);

  async function load() {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setChoices("loading");
    try {
      const messages: Choice[] = [];
      if (roomId) {
        const page = await queries.roomHistory?.(
          makeTimelineRoomHistoryRequest({ roomId, limit: 40 }),
          signal,
        );
        if (page?.roomId !== roomId) {
          if (!signal.aborted) setChoices("failed");
          return;
        }
        for (const message of page.messages) {
          if (message.publicationStatus === "committed" && message.bodyText?.trim()) {
            messages.push({
              source: { sourceId: message.sourceId, revision: message.revision },
              text: message.bodyText,
            });
          }
        }
      } else {
        const page = await queries.latest(signal);
        if (page && page.conversationId !== conversationId) {
          if (!signal.aborted) setChoices("failed");
          return;
        }
        for (const { item, sourceRef } of page?.items ?? []) {
          if (
            sourceRef &&
            (item.type === "user_message" ||
              (item.type === "assistant_message" && !item.streaming)) &&
            item.text.trim()
          ) {
            messages.push({ source: sourceRef, text: item.text });
          }
        }
      }
      if (!signal.aborted) setChoices(messages.reverse());
    } catch {
      if (!signal.aborted) setChoices("failed");
    }
  }

  if (selected)
    return (
      <OrganizeMessage
        environmentId={environmentId}
        {...selected}
        onOpen={(matterId) => store.addViewToResources({ kind: "matter", matterId })}
        onClose={() => setSelected(null)}
      />
    );
  return (
    <>
      <Button
        size="compact"
        variant="ghost-muted"
        disabled={choices === "loading"}
        onClick={() => void load()}
      >
        <T>Choose a recent message</T>
      </Button>
      {choices === "failed" && (
        <p role="alert">
          <T>Could not load messages.</T>
        </p>
      )}
      {Array.isArray(choices) &&
        (choices.length === 0 ? (
          <p role="status">
            <T>No recent messages to choose from.</T>
          </p>
        ) : (
          choices.map((choice) => (
            <button
              type="button"
              data-slot="matter-entry"
              key={choice.source.sourceId}
              onClick={() => setSelected(choice)}
            >
              <span className="line-clamp-2">{choice.text}</span>
            </button>
          ))
        ))}
    </>
  );
}

import { makeTimelineRoomHistoryRequest } from "@exodus/client-runtime/conversation/timeline";
import type { ConversationId, EnvironmentId, RoomId } from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import { T } from "gt-react";
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTimelineQueries } from "~/domains/conversation/timeline/ConversationTimelineView";
import { useActiveInteractionTarget } from "~/domains/interaction/target/useInteractionTarget";
import { useExodusDomainProjection } from "~/environments/exodus";
import { SpaceStoreContext } from "~/space/spaceStore";
import { useStableCallback } from "~/ui/hooks/useStableCallback";
import { Button } from "~/ui/primitives/button";
import { OrganizeMessage } from "../MatterTimeline";

interface Choice {
  source: SourceRevisionRef;
  text: string;
}

export function MatterSourcePicker({
  environmentId,
  listReady,
}: {
  environmentId: EnvironmentId;
  listReady: boolean;
}) {
  const store = useContext(SpaceStoreContext);
  const { viewConversationId } = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
  const activeTarget = useActiveInteractionTarget();
  const conversationId = viewConversationId ?? activeTarget?.conversationId;
  const projection = useExodusDomainProjection(environmentId, ["conversations"]);
  if (!conversationId) return null;
  const conversation = projection.state.conversations[conversationId];
  if (projection.status === "ready" && !conversation) return null;
  const ready = listReady && projection.status === "ready";
  return (
    <div hidden={!ready} inert={!ready} className="mx-auto max-w-[44rem]">
      <RecentMessages
        key={JSON.stringify([environmentId, conversationId])}
        ready={ready}
        environmentId={environmentId}
        conversationId={conversationId}
        roomId={conversation?.kind === "room" ? conversation.roomId : null}
      />
    </div>
  );
}

function RecentMessages({
  ready,
  environmentId,
  conversationId,
  roomId,
}: {
  ready: boolean;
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
  const [selection, setSelection] = useState<Choice[] | null>(null);
  const [preview, setPreview] = useState<Choice[]>([]);
  const [invalidated, setInvalidated] = useState(false);
  const open = useStableCallback(
    (matterId: string) => ready && store.addViewToResources({ kind: "matter", matterId }),
  );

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
        for (const { item, sourceRef, conversationId: owner } of page?.items ?? []) {
          if (
            owner === conversationId &&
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

  const [primary, ...additional] = preview;
  if (primary)
    return (
      <OrganizeMessage
        environmentId={environmentId}
        {...primary}
        additional={additional}
        onOpen={open}
        onInvalidated={() => {
          setPreview([]);
          setSelection(null);
          setInvalidated(true);
          void load();
        }}
        onClose={() => {
          setPreview([]);
          setSelection(null);
          setChoices(null);
          setInvalidated(false);
        }}
      />
    );
  return (
    <>
      {invalidated && (
        <p role="alert">
          <T>The selected messages could not be verified. Choose again from the refreshed list.</T>
        </p>
      )}
      {selection ? (
        <>
          <p>
            <T>Select the message for the matter card first, then choose other messages.</T>
          </p>
          <Button
            size="compact"
            disabled={selection.length < 2}
            onClick={() => setPreview(selection)}
          >
            <T>Review new matter</T>
          </Button>
          <Button size="compact" variant="ghost-muted" onClick={() => setSelection(null)}>
            <T>Cancel</T>
          </Button>
        </>
      ) : (
        <>
          <Button
            size="compact"
            variant="ghost-muted"
            disabled={choices === "loading"}
            onClick={() => void load()}
          >
            <T>Choose a recent message</T>
          </Button>
          {Array.isArray(choices) && choices.length > 1 && (
            <Button size="compact" variant="ghost-muted" onClick={() => setSelection([])}>
              <T>Select multiple</T>
            </Button>
          )}
        </>
      )}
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
          choices.map((choice) => {
            const index = selection?.indexOf(choice) ?? -1;
            return (
              <button
                type="button"
                data-slot="matter-entry"
                key={JSON.stringify([choice.source.sourceId, choice.source.revision])}
                aria-pressed={selection ? index >= 0 : undefined}
                disabled={selection?.length === 64 && index < 0}
                onClick={() => {
                  if (!selection) setPreview([choice]);
                  else if (index < 0) setSelection([...selection, choice]);
                  else setSelection(selection.filter((item) => item !== choice));
                }}
              >
                {selection && (
                  <span className="grid place-items-center">{index >= 0 && index + 1}</span>
                )}
                <strong className={selection ? "line-clamp-2" : "col-span-2 line-clamp-2"}>
                  {choice.text}
                </strong>
                {index === 0 && (
                  <small>
                    <T>Matter card here</T>
                  </small>
                )}
              </button>
            );
          })
        ))}
    </>
  );
}

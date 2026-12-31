import { useAtomValue } from "@effect/atom-react";
import {
  selectActiveRoomMembers,
  selectDeliveriesForMessage,
} from "@exodus/client-runtime/conversation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { RoomMessage, TimelineWindowAroundResponse } from "@exodus/contracts/conversation";
import type {
  ConversationId,
  EnvironmentId,
  RoomId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { resolveExodusMcpToolId } from "@exodus/shared/exodusMcpToolPresentation";
import { htmlRenderFromToolItem } from "@exodus/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import { Atom } from "effect/reactivity";
import { T } from "gt-react";
import { Fragment, useEffect, useEffectEvent, useState, type ReactNode } from "react";

import { environmentThreadDetails } from "~/environments/threads";
import { InlineButton } from "~/ui/primitives/button";

import { TimelineMessageAttachments } from "../../timeline/message/TimelineMessageAttachments";
import { TimelinePrivateRequestCard } from "../../timeline/requests/TimelinePrivateRequestCard";
import type { TimelineQueries } from "../../timeline/timelineQueries";

export function createRoomTimelineContentRenderer({
  state,
  roomId,
  ...content
}: Pick<
  Parameters<typeof RoomTimelineContent>[0],
  "conversationId" | "environmentId" | "readWindow" | "renderRichContent"
> & {
  readonly state: DomainProjectionState;
  readonly roomId: RoomId;
}) {
  const roomMemberIds = new Set(selectActiveRoomMembers(state, roomId).map(({ botId }) => botId));
  const membersByThread = new Map(
    Object.values(state.bindings).flatMap((binding) => {
      if (
        binding.kind !== "room_member" ||
        binding.conversationId !== content.conversationId ||
        binding.status !== "valid" ||
        !roomMemberIds.has(binding.botId)
      )
        return [];
      const bot = state.bots[binding.botId];
      return bot?.lifecycle === "active" ? [[binding.threadId, bot.name] as const] : [];
    }),
  );
  return (message: RoomMessage) => {
    const origins =
      message.author.kind === "user"
        ? selectDeliveriesForMessage(state, message.messageId).map(
            (delivery) => delivery.nativeAcceptance,
          )
        : [message.nativeSource];
    const nativeRuns = origins.flatMap((origin) =>
      origin?.runId != null && membersByThread.has(origin.threadId)
        ? [[origin.threadId, origin.runId] as const]
        : [],
    );
    if (message.author.kind !== "user" && nativeRuns.length === 0) return null;
    return (
      <RoomTimelineContent
        {...content}
        message={message}
        nativeRuns={nativeRuns}
        membersByThread={membersByThread}
      />
    );
  };
}

const roomRunContentRevision = Atom.family((key: string) => {
  const [environmentId, nativeRuns] = JSON.parse(key) as [EnvironmentId, Array<[ThreadId, RunId]>];
  return Atom.make((get) =>
    nativeRuns
      .flatMap(([threadId, runId]) =>
        get(environmentThreadDetails.timelineVisibleTurnItemsAtom({ environmentId, threadId }))
          .map(({ item }) => item)
          .filter(
            (item) =>
              item.threadId === threadId &&
              item.runId === runId &&
              (item.type === "secret_request" ||
                item.type === "link_request" ||
                (item.type === "assistant_message" && Boolean(item.attachments?.length)) ||
                (item.type === "dynamic_tool" &&
                  ((resolveExodusMcpToolId(item.toolName) === "exodus_ui" &&
                    item.output !== undefined) ||
                    htmlRenderFromToolItem(item) !== undefined))),
          )
          .map((item) => `${item.id}:${DateTime.toEpochMillis(item.updatedAt)}`),
      )
      .join("|"),
  ).pipe(Atom.setIdleTTL(0));
});

export function RoomTimelineContent({
  conversationId,
  environmentId,
  message,
  nativeRuns,
  membersByThread,
  readWindow,
  renderRichContent,
}: {
  readonly conversationId: ConversationId;
  readonly environmentId: EnvironmentId;
  readonly message: RoomMessage;
  readonly nativeRuns: ReadonlyArray<readonly [ThreadId, RunId]>;
  readonly membersByThread: ReadonlyMap<ThreadId, string>;
  readonly readWindow: TimelineQueries["windowAround"];
  readonly renderRichContent:
    | ((item: TimelineWindowAroundResponse["items"][number]) => ReactNode)
    | undefined;
}) {
  const scope = JSON.stringify([environmentId, nativeRuns]);
  const revision = useAtomValue(roomRunContentRevision(scope));
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{
    readonly scope: string;
    readonly window: TimelineWindowAroundResponse | null;
  }>();
  const { messageId } = message;
  const requestKey = JSON.stringify([conversationId, messageId, scope]);
  const read = useEffectEvent((signal: AbortSignal) =>
    readWindow({ conversationId, roomMessageId: messageId }, signal),
  );
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Re-read the bounded Room row when its native request or rich-content items change.
  useEffect(() => {
    const controller = new AbortController();
    void read(controller.signal).then(
      (window) => {
        if (!controller.signal.aborted) setResult({ scope: requestKey, window });
      },
      () => {
        if (!controller.signal.aborted) setResult({ scope: requestKey, window: null });
      },
    );
    return () => controller.abort();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Native item changes and explicit retries invalidate the current read.
  }, [requestKey, revision, retry]);
  if (result?.scope !== requestKey) return null;
  if (result.window === null) {
    return (
      <InlineButton onClick={() => setRetry((value) => value + 1)}>
        <T>Message content unavailable. Retry</T>
      </InlineButton>
    );
  }
  return (
    <>
      <TimelineMessageAttachments
        attachments={result.window.roomAttachments}
        environmentId={environmentId}
        previewAvailable={result.window.roomAttachmentsReady === true}
      />
      {result.window.items.map((row) => {
        const member = membersByThread.get(row.threadId);
        if (member === undefined) return null;
        const { item } = row;
        if (item.type === "assistant_message") {
          return (
            <TimelineMessageAttachments
              key={row.turnItemId}
              attachments={item.attachments}
              revealImages
              environmentId={environmentId}
            />
          );
        }
        if (item.type === "secret_request" || item.type === "link_request") {
          return (
            <section key={row.turnItemId} aria-label={member}>
              <span data-slot="conversation-timeline-author-name">{member}</span>
              <TimelinePrivateRequestCard row={row} environmentId={environmentId} />
            </section>
          );
        }
        return <Fragment key={row.turnItemId}>{renderRichContent?.(row)}</Fragment>;
      })}
    </>
  );
}

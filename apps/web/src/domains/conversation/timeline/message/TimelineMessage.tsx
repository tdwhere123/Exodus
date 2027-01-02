import type { AcceptedComposerHandoff } from "@exodus/client-runtime/conversation/composer";
import {
  MessageActionTarget,
  MessageDocumentAction,
  MessageFeedAction,
} from "../../history/SelectedMessageActions";
import { MatterMessage } from "~/domains/work/matter/MatterTimeline";
import { FolderSimple } from "~/ui/icons";
import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import type { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useGT } from "gt-react";
import { type ReactNode } from "react";
import {
  InlineSelectionRoot,
  messageInlineSelectionSource,
} from "~/domains/interaction/selection/InlineSelectionRoot";
import { ConnectedMessageReadAloud } from "~/domains/interaction/voice/playback/messageVoiceAction";
import { useAssistantMessageText } from "~/environments/entities";
import ChatMarkdown from "../../markdown/blocks/ChatMarkdown";
import { HistoryCitationOrigin } from "../../markdown/pipeline/markdownHostContext";
import { TimelineMessageAttachments } from "./TimelineMessageAttachments";
import { useRoomReplyInk } from "../live/useStreamInk";
import { useSmoothedStreamText } from "../live/StreamTextSmoother";
export function TimelineAcceptedSend({ handoff }: { readonly handoff: AcceptedComposerHandoff }) {
  const gt = useGT();
  return (
    <article
      data-slot="conversation-timeline-message"
      data-author="user"
      data-accepted-send={handoff.requestId}
      aria-label={gt("Your message")}
    >
      {handoff.replyToMessageId !== undefined && (
        <div data-slot="conversation-timeline-parent">
          <span>{gt("Reply")}</span>
        </div>
      )}
      <TimelineMessageAttachments
        attachments={handoff.attachments}
        environmentId={null}
        previewAvailable={false}
      />
      {handoff.text ? <ChatMarkdown text={handoff.text} cwd={undefined} /> : null}
    </article>
  );
}

export function TimelineMessage({
  row,
  latestKey,
  environmentId,
  selectedCommittedTurn,
  selectionConversationId,
  visible,
}: {
  readonly row: TimelineWindowItem;
  readonly visible: boolean;
  readonly latestKey: string | undefined;
  readonly environmentId: EnvironmentId | null;
  readonly selectedCommittedTurn: TimelineWindowItem | null | undefined;
  readonly selectionConversationId: ConversationId | undefined;
}) {
  const item = row.item;
  const gt = useGT();
  const ref = environmentId === null ? null : { environmentId, threadId: row.threadId };
  const streaming = item.type === "assistant_message" && item.streaming;
  const liveText = useAssistantMessageText(
    visible && streaming ? ref : null,
    visible && streaming ? row.turnItemId : undefined,
  );
  const rawText =
    item.type === "user_message" || item.type === "assistant_message"
      ? (liveText ?? (item.text || row.textPreview))
      : "";
  const stream = useSmoothedStreamText(rawText, streaming, visible);
  if (item.type !== "user_message" && item.type !== "assistant_message") return null;

  // Project-less sessions keep cwd undefined so markdown never triggers Git/workspace probes.
  const messageCwd =
    row.projectId !== null
      ? (row.runLocation?.acceptedCwd ?? row.runLocation?.started?.cwd ?? undefined)
      : undefined;
  const label = item.type === "user_message" ? gt("Your message") : gt("Assistant message");
  const selected =
    selectedCommittedTurn != null &&
    selectedCommittedTurn.turnItemId === row.turnItemId &&
    selectedCommittedTurn.bindingId === row.bindingId;
  return (
    <>
      <article
        data-slot="conversation-timeline-message"
        data-timeline-latest={latestKey}
        data-author={item.type === "user_message" ? "user" : "assistant"}
        data-selected={selected ? "true" : undefined}
        aria-label={label}
      >
        <TimelineMessageAttachments
          attachments={item.attachments}
          revealImages={item.type === "assistant_message"}
          environmentId={environmentId}
          cwd={messageCwd}
        />
        {rawText ? (
          <MessageText
            conversationId={selectionConversationId}
            anchor={row.messageId || row.turnItemId}
            messageLocation={{ bindingId: row.bindingId, turnItemId: row.turnItemId }}
            text={rawText}
            label={label}
          >
            <ChatMarkdown
              cwd={messageCwd}
              threadRef={ref ?? undefined}
              environmentId={environmentId ?? undefined}
              text={stream.text}
              rootRef={stream.rootRef}
              isStreaming={item.type === "assistant_message" ? streaming : undefined}
            />
          </MessageText>
        ) : null}
        {item.type === "assistant_message" &&
        !streaming &&
        environmentId !== null &&
        item.text.trim() ? (
          <ConnectedMessageReadAloud
            environmentId={environmentId}
            bindingId={row.bindingId}
            conversationId={row.conversationId}
            threadId={row.threadId}
            generation={row.bindingGeneration}
            runId={row.runId}
            text={item.text}
            visible={visible}
          />
        ) : null}
      </article>
      {row.sourceRef && !streaming && rawText.trim() && (
        <MatterMessage
          key={row.sourceRef.sourceId + ":" + row.sourceRef.revision}
          source={row.sourceRef}
          text={rawText}
          selected={selected}
        />
      )}
      {selected && (
        <div
          data-slot="selected-message-tools"
          data-author={item.type === "user_message" ? "user" : "assistant"}
        >
          {row.runLocation && (
            <details
              key={row.turnItemId}
              onToggle={({ currentTarget }) => {
                if (currentTarget.open)
                  currentTarget
                    .closest("[data-slot=selected-message-tools]")
                    ?.scrollIntoView({ block: "nearest", inline: "nearest" });
              }}
            >
              <summary>
                <FolderSimple size={13} aria-hidden />
                {gt("Work location for this message")}
              </summary>
              <dl data-slot="timeline-run-location">
                <dt>{gt("Accepted directory")}</dt>
                <dd>
                  <bdi>{row.runLocation.acceptedCwd ?? gt("Unknown")}</bdi>
                </dd>
                <dt>{gt("Run started in")}</dt>
                <dd>
                  {row.runLocation.started ? (
                    <bdi>
                      {row.runLocation.started.host} · {row.runLocation.started.cwd}
                    </bdi>
                  ) : (
                    gt("Unknown")
                  )}
                </dd>
              </dl>
            </details>
          )}
          {environmentId && row.sourceRef && !streaming && rawText.trim() && (
            <MessageDocumentAction environmentId={environmentId} source={row.sourceRef} />
          )}
          {visible && environmentId && !streaming && (
            <MessageFeedAction environmentId={environmentId} text={rawText} />
          )}
          <MessageActionTarget />
        </div>
      )}
    </>
  );
}

export function SmoothedChatMarkdown({
  inkDuration,
  text,
  streaming,
  environmentId,
  cwd,
  visible,
}: {
  readonly text: string;
  readonly inkDuration?: number | undefined;
  readonly streaming: boolean | undefined;
  readonly environmentId: EnvironmentId | undefined;
  readonly cwd?: string | undefined;
  readonly visible: boolean;
}) {
  const stream = useSmoothedStreamText(text, streaming === true, visible);
  useRoomReplyInk(stream.rootRef, inkDuration, text);
  return (
    <ChatMarkdown
      cwd={cwd}
      text={stream.text}
      rootRef={stream.rootRef}
      environmentId={environmentId}
      isStreaming={streaming}
    />
  );
}

export function MessageText({
  conversationId,
  messageLocation,
  anchor,
  text,
  label,
  children,
}: {
  readonly conversationId: ConversationId | undefined;
  readonly anchor: string;
  readonly messageLocation?: Pick<TimelineWindowItem, "bindingId" | "turnItemId">;
  readonly text: string;
  readonly label: string;
  readonly children: ReactNode;
}) {
  const trimmed = anchor.trim();
  if (!conversationId || trimmed.length === 0 || text.trim().length === 0) return children;
  return (
    <InlineSelectionRoot
      source={messageInlineSelectionSource({
        conversationId,
        anchor: trimmed,
        messageLocation,
        label,
        getText: () => text,
      })}
    >
      <HistoryCitationOrigin
        value={
          messageLocation
            ? { conversationId, ...messageLocation }
            : { conversationId, messageId: trimmed }
        }
      >
        {children}
      </HistoryCitationOrigin>
    </InlineSelectionRoot>
  );
}

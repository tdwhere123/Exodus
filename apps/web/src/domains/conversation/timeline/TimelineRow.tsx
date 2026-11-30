import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import type { ReactNode } from "react";

import { useAssistantMessageText } from "~/state/entities";
import { InlineButton } from "~/ui/primitives/button";

import { TimelineHandoffDivider } from "../handoff/TimelineHandoffDivider";
import { TurnChangeCapsule } from "../handoff/TurnChangeCapsule";
import ChatMarkdown from "../markdown/blocks/ChatMarkdown";
import { ConversationToolTrace, type ToolTraceStep } from "../trace/ConversationToolTrace";
import type { TimelineAnchorTarget, TimelineDiffTarget, TimelineDisplayRow } from "./timelineState";

interface TimelineRowProps {
  readonly row: TimelineDisplayRow;
  readonly latestKey?: string | undefined;
  readonly environmentId: EnvironmentId | null;
  readonly onOpenAnchor: (target: TimelineAnchorTarget) => void;
  readonly onJumpToDiff?: ((target: TimelineDiffTarget) => void) | undefined;
  readonly renderRichContentSlot?: ((item: TimelineWindowItem) => ReactNode) | undefined;
}

function Message({
  row,
  latestKey,
  environmentId,
}: {
  readonly row: TimelineWindowItem;
  readonly latestKey: string | undefined;
  readonly environmentId: EnvironmentId | null;
}) {
  const item = row.item;
  const gt = useGT();
  const ref = environmentId === null ? null : { environmentId, threadId: row.threadId };
  const streaming = item.type === "assistant_message" && item.streaming;
  const liveText = useAssistantMessageText(
    streaming ? ref : null,
    streaming ? row.turnItemId : undefined,
  );
  if (item.type !== "user_message" && item.type !== "assistant_message") return null;
  return (
    <article
      data-slot="conversation-timeline-message"
      data-timeline-latest={latestKey}
      data-author={item.type === "user_message" ? "user" : "assistant"}
      aria-label={item.type === "user_message" ? gt("Your message") : gt("Assistant message")}
    >
      <ChatMarkdown
        cwd={undefined}
        threadRef={ref ?? undefined}
        environmentId={environmentId ?? undefined}
        text={liveText ?? (item.text || row.textPreview)}
        isStreaming={streaming}
      />
    </article>
  );
}

function ToolRow({ row }: { readonly row: TimelineWindowItem }) {
  const gt = useGT();
  const item = row.item;
  let kind: ToolTraceStep["kind"];
  let label: string;
  let detail: string | undefined;
  let monoOutput: string | undefined;
  switch (item.type) {
    case "reasoning":
      kind = "thinking";
      label = gt("Reasoning");
      detail = item.text;
      break;
    case "command_execution":
      kind = "command";
      label = gt("Command");
      detail = item.input;
      monoOutput = item.output;
      break;
    case "file_change":
      kind = "edit";
      label = gt("Changed {path}", { path: item.fileName });
      break;
    case "file_search":
    case "web_search":
      kind = "search";
      label = gt("Search");
      detail = item.type === "file_search" ? item.pattern : item.patterns?.join(", ");
      break;
    case "dynamic_tool":
      kind = "command";
      label = gt("Tool call");
      detail = row.textPreview || undefined;
      break;
    case "subagent":
      kind = "delegate";
      label = gt("Delegated work");
      detail = item.prompt;
      break;
    default:
      return row.textPreview ? (
        <p data-slot="conversation-timeline-notice">{row.textPreview}</p>
      ) : null;
  }

  const running =
    item.status === "pending" ||
    item.status === "running" ||
    item.status === "waiting" ||
    (item.type === "reasoning" && item.streaming);
  const failed =
    item.status === "failed" || (item.type === "command_execution" && item.outputIndicatesFailure);
  const status = running
    ? "running"
    : failed
      ? "error"
      : item.status === "completed"
        ? "done"
        : undefined;
  const summary =
    item.status === "interrupted"
      ? gt("{label} · Interrupted", { label })
      : item.status === "cancelled"
        ? gt("{label} · Cancelled", { label })
        : label;
  return (
    <ConversationToolTrace
      summary={summary}
      {...(status ? { status } : {})}
      steps={[
        {
          id: row.turnItemId,
          kind,
          label,
          ...(detail ? { detail } : {}),
          ...(monoOutput ? { monoOutput } : {}),
          ...(status ? { status } : {}),
        },
      ]}
      separator
    />
  );
}

export function TimelineRow({
  row,
  latestKey,
  environmentId,
  onOpenAnchor,
  onJumpToDiff,
  renderRichContentSlot,
}: TimelineRowProps) {
  const gt = useGT();
  switch (row.kind) {
    case "handoff": {
      const { handoff, source, item } = row;
      return (
        <>
          {handoff.kind !== "chapter" && source ? (
            <TimelineHandoffDivider
              {...handoff}
              handoffItems={[
                {
                  id: row.key,
                  kind: "recent",
                  label: gt("Earlier message in the previous session"),
                  preview: source.preview,
                  onJumpToSource: () => onOpenAnchor(source.target),
                },
              ]}
            />
          ) : (
            <TimelineHandoffDivider {...handoff} />
          )}
          {item && renderRichContentSlot?.(item)}
        </>
      );
    }
    case "changes": {
      const { item, fileCount, additions, deletions, files } = row.changes;
      if (!onJumpToDiff) {
        return (
          <p data-slot="conversation-timeline-notice">
            {fileCount === 1
              ? gt("1 file changed")
              : gt("{count} files changed", { count: fileCount })}
          </p>
        );
      }
      return (
        <TurnChangeCapsule
          fileCount={fileCount}
          additions={additions}
          deletions={deletions}
          files={files}
          onOpenDiff={(path) => onJumpToDiff({ item, ...(path === undefined ? {} : { path }) })}
        />
      );
    }
    case "room": {
      const { message } = row;
      return (
        <article
          data-slot="conversation-timeline-message"
          data-author={message.author.kind}
          data-timeline-latest={latestKey}
        >
          <ChatMarkdown
            cwd={undefined}
            text={message.bodyText}
            environmentId={environmentId ?? undefined}
            isStreaming={message.publicationStatus === "publishing"}
          />
        </article>
      );
    }
    case "item": {
      const { item } = row;
      const turn = item.item;
      return (
        <>
          {turn.type === "user_message" || turn.type === "assistant_message" ? (
            <Message row={item} latestKey={latestKey} environmentId={environmentId} />
          ) : (
            <ToolRow row={item} />
          )}
          {renderRichContentSlot?.(item)}
        </>
      );
    }
  }
}

export function TimelineUnreadDivider({
  markAllRead,
  disabled,
}: {
  readonly markAllRead: () => void;
  readonly disabled: boolean;
}) {
  return (
    <div data-slot="conversation-timeline-unread">
      <span>
        <T>Unread messages</T>
      </span>
      <InlineButton tone="muted" onClick={markAllRead} disabled={disabled}>
        <T>Mark all read</T>
      </InlineButton>
    </div>
  );
}

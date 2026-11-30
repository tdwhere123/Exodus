import { RoomMessage } from "@exodus/contracts/conversation";
import {
  AnchorId,
  BotId,
  PositiveInt,
  Revision,
  RoomId,
  RuntimeRequestId,
  SourceId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, expect, it, vi } from "vite-plus/test";

import { ConversationEmptyState } from "~/domains/conversation/timeline/ConversationEmptyState";
import {
  ConversationTimelineContent,
  type TimelineSlotControls,
} from "~/domains/conversation/timeline/ConversationTimelineView";
import { TimelineRow } from "~/domains/conversation/timeline/TimelineRow";
import { conversationId, firstBinding, timelineItem, turnItemBase } from "./timeline.test-fixtures";

vi.mock("~/domains/conversation/timeline/timelineQueries", () => ({ useTimelineQueries: vi.fn() }));
vi.mock("~/state/environments", () => ({ usePrimaryEnvironmentId: vi.fn() }));
vi.mock("~/state/exodus", () => ({}));
vi.mock("~/state/entities", () => ({ useAssistantMessageText: () => undefined }));
vi.mock("~/state/threads", () => ({}));
vi.mock("~/domains/conversation/markdown/blocks/ChatMarkdown", () => ({
  default: ({ text }: { readonly text: string }) => <p>{text}</p>,
}));

beforeAll(async () => {
  await initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });
});

type ContentProps = ComponentProps<typeof ConversationTimelineContent>;

function markup(source: ContentProps["source"], props: Partial<ContentProps> = {}) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <ConversationTimelineContent
        conversationId={conversationId}
        environmentId={null}
        visible
        source={source}
        readState={null}
        dispatch={vi.fn()}
        requestId={() => "request"}
        renderHeader={() => <header>Conversation header</header>}
        renderComposer={() => <footer>Composer slot</footer>}
        {...props}
      />
    </GTProvider>,
  );
}

it("renders loading, unbound, empty, and error states with the surrounding slots and never falls through to valid-empty", () => {
  const loading = markup({ kind: "loading" });
  expect(loading).toContain('data-timeline-state="loading"');
  expect(loading).toContain('data-timeline-source-status="loading"');
  expect(loading).toContain("Loading conversation");
  expect(loading).toContain("Conversation header");
  expect(loading).toContain("Composer slot");
  expect(loading).not.toContain("No messages yet.");

  const unbound = markup(
    { kind: "unbound" },
    { emptyState: <ConversationEmptyState botName="Mira" /> },
  );
  expect(unbound).toContain('data-timeline-state="unbound"');
  expect(unbound).toContain('data-timeline-source-status="unbound"');
  expect(unbound).toContain("active session");
  expect(unbound).not.toContain("No messages yet.");
  expect(unbound).not.toContain('data-slot="conversation-empty"');

  const nativeLoading = markup(
    {
      kind: "native",
      queries: { latest: vi.fn(), windowAround: vi.fn() },
      hasActiveBinding: true,
      activeThreadState: { kind: "loading" },
    },
    { emptyState: <ConversationEmptyState botName="Mira" /> },
  );
  expect(nativeLoading).toContain('data-timeline-source-status="loading"');
  expect(nativeLoading).not.toContain('data-slot="conversation-empty"');

  const nativeError = markup(
    {
      kind: "native",
      queries: { latest: vi.fn(), windowAround: vi.fn() },
      hasActiveBinding: true,
      activeThreadState: { kind: "error", message: "Stream failed" },
      onRetryActiveThread: vi.fn(),
    },
    { emptyState: <ConversationEmptyState botName="Mira" /> },
  );
  expect(nativeError).toContain('data-timeline-source-status="error"');
  expect(nativeError).toContain("Could not load the conversation.");
  expect(nativeError).toContain("Retry");
  expect(nativeError).not.toContain('data-slot="conversation-empty"');

  const empty = markup({ kind: "room", messages: [] });
  expect(empty).toContain('data-timeline-state="empty"');
  expect(empty).toContain('data-timeline-source-status="valid-empty"');
  expect(empty).toContain("No messages yet.");

  const error = markup({ kind: "error" });
  expect(error).toContain('data-timeline-state="error"');
  expect(error).toContain('data-timeline-source-status="error"');
  expect(error).toContain("Could not load the conversation.");
});

it("renders the first-meeting empty stage with a custom portrait slot or fallback monogram", () => {
  const withPortrait = markup(
    { kind: "room", messages: [] },
    {
      emptyState: (
        <ConversationEmptyState botName="Mira" portrait={<div data-testid="custom-portrait" />} />
      ),
    },
  );
  expect(withPortrait).toContain('data-slot="conversation-empty"');
  expect(withPortrait).toContain('data-testid="custom-portrait"');
  expect(withPortrait).toContain("Mira");
  expect(withPortrait).not.toContain("No messages yet.");

  const withFallback = markup(
    { kind: "room", messages: [] },
    { emptyState: <ConversationEmptyState botName="Mira" /> },
  );
  expect(withFallback).toContain('data-slot="conversation-empty-monogram"');
  expect(withFallback).toContain(">M<");
});

it("hands every slot render function the same timeline controls", () => {
  const seen: TimelineSlotControls[] = [];
  const slot = (label: string) => (controls: TimelineSlotControls) => {
    seen.push(controls);
    return <span>{label}</span>;
  };
  const html = markup(
    { kind: "room", messages: [] },
    {
      renderHeader: slot("Header"),
      renderBranchRail: slot("Rail"),
      renderComposer: slot("Composer"),
    },
  );
  expect(html).toContain("Header");
  expect(html).toContain("Rail");
  expect(html).toContain("Composer");
  expect(seen).toHaveLength(3);
  expect(new Set(seen).size).toBe(1);
  expect(seen[0]).toMatchObject({
    isViewingHistory: false,
    items: [],
    ruler: null,
    searchTransport: null,
  });
  expect(html).toContain('data-slot="composer-veil"');
  expect(html).toContain('data-slot="conversation-timeline-composer"');
});

it("renders distinct visible and accessible author attribution for committed Room Bot messages", () => {
  const roomId = RoomId.make("room-design");
  const miraId = BotId.make("bot-mira");
  const linId = BotId.make("bot-lin");
  const names: Record<string, string> = { [miraId]: "Mira", [linId]: "Lin" };
  const makeRoomMessage = (seq: number, botId: BotId, bodyText: string): RoomMessage => ({
    messageId: RoomMessage.fields.messageId.make(`msg-${seq}`),
    roomId,
    seq: PositiveInt.make(seq),
    author: { kind: "bot", botId },
    sourceId: SourceId.make(`room-msg:${seq}`),
    revision: Revision.make(1),
    publicationStatus: "committed",
    replyToMessageId: null,
    mentions: [],
    bodyText,
    nativeSource: null,
    createdAt: "2026-11-30T10:00:00.000Z",
    updatedAt: "2026-11-30T10:00:00.000Z",
  });

  const html = renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <TimelineRow
        row={{ kind: "room", key: "m1", message: makeRoomMessage(1, miraId, "Draft from Mira") }}
        environmentId={null}
        resolveRoomBotName={(id) => names[id]}
        onOpenAnchor={vi.fn()}
      />
      <TimelineRow
        row={{ kind: "room", key: "m2", message: makeRoomMessage(2, linId, "Review from Lin") }}
        environmentId={null}
        resolveRoomBotName={(id) => names[id]}
        onOpenAnchor={vi.fn()}
      />
    </GTProvider>,
  );

  expect(html).toContain('data-slot="conversation-timeline-author-name">Mira<');
  expect(html).toContain('aria-label="Message from Mira"');
  expect(html).toContain('data-slot="conversation-timeline-author-name">Lin<');
  expect(html).toContain('aria-label="Message from Lin"');
});

it("renders inline worker delegation slots, runtime approval/question cards, and committed per-message actions", () => {
  const committedReply = timelineItem("reply-1", 1, firstBinding, { text: "Committed answer" });
  const streamingReply = timelineItem("reply-2", 2, firstBinding, {
    text: "Streaming...",
    streaming: true,
    status: "running",
  });
  const approvalRow = {
    ...timelineItem("approval-1", 3, firstBinding),
    item: {
      ...turnItemBase("approval-1", 3, firstBinding),
      type: "approval_request" as const,
      status: "waiting" as const,
      requestId: RuntimeRequestId.make("req-approval-1"),
      requestKind: "command" as const,
      title: "Run database migration",
      prompt: "Allow executing migrate.sql?",
      appName: "Postgres",
    },
  };
  const questionRow = {
    ...timelineItem("question-1", 4, firstBinding),
    item: {
      ...turnItemBase("question-1", 4, firstBinding),
      type: "user_input_request" as const,
      status: "waiting" as const,
      requestId: RuntimeRequestId.make("req-question-1"),
      title: "Choose deployment target",
      questions: [
        {
          id: "target",
          header: "Target",
          question: "Which environment should we deploy to?",
          options: [{ label: "Staging", value: "staging", description: "Pre-production" }],
          multiSelect: false,
          allowCustomAnswer: true,
        },
      ],
    },
  };

  const html = renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <TimelineRow
        row={{ kind: "item", key: "k1", item: committedReply }}
        environmentId={null}
        onOpenAnchor={vi.fn()}
        onMarkChapterHere={vi.fn()}
        onForkFromHere={vi.fn()}
      />
      <TimelineRow
        row={{ kind: "item", key: "k2", item: streamingReply }}
        environmentId={null}
        onOpenAnchor={vi.fn()}
        onMarkChapterHere={vi.fn()}
        onForkFromHere={vi.fn()}
      />
      <TimelineRow
        row={{ kind: "item", key: "k3", item: approvalRow }}
        environmentId={null}
        onOpenAnchor={vi.fn()}
        onRespondApproval={vi.fn()}
      />
      <TimelineRow
        row={{ kind: "item", key: "k4", item: questionRow }}
        environmentId={null}
        onOpenAnchor={vi.fn()}
        onRespondUserInput={vi.fn()}
      />
      <TimelineRow
        row={{
          kind: "worker-group",
          key: "w1",
          bindingId: firstBinding,
          anchors: [
            {
              anchorId: AnchorId.make("w-anchor"),
              conversationId,
              bindingId: firstBinding,
              threadId: committedReply.threadId,
              projectId: null,
              turnItemId: committedReply.turnItemId,
              displayOrder: committedReply.displayOrder,
              kind: "worker_dispatch",
              title: "Worker",
              anchoredAt: committedReply.createdAt,
              workItemId: WorkItemId.make("work-1"),
              responsibleBotId: BotId.make("bot-alpha"),
              workStatus: "running",
              waitingReason: null,
            },
          ],
        }}
        environmentId={null}
        onOpenAnchor={vi.fn()}
        renderWorkerDelegationSlot={({ bindingId }) => (
          <div data-testid="worker-slot" data-binding={bindingId} />
        )}
      />
    </GTProvider>,
  );

  expect(html.match(/data-slot="conversation-timeline-message-actions"/g)).toHaveLength(1);
  expect(html).toContain("Mark chapter here");
  expect(html).toContain("Fork from here");
  expect(html).toContain('data-slot="timeline-runtime-request" data-request-kind="approval"');
  expect(html).toContain("Approve");
  expect(html).toContain("Deny");
  expect(html).toContain('data-slot="timeline-runtime-request" data-request-kind="user_input"');
  expect(html).toContain("Send answer");
  expect(html).toContain(`data-testid="worker-slot" data-binding="${firstBinding}"`);
});

it("renders Cancelled/Failed/Closed rather than Answered for non-answered terminal user_input_request items", () => {
  const makeQuestionRow = (
    id: string,
    status: "cancelled" | "failed" | "completed",
    questionAnswer?: {
      readonly requestId: string;
      readonly answers: Record<string, unknown>;
      readonly attachmentsByQuestionId: Record<string, never[]>;
    },
  ) => ({
    ...timelineItem(id, 5, firstBinding),
    item: {
      ...turnItemBase(id, 5, firstBinding),
      type: "user_input_request" as const,
      status,
      requestId: RuntimeRequestId.make(`req-${id}`),
      title: `Question ${id}`,
      questions: [
        {
          id: "q1",
          header: "Choice",
          question: "Continue?",
          options: [{ label: "Yes", description: "Proceed", value: "yes" }],
          multiSelect: false,
          allowCustomAnswer: false,
        },
      ],
      ...(questionAnswer ? { questionAnswer } : {}),
    },
  });

  const cancelledHtml = renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <TimelineRow
        row={{ kind: "item", key: "qc", item: makeQuestionRow("cancelled", "cancelled") }}
        environmentId={null}
        onOpenAnchor={vi.fn()}
      />
    </GTProvider>,
  );
  expect(cancelledHtml).toContain('data-request-status="cancelled"');
  expect(cancelledHtml).toContain("Cancelled");
  expect(cancelledHtml).not.toContain("Answered");

  const failedHtml = renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <TimelineRow
        row={{ kind: "item", key: "qf", item: makeQuestionRow("failed", "failed") }}
        environmentId={null}
        onOpenAnchor={vi.fn()}
      />
    </GTProvider>,
  );
  expect(failedHtml).toContain('data-request-status="failed"');
  expect(failedHtml).toContain("Failed");
  expect(failedHtml).not.toContain("Answered");

  const completedWithoutAnswerHtml = renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <TimelineRow
        row={{ kind: "item", key: "qempty", item: makeQuestionRow("empty", "completed") }}
        environmentId={null}
        onOpenAnchor={vi.fn()}
      />
    </GTProvider>,
  );
  expect(completedWithoutAnswerHtml).toContain('data-request-status="closed"');
  expect(completedWithoutAnswerHtml).toContain("Closed");
  expect(completedWithoutAnswerHtml).not.toContain("Answered");

  const answeredHtml = renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <TimelineRow
        row={{
          kind: "item",
          key: "qa",
          item: makeQuestionRow("answered", "completed", {
            requestId: "req-answered",
            answers: { q1: "yes" },
            attachmentsByQuestionId: {},
          }),
        }}
        environmentId={null}
        onOpenAnchor={vi.fn()}
      />
    </GTProvider>,
  );
  expect(answeredHtml).toContain('data-request-status="answered"');
  expect(answeredHtml).toContain("Answered");
});

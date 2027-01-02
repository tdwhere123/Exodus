import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@exodus/client-runtime/execution";
import {
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import { RoomMessage } from "@exodus/contracts/conversation";
import {
  AnchorId,
  BindingId,
  BotId,
  ConversationId,
  EnvironmentId,
  EntityVersion,
  IsoDateTime,
  PositiveInt,
  Revision,
  RoomId,
  RuntimeRequestId,
  SourceId,
  ThreadId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";

import { ConversationEmptyState } from "~/domains/conversation/timeline/ConversationEmptyState";
import {
  ConnectedConversationTimeline,
  ConversationTimelineContent,
  useTimelineRuntimeRequestResponder,
  type TimelineSlotControls,
} from "~/domains/conversation/timeline/ConversationTimelineView";
import { TimelineRow } from "~/domains/conversation/timeline/TimelineRow";
import type { TimelineRuntimeRequestRespondHandler } from "~/domains/conversation/timeline/TimelineRuntimeRequestCard";
import { ensureDefaultTimelineL1Cards } from "~/domains/conversation/rich-content/registerTimelineL1Cards";
import { defaultRichContentRegistry } from "~/domains/conversation/rich-content/registry/richContentRegistry";
import { conversationId, firstBinding, timelineItem, turnItemBase } from "./timeline.test-fixtures";
import { clearRetainedTimelineWindows } from "~/domains/conversation/timeline/useTimelineWindow";

const mockedTimeline = vi.hoisted(() => ({
  atomCommand: vi.fn(async () => ({ _tag: "Success" as const, value: undefined })),
  contentSpy: vi.fn<(props: Record<string, unknown>) => void>(),
  domainState: null as DomainProjectionState | null,
}));

vi.mock("~/domains/conversation/timeline/ConversationTimelineContent", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("~/domains/conversation/timeline/ConversationTimelineContent")
    >();
  return {
    ...actual,
    ConversationTimelineContent: vi.fn(
      (props: ComponentProps<typeof actual.ConversationTimelineContent>) => {
        mockedTimeline.contentSpy(props as unknown as Record<string, unknown>);
        return <actual.ConversationTimelineContent {...props} />;
      },
    ),
  };
});

vi.mock("@effect/atom-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@effect/atom-react")>()),
  // Conversation slices are computed by the exodus mock below; other atoms read as empty.
  useAtomValue: (atom: unknown) =>
    typeof atom === "object" && atom !== null && "conversationSlice" in atom
      ? atom.conversationSlice
      : [],
}));
vi.mock("~/domains/conversation/timeline/timelineQueries", () => ({
  useTimelineQueries: () => ({
    loadBefore: vi.fn(async () => ({ items: [], hasOlder: false })),
    loadAround: vi.fn(async () => ({ items: [], hasOlder: false, hasNewer: false })),
    loadLatest: vi.fn(async () => ({ items: [], hasOlder: false })),
    searchTransport: vi.fn(),
  }),
}));
vi.mock("~/environments/access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/environments/access")>()),
  mintPeerPairingCode: {},
}));
vi.mock("~/environments/environments", () => ({
  peerLinksEnvironment: { list: vi.fn(), answerRequest: {} },
  useEnvironments: () => ({ environments: [] }),
  usePrimaryEnvironmentId: vi.fn(),
  useRetainedRelayEnvironments: () => new Map(),
}));
vi.mock("~/environments/server", () => ({
  serverEnvironment: { configValueAtom: vi.fn(), answerSecretRequest: {} },
}));
vi.mock("~/environments/exodus", () => ({
  exodusStreams: {},
  makeConversationDomainSlice:
    (_label: string, select: (p: unknown, id: unknown) => unknown) =>
    (_environmentId: unknown, conversationId: unknown) => ({
      conversationSlice: select(
        {
          state: mockedTimeline.domainState ?? emptyDomainProjectionState,
          ...(mockedTimeline.domainState ? { status: "ready" } : {}),
        },
        conversationId,
      ),
    }),
  newExodusRequestId: () => "cmd-req-1",
  readExodusDomainProjection: () => emptyDomainProjectionState,
  useExodusDispatchCommand: () => vi.fn(),
  useExodusDomainProjection: () => ({ state: emptyDomainProjectionState }),
}));
vi.mock("~/environments/entities", () => ({
  useAssistantMessageText: () => undefined,
  useProjects: () => [],
}));
vi.mock("~/environments/threads", () => ({
  environmentThreadDetails: { stateAtom: vi.fn() },
  useEnvironmentThread: () => EMPTY_ENVIRONMENT_THREAD_STATE,
}));
vi.mock("~/rpc/atomHooks", () => ({
  useAtomCommand: () => mockedTimeline.atomCommand,
}));
vi.mock("~/domains/conversation/markdown/blocks/ChatMarkdown", () => ({
  default: ({ text }: { readonly text: string }) => <p>{text}</p>,
}));

beforeAll(async () => {
  await initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });
});

beforeEach(() => {
  clearRetainedTimelineWindows();
  mockedTimeline.atomCommand.mockReset();
  mockedTimeline.atomCommand.mockResolvedValue({ _tag: "Success", value: undefined });
  mockedTimeline.contentSpy.mockReset();
  mockedTimeline.domainState = null;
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

  const unboundWithWelcome = markup(
    { kind: "unbound" },
    { emptyState: <ConversationEmptyState botName="Mira" /> },
  );
  expect(unboundWithWelcome).toContain('data-timeline-state="unbound"');
  expect(unboundWithWelcome).toContain('data-timeline-source-status="unbound"');
  expect(unboundWithWelcome).toContain('data-slot="conversation-empty"');
  expect(unboundWithWelcome).toContain("Mira");
  expect(unboundWithWelcome).not.toContain("active session");
  expect(unboundWithWelcome).not.toContain("No messages yet.");

  const unboundFallback = markup({ kind: "unbound" });
  expect(unboundFallback).toContain('data-timeline-state="unbound"');
  expect(unboundFallback).toContain('data-timeline-source-status="unbound"');
  expect(unboundFallback).toContain("active session");
  expect(unboundFallback).not.toContain("No messages yet.");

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

  const roomWelcome = markup(
    { kind: "room", messages: [] },
    { emptyState: <ConversationEmptyState kind="room" botName="Design Studio" /> },
  );
  expect(roomWelcome).toContain('data-slot="conversation-empty"');
  expect(roomWelcome).toContain('data-empty-kind="room"');
  expect(roomWelcome).toContain('aria-label="Design Studio"');
  expect(roomWelcome).not.toContain('data-slot="conversation-empty-title"');

  const forkWelcome = markup(
    { kind: "unbound" },
    { emptyState: <ConversationEmptyState kind="fork" botName="Alt rollout" /> },
  );
  expect(forkWelcome).toContain('data-slot="conversation-empty"');
  expect(forkWelcome).toContain('data-empty-kind="fork"');
  expect(forkWelcome).toContain('aria-label="Alt rollout"');
  expect(forkWelcome).not.toContain('data-slot="conversation-empty-title"');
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
  expect(html).not.toContain('data-slot="composer-veil"');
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
  expect(html.match(/data-slot="neighbor-avatar"/g)).toHaveLength(2);
});

it("shows selected-turn locations without treating the accepted directory as startup proof", () => {
  const base = timelineItem("reply-location", 1, firstBinding, { text: "Committed answer" });
  const render = (selected: boolean, started?: { host: string; cwd: string }) => {
    const item = {
      ...base,
      runLocation: { acceptedCwd: "/accepted", ...(started ? { started } : {}) },
    };
    return renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <TimelineRow
          row={{ kind: "item", key: "position", item }}
          selectedCommittedTurn={selected ? item : null}
          environmentId={null}
          onOpenAnchor={vi.fn()}
        />
      </GTProvider>,
    );
  };
  expect(render(false)).not.toContain("/accepted");
  const unknown = render(true);
  expect(unknown).toContain("<details>");
  expect(unknown.indexOf("</article>")).toBeLessThan(unknown.indexOf("/accepted"));
  expect(unknown).toContain("Unknown");
  expect(unknown.match(/\/accepted/g)).toHaveLength(1);
  expect(render(true, { host: "pi-test", cwd: "/actual" })).toContain("pi-test · /actual");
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
      />
      <TimelineRow
        row={{ kind: "item", key: "k2", item: streamingReply }}
        environmentId={null}
        onOpenAnchor={vi.fn()}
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

  expect(html).not.toContain('data-slot="conversation-timeline-message-actions"');
  expect(html).not.toContain("Mark chapter here");
  expect(html).not.toContain("Fork from here");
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

it("dispatches runtime-request.respond directly from useTimelineRuntimeRequestResponder", async () => {
  const envId = EnvironmentId.make("env-timeline");
  const item = timelineItem("req-row", 6, firstBinding);
  const captured: Array<ReturnType<typeof useTimelineRuntimeRequestResponder>> = [];
  function Probe({
    environmentId,
    onCapture,
  }: {
    readonly environmentId: EnvironmentId | null;
    readonly onCapture: (value: ReturnType<typeof useTimelineRuntimeRequestResponder>) => void;
  }) {
    onCapture(useTimelineRuntimeRequestResponder(environmentId));
    return null;
  }

  renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <Probe environmentId={envId} onCapture={(value) => captured.push(value)} />
    </GTProvider>,
  );

  const ok = await captured[0]!.respondApproval({
    item,
    requestId: RuntimeRequestId.make("req-a1"),
    decision: "accept",
  });
  expect(ok).toBe(true);
  expect(mockedTimeline.atomCommand).toHaveBeenCalledWith(
    expect.objectContaining({
      environmentId: envId,
      input: expect.objectContaining({
        type: "runtime-request.respond",
        threadId: item.threadId,
        requestId: "req-a1",
        decision: "accept",
        answeredBy: { kind: "user" },
      }),
    }),
  );

  const okGeneric = await captured[0]!.respondToRuntimeRequest({
    item,
    requestId: RuntimeRequestId.make("req-u1"),
    payload: { answers: { target: "staging" } },
  });
  expect(okGeneric).toBe(true);
  expect(mockedTimeline.atomCommand).toHaveBeenLastCalledWith(
    expect.objectContaining({
      environmentId: envId,
      input: expect.objectContaining({
        type: "runtime-request.respond",
        requestId: "req-u1",
        answers: { target: "staging" },
        answeredBy: { kind: "user" },
      }),
    }),
  );

  renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <Probe environmentId={null} onCapture={(value) => captured.push(value)} />
    </GTProvider>,
  );
  expect(
    await captured[1]!.respondApproval({
      item,
      requestId: RuntimeRequestId.make("req-none"),
      decision: "decline",
    }),
  ).toBe(false);
});

it("owns the unbound Main welcome in the connected timeline without a shell override", () => {
  const botId = BotId.make("bot-welcome");
  const now = IsoDateTime.make("2026-12-31T01:00:00Z");
  mockedTimeline.domainState = {
    ...emptyDomainProjectionState,
    bots: {
      [botId]: {
        botId,
        name: "Mira",
        avatar: "mira",
        identityColor: "grove",
        lifecycle: "active",
        deletionBarrierAt: null,
        isMain: true,
        defaultModel: null,
        version: EntityVersion.make(1),
        createdAt: now,
        updatedAt: now,
      },
    },
    conversations: {
      [conversationId]: {
        conversationId,
        kind: "main",
        botId,
        version: EntityVersion.make(1),
        createdAt: now,
        updatedAt: now,
      },
    },
  };
  const html = renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <ConnectedConversationTimeline
        environmentId={EnvironmentId.make("env-welcome")}
        conversationId={conversationId}
        visible
      />
    </GTProvider>,
  );
  expect(html.match(/data-slot="conversation-empty"/g)).toHaveLength(1);
  expect(html).toContain('data-variant="half-body"');
  expect(html).toContain('data-portrait-surface="welcome"');
  expect(html).toContain("Mira");
});

it("forwards caller-provided onRespondRuntimeRequest on ConnectedConversationTimeline without shadowing approval/user-input handlers", async () => {
  const envId = EnvironmentId.make("env-override");
  const customRespond = vi.fn(async () => true);
  const approvalRow = {
    ...timelineItem("approval-override", 7, firstBinding),
    item: {
      ...turnItemBase("approval-override", 7, firstBinding),
      type: "approval_request" as const,
      status: "waiting" as const,
      requestId: RuntimeRequestId.make("req-custom-1"),
      requestKind: "command" as const,
      title: "Run deploy",
    },
  };

  renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <ConnectedConversationTimeline
        environmentId={envId}
        conversationId={conversationId}
        visible
        onRespondRuntimeRequest={customRespond}
      />
    </GTProvider>,
  );

  const overrideProps = mockedTimeline.contentSpy.mock.calls.at(-1)?.[0];
  expect(overrideProps?.onRespondRuntimeRequest).toBe(customRespond);
  expect(overrideProps?.onRespondApproval).toBeUndefined();
  expect(overrideProps?.onRespondUserInput).toBeUndefined();

  renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <ConnectedConversationTimeline
        environmentId={envId}
        conversationId={conversationId}
        visible
      />
    </GTProvider>,
  );

  const defaultProps = mockedTimeline.contentSpy.mock.calls.at(-1)?.[0];
  const defaultResponder = defaultProps?.onRespondRuntimeRequest as
    | TimelineRuntimeRequestRespondHandler
    | undefined;
  expect(defaultResponder).toBeTypeOf("function");
  expect(defaultProps?.onRespondApproval).toBeUndefined();
  expect(defaultProps?.onRespondUserInput).toBeUndefined();

  expect(
    await defaultResponder!({
      item: approvalRow,
      requestId: RuntimeRequestId.make("req-custom-1"),
      payload: { decision: "accept" },
    }),
  ).toBe(true);
  expect(mockedTimeline.atomCommand).toHaveBeenCalledWith(
    expect.objectContaining({
      environmentId: envId,
      input: expect.objectContaining({
        type: "runtime-request.respond",
        requestId: "req-custom-1",
        decision: "accept",
      }),
    }),
  );
});

it("routes all 6 timeline L1 card kinds through defaultRichContentRegistry with zero bypasses", () => {
  ensureDefaultTimelineL1Cards(defaultRichContentRegistry);

  const base = timelineItem("l1-base", 10, firstBinding);
  const forkAnchor = {
    anchorId: AnchorId.make("anchor-fork-1"),
    conversationId,
    bindingId: firstBinding,
    threadId: base.threadId,
    projectId: null,
    turnItemId: base.turnItemId,
    displayOrder: base.displayOrder,
    kind: "fork_cut_point" as const,
    title: "Explore branch B",
    anchoredAt: base.createdAt,
    forkConversationId: ConversationId.make("conv-fork-l1"),
    forkBindingId: BindingId.make("binding-fork-l1"),
    forkThreadId: ThreadId.make("thread-fork-l1"),
    botId: BotId.make("bot-alpha"),
    forkProjectId: null,
    originCutRunId: base.runId,
    mode: "native_fork" as const,
    status: "active" as const,
  };
  const approvalItem = {
    ...timelineItem("l1-approval", 11, firstBinding),
    item: {
      ...turnItemBase("l1-approval", 11, firstBinding),
      type: "approval_request" as const,
      status: "waiting" as const,
      requestId: RuntimeRequestId.make("req-l1-approval"),
      requestKind: "command" as const,
      title: "Run check",
    },
  };
  const inputItem = {
    ...timelineItem("l1-input", 12, firstBinding),
    item: {
      ...turnItemBase("l1-input", 12, firstBinding),
      type: "user_input_request" as const,
      status: "waiting" as const,
      requestId: RuntimeRequestId.make("req-l1-input"),
      questions: [
        { id: "q1", header: "Choice", question: "Pick one?", options: [], allowCustomAnswer: true },
      ],
    },
  };
  const secretItem = {
    ...timelineItem("l1-secret", 13, firstBinding),
    item: {
      ...turnItemBase("l1-secret", 13, firstBinding, { status: "waiting", completedAt: null }),
      type: "secret_request" as const,
      label: "API Key",
      reason: "Needed for staging",
      secretStatus: "pending" as const,
    },
  };
  const linkItem = {
    ...timelineItem("l1-link", 14, firstBinding),
    item: {
      ...turnItemBase("l1-link", 14, firstBinding, { status: "waiting", completedAt: null }),
      type: "link_request" as const,
      reason: "Link remote host",
      linkStatus: "pending" as const,
    },
  };

  const cases = [
    {
      kind: "fork_cut_point" as const,
      row: { kind: "fork-anchor" as const, key: "l1-fork", anchor: forkAnchor },
    },
    {
      kind: "worker_group" as const,
      row: {
        kind: "worker-group" as const,
        key: "l1-worker",
        bindingId: firstBinding,
        anchors: [
          {
            anchorId: AnchorId.make("w-anchor-l1"),
            conversationId,
            bindingId: firstBinding,
            threadId: base.threadId,
            projectId: null,
            turnItemId: base.turnItemId,
            displayOrder: base.displayOrder,
            kind: "worker_dispatch" as const,
            title: "Worker",
            anchoredAt: base.createdAt,
            workItemId: WorkItemId.make("work-l1"),
            responsibleBotId: BotId.make("bot-alpha"),
            workStatus: "running" as const,
            waitingReason: null,
          },
        ],
      },
    },
    {
      kind: "approval_request" as const,
      row: { kind: "item" as const, key: "l1-approval", item: approvalItem },
    },
    {
      kind: "user_input_request" as const,
      row: { kind: "item" as const, key: "l1-input", item: inputItem },
    },
    {
      kind: "secret_request" as const,
      row: { kind: "item" as const, key: "l1-secret", item: secretItem },
    },
    {
      kind: "link_request" as const,
      row: { kind: "item" as const, key: "l1-link", item: linkItem },
    },
  ] as const;

  for (const entry of cases) {
    const previous = defaultRichContentRegistry.getL1Card(entry.kind);
    expect(previous).toBeDefined();
    try {
      defaultRichContentRegistry.registerL1Card({
        kind: entry.kind,
        render: () => <div data-testid={`override-${entry.kind}`} />,
      });
      const overrideHtml = renderToStaticMarkup(
        <GTProvider locale="en" translations={{ en: {} }}>
          <TimelineRow
            row={entry.row}
            environmentId={null}
            onOpenAnchor={vi.fn()}
            renderWorkerDelegationSlot={({ bindingId }) => (
              <div data-testid="default-worker-slot" data-binding={bindingId} />
            )}
          />
        </GTProvider>,
      );
      expect(overrideHtml).toContain(`data-testid="override-${entry.kind}"`);

      defaultRichContentRegistry.unregisterL1Card(entry.kind);
      const degradedHtml = renderToStaticMarkup(
        <GTProvider locale="en" translations={{ en: {} }}>
          <TimelineRow row={entry.row} environmentId={null} onOpenAnchor={vi.fn()} />
        </GTProvider>,
      );
      expect(degradedHtml).toContain('data-slot="rich-component-fallback"');
      expect(degradedHtml).toContain(`data-original-kind="${entry.kind}"`);
    } finally {
      if (previous) {
        defaultRichContentRegistry.registerL1Card(previous);
      }
    }
  }
});

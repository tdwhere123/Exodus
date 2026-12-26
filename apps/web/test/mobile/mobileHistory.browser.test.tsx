import {
  createEnvironmentThreadDetailAtoms,
  EMPTY_ENVIRONMENT_THREAD_STATE,
} from "@exodus/client-runtime/execution";
import type { EnvironmentThreadState } from "@exodus/client-runtime/execution";
import {
  TimelineWindowCursor,
  type TimelineRoomHistoryResponse,
} from "@exodus/contracts/conversation";
import { ChatAttachmentId } from "@exodus/contracts/content";
import { EnvironmentId, PositiveInt } from "@exodus/contracts/protocol/identity";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { useAtomValue } from "@effect/atom-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import {
  resolveMobileActiveConversation,
  projectMainConversationTimeline,
} from "~/mobile/mobileConversation";
import { useMobileConversationHistory } from "~/mobile/conversation/mobileConversationHistory";
import { MobileAppWorkspaceView } from "~/mobile/MobileAppWorkspace";
import type { MobileWorkspaceViewData } from "~/mobile/mobileState";
import type { TimelineQueries } from "~/domains/conversation/timeline/timelineQueries";
import { clearRetainedTimelineWindows } from "~/domains/conversation/timeline/useTimelineWindow";
import { AppAtomRegistryProvider, appAtomRegistry } from "~/rpc/atomRegistry";
import { act, render } from "../render";
import { makeThreadProjectionFixture } from "../test-fixtures";
import {
  timelineItem,
  timelineWindow,
  secondBinding,
} from "../domains/conversation/timeline/timeline.test-fixtures";
import {
  makeDomainFixture,
  BOT_ADA,
  ENV_ID,
  CONV_ADA,
  ROOM_1,
  PROJECTS,
} from "./mobileConversation.fixture";

const sessionAtom = Atom.make(
  AsyncResult.success({ authenticated: true, permissions: ["read"], localSubjectId: "test" }),
);
const generationAtom = Atom.make(1);
const state = makeDomainFixture();
const domainAtom = Atom.make(AsyncResult.success(state));
const threadAtom = Atom.make(
  AsyncResult.success<EnvironmentThreadState>(EMPTY_ENVIRONMENT_THREAD_STATE),
).pipe(Atom.keepAlive);
const details = createEnvironmentThreadDetailAtoms(
  () => threadAtom,
  () => domainAtom,
);
const liveAtom = Atom.make(new Map());
let queries: TimelineQueries;

vi.mock("~/environments/access", async (original) => ({
  ...(await original<typeof import("~/environments/access")>()),
  environmentSession: { sessionStateAtom: () => sessionAtom },
}));
vi.mock("~/connection/catalog", async (original) => ({
  ...(await original<typeof import("~/connection/catalog")>()),
  environmentCatalog: {
    ...(await original<typeof import("~/connection/catalog")>()).environmentCatalog,
    sessionGenerationAtom: () => generationAtom,
  },
}));
vi.mock("~/domains/conversation/timeline/timelineQueries", async (original) => ({
  ...(await original<typeof import("~/domains/conversation/timeline/timelineQueries")>()),
  useTimelineQueries: () => queries,
}));
vi.mock("~/domains/conversation/timeline/live/timelineLiveItems", () => ({
  liveItemsAtom: () => liveAtom,
}));
vi.mock("~/environments/threads", async (original) => ({
  ...(await original<typeof import("~/environments/threads")>()),
  environmentThreadDetails: {
    assistantMessageTextAtom: (...args: Parameters<typeof details.assistantMessageTextAtom>) =>
      details.assistantMessageTextAtom(...args),
  },
}));
vi.mock("~/assets/assetUrls", () => ({
  useAssetUrlRefresh: () => async () => "data:text/plain,attachment%20content",
  useAssetUrlState: () => ({ _tag: "Loading" }),
}));

const labels = {
  pending: "Pending",
  completed: "Completed",
  cancelled: "Cancelled",
  expired: "Expired",
  fallbackTitle: "Approval",
};
const target = (room = false) =>
  resolveMobileActiveConversation({
    domainState: state,
    activeBotId: BOT_ADA,
    activeRoomId: room ? ROOM_1 : null,
    projects: PROJECTS,
    pendingCards: [],
    runningTasks: [],
  });

function HistoryProbe({ room = false }: { room?: boolean }) {
  const history = useMobileConversationHistory({
    environmentId: ENV_ID,
    target: target(room),
    state,
    ready: true,
  });
  return (
    <>
      <output>
        {room
          ? Object.values(history.roomState.roomMessages)
              .filter((message) => message.roomId === ROOM_1)
              .map((message) => message.bodyText)
              .join("|")
          : history.nativeItems.map((row) => row.textPreview).join("|")}
      </output>
      <button
        disabled={!history.history.hasOlder || history.history.loading}
        onClick={history.history.loadOlder}
      >
        Older
      </button>
      {history.history.failed ? <button onClick={history.history.retry}>Retry</button> : null}
    </>
  );
}

it("loads native pages across bindings, retains rows on failure, and retries the failed page", async () => {
  using _clear = { [Symbol.dispose]: clearRetainedTimelineWindows };
  const newest = { ...timelineItem("Newest reply", 2, secondBinding), conversationId: CONV_ADA };
  const oldest = { ...timelineItem("Old binding reply", 1), conversationId: CONV_ADA };
  const windowAround = vi
    .fn<TimelineQueries["windowAround"]>()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue(timelineWindow([oldest], { conversationId: CONV_ADA }));
  queries = {
    latest: async () =>
      timelineWindow([newest], {
        conversationId: CONV_ADA,
        hasOlder: true,
        olderCursor: TimelineWindowCursor.make("older-page"),
      }),
    windowAround,
  };
  await using screen = await render(<HistoryProbe />, { router: false });
  await expect.element(screen.getByText("Newest reply", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Older" }).click();
  await expect.element(screen.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect.element(screen.getByText("Newest reply", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Retry" }).click();
  await expect.element(screen.getByText("Old binding reply|Newest reply")).toBeVisible();
  expect(windowAround.mock.calls.map(([request]) => request)).toEqual([
    { conversationId: CONV_ADA, cursor: "older-page", direction: "older" },
    { conversationId: CONV_ADA, cursor: "older-page", direction: "older" },
  ]);
});

it("loads older Room messages using the existing Room history window", async () => {
  const newest = Object.values(state.roomMessages).find((message) => message.roomId === ROOM_1)!;
  const response = (
    messages: TimelineRoomHistoryResponse["messages"],
    hasOlder: boolean,
  ): TimelineRoomHistoryResponse => ({
    roomId: ROOM_1,
    nextSeq: state.rooms[ROOM_1]!.nextSeq,
    messages,
    recipientDeliveries: [],
    hasOlder,
    hasNewer: false,
    oldestSeq: messages[0]?.seq ?? null,
    newestSeq: messages.at(-1)?.seq ?? null,
  });
  const older = {
    ...newest,
    messageId: "older-room-message" as typeof newest.messageId,
    seq: PositiveInt.make(1),
    bodyText: "Older Room message",
  };
  const recent = {
    ...newest,
    messageId: "recent-room-message" as typeof newest.messageId,
    seq: PositiveInt.make(2),
    bodyText: "Recent Room message",
  };
  const roomHistory = vi
    .fn<NonNullable<TimelineQueries["roomHistory"]>>()
    .mockResolvedValueOnce(response([recent], true))
    .mockResolvedValueOnce(response([older], false));
  queries = { latest: vi.fn(), windowAround: vi.fn(), roomHistory };
  await using screen = await render(<HistoryProbe room />, { router: false });
  await expect.element(screen.getByText(/Recent Room message/)).toBeVisible();
  await screen.getByRole("button", { name: "Older" }).click();
  await expect.element(screen.getByText(/Older Room message/)).toBeVisible();
  expect(roomHistory).toHaveBeenCalledTimes(2);
});

function fixtureData(items: MobileWorkspaceViewData["timelineItems"]): MobileWorkspaceViewData {
  return {
    workspaceName: "Test",
    userDisplayName: "Test",
    userInitials: "T",
    hostStatusLabel: "Connected",
    activeProjectName: null,
    projectCount: 0,
    appVersion: "test",
    themeLabel: "Test",
    defaultModelLabel: "Test",
    reasoningEffort: null,
    automationRuleCount: 0,
    activeMonitoringCount: 0,
    bots: [],
    rooms: [],
    pendingCards: [],
    runningTasks: [],
    activityEntries: [],
    timelineItems: items,
    models: [],
    artifacts: [],
    diffFiles: [],
    monitoringSources: [],
    workspaceWatchers: [],
    environmentId: ENV_ID,
    activeConversation: target().activeConversation,
  };
}
const actions = {
  approvePending: vi.fn(),
  rejectPending: vi.fn(),
  approveThreadDecision: vi.fn(),
  sendMessage: vi.fn(),
  selectModel: vi.fn(),
  selectEffort: vi.fn(),
  toggleMonitoringSource: vi.fn(),
  cycleTheme: vi.fn(),
};

function StreamingScreen() {
  const quiet = useAtomValue(
    details.quietThreadAtom({ environmentId: ENV_ID, threadId: streamingRow.threadId }),
  );
  const items = projectMainConversationTimeline({
    projection: quiet?.projection ?? null,
    windowItems: quiet?.projection.visibleTurnItems.length ? [streamingRow] : [],
    activeThreadRef: { environmentId: ENV_ID, threadId: streamingRow.threadId },
    liveApprovals: [],
    approvalLabels: labels,
  });
  return (
    <MobileAppWorkspaceView
      data={fixtureData(items)}
      actions={actions}
      initialNavState={{ tab: "chat" }}
    />
  );
}
const streamingRow = timelineItem("streaming", 1, undefined, {
  text: "First visible chunk",
  streaming: true,
  status: "running",
});

it("renders text increments before completion while keeping the quiet history projection stable", async () => {
  const projection = {
    ...makeThreadProjectionFixture(),
    thread: { ...makeThreadProjectionFixture().thread, id: streamingRow.threadId },
    turnItems: [streamingRow.item],
    visibleTurnItems: [
      {
        position: 0,
        visibility: "local" as const,
        sourceThreadId: streamingRow.threadId,
        sourceItemId: streamingRow.turnItemId,
        item: streamingRow.item,
      },
    ],
  };
  appAtomRegistry.set(
    threadAtom,
    AsyncResult.success({
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      status: "live",
      data: Option.some(projection),
    }),
  );
  await page.viewport(412, 860);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <StreamingScreen />
    </AppAtomRegistryProvider>,
    { router: false },
  );
  await expect.element(screen.getByText("First visible chunk")).toBeVisible();
  const quiet = appAtomRegistry.get(
    details.quietThreadAtom({ environmentId: ENV_ID, threadId: streamingRow.threadId }),
  );
  await act(() => {
    const item = {
      ...streamingRow.item,
      text: "First visible chunk plus more while still streaming",
    };
    appAtomRegistry.set(
      threadAtom,
      AsyncResult.success({
        ...EMPTY_ENVIRONMENT_THREAD_STATE,
        status: "live",
        data: Option.some({
          ...projection,
          turnItems: [item],
          visibleTurnItems: [{ ...projection.visibleTurnItems[0]!, item }],
        }),
      }),
    );
  });
  await expect
    .element(screen.getByText("First visible chunk plus more while still streaming"))
    .toBeVisible();
  expect(
    appAtomRegistry.get(
      details.quietThreadAtom({ environmentId: ENV_ID, threadId: streamingRow.threadId }),
    ),
  ).toBe(quiet);
});

it("opens a pure non-text attachment through the shared preview instead of rendering an empty bubble", async () => {
  const attachment = {
    type: "future-format",
    id: ChatAttachmentId.make("test-attachment"),
    name: "sample.bin",
    mimeType: "application/x-exodus-test",
    sizeBytes: 8,
  };
  await using screen = await render(
    <MobileAppWorkspaceView
      data={fixtureData([{ id: "file-message", kind: "user", attachments: [attachment] }])}
      actions={actions}
      initialNavState={{ tab: "chat" }}
    />,
    { router: false },
  );
  expect(screen.container.querySelector('[data-mobile-part="user-bubble"]')).toBeNull();
  await screen.getByRole("button", { name: "Preview sample.bin" }).click();
  await expect.element(page.getByRole("dialog")).toBeVisible();
  await expect.element(page.getByText("sample.bin", { exact: true }).first()).toBeVisible();
});

it("keeps an offline host selected until the user explicitly chooses another saved host", async () => {
  const other = EnvironmentId.make("other-host");
  const selectEnvironment = vi.fn();
  await using screen = await render(
    <MobileAppWorkspaceView
      data={{
        ...fixtureData([]),
        environments: [
          { environmentId: ENV_ID, label: "Original host", connected: false },
          { environmentId: other, label: "Other host", connected: true },
        ],
      }}
      actions={{ ...actions, selectEnvironment }}
      initialNavState={{ overlay: "settings-connection" }}
    />,
    { router: false },
  );
  await expect
    .element(screen.getByRole("button", { name: /Original host/ }))
    .toHaveAttribute("aria-pressed", "true");
  expect(selectEnvironment).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: /Other host/ }).click();
  expect(selectEnvironment).toHaveBeenCalledExactlyOnceWith(other);
});

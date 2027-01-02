import { createDefaultSpaceLayout } from "~/space/spaceLayout";
import type { RichAnyView } from "@exodus/client-runtime/content";
import { RichComponentId, type RichContentReplayResponse } from "@exodus/contracts/content";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { RoomMessage, TimelineWindowItem } from "@exodus/contracts/conversation";
import {
  BindingId,
  CheckpointId,
  CheckpointScopeId,
  NonNegativeInt,
  RunId,
  ThreadId,
  ConversationId,
  PositiveInt,
  ReceiptId,
  RequestId,
  Revision,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import { ProjectRelativePath } from "@exodus/contracts/source";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { ConversationBranchHistoryProps } from "~/domains/conversation/history/ConversationBranchHistory";
import { historyTurnTarget } from "~/domains/conversation/history/historyProjection";
import { createChapterMarkCommand } from "~/domains/conversation/history/chapterCommands";
import type { RichContentHostProps } from "~/domains/conversation/rich-content/registry/RichContentHost";
import type {
  TimelineSlotControls,
  TimelineSlotProps,
} from "~/domains/conversation/timeline/ConversationTimelineView";
import {
  consumePendingHistoryJump,
  readPendingHistoryJump,
} from "~/domains/conversation/history/historyNavigation";
import { toastManager } from "~/ui/layout/toast";
import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { ConnectedConversationWorkspace } from "~/shell/ConnectedConversationWorkspace";
import { WorkspaceContactActions } from "~/shell/workspace/WorkspaceCreationDialogs";
import {
  artifactView,
  botId,
  environmentId,
  forkId,
  l2View,
  mainId,
  makeWorkspaceDomainState,
  projectId,
  roomConversationId,
  roomHistoryMessage,
  roomId,
  sampleForkReply,
  sampleRuler,
  sampleSearchTransport,
  toolRow,
} from "../domains/conversation/conversationWorkspace.test-fixtures";

type RichReplaySuccess = { readonly _tag: "Success"; readonly value: RichContentReplayResponse };

const mocked = vi.hoisted(() => ({
  state: null as unknown,
  timelineProps: [] as unknown[],
  headerProps: [] as unknown[],
  roomHeaderProps: [] as unknown[],
  searchProps: [] as unknown[],
  branchRailProps: [] as ConversationBranchHistoryProps[],
  composerProps: [] as unknown[],
  forkLayerProps: [] as unknown[],
  richHostProps: [] as RichContentHostProps[],
  lastControls: null as TimelineSlotControls | null,
  setExplicitTarget: vi.fn(),
  activateView: vi.fn(),
  openResourceInTemporaryLayer: vi.fn(() => true),
  activeTarget: { conversationId: "conv-main" } as unknown,
  spaceRevision: 1,
  addViewToResources: vi.fn(() => true),
  dispatchCommand: vi.fn(),
  atomCommand: vi.fn<() => Promise<RichReplaySuccess>>(),
  persistedViews: new Map<string, RichAnyView>(),
  controlsItems: [] as readonly TimelineWindowItem[],
  controlsRoomMessages: undefined as readonly RoomMessage[] | undefined,
  controlsResolveRoomBotName: undefined as ((id: string) => string | undefined) | undefined,
}));

function currentControls(): TimelineSlotControls {
  const controls: TimelineSlotControls = {
    openAnchor: vi.fn(),
    canOpenAnchor: true,
    returnToLatest: vi.fn(),
    isViewingHistory: false,
    visibleDisplayOrderRange: null,
    items: mocked.controlsItems,
    ...(mocked.controlsRoomMessages === undefined
      ? {}
      : {
          roomMessages: mocked.controlsRoomMessages,
          roomId,
          resolveRoomBotName: mocked.controlsResolveRoomBotName,
        }),
    ruler: sampleRuler,
    searchTransport: sampleSearchTransport,
    notifyUserSent: vi.fn(),
  };
  mocked.lastControls = controls;
  return controls;
}

vi.mock("~/environments/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/environments/environments")>()),
  usePrimaryEnvironmentId: () => environmentId,
  readPrimaryEnvironmentId: () => environmentId,
}));
vi.mock("~/environments/entities", () => ({
  useProjects: () => [{ id: projectId, environmentId, title: "Exodus" }],
}));
vi.mock("~/environments/exodus", async () => {
  const { Atom } = await import("effect/reactivity");
  const projection = () => ({ status: "ready" as const, state: mocked.state, error: null });
  return {
    exodusStreams: { richContentReplay: {} },
    makeConversationDomainSlice:
      (_label: string, select: (p: ReturnType<typeof projection>, id: unknown) => unknown) =>
      (_environmentId: unknown, conversationId: unknown) =>
        Atom.make(() => select(projection(), conversationId)),
    readExodusDomainProjection: () => mocked.state,
    useExodusDomainProjection: projection,
    useExodusDispatchCommand: () => mocked.dispatchCommand,
    newExodusRequestId: () => RequestId.make("req-test"),
  };
});
vi.mock("~/rpc/atomHooks", () => ({
  useAtomCommand: () => mocked.atomCommand,
}));
vi.mock("~/assets/assetUrls", () => ({
  useAssetUrlState: () => ({ _tag: "Success", url: "https://exodus.local/attachments/att-html" }),
  useAssetUrlRefresh: () => vi.fn(async () => "https://exodus.local/attachments/att-html"),
}));
vi.mock("~/space/spaceStore", () => ({
  defaultSpaceStore: {
    addViewToResources: mocked.addViewToResources,
    activateView: mocked.activateView,
    openResourceInTemporaryLayer: mocked.openResourceInTemporaryLayer,
    getSnapshot: () => ({
      revision: mocked.spaceRevision,
      effectiveLayout: createDefaultSpaceLayout(),
      temporaryStack: [],
    }),
  },
}));
vi.mock("~/domains/interaction/target/interactionTargetStore", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("~/domains/interaction/target/interactionTargetStore")>();
  return {
    ...actual,
    defaultInteractionTargetStore: {
      ...actual.createInteractionTargetStore({ storage: null }),
      setExplicitTarget: mocked.setExplicitTarget,
      getActiveTarget: () => mocked.activeTarget,
    },
  };
});
vi.mock("~/domains/conversation/rich-content/registry/RichContentHost", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("~/domains/conversation/rich-content/registry/RichContentHost")
    >();
  return {
    ...actual,
    useConversationRichViews: () => ({
      viewsById: mocked.persistedViews,
      status: "ready" as const,
      replayingViewIds: new Set<string>(),
      failedViewIds: new Set<string>(),
      requestReplay: vi.fn(),
    }),
  };
});
vi.mock("~/domains/conversation/timeline/ConversationTimelineView", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("~/domains/conversation/timeline/ConversationTimelineView")
    >();
  return {
    ...actual,
    ConnectedConversationTimeline: (
      props: TimelineSlotProps & { readonly conversationId: string },
    ) => {
      mocked.timelineProps.push(props);
      const controls = currentControls();
      const timeline = (
        <div data-testid="timeline" data-conversation={props.conversationId}>
          {props.renderHeader?.(controls)}
          {props.renderBranchRail?.(controls)}
          {props.renderComposer?.(controls)}
        </div>
      );
      return props.renderContainer ? props.renderContainer({ timeline, controls }) : timeline;
    },
  };
});
vi.mock("~/domains/conversation/header/ConversationHeader", () => ({
  ConnectedConversationHeader: (props: {
    readonly botId: string;
    readonly onOpenSearch?: () => void;
    readonly onGrantRequired?: (blocker: unknown) => void;
    readonly onOpenCompanion?: () => void;
    readonly onToggleCompanion?: () => void;
  }) => {
    mocked.headerProps.push(props);
    return <header data-testid="main-header" data-bot={props.botId} />;
  },
}));
vi.mock("~/domains/conversation/room/connected/ConnectedRoomHeader", () => ({
  ConnectedRoomHeader: (props: {
    readonly renderInlineCompanion: boolean;
    readonly trailingActions?: ReactNode;
    readonly onCompanionOpenChange?: (open: boolean) => void;
  }) => {
    mocked.roomHeaderProps.push(props);
    return (
      <header
        data-testid="room-header"
        data-inline-companion={String(props.renderInlineCompanion)}
        data-has-trailing={String(Boolean(props.trailingActions))}
      />
    );
  },
}));
vi.mock("~/domains/work/worker/connected/ConnectedWorkerDelegation", () => ({
  ConnectedWorkerDelegation: (props: {
    readonly anchors: readonly unknown[];
    readonly conversationId?: string;
    readonly bindingId?: string;
  }) => (
    <div
      data-testid="worker-delegation"
      data-conversation={props.conversationId ?? ""}
      data-binding={props.bindingId ?? ""}
      data-anchor-count={props.anchors.length}
    />
  ),
}));
vi.mock("~/domains/conversation/history/ConversationSearchBar", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("~/domains/conversation/history/ConversationSearchBar")
  >()),
  ConversationSearchBar: (props: {
    readonly open: boolean;
    readonly searchTransport?: unknown;
    readonly roomMessages?: readonly RoomMessage[];
    readonly onSelectLoadedHit?: (hit: {
      readonly bindingId: BindingId;
      readonly turnItemId: TimelineWindowItem["turnItemId"];
      readonly roomMessageKey?: string;
    }) => void;
  }) => {
    mocked.searchProps.push(props);
    return (
      <div
        data-testid="search-bar"
        data-open={String(props.open)}
        data-has-transport={String(Boolean(props.searchTransport))}
        data-room-count={props.roomMessages ? String(props.roomMessages.length) : "none"}
      />
    );
  },
}));
vi.mock("~/domains/conversation/history/ConversationBranchHistory", () => ({
  ConversationBranchHistory: (props: ConversationBranchHistoryProps) => {
    mocked.branchRailProps.push(props);
    return <nav data-testid="branch-rail" data-has-ruler={String(props.ruler !== null)} />;
  },
}));
vi.mock("~/domains/conversation/rich-content/registry/RichContentHostView", () => ({
  RichContentHost: (props: RichContentHostProps) => {
    mocked.richHostProps.push(props);
    return <aside data-testid="rich-content" data-blocks={props.blocks?.length} />;
  },
}));
vi.mock("~/domains/conversation/rich-content/registry/richContentRegistry", () => ({
  defaultRichContentRegistry: {
    getL1Card: (kind: string) => (kind === "approval" ? {} : undefined),
  },
}));
vi.mock("~/domains/interaction/composer/ExodusComposer", () => ({
  ConnectedExodusComposer: (props: {
    readonly conversationId?: string;
    readonly topSlot?: ReactNode;
  }) => {
    mocked.composerProps.push(props);
    return (
      <footer
        data-testid="composer"
        data-conversation-id={props.conversationId ?? "missing"}
        data-has-top-slot={String(props.topSlot !== undefined)}
      >
        {props.topSlot}
      </footer>
    );
  },
}));
vi.mock("~/domains/conversation/fork/connected/ForkLayerView", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("~/domains/conversation/fork/connected/ForkLayerView")>();
  return {
    ...actual,
    ConnectedForkLayerView: (props: {
      readonly forkConversationId: string;
      readonly forkTimelineItems?: readonly TimelineWindowItem[];
      readonly modelOptions?: readonly unknown[];
      readonly timelineSlot: ReactNode;
      readonly composerSlot: ReactNode;
      readonly onBack: () => void;
    }) => {
      mocked.forkLayerProps.push(props);
      props.onBack();
      return (
        <section
          data-testid="fork-layer"
          data-fork={props.forkConversationId}
          data-fork-items={props.forkTimelineItems?.length ?? 0}
        >
          {props.timelineSlot}
          {props.composerSlot}
        </section>
      );
    },
  };
});

beforeAll(async () => {
  await initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });
});

beforeEach(() => {
  mocked.timelineProps = [];
  mocked.headerProps = [];
  mocked.roomHeaderProps = [];
  mocked.searchProps = [];
  mocked.branchRailProps = [];
  mocked.composerProps = [];
  defaultInteractionTargetStore.clearDraft(roomConversationId);
  mocked.forkLayerProps = [];
  mocked.richHostProps = [];
  mocked.lastControls = null;
  mocked.controlsItems = [];
  mocked.controlsRoomMessages = undefined;
  mocked.controlsResolveRoomBotName = undefined;
  mocked.activeTarget = { conversationId: mainId };
  mocked.spaceRevision = 1;
  mocked.persistedViews = new Map<string, RichAnyView>([
    [l2View.viewId, l2View],
    [artifactView.viewId, artifactView],
  ]);
  mocked.setExplicitTarget.mockClear();
  mocked.activateView.mockClear();
  mocked.openResourceInTemporaryLayer.mockClear();
  mocked.addViewToResources.mockClear();
  mocked.dispatchCommand.mockReset();
  mocked.atomCommand.mockReset();
  mocked.state = {
    ...makeWorkspaceDomainState(),
    forks: { [forkId]: { forkConversationId: forkId, botId, originConversationId: mainId } },
  };
});

function render(conversationId: ConversationId) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <ConnectedConversationWorkspace
        resource={{ kind: "conversation", conversationId }}
        container="activity"
        visible
      />
    </GTProvider>,
  );
}

function lastTimelineProps() {
  return mocked.timelineProps.at(-1) as TimelineSlotProps;
}

function renderRichView(viewId: RichAnyView["viewId"]) {
  render(mainId);
  renderToStaticMarkup(
    <>{lastTimelineProps().renderRichContentSlot?.(toolRow({ viewId }, "exodus_ui"))}</>,
  );
  return mocked.richHostProps.at(-1)!;
}

describe("ConnectedConversationWorkspace", () => {
  it("reveals an already loaded turn selected from history without changing the send target", () => {
    render(mainId);
    const target = historyTurnTarget(mainId, sampleForkReply);
    mocked.branchRailProps.at(-1)!.onJumpToTurnItem!(target.request, target);
    expect(mocked.lastControls!.openAnchor).toHaveBeenCalledExactlyOnceWith(
      { bindingId: target.bindingId, turnItemId: target.turnItemId },
      { revealLoaded: true },
    );
    expect(mocked.setExplicitTarget).not.toHaveBeenCalled();
  });
  it("opens a historical Segment through the read-only anchor without dispatching commands", () => {
    render(mainId);
    const openAnchor = mocked.lastControls!.openAnchor;
    const target = {
      bindingId: BindingId.make("earlier-segment"),
      turnItemId: sampleForkReply.turnItemId,
    };
    lastTimelineProps().onOpenHistoryLink?.({ conversationId: mainId, ...target }, openAnchor);
    expect(openAnchor).toHaveBeenCalledExactlyOnceWith(target, { revealLoaded: true });
    expect(mocked.setExplicitTarget).not.toHaveBeenCalled();
    expect(mocked.dispatchCommand).not.toHaveBeenCalled();
    expect(mocked.atomCommand).not.toHaveBeenCalled();
  });

  it.each([
    { conversationId: roomConversationId, roomSeq: PositiveInt.make(12) },
    {
      conversationId: forkId,
      bindingId: sampleForkReply.bindingId,
      turnItemId: sampleForkReply.turnItemId,
    },
  ])(
    "focuses the citation destination and queues its anchor without dispatching commands ($conversationId)",
    (target) => {
      const committedRoomMessage = { ...roomHistoryMessage(), seq: PositiveInt.make(12) };
      mocked.state = {
        ...(mocked.state as DomainProjectionState),
        roomMessages: { [committedRoomMessage.messageId]: committedRoomMessage },
      };
      render(mainId);
      const openAnchor = mocked.lastControls!.openAnchor;
      lastTimelineProps().onOpenHistoryLink?.(target, openAnchor);
      const jump = readPendingHistoryJump(environmentId, target.conversationId);
      expect(jump?.intent).toBe("source-link");
      expect(jump?.anchor).toEqual(
        "roomSeq" in target
          ? { roomMessageKey: JSON.stringify([roomId, 12]) }
          : { bindingId: target.bindingId, turnItemId: target.turnItemId },
      );
      expect(consumePendingHistoryJump(jump!)).toBe(true);
      expect(mocked.setExplicitTarget).toHaveBeenCalledExactlyOnceWith(
        { conversationId: target.conversationId },
        "user-select",
      );
      expect(mocked.activateView).toHaveBeenCalledExactlyOnceWith("activity", null);
      expect(openAnchor).not.toHaveBeenCalled();
      expect(mocked.dispatchCommand).not.toHaveBeenCalled();
      expect(mocked.atomCommand).not.toHaveBeenCalled();
    },
  );

  it("toasts when a citation conversation is missing", () => {
    render(mainId);
    using toast = vi.spyOn(toastManager, "add").mockImplementation(() => "history-toast");
    const openAnchor = mocked.lastControls!.openAnchor;
    lastTimelineProps().onOpenHistoryLink?.(
      { conversationId: ConversationId.make("missing") },
      openAnchor,
    );
    expect(toast).toHaveBeenCalledExactlyOnceWith({
      type: "error",
      title: "Unable to open referenced history.",
    });
    expect(openAnchor).not.toHaveBeenCalled();
    expect(mocked.setExplicitTarget).not.toHaveBeenCalled();
    expect(mocked.dispatchCommand).not.toHaveBeenCalled();
    expect(mocked.atomCommand).not.toHaveBeenCalled();
  });

  it("dispatches chapter commands from the branch rail and mounts no rail in a Room", async () => {
    render(mainId);
    const rail = mocked.branchRailProps.at(-1);
    expect(rail?.onChapterCommand).toBeTypeOf("function");
    expect(rail?.onSelectCommittedTurn).toBeTypeOf("function");
    const envelope = createChapterMarkCommand({
      requestId: "chapter-create",
      conversationId: mainId,
      bindingId: sampleForkReply.bindingId,
      turnItemId: sampleForkReply.turnItemId,
      title: "Release decision",
    });
    expect(envelope).not.toBeNull();
    await rail?.onChapterCommand?.(envelope!);
    expect(mocked.dispatchCommand).toHaveBeenCalledExactlyOnceWith(environmentId, envelope);
    expect(lastTimelineProps()).not.toHaveProperty("onMarkChapterHere");
    expect(lastTimelineProps()).not.toHaveProperty("onForkFromHere");
    render(roomConversationId);
    expect(lastTimelineProps().renderBranchRail).toBeUndefined();
    expect(mocked.branchRailProps).toHaveLength(1);
  });

  it("composes a Main conversation with serene header, shared ruler and view-bound composer, delegating welcome to the timeline", () => {
    const html = render(mainId);
    expect(html).toContain('data-testid="main-header"');
    expect(html).toContain(`data-bot="${botId}"`);
    expect(html).toContain('data-testid="search-bar"');
    expect(html).toContain('data-testid="branch-rail" data-has-ruler="true"');
    expect(html).toContain(
      `data-testid="composer" data-conversation-id="${mainId}" data-has-top-slot="true"`,
    );
    // The native timeline owns the thinking marker; null explicitly prevents
    // the docked Composer from creating a duplicate. Room keeps its own slot.
    expect(mocked.composerProps.at(-1)).toMatchObject({ topSlot: null });
    expect(html).not.toContain('data-testid="room-header"');
    expect(
      (mocked.headerProps.at(-1) as { readonly onOpenSearch?: unknown }).onOpenSearch,
    ).toBeUndefined();
    expect(mocked.searchProps).toHaveLength(1);
    const search = mocked.searchProps.at(-1) as {
      readonly onJumpToRemoteHit?: (request: {
        readonly bindingId: BindingId;
        readonly turnItemId: TimelineWindowItem["turnItemId"];
      }) => void;
      readonly onJumpToRoomHit?: (roomMessageKey: string) => void;
    };
    const openAnchor = mocked.lastControls!.openAnchor;
    search.onJumpToRemoteHit?.({
      bindingId: sampleForkReply.bindingId,
      turnItemId: sampleForkReply.turnItemId,
    });
    expect(openAnchor).toHaveBeenCalledWith({
      bindingId: sampleForkReply.bindingId,
      turnItemId: sampleForkReply.turnItemId,
    });
    search.onJumpToRoomHit?.(JSON.stringify([roomId, 4]));
    expect(openAnchor).toHaveBeenCalledWith({ roomMessageKey: JSON.stringify([roomId, 4]) });
    expect((mocked.branchRailProps.at(-1) as { readonly ruler?: unknown }).ruler).toBe(sampleRuler);

    // The connected timeline owns Main welcome construction; the shell must not override it.
    expect(lastTimelineProps().emptyState).toBeUndefined();
  });

  it("composes a Room with header, find bar, view-bound composer, and no inline companion or branch rail", () => {
    mocked.controlsRoomMessages = [roomHistoryMessage()];
    mocked.controlsResolveRoomBotName = () => "Mira";

    const html = render(roomConversationId);
    expect(html).toContain(
      'data-testid="room-header" data-inline-companion="false" data-has-trailing="false"',
    );
    expect(html).toContain(
      `data-testid="composer" data-conversation-id="${roomConversationId}" data-has-top-slot="false"`,
    );
    expect(html).toContain('data-testid="search-bar"');
    expect(html).not.toContain('data-testid="branch-rail"');
    expect(html).not.toContain('data-testid="main-header"');
    expect(mocked.searchProps).toHaveLength(1);
  });

  it("mounts a Fork inside the fork layer with loaded Fork timeline items and a view-bound composer", () => {
    mocked.controlsItems = [sampleForkReply];
    const html = render(forkId);
    expect(html).toContain(`data-testid="fork-layer" data-fork="${forkId}" data-fork-items="1"`);
    expect(html).toContain(`data-testid="timeline" data-conversation="${forkId}"`);
    expect(html).toContain('data-testid="search-bar"');
    expect(html).toContain(`data-testid="composer" data-conversation-id="${forkId}"`);
    expect(
      (
        mocked.forkLayerProps.at(-1) as {
          readonly forkTimelineItems?: readonly TimelineWindowItem[];
        }
      ).forkTimelineItems,
    ).toEqual([sampleForkReply]);
    expect(mocked.setExplicitTarget).toHaveBeenCalledWith(
      { conversationId: mainId },
      "user-select",
    );
  });

  it("renders persisted L2 exodus_ui views and L3 html_render blocks, blocks untrusted dynamic-tool L1 spoofing, and never synthesizes unpersisted L2 views", () => {
    render(mainId);
    const { renderRichContentSlot } = lastTimelineProps();

    expect(renderRichContentSlot?.(toolRow({ layer: "system", card: { kind: "approval" } }))).toBe(
      null,
    );

    const l2Html = renderToStaticMarkup(
      <>{renderRichContentSlot?.(toolRow({ viewId: l2View.viewId }, "exodus_ui"))}</>,
    );
    expect(l2Html).toContain('data-testid="rich-content" data-blocks="1"');

    const unpersistedL2Html = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        {renderRichContentSlot?.(toolRow({ viewId: "view-not-persisted", nodes: [] }, "exodus_ui"))}
      </GTProvider>,
    );
    expect(unpersistedL2Html).toContain('data-slot="rich-view-pending"');
    expect(unpersistedL2Html).not.toContain('data-testid="rich-content"');

    const l3Html = renderToStaticMarkup(
      <>
        {renderRichContentSlot?.(
          toolRow(
            {
              htmlRender: {
                attachmentId: "att-html",
                title: "Architecture diagram",
                height: 320,
              },
            },
            "html_render",
          ),
        )}
      </>,
    );
    expect(l3Html).toContain('data-testid="rich-content" data-blocks="1"');

    expect(renderRichContentSlot?.(toolRow({ layer: "system", card: { kind: "unknown" } }))).toBe(
      null,
    );
    expect(renderRichContentSlot?.(toolRow("plain text"))).toBe(null);
  });

  it("opens diffs and project files in the Space resources panel", () => {
    render(mainId);
    const { onJumpToDiff, onOpenFile } = lastTimelineProps();
    const item = toolRow(undefined);
    onJumpToDiff?.({ item });
    expect(mocked.addViewToResources).toHaveBeenCalledWith({
      kind: "diff",
      projectId,
      scope: { kind: "working_tree" },
    });
    onOpenFile?.({ item, path: "src/app.ts" });
    expect(mocked.addViewToResources).toHaveBeenLastCalledWith({
      kind: "file",
      projectId,
      path: "src/app.ts",
    });
    mocked.addViewToResources.mockClear();
    onOpenFile?.({ item, path: "/etc/passwd" });
    expect(mocked.addViewToResources).not.toHaveBeenCalled();
  });

  it("opens changes by original run and checkpoint instead of using display order or the live tree", () => {
    render(mainId);
    const { onJumpToDiff } = lastTimelineProps();
    const row = sampleForkReply;
    const runId = RunId.make("run-7");
    const threadId = ThreadId.make("thread-7");
    const checkpointId = CheckpointId.make("cp:7");
    const scopeId = CheckpointScopeId.make("scope:7");
    const item: TimelineWindowItem = {
      ...row,
      conversationId: mainId,
      messageId: null,
      runId,
      threadId,
      bindingGeneration: PositiveInt.make(1),
      displayOrder: NonNegativeInt.make(99),
      item: {
        id: row.turnItemId,
        runId,
        threadId,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: NonNegativeInt.make(7),
        status: "completed",
        title: null,
        startedAt: row.item.startedAt,
        completedAt: row.item.completedAt,
        updatedAt: row.item.updatedAt,
        type: "checkpoint",
        checkpointId,
        scopeId,
        files: [],
      },
    };
    onJumpToDiff?.({ item, path: "src/app.ts" });
    expect(mocked.addViewToResources).toHaveBeenCalledExactlyOnceWith({
      kind: "diff",
      projectId,
      scope: {
        kind: "turn",
        conversationId: mainId,
        bindingId: row.bindingId,
        bindingGeneration: 1,
        environmentId,
        threadId,
        runId,
        checkpoint: { id: checkpointId, scopeId },
        path: "src/app.ts",
      },
    });
    onJumpToDiff?.({ item: { ...item, runId: null } });
    onJumpToDiff?.({ item, path: "../outside.ts" });
    expect(mocked.addViewToResources).toHaveBeenCalledTimes(1);
  });

  it("routes a confirmed Fork from the Main rail to the Fork conversation layer", async () => {
    mocked.dispatchCommand.mockResolvedValue({
      _tag: "Success",
      value: {
        requestId: RequestId.make("req-test"),
        receiptId: ReceiptId.make("rcpt-fork"),
        command: "fork.createNative",
        createdAt: "2026-11-30T10:00:00.000Z",
        outcome: {
          kind: "success",
          value: { kind: "created", fork: { forkConversationId: forkId } },
        },
      },
    });
    render(mainId);
    const rail = mocked.branchRailProps.at(-1) as {
      readonly onForkFromHere: (item: TimelineWindowItem) => void;
    };
    rail.onForkFromHere({ ...sampleForkReply, conversationId: mainId, projectId: null });
    expect(mocked.dispatchCommand).toHaveBeenCalledExactlyOnceWith(
      environmentId,
      expect.objectContaining({
        command: "fork.createNative",
        payload: expect.objectContaining({
          originConversationId: mainId,
          originBindingId: sampleForkReply.bindingId,
          originCutRunId: sampleForkReply.runId,
        }),
      }),
    );
    await vi.waitFor(() => {
      expect(mocked.openResourceInTemporaryLayer).toHaveBeenCalledExactlyOnceWith(
        { kind: "conversation", conversationId: forkId, presentation: "timeline" },
        { container: "activity" },
      );
      expect(mocked.setExplicitTarget).not.toHaveBeenCalled();
      expect(mocked.activateView).not.toHaveBeenCalled();
    });
    expect(render(forkId)).toContain('data-testid="fork-layer"');
  });

  it("creates a nested Fork from the visible original Fork rail, not from its Main conversation", async () => {
    const childFork = ConversationId.make("conversation-fork-child");
    const cut = { ...sampleForkReply, projectId: null };
    const defaultState = makeWorkspaceDomainState();
    const originalBinding = defaultState.bindings[cut.bindingId]!;
    mocked.state = {
      ...defaultState,
      bindings: {
        ...defaultState.bindings,
        [cut.bindingId]: { ...originalBinding, kind: "bot_fork", conversationId: forkId },
      },
      forks: {
        [forkId]: {
          forkConversationId: forkId,
          botId,
          originConversationId: mainId,
          bindingId: cut.bindingId,
          status: "active",
        },
      },
    };
    mocked.activeTarget = { conversationId: forkId };
    mocked.controlsItems = [cut];
    mocked.dispatchCommand.mockResolvedValue({
      _tag: "Success",
      value: {
        requestId: RequestId.make("req-test"),
        receiptId: ReceiptId.make("rcpt-nested-fork"),
        command: "fork.createNative",
        createdAt: "2026-11-30T10:00:00.000Z",
        outcome: {
          kind: "success",
          value: { kind: "created", fork: { forkConversationId: childFork } },
        },
      },
    });

    expect(render(forkId)).toContain('data-testid="branch-rail"');
    mocked.setExplicitTarget.mockClear();
    mocked.activateView.mockClear();
    const rail = mocked.branchRailProps.at(-1) as {
      readonly conversationId: ConversationId;
      readonly loadedItems: readonly TimelineWindowItem[];
      readonly onForkFromHere: (item: TimelineWindowItem) => void;
    };
    expect(rail.conversationId).toBe(forkId);
    expect(rail.loadedItems).toEqual([cut]);
    rail.onForkFromHere(cut);

    expect(mocked.dispatchCommand).toHaveBeenCalledExactlyOnceWith(
      environmentId,
      expect.objectContaining({
        command: "fork.createNative",
        payload: expect.objectContaining({
          originConversationId: forkId,
          originBindingId: cut.bindingId,
          originCutRunId: cut.runId,
        }),
      }),
    );
    await vi.waitFor(() => {
      expect(mocked.openResourceInTemporaryLayer).toHaveBeenCalledExactlyOnceWith(
        { kind: "conversation", conversationId: childFork, presentation: "timeline" },
        { container: "activity" },
      );
      expect(mocked.setExplicitTarget).not.toHaveBeenCalled();
      expect(mocked.activateView).not.toHaveBeenCalled();
    });
  });

  it("deduplicates concurrent Fork from here clicks and suppresses late focus changes after navigating away", async () => {
    let resolveDispatch!: (value: unknown) => void;
    mocked.dispatchCommand.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveDispatch = resolve;
        }),
    );

    render(mainId);
    const onForkFromHere = mocked.branchRailProps.at(-1)?.onForkFromHere;
    expect(onForkFromHere).toBeTypeOf("function");

    const forkableItem = { ...sampleForkReply, conversationId: mainId, projectId: null };
    onForkFromHere?.(forkableItem);
    onForkFromHere?.(forkableItem);
    expect(mocked.dispatchCommand).toHaveBeenCalledTimes(1);

    // User navigates to another conversation while the fork command is still in flight.
    mocked.activeTarget = { conversationId: roomConversationId };
    resolveDispatch({
      _tag: "Success",
      value: {
        requestId: RequestId.make("req-test"),
        receiptId: ReceiptId.make("rcpt-fork"),
        command: "fork.createNative",
        createdAt: "2026-11-30T10:00:00.000Z",
        outcome: {
          kind: "success",
          value: {
            kind: "created",
            fork: { forkConversationId: ConversationId.make("conv-fork-late") },
          },
        },
      },
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(mocked.openResourceInTemporaryLayer).not.toHaveBeenCalled();
    expect(mocked.setExplicitTarget).not.toHaveBeenCalled();
    expect(mocked.activateView).not.toHaveBeenCalled();
  });

  it.each(["verified", "wrong revision", "foreign view", "lost focus"] as const)(
    "reveals a cited passage only for a verified replay in the focused workspace (%s)",
    async (scenario) => {
      const componentId = RichComponentId.make("citation");
      const sourceRef = { sourceId: SourceId.make("source"), revision: Revision.make(1) };
      const { viewId } = l2View;
      const replay = Promise.withResolvers<RichReplaySuccess>();
      mocked.atomCommand.mockReturnValueOnce(replay.promise);
      using toast = vi.spyOn(toastManager, "add").mockImplementation(() => "citation-toast");
      renderRichView(viewId).onJumpToSource!({ viewId, componentId, sourceRef });
      expect(mocked.atomCommand).toHaveBeenCalledExactlyOnceWith({
        environmentId,
        input: { viewId, conversationId: mainId, excerptComponentId: componentId },
      });
      if (scenario === "lost focus") mocked.spaceRevision++;
      const anchor = {
        bindingId: BindingId.make("earlier"),
        turnItemId: sampleForkReply.turnItemId,
      };
      replay.resolve({
        _tag: "Success",
        value: {
          kind: "ready",
          view: {
            ...l2View,
            conversationId: scenario === "foreign view" ? forkId : mainId,
            nodes: [
              [
                "excerpt",
                {
                  id: componentId,
                  author: { kind: "user" },
                  snippet: "Citation",
                  sourceRef:
                    scenario === "wrong revision"
                      ? { ...sourceRef, revision: Revision.make(2) }
                      : sourceRef,
                },
              ],
            ],
          },
          excerptTarget: { conversationId: mainId, messageId: "cited", ...anchor },
        },
      });
      await replay.promise;
      const jump = readPendingHistoryJump(environmentId, mainId);
      if (scenario === "verified") {
        expect(jump).toMatchObject({ anchor, intent: "source-link" });
        expect(consumePendingHistoryJump(jump!)).toBe(true);
      } else {
        expect(jump).toBeNull();
      }
      if (scenario === "wrong revision" || scenario === "foreign view") {
        expect(toast).toHaveBeenCalledExactlyOnceWith({
          type: "error",
          title: "Unable to open referenced history.",
        });
      } else {
        expect(toast).not.toHaveBeenCalled();
      }
      expect(mocked.setExplicitTarget).not.toHaveBeenCalled();
    },
  );

  it.each(["ready", "not_found"] as const)(
    "opens an artifact from fresh replay, not the displayed cache (%s)",
    async (kind) => {
      const node = artifactView.nodes[0];
      if (
        !Array.isArray(node) ||
        node[0] !== "artifact" ||
        node[1].metadata?.location.kind !== "project_relative"
      ) {
        throw new Error("Expected project-relative artifact fixture");
      }
      const artifactProps = node[1];
      const artifactMeta = artifactProps.metadata!;
      const artifactLocation = artifactMeta.location;
      if (artifactLocation.kind !== "project_relative") {
        throw new Error("Expected project-relative artifact fixture");
      }
      mocked.persistedViews.set(artifactView.viewId, {
        ...artifactView,
        nodes: [
          [
            "artifact",
            {
              ...artifactProps,
              metadata: {
                ...artifactMeta,
                location: {
                  ...artifactLocation,
                  relativePath: ProjectRelativePath.make("stale-preview.md"),
                },
              },
            },
          ],
        ],
      });
      const replay = Promise.withResolvers<RichReplaySuccess>();
      mocked.atomCommand.mockReturnValueOnce(replay.promise);
      using toast = vi.spyOn(toastManager, "add").mockImplementation(() => "preview-toast");

      renderRichView(artifactView.viewId).onOpenArtifactPreview!({
        viewId: artifactView.viewId,
        componentId: artifactProps.id,
        sourceRef: artifactProps.sourceRef,
        previewMode: artifactProps.previewMode ?? "file",
      });

      expect(mocked.atomCommand).toHaveBeenCalledExactlyOnceWith({
        environmentId,
        input: { viewId: artifactView.viewId, conversationId: mainId },
      });
      expect(mocked.addViewToResources).not.toHaveBeenCalled();
      expect(toast).not.toHaveBeenCalled();

      replay.resolve({
        _tag: "Success",
        value:
          kind === "ready" ? { kind, view: artifactView } : { kind, viewId: artifactView.viewId },
      });
      await replay.promise;

      if (kind === "ready") {
        expect(mocked.addViewToResources).toHaveBeenCalledExactlyOnceWith({
          kind: "file",
          projectId,
          path: "README.md",
        });
        expect(toast).not.toHaveBeenCalled();
      } else {
        expect(mocked.addViewToResources).not.toHaveBeenCalled();
        expect(toast).toHaveBeenCalledExactlyOnceWith({
          type: "error",
          title: "Preview unavailable",
        });
      }
    },
  );

  it("reflects the shared companion slot in Main and toggles it without selecting the Bot again", () => {
    const onOpenBotCompanion = vi.fn();
    const onToggleCompanion = vi.fn();
    renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <WorkspaceContactActions
          value={{
            onCreate: vi.fn(),
            onOpenBotCompanion,
            onOpenRoomCompanion: vi.fn(),
            onOpenRoomConfig: vi.fn(),
            companionOpen: true,
            onToggleCompanion,
          }}
        >
          <ConnectedConversationWorkspace
            resource={{ kind: "conversation", conversationId: mainId }}
            container="activity"
            visible
          />
        </WorkspaceContactActions>
      </GTProvider>,
    );
    const header = mocked.headerProps.at(-1) as { readonly onOpenCompanion: () => void };
    expect(header).toMatchObject({ botId, companionOpen: true, visible: true });
    header.onOpenCompanion();
    expect(onToggleCompanion).toHaveBeenCalledOnce();
    expect(onOpenBotCompanion).not.toHaveBeenCalled();
    expect(mocked.dispatchCommand).not.toHaveBeenCalled();
  });

  it("leaves model selection to the Fork composer and wires inline slots and companion toggles", async () => {
    const onOpenBotCompanion = vi.fn();
    const onOpenRoomCompanion = vi.fn();
    renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <WorkspaceContactActions
          value={{
            onCreate: vi.fn(),
            onOpenBotCompanion,
            onOpenRoomCompanion,
            onOpenRoomConfig: vi.fn(),
          }}
        >
          <ConnectedConversationWorkspace
            resource={{ kind: "conversation", conversationId: mainId }}
            container="activity"
            visible
          />
        </WorkspaceContactActions>
      </GTProvider>,
    );

    const mainTimeline = lastTimelineProps();
    const workerHtml = renderToStaticMarkup(
      <>
        {mainTimeline.renderWorkerDelegationSlot?.({
          bindingId: BindingId.make("bind-w"),
          anchors: [],
        })}
      </>,
    );
    expect(workerHtml).toContain(
      `data-testid="worker-delegation" data-conversation="${mainId}" data-binding="bind-w" data-anchor-count="0"`,
    );

    mainTimeline.onOpenForkLayer?.(forkId, {} as never);
    expect(mocked.openResourceInTemporaryLayer).toHaveBeenCalledExactlyOnceWith(
      { kind: "conversation", conversationId: forkId, presentation: "timeline" },
      { container: "activity" },
    );
    expect(mocked.setExplicitTarget).not.toHaveBeenCalled();

    expect(mainTimeline.onRespondApproval).toBeUndefined();
    expect(mainTimeline.onRespondUserInput).toBeUndefined();

    const headerProps = mocked.headerProps.at(-1) as {
      readonly onOpenCompanion?: () => void;
      readonly onToggleCompanion?: () => void;
      readonly onGrantRequired?: unknown;
    };
    expect(headerProps.onGrantRequired).toBeUndefined();
    expect(headerProps.onToggleCompanion).toBeUndefined();
    headerProps.onOpenCompanion?.();
    expect(onOpenBotCompanion).toHaveBeenCalledWith(botId);

    // The connected composer owns model selection in this view.
    const onToggleCompanion = vi.fn();
    onOpenBotCompanion.mockClear();
    renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <WorkspaceContactActions
          value={{
            onCreate: vi.fn(),
            onOpenBotCompanion,
            onOpenRoomCompanion,
            onOpenRoomConfig: vi.fn(),
            companionOpen: true,
            onToggleCompanion,
          }}
        >
          <ConnectedConversationWorkspace
            resource={{ kind: "conversation", conversationId: forkId }}
            container="activity"
            visible
          />
        </WorkspaceContactActions>
      </GTProvider>,
    );
    const forkProps = mocked.forkLayerProps.at(-1) as {
      readonly modelOptions?: readonly { readonly label: string }[];
      readonly onToggleCompanion?: () => void;
    };
    expect(forkProps.modelOptions).toBeUndefined();
    expect(mocked.composerProps.at(-1)).toMatchObject({ conversationId: forkId });
    forkProps.onToggleCompanion?.();
    expect(onToggleCompanion).toHaveBeenCalledTimes(1);
    expect(onOpenBotCompanion).not.toHaveBeenCalled();

    // Branch rail receives assistantAuthorLabel for Main conversations
    const mainRailProps = mocked.branchRailProps.at(0) as
      | { readonly assistantAuthorLabel?: string }
      | undefined;
    expect(mainRailProps?.assistantAuthorLabel).toBe("Mira");
  });
});

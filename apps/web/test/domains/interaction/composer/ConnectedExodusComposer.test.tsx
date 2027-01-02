import { ProjectionCursor } from "@exodus/contracts/protocol/projection";
import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
} from "@exodus/client-runtime/execution";
import { selectPhysicalResourceWaitSummary } from "@exodus/client-runtime/host";
import {
  currentBindingKey,
  emptyDomainProjectionState,
  roomMemberKey,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import type { EnvironmentProject } from "@exodus/client-runtime/workspace";
import type { ExecutionThreadProjection } from "@exodus/contracts/execution";
import type { ClientSettings, ServerProvider } from "@exodus/contracts/host";
import {
  BindingId,
  ConversationId,
  EntityVersion,
  EnvironmentId,
  MessageId,
  PositiveInt,
  ProjectId,
  Revision,
  RoomId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  isComposerThinking,
  isTimelineThinking,
} from "~/domains/interaction/queue/queueController";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import {
  deriveComposerContextCompaction,
  deriveConversationQueueStateFromThread,
  deriveComposerModelSummary,
  deriveComposerTargetBinding,
  deriveMentionBotsFromProjection,
} from "~/domains/interaction/composer/composerProjection";
import type { useComposerPathSearch } from "~/environments/workspace/filesystem";

import { ConnectedExodusComposer } from "~/domains/interaction/composer/ExodusComposer";
import { toggleRoomDraftRecipient } from "~/domains/interaction/composer/composerRoomRecipients";
import {
  BOT_ALPHA,
  BOT_BETA,
  CONV_MAIN,
  PROJECT_ONE,
  PROVIDER_MAIN,
  makeMemoryStorage,
} from "./composer.test-fixtures";

const mockedConnectedState = vi.hoisted(() => ({
  connected: true,
  environmentId: null as EnvironmentId | null,
  projects: [] as ReadonlyArray<
    Pick<EnvironmentProject, "id" | "environmentId" | "title" | "isScratch">
  >,
  providersByEnvironment: new Map<EnvironmentId, ReadonlyArray<ServerProvider>>(),
  domainState: undefined as DomainProjectionState | undefined,
  threadState: undefined as EnvironmentThreadState | undefined,
  secondaryThreads: vi.fn(
    (_environmentId: EnvironmentId | null, _threadIds: readonly ThreadId[]) =>
      new Map<ThreadId, EnvironmentThreadState>(),
  ),
  dispatch: vi.fn(),
}));

vi.mock("~/environments/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/environments/environments")>()),
  usePrimaryEnvironmentId: () => mockedConnectedState.environmentId,
  useEnvironment: () => ({
    connection: { phase: mockedConnectedState.connected ? "connected" : "disconnected" },
  }),
  useEnvironmentProviders: () => mockedConnectedState.providersByEnvironment,
}));

vi.mock("~/environments/entities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/environments/entities")>()),
  useProjects: () => mockedConnectedState.projects,
}));

vi.mock("~/environments/exodus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/exodus")>();
  return {
    ...actual,
    useExodusDomainProjection: () => ({
      status: "ready" as const,
      state: mockedConnectedState.domainState ?? emptyDomainProjectionState,
      error: null,
    }),
    useExodusPhysicalResource: () => ({
      admission: { status: "ready" as const, state: null, error: null },
      hostResources: { status: "ready" as const, state: null, error: null },
      telemetry: { status: "ready" as const, state: null, error: null },
      waitSummary: selectPhysicalResourceWaitSummary(null, null),
    }),
    useExodusPhysicalResourceWaitSummary: () => selectPhysicalResourceWaitSummary(null, null),
    useExodusDispatchCommand: () => mockedConnectedState.dispatch,
  };
});

vi.mock("~/environments/threads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/environments/threads")>()),
  useEnvironmentThread: () => mockedConnectedState.threadState ?? EMPTY_ENVIRONMENT_THREAD_STATE,
  useQuietEnvironmentThreads: mockedConnectedState.secondaryThreads,
}));

vi.mock("~/domains/interaction/target/useInteractionTarget", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/domains/interaction/target/useInteractionTarget")>()),
  useActiveInteractionTarget: (store: { getActiveTarget: () => unknown }) =>
    store.getActiveTarget(),
}));

vi.mock("~/environments/settings/clientSettings", () => ({
  useClientSettings: (
    selector?: (
      settings: Pick<ClientSettings, "effortDisplay" | "sendShortcut" | "followUpBehavior">,
    ) => unknown,
  ) => {
    const settings = {
      effortDisplay: "label",
      sendShortcut: "mod-enter",
      followUpBehavior: "queue",
    } as const;
    return selector ? selector(settings) : settings;
  },
  useEnvironmentModelPreferences: () => ({ favoriteModels: [] }),
  useToggleEnvironmentModelFavorite: () => vi.fn(),
}));

vi.mock("~/environments/workspace/filesystem", () => ({
  useComposerPathSearch: ((target) => ({
    entries: [],
    error: null,
    isPending: false,
    searchedTarget: { ...target, kind: undefined, imageOnly: undefined },
    searchedQuery: target.query ?? "",
    truncated: false,
    refresh: vi.fn(),
  })) satisfies typeof useComposerPathSearch,
}));

vi.mock("~/rpc/atomHooks", () => ({
  useAtomCommand: () => vi.fn(async () => ({ _tag: "Success", value: undefined })),
}));

vi.mock("~/domains/interaction/voice/useBrowserVoiceControl", () => ({
  useBrowserVoiceControl: () => ({
    status: "unavailable" as const,
    onStart: () => {},
    onStop: () => {},
    onCancel: () => {},
    unavailableTooltip: "Voice input requires a microphone",
  }),
}));

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

describe("ConnectedExodusComposer projection wiring", () => {
  it("renders an active Main Bot target from mocked projections and an empty no-target state cleanly", () => {
    const envId = EnvironmentId.make("env-local");
    const bindingId = BindingId.make("bind-alpha-main");
    const threadId = ThreadId.make("thread-alpha-main");
    const now = "2026-11-30T10:15:00.000Z";

    mockedConnectedState.environmentId = envId;
    mockedConnectedState.projects = [{ id: PROJECT_ONE, environmentId: envId, title: "Exodus" }];
    mockedConnectedState.threadState = EMPTY_ENVIRONMENT_THREAD_STATE;
    mockedConnectedState.domainState = {
      ...emptyDomainProjectionState,
      cursor: ProjectionCursor.make({ streamId: "queue-stream", sequence: 1 }),
      bots: {
        [BOT_ALPHA]: {
          botId: BOT_ALPHA,
          name: "Alpha",
          avatar: "alpha",
          identityColor: "ember",
          defaultModel: {
            instanceId: PROVIDER_MAIN,
            model: "anthropic/claude-sonnet-4",
            effort: "medium",
          },
          lifecycle: "active",
          deletionBarrierAt: null,
          isMain: true,
          version: EntityVersion.make(1),
          createdAt: now,
          updatedAt: now,
        },
      },
      botReadiness: {
        [BOT_ALPHA]: {
          botId: BOT_ALPHA,
          status: "ready",
          model: {
            instanceId: PROVIDER_MAIN,
            model: "anthropic/claude-sonnet-4",
            effort: "medium",
          },
          reason: null,
        },
      },
      conversations: {
        [CONV_MAIN]: {
          conversationId: CONV_MAIN,
          kind: "main",
          botId: BOT_ALPHA,
          version: EntityVersion.make(1),
          createdAt: now,
          updatedAt: now,
        },
      },
      bindings: {
        [bindingId]: {
          bindingId,
          conversationId: CONV_MAIN,
          botId: BOT_ALPHA,
          kind: "bot_main",
          generation: 1,
          projectId: PROJECT_ONE,
          threadId,
          status: "valid",
          invalidationReason: null,
          version: EntityVersion.make(1),
          createdAt: now,
          updatedAt: now,
        },
      },
      currentBindings: {
        [currentBindingKey({ kind: "conversation", conversationId: CONV_MAIN })]: {
          scope: { kind: "conversation", conversationId: CONV_MAIN },
          bindingId,
          version: EntityVersion.make(1),
          updatedAt: now,
        },
      },
    };

    const liveThreadProjection = {
      thread: { id: threadId, queuePause: null, activeProviderThreadId: "current" },
      providerThreads: [{ id: "current", contextUsage: { usedTokens: 20, maxTokens: 100 } }],
      providerSessions: [],
      providerTurns: [
        {
          providerThreadId: "current",
          tokenUsage: { usedTokens: 2500, maxTokens: 10000, updatedAt: now },
        },
        {
          providerThreadId: "retired",
          tokenUsage: { usedTokens: 90, maxTokens: 100, updatedAt: now },
        },
      ],
      turnItems: [],
      visibleTurnItems: [],
      contextTransfers: [],
      messages: [],
      runs: [],
      runtimeRequests: [],
    } as unknown as ExecutionThreadProjection;
    mockedConnectedState.threadState = {
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      status: "live",
      data: Option.some(liveThreadProjection),
    };

    const activeStore = createInteractionTargetStore({ storage: makeMemoryStorage() });
    activeStore.setExplicitTarget({ conversationId: CONV_MAIN }, "user-select");

    const activeHtml = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedExodusComposer store={activeStore} />
      </GTProvider>,
    );
    expect(activeHtml).not.toContain('data-slot="composer-target-strip"');
    expect(activeHtml).toContain('data-thread-status="ready"');
    expect(activeHtml).toContain('data-slot="composer-context-strip"');
    expect(activeHtml).toContain("Context usage 25 percent, 2,500 of 10,000 tokens");
    expect(activeHtml).toContain('aria-label="Attach files"');
    expect(activeHtml).toContain("claude-sonnet-4");
    expect(activeHtml).toContain('data-slot="composer-send-button"');
    expect(activeHtml).toContain('aria-keyshortcuts="Control+Enter Meta+Enter"');
    mockedConnectedState.connected = false;
    try {
      const disconnected = renderToStaticMarkup(
        <GTProvider locale="en" translations={{ en: {} }}>
          <ConnectedExodusComposer store={activeStore} />
        </GTProvider>,
      );
      expect(disconnected).toContain('data-thread-status="loading"');
    } finally {
      mockedConnectedState.connected = true;
    }

    // Scratch project backing a projectless Main Bot must never leak into chip or @file mentions.
    const scratchProjectId = ProjectId.make("project-scratch");
    const otherEnvId = EnvironmentId.make("env-remote");
    mockedConnectedState.projects = [
      { id: scratchProjectId, environmentId: envId, title: "Internal Scratch", isScratch: true },
      { id: scratchProjectId, environmentId: otherEnvId, title: "Foreign Project" },
    ];
    mockedConnectedState.domainState = {
      ...mockedConnectedState.domainState,
      bindings: {
        [bindingId]: {
          ...mockedConnectedState.domainState.bindings[bindingId]!,
          projectId: scratchProjectId,
        },
      },
    };
    activeStore.setDraftText(CONV_MAIN, "Check @");
    const scratchHtml = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedExodusComposer store={activeStore} mentionPaths={["secret-scratch-file.ts"]} />
      </GTProvider>,
    );
    // Main 1:1 suppresses @bot mentions and scratch projects never leak into chips or @file mentions.
    expect(scratchHtml).not.toContain('data-slot="composer-mention-popover"');
    expect(scratchHtml).not.toContain('data-slot="composer-project-chip"');
    expect(scratchHtml).not.toContain("Internal Scratch");
    expect(scratchHtml).not.toContain("Foreign Project");
    expect(scratchHtml).not.toContain("secret-scratch-file.ts");
    const derivedScratchTarget = deriveComposerTargetBinding({
      domainState: mockedConnectedState.domainState,
      activeTarget: { conversationId: CONV_MAIN },
      projects: [{ id: scratchProjectId, title: "Internal Scratch", isScratch: true }],
    });
    expect(derivedScratchTarget?.projectId).toBeNull();
    const liveThread = mockedConnectedState.threadState;
    const scratchState = mockedConnectedState.domainState;
    const compact = (
      threadState: EnvironmentThreadState,
      projects = mockedConnectedState.projects,
    ) => deriveComposerContextCompaction(scratchState, derivedScratchTarget, threadState, projects);
    expect(compact(liveThread)?.busy).toBe(false);
    // A bound project without an explicit grant still has read access.
    expect(compact(liveThread, [])?.busy).toBe(false);
    expect(compact({ ...liveThread, status: "cached" })).toBeUndefined();
    expect(compact({ ...liveThread, error: Option.some("offline") })).toBeUndefined();
    const withProjection = (fields: object) =>
      compact({
        ...liveThread,
        data: Option.some({
          ...liveThreadProjection,
          ...fields,
        } as ExecutionThreadProjection),
      });
    expect(
      withProjection({ thread: { ...liveThreadProjection.thread, id: ThreadId.make("other") } }),
    ).toBeUndefined();
    expect(
      withProjection({ thread: { ...liveThreadProjection.thread, activeProviderThreadId: null } }),
    ).toBeUndefined();
    expect(
      withProjection({
        thread: { ...liveThreadProjection.thread, queuePause: { hold: { reason: "user" } } },
      })?.busy,
    ).toBe(true);
    expect(
      withProjection({
        visibleTurnItems: [
          { item: { type: "compaction", providerThreadId: "current", status: "running" } },
        ],
      })?.busy,
    ).toBe(true);
    expect(withProjection({ runs: [{ status: "queued" }] })?.busy).toBe(false);
    const accepted = deriveComposerContextCompaction(
      {
        ...scratchState,
        executionRuns: {
          queued: {
            version: 1,
            run: {
              id: RunId.make("queued"),
              threadId,
              ordinal: 1,
              providerThreadId: null,
              userMessageId: MessageId.make("my-request"),
              activeAttemptId: null,
              status: "queued",
              requestedAt: DateTime.makeUnsafe(now),
              startedAt: null,
            },
          },
        },
      },
      derivedScratchTarget,
      liveThread,
      mockedConnectedState.projects,
    );
    expect(accepted?.busy).toBe(true);
    expect(accepted?.hasRun("my-request")).toBe(true);
    expect(accepted?.hasRun("other")).toBe(false);
    expect(derivedScratchTarget?.projectName).toBeNull();
    const thinking = (fields: object) => {
      const threadState: EnvironmentThreadState = {
        ...liveThread,
        data: Option.some({
          ...liveThreadProjection,
          runs: [{ id: "answer", status: "running", activeAttemptId: "attempt" }],
          providerTurns: [{ id: "turn", runAttemptId: "attempt", ordinal: 1, status: "running" }],
          nodes: [],
          ...fields,
        } as unknown as ExecutionThreadProjection),
      };
      const { queueState } = deriveConversationQueueStateFromThread({
        target: derivedScratchTarget,
        queueRuns: Option.getOrNull(threadState.data)?.runs ?? null,
        threadState,
        threadId,
        resourceWait: null,
      });
      const composer = isComposerThinking(threadState, queueState);
      expect(
        isTimelineThinking(threadState, Option.getOrNull(threadState.data)?.runs ?? null),
      ).toBe(composer);
      expect(isTimelineThinking(threadState, null)).toBe(false);
      return composer;
    };
    expect(thinking({})).toBe(true);
    expect(
      thinking({
        visibleTurnItems: [{ item: { type: "assistant_message", runId: "answer", text: "你好" } }],
      }),
    ).toBe(false);
    expect(
      thinking({ nodes: [{ providerTurnId: "turn", kind: "tool_call", status: "running" }] }),
    ).toBe(false);
    expect(thinking({ providerTurns: [] })).toBe(false);
    expect(thinking({ runtimeRequests: [{ status: "pending" }] })).toBe(false);
    const preamble = {
      item: {
        type: "assistant_message",
        runId: "answer",
        providerTurnId: "turn",
        ordinal: 1,
        text: "I will check.",
      },
    };
    const toolItem = {
      item: {
        type: "dynamic_tool",
        runId: "answer",
        providerTurnId: "turn",
        ordinal: 2,
        nodeId: "tool",
      },
    };
    const toolNode = { id: "tool", providerTurnId: "turn", kind: "tool_call", status: "completed" };
    // Actual Pi keeps the same provider turn for the post-tool model call.
    expect(thinking({ visibleTurnItems: [preamble], nodes: [toolNode] })).toBe(false);
    expect(thinking({ visibleTurnItems: [preamble, toolItem], nodes: [toolNode] })).toBe(true);
    expect(
      thinking({
        visibleTurnItems: [preamble, toolItem],
        nodes: [{ ...toolNode, status: "failed" }],
      }),
    ).toBe(true);
    expect(
      thinking({
        visibleTurnItems: [preamble, toolItem],
        nodes: [{ ...toolNode, status: "running" }],
      }),
    ).toBe(false);
    expect(
      thinking({
        visibleTurnItems: [preamble, toolItem],
        nodes: [{ ...toolNode, status: "waiting" }],
      }),
    ).toBe(false);
    expect(
      thinking({
        visibleTurnItems: [
          preamble,
          toolItem,
          { item: { ...preamble.item, ordinal: 3, text: "Answer" } },
        ],
        nodes: [toolNode],
      }),
    ).toBe(false);
    // An unrelated or unordered tool cannot re-label existing prose.
    expect(
      thinking({
        visibleTurnItems: [preamble, { item: { ...toolItem.item, providerTurnId: "other-turn" } }],
        nodes: [toolNode],
      }),
    ).toBe(false);
    expect(
      deriveMentionBotsFromProjection(mockedConnectedState.domainState, derivedScratchTarget),
    ).toEqual([]);

    mockedConnectedState.domainState = emptyDomainProjectionState;
    mockedConnectedState.projects = [];
    const emptyStore = createInteractionTargetStore({ storage: makeMemoryStorage() });

    const emptyHtml = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedExodusComposer store={emptyStore} />
      </GTProvider>,
    );
    expect(emptyHtml).toContain("No conversation selected");
    expect(emptyHtml).toContain('data-thread-status="unbound"');
    expect(emptyHtml).not.toContain('data-slot="composer-context-strip"');
    expect(emptyHtml).not.toContain('data-slot="composer-project-chip"');
    expect(emptyHtml).not.toContain("claude-sonnet-4");
    expect(emptyHtml).toContain('data-slot="composer-send-button"');
  });

  it("binds ConnectedExodusComposer to its explicit conversationId even when another conversation is globally selected", () => {
    const envId = EnvironmentId.make("env-local");
    const convA = ConversationId.make("conv-a");
    const convB = ConversationId.make("conv-b");
    const now = "2026-11-30T10:15:00.000Z";

    mockedConnectedState.environmentId = envId;
    mockedConnectedState.projects = [];
    mockedConnectedState.threadState = EMPTY_ENVIRONMENT_THREAD_STATE;
    mockedConnectedState.domainState = {
      ...emptyDomainProjectionState,
      bots: {
        [BOT_ALPHA]: {
          botId: BOT_ALPHA,
          name: "Alpha",
          avatar: "alpha",
          identityColor: "ember",
          defaultModel: {
            instanceId: PROVIDER_MAIN,
            model: "model-alpha",
            effort: null,
          },
          lifecycle: "active",
          deletionBarrierAt: null,
          isMain: true,
          version: EntityVersion.make(1),
          createdAt: now,
          updatedAt: now,
        },
        [BOT_BETA]: {
          botId: BOT_BETA,
          name: "Beta",
          avatar: "beta",
          identityColor: "sage",
          defaultModel: {
            instanceId: PROVIDER_MAIN,
            model: "model-beta",
            effort: null,
          },
          lifecycle: "active",
          deletionBarrierAt: null,
          isMain: true,
          version: EntityVersion.make(1),
          createdAt: now,
          updatedAt: now,
        },
      },
      conversations: {
        [convA]: {
          conversationId: convA,
          kind: "main",
          botId: BOT_ALPHA,
          version: EntityVersion.make(1),
          createdAt: now,
          updatedAt: now,
        },
        [convB]: {
          conversationId: convB,
          kind: "main",
          botId: BOT_BETA,
          version: EntityVersion.make(1),
          createdAt: now,
          updatedAt: now,
        },
      },
    };

    const store = createInteractionTargetStore({ storage: makeMemoryStorage() });
    store.setExplicitTarget({ conversationId: convB }, "user-select");
    store.setDraftText(convA, "Draft strictly for A");
    store.setDraftText(convB, "Draft strictly for B");

    const htmlA = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedExodusComposer store={store} conversationId={convA} />
      </GTProvider>,
    );
    expect(htmlA).toContain("Draft strictly for A");
    expect(htmlA).not.toContain("Draft strictly for B");
    expect(htmlA).toContain("model-alpha");
    expect(htmlA).not.toContain("model-beta");
    expect(htmlA).toContain('data-thread-status="no_thread"');
    expect(htmlA).toContain("Context usage unavailable");
    expect(htmlA).toContain('data-known="false"');
  });

  it("surfaces explicit thread loading and error states instead of fabricating empty ready queues", () => {
    const envId = EnvironmentId.make("env-local");
    const bindingId = BindingId.make("bind-alpha-state");
    const threadId = ThreadId.make("thread-alpha-state");
    const now = "2026-11-30T10:15:00.000Z";

    mockedConnectedState.environmentId = envId;
    mockedConnectedState.projects = [];
    mockedConnectedState.domainState = {
      ...emptyDomainProjectionState,
      bots: {
        [BOT_ALPHA]: {
          botId: BOT_ALPHA,
          name: "Alpha",
          avatar: "alpha",
          identityColor: "ember",
          defaultModel: null,
          lifecycle: "active",
          deletionBarrierAt: null,
          isMain: true,
          version: EntityVersion.make(1),
          createdAt: now,
          updatedAt: now,
        },
      },
      conversations: {
        [CONV_MAIN]: {
          conversationId: CONV_MAIN,
          kind: "main",
          botId: BOT_ALPHA,
          version: EntityVersion.make(1),
          createdAt: now,
          updatedAt: now,
        },
      },
      bindings: {
        [bindingId]: {
          bindingId,
          conversationId: CONV_MAIN,
          botId: BOT_ALPHA,
          kind: "bot_main",
          generation: 1,
          projectId: null,
          threadId,
          status: "valid",
          invalidationReason: null,
          version: EntityVersion.make(1),
          createdAt: now,
          updatedAt: now,
        },
      },
      currentBindings: {
        [currentBindingKey({ kind: "conversation", conversationId: CONV_MAIN })]: {
          scope: { kind: "conversation", conversationId: CONV_MAIN },
          bindingId,
          version: EntityVersion.make(1),
          updatedAt: now,
        },
      },
    };

    const store = createInteractionTargetStore({ storage: makeMemoryStorage() });
    store.setDraftText(CONV_MAIN, "Waiting to send");

    mockedConnectedState.threadState = EMPTY_ENVIRONMENT_THREAD_STATE;
    const loadingHtml = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedExodusComposer store={store} conversationId={CONV_MAIN} />
      </GTProvider>,
    );
    expect(loadingHtml).toContain('data-thread-status="loading"');
    expect(loadingHtml).toContain("Choose model");
    expect(loadingHtml).toMatch(/data-slot="composer-send-button"[^>]*disabled=""/);

    mockedConnectedState.threadState = {
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      error: Option.some("Thread stream disconnected"),
    };
    const errorHtml = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedExodusComposer store={store} conversationId={CONV_MAIN} />
      </GTProvider>,
    );
    expect(errorHtml).toContain('data-thread-status="error"');
    expect(errorHtml).toContain("Thread stream disconnected");
    expect(errorHtml).toMatch(/data-slot="composer-send-button"[^>]*disabled=""/);

    const state = mockedConnectedState.domainState;
    mockedConnectedState.domainState = {
      ...state,
      bindings: {
        [bindingId]: {
          ...state.bindings[bindingId]!,
          status: "invalidated",
          invalidationReason: "grant_revoked",
        },
      },
    };
    mockedConnectedState.threadState = EMPTY_ENVIRONMENT_THREAD_STATE;
    const revoked = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedExodusComposer store={store} conversationId={CONV_MAIN} />
      </GTProvider>,
    );
    expect(revoked).toContain('data-thread-status="error"');
    expect(revoked).toContain("This conversation segment is no longer valid.");
    expect(revoked).toMatch(/data-slot="composer-send-button"[^>]*disabled=""/);
  });

  it("natively renders Room recipients, preserves selection across remounts, and surfaces unavailable/invalid recipients", () => {
    const envId = EnvironmentId.make("env-local");
    const roomId = RoomId.make("room-review");
    const roomConvId = ConversationId.make("conv-room-review");
    const now = "2026-11-30T10:15:00.000Z";
    const membershipBase = {
      roomId,
      status: "active" as const,
      revision: Revision.make(1),
      joinedAt: now,
      removedAt: null,
      updatedAt: now,
    };

    mockedConnectedState.environmentId = envId;
    mockedConnectedState.projects = [];
    mockedConnectedState.threadState = EMPTY_ENVIRONMENT_THREAD_STATE;
    const baseRoomState: DomainProjectionState = {
      ...emptyDomainProjectionState,
      bots: {
        [BOT_ALPHA]: {
          botId: BOT_ALPHA,
          name: "Alpha",
          avatar: "alpha",
          identityColor: "ember",
          defaultModel: null,
          lifecycle: "active",
          deletionBarrierAt: null,
          isMain: true,
          version: EntityVersion.make(1),
          createdAt: now,
          updatedAt: now,
        },
        [BOT_BETA]: {
          botId: BOT_BETA,
          name: "Reviewer",
          avatar: "beta",
          identityColor: "sage",
          defaultModel: null,
          lifecycle: "active",
          deletionBarrierAt: null,
          isMain: false,
          version: EntityVersion.make(1),
          createdAt: now,
          updatedAt: now,
        },
      },
      rooms: {
        [roomId]: {
          roomId,
          conversationId: roomConvId,
          name: "Review",
          coordinatorBotId: BOT_ALPHA,
          projectId: null,
          nextSeq: PositiveInt.make(1),
          revision: Revision.make(1),
          createdAt: now,
          updatedAt: now,
        },
      },
      roomMembers: {
        [roomMemberKey(roomId, BOT_ALPHA)]: { ...membershipBase, botId: BOT_ALPHA },
        [roomMemberKey(roomId, BOT_BETA)]: { ...membershipBase, botId: BOT_BETA },
      },
      conversations: {
        [roomConvId]: {
          conversationId: roomConvId,
          kind: "room",
          roomId,
          version: EntityVersion.make(1),
          createdAt: now,
          updatedAt: now,
        },
      },
    };
    mockedConnectedState.domainState = baseRoomState;

    const store = createInteractionTargetStore({ storage: makeMemoryStorage() });
    toggleRoomDraftRecipient(
      store,
      roomConvId,
      { activeMemberBotIds: [BOT_ALPHA, BOT_BETA], coordinatorBotId: BOT_ALPHA },
      BOT_BETA,
    );
    store.setDraftText(roomConvId, "Review these notes");

    const selectedHtml = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedExodusComposer store={store} conversationId={roomConvId} />
      </GTProvider>,
    );
    expect(selectedHtml).toContain('data-slot="connected-room-recipient-bar"');
    expect(selectedHtml).not.toContain('data-slot="composer-context-strip"');
    expect(selectedHtml).toContain('aria-label="Remove Reviewer from recipients"');

    // With both selected, the second member must be observed even though the first
    // is a new thread. The second member's error is surfaced, not treated as an empty queue.
    const betaBinding = BindingId.make("room-beta-binding");
    const betaThread = ThreadId.make("room-beta-thread");
    const betaScope = {
      kind: "room_member",
      roomId,
      botId: BOT_BETA,
      scopeProjectId: null,
    } as const;
    mockedConnectedState.domainState = {
      ...baseRoomState,
      currentBindings: {
        [currentBindingKey(betaScope)]: {
          scope: betaScope,
          bindingId: betaBinding,
          version: EntityVersion.make(1),
          updatedAt: now,
        },
      },
      bindings: {
        [betaBinding]: {
          bindingId: betaBinding,
          conversationId: roomConvId,
          botId: BOT_BETA,
          kind: "room_member",
          generation: PositiveInt.make(1),
          projectId: null,
          threadId: betaThread,
          status: "valid",
          invalidationReason: null,
          version: EntityVersion.make(1),
          createdAt: now,
          updatedAt: now,
        },
      },
    };
    mockedConnectedState.secondaryThreads.mockReturnValueOnce(
      new Map([
        [
          betaThread,
          {
            ...EMPTY_ENVIRONMENT_THREAD_STATE,
            error: Option.some("Secondary temporarily unavailable"),
          },
        ],
      ]),
    );
    store.setDraftRoomRecipientBotIds(roomConvId, [BOT_ALPHA, BOT_BETA]);
    const failedSecondary = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedExodusComposer store={store} conversationId={roomConvId} />
      </GTProvider>,
    );
    expect(mockedConnectedState.secondaryThreads).toHaveBeenLastCalledWith(envId, [betaThread]);
    expect(failedSecondary).toContain("Conversation state unavailable. Queue actions are paused.");
    store.setDraftRoomRecipientBotIds(roomConvId, [BOT_BETA]);

    mockedConnectedState.domainState = {
      ...baseRoomState,
      roomMembers: {
        ...baseRoomState.roomMembers,
        [roomMemberKey(roomId, BOT_BETA)]: {
          ...membershipBase,
          botId: BOT_BETA,
          status: "removed",
          removedAt: now,
        },
      },
    };
    const unavailableHtml = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedExodusComposer store={store} conversationId={roomConvId} />
      </GTProvider>,
    );
    expect(unavailableHtml).toContain("Remove unavailable recipients before sending.");
    expect(unavailableHtml).toContain("Reviewer");

    const invalidStorage = makeMemoryStorage();
    invalidStorage.setItem(
      `exodus:interaction-draft:v1:${roomConvId}`,
      JSON.stringify({
        version: 1,
        conversationId: roomConvId,
        text: "Review these notes",
        attachments: [],
        roomRecipientBotIds: [null, BOT_ALPHA],
        updatedAtMs: 1,
        revision: 1,
      }),
    );
    const invalidStore = createInteractionTargetStore({ storage: invalidStorage });
    mockedConnectedState.domainState = baseRoomState;
    const invalidHtml = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedExodusComposer store={invalidStore} conversationId={roomConvId} />
      </GTProvider>,
    );
    expect(invalidHtml).toContain("Remove invalid saved recipients before sending.");
    expect(invalidHtml).toContain("Remove invalid recipients");

    toggleRoomDraftRecipient(
      store,
      roomConvId,
      { activeMemberBotIds: [BOT_ALPHA], coordinatorBotId: BOT_ALPHA },
      BOT_BETA,
    );
    expect(store.getDraft(roomConvId)?.roomRecipientBotIds).toBeUndefined();
    expect(store.getDraft(roomConvId)?.text).toBe("Review these notes");
  });

  it("retains an unavailable model label and exposes only ready models with their reasoning levels for archived Bots", () => {
    const effortLevels = [
      { id: "low", label: "Low" },
      { id: "high", label: "High" },
    ];
    const readyProvider = {
      instanceId: PROVIDER_MAIN,
      driver: "pi",
      provider: "pi",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-11-30T10:00:00.000Z",
      models: [
        {
          slug: "claude-sonnet-4",
          name: "Claude Sonnet 4",
          isCustom: false,
          capabilities: {
            optionDescriptors: [
              {
                type: "select",
                id: "mode",
                label: "Mode",
                options: [{ id: "plan", label: "Plan" }],
              },
              {
                type: "select",
                id: "custom_level",
                role: "reasoning",
                label: "Thinking",
                options: effortLevels,
              },
            ],
          },
        },
      ],
      slashCommands: [],
      skills: [],
    } as unknown as ServerProvider;
    const unreadyProvider = {
      ...readyProvider,
      provider: "unready-provider",
      status: "disabled",
      enabled: false,
      models: [
        {
          slug: "hidden-model",
          name: "Hidden Model",
          isCustom: false,
          capabilities: null,
        },
      ],
    } as unknown as ServerProvider;

    const now = "2026-11-30T10:00:00.000Z";
    const envId = EnvironmentId.make("env-archived");
    const store = createInteractionTargetStore({ storage: null });
    store.setExplicitTarget({ conversationId: CONV_MAIN }, "user-select");
    mockedConnectedState.environmentId = envId;
    mockedConnectedState.providersByEnvironment = new Map([
      [envId, [readyProvider, unreadyProvider]],
    ]);
    mockedConnectedState.domainState = {
      ...emptyDomainProjectionState,
      bots: {
        [BOT_ALPHA]: {
          botId: BOT_ALPHA,
          name: "Archived Helper",
          avatar: null,
          identityColor: "mint",
          defaultModel: { instanceId: PROVIDER_MAIN, model: "hidden-model", effort: null },
          lifecycle: "archived",
          isMain: false,
          version: EntityVersion.make(1),
          deletionBarrierAt: null,
          createdAt: now,
          updatedAt: now,
        },
      },
      conversations: {
        [CONV_MAIN]: {
          conversationId: CONV_MAIN,
          kind: "main",
          botId: BOT_ALPHA,
          version: EntityVersion.make(1),
          createdAt: now,
          updatedAt: now,
        },
      },
    };
    const summary = deriveComposerModelSummary(
      mockedConnectedState.domainState,
      deriveComposerTargetBinding({
        domainState: mockedConnectedState.domainState,
        activeTarget: { conversationId: CONV_MAIN },
        projects: [],
      }),
      [readyProvider, unreadyProvider],
    );
    expect(summary?.modelLabel).toBe("hidden-model");
    expect(summary?.options).toEqual([
      expect.objectContaining({ model: "claude-sonnet-4", effortLevels }),
    ]);

    const archivedHtml = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedExodusComposer store={store} conversationId={CONV_MAIN} />
      </GTProvider>,
    );
    expect(archivedHtml).toContain("This Bot is archived. Restore it in Bot settings to continue");
  });
});

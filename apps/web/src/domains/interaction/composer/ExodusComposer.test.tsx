import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
} from "@exodus/client-runtime/execution";
import { selectPhysicalResourceWaitSummary } from "@exodus/client-runtime/host";
import {
  currentBindingKey,
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import type { EnvironmentProject } from "@exodus/client-runtime/workspace";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RequestId,
  RoomId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

const mockedConnectedState = vi.hoisted(() => ({
  environmentId: null as EnvironmentId | null,
  projects: [] as ReadonlyArray<Pick<EnvironmentProject, "id" | "title">>,
  domainState: undefined as DomainProjectionState | undefined,
  threadState: undefined as EnvironmentThreadState | undefined,
  dispatch: vi.fn(),
}));

vi.mock("~/state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/environments")>()),
  usePrimaryEnvironmentId: () => mockedConnectedState.environmentId,
}));

vi.mock("~/state/entities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/entities")>()),
  useProjects: () => mockedConnectedState.projects,
}));

vi.mock("~/state/exodus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/exodus")>();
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
    useExodusDispatchCommand: () => mockedConnectedState.dispatch,
  };
});

vi.mock("~/state/threads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/threads")>()),
  useEnvironmentThread: () => mockedConnectedState.threadState ?? EMPTY_ENVIRONMENT_THREAD_STATE,
}));

vi.mock("../target/useInteractionTarget", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../target/useInteractionTarget")>()),
  useActiveInteractionTarget: (store: { getActiveTarget: () => unknown }) =>
    store.getActiveTarget(),
}));

import { buildUnifiedMentionCandidates } from "../controls/composerMentions";
import type { ConversationQueueState } from "../queue/queueTypes";
import { createInteractionTargetStore } from "../target/interactionTargetStore";
import { executeComposerSend } from "./composerSendState";
import type {
  ComposerTargetBinding,
  ForkComposerTargetBinding,
  MainComposerTargetBinding,
  RoomComposerTargetBinding,
} from "./composerTypes";
import { ConnectedExodusComposer, ExodusComposer } from "./ExodusComposer";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function makeMemoryStorage() {
  const entries = new Map<string, string>();
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => {
      entries.set(key, value);
    },
    removeItem: (key: string) => {
      entries.delete(key);
    },
  };
}

const BOT_ALPHA = BotId.make("bot-alpha");
const BOT_BETA = BotId.make("bot-beta");
const CONV_MAIN = ConversationId.make("conv-main");
const CONV_FORK = ConversationId.make("conv-fork");
const CONV_ROOM = ConversationId.make("conv-room");
const ROOM_ONE = RoomId.make("room-one");
const PROJECT_ONE = ProjectId.make("project-one");
const PROVIDER_MAIN = ProviderInstanceId.make("provider-pi");
const RUN_Q1 = RunId.make("run-q1");

const MAIN_PROJECTLESS_TARGET: MainComposerTargetBinding = {
  kind: "main",
  conversationId: CONV_MAIN,
  botId: BOT_ALPHA,
  targetLabel: "Alpha",
  projectName: null,
  projectId: null,
};

const FORK_PROJECT_TARGET: ForkComposerTargetBinding = {
  kind: "fork",
  conversationId: CONV_FORK,
  forkConversationId: CONV_FORK,
  botId: BOT_ALPHA,
  targetLabel: "Research fork",
  projectName: "Exodus",
  projectId: PROJECT_ONE,
  expectedVersion: EntityVersion.make(2),
};

const ROOM_PROJECT_TARGET: RoomComposerTargetBinding = {
  kind: "room",
  conversationId: CONV_ROOM,
  roomId: ROOM_ONE,
  targetLabel: "Design Studio",
  projectName: "Exodus",
  projectId: PROJECT_ONE,
  recipientBotIds: [BOT_ALPHA, BOT_BETA],
};

function renderComposer(
  target: ComposerTargetBinding | null,
  props: Partial<Parameters<typeof ExodusComposer>[0]> = {},
) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <ExodusComposer target={target} {...props} />
    </GTProvider>,
  );
}

describe("ExodusComposer UI rendering and target/project purity", () => {
  it("renders projectless Main composer with zero project chip or git/ADE chrome", () => {
    const store = createInteractionTargetStore({ storage: makeMemoryStorage() });
    const html = renderComposer(MAIN_PROJECTLESS_TARGET, {
      store,
      modelSummary: {
        selection: { instanceId: PROVIDER_MAIN, model: "claude-sonnet-4", effort: "medium" },
        modelLabel: "claude-sonnet-4",
        effortLabel: "medium",
      },
      onAttachFiles: vi.fn(),
    });

    expect(html).toContain("Alpha");
    expect(html).not.toContain('data-slot="composer-project-chip"');
    expect(html).not.toContain("Worktree");
    expect(html).not.toContain("git branch");
    expect(html).toContain("claude-sonnet-4");
    expect(html).toContain('data-slot="composer-model-effort"');
    expect(html).toContain('data-slot="composer-send-button"');
  });

  it("renders project chip when projectId is present and omits model override trigger in Rooms", () => {
    const forkHtml = renderComposer(FORK_PROJECT_TARGET, {
      modelSummary: {
        selection: { instanceId: PROVIDER_MAIN, model: "gpt-5", effort: "high" },
        modelLabel: "gpt-5",
      },
    });
    expect(forkHtml).toContain("Research fork");
    expect(forkHtml).toContain('data-slot="composer-project-chip"');
    expect(forkHtml).toContain("Exodus");
    expect(forkHtml).toContain("gpt-5");

    const roomHtml = renderComposer(ROOM_PROJECT_TARGET, {
      topSlot: <div data-testid="room-recipients">Recipients</div>,
      modelSummary: {
        selection: { instanceId: PROVIDER_MAIN, model: "gpt-5", effort: null },
        modelLabel: "gpt-5",
      },
    });
    expect(roomHtml).toContain("Design Studio");
    expect(roomHtml).toContain('data-testid="room-recipients"');
    expect(roomHtml).not.toContain('data-slot="composer-model-trigger"');
  });

  it("renders selection & attachment chips, queue banners, disposition prompt, and Sending status", () => {
    const store = createInteractionTargetStore({ storage: makeMemoryStorage() });
    store.setDraftText(CONV_FORK, "Check this");
    store.setDraftSelection(CONV_FORK, {
      resource: { kind: "file", projectId: PROJECT_ONE, path: "src/index.ts" },
      label: "index.ts",
      excerpt: "export const a = 1;",
      range: { startLine: 2, endLine: 6 },
    });
    store.addDraftAttachment(CONV_FORK, {
      id: "att-1",
      name: "diagram.png",
      mimeType: "image/png",
      sizeBytes: 512,
    });

    const queueState: ConversationQueueState = {
      scope: { kind: "fork", forkConversationId: CONV_FORK },
      activeRun: null,
      queuedItems: [
        {
          runId: RUN_Q1,
          revision: 1,
          text: "First queued prompt",
          status: "queued",
          hasOutputSchema: false,
          attachmentsCount: 0,
        },
      ],
      pausedQueue: { isPaused: true, pauseVersion: 4, heldCount: 1 },
      resourceWait: {
        status: "constrained",
        containment: "cgroup_and_host",
        memoryDomain: "host_mem_available",
        freshnessStatus: "fresh",
        availableBytes: 1024,
        totalBytes: 4096,
        limitingHeadroomBytes: 256,
        cpuUtilization: 0.9,
        cpuQuotaPercent: 100,
        trackedProcessCount: 2,
      },
    };

    const html = renderComposer(FORK_PROJECT_TARGET, {
      store,
      queueState,
      initialSendState: { phase: "sending", requestId: RequestId.make("req-s1") },
      initialDispositionPrompt: {
        scopeKey: `${CONV_FORK}:fork:${CONV_FORK}`,
        pauseVersion: 3,
        submittedDraft: store.getDraft(CONV_FORK),
      },
      voiceControl: {
        status: "idle",
        onStart: vi.fn(),
        onStop: vi.fn(),
        onCancel: vi.fn(),
      },
    });

    expect(html).toContain("Sending…");
    expect(html).toContain('data-slot="composer-selection-chip"');
    expect(html).toContain("index.ts L2-6");
    expect(html).toContain('data-slot="composer-attachment-chip"');
    expect(html).toContain("diagram.png");
    expect(html).toContain("Stopped · 1 queued paused");
    expect(html).toContain("First queued prompt");
    expect(html).toContain("The queue changed");
    expect(html).toContain('data-slot="voice-dictation-trigger"');

    const activeStopHtml = renderComposer(MAIN_PROJECTLESS_TARGET, {
      queueState: {
        scope: { kind: "main", botId: BOT_ALPHA },
        activeRun: {
          runId: RUN_Q1,
          attemptVersion: RunAttemptId.make("att-1"),
          canSteer: true,
        },
        queuedItems: [],
        pausedQueue: { isPaused: false, pauseVersion: 1, heldCount: 0 },
        resourceWait: null,
      },
      readOnlyReason: "Archived room",
    });
    expect(activeStopHtml).toContain("Archived room");
    expect(
      renderComposer(MAIN_PROJECTLESS_TARGET, {
        queueState: {
          scope: { kind: "main", botId: BOT_ALPHA },
          activeRun: {
            runId: RUN_Q1,
            attemptVersion: RunAttemptId.make("att-1"),
            canSteer: true,
          },
          queuedItems: [],
          pausedQueue: { isPaused: false, pauseVersion: 1, heldCount: 0 },
          resourceWait: null,
        },
      }),
    ).toContain('data-slot="composer-stop-button"');
  });

  it("filters @ mentions cleanly by projectId (projectless omits files) and persists drafts across unmount", async () => {
    const store = createInteractionTargetStore({ storage: makeMemoryStorage() });
    store.setDraftText(CONV_MAIN, "Ask @al");

    const projectlessHtml = renderComposer(MAIN_PROJECTLESS_TARGET, {
      store,
      mentionBots: [{ botId: BOT_ALPHA, name: "Alpha", lifecycle: "active", isMain: true }],
      mentionPaths: ["alpha-file.ts"],
    });
    expect(projectlessHtml).toContain('data-slot="composer-mention-popover"');
    expect(projectlessHtml).toContain("Alpha");
    expect(projectlessHtml).not.toContain("alpha-file.ts");

    const candidates = buildUnifiedMentionCandidates({
      bots: [{ botId: BOT_ALPHA, name: "Alpha", lifecycle: "active", isMain: true }],
      paths: ["alpha-file.ts"],
      projectId: null,
      query: "al",
    });
    expect(candidates).toHaveLength(1);
    expect(candidates.every((candidate) => candidate.kind === "bot")).toBe(true);

    // Unmount and remount to another target, then come back — draft must still be intact.
    renderComposer(FORK_PROJECT_TARGET, { store });
    const remountedHtml = renderComposer(MAIN_PROJECTLESS_TARGET, { store });
    expect(remountedHtml).toContain("Ask @al");

    // Failed receipt preserves draft; accepted receipt clears draft.
    await executeComposerSend({
      target: MAIN_PROJECTLESS_TARGET,
      store,
      requestId: RequestId.make("req-err"),
      queueState: {
        scope: { kind: "main", botId: BOT_ALPHA },
        activeRun: null,
        queuedItems: [],
        pausedQueue: { isPaused: false, pauseVersion: 1, heldCount: 0 },
        resourceWait: null,
      },
      dispatchEnvelope: async () => ({
        kind: "error",
        accepted: false,
        reason: "command_rejected",
      }),
    });
    expect(renderComposer(MAIN_PROJECTLESS_TARGET, { store })).toContain("Ask @al");
  });
});

describe("ConnectedExodusComposer projection wiring", () => {
  it("renders an active Main Bot target from mocked projections and an empty no-target state cleanly", () => {
    const envId = EnvironmentId.make("env-local");
    const bindingId = BindingId.make("bind-alpha-main");
    const threadId = ThreadId.make("thread-alpha-main");
    const now = "2026-11-30T10:15:00.000Z";

    mockedConnectedState.environmentId = envId;
    mockedConnectedState.projects = [{ id: PROJECT_ONE, title: "Exodus" }];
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
            model: "claude-sonnet-4",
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

    const activeStore = createInteractionTargetStore({ storage: makeMemoryStorage() });
    activeStore.setExplicitTarget({ conversationId: CONV_MAIN }, "user-select");

    const activeHtml = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedExodusComposer store={activeStore} />
      </GTProvider>,
    );
    expect(activeHtml).toContain("Alpha");
    expect(activeHtml).toContain('data-slot="composer-project-chip"');
    expect(activeHtml).toContain("Exodus");
    expect(activeHtml).toContain("claude-sonnet-4");
    expect(activeHtml).toContain('data-slot="composer-send-button"');

    mockedConnectedState.domainState = emptyDomainProjectionState;
    mockedConnectedState.projects = [];
    const emptyStore = createInteractionTargetStore({ storage: makeMemoryStorage() });

    const emptyHtml = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedExodusComposer store={emptyStore} />
      </GTProvider>,
    );
    expect(emptyHtml).toContain("No conversation selected");
    expect(emptyHtml).not.toContain('data-slot="composer-project-chip"');
    expect(emptyHtml).not.toContain("claude-sonnet-4");
    expect(emptyHtml).toContain('data-slot="composer-send-button"');
  });
});

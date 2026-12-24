import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
} from "@exodus/client-runtime/execution";
import {
  currentBindingKey,
  emptyDomainProjectionState,
  grantKey,
} from "@exodus/client-runtime/protocol/projection";
import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import type { ExecutionThreadProjection } from "@exodus/contracts/execution";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  EnvironmentId,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ProviderThreadId,
  ProviderTurnId,
  ReceiptId,
  RequestId,
  Revision,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocked = vi.hoisted(() => ({
  primaryEnvId: null as EnvironmentId | null,
  threadState: null as EnvironmentThreadState | null,
  dispatch: vi.fn(),
  toasts: [] as Array<{
    readonly id: string;
    readonly type?: string;
    readonly title?: string;
    readonly description?: string;
    readonly actionProps?: { readonly children?: string; readonly onClick?: () => void };
  }>,
  closedToasts: [] as string[],
  refreshedAtoms: [] as unknown[],
  stateAtomSpy: vi.fn((ref: unknown) => ({ ref })),
  canFocus: true,
  nextRequestId: null as (() => RequestId) | null,
}));

vi.mock("~/environments/environments", () => ({
  readPrimaryEnvironmentId: () => mocked.primaryEnvId,
}));
vi.mock("~/environments/entities", () => ({
  useQuietThreadProjection: () => null,
}));
vi.mock("~/environments/threads", () => ({
  useEnvironmentThread: () => mocked.threadState ?? EMPTY_ENVIRONMENT_THREAD_STATE,
  environmentThreadDetails: {
    stateAtom: mocked.stateAtomSpy,
  },
}));
vi.mock("~/rpc/atomRegistry", () => ({
  appAtomRegistry: {
    refresh: (atom: unknown) => {
      mocked.refreshedAtoms.push(atom);
    },
  },
}));
vi.mock("~/environments/exodus", () => ({
  newExodusRequestId: () =>
    mocked.nextRequestId ? mocked.nextRequestId() : RequestId.make("req-fork-test"),
  useExodusDispatchCommand: () => mocked.dispatch,
}));
vi.mock("~/ui/layout/toast", () => ({
  toastManager: {
    add: (toast: {
      readonly type?: string;
      readonly title?: string;
      readonly description?: string;
      readonly actionProps?: { readonly children?: string; readonly onClick?: () => void };
    }) => {
      const id = `toast-${mocked.toasts.length + 1}`;
      mocked.toasts.push({ id, ...toast });
      return id;
    },
    close: (id: string) => {
      mocked.closedToasts.push(id);
    },
  },
}));
vi.mock("~/domains/relations/bot-config/ConnectedBotConfigModal", () => ({
  formatBotConfigFailureCause: () => "Dispatch failed",
  formatCommandReceiptError: (error: { readonly _tag: string }) => `Error: ${error._tag}`,
}));

import {
  resolveOriginThreadLoadState,
  useForkCreation,
  useForkFromTimelineItem,
  type OriginThreadLoadState,
} from "~/domains/conversation/fork/connected/ForkLayerView";

const ENV_ID = EnvironmentId.make("env-1");
const BOT_ID = BotId.make("bot-1");
const CONV_ID = ConversationId.make("conv-main-1");
const FORK_CREATED_ID = ConversationId.make("conv-fork-created");
const BINDING_ID = BindingId.make("bind-1");
const THREAD_ID = ThreadId.make("thread-1");
const PROJECT_ID = ProjectId.make("proj-1");
const NOW_ISO = "2026-11-30T10:00:00.000Z";
const NOW_DT = DateTime.makeUnsafe(NOW_ISO);

function makeDomainState() {
  return {
    ...emptyDomainProjectionState,
    bots: {
      [BOT_ID]: {
        botId: BOT_ID,
        name: "Lin",
        avatar: "lin",
        identityColor: "ember" as const,
        defaultModel: null,
        lifecycle: "active" as const,
        isMain: true,
        deletionBarrierAt: null,
        version: EntityVersion.make(1),
        createdAt: NOW_ISO,
        updatedAt: NOW_ISO,
      },
    },
    grants: {
      [grantKey(BOT_ID, PROJECT_ID)]: {
        botId: BOT_ID,
        projectId: PROJECT_ID,
        status: "active" as const,
        revision: Revision.make(1),
        createdAt: NOW_ISO,
        updatedAt: NOW_ISO,
      },
    },
    conversations: {
      [CONV_ID]: {
        conversationId: CONV_ID,
        kind: "main" as const,
        botId: BOT_ID,
        version: EntityVersion.make(1),
        createdAt: NOW_ISO,
        updatedAt: NOW_ISO,
      },
    },
    bindings: {
      [BINDING_ID]: {
        bindingId: BINDING_ID,
        conversationId: CONV_ID,
        botId: BOT_ID,
        kind: "bot_main" as const,
        generation: PositiveInt.make(1),
        projectId: PROJECT_ID,
        threadId: THREAD_ID,
        status: "valid" as const,
        invalidationReason: null,
        version: EntityVersion.make(1),
        createdAt: NOW_ISO,
        updatedAt: NOW_ISO,
      },
    },
    currentBindings: {
      [currentBindingKey({ kind: "conversation", conversationId: CONV_ID })]: {
        scope: { kind: "conversation" as const, conversationId: CONV_ID },
        bindingId: BINDING_ID,
        version: EntityVersion.make(1),
        updatedAt: NOW_ISO,
      },
    },
  };
}

function makeProjection(withClosedRun: boolean): ExecutionThreadProjection {
  const providerThreadId = ProviderThreadId.make("pt-1");
  const attemptId = RunAttemptId.make("attempt-1");
  const runId = RunId.make("run-1");
  return {
    runs: withClosedRun
      ? [
          {
            id: runId,
            ordinal: 1,
            status: "completed",
            completedAt: NOW_DT,
            activeAttemptId: attemptId,
            providerThreadId,
          },
        ]
      : [],
    providerThreads: withClosedRun
      ? [{ id: providerThreadId, nativeThreadRef: { strength: "strong", id: "native-t1" } }]
      : [],
    providerTurns: withClosedRun
      ? [
          {
            id: ProviderTurnId.make("turn-1"),
            runAttemptId: attemptId,
            ordinal: 1,
            providerThreadId,
            status: "completed",
            completedAt: NOW_DT,
            nativeTurnRef: { strength: "strong", id: "native-turn-1" },
          },
        ]
      : [],
  } as unknown as ExecutionThreadProjection;
}

function makeTimelineItem(role: "user" | "assistant" = "assistant"): TimelineWindowItem {
  const runId = RunId.make("run-1");
  const turnItemId = TurnItemId.make("turn-1");
  const messageId = MessageId.make("msg-1");
  return {
    displayOrder: NonNegativeInt.make(1),
    conversationId: CONV_ID,
    bindingId: BINDING_ID,
    bindingGeneration: PositiveInt.make(1),
    threadId: THREAD_ID,
    projectId: PROJECT_ID,
    turnItemId,
    runId,
    messageId,
    item: {
      id: turnItemId,
      threadId: THREAD_ID,
      runId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: NonNegativeInt.make(1),
      status: "completed",
      title: null,
      startedAt: NOW_DT,
      completedAt: NOW_DT,
      updatedAt: NOW_DT,
      messageId,
      text: "Completed reply",
      ...(role === "user"
        ? ({
            type: "user_message",
            createdBy: "user",
            creationSource: "web",
            freshContext: false,
            inputIntent: "turn_start",
            attachments: [],
          } as const)
        : ({ type: "assistant_message", streaming: false } as const)),
    },
    textPreview: "Completed reply",
    createdAt: NOW_ISO,
  };
}

function mountHook(dispatchCommand = vi.fn(), onFocusConversation = vi.fn()) {
  const domainState = makeDomainState();
  const captured: Array<ReturnType<typeof useForkCreation>> = [];
  function Probe({
    onCapture,
  }: {
    readonly onCapture: (value: ReturnType<typeof useForkCreation>) => void;
  }) {
    onCapture(
      useForkCreation({
        activeConversation: domainState.conversations[CONV_ID],
        dispatchCommand,
        domainState,
        environmentId: ENV_ID,
        captureFocus: () => () => mocked.canFocus,
        onFocusConversation,
      }),
    );
    return null;
  }
  renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <Probe onCapture={(value) => captured.push(value)} />
    </GTProvider>,
  );
  return captured.at(-1)!;
}

function mountTimelineForkHook(enabled = true, onFocusConversation = vi.fn()) {
  const domainState = makeDomainState();
  const captured: Array<ReturnType<typeof useForkFromTimelineItem>> = [];
  function Probe({
    onCapture,
  }: {
    readonly onCapture: (value: ReturnType<typeof useForkFromTimelineItem>) => void;
  }) {
    onCapture(
      useForkFromTimelineItem({
        environmentId: ENV_ID,
        conversationId: CONV_ID,
        readDomainState: () => domainState,
        enabled,
        captureFocus: () => () => mocked.canFocus,
        onFocusConversation,
      }),
    );
    return null;
  }
  renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <Probe onCapture={(value) => captured.push(value)} />
    </GTProvider>,
  );
  return captured.at(-1);
}

beforeAll(async () => {
  await initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });
});

beforeEach(() => {
  mocked.primaryEnvId = ENV_ID;
  mocked.threadState = EMPTY_ENVIRONMENT_THREAD_STATE;
  mocked.dispatch.mockReset();
  mocked.toasts = [];
  mocked.closedToasts = [];
  mocked.refreshedAtoms = [];
  mocked.stateAtomSpy.mockClear();
  mocked.canFocus = true;
  mocked.nextRequestId = null;
});

describe("useForkCreation thread load state and focus guards", () => {
  it("classifies unbound, loading, error, and ready EnvironmentThreadState explicitly", () => {
    const unbound: OriginThreadLoadState = resolveOriginThreadLoadState(
      false,
      EMPTY_ENVIRONMENT_THREAD_STATE,
    );
    expect(unbound.status).toBe("unbound");

    expect(
      resolveOriginThreadLoadState(true, {
        ...EMPTY_ENVIRONMENT_THREAD_STATE,
        status: "synchronizing",
      }).status,
    ).toBe("loading");

    expect(
      resolveOriginThreadLoadState(true, {
        ...EMPTY_ENVIRONMENT_THREAD_STATE,
        status: "empty",
        error: Option.some("RPC timeout"),
      }),
    ).toEqual({ status: "error", message: "RPC timeout" });

    expect(
      resolveOriginThreadLoadState(true, {
        ...EMPTY_ENVIRONMENT_THREAD_STATE,
        status: "deleted",
      }).status,
    ).toBe("error");

    const projection = makeProjection(false);
    expect(
      resolveOriginThreadLoadState(true, {
        ...EMPTY_ENVIRONMENT_THREAD_STATE,
        status: "live",
        data: Option.some(projection),
      }),
    ).toEqual({ status: "ready", projection });
  });

  it("reports loading state without offering summary continuation while origin thread is loading", () => {
    mocked.threadState = {
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      status: "synchronizing",
    };
    const dispatch = vi.fn();
    const fork = mountHook(dispatch);
    expect(fork.originThreadLoadState.status).toBe("loading");

    fork.handleCreateFork();
    expect(dispatch).not.toHaveBeenCalled();
    expect(mocked.toasts).toHaveLength(1);
    expect(mocked.toasts[0]?.title).toContain("Loading conversation history");
    expect(mocked.toasts[0]?.actionProps).toBeUndefined();
  });

  it("surfaces thread-load error with Retry and never offers summary continuation on read error", () => {
    mocked.threadState = {
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      status: "empty",
      error: Option.some("Failed to read thread projection"),
    };
    const dispatch = vi.fn();
    const fork = mountHook(dispatch);
    expect(fork.originThreadLoadState.status).toBe("error");

    fork.handleCreateFork();
    expect(dispatch).not.toHaveBeenCalled();
    expect(mocked.toasts).toHaveLength(1);
    expect(mocked.toasts[0]?.type).toBe("error");
    expect(mocked.toasts[0]?.description).toContain("Failed to read thread projection");
    expect(mocked.toasts[0]?.actionProps?.children).toBe("Retry");

    mocked.toasts[0]?.actionProps?.onClick?.();
    expect(mocked.refreshedAtoms).toHaveLength(1);
    expect(mocked.stateAtomSpy).toHaveBeenCalledWith({
      environmentId: ENV_ID,
      threadId: THREAD_ID,
    });
  });

  it("offers summary continuation when origin thread is explicitly ready with zero closed runs", () => {
    mocked.threadState = {
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      status: "live",
      data: Option.some(makeProjection(false)),
    };
    const dispatch = vi.fn();
    const fork = mountHook(dispatch);
    expect(fork.originThreadLoadState.status).toBe("ready");

    fork.handleCreateFork();
    expect(dispatch).not.toHaveBeenCalled();
    expect(mocked.toasts).toHaveLength(1);
    expect(mocked.toasts[0]?.title).toBe("Native Fork unavailable");
    expect(mocked.toasts[0]?.actionProps?.children).toBe("Summary continuation");
  });

  it("offers summary continuation when host returns a classified native-fork refusal", async () => {
    mocked.threadState = {
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      status: "live",
      data: Option.some(makeProjection(true)),
    };
    const dispatch = vi.fn(async () => ({
      _tag: "Success" as const,
      value: {
        requestId: RequestId.make("req-fork-test"),
        receiptId: ReceiptId.make("rcpt-1"),
        command: "fork.createNative" as const,
        createdAt: NOW_ISO,
        outcome: {
          kind: "success" as const,
          value: {
            kind: "cross_project_requires_summary_continuation" as const,
            message: "Switch projects with summary continuation.",
            targetProjectId: PROJECT_ID,
          },
        },
      },
    }));
    const fork = mountHook(dispatch);
    fork.handleCreateFork();

    await vi.waitFor(() => {
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(mocked.toasts).toHaveLength(1);
    });
    expect(mocked.toasts[0]?.title).toBe("Native Fork unavailable");
    expect(mocked.toasts[0]?.actionProps?.children).toBe("Summary continuation");
  });

  it("offers summary continuation when host returns native_fork_unavailable guidance", async () => {
    mocked.threadState = {
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      status: "live",
      data: Option.some(makeProjection(true)),
    };
    const dispatch = vi.fn(async () => ({
      _tag: "Success" as const,
      value: {
        requestId: RequestId.make("req-fork-test"),
        receiptId: ReceiptId.make("rcpt-unavailable"),
        command: "fork.createNative" as const,
        createdAt: NOW_ISO,
        outcome: {
          kind: "success" as const,
          value: {
            kind: "native_fork_unavailable" as const,
            originConversationId: CONV_ID,
            originBindingId: BINDING_ID,
            originProjectId: PROJECT_ID,
            suggestedCommand: "fork.createSummaryContinuation" as const,
            message: "Native session boundary could not be proved.",
          },
        },
      },
    }));
    const fork = mountHook(dispatch);
    fork.handleCreateFork();

    await vi.waitFor(() => {
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(mocked.toasts).toHaveLength(1);
    });
    expect(mocked.toasts[0]?.type).toBe("info");
    expect(mocked.toasts[0]?.title).toBe("Native Fork unavailable");
    expect(mocked.toasts[0]?.description).toBe("Native session boundary could not be proved.");
    expect(mocked.toasts[0]?.actionProps?.children).toBe("Summary continuation");
  });

  it("shows an error and never offers summary continuation on target_invalidated error receipt", async () => {
    mocked.threadState = {
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      status: "live",
      data: Option.some(makeProjection(true)),
    };
    const dispatch = vi.fn(async () => ({
      _tag: "Success" as const,
      value: {
        requestId: RequestId.make("req-fork-test"),
        receiptId: ReceiptId.make("rcpt-invalidated"),
        command: "fork.createNative" as const,
        createdAt: NOW_ISO,
        outcome: {
          kind: "error" as const,
          error: { _tag: "target_invalidated" as const },
        },
      },
    }));
    const fork = mountHook(dispatch);
    fork.handleCreateFork();

    await vi.waitFor(() => {
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(mocked.toasts).toHaveLength(1);
    });
    expect(mocked.toasts[0]?.type).toBe("error");
    expect(mocked.toasts[0]?.title).toBe("Could not create Fork");
    expect(mocked.toasts[0]?.description).toBe("Error: target_invalidated");
    expect(mocked.toasts[0]?.actionProps).toBeUndefined();
  });

  it("enforces single-flight lock and suppresses late focus if workspace moved while Fork creation was in flight", async () => {
    mocked.threadState = {
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      status: "live",
      data: Option.some(makeProjection(true)),
    };
    let resolveDispatch!: (value: unknown) => void;
    const dispatch = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveDispatch = resolve;
        }),
    );
    const onFocusConversation = vi.fn();
    const fork = mountHook(dispatch, onFocusConversation);

    fork.handleCreateFork();
    fork.handleCreateFork();
    expect(dispatch).toHaveBeenCalledTimes(1);

    mocked.canFocus = false;
    resolveDispatch({
      _tag: "Success" as const,
      value: {
        requestId: RequestId.make("req-fork-test"),
        receiptId: ReceiptId.make("rcpt-ok"),
        command: "fork.createNative" as const,
        createdAt: NOW_ISO,
        outcome: {
          kind: "success" as const,
          value: { kind: "created" as const, fork: { forkConversationId: FORK_CREATED_ID } },
        },
      },
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(onFocusConversation).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: "matching",
      requestId: RequestId.make("req-fork-test"),
      originConversationId: CONV_ID,
      originBindingId: BINDING_ID,
      originProjectId: PROJECT_ID,
      exact: true,
    },
    {
      label: "different request",
      requestId: RequestId.make("req-other"),
      originConversationId: CONV_ID,
      originBindingId: BINDING_ID,
      originProjectId: PROJECT_ID,
      exact: false,
    },
    {
      label: "different conversation",
      requestId: RequestId.make("req-fork-test"),
      originConversationId: ConversationId.make("conv-other"),
      originBindingId: BINDING_ID,
      originProjectId: PROJECT_ID,
      exact: false,
    },
    {
      label: "different binding",
      requestId: RequestId.make("req-fork-test"),
      originConversationId: CONV_ID,
      originBindingId: BindingId.make("bind-other"),
      originProjectId: PROJECT_ID,
      exact: false,
    },
    {
      label: "different project",
      requestId: RequestId.make("req-fork-test"),
      originConversationId: CONV_ID,
      originBindingId: BINDING_ID,
      originProjectId: null,
      exact: false,
    },
  ])("shows exact-cut guidance only for a matching native receipt ($label)", async (fixture) => {
    mocked.dispatch.mockResolvedValue({
      _tag: "Success",
      value: {
        requestId: fixture.requestId,
        receiptId: ReceiptId.make("rcpt-tl-unavailable"),
        command: "fork.createNative",
        createdAt: NOW_ISO,
        outcome: {
          kind: "success",
          value: {
            kind: "native_fork_unavailable",
            originConversationId: fixture.originConversationId,
            originBindingId: fixture.originBindingId,
            originProjectId: fixture.originProjectId,
            suggestedCommand: "fork.createSummaryContinuation",
            message: "Provider detail must not determine the guidance.",
          },
        },
      },
    });
    const onFocusConversation = vi.fn();
    const forkFromHere = mountTimelineForkHook(true, onFocusConversation);
    forkFromHere?.(makeTimelineItem());

    await vi.waitFor(() => expect(mocked.toasts).toHaveLength(1));
    const description = mocked.toasts[0]?.description;
    if (fixture.exact) {
      expect(description).toContain("An exact Fork is unavailable from this message.");
      expect(description).toContain("Try an earlier finished exchange");
      expect(description).toContain("New Fork");
      expect(description).toContain("Summary continuation if offered");
      expect(description).toContain("does not stop at this message");
    } else {
      expect(description).toBe("Native Fork is unavailable for this session.");
    }
    expect(mocked.toasts[0]?.actionProps).toBeUndefined();
    expect(mocked.dispatch).toHaveBeenCalledExactlyOnceWith(
      ENV_ID,
      expect.objectContaining({ command: "fork.createNative" }),
    );
    expect(onFocusConversation).not.toHaveBeenCalled();
  });

  it.each([
    {
      error: { _tag: "target_invalidated" },
      description: "Native fork target could not be proved or was invalidated.",
    },
    {
      error: { _tag: "unknown_outcome", requestId: RequestId.make("req-fork-test") },
      description: "Fork request outcome is unknown. Check status before retrying.",
    },
  ])("keeps ordinary rail errors unchanged ($error._tag)", async ({ error, description }) => {
    mocked.dispatch.mockResolvedValue({
      _tag: "Success",
      value: {
        requestId: RequestId.make("req-fork-test"),
        receiptId: ReceiptId.make("rcpt-tl-error"),
        command: "fork.createNative",
        createdAt: NOW_ISO,
        outcome: { kind: "error", error },
      },
    });
    const onFocusConversation = vi.fn();
    const forkFromHere = mountTimelineForkHook(true, onFocusConversation);
    forkFromHere?.(makeTimelineItem());

    await vi.waitFor(() => expect(mocked.toasts).toHaveLength(1));
    expect(mocked.toasts[0]?.description).toBe(description);
    expect(mocked.toasts[0]?.actionProps).toBeUndefined();
    expect(mocked.dispatch).toHaveBeenCalledExactlyOnceWith(
      ENV_ID,
      expect.objectContaining({ command: "fork.createNative" }),
    );
    expect(onFocusConversation).not.toHaveBeenCalled();
  });

  it("forks a closed historical user turn from Host window evidence, not a live thread subscription", async () => {
    const user = makeTimelineItem("user");
    const focus = vi.fn();
    const fork = mountTimelineForkHook(true, focus);
    fork?.(user);
    expect(mocked.dispatch).not.toHaveBeenCalled();
    expect(mocked.toasts[0]?.description).toBe(
      "Only finalized turns with a completed run can be forked.",
    );
    mocked.dispatch.mockResolvedValue({
      _tag: "Success",
      value: {
        command: "fork.createNative",
        requestId: RequestId.make("req-fork-test"),
        receiptId: ReceiptId.make("rcpt-historical"),
        createdAt: NOW_ISO,
        outcome: {
          kind: "success",
          value: { kind: "created", fork: { forkConversationId: FORK_CREATED_ID } },
        },
      },
    });
    fork?.({ ...user, userRunCompleted: true });
    expect(mocked.dispatch).toHaveBeenCalledExactlyOnceWith(
      ENV_ID,
      expect.objectContaining({
        command: "fork.createNative",
        payload: expect.objectContaining({
          originConversationId: CONV_ID,
          originBindingId: BINDING_ID,
          originCutRunId: user.runId,
        }),
      }),
    );
    await vi.waitFor(() => expect(focus).toHaveBeenCalledExactlyOnceWith(FORK_CREATED_ID));
  });

  it("deduplicates timeline Fork-from-here dispatches and focuses only when focus guard remains current", async () => {
    expect(mountTimelineForkHook(false)).toBeUndefined();

    let resolveDispatch!: (value: unknown) => void;
    mocked.dispatch.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveDispatch = resolve;
        }),
    );
    const onFocusConversation = vi.fn();
    const forkFromHere = mountTimelineForkHook(true, onFocusConversation);
    expect(forkFromHere).toBeTypeOf("function");

    const item = makeTimelineItem();
    forkFromHere?.(item);
    forkFromHere?.(item);
    expect(mocked.dispatch).toHaveBeenCalledTimes(1);

    resolveDispatch({
      _tag: "Success" as const,
      value: {
        requestId: RequestId.make("req-fork-test"),
        receiptId: ReceiptId.make("rcpt-tl-ok"),
        command: "fork.createNative" as const,
        createdAt: NOW_ISO,
        outcome: {
          kind: "success" as const,
          value: { kind: "created" as const, fork: { forkConversationId: FORK_CREATED_ID } },
        },
      },
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(onFocusConversation).toHaveBeenCalledExactlyOnceWith(FORK_CREATED_ID);
  });
});

describe("C6 fork creation request envelope reuse and reconciliation", () => {
  it("reuses the original requestId after a dropped response on timeline fork, reconciles without duplicating, and allows a fresh intentional fork afterwards", async () => {
    let seq = 0;
    const reqFactory = vi.fn(() => RequestId.make(`req-c6-tl-${++seq}`));
    mocked.nextRequestId = reqFactory;

    // 1st click: network drop (reject)
    mocked.dispatch.mockRejectedValueOnce(new Error("Connection dropped after host committed"));
    // 2nd click: host reconciles same requestId and returns persisted created fork
    mocked.dispatch.mockImplementationOnce(async (_env, envelope: { requestId: RequestId }) => ({
      _tag: "Success",
      value: {
        requestId: envelope.requestId,
        receiptId: ReceiptId.make("rcpt-c6-reconciled"),
        command: "fork.createNative",
        createdAt: NOW_ISO,
        outcome: {
          kind: "success",
          value: { kind: "created", fork: { forkConversationId: FORK_CREATED_ID } },
        },
      },
    }));
    // 3rd click: explicit new intentional fork at the same cut point
    const SECOND_FORK_ID = ConversationId.make("conv-fork-created-2");
    mocked.dispatch.mockImplementationOnce(async (_env, envelope: { requestId: RequestId }) => ({
      _tag: "Success",
      value: {
        requestId: envelope.requestId,
        receiptId: ReceiptId.make("rcpt-c6-second"),
        command: "fork.createNative",
        createdAt: NOW_ISO,
        outcome: {
          kind: "success",
          value: { kind: "created", fork: { forkConversationId: SECOND_FORK_ID } },
        },
      },
    }));

    const onFocusConversation = vi.fn();
    const forkFromHere = mountTimelineForkHook(true, onFocusConversation);
    const item = makeTimelineItem();

    forkFromHere?.(item);
    await vi.waitFor(() => expect(mocked.toasts).toHaveLength(1));
    expect(mocked.dispatch).toHaveBeenCalledTimes(1);
    const firstEnvelope = mocked.dispatch.mock.calls[0]?.[1];
    expect(firstEnvelope.requestId).toBe("req-c6-tl-1");

    // Re-trigger same item: must reuse exact original envelope & requestId
    forkFromHere?.(item);
    await vi.waitFor(() => expect(onFocusConversation).toHaveBeenCalledWith(FORK_CREATED_ID));
    expect(mocked.dispatch).toHaveBeenCalledTimes(2);
    expect(mocked.dispatch.mock.calls[1]?.[1]).toEqual(firstEnvelope);
    expect(reqFactory).toHaveBeenCalledTimes(1);

    // After confirmed creation, pending envelope is cleared so another intentional fork gets a fresh requestId
    forkFromHere?.(item);
    await vi.waitFor(() => expect(onFocusConversation).toHaveBeenCalledWith(SECOND_FORK_ID));
    expect(mocked.dispatch).toHaveBeenCalledTimes(3);
    expect(mocked.dispatch.mock.calls[2]?.[1].requestId).toBe("req-c6-tl-2");
    expect(reqFactory).toHaveBeenCalledTimes(2);
  });

  it("clears the pending envelope after a terminal business rejection so the next attempt uses a new requestId", async () => {
    let seq = 0;
    mocked.nextRequestId = () => RequestId.make(`req-c6-term-${++seq}`);

    mocked.dispatch.mockImplementationOnce(async (_env, envelope: { requestId: RequestId }) => ({
      _tag: "Success",
      value: {
        requestId: envelope.requestId,
        receiptId: ReceiptId.make("rcpt-c6-term-1"),
        command: "fork.createNative",
        createdAt: NOW_ISO,
        outcome: { kind: "error", error: { _tag: "target_invalidated" } },
      },
    }));
    mocked.dispatch.mockImplementationOnce(async (_env, envelope: { requestId: RequestId }) => ({
      _tag: "Success",
      value: {
        requestId: envelope.requestId,
        receiptId: ReceiptId.make("rcpt-c6-term-2"),
        command: "fork.createNative",
        createdAt: NOW_ISO,
        outcome: {
          kind: "success",
          value: { kind: "created", fork: { forkConversationId: FORK_CREATED_ID } },
        },
      },
    }));

    const onFocusConversation = vi.fn();
    const forkFromHere = mountTimelineForkHook(true, onFocusConversation);
    const item = makeTimelineItem();

    forkFromHere?.(item);
    await vi.waitFor(() => expect(mocked.toasts).toHaveLength(1));
    expect(mocked.dispatch.mock.calls[0]?.[1].requestId).toBe("req-c6-term-1");

    forkFromHere?.(item);
    await vi.waitFor(() => expect(onFocusConversation).toHaveBeenCalledWith(FORK_CREATED_ID));
    expect(mocked.dispatch.mock.calls[1]?.[1].requestId).toBe("req-c6-term-2");
  });

  it("keeps the pending envelope on unknown_outcome and reuses it on retry in useForkCreation", async () => {
    let seq = 0;
    mocked.nextRequestId = () => RequestId.make(`req-c6-origin-${++seq}`);
    mocked.threadState = {
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      status: "live",
      data: Option.some(makeProjection(true)),
      error: Option.none(),
    };

    mocked.dispatch.mockImplementationOnce(async (_env, envelope: { requestId: RequestId }) => ({
      _tag: "Success",
      value: {
        requestId: envelope.requestId,
        receiptId: ReceiptId.make("rcpt-c6-unk"),
        command: "fork.createNative",
        createdAt: NOW_ISO,
        outcome: {
          kind: "error",
          error: { _tag: "unknown_outcome", requestId: envelope.requestId },
        },
      },
    }));
    mocked.dispatch.mockImplementationOnce(async (_env, envelope: { requestId: RequestId }) => ({
      _tag: "Success",
      value: {
        requestId: envelope.requestId,
        receiptId: ReceiptId.make("rcpt-c6-ok"),
        command: "fork.createNative",
        createdAt: NOW_ISO,
        outcome: {
          kind: "success",
          value: { kind: "created", fork: { forkConversationId: FORK_CREATED_ID } },
        },
      },
    }));

    const onFocusConversation = vi.fn();
    const hook = mountHook(mocked.dispatch, onFocusConversation);

    hook.handleCreateFork();
    await vi.waitFor(() => expect(mocked.toasts).toHaveLength(1));
    expect(mocked.dispatch.mock.calls[0]?.[1].requestId).toBe("req-c6-origin-1");

    hook.handleCreateFork();
    await vi.waitFor(() => expect(onFocusConversation).toHaveBeenCalledWith(FORK_CREATED_ID));
    expect(mocked.dispatch.mock.calls[1]?.[1].requestId).toBe("req-c6-origin-1");
  });

  it("rejects mismatched requestId in dispatchOriginForkCreation and keeps cached envelope for retry", async () => {
    let seq = 0;
    const reqFactory = vi.fn(() => RequestId.make("req-c6-mismatch-" + ++seq));
    mocked.nextRequestId = reqFactory;
    mocked.threadState = {
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      status: "live",
      data: Option.some(makeProjection(true)),
      error: Option.none(),
    };

    mocked.dispatch.mockResolvedValueOnce({
      _tag: "Success",
      value: {
        requestId: RequestId.make("req-different"),
        receiptId: ReceiptId.make("rcpt-mismatch"),
        command: "fork.createNative",
        createdAt: NOW_ISO,
        outcome: {
          kind: "success",
          value: { kind: "created", fork: { forkConversationId: FORK_CREATED_ID } },
        },
      },
    });
    mocked.dispatch.mockImplementationOnce(async (_env, envelope: { requestId: RequestId }) => ({
      _tag: "Success",
      value: {
        requestId: envelope.requestId,
        receiptId: ReceiptId.make("rcpt-matched"),
        command: "fork.createNative",
        createdAt: NOW_ISO,
        outcome: {
          kind: "success",
          value: { kind: "created", fork: { forkConversationId: FORK_CREATED_ID } },
        },
      },
    }));

    const focus = vi.fn();
    const { handleCreateFork } = mountHook(mocked.dispatch, focus);

    handleCreateFork();
    await vi.waitFor(() => expect(mocked.toasts).toHaveLength(1));
    expect(mocked.toasts[0]).toMatchObject({
      type: "error",
      description: "Unexpected command receipt received.",
    });
    expect(focus).not.toHaveBeenCalled();

    handleCreateFork();
    await vi.waitFor(() => expect(focus).toHaveBeenCalledExactlyOnceWith(FORK_CREATED_ID));
    expect(mocked.dispatch).toHaveBeenCalledTimes(2);
    const firstEnvelope = mocked.dispatch.mock.calls[0]?.[1] as { requestId: RequestId };
    const secondEnvelope = mocked.dispatch.mock.calls[1]?.[1] as { requestId: RequestId };
    expect(secondEnvelope.requestId).toBe(firstEnvelope.requestId);
    expect(reqFactory).toHaveBeenCalledTimes(1);
  });
});

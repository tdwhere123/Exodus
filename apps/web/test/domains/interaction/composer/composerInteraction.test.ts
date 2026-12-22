import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
} from "@exodus/client-runtime/execution";
import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";

import type { ServerProvider } from "@exodus/contracts/host";
import {
  MessageId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";

import type { ExecutionThreadProjection } from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

import { describe, expect, it, vi } from "vite-plus/test";

import {
  shouldSuppressSubmitForIme,
  type ImeKeyboardEventLike,
} from "~/domains/interaction/controls/composerMentions";
import {
  cancelQueuedItem,
  clearPausedQueue,
  editQueuedItem,
  promoteQueuedItemToSteer,
  resumePausedQueue,
  stopActiveRun,
} from "~/domains/interaction/queue/queueController";
import type { ConversationQueueState } from "~/domains/interaction/queue/queueTypes";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import {
  deriveComposerContextUsage,
  deriveComposerModelSummary,
  deriveComposerTargetBinding,
  deriveConversationQueueStateFromThread as projectConversationQueue,
  deriveMentionBotsFromProjection,
  hasLiveComposerResourceDemand,
  resolveComposerThreadId,
} from "~/domains/interaction/composer/composerProjection";

import {
  applyComposerMentionSelection,
  buildComposerScopeModelSelection,
  buildComposerSendEnvelope,
  type ComposerTextareaKeyDownInput,
  createDefaultQueueState,
  formatSelectionChipLabel,
  getComposerQueueScopeKey,
  getComposerScopeKey,
  getKnownComposerBots,
  handleComposerTextareaKeyDown,
  insertComposerDraftTranscript,
  resolveComposerSteerTarget,
  resolveComposerSubmitEligibility,
} from "~/domains/interaction/composer/composerSendState";

import {
  makeMemoryStorage,
  BOT_ALPHA,
  BOT_BETA,
  CONV_MAIN,
  CONV_FORK,
  PROJECT_ONE,
  RUN_ACTIVE,
  REQ_1,
  PROVIDER_MAIN,
  MAIN_TARGET,
  FORK_TARGET,
  ROOM_TARGET,
} from "./composer.test-fixtures";

function deriveConversationQueueStateFromThread(
  input: Omit<Parameters<typeof projectConversationQueue>[0], "queueRuns">,
) {
  const thread = input.thread ?? Option.getOrUndefined(input.threadState?.data ?? Option.none());
  return projectConversationQueue({ ...input, queueRuns: thread?.runs ?? null });
}

it("keeps an unready domain queue unknown despite a cached thread", () => {
  const result = projectConversationQueue({
    target: MAIN_TARGET,
    thread: {
      thread: { id: ThreadId.make("old-thread") },
    } as unknown as ExecutionThreadProjection,
    queueRuns: null,
    resourceWait: null,
  });
  expect(result.queueState.loadState).toEqual({ status: "loading" });
  expect(result.queueState.activeRun).toBeNull();
  expect(result.openQuestionCount).toBeNull();
});

describe("Composer text entry and projected queue state", () => {
  it("only steers ordinary follow-ups to a matching, steerable Main run", () => {
    const store = createInteractionTargetStore({ storage: null });
    store.setDraftText(CONV_MAIN, "Follow up");
    const draft = store.getDraft(CONV_MAIN);
    const activeRun = {
      runId: RUN_ACTIVE,
      attemptVersion: RunAttemptId.make("turn"),
      canSteer: true,
    };
    const queue = { ...createDefaultQueueState(MAIN_TARGET), activeRun };
    expect(resolveComposerSteerTarget(MAIN_TARGET, queue, draft, "steer")).toBe(RUN_ACTIVE);
    expect(resolveComposerSteerTarget(MAIN_TARGET, queue, draft, "queue")).toBeUndefined();
    for (const target of [FORK_TARGET, ROOM_TARGET, { ...MAIN_TARGET, botId: BOT_BETA }]) {
      expect(resolveComposerSteerTarget(target, queue, draft, "steer")).toBeUndefined();
    }
    for (const state of [
      { ...queue, activeRun: null },
      { ...queue, activeRun: { ...activeRun, canSteer: false } },
      { ...queue, loadState: { status: "loading" as const } },
    ]) {
      expect(resolveComposerSteerTarget(MAIN_TARGET, state, draft, "steer")).toBeUndefined();
    }
    store.setDraftText(CONV_MAIN, "/compact");
    expect(
      resolveComposerSteerTarget(MAIN_TARGET, queue, store.getDraft(CONV_MAIN), "steer"),
    ).toBeUndefined();
  });

  it("keeps context bound to the live thread and discards pre-compaction counts", () => {
    const id = ThreadId.make("current-thread");
    const state = {
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      status: "live" as const,
      data: Option.some({
        thread: { id, activeProviderThreadId: "active" },
        providerThreads: [
          {
            id: "active",
            updatedAt: DateTime.makeUnsafe("2026-12-01T12:00:00Z"),
            contextUsage: { usedTokens: 0, maxTokens: 1000 },
          },
        ],
        providerTurns: [],
        visibleTurnItems: [],
      } as unknown as ExecutionThreadProjection),
    };
    expect(deriveComposerContextUsage(id, state)).toEqual({ usedTokens: 0, limitTokens: 1000 });
    expect(deriveComposerContextUsage(ThreadId.make("different"), state)).toBeNull();
    expect(deriveComposerContextUsage(id, { ...state, error: Option.some("offline") })).toBeNull();
    const compacted = (afterTokenCount?: number) =>
      deriveComposerContextUsage(id, {
        ...state,
        data: Option.some({
          ...Option.getOrThrow(state.data),
          providerTurns: [
            {
              providerThreadId: "active",
              tokenUsage: { usedTokens: 950, maxTokens: 1000, updatedAt: "2026-12-01T12:00:00Z" },
            },
          ],
          visibleTurnItems: [
            {
              item: {
                type: "compaction",
                providerThreadId: "active",
                status: "completed",
                completedAt: DateTime.makeUnsafe("2026-12-01T12:01:00Z"),
                afterTokenCount,
              },
            },
          ],
        } as unknown as ExecutionThreadProjection),
      });
    expect(compacted(125)).toEqual({ usedTokens: 125, limitTokens: 1000 });
    expect(compacted()).toEqual({ usedTokens: null, limitTokens: 1000 });
  });

  it.each<{
    readonly label: string;
    readonly event: ImeKeyboardEventLike;
    readonly composing: boolean;
  }>([
    { label: "isComposing", event: { key: "Enter", isComposing: true }, composing: false },
    { label: "composing flag", event: { key: "Enter" }, composing: true },
    { label: "keyCode 229", event: { key: "Enter", keyCode: 229 }, composing: false },
    { label: "which 229", event: { key: "Enter", which: 229 }, composing: false },
    { label: "Process key", event: { key: "Process", isComposing: true }, composing: false },
  ])("suppresses submit during CJK IME composition ($label)", ({ event, composing }) => {
    const onSubmit = vi.fn();
    const preventDefault = vi.fn();
    expect(shouldSuppressSubmitForIme(event, composing)).toBe(true);
    const handled = handleComposerTextareaKeyDown({
      event: { ...event, preventDefault },
      composing,
      mentionOpen: false,
      mentionCount: 0,
      highlightedIndex: 0,
      onMoveHighlight: vi.fn(),
      onSelectMention: vi.fn(),
      onCloseMentions: vi.fn(),
      onSubmit,
    });
    expect(handled).toBe(false);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it.each<{
    readonly shortcut: ComposerTextareaKeyDownInput["sendShortcut"];
    readonly modifiers: ComposerTextareaKeyDownInput["event"];
    readonly submits: boolean;
  }>([
    { shortcut: undefined, modifiers: {}, submits: true },
    { shortcut: undefined, modifiers: { ctrlKey: true }, submits: true },
    { shortcut: undefined, modifiers: { shiftKey: true }, submits: false },
    { shortcut: "enter", modifiers: {}, submits: true },
    { shortcut: "mod-enter", modifiers: {}, submits: false },
    { shortcut: "mod-enter", modifiers: { ctrlKey: true }, submits: true },
    { shortcut: "mod-enter", modifiers: { metaKey: true }, submits: true },
    { shortcut: "mod-enter", modifiers: { ctrlKey: true, shiftKey: true }, submits: false },
    { shortcut: "mod-enter", modifiers: { metaKey: true, isComposing: true }, submits: false },
    { shortcut: "mod-enter-multiline", modifiers: {}, submits: false },
    { shortcut: "mod-enter-multiline", modifiers: { metaKey: true }, submits: true },
  ])("Enter with $shortcut and $modifiers submits=$submits", ({ shortcut, modifiers, submits }) => {
    const onSubmit = vi.fn();
    const preventDefault = vi.fn();
    const handled = handleComposerTextareaKeyDown({
      event: { key: "Enter", ...modifiers, preventDefault },
      sendShortcut: shortcut,
      composing: false,
      mentionOpen: false,
      mentionCount: 0,
      highlightedIndex: 0,
      onMoveHighlight: vi.fn(),
      onSelectMention: vi.fn(),
      onCloseMentions: vi.fn(),
      onSubmit,
    });
    expect(handled).toBe(submits);
    expect(onSubmit).toHaveBeenCalledTimes(submits ? 1 : 0);
    expect(preventDefault).toHaveBeenCalledTimes(submits ? 1 : 0);
  });

  it.each([undefined, "mod-enter"] as const)(
    "selects a mention before applying %s",
    (sendShortcut) => {
      const onSubmit = vi.fn();
      const onSelectMention = vi.fn();
      const preventDefault = vi.fn();
      handleComposerTextareaKeyDown({
        event: { key: "Enter", preventDefault },
        sendShortcut,
        composing: false,
        mentionOpen: true,
        mentionCount: 2,
        highlightedIndex: 1,
        onMoveHighlight: vi.fn(),
        onSelectMention,
        onCloseMentions: vi.fn(),
        onSubmit,
      });
      expect(onSelectMention).toHaveBeenCalledWith(1);
      expect(preventDefault).toHaveBeenCalledOnce();
      expect(onSubmit).not.toHaveBeenCalled();
    },
  );

  it("inserts voice transcript, mention tokens, selection chip labels, and derives projections", () => {
    const store = createInteractionTargetStore({ storage: makeMemoryStorage() });
    store.setDraftText(CONV_MAIN, "Hello");
    expect(insertComposerDraftTranscript(store, CONV_MAIN, "world")).toBe(true);
    expect(store.getDraft(CONV_MAIN)?.text).toBe("Hello world");

    const updated = applyComposerMentionSelection({
      store,
      conversationId: CONV_MAIN,
      text: "Ask @al",
      trigger: { kind: "path", query: "al", rangeStart: 4, rangeEnd: 7 },
      candidate: {
        kind: "bot",
        botId: BOT_ALPHA,
        name: "Alpha",
        avatar: null,
        isMain: true,
      },
    });
    expect(updated.text).toBe("Ask @{bot:bot-alpha:Alpha} ");
    expect(store.getDraft(CONV_MAIN)?.text).toBe("Ask @{bot:bot-alpha:Alpha} ");

    expect(
      formatSelectionChipLabel({
        resource: { kind: "file", projectId: PROJECT_ONE, path: "src/app.ts" },
        label: "app.ts",
        excerpt: "line",
        range: { startLine: 4, endLine: 4 },
      }),
    ).toBe("app.ts L4");
    expect(getComposerScopeKey(MAIN_TARGET, { kind: "main", botId: BOT_ALPHA })).toBe(
      `${CONV_MAIN}:main:${BOT_ALPHA}`,
    );
    expect(getComposerQueueScopeKey({ kind: "fork", forkConversationId: CONV_FORK })).toBe(
      `fork:${CONV_FORK}`,
    );
    expect(
      resolveComposerSubmitEligibility({
        target: MAIN_TARGET,
        draft: undefined,
        sendPhase: "idle",
        queueState: {
          ...createDefaultQueueState(MAIN_TARGET),
          activeRun: {
            runId: RUN_ACTIVE,
            attemptVersion: RunAttemptId.make("att-1"),
            canSteer: true,
          },
        },
      }),
    ).toEqual({
      hasContent: false,
      canSubmit: false,
      showStopAsPrimary: true,
      showDedicatedStop: false,
    });
    expect(
      buildComposerScopeModelSelection(
        { instanceId: PROVIDER_MAIN, model: "gpt-5", effort: "low" },
        { effort: "high" },
      ),
    ).toEqual({ instanceId: PROVIDER_MAIN, model: "gpt-5", effort: "high" });
    expect(getKnownComposerBots(MAIN_TARGET, []).get(BOT_ALPHA)).toBe("Alpha");

    const domainState = emptyDomainProjectionState;
    expect(
      deriveComposerTargetBinding({
        domainState,
        activeTarget: { conversationId: CONV_MAIN },
        projects: [],
      }),
    ).toBeNull();
    expect(deriveComposerModelSummary(domainState, ROOM_TARGET)).toBeUndefined();
    expect(resolveComposerThreadId(domainState, null)).toBeNull();
    expect(deriveMentionBotsFromProjection(domainState)).toEqual([]);

    const fakeThread = {
      thread: {
        id: ThreadId.make("thread-1"),
        queuePause: { hold: { reason: "user" }, version: 3 },
      },
      messages: [{ id: MessageId.make("msg-q1"), text: "Queued one", attachments: [] }],
      runs: [
        {
          id: RUN_ACTIVE,
          status: "running",
          activeAttemptId: RunAttemptId.make("att-2"),
          ordinal: 1,
          userMessageId: MessageId.make("msg-r1"),
        },
        {
          id: RunId.make("run-q1"),
          status: "queued",
          activeAttemptId: null,
          queuePosition: 1,
          queueRevision: 4,
          ordinal: 2,
          userMessageId: MessageId.make("msg-q1"),
        },
      ],
      providerThreads: [],
      providerSessions: [],
      runtimeRequests: [{ status: "pending", kind: "user_input" }],
    } as unknown as ExecutionThreadProjection;

    const live = {
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      status: "live" as const,
      data: Option.some(fakeThread),
    };
    expect(hasLiveComposerResourceDemand(MAIN_TARGET, live, fakeThread.runs)).toBe(true);
    expect(hasLiveComposerResourceDemand(MAIN_TARGET, live, null)).toBe(false);
    expect(
      hasLiveComposerResourceDemand(MAIN_TARGET, { ...live, status: "cached" }, fakeThread.runs),
    ).toBe(false);
    expect(hasLiveComposerResourceDemand(null, live, fakeThread.runs)).toBe(false);
    // A held queue with no active run must not wake the Host sampler.
    expect(
      hasLiveComposerResourceDemand(
        MAIN_TARGET,
        live,
        fakeThread.runs.filter((run) => run.status === "queued"),
      ),
    ).toBe(false);
    expect(hasLiveComposerResourceDemand(MAIN_TARGET, live, [])).toBe(false);
    const derivedQueue = deriveConversationQueueStateFromThread({
      target: MAIN_TARGET,
      thread: fakeThread,
      resourceWait: null,
    });
    expect(derivedQueue.openQuestionCount).toBe(1);
    expect(derivedQueue.queueState.activeRun?.canSteer).toBe(true);
    const compacting = deriveConversationQueueStateFromThread({
      target: MAIN_TARGET,
      thread: {
        ...fakeThread,
        messages: [{ id: MessageId.make("msg-r1"), role: "user", text: "/compact" }],
      } as unknown as ExecutionThreadProjection,
      resourceWait: null,
    });
    expect(compacting.queueState.activeRun?.canSteer).toBe(false);
    const cached = deriveConversationQueueStateFromThread({
      target: MAIN_TARGET,
      threadId: fakeThread.thread.id,
      threadState: {
        ...EMPTY_ENVIRONMENT_THREAD_STATE,
        status: "cached",
        data: Option.some(fakeThread),
      },
      resourceWait: null,
    });
    expect(cached.threadLoadState).toEqual({ status: "loading" });
    expect(cached.queueState.activeRun).toBeNull();
    expect(cached.openQuestionCount).toBeNull();
    expect(derivedQueue.queueState.pausedQueue).toEqual({
      isPaused: true,
      pauseVersion: 3,
      heldCount: 1,
    });
  });

  it.each(["ordinary", "fresh", "held", "missing"] as const)(
    "only offers queued steering for the ordinary unheld message (%s)",
    (kind) => {
      const threadId = ThreadId.make("thread-steer");
      const messageId = MessageId.make("queued-message");
      const runId = RunId.make("queued-run");
      const { queueState } = deriveConversationQueueStateFromThread({
        target: MAIN_TARGET,
        thread: {
          thread: {
            id: threadId,
            ...(kind === "held" && { queuePause: { hold: { reason: "user" }, version: 3 } }),
          },
          messages:
            kind === "missing"
              ? []
              : [{ id: messageId, role: "user", text: "Next", attachments: [] }],
          runs: [
            { id: RUN_ACTIVE, status: "running", activeAttemptId: RunAttemptId.make("attempt") },
            {
              id: runId,
              status: "queued",
              userMessageId: messageId,
              queueRevision: 2,
              freshContext: kind === "fresh",
            },
          ],
          providerThreads: [],
          providerSessions: [],
          runtimeRequests: [],
        } as unknown as ExecutionThreadProjection,
        resourceWait: null,
      });

      const target = { runId, expectedRevision: 2, targetRunId: RUN_ACTIVE };
      expect(promoteQueuedItemToSteer(queueState, REQ_1, target) !== null).toBe(
        kind === "ordinary",
      );
      expect(cancelQueuedItem(queueState, REQ_1, target)).not.toBeNull();
    },
  );

  it("preserves explicit thread loading/error/unbound/no_thread states and gates queue actions", () => {
    const threadId = ThreadId.make("thread-loading");
    const loadingDerived = deriveConversationQueueStateFromThread({
      target: MAIN_TARGET,
      threadId,
      threadState: EMPTY_ENVIRONMENT_THREAD_STATE,
      resourceWait: null,
    });
    expect(loadingDerived.threadLoadState).toEqual({ status: "loading" });
    expect(loadingDerived.openQuestionCount).toBeNull();
    expect(
      buildComposerSendEnvelope({
        target: MAIN_TARGET,
        requestId: REQ_1,
        text: "Wait for thread",
        queueState: loadingDerived.queueState,
      }),
    ).toEqual({
      kind: "error",
      reason: "thread_loading",
      scopeKey: `${CONV_MAIN}:main:${BOT_ALPHA}`,
    });

    const errorThreadState: EnvironmentThreadState = {
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      error: Option.some("RPC timeout"),
    };
    const errorDerived = deriveConversationQueueStateFromThread({
      target: MAIN_TARGET,
      threadId,
      threadState: errorThreadState,
      resourceWait: null,
    });
    expect(errorDerived.threadLoadState).toEqual({ status: "error", message: "RPC timeout" });
    expect(errorDerived.openQuestionCount).toBeNull();
    expect(
      buildComposerSendEnvelope({
        target: MAIN_TARGET,
        requestId: REQ_1,
        text: "Failed thread",
        queueState: errorDerived.queueState,
      }),
    ).toEqual({
      kind: "error",
      reason: "thread_unavailable",
      scopeKey: `${CONV_MAIN}:main:${BOT_ALPHA}`,
    });

    // Queue-dependent commands fail closed when queue load state is not authoritative.
    const unauthoritativeQueue: ConversationQueueState = {
      scope: { kind: "main", botId: BOT_ALPHA },
      loadState: { status: "loading" },
      activeRun: {
        runId: RUN_ACTIVE,
        attemptVersion: RunAttemptId.make("att-1"),
        canSteer: true,
      },
      queuedItems: [
        {
          runId: RunId.make("run-q1"),
          revision: 1,
          text: "Queued",
          status: "queued",
          hasEditableText: true,
          hasOutputSchema: false,
          canSteer: true,
          attachmentsCount: 0,
        },
      ],
      pausedQueue: { isPaused: true, pauseVersion: 2, heldCount: 1 },
      resourceWait: null,
    };
    expect(stopActiveRun(unauthoritativeQueue, REQ_1)).toBeNull();
    expect(resumePausedQueue(unauthoritativeQueue, REQ_1, 2)).toBeNull();
    expect(clearPausedQueue(unauthoritativeQueue, REQ_1, 2)).toBeNull();
    expect(
      editQueuedItem(unauthoritativeQueue, REQ_1, {
        runId: RunId.make("run-q1"),
        expectedRevision: 1,
        text: "Edited",
        openQuestionCount: 0,
      }),
    ).toBeNull();
    expect(
      cancelQueuedItem(unauthoritativeQueue, REQ_1, {
        runId: RunId.make("run-q1"),
        expectedRevision: 1,
      }),
    ).toBeNull();
    expect(
      promoteQueuedItemToSteer(unauthoritativeQueue, REQ_1, {
        runId: RunId.make("run-q1"),
        expectedRevision: 1,
        targetRunId: RUN_ACTIVE,
      }),
    ).toBeNull();

    // Brand-new Main conversation with no thread yet permits sending.
    const brandNew = deriveConversationQueueStateFromThread({
      target: MAIN_TARGET,
      threadId: null,
      threadState: EMPTY_ENVIRONMENT_THREAD_STATE,
      resourceWait: null,
    });
    expect(brandNew.threadLoadState).toEqual({ status: "no_thread" });
    expect(brandNew.openQuestionCount).toBe(0);
    expect(
      buildComposerSendEnvelope({
        target: MAIN_TARGET,
        requestId: REQ_1,
        text: "First message ever",
        queueState: brandNew.queueState,
      }).kind,
    ).toBe("ready");

    // Pre-turn segment binding whose thread has not been materialized yet (HTTP 404 -> "absent") also permits sending.
    const unmaterializedSegment = deriveConversationQueueStateFromThread({
      target: MAIN_TARGET,
      threadId: ThreadId.make("thread-segment-unmaterialized"),
      threadState: {
        ...EMPTY_ENVIRONMENT_THREAD_STATE,
        status: "absent",
      },
      resourceWait: null,
    });
    expect(unmaterializedSegment.threadLoadState).toEqual({ status: "no_thread" });
    expect(unmaterializedSegment.openQuestionCount).toBe(0);
    expect(
      buildComposerSendEnvelope({
        target: MAIN_TARGET,
        requestId: REQ_1,
        text: "First message in switched segment",
        queueState: unmaterializedSegment.queueState,
      }).kind,
    ).toBe("ready");
  });

  it.each([MAIN_TARGET, FORK_TARGET, { ...ROOM_TARGET, recipientBotIds: [BOT_ALPHA] }])(
    "only submits edits to unstarted plain text in a $kind queue",
    (target) => {
      const threadId = ThreadId.make("queue-thread");
      const file = { id: "doc", name: "notes.txt", mimeType: "text/plain", sizeBytes: 10 };
      const { id: attachmentId, ...fileDetails } = file;
      const referenced = {
        version: 1,
        records: [
          {
            kind: "file",
            version: 1,
            contextId: "doc",
            label: "Notes",
            attachmentId,
            ...fileDetails,
          },
        ],
      };
      const kinds = ["attachment", "context", "missing", "already-started", "plain"] as const;
      const thread = {
        thread: { id: threadId },
        runs: kinds.map((kind, ordinal) => ({
          id: RunId.make(kind),
          status: "queued",
          ordinal,
          queueRevision: 3,
          userMessageId: MessageId.make(kind),
          startedAt: kind === "already-started" ? "2026-01-01T00:00:00Z" : null,
        })),
        messages: kinds
          .filter((kind) => kind !== "missing")
          .map((kind) => ({
            id: MessageId.make(kind),
            role: "user",
            text: "Queued",
            attachments: kind === "attachment" ? [{ ...file, type: "file" }] : [],
            ...(kind === "context" ? { context: referenced } : {}),
          })),
        providerThreads: [],
        providerSessions: [],
        runtimeRequests: [],
      } as unknown as ExecutionThreadProjection;
      const { queueState } = deriveConversationQueueStateFromThread({
        target,
        thread,
        threadId,
        resourceWait: null,
      });
      for (const kind of kinds) {
        const row = { runId: RunId.make(kind), expectedRevision: 3 };
        const command = editQueuedItem(queueState, REQ_1, {
          ...row,
          text: "New text",
          openQuestionCount: 0,
        });
        if (kind === "plain") expect(command).not.toBeNull();
        else expect(command, kind).toBeNull();
        expect(cancelQueuedItem(queueState, REQ_1, row), kind).not.toBeNull();
      }
    },
  );

  it("keeps a cached Room queue non-actionable until that member's native thread is live", () => {
    const threadId = ThreadId.make("room-coordinator-thread");
    const runId = RunId.make("queued-room-delivery");
    const messageId = MessageId.make("native-room-input");
    const run = {
      id: runId,
      status: "queued",
      activeAttemptId: null,
      ordinal: 2,
      queueRevision: 1,
      userMessageId: messageId,
    };
    const queued = {
      thread: { id: threadId, queuePause: null },
      messages: [{ id: messageId, text: "Please check the launch notes." }],
      runs: [run],
      providerThreads: [],
      providerSessions: [],
      runtimeRequests: [],
    } as unknown as ExecutionThreadProjection;
    const input = { target: ROOM_TARGET, threadId, resourceWait: null };
    const unknown = projectConversationQueue({ ...input, thread: queued, queueRuns: null });
    expect(unknown.threadLoadState.status).toBe("loading");
    expect(unknown.openQuestionCount).toBeNull();
    const empty = projectConversationQueue({ ...input, thread: queued, queueRuns: [] });
    expect(empty.threadLoadState.status).toBe("ready");
    expect(empty.queueState.queuedItems).toEqual([]);
    expect(
      projectConversationQueue({
        ...input,
        thread: { ...queued, runs: [] },
        queueRuns: queued.runs,
      }).queueState.queuedItems,
    ).toMatchObject([{ runId, revision: 1 }]);
    const derive = (status: EnvironmentThreadState["status"], projection = queued) =>
      deriveConversationQueueStateFromThread({
        ...input,
        threadState: { ...EMPTY_ENVIRONMENT_THREAD_STATE, status, data: Option.some(projection) },
      });

    for (const status of ["cached", "synchronizing"] as const) {
      const { queueState, threadLoadState } = derive(status);
      expect(threadLoadState, status).toEqual({ status: "loading" });
      expect(queueState.queuedItems, status).toEqual([]);
      expect(
        cancelQueuedItem(queueState, REQ_1, { runId, expectedRevision: 1 }),
        status,
      ).toBeNull();
    }

    const live = derive("live");
    expect(live.threadLoadState).toEqual({ status: "ready" });
    expect(live.queueState.queuedItems).toMatchObject([{ runId, status: "queued", revision: 1 }]);
    expect(cancelQueuedItem(live.queueState, REQ_1, { runId, expectedRevision: 1 })).toMatchObject({
      type: "queued-run.cancel",
      threadId,
      runId,
    });

    const completed = {
      ...queued,
      runs: queued.runs.map((item) => ({ ...item, status: "completed" as const })),
    };
    expect(derive("live", completed).queueState.queuedItems).toEqual([]);
    expect(
      deriveConversationQueueStateFromThread({ ...input, threadId: null }).threadLoadState,
    ).toEqual({ status: "loading" });
    expect(
      deriveConversationQueueStateFromThread({
        ...input,
        target: { ...ROOM_TARGET, recipientBindings: [] },
        threadId: null,
      }).threadLoadState,
    ).toEqual({ status: "no_thread" });
    expect(
      deriveConversationQueueStateFromThread({ ...input, thread: queued }).threadLoadState,
    ).toEqual({ status: "ready" });
  });
});

it("shows only visible models for each instance in the Main picker without dropping custom models", () => {
  const secondary = ProviderInstanceId.make("secondary");
  const providers: ServerProvider[] = [PROVIDER_MAIN, secondary].map((instanceId) => ({
    instanceId,
    driver: ProviderDriverKind.make("pi"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-04T00:00:00Z",
    models: [
      { slug: "shared", name: "Shared", isCustom: false, capabilities: null },
      { slug: "custom", name: "Custom", isCustom: true, capabilities: null },
    ],
    slashCommands: [],
    skills: [],
  }));
  const options = deriveComposerModelSummary(
    emptyDomainProjectionState,
    MAIN_TARGET,
    providers,
    "Choose",
    "dots",
    { [PROVIDER_MAIN]: { hiddenModels: ["shared", "custom"], modelOrder: [] } },
  )?.options;
  expect(options?.map(({ instanceId, model }) => [instanceId, model])).toEqual([
    [PROVIDER_MAIN, "custom"],
    [secondary, "shared"],
    [secondary, "custom"],
  ]);
});

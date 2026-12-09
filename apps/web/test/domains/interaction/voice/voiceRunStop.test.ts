import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@exodus/client-runtime/execution";
import type {
  OrchestrationV2QueuePause,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import {
  BindingId,
  BotId,
  CommandId,
  ConversationId,
  EnvironmentId,
  PositiveInt,
  RoomId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Option from "effect/Option";
import { expect, it } from "vite-plus/test";

import { clearPausedQueue, stopActiveRun } from "~/domains/interaction/queue/queueController";
import type { ConversationQueueState } from "~/domains/interaction/queue/queueTypes";
import {
  createVoiceRunStopObserver,
  readExplicitVoiceRunStop,
  makeVoiceRunScope,
  readLiveVoiceRunPause,
  voiceRunScopeKey,
  type VoiceRunScope,
} from "~/domains/interaction/voice/session/voiceRunStop";

const scope: VoiceRunScope = {
  environmentId: EnvironmentId.make("environment-a"),
  conversationId: ConversationId.make("conversation-a"),
  bindingId: BindingId.make("binding-a"),
  generation: 1,
  threadId: ThreadId.make("thread-a"),
};
const nextScope = { ...scope, bindingId: BindingId.make("binding-b"), generation: 2 };
const runId = RunId.make("running-turn");
const unrelatedRun = RunId.make("other-turn");
const hold = (version: number, run = runId): OrchestrationV2QueuePause => ({
  version: PositiveInt.make(version),
  hold: {
    reason: "user_stop",
    runId: run,
    interruptCommandId: CommandId.make(`interruption-${version}`),
    steerClear: { status: "reconciled", messageIds: [] },
  },
});

it("only constructs a voice owner for the exact projected binding, host, conversation and thread", () => {
  const binding = { ...scope, status: "valid", generation: PositiveInt.make(1) } as const;
  expect(
    makeVoiceRunScope(scope.environmentId, scope.conversationId, binding, scope.threadId),
  ).toEqual(scope);
  expect(makeVoiceRunScope(null, scope.conversationId, binding, scope.threadId)).toBeNull();
  expect(
    makeVoiceRunScope(scope.environmentId, ConversationId.make("other"), binding, scope.threadId),
  ).toBeNull();
  expect(
    makeVoiceRunScope(scope.environmentId, scope.conversationId, binding, ThreadId.make("other")),
  ).toBeNull();
  expect(
    makeVoiceRunScope(
      scope.environmentId,
      scope.conversationId,
      { ...binding, status: "invalidated" },
      scope.threadId,
    ),
  ).toBeNull();
  expect(voiceRunScopeKey(nextScope)).not.toEqual(voiceRunScopeKey(scope));
});

it("recognizes only an exact current stop envelope, not queue disposition, old attempt or another thread", () => {
  const botId = BotId.make("bot");
  const state: ConversationQueueState = {
    scope: { kind: "main", botId },
    threadId: scope.threadId,
    loadState: { status: "ready" },
    activeRun: { runId, attemptVersion: RunAttemptId.make("attempt-a"), canSteer: false },
    queuedItems: [],
    pausedQueue: { isPaused: true, pauseVersion: 3, heldCount: 2 },
    resourceWait: null,
  };
  const stop = stopActiveRun(state, "requested-stop")!;
  expect(readExplicitVoiceRunStop(stop, scope, state)).toEqual({ scope, runId });
  const otherThread = { ...scope, threadId: ThreadId.make("moved-thread") };
  expect(readExplicitVoiceRunStop(stop, otherThread, state)).toBeNull();
  expect(
    readExplicitVoiceRunStop(stop, scope, { ...state, loadState: { status: "loading" } }),
  ).toBeNull();
  expect(
    readExplicitVoiceRunStop(stop, scope, {
      ...state,
      scope: { kind: "room_member", botId, roomId: RoomId.make("room") },
    }),
  ).toBeNull();
  expect(
    readExplicitVoiceRunStop(stop, scope, {
      ...state,
      activeRun: { ...state.activeRun!, attemptVersion: RunAttemptId.make("attempt-new") },
    }),
  ).toBeNull();
  expect(
    readExplicitVoiceRunStop(clearPausedQueue(state, "clear-queue", 3)!, scope, state),
  ).toBeNull();
  expect(state.pausedQueue).toEqual({ isPaused: true, pauseVersion: 3, heldCount: 2 });
});

it("ignores cached thread data and authority for a different thread", () => {
  const projection = {
    thread: { id: scope.threadId, queuePause: hold(3) },
  } as OrchestrationV2ThreadProjection;
  const state = {
    ...EMPTY_ENVIRONMENT_THREAD_STATE,
    status: "live",
    data: Option.some(projection),
  } as const;
  expect(readLiveVoiceRunPause(scope, state)).toEqual(hold(3));
  expect(readLiveVoiceRunPause(scope, { ...state, status: "cached" })).toBeNull();
  expect(readLiveVoiceRunPause(scope, { ...state, error: Option.some("offline") })).toBeNull();
  expect(readLiveVoiceRunPause({ ...scope, threadId: ThreadId.make("foreign") }, state)).toBeNull();
});

it("does not replay an initial hold, stale projection or local stop echo on later media", () => {
  const observer = createVoiceRunStopObserver();
  expect(observer.observe(scope, hold(3))).toBeNull(); // Already stopped before opening this view.
  observer.noteLocalStop({ scope, runId });
  expect(observer.observe(scope, null)).toBeNull(); // Transport polling is not authoritative.
  expect(observer.observe(scope, hold(4))).toBeNull(); // Host confirms the local intent once.
  expect(observer.observe(scope, hold(3))).toBeNull();
  expect(observer.observe(scope, hold(4))).toBeNull();
  expect(observer.observe(scope, hold(5, unrelatedRun))).toEqual({ scope, runId: unrelatedRun });
  expect(observer.observe(nextScope, hold(5))).toBeNull(); // Never apply one binding's edge to another.
  expect(observer.observe(nextScope, hold(6))).toEqual({ scope: nextScope, runId });
});

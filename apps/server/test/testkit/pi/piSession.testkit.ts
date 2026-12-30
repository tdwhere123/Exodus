import type { ExecutionAppThread, ExecutionProviderThread } from "@exodus/contracts/execution";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import type { ProviderAdapterV2SessionRuntime } from "../../../src/execution/policy/runtime/providerRuntimeTypes.ts";
import { openAgentRuntimeSession } from "../../../src/execution/sessions/bridge/openAgentRuntimeSession.ts";
import type { makePiTestHarness } from "./piTestHarness.ts";

type PiTestHarness = Effect.Success<ReturnType<typeof makePiTestHarness>>;
const defaultThreadId = ThreadId.make("local-pi-thread");

export function nativeSessionFile(thread: ExecutionProviderThread) {
  const file = thread.nativeThreadRef?.nativeId;
  if (file == null) throw new Error(`Pi thread ${thread.id} has no native session file`);
  return file;
}

export const openPiThread = Effect.fn("PiSessionTestkit.openThread")(function* (
  harness: PiTestHarness,
  existing?: ExecutionProviderThread,
) {
  const id = existing?.appThreadId ?? defaultThreadId;
  const modelSelection = {
    instanceId: harness.instanceId,
    model: harness.model,
    options: [{ id: "thinking", value: "high" }],
  };
  const runtimePolicy = {
    cwd: harness.cwd,
    runtimeMode: "full-access",
    interactionMode: "default",
  } as const;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const runtime = yield* openAgentRuntimeSession({
    driver: harness.instance.driverKind,
    instanceId: harness.instanceId,
    runtimeDriver: harness.runtimeDriver,
    idAllocator,
    openInput: {
      threadId: id,
      providerSessionId: ProviderSessionId.make(`local-pi-session-${id}`),
      modelSelection,
      runtimePolicy,
      ...(existing && { initialNativeThreadId: nativeSessionFile(existing) }),
    },
  });
  const thread = existing
    ? yield* runtime.resumeThread({ providerThread: existing })
    : yield* runtime.ensureThread({ threadId: id, modelSelection, runtimePolicy });
  const now = yield* DateTime.now;
  const appThread = {
    id,
    projectId: ProjectId.make("local-pi-project"),
    title: "Local Pi contract",
    createdBy: "user",
    creationSource: "web",
    providerInstanceId: harness.instanceId,
    modelSelection,
    runtimeMode: runtimePolicy.runtimeMode,
    interactionMode: runtimePolicy.interactionMode,
    branch: null,
    worktreePath: null,
    activeProviderThreadId: thread.id,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  } satisfies ExecutionAppThread;
  return { runtime, thread, appThread, modelSelection, runtimePolicy };
});

export const startTurn = Effect.fn("PiSessionTestkit.startTurn")(function* (
  session: Effect.Success<ReturnType<typeof openPiThread>>,
  text: string,
  ordinal = 1,
) {
  const threadId = session.appThread.id;
  const runId = RunId.make(`${threadId}-run-${ordinal}`);
  yield* session.runtime.startTurn({
    appThread: session.appThread,
    threadId,
    providerThread: session.thread,
    runId,
    runOrdinal: ordinal,
    providerTurnOrdinal: ordinal,
    attemptId: RunAttemptId.make(`${runId}-attempt`),
    rootNodeId: NodeId.make(`${runId}-root`),
    message: {
      messageId: MessageId.make(`${runId}-message`),
      text,
      attachments: [],
      createdBy: "user",
      creationSource: "web",
    },
    modelSelection: session.modelSelection,
    runtimePolicy: session.runtimePolicy,
  });
});

export const collectTurn = (runtime: ProviderAdapterV2SessionRuntime) =>
  runtime.events.pipe(
    Stream.takeUntil((event) => event.type === "turn.settled"),
    Stream.runCollect,
  );

export const userMessage = (text: string) => ({
  role: "user",
  content: [{ type: "text", text }],
});

import { assert, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";

import type {
  ProviderAdapterV2SessionRuntime,
  ProviderAdapterV2TurnInput,
} from "../../../../src/execution/engine/policy/runtime/providerRuntimeTypes.ts";
import {
  prepareProviderPrompt,
  requestedProviderTurn,
  submitNativeProviderTurn,
} from "../../../../src/execution/engine/execution/turn-start/providerTurnSubmission.ts";
import {
  ProviderCompactionUnsupportedError,
  ProviderResumeUnsupportedError,
} from "../../../../src/execution/engine/policy/runtime/providerRuntimeErrors.ts";

const threadId = ThreadId.make("turn-submission");
const providerThreadId = ProviderThreadId.make("turn-submission:provider");
const driver = ProviderDriverKind.make("pi");
const instanceId = ProviderInstanceId.make("pi");
const now = DateTime.makeUnsafe("2026-12-12T00:00:00Z");
const modelSelection = { instanceId, model: "test-model" } as const;
const runtimePolicy = {
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: null,
} as const;

const input: ProviderAdapterV2TurnInput = {
  appThread: {
    id: threadId,
    projectId: ProjectId.make("turn-submission:project"),
    title: "Turn submission",
    createdBy: "user",
    creationSource: "web",
    providerInstanceId: instanceId,
    modelSelection,
    runtimeMode: runtimePolicy.runtimeMode,
    interactionMode: runtimePolicy.interactionMode,
    branch: null,
    worktreePath: null,
    activeProviderThreadId: providerThreadId,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  },
  threadId,
  runId: RunId.make("turn-submission:run"),
  runOrdinal: 1,
  providerTurnOrdinal: 1,
  attemptId: RunAttemptId.make("turn-submission:attempt"),
  rootNodeId: NodeId.make("turn-submission:root"),
  providerThread: {
    id: providerThreadId,
    driver,
    providerInstanceId: instanceId,
    providerSessionId: null,
    appThreadId: threadId,
    ownerNodeId: null,
    nativeThreadRef: null,
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: null,
    lastRunOrdinal: null,
    handoffIds: [],
    forkedFrom: null,
    pendingBackgroundTasks: [],
    contextUsage: null,
    nativeMetadata: null,
    goal: null,
    createdAt: now,
    updatedAt: now,
  },
  message: {
    messageId: MessageId.make("turn-submission:message"),
    text: "/compact",
    attachments: [],
    createdBy: "user",
    creationSource: "web",
  },
  modelSelection,
  runtimePolicy,
};

it.effect("submits Pi compaction through turn admission and refuses unsupported operations", () =>
  Effect.gen(function* () {
    const called: Array<string> = [];
    const session = {
      driver,
      startTurn: (turn) =>
        Effect.sync(() => {
          assert.equal(turn, input);
          called.push("prompt");
        }),
    } satisfies Pick<ProviderAdapterV2SessionRuntime, "driver" | "startTurn">;
    assert.equal(requestedProviderTurn(input), "compact");
    const resume = { ...input, resume: true } as const;
    assert.equal(requestedProviderTurn(resume), "resume");
    yield* submitNativeProviderTurn(session, input, "prompt");
    yield* submitNativeProviderTurn(session, input, "compact");
    assert.deepEqual(called, ["prompt", "prompt"]);

    const bare = { driver: ProviderDriverKind.make("unsupported"), startTurn: session.startTurn };
    for (const operation of ["resume", "compact"] as const) {
      const unavailable = yield* submitNativeProviderTurn(
        bare,
        operation === "resume" ? resume : input,
        operation,
      ).pipe(Effect.flip);
      assert.equal(unavailable._tag, "ProviderAdapterTurnStartError");
      if (operation === "resume")
        assert.instanceOf(unavailable.cause, ProviderResumeUnsupportedError);
      else assert.instanceOf(unavailable.cause, ProviderCompactionUnsupportedError);
    }
    const piResume = yield* submitNativeProviderTurn(session, resume, "resume").pipe(Effect.flip);
    assert.equal(piResume._tag, "ProviderAdapterTurnStartError");
    assert.deepEqual(
      called,
      ["prompt", "prompt"],
      "unsupported operations never submit a raw prompt",
    );
  }),
);

it("uses a prompted turn for authorized resumed context and never carries native resume into it", () => {
  const resume = { ...input, resume: true } as const;
  const preparation = {
    context: "",
    userText: "",
    slashCommand: false,
    protectedExecution: false,
    noteContinuation: false,
    retryAttachments: [],
  } as const;
  assert.deepEqual(prepareProviderPrompt(resume, "resume", preparation), {
    operation: "resume",
    turn: resume,
  });
  const protectedTurn = prepareProviderPrompt(resume, "resume", {
    ...preparation,
    protectedExecution: true,
  });
  assert.equal(protectedTurn.operation, "prompt");
  assert.isFalse("resume" in protectedTurn.turn);
  assert.equal(protectedTurn.turn.message.messageId, input.message.messageId);
  assert.isNotEmpty(protectedTurn.turn.message.text);
});

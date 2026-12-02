import { describe, expect, it } from "@effect/vitest";
import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import {
  ProjectId,
  RunAttemptId,
  RunId,
  BindingId,
  ConversationId,
  EntityVersion,
  PiModelSelection,
  Revision,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import {
  CompactionId,
  ForkBringBackConclusionCommand,
  ForkCreateNativeCommand,
  ForkCreateSummaryContinuationCommand,
  ForkSendMessageCommand,
  ForkUpdateModelOverrideCommand,
} from "@exodus/contracts/conversation";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

import * as EnvironmentRegistry from "../../../src/host/connection/supervisor/registry.ts";
import { createExodusDispatchCommand } from "../../../src/protocol/command/command.ts";
import {
  makeBringBackForkConclusionEnvelope,
  makeCreateNativeForkEnvelope,
  makeCreateSummaryContinuationEnvelope,
  makeForkClearQueueEnvelope,
  makeForkResumeQueueEnvelope,
  makeForkStopRunEnvelope,
  makeSendForkMessageEnvelope,
  makeUpdateForkModelOverrideEnvelope,
} from "../../../src/conversation/fork/envelopes.ts";

const decodeModel = Schema.decodeUnknownSync(PiModelSelection);

const ORIGIN_CONV = ConversationId.make("conv-main-1");
const ORIGIN_BIND = BindingId.make("bind-main-1");
const FORK_1 = ConversationId.make("conv-fork-1");

it("builds Fork controls scoped to the conversation and expected version", () => {
  const forkConversationId = ConversationId.make("fork-1");
  const requestId = "fork-control";
  const queue = { forkConversationId, expectedPauseVersion: 4 };
  const stop = {
    forkConversationId,
    runId: RunId.make("run-1"),
    expectedVersion: RunAttemptId.make("attempt-1"),
  };
  expect(makeForkStopRunEnvelope({ requestId, ...stop })).toEqual({
    requestId,
    command: "fork.stopRun",
    payload: stop,
  });
  expect(makeForkResumeQueueEnvelope({ requestId, ...queue })).toEqual({
    requestId,
    command: "fork.resumeQueue",
    payload: queue,
  });
  expect(makeForkClearQueueEnvelope({ requestId, ...queue })).toEqual({
    requestId,
    command: "fork.clearQueue",
    payload: queue,
  });
  expect(() =>
    makeForkResumeQueueEnvelope({ requestId, ...queue, expectedPauseVersion: 0 }),
  ).toThrow();
});

describe("Exodus client-runtime fork", () => {
  it("builds fork command envelopes and selects forks and effective models", () => {
    const dispatch = createExodusDispatchCommand(
      Atom.runtime(
        Layer.effect(
          EnvironmentRegistry.EnvironmentRegistry,
          Effect.die("Only validates fork dispatch metadata"),
        ),
      ),
    );

    const nativeEnv = makeCreateNativeForkEnvelope({
      requestId: "req-native",
      originConversationId: ORIGIN_CONV,
      originBindingId: ORIGIN_BIND,
      originCutRunId: RunId.make("run-7"),
      targetProjectId: ProjectId.make("proj-1"),
      title: "Branch A",
    });
    expect(dispatch.requiredScopes(nativeEnv)).toEqual([AuthOrchestrationOperateScope]);
    expect(nativeEnv.command).toBe(ForkCreateNativeCommand);
    expect("expectedVersion" in nativeEnv).toBe(false);

    const continuationEnv = makeCreateSummaryContinuationEnvelope({
      requestId: "req-cont",
      originConversationId: ORIGIN_CONV,
      originBindingId: ORIGIN_BIND,
      targetProjectId: ProjectId.make("proj-2"),
      title: "Branch B",
      confirmedCompactionId: CompactionId.make("comp-1"),
      explicitSources: [{ sourceId: SourceId.make("src-1"), revision: Revision.make(1) }],
    });
    expect(continuationEnv.command).toBe(ForkCreateSummaryContinuationCommand);

    const overrideEnv = makeUpdateForkModelOverrideEnvelope({
      requestId: "req-model",
      forkConversationId: FORK_1,
      modelOverride: decodeModel({ instanceId: "pi-2", model: "openai/gpt-5", effort: "high" }),
      expectedVersion: EntityVersion.make(2),
    });
    expect(overrideEnv.command).toBe(ForkUpdateModelOverrideCommand);
    expect("expectedVersion" in overrideEnv).toBe(false);
    expect(overrideEnv.payload.expectedVersion).toBe(2);

    const sendEnv = makeSendForkMessageEnvelope({
      requestId: "req-send",
      forkConversationId: FORK_1,
      text: "Investigate edge case",
    });
    expect(sendEnv.command).toBe(ForkSendMessageCommand);

    const bringBackEnv = makeBringBackForkConclusionEnvelope({
      requestId: "req-bb",
      forkConversationId: FORK_1,
      citedSource: { sourceId: SourceId.make("src-fork-9"), revision: Revision.make(1) },
      note: "Root cause isolated.",
    });
    expect(bringBackEnv.command).toBe(ForkBringBackConclusionCommand);
  });
});

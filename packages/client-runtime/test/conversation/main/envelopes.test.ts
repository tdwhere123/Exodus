import { describe, expect, it } from "@effect/vitest";
import {
  ProviderInstanceId,
  RunAttemptId,
  RunId,
  BotId,
} from "@exodus/contracts/protocol/identity";
import {
  MainCancelQueuedItemCommand,
  MainEditQueuedItemCommand,
  MainPromoteQueuedItemToSteerCommand,
  MainSendCommand,
  MainStopRunCommand,
  MainUpdateModelCommand,
} from "@exodus/contracts/conversation";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Atom } from "effect/reactivity";

import * as EnvironmentRegistry from "../../../src/host/connection/supervisor/registry.ts";
import { createExodusDispatchCommand } from "../../../src/protocol/command/command.ts";
import {
  makeMainCancelQueuedItemEnvelope,
  makeMainClearQueueEnvelope,
  makeMainEditQueuedItemEnvelope,
  makeMainPromoteQueuedItemToSteerEnvelope,
  makeMainResumeQueueEnvelope,
  makeMainSendEnvelope,
  makeMainStopRunEnvelope,
  makeMainUpdateModelEnvelope,
} from "../../../src/conversation/main/envelopes.ts";

it("builds Main queue commands with an explicit pause version", () => {
  const input = { requestId: "queue-request", botId: BotId.make("bot-1"), expectedPauseVersion: 3 };
  const { requestId, ...payload } = input;
  expect(makeMainResumeQueueEnvelope(input)).toEqual({
    requestId,
    command: "main.resumeQueue",
    payload,
  });
  expect(makeMainClearQueueEnvelope(input)).toEqual({
    requestId,
    command: "main.clearQueue",
    payload,
  });
  expect(() => makeMainClearQueueEnvelope({ ...input, expectedPauseVersion: 0 })).toThrow();
});

describe("main client-runtime envelopes and selectors", () => {
  const botId = BotId.make("bot-main-1");
  const runId = RunId.make("run-1");
  const queuedRunId = RunId.make("run-2");

  it("keeps explicit continuations distinct from everyday chat and one-off delegation", () => {
    const input = { requestId: "continue", botId, text: "Next", expectedVersion: 9 };
    expect(makeMainSendEnvelope(input).payload).not.toHaveProperty("matterId");
    for (const matterId of ["survey", null]) {
      expect(makeMainSendEnvelope({ ...input, matterId })).toEqual({
        requestId: input.requestId,
        command: MainSendCommand,
        expectedVersion: 9,
        payload: { botId, text: input.text, matterId },
      });
    }
    const matterWork = { matterId: "survey", expectedVersion: 2 };
    expect(makeMainSendEnvelope({ ...input, matterWork })).toMatchObject({
      expectedVersion: 9,
      payload: { matterWork },
    });
  });

  it("pins only an explicitly requested matter inside the Main payload", () => {
    const input = { requestId: "matter", botId, text: "Check the measurements" };
    expect(makeMainSendEnvelope(input).payload).not.toHaveProperty("matterWork");
    const matterWork = { matterId: "survey", expectedVersion: 3 };
    expect(makeMainSendEnvelope({ ...input, matterWork })).toEqual({
      requestId: input.requestId,
      expectedVersion: null,
      command: MainSendCommand,
      payload: { botId, text: input.text, matterWork },
    });
    expect(() =>
      makeMainSendEnvelope({ ...input, matterWork: { ...matterWork, expectedVersion: 0 } }),
    ).toThrow();
  });

  it("carries a versioned public feed choice only when explicitly provided", () => {
    const feedUrl = "https://example.org/feed";
    const input = { requestId: "public-feed", botId, text: "Follow " + feedUrl };
    expect(makeMainSendEnvelope(input).payload).not.toHaveProperty("publicFeedRequest");
    const publicFeedRequest = { feedUrl, grantRevision: 3 };
    expect(makeMainSendEnvelope({ ...input, publicFeedRequest }).payload).toEqual({
      botId,
      text: input.text,
      publicFeedRequest,
    });
    expect(() =>
      makeMainSendEnvelope({
        ...input,
        publicFeedRequest: { feedUrl, grantRevision: 0 },
      }),
    ).toThrow();
  });

  it("builds typed command envelopes for all main actions", () => {
    const dispatch = createExodusDispatchCommand(
      Atom.runtime(
        Layer.effect(
          EnvironmentRegistry.EnvironmentRegistry,
          Effect.die("Only validates main dispatch wiring"),
        ),
      ),
    );
    expect(dispatch).toBeDefined();
    expect(
      makeMainSendEnvelope({
        requestId: "req-send",
        botId,
        text: "Hi Bot",
        heldQueueDisposition: { action: "resume_then_send", expectedPauseVersion: 2 },
        steerTargetRunId: runId,
      }),
    ).toEqual({
      requestId: "req-send",
      expectedVersion: null,
      command: MainSendCommand,
      payload: {
        botId,
        text: "Hi Bot",
        heldQueueDisposition: { action: "resume_then_send", expectedPauseVersion: 2 },
        steerTargetRunId: runId,
      },
    });

    expect(
      makeMainStopRunEnvelope({
        requestId: "req-stop",
        botId,
        runId,
        runAttemptVersion: RunAttemptId.make("attempt-1"),
        reason: "Stop please",
      }),
    ).toEqual({
      requestId: "req-stop",
      command: MainStopRunCommand,
      payload: {
        botId,
        runId,
        expectedVersion: "attempt-1",
        reason: "Stop please",
      },
    });

    expect(
      makeMainEditQueuedItemEnvelope({
        requestId: "req-edit",
        botId,
        runId: queuedRunId,
        expectedRevision: 0,
        text: "Updated prompt",
      }),
    ).toEqual({
      requestId: "req-edit",
      command: MainEditQueuedItemCommand,
      payload: {
        botId,
        runId: queuedRunId,
        expectedRevision: 0,
        text: "Updated prompt",
      },
    });

    expect(
      makeMainCancelQueuedItemEnvelope({
        requestId: "req-cancel",
        botId,
        runId: queuedRunId,
        expectedRevision: 1,
      }),
    ).toEqual({
      requestId: "req-cancel",
      command: MainCancelQueuedItemCommand,
      payload: {
        botId,
        runId: queuedRunId,
        expectedRevision: 1,
      },
    });

    expect(
      makeMainPromoteQueuedItemToSteerEnvelope({
        requestId: "req-promote",
        botId,
        queuedRunId,
        targetRunId: runId,
        expectedRevision: 2,
      }),
    ).toEqual({
      requestId: "req-promote",
      command: MainPromoteQueuedItemToSteerCommand,
      payload: {
        botId,
        queuedRunId,
        targetRunId: runId,
        expectedRevision: 2,
      },
    });

    expect(
      makeMainUpdateModelEnvelope({
        requestId: "req-model",
        expectedVersion: 3,
        botId,
        defaultModel: {
          instanceId: ProviderInstanceId.make("pi-1"),
          model: "local/next",
          effort: "high",
        },
      }),
    ).toEqual({
      requestId: "req-model",
      expectedVersion: 3,
      command: MainUpdateModelCommand,
      payload: {
        botId,
        defaultModel: {
          instanceId: "pi-1",
          model: "local/next",
          effort: "high",
        },
      },
    });
  });
});

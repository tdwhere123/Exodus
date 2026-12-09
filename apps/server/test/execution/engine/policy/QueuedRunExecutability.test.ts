import { assert, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  ProviderInstanceId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2Run } from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";

import { queuedRunCandidates } from "../../../../src/execution/engine/policy/QueuedRunExecutability.ts";

const now = DateTime.makeUnsafe("2026-11-20T00:00:00.000Z");
const threadId = ThreadId.make("queue-executability");
const instanceId = ProviderInstanceId.make("pi");

function queued(ordinal: number): OrchestrationV2Run {
  return {
    id: RunId.make(`queue-run:${ordinal}`),
    userMessageId: MessageId.make(`queue-message:${ordinal}`),
    rootNodeId: NodeId.make(`queue-node:${ordinal}`),
    activeAttemptId: RunAttemptId.make(`queue-attempt:${ordinal}`),
    providerThreadId: ProviderThreadId.make("queue-provider-thread"),
    threadId,
    ordinal,
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "fixture" },
    status: "queued",
    requestedAt: now,
    startedAt: null,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  };
}

it("advances through a long blocked prefix and keeps runnable rows in native order", () => {
  const held = Array.from({ length: 130 }, (_, index) => ({
    ...queued(index + 1),
    queueHeld: true,
  }));
  const dependent = { ...queued(131), steerWhenReadyRunId: held[0]!.id };
  const first = queued(132);
  const second = queued(133);
  const runs = [second, dependent, ...held, first];
  const selected = queuedRunCandidates(
    {
      runs,
      messages: runs.map((run) => ({ id: run.userMessageId })),
      turnItems: [],
      providerSessions: [],
    },
    now,
  );
  assert.deepEqual(
    [...selected],
    [
      { run: first, executable: true },
      { run: second, executable: true },
    ],
  );
});

it("defers rows behind a queued row whose message is missing", () => {
  const unknown = queued(1);
  const later = queued(2);
  const selected = queuedRunCandidates(
    {
      runs: [later, unknown],
      messages: [{ id: later.userMessageId }],
      turnItems: [],
      providerSessions: [],
    },
    now,
  );
  assert.deepEqual([...selected], [{ run: unknown, executable: false }]);
});

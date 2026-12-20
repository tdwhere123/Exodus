import { TurnItemId, MessageId } from "@exodus/contracts/protocol/identity";
import { assert, it } from "@effect/vitest";
import type {
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import { runStartFailureEvents } from "../../../../src/execution/kernel/queue/startFailure.ts";

const now = DateTime.makeUnsafe("2026-12-20T00:00:00Z");
const run = {
  id: "run:queued",
  threadId: "thread:start",
  providerInstanceId: "pi",
  status: "queued",
  queuePosition: 2,
} as OrchestrationV2Run;

it("settles incomplete queued records and republishes their retained input", () => {
  const events = runStartFailureEvents({
    run,
    now,
    attempt: undefined,
    rootNode: undefined,
    providerThread: undefined,
    error: undefined,
    items: [
      {
        id: TurnItemId.make("item:input"),
        messageId: MessageId.make("message:input"),
        type: "user_message",
        text: "Keep this prompt",
        threadId: run.threadId,
        runId: run.id,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "running",
        title: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
        createdBy: "user",
        creationSource: "web",
        inputIntent: "turn_start",
        attachments: [],
      },
    ],
  });
  assert.deepEqual(
    events.map((event) => event.type),
    ["turn-item.updated", "run.updated"],
  );
  const input = events.find((event) => event.type === "turn-item.updated");
  assert.deepInclude(input?.payload, { status: "failed" });
  assert.deepInclude(events.at(-1)?.payload, {
    id: run.id,
    status: "failed",
    queuePosition: null,
    completedAt: now,
  });
});

it("settles preparation records and releases context before publishing run finality", () => {
  const events = runStartFailureEvents({
    run: { ...run, status: "preparing" },
    now,
    attempt: { id: "attempt:start" } as OrchestrationV2ThreadProjection["attempts"][number],
    rootNode: { id: "node:start" } as OrchestrationV2ThreadProjection["nodes"][number],
    providerThread: undefined,
    error: undefined,
    items: [],
    releaseEvents: [
      {
        type: "run.updated",
        threadId: run.threadId,
        runId: run.id,
        occurredAt: now,
        payload: { ...run, queueHeld: false },
      },
    ],
  });
  assert.deepEqual(
    events.map((event) => event.type),
    ["run-attempt.updated", "node.updated", "run.updated", "run.updated"],
  );
  const terminal = events.findLast((event) => event.type === "run.updated");
  assert.deepInclude(terminal?.payload, { status: "failed" });
});

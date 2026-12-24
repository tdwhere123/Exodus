import { assert, describe, it } from "@effect/vitest";
import {
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { ExecutionProviderThread, ExecutionProviderTurn } from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";

import {
  attributePendingBackgroundTasks,
  upsertProviderTurn,
} from "../../../../src/execution/projection/apply/providerRunHelpers.ts";

const threadId = ThreadId.make("thread:provider-run-helpers");
const providerInstanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const createdAt = DateTime.makeUnsafe("2026-10-01T00:00:00.000Z");

describe("providerRunHelpers", () => {
  it("attributes pending background tasks to their originating run and preserves turn tokenUsage", () => {
    const firstRunId = RunId.make("run:first");
    const secondRunId = RunId.make("run:second");
    const baseThread: ExecutionProviderThread = {
      id: ProviderThreadId.make("provider-thread:1"),
      appThreadId: threadId,
      ownerNodeId: null,
      driver,
      providerInstanceId,
      providerSessionId: ProviderSessionId.make("session:1"),
      nativeThreadRef: null,
      nativeConversationHeadRef: null,
      status: "active",
      firstRunOrdinal: 1,
      lastRunOrdinal: 1,
      handoffIds: [],
      forkedFrom: null,
      pendingBackgroundTasks: [{ taskId: "bg-a", description: "A", kind: "background_task" }],
      createdAt,
      updatedAt: createdAt,
    };

    const first = attributePendingBackgroundTasks(baseThread, undefined, firstRunId);
    assert.equal(first.pendingBackgroundTasks?.[0]?.runId, firstRunId);

    const second = attributePendingBackgroundTasks(
      {
        ...baseThread,
        pendingBackgroundTasks: [
          { taskId: "bg-a", description: "A", kind: "background_task" },
          { taskId: "bg-b", description: "B", kind: "background_task" },
        ],
      },
      first,
      secondRunId,
    );
    assert.deepEqual(
      second.pendingBackgroundTasks?.map((task) => [task.taskId, task.runId]),
      [
        ["bg-a", firstRunId],
        ["bg-b", secondRunId],
      ],
    );

    const turnId = ProviderTurnId.make("turn:1");
    const initialTurn: ExecutionProviderTurn = {
      id: turnId,
      providerThreadId: baseThread.id,
      nodeId: NodeId.make("node:turn"),
      runAttemptId: RunAttemptId.make("attempt:1"),
      nativeTurnRef: null,
      ordinal: 1,
      status: "running",
      startedAt: createdAt,
      completedAt: null,
      tokenUsage: {
        usedTokens: 42,
        inputTokens: 30,
        outputTokens: 12,
        updatedAt: DateTime.formatIso(createdAt),
      },
    };
    const mergedTurns = upsertProviderTurn([initialTurn], {
      ...initialTurn,
      status: "completed",
      completedAt: DateTime.add(createdAt, { seconds: 5 }),
      tokenUsage: undefined,
    });
    assert.deepEqual(mergedTurns[0]?.tokenUsage, initialTurn.tokenUsage);
  });
});

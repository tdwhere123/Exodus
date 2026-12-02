import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  ContextTransferId,
  MessageId,
  ProviderInstanceId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2ContextTransfer } from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import {
  refuseMultipleMergeBackSources,
  selectedMergeBackTransfers,
} from "../../../../../src/execution/engine/commands/dispatch/messageMergeBack.ts";
import type { MessageDispatchCommand } from "../../../../../src/execution/engine/commands/dispatch/messageDispatchPlanning.ts";

const now = DateTime.makeUnsafe("2026-08-01T12:00:00.000Z");
const threadId = ThreadId.make("thread:queued-merge-back");
const firstFork = ThreadId.make("thread:fork-a");
const secondFork = ThreadId.make("thread:fork-b");
const instanceId = ProviderInstanceId.make("pi");

const command = {
  type: "message.dispatch",
  commandId: CommandId.make("cmd:queued-merge-back"),
  threadId,
  messageId: MessageId.make("msg:queued-merge-back"),
  text: "Next",
  attachments: [],
  dispatchMode: { type: "start_immediately" },
  createdBy: "user",
  creationSource: "web",
} as MessageDispatchCommand;

const transfer = (
  id: string,
  sourceThreadId: ThreadId,
  updatedAt: DateTime.Utc,
): OrchestrationV2ContextTransfer => ({
  id: ContextTransferId.make(id),
  type: "merge_back",
  sourceThreadId,
  targetThreadId: threadId,
  sourcePoint: { threadId: sourceThreadId },
  basePoint: null,
  sourceProviderInstanceId: instanceId,
  targetProviderInstanceId: null,
  targetRunId: null,
  status: "pending",
  resolution: null,
  createdBy: "user",
  error: null,
  createdAt: now,
  updatedAt,
  consumedAt: null,
});

describe("queued merge-back selection", () => {
  it("keeps the latest pending transfer and supersedes the rest from the same fork", () => {
    const older = transfer("transfer:older", firstFork, now);
    const newer = transfer("transfer:newer", firstFork, DateTime.add(now, { seconds: 5 }));
    const selected = selectedMergeBackTransfers([older, newer]);
    assert.equal(selected.pendingMergeBackTransfer?.id, newer.id);
    assert.deepEqual(
      selected.supersededMergeBackTransfers.map((candidate) => candidate.id),
      [older.id],
    );
  });

  it.effect("refuses pending merge-back from more than one fork", () =>
    Effect.gen(function* () {
      const first = transfer("transfer:a", firstFork, now);
      const second = transfer("transfer:b", secondFork, DateTime.add(now, { seconds: 1 }));
      const exit = yield* Effect.exit(refuseMultipleMergeBackSources(command, [first, second]));
      assert.isTrue(Exit.isFailure(exit));
      if (Exit.isFailure(exit) && exit.cause._tag === "Fail") {
        assert.include(String(exit.cause.error.cause), "multiple forks");
      }
    }),
  );
});

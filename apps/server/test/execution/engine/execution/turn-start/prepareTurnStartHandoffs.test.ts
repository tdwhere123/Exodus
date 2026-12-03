import { assert, describe, it } from "@effect/vitest";
import {
  ContextHandoffId,
  ContextTransferId,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2ContextHandoff } from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";

import { withRecoveryHandoff } from "../../../../../src/execution/engine/execution/turn-start/prepareTurnStartHandoffs.ts";

const now = DateTime.makeUnsafe("2026-08-01T12:00:00.000Z");
const threadId = ThreadId.make("thread:recovery-handoff-order");
const runId = RunId.make("run:current");
const earlierRunId = RunId.make("run:earlier");
const instanceId = ProviderInstanceId.make("pi");
const providerThreadId = ProviderThreadId.make("provider-thread:pi");

const handoff = (
  id: string,
  targetRunId: RunId,
): OrchestrationV2ContextHandoff => ({
  id: ContextHandoffId.make(id),
  transferId: ContextTransferId.make(`transfer:${id}`),
  threadId,
  targetRunId,
  fromProviderThreadIds: [providerThreadId],
  toProviderThreadId: providerThreadId,
  coveredRunOrdinals: { from: 1, to: 1 },
  strategy: "delta_since_target_last_seen",
  status: "ready",
  summaryMessageId: null,
  summaryText: id,
  createdByProviderInstanceId: instanceId,
  createdAt: now,
  updatedAt: now,
});

describe("recovery handoff order", () => {
  it("keeps this run's merge-back after the recovery summary", () => {
    const earlier = handoff("handoff:earlier", earlierRunId);
    const mergeBack = handoff("handoff:merge-back", runId);
    const recovery = {
      ...handoff("handoff:recovery", runId),
      strategy: "full_thread_summary" as const,
    };
    const ordered = withRecoveryHandoff([earlier, mergeBack], runId, recovery);
    assert.deepEqual(
      ordered.map((candidate) => candidate.id),
      [earlier.id, recovery.id, mergeBack.id],
    );
  });
});

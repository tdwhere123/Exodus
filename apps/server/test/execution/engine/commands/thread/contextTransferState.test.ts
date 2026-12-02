import { assert, describe, it } from "@effect/vitest";
import {
  CheckpointId,
  ContextHandoffId,
  ContextTransferId,
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ContextTransfer,
  OrchestrationV2ConversationMessage,
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";

import {
  appendContextHandoffId,
  contextSourcePointForRun,
  conversationProviderThread,
  dispatchProviderThread,
  forkTransferSupersededEvent,
  isHandoffSourceRun,
  lastDeliveredRunForProviderThread,
  latestContextTransfer,
  latestStableRun,
  pendingForkTransferForThread,
  mergeBackSourceThreadIds,
  pendingMergeBackTransfersForThread,
  providerThreadForRun,
  providerThreadPredatesBoundary,
  providerTurnForRun,
  ranSince,
  reportRunsRead,
  rootProviderThreadsForProvider,
  runForSourcePoint,
  sessionsReleasedByFreshContext,
  uniqueSessions,
} from "../../../../../src/execution/engine/commands/thread/contextTransferState.ts";

const threadId = ThreadId.make("thread:state-test");
const sourceThreadId = ThreadId.make("thread:state-source");
const instanceId = ProviderInstanceId.make("pi");
const driver = ProviderDriverKind.make("pi");
const now = DateTime.makeUnsafe("2026-08-01T12:00:00.000Z");

const baseThread = {
  id: threadId,
  providerInstanceId: instanceId,
  modelSelection: { instanceId, model: "gpt-5" },
  activeProviderThreadId: null,
} as unknown as OrchestrationV2AppThread;

function makeRun(
  id: string,
  ordinal: number,
  overrides: Partial<OrchestrationV2Run> = {},
): OrchestrationV2Run {
  return {
    id: RunId.make(id),
    threadId,
    ordinal,
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "gpt-5" },
    providerThreadId: null,
    userMessageId: MessageId.make(`msg:${id}`),
    rootNodeId: null,
    activeAttemptId: null,
    status: "completed",
    requestedAt: now,
    startedAt: now,
    completedAt: now,
    checkpointId: null,
    contextHandoffId: null,
    ...overrides,
  };
}

function makeProviderThread(
  id: string,
  overrides: Partial<OrchestrationV2ProviderThread> = {},
): OrchestrationV2ProviderThread {
  return {
    id: ProviderThreadId.make(id),
    driver,
    providerInstanceId: instanceId,
    providerSessionId: null,
    appThreadId: threadId,
    ownerNodeId: null,
    nativeThreadRef: { driver, nativeId: `native:${id}`, strength: "strong" },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: 1,
    lastRunOrdinal: 1,
    handoffIds: [],
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("commands/contextTransferState", () => {
  it("resolves stable runs, source points, and report run windows", () => {
    const checkpointId = CheckpointId.make("cp:2");
    const run1 = makeRun("run:1", 1, { checkpointId: CheckpointId.make("cp:1") });
    const run2 = makeRun("run:2", 2, { checkpointId });
    const run3 = makeRun("run:3", 3, { status: "running", checkpointId: null });
    const checkpoint = {
      id: checkpointId,
      runId: run2.id,
    } as OrchestrationV2ThreadProjection["checkpoints"][number];

    assert.equal(latestStableRun({ runs: [run1, run2, run3] })?.id, run2.id);
    assert.equal(
      runForSourcePoint({ runs: [run1, run2, run3], checkpoints: [] }, { type: "latest_stable" })
        ?.id,
      run2.id,
    );
    assert.equal(
      runForSourcePoint({ runs: [run1, run2], checkpoints: [] }, { type: "run", runId: run1.id })
        ?.id,
      run1.id,
    );
    assert.equal(
      runForSourcePoint(
        { runs: [run1, run2], checkpoints: [checkpoint] },
        { type: "checkpoint", checkpointId },
      )?.id,
      run2.id,
    );

    assert.isTrue(ranSince(run2, run1));
    assert.isFalse(ranSince(run1, run2));

    const monitorMsg = {
      id: MessageId.make("msg:mon"),
      runId: run2.id,
      notification: { source: { kind: "monitor" }, outcome: "updated", summary: "poll" },
    } as unknown as OrchestrationV2ConversationMessage;
    assert.isTrue(
      reportRunsRead(
        {
          thread: baseThread,
          runs: [run1, run2, run3],
          messages: [monitorMsg],
          subagents: [],
          providerThreads: [],
          runsFloor: run1,
        },
        run3,
        [run3],
      ),
    );
    assert.isFalse(
      reportRunsRead(
        {
          thread: baseThread,
          runs: [run2],
          messages: [],
          subagents: [],
          providerThreads: [],
          runsFloor: run2,
        },
        run2,
        [run1],
      ),
    );
  });

  it("extracts provider thread, provider turn, and canonical source point", () => {
    const pt = makeProviderThread("pt:1");
    const attemptId = RunAttemptId.make("attempt:1");
    const turnId = ProviderTurnId.make("turn:1");
    const turn: OrchestrationV2ProviderTurn = {
      id: turnId,
      providerThreadId: pt.id,
      nodeId: NodeId.make("node:1"),
      runAttemptId: attemptId,
      nativeTurnRef: { driver, nativeId: "native-turn:1", strength: "strong" },
      ordinal: 1,
      status: "completed",
      startedAt: now,
      completedAt: now,
    };
    const attempt = {
      id: attemptId,
      providerTurnId: turnId,
    } as OrchestrationV2RunAttempt;
    const checkpointId = CheckpointId.make("cp:pt");
    const run = makeRun("run:pt", 1, {
      providerThreadId: pt.id,
      activeAttemptId: attemptId,
      checkpointId,
    });

    assert.equal(providerThreadForRun({ providerThreads: [pt] }, run)?.id, pt.id);
    assert.equal(
      providerTurnForRun({ providerTurns: [turn], attempts: [attempt] }, run)?.id,
      turnId,
    );
    assert.equal(
      providerTurnForRun(
        {
          providerTurns: [{ ...turn, runAttemptId: null }],
          attempts: [attempt],
        },
        run,
      )?.id,
      turnId,
    );
    assert.deepEqual(
      contextSourcePointForRun(
        {
          thread: baseThread,
          providerThreads: [pt],
          providerTurns: [turn],
          attempts: [attempt],
        },
        run,
      ),
      {
        threadId,
        runId: run.id,
        checkpointId,
        ...(pt.nativeThreadRef ? { providerThreadRef: pt.nativeThreadRef } : {}),
        ...(turn.nativeTurnRef ? { providerTurnRef: turn.nativeTurnRef } : {}),
      },
    );
  });

  it("inspects pending fork/merge-back transfers, supersession, and legacy handoffs", () => {
    const forkTransfer: OrchestrationV2ContextTransfer = {
      id: ContextTransferId.make("transfer:fork"),
      type: "fork",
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
      updatedAt: now,
      consumedAt: null,
    };
    const mergeOlder: OrchestrationV2ContextTransfer = {
      ...forkTransfer,
      id: ContextTransferId.make("transfer:mb-1"),
      type: "merge_back",
      updatedAt: now,
    };
    const mergeNewer: OrchestrationV2ContextTransfer = {
      ...mergeOlder,
      id: ContextTransferId.make("transfer:mb-2"),
      updatedAt: DateTime.add(now, { seconds: 10 }),
    };

    assert.equal(
      pendingForkTransferForThread({ thread: baseThread, contextTransfers: [forkTransfer] })?.id,
      forkTransfer.id,
    );
    const superseded = forkTransferSupersededEvent(
      forkTransfer,
      RunId.make("run:new"),
      instanceId,
      now,
    );
    assert.equal(superseded.type, "context-transfer.updated");
    if ("status" in superseded.payload) {
      assert.equal(superseded.payload.status, "superseded");
    }

    const pendingMergeBacks = pendingMergeBackTransfersForThread({
      thread: baseThread,
      contextTransfers: [forkTransfer, mergeOlder, mergeNewer],
    });
    assert.equal(pendingMergeBacks.length, 2);
    assert.equal(latestContextTransfer(pendingMergeBacks)?.id, mergeNewer.id);
    assert.deepEqual([...mergeBackSourceThreadIds(pendingMergeBacks)], [sourceThreadId]);

    const reservedRun = makeRun("run:queued-mb", 4, { status: "queued" });
    const reservedTransfer: OrchestrationV2ContextTransfer = {
      ...mergeNewer,
      id: ContextTransferId.make("transfer:mb-reserved"),
      targetRunId: reservedRun.id,
    };
    assert.deepEqual(
      pendingMergeBackTransfersForThread({
        thread: baseThread,
        runs: [reservedRun],
        contextTransfers: [reservedTransfer],
      }).map((transfer) => transfer.id),
      [],
    );
    assert.equal(
      pendingMergeBackTransfersForThread({
        thread: baseThread,
        runs: [{ ...reservedRun, status: "cancelled" }],
        contextTransfers: [reservedTransfer],
      })[0]?.id,
      reservedTransfer.id,
    );

    const h1 = ContextHandoffId.make("handoff:1");
    assert.deepEqual(appendContextHandoffId([h1], h1), [h1]);
    assert.deepEqual(appendContextHandoffId([h1], null), [h1]);
  });

  it("selects provider threads across fresh boundaries, sessions, and handoff runs", () => {
    const ptOld = makeProviderThread("pt:old", { firstRunOrdinal: 1, lastRunOrdinal: 1 });
    const ptFresh = makeProviderThread("pt:fresh", {
      firstRunOrdinal: 2,
      lastRunOrdinal: 2,
      providerSessionId: ProviderSessionId.make("session:1"),
    });
    const ptScheduled = makeProviderThread("pt:sched", { firstRunOrdinal: 3, lastRunOrdinal: 3 });

    const freshRun = makeRun("run:2", 2, { freshContext: true });
    const scheduledRun = makeRun("run:3", 3, {
      freshContext: true,
      userMessageId: MessageId.make("msg:sched"),
    });
    const scheduledTurnItem = {
      id: TurnItemId.make("item:sched"),
      type: "user_message",
      messageId: scheduledRun.userMessageId,
      scheduledTaskId: "sched:1",
    } as unknown as OrchestrationV2TurnItem;

    const projection = {
      thread: { ...baseThread, activeProviderThreadId: ptScheduled.id },
      providerThreads: [ptOld, ptFresh, ptScheduled],
      runs: [makeRun("run:1", 1), freshRun, scheduledRun],
      turnItems: [scheduledTurnItem],
    };

    assert.isTrue(providerThreadPredatesBoundary(ptOld, 2));
    assert.isFalse(providerThreadPredatesBoundary(ptFresh, 2));
    assert.equal(conversationProviderThread(projection)?.id, ptFresh.id);
    assert.equal(
      dispatchProviderThread(
        projection,
        { notification: undefined, delegatedCompletion: undefined },
        false,
      )?.id,
      ptFresh.id,
    );
    assert.equal(
      dispatchProviderThread(
        projection,
        { notification: undefined, delegatedCompletion: undefined },
        true,
      )?.id,
      ptScheduled.id,
    );
    assert.deepEqual(
      rootProviderThreadsForProvider(projection, instanceId).map((item) => item.id),
      [ptScheduled.id, ptFresh.id],
    );

    const session = {
      id: ProviderSessionId.make("session:1"),
      status: "ready",
      capabilities: { sessions: { supportsMultipleProviderThreadsPerSession: false } },
    } as unknown as OrchestrationV2ProviderSession;
    assert.equal(
      sessionsReleasedByFreshContext({ providerSessions: [session] }, ptFresh).length,
      1,
    );
    assert.equal(uniqueSessions([session, session]).length, 1);

    const cancelledBeforeStart = makeRun("run:cancel-q", 4, {
      status: "cancelled",
      startedAt: null,
    });
    const deliveredRun = makeRun("run:delivered", 5, {
      status: "completed",
      providerThreadId: ptFresh.id,
    });
    assert.isFalse(isHandoffSourceRun(cancelledBeforeStart));
    assert.isTrue(isHandoffSourceRun(deliveredRun));
    assert.equal(
      lastDeliveredRunForProviderThread(
        { runs: [cancelledBeforeStart, deliveredRun], providerTurns: [] },
        ptFresh.id,
      )?.id,
      deliveredRun.id,
    );
  });
});

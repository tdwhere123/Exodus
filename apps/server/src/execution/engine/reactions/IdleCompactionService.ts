import {
  resolveIdleCompaction,
  resolveProjectProviderInstanceEnabled,
} from "@exodus/contracts/host";
import type { ProviderThreadId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type { ExecutionSnapshotId, OrchestrationV2Run } from "@exodus/contracts/execution";
import type { MaintenanceCompactionOutcome } from "@exodus/provider-core/server/ProviderAdapter";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { readExecutionSnapshot } from "../../binding/executionSnapshots.ts";

import { awaitStartupRecovery } from "../../recovery/startupBarriers.ts";
import { forkParked } from "../../../platform/lifecycle/serverActivation.ts";
import * as ServerSettings from "../../../host/settings/serverSettings.ts";
import * as ThreadCommandExecutor from "../commit/ThreadCommandExecutor.ts";
import * as Orchestrator from "../commands/router/Orchestrator.ts";
import {
  expiredIdleCompactionCandidate,
  isSameIdleCompactionBinding,
  idleCompactionNowMs,
  idleCompactionWindow,
  type IdleCompactionClockSample,
} from "../policy/IdleCompaction.ts";
import * as ProjectionStore from "../projection/ProjectionStore.ts";
import * as ProviderSessionManager from "../sessions/ProviderSessionManager.ts";

export interface IdleCompactionRecord extends Omit<
  Extract<MaintenanceCompactionOutcome, { status: "completed" }>,
  "status" | "coveredUserEntryIds"
> {
  readonly threadId: ThreadId;
  readonly settledRunId: RunId;
  readonly providerThreadId: ProviderThreadId;
  readonly coveredRunOrdinalFrom: number | null;
  readonly coveredRunOrdinalTo: number | null;
}

export class IdleCompactionSink extends Context.Service<
  IdleCompactionSink,
  {
    readonly persistCompleted: (record: IdleCompactionRecord) => Effect.Effect<void>;
  }
>()("@exodus/server/execution/engine/reactions/IdleCompactionService/IdleCompactionSink") {}

// Untraced: inner Clock/DateTime read inside readCandidate, not its own boundary.
const sampleIdleCompactionClock = Effect.fnUntraced(function* () {
  return {
    wallMs: DateTime.toEpochMillis(yield* DateTime.now),
    monotonicMs: Number((yield* Clock.monotonicTimeNanos) / 1_000_000n),
  } satisfies IdleCompactionClockSample;
});

const waitForCompaction = Effect.fn("IdleCompactionService.waitForCompaction")(function* <E, R>(
  markPending: ((pending: boolean) => Effect.Effect<void>) | undefined,
  initialDelay: number,
  attempt: Effect.Effect<number | undefined, E, R>,
) {
  yield* Effect.acquireUseRelease(
    markPending?.(true) ?? Effect.void,
    () =>
      Effect.gen(function* () {
        let delay: number | undefined = initialDelay;
        do {
          if (delay > 0) yield* Effect.sleep(Duration.millis(delay));
          delay = yield* attempt;
        } while (delay !== undefined);
      }),
    () => markPending?.(false) ?? Effect.void,
  );
});

const readCompactionRecord = Effect.fn("IdleCompactionService.readCompactionRecord")(function* (
  projections: ProjectionStore.ProjectionStoreV2["Service"],
  threadId: ThreadId,
  settledRunId: RunId,
  providerThreadId: ProviderThreadId,
  outcome: Extract<MaintenanceCompactionOutcome, { status: "completed" }>,
) {
  const history = yield* projections.getThreadRecords(threadId, ["runs", "providerTurns"], {
    providerTurnThreadIds: [providerThreadId],
  });
  const { status: _status, coveredUserEntryIds, ...summary } = outcome;
  const coveredEntries = new Set(coveredUserEntryIds);
  const coveredNodes = new Set(
    history.providerTurns.flatMap((turn) =>
      turn.nativeTurnRef?.strength === "strong" &&
      turn.nativeTurnRef.nativeId !== null &&
      coveredEntries.has(turn.nativeTurnRef.nativeId)
        ? [turn.nodeId]
        : [],
    ),
  );
  const coveredRuns = history.runs
    .filter((run) => run.rootNodeId !== null && coveredNodes.has(run.rootNodeId))
    .toSorted((left, right) => left.ordinal - right.ordinal);
  return {
    ...summary,
    threadId,
    settledRunId,
    providerThreadId,
    coveredRunOrdinalFrom: coveredRuns.at(0)?.ordinal ?? null,
    coveredRunOrdinalTo: coveredRuns.at(-1)?.ordinal ?? null,
  } satisfies IdleCompactionRecord;
});

const readCandidate = Effect.fn("IdleCompactionService.readCandidate")(function* (
  settings: ServerSettings.ServerSettingsService["Service"],
  projections: ProjectionStore.ProjectionStoreV2["Service"],
  threadId: ThreadId,
  runId: RunId,
  origin?: IdleCompactionClockSample,
) {
  const current = yield* settings.getSettings;
  const thread = yield* projections.getThread(threadId);
  if (
    resolveIdleCompaction(current, thread.providerInstanceId) !== "beforeCacheExpires" ||
    !resolveProjectProviderInstanceEnabled(current, thread.projectId, thread.providerInstanceId) ||
    thread.activeProviderThreadId === null
  )
    return undefined;

  const records = yield* projections.getThreadRecords(
    threadId,
    [
      "runs",
      "messages",
      "providerThreads",
      "providerTurns",
      "runtimeRequests",
      "turnItems",
      "contextTransfers",
    ],
    {
      messageRunIds: [runId],
      providerThreadIds: [thread.activeProviderThreadId],
      providerTurnThreadIds: [thread.activeProviderThreadId],
      latestProviderTurnUsageOnly: true,
      runStatuses: ["queued", "preparing", "starting", "running", "waiting", "rolled_back"],
      includeLatestExecutedRun: true,
      turnItemStatuses: ["pending", "running", "waiting"],
      runtimeRequestStatuses: ["pending"],
      contextTransferStatuses: ["pending"],
    },
  );
  const sample = yield* sampleIdleCompactionClock();
  const nowMs = idleCompactionNowMs(sample, origin);
  const window = idleCompactionWindow(records, nowMs);
  const providerThread = records.providerThreads.find(
    (candidate) => candidate.id === records.thread.activeProviderThreadId,
  );
  if (window?.runId !== runId || providerThread === undefined) return undefined;
  return { providerThread, window, nowMs, sample };
});

// Called under the native thread lock after receipt reconciliation, before the new native
// run is committed. Main has already recorded the accepted send in its durable outbox.
export const makeCompactOnReturn = (
  settings: ServerSettings.ServerSettingsService["Service"],
  projections: ProjectionStore.ProjectionStoreV2["Service"],
  sessions: ProviderSessionManager.ProviderSessionManagerV2["Service"],
  persistCompleted?: (record: IdleCompactionRecord) => Effect.Effect<void>,
) =>
  Effect.fn("IdleCompactionService.compactOnReturn")(
    function* (snapshotId: ExecutionSnapshotId, incoming: OrchestrationV2Run) {
      const compact = sessions.compactIdleThread;
      if (
        compact === undefined ||
        incoming.providerThreadId === null ||
        incoming.freshContext === true ||
        incoming.contextHandoffId !== null ||
        incoming.queueHeld === true ||
        incoming.status !== "starting"
      )
        return;
      const threadId = incoming.threadId;
      const settingsNow = yield* settings.getSettings;
      if (resolveIdleCompaction(settingsNow, incoming.providerInstanceId) !== "onReturn") return;
      const thread = yield* projections.getThread(threadId);
      const nativeId = thread.activeProviderThreadId;
      if (
        nativeId === null ||
        nativeId !== incoming.providerThreadId ||
        !resolveProjectProviderInstanceEnabled(
          settingsNow,
          thread.projectId,
          incoming.providerInstanceId,
        )
      )
        return;

      const records = yield* projections.getThreadRecords(
        threadId,
        [
          "runs",
          "providerThreads",
          "providerTurns",
          "runtimeRequests",
          "turnItems",
          "contextTransfers",
        ],
        {
          providerThreadIds: [nativeId],
          providerTurnThreadIds: [nativeId],
          latestProviderTurnUsageOnly: true,
          runStatuses: ["queued", "preparing", "starting", "running", "waiting", "rolled_back"],
          includeLatestExecutedRun: true,
          turnItemStatuses: ["pending", "running", "waiting"],
          runtimeRequestStatuses: ["pending"],
          contextTransferStatuses: ["pending"],
        },
      );
      const prior = records.runs.find((run) => run.ordinal === incoming.ordinal - 1);
      if (prior?.status !== "completed") return;
      const { messages } = yield* projections.getThreadRecords(threadId, ["messages"], {
        messageRunIds: [prior.id],
      });
      const origin = yield* sampleIdleCompactionClock();
      const target = expiredIdleCompactionCandidate({ ...records, messages }, origin.wallMs);
      const providerThread = records.providerThreads.find((entry) => entry.id === nativeId);
      if (target?.runId !== prior.id || providerThread?.nativeThreadRef == null) return;

      const oldSnapshot = yield* readExecutionSnapshot({ runId: prior.id });
      const newSnapshot = yield* readExecutionSnapshot({ snapshotId });
      if (
        oldSnapshot === undefined ||
        newSnapshot === undefined ||
        newSnapshot.conversationId === null ||
        !isSameIdleCompactionBinding(oldSnapshot, newSnapshot)
      )
        return;
      const sql = yield* SqlClient.SqlClient;
      const [currentMain] = yield* sql`
      SELECT 1
      FROM exodus_current_bindings AS cb
      JOIN exodus_execution_bindings AS b ON b.binding_id = cb.binding_id
      WHERE cb.binding_kind = 'bot_main' AND cb.conversation_id = ${newSnapshot.conversationId}
        AND b.kind = 'bot_main' AND b.status = 'valid' AND b.thread_id = ${threadId}
        AND b.binding_id = ${newSnapshot.bindingId} AND b.generation = ${newSnapshot.bindingGeneration}
    `;
      if (currentMain === undefined) return;
      const outcome = yield* compact({
        providerThread,
        settledRunId: prior.id,
        startDeadlineMs: origin.wallMs + 4_000,
        readNowMs: sampleIdleCompactionClock().pipe(
          Effect.map((sample) => idleCompactionNowMs(sample, origin)),
        ),
      });
      if (outcome.status === "completed" && persistCompleted !== undefined) {
        yield* persistCompleted(
          yield* readCompactionRecord(projections, threadId, prior.id, nativeId, outcome),
        );
      }
    },
    (effect, _snapshotId, incoming) =>
      effect.pipe(
        Effect.timeoutOption("5 seconds"),
        Effect.asVoid,
        Effect.catch((cause) =>
          Effect.logWarning("Pi return compaction skipped", { threadId: incoming.threadId, cause }),
        ),
      ),
  );

const makeCompactWhenDue = (
  settings: ServerSettings.ServerSettingsService["Service"],
  projections: ProjectionStore.ProjectionStoreV2["Service"],
  threadCommands: ThreadCommandExecutor.ThreadCommandExecutor["Service"],
  sessions: ProviderSessionManager.ProviderSessionManagerV2["Service"],
  persistCompleted: ((record: IdleCompactionRecord) => Effect.Effect<void>) | undefined,
) =>
  Effect.fn("IdleCompactionService.compactWhenDue")(
    function* (threadId: ThreadId, runId: RunId) {
      const candidate = yield* readCandidate(settings, projections, threadId, runId);
      if (candidate === undefined) return;
      const origin = candidate.sample;
      const attempt = threadCommands.withLock(
        threadId,
        Effect.gen(function* () {
          const current = yield* readCandidate(settings, projections, threadId, runId, origin);
          if (current === undefined) return;
          if (current.nowMs < current.window.startMs) return current.window.startMs - current.nowMs;
          const { providerThread, window } = current;
          const outcome = yield* (
            sessions.compactIdleThread?.({
              providerThread,
              settledRunId: runId,
              startDeadlineMs: window.endMs,
              readNowMs: sampleIdleCompactionClock().pipe(
                Effect.map((sample) => idleCompactionNowMs(sample, origin)),
              ),
            }) ?? Effect.undefined
          );
          if (outcome?.status !== "completed") {
            if (outcome?.status === "unknown" || outcome?.status === "failed") {
              yield* Effect.logWarning("Pi idle compaction could not be confirmed", {
                threadId,
                runId,
                status: outcome.status,
                reason: outcome.reason,
              });
            }
            return;
          }
          if (persistCompleted === undefined) return;
          yield* persistCompleted(
            yield* readCompactionRecord(projections, threadId, runId, providerThread.id, outcome),
          );
        }),
      );
      const { providerSessionId } = candidate.providerThread;
      const mark = sessions.setCompactionState;
      yield* waitForCompaction(
        providerSessionId === null || mark === undefined
          ? undefined
          : (compactionPending) => mark({ providerSessionId, compactionPending }),
        candidate.window.startMs - candidate.nowMs,
        attempt,
      );
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catch((cause) => Effect.logWarning("idle compaction skipped", { threadId, cause })),
      ),
  );

export const makeWithSink = Effect.fn("IdleCompactionService.make")(function* (
  onCompleted?: (record: IdleCompactionRecord) => Effect.Effect<void>,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const ambientSink = Option.getOrUndefined(yield* Effect.serviceOption(IdleCompactionSink));
  const persistCompleted =
    onCompleted ?? (ambientSink === undefined ? undefined : ambientSink.persistCompleted);
  const compactWhenDue = makeCompactWhenDue(
    settings,
    projections,
    threadCommands,
    sessions,
    persistCompleted,
  );
  return {
    start: () => startIdleCompactionWorker(orchestrator.streamDomainEvents, compactWhenDue),
    compactWhenDue,
  };
});

const startIdleCompactionWorker = Effect.fn("IdleCompactionService.start")(function* (
  events: Orchestrator.OrchestratorV2["Service"]["streamDomainEvents"],
  compact: (threadId: ThreadId, runId: RunId) => Effect.Effect<void>,
) {
  const timers = yield* FiberMap.make<RunId>();
  yield* forkParked(
    Effect.andThen(
      awaitStartupRecovery,
      Stream.runForEach(events, (event) =>
        event.type === "run.updated" && event.payload.status === "completed"
          ? FiberMap.run(timers, event.payload.id, compact(event.threadId, event.payload.id), {
              onlyIfMissing: true,
            })
          : Effect.void,
      ),
    ),
  );
});

export const make = makeWithSink();

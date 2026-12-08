import {
  resolveIdleCompaction,
  resolveProjectProviderInstanceEnabled,
} from "@exodus/contracts/host";
import type { RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { awaitStartupRecovery } from "../../recovery/startupBarriers.ts";
import { forkParked } from "../../../platform/lifecycle/serverActivation.ts";
import * as ServerSettings from "../../../host/settings/serverSettings.ts";
import * as ThreadCommandExecutor from "../commit/ThreadCommandExecutor.ts";
import * as Orchestrator from "../commands/router/Orchestrator.ts";
import {
  idleCompactionNowMs,
  idleCompactionWindow,
  type IdleCompactionClockSample,
} from "../policy/IdleCompaction.ts";
import * as ProjectionStore from "../projection/ProjectionStore.ts";
import {
  IdleCompactionSink,
  readCompactionRecord,
  sampleIdleCompactionClock,
  type IdleCompactionRecord,
} from "../sessions/IdleCompactionMaintenance.ts";
import * as ProviderSessionManager from "../sessions/ProviderSessionManager.ts";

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

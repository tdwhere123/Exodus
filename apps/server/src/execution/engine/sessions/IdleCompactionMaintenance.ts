import {
  resolveIdleCompaction,
  resolveProjectProviderInstanceEnabled,
} from "@exodus/contracts/host";
import type { ProviderThreadId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type { ExecutionSnapshotId, OrchestrationV2Run } from "@exodus/contracts/execution";
import type { MaintenanceCompactionOutcome } from "@exodus/provider-core/server/maintenanceCompaction";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import type * as ServerSettings from "../../../host/settings/serverSettings.ts";
import { readExecutionSnapshot } from "../../binding/executionSnapshots.ts";
import {
  expiredIdleCompactionCandidate,
  isSameIdleCompactionBinding,
  idleCompactionNowMs,
  type IdleCompactionClockSample,
} from "../policy/IdleCompaction.ts";
import type * as ProjectionStore from "../projection/ProjectionStore.ts";
import type * as ProviderSessionManager from "./ProviderSessionManager.ts";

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
>()("@exodus/server/execution/engine/sessions/IdleCompactionMaintenance/IdleCompactionSink") {}

// Untraced: inner Clock/DateTime read inside readCandidate, not its own boundary.
export const sampleIdleCompactionClock = Effect.fnUntraced(function* () {
  return {
    wallMs: DateTime.toEpochMillis(yield* DateTime.now),
    monotonicMs: Number((yield* Clock.monotonicTimeNanos) / 1_000_000n),
  } satisfies IdleCompactionClockSample;
});

export const readCompactionRecord = Effect.fn("IdleCompactionService.readCompactionRecord")(
  function* (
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
  },
);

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

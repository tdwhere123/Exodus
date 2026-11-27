import type { ObservationCursor } from "@exodus/contracts/exodus";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import {
  planScheduledOccurrences,
  scheduledOccurrenceCoverage,
} from "../../host/perception/scheduleClockPrimitives.ts";
import * as DueHint from "../../scheduling/DueHint.ts";
import * as Scheduler from "../../scheduling/Scheduler.ts";
import {
  advanceScheduledSubscriptionInTx,
  listDueSubscriptionsInTx,
  nextBotlessScheduleDueAt,
  readCursorInTx,
  recordObservationFactInTx,
} from "./observationStore.ts";
import { queueObservationExecutionInTx } from "./observationExecution.ts";

const PAGE_SIZE = 64;
const DEFAULT_CATCHUP_LIMIT = 64;
const localNow = DateTime.withCurrentZoneLocal(DateTime.nowInCurrentZone);
const iso = (time: DateTime.DateTime) => DateTime.formatIso(DateTime.toUtc(time));
type DueSubscription = Effect.Success<ReturnType<typeof listDueSubscriptionsInTx>>[number];

const settleDueSubscription = Effect.fn("ScheduledObservation.settleDueSubscription")(function* (
  sub: DueSubscription,
  now: DateTime.Zoned,
  policy: "full_catchup" | "latest_snapshot",
  limit: number,
  startupAt: string | undefined,
) {
  const sql = yield* SqlClient.SqlClient;
  if (sub.schedule === null || sub.schedule.type === "webhook") {
    return yield* Effect.die("Timed observation requires a timed schedule");
  }
  const first = DateTime.makeZonedUnsafe(sub.nextDueAt, { timeZone: now.zone });
  const plan = planScheduledOccurrences(sub.schedule, first, now, policy, limit);
  const receivedAt = iso(now);
  yield* sql.withTransaction(
    Effect.gen(function* () {
      let cursor = yield* readCursorInTx(sub.subscriptionId);
      for (const dueAt of plan.due) {
        const occurredAt = iso(dueAt);
        const gapReason = plan.gapReason ?? cursor?.gapReason ?? null;
        const coverageMode: ObservationCursor["coverageMode"] =
          gapReason !== null
            ? "history_gap"
            : cursor?.coverageMode === "latest_snapshot"
              ? "latest_snapshot"
              : plan.coverageMode;
        const result = yield* recordObservationFactInTx({
          subscriptionId: sub.subscriptionId,
          expectedSubscriptionVersion: sub.version,
          dedupeKey: occurredAt,
          occurredAt,
          receivedAt,
          relayReceivedAt: null,
          summaryTitle: "Scheduled observation due",
          payload: { scheduledDueAt: occurredAt },
          createdAt: receivedAt,
          cursor: {
            expectedVersion: cursor?.version ?? null,
            ...scheduledOccurrenceCoverage(plan, occurredAt),
            coverageMode,
            coveredFromAt:
              plan.gapReason !== null || coverageMode === "latest_snapshot"
                ? occurredAt
                : (cursor?.coveredFromAt ?? occurredAt),
            gapReason,
            lastSyncAt: receivedAt,
          },
          notificationView: true,
        });
        if (result.kind === "recorded") {
          cursor = result.cursor;
          yield* queueObservationExecutionInTx(
            result.event,
            "schedule",
            startupAt !== undefined && occurredAt < startupAt ? `offline:${startupAt}` : undefined,
          );
        }
      }
      yield* advanceScheduledSubscriptionInTx(
        sub,
        plan.next === null ? null : iso(plan.next),
        receivedAt,
      );
    }),
  );
});

export function makeScheduledObservation(options?: {
  readonly catchup?: "full_catchup" | "latest_snapshot";
  readonly maxCatchupOccurrences?: number;
  readonly startupAt?: string;
}) {
  const dueHint = DueHint.make();
  const policy = options?.catchup ?? "full_catchup";
  const limit = Math.max(
    1,
    Math.min(256, Math.trunc(options?.maxCatchupOccurrences ?? DEFAULT_CATCHUP_LIMIT) || 1),
  );
  const runDueWork = Effect.fn("ScheduledObservation.runDueWork")(function* () {
    const now = yield* localNow;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* dueHint.isIdle(nowMs)) return;
    const version = yield* dueHint.version;
    const until = iso(now);
    let after: DueSubscription | undefined;
    while (true) {
      const page = yield* listDueSubscriptionsInTx(until, {
        limit: PAGE_SIZE,
        botlessScheduleOnly: true,
        ...(after === undefined ? {} : { after }),
      });
      yield* Effect.forEach(
        page,
        (sub) =>
          settleDueSubscription(sub, now, policy, limit, options?.startupAt).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Scheduled observation failed", {
                subscriptionId: sub.subscriptionId,
                cause,
              }),
            ),
          ),
        { discard: true },
      );
      if (page.length < PAGE_SIZE) break;
      after = page.at(-1);
    }
    const next = yield* nextBotlessScheduleDueAt();
    const dueAt =
      next === null
        ? Option.some(Infinity)
        : DateTime.make(next).pipe(Option.map(DateTime.toEpochMillis));
    if (Option.isSome(dueAt) && dueAt.value > nowMs) {
      yield* dueHint.record(version, dueAt.value, nowMs);
    }
  });

  const register = Effect.flatMap(Scheduler.Scheduler, (scheduler) =>
    scheduler.register("scheduled-observation", runDueWork()),
  );
  return { runDueWork, register, invalidate: dueHint.invalidate };
}

import { BUILTIN_OBSERVATION_SOURCE_KINDS } from "@exodus/observation-core/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { planScheduledOccurrences } from "../../host/perception/scheduleClockPrimitives.ts";
import * as DueHint from "../../platform/clock/DueHint.ts";
import * as Scheduler from "../../platform/clock/Scheduler.ts";
import { drainAutomationFeed } from "./automationFeedConsumer.ts";
import { recordObservationThroughSinkInTx } from "../../observation/fact-sink/observationCommit.ts";
import { ScheduleDueHint } from "../../observation/subscription/ScheduleDueHint.ts";
import {
  advanceScheduledSubscriptionInTx,
  listDueSubscriptionsInTx,
  nextBotlessScheduleDueAt,
  readCursorInTx,
} from "../../observation/truth/observationStore.ts";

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
      for (const dueAt of plan.due) {
        const occurredAt = iso(dueAt);
        const cursor = yield* readCursorInTx(sub.subscriptionId);
        yield* recordObservationThroughSinkInTx({
          subscription: sub,
          sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.schedule,
          fact: {
            dedupeKey: occurredAt,
            occurredAt,
            receivedAt,
            summary: "Scheduled observation due",
            payload: { scheduledDueAt: occurredAt },
          },
          now: receivedAt,
          cursorValue: occurredAt,
          coverage: {
            coverageMode: policy,
            coveredFromAt:
              plan.gapReason !== null || cursor?.gapReason != null || policy === "latest_snapshot"
                ? occurredAt
                : (cursor?.coveredFromAt ?? occurredAt),
            coveredThroughAt: occurredAt,
            historyGap:
              plan.gapReason === null
                ? null
                : {
                    reason: plan.gapReason,
                    gapFromAt: iso(first),
                    gapThroughAt: null,
                    detectedAt: receivedAt,
                  },
          },
          timing: {
            group: "schedule",
            offlineBatch:
              startupAt !== undefined && occurredAt < startupAt
                ? `offline:${startupAt}`
                : undefined,
          },
          notificationView: true,
        });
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
  const localDueHint = DueHint.make();
  const readDueHint = Effect.map(ScheduleDueHint, (shared) => shared ?? localDueHint);
  const policy = options?.catchup ?? "full_catchup";
  const limit = Math.max(
    1,
    Math.min(256, Math.trunc(options?.maxCatchupOccurrences ?? DEFAULT_CATCHUP_LIMIT) || 1),
  );
  const runDueWork = Effect.fn("ScheduledObservation.runDueWork")(function* () {
    const dueHint = yield* readDueHint;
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
    const sql = yield* SqlClient.SqlClient;
    yield* sql.afterCommit(
      drainAutomationFeed().pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Automation feed consumption failed", { cause }),
        ),
      ),
    );
    const next = yield* nextBotlessScheduleDueAt();
    const dueAt =
      next === null
        ? Option.some(Infinity)
        : DateTime.make(next).pipe(Option.map(DateTime.toEpochMillis));
    const checkedAt = DateTime.toEpochMillis(yield* DateTime.now);
    const nextDueAt = Option.getOrElse(dueAt, () => checkedAt + 5_000);
    yield* dueHint.record(
      version,
      nextDueAt <= checkedAt ? checkedAt + 5_000 : nextDueAt,
      checkedAt,
    );
  });

  const register = Effect.gen(function* () {
    const scheduler = yield* Scheduler.Scheduler;
    const shared = yield* ScheduleDueHint;
    if (shared === undefined) DueHint.track(localDueHint);
    yield* Effect.addFinalizer(() => Effect.sync(() => DueHint.drop(localDueHint)));
    yield* scheduler.register("scheduled-observation", runDueWork());
  });
  return {
    runDueWork,
    register,
    invalidate: Effect.flatMap(readDueHint, (hint) => hint.invalidate),
  };
}

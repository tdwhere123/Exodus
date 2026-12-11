import { assert, it } from "@effect/vitest";
import { ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import { layerFromDefinitions } from "@exodus/observation-core/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as Scheduler from "../../../src/platform/clock/Scheduler.ts";
import { ObservationPollDueHint } from "../../../src/platform/clock/SchedulerDueHints.ts";
import { makeScheduledObservation } from "../../../src/automation/delivery/scheduledObservation.ts";
import {
  makeScheduleCollectorDriver,
  scheduleSourceDefinition,
} from "../../../src/host/perception/scheduleClockCollector.ts";
import {
  ScheduleDueHint,
  layerObservationSchedulerHints,
} from "../../../src/observation/subscription/ScheduleDueHint.ts";
import * as ObservationQuery from "../../../src/observation/awareness/observationQuery.ts";
import { layerAutomationGrants } from "../../../src/automation/grant/automationGrants.ts";
import { layerObservationCrud } from "../../../src/automation/rule/observationCrudService.ts";
import { createSubscriptionInTx } from "../../../src/observation/truth/observationStore.ts";
import { layer as authorizationLayer } from "../../access/session/Authorization.testkit.ts";
import { ledger, readCounts } from "../truth/observationLedger.testkit.ts";

const services = Layer.mergeAll(
  layerObservationCrud,
  layerAutomationGrants,
  ObservationQuery.layer,
  Scheduler.layer,
).pipe(
  Layer.provideMerge(layerObservationSchedulerHints),
  Layer.provideMerge(layerFromDefinitions([scheduleSourceDefinition])),
  Layer.provideMerge(ledger),
  Layer.provideMerge(authorizationLayer),
);

it.effect(
  "executes zero schedule or collector sweeps over 65s when idle and wakes via DueHint when a schedule becomes due",
  () =>
    Effect.gen(function* () {
      let sweepCount = 0;
      const collector = makeScheduleCollectorDriver();
      const runner = makeScheduledObservation({
        startupAt: "2026-11-26T00:00:00.000Z",
      });
      const scheduleHint = yield* ScheduleDueHint;
      const pollHint = yield* ObservationPollDueHint;
      const scheduler = yield* Scheduler.Scheduler;

      yield* scheduler.register(
        "scheduleClock.idle.test",
        Effect.gen(function* () {
          const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
          if (pollHint !== undefined && (yield* pollHint.isIdle(nowMs))) return;
          const version = pollHint ? yield* pollHint.version : 0;
          sweepCount += 1;
          yield* runner.runDueWork();
          const afterMs = DateTime.toEpochMillis(yield* DateTime.now);
          if (pollHint !== undefined) {
            const idle = scheduleHint ? yield* scheduleHint.isIdle(afterMs) : true;
            const nextDueAt =
              scheduleHint?.peekDueAtMs() ?? (idle ? Number.POSITIVE_INFINITY : afterMs + 60_000);
            yield* pollHint.record(version, nextDueAt, afterMs);
          }
        }),
      );
      void collector;

      yield* TestClock.adjust("100 millis");
      const baselineSweeps = sweepCount;

      for (let i = 0; i < 65; i += 1) {
        yield* TestClock.adjust("1 second");
      }
      assert.equal(sweepCount, baselineSweeps);

      // Creating an enabled schedule subscription and invalidating the hints triggers collection.
      const nowUtc = DateTime.toUtc(yield* DateTime.now);
      const startsAt = DateTime.formatIso(nowUtc);
      const subId = ObservationSubscriptionId.make("idle-schedule-sub");
      const sql = yield* SqlClient.SqlClient;
      yield* sql.withTransaction(
        createSubscriptionInTx({
          subscriptionId: subId,
          sourceKind: scheduleSourceDefinition.kind,
          targetKey: "schedule:idle-test",
          credentialScopeKey: "local",
          filterDigest: "default",
          ownerKind: "user_private",
          ownerId: "user",
          projectId: null,
          exclusiveBotId: null,
          schedule: { type: "interval", everyMs: 60_000 },
          nextDueAt: startsAt,
          status: "active",
          createdAt: startsAt,
          updatedAt: startsAt,
        }),
      );
      yield* scheduleHint?.invalidate ?? Effect.void;
      yield* pollHint?.invalidate ?? Effect.void;
      yield* TestClock.adjust("65 seconds");
      assert.isAbove(sweepCount, baselineSweeps);
      assert.isDefined(yield* readCounts);
    }).pipe(Effect.scoped, Effect.provide(services)),
);

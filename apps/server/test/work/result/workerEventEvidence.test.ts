import { expect, it } from "@effect/vitest";
import { EntityVersion } from "@exodus/contracts/protocol/identity";
import type { NormalizedObservationFactInput } from "@exodus/observation-core/collector";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import { BUILTIN_OBSERVATION_SOURCE_KINDS } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { isCurrentEventTargetInTx } from "../../../src/work/result/workerEventEvidence.ts";
import {
  batch,
  later,
  memoryLedger,
  observedAt,
  seedSubscription,
  subscriptionId,
} from "../../observation/truth/observationLedger.testkit.ts";

it.effect(
  "compares the entity state across replacement baselines and checks later facts only for that entity",
  () =>
    Effect.gen(function* () {
      const sourceKind = BUILTIN_OBSERVATION_SOURCE_KINDS.issue;
      yield* seedSubscription(subscriptionId, sourceKind);
      const sink = yield* ObservationFactSink;
      const sql = yield* SqlClient.SqlClient;
      const entityKey = "issue:12";
      const commit = (
        version: number,
        closed: boolean,
        facts: ReadonlyArray<NormalizedObservationFactInput>,
      ) =>
        sink.commit(
          {
            ...batch([], version, { subscriptionId, sourceKind }),
            facts,
            baselineSnapshot: {
              baselineId: "issues-" + version,
              capturedAt: later,
              replacesPriorBaseline: true,
              entities: [{ entityKey, observedAt: later, state: { closed, number: 12 } }],
            },
          },
          version === 1 ? null : EntityVersion.make(version - 1),
        );
      const observed = {
        dedupeKey: "opened",
        entityKey,
        occurredAt: observedAt,
        summary: "Issue opened",
        payload: { number: 12 },
      };
      yield* commit(1, false, [{ ...observed, stateSnapshot: { number: 12, closed: false } }]);
      const current = Effect.fn("EventEvidenceTest.current")(function* (key: string) {
        const [event] = yield* sql<{
          id: string;
        }>`SELECT event_id AS id FROM exodus_observation_events WHERE dedupe_key=${key}`;
        return yield* isCurrentEventTargetInTx(event!.id);
      });
      expect(yield* current("opened")).toBe(true);
      yield* commit(2, false, [{ ...observed, entityKey: "issue:18", dedupeKey: "other" }]);
      expect(yield* current("opened")).toBe(true);
      expect(yield* current("other")).toBe(true);
      yield* commit(3, true, []);
      expect(yield* current("opened")).toBe(false);
      yield* commit(4, false, [{ ...observed, dedupeKey: "reopened" }]);
      expect(yield* current("opened")).toBe(false);
      expect(yield* current("reopened")).toBe(true);
    }).pipe(Effect.provide(memoryLedger)),
);

import { expect, it } from "@effect/vitest";
import { ExecutionSnapshotId } from "@exodus/contracts/execution";
import { ProviderInstanceId, Revision, RunId, SourceId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  persistHandoffIntentInTx,
  readHandoffConstituentsById,
  readHandoffIntents,
} from "../../../src/conversation/handoff/handoffEvidence.ts";
import {
  grantProject,
  mainCaller,
  seedMainBot,
} from "../../access/session/Authorization.testkit.ts";
import { layer } from "../../testkit/persona/personaRuntime.testkit.ts";
import { seedExecutionRun } from "../../testkit/access/executionHttpTestkit.ts";

it.live("persists prior admissions even when no sources survive selection", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* grantProject("handoff-empty-plan");
    const sql = yield* SqlClient.SqlClient;
    const priorRunId = RunId.make("run:prior-admission");
    const afterRunId = RunId.make("run:after-admission");
    yield* seedExecutionRun({
      runId: priorRunId,
      ordinal: 1,
      cwd: "/workspace",
      modelSelection: {
        instanceId: ProviderInstanceId.make("pi"),
        model: "local/fixture",
        effort: "off",
      },
    });
    const [priorSnapRow] = yield* sql<{
      readonly snapshotId: string;
      readonly createdAt: string;
    }>`
      SELECT snapshot_id AS snapshotId, json_extract(snapshot_json, '$.createdAt') AS createdAt
      FROM exodus_execution_snapshots WHERE run_id = ${priorRunId}
    `;
    const priorSnapshotId = ExecutionSnapshotId.make(priorSnapRow!.snapshotId);
    const sameMs = priorSnapRow!.createdAt;
    const afterSnapshotId = ExecutionSnapshotId.make("snap:after-handoff");

    const handoffWithExcluded = yield* persistHandoffIntentInTx({
      conversationId: mainCaller.conversationId,
      sourceBindingId: mainCaller.bindingId,
      targetBindingId: mainCaller.bindingId,
      reason: "project_switch_resume",
      now: sameMs,
      selection: {
        compaction: null,
        plan: { constituentSources: [], references: [] },
        excluded: [
          {
            source: { sourceId: SourceId.make("src:denied"), revision: Revision.make(1) },
            reason: "permission_denied",
          },
        ],
        summaryDroppedReason: null,
      },
    });

    const handoffAllEmpty = yield* persistHandoffIntentInTx({
      conversationId: mainCaller.conversationId,
      sourceBindingId: mainCaller.bindingId,
      targetBindingId: mainCaller.bindingId,
      reason: "invalidation_replacement",
      now: sameMs,
      selection: {
        compaction: null,
        plan: { constituentSources: [], references: [] },
        excluded: [],
        summaryDroppedReason: null,
      },
    });

    expect(
      yield* sql`
        SELECT json_extract(plan_json, '$.priorAdmissions[0]') AS prior
        FROM exodus_handoff_evidence WHERE handoff_id = ${handoffAllEmpty}
      `,
    ).toEqual([{ prior: priorSnapshotId }]);

    // Prior same-millisecond Run must NOT claim either handoff
    const priorIntents = yield* readHandoffIntents(mainCaller.bindingId, priorRunId, {
      snapshotId: priorSnapshotId,
      createdAt: sameMs,
    });
    expect(priorIntents).toHaveLength(0);

    // Newly admitted Run at the same millisecond DOES receive both handoffs with priorAdmissions intact
    const afterIntents = yield* readHandoffIntents(mainCaller.bindingId, afterRunId, {
      snapshotId: afterSnapshotId,
      createdAt: sameMs,
    });
    const byId = new Map(afterIntents.map((item) => [item.record.handoffId, item.plan]));
    expect(byId.get(handoffWithExcluded)?.priorAdmissions).toContain(priorSnapshotId);
    expect(byId.get(handoffAllEmpty)?.priorAdmissions).toContain(priorSnapshotId);
    expect((yield* readHandoffConstituentsById(handoffAllEmpty))?.constituentSources).toEqual([]);
    yield* sql`UPDATE exodus_handoff_evidence SET plan_json = '{}' WHERE handoff_id = ${handoffAllEmpty}`;
    expect(yield* readHandoffConstituentsById(handoffAllEmpty)).toBeUndefined();
    const remaining = yield* readHandoffIntents(mainCaller.bindingId, afterRunId, {
      snapshotId: afterSnapshotId,
      createdAt: sameMs,
    });
    expect(remaining.map(({ record }) => record.handoffId)).toEqual([handoffWithExcluded]);
  }).pipe(Effect.provide(layer)),
);

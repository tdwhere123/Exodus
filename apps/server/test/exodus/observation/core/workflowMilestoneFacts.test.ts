import { assert, it } from "@effect/vitest";
import { ObservationSubscriptionId, RequestId } from "@exodus/contracts/exodus";
import { BUILTIN_OBSERVATION_SOURCE_KINDS } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { WorkflowMilestoneFactParticipant } from "../../../../src/exodus/observation/core/workflowAdmissionPort.ts";
import * as WorkflowMilestoneFacts from "../../../../src/exodus/observation/core/workflowMilestoneFacts.ts";
import { createSubscription } from "../../../../src/exodus/observation/crud/subscriptionCrud.ts";
import { readSubscriptionInTx } from "../../../../src/exodus/observation/observationStore.ts";
import { memoryLedger, observedAt, seedSubscription } from "./observationLedger.testkit.ts";

const layer = Layer.mergeAll(WorkflowMilestoneFacts.layer, memoryLedger);
const subscriptionId = ObservationSubscriptionId.make("workflow:deploy");
const milestone = {
  milestoneId: "run:started",
  eventType: "started",
  occurredAt: observedAt,
  workflowRunId: "run",
  workflow: "deploy",
  runTitle: "Deploy",
  parentWorkflowRunId: null,
  isSubagentChild: false,
  payload: { phase: "started" },
};

it.effect("reserves workflow milestone subscription IDs for the host", () =>
  Effect.gen(function* () {
    const request = {
      command: "observation.subscription.create",
      requestId: RequestId.make("create-workflow-subscription"),
      payload: {
        subscriptionId, sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.workflow,
        targetKey: "deploy", credentialScopeKey: "host-workflows", filterDigest: "workflow-milestones",
        ownerKind: "user_private", ownerId: "user", projectId: null,
      },
    } as const;
    const sql = yield* SqlClient.SqlClient;
    const error = yield* Effect.flip(sql.withTransaction(createSubscription(request, observedAt, undefined)));
    assert.equal(error._tag, "target_invalidated");
    assert.isUndefined(yield* readSubscriptionInTx(subscriptionId));

    const writer = yield* WorkflowMilestoneFactParticipant;
    if (writer === undefined) return yield* Effect.die("Expected the host milestone writer");
    yield* sql.withTransaction(writer.recordMilestoneInTx(milestone));
    yield* sql.withTransaction(writer.recordMilestoneInTx({ ...milestone, milestoneId: "run:finished" }));
    assert.deepEqual(yield* sql`
      SELECT dedupe_key FROM exodus_observation_events WHERE subscription_id = ${subscriptionId} ORDER BY rowid
    `, [{ dedupe_key: "run:started" }, { dedupe_key: "run:finished" }]);
  }).pipe(Effect.provide(layer)),
);

it.effect("refuses an existing workflow milestone subscription owned by a different scope", () =>
  Effect.gen(function* () {
    yield* seedSubscription(subscriptionId, BUILTIN_OBSERVATION_SOURCE_KINDS.workflow);
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      UPDATE exodus_observation_subscriptions SET target_key = 'deploy',
        credential_scope_key = 'host-workflows', filter_digest = 'workflow-milestones',
        owner_kind = 'project', owner_id = 'other-project', project_id = 'other-project'
      WHERE subscription_id = ${subscriptionId}
    `;
    const writer = yield* WorkflowMilestoneFactParticipant;
    if (writer === undefined) return yield* Effect.die("Expected the host milestone writer");
    const error = yield* Effect.flip(sql.withTransaction(writer.recordMilestoneInTx(milestone)));
    assert.equal(error._tag, "WorkflowMilestoneFactError");
    assert.deepEqual(yield* sql`
      SELECT event_id FROM exodus_observation_events WHERE subscription_id = ${subscriptionId}
    `, []);
    const stored = yield* readSubscriptionInTx(subscriptionId);
    assert.equal(stored?.ownerId, "other-project");
  }).pipe(Effect.provide(layer)),
);

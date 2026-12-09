import { assert, it } from "@effect/vitest";
import { ObservationSubscriptionId, RequestId } from "@exodus/contracts/protocol/identity";
import { BUILTIN_OBSERVATION_SOURCE_KINDS } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { WorkflowMilestoneFactParticipant } from "../../../src/observation/fact-sink/workflowAdmissionPort.ts";
import * as WorkflowMilestoneFacts from "../../../src/observation/fact-sink/workflowMilestoneFacts.ts";
import {
  createSubscription,
  deleteSubscription,
  setSubscriptionStatus,
  updateSubscription,
} from "../../../src/observation/subscription/subscriptionCrud.ts";
import { readSubscriptionInTx } from "../../../src/observation/truth/observationStore.ts";
import { pullRequestWaitSubscriptionId } from "../../../src/workflow/observation/pullRequestFeedWait.ts";
import * as WorkflowStore from "../../../src/workflow/run/WorkflowStore.ts";
import { memoryLedger, observedAt, seedSubscription } from "../truth/observationLedger.testkit.ts";

const layer = Layer.mergeAll(WorkflowMilestoneFacts.layer, memoryLedger);
const withWorkflowStore = WorkflowStore.layer.pipe(Layer.provideMerge(layer));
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
        subscriptionId,
        sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.workflow,
        targetKey: "deploy",
        credentialScopeKey: "host-workflows",
        filterDigest: "workflow-milestones",
        ownerKind: "user_private",
        ownerId: "user",
        projectId: null,
      },
    } as const;
    const sql = yield* SqlClient.SqlClient;
    const error = yield* Effect.flip(
      sql.withTransaction(createSubscription(request, observedAt, undefined)),
    );
    assert.equal(error._tag, "target_invalidated");
    assert.isUndefined(yield* readSubscriptionInTx(subscriptionId));

    const writer = yield* WorkflowMilestoneFactParticipant;
    if (writer === undefined) return yield* Effect.die("Expected the host milestone writer");
    yield* sql.withTransaction(writer.recordMilestoneInTx(milestone));
    yield* sql.withTransaction(
      writer.recordMilestoneInTx({ ...milestone, milestoneId: "run:finished" }),
    );
    assert.deepEqual(
      yield* sql`
      SELECT dedupe_key FROM exodus_observation_events WHERE subscription_id = ${subscriptionId} ORDER BY rowid
    `,
      [{ dedupe_key: "run:started" }, { dedupe_key: "run:finished" }],
    );
  }).pipe(Effect.provide(layer)),
);

it.effect("refuses an existing workflow milestone subscription owned by a different scope", () =>
  Effect.gen(function* () {
    yield* seedSubscription(subscriptionId, BUILTIN_OBSERVATION_SOURCE_KINDS.workflow);
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      UPDATE exodus_observation_subscriptions SET target_key = 'deploy',
        credential_scope_key = 'host-workflows', filter_digest = 'workflow-milestones',
        owner_kind = 'project', owner_id = 'other-project', project_id = 'other-project',
        status = 'paused'
      WHERE subscription_id = ${subscriptionId}
    `;
    const writer = yield* WorkflowMilestoneFactParticipant;
    if (writer === undefined) return yield* Effect.die("Expected the host milestone writer");
    const error = yield* Effect.flip(sql.withTransaction(writer.recordMilestoneInTx(milestone)));
    assert.equal(error._tag, "WorkflowMilestoneFactError");
    assert.deepEqual(
      yield* sql`
      SELECT event_id FROM exodus_observation_events WHERE subscription_id = ${subscriptionId}
    `,
      [],
    );
    const stored = yield* readSubscriptionInTx(subscriptionId);
    assert.equal(stored?.ownerId, "other-project");
  }).pipe(Effect.provide(layer)),
);

it.effect("commits workflow starts while milestone publication is paused or deleted", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const store = yield* WorkflowStore.WorkflowStore;
    const start = (key: string) =>
      store.runStarted({
        runId: key,
        workflow: "deploy",
        version: 1,
        engineTag: "deploy@1",
        idempotencyKey: key,
        input: {},
      });
    yield* start("active");
    const active = yield* readSubscriptionInTx(subscriptionId);
    if (active === undefined) return yield* Effect.die("Expected the milestone subscription");
    const { subscription: paused } = yield* sql.withTransaction(
      setSubscriptionStatus(
        {
          command: "observation.subscription.pause",
          requestId: RequestId.make("pause-workflow-milestones"),
          expectedVersion: active.version,
          payload: { subscriptionId },
        },
        observedAt,
        undefined,
      ),
    );
    yield* start("while-paused");
    assert.equal((yield* store.runByKey("deploy", "while-paused"))?.status, "running");
    yield* sql.withTransaction(
      deleteSubscription(
        {
          command: "observation.subscription.delete",
          requestId: RequestId.make("delete-workflow-milestones"),
          expectedVersion: paused.version,
          payload: { subscriptionId },
        },
        observedAt,
      ),
    );
    yield* start("after-delete");
    assert.equal((yield* store.runByKey("deploy", "after-delete"))?.status, "running");
    assert.deepEqual(
      yield* sql`
      SELECT dedupe_key FROM exodus_observation_events WHERE subscription_id = ${subscriptionId}
    `,
      [{ dedupe_key: "workflow.run_started:active" }],
    );
  }).pipe(Effect.provide(withWorkflowStore)),
);

const hostSubscriptionIds = [
  subscriptionId,
  ObservationSubscriptionId.make("workflow-milestone:deploy"),
  ObservationSubscriptionId.make("workflow-trigger:deploy"),
  ObservationSubscriptionId.make(
    JSON.stringify([JSON.stringify(["deploy", "webhook", "push"]), null]),
  ),
  pullRequestWaitSubscriptionId("run", "review"),
];

const publicSubscription = {
  sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.webhook,
  targetKey: "webhook:open",
  credentialScopeKey: "my-webhook-credential",
  filterDigest: "all",
  ownerKind: "user_private",
  ownerId: "user",
  projectId: null,
} as const;

it.effect("rejects public creation and updates for host subscription identities", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (const id of hostSubscriptionIds) {
      const createError = yield* Effect.flip(
        sql.withTransaction(
          createSubscription(
            {
              command: "observation.subscription.create",
              requestId: RequestId.make(`create:${id}`),
              payload: { ...publicSubscription, subscriptionId: id },
            },
            observedAt,
            undefined,
          ),
        ),
      );
      assert.equal(createError._tag, "target_invalidated");
      assert.isUndefined(yield* readSubscriptionInTx(id));
      yield* seedSubscription(id, publicSubscription.sourceKind);
      const original = yield* readSubscriptionInTx(id);
      if (original === undefined) return yield* Effect.die("Expected the seeded host subscription");
      const updateError = yield* Effect.flip(
        sql.withTransaction(
          updateSubscription(
            {
              command: "observation.subscription.update",
              requestId: RequestId.make(`update:${id}`),
              expectedVersion: original.version,
              payload: { subscriptionId: id, filterDigest: "unauthorized-filter" },
            },
            observedAt,
            undefined,
          ),
        ),
      );
      assert.equal(updateError._tag, "target_invalidated");
      assert.deepEqual(yield* readSubscriptionInTx(id), original);
    }
  }).pipe(Effect.provide(layer)),
);

it.effect("rejects workflow hook targets in either public webhook source spelling", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const cases = [
      { targetKey: "wf-deploy.push", sourceKind: "webhook" },
      { targetKey: "webhook:wf-deploy.push", sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.webhook },
      {
        targetKey: '{"hookId":"wf-deploy.push"}',
        sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.webhook,
      },
    ] as const;
    for (const [index, target] of cases.entries()) {
      const id = ObservationSubscriptionId.make(`public-hook-${index}`);
      const createError = yield* Effect.flip(
        sql.withTransaction(
          createSubscription(
            {
              command: "observation.subscription.create",
              requestId: RequestId.make(`create:${id}`),
              payload: { ...publicSubscription, targetKey: target.targetKey, subscriptionId: id },
            },
            observedAt,
            undefined,
          ),
        ),
      );
      assert.equal(createError._tag, "target_invalidated");
      yield* seedSubscription(id, target.sourceKind);
      const original = yield* readSubscriptionInTx(id);
      if (original === undefined)
        return yield* Effect.die("Expected the seeded webhook subscription");
      const updateError = yield* Effect.flip(
        sql.withTransaction(
          updateSubscription(
            {
              command: "observation.subscription.update",
              requestId: RequestId.make(`update:${id}`),
              expectedVersion: original.version,
              payload: { subscriptionId: id, targetKey: target.targetKey },
            },
            observedAt,
            undefined,
          ),
        ),
      );
      assert.equal(updateError._tag, "target_invalidated");
      assert.deepEqual(yield* readSubscriptionInTx(id), original);
    }
  }).pipe(Effect.provide(layer)),
);

import { expect, it } from "@effect/vitest";
import {
  EntityVersion,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import { makeCommandDispatch } from "../../../src/exodus/admission/CommandDispatch.ts";
import { layerObservationCrud } from "../../../src/exodus/observation/crud/observationCrudService.ts";
import { createRuleInTx } from "../../../src/exodus/observation/observationStore.ts";
import {
  botId,
  layer as authorizationLayer,
  operatorPrincipal,
  seedMainBot,
} from "../authorization/Authorization.testkit.ts";

it.effect("replays complete subscription update and deletion receipts from SQLite", () =>
  Effect.gen(function* () {
    const timestamp = "2026-11-26T00:00:00.000Z";
    yield* TestClock.setTime(Date.parse(timestamp));
    yield* seedMainBot();
    const dispatch = yield* makeCommandDispatch(operatorPrincipal);
    const subscriptionId = ObservationSubscriptionId.make("replay-subscription");
    const ruleId = ObservationRuleId.make("replay-dependent-rule");
    const created = yield* dispatch({
      command: "observation.subscription.create",
      requestId: RequestId.make("replay-create-subscription"),
      payload: {
        subscriptionId,
        sourceKind: "webhook",
        targetKey: "mailbox",
        credentialScopeKey: "old-credential",
        filterDigest: "all",
        ownerKind: "bot_private",
        ownerId: botId,
        projectId: null,
      },
    });
    expect(created.outcome.kind).toBe("success");

    yield* createRuleInTx({
      ruleId,
      subscriptionId,
      executorKind: "bot_worker",
      responsibleBotId: botId,
      targetProjectId: null,
      workflowName: null,
      creatorKind: "user",
      grantId: null,
      grantRevision: null,
      action: {
        schemaVersion: 1,
        executorKind: "bot_worker",
        subject: "Inspect observation",
        params: {},
        toolIds: [],
        audience: { kind: "restricted_work" },
      },
      pendingProposal: null,
      resumeAfterSequence: null,
      coalesceWindowMs: 0,
      offlineCatchupEnabled: false,
      maxWakesPerWindow: 1,
      quotaWindowMs: 60_000,
      status: "active",
      createdAt: timestamp,
      updatedAt: timestamp,
    });

    const update = {
      command: "observation.subscription.update",
      requestId: RequestId.make("replay-update-subscription"),
      expectedVersion: EntityVersion.make(1),
      payload: { subscriptionId, credentialScopeKey: "new-credential" },
    } as const;
    const updated = yield* dispatch(update);
    expect(updated.outcome).toMatchObject({
      kind: "success",
      value: {
        baselineReset: true,
        coverageBoundaryReason:
          "Subscription identity or credential scope changed; new baseline required",
      },
    });

    const remove = {
      command: "observation.subscription.delete",
      requestId: RequestId.make("replay-delete-subscription"),
      expectedVersion: EntityVersion.make(2),
      payload: { subscriptionId },
    } as const;
    const deleted = yield* dispatch(remove);
    expect(deleted.outcome).toMatchObject({
      kind: "success",
      value: { invalidatedRuleIds: [ruleId] },
    });

    const replay = yield* makeCommandDispatch(operatorPrincipal);
    expect(yield* replay(update)).toEqual(updated);
    expect(yield* replay(remove)).toEqual(deleted);
  }).pipe(Effect.provide(layerObservationCrud.pipe(Layer.provideMerge(authorizationLayer)))),
);

import { expect, it } from "@effect/vitest";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type { CommandReceipt, CommandResultFor } from "@exodus/contracts/protocol/command";
import {
  AutomationGrantId,
  BindingId,
  CommandId,
  NonNegativeInt,
  ObservationDeliveryId,
  ObservationRuleId,
  ObservationSubscriptionId,
  PositiveInt,
  ProjectId,
  RequestId,
  Revision,
  ThreadId,
  WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import type { ObservationEvent } from "@exodus/contracts/observation";
import { BUILTIN_OBSERVATION_SOURCE_KINDS } from "@exodus/observation-core/source";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { readAutomationEventScopeInTx } from "../../../src/access/disclosure/automationEventScope.ts";
import { hasRoomAutomationSourceReadInTx } from "../../../src/access/disclosure/roomSourceAuthorization.ts";
import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import { drainAutomationFeed } from "../../../src/automation/delivery/automationFeedConsumer.ts";
import { makeObservationExecution } from "../../../src/automation/delivery/observationExecution.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { RoomCrudService } from "../../../src/conversation/room/crud/roomCrudService.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import { recordObservationThroughSinkInTx } from "../../../src/observation/fact-sink/observationCommit.ts";
import { openObservationSourceReader } from "../../../src/observation/truth/observationSourceReader.ts";
import { lookupFormalSource } from "../../../src/source/reader/SourceReader.ts";
import { WorkService } from "../../../src/work/item/workService.ts";
import {
  appendRetryAttemptInTx,
  createWorkItemWithInitialAttemptInTx,
  recordAttemptTerminalInTx,
} from "../../../src/work/item/workStore.ts";
import { changeMatter } from "../../../src/work/matter/matters.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import { productionPiLayer } from "../../testkit/execution/executionRuntime.testkit.ts";
import { makePiTestHarness, piTestServices } from "../../testkit/pi/piTestHarness.ts";
import { grantProject, operatorPrincipal, revokeProject } from "../session/Authorization.testkit.ts";

type Pi = Effect.Success<ReturnType<typeof makePiTestHarness>>;
const model = "local-contract/baseline";
const coalesceWindowMs = Duration.toMillis(Duration.minutes(10));

function unwrapSuccess<T extends CommandReceipt>(receipt: T): CommandResultFor<T["command"]> {
  if (receipt.outcome.kind !== "success") {
    throw new Error(JSON.stringify(receipt.outcome));
  }
  return receipt.outcome.value as CommandResultFor<T["command"]>;
}

const withPi = <A, E, R>(test: (pi: Pi) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const pi = yield* makePiTestHarness({
      replies: [{ chunks: [{ text: "Observation checked." }] }],
    });
    yield* pi.instance.snapshot.refresh;
    expect((yield* pi.instance.snapshot.getSnapshot).status).toBe("ready");
    return yield* test(pi).pipe(
      Effect.provide(productionPiLayer(pi).pipe(Layer.provideMerge(ServerSettings.layerTest({})))),
    );
  }).pipe(Effect.provide(piTestServices));

const readScope = Effect.fn("AutomationEventScopeTest.readScope")(function* (
  caller: ExecutionCallerContext,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(readAutomationEventScopeInTx(caller));
});

const readRoomAutomation = Effect.fn("AutomationEventScopeTest.readRoomAutomation")(function* (
  caller: ExecutionCallerContext,
  event: ObservationEvent,
  admission?: {
    readonly deliveryId: ObservationDeliveryId;
    readonly attemptId: WorkAttemptId;
  },
) {
  const sql = yield* SqlClient.SqlClient;
  const source = yield* lookupFormalSource(event.sourceRef.sourceId);
  if (source === undefined) return yield* Effect.die("Expected a formal source for event");
  return yield* sql.withTransaction(hasRoomAutomationSourceReadInTx(caller, source, admission));
});

const setupRoomAutomation = Effect.fn("AutomationEventScopeTest.setupRoom")(function* (
  pi: Pi,
  options: { readonly matterId?: string } = {},
) {
  const bots = yield* BotService;
  const rooms = yield* RoomCrudService;
  const dispatch = yield* makeCommandDispatch(operatorPrincipal);
  const execution = makeObservationExecution({ work: yield* WorkService });
  const { bot: coordinator } = yield* bots.createBot({
    name: "Coordinator",
    identityColor: "blue",
  });
  const { bot, mainConversation } = yield* bots.createBot({
    name: "Observer",
    identityColor: "green",
    defaultModel: { instanceId: pi.instanceId, model, effort: "off" },
  });
  const { room } = yield* rooms.createRoom({
    name: "Observation Room",
    coordinatorBotId: coordinator.botId,
    memberBotIds: [coordinator.botId, bot.botId],
  });
  const subscriptionId = ObservationSubscriptionId.make("room-scope-sub");
  const { subscription } = unwrapSuccess(
    yield* dispatch<"observation.subscription.create">({
      command: "observation.subscription.create",
      requestId: RequestId.make("subscribe:room-scope"),
      payload: {
        subscriptionId,
        sourceKind: "webhook",
        targetKey: "room-scope-hook",
        credentialScopeKey: "room-scope-hook",
        filterDigest: "all",
        ownerKind: "room",
        ownerId: room.roomId,
        projectId: null,
      },
    }),
  );
  const grantId = AutomationGrantId.make("grant:room-scope");
  const audience = { kind: "bot_private", botId: bot.botId } as const;
  const grantCeiling = {
    schemaVersion: 1 as const,
    sourceSelectors: [{ ownerKind: "room" as const, roomId: room.roomId }],
    triggers: ["webhook" as const],
    allowedActions: [
      { schemaVersion: 1 as const, executorKind: "bot_worker" as const, toolIds: [], audience },
    ],
    allowedToolIds: [],
    runtimeCeiling: { maxRuntimeMode: "approval-required" as const },
    allowedAudiences: [audience],
    minIntervalMs: 0,
    quotaWindowMs: 60_000,
    maxRunsPerWindow: 10,
    maxCostUnitsPerWindow: null,
    maxConcurrency: 2,
    maxDepth: 0,
    maxFanOut: 10,
    allowWebhook: true,
    allowOfflineCatchup: false,
  };
  unwrapSuccess(
    yield* dispatch({
      command: "automation.putGrant",
      requestId: RequestId.make("grant:room-scope"),
      expectedVersion: null,
      payload: { grantId, botId: bot.botId, projectId: null, ceiling: grantCeiling },
    }),
  );
  const ruleId = ObservationRuleId.make("rule:room-scope");
  const action = {
    schemaVersion: 1 as const,
    executorKind: "bot_worker" as const,
    subject: "Inspect coalesced Room events",
    params: {},
    toolIds: [],
    audience,
    ...(options.matterId === undefined ? {} : { matterId: options.matterId }),
  };

  const record = Effect.fn("AutomationEventScopeTest.record")(function* (
    key: string,
    timing: { readonly group?: string; readonly expiresAt?: number } = {},
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const recorded = yield* recordObservationThroughSinkInTx({
      subscription,
      sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.webhook,
      fact: { dedupeKey: key, occurredAt: now, summary: `Room event ${key}`, payload: { key } },
      now,
      cursorValue: key,
      timing: {
        group: timing.group ?? "burst",
        defaultWindowMs: coalesceWindowMs,
        ...(timing.expiresAt === undefined ? {} : { expiresAt: timing.expiresAt }),
      },
      coverage: {
        coverageMode: "push_stream",
        coveredFromAt: now,
        coveredThroughAt: now,
        historyGap: null,
      },
    });
    expect(recorded.kind).toBe("recorded");
    return recorded.event;
  });

  const createRule = Effect.fn("AutomationEventScopeTest.createRule")(function* () {
    return unwrapSuccess(
      yield* dispatch<"automation.rule.create">({
        command: "automation.rule.create",
        requestId: RequestId.make("create:room-scope-rule"),
        payload: {
          ruleId,
          subscriptionId,
          grantId,
          action,
          executorKind: "bot_worker",
          responsibleBotId: bot.botId,
          targetProjectId: null,
          workflowName: null,
          coalesceWindowMs: NonNegativeInt.make(coalesceWindowMs),
          quotaWindowMs: PositiveInt.make(60_000),
        },
      }),
    );
  });

  const dispatchLatestPending = Effect.fn("AutomationEventScopeTest.dispatchPending")(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* drainAutomationFeed();
    const [pending] = yield* sql<{ readonly deliveryId: ObservationDeliveryId }>`
      SELECT delivery_id AS deliveryId FROM exodus_observation_deliveries
      WHERE rule_id = ${ruleId} AND status = 'pending'
      ORDER BY rowid DESC LIMIT 1
    `;
    if (pending === undefined) return yield* Effect.die("Expected a pending delivery");
    yield* sql`
      UPDATE exodus_observation_deliveries SET due_mono_ms = 0
      WHERE delivery_id = ${pending.deliveryId}
    `;
    const childThreadId = yield* execution.dispatch(pending.deliveryId);
    if (childThreadId === undefined) return yield* Effect.die("Expected admitted worker thread");
    const authorization = yield* SourceAuthorization;
    const workerCaller = yield* authorization.readLiveCallerByThread(childThreadId);
    if (workerCaller === undefined) return yield* Effect.die("Expected live worker caller");
    const [attempt] = yield* sql<{
      readonly attemptId: WorkAttemptId;
      readonly workItemId: string;
    }>`
      SELECT attempt_id AS attemptId, work_item_id AS workItemId
      FROM exodus_work_attempts WHERE child_thread_id = ${childThreadId} LIMIT 1
    `;
    if (attempt === undefined) return yield* Effect.die("Expected admitted work attempt");
    return {
      deliveryId: pending.deliveryId,
      attemptId: attempt.attemptId,
      workItemId: attempt.workItemId,
      workerCaller,
    };
  });

  return {
    bot,
    mainConversation,
    room,
    rooms,
    subscription,
    subscriptionId,
    grantId,
    grantCeiling,
    ruleId,
    dispatch,
    record,
    createRule,
    dispatchLatestPending,
  };
});

it.live(
  "opens 65+ frozen Room events for the active claim while keeping admission capped at 64 and denying non-claimed or manual Workers",
  () =>
    withPi((pi) =>
      Effect.gen(function* () {
        const fixture = yield* setupRoomAutomation(pi);
        const unrelatedBefore = yield* fixture.record("before-rule", { group: "before" });
        yield* drainAutomationFeed();
        const { rule } = yield* fixture.createRule();
        expect(rule.status).toBe("active");

        const claimedEvents: ObservationEvent[] = [];
        for (let i = 0; i < 66; i++) {
          claimedEvents.push(yield* fixture.record(`burst-${i}`, { group: "burst" }));
        }
        const { deliveryId, attemptId, workerCaller } = yield* fixture.dispatchLatestPending();

        // A later delivery on the same rule and Room must stay outside this Worker's claim.
        const unrelatedAfter = yield* fixture.record("after-claim", { group: "after" });
        yield* drainAutomationFeed();

        const sql = yield* SqlClient.SqlClient;
        const [snapshotDeps] = yield* sql<{ readonly count: number }>`
          SELECT json_array_length(snapshot.snapshot_json, '$.sourceDependencies') AS count
          FROM exodus_work_attempts AS attempt
          JOIN exodus_execution_snapshots AS snapshot
            ON snapshot.snapshot_id = attempt.execution_snapshot_id
          WHERE attempt.attempt_id = ${attemptId}
        `;
        expect(snapshotDeps?.count).toBe(64);

        expect(yield* readScope(workerCaller)).toEqual({
          deliveryId,
          attemptId,
          ruleId: fixture.ruleId,
          memberCount: 66,
        });

        // Admission retains the 64-ref wake cap; runtime opens member #65 and #66 for this claim.
        expect(
          yield* readRoomAutomation(workerCaller, claimedEvents[0]!, { deliveryId, attemptId }),
        ).toBe(true);
        expect(
          yield* readRoomAutomation(workerCaller, claimedEvents[64]!, { deliveryId, attemptId }),
        ).toBe(false);

        const authorization = yield* SourceAuthorization;
        const source0 = (yield* lookupFormalSource(claimedEvents[0]!.sourceRef.sourceId))!;
        const source64 = (yield* lookupFormalSource(claimedEvents[64]!.sourceRef.sourceId))!;
        const source65 = (yield* lookupFormalSource(claimedEvents[65]!.sourceRef.sourceId))!;
        const sourceBefore = (yield* lookupFormalSource(unrelatedBefore.sourceRef.sourceId))!;
        const sourceAfter = (yield* lookupFormalSource(unrelatedAfter.sourceRef.sourceId))!;

        expect(yield* authorization.authorizeSourceRead(workerCaller, source0)).toEqual({
          decision: "allow",
          subject: "exodus",
        });
        expect(yield* authorization.authorizeSourceRead(workerCaller, source64)).toEqual({
          decision: "allow",
          subject: "exodus",
        });
        expect(yield* authorization.authorizeSourceRead(workerCaller, source65)).toEqual({
          decision: "allow",
          subject: "exodus",
        });
        const reader = yield* openObservationSourceReader(workerCaller);
        expect(
          yield* reader.read({
            sourceRef: source64.sourceId,
            revision: source64.revision,
            cursor: null,
            limit: 1024,
          }),
        ).toMatchObject({ kind: "page", text: JSON.stringify({ key: "burst-64" }) });

        expect(yield* authorization.authorizeSourceRead(workerCaller, sourceBefore)).toEqual({
          decision: "deny",
          reason: "room_membership_denied",
        });
        expect(yield* authorization.authorizeSourceRead(workerCaller, sourceAfter)).toEqual({
          decision: "deny",
          reason: "room_membership_denied",
        });

        // External caller tampering must never resolve a scope.
        expect(
          yield* readScope({ ...workerCaller, generation: PositiveInt.make(2) }),
        ).toBeUndefined();
        expect(
          yield* readScope({
            ...workerCaller,
            conversationId: fixture.mainConversation.conversationId,
          }),
        ).toBeUndefined();
        expect(
          yield* readScope({ ...workerCaller, projectId: ProjectId.make("forged-project") }),
        ).toBeUndefined();

        // A conversational manual Worker for the same Bot receives neither automation scope nor Room access.
        const now = DateTime.formatIso(yield* DateTime.now);
        const mainBindingId = BindingId.make("binding:main-manual-origin");
        const mainThreadId = ThreadId.make("thread:main-manual-origin");
        const manualBindingId = BindingId.make("binding:manual-worker");
        const manualThreadId = ThreadId.make("thread:manual-worker");
        yield* sql`
          INSERT INTO exodus_execution_bindings (
            binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
            status, version, created_at, updated_at
          ) VALUES
            (${mainBindingId}, ${fixture.mainConversation.conversationId}, ${fixture.bot.botId},
             'bot_main', 1, NULL, ${pi.cwd}, ${mainThreadId}, 'valid', 1, ${now}, ${now}),
            (${manualBindingId}, ${fixture.mainConversation.conversationId}, ${fixture.bot.botId},
             'ephemeral_worker', 1, NULL, ${pi.cwd}, ${manualThreadId}, 'valid', 1, ${now}, ${now})
        `;
        yield* createWorkItemWithInitialAttemptInTx({
          goal: "Manual worker",
          completionCondition: "Done",
          origin: {
            conversationId: fixture.mainConversation.conversationId,
            bindingId: mainBindingId,
            messageId: null,
            initiator: { kind: "bot", botId: fixture.bot.botId },
            audience: { kind: "bot_private", botId: fixture.bot.botId },
          },
          responsibleBotId: fixture.bot.botId,
          projectId: null,
          bindingId: manualBindingId,
          childThreadId: manualThreadId,
          launchMode: "idle_standalone",
          parentRunId: null,
          delegatedTaskId: null,
        });
        const manualCaller = (yield* authorization.readLiveCallerByThread(manualThreadId))!;
        const mainCaller = (yield* authorization.readLiveCallerByThread(mainThreadId))!;
        expect(yield* readScope(mainCaller)).toBeUndefined();
        expect(yield* readScope(manualCaller)).toBeUndefined();
        expect(yield* authorization.authorizeSourceRead(manualCaller, source64)).toEqual({
          decision: "deny",
          reason: "room_membership_denied",
        });
      }),
    ),
);

it.live(
  "enforces member expiry, exact source revision, collection generation, and Room/attempt/binding liveness on the 65th event",
  () =>
    withPi((pi) =>
      Effect.gen(function* () {
        const fixture = yield* setupRoomAutomation(pi);
        yield* fixture.createRule();
        const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
        const expiresAt = nowMs + Duration.toMillis(Duration.minutes(5));
        const events: ObservationEvent[] = [];
        for (let i = 0; i < 65; i++) {
          events.push(
            yield* fixture.record(`live-${i}`, i === 64 ? { expiresAt } : {}),
          );
        }
        const { workerCaller } = yield* fixture.dispatchLatestPending();
        const authorization = yield* SourceAuthorization;
        const source64 = (yield* lookupFormalSource(events[64]!.sourceRef.sourceId))!;

        // Exact revision check rejects mismatched revision numbers.
        expect(
          yield* authorization.authorizeSourceRead(workerCaller, {
            ...source64,
            revision: Revision.make(2),
          }),
        ).toEqual({ decision: "deny", reason: "room_membership_denied" });

        // Expiry check honors the frozen member deadline.
        yield* Effect.gen(function* () {
          yield* TestClock.setTime(expiresAt - 1_000);
          expect(yield* readRoomAutomation(workerCaller, events[64]!)).toBe(true);
          yield* TestClock.setTime(expiresAt);
          expect(yield* readRoomAutomation(workerCaller, events[64]!)).toBe(false);
        }).pipe(Effect.provide(TestClock.layer()));

        const sql = yield* SqlClient.SqlClient;
        // A bumped live source revision invalidates the frozen revision match.
        yield* sql`
          UPDATE exodus_source_refs SET revision = 2, digest = 'digest-v2'
          WHERE source_id = ${source64.sourceId}
        `;
        expect(yield* authorization.authorizeSourceRead(workerCaller, source64)).toEqual({
          decision: "deny",
          reason: "room_membership_denied",
        });
        expect(
          yield* authorization.authorizeSourceRead(workerCaller, {
            ...source64,
            revision: Revision.make(2),
          }),
        ).toEqual({ decision: "deny", reason: "room_membership_denied" });

        // A collection_generation advance invalidates older-generation events.
        const source63 = (yield* lookupFormalSource(events[63]!.sourceRef.sourceId))!;
        expect(yield* authorization.authorizeSourceRead(workerCaller, source63)).toEqual({
          decision: "allow",
          subject: "exodus",
        });
        yield* sql`
          UPDATE exodus_observation_subscriptions
          SET collection_generation = collection_generation + 1
          WHERE subscription_id = ${fixture.subscriptionId}
        `;
        expect(yield* authorization.authorizeSourceRead(workerCaller, source63)).toEqual({
          decision: "deny",
          reason: "room_membership_denied",
        });

        // Removing Room membership immediately drops scope and Room read authority.
        expect(yield* readScope(workerCaller)).toBeDefined();
        yield* fixture.rooms.removeMember({
          roomId: fixture.room.roomId,
          botId: fixture.bot.botId,
          expectedRevision: fixture.room.revision,
        });
        expect(yield* readScope(workerCaller)).toBeUndefined();
      }),
    ),
);

it.live.each([
  "grant version change",
  "grant revocation",
  "rule pause",
  "rule revoke",
  "subscription delete",
  "superseded attempt",
] as const)("revokes automation event scope and 65th Room event access on %s", (revocation) =>
  withPi((pi) =>
    Effect.gen(function* () {
      const fixture = yield* setupRoomAutomation(pi);
      const { rule } = yield* fixture.createRule();
      const events: ObservationEvent[] = [];
      for (let i = 0; i < 65; i++) {
        events.push(yield* fixture.record(`rev-${i}`));
      }
      const { deliveryId, attemptId, workerCaller } = yield* fixture.dispatchLatestPending();
      const authorization = yield* SourceAuthorization;
      const source64 = (yield* lookupFormalSource(events[64]!.sourceRef.sourceId))!;

      expect(yield* readScope(workerCaller)).toEqual({
        deliveryId,
        attemptId,
        ruleId: fixture.ruleId,
        memberCount: 65,
      });
      expect(yield* authorization.authorizeSourceRead(workerCaller, source64)).toEqual({
        decision: "allow",
        subject: "exodus",
      });

      const sql = yield* SqlClient.SqlClient;
      switch (revocation) {
        case "grant version change":
          unwrapSuccess(
            yield* fixture.dispatch({
              command: "automation.putGrant",
              requestId: RequestId.make("bump-grant"),
              expectedVersion: Revision.make(1),
              payload: {
                grantId: fixture.grantId,
                botId: fixture.bot.botId,
                projectId: null,
                ceiling: { ...fixture.grantCeiling, maxRunsPerWindow: 20 },
              },
            }),
          );
          break;
        case "grant revocation":
          unwrapSuccess(
            yield* fixture.dispatch({
              command: "automation.revokeGrant",
              requestId: RequestId.make("revoke-grant"),
              expectedVersion: Revision.make(1),
              payload: {
                grantId: fixture.grantId,
                botId: fixture.bot.botId,
                projectId: null,
              },
            }),
          );
          break;
        case "rule pause":
          unwrapSuccess(
            yield* fixture.dispatch<"automation.rule.pause">({
              command: "automation.rule.pause",
              requestId: RequestId.make("pause-rule"),
              expectedVersion: rule.version,
              payload: { subscriptionId: fixture.subscriptionId, ruleId: fixture.ruleId },
            }),
          );
          break;
        case "rule revoke":
          unwrapSuccess(
            yield* fixture.dispatch<"automation.rule.revoke">({
              command: "automation.rule.revoke",
              requestId: RequestId.make("revoke-rule"),
              expectedVersion: rule.version,
              payload: { subscriptionId: fixture.subscriptionId, ruleId: fixture.ruleId },
            }),
          );
          break;
        case "subscription delete":
          unwrapSuccess(
            yield* fixture.dispatch<"observation.subscription.delete">({
              command: "observation.subscription.delete",
              requestId: RequestId.make("delete-sub"),
              expectedVersion: fixture.subscription.version,
              payload: { subscriptionId: fixture.subscriptionId },
            }),
          );
          break;
        case "superseded attempt": {
          const failed = yield* recordAttemptTerminalInTx({
            attemptId,
            outcome: "failed",
            result: null,
            failureReason: "retry needed",
          });
          const retryBindingId = BindingId.make("binding:retry-auto");
          const retryThreadId = ThreadId.make("thread:retry-auto");
          const now = DateTime.formatIso(yield* DateTime.now);
          yield* sql`
            INSERT INTO exodus_execution_bindings (
              binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
              status, version, created_at, updated_at
            ) VALUES (
              ${retryBindingId}, NULL, ${fixture.bot.botId}, 'ephemeral_worker', 1, NULL,
              ${pi.cwd}, ${retryThreadId}, 'valid', 1, ${now}, ${now}
            )
          `;
          yield* sql.withTransaction(
            appendRetryAttemptInTx({
              workItemId: failed.workItem.workItemId,
              expectedVersion: failed.workItem.version,
              bindingId: retryBindingId,
              childThreadId: retryThreadId,
              launchMode: "idle_standalone",
              parentRunId: null,
              delegatedTaskId: null,
            }),
          );
          break;
        }
      }

      expect(yield* readScope(workerCaller)).toBeUndefined();
      expect(yield* authorization.authorizeSourceRead(workerCaller, source64)).toEqual({
        decision: "deny",
        reason: "room_membership_denied",
      });
    }),
  ),
);

it.live(
  "keeps an older claim bound to its frozen matter after rule reassignment and denies once that frozen matter pauses",
  () =>
    withPi((pi) =>
      Effect.gen(function* () {
        const organize = (title: string) =>
          changeMatter(operatorPrincipal, {
            action: "organize",
            requestId: RequestId.make(`organize:${title}`),
            draft: {
              text: {
                title,
                goal: "Track room events",
                decisions: "",
                progress: "",
                next: "",
                questions: [],
              },
              sources: [],
              documentIds: [],
            },
          });
        const matterA = yield* organize("Matter A");
        const matterB = yield* organize("Matter B");

        const fixture = yield* setupRoomAutomation(pi, { matterId: matterA.matterId });
        const { rule } = yield* fixture.createRule();
        const events: ObservationEvent[] = [];
        for (let i = 0; i < 65; i++) {
          events.push(yield* fixture.record(`matter-${i}`));
        }
        const { deliveryId, attemptId, workerCaller } = yield* fixture.dispatchLatestPending();
        const authorization = yield* SourceAuthorization;
        const source64 = (yield* lookupFormalSource(events[64]!.sourceRef.sourceId))!;

        expect(yield* readScope(workerCaller)).toEqual({
          deliveryId,
          attemptId,
          ruleId: fixture.ruleId,
          memberCount: 65,
        });

        // Reassign the rule to Matter B and pause Matter B; the older claim stays bound to Matter A.
        const proposed = unwrapSuccess(
          yield* fixture.dispatch<"automation.rule.update">({
            command: "automation.rule.update",
            expectedVersion: rule.version,
            requestId: RequestId.make("reassign-rule-to-b"),
            payload: {
              ruleId: fixture.ruleId,
              subscriptionId: fixture.subscriptionId,
              action: { ...rule.action, matterId: matterB.matterId },
            },
          }),
        );
        const pending = proposed.rule.pendingProposal!;
        unwrapSuccess(
          yield* fixture.dispatch<"automation.confirmProposal">({
            command: "automation.confirmProposal",
            expectedVersion: proposed.rule.version,
            requestId: RequestId.make("confirm-rule-to-b"),
            payload: {
              ruleId: fixture.ruleId,
              subscriptionId: fixture.subscriptionId,
              grantId: fixture.grantId,
              expectedGrantRevision: Revision.make(1),
              proposalRequestId: pending.requestId,
              proposalDigest: pending.proposalDigest,
            },
          }),
        );
        yield* changeMatter(operatorPrincipal, {
          action: "status",
          requestId: RequestId.make("pause-matter-b"),
          matterId: matterB.matterId,
          expectedVersion: matterB.version,
          status: "paused",
        });

        expect(yield* readScope(workerCaller)).toEqual({
          deliveryId,
          attemptId,
          ruleId: fixture.ruleId,
          memberCount: 65,
        });
        expect(yield* authorization.authorizeSourceRead(workerCaller, source64)).toEqual({
          decision: "allow",
          subject: "exodus",
        });

        // Pausing the frozen Matter A invalidates the older claim, and reopening does not revive it.
        const pausedA = yield* changeMatter(operatorPrincipal, {
          action: "status",
          requestId: RequestId.make("pause-matter-a"),
          matterId: matterA.matterId,
          expectedVersion: matterA.version,
          status: "paused",
        });
        expect(yield* readScope(workerCaller)).toBeUndefined();
        expect(yield* authorization.authorizeSourceRead(workerCaller, source64)).toEqual({
          decision: "deny",
          reason: "room_membership_denied",
        });

        yield* changeMatter(operatorPrincipal, {
          action: "status",
          requestId: RequestId.make("resume-matter-a"),
          matterId: matterA.matterId,
          expectedVersion: pausedA.version,
          status: "active",
        });
        expect(yield* readScope(workerCaller)).toBeUndefined();
        expect(yield* authorization.authorizeSourceRead(workerCaller, source64)).toEqual({
          decision: "deny",
          reason: "room_membership_denied",
        });
      }),
    ),
);

it.live(
  "verifies Bot project grant authority for project-scoped automation Workers",
  () =>
    withPi((pi) =>
      Effect.gen(function* () {
        const bots = yield* BotService;
        const dispatch = yield* makeCommandDispatch(operatorPrincipal);
        const execution = makeObservationExecution({ work: yield* WorkService });
        const projectId = ProjectId.make("project:auto-scope");
        yield* (yield* ProjectService).create({
          commandId: CommandId.make("create-auto-scope-project"),
          projectId,
          title: "Automation Scope Project",
          workspaceRoot: pi.cwd,
        });
        const { bot } = yield* bots.createBot({
          name: "ProjectObserver",
          identityColor: "green",
          defaultModel: { instanceId: pi.instanceId, model, effort: "off" },
        });
        unwrapSuccess(yield* grantProject("grant-auto-project", { botId: bot.botId, projectId }));

        const subscriptionId = ObservationSubscriptionId.make("sub:project-scope");
        const { subscription } = unwrapSuccess(
          yield* dispatch<"observation.subscription.create">({
            command: "observation.subscription.create",
            requestId: RequestId.make("create:project-sub"),
            payload: {
              subscriptionId,
              sourceKind: "webhook",
              targetKey: "project-hook",
              credentialScopeKey: "project-hook",
              filterDigest: "all",
              ownerKind: "project",
              ownerId: projectId,
              projectId,
            },
          }),
        );
        const grantId = AutomationGrantId.make("grant:project-scope");
        const audience = { kind: "bot_private", botId: bot.botId } as const;
        unwrapSuccess(
          yield* dispatch({
            command: "automation.putGrant",
            requestId: RequestId.make("put:project-auto-grant"),
            expectedVersion: null,
            payload: {
              grantId,
              botId: bot.botId,
              projectId,
              ceiling: {
                schemaVersion: 1,
                sourceSelectors: [{ ownerKind: "project", projectId }],
                triggers: ["webhook"],
                allowedActions: [
                  { schemaVersion: 1, executorKind: "bot_worker", toolIds: [], audience },
                ],
                allowedToolIds: [],
                runtimeCeiling: { maxRuntimeMode: "approval-required" },
                allowedAudiences: [audience],
                minIntervalMs: 0,
                quotaWindowMs: 60_000,
                maxRunsPerWindow: 10,
                maxCostUnitsPerWindow: null,
                maxConcurrency: 2,
                maxDepth: 0,
                maxFanOut: 10,
                allowWebhook: true,
                allowOfflineCatchup: false,
              },
            },
          }),
        );
        const ruleId = ObservationRuleId.make("rule:project-scope");
        unwrapSuccess(
          yield* dispatch<"automation.rule.create">({
            command: "automation.rule.create",
            requestId: RequestId.make("create:project-rule"),
            payload: {
              ruleId,
              subscriptionId,
              grantId,
              executorKind: "bot_worker",
              responsibleBotId: bot.botId,
              targetProjectId: projectId,
              workflowName: null,
              action: {
                schemaVersion: 1,
                executorKind: "bot_worker",
                subject: "Inspect project events",
                params: {},
                toolIds: [],
                audience,
              },
            },
          }),
        );
        const now = DateTime.formatIso(yield* DateTime.now);
        yield* recordObservationThroughSinkInTx({
          subscription,
          sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.webhook,
          fact: { dedupeKey: "proj-1", occurredAt: now, summary: "Project event", payload: {} },
          now,
          cursorValue: "proj-1",
          timing: { group: "proj-1", defaultWindowMs: 0 },
          coverage: {
            coverageMode: "push_stream",
            coveredFromAt: now,
            coveredThroughAt: now,
            historyGap: null,
          },
        });
        yield* drainAutomationFeed();
        const sql = yield* SqlClient.SqlClient;
        const [pending] = yield* sql<{ readonly deliveryId: ObservationDeliveryId }>`
          SELECT delivery_id AS deliveryId FROM exodus_observation_deliveries
          WHERE rule_id = ${ruleId} AND status = 'pending' LIMIT 1
        `;
        yield* sql`
          UPDATE exodus_observation_deliveries SET due_mono_ms = 0
          WHERE delivery_id = ${pending!.deliveryId}
        `;
        const childThreadId = yield* execution.dispatch(pending!.deliveryId);
        const authorization = yield* SourceAuthorization;
        const workerCaller = (yield* authorization.readLiveCallerByThread(childThreadId!))!;
        const scope = yield* readScope(workerCaller);
        expect(scope).toMatchObject({
          deliveryId: pending!.deliveryId,
          ruleId,
          memberCount: 1,
        });

        unwrapSuccess(
          yield* revokeProject("revoke-auto-project", {
            botId: bot.botId,
            projectId,
            expectedVersion: 1,
          }),
        );
        expect(yield* readScope(workerCaller)).toBeUndefined();
      }),
    ),
);

import { InternalCommandWrites } from "../../../src/execution/kernel/writeAuthority.ts";
import { expect, it } from "@effect/vitest";
import { MessageId } from "@exodus/contracts/conversation";
import { ToolId } from "@exodus/contracts/execution";
import { pinExternalMcpTask } from "../../../src/access/external-mcp/dispatch.ts";
import { makeBookMcpFixture } from "../../testkit/access/externalMcp.testkit.ts";
import { acceptMcpCalls, target, invoke } from "../../testkit/execution/workerMcp.testkit.ts";
import {
  AutomationGrantId,
  CommandId,
  IsoDateTime,
  NonNegativeInt,
  ObservationRuleId,
  ObservationSubscriptionId,
  PositiveInt,
  ProjectId,
  RequestId,
  Revision,
  SourceId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { CommandReceipt, CommandResultFor } from "@exodus/contracts/protocol/command";
import type { ObservationEvent } from "@exodus/contracts/observation";
import { BUILTIN_OBSERVATION_SOURCE_KINDS } from "@exodus/observation-core/source";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import { drainAutomationFeed } from "../../../src/automation/delivery/automationFeedConsumer.ts";
import { makeObservationExecution } from "../../../src/automation/delivery/observationExecution.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { changeMatter } from "../../../src/work/matter/matters.ts";
import { readObservationRuleInTx } from "../../../src/observation/truth/observationStore.ts";
import { RoomCrudService } from "../../../src/conversation/room/crud/roomCrudService.ts";
import * as EffectWorker from "../../../src/execution/effects/EffectWorker.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import { recordUsageCostInTx } from "../../../src/execution/usage/usageBudget.ts";
import * as EventRetention from "../../../src/platform/sqlite/EventRetention.ts";
import { recordObservationThroughSinkInTx } from "../../../src/observation/fact-sink/observationCommit.ts";
import { openObservationSourceReader } from "../../../src/observation/truth/observationSourceReader.ts";
import { openSourceReader } from "../../../src/source/reader/SourceReader.ts";
import { createFormalSource } from "../../../src/source/reader/sourceStore.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import { WorkService } from "../../../src/work/item/workService.ts";
import { readInternalReceipt } from "../../../src/protocol/command/UnifiedCommandReceiptStore.ts";
import { reconcileObservationSubscriptionsOnStartup } from "../../../src/automation/delivery/observationRecovery.ts";
import { ObservationExecutionDueHint } from "../../../src/platform/clock/SchedulerDueHints.ts";
import { workerEventEvidenceInTx } from "../../../src/work/result/workerEventEvidence.ts";
import { assessWorkerCompletion } from "../../../src/work/result/workCompletion.ts";
import { readEvent, searchEvents } from "../../../src/observation/awareness/eventLookup.ts";
import { readWorkAttemptByChildThreadInTx } from "../../../src/work/item/workStore.ts";
import { operatorPrincipal } from "../../access/session/Authorization.testkit.ts";
import { waitForExodusCommit } from "../../testkit/execution/waitForExodusCommit.testkit.ts";
import { productionPiLayer } from "../../testkit/execution/executionRuntime.testkit.ts";
import { makePiTestHarness, piTestServices } from "../../testkit/pi/piTestHarness.ts";

type Pi = Effect.Success<ReturnType<typeof makePiTestHarness>>;
const model = "local-contract/baseline";
const coalesceWindowMs = Duration.toMillis(Duration.hours(72));

const afterCoalescing = <A, E, R>(id: string, dispatch: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [delivery] = yield* sql<{ due: number | null }>`
      SELECT due_mono_ms AS due FROM exodus_observation_deliveries WHERE delivery_id = ${id}
    `;
    if (delivery?.due == null) return yield* Effect.die("Expected a queued delivery deadline");
    const elapsed = delivery.due + 1;
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => vi.spyOn(performance, "now").mockReturnValue(elapsed)),
      () => dispatch,
      (clock) => Effect.sync(() => clock.mockRestore()),
    );
  });

function success<T extends CommandReceipt>(receipt: T): CommandResultFor<T["command"]> {
  if (receipt.outcome.kind !== "success") throw new Error(JSON.stringify(receipt.outcome));
  return receipt.outcome.value as CommandResultFor<T["command"]>;
}

const withPi = <A, E, R>(test: (pi: Pi) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const pi = yield* makePiTestHarness({
      replies: [{ chunks: [{ text: "Observation checked." }] }],
    });
    yield* pi.instance.snapshot.refresh;
    expect((yield* pi.instance.snapshot.getSnapshot).status).toBe("ready");
    return yield* Effect.gen(function* () {
      yield* EffectWorker.runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
      return yield* test(pi);
    }).pipe(
      // The test builds the claim service directly, so it also needs a settings snapshot.
      Effect.provide(productionPiLayer(pi).pipe(Layer.provideMerge(ServerSettings.layerTest({})))),
    );
  }).pipe(Effect.provide(piTestServices));

const setup = Effect.fn("RoomAutomationTest.setup")(function* (
  pi: Pi,
  member: boolean,
  maxCostUnitsPerWindow: number | null = null,
  books?: ReturnType<typeof makeBookMcpFixture>,
  eventHandling?: "each" | "latest",
) {
  const bots = yield* BotService;
  const rooms = yield* RoomCrudService;
  const dispatch = yield* makeCommandDispatch(operatorPrincipal);
  const execution = makeObservationExecution({ work: yield* WorkService });
  const { bot: coordinator } = yield* bots.createBot({
    name: "Coordinator",
    identityColor: "blue",
  });
  const { bot } = yield* bots.createBot({
    name: "Observer",
    identityColor: "green",
    defaultModel: { instanceId: pi.instanceId, model, effort: "off" },
  });
  const { room } = yield* rooms.createRoom({
    name: "Observation Room",
    coordinatorBotId: coordinator.botId,
    memberBotIds: member ? [coordinator.botId, bot.botId] : [coordinator.botId],
  });
  const subscriptionId = ObservationSubscriptionId.make("room-observations");
  const { subscription } = success(
    yield* dispatch<"observation.subscription.create">({
      command: "observation.subscription.create",
      requestId: RequestId.make("subscribe-room"),
      payload: {
        subscriptionId,
        sourceKind: "webhook",
        targetKey: "room-hook",
        credentialScopeKey: "room-hook",
        filterDigest: "all",
        ownerKind: "room",
        ownerId: room.roomId,
        projectId: null,
      },
    }),
  );
  const grantId = AutomationGrantId.make("observe-room");
  const audience = { kind: "bot_private", botId: bot.botId } as const;
  const scope = { grantId, botId: bot.botId, projectId: null };
  if (books) yield* books.configure(bot.botId, true);
  const service = books ? { externalMcp: yield* pinExternalMcpTask(target) } : {};
  const toolIds = books
    ? [
        ToolId.make("tool_search"),
        ...["tool_search", "exodus_mcp_tools", "exodus_mcp_call"].map((name) =>
          ToolId.make("mcp__exodus__" + name),
        ),
      ]
    : [];
  const action = {
    schemaVersion: 1,
    executorKind: "bot_worker",
    subject: "Inspect Room observation",
    ...(eventHandling === undefined ? {} : { eventHandling }),
    params: {},
    toolIds,
    ...service,
    audience,
  } as const;
  success(
    yield* dispatch({
      command: "automation.putGrant",
      requestId: RequestId.make("grant-room-observation"),
      expectedVersion: null,
      payload: {
        ...scope,
        ceiling: {
          schemaVersion: 1,
          sourceSelectors: [{ ownerKind: "room", roomId: room.roomId }],
          triggers: ["webhook"],
          allowedActions: [
            { schemaVersion: 1, executorKind: "bot_worker", toolIds, audience, ...service },
          ],
          allowedToolIds: toolIds,
          runtimeCeiling: { maxRuntimeMode: "approval-required" },
          allowedAudiences: [audience],
          minIntervalMs: 0,
          quotaWindowMs: 60_000,
          maxRunsPerWindow: 10,
          maxCostUnitsPerWindow,
          maxConcurrency: 1,
          maxDepth: 0,
          maxFanOut: 1,
          allowWebhook: true,
          allowOfflineCatchup: false,
        },
      },
    }),
  );
  const ruleId = ObservationRuleId.make("room-observation-rule");
  const createRule = (coalesceWindowMs: number, matterId?: string, id = ruleId) =>
    dispatch<"automation.rule.create">({
      command: "automation.rule.create",
      requestId: RequestId.make(`create:${id}`),
      payload: {
        ruleId: id,
        subscriptionId,
        grantId,
        action: matterId === undefined ? action : { ...action, matterId },
        executorKind: "bot_worker",
        responsibleBotId: bot.botId,
        targetProjectId: null,
        workflowName: null,
        coalesceWindowMs: NonNegativeInt.make(coalesceWindowMs),
        quotaWindowMs: PositiveInt.make(60_000),
      },
    });
  const record = Effect.fn("RoomAutomationTest.record")(function* (
    key: string,
    defaultWindowMs = 0,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const recorded = yield* recordObservationThroughSinkInTx({
      subscription,
      sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.webhook,
      fact: { dedupeKey: key, occurredAt: now, summary: "Room observation", payload: { key } },
      now,
      cursorValue: key,
      timing: { group: key, defaultWindowMs },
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
  return {
    room,
    rooms,
    bot,
    scope,
    dispatch,
    execution,
    ruleId,
    subscriptionId,
    createRule,
    record,
  };
});

const executionDeliveries = Effect.fn("RoomAutomationTest.deliveries")(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ id: string; status: string; eventIds: string }>`
    SELECT delivery_id AS id, status, event_ids_json AS eventIds
    FROM exodus_observation_deliveries WHERE channel = 'worker_execution'
    ORDER BY rowid
  `;
});

const sourceRequest = ({ sourceRef }: ObservationEvent) => ({
  sourceRef: sourceRef.sourceId,
  revision: sourceRef.revision,
  limit: 1024,
  cursor: null,
});

it.live(
  "requires owner confirmation to move a rule and isolates pauses within a shared grant",
  () =>
    withPi((pi) =>
      Effect.gen(function* () {
        const { dispatch, createRule, scope, ruleId, subscriptionId } = yield* setup(pi, true);
        const organize = (title: string) =>
          changeMatter(operatorPrincipal, {
            action: "organize",
            requestId: RequestId.make(`organize:${title}`),
            draft: {
              text: {
                title,
                goal: "Monitor the room",
                decisions: "",
                progress: "",
                next: "",
                questions: [],
              },
              sources: [],
              documentIds: [],
            },
          });
        const a = yield* organize("Alpha");
        const b = yield* organize("Beta");
        const { rule } = success(yield* createRule(0, a.matterId));
        expect(rule.status).toBe("active");
        const move = {
          command: "automation.rule.update",
          expectedVersion: rule.version,
          requestId: RequestId.make("move-rule"),
          payload: { ruleId, subscriptionId, action: { ...rule.action, matterId: b.matterId } },
        } as const;
        const unauthenticated = yield* makeCommandDispatch();
        expect(yield* Effect.flip(unauthenticated(move))).toEqual({ _tag: "permission_denied" });
        const updated = success(yield* dispatch<"automation.rule.update">(move));
        expect(updated.approvalRequired).toBe(true);
        expect(updated.rule.action.matterId).toBe(a.matterId);
        const proposal = updated.rule.pendingProposal!;
        expect(proposal.proposedAction.matterId).toBe(b.matterId);
        const confirmation = {
          command: "automation.confirmProposal",
          requestId: RequestId.make("confirm-move"),
          expectedVersion: updated.rule.version,
          payload: {
            ruleId,
            subscriptionId,
            grantId: scope.grantId,
            expectedGrantRevision: Revision.make(1),
            proposalRequestId: proposal.requestId,
            proposalDigest: proposal.proposalDigest,
          },
        } as const;
        expect(yield* Effect.flip(unauthenticated(confirmation))).toEqual({
          _tag: "permission_denied",
        });
        const sql = yield* SqlClient.SqlClient;
        const changeProposedMatter = (id: string) => sql`
        UPDATE exodus_observation_rules SET pending_proposal_json =
          json_set(pending_proposal_json, '$.proposedAction.matterId', ${id}) WHERE rule_id=${ruleId}`;
        yield* changeProposedMatter(a.matterId);
        expect(
          (yield* dispatch<"automation.confirmProposal">({
            ...confirmation,
            requestId: RequestId.make("changed-selection"),
          })).outcome,
        ).toMatchObject({ kind: "error", error: { _tag: "target_invalidated" } });
        yield* changeProposedMatter(b.matterId);
        const confirmed = success(yield* dispatch<"automation.confirmProposal">(confirmation));
        expect((yield* readObservationRuleInTx(ruleId))?.action.matterId).toBe(b.matterId);
        success(
          yield* dispatch<"automation.rule.pause">({
            command: "automation.rule.pause",
            expectedVersion: confirmed.version,
            requestId: RequestId.make("pause-beta"),
            payload: { ruleId, subscriptionId },
          }),
        );
        const peer = (id: string, matterId?: string) =>
          createRule(0, matterId, ObservationRuleId.make(id));
        expect(success(yield* peer("alpha", a.matterId)).rule.status).toBe("active");
        expect(success(yield* peer("beta-clone", b.matterId)).approvalRequired).toBe(true);
        expect(success(yield* peer("unassigned")).approvalRequired).toBe(true);
        expect((yield* peer("missing", "missing")).outcome).toMatchObject({
          kind: "error",
          error: { _tag: "target_invalidated" },
        });
      }),
    ),
);

it.live(
  "dispatches an independently authorized MCP task from an approved automation without a parent Run",
  () =>
    Effect.gen(function* () {
      const books = makeBookMcpFixture();
      const pi = yield* makePiTestHarness({
        replies: [
          {
            chunks: [
              {
                toolCalls: [
                  { id: "search", name: "tool_search", arguments: { query: "exodus_mcp_call" } },
                ],
              },
            ],
          },
          invoke("books", target.argumentsJson),
          { chunks: [{ text: "Observation checked." }] },
        ],
      });
      yield* pi.instance.snapshot.refresh;
      yield* Effect.gen(function* () {
        yield* EffectWorker.runDaemonWithOptions({ concurrency: 2 }).pipe(Effect.forkScoped);
        const { execution, record, createRule } = yield* setup(pi, true, null, books);
        const { rule } = success(yield* createRule(0));
        expect(rule.status).toBe("active");
        yield* record("authorized-observation");
        yield* drainAutomationFeed();
        const [delivery] = yield* executionDeliveries();
        const child = yield* execution.dispatch(delivery!.id);
        if (!child) return yield* Effect.die(JSON.stringify(yield* executionDeliveries()));
        yield* Effect.promise(() =>
          expect.poll(() => pi.endpoint.requestCount, { timeout: 10000 }).toBeGreaterThanOrEqual(2),
        );
        const toolNames = (index: number) =>
          (
            pi.endpoint.requests[index]!.body as { tools?: { function: { name: string } }[] }
          ).tools?.map((tool) => tool.function.name) ?? [];
        expect(toolNames(0)).toContain("tool_search");
        expect(toolNames(0)).not.toContain("mcp__exodus__exodus_mcp_call");
        expect(toolNames(1)).toContain("mcp__exodus__exodus_mcp_call");
        yield* acceptMcpCalls(child, books, ["books"]);
        yield* Effect.promise(() =>
          expect.poll(() => pi.endpoint.requestCount, { timeout: 10000 }).toBe(3),
        );
        expect(pi.endpoint.requests[2]!.rawBody).toContain("catalog-result");
        expect(books.calls).toBe(1);
      }).pipe(
        Effect.provide(
          productionPiLayer(pi, { externalMcp: books.io }).pipe(
            Layer.provideMerge(ServerSettings.layerTest({})),
          ),
        ),
      );
    }).pipe(Effect.provide(piTestServices)),
);

it.live.each(["each", "latest"] as const)(
  "requires complete event pages and a report for %s",
  (mode) =>
    withPi((pi) =>
      Effect.gen(function* () {
        const { createRule, record, execution } = yield* setup(pi, true, null, undefined, mode);
        expect(success(yield* createRule(mode === "each" ? coalesceWindowMs : 0)).rule.status).toBe(
          "active",
        );
        if (mode === "each") {
          for (let i = 0; i < 64; i++) yield* record(`passed-${i}`);
        }
        const fact = yield* record("failed");
        yield* drainAutomationFeed();
        const [delivery] = yield* executionDeliveries();
        const child = yield* afterCoalescing(delivery!.id, execution.dispatch(delivery!.id));
        const auth = yield* SourceAuthorization;
        const caller = yield* auth.readLiveCallerByThread(child!);
        const attempt = yield* readWorkAttemptByChildThreadInTx(child!);
        const evidence = workerEventEvidenceInTx(delivery!.id, attempt!.attemptId, child!);
        const report =
          '```work-result\n{"status":"completed","artifacts":[],"unfinishedItems":[]}\n```';
        const assess = Effect.fn("EventTest.assess")(function* (text = report) {
          return (yield* assessWorkerCompletion({
            text,
            eventEvidence: yield* evidence,
            required: [],
            verifyArtifact: () => Effect.die("no artifact"),
          })).outcome;
        });
        const page = yield* searchEvents(caller!, { limit: 64 });
        expect(page.items).toHaveLength(mode === "each" ? 64 : 1);
        if (mode === "each") {
          for (const { eventId, revision } of page.items) {
            expect((yield* readEvent(caller!, { eventId, revision })).status).toBe("ok");
          }
          const tail = yield* searchEvents(caller!, { cursor: page.nextCursor! });
          expect(tail.items.map((item) => item.eventId)).toEqual([fact.eventId]);
        }
        expect(yield* assess()).toBe("failed");
        const request = { eventId: fact.eventId, revision: fact.sourceRef.revision };
        const first = yield* readEvent(caller!, { ...request, limit: 2 });
        expect(first.nextCursor).toBeTruthy();
        expect(yield* assess()).toBe("failed");
        const resume = Effect.fn("EventTest.resume")(function* () {
          return (yield* searchEvents(caller!, page.nextCursor ? { cursor: page.nextCursor } : {}))
            .items[0]?.resumeCursor;
        });
        expect(yield* resume()).toBe(first.nextCursor);
        const last = yield* readEvent(caller!, { ...request, cursor: (yield* resume())! });
        expect(last).toMatchObject({ status: "ok", nextCursor: null });
        expect(first.text! + last.text!).toContain("failed");
        expect(yield* assess("done")).toBe("failed");
        expect(yield* assess()).toBe("completed");
        yield* readEvent(caller!, { ...request, limit: 2 });
        expect(yield* resume()).toBeNull();
        yield* record("more recent");
        expect(yield* assess()).toBe(mode === "latest" ? "failed" : "completed");
      }),
    ),
);

it.live.each(["member removal", "grant revocation", "Bot archive"] as const)(
  "claims Room facts after approval and revokes the Worker's scoped read on %s",
  (revocation) =>
    withPi((pi) =>
      Effect.gen(function* () {
        const fixture = yield* setup(pi, false);
        const { room, rooms, bot, scope, dispatch, execution, record, createRule } = fixture;
        const unrelated = yield* record("unclaimed Room fact");
        yield* drainAutomationFeed();
        const { rule } = success(yield* createRule(0));
        expect(rule.status).toBe("awaiting_approval");
        const proposal = rule.pendingProposal!;
        const confirm = (requestId: string) =>
          dispatch<"automation.confirmProposal">({
            command: "automation.confirmProposal",
            requestId: RequestId.make(requestId),
            expectedVersion: rule.version,
            payload: {
              subscriptionId: rule.subscriptionId,
              ruleId: rule.ruleId,
              grantId: scope.grantId,
              expectedGrantRevision: Revision.make(1),
              proposalDigest: proposal.proposalDigest,
              proposalRequestId: proposal.requestId,
            },
          });
        expect((yield* confirm("confirm-without-membership")).outcome).toEqual({
          kind: "error",
          error: { _tag: "permission_denied" },
        });
        const joined = yield* rooms.addMember({
          roomId: room.roomId,
          botId: bot.botId,
          expectedRevision: room.revision,
        });
        success(yield* confirm("confirm-with-membership"));

        const fact = yield* record("claimed Room fact");
        yield* drainAutomationFeed();
        const [delivery] = yield* executionDeliveries();
        expect(delivery).toMatchObject({
          status: "pending",
          eventIds: JSON.stringify([fact.eventId]),
        });
        const threadId = yield* execution.dispatch(delivery!.id);
        if (threadId === undefined) throw new Error(JSON.stringify(yield* executionDeliveries()));
        const authorization = yield* SourceAuthorization;
        const caller = yield* authorization.readLiveCallerByThread(threadId);
        expect(caller?.kind).toBe("ephemeral_worker");
        const reader = yield* openObservationSourceReader(caller!);
        yield* Effect.promise(() =>
          expect.poll(() => pi.endpoint.requestCount, { timeout: 10_000 }).toBe(1),
        );
        expect(yield* reader.read(sourceRequest(fact))).toMatchObject({
          kind: "page",
          text: JSON.stringify({ key: "claimed Room fact" }),
        });
        expect(yield* reader.read(sourceRequest(unrelated))).toEqual({ kind: "unauthorized" });
        const history = {
          sourceId: SourceId.make("unrelated-room-message"),
          revision: Revision.make(1),
          owner: { kind: "room", roomId: room.roomId },
          locator: {
            kind: "room_message",
            roomId: room.roomId,
            messageId: MessageId.make("room-message"),
          },
          author: { kind: "user" },
          digest: "room-history-digest",
          publicationStatus: "committed",
          createdAt: IsoDateTime.make(fact.createdAt),
        } as const;
        yield* createFormalSource(history);
        const historyReader = yield* openSourceReader({
          caller: caller!,
          readBodyPage: () => Effect.die("The Worker must not reach the Room message body"),
        });
        expect(
          yield* historyReader.read({
            sourceRef: history.sourceId,
            revision: history.revision,
            limit: 1024,
            cursor: null,
          }),
        ).toEqual({ kind: "unauthorized" });

        const pendingFact = yield* record("queued while member", coalesceWindowMs);
        yield* drainAutomationFeed();
        const [, pending] = yield* executionDeliveries();
        expect(pending).toMatchObject({
          status: "pending",
          eventIds: JSON.stringify([pendingFact.eventId]),
        });
        switch (revocation) {
          case "member removal":
            yield* rooms.removeMember({
              roomId: room.roomId,
              botId: bot.botId,
              expectedRevision: joined.room.revision,
            });
            break;
          case "grant revocation":
            success(
              yield* dispatch({
                command: "automation.revokeGrant",
                requestId: RequestId.make("revoke-room-grant"),
                expectedVersion: Revision.make(1),
                payload: scope,
              }),
            );
            break;
          case "Bot archive": {
            const sql = yield* SqlClient.SqlClient;
            yield* waitForExodusCommit(
              sql<{ status: string }>`
                SELECT w.status FROM exodus_work_items w
                JOIN exodus_work_attempts a ON a.work_item_id = w.work_item_id
                WHERE a.child_thread_id = ${threadId}
              `,
              (rows) => rows[0]?.status === "completed",
              "10 seconds",
            );
            success(
              yield* dispatch({
                command: "bot.archive",
                requestId: RequestId.make("archive-room-bot"),
                payload: { botId: bot.botId },
              }),
            );
            break;
          }
        }
        expect(yield* reader.read(sourceRequest(fact))).toEqual({ kind: "unauthorized" });
        yield* afterCoalescing(pending!.id, execution.dispatch(pending!.id));
        expect((yield* executionDeliveries()).map(({ status }) => status)).toEqual([
          "admitted",
          "denied_auth",
        ]);
        expect(pi.endpoint.requestCount).toBe(1);
      }),
    ),
);

it.live(
  "delivers post-resume facts after projection maintenance without backfilling paused facts",
  () =>
    withPi((pi) =>
      Effect.gen(function* () {
        const { dispatch, execution, ruleId, subscriptionId, createRule, record } = yield* setup(
          pi,
          true,
        );
        const { rule } = success(yield* createRule(coalesceWindowMs));
        expect(rule.status).toBe("active");
        const payload = { subscriptionId, ruleId };
        const { rule: paused } = success(
          yield* dispatch<"automation.rule.pause">({
            command: "automation.rule.pause",
            requestId: RequestId.make("pause-room-rule"),
            expectedVersion: rule.version,
            payload,
          }),
        );
        const duringPause = yield* record("during pause");
        yield* drainAutomationFeed();
        const [withheld] = yield* executionDeliveries();
        expect(withheld).toMatchObject({
          status: "withheld_rule_paused",
          eventIds: JSON.stringify([duringPause.eventId]),
        });
        const { rule: resumed } = success(
          yield* dispatch<"automation.rule.resume">({
            command: "automation.rule.resume",
            requestId: RequestId.make("resume-room-rule"),
            expectedVersion: paused.version,
            payload,
          }),
        );
        expect(resumed.resumeAfterSequence).toBeGreaterThan(0);
        const first = yield* record("post-resume, queued before pruning");
        yield* drainAutomationFeed();
        const [, queued] = yield* executionDeliveries();
        expect(queued).toMatchObject({
          status: "pending",
          eventIds: JSON.stringify([first.eventId]),
        });
        const second = yield* record("post-resume, queued after pruning");
        const sql = yield* SqlClient.SqlClient;
        const ids = [first.eventId, second.eventId, duringPause.eventId];
        const projectedFacts = sql`
        SELECT sequence FROM exodus_domain_events
        WHERE aggregate_kind = 'exodus_observation'
          AND json_extract(payload_json, '$.entity.entity') = 'event'
          AND json_extract(payload_json, '$.entity.value.eventId') IN ${sql.in(ids)}
      `;
        expect(yield* projectedFacts).toHaveLength(3);
        const projectId = ProjectId.make("maintenance-checkpoint");
        yield* (yield* ProjectService).create({
          commandId: CommandId.make("create-checkpoint-project"),
          projectId,
          title: "Projection checkpoint",
          workspaceRoot: pi.cwd,
        });
        yield* (yield* InternalCommandWrites)({
          type: "thread.create",
          commandId: CommandId.make("project-after-observations"),
          projectId,
          threadId: ThreadId.make("maintenance-checkpoint"),
          title: "Advance the thread projection",
          modelSelection: { instanceId: pi.instanceId, model },
          runtimeMode: "approval-required",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });

        const now = yield* Clock.currentTimeMillis;
        yield* Effect.gen(function* () {
          const maintenance = yield* EventRetention.EventRetention;
          yield* TestClock.setTime(now);
          yield* maintenance.pruneEventStore();
          yield* TestClock.adjust(coalesceWindowMs);
          expect((yield* maintenance.pruneEventStore()).deletedEventCount).toBeGreaterThanOrEqual(
            3,
          );
        }).pipe(Effect.provide([TestClock.layer(), EventRetention.layer]));
        expect(yield* projectedFacts).toEqual([]);
        expect(
          yield* sql`SELECT event_id FROM exodus_observation_events WHERE event_id IN ${sql.in(ids)}`,
        ).toHaveLength(3);

        yield* drainAutomationFeed();
        expect(yield* executionDeliveries()).toEqual([
          withheld,
          {
            id: queued!.id,
            status: "pending",
            eventIds: JSON.stringify([first.eventId, second.eventId]),
          },
        ]);
        yield* afterCoalescing(queued!.id, execution.dispatch(queued!.id));
        expect(yield* executionDeliveries()).toEqual([
          withheld,
          {
            id: queued!.id,
            status: "admitted",
            eventIds: JSON.stringify([first.eventId, second.eventId]),
          },
        ]);
        yield* Effect.promise(() =>
          expect.poll(() => pi.endpoint.requestCount, { timeout: 10_000 }).toBe(1),
        );
      }),
    ),
);

it.live.each([
  { costUnits: 9, expectedReason: null },
  { costUnits: 10, expectedReason: "The configured cost limit is exhausted" },
  {
    costUnits: null,
    expectedReason: "Recorded usage has an unknown cost, so the limit cannot be confirmed",
  },
])(
  "enforces the Automation ceiling against Bot-wide spend: $costUnits",
  ({ costUnits, expectedReason }) =>
    withPi((pi) =>
      Effect.gen(function* () {
        const { bot, createRule, record, execution } = yield* setup(pi, true, 10);
        // Direct-chat spend is deliberately not linked to this delivery or to a Worker attempt.
        yield* recordUsageCostInTx({
          runId: "synthetic-direct-chat",
          attemptId: "",
          botId: bot.botId,
          providerInstanceId: pi.instanceId,
          occurredAt: DateTime.formatIso(yield* DateTime.now),
          inputTokens: 31,
          outputTokens: 7,
          costUnits,
          costState: costUnits === null ? "unknown" : "known",
          tokenState: "known",
        });
        const { rule } = success(yield* createRule(0));
        expect(rule.status).toBe("active");
        const fact = yield* record("budget-controlled-fact");
        yield* drainAutomationFeed();
        const [delivery] = yield* executionDeliveries();
        expect(delivery).toMatchObject({
          status: "pending",
          eventIds: JSON.stringify([fact.eventId]),
        });
        const dispatched = yield* execution.dispatch(delivery!.id);
        const sql = yield* SqlClient.SqlClient;
        const [row] = yield* sql<{ status: string; reason: string | null }>`
        SELECT status, reason FROM exodus_observation_deliveries WHERE delivery_id = ${delivery!.id}
      `;
        const [worker] = yield* sql<{ n: number }>`
        SELECT COUNT(*) AS n FROM exodus_work_items WHERE origin_delivery_id = ${delivery!.id}
      `;
        if (expectedReason === null) {
          expect(dispatched, JSON.stringify({ row, worker })).toBeDefined();
          expect(row?.status).toBe("admitted");
          expect(worker?.n).toBe(1);
          yield* Effect.promise(() =>
            expect.poll(() => pi.endpoint.requestCount, { timeout: 10_000 }).toBe(1),
          );
        } else {
          expect(dispatched).toBeUndefined();
          expect(row).toEqual({ status: "pending", reason: expectedReason });
          expect(worker?.n).toBe(0);
          expect(pi.endpoint.requestCount).toBe(0);
        }
      }),
    ),
);

it.live(
  "rolls back a real Worker admission race without a receipt then admits once after settlement",
  () =>
    withPi((pi) =>
      Effect.gen(function* () {
        const { bot, createRule, record } = yield* setup(pi, true, 10);
        const work = yield* WorkService;
        const sql = yield* SqlClient.SqlClient;
        const runUsage = {
          runId: "usage-race-before-admission",
          attemptId: "",
          botId: bot.botId,
          providerInstanceId: pi.instanceId,
          occurredAt: DateTime.formatIso(yield* DateTime.now),
          inputTokens: null,
          outputTokens: null,
          tokenState: "unknown" as const,
        };
        const requests: RequestId[] = [];
        const execution = makeObservationExecution({
          work: {
            startWorker: (request, actor, options) =>
              Effect.gen(function* () {
                requests.push(request.requestId);
                if (requests.length === 1)
                  yield* recordUsageCostInTx({
                    ...runUsage,
                    costUnits: null,
                    costState: "unknown",
                  }).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie);
                const receipt = yield* work.startWorker(request, actor, options);
                // The second actual admission commits, but its caller loses the
                // response. Recovery must use the original receipt and claim.
                if (receipt.outcome.kind === "success")
                  return yield* Effect.fail({
                    _tag: "unknown_outcome",
                    requestId: request.requestId,
                  } as const);
                return receipt;
              }),
          },
        });
        expect(success(yield* createRule(coalesceWindowMs)).rule.status).toBe("active");
        yield* record("budget-race");
        yield* drainAutomationFeed();
        const [delivery] = yield* executionDeliveries();
        const key = RequestId.make("observation:" + delivery!.id);
        const beforeDispatch = yield* sql<{ count: number }>`
        SELECT count(*) AS count FROM exodus_effect_outbox WHERE effect_type = 'exodus.native.dispatch'
      `;
        // Keep the real background scheduler parked until this controlled
        // dispatch crosses the original collection boundary.
        yield* afterCoalescing(delivery!.id, execution.dispatch(delivery!.id));
        expect(requests).toEqual([key]);
        expect(yield* readInternalReceipt(sql, key)).toBeUndefined();
        expect(
          yield* sql`
        SELECT status, claim_generation FROM exodus_observation_deliveries WHERE delivery_id = ${delivery!.id}
      `,
        ).toEqual([{ status: "pending", claim_generation: null }]);
        expect(
          yield* sql`
        SELECT work_item_id FROM exodus_work_items WHERE origin_delivery_id = ${delivery!.id}
      `,
        ).toHaveLength(0);
        expect(
          yield* sql`
        SELECT count(*) AS count FROM exodus_effect_outbox WHERE effect_type = 'exodus.native.dispatch'
      `,
        ).toEqual(beforeDispatch);
        expect(pi.endpoint.requestCount).toBe(0);

        const hint = yield* ObservationExecutionDueHint;
        if (hint !== undefined) {
          const run = Effect.runPromiseWith(yield* Effect.context());
          yield* Effect.promise(() =>
            expect
              .poll(() => run(Effect.flatMap(Clock.currentTimeMillis, hint.isIdle)), {
                timeout: 5_000,
              })
              .toBe(true),
          );
        }
        // The regular event-driven wake has independent coverage. In this
        // race fixture dispatch manually to intercept this exact response,
        // without racing the real background scheduler for the same receipt.
        yield* recordUsageCostInTx({ ...runUsage, costUnits: 1, costState: "known" }).pipe(
          Effect.provideService(ObservationExecutionDueHint, undefined),
        );
        yield* execution.dispatch(delivery!.id);
        expect(requests).toEqual([key, key]);
        expect((yield* readInternalReceipt(sql, key))?.receipt.outcome.kind).toBe("success");
        yield* reconcileObservationSubscriptionsOnStartup(DateTime.formatIso(yield* DateTime.now));
        yield* execution.dispatch(delivery!.id);
        expect(requests).toEqual([key, key]);
        expect((yield* executionDeliveries())[0]?.status).toBe("admitted");
        expect(
          yield* sql`
        SELECT attempt.attempt_id FROM exodus_work_items work
        JOIN exodus_work_attempts attempt ON attempt.work_item_id = work.work_item_id
        WHERE work.origin_delivery_id = ${delivery!.id}
      `,
        ).toHaveLength(1);
        yield* Effect.promise(() =>
          expect.poll(() => pi.endpoint.requestCount, { timeout: 10_000 }).toBe(1),
        );
      }),
    ),
);

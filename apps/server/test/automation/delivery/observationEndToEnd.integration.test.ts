import {
  EventSearchResult as EventSearchToolResult,
  EventReadResult as EventReadToolResult,
} from "@exodus/contracts/observation";
import { RichViewId } from "@exodus/contracts/content";
import { canonicalJsonDigest } from "../../../src/protocol/command/UnifiedCommandReceiptStore.ts";
import { AutomationDraftDecisionResult } from "@exodus/contracts/automation";
import { CommandAdmission } from "../../../src/execution/binding/CommandAdmission.ts";
import {
  activateAutomationDraft,
  validateDraftOwner,
} from "../../../src/automation/rule/automationDraftActivation.ts";
import { prepareDraftData } from "../../../src/automation/rule/automationDraftSource.ts";
import { makeObservationExecution } from "../../../src/automation/delivery/observationExecution.ts";
import { InternalCommandWrites } from "../../../src/execution/kernel/writeAuthority.ts";
import * as Stream from "effect/Stream";
import { AuthorizedObservationWorkflow } from "../../../src/observation/fact-sink/workflowAdmissionPort.ts";
import { compileWorkflowPlan } from "../../../src/workflow/definition/plan.ts";
import { webhookSourceDefinition } from "@exodus/connector-webhook/definition";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  type ConversationId,
  EntityVersion,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  BindingId,
  BotId,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
  type SourceId,
  WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import type { MatterChangeResult, MatterDraft } from "@exodus/contracts/work";
import {
  IssueTrackerKind,
  SourceControlProviderKind,
  type PullRequestSummary,
} from "@exodus/contracts/workspace";
import { GrantBotProjectCommand, RevokeBotProjectCommand } from "@exodus/contracts/access";
import {
  THIN_OBSERVATION_WAKE_MAX_REFS,
  ThinObservationWakeHeader,
  type ObservationEvent,
  type ObservationRule,
} from "@exodus/contracts/observation";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";

import * as EffectWorker from "../../../src/execution/effects/EffectWorker.ts";
import { PeerLinks } from "../../../src/host/connection/peer/PeerLinks.ts";
import { PeerMcpClient } from "../../../src/host/connection/peer/PeerMcpClient.ts";
import * as ObservationFactSinkLive from "../../../src/observation/fact-sink/ObservationFactSinkLive.ts";
import * as EventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import { layerReaderDatabase } from "../../testkit/sqlite/SqliteRouting.ts";
import { seedObservationProject } from "../../observation/truth/observationLedger.testkit.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import * as PullRequestSharedObservation from "../../../src/workspace/source-control/pull-request/observation/PullRequestSharedObservation.ts";
import { pullRequestSharedReadKey } from "../../../src/workspace/source-control/pull-request/core/pullRequestSyncKey.ts";
import * as Scheduler from "../../../src/platform/clock/Scheduler.ts";
import { ObservationExecutionDueHint } from "../../../src/platform/clock/SchedulerDueHints.ts";
import { layerTest as workflowSettings } from "../../../src/host/settings/serverSettings.ts";
import * as WorkflowAgentThreads from "../../../src/workflow/step/WorkflowAgentThreads.ts";
import { WorkflowAgents } from "../../../src/workflow/step/WorkflowAgents.ts";
import * as WorkflowEngine from "../../../src/workflow/run/WorkflowEngine.ts";
import * as WorkflowForge from "../../../src/workflow/observation/WorkflowForge.ts";
import * as WorkflowRuntime from "../../../src/workflow/run/WorkflowRuntime.ts";
import { initialOpenedCursorCoverage, Workflows } from "../../../src/workflow/run/Workflows.ts";
import * as WorkflowStore from "../../../src/workflow/run/WorkflowStore.ts";
import { issues, pullRequests } from "../../../src/workflow/observation/forgeApi.ts";
import { workflow } from "../../../src/workflow/definition/workflow.ts";
import { agent } from "../../../src/workflow/step/workflowAgent.ts";
import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { readCurrentMainBindingInTx } from "../../../src/conversation/main/mainStore.ts";
import { MainService } from "../../../src/conversation/main/MainService.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { operatorPrincipal } from "../../access/session/Authorization.testkit.ts";
import * as MilestoneDeepLink from "../../../src/observation/awareness/milestoneDeepLink.ts";
import { lookupFormalSource } from "../../../src/source/reader/SourceReader.ts";
import { readWorkAttemptInTx, readWorkItemInTx } from "../../../src/work/item/workStore.ts";
import { changeMatter, queryMatters } from "../../../src/work/matter/matters.ts";
import { productionPiLayer } from "../../testkit/execution/executionRuntime.testkit.ts";
import { declaredMainTools, mainToolResult } from "../../testkit/model/installedMainTools.ts";
import {
  startLocalModelEndpoint,
  type ModelReply,
} from "../../testkit/model/localModelEndpoint.ts";
import { makePiTestHarness, piTestServices } from "../../testkit/pi/piTestHarness.ts";
import * as UsageAttribution from "../../../src/execution/usage/UsageAttribution.ts";
import { RoomCrudService } from "../../../src/conversation/room/crud/roomCrudService.ts";
import { openObservationSourceReader } from "../../../src/observation/truth/observationSourceReader.ts";
import {
  createRuleInTx,
  createSubscriptionInTx,
  readCursorInTx,
  readSubscriptionInTx,
} from "../../../src/observation/truth/observationStore.ts";
import {
  layerObservationSchedulerHints,
  ScheduleDueHint,
} from "../../../src/observation/subscription/ScheduleDueHint.ts";
import { makeScheduledObservation } from "../../../src/automation/delivery/scheduledObservation.ts";
import { drainAutomationFeed } from "../../../src/automation/delivery/automationFeedConsumer.ts";
import { grantObservationWorker } from "./observationWorker.testkit.ts";
import {
  ingestFirstClassWebhook,
  recordScheduledObservationInTx,
  webhookCredentialScopeKey,
} from "../../../src/automation/delivery/webhookObservation.ts";
import { ProjectionStoreV2 } from "../../../src/execution/projection/ProjectionStore.ts";

const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const nowIso = Effect.map(DateTime.now, DateTime.formatIso);
type Pi = Effect.Success<ReturnType<typeof makePiTestHarness>>;
const model = "local-contract/baseline";
const done = { chunks: [{ text: "Observation checked." }] };
const userText = "Ordinary conversation with no observation request.";
const encodeAutomationDecision = Schema.encodeEffect(
  Schema.toCodecJson(AutomationDraftDecisionResult),
);
const decodeAutomationDecision = Schema.decodeUnknownEffect(AutomationDraftDecisionResult);
const decodeWake = Schema.decodeUnknownSync(Schema.fromJsonString(ThinObservationWakeHeader));

const until = <A, E, R>(read: Effect.Effect<A, E, R>, ready: (value: A) => boolean) =>
  Effect.gen(function* () {
    // oxlint-disable-next-line exodus/no-manual-effect-runtime-in-tests -- Bridge Vitest's polling callback to the same scoped SQLite services for persisted rows with no subscription API.
    const run = Effect.runPromiseWith(yield* Effect.context<R>());
    yield* Effect.promise(() => expect.poll(() => run(read), { timeout: 25_000 }).toSatisfy(ready));
    return yield* read;
  });

const subscribe = (
  id: string,
  now: string,
  projectId: ProjectId | null,
  schedule?: { readonly first: string },
) =>
  createSubscriptionInTx({
    subscriptionId: ObservationSubscriptionId.make(id),
    sourceKind: schedule === undefined ? "webhook" : "schedule",
    targetKey: id,
    credentialScopeKey: projectId ?? "user:personal",
    filterDigest: "all",
    ownerKind: projectId === null ? "user_private" : "project",
    ownerId: projectId ?? "user",
    projectId,
    exclusiveBotId: null,
    schedule: schedule === undefined ? null : { type: "interval", everyMs: 60_000 },
    nextDueAt: schedule?.first ?? null,
    status: "active",
    createdAt: now,
    updatedAt: now,
  });

it.effect(
  "reopens the SQLite database and recovers botless scheduled facts with zero model requests",
  () =>
    Effect.gen(function* () {
      const start = Date.parse("2026-11-26T00:00:00Z");
      yield* TestClock.setTime(start);
      const endpoint = yield* Effect.acquireDisposable(
        Effect.promise(() => startLocalModelEndpoint()),
      );
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "observation-restart-" });
      const database = Sqlite.layerFromPath(path.join(directory, "observation.sqlite"));
      const runtime = Layer.mergeAll(
        Scheduler.layer,
        UsageAttribution.layer,
        layerObservationSchedulerHints,
      ).pipe(Layer.provideMerge(database));
      const id = ObservationSubscriptionId.make("scheduled-facts");
      yield* Effect.gen(function* () {
        yield* subscribe(id, iso(start), null, { first: iso(start + 60_000) });
        yield* makeScheduledObservation().register;
        const dueHint = yield* ScheduleDueHint;
        yield* TestClock.withLive(
          until(
            Effect.sync(() => dueHint?.peekDueAtMs()),
            (due) => due === start + 60_000,
          ),
        );
        yield* TestClock.adjust("65 seconds");
        yield* TestClock.withLive(
          until(readCursorInTx(id), (cursor) => cursor?.cursorValue === iso(start + 60_000)),
        );
      }).pipe(Effect.provide(runtime), Effect.scoped);

      yield* TestClock.setTime(start + 180_000);
      yield* Effect.gen(function* () {
        yield* makeScheduledObservation({ startupAt: iso(start + 180_000) }).register;
        yield* TestClock.adjust("5 seconds");
        yield* TestClock.withLive(
          until(readCursorInTx(id), (cursor) => cursor?.cursorValue === iso(start + 180_000)),
        );
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<{
          sourceId: ObservationEvent["sourceRef"]["sourceId"];
          due: string;
        }>`
        SELECT source_id AS sourceId, dedupe_key AS due FROM exodus_observation_events
        ORDER BY occurred_at
      `;
        expect(rows.map(({ due }) => due)).toEqual([1, 2, 3].map((n) => iso(start + n * 60_000)));
        expect(new Set(rows.map(({ sourceId }) => sourceId)).size).toBe(3);
        for (const { sourceId } of rows) {
          const source = yield* lookupFormalSource(sourceId);
          expect(source?.locator).toMatchObject({ kind: "environment_event", subscriptionId: id });
          expect(source?.owner).toEqual({ kind: "user_private" });
        }
        expect(
          (yield* (yield* UsageAttribution.UsageAttribution).queryAttributedUsage()).entries,
        ).toEqual([]);
        expect(endpoint.requestCount).toBe(0);
      }).pipe(Effect.provide(runtime), Effect.scoped);
    }).pipe(Effect.provide(piTestServices)),
);

const observationMain = Effect.fn("ObservationFixture.main")(function* (pi: Pi) {
  const bots = yield* BotService;
  const projects = yield* ProjectService;
  const dispatch = yield* makeCommandDispatch(operatorPrincipal);
  const orchestrator = yield* InternalCommandWrites;
  const sql = yield* SqlClient.SqlClient;
  const projectId = ProjectId.make("project:observations");
  const threadId = ThreadId.make("thread:observations");
  const bindingId = BindingId.make("binding:observations");
  const now = yield* nowIso;
  yield* projects.create({
    commandId: CommandId.make("create-observation-project"),
    projectId,
    title: "Observation project",
    workspaceRoot: pi.cwd,
  });
  const { bot, mainConversation } = yield* bots.createBot({
    name: "Observer",
    identityColor: "green",
    defaultModel: { instanceId: pi.instanceId, model, effort: "off" },
  });
  const botId = bot.botId;
  const conversationId = mainConversation.conversationId;
  const grant = Effect.fn("ObservationFixture.grant")(function* (
    command: typeof GrantBotProjectCommand | typeof RevokeBotProjectCommand,
  ) {
    const requestId = RequestId.make(command);
    const payload = { botId, projectId, reason: "Observation fixture" };
    const receipt =
      command === GrantBotProjectCommand
        ? yield* dispatch({ requestId, command, expectedVersion: null, payload })
        : yield* dispatch({ requestId, command, expectedVersion: Revision.make(1), payload });
    expect(receipt.outcome.kind).toBe("success");
    return receipt;
  });
  yield* grant(GrantBotProjectCommand);
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd,
      thread_id, status, version, created_at, updated_at
    ) VALUES (${bindingId}, ${conversationId}, ${botId}, 'bot_main', 1, ${projectId},
      ${pi.cwd}, ${threadId}, 'valid', 1, ${now}, ${now})
  `;
  yield* sql`
    INSERT INTO exodus_current_bindings (binding_id, conversation_id, bot_id, binding_kind, version, updated_at)
    VALUES (${bindingId}, ${conversationId}, ${botId}, 'bot_main', 1, ${now})
  `;
  yield* orchestrator({
    type: "thread.create",
    commandId: CommandId.make("create-observation-thread"),
    threadId,
    projectId,
    title: "Observation Main",
    modelSelection: {
      instanceId: pi.instanceId,
      model,
      options: [{ id: "thinking", value: "off" }],
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  const authorization = yield* SourceAuthorization;
  const caller = yield* authorization.readLiveCallerByThread(threadId);
  expect(caller).toBeDefined();
  return {
    botId,
    conversationId,
    projectId,
    threadId,
    bindingId,
    caller: caller!,
    grant,
    dispatch,
  };
});

type Main = Effect.Success<ReturnType<typeof observationMain>>;
const addRule = Effect.fn("ObservationFixture.addRule")(function* (
  subscriptionId: ObservationSubscriptionId,
  target: Main,
  options: Partial<ObservationRule> = {},
) {
  const now = yield* nowIso;
  const reportTarget =
    options.reportTargetConversationId ?? options.action?.reportTargetConversationId ?? null;
  const { grantId, audience } = yield* grantObservationWorker({
    id: `grant:${subscriptionId}`,
    botId: target.botId,
    projectId: target.projectId,
    triggers: ["webhook"],
    allowOfflineCatchup: options.offlineCatchupEnabled ?? false,
    ...(reportTarget === null ? {} : { allowedReportConversationIds: [reportTarget] }),
  });
  return yield* createRuleInTx({
    ruleId: ObservationRuleId.make(subscriptionId),
    subscriptionId,
    executorKind: "bot_worker",
    responsibleBotId: target.botId,
    targetProjectId: target.projectId,
    workflowName: null,
    creatorKind: "user",
    grantId,
    grantRevision: Revision.make(1),
    action: {
      schemaVersion: 1,
      executorKind: "bot_worker",
      subject: "Inspect observation",
      params: {},
      toolIds: [],
      audience,
      ...(reportTarget === null ? {} : { reportTargetConversationId: reportTarget }),
    },
    pendingProposal: null,
    resumeAfterSequence: null,
    coalesceWindowMs: 1_000,
    offlineCatchupEnabled: false,
    maxWakesPerWindow: 10,
    quotaWindowMs: 60_000,
    status: "active",
    createdAt: now,
    updatedAt: now,
    ...options,
  });
});

const wakeStates = (id: ObservationSubscriptionId) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql<{
        deliveryId: string;
        ruleId: string | null;
        status: string;
        executionRef: string | null;
        eventIds: string;
      }>`
    SELECT delivery_id AS deliveryId, rule_id AS ruleId, status, execution_ref AS executionRef,
      event_ids_json AS eventIds
    FROM exodus_observation_deliveries
    WHERE subscription_id = ${id} AND channel = 'worker_execution' ORDER BY rowid
  `,
  );

const waitForWake = (id: ObservationSubscriptionId, states: string[]) =>
  until(
    wakeStates(id),
    (rows) =>
      rows.length >= states.length &&
      rows.every(({ status }) => status !== "pending" && status !== "unknown"),
  ).pipe(
    Effect.tap((rows) =>
      Effect.sync(() => expect(rows.map(({ status }) => status)).toEqual(states)),
    ),
  );

const waitForRequest = (pi: Pi, count: number) =>
  until(
    Effect.sync(() => pi.endpoint.requestCount),
    (actual) => actual >= count,
  ).pipe(
    Effect.map((actual) => {
      expect(actual).toBe(count);
      return pi.endpoint.requests[count - 1]!;
    }),
  );

const unwrapAttributedText = (text: string): string => {
  const start = text.indexOf('{"author":');
  if (start < 0) return text;
  const end = text.lastIndexOf("}");
  if (end <= start) return text;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as { readonly text?: unknown };
    return typeof parsed.text === "string" ? parsed.text : text;
  } catch {
    return text;
  }
};

const assertThinWake = (
  request: Pi["endpoint"]["requests"][number],
  subscriptionId: ObservationSubscriptionId,
  events: readonly Pick<ObservationEvent, "eventId" | "sourceRef">[],
  forbidden: readonly string[],
) => {
  const data = request.body as {
    messages: ReadonlyArray<{ role: string; content: string | ReadonlyArray<{ text?: string }> }>;
  };
  const messages = data.messages
    .filter(({ role }) => role === "user")
    .flatMap(({ content }) =>
      typeof content === "string" ? [content] : content.flatMap(({ text }) => text ?? []),
    );
  const candidates = messages.filter((text) =>
    events.every(({ eventId }) => text.includes(eventId)),
  );
  expect(candidates).toHaveLength(1);
  const body = unwrapAttributedText(candidates[0]!);
  const headerStart = body.indexOf(JSON.stringify({ subscriptionId }).slice(0, -1));
  expect(headerStart).toBeGreaterThanOrEqual(0);
  const header = decodeWake(body.slice(headerStart).split("\n\nGoal: ", 1)[0]!.trim(), {
    onExcessProperty: "error",
  });
  expect(header.subscriptionId).toBe(subscriptionId);
  expect(header.eventIds).toEqual(events.map(({ eventId }) => eventId));
  expect(header.sourceRefs).toEqual(events.map(({ sourceRef }) => sourceRef));
  for (const value of forbidden) expect(request.rawBody).not.toContain(value);
  return header;
};

const recordFact = (
  sub: Effect.Success<ReturnType<typeof subscribe>>,
  key: string,
  now: string,
  secret: string,
  offlineBatch?: string,
) =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    sql.withTransaction(
      recordScheduledObservationInTx({
        subscription: sub,
        dedupeKey: key,
        now,
        occurredAt: now,
        relayReceivedAt: null,
        summaryTitle: "Scheduled webhook received",
        payload: { secret },
        group: "all",
        offlineBatch,
      }),
    ),
  );

const webhook = Effect.fn("ObservationFixture.webhook")(function* (target: Main, id: string) {
  const startupAt = yield* DateTime.now;
  const createdAt = DateTime.formatIso(startupAt);
  const token = `webhook-token:${id}:0123456789abcdef0123456789abcdef`;
  const config = { hookId: id, dedupe: { replayKey: "{{headers.delivery}}" } } as const;
  const subscription = yield* createSubscriptionInTx({
    subscriptionId: ObservationSubscriptionId.make(`webhook:${id}:${createdAt}`),
    sourceKind: "webhook",
    targetKey: JSON.stringify(config),
    credentialScopeKey: yield* webhookCredentialScopeKey(token),
    filterDigest: webhookSourceDefinition.normalizeFilter(config),
    ownerKind: "project",
    ownerId: target.projectId,
    projectId: target.projectId,
    exclusiveBotId: null,
    schedule: null,
    nextDueAt: null,
    status: "active",
    createdAt,
    updatedAt: createdAt,
  });
  return {
    subscriptionId: subscription.subscriptionId,
    send: (key: string, bodyText: string, receivedAt?: string) =>
      ingestFirstClassWebhook(
        {
          hookId: id,
          token,
          method: "POST",
          path: `/api/hooks/${id}`,
          query: "",
          headers: { delivery: key, "content-type": "application/json" },
          body: new TextEncoder().encode(bodyText),
          bodyText,
          ...(receivedAt === undefined ? {} : { receivedAt, relayDeliveryId: key }),
        },
        startupAt,
        () => Effect.succeed(true),
      ).pipe(
        Effect.tap(({ result }) =>
          Effect.sync(() =>
            expect(result).toMatchObject({ _tag: "accepted", outcome: "accepted" }),
          ),
        ),
        Effect.tap(() => drainAutomationFeed()),
      ),
  };
});

const factsFor = (id: ObservationSubscriptionId) =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    sql<{
      eventId: ObservationEvent["eventId"];
      sourceId: ObservationEvent["sourceRef"]["sourceId"];
      revision: number;
    }>`
    SELECT event_id AS eventId, source_id AS sourceId, source_revision AS revision FROM exodus_observation_events
    WHERE subscription_id = ${id} ORDER BY rowid
  `.pipe(
      Effect.map((rows) =>
        rows.map(({ eventId, sourceId, revision }) => ({
          eventId,
          sourceRef: { sourceId, revision: Revision.make(revision) },
        })),
      ),
    ),
  );

const withPi = <A, E, R>(test: (pi: Pi) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const pi = yield* makePiTestHarness();
    yield* pi.instance.snapshot.refresh;
    expect((yield* pi.instance.snapshot.getSnapshot).status).toBe("ready");
    return yield* Effect.gen(function* () {
      // Stop the worker and its pending writes before the runtime closes SQLite.
      yield* EffectWorker.runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
      return yield* test(pi);
    }).pipe(Effect.scoped, Effect.provide(productionPiLayer(pi)));
  }).pipe(Effect.provide(piTestServices));

it.live("keeps unread private and project facts out of an ordinary Pi request", () =>
  withPi((pi) =>
    Effect.gen(function* () {
      const target = yield* observationMain(pi);
      const main = yield* MainService;
      const now = yield* nowIso;
      const privateSub = yield* subscribe("unread-private-subscription", now, null);
      const projectSub = yield* subscribe("unread-project-subscription", now, target.projectId);
      const privateFact = yield* recordFact(privateSub, "private", now, "unread-private-payload");
      const projectFact = yield* recordFact(projectSub, "project", now, "unread-project-payload");
      expect(pi.endpoint.requestCount).toBe(0);
      pi.endpoint.enqueue(done);
      yield* main.send({ botId: target.botId, text: userText, expectedVersion: 1 });
      const request = yield* waitForRequest(pi, 1);
      expect(request.rawBody).toContain(userText);
      for (const { event } of [privateFact, projectFact]) {
        for (const fragment of [
          event.eventId,
          event.sourceRef.sourceId,
          event.subscriptionId,
          event.summaryTitle,
        ]) {
          expect(request.rawBody).not.toContain(fragment);
        }
      }
      expect(request.rawBody).not.toMatch(/unread-(private|project)-payload/);
    }),
  ),
);

it.live(
  "coalesces webhook wakes, holds the assigned Bot, and keeps recording after quota and revocation",
  () =>
    withPi((pi) =>
      Effect.gen(function* () {
        const target = yield* observationMain(pi);
        const bots = yield* BotService;
        const rooms = yield* RoomCrudService;
        const links = yield* MilestoneDeepLink.MilestoneDeepLink.pipe(
          Effect.provide(MilestoneDeepLink.layer),
        );
        const hook = yield* webhook(target, "burst-observation");
        const rule = yield* addRule(hook.subscriptionId, target, {
          coalesceWindowMs: 1_000,
          maxWakesPerWindow: 1,
        });
        const { bot: other } = yield* bots.createBot({
          name: "New primary",
          identityColor: "blue",
        });
        yield* bots.setMainBot({ botId: target.botId });
        const { room } = yield* rooms.createRoom({
          name: "Observation coordination",
          coordinatorBotId: target.botId,
          memberBotIds: [target.botId, other.botId],
        });
        yield* bots.setMainBot({ botId: other.botId });
        const changed = yield* rooms.changeCoordinator({
          roomId: room.roomId,
          coordinatorBotId: other.botId,
          expectedRevision: room.revision,
        });
        expect(changed.coordinatorBotId).toBe(other.botId);

        const secret = "BURST_RAW_WEBHOOK_PAYLOAD";
        const forgedProject = "project:payload-selected";
        const body = JSON.stringify({ secret, botId: other.botId, projectId: forgedProject });
        pi.endpoint.enqueue(done);
        for (const key of ["one", "two", "three"]) yield* hook.send(key, body);
        yield* waitForWake(hook.subscriptionId, ["admitted"]);
        const request = yield* waitForRequest(pi, 1);
        const events = yield* factsFor(hook.subscriptionId);
        expect(events).toHaveLength(3);
        assertThinWake(request, hook.subscriptionId, events, [
          secret,
          other.botId,
          forgedProject,
          "legacy rendered prompt",
        ]);
        expect(rule.responsibleBotId).toBe(target.botId);
        const attribution = yield* UsageAttribution.UsageAttribution;
        yield* until(attribution.queryAttributedUsage(), ({ entries }) => entries.length > 0).pipe(
          Effect.tap(({ entries }) =>
            Effect.sync(() => expect(entries).toMatchObject([{ botId: target.botId }])),
          ),
        );
        const first = events[0]!.sourceRef;
        const source = yield* lookupFormalSource(first.sourceId);
        expect(source?.owner).toEqual({ kind: "project", projectId: target.projectId });
        const reader = yield* openObservationSourceReader(target.caller);
        const pull = {
          sourceRef: first.sourceId,
          revision: first.revision,
          cursor: null,
          limit: 1_000,
        };
        const page = yield* reader.read(pull);
        expect(page.kind).toBe("page");
        expect(JSON.stringify(page)).toContain(secret);
        const deepLink = {
          kind: "observation",
          subscriptionId: hook.subscriptionId,
          eventId: events[0]!.eventId,
          sourceId: first.sourceId,
        } as const;
        expect((yield* links.resolveForCaller(deepLink, target.caller)).status).toBe("allowed");
        expect(pi.endpoint.requestCount).toBe(1);

        yield* hook.send("over-quota", body);
        expect(yield* factsFor(hook.subscriptionId)).toHaveLength(4);
        const sql = yield* SqlClient.SqlClient;
        // The quota decision (not merely a fresh coalescing window) parks this occurrence.
        const [parked] = yield* until(
          sql<{
            deliveryId: string;
            status: string;
            reason: string | null;
            executionRef: string | null;
            claimGeneration: string | null;
          }>`
            SELECT delivery_id AS deliveryId, status, reason, execution_ref AS executionRef,
              claim_generation AS claimGeneration
            FROM exodus_observation_deliveries
            WHERE subscription_id = ${hook.subscriptionId} AND channel = 'worker_execution'
              AND status = 'pending' AND json_extract(coalesce_key, '$.admissionDelayed') = 1
          `,
          (rows) => rows.length === 1,
        );
        expect(parked).toMatchObject({
          status: "pending",
          executionRef: null,
          claimGeneration: null,
        });
        expect(parked?.reason).toContain("cadence or run quota is exhausted");
        expect((yield* wakeStates(hook.subscriptionId)).map(({ status }) => status)).toEqual([
          "admitted",
          "pending",
        ]);
        expect(pi.endpoint.requestCount).toBe(1);
        yield* target.grant(RevokeBotProjectCommand);
        expect(yield* reader.read(pull)).toEqual({ kind: "unauthorized" });
        expect((yield* links.resolveForCaller(deepLink, target.caller)).status).toBe("denied");
        yield* hook.send("after-revocation", body);
        if (!parked) return yield* Effect.die("Expected a parked quota delivery");
        // Advance only its scheduler deadline, as elsewhere in this fixture.
        // The real claim must re-check revocation; no quota or admission evidence is changed.
        yield* sql`
          UPDATE exodus_observation_deliveries SET due_mono_ms = 0
          WHERE delivery_id = ${parked.deliveryId} AND status = 'pending'
        `;
        const hint = yield* ObservationExecutionDueHint;
        if (hint !== undefined) yield* hint.invalidate;
        yield* waitForWake(hook.subscriptionId, ["admitted", "denied_auth", "denied_auth"]);
        expect(yield* factsFor(hook.subscriptionId)).toHaveLength(5);
        expect(pi.endpoint.requestCount).toBe(1);
      }),
    ),
);

it.live("records relay-held webhooks and wakes Pi once only with offline catch-up enabled", () =>
  withPi((pi) =>
    Effect.gen(function* () {
      const target = yield* observationMain(pi);
      const now = yield* nowIso;
      const stale = iso(Date.parse(now) - 120_000);
      const off = yield* webhook(target, "offline-default");
      const on = yield* webhook(target, "offline-enabled");
      yield* addRule(off.subscriptionId, target);
      yield* addRule(on.subscriptionId, target, { offlineCatchupEnabled: true });
      const secret = "OFFLINE_BATCH_RAW_CONTENT";
      const body = JSON.stringify({ secret });
      const recover = (hook: typeof off, prefix: string) =>
        Effect.forEach([0, 1, 2], (offset) =>
          hook.send(`${prefix}-${offset}`, body, iso(Date.parse(stale) + offset)),
        );
      yield* recover(off, "default");
      yield* waitForWake(off.subscriptionId, [
        "suppressed_offline",
        "suppressed_offline",
        "suppressed_offline",
      ]);
      expect(yield* factsFor(off.subscriptionId)).toHaveLength(3);
      expect(pi.endpoint.requestCount).toBe(0);

      pi.endpoint.enqueue(done);
      yield* recover(on, "opted-in");
      yield* waitForWake(on.subscriptionId, ["admitted"]);
      const request = yield* waitForRequest(pi, 1);
      const events = yield* factsFor(on.subscriptionId);
      expect(events).toHaveLength(3);
      const suppressed = yield* factsFor(off.subscriptionId);
      assertThinWake(request, on.subscriptionId, events, [
        secret,
        ...suppressed.flatMap(({ eventId, sourceRef }) => [eventId, sourceRef.sourceId]),
      ]);
      const sql = yield* SqlClient.SqlClient;
      const notifications = yield* sql`
        SELECT subscription_id AS subscriptionId, count(*) AS count
        FROM exodus_observation_deliveries
        WHERE channel = 'notification_view' AND subscription_id IN (${off.subscriptionId}, ${on.subscriptionId})
        GROUP BY subscription_id
      `;
      expect(notifications).toEqual(
        expect.arrayContaining([
          { subscriptionId: off.subscriptionId, count: 3 },
          { subscriptionId: on.subscriptionId, count: 3 },
        ]),
      );
      expect(pi.endpoint.requestCount).toBe(1);
    }),
  ),
);

it.live("admits an authorized Worker with frozen execution and attributes its native run", () =>
  withPi((pi) =>
    Effect.gen(function* () {
      const target = yield* observationMain(pi);
      const attribution = yield* UsageAttribution.UsageAttribution;
      const sql = yield* SqlClient.SqlClient;
      const hook = yield* webhook(target, "worker-observation");
      yield* addRule(hook.subscriptionId, target);
      const reply = Promise.withResolvers<void>();
      pi.endpoint.enqueue({ ...done, promptTokens: 0, beforeReply: () => reply.promise });
      const secret = "WORKER_RAW_WEBHOOK_PAYLOAD";
      yield* hook.send("start", JSON.stringify({ secret }));
      const [admission] = yield* waitForWake(hook.subscriptionId, ["admitted"]);
      const request = yield* waitForRequest(pi, 1);
      assertThinWake(request, hook.subscriptionId, yield* factsFor(hook.subscriptionId), [secret]);
      const [attempt] = yield* sql`
      SELECT attempt_id AS attemptId, run_id AS runId, execution_snapshot_id AS snapshotId
      FROM exodus_work_attempts WHERE attempt_id = ${admission!.executionRef}
    `;
      expect(attempt).toMatchObject({
        attemptId: admission!.executionRef,
        runId: expect.any(String),
        snapshotId: expect.any(String),
      });
      const unknown = yield* attribution.queryAttributedUsage({ botId: target.botId });
      const [entry] = unknown.entries;
      expect(unknown.entries).toMatchObject([
        {
          botId: target.botId,
          runId: attempt!.runId,
          attemptId: attempt!.attemptId,
          providerInstanceId: pi.instanceId,
          usageStatus: "unavailable",
          tokens: null,
        },
      ]);
      expect(unknown.rollup.completeness).toBe("unknown");
      reply.resolve();
      const known = yield* until(
        attribution.queryAttributedUsage({
          botId: target.botId,
          runId: entry!.runId,
          attemptId: entry!.attemptId,
          providerInstanceId: pi.instanceId,
        }),
        ({ rollup }) => rollup.knownRunCount === 1,
      );
      expect(known.entries[0]?.tokens?.inputTokens).toBe(0);
      expect(known.buckets).toMatchObject([
        {
          botId: target.botId,
          runId: entry!.runId,
          attemptId: entry!.attemptId,
          providerInstanceId: pi.instanceId,
          unknownRunCount: 0,
          knownRunCount: 1,
        },
      ]);
      yield* target.grant(RevokeBotProjectCommand);
      yield* hook.send("after-revoke", JSON.stringify({ secret }));
      yield* waitForWake(hook.subscriptionId, ["admitted", "denied_auth"]);
      expect(yield* factsFor(hook.subscriptionId)).toHaveLength(2);
      expect(pi.endpoint.requestCount).toBe(1);
    }),
  ),
);

const privateMatterDraft = (label: string, goal: string): MatterDraft => ({
  text: {
    title: `Private ${label} observation matter`,
    goal,
    decisions: `Private ${label} decision: never disclose to automation`,
    progress: `Private ${label} baseline note`,
    next: `Private ${label} next step awaiting owner review`,
    questions: [`Private ${label} unresolved question`],
  },
  sources: [],
  documentIds: [],
});

const privateDraftFragments = (draft: MatterDraft, sharedGoal: string) =>
  Object.values(draft.text)
    .flat()
    .filter((fragment) => fragment !== sharedGoal);

const createOwnerRule = Effect.fn("ObservationFixture.createOwnerRule")(function* (
  subscriptionId: ObservationSubscriptionId,
  target: Main,
  options: {
    readonly ruleId?: ObservationRuleId;
    readonly subject?: string;
    readonly matterId?: string;
    readonly reportTargetConversationId?: ConversationId;
    readonly coalesceWindowMs?: number;
  } = {},
) {
  const ruleId = options.ruleId ?? ObservationRuleId.make(subscriptionId);
  const reportTarget = options.reportTargetConversationId ?? null;
  const { grantId, audience } = yield* grantObservationWorker({
    id: `grant:${ruleId}`,
    botId: target.botId,
    projectId: target.projectId,
    triggers: ["webhook"],
    allowOfflineCatchup: false,
    ...(reportTarget === null ? {} : { allowedReportConversationIds: [reportTarget] }),
  });
  const receipt = yield* target.dispatch<"automation.rule.create">({
    command: "automation.rule.create",
    requestId: RequestId.make(`create-rule:${ruleId}`),
    payload: {
      ruleId,
      subscriptionId,
      executorKind: "bot_worker",
      responsibleBotId: target.botId,
      targetProjectId: target.projectId,
      workflowName: null,
      grantId,
      action: {
        schemaVersion: 1,
        executorKind: "bot_worker",
        subject: options.subject ?? "Inspect observation",
        params: {},
        toolIds: [],
        audience,
        ...(reportTarget === null ? {} : { reportTargetConversationId: reportTarget }),
        ...(options.matterId === undefined ? {} : { matterId: options.matterId }),
      },
      coalesceWindowMs: NonNegativeInt.make(options.coalesceWindowMs ?? 1_000),
      offlineCatchupEnabled: false,
      maxWakesPerWindow: PositiveInt.make(10),
      quotaWindowMs: PositiveInt.make(60_000),
    },
  });
  expect(receipt.outcome).toMatchObject({
    kind: "success",
    value: { approvalRequired: false, rule: { ruleId, status: "active" } },
  });
  if (receipt.outcome.kind !== "success") return yield* Effect.die(receipt.outcome);
  return receipt.outcome.value.rule;
});

const assertAutomationWorkerReport = Effect.fn("ObservationFixture.assertWorkerReport")(
  function* (input: {
    readonly target: Main;
    readonly rule: Pick<ObservationRule, "ruleId">;
    readonly admission:
      | { readonly deliveryId: string; readonly executionRef: string | null }
      | undefined;
    readonly goal: string;
    readonly forbiddenReportFragments?: readonly string[];
  }) {
    const { target, rule, admission, goal, forbiddenReportFragments = [] } = input;
    const sql = yield* SqlClient.SqlClient;
    if (!admission?.executionRef)
      return yield* Effect.die("Automation delivery did not record a Worker attempt");
    const attemptId = WorkAttemptId.make(admission.executionRef);
    const settled = yield* until(
      readWorkAttemptInTx(attemptId),
      (attempt) => attempt?.phase === "result_committed",
    );
    expect(settled).toMatchObject({
      attemptId,
      terminalOutcome: "completed",
      result: { sourceId: expect.any(String), revision: 1 },
    });
    if (!settled?.result) return yield* Effect.die("Automation Worker did not commit a result");
    const workItem = yield* readWorkItemInTx(settled.workItemId);
    expect(workItem).toMatchObject({
      workItemId: settled.workItemId,
      goal,
      responsibleBotId: target.botId,
      projectId: target.projectId,
      status: "completed",
      currentAttemptId: attemptId,
      origin: {
        conversationId: null,
        bindingId: null,
        messageId: null,
        initiator: { kind: "automation", deliveryId: admission.deliveryId },
        audience: { kind: "bot_private", botId: target.botId },
      },
    });
    const [byDelivery] = yield* sql<{
      readonly workItemId: string;
      readonly currentAttemptId: string | null;
    }>`
      SELECT work_item_id AS workItemId, current_attempt_id AS currentAttemptId
      FROM exodus_work_items WHERE origin_delivery_id = ${admission.deliveryId}
    `;
    expect(byDelivery).toEqual({
      workItemId: settled.workItemId,
      currentAttemptId: attemptId,
    });
    const reports = yield* sql<{
      readonly reportId: string;
      readonly ruleId: string;
      readonly deliveryId: string;
      readonly workItemId: string | null;
      readonly targetConversationId: string;
      readonly responsibleBotId: string | null;
      readonly sourceId: SourceId;
      readonly deliveryStatus: string;
      readonly withheldReason: string | null;
      readonly title: string;
      readonly summary: string;
      readonly bodyMarkdown: string;
    }>`
      SELECT report_id AS reportId, rule_id AS ruleId, delivery_id AS deliveryId,
        work_item_id AS workItemId, target_conversation_id AS targetConversationId,
        responsible_bot_id AS responsibleBotId, source_id AS sourceId,
        delivery_status AS deliveryStatus, withheld_reason AS withheldReason,
        title, summary, body_markdown AS bodyMarkdown
      FROM exodus_automation_reports WHERE delivery_id = ${admission.deliveryId}
    `;
    expect(reports).toEqual([
      {
        reportId: expect.any(String),
        ruleId: rule.ruleId,
        deliveryId: admission.deliveryId,
        workItemId: settled.workItemId,
        targetConversationId: target.conversationId,
        responsibleBotId: target.botId,
        sourceId: expect.any(String),
        deliveryStatus: "delivered",
        withheldReason: null,
        title: goal,
        summary: "Observation checked.",
        bodyMarkdown: "Observation checked.",
      },
    ]);
    const [report] = reports;
    if (!report) return yield* Effect.die("Automation report was not persisted");
    expect(yield* lookupFormalSource(report.sourceId)).toMatchObject({
      owner: { kind: "bot_private", botId: target.botId },
      locator: {
        kind: "automation_report",
        ruleId: rule.ruleId,
        reportId: report.reportId,
      },
      author: { kind: "system" },
    });
    const reportPage = yield* (yield* openObservationSourceReader(target.caller)).read({
      sourceRef: report.sourceId,
      revision: Revision.make(1),
      cursor: null,
      limit: 1_000,
    });
    expect(reportPage).toMatchObject({ kind: "page", text: "Observation checked." });
    const reportText = [
      report.title,
      report.summary,
      report.bodyMarkdown,
      reportPage.kind === "page" ? reportPage.text : "",
    ].join("\n");
    for (const fragment of forbiddenReportFragments) {
      expect(reportText).not.toContain(fragment);
    }
    return {
      attemptId,
      workItemId: settled.workItemId,
      responsibleBotId: target.botId,
      result: settled.result,
      report,
    };
  },
);

const assertMainUnchanged = Effect.fn("ObservationFixture.assertMainUnchanged")(function* (
  target: Main,
  expected: {
    readonly bindingId: BindingId;
    readonly threadId: ThreadId;
    readonly matterId: string | null;
    readonly pointerVersion: number;
  },
) {
  const sql = yield* SqlClient.SqlClient;
  expect(yield* readCurrentMainBindingInTx(target.conversationId)).toMatchObject({
    bindingId: expected.bindingId,
    threadId: expected.threadId,
    matterId: expected.matterId,
    pointerVersion: expected.pointerVersion,
  });
  expect(
    yield* sql`
      SELECT run_id FROM exodus_runs
      WHERE thread_id IN (
        SELECT thread_id FROM exodus_execution_bindings
        WHERE conversation_id = ${target.conversationId}
      )
    `,
  ).toHaveLength(0);
});

const assertMatterCannotAccessResult = Effect.fn("ObservationFixture.assertMatterNoResult")(
  function* (
    matter: MatterChangeResult,
    attemptId: WorkAttemptId,
    result: SourceRevisionRef,
    requestId: string,
  ) {
    expect(
      yield* queryMatters(operatorPrincipal, {
        action: "workResults",
        matterId: matter.matterId,
      }),
    ).toEqual({ kind: "workResults", items: [] });
    expect(
      yield* queryMatters(operatorPrincipal, {
        action: "readWorkResult",
        matterId: matter.matterId,
        attemptId,
        result,
        cursor: null,
      }),
    ).toEqual({ kind: "unavailable" });
    expect(
      yield* changeMatter(operatorPrincipal, {
        action: "acknowledgeResult",
        matterId: matter.matterId,
        expectedVersion: matter.version,
        requestId: RequestId.make(requestId),
        attemptId,
        result,
      }).pipe(Effect.flip),
    ).toEqual({ _tag: "target_invalidated" });
  },
);

const assertMatterReviewsAndAcknowledgesResult = Effect.fn(
  "ObservationFixture.assertMatterReviewsResult",
)(function* (
  matter: MatterChangeResult,
  work: {
    readonly workItemId: string;
    readonly attemptId: WorkAttemptId;
    readonly responsibleBotId: BotId;
    readonly result: SourceRevisionRef;
  },
  requestId: string,
) {
  const pending = {
    kind: "workResults",
    items: [
      {
        workItemId: work.workItemId,
        attemptId: work.attemptId,
        responsibleBotId: work.responsibleBotId,
        isCurrentAttempt: true,
        ordinal: 1,
        outcome: "completed",
        archived: false,
        matterVersion: matter.version,
        result: work.result,
        unavailable: false,
      },
    ],
  };
  expect(
    yield* queryMatters(operatorPrincipal, {
      action: "workResults",
      matterId: matter.matterId,
    }),
  ).toEqual(pending);
  expect(
    yield* queryMatters(operatorPrincipal, {
      action: "readWorkResult",
      matterId: matter.matterId,
      attemptId: work.attemptId,
      result: work.result,
      cursor: null,
    }),
  ).toEqual({
    kind: "readWorkResult",
    page: {
      kind: "page",
      source: work.result,
      text: "Observation checked.",
      nextCursor: null,
    },
  });
  expect(
    yield* queryMatters(operatorPrincipal, {
      action: "workResults",
      matterId: matter.matterId,
    }),
  ).toEqual(pending);
  const ack = {
    action: "acknowledgeResult" as const,
    matterId: matter.matterId,
    expectedVersion: matter.version,
    requestId: RequestId.make(requestId),
    attemptId: work.attemptId,
    result: work.result,
  };
  expect(yield* changeMatter(operatorPrincipal, ack)).toEqual({
    matterId: matter.matterId,
    version: matter.version,
  });
  expect(yield* changeMatter(operatorPrincipal, ack)).toEqual({
    matterId: matter.matterId,
    version: matter.version,
  });
  expect(
    yield* queryMatters(operatorPrincipal, {
      action: "workResults",
      matterId: matter.matterId,
    }),
  ).toEqual({ kind: "workResults", items: [] });
  expect(
    yield* queryMatters(operatorPrincipal, {
      action: "readWorkResult",
      matterId: matter.matterId,
      attemptId: work.attemptId,
      result: work.result,
      cursor: null,
    }),
  ).toEqual({ kind: "unavailable" });
});

it.live(
  "attributes a completed automation Worker and Main report along its delivery without entering a matching private matter",
  () =>
    withPi((pi) =>
      Effect.gen(function* () {
        const target = yield* observationMain(pi);
        const sql = yield* SqlClient.SqlClient;
        const sharedGoal = "Inspect observation";
        const matterDraft = {
          text: {
            title: "Private observation matter",
            goal: sharedGoal,
            decisions: "Private decision: never disclose to automation",
            progress: "Private baseline note",
            next: "Private next step awaiting owner review",
            questions: ["Private unresolved question"],
          },
          sources: [],
          documentIds: [],
        } satisfies MatterDraft;
        const privateFragments = privateDraftFragments(matterDraft, sharedGoal);
        const matter = yield* changeMatter(operatorPrincipal, {
          action: "organize",
          requestId: RequestId.make("observation-private-matter"),
          draft: matterDraft,
        });
        const mainBefore = yield* readCurrentMainBindingInTx(target.conversationId);
        if (!mainBefore) return yield* Effect.die("Missing initial Main binding");
        const hook = yield* webhook(target, "worker-report-delivery");
        const rule = yield* addRule(hook.subscriptionId, target, {
          reportTargetConversationId: target.conversationId,
        });
        const secret = "WORKER_REPORT_RAW_WEBHOOK_PAYLOAD";
        pi.endpoint.enqueue(done);
        yield* hook.send("report-start", JSON.stringify({ secret }));
        const [admission] = yield* waitForWake(hook.subscriptionId, ["admitted"]);
        const request = yield* waitForRequest(pi, 1);
        assertThinWake(request, hook.subscriptionId, yield* factsFor(hook.subscriptionId), [
          secret,
          ...privateFragments,
        ]);
        const work = yield* assertAutomationWorkerReport({
          target,
          rule,
          admission,
          goal: sharedGoal,
          forbiddenReportFragments: privateFragments,
        });
        yield* assertMainUnchanged(target, mainBefore);
        expect(pi.endpoint.requestCount).toBe(1);
        expect(
          yield* sql`SELECT matter_id FROM exodus_matter_work_requests WHERE work_item_id = ${work.workItemId}`,
        ).toEqual([]);
        yield* assertMatterCannotAccessResult(
          matter,
          work.attemptId,
          work.result,
          "observation-matter-ack-rejected",
        );
        expect(
          yield* queryMatters(operatorPrincipal, {
            action: "open",
            matterId: matter.matterId,
          }),
        ).toMatchObject({
          kind: "open",
          text: matterDraft.text,
          shares: [],
          workControl: { kind: "workControl", items: [] },
        });
      }),
    ),
);

it.live(
  "attributes an explicit-matter automation Worker only to active matter A without switching Main or leaking private drafts",
  () =>
    withPi((pi) =>
      Effect.gen(function* () {
        const target = yield* observationMain(pi);
        const sharedGoal = "Inspect observation";
        const draftA = privateMatterDraft("alpha", sharedGoal);
        const draftB = privateMatterDraft("beta", sharedGoal);
        const matterA = yield* changeMatter(operatorPrincipal, {
          action: "organize",
          requestId: RequestId.make("observation-explicit-matter-a"),
          draft: draftA,
        });
        const matterB = yield* changeMatter(operatorPrincipal, {
          action: "organize",
          requestId: RequestId.make("observation-explicit-matter-b"),
          draft: draftB,
        });
        const switched = yield* target.dispatch<"segment.switchProject">({
          requestId: RequestId.make("observation-main-focus-b"),
          command: "segment.switchProject",
          expectedVersion: EntityVersion.make(1),
          payload: {
            botId: target.botId,
            projectId: target.projectId,
            matterId: matterB.matterId,
          },
        });
        expect(switched.outcome.kind).toBe("success");
        const mainBefore = yield* readCurrentMainBindingInTx(target.conversationId);
        if (!mainBefore) return yield* Effect.die("Missing Main binding after switching to B");
        expect(mainBefore).toMatchObject({
          conversationId: target.conversationId,
          projectId: target.projectId,
          matterId: matterB.matterId,
          pointerVersion: 2,
        });
        const hook = yield* webhook(target, "worker-explicit-matter-a");
        const rule = yield* createOwnerRule(hook.subscriptionId, target, {
          ruleId: ObservationRuleId.make("rule:worker-explicit-matter-a"),
          subject: sharedGoal,
          matterId: matterA.matterId,
          reportTargetConversationId: target.conversationId,
          coalesceWindowMs: 0,
        });
        expect(rule.action.matterId).toBe(matterA.matterId);
        const secret = "EXPLICIT_MATTER_RAW_WEBHOOK_PAYLOAD";
        const privateFragments = [
          ...privateDraftFragments(draftA, sharedGoal),
          ...privateDraftFragments(draftB, sharedGoal),
        ];
        pi.endpoint.enqueue(done);
        yield* hook.send("explicit-a-start", JSON.stringify({ secret }));
        const [admission] = yield* waitForWake(hook.subscriptionId, ["admitted"]);
        const request = yield* waitForRequest(pi, 1);
        assertThinWake(request, hook.subscriptionId, yield* factsFor(hook.subscriptionId), [
          secret,
          matterA.matterId,
          matterB.matterId,
          ...privateFragments,
        ]);
        const work = yield* assertAutomationWorkerReport({
          target,
          rule,
          admission,
          goal: sharedGoal,
          forbiddenReportFragments: privateFragments,
        });
        yield* assertMainUnchanged(target, mainBefore);
        expect(pi.endpoint.requestCount).toBe(1);
        const { ruleId, subscriptionId, grantId, grantRevision } = rule;
        if (!grantId || !grantRevision) return yield* Effect.die("Expected an active grant");
        const update = yield* target.dispatch<"automation.rule.update">({
          command: "automation.rule.update",
          requestId: RequestId.make("move-future-webhooks-to-beta"),
          expectedVersion: rule.version,
          payload: {
            subscriptionId,
            ruleId,
            action: { ...rule.action, matterId: matterB.matterId },
          },
        });
        if (update.outcome.kind !== "success") return yield* Effect.die(update.outcome);
        const pending = update.outcome.value.rule;
        if (!pending.pendingProposal) return yield* Effect.die("Expected reassignment proposal");
        const confirmed = yield* target.dispatch<"automation.confirmProposal">({
          command: "automation.confirmProposal",
          requestId: RequestId.make("confirm-webhook-reassignment"),
          expectedVersion: pending.version,
          payload: {
            subscriptionId,
            ruleId,
            grantId,
            expectedGrantRevision: grantRevision,
            proposalRequestId: pending.pendingProposal.requestId,
            proposalDigest: pending.pendingProposal.proposalDigest,
          },
        });
        expect(confirmed.outcome.kind).toBe("success");
        // A new SQLite layer sees only the persisted state after reassignment.
        const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
        const snapshot = (yield* Path.Path).join(directory, "reassigned.sqlite");
        yield* (yield* SqlClient.SqlClient)`VACUUM INTO ${snapshot}`;
        yield* Effect.gen(function* () {
          const db = yield* SqlClient.SqlClient;
          expect(
            yield* db`
            SELECT json_extract(action_json, '$.matterId') AS selected
            FROM exodus_observation_rules WHERE rule_id = ${ruleId}`,
          ).toEqual([{ selected: matterB.matterId }]);
          const results = (matterId: string) =>
            queryMatters(operatorPrincipal, { action: "workResults", matterId });
          expect(yield* results(matterA.matterId)).toMatchObject({
            kind: "workResults",
            items: [{ attemptId: work.attemptId, workItemId: work.workItemId }],
          });
          expect(yield* results(matterB.matterId)).toEqual({ kind: "workResults", items: [] });
        }).pipe(Effect.provide(Sqlite.layerFromPath(snapshot)));
        yield* assertMatterCannotAccessResult(
          matterB,
          work.attemptId,
          work.result,
          "observation-explicit-matter-b-ack-rejected",
        );
        yield* assertMatterReviewsAndAcknowledgesResult(
          matterA,
          work,
          "observation-explicit-matter-a-ack",
        );
        expect(
          yield* queryMatters(operatorPrincipal, { action: "open", matterId: matterA.matterId }),
        ).toMatchObject({
          kind: "open",
          card: { status: "active", version: matterA.version },
          text: draftA.text,
          shares: [],
          workControl: { kind: "workControl", items: [] },
        });
        expect(
          yield* queryMatters(operatorPrincipal, { action: "open", matterId: matterB.matterId }),
        ).toMatchObject({
          kind: "open",
          card: { status: "active", version: matterB.version },
          text: draftB.text,
          shares: [],
          workControl: { kind: "workControl", items: [] },
        });
        yield* assertMainUnchanged(target, mainBefore);
        expect(pi.endpoint.requestCount).toBe(1);
      }),
    ),
);

it.live(
  "keeps shared webhook collection and matter B automation running after pausing matter A",
  () =>
    withPi((pi) =>
      Effect.gen(function* () {
        const target = yield* observationMain(pi);
        const sql = yield* SqlClient.SqlClient;
        const sharedGoal = "Inspect shared observation";
        const draftA = privateMatterDraft("paused-alpha", sharedGoal);
        const draftB = privateMatterDraft("active-beta", sharedGoal);
        const matterA = yield* changeMatter(operatorPrincipal, {
          action: "organize",
          requestId: RequestId.make("observation-shared-matter-a"),
          draft: draftA,
        });
        const matterB = yield* changeMatter(operatorPrincipal, {
          action: "organize",
          requestId: RequestId.make("observation-shared-matter-b"),
          draft: draftB,
        });
        const mainBefore = yield* readCurrentMainBindingInTx(target.conversationId);
        if (!mainBefore) return yield* Effect.die("Missing initial Main binding");
        expect(mainBefore).toMatchObject({
          bindingId: target.bindingId,
          threadId: target.threadId,
          matterId: null,
          pointerVersion: 1,
        });
        const hook = yield* webhook(target, "shared-matter-pause");
        const ruleA = yield* createOwnerRule(hook.subscriptionId, target, {
          ruleId: ObservationRuleId.make("rule:shared-matter-a"),
          subject: sharedGoal,
          matterId: matterA.matterId,
          reportTargetConversationId: target.conversationId,
          coalesceWindowMs: 0,
        });
        const ruleB = yield* createOwnerRule(hook.subscriptionId, target, {
          ruleId: ObservationRuleId.make("rule:shared-matter-b"),
          subject: sharedGoal,
          matterId: matterB.matterId,
          reportTargetConversationId: target.conversationId,
          coalesceWindowMs: 0,
        });
        const pausedA = yield* changeMatter(operatorPrincipal, {
          action: "status",
          matterId: matterA.matterId,
          expectedVersion: matterA.version,
          requestId: RequestId.make("observation-pause-shared-matter-a"),
          status: "paused",
        });
        expect(pausedA).toEqual({ matterId: matterA.matterId, version: 2 });
        const secret = "SHARED_SOURCE_PAUSED_A_RAW_PAYLOAD";
        const privateFragments = [
          ...privateDraftFragments(draftA, sharedGoal),
          ...privateDraftFragments(draftB, sharedGoal),
        ];
        pi.endpoint.enqueue(done);
        yield* hook.send("shared-after-pause-a", JSON.stringify({ secret }));
        const wakes = yield* until(
          wakeStates(hook.subscriptionId),
          (rows) =>
            rows.length === 2 &&
            rows.every(({ status }) => status !== "pending" && status !== "unknown"),
        );
        const deliveryA = wakes.find((row) => row.ruleId === ruleA.ruleId);
        const deliveryB = wakes.find((row) => row.ruleId === ruleB.ruleId);
        if (!deliveryA || !deliveryB)
          return yield* Effect.die("Expected separate deliveries for rules A and B");
        expect(["denied_auth", "withheld_rule_paused"]).toContain(deliveryA.status);
        expect(deliveryA.executionRef).toBeNull();
        expect(deliveryB.status).toBe("admitted");
        expect(yield* readSubscriptionInTx(hook.subscriptionId)).toMatchObject({
          subscriptionId: hook.subscriptionId,
          status: "active",
        });
        const events = yield* factsFor(hook.subscriptionId);
        expect(events).toHaveLength(1);
        const request = yield* waitForRequest(pi, 1);
        assertThinWake(request, hook.subscriptionId, events, [
          secret,
          ruleA.ruleId,
          matterA.matterId,
          matterB.matterId,
          ...privateFragments,
        ]);
        expect(request.rawBody).toContain(ruleB.ruleId);
        const workB = yield* assertAutomationWorkerReport({
          target,
          rule: ruleB,
          admission: deliveryB,
          goal: sharedGoal,
          forbiddenReportFragments: privateFragments,
        });
        expect(
          yield* sql`SELECT work_item_id FROM exodus_work_items WHERE origin_delivery_id = ${deliveryA.deliveryId}`,
        ).toEqual([]);
        expect(
          yield* sql`SELECT report_id FROM exodus_automation_reports WHERE delivery_id = ${deliveryA.deliveryId}`,
        ).toEqual([]);
        yield* assertMainUnchanged(target, mainBefore);
        yield* assertMatterCannotAccessResult(
          pausedA,
          workB.attemptId,
          workB.result,
          "observation-shared-paused-a-ack-rejected",
        );
        yield* assertMatterReviewsAndAcknowledgesResult(
          matterB,
          workB,
          "observation-shared-matter-b-ack",
        );
        expect(
          yield* queryMatters(operatorPrincipal, { action: "open", matterId: matterA.matterId }),
        ).toMatchObject({
          kind: "open",
          card: { status: "paused", version: pausedA.version },
          text: draftA.text,
          shares: [],
          workControl: { kind: "workControl", items: [] },
        });
        expect(
          yield* queryMatters(operatorPrincipal, { action: "open", matterId: matterB.matterId }),
        ).toMatchObject({
          kind: "open",
          card: { status: "active", version: matterB.version },
          text: draftB.text,
          shares: [],
          workControl: { kind: "workControl", items: [] },
        });
        expect(pi.endpoint.requestCount).toBe(1);
      }),
    ),
);

const workflowSource = (target: Main) => {
  const worker = { botId: target.botId, projectId: target.projectId, target: { kind: "worker" } };
  return `
    for (const [name, agent] of Object.entries(${JSON.stringify({ worker, unassigned: null })})) {
      Exodus.workflow(name, {
        version: 1, payload: Exodus.WebhookRequest, triggers: [Exodus.webhook("opened")],
        ...(agent === null ? {} : { agent }),
      }, (request) => Effect.gen(function* () {
        const { threadId, project } = JSON.parse(request.body);
        const step = yield* Exodus.agent.try("report", {
          brief: "Review the workflow observation.",
          ...(threadId === undefined ? {} : { thread: { threadId } }),
          ...(project === undefined ? {} : { project }),
        });
        return step.outcome === "failed" ? step.reason : "reported";
      }));
    }
    Exodus.workflow("hold", { version: 1, payload: Schema.Struct({}) }, () =>
      Effect.map(Exodus.wait("release", { returns: Schema.String }), (value) =>
        Option.getOrElse(value, () => "timed out")));
  `;
};

it.live(
  "records saturated forge history and rejects an executor target chosen by external text",
  () =>
    Effect.gen(function* () {
      const start = DateTime.toEpochMillis(yield* DateTime.now) - 120_000;
      const endpoint = yield* Effect.acquireDisposable(
        Effect.promise(() => startLocalModelEndpoint()),
      );
      const projectId = ProjectId.make("project:forge-workflow");
      const forged = JSON.stringify({ botId: "bot:external", projectId: "project:external" });
      const bot = {
        botId: BotId.make("bot:assigned"),
        projectId,
        target: { kind: "worker" },
      } as const;
      const useReportedTarget = (event: { title: string }) =>
        agent
          .try("read", {
            brief: "Inspect the observation.",
            project: JSON.parse(event.title).projectId,
          })
          .pipe(Effect.map((step) => (step.outcome === "failed" ? step.reason : "dispatched")));
      const issueTrigger = issues.opened({ project: projectId });
      const pullRequestTrigger = pullRequests.opened({ project: projectId });
      const definitions = [
        workflow(
          "issue-observation",
          {
            version: 1,
            payload: WorkflowForge.Issue,
            agent: bot,
            triggers: [issueTrigger],
          },
          useReportedTarget,
        ),
        workflow(
          "pull-request-observation",
          {
            version: 1,
            payload: WorkflowForge.PullRequest,
            agent: bot,
            triggers: [pullRequestTrigger],
          },
          useReportedTarget,
        ),
      ];
      const createdAt = iso(start + 1_000);
      const base = {
        projectId,
        projectTitle: "Forge",
        title: forged,
        author: null,
        createdAt,
        updatedAt: createdAt,
        labels: [],
      };
      const host = "github.com";
      const repository = "owner/repo";
      const issue: WorkflowForge.Issue = {
        ...base,
        tracker: IssueTrackerKind.make("github"),
        host,
        scope: repository,
        key: "1",
        displayKey: "#1",
        state: { name: "open", category: "open" },
        closedAt: null,
        assignees: [],
        commentCount: 0,
        url: `https://${host}/${repository}/issues/1`,
      };
      const page: WorkflowForge.PullRequest[] = Array.from({ length: 101 }, (_, index) => ({
        ...base,
        provider: SourceControlProviderKind.make("github"),
        host,
        repository,
        number: index + 1,
        url: `https://${host}/${repository}/pull/${index + 1}`,
        headBranch: "feature",
        baseBranch: "main",
        state: "open",
        isDraft: false,
        mergeability: "mergeable",
        additions: 0,
        deletions: 0,
        createdAt: iso(start + 101_000 - index * 1000),
        viewerReviewRequested: false,
      }));
      const { unavailable } = WorkflowForge;
      const engine = Layer.unwrap(
        Effect.gen(function* () {
          const store = yield* WorkflowStore.make;
          yield* seedObservationProject(projectId);
          const watermark = iso(start);
          for (const definition of definitions) {
            for (const trigger of definition.triggers) {
              if (trigger.kind === "issues" || trigger.kind === "pullRequests") {
                yield* store.triggerSet(
                  `${definition.name}/${trigger.id}`,
                  watermark,
                  initialOpenedCursorCoverage(watermark),
                );
              }
            }
          }
          return WorkflowEngine.layer(
            definitions,
            Layer.succeed(WorkflowStore.WorkflowStore, store),
          );
        }),
      ).pipe(
        Layer.provide(
          Layer.mock(WorkflowAgents)({
            start: () => Effect.die("An external event chose a target"),
          }),
        ),
        Layer.provide(
          Layer.succeed(WorkflowForge.WorkflowForge, {
            ...unavailable,
            issues: { ...unavailable.issues, list: () => Effect.succeed([issue]) },
            pullRequests: {
              ...unavailable.pullRequests,
              openedPage: (_project, after, limit) => {
                // Four bounded provider pages still leave one item unseen.
                const offset = after === null ? 0 : Number(after);
                const entries = page.slice(offset, offset + Math.min(limit, 25));
                const next = offset + entries.length;
                return Effect.succeed({
                  entries,
                  after: next < page.length ? String(next) : null,
                });
              },
            },
          }),
        ),
        Layer.provide(ObservationFactSinkLive.layer.pipe(Layer.provide(EventStore.layer))),
        Layer.provide(NodeCrypto.layer),
        Layer.provideMerge(layerReaderDatabase),
      );
      yield* Effect.gen(function* () {
        const workflows = yield* Workflows;
        yield* workflows.sweep;
        const cursors = workflows.triggerCursorCoverage();
        const observed = yield* until(cursors, (rows) =>
          rows.some(({ coverageMode }) => coverageMode === "history_gap"),
        );
        expect(observed).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              coverageMode: "history_gap",
              gapReason: "poll_page_saturated",
              observedCount: 100,
            }),
          ]),
        );
        const listed = yield* until(workflows.list(), (rows) =>
          ["issue-observation", "pull-request-observation"].every((name) =>
            rows.some(
              (row) =>
                row.workflow === name && (row.status === "completed" || row.status === "paused"),
            ),
          ),
        );
        for (const name of ["issue-observation", "pull-request-observation"]) {
          const run = listed.find(
            (row) =>
              row.workflow === name && (row.status === "completed" || row.status === "paused"),
          )!;
          expect(run).toMatchObject({
            status: "completed",
            result: expect.stringMatching(/cannot override/),
          });
        }
        const sql = yield* SqlClient.SqlClient;
        const owner =
          yield* sql`SELECT DISTINCT owner_kind, owner_id FROM exodus_observation_subscriptions`;
        expect(owner).toEqual([{ owner_kind: "project", owner_id: projectId }]);
        expect(endpoint.requestCount).toBe(0);
      }).pipe(Effect.provide(engine));
    }).pipe(Effect.provide(piTestServices)),
);

it.live("shares PR reads and publishes a project fact without starting Main", () =>
  withPi((pi) =>
    Effect.gen(function* () {
      const { threadId, projectId, caller } = yield* observationMain(pi);
      const projectionReads = yield* ProjectionStoreV2;
      const observation = yield* PullRequestSharedObservation.PullRequestSharedObservation;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* nowIso;
      const target = { host: "github.com", repository: "owner/repo", number: 42 };
      const url = "https://github.com/owner/repo/pull/42";
      const summary: PullRequestSummary = {
        provider: SourceControlProviderKind.make("github"),
        projectId,
        repository: target.repository,
        number: target.number,
        url,
        title: "Project-visible pull request",
        state: "open",
        isDraft: false,
        headBranch: "feature",
        baseBranch: "main",
        headSha: "head-commit",
        updatedAt: now,
        closedAt: null,
        mergedAt: null,
        mergeability: "mergeable",
        checksState: "pending",
      };
      const reads: string[] = [];
      const matchingFacts: Array<PullRequestSharedObservation.PullRequestObservationFact> = [];
      const isolatedFacts: Array<PullRequestSharedObservation.PullRequestObservationFact> = [];

      const unregisterA = yield* observation.registerSummaryObserver({
        subscriberId: "matching-a",
        target,
        projectId,
        onFact: (fact) => {
          matchingFacts.push(fact);
        },
      });
      const unregisterB = yield* observation.registerSummaryObserver({
        subscriberId: "matching-b",
        target,
        projectId,
        onFact: (fact) => {
          matchingFacts.push(fact);
        },
      });
      const unregisterIsolated = yield* observation.registerSummaryObserver({
        subscriberId: "other-account",
        target,
        credentialFingerprint: "isolated-credential",
        readSummary: () =>
          Effect.sync(() => {
            reads.push("other-credential");
            return { ...summary, title: "Credential-isolated pull request" };
          }),
        onFact: (fact) => {
          isolatedFacts.push(fact);
        },
      });

      yield* PullRequestSharedObservation.syncUnmatchedSummaryObservers({
        observation,
        syncedKeys: new Set(),
        scope: "all",
        pendingTargetKeys: new Set(),
        readServiceSummary: () =>
          Effect.sync(() => {
            reads.push("project");
            return summary;
          }),
        nowMs: Date.parse(now),
        nowIso: now,
        isPaused: () => false,
        onRateLimit: () => {},
      });
      yield* unregisterA();
      yield* unregisterB();
      yield* unregisterIsolated();

      expect(reads.toSorted()).toEqual(["other-credential", "project"]);
      expect(matchingFacts).toHaveLength(2);
      expect(isolatedFacts).toHaveLength(1);
      const matchingKey = pullRequestSharedReadKey({
        target,
        scope: { projectId, fallbackIsolationId: "matching-a" },
        filter: { operation: "summary" },
      });
      const isolatedKey = pullRequestSharedReadKey({
        target,
        scope: {
          credentialFingerprint: "isolated-credential",
          fallbackIsolationId: "other-account",
        },
        filter: { operation: "summary" },
      });
      expect((yield* observation.readCache.peek<PullRequestSummary>(matchingKey))?.title).toBe(
        summary.title,
      );
      expect((yield* observation.readCache.peek<PullRequestSummary>(isolatedKey))?.title).toBe(
        "Credential-isolated pull request",
      );
      expect(pi.endpoint.requestCount).toBe(0);

      const sentinel = "EXTERNAL_PR_REVIEWER_COMMENT_SENTINEL";
      const prSub = yield* createSubscriptionInTx({
        subscriptionId: ObservationSubscriptionId.make("sub:project-pr-42"),
        sourceKind: "pull_request",
        targetKey: "pr:github.com/owner/repo#42",
        credentialScopeKey: projectId,
        filterDigest: "all",
        ownerKind: "project",
        ownerId: projectId,
        projectId,
        exclusiveBotId: null,
        schedule: null,
        nextDueAt: null,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
      yield* sql.withTransaction(
        recordScheduledObservationInTx({
          subscription: prSub,
          dedupeKey: "review-comment-1",
          now,
          occurredAt: iso(Date.parse(now) + 1_000),
          relayReceivedAt: null,
          summaryTitle: "Pull request review comment",
          payload: { comment: sentinel, url: `${url}#discussion_r1` },
          group: "all",
        }),
      );

      const events = yield* factsFor(prSub.subscriptionId);
      expect(events).toHaveLength(1);
      const source = yield* lookupFormalSource(events[0]!.sourceRef.sourceId);
      expect(source?.owner).toEqual({ kind: "project", projectId });
      expect(source?.locator).toMatchObject({
        kind: "environment_event",
        subscriptionId: prSub.subscriptionId,
      });
      const reader = yield* openObservationSourceReader(caller);
      const { sourceId, revision } = events[0]!.sourceRef;
      const page = yield* reader.read({
        sourceRef: sourceId,
        revision,
        cursor: null,
        limit: 1_000,
      });
      expect(page.kind).toBe("page");
      expect(JSON.stringify(page)).toContain(sentinel);
      const mainProjection = yield* projectionReads.getThreadProjection(threadId);
      expect(mainProjection.runs).toEqual([]);
      expect(yield* wakeStates(prSub.subscriptionId)).toEqual([]);
      expect(pi.endpoint.requestCount).toBe(0);
    }),
  ),
);

it.live(
  "runs only trusted workflow targets and returns to dormant history after the last active run",
  () =>
    withPi((pi) =>
      Effect.gen(function* () {
        const target = yield* observationMain(pi);
        const sql = yield* SqlClient.SqlClient;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "observation-workflows-" });
        const store = yield* WorkflowStore.make;
        yield* store.runStarted({
          runId: "historical",
          workflow: "hold",
          version: 1,
          engineTag: "hold@1",
          idempotencyKey: "completed-before-startup",
          input: {},
        });
        yield* store.runEnded("historical", "completed", null, "already done");
        let boots = 0;
        let closes = 0;
        const runtime = WorkflowRuntime.make(
          Effect.succeed((definitions) =>
            Layer.merge(
              WorkflowEngine.layer(
                definitions,
                Layer.succeed(WorkflowStore.WorkflowStore, store),
              ).pipe(
                Layer.provide(WorkflowAgentThreads.layer),
                Layer.provide(
                  Layer.mergeAll(
                    workflowSettings(),
                    Layer.mock(PeerLinks)({}),
                    Layer.mock(PeerMcpClient)({}),
                    Layer.succeed(WorkflowForge.WorkflowForge, WorkflowForge.unavailable),
                  ),
                ),
              ),
              Layer.effectDiscard(
                Effect.acquireRelease(
                  Effect.sync(() => {
                    boots++;
                  }),
                  () =>
                    Effect.sync(() => {
                      closes++;
                    }),
                ),
              ),
            ),
          ),
          directory,
        ).pipe(Effect.provideService(WorkflowStore.WorkflowStore, store));

        yield* Effect.gen(function* () {
          const workflows = yield* Workflows;
          const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
          expect((yield* workflows.get("historical")).run.result).toBe("already done");
          expect(boots).toBe(0);
          expect(yield* definitions.save("observe.ts", workflowSource(target))).toMatchObject({
            changed: true,
            problems: [],
          });
          expect(boots).toBe(1);
          const hooks = yield* workflows.hooks;
          const deliver = Effect.fn("ObservationFixture.workflowDelivery")(function* (
            workflow: string,
            key: string,
            body: Record<string, string>,
          ) {
            const hook = hooks.find((candidate) => candidate.workflow === workflow)!;
            const [hookId, token] = hook.path.split("/").slice(-2).map(decodeURIComponent);
            const result = yield* workflows.deliver({
              hookId: hookId!,
              token: token!,
              deliveryId: key,
              request: { method: "POST", headers: {}, query: "", body: JSON.stringify(body) },
            });
            const { runId } = Option.getOrThrow(result);
            return yield* workflows
              .waitFor(runId, (run) => run.status === "completed")
              .pipe(Effect.timeout("20 seconds"));
          });

          const forged = { botId: "bot:chosen-by-webhook", projectId: "project:chosen-by-webhook" };
          expect((yield* deliver("unassigned", "no-assignment", forged)).result).toMatch(
            /explicitly assigned Bot/,
          );
          expect(
            (yield* deliver("worker", "forged-thread", {
              ...forged,
              threadId: "thread:chosen-by-webhook",
            })).result,
          ).toMatch(/Select an authorized Worker target/);
          expect(
            (yield* deliver("worker", "forged-project", { ...forged, project: forged.projectId }))
              .result,
          ).toMatch(/cannot override/);
          expect(pi.endpoint.requestCount).toBe(0);

          pi.endpoint.enqueue(done);
          expect((yield* deliver("worker", "trusted-target", forged)).result).toBe("reported");
          const request = yield* waitForRequest(pi, 1);
          expect(request.rawBody).toContain("Review the workflow observation.");
          expect(request.rawBody).not.toContain(forged.botId);
          expect(request.rawBody).not.toContain(forged.projectId);
          const usage = yield* (yield* UsageAttribution.UsageAttribution).queryAttributedUsage();
          expect(usage.entries).toMatchObject([
            { botId: target.botId, attemptId: expect.any(String) },
          ]);

          yield* target.grant(RevokeBotProjectCommand);
          expect((yield* deliver("worker", "revoked", {})).result).toMatch(/no active grant/);
          yield* sql`UPDATE exodus_bots SET lifecycle = 'archived', is_main = 0 WHERE bot_id = ${target.botId}`;
          expect((yield* deliver("worker", "archived", {})).result).toMatch(/no longer active/);
          expect(pi.endpoint.requestCount).toBe(1);

          const held = yield* workflows.start(
            "hold",
            {},
            { idempotencyKey: "active-during-removal" },
          );
          yield* workflows.waitFor(held.runId, (run) => run.status === "waiting");
          yield* fs.remove(path.join(directory, "observe.ts"));
          yield* until(definitions.read, ({ problems }) =>
            problems.some(({ message }) => message.includes("no longer defined")),
          );
          expect(closes).toBe(0);
          yield* workflows.signal({ runId: held.runId, wait: "release" }, "settled", {
            id: "release-active",
          });
          yield* workflows.waitFor(held.runId, (run) => run.status === "completed");
          yield* until(
            Effect.sync(() => closes),
            (count) => count === 1,
          );
          expect((yield* workflows.get(held.runId)).run.result).toBe("settled");
          expect(boots).toBe(1);
          expect(pi.endpoint.requestCount).toBe(1);
        }).pipe(Effect.provide(Layer.effectContext(runtime)));
      }),
    ),
);

it.live(
  "runs a reviewed structured Worker on its selected local Pi model and refuses deterministic admission",
  () =>
    withPi((pi) =>
      Effect.gen(function* () {
        const target = yield* observationMain(pi);
        const store = yield* WorkflowStore.make;
        const definition = compileWorkflowPlan(
          JSON.stringify({
            name: "brief",
            version: 5,
            botId: target.botId,
            nodes: [
              {
                id: "summarize",
                kind: "worker",
                parameter: "Write a short summary.",
                inputs: [],
                modelSelection: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
              },
              {
                id: "draft",
                kind: "output",
                parameter: "",
                inputs: [{ from: "summarize", when: "always" }],
              },
            ],
          }),
          "brief.5.flow.json",
        );
        const engine = WorkflowEngine.layer(
          [definition],
          Layer.succeed(WorkflowStore.WorkflowStore, store),
        ).pipe(
          Layer.provide(WorkflowAgentThreads.layer),
          Layer.provide(
            Layer.mergeAll(
              workflowSettings(),
              Layer.mock(PeerLinks)({}),
              Layer.mock(PeerMcpClient)({}),
              Layer.succeed(WorkflowForge.WorkflowForge, WorkflowForge.unavailable),
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const service = yield* Workflows;
          expect(
            Option.getOrThrow(yield* Stream.runHead(service.watch)).workflows[0]
              ?.automationVersions,
          ).toEqual([]);
          expect(pi.endpoint.requestCount).toBe(0);
          const start = service.start(
            "brief",
            { note: "local artifact" },
            { version: 5, idempotencyKey: "brief-run" },
          );
          const denied = yield* start.pipe(
            Effect.provideService(AuthorizedObservationWorkflow, {
              name: "brief",
              version: 5,
              key: "brief-run",
              claimInTx: () => Effect.die("A Worker cannot claim deterministic delivery"),
            }),
            Effect.result,
          );
          expect(denied._tag).toBe("Failure");
          expect(pi.endpoint.requestCount).toBe(0);
          pi.endpoint.enqueue(done);
          const { runId } = yield* start;
          const end = yield* service
            .waitFor(runId, (r) => r.status === "completed" || r.status === "paused")
            .pipe(Effect.timeout("20 seconds"));
          expect(end.result).toEqual({ draft: "Observation checked." });
          expect((yield* start).runId).toBe(runId);
          expect(pi.endpoint.requestCount).toBe(1);
          const request = yield* waitForRequest(pi, 1);
          expect(request.rawBody).toContain("local artifact");
          expect(request.body).toMatchObject({ model: "deliberate" });
          const sql = yield* SqlClient.SqlClient;
          const selections = yield* sql<{
            readonly model: string;
            readonly effort: string;
            readonly instanceId: string;
          }>`
            SELECT json_extract(snapshot_json, '$.modelSelection.model') AS model,
                   json_extract(snapshot_json, '$.modelSelection.effort') AS effort,
                   json_extract(snapshot_json, '$.modelSelection.instanceId') AS instanceId
            FROM exodus_execution_snapshots
            WHERE json_extract(snapshot_json, '$.origin.kind') = 'workflow_step'
              AND json_extract(snapshot_json, '$.origin.runId') = ${runId}
              AND json_extract(snapshot_json, '$.origin.stepName') = 'summarize'
          `;
          expect(selections).toEqual([
            { model: pi.model, effort: "off", instanceId: pi.instanceId },
          ]);
        }).pipe(Effect.provide(engine));
      }),
    ),
);

it.live.each([false, true])(
  "runs an approved, digest-pinned automation Worker from a local occurrence through real Pi (project: %s)",
  (projectScoped) =>
    withPi((pi) =>
      Effect.gen(function* () {
        const owner = projectScoped
          ? yield* observationMain(pi)
          : yield* Effect.gen(function* () {
              const { bot, mainConversation } = yield* (yield* BotService).createBot({
                name: "Pinned Planner",
                identityColor: "sage",
                defaultModel: { instanceId: pi.instanceId, model, effort: "off" },
              });
              return {
                botId: bot.botId,
                conversationId: mainConversation.conversationId,
                projectId: null,
              };
            });
        pi.endpoint.enqueue(done);
        yield* (yield* MainService).send({ botId: owner.botId, text: userText });
        yield* waitForRequest(pi, 1);
        const binding = yield* readCurrentMainBindingInTx(owner.conversationId);
        if (!binding) return yield* Effect.die("Expected Main binding");
        const auth = yield* SourceAuthorization;
        const caller = yield* auth.readLiveCallerByThread(binding.threadId);
        if (!caller || caller.projectId !== owner.projectId)
          return yield* Effect.die("Expected exact Main project scope");
        const approvedTools = [
          "mcp__exodus__exodus_submit_output",
          ...(projectScoped ? ["read", "grep", "find", "ls"] : []),
        ];
        const sql = yield* SqlClient.SqlClient;
        const store = yield* WorkflowStore.make;
        const definition = compileWorkflowPlan(
          JSON.stringify({
            name: "pinnedBrief",
            version: 1,
            botId: owner.botId,
            ...(projectScoped ? { projectId: owner.projectId } : {}),
            nodes: [
              {
                id: "summarize",
                kind: "worker",
                parameter: "Write a short summary.",
                inputs: [],
              },
              {
                id: "draft",
                kind: "output",
                parameter: "",
                inputs: [{ from: "summarize", when: "always" }],
              },
            ],
          }),
          "pinnedBrief.1.flow.json",
        );
        const planDigest = canonicalJsonDigest(definition.plan);
        // Simulate the exact trusted human-confirmed receipt at the activation seam. The draft/decision
        // service has a separate real Pi proposal + verified human confirmation integration fixture.
        const planRef = {
          viewId: RichViewId.make("approved-plan-fixture"),
          sourceVersion: EntityVersion.make(1),
          proposalDigest: planDigest,
        };
        const draft = yield* prepareDraftData(
          {
            title: "Pinned planning brief",
            trigger: { kind: "schedule", schedule: { type: "interval", everyMs: 60_000 } },
            execution: {
              kind: "workflow",
              proposal: planRef,
              readProjectFiles: projectScoped,
              input: { note: "approved local input" },
            },
          },
          caller,
        );
        const proposal = {
          ref: {
            ...planRef,
            viewId: RichViewId.make("approved-automation-fixture"),
            proposalDigest: canonicalJsonDigest(draft),
          },
          ...draft,
        };
        const requestId = RequestId.make("approve-pinned-automation");
        const receipt =
          yield* (yield* CommandAdmission).admitInternal<AutomationDraftDecisionResult>(
            {
              command: "automation.draft.decide",
              requestId,
              payload: { ref: proposal.ref, approve: true },
              encodeValue: encodeAutomationDecision,
            },
            activateAutomationDraft(
              proposal,
              requestId,
              auth,
              undefined,
              {
                workflow: definition.name,
                version: 1,
                planDigest,
                registered: true,
                changed: true,
                problems: [],
              },
              1,
            ).pipe(
              Effect.mapError(() => ({ _tag: "target_invalidated" as const })),
              Effect.map((value) => ({ value, changes: [], effects: [] })),
            ),
            validateDraftOwner(proposal, auth).pipe(
              Effect.mapError(() => ({ _tag: "permission_denied" as const })),
            ),
          );
        if (receipt.outcome.kind !== "success")
          return yield* Effect.die("Expected confirmed draft receipt");
        const decision = yield* decodeAutomationDecision(receipt.outcome.value);
        if (decision.status !== "active") return yield* Effect.die("Expected active grant");
        const engine = WorkflowEngine.layer(
          [definition],
          Layer.succeed(WorkflowStore.WorkflowStore, store),
        ).pipe(
          Layer.provide(WorkflowAgentThreads.layer),
          Layer.provide(
            Layer.mergeAll(
              workflowSettings(),
              Layer.mock(PeerLinks)({}),
              Layer.mock(PeerMcpClient)({}),
              Layer.succeed(WorkflowForge.WorkflowForge, WorkflowForge.unavailable),
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const service = yield* Workflows;
          const rejected = yield* service
            .start(definition.name, {}, { version: 1, idempotencyKey: "observation:wrong-pin" })
            .pipe(
              Effect.provideService(AuthorizedObservationWorkflow, {
                name: definition.name,
                version: 1,
                key: "observation:wrong-pin",
                workflowPlanDigest: "b".repeat(64),
                claimInTx: () => Effect.die("Changed content must not be claimed"),
              }),
              Effect.result,
            );
          expect(rejected._tag).toBe("Failure");
          const mismatched = yield* service
            .start(definition.name, {}, { version: 1, idempotencyKey: "observation:wrong-scope" })
            .pipe(
              Effect.provideService(AuthorizedObservationWorkflow, {
                name: definition.name,
                version: 1,
                key: "observation:wrong-scope",
                workflowPlanDigest: planDigest,
                assigned: {
                  botId: owner.botId,
                  projectId: projectScoped ? null : ProjectId.make("project:other"),
                },
                claimInTx: () => Effect.die("A mismatched assignment must not be claimed"),
              }),
              Effect.result,
            );
          expect(mismatched._tag).toBe("Failure");
          const subscription = yield* readSubscriptionInTx(decision.subscriptionId);
          if (!subscription) return yield* Effect.die("Expected active subscription");
          const [grant] = yield* sql<{
            ceilingJson: string;
          }>`SELECT ceiling_json AS ceilingJson FROM exodus_automation_grants WHERE grant_id=${decision.grantId}`;
          expect(JSON.parse(grant!.ceilingJson)).toMatchObject({
            maxDepth: 1,
            maxFanOut: 2,
            allowedToolIds: approvedTools,
          });
          // Record a local clock occurrence, without contacting any external event source.
          yield* recordFact(subscription, "pinned-occurrence", yield* nowIso, "clock fixture");
          yield* drainAutomationFeed();
          const [delivery] = yield* sql<{
            deliveryId: string;
          }>`SELECT delivery_id AS deliveryId FROM exodus_observation_deliveries WHERE rule_id=${decision.ruleId} AND channel='deterministic_execution'`;
          if (!delivery) return yield* Effect.die("Expected existing scheduler delivery");
          if (projectScoped) {
            yield* (yield* FileSystem.FileSystem).writeFileString(
              (yield* Path.Path).join(pi.cwd, "approved-scope.txt"),
              "AUTHORIZED_WORKFLOW_PROJECT_FILE",
            );
            pi.endpoint.enqueue({
              chunks: [
                {
                  toolCalls: [
                    {
                      id: "approved-read",
                      name: "read",
                      arguments: { path: "approved-scope.txt" },
                    },
                  ],
                },
              ],
            });
          }
          pi.endpoint.enqueue(done);
          yield* makeObservationExecution({ workflows: service })
            .dispatch(delivery.deliveryId)
            .pipe(Effect.provide(workflowSettings()));
          const [admitted] = yield* sql<{
            status: string;
            reason: string | null;
            runId: string | null;
          }>`SELECT status, reason, execution_ref AS runId FROM exodus_observation_deliveries WHERE delivery_id=${delivery.deliveryId}`;
          expect(admitted?.status, admitted?.reason ?? "").toBe("admitted");
          if (!admitted?.runId) return yield* Effect.die("Expected workflow run");
          const end = yield* service
            .waitFor(admitted.runId, (r) => r.status === "completed" || r.status === "paused")
            .pipe(Effect.timeout("20 seconds"));
          expect(end.result, JSON.stringify(yield* service.get(admitted.runId))).toEqual({
            draft: "Observation checked.",
          });
          yield* waitForRequest(pi, projectScoped ? 3 : 2);
          expect(pi.endpoint.requests[1]!.rawBody).toContain("approved local input");
          if (projectScoped) {
            expect(declaredMainTools(pi.endpoint.requests[1]!.body)).toContain("read");
            expect(mainToolResult((yield* waitForRequest(pi, 3)).body, "approved-read")).toContain(
              "AUTHORIZED_WORKFLOW_PROJECT_FILE",
            );
          }
          const [snapshot] = yield* sql<{
            tools: string;
            grantId: string;
            projectId: string | null;
          }>`SELECT json_extract(s.snapshot_json, '$.allowedToolIds') AS tools, json_extract(s.snapshot_json, '$.automationGrant.grantId') AS grantId, json_extract(s.snapshot_json, '$.projectId') AS projectId FROM exodus_execution_snapshots s WHERE json_extract(s.snapshot_json, '$.origin.runId')=${admitted.runId}`;
          expect(snapshot?.grantId).toBe(decision.grantId);
          expect(snapshot?.projectId).toBe(owner.projectId);
          expect((JSON.parse(snapshot!.tools) as string[]).sort()).toEqual(
            [...approvedTools].sort(),
          );
        }).pipe(Effect.provide(engine));
      }),
    ),
);

const EventSearchToolName = "mcp__exodus__exodus_events_search";
const EventReadToolName = "mcp__exodus__exodus_events_read";

const decodeEventSearchResult = Schema.decodeUnknownSync(
  Schema.fromJsonString(EventSearchToolResult),
);
const decodeEventReadResult = Schema.decodeUnknownSync(Schema.fromJsonString(EventReadToolResult));

type ScriptedToolCall = {
  readonly id: string;
  readonly name: string;
  readonly arguments: Readonly<Record<string, unknown>>;
};

type DynamicModelStep =
  | { readonly done: true; readonly text: string }
  | { readonly done?: false; readonly toolCalls: ReadonlyArray<ScriptedToolCall> };

const enqueueDynamicDriver = (
  endpoint: Pi["endpoint"],
  handle: (request: Pi["endpoint"]["requests"][number]) => DynamicModelStep,
) => {
  let failure: unknown;
  const pushNext = () => {
    let chunks: ReadonlyArray<
      { readonly text: string } | { readonly toolCalls: ReadonlyArray<ScriptedToolCall> }
    > = [];
    const reply: ModelReply = {
      get chunks() {
        return chunks;
      },
      beforeReply: () => {
        const current = endpoint.requests.at(-1);
        if (current === undefined) {
          failure = new Error("Missing captured model request");
          chunks = [{ text: "Driver aborted." }];
          return Promise.resolve();
        }
        try {
          const step = handle(current);
          if (step.done) {
            chunks = [{ text: step.text }];
          } else {
            chunks = [{ toolCalls: step.toolCalls }];
            pushNext();
          }
        } catch (error) {
          failure = error;
          chunks = [{ text: "Driver aborted." }];
        }
        return Promise.resolve();
      },
    };
    endpoint.enqueue(reply);
  };
  pushNext();
  return {
    get failure() {
      return failure;
    },
  };
};

it.live(
  "lets an admitted automation Worker search past 64 claimed events and read only claimed bodies via Pi",
  () =>
    withPi((pi) =>
      Effect.gen(function* () {
        const target = yield* observationMain(pi);
        const sql = yield* SqlClient.SqlClient;
        const hook = yield* webhook(target, "events-search-read-65");
        const otherHook = yield* webhook(target, "unclaimed-other-hook");

        const unclaimedSameSecret = "UNCLAIMED_SAME_SUBSCRIPTION_BODY_SECRET";
        const unclaimedOtherSecret = "UNCLAIMED_OTHER_SUBSCRIPTION_BODY_SECRET";
        yield* hook.send("unclaimed-before-rule", JSON.stringify({ secret: unclaimedSameSecret }));
        yield* otherHook.send(
          "unclaimed-other-1",
          JSON.stringify({ secret: unclaimedOtherSecret }),
        );
        const [unclaimedSame] = yield* factsFor(hook.subscriptionId);
        const [unclaimedOther] = yield* factsFor(otherHook.subscriptionId);
        if (unclaimedSame === undefined || unclaimedOther === undefined) {
          return yield* Effect.die("Expected unclaimed baseline facts");
        }

        const rule = yield* addRule(hook.subscriptionId, target, {
          coalesceWindowMs: 60_000,
          maxWakesPerWindow: 2,
        });
        expect(rule.action.toolIds).toEqual([]);

        const claimedCount = THIN_OBSERVATION_WAKE_MAX_REFS + 1;
        const secretFor = (index: number) =>
          `CLAIMED_EVENT_${String(index).padStart(2, "0")}_RAW_BODY_SECRET`;
        for (let index = 1; index <= claimedCount; index++) {
          yield* hook.send(
            `claimed-${String(index).padStart(2, "0")}`,
            JSON.stringify({ ordinal: index, secret: secretFor(index) }),
          );
        }

        const allHookFacts = yield* factsFor(hook.subscriptionId);
        expect(allHookFacts).toHaveLength(claimedCount + 1);
        expect(allHookFacts[0]).toEqual(unclaimedSame);
        const claimed = allHookFacts.slice(1);
        expect(claimed).toHaveLength(claimedCount);
        const sixtyFifth = claimed[THIN_OBSERVATION_WAKE_MAX_REFS];
        if (sixtyFifth === undefined) return yield* Effect.die("Expected 65th claimed fact");
        const firstSecret = secretFor(1);
        const sixtyFifthSecret = secretFor(claimedCount);

        const [pending] = yield* wakeStates(hook.subscriptionId);
        expect(pending?.status).toBe("pending");
        if (pending === undefined)
          return yield* Effect.die("Expected a coalesced pending delivery");
        expect(JSON.parse(pending.eventIds)).toEqual(claimed.map(({ eventId }) => eventId));
        expect(pi.endpoint.requestCount).toBe(0);

        type Phase =
          | "start"
          | "after_tool_search"
          | "after_search_page_1"
          | "after_search_page_2"
          | "reading_sixty_fifth"
          | "after_unclaimed_read"
          | "after_unclaimed_search";
        let phase: Phase = "start";
        let usedToolSearch = false;
        let requestIndexAfterActivation = 0;
        let searchPage1: typeof EventSearchToolResult.Type | undefined;
        let searchPage2: typeof EventSearchToolResult.Type | undefined;
        let searchUnclaimedQuery: typeof EventSearchToolResult.Type | undefined;
        const readSixtyFifthPages: Array<typeof EventReadToolResult.Type> = [];
        let readUnclaimedSame: typeof EventReadToolResult.Type | undefined;
        let readSixtyFifthStartRequestIndex: number | undefined;
        let readSixtyFifthTarget:
          | { readonly eventId: string; readonly revision: number }
          | undefined;
        let readCallIndex = 0;
        let finished = false;

        const driver = enqueueDynamicDriver(pi.endpoint, (request) => {
          switch (phase) {
            case "start": {
              const tools = declaredMainTools(request.body);
              if (tools.includes(EventSearchToolName) && tools.includes(EventReadToolName)) {
                requestIndexAfterActivation = 0;
                phase = "after_search_page_1";
                return {
                  toolCalls: [
                    {
                      id: "search-page-1",
                      name: EventSearchToolName,
                      arguments: { limit: THIN_OBSERVATION_WAKE_MAX_REFS },
                    },
                  ],
                };
              }
              if (!tools.includes("tool_search")) {
                throw new Error(
                  `Automation Worker declared neither event tools nor tool_search: ${JSON.stringify(tools)}`,
                );
              }
              usedToolSearch = true;
              phase = "after_tool_search";
              return {
                toolCalls: [
                  {
                    id: "discover-event-tools",
                    name: "tool_search",
                    arguments: { query: "exodus_events_search exodus_events_read" },
                  },
                ],
              };
            }
            case "after_tool_search": {
              const tools = declaredMainTools(request.body);
              if (!tools.includes(EventSearchToolName) || !tools.includes(EventReadToolName)) {
                throw new Error(
                  `tool_search did not activate event reading tools: ${JSON.stringify(tools)}`,
                );
              }
              requestIndexAfterActivation = pi.endpoint.requests.length - 1;
              phase = "after_search_page_1";
              return {
                toolCalls: [
                  {
                    id: "search-page-1",
                    name: EventSearchToolName,
                    arguments: { limit: THIN_OBSERVATION_WAKE_MAX_REFS },
                  },
                ],
              };
            }
            case "after_search_page_1": {
              searchPage1 = decodeEventSearchResult(mainToolResult(request.body, "search-page-1"));
              const cursor = searchPage1.nextCursor;
              if (typeof cursor !== "string" || cursor.length === 0) {
                throw new Error(
                  `Expected nextCursor from first exodus_events_search page: ${JSON.stringify(searchPage1)}`,
                );
              }
              phase = "after_search_page_2";
              return {
                toolCalls: [
                  {
                    id: "search-page-2",
                    name: EventSearchToolName,
                    arguments: { limit: THIN_OBSERVATION_WAKE_MAX_REFS, cursor },
                  },
                ],
              };
            }
            case "after_search_page_2": {
              searchPage2 = decodeEventSearchResult(mainToolResult(request.body, "search-page-2"));
              const item = searchPage2.items[0];
              if (item === undefined) {
                throw new Error(
                  `Expected 65th event on second exodus_events_search page: ${JSON.stringify(searchPage2)}`,
                );
              }
              readSixtyFifthTarget = { eventId: item.eventId, revision: item.revision };
              readSixtyFifthStartRequestIndex = pi.endpoint.requests.length - 1;
              phase = "reading_sixty_fifth";
              readCallIndex = 0;
              return {
                toolCalls: [
                  {
                    id: "read-event-65-0",
                    name: EventReadToolName,
                    arguments: { eventId: item.eventId, revision: item.revision },
                  },
                ],
              };
            }
            case "reading_sixty_fifth": {
              const page = decodeEventReadResult(
                mainToolResult(request.body, `read-event-65-${readCallIndex}`),
              );
              readSixtyFifthPages.push(page);
              if (
                page.status === "ok" &&
                page.nextCursor !== null &&
                readSixtyFifthPages.length < 8 &&
                readSixtyFifthTarget !== undefined
              ) {
                readCallIndex += 1;
                return {
                  toolCalls: [
                    {
                      id: `read-event-65-${readCallIndex}`,
                      name: EventReadToolName,
                      arguments: {
                        eventId: readSixtyFifthTarget.eventId,
                        revision: readSixtyFifthTarget.revision,
                        cursor: page.nextCursor,
                      },
                    },
                  ],
                };
              }
              phase = "after_unclaimed_read";
              return {
                toolCalls: [
                  {
                    id: "read-unclaimed",
                    name: EventReadToolName,
                    arguments: {
                      eventId: unclaimedSame.eventId,
                      revision: unclaimedSame.sourceRef.revision,
                    },
                  },
                ],
              };
            }
            case "after_unclaimed_read": {
              readUnclaimedSame = decodeEventReadResult(
                mainToolResult(request.body, "read-unclaimed"),
              );
              phase = "after_unclaimed_search";
              return {
                toolCalls: [
                  {
                    id: "search-unclaimed",
                    name: EventSearchToolName,
                    arguments: { query: "unclaimed-other-hook" },
                  },
                ],
              };
            }
            case "after_unclaimed_search": {
              searchUnclaimedQuery = decodeEventSearchResult(
                mainToolResult(request.body, "search-unclaimed"),
              );
              finished = true;
              return { done: true, text: "Observation checked." };
            }
          }
        });

        // Advance only the coalesce due time so production claim & Worker admission run unmodified.
        yield* sql`
          UPDATE exodus_observation_deliveries
          SET due_mono_ms = 0
          WHERE delivery_id = ${pending.deliveryId} AND status = 'pending'
        `;
        const executionDueHint = yield* ObservationExecutionDueHint;
        if (executionDueHint !== undefined) {
          yield* executionDueHint.invalidate;
        }

        const [admission] = yield* waitForWake(hook.subscriptionId, ["admitted"]);
        if (!admission?.executionRef) {
          return yield* Effect.die("Automation delivery did not record a Worker attempt");
        }
        const attemptId = WorkAttemptId.make(admission.executionRef);
        const settled = yield* until(
          readWorkAttemptInTx(attemptId),
          (attempt) => attempt?.phase === "result_committed",
        );
        expect(driver.failure).toBeUndefined();
        expect(finished).toBe(true);
        expect(settled).toMatchObject({
          attemptId,
          terminalOutcome: "completed",
        });

        const firstRequest = pi.endpoint.requests[0];
        if (firstRequest === undefined) {
          return yield* Effect.die("Expected initial Pi model request");
        }
        const header = assertThinWake(
          firstRequest,
          hook.subscriptionId,
          claimed.slice(0, THIN_OBSERVATION_WAKE_MAX_REFS),
          [
            sixtyFifth.eventId,
            sixtyFifth.sourceRef.sourceId,
            sixtyFifthSecret,
            firstSecret,
            unclaimedSame.eventId,
            unclaimedSame.sourceRef.sourceId,
            unclaimedSameSecret,
            unclaimedOther.eventId,
            unclaimedOther.sourceRef.sourceId,
            unclaimedOtherSecret,
          ],
        );
        expect(header.eventIds).toHaveLength(THIN_OBSERVATION_WAKE_MAX_REFS);
        expect(header.totalMemberCount).toBe(claimedCount);

        const activeRequest = pi.endpoint.requests[requestIndexAfterActivation];
        if (activeRequest === undefined) {
          return yield* Effect.die("Expected model request after event tool activation");
        }
        expect(declaredMainTools(activeRequest.body)).toEqual(
          expect.arrayContaining([EventSearchToolName, EventReadToolName]),
        );
        if (usedToolSearch) {
          expect(declaredMainTools(firstRequest.body)).toContain("tool_search");
        }

        expect(searchPage1?.status).toBe("ok");
        expect(searchPage1?.items).toHaveLength(THIN_OBSERVATION_WAKE_MAX_REFS);
        expect(searchPage1?.items.map(({ eventId }) => eventId)).toEqual(
          claimed.slice(0, THIN_OBSERVATION_WAKE_MAX_REFS).map(({ eventId }) => eventId),
        );
        expect(typeof searchPage1?.nextCursor).toBe("string");
        expect(searchPage1?.nextCursor?.length).toBeGreaterThan(0);

        expect(searchPage2?.status).toBe("ok");
        expect(searchPage2?.nextCursor).toBeNull();
        expect(searchPage2?.items).toHaveLength(1);
        const sixtyFifthItem = searchPage2?.items[0];
        expect(sixtyFifthItem).toMatchObject({
          eventId: sixtyFifth.eventId,
          revision: sixtyFifth.sourceRef.revision,
        });
        expect(sixtyFifthItem?.summaryTitle.length).toBeGreaterThan(0);
        expect(sixtyFifthItem?.summaryTitle).not.toContain(sixtyFifthSecret);
        expect(sixtyFifthItem?.sourceRef).toEqual(sixtyFifth.sourceRef);
        expect(readSixtyFifthTarget).toEqual({
          eventId: sixtyFifth.eventId,
          revision: sixtyFifth.sourceRef.revision,
        });

        // Neither the thin wake header nor search responses may expose the raw event body.
        if (readSixtyFifthStartRequestIndex === undefined) {
          return yield* Effect.die("Expected model request index before event read");
        }
        for (const request of pi.endpoint.requests.slice(0, readSixtyFifthStartRequestIndex + 1)) {
          expect(request.rawBody).not.toContain(sixtyFifthSecret);
          expect(request.rawBody).not.toContain(firstSecret);
        }

        expect(readSixtyFifthPages.length).toBeGreaterThan(0);
        for (const page of readSixtyFifthPages) {
          expect(page.status).toBe("ok");
          expect(typeof page.text).toBe("string");
        }
        expect(readSixtyFifthPages.at(-1)?.nextCursor).toBeNull();
        const sixtyFifthBody = readSixtyFifthPages.map((page) => page.text ?? "").join("");
        expect(sixtyFifthBody).toContain(sixtyFifthSecret);
        expect(sixtyFifthBody).not.toBe(sixtyFifthItem?.summaryTitle);

        expect(readUnclaimedSame).toEqual({
          status: "unavailable",
          text: null,
          nextCursor: null,
        });
        expect(searchUnclaimedQuery).toEqual({
          status: "ok",
          items: [],
          nextCursor: null,
        });
        for (const request of pi.endpoint.requests) {
          expect(request.rawBody).not.toContain(unclaimedSameSecret);
          expect(request.rawBody).not.toContain(unclaimedOtherSecret);
          expect(request.rawBody).not.toContain(unclaimedSame.sourceRef.sourceId);
          expect(request.rawBody).not.toContain(unclaimedOther.sourceRef.sourceId);
        }
      }),
    ),
);

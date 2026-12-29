import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  GMAIL_CONNECTOR_KIND,
  GMAIL_OBSERVATION_SOURCE_KIND,
  GMAIL_READONLY_SCOPE,
  normalizeMailFilter,
  normalizeMailTarget,
} from "@exodus/contracts/observation";
import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import {
  GrantSourceDisclosureCommand,
  RevokeSourceDisclosureCommand,
} from "@exodus/contracts/automation";
import { ExecutionSnapshotId } from "@exodus/contracts/execution";
import {
  AutomationGrantId,
  BindingId,
  BotId,
  ConversationId,
  MessageId,
  ObservationDeliveryId,
  ObservationRuleId,
  ObservationSubscriptionId,
  PositiveInt,
  ProviderInstanceId,
  RequestId,
  Revision,
  RunId,
  SourceDisclosureId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { dispatchDisclosureCommand } from "../../../src/access/disclosure/sourceDisclosureStore.ts";
import { externalAccountCredentialScopeKey } from "../../../src/access/secrets/oauthTokenManager.ts";
import { verifyHumanReadPrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import {
  deliverAutomationReportForCompletedWorkInTx,
  deliverAutomationReportInTx,
} from "../../../src/automation/delivery/automationReportDelivery.ts";
import { makeObservationExecution } from "../../../src/automation/delivery/observationExecution.ts";
import { recordScheduledObservationInTx } from "../../../src/automation/delivery/webhookObservation.ts";
import {
  AutomationGrants,
  layerAutomationGrants,
} from "../../../src/automation/grant/automationGrants.ts";
import { layerObservationCrud } from "../../../src/automation/rule/observationCrudService.ts";
import { layerObservationSources } from "../../../src/composition/connectors/observationCollectors.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { freezeExecutionSnapshot } from "../../../src/execution/binding/executionSnapshots.ts";
import { AuthorizedObservationWorkflow } from "../../../src/observation/fact-sink/workflowAdmissionPort.ts";
import * as ObservationQuery from "../../../src/observation/awareness/observationQuery.ts";
import { openObservationSourceReader } from "../../../src/observation/truth/observationSourceReader.ts";
import {
  createRuleInTx,
  createSubscriptionInTx,
  readObservationRuleInTx,
} from "../../../src/observation/truth/observationStore.ts";
import * as DomainEvents from "../../../src/platform/sqlite/DomainEvents.ts";
import { lookupFormalSource } from "../../../src/source/reader/SourceReader.ts";
import { mainMessageDigest } from "../../../src/source/reader/mainMessageSources.ts";
import {
  attachAttemptRunIdInTx,
  cancelWorkItemInTx,
  createWorkItemWithInitialAttemptInTx,
  recordAttemptTerminalInTx,
} from "../../../src/work/item/workStore.ts";
import {
  publishCompletedWorkResultInTx,
  WorkResultAutomationReportParticipant,
} from "../../../src/work/result/workResultPublication.ts";
import {
  botId,
  caller,
  grantProject,
  insertBinding,
  layer as authorizationLayer,
  mainCaller,
  operatorPrincipal,
  otherBotId,
  otherCaller,
  projectA,
  revokeProject,
  roomCaller,
  roomId,
  seedMainBot,
  seedOtherBot,
  seedRoomMember,
  seedWorker,
  workerCaller,
} from "../../access/session/Authorization.testkit.ts";
import { ledger } from "../../observation/truth/observationLedger.testkit.ts";

import * as DueHint from "../../../src/platform/clock/DueHint.ts";
import { ObservationExecutionDueHint } from "../../../src/platform/clock/SchedulerDueHints.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import * as WorkflowStore from "../../../src/workflow/run/WorkflowStore.ts";
import { compileWorkflowPlan } from "../../../src/workflow/definition/plan.ts";
import * as WorkflowEngine from "../../../src/workflow/run/WorkflowEngine.ts";
import { Workflows } from "../../../src/workflow/run/Workflows.ts";
import { WorkflowAgents } from "../../../src/workflow/step/WorkflowAgents.ts";

const services = Layer.mergeAll(
  layerObservationSources,
  layerObservationCrud,
  layerAutomationGrants,
  ObservationQuery.layer,
  Layer.succeed(WorkResultAutomationReportParticipant, {
    deliverForAutomationWorkInTx: deliverAutomationReportForCompletedWorkInTx,
  }),
).pipe(
  Layer.provideMerge(ledger),
  Layer.provideMerge(authorizationLayer),
  Layer.provideMerge(ServerSettings.layerTest()),
);

const t1 = "2026-11-28T00:00:00.000Z";
const otherRoomCaller = caller({
  bindingId: BindingId.make("binding:room:other"),
  conversationId: roomCaller.conversationId,
  botId: otherBotId,
  kind: "room_member",
  projectId: projectA,
  threadId: ThreadId.make("thread:room:other"),
});
const encodeWorkflowResult = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const seedProjectAndRoom = Effect.fn("ReportDeliveryFixture.seedRoom")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectA}, 'Granted Project', '/workspace', '[]', ${t1}, ${t1})
  `;
  yield* seedMainBot();
  yield* seedOtherBot();
  yield* seedRoomMember();
  yield* sql`
    INSERT INTO exodus_rooms (room_id, conversation_id, name, coordinator_bot_id, project_id, next_seq, revision, created_at, updated_at)
    VALUES (${roomId}, ${roomCaller.conversationId}, 'Ops Room', ${botId}, ${projectA}, 1, 1, ${t1}, ${t1})
  `;
  yield* sql`
    INSERT INTO exodus_room_members (room_id, bot_id, status, revision, joined_at, removed_at, updated_at)
    VALUES (${roomId}, ${botId}, 'active', 1, ${t1}, NULL, ${t1}), (${roomId}, ${otherBotId}, 'active', 1, ${t1}, NULL, ${t1})
  `;
  yield* insertBinding({
    bindingId: otherRoomCaller.bindingId,
    conversationId: roomCaller.conversationId,
    botId: otherBotId,
    kind: "room_member",
    projectId: projectA,
    threadId: otherRoomCaller.threadId,
  });
});

function buildGrantCeiling(input: {
  readonly responsibleBotId?: BotId;
  readonly ownerKind?: "project" | "user_private";
  readonly executorKind?: "bot_worker" | "deterministic_workflow";
  readonly workflowName?: string;
  readonly allowedReportConversationIds?: ReadonlyArray<ConversationId>;
}) {
  const targetBotId = input.responsibleBotId ?? botId;
  const audience = { kind: "bot_private" as const, botId: targetBotId };
  const allowedAction =
    input.executorKind === "deterministic_workflow"
      ? {
          schemaVersion: 1 as const,
          executorKind: "deterministic_workflow" as const,
          workflowName: input.workflowName ?? "repo-watch",
          workflowVersion: PositiveInt.make(1),
          audience,
        }
      : { schemaVersion: 1 as const, executorKind: "bot_worker" as const, toolIds: [], audience };
  return {
    schemaVersion: 1 as const,
    sourceSelectors: [
      input.ownerKind === "user_private"
        ? ({ ownerKind: "user_private" } as const)
        : ({ ownerKind: "project", projectId: projectA } as const),
    ],
    triggers: [
      input.ownerKind === "user_private" ? GMAIL_OBSERVATION_SOURCE_KIND : ("webhook" as const),
    ],
    allowedActions: [allowedAction],
    allowedToolIds: [],
    allowedAudiences: [audience],
    ...(input.allowedReportConversationIds === undefined
      ? {}
      : { allowedReportConversationIds: input.allowedReportConversationIds }),
    runtimeCeiling: { maxRuntimeMode: "approval-required" as const },
    minIntervalMs: 0,
    quotaWindowMs: 60_000,
    maxRunsPerWindow: 5,
    maxCostUnitsPerWindow: null,
    maxConcurrency: 1,
    maxDepth: 1,
    maxFanOut: 5,
    allowWebhook: true,
    allowOfflineCatchup: false,
  };
}

const putReportGrant = Effect.fn("ReportDeliveryFixture.putGrant")(function* (input: {
  readonly grantId: AutomationGrantId;
  readonly responsibleBotId?: BotId;
  readonly allowedReportConversationIds?: ReadonlyArray<ConversationId>;
  readonly ownerKind?: "project" | "user_private";
  readonly executorKind?: "bot_worker" | "deterministic_workflow";
  readonly workflowName?: string;
  readonly expectedVersion?: Revision | null;
}) {
  const targetBotId = input.responsibleBotId ?? botId;
  const grants = yield* AutomationGrants;
  const receipt = yield* grants.dispatchCommand({
    command: "automation.putGrant",
    requestId: RequestId.make(`grant:${input.grantId}:${input.expectedVersion ?? 0}`),
    expectedVersion: input.expectedVersion ?? null,
    payload: {
      grantId: input.grantId,
      botId: targetBotId,
      projectId: projectA,
      ceiling: buildGrantCeiling(input),
    },
  });
  expect(receipt.outcome.kind).toBe("success");
});

const seedRuleAndEvent = Effect.fn("ReportDeliveryFixture.seedRuleEvent")(function* (input: {
  readonly suffix: string;
  readonly responsibleBotId?: BotId;
  readonly ownerKind?: "project" | "user_private";
  readonly executorKind?: "bot_worker" | "deterministic_workflow";
  readonly workflowName?: string;
  readonly subject?: string;
  readonly allowedReportConversationIds: ReadonlyArray<ConversationId>;
  readonly reportTargetConversationId: ConversationId | null;
  readonly payload?: Record<string, string>;
  readonly params?: Record<string, string>;
}) {
  const sql = yield* SqlClient.SqlClient;
  const targetBotId = input.responsibleBotId ?? botId;
  const grantId = AutomationGrantId.make(`grant:${input.suffix}`);
  yield* putReportGrant({
    grantId,
    ...(input.responsibleBotId === undefined ? {} : { responsibleBotId: input.responsibleBotId }),
    ...(input.ownerKind === undefined ? {} : { ownerKind: input.ownerKind }),
    ...(input.executorKind === undefined ? {} : { executorKind: input.executorKind }),
    ...(input.workflowName === undefined ? {} : { workflowName: input.workflowName }),
    allowedReportConversationIds: input.allowedReportConversationIds,
  });
  const mailbox =
    input.ownerKind === "user_private" ? { accountId: input.suffix, label: "INBOX" } : null;
  const credentialScopeKey = mailbox
    ? externalAccountCredentialScopeKey(GMAIL_CONNECTOR_KIND, mailbox.accountId)
    : projectA;
  if (mailbox) {
    yield* sql`
      INSERT INTO exodus_external_accounts (
        account_id, connector_kind, subject, scopes_json, credential_scope_key, status,
        secret_generation, published_generation, authorize_url, token_url, created_at, updated_at
      ) VALUES (${mailbox.accountId}, ${GMAIL_CONNECTOR_KIND}, 'synthetic',
        ${JSON.stringify([GMAIL_READONLY_SCOPE])}, ${credentialScopeKey}, 'active',
        1, 1, 'https://unused.invalid/authorize', 'https://unused.invalid/token', ${t1}, ${t1})
    `;
  }
  const sub = yield* createSubscriptionInTx({
    subscriptionId: ObservationSubscriptionId.make(`sub:${input.suffix}`),
    sourceKind: mailbox ? GMAIL_OBSERVATION_SOURCE_KIND : "webhook",
    targetKey: mailbox ? normalizeMailTarget(mailbox) : input.suffix,
    credentialScopeKey,
    filterDigest: mailbox ? normalizeMailFilter(mailbox) : "all",
    ownerKind: input.ownerKind ?? "project",
    ownerId: input.ownerKind === "user_private" ? "user" : projectA,
    projectId: input.ownerKind === "user_private" ? null : projectA,
    exclusiveBotId: null,
    schedule: null,
    nextDueAt: null,
    status: "active",
    createdAt: t1,
    updatedAt: t1,
  });
  const rule = yield* createRuleInTx({
    ruleId: ObservationRuleId.make(`rule:${input.suffix}`),
    subscriptionId: sub.subscriptionId,
    executorKind: input.executorKind ?? "bot_worker",
    responsibleBotId: targetBotId,
    targetProjectId: projectA,
    workflowName:
      input.executorKind === "deterministic_workflow" ? (input.workflowName ?? "repo-watch") : null,
    creatorKind: "user",
    grantId,
    grantRevision: Revision.make(1),
    action: {
      schemaVersion: 1,
      executorKind: input.executorKind ?? "bot_worker",
      ...(input.executorKind === "deterministic_workflow"
        ? { workflowVersion: PositiveInt.make(1) }
        : {}),
      subject: input.subject ?? `Watch ${input.suffix}`,
      params: input.params ?? {},
      toolIds: [],
      audience: { kind: "bot_private", botId: targetBotId },
      ...(input.reportTargetConversationId === null
        ? {}
        : { reportTargetConversationId: input.reportTargetConversationId }),
    },
    ...(input.reportTargetConversationId === null
      ? {}
      : { reportTargetConversationId: input.reportTargetConversationId }),
    pendingProposal: null,
    resumeAfterSequence: null,
    coalesceWindowMs: 0,
    offlineCatchupEnabled: false,
    maxWakesPerWindow: PositiveInt.make(5),
    quotaWindowMs: PositiveInt.make(60_000),
    status: "active",
    createdAt: t1,
    updatedAt: t1,
  });
  yield* sql.withTransaction(
    recordScheduledObservationInTx({
      subscription: sub,
      dedupeKey: `event:${input.suffix}`,
      now: t1,
      occurredAt: t1,
      relayReceivedAt: null,
      summaryTitle: `Event ${input.suffix}`,
      payload: input.payload ?? { status: "ok" },
      group: "all",
    }),
  );
  const [deliveryRow] = yield* sql<{ deliveryId: ObservationDeliveryId }>`
    SELECT delivery_id AS deliveryId FROM exodus_observation_deliveries WHERE rule_id = ${rule.ruleId} LIMIT 1
  `;
  return { subscription: sub, rule, deliveryId: deliveryRow!.deliveryId };
});

const runAutomationWorkerPublication = Effect.fn("ReportDeliveryFixture.runWorker")(
  function* (input: {
    readonly deliveryId: ObservationDeliveryId;
    readonly runId: string;
    readonly messageId: string;
    readonly text: string;
    readonly snapshotId?: ExecutionSnapshotId;
    readonly disclosureId?: SourceDisclosureId;
    readonly subscriptionId?: ObservationSubscriptionId;
  }) {
    const sql = yield* SqlClient.SqlClient;
    if (
      input.snapshotId !== undefined &&
      input.disclosureId !== undefined &&
      input.subscriptionId !== undefined
    ) {
      const frozen = yield* freezeExecutionSnapshot({
        snapshotId: input.snapshotId,
        bindingId: workerCaller.bindingId,
        bindingGeneration: PositiveInt.make(1),
        conversationId: workerCaller.conversationId,
        projectId: workerCaller.projectId,
        t3ThreadId: workerCaller.threadId,
        workspaceIdentity: {
          cwdSource: "override",
          cwd: "/workspace",
          trackedRoots: [],
          extraRoots: [],
        },
        modelSelection: {
          instanceId: ProviderInstanceId.make("pi"),
          model: "local/baseline",
          effort: "off",
        },
        allowedToolIds: [],
        toolPolicyRevision: Revision.make(1),
        allowedSkillIds: [],
        origin: { kind: "automation", deliveryId: input.deliveryId },
        disclosures: [
          {
            disclosureId: input.disclosureId,
            revision: Revision.make(1),
            sourceId: null,
            sourceRevision: null,
            subscriptionId: input.subscriptionId,
            expiresAt: null,
          },
        ],
        audience: { kind: "bot_private", botId },
        createdAt: t1,
      });
      expect(frozen).toBe(true);
    }
    const { workItem } = yield* sql.withTransaction(
      createWorkItemWithInitialAttemptInTx({
        goal: "Summarize observation",
        completionCondition: "Report ready",
        origin: {
          conversationId: null,
          bindingId: null,
          messageId: null,
          initiator: { kind: "automation", deliveryId: input.deliveryId },
          audience: { kind: "bot_private", botId },
        },
        responsibleBotId: botId,
        projectId: projectA,
        bindingId: workerCaller.bindingId,
        childThreadId: workerCaller.threadId,
        launchMode: "idle_standalone",
        parentRunId: null,
        delegatedTaskId: null,
        ...(input.snapshotId === undefined ? {} : { executionSnapshotId: input.snapshotId }),
        now: t1,
      }),
    );
    const runId = RunId.make(input.runId);
    yield* sql`
    INSERT INTO exodus_messages (message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json)
    VALUES (${MessageId.make(input.messageId)}, ${workerCaller.threadId}, ${runId}, 'assistant', 0, ${t1}, ${t1}, json_object('text', ${input.text}))
  `;
    expect(
      yield* sql.withTransaction(
        publishCompletedWorkResultInTx(workerCaller.threadId, workItem, runId, t1),
      ),
    ).not.toBeNull();
    return workItem;
  },
);

it.effect(
  "delivers Worker L1 report to Main with zero turns/outbox, idempotency, and SourceReader paging",
  () =>
    Effect.gen(function* () {
      yield* seedProjectAndRoom();
      yield* seedWorker();
      yield* grantProject("grant:project:main", { botId, projectId: projectA });
      const sql = yield* SqlClient.SqlClient;
      const { rule, deliveryId } = yield* seedRuleAndEvent({
        suffix: "main-report",
        subject: "Nightly CI Digest",
        allowedReportConversationIds: [mainCaller.conversationId],
        reportTargetConversationId: mainCaller.conversationId,
      });
      const markdownBody = "# Nightly CI Report\n\nAll 42 suites passed cleanly across packages.";
      const workItem = yield* runAutomationWorkerPublication({
        deliveryId,
        runId: "worker-run-main-report",
        messageId: "worker-msg-main",
        text: markdownBody,
      });

      const reports = yield* sql<{
        reportId: string;
        sourceId: string;
        deliveryStatus: string;
        withheldReason: string | null;
      }>`
      SELECT report_id AS reportId, source_id AS sourceId, delivery_status AS deliveryStatus, withheld_reason AS withheldReason
      FROM exodus_automation_reports WHERE delivery_id = ${deliveryId}
    `;
      expect(reports).toHaveLength(1);
      expect(reports[0]).toMatchObject({ deliveryStatus: "delivered", withheldReason: null });
      const source = yield* lookupFormalSource(reports[0]!.sourceId as never);
      expect(source).toMatchObject({
        owner: { kind: "bot_private", botId },
        locator: { kind: "automation_report", ruleId: rule.ruleId, reportId: reports[0]!.reportId },
        author: { kind: "system" },
        digest: mainMessageDigest(markdownBody),
      });

      const events = yield* DomainEvents.readPage(sql, {
        afterSequence: 0,
        throughSequence: Number.MAX_SAFE_INTEGER,
        limit: 50,
      });
      expect(
        events.some(
          (entry) =>
            entry.event.change.kind === "upsert" &&
            entry.event.change.entity.entity === "automation_report" &&
            entry.event.change.entity.value.reportId === reports[0]!.reportId,
        ),
      ).toBe(true);
      expect(yield* sql`SELECT effect_id FROM exodus_effect_outbox`).toHaveLength(0);
      expect(
        yield* sql`SELECT run_id FROM exodus_runs WHERE thread_id = ${mainCaller.threadId}`,
      ).toHaveLength(0);
      expect(
        yield* sql`SELECT message_id FROM exodus_messages WHERE thread_id = ${mainCaller.threadId}`,
      ).toHaveLength(0);

      const readerMain = yield* openObservationSourceReader(mainCaller);
      const page1 = yield* readerMain.read({
        sourceRef: source!.sourceId,
        revision: Revision.make(1),
        cursor: null,
        limit: 25,
      });
      expect(page1.kind).toBe("page");
      if (page1.kind !== "page") return;
      const page2 = yield* readerMain.read({
        sourceRef: source!.sourceId,
        revision: Revision.make(1),
        cursor: page1.nextCursor,
        limit: 200,
      });
      expect(page2).toMatchObject({ kind: "page", nextCursor: null });
      if (page2.kind !== "page") return;
      expect(page1.text + page2.text).toBe(markdownBody);

      for (const deniedCaller of [otherCaller, roomCaller]) {
        const reader = yield* openObservationSourceReader(deniedCaller);
        expect(
          (yield* reader.read({
            sourceRef: source!.sourceId,
            revision: Revision.make(1),
            cursor: null,
            limit: 100,
          })).kind,
        ).toBe("unauthorized");
      }
      expect(
        yield* sql.withTransaction(
          deliverAutomationReportInTx({
            deliveryId,
            ruleId: rule.ruleId,
            workItemId: workItem.workItemId,
            responsibleBotId: botId,
            title: "Dup",
            summary: "Dup",
            bodyMarkdown: "Dup",
            evidenceRefs: [],
            now: t1,
          }),
        ),
      ).toEqual([]);
      expect(
        yield* sql`SELECT report_id FROM exodus_automation_reports WHERE delivery_id = ${deliveryId}`,
      ).toHaveLength(1);
    }).pipe(Effect.provide(services)),
);

it.effect(
  "delivers Room L1 report to active Room members only and withholds if member project grant is revoked",
  () =>
    Effect.gen(function* () {
      yield* seedProjectAndRoom();
      yield* grantProject("grant:room:bot1", { botId, projectId: projectA });
      yield* grantProject("grant:room:bot2", { botId: otherBotId, projectId: projectA });
      const sql = yield* SqlClient.SqlClient;
      const { subscription, rule, deliveryId } = yield* seedRuleAndEvent({
        suffix: "room-ok",
        allowedReportConversationIds: [roomCaller.conversationId],
        reportTargetConversationId: roomCaller.conversationId,
      });
      const body = "Shared deploy succeeded cleanly.";
      expect(
        yield* sql.withTransaction(
          deliverAutomationReportInTx({
            deliveryId,
            ruleId: rule.ruleId,
            workItemId: null,
            responsibleBotId: botId,
            title: "Shared deploy",
            summary: body,
            bodyMarkdown: body,
            evidenceRefs: [],
            now: t1,
          }),
        ),
      ).toHaveLength(1);

      const [row] = yield* sql<{
        sourceId: string;
        deliveryStatus: string;
      }>`SELECT source_id AS sourceId, delivery_status AS deliveryStatus FROM exodus_automation_reports WHERE delivery_id = ${deliveryId}`;
      expect(row?.deliveryStatus).toBe("delivered");
      expect((yield* lookupFormalSource(row!.sourceId as never))?.owner).toEqual({
        kind: "room",
        roomId,
      });

      for (const member of [roomCaller, otherRoomCaller]) {
        const reader = yield* openObservationSourceReader(member);
        expect(
          yield* reader.read({
            sourceRef: row!.sourceId as never,
            revision: Revision.make(1),
            cursor: null,
            limit: 100,
          }),
        ).toMatchObject({ kind: "page", text: body });
      }
      const outsiderReader = yield* openObservationSourceReader(otherCaller);
      expect(
        (yield* outsiderReader.read({
          sourceRef: row!.sourceId as never,
          revision: Revision.make(1),
          cursor: null,
          limit: 100,
        })).kind,
      ).toBe("unauthorized");

      yield* revokeProject("revoke:room:member2", { botId: otherBotId, projectId: projectA });
      yield* sql.withTransaction(
        recordScheduledObservationInTx({
          subscription,
          dedupeKey: "room-after-revoke",
          now: t1,
          occurredAt: t1,
          relayReceivedAt: null,
          summaryTitle: "After revoke",
          payload: { change: "after" },
          group: "all",
        }),
      );
      const [nextDelivery] = yield* sql<{
        deliveryId: ObservationDeliveryId;
      }>`SELECT delivery_id AS deliveryId FROM exodus_observation_deliveries WHERE rule_id = ${rule.ruleId} AND delivery_id <> ${deliveryId} LIMIT 1`;
      yield* sql.withTransaction(
        deliverAutomationReportInTx({
          deliveryId: nextDelivery!.deliveryId,
          ruleId: rule.ruleId,
          workItemId: null,
          responsibleBotId: botId,
          title: "Blocked",
          summary: "Member lost grant",
          bodyMarkdown: "Blocked project content",
          evidenceRefs: [],
          now: t1,
        }),
      );
      expect(
        yield* sql<{
          deliveryStatus: string;
        }>`SELECT delivery_status AS deliveryStatus FROM exodus_automation_reports WHERE delivery_id = ${nextDelivery!.deliveryId}`,
      ).toEqual([{ deliveryStatus: "withheld_disclosure" }]);
    }).pipe(Effect.provide(services)),
);

it.effect.each(["grant narrowed", "subscription retargeted"] as const)(
  "withholds a finished Worker report despite an unchanged recipient (%s)",
  (mode) =>
    Effect.gen(function* () {
      yield* seedProjectAndRoom();
      yield* seedWorker();
      yield* grantProject("grant:project:narrowed", { botId, projectId: projectA });
      const sql = yield* SqlClient.SqlClient;
      const allowedReportConversationIds = [mainCaller.conversationId];
      const { rule, subscription, deliveryId } = yield* seedRuleAndEvent({
        suffix: "narrowed",
        allowedReportConversationIds,
        reportTargetConversationId: mainCaller.conversationId,
      });
      if (mode === "grant narrowed") {
        yield* putReportGrant({
          grantId: rule.grantId!,
          expectedVersion: Revision.make(1),
          ownerKind: "user_private",
          allowedReportConversationIds,
        });
      } else {
        const dispatch = yield* makeCommandDispatch(operatorPrincipal);
        const changed = yield* dispatch<"observation.subscription.update">({
          command: "observation.subscription.update",
          requestId: RequestId.make("retarget-observation"),
          expectedVersion: subscription.version,
          payload: {
            subscriptionId: subscription.subscriptionId,
            targetKey: "webhook:replacement",
          },
        });
        expect(changed.outcome.kind).toBe("success");
      }
      yield* runAutomationWorkerPublication({
        deliveryId,
        runId: "worker-run-narrowed",
        messageId: "worker-msg-narrowed",
        text: "Previously authorized project summary",
      });
      expect(
        yield* sql`SELECT delivery_status FROM exodus_automation_reports WHERE delivery_id = ${deliveryId}`,
      ).toEqual([{ delivery_status: "withheld_disclosure" }]);
    }).pipe(Effect.provide(services)),
);

it.effect(
  "withholds private observations targeting a Room or revoked live disclosures behind restricted_work",
  () =>
    Effect.gen(function* () {
      yield* seedProjectAndRoom();
      yield* seedWorker();
      yield* grantProject("grant:priv:main", { botId, projectId: projectA });
      const sql = yield* SqlClient.SqlClient;
      const { subscription, rule, deliveryId } = yield* seedRuleAndEvent({
        suffix: "priv-room",
        ownerKind: "user_private",
        allowedReportConversationIds: [roomCaller.conversationId, mainCaller.conversationId],
        reportTargetConversationId: roomCaller.conversationId,
        payload: { secret: "DO_NOT_LEAK_TO_ROOM" },
      });
      const disclosureId = SourceDisclosureId.make("disc:priv-room");
      expect(
        (yield* dispatchDisclosureCommand({
          command: GrantSourceDisclosureCommand,
          requestId: RequestId.make("grant:disc:priv-room"),
          payload: {
            disclosureId,
            targetBotId: botId,
            ruleId: rule.ruleId,
            subscriptionId: subscription.subscriptionId,
          },
        })).outcome.kind,
      ).toBe("success");
      yield* runAutomationWorkerPublication({
        deliveryId,
        runId: "worker-run-priv-room",
        messageId: "worker-msg-priv-room",
        text: "Sensitive summary from private mail",
        snapshotId: ExecutionSnapshotId.make("snap:priv-room"),
        disclosureId,
        subscriptionId: subscription.subscriptionId,
      });

      const [withheld] = yield* sql<{
        sourceId: string;
        deliveryStatus: string;
        withheldReason: string | null;
      }>`SELECT source_id AS sourceId, delivery_status AS deliveryStatus, withheld_reason AS withheldReason FROM exodus_automation_reports WHERE delivery_id = ${deliveryId}`;
      expect(withheld?.deliveryStatus).toBe("withheld_disclosure");
      expect(withheld?.withheldReason).toBeTruthy();
      expect((yield* lookupFormalSource(withheld!.sourceId as never))?.owner).toEqual({
        kind: "restricted_work",
        workItemId: deliveryId,
      });

      for (const botCaller of [roomCaller, otherRoomCaller, mainCaller, otherCaller]) {
        const reader = yield* openObservationSourceReader(botCaller);
        expect(
          (yield* reader.read({
            sourceRef: withheld!.sourceId as never,
            revision: Revision.make(1),
            cursor: null,
            limit: 200,
          })).kind,
        ).toBe("unauthorized");
      }
      const human = verifyHumanReadPrincipal({
        sessionId: "report-audit",
        subject: "owner",
        scopes: [AuthOrchestrationReadScope],
      });
      expect(human).toBeDefined();
      expect(
        yield* (yield* openObservationSourceReader(human!)).read({
          sourceRef: withheld!.sourceId as never,
          revision: Revision.make(1),
          cursor: null,
          limit: 200,
        }),
      ).toMatchObject({ kind: "page", text: "Sensitive summary from private mail" });
      expect(
        yield* sql`SELECT run_id FROM exodus_runs WHERE thread_id = ${roomCaller.threadId}`,
      ).toHaveLength(0);

      const mainPrivate = yield* seedRuleAndEvent({
        suffix: "priv-main-revoked",
        ownerKind: "user_private",
        allowedReportConversationIds: [mainCaller.conversationId],
        reportTargetConversationId: mainCaller.conversationId,
      });
      const revDiscId = SourceDisclosureId.make("disc:priv-main");
      expect(
        (yield* dispatchDisclosureCommand({
          command: GrantSourceDisclosureCommand,
          requestId: RequestId.make("grant:disc:priv-main"),
          payload: {
            disclosureId: revDiscId,
            targetBotId: botId,
            ruleId: mainPrivate.rule.ruleId,
            subscriptionId: mainPrivate.subscription.subscriptionId,
          },
        })).outcome.kind,
      ).toBe("success");
      expect(
        (yield* dispatchDisclosureCommand({
          command: RevokeSourceDisclosureCommand,
          requestId: RequestId.make("revoke:disc:priv-main"),
          expectedVersion: Revision.make(1),
          payload: { disclosureId: revDiscId },
        })).outcome.kind,
      ).toBe("success");
      yield* sql.withTransaction(
        deliverAutomationReportInTx({
          deliveryId: mainPrivate.deliveryId,
          ruleId: mainPrivate.rule.ruleId,
          workItemId: null,
          responsibleBotId: botId,
          title: "Revoked",
          summary: "Should be withheld",
          bodyMarkdown: "Private body",
          evidenceRefs: [],
          disclosures: [
            {
              disclosureId: revDiscId,
              revision: Revision.make(1),
              sourceId: null,
              sourceRevision: null,
              subscriptionId: mainPrivate.subscription.subscriptionId,
              expiresAt: null,
            },
          ],
          now: t1,
        }),
      );
      expect(
        yield* sql<{
          deliveryStatus: string;
        }>`SELECT delivery_status AS deliveryStatus FROM exodus_automation_reports WHERE delivery_id = ${mainPrivate.deliveryId}`,
      ).toEqual([{ deliveryStatus: "withheld_disclosure" }]);
    }).pipe(Effect.provide(services)),
);

it.live(
  "executes the authorized structured version once, publishes its output and refuses a revoked rule",
  () => {
    const definitions = [1, 2].map((version) =>
      compileWorkflowPlan(
        JSON.stringify({
          name: "digest",
          version,
          botId: null,
          nodes: [
            { id: "read", kind: "read", parameter: "text", inputs: [] },
            {
              id: "summary",
              kind: "output",
              parameter: "",
              inputs: [{ from: "read", when: "always" }],
            },
          ],
        }),
        `digest.${version}.flow.json`,
      ),
    );
    return Effect.gen(function* () {
      yield* seedProjectAndRoom();
      yield* grantProject("grant:project:digest", { botId, projectId: projectA });
      const sql = yield* SqlClient.SqlClient;
      const grant = {
        executorKind: "deterministic_workflow",
        workflowName: "digest",
        allowedReportConversationIds: [mainCaller.conversationId],
        reportTargetConversationId: mainCaller.conversationId,
        params: { text: "Reviewed notes" },
      } as const;
      const allowed = yield* seedRuleAndEvent({ ...grant, suffix: "allowed" });
      const revoked = yield* seedRuleAndEvent({ ...grant, suffix: "revoked" });
      const receipt = yield* (yield* AutomationGrants).dispatchCommand({
        command: "automation.revokeGrant",
        requestId: RequestId.make("revoke:digest"),
        expectedVersion: Revision.make(1),
        payload: { grantId: revoked.rule.grantId!, botId, projectId: projectA },
      });
      expect(receipt.outcome.kind).toBe("success");
      const workflows = yield* Workflows;
      const execution = makeObservationExecution({ workflows });
      yield* sql`UPDATE exodus_observation_deliveries SET due_mono_ms = 0 WHERE channel = 'deterministic_execution'`;
      yield* execution.drain();
      const runs = yield* sql<{
        runId: string;
        version: number;
      }>`SELECT run_id AS runId, version FROM workflow_runs WHERE workflow = 'digest'`;
      expect(runs).toMatchObject([{ version: 1 }]);
      const run = yield* workflows
        .waitFor(runs[0]!.runId, (r) => r.status === "completed" || r.status === "paused")
        .pipe(Effect.timeout("20 seconds"));
      expect(run.result).toEqual({ summary: "Reviewed notes" });
      yield* execution.drain();
      yield* execution.drain();
      expect(
        yield* sql`SELECT delivery_id, summary, delivery_status FROM exodus_automation_reports`,
      ).toEqual([
        {
          delivery_id: allowed.deliveryId,
          summary: "Reviewed notes",
          delivery_status: "delivered",
        },
      ]);
      expect(yield* sql`SELECT run_id FROM workflow_runs WHERE workflow = 'digest'`).toHaveLength(
        1,
      );
      expect(
        yield* sql`SELECT status FROM exodus_observation_deliveries WHERE delivery_id = ${revoked.deliveryId}`,
      ).toMatchObject([{ status: "denied_auth" }]);
    }).pipe(
      Effect.provide(
        WorkflowEngine.layer(definitions).pipe(
          Layer.provide(Layer.mock(WorkflowAgents)({})),
          Layer.provideMerge(services),
          Layer.provide(NodeCrypto.layer),
        ),
      ),
    );
  },
);

it.effect(
  "reconciles completed deterministic_workflow runs into L1 automation reports via observationExecution",
  () => {
    const hint = DueHint.make();
    return Effect.gen(function* () {
      yield* seedProjectAndRoom();
      yield* grantProject("grant:project:wf", { botId, projectId: projectA });
      const sql = yield* SqlClient.SqlClient;
      const { rule, deliveryId } = yield* seedRuleAndEvent({
        suffix: "wf-report",
        executorKind: "deterministic_workflow",
        workflowName: "repo-watch",
        subject: "Workflow Repo Digest",
        allowedReportConversationIds: [mainCaller.conversationId],
        reportTargetConversationId: mainCaller.conversationId,
      });
      const runId = "wf-run-completed-1";
      const result = {
        title: "Repo Digest Complete",
        summary: "Deterministic workflow processed abc123.",
        bodyMarkdown: "# Workflow Report\n\nDeterministic workflow processed `abc123`.",
      };
      const execution = makeObservationExecution({
        workflows: {
          start: (workflow, _input, options) =>
            Effect.gen(function* () {
              const auth = yield* AuthorizedObservationWorkflow;
              if (auth === undefined)
                return yield* Effect.die("Expected AuthorizedObservationWorkflow");
              yield* sql.withTransaction(
                Effect.gen(function* () {
                  yield* auth.claimInTx(runId);
                  yield* sql`
                  INSERT INTO workflow_runs (run_id, workflow, version, engine_tag, idempotency_key, title, status, result_json, started_at, updated_at, ended_at)
                  VALUES (${runId}, ${workflow}, ${options.version ?? 1}, 'test', ${options.idempotencyKey}, 'Repo Watch Run', 'running', NULL, ${t1}, ${t1}, NULL)
                `;
                }),
              );
              return { runId };
            }).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie),
        },
      });
      yield* sql`UPDATE exodus_observation_deliveries SET due_mono_ms = 0 WHERE rule_id = ${rule.ruleId}`;
      yield* execution.drain();
      expect(
        yield* sql`SELECT report_id FROM exodus_automation_reports WHERE delivery_id = ${deliveryId}`,
      ).toHaveLength(0);

      expect(hint.peekDueAtMs()).toBe(Infinity);
      const store = yield* WorkflowStore.WorkflowStore;
      expect(yield* store.runEnded(runId, "completed", null, result)).toBe(true);
      expect(hint.peekDueAtMs()).toBeNull();
      yield* execution.drain();

      const [wfReport] = yield* sql<{
        sourceId: string;
        deliveryStatus: string;
        title: string;
        summary: string;
      }>`SELECT source_id AS sourceId, delivery_status AS deliveryStatus, title, summary FROM exodus_automation_reports WHERE delivery_id = ${deliveryId}`;
      expect(wfReport).toMatchObject({
        deliveryStatus: "delivered",
        title: "Repo Digest Complete",
        summary: "Deterministic workflow processed abc123.",
      });
      expect(
        yield* (yield* openObservationSourceReader(mainCaller)).read({
          sourceRef: wfReport!.sourceId as never,
          revision: Revision.make(1),
          cursor: null,
          limit: 200,
        }),
      ).toMatchObject({
        kind: "page",
        text: "# Workflow Report\n\nDeterministic workflow processed `abc123`.",
      });
      expect(yield* sql`SELECT effect_id FROM exodus_effect_outbox`).toHaveLength(0);
      expect(
        yield* sql`SELECT run_id FROM exodus_runs WHERE thread_id = ${mainCaller.threadId}`,
      ).toHaveLength(0);
    }).pipe(
      Effect.provide(WorkflowStore.layer.pipe(Layer.provideMerge(services))),
      Effect.provideService(ObservationExecutionDueHint, hint),
    );
  },
);

it.effect(
  "withholds project-scoped Room reports when the Room unmounts the project even if members keep grants",
  () =>
    Effect.gen(function* () {
      yield* seedProjectAndRoom();
      yield* grantProject("grant:unmount:bot1", { botId, projectId: projectA });
      yield* grantProject("grant:unmount:bot2", { botId: otherBotId, projectId: projectA });
      const sql = yield* SqlClient.SqlClient;
      const { rule, deliveryId } = yield* seedRuleAndEvent({
        suffix: "room-unmount",
        allowedReportConversationIds: [roomCaller.conversationId],
        reportTargetConversationId: roomCaller.conversationId,
      });
      yield* sql`UPDATE exodus_rooms SET project_id = NULL WHERE room_id = ${roomId}`;

      const changes = yield* sql.withTransaction(
        deliverAutomationReportInTx({
          deliveryId,
          ruleId: rule.ruleId,
          workItemId: null,
          responsibleBotId: botId,
          title: "Unmounted Room Report",
          summary: "Room no longer mounts project",
          bodyMarkdown: "Project A confidential digest",
          evidenceRefs: [],
          now: t1,
        }),
      );
      expect(changes).toHaveLength(1);

      const [report] = yield* sql<{
        readonly sourceId: string;
        readonly deliveryStatus: string;
        readonly withheldReason: string | null;
      }>`
      SELECT source_id AS sourceId, delivery_status AS deliveryStatus, withheld_reason AS withheldReason
      FROM exodus_automation_reports WHERE delivery_id = ${deliveryId}
    `;
      expect(report?.deliveryStatus).toBe("withheld_disclosure");
      expect(report?.withheldReason).toBeTruthy();
      expect((yield* lookupFormalSource(report!.sourceId as never))?.owner).toEqual({
        kind: "restricted_work",
        workItemId: deliveryId,
      });
      for (const member of [roomCaller, otherRoomCaller]) {
        const reader = yield* openObservationSourceReader(member);
        expect(
          (yield* reader.read({
            sourceRef: report!.sourceId as never,
            revision: Revision.make(1),
            cursor: null,
            limit: 100,
          })).kind,
        ).toBe("unauthorized");
      }
    }).pipe(Effect.provide(services)),
);

it.effect.each([
  "live",
  "disclosure expired",
  "scope removed after claim",
  "account revoked before report",
] as const)(
  "rechecks Gmail authority at workflow report delivery rather than historical endedAt (%s)",
  (mode) =>
    Effect.gen(function* () {
      const expiresAt = "2026-11-28T01:00:00.000Z";
      const endedAt = "2026-11-28T00:30:00.000Z";
      const afterExpiry = "2026-11-28T02:00:00.000Z";
      yield* TestClock.setTime(Date.parse(t1));
      yield* seedProjectAndRoom();
      yield* grantProject("grant:wf-expiry", { botId, projectId: projectA });
      const sql = yield* SqlClient.SqlClient;
      const { subscription, rule, deliveryId } = yield* seedRuleAndEvent({
        suffix: "wf-expiring",
        ownerKind: "user_private",
        executorKind: "deterministic_workflow",
        workflowName: "repo-watch",
        subject: "Expiring Workflow Report",
        allowedReportConversationIds: [mainCaller.conversationId],
        reportTargetConversationId: mainCaller.conversationId,
      });
      const disclosureId = SourceDisclosureId.make("disc:wf-expiring");
      expect(
        (yield* dispatchDisclosureCommand({
          command: GrantSourceDisclosureCommand,
          requestId: RequestId.make("grant:disc:wf-expiring"),
          payload: {
            disclosureId,
            targetBotId: botId,
            ruleId: rule.ruleId,
            subscriptionId: subscription.subscriptionId,
            ...(mode === "disclosure expired" ? { expiresAt } : {}),
          },
        })).outcome.kind,
      ).toBe("success");

      const runId = "wf-run-expiring-1";
      const resultJson = yield* encodeWorkflowResult({
        title: "Delayed Digest",
        summary: "Summary from private source",
        bodyMarkdown: "Confidential private digest",
      });
      const execution = makeObservationExecution({
        workflows: {
          start: (workflow, _input, options) =>
            Effect.gen(function* () {
              const auth = yield* AuthorizedObservationWorkflow;
              if (auth === undefined)
                return yield* Effect.die("Expected AuthorizedObservationWorkflow");
              yield* sql.withTransaction(
                Effect.gen(function* () {
                  yield* auth.claimInTx(runId);
                  yield* sql`
                  INSERT INTO workflow_runs (run_id, workflow, version, engine_tag, idempotency_key, title, status, result_json, started_at, updated_at, ended_at)
                  VALUES (${runId}, ${workflow}, ${options.version ?? 1}, 'test', ${options.idempotencyKey}, 'Expiring Watch', 'running', NULL, ${t1}, ${t1}, NULL)
                `;
                }),
              );
              return { runId };
            }).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie),
        },
      });
      yield* sql`UPDATE exodus_observation_deliveries SET due_mono_ms = 0 WHERE rule_id = ${rule.ruleId}`;
      yield* execution.drain();

      expect(
        yield* sql`SELECT status FROM exodus_observation_deliveries WHERE delivery_id = ${deliveryId}`,
      ).toEqual([{ status: "admitted" }]);
      if (mode === "scope removed after claim") {
        yield* sql`UPDATE exodus_external_accounts SET scopes_json = '[]'
          WHERE credential_scope_key = ${subscription.credentialScopeKey}`;
      }
      yield* sql`
      UPDATE workflow_runs
      SET status = 'completed', result_json = ${resultJson}, ended_at = ${endedAt}, updated_at = ${endedAt}
      WHERE run_id = ${runId}
    `;
      if (mode === "account revoked before report") {
        yield* sql`UPDATE exodus_external_accounts SET status = 'revoked', revoked_at = ${endedAt},
          secret_generation = 2, published_generation = NULL
          WHERE credential_scope_key = ${subscription.credentialScopeKey}`;
      }
      yield* TestClock.setTime(Date.parse(afterExpiry));
      yield* execution.drain();

      const [report] = yield* sql<{
        readonly sourceId: string;
        readonly deliveryStatus: string;
        readonly createdAt: string;
        readonly withheldReason: string | null;
      }>`
      SELECT source_id AS sourceId, delivery_status AS deliveryStatus, created_at AS createdAt, withheld_reason AS withheldReason
      FROM exodus_automation_reports WHERE delivery_id = ${deliveryId}
    `;
      if (mode === "live") {
        expect(report).toMatchObject({ deliveryStatus: "delivered", withheldReason: null });
        return;
      }
      expect(report).toMatchObject({
        deliveryStatus: "withheld_disclosure",
        createdAt: afterExpiry,
      });
      expect(report?.withheldReason).toBeTruthy();
      expect((yield* lookupFormalSource(report!.sourceId as never))?.owner).toEqual({
        kind: "restricted_work",
        workItemId: deliveryId,
      });
      expect(
        (yield* (yield* openObservationSourceReader(mainCaller)).read({
          sourceRef: report!.sourceId as never,
          revision: Revision.make(1),
          cursor: null,
          limit: 200,
        })).kind,
      ).toBe("unauthorized");
    }).pipe(Effect.provide(services)),
);

it.effect(
  "withholds restricted_work evidence targeting another Bot Main even with zero disclosure pins",
  () =>
    Effect.gen(function* () {
      yield* seedProjectAndRoom();
      yield* seedWorker();
      yield* grantProject("grant:cross:bot1", { botId, projectId: projectA });
      yield* grantProject("grant:cross:bot2", { botId: otherBotId, projectId: projectA });
      const sql = yield* SqlClient.SqlClient;

      const { workItem: botAWork } = yield* sql.withTransaction(
        createWorkItemWithInitialAttemptInTx({
          goal: "Bot A private analysis",
          completionCondition: "Produce private work result",
          origin: {
            conversationId: mainCaller.conversationId,
            bindingId: mainCaller.bindingId,
            messageId: null,
            initiator: { kind: "bot", botId },
            audience: { kind: "bot_private", botId },
          },
          responsibleBotId: botId,
          projectId: projectA,
          bindingId: workerCaller.bindingId,
          childThreadId: workerCaller.threadId,
          launchMode: "idle_standalone",
          parentRunId: null,
          delegatedTaskId: null,
          now: t1,
        }),
      );
      const botARunId = RunId.make("run:cross-bota");
      yield* sql`
      INSERT INTO exodus_messages (message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json)
      VALUES (${MessageId.make("msg:cross-bota")}, ${workerCaller.threadId}, ${botARunId}, 'assistant', 0, ${t1}, ${t1}, '{"text":"Bot A private output"}')
    `;
      const botAResult = yield* sql.withTransaction(
        publishCompletedWorkResultInTx(workerCaller.threadId, botAWork, botARunId, t1),
      );
      expect(botAResult).not.toBeNull();
      expect((yield* lookupFormalSource(botAResult!.sourceId))?.owner).toEqual({
        kind: "restricted_work",
        workItemId: botAWork.workItemId,
      });

      const botB = yield* seedRuleAndEvent({
        suffix: "cross-botb",
        responsibleBotId: otherBotId,
        allowedReportConversationIds: [otherCaller.conversationId],
        reportTargetConversationId: otherCaller.conversationId,
      });
      const changes = yield* sql.withTransaction(
        deliverAutomationReportInTx({
          deliveryId: botB.deliveryId,
          ruleId: botB.rule.ruleId,
          workItemId: null,
          responsibleBotId: otherBotId,
          title: "Cross-Bot Evidence",
          summary: "Should be withheld",
          bodyMarkdown: "Attempted cross-Bot restricted_work citation",
          evidenceRefs: [botAResult!],
          now: t1,
        }),
      );
      expect(changes).toHaveLength(1);

      const [report] = yield* sql<{
        readonly sourceId: string;
        readonly deliveryStatus: string;
        readonly withheldReason: string | null;
      }>`
      SELECT source_id AS sourceId, delivery_status AS deliveryStatus, withheld_reason AS withheldReason
      FROM exodus_automation_reports WHERE delivery_id = ${botB.deliveryId}
    `;
      expect(report?.deliveryStatus).toBe("withheld_disclosure");
      expect(report?.withheldReason).toBeTruthy();
      expect((yield* lookupFormalSource(report!.sourceId as never))?.owner).toEqual({
        kind: "restricted_work",
        workItemId: botB.deliveryId,
      });
      expect(
        (yield* (yield* openObservationSourceReader(otherCaller)).read({
          sourceRef: report!.sourceId as never,
          revision: Revision.make(1),
          cursor: null,
          limit: 200,
        })).kind,
      ).toBe("unauthorized");
    }).pipe(Effect.provide(services)),
);

it.effect("binds report target intent to each delivery occurrence across rule target updates", () =>
  Effect.gen(function* () {
    yield* seedProjectAndRoom();
    yield* grantProject("grant:frozen:target", { botId, projectId: projectA });
    yield* grantProject("grant:frozen:target:other", { botId: otherBotId, projectId: projectA });
    const sql = yield* SqlClient.SqlClient;
    const dispatch = yield* makeCommandDispatch(operatorPrincipal);
    const {
      subscription,
      rule,
      deliveryId: silentDeliveryId,
    } = yield* seedRuleAndEvent({
      suffix: "frozen-target",
      executorKind: "deterministic_workflow",
      workflowName: "repo-watch",
      subject: "Frozen Target Digest",
      allowedReportConversationIds: [mainCaller.conversationId, roomCaller.conversationId],
      reportTargetConversationId: null,
    });

    const runQueue = ["wf-run-silent", "wf-run-main", "wf-run-room"];
    const execution = makeObservationExecution({
      workflows: {
        start: (workflow, _input, options) =>
          Effect.gen(function* () {
            const auth = yield* AuthorizedObservationWorkflow;
            const runId = runQueue.shift();
            if (auth === undefined || runId === undefined) {
              return yield* Effect.die("Expected AuthorizedObservationWorkflow and queued runId");
            }
            yield* sql.withTransaction(
              Effect.gen(function* () {
                yield* auth.claimInTx(runId);
                yield* sql`
                  INSERT INTO workflow_runs (run_id, workflow, version, engine_tag, idempotency_key, title, status, result_json, started_at, updated_at, ended_at)
                  VALUES (${runId}, ${workflow}, ${options.version ?? 1}, 'test', ${options.idempotencyKey}, ${runId}, 'running', NULL, ${t1}, ${t1}, NULL)
                `;
              }),
            );
            return { runId };
          }).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie),
      },
    });

    yield* sql`UPDATE exodus_observation_deliveries SET due_mono_ms = 0 WHERE delivery_id = ${silentDeliveryId}`;
    yield* execution.drain();
    expect(
      yield* sql<{
        readonly frozenType: string | null;
        readonly frozenTarget: string | null;
      }>`
        SELECT
          json_type(sealed_action_json, '$.reportTargetConversationId') AS frozenType,
          json_extract(sealed_action_json, '$.reportTargetConversationId') AS frozenTarget
        FROM exodus_observation_deliveries WHERE delivery_id = ${silentDeliveryId}
      `,
    ).toEqual([{ frozenType: "null", frozenTarget: null }]);
    yield* sql`
      UPDATE workflow_runs SET status = 'completed', result_json = '"Silent run"', ended_at = ${t1}, updated_at = ${t1}
      WHERE run_id = 'wf-run-silent'
    `;
    yield* execution.drain();
    expect(
      yield* sql`SELECT report_id FROM exodus_automation_reports WHERE delivery_id = ${silentDeliveryId}`,
    ).toHaveLength(0);

    const enableMain = yield* dispatch<"automation.rule.update">({
      command: "automation.rule.update",
      requestId: RequestId.make("frozen:enable-main"),
      expectedVersion: rule.version,
      payload: {
        subscriptionId: subscription.subscriptionId,
        ruleId: rule.ruleId,
        reportTargetConversationId: mainCaller.conversationId,
      },
    });
    expect(enableMain.outcome.kind).toBe("success");
    if (enableMain.outcome.kind !== "success") return;
    const mainProp = enableMain.outcome.value.rule.pendingProposal!;
    expect(
      (yield* dispatch<"automation.confirmProposal">({
        command: "automation.confirmProposal",
        requestId: RequestId.make("frozen:confirm-main"),
        expectedVersion: enableMain.outcome.value.rule.version,
        payload: {
          subscriptionId: subscription.subscriptionId,
          ruleId: rule.ruleId,
          grantId: rule.grantId!,
          expectedGrantRevision: Revision.make(1),
          proposalDigest: mainProp.proposalDigest,
          proposalRequestId: mainProp.requestId,
        },
      })).outcome.kind,
    ).toBe("success");

    yield* execution.drain();
    expect(
      yield* sql`SELECT report_id FROM exodus_automation_reports WHERE delivery_id = ${silentDeliveryId}`,
    ).toHaveLength(0);

    yield* sql.withTransaction(
      recordScheduledObservationInTx({
        subscription,
        dedupeKey: "event:frozen-main",
        now: t1,
        occurredAt: t1,
        relayReceivedAt: null,
        summaryTitle: "Main Run",
        payload: { seq: "2" },
        group: "all",
      }),
    );
    const [mainDelivery] = yield* sql<{ readonly deliveryId: ObservationDeliveryId }>`
      SELECT delivery_id AS deliveryId FROM exodus_observation_deliveries
      WHERE rule_id = ${rule.ruleId} AND delivery_id <> ${silentDeliveryId} LIMIT 1
    `;
    yield* sql`UPDATE exodus_observation_deliveries SET due_mono_ms = 0 WHERE delivery_id = ${mainDelivery!.deliveryId}`;
    yield* execution.drain();
    yield* sql`
      UPDATE workflow_runs SET status = 'completed', result_json = '"Main run"', ended_at = ${t1}, updated_at = ${t1}
      WHERE run_id = 'wf-run-main'
    `;
    yield* execution.drain();
    expect(
      yield* sql<{
        readonly targetConversationId: ConversationId;
        readonly deliveryStatus: string;
      }>`
        SELECT target_conversation_id AS targetConversationId, delivery_status AS deliveryStatus
        FROM exodus_automation_reports WHERE delivery_id = ${mainDelivery!.deliveryId}
      `,
    ).toEqual([{ targetConversationId: mainCaller.conversationId, deliveryStatus: "delivered" }]);

    const mainActiveRule = (yield* readObservationRuleInTx(rule.ruleId))!;
    const switchRoom = yield* dispatch<"automation.rule.update">({
      command: "automation.rule.update",
      requestId: RequestId.make("frozen:switch-room"),
      expectedVersion: mainActiveRule.version,
      payload: {
        subscriptionId: subscription.subscriptionId,
        ruleId: rule.ruleId,
        reportTargetConversationId: roomCaller.conversationId,
      },
    });
    expect(switchRoom.outcome.kind).toBe("success");
    if (switchRoom.outcome.kind !== "success") return;
    const roomProp = switchRoom.outcome.value.rule.pendingProposal!;
    expect(
      (yield* dispatch<"automation.confirmProposal">({
        command: "automation.confirmProposal",
        requestId: RequestId.make("frozen:confirm-room"),
        expectedVersion: switchRoom.outcome.value.rule.version,
        payload: {
          subscriptionId: subscription.subscriptionId,
          ruleId: rule.ruleId,
          grantId: rule.grantId!,
          expectedGrantRevision: Revision.make(1),
          proposalDigest: roomProp.proposalDigest,
          proposalRequestId: roomProp.requestId,
        },
      })).outcome.kind,
    ).toBe("success");

    yield* execution.drain();
    expect(
      yield* sql<{ readonly targetConversationId: ConversationId }>`
        SELECT target_conversation_id AS targetConversationId
        FROM exodus_automation_reports WHERE delivery_id = ${mainDelivery!.deliveryId}
      `,
    ).toEqual([{ targetConversationId: mainCaller.conversationId }]);

    yield* sql.withTransaction(
      recordScheduledObservationInTx({
        subscription,
        dedupeKey: "event:frozen-room",
        now: t1,
        occurredAt: t1,
        relayReceivedAt: null,
        summaryTitle: "Room Run",
        payload: { seq: "3" },
        group: "all",
      }),
    );
    const [roomDelivery] = yield* sql<{ readonly deliveryId: ObservationDeliveryId }>`
      SELECT delivery_id AS deliveryId FROM exodus_observation_deliveries
      WHERE rule_id = ${rule.ruleId} AND delivery_id NOT IN (${silentDeliveryId}, ${mainDelivery!.deliveryId})
      LIMIT 1
    `;
    yield* sql`UPDATE exodus_observation_deliveries SET due_mono_ms = 0 WHERE delivery_id = ${roomDelivery!.deliveryId}`;
    yield* execution.drain();
    expect(
      yield* sql<{ readonly frozenTarget: string | null }>`
        SELECT json_extract(sealed_action_json, '$.reportTargetConversationId') AS frozenTarget
        FROM exodus_observation_deliveries WHERE delivery_id = ${roomDelivery!.deliveryId}
      `,
    ).toEqual([{ frozenTarget: roomCaller.conversationId }]);

    const roomActiveRule = (yield* readObservationRuleInTx(rule.ruleId))!;
    const clearTarget = yield* dispatch<"automation.rule.update">({
      command: "automation.rule.update",
      requestId: RequestId.make("frozen:clear-after-claim"),
      expectedVersion: roomActiveRule.version,
      payload: {
        subscriptionId: subscription.subscriptionId,
        ruleId: rule.ruleId,
        reportTargetConversationId: null,
      },
    });
    expect(clearTarget.outcome.kind).toBe("success");

    // A later action's subject must not relabel an already claimed run.
    yield* sql`UPDATE exodus_observation_rules
      SET action_json=json_set(action_json, '$.subject', 'Unrelated later action')
      WHERE rule_id=${rule.ruleId}`;
    yield* sql`
      UPDATE workflow_runs SET status = 'completed', result_json = '"Room run"', ended_at = ${t1}, updated_at = ${t1}
      WHERE run_id = 'wf-run-room'
    `;
    yield* execution.drain();
    expect(
      yield* sql<{
        readonly targetConversationId: ConversationId;
        readonly deliveryStatus: string;
      }>`
        SELECT target_conversation_id AS targetConversationId, delivery_status AS deliveryStatus, author_label AS author
        FROM exodus_automation_reports WHERE delivery_id = ${roomDelivery!.deliveryId}
      `,
    ).toEqual([
      {
        targetConversationId: roomCaller.conversationId,
        deliveryStatus: "delivered",
        author: roomActiveRule.action.subject,
      },
    ]);
  }).pipe(Effect.provide(services)),
);

it.effect(
  "suppresses conversation report publication when a cancelled Automation Worker finishes late",
  () =>
    Effect.gen(function* () {
      yield* seedProjectAndRoom();
      yield* seedWorker();
      yield* grantProject("grant:cancelled:worker", { botId, projectId: projectA });
      const sql = yield* SqlClient.SqlClient;
      const { deliveryId } = yield* seedRuleAndEvent({
        suffix: "cancelled-worker",
        subject: "Cancelled Worker Digest",
        allowedReportConversationIds: [mainCaller.conversationId],
        reportTargetConversationId: mainCaller.conversationId,
      });

      const created = yield* sql.withTransaction(
        createWorkItemWithInitialAttemptInTx({
          goal: "Summarize observation",
          completionCondition: "Report ready",
          origin: {
            conversationId: null,
            bindingId: null,
            messageId: null,
            initiator: { kind: "automation", deliveryId },
            audience: { kind: "bot_private", botId },
          },
          responsibleBotId: botId,
          projectId: projectA,
          bindingId: workerCaller.bindingId,
          childThreadId: workerCaller.threadId,
          launchMode: "idle_standalone",
          parentRunId: null,
          delegatedTaskId: null,
          now: t1,
        }),
      );
      const runId = RunId.make("worker-run-cancelled-late");
      const attached = yield* sql.withTransaction(
        attachAttemptRunIdInTx({
          attemptId: created.attempt.attemptId,
          runId,
          now: t1,
        }),
      );
      const cancelled = yield* sql.withTransaction(
        cancelWorkItemInTx({
          workItemId: created.workItem.workItemId,
          expectedVersion: attached.workItem.version,
          now: t1,
        }),
      );
      expect(cancelled.workItem.status).toBe("cancelled");

      yield* sql`
      INSERT INTO exodus_messages (message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json)
      VALUES (${MessageId.make("worker-msg-cancelled-late")}, ${workerCaller.threadId}, ${runId}, 'assistant', 0, ${t1}, ${t1}, '{"text":"Late completion after cancellation"}')
    `;

      const lateOutcome = yield* sql.withTransaction(
        Effect.gen(function* () {
          const result = yield* publishCompletedWorkResultInTx(
            workerCaller.threadId,
            cancelled.workItem,
            runId,
            t1,
          );
          const settled = yield* recordAttemptTerminalInTx({
            attemptId: created.attempt.attemptId,
            outcome: "completed",
            result,
            now: t1,
          });
          return { result, settled };
        }),
      );
      expect(lateOutcome.result).not.toBeNull();
      expect(lateOutcome.settled.attempt.isArchivedLateResult).toBe(true);
      expect(lateOutcome.settled.delivery?.kind).toBe("archived_late_result");
      expect(
        yield* sql`SELECT report_id FROM exodus_automation_reports WHERE delivery_id = ${deliveryId}`,
      ).toHaveLength(0);

      const events = yield* DomainEvents.readPage(sql, {
        afterSequence: 0,
        throughSequence: Number.MAX_SAFE_INTEGER,
        limit: 50,
      });
      expect(
        events.some(
          (entry) =>
            entry.event.change.kind === "upsert" &&
            entry.event.change.entity.entity === "automation_report" &&
            entry.event.change.entity.value.deliveryId === deliveryId,
        ),
      ).toBe(false);
      expect(
        yield* sql.withTransaction(
          deliverAutomationReportForCompletedWorkInTx({
            workItem: cancelled.workItem,
            attempt: lateOutcome.settled.attempt,
            result: lateOutcome.result!,
            bodyText: "Late completion after cancellation",
            now: t1,
          }),
        ),
      ).toEqual([]);
      expect(
        yield* sql`SELECT report_id FROM exodus_automation_reports WHERE delivery_id = ${deliveryId}`,
      ).toHaveLength(0);
    }).pipe(Effect.provide(services)),
);

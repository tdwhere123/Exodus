import { assert, expect, it } from "@effect/vitest";
import {
  MessageId,
  RunId,
  EntityVersion,
  ObservationDeliveryId,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
  RuntimeRequestId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import { OrchestrationV2ConversationMessageJson, ToolId } from "@exodus/contracts/execution";
import {
  RichActionId,
  RichComponentId,
  RichViewActionCommand,
  RichViewId,
} from "@exodus/contracts/content";
import {
  StartWorkerResult,
  WorkCancelCommand,
  WorkMarkUiDeliveredCommand,
  WorkMarkUserViewedCommand,
  WorkRetryCommand,
} from "@exodus/contracts/work";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { derive } from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as SourceAuthorization from "../../src/access/disclosure/SourceAuthorization.ts";
import * as BotService from "../../src/bot/identity/BotService.ts";
import { MainService } from "../../src/conversation/main/MainService.ts";
import { MilestoneDeepLink } from "../../src/observation/awareness/milestoneDeepLink.ts";
import {
  createRuleInTx,
  createSubscriptionInTx,
  recordDeliveryInTx,
  recordObservationFactInTx,
} from "../../src/observation/truth/observationStore.ts";
import { insertView } from "../../src/content/rich/richContentStore.ts";
import { RichContentService } from "../../src/content/rich/richContentService.ts";
import { makeRichContinuationDispatch } from "../../src/composition/runtime/continuation/richContinuationDispatch.ts";
import { richContinuationEffectId } from "../../src/content/rich/richContinuationIdentity.ts";
import { operatorPrincipal } from "../access/session/Authorization.testkit.ts";
import * as Option from "effect/Option";

import { readExecutionSnapshot } from "../../src/execution/binding/executionSnapshots.ts";
import {
  admissionEffectCommandId,
  workerDelegationCommandId,
} from "../../src/execution/binding/DispatchEffect.ts";
import { ExecutionOutbox } from "../../src/execution/outbox/EffectOutbox.ts";
import { WorkReconciler } from "../../src/work/attempt/workReconciler.ts";
import { WorkService } from "../../src/work/item/workService.ts";
import {
  listWorkDeliveriesForItemInTx,
  readWorkAttemptInTx,
  readWorkItemInTx,
} from "../../src/work/item/workStore.ts";
import {
  DEFAULT_MODEL_A,
  DEFAULT_PI_INSTANCE,
  JOURNEY_TIME,
  JourneyHarness,
  PROJECT_ALPHA,
  SCRATCH_PROJECT_ID,
  dispatchAsHuman,
  grantBotProjectInTx,
  makeHumanReadPrincipal,
  makeJourneyLayer,
  seedNativeThread,
  seedProject,
  sha256Hex,
} from "./journeyTestkit.ts";

const decodeStartWorkerResult = Schema.decodeUnknownSync(StartWorkerResult);
const encodeMsgJson = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2ConversationMessageJson),
);

it.effect(
  "executes conversational and detached Workers with snapshot freezing, outbox settlement, result publication, and delivery receipts",
  () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const main = yield* MainService;
      const work = yield* WorkService;
      const reconciler = yield* WorkReconciler;
      const sql = yield* SqlClient.SqlClient;
      const harness = yield* JourneyHarness;

      yield* seedProject({
        projectId: PROJECT_ALPHA,
        workspaceRoot: harness.paths.projectRootA,
      });
      const { bot, mainConversation } = yield* bots.createBot({
        name: "Worker Coordinator",
        identityColor: "sage",
        defaultModel: DEFAULT_MODEL_A,
      });
      yield* grantBotProjectInTx({ botId: bot.botId, projectId: PROJECT_ALPHA });

      const mainSend = yield* main.send({
        requestId: RequestId.make("journey:work:main-init"),
        botId: bot.botId,
        text: "Prepare delegation",
      });

      // 1. Conversational Worker (origin_conversation_id != null).
      const convParentRunId = RunId.make("run:journey:work-conv-parent");
      yield* sql`
        INSERT OR IGNORE INTO exodus_threads (thread_id, payload_json) VALUES (
          ${mainSend.result.threadId}, json_object(
            'id', ${mainSend.result.threadId},
            'projectId', ${mainSend.result.projectId ?? SCRATCH_PROJECT_ID},
            'title', 'Main Run',
            'runtimeMode', 'approval-required',
            'interactionMode', 'default',
            'createdAt', ${JOURNEY_TIME},
            'updatedAt', ${JOURNEY_TIME}
          )
        )
      `;
      yield* sql`
        INSERT INTO exodus_runs (
          run_id, thread_id, ordinal, provider, status, requested_at, payload_json, provider_instance_id
        ) VALUES (
          ${convParentRunId}, ${mainSend.result.threadId}, 1, 'pi', 'running',
          ${JOURNEY_TIME}, '{"rootNodeId":"node:journey:work-conv-root"}', ${DEFAULT_PI_INSTANCE}
        )
      `;
      const convCaller = {
        bindingId: mainSend.result.bindingId,
        conversationId: mainConversation.conversationId,
        botId: bot.botId,
        kind: "bot_main" as const,
        generation: mainSend.result.bindingGeneration,
        projectId: mainSend.result.projectId,
        threadId: mainSend.result.threadId,
      };
      const convStart = yield* work.startWorker(
        {
          requestId: RequestId.make("journey:work:conv-start"),
          payload: {
            origin: {
              conversationId: mainConversation.conversationId,
              bindingId: mainSend.result.bindingId,
              messageId: null,
              initiator: { kind: "bot", botId: bot.botId },
              audience: { kind: "bot_private", botId: bot.botId },
            },
            responsibleBotId: bot.botId,
            projectId: PROJECT_ALPHA,
            goal: "Summarize project module graph",
            completionCondition: "Return structured module summary",
            prompt: "Inspect workspace modules safely.",
          },
        },
        { kind: "bot", caller: convCaller, runId: convParentRunId },
      );
      expect(convStart.outcome.kind).toBe("success");
      if (convStart.outcome.kind !== "success") return;
      const convWork = decodeStartWorkerResult(convStart.outcome.value);

      // The conversational Worker retains its origin without taking over the current binding.
      const [convBindingRow] = yield* sql<{
        readonly kind: string;
        readonly conversationId: string | null;
      }>`
        SELECT kind, conversation_id AS conversationId FROM exodus_execution_bindings
        WHERE binding_id = ${convWork.workerBindingId}
      `;
      expect(convBindingRow).toEqual({
        kind: "ephemeral_worker",
        conversationId: mainConversation.conversationId,
      });
      const [inCurrentBindings] = yield* sql`
        SELECT 1 FROM exodus_current_bindings WHERE binding_id = ${convWork.workerBindingId}
      `;
      expect(inCurrentBindings).toBeUndefined();

      const convSnapshot = yield* readExecutionSnapshot({
        snapshotId: convWork.attempt.executionSnapshotId!,
      });
      expect(convSnapshot?.conversationId).toBe(mainConversation.conversationId);
      expect(convSnapshot?.projectId).toBe(PROJECT_ALPHA);

      assert(convWork.attempt.executionSnapshotId != null);
      const commandId = workerDelegationCommandId(convWork.attempt.executionSnapshotId);
      expect(convWork.attempt.delegatedTaskId).toBe(derive.delegatedTaskNode({ commandId }));
      // Reconcile completion of the conversational Worker -> result publication + UI/user delivery receipts.
      const childRunId = RunId.make("run:journey:worker-conv-1");
      const childMsgId = MessageId.make("msg:journey:worker-conv-1");
      const now = DateTime.makeUnsafe(JOURNEY_TIME);
      const childMsgJson = yield* encodeMsgJson({
        id: childMsgId,
        threadId: convWork.childThreadId,
        createdBy: "agent",
        creationSource: "server",
        role: "assistant",
        text: "Module summary published cleanly.",
        streaming: false,
        createdAt: now,
        updatedAt: now,
        attachments: [],
        runId: childRunId,
        nodeId: null,
      });
      yield* sql`
        INSERT INTO exodus_threads (thread_id, payload_json) VALUES (
          ${convWork.childThreadId}, json_object(
            'id', ${convWork.childThreadId},
            'projectId', ${PROJECT_ALPHA},
            'title', 'Worker Child',
            'runtimeMode', 'approval-required',
            'interactionMode', 'default',
            'createdAt', ${JOURNEY_TIME},
            'updatedAt', ${JOURNEY_TIME}
          )
        )
      `;
      yield* sql`
        INSERT INTO exodus_runs (
          run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json, provider_instance_id
        ) VALUES (
          ${childRunId}, ${convWork.childThreadId}, 1, 'pi', 'completed', ${JOURNEY_TIME}, ${JOURNEY_TIME},
          ${JSON.stringify({ userMessageId: derive.delegatedTaskMessage({ commandId }) })}, ${DEFAULT_PI_INSTANCE}
        )
      `;
      yield* sql`
        INSERT INTO exodus_messages (
          message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json
        ) VALUES (
          ${childMsgId}, ${convWork.childThreadId}, ${childRunId}, 'assistant', 0, ${JOURNEY_TIME},
          ${JOURNEY_TIME}, ${childMsgJson}
        )
      `;
      yield* sql`
        UPDATE exodus_execution_snapshots SET run_id = ${childRunId}
        WHERE snapshot_id = ${convWork.attempt.executionSnapshotId}
      `;
      const outbox = yield* ExecutionOutbox;
      const effects = yield* outbox.listByCommandId(admissionEffectCommandId(convStart.receiptId));
      const effect = effects.find((item) => item.threadId === convWork.childThreadId);
      assert(effect?.request.type === "exodus.native.dispatch");
      const recovered: string[] = [];
      harness.onWorkerCompletion((childThreadId) =>
        Effect.gen(function* () {
          const attempt = yield* readWorkAttemptInTx(convWork.attempt.attemptId);
          expect(attempt?.phase).toBe("result_committed");
          const item = yield* readWorkItemInTx(convWork.workItem.workItemId);
          expect(item?.result?.sourceId).toBe(`worker-result:${childMsgId}`);
          recovered.push(childThreadId);
        }).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
      );
      yield* reconciler.dispatch(
        { id: effect.id, threadId: effect.threadId, request: effect.request },
        false,
        () => Effect.die("A completed delegation must not start another Worker."),
      );
      expect(recovered).toEqual([convWork.childThreadId]);
      const settledConvItem = yield* readWorkItemInTx(convWork.workItem.workItemId);
      expect(settledConvItem?.status).toBe("completed");
      expect(settledConvItem?.result?.sourceId).toBe(`worker-result:${childMsgId}`);

      const convDeliveries = yield* listWorkDeliveriesForItemInTx(convWork.workItem.workItemId);
      expect(convDeliveries).toHaveLength(1);
      const markUi = yield* dispatchAsHuman({
        requestId: RequestId.make("journey:work:ui-delivered"),
        command: WorkMarkUiDeliveredCommand,
        payload: { deliveryId: convDeliveries[0]!.deliveryId },
      });
      expect(markUi.outcome.kind).toBe("success");
      const markViewed = yield* dispatchAsHuman({
        requestId: RequestId.make("journey:work:user-viewed"),
        command: WorkMarkUserViewedCommand,
        payload: { deliveryId: convDeliveries[0]!.deliveryId },
      });
      expect(markViewed.outcome.kind).toBe("success");

      // 2. Detached Workers: automation origin & workflow_step origin.
      const subId = ObservationSubscriptionId.make("sub:work:detached");
      const ruleId = ObservationRuleId.make("rule:work:detached");
      const obsDelId = ObservationDeliveryId.make("obs-del:work:detached");
      const sub = yield* createSubscriptionInTx({
        subscriptionId: subId,
        sourceKind: "webhook",
        targetKey: "hook:work",
        credentialScopeKey: "scope:work",
        filterDigest: "all",
        ownerKind: "project",
        ownerId: PROJECT_ALPHA,
        projectId: PROJECT_ALPHA,
        exclusiveBotId: null,
        schedule: null,
        nextDueAt: null,
        status: "active",
        createdAt: JOURNEY_TIME,
        updatedAt: JOURNEY_TIME,
      });
      const rule = yield* createRuleInTx({
        ruleId,
        subscriptionId: sub.subscriptionId,
        executorKind: "bot_worker",
        responsibleBotId: bot.botId,
        targetProjectId: PROJECT_ALPHA,
        workflowName: null,
        creatorKind: "user",
        grantId: null,
        grantRevision: null,
        action: {
          schemaVersion: 1,
          executorKind: "bot_worker",
          subject: "Run detached check",
          params: {},
          toolIds: [],
          audience: { kind: "project", projectId: PROJECT_ALPHA },
        },
        pendingProposal: null,
        resumeAfterSequence: null,
        coalesceWindowMs: 0,
        offlineCatchupEnabled: false,
        maxWakesPerWindow: 2,
        quotaWindowMs: 60_000,
        status: "active",
        createdAt: JOURNEY_TIME,
        updatedAt: JOURNEY_TIME,
      });
      const fact = yield* recordObservationFactInTx({
        subscriptionId: sub.subscriptionId,
        expectedSubscriptionVersion: sub.version,
        dedupeKey: "evt-1",
        createdAt: JOURNEY_TIME,
        cursor: {
          expectedVersion: null,
          cursorValue: "evt-1",
          coverageMode: "full_catchup",
          coveredFromAt: JOURNEY_TIME,
          coveredThroughAt: JOURNEY_TIME,
          gapReason: null,
          lastSyncAt: JOURNEY_TIME,
        },
        occurredAt: JOURNEY_TIME,
        receivedAt: JOURNEY_TIME,
        relayReceivedAt: null,
        summaryTitle: "Detached trigger event",
        payload: { event: "ci" },
      });
      yield* recordDeliveryInTx({
        deliveryId: obsDelId,
        subscriptionId: sub.subscriptionId,
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        channel: "worker_execution",
        grantId: null,
        grantRevision: null,
        coalesceKey: JSON.stringify({ id: obsDelId, group: "all", offline: false, expiries: {} }),
        eventIds: [fact.event.eventId],
        sourceRefs: [fact.event.sourceRef],
        sealedAction: null,
        timingGeneration: null,
        dueMonoMs: null,
        claimGeneration: null,
        claimedMonoMs: null,
        status: "pending",
        executionRef: null,
        reason: null,
        createdAt: JOURNEY_TIME,
        updatedAt: JOURNEY_TIME,
      });

      const autoWorker = yield* work.startWorker(
        {
          requestId: RequestId.make("journey:work:auto-detached"),
          payload: {
            origin: {
              conversationId: null,
              bindingId: null,
              messageId: null,
              initiator: { kind: "automation", deliveryId: obsDelId },
              audience: { kind: "bot_private", botId: bot.botId },
            },
            responsibleBotId: bot.botId,
            projectId: PROJECT_ALPHA,
            goal: "Detached automation triage",
            completionCondition: "Publish restricted result",
            prompt: "Run detached automation inspection.",
          },
        },
        {
          kind: "automation",
          deliveryId: obsDelId,
          authorize: () =>
            Effect.succeed({
              disclosures: [],
              runtimeCeiling: { maxRuntimeMode: "approval-required" },
            }),
        },
      );
      expect(autoWorker.outcome.kind).toBe("success");
      if (autoWorker.outcome.kind !== "success") return;
      const autoWork = decodeStartWorkerResult(autoWorker.outcome.value);
      expect(autoWork.workItem.origin.conversationId).toBeNull();
      expect(autoWork.workItem.origin.bindingId).toBeNull();
      expect(autoWork.workItem.origin.initiator).toEqual({
        kind: "automation",
        deliveryId: obsDelId,
      });

      // Workflow step origin must also adhere to FK integrity (workflow_runs + workflow_steps).
      const wfRunId = "wf-run:detached-1";
      const wfStepName = "delegate-audit";
      yield* sql`
        INSERT INTO workflow_runs (
          run_id, workflow, version, engine_tag, idempotency_key, title, status, started_at, updated_at
        ) VALUES (
          ${wfRunId}, 'audit-flow', 1, 'audit-flow@1', 'k1', 'Audit Flow', 'running', ${JOURNEY_TIME}, ${JOURNEY_TIME}
        )
      `;
      yield* sql`
        INSERT INTO workflow_steps (
          run_id, name, kind, status, started_at
        ) VALUES (
          ${wfRunId}, ${wfStepName}, 'agent', 'running', ${JOURNEY_TIME}
        )
      `;
      const wfWorker = yield* work.startWorker(
        {
          requestId: RequestId.make("journey:work:wf-detached"),
          payload: {
            origin: {
              conversationId: null,
              bindingId: null,
              messageId: null,
              initiator: { kind: "workflow_step", runId: wfRunId, stepName: wfStepName },
              audience: { kind: "project", projectId: PROJECT_ALPHA },
            },
            responsibleBotId: bot.botId,
            projectId: PROJECT_ALPHA,
            goal: "Workflow step Worker",
            completionCondition: "Complete workflow verification",
            prompt: "Verify workflow target.",
          },
        },
        { kind: "workflow_step", runId: wfRunId, stepName: wfStepName },
      );
      expect(wfWorker.outcome.kind).toBe("success");

      // Cancel detached automation Worker cleanly and confirm WorkRetry rejects detached origins.
      const cancelRes = yield* dispatchAsHuman({
        requestId: RequestId.make("journey:work:cancel-detached"),
        command: WorkCancelCommand,
        payload: {
          workItemId: autoWork.workItem.workItemId,
          expectedVersion: autoWork.workItem.version,
        },
      });
      expect(cancelRes.outcome.kind).toBe("success");
      const afterCancelItem = yield* readWorkItemInTx(autoWork.workItem.workItemId);
      const retryDetached = yield* dispatchAsHuman({
        requestId: RequestId.make("journey:work:retry-detached"),
        command: WorkRetryCommand,
        payload: {
          workItemId: autoWork.workItem.workItemId,
          expectedVersion: afterCancelItem!.version,
        },
      }).pipe(Effect.flip);
      expect(retryDetached._tag).toBe("permission_denied");
    }).pipe(Effect.provide(makeJourneyLayer())),
);

it.effect(
  "isolates projectless ephemeral Workers with zero repo/git/project-skill/scratch bleed and denies scratch project work",
  () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const main = yield* MainService;
      const work = yield* WorkService;
      const auth = yield* SourceAuthorization.SourceAuthorization;
      const sql = yield* SqlClient.SqlClient;
      const harness = yield* JourneyHarness;

      const { bot, mainConversation } = yield* bots.createBot({
        name: "Projectless Runner",
        identityColor: "blue",
        defaultModel: DEFAULT_MODEL_A,
      });
      const mainSend = yield* main.send({
        requestId: RequestId.make("journey:projectless-worker:main"),
        botId: bot.botId,
        text: "Start projectless Worker",
      });

      const projlessParentRunId = RunId.make("run:journey:projectless-parent");
      yield* sql`
        INSERT OR IGNORE INTO exodus_threads (thread_id, payload_json) VALUES (
          ${mainSend.result.threadId}, json_object(
            'id', ${mainSend.result.threadId},
            'projectId', ${mainSend.result.projectId ?? SCRATCH_PROJECT_ID},
            'title', 'Main Run',
            'runtimeMode', 'approval-required',
            'interactionMode', 'default',
            'createdAt', ${JOURNEY_TIME},
            'updatedAt', ${JOURNEY_TIME}
          )
        )
      `;
      yield* sql`
        INSERT INTO exodus_runs (
          run_id, thread_id, ordinal, provider, status, requested_at, payload_json, provider_instance_id
        ) VALUES (
          ${projlessParentRunId}, ${mainSend.result.threadId}, 1, 'pi', 'running',
          ${JOURNEY_TIME}, '{"rootNodeId":"node:journey:projectless-root"}', ${DEFAULT_PI_INSTANCE}
        )
      `;
      const mainCallerCtx = {
        bindingId: mainSend.result.bindingId,
        conversationId: mainConversation.conversationId,
        botId: bot.botId,
        kind: "bot_main" as const,
        generation: mainSend.result.bindingGeneration,
        projectId: mainSend.result.projectId,
        threadId: mainSend.result.threadId,
      };
      const workerRes = yield* work.startWorker(
        {
          requestId: RequestId.make("journey:projectless-worker:start"),
          payload: {
            origin: {
              conversationId: mainConversation.conversationId,
              bindingId: mainSend.result.bindingId,
              messageId: null,
              initiator: { kind: "bot", botId: bot.botId },
              audience: { kind: "bot_private", botId: bot.botId },
            },
            responsibleBotId: bot.botId,
            projectId: null,
            goal: "Isolated projectless computation",
            completionCondition: "Deliver private result",
            prompt: "Reason with zero repository context.",
            allowedToolIds: [
              ToolId.make("tool_search"),
              ToolId.make("bash"),
              ToolId.make("exodus_workflow"),
            ],
          },
        },
        { kind: "bot", caller: mainCallerCtx, runId: projlessParentRunId },
      );
      expect(workerRes.outcome.kind).toBe("success");
      if (workerRes.outcome.kind !== "success") return;
      const started = decodeStartWorkerResult(workerRes.outcome.value);

      const snap = yield* readExecutionSnapshot({
        snapshotId: started.attempt.executionSnapshotId!,
      });
      expect(snap?.projectId).toBeNull();
      expect(snap?.workspaceIdentity.cwdSource).toBe("override");
      expect(snap?.workspaceIdentity.cwd).toContain("exodus-isolated-workers");
      expect(snap?.workspaceIdentity.cwd).not.toContain(harness.paths.projectRootA);
      expect(snap?.workspaceIdentity.trackedRoots).toEqual([]);
      expect(snap?.workspaceIdentity.extraRoots).toEqual([]);
      expect(snap?.allowedSkillIds).toEqual([]);
      expect(snap?.allowedToolIds).toEqual([ToolId.make("tool_search")]);

      // Associate snapshot with a Run and confirm ephemeral_worker caller identity and scratch refusal.
      const runId = RunId.make("run:projectless-worker-fence");
      yield* seedNativeThread({
        threadId: started.childThreadId,
        projectId: SCRATCH_PROJECT_ID,
        cwd: snap!.workspaceIdentity.cwd!,
      });
      yield* sql`
        INSERT INTO exodus_runs (
          run_id, thread_id, ordinal, provider, provider_instance_id, status, requested_at, payload_json
        ) VALUES (${runId}, ${started.childThreadId}, 1, 'pi', ${DEFAULT_PI_INSTANCE}, 'running', ${JOURNEY_TIME}, '{}')
      `;
      yield* sql`
        UPDATE exodus_execution_snapshots SET run_id = ${runId}
        WHERE snapshot_id = ${started.attempt.executionSnapshotId}
      `;
      const workerAttempt = yield* readWorkAttemptInTx(started.attempt.attemptId);
      const workerCaller = yield* auth.readLiveCallerByThread(workerAttempt!.childThreadId);
      expect(workerCaller?.kind).toBe("ephemeral_worker");
      expect(workerCaller?.projectId).toBeNull();

      // Scratch project ID must also be refused by Worker start.
      yield* grantBotProjectInTx({ botId: bot.botId, projectId: SCRATCH_PROJECT_ID });
      const scratchAttempt = yield* work.startWorker(
        {
          requestId: RequestId.make("journey:scratch-rejected"),
          payload: {
            origin: {
              conversationId: mainConversation.conversationId,
              bindingId: mainSend.result.bindingId,
              messageId: null,
              initiator: { kind: "bot", botId: bot.botId },
              audience: { kind: "bot_private", botId: bot.botId },
            },
            responsibleBotId: bot.botId,
            projectId: SCRATCH_PROJECT_ID,
            goal: "Attempt scratch leak",
            completionCondition: "Must reject",
            prompt: "Reject scratch ownership",
          },
        },
        { kind: "bot", caller: mainCallerCtx, runId: projlessParentRunId },
      );
      expect(scratchAttempt.outcome.kind).toBe("error");
    }).pipe(Effect.provide(makeJourneyLayer())),
);

it.effect(
  "enforces verified human principals for RichContent replay/actions, preserves action conflicts and view invalidation, and authorizes MilestoneDeepLink for conversational and detached WorkItems",
  () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const main = yield* MainService;
      const work = yield* WorkService;
      const rich = yield* RichContentService;
      const deepLink = yield* MilestoneDeepLink;
      const sql = yield* SqlClient.SqlClient;
      const harness = yield* JourneyHarness;

      yield* seedProject({
        projectId: PROJECT_ALPHA,
        workspaceRoot: harness.paths.projectRootA,
      });
      const { bot, mainConversation } = yield* bots.createBot({
        name: "Rich Interactive",
        identityColor: "sage",
        defaultModel: DEFAULT_MODEL_A,
      });
      yield* grantBotProjectInTx({ botId: bot.botId, projectId: PROJECT_ALPHA });

      const mainSend = yield* main.send({
        requestId: RequestId.make("journey:rich:main"),
        botId: bot.botId,
        text: "Render interactive checklist",
      });

      const principal = makeHumanReadPrincipal();

      // System view referencing a user_private excerpt redacts without a verified human principal or caller.
      const privSrcId = SourceId.make("src:rich:user-priv-1");
      yield* sql`
        INSERT INTO exodus_source_refs (
          source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
          author_kind, author_bot_id, revision, digest, publication_status, created_at
        ) VALUES (
          ${privSrcId}, 'user_private', 'user', 'environment_event', 'sub:rich-priv', 'evt:rich-priv',
          'system', NULL, 1, ${sha256Hex("Private rich excerpt")}, 'committed', ${JOURNEY_TIME}
        )
      `;
      const privViewId = RichViewId.make("view:journey:private-excerpt");
      // Replay must reauthorize a persisted excerpt for each reader.
      yield* insertView({
        viewId: privViewId,
        sourceVersion: EntityVersion.make(1),
        roomId: null,
        workItemId: null,
        status: "active",
        createdAt: JOURNEY_TIME,
        updatedAt: JOURNEY_TIME,
        deletedAt: null,
        referencedSources: [{ sourceId: privSrcId, revision: Revision.make(1) }],
        author: { kind: "system", originBindingId: null },
        conversationId: mainConversation.conversationId,
        projectId: null,
        title: "Private Excerpt Gate",
        state: {},
        savedName: null,
        pinned: false,
        reusable: false,
        savedAt: null,
        nodes: [
          [
            "excerpt",
            {
              id: RichComponentId.make("comp-priv-excerpt"),
              sourceRef: { sourceId: privSrcId, revision: Revision.make(1) },
              author: { kind: "user" },
              snippet: "Private rich excerpt",
            },
          ],
        ],
      });
      const unauthReplay = yield* rich.replayView({ viewId: privViewId });
      expect(unauthReplay.kind).toBe("ready");
      if (unauthReplay.kind === "ready") {
        expect(unauthReplay.view.nodes[0]).toMatchObject([
          "invalidated",
          { reason: "unauthorized" },
        ]);
      }
      const unauthList = yield* rich.listViews({ conversationId: mainConversation.conversationId });
      expect(unauthList.views).toHaveLength(1);
      expect(unauthList.views[0]?.nodes[0]?.[0]).toBe("invalidated");

      const authPrivReplay = yield* rich.replayView({ viewId: privViewId, principal });
      expect(authPrivReplay.kind).toBe("ready");
      if (authPrivReplay.kind === "ready") {
        expect(authPrivReplay.view.nodes[0]?.[0]).toBe("excerpt");
      }

      const viewId = RichViewId.make("view:journey:checklist-1");
      const choiceId = RichComponentId.make("comp-options");
      const submitButtonId = RichComponentId.make("btn-submit");
      const continueButtonId = RichComponentId.make("btn-continue");
      const createdView = yield* rich.createView({
        viewId,
        author: { kind: "system", originBindingId: mainSend.result.bindingId },
        conversationId: mainConversation.conversationId,
        projectId: mainSend.result.projectId,
        title: "Review Release Gate",
        state: { choice: "approve" },
        nodes: [
          [
            "choice",
            {
              id: choiceId,
              bind: "choice",
              mode: "single",
              options: [
                { optionId: "approve", label: "Approve rollout" },
                { optionId: "hold", label: "Hold for soak" },
              ],
            },
          ],
          [
            "button",
            {
              id: submitButtonId,
              label: "Save choice",
              action: ["@Submit", { include: ["choice"], actionKind: "submit" }],
            },
          ],
          [
            "button",
            {
              id: continueButtonId,
              label: "Continue",
              action: ["@Submit", { include: ["choice"], actionKind: "continue" }],
            },
          ],
        ],
      });
      expect(createdView.view.sourceVersion).toBe(1);

      const authReplay = yield* rich.replayView({ viewId, principal });
      expect(authReplay.kind).toBe("ready");

      // Version conflict, idempotent replay, payload conflict, and view invalidation preservation.
      const staleVersionErr = yield* Effect.flip(
        dispatchAsHuman({
          requestId: RequestId.make("journey:rich:action-stale"),
          command: RichViewActionCommand,
          payload: {
            envelope: {
              channel: "server",
              actionId: RichActionId.make("act-1"),
              viewId,
              sourceVersion: EntityVersion.make(2),
              componentId: submitButtonId,
              actionKind: "submit",
              payload: { values: { choice: "approve" } },
            },
          },
        } satisfies CommandEnvelope),
      );
      expect(staleVersionErr._tag).toBe("version_conflict");

      const actId = RichActionId.make("act-choice-1");
      const firstSubmit = yield* dispatchAsHuman({
        requestId: RequestId.make("journey:rich:action-1"),
        command: RichViewActionCommand,
        payload: {
          envelope: {
            channel: "server",
            actionId: actId,
            viewId,
            sourceVersion: EntityVersion.make(1),
            componentId: submitButtonId,
            actionKind: "submit",
            payload: { values: { choice: "approve" } },
          },
        },
      } satisfies CommandEnvelope);
      expect(firstSubmit.outcome.kind).toBe("success");

      const idempotentReplay = yield* dispatchAsHuman({
        requestId: RequestId.make("journey:rich:action-dup"),
        command: RichViewActionCommand,
        payload: {
          envelope: {
            channel: "server",
            actionId: actId,
            viewId,
            sourceVersion: EntityVersion.make(1),
            componentId: submitButtonId,
            actionKind: "submit",
            payload: { values: { choice: "approve" } },
          },
        },
      } satisfies CommandEnvelope);
      expect(idempotentReplay.outcome.kind).toBe("success");
      expect(idempotentReplay.receiptId).toBe(firstSubmit.receiptId);

      const payloadConflict = yield* Effect.flip(
        dispatchAsHuman({
          requestId: RequestId.make("journey:rich:action-payload-conflict"),
          command: RichViewActionCommand,
          payload: {
            envelope: {
              channel: "server",
              actionId: actId,
              viewId,
              sourceVersion: EntityVersion.make(1),
              componentId: submitButtonId,
              actionKind: "submit",
              payload: { values: { choice: "hold" } },
            },
          },
        } satisfies CommandEnvelope),
      );
      expect(payloadConflict._tag).toBe("request_conflict");

      const continueId = RichActionId.make("act-continue-1");
      const continueEnvelope = {
        requestId: RequestId.make("journey:rich:continue"),
        command: RichViewActionCommand,
        payload: {
          envelope: {
            channel: "server",
            actionId: continueId,
            viewId,
            sourceVersion: EntityVersion.make(1),
            componentId: continueButtonId,
            actionKind: "continue",
            payload: { values: { choice: "hold" } },
          },
        },
      } satisfies CommandEnvelope;
      const outbox = yield* ExecutionOutbox;
      const effectId = richContinuationEffectId(continueId);
      expect(yield* Effect.flip(dispatchAsHuman(continueEnvelope, principal))).toMatchObject({
        _tag: "permission_denied",
      });
      expect(Option.isNone(yield* outbox.get(effectId))).toBe(true);

      const queued = yield* dispatchAsHuman(continueEnvelope, operatorPrincipal);
      expect(queued.outcome).toMatchObject({
        kind: "success",
        value: { continuationDispatch: "queued" },
      });
      const same = yield* dispatchAsHuman(
        {
          ...continueEnvelope,
          requestId: RequestId.make("journey:rich:continue-retry"),
        },
        operatorPrincipal,
      );
      expect(same.receiptId).toBe(queued.receiptId);
      const effect = Option.getOrThrow(yield* outbox.get(effectId));
      expect(effect.threadId).toBe(mainSend.result.threadId);
      const request = effect.request;
      if (request.type !== "exodus.rich.continue") throw new Error("Missing continuation");
      expect(request.text).toContain("Hold for soak");
      const executeContinuation = yield* makeRichContinuationDispatch;
      yield* executeContinuation({ ...effect, request });
      yield* executeContinuation({ ...effect, request });

      const sent = yield* sql<{ readonly payload: string }>`
        SELECT payload_json AS payload FROM exodus_effect_outbox
        WHERE thread_id = ${mainSend.result.threadId} AND effect_type = 'exodus.native.dispatch'
          AND instr(payload_json, 'Hold for soak') > 0
      `;
      expect(sent).toHaveLength(1);
      const receipts = yield* rich.listViews({
        conversationId: mainConversation.conversationId,
        principal,
      });
      expect(
        receipts.actionReceipts.find((receipt) => receipt.actionId === continueId),
      ).toMatchObject({ continuationDispatch: "sent" });

      const staleContinuationId = RichActionId.make("act-continue-revoked");
      const staleContinuationEnvelope = {
        ...continueEnvelope,
        requestId: RequestId.make("journey:rich:continue-revoked"),
        payload: {
          envelope: { ...continueEnvelope.payload.envelope, actionId: staleContinuationId },
        },
      };
      yield* dispatchAsHuman(staleContinuationEnvelope, operatorPrincipal);
      const staleEffect = Option.getOrThrow(
        yield* outbox.get(richContinuationEffectId(staleContinuationId)),
      );
      expect(yield* rich.invalidateView(viewId)).toBe(true);
      if (staleEffect.request.type !== "exodus.rich.continue")
        throw new Error("Missing continuation");
      expect(
        yield* Effect.flip(executeContinuation({ ...staleEffect, request: staleEffect.request })),
      ).toMatchObject({ _tag: "RichContinuationScopeLost" });
      const staleSent = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM exodus_command_receipts
        WHERE request_id = ${richContinuationEffectId(staleContinuationId)}
      `;
      expect(staleSent[0]?.count).toBe(0);
      const invalidatedAction = yield* Effect.flip(
        dispatchAsHuman({
          requestId: RequestId.make("journey:rich:action-invalidated"),
          command: RichViewActionCommand,
          payload: {
            envelope: {
              channel: "server",
              actionId: RichActionId.make("act-after-invalidation"),
              viewId,
              sourceVersion: EntityVersion.make(1),
              componentId: submitButtonId,
              actionKind: "submit",
              payload: { values: { choice: "hold" } },
            },
          },
        } satisfies CommandEnvelope),
      );
      expect(invalidatedAction._tag).toBe("target_invalidated");

      const questionId = RuntimeRequestId.make("journey:main-answered-question");
      const answerEffect = {
        ...effect,
        id: "journey:main-answered-question:continue",
        request: {
          type: "exodus.main-question.continue" as const,
          requestId: questionId,
          bindingId: mainSend.result.bindingId,
          bindingGeneration: mainSend.result.bindingGeneration,
          text: "Verified human answer: violet.",
        },
      };
      // Exercise the gated outbox handler against the actual journey SQLite store and
      // Main admission. The separate browser harness seeds via EventSink and invokes RPC.
      expect(yield* Effect.flip(executeContinuation(answerEffect))).toMatchObject({
        _tag: "RichContinuationScopeLost",
      });
      yield* sql`
        INSERT INTO exodus_runtime_interactions (
          runtime_request_id, thread_id, node_id, kind, status, created_at, resolved_at, payload_json
        ) VALUES (
          ${questionId}, ${mainSend.result.threadId}, 'journey:main-question-node', 'user_input',
          'resolved', ${JOURNEY_TIME}, ${JOURNEY_TIME},
          '{"responseCapability":{"type":"message"},"answeredBy":{"kind":"user"}}'
        )
      `;
      expect(
        yield* Effect.flip(
          executeContinuation({
            ...answerEffect,
            request: {
              ...answerEffect.request,
              bindingGeneration: answerEffect.request.bindingGeneration + 1,
            },
          }),
        ),
      ).toMatchObject({ _tag: "RichContinuationScopeLost" });
      yield* executeContinuation(answerEffect);
      yield* executeContinuation(answerEffect);
      const violetSends = yield* sql<{ readonly payload: string }>`
        SELECT payload_json AS payload FROM exodus_effect_outbox
        WHERE thread_id = ${mainSend.result.threadId} AND effect_type = 'exodus.native.dispatch'
          AND instr(payload_json, 'Verified human answer: violet.') > 0
      `;
      expect(violetSends).toHaveLength(1);
      expect(JSON.parse(violetSends[0]!.payload).snapshotId).toBeTruthy();

      // MilestoneDeepLink authorizes both conversational and detached WorkItems for VerifiedHumanPrincipal.
      const wfRunId = "wf:deeplink:1";
      const wfStep = "verify";
      yield* sql`
        INSERT INTO workflow_runs (
          run_id, workflow, version, engine_tag, idempotency_key, title, status, started_at, updated_at
        ) VALUES (
          ${wfRunId}, 'deep-flow', 1, 'deep-flow@1', 'k-dl', 'Deep Flow', 'running', ${JOURNEY_TIME}, ${JOURNEY_TIME}
        )
      `;
      yield* sql`
        INSERT INTO workflow_steps (run_id, name, kind, status, started_at)
        VALUES (${wfRunId}, ${wfStep}, 'agent', 'running', ${JOURNEY_TIME})
      `;
      const detachedStart = yield* work.startWorker(
        {
          requestId: RequestId.make("journey:deeplink:detached-work"),
          payload: {
            origin: {
              conversationId: null,
              bindingId: null,
              messageId: null,
              initiator: { kind: "workflow_step", runId: wfRunId, stepName: wfStep },
              audience: { kind: "bot_private", botId: bot.botId },
            },
            responsibleBotId: bot.botId,
            projectId: PROJECT_ALPHA,
            goal: "Deep link detached check",
            completionCondition: "Route opens cleanly",
            prompt: "Deep link route",
          },
        },
        { kind: "workflow_step", runId: wfRunId, stepName: wfStep },
      );
      expect(detachedStart.outcome.kind).toBe("success");
      if (detachedStart.outcome.kind !== "success") return;
      const detachedItem = decodeStartWorkerResult(detachedStart.outcome.value).workItem;

      const resolvedDetached = yield* deepLink.resolveForPrincipal(
        {
          kind: "background-work",
          filter: { workItemId: detachedItem.workItemId },
        },
        principal,
      );
      expect(resolvedDetached).toEqual({
        status: "allowed",
        route: {
          resource: {
            kind: "background-work",
            filter: { workItemId: detachedItem.workItemId },
          },
          workItemId: detachedItem.workItemId,
          botId: bot.botId,
          projectId: PROJECT_ALPHA,
        },
      });
    }).pipe(Effect.provide(makeJourneyLayer())),
);

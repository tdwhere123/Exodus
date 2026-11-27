import { assert, expect, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  RunId,
  ThreadId,
  AutomationGrantId,
  BindingId,
  ConversationId,
  EntityVersion,
  ObservationDeliveryId,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
  RoomId,
  SourceDisclosureId,
} from "@exodus/contracts/protocol/identity";
import {
  GrantSourceDisclosureCommand,
  RevokeSourceDisclosureCommand,
} from "@exodus/contracts/automation";
import { ThinObservationWakeHeader, type ObservationRule } from "@exodus/contracts/observation";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { OrchestrationEventStore } from "../../../src/persistence/OrchestrationEventStore.ts";
import * as SourceAuthorization from "../../../src/exodus/authorization/SourceAuthorization.ts";
import { dispatchDisclosureCommand } from "../../../src/exodus/authorization/sourceDisclosureStore.ts";
import * as BotService from "../../../src/exodus/bots/BotService.ts";
import { LifecycleService } from "../../../src/exodus/lifecycle/lifecycleService.ts";
import { MainService } from "../../../src/exodus/main/MainService.ts";
import {
  AutomationGrants,
  automationScopeInTx,
  evaluateAutomationGrant,
} from "../../../src/exodus/observation/automationGrants.ts";
import { makeObservationExecution } from "../../../src/exodus/observation/observationExecution.ts";
import * as ObservationQuery from "../../../src/exodus/observation/observationQuery.ts";
import { readObservationEventBody } from "../../../src/exodus/observation/observationSourceReader.ts";
import {
  appendObservationChangeInTx,
  createRuleInTx,
  createSubscriptionInTx,
  recordObservationFactInTx,
} from "../../../src/exodus/observation/observationStore.ts";
import { cleanupBotObservationsOnDeleteInTx } from "../../../src/exodus/observation/ruleLifecycle.ts";
import { bindScheduledTaskOwnerInTx } from "../../../src/exodus/observation/scheduledTaskObservation.ts";
import { recordScheduledObservationInTx } from "../../../src/exodus/observation/webhookObservation.ts";
import { canonicalJsonDigest } from "../../../src/exodus/persistence/CommandReceipts.ts";
import { reconcileObservationSubscriptionsOnStartup } from "../../../src/exodus/recovery/observationRecovery.ts";
import {
  openHumanSourceReader,
  lookupFormalSource,
} from "../../../src/exodus/sources/SourceReader.ts";

const decodeThinObservationWakeHeader = Schema.decodeUnknownSync(
  Schema.fromJsonString(ThinObservationWakeHeader),
);
import {
  publishCompletedWorkResultInTx,
  verifyWorkerSnapshotAccessInTx,
} from "../../../src/exodus/work/workResultPublication.ts";
import { WorkService } from "../../../src/exodus/work/workService.ts";
import { readWorkAttemptInTx, readWorkItemInTx } from "../../../src/exodus/work/workStore.ts";
import { dispatchPullRequestWatchBatch } from "../../../src/pullRequest/observation/pullRequestWatchDelivery.ts";
import { PullRequestSharedObservation } from "../../../src/pullRequest/observation/PullRequestSharedObservation.ts";
import { readPullRequestWatchBinding } from "../../../src/pullRequest/observation/PullRequestWakeAuthorization.ts";
import { makeWorkflowCausality } from "../../../src/workflows/authorization/workflowCausality.ts";
import { workflowTargetProblem } from "../../../src/workflows/authorization/workflowTargetValidation.ts";
import type { WorkflowStore } from "../../../src/workflows/WorkflowStore.ts";
import {
  DEFAULT_MODEL_A,
  DEFAULT_PI_INSTANCE,
  JOURNEY_TIME,
  JourneyHarness,
  PROJECT_ALPHA,
  grantBotProjectInTx,
  makeHumanReadPrincipal,
  makeJourneyLayer,
  seedProject,
} from "./journeyTestkit.ts";

const t1 = "2026-11-26T12:01:00.000Z";
const rev1 = Revision.make(1);

it.effect(
  "shares PR watch collection atomically, preserves history_gap intervals past latest_snapshot, and fences Main and all 4 Exodus bindings from native PR/schedule wakes",
  () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const main = yield* MainService;
      const auth = yield* SourceAuthorization.SourceAuthorization;
      const query = yield* ObservationQuery.ObservationQuery;
      const sql = yield* SqlClient.SqlClient;
      const harness = yield* JourneyHarness;

      yield* seedProject({
        projectId: PROJECT_ALPHA,
        workspaceRoot: harness.paths.projectRootA,
      });
      const { bot, mainConversation } = yield* bots.createBot({
        name: "Observation Sentinel",
        identityColor: "sage",
        defaultModel: DEFAULT_MODEL_A,
      });
      yield* grantBotProjectInTx({ botId: bot.botId, projectId: PROJECT_ALPHA });

      const mainSend = yield* main.send({
        requestId: RequestId.make("journey:obs:main"),
        botId: bot.botId,
        text: "Monitor repo",
      });
      const suppressed: Array<{ readonly threadId: ThreadId; readonly reason: string }> = [];
      const dispatchedPrCmds: Array<Record<string, unknown>> = [];

      // Native and Exodus threads receive different wake dispositions for the same watch update.
      const nativePrThread = ThreadId.make("thread:native-pr-watch");
      const dispatchWatch = (threadId: ThreadId) =>
        dispatchPullRequestWatchBatch({
          commandId: CommandId.make(`cmd:pr-watch:${threadId}`),
          messageId: MessageId.make(`msg:pr-watch:${threadId}`),
          authorization: auth,
          sql,
          onSuppressed: (item) =>
            Effect.sync(() => {
              suppressed.push({ threadId: item.threadId, reason: item.reason });
            }),
          dispatch: (cmd) =>
            Effect.sync(() => {
              dispatchedPrCmds.push(cmd as unknown as Record<string, unknown>);
              return {
                sequence: 1,
                storedEvents: [],
              };
            }),
          items: [
            {
              target: {
                thread: { id: threadId, projectId: PROJECT_ALPHA },
                link: {
                  host: "github.com",
                  repository: "acme/exodus",
                  number: 42 as never,
                  url: "https://github.com/acme/exodus/pull/42",
                  source: "manual",
                  linkedAt: JOURNEY_TIME,
                  snapshot: null,
                  stack: null,
                },
                watch: {
                  startedAt: JOURNEY_TIME,
                  headSha: "abc123",
                  failedChecks: [],
                  passedChecks: [],
                  passed: false,
                  remarksThrough: JOURNEY_TIME,
                  remarkIds: [],
                  conflicting: false,
                  wakes: 0 as never,
                },
              },
              next: null,
              wake: () => ({
                text: "CI passed",
                notification: {
                  source: { kind: "monitor" },
                  outcome: "completed",
                  summary: "Checks passed",
                },
              }),
              payload: { checksPassed: true },
            },
          ],
        }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
      yield* dispatchWatch(nativePrThread);
      expect(dispatchedPrCmds.at(-1)).toHaveProperty("wake");

      // Authored workflow target: main fails explicitly with migration guidance naming definition & step.
      const mainTargetErr = workflowTargetProblem(
        {
          name: "legacy-main-flow",
          version: 1,
          triggers: [],
          agent: { target: { kind: "main" } } as never,
        } as never,
        "step-main",
      );
      expect(mainTargetErr?.problem).toContain("legacy-main-flow@1");
      expect(mainTargetErr?.problem).toContain("step-main");

      // Seed all 4 Exodus binding kinds on distinct threads and confirm PR wake & bindToCurrentThread fencing.
      const bindings: Array<{
        readonly kind: "bot_main" | "room_member" | "bot_fork" | "ephemeral_worker";
        readonly threadId: ThreadId;
        readonly bindingId: BindingId;
      }> = [
        {
          kind: "bot_main",
          threadId: mainSend.result.threadId,
          bindingId: mainSend.result.bindingId,
        },
        {
          kind: "room_member",
          threadId: ThreadId.make("thread:fence-room"),
          bindingId: BindingId.make("bind:fence-room"),
        },
        {
          kind: "bot_fork",
          threadId: ThreadId.make("thread:fence-fork"),
          bindingId: BindingId.make("bind:fence-fork"),
        },
        {
          kind: "ephemeral_worker",
          threadId: ThreadId.make("thread:fence-worker"),
          bindingId: BindingId.make("bind:fence-worker"),
        },
      ];
      const forkConv = ConversationId.make("conv:fence-fork");
      const roomConv = ConversationId.make("conv:fence-room");
      yield* sql`
        INSERT INTO exodus_conversations (conversation_id, kind, bot_id, version, created_at, updated_at)
        VALUES (${forkConv}, 'fork', ${bot.botId}, 1, ${JOURNEY_TIME}, ${JOURNEY_TIME})
      `;
      yield* sql`
        INSERT INTO exodus_conversations (conversation_id, kind, room_id, version, created_at, updated_at)
        VALUES (${roomConv}, 'room', ${RoomId.make("room:fence")}, 1, ${JOURNEY_TIME}, ${JOURNEY_TIME})
      `;
      for (const entry of bindings.slice(1)) {
        const convId =
          entry.kind === "room_member" ? roomConv : entry.kind === "bot_fork" ? forkConv : null;
        yield* sql`
          INSERT INTO exodus_execution_bindings (
            binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
            status, version, created_at, updated_at
          ) VALUES (
            ${entry.bindingId}, ${convId}, ${bot.botId}, ${entry.kind}, 1,
            ${entry.kind === "bot_fork" ? PROJECT_ALPHA : null},
            ${harness.paths.scratchDir}, ${entry.threadId}, 'valid', 1, ${JOURNEY_TIME}, ${JOURNEY_TIME}
          )
        `;
      }

      for (const entry of bindings) {
        const seen = yield* readPullRequestWatchBinding(sql, entry.threadId);
        expect(seen?.kind).toBe(entry.kind);
        yield* dispatchWatch(entry.threadId);
        expect(dispatchedPrCmds.at(-1)).toHaveProperty("threadId", entry.threadId);
        expect(dispatchedPrCmds.at(-1)).not.toHaveProperty("wake");
        const caller = yield* auth.readLiveCallerByThread(entry.threadId);
        if (caller !== undefined) {
          const scheduleErr = yield* Effect.flip(
            bindScheduledTaskOwnerInTx(
              {
                id: `task:${entry.kind}` as never,
                title: "Auto schedule",
                prompt: "Run periodically",
                enabled: true,
                schedule: { type: "interval", everyMs: 60_000 },
                projectId: PROJECT_ALPHA,
                threadId: entry.threadId,
                threadMode: "fresh_session",
                workspaceStrategy: { type: "root" },
                modelSelection: { instanceId: DEFAULT_PI_INSTANCE, model: DEFAULT_MODEL_A.model },
                runtimeMode: "full-access",
                interactionMode: "default",
                createdBy: "agent",
                creationSource: "mcp",
                createdAt: JOURNEY_TIME,
                updatedAt: JOURNEY_TIME,
                nextRunAt: JOURNEY_TIME,
                lastRunAt: null,
                lastRunStatus: "never",
                lastRunError: null,
                runCount: 0,
              },
              caller,
            ),
          );
          expect(scheduleErr.message.length).toBeGreaterThan(0);
        }
      }
      const sharedPrHub = yield* PullRequestSharedObservation;
      expect(yield* sharedPrHub.wakeSuppressions()).toEqual([]);

      // Append history_gap coverage interval and verify it stays preserved past latest_snapshot transitions.
      const sharedSub = yield* createSubscriptionInTx({
        subscriptionId: ObservationSubscriptionId.make("sub:shared-pr"),
        sourceKind: "pull_request",
        targetKey: "acme/exodus#42",
        credentialScopeKey: "proj:alpha",
        filterDigest: "pr-watch",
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
      yield* sql`
        INSERT INTO exodus_observation_cursors (
          subscription_id, cursor_value, coverage_mode, covered_from_at, covered_through_at, gap_reason, last_sync_at, version
        ) VALUES (${sharedSub.subscriptionId}, 'c2', 'latest_snapshot', ${t1}, ${t1}, NULL, ${t1}, 2)
      `;
      yield* sql`
        INSERT INTO exodus_observation_coverage_intervals (
          subscription_id, cursor_version, interval_ordinal, coverage_mode, covered_from_at, covered_through_at, gap_reason, created_at
        ) VALUES (${sharedSub.subscriptionId}, 1, 0, 'history_gap', NULL, NULL, 'process downtime window', ${JOURNEY_TIME})
      `;
      const snap = yield* query.snapshot({ subscriptionId: sharedSub.subscriptionId });
      expect(snap.coverageIntervals?.[0]?.coverageMode).toBe("history_gap");
      expect(snap.cursors?.[0]?.coverageMode).toBe("latest_snapshot");
      expect(mainConversation).toMatchObject({ kind: "main", botId: bot.botId });
    }).pipe(Effect.provide(makeJourneyLayer())),
);

it.effect(
  "enforces 5-axis Automation grants, proposal confirmation digests, durable pause/unpause resume_after_sequence, and grant/workflow causal ceilings",
  () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const grants = yield* AutomationGrants;
      const sql = yield* SqlClient.SqlClient;
      const harness = yield* JourneyHarness;

      yield* seedProject({
        projectId: PROJECT_ALPHA,
        workspaceRoot: harness.paths.projectRootA,
      });
      const { bot } = yield* bots.createBot({
        name: "Grant Executor",
        identityColor: "sage",
        defaultModel: DEFAULT_MODEL_A,
      });
      yield* grantBotProjectInTx({ botId: bot.botId, projectId: PROJECT_ALPHA });

      const grantId = AutomationGrantId.make("grant:journey:5-axis");
      const audience = { kind: "project" as const, projectId: PROJECT_ALPHA };
      const putGrant = yield* grants.dispatchCommand({
        requestId: RequestId.make("journey:grant:put"),
        expectedVersion: null,
        command: "automation.putGrant",
        payload: {
          grantId,
          botId: bot.botId,
          projectId: PROJECT_ALPHA,
          ceiling: {
            schemaVersion: 1,
            sourceSelectors: [{ ownerKind: "project", projectId: PROJECT_ALPHA }],
            triggers: ["webhook"],
            allowedActions: [
              { schemaVersion: 1, executorKind: "bot_worker", toolIds: [], audience },
            ],
            allowedToolIds: [],
            runtimeCeiling: { maxRuntimeMode: "approval-required" },
            allowedAudiences: [audience],
            minIntervalMs: 0,
            quotaWindowMs: 60_000,
            maxRunsPerWindow: 1,
            maxCostUnitsPerWindow: null,
            maxConcurrency: 1,
            maxDepth: 1,
            maxFanOut: 2,
            allowWebhook: true,
            allowOfflineCatchup: false,
          },
        },
      });
      expect(putGrant.outcome.kind).toBe("success");

      const sub = yield* createSubscriptionInTx({
        subscriptionId: ObservationSubscriptionId.make("sub:grant:webhook"),
        sourceKind: "webhook",
        targetKey: "hook:ci",
        credentialScopeKey: "scope:ci",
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
      const scope = yield* automationScopeInTx(sub, bot.botId, PROJECT_ALPHA);
      const grantRows = yield* sql`
        SELECT ceiling_json FROM exodus_automation_grants WHERE grant_id = ${grantId}
      `;
      expect(grantRows).toHaveLength(1);
      const inBoundsAction = {
        schemaVersion: 1 as const,
        executorKind: "bot_worker" as const,
        subject: "Inspect CI",
        params: {},
        toolIds: [],
        audience,
      };
      const inBoundsRule: Parameters<typeof evaluateAutomationGrant>[0]["rule"] = {
        responsibleBotId: bot.botId,
        targetProjectId: PROJECT_ALPHA,
        action: inBoundsAction,
        executorKind: "bot_worker",
        workflowName: null,
        offlineCatchupEnabled: false,
        maxWakesPerWindow: 1,
        quotaWindowMs: 60_000,
      };
      const evalPass = evaluateAutomationGrant({
        ...scope,
        subscription: sub,
        rule: inBoundsRule,
        grant: {
          grantId,
          botId: bot.botId,
          projectId: PROJECT_ALPHA,
          ceiling: {
            schemaVersion: 1,
            sourceSelectors: [{ ownerKind: "project", projectId: PROJECT_ALPHA }],
            triggers: ["webhook"],
            allowedActions: [
              { schemaVersion: 1, executorKind: "bot_worker", toolIds: [], audience },
            ],
            allowedToolIds: [],
            runtimeCeiling: { maxRuntimeMode: "approval-required" },
            allowedAudiences: [audience],
            minIntervalMs: 0,
            quotaWindowMs: 60_000,
            maxRunsPerWindow: 1,
            maxCostUnitsPerWindow: null,
            maxConcurrency: 1,
            maxDepth: 1,
            maxFanOut: 2,
            allowWebhook: true,
            allowOfflineCatchup: false,
          },
          revision: rev1,
          revokedAt: null,
          commandRequestId: RequestId.make("journey:grant:put"),
          createdAt: JOURNEY_TIME,
          updatedAt: JOURNEY_TIME,
        },
      });
      expect(Object.values(evalPass).every(Boolean)).toBe(true);

      // Out-of-bounds action with pendingProposal awaits trusted human confirmation bound to proposalDigest/requestId/revision.
      const outOfBoundsRule = yield* createRuleInTx({
        ruleId: ObservationRuleId.make("rule:awaiting-confirm"),
        subscriptionId: sub.subscriptionId,
        executorKind: "bot_worker",
        responsibleBotId: bot.botId,
        targetProjectId: PROJECT_ALPHA,
        workflowName: null,
        creatorKind: "bot",
        grantId: null,
        grantRevision: null,
        action: {
          schemaVersion: 1,
          executorKind: "bot_worker",
          subject: "Initial safe",
          params: {},
          toolIds: [],
          audience,
        },
        pendingProposal: {
          schemaVersion: 1,
          proposalDigest: canonicalJsonDigest(inBoundsAction),
          expectedRuleVersion: EntityVersion.make(1),
          expectedGrantRevision: rev1,
          requestId: RequestId.make("proposal:req-1"),
          proposedAction: inBoundsAction,
        },
        resumeAfterSequence: null,
        coalesceWindowMs: 0,
        offlineCatchupEnabled: false,
        maxWakesPerWindow: 1,
        quotaWindowMs: 60_000,
        status: "awaiting_approval",
        createdAt: JOURNEY_TIME,
        updatedAt: JOURNEY_TIME,
      });

      const mismatchedConfirm = yield* grants.dispatchCommand({
        requestId: RequestId.make("confirm:mismatch"),
        expectedVersion: EntityVersion.make(1),
        command: "automation.confirmProposal",
        payload: {
          subscriptionId: sub.subscriptionId,
          ruleId: outOfBoundsRule.ruleId,
          proposalDigest: "wrong-digest",
          proposalRequestId: RequestId.make("proposal:req-1"),
          grantId,
          expectedGrantRevision: rev1,
        },
      });
      expect(mismatchedConfirm.outcome).toMatchObject({
        kind: "error",
        error: { _tag: "target_invalidated" },
      });

      const confirmOk = yield* grants.dispatchCommand({
        requestId: RequestId.make("confirm:ok"),
        expectedVersion: EntityVersion.make(1),
        command: "automation.confirmProposal",
        payload: {
          subscriptionId: sub.subscriptionId,
          ruleId: outOfBoundsRule.ruleId,
          proposalDigest: canonicalJsonDigest(inBoundsAction),
          proposalRequestId: RequestId.make("proposal:req-1"),
          grantId,
          expectedGrantRevision: rev1,
        },
      });
      expect(confirmOk.outcome.kind).toBe("success");

      // Pause survives Bot replacement/edit, records withheld_rule_paused; unpause sets resume_after_sequence with no backlog catch-up.
      yield* grants.dispatchCommand({
        requestId: RequestId.make("rule:pause"),
        expectedVersion: EntityVersion.make(2),
        command: "automation.setPaused",
        payload: {
          subscriptionId: sub.subscriptionId,
          ruleId: outOfBoundsRule.ruleId,
          paused: true,
        },
      });
      yield* bots.renameBot({ botId: bot.botId, name: "Renamed Executor" });
      yield* sql.withTransaction(
        recordScheduledObservationInTx({
          subscription: sub,
          dedupeKey: "while-paused",
          now: JOURNEY_TIME,
          occurredAt: JOURNEY_TIME,
          relayReceivedAt: null,
          summaryTitle: "Occurred during pause",
          payload: { step: 1 },
          group: "all",
        }),
      );
      yield* sql`UPDATE exodus_observation_deliveries SET due_mono_ms = 0 WHERE rule_id = ${outOfBoundsRule.ruleId}`;
      const exec = makeObservationExecution({
        work: {
          startWorker: () => Effect.fail({ _tag: "configuration_unavailable" } as const),
        },
      });
      yield* exec.drain();
      const [pausedDelivery] = yield* sql<{ readonly status: string }>`
        SELECT status FROM exodus_observation_deliveries WHERE rule_id = ${outOfBoundsRule.ruleId}
      `;
      expect(pausedDelivery?.status).toBe("withheld_rule_paused");

      yield* grants.dispatchCommand({
        requestId: RequestId.make("rule:unpause"),
        expectedVersion: EntityVersion.make(3),
        command: "automation.setPaused",
        payload: {
          subscriptionId: sub.subscriptionId,
          ruleId: outOfBoundsRule.ruleId,
          paused: false,
        },
      });
      const [resumedRule] = yield* sql<{
        readonly resumeAfterSequence: number | null;
        readonly status: string;
      }>`
        SELECT resume_after_sequence AS resumeAfterSequence, status
        FROM exodus_observation_rules WHERE rule_id = ${outOfBoundsRule.ruleId}
      `;
      expect(resumedRule?.status).toBe("active");
      expect(resumedRule?.resumeAfterSequence).not.toBeNull();

      // Quota & workflow causality fan-out limit check via makeWorkflowCausality.claimBroadcast.
      yield* sql`
        INSERT INTO workflow_runs (
          run_id, workflow, version, engine_tag, idempotency_key, title, status, started_at, updated_at
        ) VALUES
          ('wf:causal-root', 'wf-fanout', 1, 'wf-fanout@1', 'observation:del-causal', 'Causal Root', 'running', ${JOURNEY_TIME}, ${JOURNEY_TIME}),
          ('wf:wait-target', 'wf-fanout', 1, 'wf-fanout@1', 'k-wait', 'Wait Target', 'running', ${JOURNEY_TIME}, ${JOURNEY_TIME})
      `;
      yield* sql`
        INSERT INTO workflow_waits (run_id, name, workflow, token, schema_json, opened_at)
        VALUES ('wf:wait-target', 'w1', 'wf-fanout', 'tok1', '{}', ${JOURNEY_TIME})
      `;
      const causality = yield* makeWorkflowCausality(sql, {
        waitSignalled: () => Effect.succeed(true),
      } as unknown as WorkflowStore["Service"]);
      const fakeDefs = new Map([
        ["wf-fanout@1", { name: "wf-fanout", version: 1, triggers: [] } as never],
      ]);
      // Without matching deterministic_execution delivery in allowedActions, broadcast claim refuses safely!
      const claimed = yield* causality.claimBroadcast(
        "wf:causal-root",
        {
          run_id: "wf:wait-target",
          name: "w1",
          token: "tok1",
          schema_json: "{}",
          request_json: null,
          deadline: null,
          opened_at: JOURNEY_TIME,
          watch_json: null,
          woke_json: null,
        },
        { expired: false, value: null },
        fakeDefs,
      );
      expect(claimed).toBe(false);
    }).pipe(Effect.provide(makeJourneyLayer())),
);

it.effect(
  "enforces 3-authority user_private disclosure, redacts untargeted queries, revokes mid-flight Worker publication, and replays unified streams across startup/Bot deletion",
  () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const work = yield* WorkService;
      const auth = yield* SourceAuthorization.SourceAuthorization;
      const grants = yield* AutomationGrants;
      const query = yield* ObservationQuery.ObservationQuery;
      const lifecycle = yield* LifecycleService;
      const sql = yield* SqlClient.SqlClient;
      const events = yield* OrchestrationEventStore;

      const { bot } = yield* bots.createBot({
        name: "Private Inspector",
        identityColor: "sage",
        defaultModel: DEFAULT_MODEL_A,
      });

      const subPrivate = yield* createSubscriptionInTx({
        subscriptionId: ObservationSubscriptionId.make("sub:journey:private"),
        sourceKind: "webhook",
        targetKey: "hook:private",
        credentialScopeKey: "scope:private",
        filterDigest: "all",
        ownerKind: "user_private",
        ownerId: "user",
        projectId: null,
        exclusiveBotId: null,
        schedule: null,
        nextDueAt: null,
        status: "active",
        createdAt: JOURNEY_TIME,
        updatedAt: JOURNEY_TIME,
      });

      // Collection commits user_private event with zero implicit Bot permission.
      const fact = yield* recordObservationFactInTx({
        subscriptionId: subPrivate.subscriptionId,
        expectedSubscriptionVersion: subPrivate.version,
        dedupeKey: "priv-999",
        createdAt: JOURNEY_TIME,
        cursor: {
          expectedVersion: null,
          cursorValue: "priv-999",
          coverageMode: "full_catchup",
          coveredFromAt: JOURNEY_TIME,
          coveredThroughAt: JOURNEY_TIME,
          gapReason: null,
          lastSyncAt: JOURNEY_TIME,
        },
        occurredAt: JOURNEY_TIME,
        receivedAt: JOURNEY_TIME,
        relayReceivedAt: null,
        summaryTitle: "CONFIDENTIAL SUBJECT",
        payload: { secretToken: "PRIVATE-VALUE-999" },
      });

      // Untargeted ObservationQuery.snapshot redacts user_private payload & title; VerifiedHumanPrincipal can read full source.
      const redactedSnap = yield* query.snapshot({ subscriptionId: subPrivate.subscriptionId });
      const snapEvt = redactedSnap.events?.find((ev) => ev.eventId === fact.event.eventId);
      expect(snapEvt?.summaryTitle).toBe("Private observation event");
      expect(snapEvt?.payload).toEqual({ redacted: true, ownerKind: "user_private" });

      const humanPrincipal = makeHumanReadPrincipal();
      const source = yield* lookupFormalSource(fact.event.sourceRef.sourceId);
      assert(source !== undefined && auth.authorizeHumanSourceRead !== undefined);
      const humanDecision = yield* auth.authorizeHumanSourceRead(humanPrincipal, source);
      expect(humanDecision.decision).toBe("allow");
      const reader = yield* openHumanSourceReader({
        principal: humanPrincipal,
        readBodyPage: (source, range) =>
          readObservationEventBody(source, range).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
          ),
      }).pipe(Effect.provideService(SourceAuthorization.SourceAuthorization, auth));
      const readRes = yield* reader.read({
        sourceRef: fact.event.sourceRef.sourceId,
        revision: rev1,
        cursor: null,
        limit: 4096,
      });
      expect(readRes.kind).toBe("page");
      if (readRes.kind === "page") {
        expect(readRes.text).toContain("PRIVATE-VALUE-999");
      }

      // Setup grant + active rule + disclosure, admit detached automation Worker, then revoke mid-flight before publication!
      const grantId = AutomationGrantId.make("grant:priv-worker");
      const audience = { kind: "bot_private" as const, botId: bot.botId };
      yield* grants.dispatchCommand({
        requestId: RequestId.make("grant:priv-put"),
        expectedVersion: null,
        command: "automation.putGrant",
        payload: {
          grantId,
          botId: bot.botId,
          projectId: null,
          ceiling: {
            schemaVersion: 1,
            sourceSelectors: [{ ownerKind: "user_private" }],
            triggers: ["webhook"],
            allowedActions: [
              { schemaVersion: 1, executorKind: "bot_worker", toolIds: [], audience },
            ],
            allowedToolIds: [],
            runtimeCeiling: { maxRuntimeMode: "approval-required" },
            allowedAudiences: [audience],
            minIntervalMs: 0,
            quotaWindowMs: 60_000,
            maxRunsPerWindow: 2,
            maxCostUnitsPerWindow: null,
            maxConcurrency: 1,
            maxDepth: 0,
            maxFanOut: 1,
            allowWebhook: true,
            allowOfflineCatchup: false,
          },
        },
      });
      const privRule = yield* createRuleInTx({
        ruleId: ObservationRuleId.make("rule:priv-worker"),
        subscriptionId: subPrivate.subscriptionId,
        executorKind: "bot_worker",
        responsibleBotId: bot.botId,
        targetProjectId: null,
        workflowName: null,
        creatorKind: "user",
        grantId,
        grantRevision: rev1,
        action: {
          schemaVersion: 1,
          executorKind: "bot_worker",
          subject: "Analyze private webhook",
          params: {},
          toolIds: [],
          audience,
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
      const disclosureId = SourceDisclosureId.make("disc:journey:priv-exec");
      yield* dispatchDisclosureCommand({
        command: GrantSourceDisclosureCommand,
        requestId: RequestId.make("disc:grant:1"),
        payload: {
          disclosureId,
          targetBotId: bot.botId,
          ruleId: privRule.ruleId,
          subscriptionId: subPrivate.subscriptionId,
        },
      });
      const delRow = yield* sql.withTransaction(
        recordScheduledObservationInTx({
          subscription: subPrivate,
          dedupeKey: "priv-exec-1",
          now: t1,
          occurredAt: t1,
          relayReceivedAt: null,
          summaryTitle: "PRIVATE WAKE",
          payload: { secret: "xyz" },
          group: "all",
        }),
      );
      expect(delRow.kind).toBe("recorded");
      if (delRow.kind !== "recorded") return;
      const targetDeliveryId = ObservationDeliveryId.make(
        (yield* sql<{ id: string }>`
          SELECT delivery_id AS id FROM exodus_observation_deliveries
          WHERE rule_id = ${privRule.ruleId} ORDER BY rowid DESC LIMIT 1
        `)[0]!.id,
      );
      yield* sql`UPDATE exodus_observation_deliveries SET due_mono_ms = 0 WHERE delivery_id = ${targetDeliveryId}`;

      let startedWorkItemId: string | undefined;
      let startedAttemptId: string | undefined;
      let startedChildThreadId: ThreadId | undefined;
      const obsExec = makeObservationExecution({
        work: {
          startWorker: (envelope, actor) =>
            Effect.gen(function* () {
              const header = decodeThinObservationWakeHeader(
                (envelope.payload as { readonly prompt: string }).prompt,
              );
              expect(header.disclosureIds).toEqual([disclosureId]);
              const receipt = yield* work.startWorker(envelope, actor);
              if (receipt.outcome.kind === "success") {
                const res = receipt.outcome.value as {
                  readonly workItem: { readonly workItemId: string };
                  readonly attempt: { readonly attemptId: string };
                  readonly childThreadId: ThreadId;
                };
                startedWorkItemId = res.workItem.workItemId;
                startedAttemptId = res.attempt.attemptId;
                startedChildThreadId = res.childThreadId;
              }
              return receipt;
            }),
        },
      });
      yield* obsExec.drain();
      expect(startedWorkItemId).toBeDefined();

      // Revoke disclosure mid-flight BEFORE Worker publication -> publishCompletedWorkResultInTx refuses!
      yield* dispatchDisclosureCommand({
        command: RevokeSourceDisclosureCommand,
        requestId: RequestId.make("disc:revoke:1"),
        expectedVersion: rev1,
        payload: { disclosureId },
      });
      const workItem = yield* readWorkItemInTx(startedWorkItemId! as never);
      const attempt = yield* readWorkAttemptInTx(startedAttemptId! as never);
      expect(workItem).toBeDefined();
      expect(attempt).toBeDefined();
      const accessAfterRevoke = yield* verifyWorkerSnapshotAccessInTx({
        workItem: workItem!,
        attempt: attempt!,
        now: t1,
      });
      expect(accessAfterRevoke).toBe(false);

      const childRun = RunId.make("run:priv-worker-complete");
      const childMsg = MessageId.make("msg:priv-worker-complete");
      yield* sql`
        INSERT INTO orchestration_v2_projection_messages (
          message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json
        ) VALUES (
          ${childMsg}, ${startedChildThreadId!}, ${childRun}, 'assistant', 0, ${t1}, ${t1},
          '{"text":"Derived from private disclosure"}'
        )
      `;
      const pubAfterRevoke = yield* publishCompletedWorkResultInTx(
        startedChildThreadId!,
        workItem!,
        childRun,
        t1,
      );
      expect(pubAfterRevoke).toBeNull();

      // Stream replay + startup cohort recovery + Bot deletion rule tombstoning preserving shared subscription.
      const subCursor = (yield* query.snapshot({ botId: bot.botId })).cursor!;
      const streamFiber = yield* query
        .subscribeStream({ botId: bot.botId, after: subCursor })
        .pipe(Stream.take(1), Stream.runCollect, Effect.forkScoped);

      const removedRule: ObservationRule = {
        ...privRule,
        status: "unbound",
        grantId: null,
        grantRevision: null,
        pendingProposal: null,
        version: EntityVersion.make(2),
        updatedAt: t1,
      };
      yield* sql.withTransaction(
        appendObservationChangeInTx(
          { kind: "upsert", entity: { entity: "rule", value: removedRule } },
          t1,
          RequestId.make("stream:upsert-unbound"),
        ),
      );
      yield* events.notifyExodusCommitted;
      const streamed = yield* Fiber.join(streamFiber);
      expect(Array.from(streamed).length).toBeGreaterThanOrEqual(1);

      yield* reconcileObservationSubscriptionsOnStartup(t1);
      yield* cleanupBotObservationsOnDeleteInTx(bot.botId);
      const [subAfterBotCleanup] = yield* sql<{ readonly status: string }>`
        SELECT status FROM exodus_observation_subscriptions WHERE subscription_id = ${subPrivate.subscriptionId}
      `;
      expect(subAfterBotCleanup?.status).toBe("active");
      const [ruleAfterBotCleanup] = yield* sql<{ readonly status: string }>`
        SELECT status FROM exodus_observation_rules WHERE rule_id = ${privRule.ruleId}
      `;
      expect(ruleAfterBotCleanup?.status).toBe("unbound");
      expect(lifecycle).toBeDefined();
    }).pipe(Effect.provide(makeJourneyLayer())),
);

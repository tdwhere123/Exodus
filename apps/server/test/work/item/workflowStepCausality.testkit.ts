import { ToolId } from "@exodus/contracts/execution";
import { expect } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { type ExecutionSnapshotId, PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type { ServerProvider, ServerSettings as ServerSettingsModel } from "@exodus/contracts/host";
import {
  AutomationGrantId,
  BindingId,
  ObservationRuleId,
  ObservationSubscriptionId,
  ProjectId,
  ProviderInstanceId,
  RequestId,
  Revision,
  SourceId,
  ThreadId,
  WorkAttemptId,
  WorkItemId,
  type BotId,
} from "@exodus/contracts/protocol/identity";
import { StartWorkerResult, type StartWorkerPayload } from "@exodus/contracts/work";
import type { DeepPartial } from "@exodus/shared/Struct";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import {
  AutomationGrants,
  layerAutomationGrants,
} from "../../../src/automation/grant/automationGrants.ts";
import { layerWorkBotParticipant } from "../../../src/composition/runtime/botLifecycleParticipants.ts";
import { ExodusDispatchEffect } from "../../../src/execution/binding/DispatchEffect.ts";
import { ExecutionPolicy } from "../../../src/execution/binding/executionStart.ts";
import { readExecutionSnapshot } from "../../../src/execution/binding/executionSnapshots.ts";
import { ProviderInstanceRegistry } from "../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../../src/execution/provider/registry/ProviderRegistry.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import {
  createRuleInTx,
  createSubscriptionInTx,
} from "../../../src/observation/truth/observationStore.ts";
import { ServerConfig } from "../../../src/platform/config/ServerConfig.ts";
import {
  WorkReconciler,
  layer as workReconcilerLayer,
} from "../../../src/work/attempt/workReconciler.ts";
import { WorkService, layer as workLayer } from "../../../src/work/item/workService.ts";
import { ProjectStoreV2 } from "../../../src/workspace/project/store/ProjectStore.ts";
import {
  grantProject,
  insertBinding,
  layer,
  layerNoScratchProjects,
  mainCaller,
  otherBotId,
  projectA,
  projectB,
  seedMainBot,
  seedOtherBot,
} from "../../access/session/Authorization.testkit.ts";
import { mockWorkThreadCommands } from "../../testkit/work/workThreadCommands.ts";

export const decodeStartWorkerResult = Schema.decodeUnknownSync(StartWorkerResult);
const decodeDispatchRequest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ExodusDispatchEffect),
);
const encodeSealedFixture = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const instanceId = ProviderInstanceId.make("pi-main");
export const baseTime = "2026-12-05T12:00:00.000Z";

export const makeWorkflowLayer = (
  prefix: string,
  settings?: DeepPartial<ServerSettingsModel> | null,
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stateDir = yield* fs.makeTempDirectoryScoped({ prefix });
      const projectRoot = path.join(stateDir, "project");
      yield* fs.makeDirectory(projectRoot, { recursive: true });
      const checkedAt = DateTime.formatIso(yield* DateTime.now);
      const piProvider = {
        provider: "pi",
        driver: PI_DRIVER_KIND,
        instanceId,
        enabled: true,
        installed: true,
        version: "1.6.0",
        availability: "available",
        status: "ready",
        auth: { status: "authenticated", type: "pi" },
        checkedAt,
        models: [{ slug: "openai/gpt-5", name: "GPT-5", isCustom: false, capabilities: null }],
        slashCommands: [],
        skills: [],
      } as unknown as ServerProvider;
      const projectRow = (id: ProjectId) =>
        Option.some({
          projectId: id,
          title: "Workflow Project",
          workspaceRoot: projectRoot,
          defaultModelSelection: null,
          defaultThreadEnvMode: null,
          hasCustomTitle: false,
          autoPull: false,
          faviconPath: null,
          projectIcon: null,
          scripts: [],
          trackedFolders: [],
          pinnedAt: null,
          archivedAt: null,
          createdAt: baseTime as never,
          updatedAt: baseTime as never,
          deletedAt: null,
        });
      const baseInfra = Layer.mergeAll(
        Layer.mock(ServerConfig)({ stateDir, baseDir: stateDir } as never),
        mockWorkThreadCommands({}),
        Layer.mock(ExecutionPolicy)({
          resolve: () =>
            Effect.succeed({
              cwd: projectRoot,
              workspaceResolution: { cwdSource: "projectRoot", multiRootDegraded: false },
            } as never),
        }),
        Layer.mock(ProjectStoreV2)({
          get: (id) =>
            Effect.succeed(id === projectA || id === projectB ? projectRow(id) : Option.none()),
        }),
        Layer.mock(ProviderInstanceRegistry)({
          getInstance: (id) =>
            Effect.succeed(
              id === instanceId
                ? ({
                    driverKind: PI_DRIVER_KIND,
                    enabled: true,
                    snapshot: { getSnapshot: Effect.succeed(piProvider) },
                    snapshotForCwd: () => Effect.succeed(piProvider),
                  } as never)
                : undefined,
            ),
        }),
        Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed([piProvider]) }),
        layerNoScratchProjects,
        layerWorkBotParticipant,
        NodeServices.layer,
      );
      const infra =
        settings === null
          ? baseInfra
          : Layer.merge(baseInfra, ServerSettings.layerTest(settings ?? {}));
      return Layer.merge(workLayer, layerAutomationGrants).pipe(
        Layer.provide(infra),
        Layer.provideMerge(infra),
        Layer.provideMerge(layer),
      );
    }),
  ).pipe(Layer.provide(NodeServices.layer));

export const seedBotsAndProjects = Effect.fn("WorkflowStepCausalityTest.seedBase")(function* () {
  yield* TestClock.setTime(Date.parse(baseTime));
  yield* seedMainBot();
  yield* seedOtherBot();
  yield* grantProject("grant-wf-causal-main", { botId: mainCaller.botId, projectId: projectA });
  yield* grantProject("grant-wf-causal-other", { botId: otherBotId, projectId: projectA });
  const sql = yield* SqlClient.SqlClient;
  const path = yield* Path.Path;
  const config = yield* ServerConfig;
  const projectRoot = path.join(config.stateDir, "project");
  yield* sql`
    UPDATE exodus_bots
    SET default_provider_instance_id = ${instanceId},
        default_model = 'openai/gpt-5',
        default_effort = 'off'
    WHERE bot_id IN (${mainCaller.botId}, ${otherBotId})
  `;
  yield* sql`
    INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES
      (${projectA}, 'Project A', ${projectRoot}, '[]', ${baseTime}, ${baseTime}),
      (${projectB}, 'Project B', ${projectRoot}, '[]', ${baseTime}, ${baseTime})
  `;
});

export const insertWorkflowRun = Effect.fn("WorkflowStepCausalityTest.insertRun")(
  function* (input: {
    readonly runId: string;
    readonly workflow?: string;
    readonly idempotencyKey?: string;
    readonly status?: string;
    readonly parentRunId?: string | null;
    readonly endedAt?: string | null;
    readonly held?: number;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const wf = input.workflow ?? "flow";
    yield* sql`
    INSERT INTO workflow_runs (
      run_id, workflow, version, engine_tag, idempotency_key, title, input_json, status,
      parent_run_id, held, started_at, updated_at, ended_at
    ) VALUES (
      ${input.runId}, ${wf}, 1, ${`${wf}@1`}, ${input.idempotencyKey ?? `key:${input.runId}`},
      ${`Run ${input.runId}`}, '{}', ${input.status ?? "running"}, ${input.parentRunId ?? null},
      ${input.held ?? 0}, ${baseTime}, ${baseTime}, ${input.endedAt ?? null}
    )
  `;
  },
);

export const insertRunningStep = Effect.fn("WorkflowStepCausalityTest.insertStep")(function* (
  runId: string,
  stepName: string,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO workflow_steps (run_id, name, kind, status, started_at)
    VALUES (${runId}, ${stepName}, 'agent', 'running', ${baseTime})
  `;
});

export const startWorkflowStep = Effect.fn("WorkflowStepCausalityTest.startStep")(
  function* (input: {
    readonly requestId: string;
    readonly runId: string;
    readonly stepName: string;
    readonly botId?: BotId;
    readonly projectId?: ProjectId | null;
    readonly audience?: StartWorkerPayload["origin"]["audience"];
    readonly explicitSources?: StartWorkerPayload["explicitSources"];
    readonly causalRootId?: StartWorkerPayload["causalRootId"];
    readonly causalDepth?: StartWorkerPayload["causalDepth"];
  }) {
    const service = yield* WorkService;
    const botId = input.botId ?? otherBotId;
    return yield* service.startWorker(
      {
        requestId: RequestId.make(input.requestId),
        payload: {
          origin: {
            conversationId: null,
            bindingId: null,
            messageId: null,
            initiator: { kind: "workflow_step", runId: input.runId, stepName: input.stepName },
            audience: input.audience ?? { kind: "bot_private", botId },
          },
          responsibleBotId: botId,
          projectId: input.projectId === undefined ? projectA : input.projectId,
          parentRunId: null,
          title: `Step ${input.stepName}`,
          goal: `Execute ${input.stepName}`,
          completionCondition: "Report outcome",
          prompt: `Run ${input.stepName}`,
          ...(input.explicitSources === undefined
            ? {}
            : { explicitSources: input.explicitSources }),
          ...(input.causalRootId === undefined ? {} : { causalRootId: input.causalRootId }),
          ...(input.causalDepth === undefined ? {} : { causalDepth: input.causalDepth }),
        },
      },
      { kind: "workflow_step", runId: input.runId, stepName: input.stepName },
    );
  },
);

export const dispatchQueuedWorker = Effect.fn("WorkflowStepCausalityTest.dispatchQueued")(
  function* (childThreadId: ThreadId) {
    const sql = yield* SqlClient.SqlClient;
    const [queued] = yield* sql<{ readonly id: string; readonly payloadJson: string }>`
    SELECT effect_id AS id, payload_json AS payloadJson
    FROM exodus_effect_outbox
    WHERE effect_type = 'exodus.native.dispatch' AND thread_id = ${childThreadId}
  `;
    if (queued === undefined) return yield* Effect.die("Missing queued dispatch effect");
    const request = yield* decodeDispatchRequest(queued.payloadJson);
    let sentCount = 0;
    yield* Effect.gen(function* () {
      const reconciler = yield* WorkReconciler;
      yield* reconciler.dispatch({ id: queued.id, threadId: childThreadId, request }, false, () =>
        Effect.sync(() => {
          sentCount += 1;
        }),
      );
    }).pipe(Effect.provide(workReconcilerLayer));
    return sentCount;
  },
);

export const readFrozenWorkerCausality = Effect.fn(
  "WorkflowStepCausalityTest.readFrozenWorkerCausality",
)(function* (snapshotId: ExecutionSnapshotId) {
  return (yield* readExecutionSnapshot({ snapshotId }))?.workerCausality;
});

export const seedPriorWorkerSource = Effect.fn("WorkflowStepCausalityTest.seedPriorWorkerSource")(
  function* (input: {
    readonly suffix: string;
    readonly originRunId: string;
    readonly causalRootId: string;
    readonly causalDepth: number;
    readonly stepName?: string;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const stepName = input.stepName ?? "deep-step";
    const priorWorkId = WorkItemId.make(`work-prior-${input.suffix}`);
    const priorAttemptId = WorkAttemptId.make(`attempt-prior-${input.suffix}`);
    const priorThreadId = ThreadId.make(`worker-prior-${input.suffix}`);
    const priorBindingId = BindingId.make(`binding-prior-${input.suffix}`);
    const priorSourceId = SourceId.make(`src-prior-${input.suffix}`);
    yield* insertBinding({
      bindingId: priorBindingId,
      conversationId: null as never,
      botId: otherBotId,
      kind: "ephemeral_worker",
      projectId: projectA,
      threadId: priorThreadId,
    });
    yield* insertWorkflowRun({ runId: input.originRunId, workflow: "origin" });
    yield* insertRunningStep(input.originRunId, stepName);
    yield* sql`
      INSERT INTO exodus_work_items (
        work_item_id, goal, completion_condition, origin_initiator_kind,
        workflow_run_id, workflow_step_name, origin_audience_json, responsible_bot_id,
        project_id, status, causal_root_id, causal_depth, version, created_at, updated_at
      ) VALUES (
        ${priorWorkId}, 'Prior step', 'Report', 'workflow_step',
        ${input.originRunId}, ${stepName},
        json_object('kind', 'bot_private', 'botId', ${otherBotId}), ${otherBotId},
        ${projectA}, 'completed', ${input.causalRootId}, ${input.causalDepth},
        1, ${baseTime}, ${baseTime}
      )
    `;
    yield* sql`
      INSERT INTO exodus_work_attempts (
        attempt_id, work_item_id, attempt_ordinal, binding_id, child_thread_id,
        launch_mode, phase, terminal_outcome, version, created_at, updated_at
      ) VALUES (
        ${priorAttemptId}, ${priorWorkId}, 1, ${priorBindingId}, ${priorThreadId},
        'idle_standalone', 'result_committed', 'completed', 1, ${baseTime}, ${baseTime}
      )
    `;
    yield* sql`
      INSERT INTO exodus_source_refs (
        source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
        author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
      ) VALUES (
        ${priorSourceId}, 'bot_private', ${otherBotId}, 'thread_message',
        ${priorThreadId}, ${`msg-prior-${input.suffix}`}, 'bot', ${otherBotId},
        1, ${`digest-prior-${input.suffix}`}, 'committed', ${baseTime}, NULL
      )
    `;
    return priorSourceId;
  },
);

export const seedAutomationWorkflow = Effect.fn("WorkflowStepCausalityTest.seedAutomationWorkflow")(
  function* (input: {
    readonly suffix: string;
    readonly rootRunId: string;
    readonly deliveryId: string;
    readonly causalRootId: string;
    readonly maxDepth: number;
    readonly maxFanOut: number;
    readonly maxConcurrency: number;
    readonly maxCostUnitsPerWindow?: number | null;
    readonly rootStatus?: string;
    readonly rootEndedAt?: string | null;
    readonly workflowPlanDigest?: string;
    readonly allowedToolIds?: ReadonlyArray<ToolId>;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const grants = yield* AutomationGrants;
    const grantId = AutomationGrantId.make(`grant-wf-${input.suffix}`);
    const subscriptionId = ObservationSubscriptionId.make(`sub:wf-${input.suffix}`);
    const ruleId = ObservationRuleId.make(`rule:wf-${input.suffix}`);
    const audience = { kind: "bot_private", botId: otherBotId } as const;
    const allowedAction = (workflowName: string) =>
      ({
        schemaVersion: 1,
        executorKind: "deterministic_workflow",
        workflowName,
        workflowVersion: 1,
        ...(input.workflowPlanDigest === undefined
          ? {}
          : { workflowPlanDigest: input.workflowPlanDigest }),
        audience,
      }) as const;
    const receipt = yield* grants.dispatchCommand({
      command: "automation.putGrant",
      requestId: RequestId.make(`req-grant-${input.suffix}`),
      expectedVersion: null,
      payload: {
        grantId,
        botId: otherBotId,
        projectId: projectA,
        ceiling: {
          schemaVersion: 1,
          sourceSelectors: [{ ownerKind: "project", projectId: projectA }],
          triggers: ["webhook"],
          allowedActions: [allowedAction("root"), allowedAction("child"), allowedAction("bcast")],
          allowedToolIds: input.allowedToolIds ?? [],
          allowedAudiences: [audience],
          runtimeCeiling: { maxRuntimeMode: "approval-required" },
          minIntervalMs: 60_000,
          quotaWindowMs: 60_000,
          maxRunsPerWindow: 1,
          maxCostUnitsPerWindow: input.maxCostUnitsPerWindow ?? null,
          maxConcurrency: input.maxConcurrency,
          maxDepth: input.maxDepth,
          maxFanOut: input.maxFanOut,
          allowWebhook: true,
          allowOfflineCatchup: false,
        },
      },
    });
    expect(receipt.outcome.kind).toBe("success");
    yield* createSubscriptionInTx({
      subscriptionId,
      sourceKind: "webhook",
      targetKey: `hook-${input.suffix}`,
      credentialScopeKey: `project:${input.suffix}`,
      filterDigest: "all",
      ownerKind: "project",
      ownerId: projectA,
      projectId: projectA,
      exclusiveBotId: null,
      schedule: null,
      nextDueAt: null,
      status: "active",
      createdAt: baseTime,
      updatedAt: baseTime,
    });
    const action = {
      schemaVersion: 1 as const,
      executorKind: "deterministic_workflow" as const,
      workflowVersion: 1,
      ...(input.workflowPlanDigest === undefined
        ? {}
        : { workflowPlanDigest: input.workflowPlanDigest }),
      audience,
      toolIds: [],
      subject: "Run automation workflow",
      params: {},
    };
    yield* createRuleInTx({
      ruleId,
      subscriptionId,
      executorKind: "deterministic_workflow",
      responsibleBotId: otherBotId,
      targetProjectId: projectA,
      workflowName: "root",
      creatorKind: "bot",
      grantId,
      grantRevision: Revision.make(1),
      action,
      pendingProposal: null,
      resumeAfterSequence: null,
      coalesceWindowMs: 0,
      offlineCatchupEnabled: false,
      maxWakesPerWindow: 1,
      quotaWindowMs: 60_000,
      status: "active",
      createdAt: baseTime,
      updatedAt: baseTime,
    });
    yield* insertWorkflowRun({
      runId: input.rootRunId,
      workflow: "root",
      idempotencyKey: `observation:${input.deliveryId}`,
      status: input.rootStatus ?? "running",
      endedAt: input.rootEndedAt ?? null,
    });
    yield* sql`
      INSERT INTO exodus_observation_deliveries (
        delivery_id, subscription_id, rule_id, rule_version, channel, grant_id, grant_revision,
        coalesce_key, event_ids_json, source_refs_json, sealed_action_json, claim_generation,
        claimed_mono_ms, status, execution_ref, created_at, updated_at
      ) VALUES (
        ${input.deliveryId}, ${subscriptionId}, ${ruleId}, 1, 'deterministic_execution',
        ${grantId}, 1, ${input.rootRunId}, '[]', '[]', ${yield* encodeSealedFixture({
          schemaVersion: 1,
          targetKind: "deterministic_workflow",
          causalRootId: input.causalRootId,
          causalParentId: null,
          causalDepth: 0,
          disclosures: [],
          reportTargetConversationId: null,
          members: [],
          action,
          target: { botId: otherBotId, projectId: projectA, workflowName: "root" },
        })}, ${`gen:${input.suffix}`}, 1, 'admitted', ${input.rootRunId}, ${baseTime}, ${baseTime}
      )
    `;
    return { grantId, subscriptionId, ruleId };
  },
);

// @effect-diagnostics-next-line nodeBuiltinImport:off -- Temporary project directory created synchronously before Layer setup.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Temporary project directory created synchronously before Layer setup.
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  BindingId,
  BotId,
  ConversationId,
  MessageId as NativeMessageId,
  ObservationDeliveryId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import type { ProviderInstance } from "@exodus/provider-core/server/driver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import {
  WorkResultAutomationReportParticipant,
  settleWorkerResultInTx,
  type WorkResultAutomationReportInput,
} from "../../../src/work/result/workResultPublication.ts";
import { WorkService, layer as workLayer } from "../../../src/work/item/workService.ts";
import { layerWorkBotParticipant } from "../../../src/composition/runtime/botLifecycleParticipants.ts";
import { ExecutionPolicy } from "../../../src/execution/binding/executionStart.ts";
import { BindingExecution } from "../../../src/execution/kernel/BindingExecution.ts";
import { ProviderInstanceRegistry } from "../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../../src/execution/provider/registry/ProviderRegistry.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as EventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as KnownWorkspaces from "../../../src/workspace/files/fs/KnownWorkspaces.ts";
import * as WorkspaceEntries from "../../../src/workspace/files/fs/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../../../src/workspace/files/fs/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../../../src/workspace/files/fs/WorkspacePaths.ts";
import { ManagedProjectFolders } from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import * as ProjectStore from "../../../src/workspace/project/store/ProjectStore.ts";
import { layer as authTestLayer } from "../../access/session/Authorization.testkit.ts";
import { RequestId } from "@exodus/contracts/protocol/identity";

const T0 = "2026-12-03T00:00:00.000Z";
const T1 = "2026-12-03T00:05:00.000Z";
const BOT_ID = BotId.make("bot-auto-pub");
const CONV_ID = ConversationId.make("conv-auto-pub");
const BINDING_ID = BindingId.make("bind-auto-pub");
const PROJECT_ID = ProjectId.make("proj-auto-pub");
const SCRATCH_ID = ProjectId.make("scratch-auto-pub");
const PI_INSTANCE_ID = ProviderInstanceId.make("pi");
const PI_PROVIDER: ServerProvider = {
  instanceId: PI_INSTANCE_ID,
  driver: PI_DRIVER_KIND,
  enabled: true,
  installed: true,
  version: "1.6.0",
  status: "ready",
  auth: { status: "authenticated", type: "pi" },
  checkedAt: T0,
  models: [{ slug: "local/model", name: "Local Model", isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
};
const PI_INSTANCE = {
  driverKind: PI_DRIVER_KIND,
  enabled: true,
  snapshot: { getSnapshot: Effect.succeed(PI_PROVIDER) },
  snapshotForCwd: () => Effect.succeed(PI_PROVIDER),
} as unknown as ProviderInstance;

const workspaceRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "work-auto-pub-"));

const baseLayer = workLayer.pipe(
  Layer.provide(
    Layer.mergeAll(
      Layer.mock(BindingExecution)({}),
      Layer.mock(ExecutionPolicy)({
        resolve: ({ thread }) =>
          Effect.succeed({
            cwd: thread.worktreePath ?? workspaceRoot,
            runtimeMode: thread.runtimeMode,
            interactionMode: thread.interactionMode,
            workspaceResolution: { cwdSource: "projectRoot", multiRootDegraded: false },
          }),
      }),
      ProjectStore.layer,
      Layer.mock(ProviderInstanceRegistry)({ getInstance: () => Effect.succeed(PI_INSTANCE) }),
      Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed([PI_PROVIDER]) }),
      Layer.mock(ManagedProjectFolders)({
        namedProjectsRoot: "/tmp",
        isScratchProject: (id) => Effect.succeed(id === SCRATCH_ID),
        ensureScratchProject: Effect.succeed({ projectId: SCRATCH_ID }),
      }),
    ),
  ),
  Layer.provideMerge(
    WorkspaceFileSystem.layer.pipe(
      Layer.provide(
        Layer.mock(KnownWorkspaces.KnownWorkspaces)({
          assertContains: () => Effect.void,
        }),
      ),
      Layer.provide(WorkspacePaths.layer),
      Layer.provide(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
    ),
  ),
  Layer.provideMerge(WorkspacePaths.layer),
  Layer.provideMerge(layerWorkBotParticipant),
  Layer.provideMerge(EventStore.layer),
  Layer.provideMerge(ProjectStore.layer),
  Layer.provideMerge(ServerConfig.layerTest(workspaceRoot, workspaceRoot)),
  Layer.provideMerge(authTestLayer),
  Layer.provideMerge(NodeServices.layer),
);

const seedAutomationContext = Effect.fn("AutoPubTest.seed")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_projects (
      project_id, title, workspace_root, default_model_selection_json, scripts_json,
      created_at, updated_at, deleted_at, archived_at
    ) VALUES (
      ${PROJECT_ID}, 'Auto Project', ${workspaceRoot}, NULL, '[]', ${T0}, ${T0}, NULL, NULL
    )
  `;
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, is_main,
      default_provider_instance_id, default_model, version, created_at, updated_at
    ) VALUES (
      ${BOT_ID}, 'Auto Bot', 'blue', 'active', 1, 'pi', 'local/model', 1, ${T0}, ${T0}
    )
  `;
  yield* sql`
    INSERT INTO exodus_bot_project_grants (
      bot_id, project_id, status, access, revision, created_at, updated_at
    ) VALUES (${BOT_ID}, ${PROJECT_ID}, 'active', 'work', 1, ${T0}, ${T0})
  `;
  yield* sql`
    INSERT INTO exodus_conversations (
      conversation_id, kind, bot_id, version, created_at, updated_at
    ) VALUES (${CONV_ID}, 'main', ${BOT_ID}, 1, ${T0}, ${T0})
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
      status, version, created_at, updated_at
    ) VALUES (
      ${BINDING_ID}, ${CONV_ID}, ${BOT_ID}, 'bot_main', 1, ${PROJECT_ID}, ${workspaceRoot},
      ${ThreadId.make("thread-auto-main")}, 'valid', 1, ${T0}, ${T0}
    )
  `;
  yield* sql`
    INSERT INTO exodus_observation_subscriptions (
      subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
      owner_kind, owner_id, project_id, status, version, created_at, updated_at
    ) VALUES (
      'sub-auto-pub', 'github', 'repo/auto', 'scope-1', 'digest-1',
      'project', ${PROJECT_ID}, ${PROJECT_ID}, 'active', 1, ${T0}, ${T0}
    )
  `;
  for (const deliveryId of ["obs-del-failed", "obs-del-completed"]) {
    yield* sql`
      INSERT INTO exodus_observation_deliveries (
        delivery_id, subscription_id, channel, coalesce_key, event_ids_json, source_refs_json,
        status, created_at, updated_at
      ) VALUES (
        ${deliveryId}, 'sub-auto-pub', 'notification_view', ${deliveryId}, '[]', '[]',
        'pending', ${T0}, ${T0}
      )
    `;
  }
});

const startAutomationWorker = Effect.fn("AutoPubTest.start")(function* (
  requestId: string,
  deliveryId: ObservationDeliveryId,
  requiredPath: string,
) {
  const work = yield* WorkService;
  const receipt = yield* work.startWorker(
    {
      requestId: RequestId.make(requestId),
      payload: {
        goal: "Generate automation report",
        completionCondition: "Write required artifact",
        prompt: "Produce artifact",
        projectId: PROJECT_ID,
        responsibleBotId: BOT_ID,
        requiredArtifacts: [{ path: requiredPath as never }],
        origin: {
          conversationId: null,
          bindingId: null,
          messageId: null,
          initiator: { kind: "automation", deliveryId },
          audience: { kind: "bot_private", botId: BOT_ID },
        },
      },
    },
    {
      kind: "automation",
      deliveryId,
      authorize: () => Effect.succeed({ disclosures: [] }),
    },
  );
  if (receipt.outcome.kind !== "success" || !("attempt" in receipt.outcome.value)) {
    throw new Error("Expected automation worker start success: " + JSON.stringify(receipt.outcome));
  }
  return receipt.outcome.value;
});

const seedChildAssistantMessage = Effect.fn("AutoPubTest.seedReply")(function* (
  threadId: ThreadId,
  runId: RunId,
  text: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const messageId = NativeMessageId.make(`msg-${runId}`);
  yield* sql`
    INSERT OR IGNORE INTO exodus_threads (thread_id, payload_json) VALUES (
      ${threadId}, json_object(
        'id', ${threadId},
        'projectId', ${PROJECT_ID},
        'title', 'Automation Worker Child',
        'runtimeMode', 'approval-required',
        'interactionMode', 'default',
        'activeProviderThreadId', NULL,
        'createdAt', ${T0},
        'updatedAt', ${T0},
        'archivedAt', NULL,
        'deletedAt', NULL
      )
    )
  `;
  yield* sql`
    INSERT INTO exodus_runs (
      run_id, thread_id, ordinal, provider, provider_thread_id, status, requested_at, completed_at, payload_json
    ) VALUES (
      ${runId}, ${threadId}, 1, 'pi', NULL, 'completed', ${T0}, ${T1},
      '{"rootNodeId":"node-child","userMessageId":null}'
    )
  `;
  yield* sql`
    INSERT INTO exodus_messages (
      message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
    ) VALUES (
      ${messageId}, ${threadId}, ${runId}, NULL, 'assistant', 0,
      ${T1}, ${T1}, ${JSON.stringify({ text })}
    )
  `;
});

it.live(
  "does not deliver AutomationReportCardL1 when assessment fails, and includes newly verified artifacts when completed",
  () =>
    Effect.gen(function* () {
      yield* seedAutomationContext();
      const delivered: Array<WorkResultAutomationReportInput> = [];
      const reportParticipant = Layer.succeed(WorkResultAutomationReportParticipant, {
        deliverForAutomationWorkInTx: (input) => {
          delivered.push(input);
          return Effect.succeed([]);
        },
      });

      // 1. Failed automation worker (missing required artifact) -> MUST NOT deliver report
      const failedStart = yield* startAutomationWorker(
        "req-auto-failed",
        ObservationDeliveryId.make("obs-del-failed"),
        "missing-report.md",
      );
      const failedRunId = RunId.make("run-auto-failed");
      yield* seedChildAssistantMessage(
        failedStart.childThreadId,
        failedRunId,
        "I finished everything!",
      );
      const failedAssessment = yield* settleWorkerResultInTx(
        failedStart.childThreadId,
        failedStart.workItem,
        failedRunId,
        T1,
      ).pipe(Effect.provide(reportParticipant));
      expect(failedAssessment.outcome).toBe("failed");
      expect(delivered).toHaveLength(0);

      // 2. Completed automation worker with new verified artifact -> MUST deliver report containing new artifact
      NodeFS.writeFileSync(
        NodePath.join(workspaceRoot, "verified-report.md"),
        "# Verified Output\n",
      );
      const okStart = yield* startAutomationWorker(
        "req-auto-completed",
        ObservationDeliveryId.make("obs-del-completed"),
        "verified-report.md",
      );
      const okRunId = RunId.make("run-auto-completed");
      yield* seedChildAssistantMessage(
        okStart.childThreadId,
        okRunId,
        "Completed and wrote verified-report.md",
      );
      const okAssessment = yield* settleWorkerResultInTx(
        okStart.childThreadId,
        okStart.workItem,
        okRunId,
        T1,
      ).pipe(Effect.provide(reportParticipant));
      expect(okAssessment.outcome).toBe("completed");
      expect(okAssessment.artifacts.length).toBeGreaterThan(0);
      expect(delivered).toHaveLength(1);
      expect(delivered[0]!.workItem.artifacts).toEqual(
        expect.arrayContaining([...okAssessment.artifacts]),
      );
    }).pipe(Effect.provide(baseLayer)),
);

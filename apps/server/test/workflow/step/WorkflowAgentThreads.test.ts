import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ExecutionSnapshot, PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import {
  EnvironmentId,
  MessageId,
  ProviderInstanceId,
  Revision,
  RunId,
  SourceId,
  ThreadId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerEnvironment } from "../../../src/host/connection/endpoints/ServerEnvironment.ts";
import {
  botId,
  grantProject,
  layer as authorization,
  layerNoScratchProjects,
  otherBotId,
  projectA,
  projectB,
  revokeProject,
  seedMainBot,
  seedOtherBot,
  threadId,
} from "../../access/session/Authorization.testkit.ts";
import { ServerConfig } from "../../../src/platform/config/ServerConfig.ts";
import { layerWorkBotParticipant } from "../../../src/composition/runtime/botLifecycleParticipants.ts";
import { CommandAdmission } from "../../../src/execution/binding/CommandAdmission.ts";
import { ExodusDispatchEffect } from "../../../src/execution/binding/DispatchEffect.ts";
import { makeBindingSend } from "../../../src/execution/commands/dispatch/bindingSend.ts";
import {
  associateExecutionRun,
  freezeExecutionSnapshot,
  readExecutionSnapshot,
} from "../../../src/execution/binding/executionSnapshots.ts";
import { prepareExecutionDispatch } from "../../../src/execution/binding/executionDispatch.ts";
import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import { ExecutionPolicy } from "../../../src/execution/binding/executionStart.ts";
import { ProviderInstanceRegistry } from "../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProjectStoreV2 } from "../../../src/workspace/project/store/ProjectStore.ts";
import { OrchestrationEventStore } from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { mainMessageDigest } from "../../../src/source/reader/mainMessageSources.ts";
import { createFormalSource, tombstoneFormalSource } from "../../../src/source/reader/sourceStore.ts";
import { MainService } from "../../../src/conversation/main/MainService.ts";
import { WorkService, layer as workLayer } from "../../../src/work/item/workService.ts";
import {
  attachAttemptRunIdInTx,
  cancelWorkItemInTx,
  markAttemptDispatchUnknownInTx,
  readWorkItemInTx,
  recordAttemptTerminalInTx,
} from "../../../src/work/item/workStore.ts";
import { ThreadIssueService } from "../../../src/workspace/source-control/issue/ThreadIssueService.ts";
import { ThreadLaunchService } from "../../../src/execution/threads/ThreadLaunchService.ts";
import { BindingExecution } from "../../../src/execution/kernel/BindingExecution.ts";
import { WorkflowThreadPort } from "../../../src/execution/threads/WorkflowThreadPort.ts";
import { PeerLinks } from "../../../src/host/connection/peer/PeerLinks.ts";
import { PeerMcpClient } from "../../../src/host/connection/peer/PeerMcpClient.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import { ProviderRegistry } from "../../../src/execution/provider/registry/ProviderRegistry.ts";
import { ServerSettingsService } from "../../../src/host/settings/serverSettings.ts";
import { invoke, step, workflow } from "../../../src/workflow/definition/workflow.ts";
import { agent } from "../../../src/workflow/step/workflowAgent.ts";
import { AgentTurn, WorkflowAgents } from "../../../src/workflow/step/WorkflowAgents.ts";
import { layer } from "../../../src/workflow/step/WorkflowAgentThreads.ts";
import { unavailable, WorkflowForge } from "../../../src/workflow/observation/WorkflowForge.ts";
import * as WorkflowEngine from "../../../src/workflow/run/WorkflowEngine.ts";
import { Workflows } from "../../../src/workflow/run/Workflows.ts";
import * as WorkflowStore from "../../../src/workflow/run/WorkflowStore.ts";

const decodeExecutionSnapshot = Schema.decodeEffect(ExecutionSnapshot);
const decodeDispatchEffect = Schema.decodeEffect(Schema.fromJsonString(ExodusDispatchEffect));

it.effect(
  "rejects denied Exodus starts and continuations before formal admission or native dispatch",
  () =>
    Effect.gen(function* () {
      const calls: Array<string> = [];
      const unexpected = (call: string) =>
        Effect.sync(() => void calls.push(call)).pipe(Effect.andThen(Effect.die(new Error(call))));
      const services = Layer.mergeAll(
        Layer.mock(ServerEnvironment)({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("here")),
        }),
        Layer.mock(ProjectService)({
          getById: (id) => Effect.succeedSome({ id, deletedAt: null } as never),
        }),
        Layer.mock(MainService)({ send: () => unexpected("main.send") }),
        Layer.mock(WorkService)({ startWorker: () => unexpected("WorkService.startWorker") }),
        Layer.mock(WorkflowThreadPort)({}),
        Layer.mock(ThreadLaunchService)({ launch: () => unexpected("native.launch") }),
        Layer.mock(ThreadIssueService)({}),
        Layer.mock(ProviderRegistry)({}),
        Layer.mock(ServerSettingsService)({}),
        Layer.mock(PeerLinks)({}),
        Layer.mock(PeerMcpClient)({}),
        Layer.succeed(WorkflowForge, unavailable),
        NodeCrypto.layer,
      );
      yield* seedMainBot();
      assert.equal((yield* grantProject("initial-grant")).outcome.kind, "success");
      yield* Effect.gen(function* () {
        const agents = yield* WorkflowAgents;
        const input = {
          key: "workflow-run/step",
          origin: { runId: "workflow-run", workflow: "workflow", step: "step" },
          title: "Handle a task",
          prompt: "Report the status.",
          outputSchema: undefined,
          model: undefined,
          project: projectA,
          environment: undefined,
          thread: threadId,
        };
        const sql = yield* SqlClient.SqlClient;
        assert.match(
          (yield* agents.start(input).pipe(Effect.flip)).reason,
          /explicitly assigned Bot/,
        );
        const store = yield* WorkflowStore.make;
        yield* store.runStarted({
          runId: input.origin.runId,
          workflow: "workflow",
          version: 2,
          engineTag: "workflow@2",
          idempotencyKey: "agent-target",
          input: {},
        });
        assert.match(
          (yield* agents.start({ ...input, botId }).pipe(Effect.flip)).reason,
          /Migration required for workflow workflow@2, step step/,
        );
        assert.match(
          (yield* agents
            .start({
              ...input,
              thread: undefined,
              botId,
              allowedProjectIds: [projectB],
            })
            .pipe(Effect.flip)).reason,
          /outside.*scope/,
        );

        assert.equal((yield* revokeProject("revoke-grant")).outcome.kind, "success");
        assert.match(
          (yield* agents.start({ ...input, botId, thread: undefined }).pipe(Effect.flip)).reason,
          /no active grant/,
        );
        yield* sql`UPDATE exodus_bots SET lifecycle = 'archived' WHERE bot_id = ${botId}`;
        assert.match(
          (yield* agents
            .start({ ...input, botId, project: undefined, thread: undefined })
            .pipe(Effect.flip)).reason,
          /no longer active/,
        );
        assert.deepStrictEqual(calls, []);
        assert.lengthOf(yield* sql`SELECT 1 FROM exodus_work_items`, 0);
      }).pipe(Effect.provide(layer.pipe(Layer.provide(services))));
    }).pipe(Effect.provide(authorization)),
);

const freezeWorkflowWorkerFixture = Effect.fnUntraced(function* (
  projectId: typeof projectA | null,
) {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* WorkflowStore.make;
  const runId = "workflow-run";
  const attemptId = "attempt:workflow";
  const workerThread = ThreadId.make(`worker-${attemptId}`);
  const initialTurn = RunId.make("turn:initial");
  const now = "2026-12-01T00:00:00.000Z";
  const snapshot = yield* decodeExecutionSnapshot({
    snapshotId: "worker:initial",
    bindingId: workerThread,
    bindingGeneration: 1,
    conversationId: null,
    projectId,
    t3ThreadId: workerThread,
    workspaceIdentity: {
      cwd: "/fixture",
      cwdSource: "worktreePath",
      trackedRoots: [],
      extraRoots: [],
    },
    modelSelection: { instanceId: "pi", model: "local/frozen", effort: "high" },
    allowedToolIds: ["read"],
    toolPolicyRevision: 1,
    allowedSkillIds: ["instructions"],
    personaVersionRefs: {
      publicBaselineVersion: null,
      aboutMeVersion: null,
      selfAgreementVersion: null,
      selfHabitsVersion: null,
    },
    origin: { kind: "workflow_step", runId, stepName: "find" },
    audience: { kind: "bot_private", botId },
    createdAt: now,
  });
  yield* store.runStarted({
    runId,
    workflow: "workflow",
    version: 2,
    engineTag: "workflow@2",
    idempotencyKey: "worker-continue",
    input: {},
  });
  yield* store.stepStarted(runId, "find", "agent");
  yield* store.stepThread(runId, "find", workerThread, null, initialTurn);
  yield* store.stepEnded(runId, "find", "completed", null);
  yield* store.stepStarted(runId, "fix", "agent");
  if (projectId !== null) {
    yield* sql`
      INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
      VALUES (${projectId}, 'Fixture', '/fixture', '[]', ${now}, ${now})
    `;
    assert.equal((yield* grantProject("continue-grant")).outcome.kind, "success");
  }
  yield* sql`
    INSERT INTO exodus_threads (thread_id, payload_json) VALUES (
      ${workerThread}, json_object(
        'id', ${workerThread},
        'projectId', ${projectId ?? `exodus-isolated-worker:${attemptId}`},
        'title', 'Workflow Worker',
        'runtimeMode', 'approval-required',
        'interactionMode', 'default',
        'createdAt', ${now},
        'updatedAt', ${now}
      )
    )
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, bot_id, kind, generation, project_id, cwd, thread_id, status, version,
      created_at, updated_at
    ) VALUES (
      ${snapshot.bindingId}, ${botId}, 'ephemeral_worker', 1, ${projectId}, '/fixture',
      ${workerThread}, 'valid', 1, ${now}, ${now}
    )
  `;
  yield* sql`
    INSERT INTO exodus_work_items (
      work_item_id, goal, completion_condition, origin_initiator_kind, workflow_run_id,
      workflow_step_name, origin_audience_json, responsible_bot_id, project_id, status,
      version, created_at, updated_at
    ) VALUES (
      'work:workflow', 'Find the tasks', 'Report the tasks', 'workflow_step', ${runId}, 'find',
      json_object('kind', 'bot_private', 'botId', ${botId}), ${botId}, ${projectId},
      'completed', 1, ${now}, ${now}
    )
  `;
  yield* sql`
    INSERT INTO exodus_work_attempts (
      attempt_id, work_item_id, attempt_ordinal, binding_id, child_thread_id, launch_mode,
      run_id, execution_snapshot_id, phase, terminal_outcome, version, created_at, updated_at
    ) VALUES (
      ${attemptId}, 'work:workflow', 1, ${snapshot.bindingId}, ${workerThread},
      'idle_standalone', ${initialTurn}, ${snapshot.snapshotId}, 'result_committed', 'completed',
      1, ${now}, ${now}
    )
  `;
  yield* sql`
    UPDATE exodus_work_items SET current_attempt_id = ${attemptId}
    WHERE work_item_id = 'work:workflow'
  `;
  assert.isTrue(yield* freezeExecutionSnapshot(snapshot));
  assert.isTrue(
    yield* associateExecutionRun({
      snapshotId: snapshot.snapshotId,
      threadId: workerThread,
      runId: initialTurn,
    }),
  );
  return { runId, snapshot, store, workerThread };
});

it.effect.each([
  { projectId: projectA, mode: "with" },
  { projectId: null, mode: "without" },
] as const)("admits a local workflow continuation $mode a project", ({ projectId }) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const internalAdmission = yield* CommandAdmission;
    const sourceAuthorization = yield* SourceAuthorization;
    yield* seedMainBot();
    const { runId, snapshot, store, workerThread } = yield* freezeWorkflowWorkerFixture(projectId);
    const continuedRunId = RunId.make("turn:continued");
    const ownEffect = Effect.gen(function* () {
      const [row] = yield* sql<{ effectId: string; json: string }>`
            SELECT effect_id AS effectId, payload_json AS json
            FROM exodus_effect_outbox
            WHERE thread_id = ${workerThread} AND effect_type = 'exodus.native.dispatch'
          `;
      if (row === undefined)
        return yield* Effect.die(new Error("The Worker outbox effect is missing."));
      const request = yield* decodeDispatchEffect(row.json);
      return { id: row.effectId, threadId: workerThread, request };
    });
    const execute = (expectAllowed: boolean) =>
      ownEffect.pipe(
        Effect.flatMap(
          makeBindingSend((command, opening) =>
            Effect.gen(function* () {
              assert.isNull(opening);
              assert.equal(command.text, "Continue after approval.");
              assert.equal(command.createdBy, "system");
              assert.equal(command.dispatchMode.type, "queue_after_active");
              const prepare = prepareExecutionDispatch(command, sql, sourceAuthorization);
              if (!expectAllowed) {
                assert.match(
                  String(yield* Effect.flip(prepare)),
                  /continuation is no longer authorized/,
                );
                return;
              }
              const prepared = yield* prepare;
              const id = prepared.snapshotId;
              if (id === undefined)
                return yield* Effect.die(new Error("The Worker send has no frozen snapshot."));
              const stored = yield* readExecutionSnapshot({ snapshotId: id });
              assert.deepStrictEqual(stored?.allowedToolIds, snapshot.allowedToolIds);
              assert.deepStrictEqual(stored?.allowedSkillIds, snapshot.allowedSkillIds);
              assert.deepStrictEqual(stored?.workspaceIdentity, snapshot.workspaceIdentity);
              assert.deepStrictEqual(stored?.modelSelection, snapshot.modelSelection);
              assert.strictEqual(stored?.projectId, projectId);
              assert.isTrue(
                yield* associateExecutionRun({
                  snapshotId: id,
                  threadId: workerThread,
                  runId: continuedRunId,
                }),
              );
            }).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie),
          ),
        ),
      );
    const services = Layer.mergeAll(
      Layer.succeed(CommandAdmission, {
        ...internalAdmission,
        admitInternal: (request, write) =>
          internalAdmission
            .admitInternal(request, write)
            .pipe(
              Effect.tap((receipt) =>
                receipt.outcome.kind === "success"
                  ? execute(true).pipe(
                      Effect.provideService(SqlClient.SqlClient, sql),
                      Effect.orDie,
                    )
                  : Effect.void,
              ),
            ),
      }),
      Layer.mock(ServerEnvironment)({
        getEnvironmentId: Effect.succeed(EnvironmentId.make("here")),
      }),
      Layer.mock(ProjectService)({}),
      Layer.mock(WorkService)({}),
      Layer.mock(WorkflowThreadPort)({}),
      Layer.mock(PeerLinks)({}),
      Layer.mock(PeerMcpClient)({}),
      Layer.succeed(WorkflowForge, unavailable),
      NodeCrypto.layer,
    );
    yield* Effect.gen(function* () {
      const agents = yield* WorkflowAgents;
      const input = {
        key: "workflow-run/fix",
        origin: { runId, workflow: "workflow", step: "fix" },
        botId,
        assignedProjectId: projectId,
        project: projectId ?? undefined,
        title: "Fix the tasks",
        prompt: "Continue after approval.",
        outputSchema: undefined,
        model: undefined,
        environment: undefined,
        thread: workerThread,
      };
      const turn = yield* agents.start(input);
      assert.deepStrictEqual(turn, { threadId: workerThread, turnId: continuedRunId });
      assert.deepStrictEqual(yield* agents.start(input), turn);
      assert.lengthOf(
        yield* sql`SELECT 1 FROM exodus_effect_outbox WHERE thread_id = ${workerThread}`,
        1,
      );
      assert.match(
        (yield* agents.start({ ...input, thread: threadId }).pipe(Effect.flip)).reason,
        /Migration required for workflow workflow@2, step fix/,
      );
      assert.match(
        (yield* agents.start({ ...input, environment: "env-b" }).pipe(Effect.flip)).reason,
        /lives in this environment/,
      );
      if (projectId === null) {
        yield* store.stepEnded(runId, "fix", "completed", null);
      } else {
        assert.equal((yield* revokeProject("continue-revoke")).outcome.kind, "success");
      }
      yield* execute(false);
    }).pipe(Effect.provide(layer.pipe(Layer.provide(services))));
  }).pipe(Effect.provide(authorization)),
);

it.effect(
  "continues a Worker thread recorded on a linked environment through exodus_thread_send",
  () =>
    Effect.gen(function* () {
      const unexpected = (call: string) => Effect.die(new Error(call));
      const calls: Array<{ readonly tool: string; readonly threadId: unknown }> = [];
      const workerThread = "thread:linked-worker";
      const services = Layer.mergeAll(
        Layer.mock(ServerEnvironment)({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("here")),
        }),
        Layer.mock(ProjectService)({
          getById: (id) => Effect.succeedSome({ id, deletedAt: null } as never),
        }),
        Layer.mock(MainService)({ send: () => unexpected("main.send") }),
        Layer.mock(WorkService)({ startWorker: () => unexpected("WorkService.startWorker") }),
        Layer.mock(WorkflowThreadPort)({}),
        Layer.mock(ThreadLaunchService)({ launch: () => unexpected("native.launch") }),
        Layer.mock(ThreadIssueService)({}),
        Layer.mock(ProviderRegistry)({}),
        Layer.mock(ServerSettingsService)({}),
        Layer.mock(PeerLinks)({
          enabled: Effect.succeed(true),
          get: (environmentId) =>
            Effect.succeedSome({
              environmentId,
              label: "Peer",
              urls: ["https://example.test"],
              access: "full-access",
              linkedAt: DateTime.makeUnsafe(0),
              expiresAt: DateTime.makeUnsafe("2100-01-01T00:00:00.000Z"),
              lastReachedAt: null,
              lastError: null,
            }),
        }),
        Layer.succeed(
          PeerMcpClient,
          PeerMcpClient.of({
            call: (input) =>
              Effect.sync(() => {
                calls.push({ tool: input.tool, threadId: input.arguments.threadId });
                return {
                  threadId: workerThread,
                  messageId: "msg-1",
                  runId: "turn:remote",
                  status: "queued",
                  delivery: "queued",
                } as never;
              }),
          }),
        ),
        Layer.succeed(WorkflowForge, unavailable),
        NodeCrypto.layer,
      );
      yield* seedMainBot();
      assert.equal((yield* grantProject("linked-continue-grant")).outcome.kind, "success");
      yield* Effect.gen(function* () {
        const agents = yield* WorkflowAgents;
        const input = {
          key: "workflow-run/linked-step",
          origin: { runId: "workflow-run", workflow: "workflow", step: "step" },
          title: "Handle a task",
          prompt: "Continue the remote Worker.",
          outputSchema: undefined,
          model: undefined,
          project: projectA,
          environment: "env-b",
          thread: workerThread,
        };
        const store = yield* WorkflowStore.make;
        yield* store.runStarted({
          runId: input.origin.runId,
          workflow: "workflow",
          version: 2,
          engineTag: "workflow@2",
          idempotencyKey: "linked-worker-continue",
          input: {},
        });
        yield* store.stepStarted(input.origin.runId, input.origin.step, "agent");
        yield* store.stepThread(
          input.origin.runId,
          input.origin.step,
          workerThread,
          "env-b",
          "turn:0",
        );
        const turn = yield* agents.start({ ...input, botId, allowedProjectIds: [projectA] });
        assert.equal(turn.threadId, workerThread);
        assert.equal(turn.turnId, "turn:remote");
        assert.equal(turn.environment, "env-b");
        assert.deepStrictEqual(calls, [{ tool: "exodus_thread_send", threadId: workerThread }]);
        assert.match(
          (yield* agents.start({ ...input, botId, environment: undefined }).pipe(Effect.flip))
            .reason,
          /lives in env-b/,
        );
        assert.match(
          (yield* agents.start({ ...input, botId, environment: "env-c" }).pipe(Effect.flip)).reason,
          /lives in env-b/,
        );
        assert.match(
          (yield* agents.start({ ...input, botId, thread: threadId }).pipe(Effect.flip)).reason,
          /Migration required for workflow workflow@2, step step/,
        );
        assert.lengthOf(calls, 1);
      }).pipe(Effect.provide(layer.pipe(Layer.provide(services))));
    }).pipe(Effect.provide(authorization)),
);

it.live.each(["before_check", "before_work_tx"] as const)(
  "denies child workflow Worker start when parent workflow Bot loses its project grant (%s)",
  (timing) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const projectRoot = yield* fs.makeTempDirectoryScoped({ prefix: "wf-project-" });
        yield* seedMainBot();
        yield* seedOtherBot();
        assert.equal(
          (yield* grantProject("grant-parent-wf", { botId, projectId: projectA })).outcome.kind,
          "success",
        );
        assert.equal(
          (yield* grantProject("grant-child-wf", { botId: otherBotId, projectId: projectA }))
            .outcome.kind,
          "success",
        );
        const sql = yield* SqlClient.SqlClient;
        const admission = yield* CommandAdmission;
        const revokeParent = (requestId: string) =>
          revokeProject(requestId, { botId, projectId: projectA }).pipe(
            Effect.provideService(CommandAdmission, admission),
            Effect.provideService(SqlClient.SqlClient, sql),
          );
        const now = "2026-11-26T00:00:00.000Z";
        const piInstanceId = ProviderInstanceId.make("pi-main");
        yield* sql`
          UPDATE exodus_bots
          SET default_provider_instance_id = ${piInstanceId},
              default_model = 'openai/gpt-5',
              default_effort = 'off'
          WHERE bot_id IN (${botId}, ${otherBotId})
        `;
        yield* sql`
          INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
          VALUES (${projectA}, 'Project A', ${projectRoot}, '[]', ${now}, ${now})
        `;

        const childWorkflow = workflow(
          "child-worker-grant-check",
          {
            version: 1,
            payload: Schema.Struct({}),
            returns: Schema.String,
            agent: { botId: otherBotId, projectId: projectA, target: { kind: "worker" } },
          },
          () =>
            Effect.map(agent.try("worker-step", { brief: "Inspect project" }), (result) =>
              result.outcome === "done" ? result.value : `failed:${result.reason}`,
            ),
        );
        const parentWorkflow = workflow(
          "parent-worker-grant-check",
          {
            version: 1,
            payload: Schema.Struct({}),
            returns: Schema.String,
            agent: { botId, projectId: projectA, target: { kind: "worker" } },
          },
          () =>
            Effect.gen(function* () {
              if (timing === "before_check") {
                yield* step(
                  "revoke-parent-grant",
                  { returns: Schema.Void },
                  revokeParent("revoke-parent-midrun").pipe(Effect.asVoid, Effect.orDie),
                );
              }
              const ended = yield* invoke("run-child", childWorkflow, {});
              return ended.outcome === "completed"
                ? ended.value
                : `${ended.outcome}:${ended.reason}`;
            }),
        );

        const engineLayer = Layer.unwrap(
          Effect.gen(function* () {
            const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "wf-ancestor-grant-" });
            const checkedAt = DateTime.formatIso(yield* DateTime.now);
            const piProvider = {
              provider: "pi",
              driver: PI_DRIVER_KIND,
              instanceId: piInstanceId,
              enabled: true,
              installed: true,
              version: "1.6.0",
              availability: "available",
              status: "ready",
              auth: { status: "authenticated", type: "pi" },
              checkedAt,
              models: [
                { slug: "openai/gpt-5", name: "GPT-5", isCustom: false, capabilities: null },
              ],
              slashCommands: [],
              skills: [],
            } as unknown as ServerProvider;
            const workInfra = Layer.mergeAll(
              Layer.mock(ServerConfig)({ stateDir } as never),
              Layer.mock(BindingExecution)({}),
              Layer.mock(ExecutionPolicy)({
                resolve: () =>
                  Effect.succeed({
                    cwd: projectRoot,
                    workspaceResolution: { cwdSource: "projectRoot", multiRootDegraded: false },
                  } as never),
              }),
              Layer.mock(ProjectStoreV2)({
                get: (id) =>
                  Effect.succeed(
                    id === projectA
                      ? Option.some({
                          projectId: projectA,
                          title: "Project A",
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
                          createdAt: now as never,
                          updatedAt: now as never,
                          deletedAt: null,
                        })
                      : Option.none(),
                  ),
              }),
              Layer.mock(ProviderInstanceRegistry)({
                getInstance: (id) =>
                  Effect.succeed(
                    id === piInstanceId
                      ? ({
                          driverKind: PI_DRIVER_KIND,
                          enabled: true,
                          snapshot: { getSnapshot: Effect.succeed(piProvider) },
                          snapshotForCwd: () => Effect.succeed(piProvider),
                        } as never)
                      : undefined,
                  ),
              }),
              Layer.mock(ProviderRegistry)({
                getProviders: Effect.succeed([piProvider]),
              }),
              layerNoScratchProjects,
              layerWorkBotParticipant,
              NodeServices.layer,
            );
            const realWork = workLayer.pipe(Layer.provide(workInfra));
            const workServiceLayer =
              timing === "before_work_tx"
                ? Layer.effect(
                    WorkService,
                    Effect.gen(function* () {
                      const inner = yield* WorkService;
                      let revoked = false;
                      return WorkService.of({
                        ...inner,
                        startWorker: (request, actor, options) =>
                          Effect.gen(function* () {
                            if (!revoked) {
                              revoked = true;
                              const res = yield* revokeParent("revoke-parent-before-work-tx").pipe(
                                Effect.orDie,
                              );
                              assert.equal(res.outcome.kind, "success");
                            }
                            return yield* inner.startWorker(request, actor, options);
                          }),
                      });
                    }),
                  ).pipe(Layer.provide(realWork))
                : realWork;
            const projects = Layer.mock(ProjectService)({
              getById: (id) =>
                Effect.succeedSome({
                  id,
                  workspaceRoot: projectRoot,
                  archivedAt: null,
                  deletedAt: null,
                } as never),
            });
            const agentThreadsDeps = Layer.mergeAll(
              Layer.mock(ServerEnvironment)({
                getEnvironmentId: Effect.succeed(EnvironmentId.make("here")),
              }),
              projects,
              Layer.mock(MainService)({}),
              workServiceLayer,
              Layer.mock(WorkflowThreadPort)({}),
              Layer.mock(ThreadLaunchService)({}),
              Layer.mock(ThreadIssueService)({}),
              Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed([piProvider]) }),
              Layer.mock(ServerSettingsService)({}),
              Layer.mock(PeerLinks)({}),
              Layer.mock(PeerMcpClient)({}),
              Layer.succeed(WorkflowForge, unavailable),
              NodeCrypto.layer,
            );
            return WorkflowEngine.layer([parentWorkflow, childWorkflow]).pipe(
              Layer.provideMerge(
                Layer.mergeAll(
                  projects,
                  layer.pipe(Layer.provide(agentThreadsDeps)),
                  Layer.succeed(WorkflowForge, unavailable),
                  NodeCrypto.layer,
                ),
              ),
            );
          }),
        );

        yield* Effect.gen(function* () {
          const workflows = yield* Workflows;
          const started = yield* workflows.start(
            "parent-worker-grant-check",
            {},
            { idempotencyKey: `k-${timing}` },
          );
          const completed = yield* workflows.waitFor(
            started.runId,
            (run) => run.status === "completed",
          );
          assert.include(String(completed.result), "failed:");
          if (timing === "before_check") {
            assert.include(String(completed.result), "no active grant");
          } else {
            assert.include(String(completed.result), "permission_denied");
          }
          assert.lengthOf(yield* sql`SELECT work_item_id FROM exodus_work_items`, 0);
        }).pipe(Effect.provide(engineLayer));
      }),
    ).pipe(Effect.provide(authorization.pipe(Layer.provideMerge(NodeServices.layer)))),
);

const encodeAgentTurnJson = Schema.encodeEffect(Schema.toCodecJson(AgentTurn));
const decodeAgentTurnJson = Schema.decodeUnknownEffect(Schema.toCodecJson(AgentTurn));

const makeFormalWorkerAgentFixture = Effect.fnUntraced(function* () {
  const fs = yield* FileSystem.FileSystem;
  const projectRoot = yield* fs.makeTempDirectoryScoped({ prefix: "wf-formal-worker-" });
  const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "wf-formal-state-" });
  const sql = yield* SqlClient.SqlClient;
  const store = yield* WorkflowStore.make;
  const now = "2026-12-01T00:00:00.000Z";
  const piInstanceId = ProviderInstanceId.make("pi-main");
  yield* seedMainBot();
  assert.equal((yield* grantProject("formal-worker-grant")).outcome.kind, "success");
  yield* sql`
    UPDATE exodus_bots
    SET default_provider_instance_id = ${piInstanceId},
        default_model = 'openai/gpt-5',
        default_effort = 'off'
    WHERE bot_id = ${botId}
  `;
  yield* sql`
    INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectA}, 'Project A', ${projectRoot}, '[]', ${now}, ${now})
  `;
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const piProvider = {
    provider: "pi",
    driver: PI_DRIVER_KIND,
    instanceId: piInstanceId,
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
  const workInfra = Layer.mergeAll(
    Layer.mock(ServerConfig)({ stateDir } as never),
    Layer.mock(BindingExecution)({}),
    Layer.mock(ExecutionPolicy)({
      resolve: () =>
        Effect.succeed({
          cwd: projectRoot,
          workspaceResolution: { cwdSource: "projectRoot", multiRootDegraded: false },
        } as never),
    }),
    Layer.mock(ProjectStoreV2)({
      get: (id) =>
        Effect.succeed(
          id === projectA
            ? Option.some({
                projectId: projectA,
                title: "Project A",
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
                createdAt: now as never,
                updatedAt: now as never,
                deletedAt: null,
              })
            : Option.none(),
        ),
    }),
    Layer.mock(ProviderInstanceRegistry)({
      getInstance: (id) =>
        Effect.succeed(
          id === piInstanceId
            ? ({
                driverKind: PI_DRIVER_KIND,
                enabled: true,
                snapshot: { getSnapshot: Effect.succeed(piProvider) },
                snapshotForCwd: () => Effect.succeed(piProvider),
              } as never)
            : undefined,
        ),
    }),
    Layer.mock(ProviderRegistry)({
      getProviders: Effect.succeed([piProvider]),
    }),
    layerNoScratchProjects,
    layerWorkBotParticipant,
    NodeServices.layer,
  );
  const realWork = workLayer.pipe(Layer.provide(workInfra));
  const buildAgentsLayer = () =>
    layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ServerEnvironment)({
            getEnvironmentId: Effect.succeed(EnvironmentId.make("here")),
          }),
          Layer.mock(ProjectService)({
            getById: (id) =>
              Effect.succeedSome({
                id,
                workspaceRoot: projectRoot,
                archivedAt: null,
                deletedAt: null,
              } as never),
          }),
          realWork,
          Layer.mock(WorkflowThreadPort)({
            getThreadShell: () => Effect.succeed(null),
            waitForThread: () =>
              Effect.die(new Error("Formal local Worker result must not wait on native run")),
            readTurnReply: () =>
              Effect.die(new Error("Formal local Worker result must not read raw thread reply")),
          }),
          Layer.mock(PeerLinks)({}),
          Layer.mock(PeerMcpClient)({}),
          Layer.succeed(WorkflowForge, unavailable),
          NodeCrypto.layer,
        ),
      ),
    );
  const startFormalStep = Effect.fnUntraced(function* (
    agents: WorkflowAgents["Service"],
    runId: string,
    stepName: string,
  ) {
    yield* store.runStarted({
      runId,
      workflow: "formal-flow",
      version: 1,
      engineTag: "formal-flow@1",
      idempotencyKey: `key:${runId}`,
      input: {},
    });
    yield* store.stepStarted(runId, stepName, "agent");
    return yield* agents.start({
      key: `${runId}/${stepName}/0`,
      origin: { runId, workflow: "formal-flow", step: stepName },
      botId,
      assignedProjectId: projectA,
      project: projectA,
      title: `Step ${stepName}`,
      prompt: `Execute ${stepName}.`,
      outputSchema: undefined,
      model: undefined,
      environment: undefined,
      thread: undefined,
    });
  });
  return { buildAgentsLayer, now, startFormalStep, store };
});

it.effect(
  "binds formal Worker receipt on start, waits for formal attempt commit rather than native run completion, and recovers across restart without report publication",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const events = yield* OrchestrationEventStore;
        const { buildAgentsLayer, now, startFormalStep } = yield* makeFormalWorkerAgentFixture();

        const turn = yield* Effect.gen(function* () {
          const agents = yield* WorkflowAgents;
          const started = yield* startFormalStep(agents, "wf-run-wait-first", "archive");
          assert.isDefined(started.workAttempt);
          assert.equal(started.turnId, "");
          assert.equal(started.workAttempt.workflowRunId, "wf-run-wait-first");
          assert.equal(started.workAttempt.workflowStepName, "archive");
          assert.equal(started.workAttempt.responsibleBotId, botId);

          // Idempotent replay after a crash returns the exact same bound formal attempt.
          const replayedStart = yield* agents.start({
            key: "wf-run-wait-first/archive/0",
            origin: { runId: "wf-run-wait-first", workflow: "formal-flow", step: "archive" },
            botId,
            assignedProjectId: projectA,
            project: projectA,
            title: "Step archive",
            prompt: "Execute archive.",
            outputSchema: undefined,
            model: undefined,
            environment: undefined,
            thread: undefined,
          });
          assert.deepStrictEqual(replayedStart, started);
          assert.lengthOf(yield* sql`SELECT work_item_id FROM exodus_work_items`, 1);

          // Native run completion alone must NOT settle the formal Worker wait.
          const nativeRunId = RunId.make("run:native-completed-early");
          const attemptId = WorkAttemptId.make(started.workAttempt.attemptId);
          yield* sql.withTransaction(attachAttemptRunIdInTx({ attemptId, runId: nativeRunId }));
          yield* sql`
            INSERT INTO exodus_runs (
              run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json
            ) VALUES (
              ${nativeRunId}, ${started.threadId}, 1, 'pi', 'completed', ${now}, ${now},
              json_object('id', ${nativeRunId}, 'status', 'completed')
            )
          `;

          const waiting = yield* Effect.forkChild(agents.result(started));
          yield* Effect.yieldNow;
          yield* events.notifyExodusCommitted;
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          assert.isUndefined(waiting.pollUnsafe());

          // Commit formal attempt terminal completion with NO report publication and NO result body.
          yield* sql.withTransaction(
            recordAttemptTerminalInTx({
              attemptId,
              outcome: "completed",
              result: null,
            }),
          );
          yield* events.notifyExodusCommitted;
          const settled = yield* Fiber.join(waiting);
          assert.deepStrictEqual(settled, { ending: "completed", detail: "", reply: "" });
          assert.lengthOf(yield* sql`SELECT report_id FROM exodus_automation_reports`, 0);
          return started;
        }).pipe(Effect.provide(buildAgentsLayer()));

        // Restart recovery: replay the journaled AgentTurn into a fresh WorkflowAgentThreads instance.
        const journaledJson = JSON.stringify(yield* encodeAgentTurnJson(turn));
        const replayedTurn = yield* decodeAgentTurnJson(JSON.parse(journaledJson));
        const recovered = yield* Effect.gen(function* () {
          const restartedAgents = yield* WorkflowAgents;
          return yield* restartedAgents.result(replayedTurn);
        }).pipe(Effect.provide(buildAgentsLayer()));
        assert.deepStrictEqual(recovered, { ending: "completed", detail: "", reply: "" });
      }),
    ).pipe(Effect.provide(authorization.pipe(Layer.provideMerge(NodeServices.layer)))),
);

it.effect(
  "never treats formal Worker failure, cancellation, unknown, or archived late completion as success and rejects wrong attempts",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const { buildAgentsLayer, now, startFormalStep } = yield* makeFormalWorkerAgentFixture();

        yield* Effect.gen(function* () {
          const agents = yield* WorkflowAgents;

          // 1. Native run completed, but formal attempt committed as failed.
          const failedTurn = yield* startFormalStep(agents, "wf-run-failed", "verify");
          const failedAttemptId = WorkAttemptId.make(failedTurn.workAttempt!.attemptId);
          const failedRunId = RunId.make("run:native-ok-formal-fail");
          yield* sql.withTransaction(
            attachAttemptRunIdInTx({ attemptId: failedAttemptId, runId: failedRunId }),
          );
          yield* sql`
            INSERT INTO exodus_runs (
              run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json
            ) VALUES (
              ${failedRunId}, ${failedTurn.threadId}, 1, 'pi', 'completed', ${now}, ${now},
              json_object('id', ${failedRunId}, 'status', 'completed')
            )
          `;
          yield* sql.withTransaction(
            recordAttemptTerminalInTx({
              attemptId: failedAttemptId,
              outcome: "failed",
              result: null,
              failureReason: "partial: missing archive artifact",
            }),
          );
          assert.deepStrictEqual(yield* agents.result(failedTurn), {
            ending: "failed",
            detail: "partial: missing archive artifact",
            reply: "",
          });

          // 2. Cancelled before native run ever started.
          const cancelledTurn = yield* startFormalStep(agents, "wf-run-cancelled", "cancel-step");
          const cancelledWorkId = WorkItemId.make(cancelledTurn.workAttempt!.workItemId);
          const cancelledWork = (yield* sql.withTransaction(readWorkItemInTx(cancelledWorkId)))!;
          yield* sql.withTransaction(
            cancelWorkItemInTx({
              workItemId: cancelledWorkId,
              expectedVersion: cancelledWork.version,
            }),
          );
          assert.deepStrictEqual(yield* agents.result(cancelledTurn), {
            ending: "stopped",
            detail: "cancelled",
            reply: "",
          });

          // 3. Dispatch unknown must never be treated as completed.
          const dispatchUnknownTurn = yield* startFormalStep(
            agents,
            "wf-run-dispatch-unknown",
            "unknown-dispatch",
          );
          yield* sql.withTransaction(
            markAttemptDispatchUnknownInTx({
              attemptId: WorkAttemptId.make(dispatchUnknownTurn.workAttempt!.attemptId),
              wait: true,
            }),
          );
          assert.deepStrictEqual(yield* agents.result(dispatchUnknownTurn), {
            ending: "stopped",
            detail: "dispatch_unknown",
            reply: "",
          });

          // 4. Committed unknown terminal outcome must never be treated as completed.
          const unknownOutcomeTurn = yield* startFormalStep(
            agents,
            "wf-run-unknown-outcome",
            "unknown-outcome",
          );
          yield* sql.withTransaction(
            recordAttemptTerminalInTx({
              attemptId: WorkAttemptId.make(unknownOutcomeTurn.workAttempt!.attemptId),
              outcome: "unknown",
              result: null,
              failureReason: "worker outcome could not be confirmed",
            }),
          );
          assert.deepStrictEqual(yield* agents.result(unknownOutcomeTurn), {
            ending: "stopped",
            detail: "worker outcome could not be confirmed",
            reply: "",
          });

          // 5. Late archived completion after WorkItem cancellation must never be treated as completed.
          const lateTurn = yield* startFormalStep(agents, "wf-run-late", "late-step");
          const lateAttemptId = WorkAttemptId.make(lateTurn.workAttempt!.attemptId);
          const lateWorkId = WorkItemId.make(lateTurn.workAttempt!.workItemId);
          yield* sql.withTransaction(
            attachAttemptRunIdInTx({ attemptId: lateAttemptId, runId: RunId.make("run:late") }),
          );
          const lateWork = (yield* sql.withTransaction(readWorkItemInTx(lateWorkId)))!;
          yield* sql.withTransaction(
            cancelWorkItemInTx({ workItemId: lateWorkId, expectedVersion: lateWork.version }),
          );
          yield* sql.withTransaction(
            recordAttemptTerminalInTx({
              attemptId: lateAttemptId,
              outcome: "completed",
              result: null,
            }),
          );
          assert.deepStrictEqual(yield* agents.result(lateTurn), {
            ending: "stopped",
            detail: "cancelled",
            reply: "",
          });

          // 6. Wrong / mismatched attempts are rejected.
          assert.match(
            (
              yield* agents
                .result({
                  ...failedTurn,
                  workAttempt: {
                    ...failedTurn.workAttempt!,
                    attemptId: "attempt:does-not-exist",
                  },
                })
                .pipe(Effect.flip)
            ).reason,
            /does not exist/,
          );
          assert.match(
            (
              yield* agents
                .result({
                  ...failedTurn,
                  workAttempt: {
                    ...failedTurn.workAttempt!,
                    attemptId: cancelledTurn.workAttempt!.attemptId,
                  },
                })
                .pipe(Effect.flip)
            ).reason,
            /does not match/,
          );
          assert.match(
            (
              yield* agents
                .result({
                  ...failedTurn,
                  workAttempt: {
                    ...failedTurn.workAttempt!,
                    workflowStepName: "other-step",
                  },
                })
                .pipe(Effect.flip)
            ).reason,
            /does not match/,
          );
          assert.match(
            (
              yield* agents
                .result({
                  ...failedTurn,
                  turnId: "run:wrong-turn",
                })
                .pipe(Effect.flip)
            ).reason,
            /bound to run/,
          );

          // Non-workflow_step (bot-initiated) WorkItem bound into a workflow turn is rejected.
          const botWorkId = WorkItemId.make("work:bot-private-other");
          const botAttemptId = WorkAttemptId.make("attempt:bot-private-other");
          const botThreadId = ThreadId.make("thread:bot-private-other");
          yield* sql`
            INSERT INTO exodus_execution_bindings (
              binding_id, bot_id, kind, generation, project_id, cwd, thread_id, status, version,
              created_at, updated_at
            ) VALUES (
              'binding:bot-private-other', ${botId}, 'ephemeral_worker', 1, ${projectA}, '/fixture',
              ${botThreadId}, 'valid', 1, ${now}, ${now}
            )
          `;
          yield* sql`
            INSERT INTO exodus_work_items (
              work_item_id, goal, completion_condition, origin_conversation_id, origin_binding_id,
              origin_initiator_kind, origin_initiator_bot_id, origin_audience_json,
              responsible_bot_id, project_id, status, version, created_at, updated_at
            ) VALUES (
              ${botWorkId}, 'Bot goal', 'Done', 'conversation:main', 'binding:main',
              'bot', ${botId}, json_object('kind', 'bot_private', 'botId', ${botId}),
              ${botId}, ${projectA}, 'completed', 1, ${now}, ${now}
            )
          `;
          yield* sql`
            INSERT INTO exodus_work_attempts (
              attempt_id, work_item_id, attempt_ordinal, binding_id, child_thread_id, launch_mode,
              execution_snapshot_id, phase, terminal_outcome, version, created_at, updated_at
            ) VALUES (
              ${botAttemptId}, ${botWorkId}, 1, 'binding:bot-private-other', ${botThreadId},
              'idle_standalone', 'snapshot:bot-private-other', 'result_committed', 'completed',
              1, ${now}, ${now}
            )
          `;
          yield* sql`
            UPDATE exodus_work_items SET current_attempt_id = ${botAttemptId}
            WHERE work_item_id = ${botWorkId}
          `;
          assert.match(
            (
              yield* agents
                .result({
                  threadId: botThreadId,
                  turnId: "",
                  workAttempt: {
                    workItemId: botWorkId,
                    attemptId: botAttemptId,
                    bindingId: "binding:bot-private-other",
                    executionSnapshotId: "snapshot:bot-private-other",
                    workflowRunId: "wf-run-failed",
                    workflowStepName: "verify",
                    responsibleBotId: botId,
                  },
                })
                .pipe(Effect.flip)
            ).reason,
            /does not match this workflow step/,
          );
        }).pipe(Effect.provide(buildAgentsLayer()));
      }),
    ).pipe(Effect.provide(authorization.pipe(Layer.provideMerge(NodeServices.layer)))),
);

it.effect(
  "reuses formal Worker result body only while existing authorization and source integrity hold",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const { buildAgentsLayer, now, startFormalStep } = yield* makeFormalWorkerAgentFixture();

        const publishFormalResult = Effect.fnUntraced(function* (
          turn: AgentTurn,
          messageId: MessageId,
          text: string,
        ) {
          const bound = turn.workAttempt!;
          const runId = RunId.make(`run:${messageId}`);
          const attemptId = WorkAttemptId.make(bound.attemptId);
          const workItemId = WorkItemId.make(bound.workItemId);
          const workerThreadId = ThreadId.make(turn.threadId);
          const sourceId = SourceId.make(`worker-result:${messageId}`);
          const revision = Revision.make(1);
          yield* sql.withTransaction(
            Effect.gen(function* () {
              yield* attachAttemptRunIdInTx({ attemptId, runId });
              yield* sql`
                INSERT INTO exodus_messages (
                  message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json
                ) VALUES (
                  ${messageId}, ${workerThreadId}, ${runId}, 'assistant', 0, ${now}, ${now},
                  json_object('text', ${text})
                )
              `;
              yield* createFormalSource({
                sourceId,
                revision,
                digest: mainMessageDigest(text),
                owner: { kind: "restricted_work", workItemId },
                locator: { kind: "thread_message", threadId: workerThreadId, messageId },
                author: {
                  kind: "worker",
                  attemptId,
                  responsibleBotId: botId,
                  dispatchedByBotId: null,
                },
                publicationStatus: "committed",
                createdAt: now,
              });
              yield* recordAttemptTerminalInTx({
                attemptId,
                outcome: "completed",
                result: { sourceId, revision },
              });
            }),
          );
          return { sourceId, revision };
        });

        yield* Effect.gen(function* () {
          const agents = yield* WorkflowAgents;
          const turn = yield* startFormalStep(agents, "wf-run-body-auth", "summarize");
          const msgId = MessageId.make("msg-formal-body-1");
          const ref = yield* publishFormalResult(turn, msgId, "Verified formal body.");

          // Authorized read reuses verified formal body text.
          assert.deepStrictEqual(yield* agents.result(turn), {
            ending: "completed",
            detail: "",
            reply: "Verified formal body.",
          });

          // Tombstoning the formal source denies body reuse without un-completing the attempt.
          assert.isTrue(
            yield* sql.withTransaction(
              tombstoneFormalSource({
                sourceId: ref.sourceId,
                revision: ref.revision,
                deletedAt: now,
              }),
            ),
          );
          assert.deepStrictEqual(yield* agents.result(turn), {
            ending: "completed",
            detail: "",
            reply: "",
          });

          // Tampered message body (digest mismatch) is never reused.
          const tamperedTurn = yield* startFormalStep(agents, "wf-run-body-tampered", "check");
          const tamperedMsgId = MessageId.make("msg-formal-body-tampered");
          yield* publishFormalResult(tamperedTurn, tamperedMsgId, "Original body.");
          yield* sql`
            UPDATE exodus_messages SET payload_json = json_object('text', 'Tampered body.')
            WHERE message_id = ${tamperedMsgId}
          `;
          assert.deepStrictEqual(yield* agents.result(tamperedTurn), {
            ending: "completed",
            detail: "",
            reply: "",
          });

          // Invalidated Worker binding denies body reuse.
          const invalidatedTurn = yield* startFormalStep(
            agents,
            "wf-run-body-invalid-binding",
            "check-binding",
          );
          yield* publishFormalResult(
            invalidatedTurn,
            MessageId.make("msg-formal-body-invalid-binding"),
            "Binding-gated body.",
          );
          yield* sql`
            UPDATE exodus_execution_bindings SET status = 'invalidated'
            WHERE binding_id = ${invalidatedTurn.workAttempt!.bindingId}
          `;
          assert.deepStrictEqual(yield* agents.result(invalidatedTurn), {
            ending: "completed",
            detail: "",
            reply: "",
          });

          // Revoking project grant denies body reuse (and stays denied even after re-granting
          // because the Worker binding was invalidated on revocation).
          const revokedTurn = yield* startFormalStep(agents, "wf-run-body-revoked", "summarize-2");
          yield* publishFormalResult(
            revokedTurn,
            MessageId.make("msg-formal-body-revoked"),
            "Revocable formal body.",
          );
          assert.deepStrictEqual(yield* agents.result(revokedTurn), {
            ending: "completed",
            detail: "",
            reply: "Revocable formal body.",
          });
          assert.equal((yield* revokeProject("formal-body-revoke")).outcome.kind, "success");
          assert.deepStrictEqual(yield* agents.result(revokedTurn), {
            ending: "completed",
            detail: "",
            reply: "",
          });
          assert.equal((yield* grantProject("formal-body-regrant")).outcome.kind, "success");
          assert.deepStrictEqual(yield* agents.result(revokedTurn), {
            ending: "completed",
            detail: "",
            reply: "",
          });
        }).pipe(Effect.provide(buildAgentsLayer()));
      }),
    ).pipe(Effect.provide(authorization.pipe(Layer.provideMerge(NodeServices.layer)))),
);

it.effect(
  "preserves local continuation result semantics while resolving pre-upgrade initial formal turns via attempt state",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      const { workerThread } = yield* freezeWorkflowWorkerFixture(projectA);
      const continuedRunId = RunId.make("turn:continued-result");
      const waitedRuns: Array<string | undefined> = [];
      const services = Layer.mergeAll(
        Layer.mock(ServerEnvironment)({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("here")),
        }),
        Layer.mock(ProjectService)({}),
        Layer.mock(WorkService)({}),
        Layer.mock(WorkflowThreadPort)({
          getThreadShell: () => Effect.succeed({ projectId: projectA, pullRequests: [] } as never),
          waitForThread: (input) =>
            Effect.sync(() => {
              waitedRuns.push(input.runId);
              return {
                threadId: input.threadId,
                run: { id: continuedRunId, status: "completed", ordinal: 2 } as never,
                timedOut: false,
              };
            }),
          readTurnReply: () => Effect.succeed("Continued reply."),
        }),
        Layer.mock(PeerLinks)({}),
        Layer.mock(PeerMcpClient)({}),
        Layer.succeed(WorkflowForge, unavailable),
        NodeCrypto.layer,
      );
      yield* Effect.gen(function* () {
        const agents = yield* WorkflowAgents;
        // Continuation turn on the same Worker thread keeps thread-run result semantics.
        const continued = yield* agents.result({
          threadId: workerThread,
          turnId: continuedRunId,
        });
        assert.deepStrictEqual(continued, {
          ending: "completed",
          detail: "",
          reply: "Continued reply.",
        });
        assert.deepStrictEqual(waitedRuns, [continuedRunId]);

        // Pre-upgrade journaled initial turn (without `workAttempt`) still resolves via formal attempt.
        const initial = yield* agents.result({
          threadId: workerThread,
          turnId: "turn:initial",
        });
        assert.deepStrictEqual(initial, {
          ending: "completed",
          detail: "",
          reply: "",
        });
        assert.deepStrictEqual(waitedRuns, [continuedRunId]);
      }).pipe(Effect.provide(layer.pipe(Layer.provide(services))));
    }).pipe(Effect.provide(authorization)),
);

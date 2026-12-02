import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ExecutionSnapshot, PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import {
  EnvironmentId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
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
import {
  dispatchNative,
  ExodusDispatchEffect,
} from "../../../src/execution/binding/DispatchEffect.ts";
import {
  associateExecutionRun,
  freezeExecutionSnapshot,
  readExecutionSnapshot,
} from "../../../src/execution/binding/executionSnapshots.ts";
import { prepareExecutionDispatch } from "../../../src/execution/binding/executionDispatch.ts";
import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import { RuntimePolicyV2 } from "../../../src/execution/engine/projects/RuntimePolicy.ts";
import { ProviderInstanceRegistry } from "../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProjectStoreV2 } from "../../../src/workspace/project/store/ProjectStore.ts";
import { MainService } from "../../../src/conversation/main/MainService.ts";
import { WorkService, layer as workLayer } from "../../../src/work/item/workService.ts";
import { ThreadIssueService } from "../../../src/execution/engine/threads/ThreadIssueService.ts";
import { ThreadLaunchService } from "../../../src/execution/engine/threads/ThreadLaunchService.ts";
import { ThreadManagementService } from "../../../src/execution/engine/threads/ThreadManagementService.ts";
import { PeerLinks } from "../../../src/host/connection/peer/PeerLinks.ts";
import { PeerMcpClient } from "../../../src/host/connection/peer/PeerMcpClient.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import { ProviderRegistry } from "../../../src/execution/provider/registry/ProviderRegistry.ts";
import { ServerSettingsService } from "../../../src/host/settings/serverSettings.ts";
import { invoke, step, workflow } from "../../../src/workflow/definition/workflow.ts";
import { agent } from "../../../src/workflow/step/workflowAgent.ts";
import { WorkflowAgents } from "../../../src/workflow/step/WorkflowAgents.ts";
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
        Layer.mock(ThreadManagementService)({ sendToThread: () => unexpected("native.send") }),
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
      INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
      VALUES (${projectId}, 'Fixture', '/fixture', '[]', ${now}, ${now})
    `;
    assert.equal((yield* grantProject("continue-grant")).outcome.kind, "success");
  }
  yield* sql`
    INSERT INTO orchestration_v2_projection_threads (
      thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
      created_at, updated_at, payload_json
    ) VALUES (
      ${workerThread}, ${projectId ?? `exodus-isolated-worker:${attemptId}`},
      'Workflow Worker', 'pi', 'approval-required', 'default', ${now}, ${now}, '{}'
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
            FROM orchestration_v2_effect_outbox
            WHERE thread_id = ${workerThread} AND effect_type = 'exodus.native.dispatch'
          `;
      if (row === undefined)
        return yield* Effect.die(new Error("The Worker outbox effect is missing."));
      const request = yield* decodeDispatchEffect(row.json);
      return { id: row.effectId, threadId: workerThread, request };
    });
    const execute = (expectAllowed: boolean) =>
      ownEffect.pipe(
        Effect.flatMap((effect) =>
          dispatchNative(
            (command) =>
              Effect.gen(function* () {
                if (command.type !== "message.dispatch") {
                  return yield* Effect.die(new Error("Unexpected Worker launch."));
                }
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
              }),
            effect,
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
      Layer.mock(ThreadManagementService)({}),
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
        yield* sql`SELECT 1 FROM orchestration_v2_effect_outbox WHERE thread_id = ${workerThread}`,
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
        Layer.mock(ThreadManagementService)({
          sendToThread: () => unexpected("native.send"),
        }),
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
          INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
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
              Layer.mock(ThreadManagementService)({}),
              Layer.mock(RuntimePolicyV2)({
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
              Layer.mock(ThreadManagementService)({}),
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
